import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import type { CameraPreset, SettingsState, SimEvent, SimWorld } from '../sim/types';
import { createKnightRig, createSentinelRig, type KnightRig, type SentinelRig } from './actors';
import { SquadRenderer } from './SquadRenderer';
import { createProceduralTextureSet, type ProceduralTextureSet } from './textures';
import { VfxPool, type VfxDiagnostics } from './VfxPool';
import { buildProceduralWorld, type WorldVisualHandles } from './worldMesh';

// Pre-allocated zero-GC scratch vectors
const _camTarget = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _sunDir = new THREE.Vector3();
const _color = new THREE.Color();
const _skyDay = new THREE.Color(0x9ca694);
const _skySunset = new THREE.Color(0x884836);
const _skyNight = new THREE.Color(0x0c1322);
const _sunDay = new THREE.Color(0xffe6b8);
const _sunSunset = new THREE.Color(0xff772e);
const _sunNight = new THREE.Color(0x6d93d6);
const _hemiSkyDay = new THREE.Color(0x8fb5d8);
const _hemiSkySunset = new THREE.Color(0xa65f7a);
const _hemiSkyNight = new THREE.Color(0x1b2d4d);
const _hemiGndDay = new THREE.Color(0x2d2b1f);
const _hemiGndSunset = new THREE.Color(0x24161a);
const _hemiGndNight = new THREE.Color(0x090c14);
const _rayDay = new THREE.Color(0xffe59c);
const _raySunset = new THREE.Color(0xff9244);
const _rayNight = new THREE.Color(0x7ca6e8);

export interface RenderDiagnostics {
  isSoftwareGl: boolean;
  isMobileGpu: boolean;
  contextLost: boolean;
  usingFallbackEnv: boolean;
  textureResolution: 256 | 512;
  textureGenMs: number;
  imagesReady: boolean;
  generatedImagesLoaded: number;
  lastFrameMs: number;
  fps: number;
  pixelRatio: number;
  drawCalls: number;
  frustumHalf: number;
  lodTier: 0 | 1 | 2;
  vfx: VfxDiagnostics;
}

const AMBIENT_MOTE_COUNT = 140;
export const MIN_FRUSTUM_HALF = 4.5;
export const MAX_FRUSTUM_HALF = 22.0;

export function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') return true;
  const probeCanvas = document.createElement('canvas');
  try {
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  } finally {
    probeCanvas.width = 0;
    probeCanvas.height = 0;
  }
}

export function detectMobileOrTabletGpu(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const touch = navigator.maxTouchPoints > 0;
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile|Tablet/i.test(navigator.userAgent || '');
  return coarse || touch || mobileUa;
}

export class GameRenderer {
  public readonly isSoftwareGl: boolean;
  public readonly isMobileGpu: boolean;
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.OrthographicCamera;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly rimLight: THREE.DirectionalLight;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private usingFallbackEnv = false;
  private contextLost = false;
  private textures: ProceduralTextureSet;
  private readonly worldMesh: WorldVisualHandles;
  private readonly knight: KnightRig;
  private readonly sentinel: SentinelRig;
  private readonly squadRenderer: SquadRenderer;
  private readonly vfxPool: VfxPool;

  private readonly ambientMoteGeo: THREE.BufferGeometry;
  private readonly ambientMoteMat: THREE.PointsMaterial;
  private readonly ambientMotePoints: THREE.Points;
  private readonly moteTimeUniform = { value: 0 };

  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private readonly resizeObserver: ResizeObserver;

  private camPreset: CameraPreset = 'balanced';
  private curCamX = -3.8;
  private curCamZ = 6.2;
  private curFrustumHalf = 8.4;
  private targetFrustumHalf = 8.4;
  private userZoomOverride: number | null = null;
  private appliedShadowFrustum = 16.5;
  private width = 1280;
  private height = 720;
  private lastFrameMs = 0;
  private smoothedFps = 60;
  private disposed = false;
  private appliedRenderScale = 1.0;
  private appliedShadowQuality: SettingsState['shadowQuality'] = 'high';
  private appliedWorldDetail: SettingsState['worldDetail'] = 'high';

  constructor(container: HTMLElement, initialTextureRes: 256 | 512 = 512) {
    this.container = container;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.isMobileGpu = !this.isSoftwareGl && detectMobileOrTabletGpu();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: this.isSoftwareGl,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.setPixelRatio(this.getTargetPixelRatio(1.0));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.dataset.testid = 'game-canvas';
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLost, false);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestored, false);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xb8b49d);
    this.scene.fog = new THREE.FogExp2(0xb8b49d, 0.0115);

    this.scene.environmentIntensity = 0.42;
    this.buildEnvironment();

    // Orthographic isometric camera
    this.width = Math.max(320, container.clientWidth || window.innerWidth);
    this.height = Math.max(240, container.clientHeight || window.innerHeight);
    const aspect = this.width / this.height;
    this.camera = new THREE.OrthographicCamera(
      -this.curFrustumHalf * aspect,
      this.curFrustumHalf * aspect,
      this.curFrustumHalf,
      -this.curFrustumHalf,
      0.5,
      165,
    );

    // 3-point low-angle chiaroscuro lighting rig
    this.hemiLight = new THREE.HemisphereLight(0x8fb5d8, 0x2d2b1f, 0.5);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xffe6b8, 3.35);
    this.sunLight.position.set(-14, 14, 17);
    this.sunLight.castShadow = true;
    const initShadowRes = this.getShadowMapSize('high');
    this.sunLight.shadow.mapSize.set(initShadowRes, initShadowRes);
    const sd = this.appliedShadowFrustum;
    this.sunLight.shadow.camera.left = -sd;
    this.sunLight.shadow.camera.right = sd;
    this.sunLight.shadow.camera.top = sd;
    this.sunLight.shadow.camera.bottom = -sd;
    this.sunLight.shadow.camera.near = 2;
    this.sunLight.shadow.camera.far = 78;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.02;
    this.sunLight.shadow.radius = 2.0;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    this.rimLight = new THREE.DirectionalLight(0x9bc4f8, 1.05);
    this.rimLight.position.set(16, 11, -18);
    this.scene.add(this.rimLight);

    // Procedural PBR textures & overhauled world
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.textures = createProceduralTextureSet(initialTextureRes, maxAniso);
    this.worldMesh = buildProceduralWorld(this.textures);
    this.worldMesh.setShadowsEnabled(true);
    this.scene.add(this.worldMesh.root);

    this.knight = createKnightRig(this.textures);
    this.scene.add(this.knight.group);

    this.sentinel = createSentinelRig(this.textures);
    this.scene.add(this.sentinel.group);

    this.squadRenderer = new SquadRenderer(this.textures);
    this.scene.add(this.squadRenderer.root);

    this.vfxPool = new VfxPool(this.textures);
    this.scene.add(this.vfxPool.root);

    // =========================================================================
    // GPU-Animated Camera-Attached Ambient Sunlit Motes (Zero CPU Loop)
    // =========================================================================
    this.ambientMoteGeo = new THREE.BufferGeometry();
    const motePositions = new Float32Array(AMBIENT_MOTE_COUNT * 3);
    const moteSeeds = new Float32Array(AMBIENT_MOTE_COUNT);
    for (let i = 0; i < AMBIENT_MOTE_COUNT; i++) {
      motePositions[i * 3] = (Math.random() - 0.5) * 32;
      motePositions[i * 3 + 1] = 0.4 + Math.random() * 5.6;
      motePositions[i * 3 + 2] = (Math.random() - 0.5) * 32;
      moteSeeds[i] = Math.random() * Math.PI * 2;
    }
    this.ambientMoteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
    this.ambientMoteGeo.setAttribute('aPhase', new THREE.BufferAttribute(moteSeeds, 1));
    this.ambientMoteMat = new THREE.PointsMaterial({
      map: this.textures.moteMap,
      color: 0xffe9a8,
      size: 0.24,
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.ambientMoteMat.customProgramCacheKey = () => 'thornwake-gpu-motes';
    this.ambientMoteMat.onBeforeCompile = (shader) => {
      shader.uniforms.uMoteTime = this.moteTimeUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aPhase;\nuniform float uMoteTime;')
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          transformed.x += sin(uMoteTime * 0.35 + aPhase) * 0.95;
          transformed.y = mod(transformed.y + uMoteTime * 0.18 + aPhase, 5.8) + 0.3;
          transformed.z += cos(uMoteTime * 0.28 + aPhase) * 0.75;`,
        );
    };
    this.ambientMotePoints = new THREE.Points(this.ambientMoteGeo, this.ambientMoteMat);
    this.ambientMotePoints.frustumCulled = false;
    this.scene.add(this.ambientMotePoints);

    // =========================================================================
    // Selective Half-Resolution HDR Bloom (Hardware WebGL Only)
    // =========================================================================
    if (!this.isSoftwareGl) {
      try {
        this.composer = new EffectComposer(this.renderer);
        const renderPass = new RenderPass(this.scene, this.camera);
        this.bloomPass = new UnrealBloomPass(
          new THREE.Vector2(Math.max(160, Math.floor(this.width * 0.5)), Math.max(120, Math.floor(this.height * 0.5))),
          0.36,
          0.32,
          1.08,
        );
        const outputPass = new OutputPass();
        this.composer.addPass(renderPass);
        this.composer.addPass(this.bloomPass);
        this.composer.addPass(outputPass);
      } catch {
        this.composer = null;
        this.bloomPass = null;
      }
    }

    this.handleResize();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    if (!this.isSoftwareGl && !this.isMobileGpu && !this.contextLost) {
      this.renderer.compile(this.scene, this.camera);
    }
  }

  private getTargetPixelRatio(renderScale: number): number {
    if (this.isSoftwareGl) return 1;
    const deviceDpr = window.devicePixelRatio || 1;
    const baseCap = this.isMobileGpu ? 1.25 : 2.0;
    const maxCap = this.isMobileGpu ? 1.5 : 2.0;
    const baseDpr = Math.min(deviceDpr, baseCap);
    return Math.min(maxCap, Math.max(0.5, baseDpr * renderScale));
  }

  private getShadowMapSize(quality: SettingsState['shadowQuality']): number {
    if (quality === 'high') {
      return this.isSoftwareGl || this.isMobileGpu ? 1024 : 2048;
    }
    return 512;
  }

  private buildEnvironment(): void {
    this.envRT?.dispose();
    this.envRT = null;

    const gl = this.renderer.getContext();
    if (gl.isContextLost()) {
      this.contextLost = true;
      return;
    }

    for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) {
      // drain queue
    }

    const isWebGL2 = this.renderer.capabilities.isWebGL2;
    const supportsHalfFloatRT = isWebGL2
      ? Boolean(gl.getExtension('EXT_color_buffer_float'))
      : Boolean(gl.getExtension('EXT_color_buffer_half_float'));

    if (supportsHalfFloatRT) {
      let pmrem: THREE.PMREMGenerator | null = null;
      let roomEnv: RoomEnvironment | null = null;
      let rt: THREE.WebGLRenderTarget | null = null;
      try {
        pmrem = new THREE.PMREMGenerator(this.renderer);
        roomEnv = new RoomEnvironment();
        rt = pmrem.fromScene(roomEnv, 0.04);
        const err = gl.getError();
        if (rt && rt.texture && !gl.isContextLost() && err === gl.NO_ERROR) {
          this.envRT = rt;
          this.scene.environment = rt.texture;
          this.usingFallbackEnv = false;
          return;
        }
        rt?.dispose();
      } catch {
        rt?.dispose();
      } finally {
        roomEnv?.dispose();
        pmrem?.dispose();
      }
    }

    this.scene.environment = null;
    this.usingFallbackEnv = true;
  }

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
    this.contextLost = true;
  };

  private readonly onContextRestored = (): void => {
    if (this.disposed) return;
    this.contextLost = false;
    this.envRT = null;
    this.sunLight.shadow.map = null;
    this.textures.markAllNeedsUpdate();
    this.ambientMoteGeo.attributes.position.needsUpdate = true;
    this.vfxPool.markAllNeedsUpdate();
    this.buildEnvironment();
    this.handleResize();
  };

  public getCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  public getFrustumHalf(): number {
    return Number(this.curFrustumHalf.toFixed(2));
  }

  public adjustZoom(delta: number): void {
    const base = this.userZoomOverride ?? this.targetFrustumHalf;
    const next = Math.max(MIN_FRUSTUM_HALF, Math.min(MAX_FRUSTUM_HALF, base + delta));
    this.userZoomOverride = next;
    this.targetFrustumHalf = next;
  }

  public setTargetFrustumHalf(value: number): void {
    const next = Math.max(MIN_FRUSTUM_HALF, Math.min(MAX_FRUSTUM_HALF, value));
    this.userZoomOverride = next;
    this.targetFrustumHalf = next;
  }

  public resetZoom(): void {
    this.userZoomOverride = null;
    this.targetFrustumHalf = this.camPreset === 'commanding' ? 9.8 : 8.4;
  }

  public getDiagnostics(): RenderDiagnostics {
    return {
      isSoftwareGl: this.isSoftwareGl,
      isMobileGpu: this.isMobileGpu,
      contextLost: this.contextLost,
      usingFallbackEnv: this.usingFallbackEnv,
      textureResolution: this.textures.resolution,
      textureGenMs: this.textures.generationMs,
      imagesReady: this.textures.imagesReady,
      generatedImagesLoaded: this.textures.generatedLoadedCount,
      lastFrameMs: this.lastFrameMs,
      fps: Math.round(this.smoothedFps),
      pixelRatio: this.renderer.getPixelRatio(),
      drawCalls: this.renderer.info.render.calls,
      frustumHalf: this.getFrustumHalf(),
      lodTier: this.squadRenderer.getActiveTier(),
      vfx: this.vfxPool.getDiagnostics(),
    };
  }

  public handleResize(): void {
    if (this.disposed || this.contextLost) return;
    if (this.renderer.getContext().isContextLost()) {
      this.contextLost = true;
      return;
    }
    this.width = Math.max(320, this.container.clientWidth || window.innerWidth);
    this.height = Math.max(240, this.container.clientHeight || window.innerHeight);
    this.renderer.setSize(this.width, this.height, false);
    if (this.composer) {
      this.composer.setPixelRatio(this.renderer.getPixelRatio());
      this.composer.setSize(this.width, this.height);
    }
    if (this.bloomPass) {
      this.bloomPass.resolution.set(Math.max(160, Math.floor(this.width * 0.5)), Math.max(120, Math.floor(this.height * 0.5)));
    }
    this.updateCameraProjection();
  }

  private updateCameraProjection(): void {
    const aspect = this.width / this.height;
    const portraitBoost = aspect < 0.85 ? 1.18 : 1.0;
    const halfH = this.curFrustumHalf * portraitBoost;
    this.camera.left = -halfH * aspect;
    this.camera.right = halfH * aspect;
    this.camera.top = halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
  }

  public applySettings(settings: SettingsState): void {
    if (this.camPreset !== settings.cameraPreset) {
      this.camPreset = settings.cameraPreset;
      if (this.userZoomOverride === null) {
        this.targetFrustumHalf = this.camPreset === 'commanding' ? 9.8 : 8.4;
      }
    }

    if (this.appliedRenderScale !== settings.renderScale) {
      this.appliedRenderScale = settings.renderScale;
      this.renderer.setPixelRatio(this.getTargetPixelRatio(settings.renderScale));
      this.handleResize();
    }

    if (this.appliedShadowQuality !== settings.shadowQuality) {
      this.appliedShadowQuality = settings.shadowQuality;
      const shadowsOn = settings.shadowQuality !== 'off';
      this.renderer.shadowMap.enabled = shadowsOn;
      this.sunLight.castShadow = shadowsOn;
      this.worldMesh.setShadowsEnabled(shadowsOn);
      this.squadRenderer.setShadowsEnabled(shadowsOn);
      const mapSize = this.getShadowMapSize(settings.shadowQuality);
      if (this.sunLight.shadow.mapSize.width !== mapSize) {
        this.sunLight.shadow.mapSize.set(mapSize, mapSize);
        this.sunLight.shadow.map?.dispose();
        this.sunLight.shadow.map = null;
      }
    }

    if (this.appliedWorldDetail !== settings.worldDetail) {
      this.appliedWorldDetail = settings.worldDetail;
      this.worldMesh.setWorldDetail(settings.worldDetail);
      this.ambientMotePoints.visible = settings.worldDetail !== 'low';
    }
  }

  public spawnBurst(x: number, y: number, z: number, count: number, colorHex: number, speed = 4.2): void {
    this.vfxPool.spawnBurst(x, y, z, count, colorHex, speed);
  }

  public spawnShockwave(x: number, z: number, maxRadius: number, colorHex: number, duration = 0.45): void {
    this.vfxPool.spawnShockwave(x, z, maxRadius, colorHex, duration);
  }

  public consumeSimEvents(events: SimEvent[]): void {
    this.vfxPool.consumeSimEvents(events, this.curFrustumHalf);
  }

  private updateLighting(dayTime: number, elapsed: number): { nightWeight: number; sunsetWeight: number } {
    const t = ((dayTime % 1) + 1) % 1;
    let sunsetWeight = 0;
    let nightWeight = 0;

    if (t >= 0.44 && t < 0.72) {
      const mid = 0.56;
      if (t < mid) {
        sunsetWeight = (t - 0.44) / (mid - 0.44);
      } else {
        sunsetWeight = 1 - (t - mid) / (0.72 - mid);
        nightWeight = (t - mid) / (0.72 - mid);
      }
    } else if (t >= 0.72 || t < 0.16) {
      nightWeight = 1;
    } else if (t >= 0.16 && t < 0.26) {
      nightWeight = 1 - (t - 0.16) / 0.1;
    }

    _color.copy(_skyDay).lerp(_skySunset, sunsetWeight).lerp(_skyNight, nightWeight);
    (this.scene.background as THREE.Color).copy(_color);
    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(_color);
      this.scene.fog.density = 0.011 + nightWeight * 0.0085 + sunsetWeight * 0.004;
    }

    this.sunLight.color.copy(_sunDay).lerp(_sunSunset, sunsetWeight).lerp(_sunNight, nightWeight);
    this.sunLight.intensity = 3.55 * (1 - nightWeight * 0.62) * (1 + sunsetWeight * 0.14);

    // Lower sun angle casts long grounded directional shadows across parapets & units
    const sunAngle = (t - 0.15) * Math.PI * 1.4;
    const baseElev = 10.6 - sunsetWeight * 2.8;
    const sunY = Math.max(7.2, Math.sin(sunAngle) * 7.0 + baseElev);
    this.sunLight.position.set(
      this.curCamX - 16.5 + Math.cos(sunAngle) * 5.5,
      sunY,
      this.curCamZ + 18.5,
    );
    this.sunLight.target.position.set(this.curCamX, 0, this.curCamZ);
    this.sunLight.target.updateMatrixWorld();

    // Expand shadow frustum seamlessly with macro camera zoom
    const desiredShadowSd = Math.min(34, Math.max(16.5, this.curFrustumHalf * 1.9));
    if (Math.abs(desiredShadowSd - this.appliedShadowFrustum) > 0.75) {
      this.appliedShadowFrustum = desiredShadowSd;
      this.sunLight.shadow.camera.left = -desiredShadowSd;
      this.sunLight.shadow.camera.right = desiredShadowSd;
      this.sunLight.shadow.camera.top = desiredShadowSd;
      this.sunLight.shadow.camera.bottom = -desiredShadowSd;
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }

    this.hemiLight.color.copy(_hemiSkyDay).lerp(_hemiSkySunset, sunsetWeight).lerp(_hemiSkyNight, nightWeight);
    this.hemiLight.groundColor.copy(_hemiGndDay).lerp(_hemiGndSunset, sunsetWeight).lerp(_hemiGndNight, nightWeight);
    const hemiBoost = this.usingFallbackEnv ? 1.32 : 1.0;
    this.hemiLight.intensity = (0.44 - nightWeight * 0.2 - sunsetWeight * 0.06) * hemiBoost;
    this.scene.environmentIntensity = this.usingFallbackEnv ? 0 : 0.3 * (1 - nightWeight * 0.66);
    this.rimLight.color.setHex(sunsetWeight > 0.35 ? 0xe08f6a : 0x9bc4f8);
    const rimBoost = this.usingFallbackEnv ? 1.18 : 1.0;
    this.rimLight.intensity = (1.05 * (1 - nightWeight * 0.28) + sunsetWeight * 0.22) * rimBoost;

    // GPU-animated weather motes anchored to camera center
    _color.copy(_rayDay).lerp(_raySunset, sunsetWeight).lerp(_rayNight, nightWeight);
    this.ambientMoteMat.color.copy(_color);
    this.ambientMoteMat.opacity = 0.56 - nightWeight * 0.18;
    this.moteTimeUniform.value = elapsed;
    this.ambientMotePoints.position.set(this.curCamX, 0, this.curCamZ);
    const moteSpread = Math.max(1.0, this.curFrustumHalf / 9.5);
    this.ambientMotePoints.scale.set(moteSpread, 1, moteSpread);

    // Rising fire embers near Pilgrim's Rest across all phases
    if (this.curFrustumHalf <= 15.0 && Math.random() < (nightWeight > 0.35 ? 0.28 : 0.12)) {
      this.vfxPool.spawnBurst(-1.5, 1.5, 29.5, 1, 0xff9f38, 1.25);
    }

    return { nightWeight, sunsetWeight };
  }

  public renderFrame(world: SimWorld, dt: number, elapsed: number): void {
    if (this.disposed || this.contextLost) return;
    if (this.renderer.getContext().isContextLost()) {
      this.contextLost = true;
      return;
    }
    const t0 = performance.now();

    if (dt > 0.0005 && dt < 0.25) {
      const instFps = Math.min(240, 1 / dt);
      this.smoothedFps = this.smoothedFps * 0.9 + instFps * 0.1;
    }

    this.applySettings(world.settings);

    const targetHalf = this.userZoomOverride ?? (this.camPreset === 'commanding' ? 9.8 : 8.4);
    this.targetFrustumHalf = targetHalf;
    if (dt <= 0) {
      if (this.curFrustumHalf !== targetHalf) {
        this.curFrustumHalf = targetHalf;
        this.updateCameraProjection();
      }
    } else if (Math.abs(targetHalf - this.curFrustumHalf) > 0.01) {
      this.curFrustumHalf = THREE.MathUtils.damp(this.curFrustumHalf, targetHalf, 8, dt);
      this.updateCameraProjection();
    }

    let targetX = world.player.x;
    let targetZ = world.player.z;
    if (world.mode === 'title') {
      targetX = Math.sin(elapsed * 0.22) * 3.5;
      targetZ = 2.0 + Math.cos(elapsed * 0.18) * 2.5;
    }

    if (dt <= 0) {
      this.curCamX = targetX;
      this.curCamZ = targetZ;
    } else {
      this.curCamX = THREE.MathUtils.damp(this.curCamX, targetX, 7.5, dt);
      this.curCamZ = THREE.MathUtils.damp(this.curCamZ, targetZ, 7.5, dt);
    }

    const shakeMag = world.trauma * world.trauma * 0.34;
    const shakeX = shakeMag > 0.001 ? (Math.random() - 0.5) * shakeMag : 0;
    const shakeZ = shakeMag > 0.001 ? (Math.random() - 0.5) * shakeMag : 0;

    const camDist = 34;
    const elevDeg = this.camPreset === 'commanding' ? 38.0 : 35.264;
    const elevRad = THREE.MathUtils.degToRad(elevDeg);
    const horiz = Math.cos(elevRad) * camDist;
    const vert = Math.sin(elevRad) * camDist;
    const diag = horiz * Math.SQRT1_2;

    _camTarget.set(this.curCamX + shakeX, 0.7, this.curCamZ + shakeZ);
    _camPos.set(_camTarget.x + diag, vert, _camTarget.z + diag);
    this.camera.position.copy(_camPos);
    this.camera.lookAt(_camTarget);

    const { nightWeight, sunsetWeight } = this.updateLighting(world.dayTime, elapsed);
    this.worldMesh.setZoomDetail(this.curFrustumHalf);
    this.worldMesh.update(elapsed, world.quest.shrineLit, world.quest.altarClaimed, nightWeight, sunsetWeight);

    // Actors + GPU-instanced 3-tier LOD Enemy Squads + Zero-GC VFX Pool
    this.knight.update(world.player, world.inventory.equipped, world.settings.contactShadows, elapsed);
    this.sentinel.update(world.boss, world.settings.contactShadows, elapsed);
    this.squadRenderer.update(world.units, this.curFrustumHalf, world.settings.contactShadows, elapsed);

    _sunDir.copy(this.sunLight.position).sub(this.sunLight.target.position).normalize();
    this.vfxPool.update(dt, this.camera, _sunDir, world.projectiles, world.smokeClouds, this.curFrustumHalf);

    if (this.composer && !this.isSoftwareGl) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.lastFrameMs = performance.now() - t0;
  }

  public afterDraw(cb: () => void): number {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (this.disposed || this.contextLost || gl.isContextLost()) {
      return window.setTimeout(cb, 120);
    }
    if (typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.disposed) return;
        if (this.contextLost || gl.isContextLost()) {
          if (sync) gl.deleteSync(sync);
          window.setTimeout(cb, 120);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          window.setTimeout(cb, 80);
        }
      };
      return window.setTimeout(poll, 5);
    }
    return window.setTimeout(cb, 80);
  }

  public dispose(): void {
    this.disposed = true;
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLost, false);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestored, false);
    this.worldMesh.dispose();
    this.knight.dispose();
    this.sentinel.dispose();
    this.squadRenderer.dispose();
    this.vfxPool.dispose();
    this.textures.dispose();
    this.ambientMoteGeo.dispose();
    this.ambientMoteMat.dispose();
    this.bloomPass?.dispose();
    this.composer?.dispose();
    this.envRT?.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
