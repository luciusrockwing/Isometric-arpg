import * as THREE from 'three';
import type { SimEvent, SimProjectile, SmokeCloud } from '../sim/types';
import type { ProceduralTextureSet } from './textures';

export type DecalKind = 'crater' | 'scorch' | 'blood' | 'scuff';

export interface VfxDiagnostics {
  activeDebris: number;
  activeFlipbooks: number;
  activeDecals: number;
  activeProjectiles: number;
}

const MAX_DEBRIS = 240;
const MAX_FIRE_FLIPBOOKS = 48;
const MAX_SMOKE_FLIPBOOKS = 36; // Strict overdraw budget
const MAX_MUZZLE_FLASHES = 48;
const MAX_EMISSIVE_CORES = 24;
const MAX_TRANSIENT_LIGHTS = 6;
const MAX_SHOCKWAVES = 12;
const MAX_PROJECTILE_MESHES = 160;
const MAX_TELEGRAPH_RINGS = 16;
const DECAL_RING_CAPACITY = 750;

const _dummy = new THREE.Object3D();
const _color = new THREE.Color();
const _camQuat = new THREE.Quaternion();
const _euler = new THREE.Euler();

interface DebrisSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  color: number;
  bounces: boolean;
}

interface FlipbookSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vy: number;
  vx: number;
  vz: number;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
  rotZ: number;
  tint: number;
}

interface FlashCoreSlot {
  active: boolean;
  x: number;
  y: number;
  z: number;
  life: number;
  maxLife: number;
  maxScale: number;
  color: number;
}

interface TransientLightSlot {
  light: THREE.PointLight;
  life: number;
  maxLife: number;
  peakIntensity: number;
}

interface ShockwaveSlot {
  active: boolean;
  life: number;
  maxLife: number;
  maxScale: number;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
}

function createFlipbookMaterial(
  map: THREE.Texture,
  isFire: boolean,
  sunDirUniform: { value: THREE.Vector3 },
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uSunDir: sunDirUniform,
      uIsFire: { value: isFire ? 1.0 : 0.0 },
    },
    vertexShader: `
      attribute vec4 aFlipData; // x = frame (0..15), y = alpha, z = hdrBoost, w = unused
      varying vec2 vCellUv;
      varying vec2 vQuadUv;
      varying float vAlpha;
      varying float vHdr;
      void main() {
        float frame = floor(clamp(aFlipData.x, 0.0, 15.0));
        float col = mod(frame, 4.0);
        float row = floor(frame / 4.0);
        // CanvasTexture has flipY=true: row 0 is top of canvas -> v in [0.75, 1.0]
        vec2 offset = vec2(col * 0.25, (3.0 - row) * 0.25);
        vCellUv = uv * 0.25 + offset;
        vQuadUv = uv;
        vAlpha = aFlipData.y;
        vHdr = aFlipData.z;
        vec4 mvPosition = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform vec3 uSunDir;
      uniform float uIsFire;
      varying vec2 vCellUv;
      varying vec2 vQuadUv;
      varying float vAlpha;
      varying float vHdr;
      void main() {
        vec4 tex = texture2D(uMap, vCellUv);
        float a = tex.a * vAlpha;
        if (a < 0.02) discard;
        vec3 col = tex.rgb;
        if (uIsFire < 0.5) {
          // Sun-lit lingering smoke plume: warm top/sun highlight vs cool shadowed underside
          float sunSide = clamp((vQuadUv.y - 0.5) * 1.4 + (vQuadUv.x - 0.5) * (-uSunDir.x * 0.6) + 0.5, 0.0, 1.0);
          vec3 shadowTint = vec3(0.24, 0.26, 0.30);
          vec3 sunTint = vec3(1.04, 0.96, 0.86);
          col *= mix(shadowTint, sunTint, sunSide);
        } else {
          col *= vHdr;
        }
        gl_FragColor = vec4(col, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: isFire ? THREE.AdditiveBlending : THREE.NormalBlending,
    side: THREE.DoubleSide,
  });
}

function createDecalMaterial(decalAtlas: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: decalAtlas },
    },
    vertexShader: `
      attribute vec2 aDecalQuad; // x = col (0 or 1), y = row (0 or 1), z/w implicit
      attribute float aDecalAlpha;
      varying vec2 vAtlasUv;
      varying float vAlpha;
      void main() {
        // Canvas top-left (col=0, row=0) -> v in [0.5, 1.0]
        vec2 offset = vec2(aDecalQuad.x * 0.5, (1.0 - aDecalQuad.y) * 0.5);
        vAtlasUv = uv * 0.5 + offset;
        vAlpha = aDecalAlpha;
        vec4 mvPosition = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        gl_Position = projectionMatrix * modelViewMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      varying vec2 vAtlasUv;
      varying float vAlpha;
      void main() {
        vec4 tex = texture2D(uMap, vAtlasUv);
        float a = tex.a * vAlpha;
        if (a < 0.02) discard;
        gl_FragColor = vec4(tex.rgb, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
}

export class VfxPool {
  public readonly root = new THREE.Group();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  private readonly debrisSlots: DebrisSlot[];
  private readonly debrisMesh: THREE.InstancedMesh;

  private readonly fireSlots: FlipbookSlot[];
  private readonly fireMesh: THREE.InstancedMesh;
  private readonly fireAttr: THREE.InstancedBufferAttribute;

  private readonly smokeSlots: FlipbookSlot[];
  private readonly smokeMesh: THREE.InstancedMesh;
  private readonly smokeAttr: THREE.InstancedBufferAttribute;

  private readonly muzzleSlots: FlashCoreSlot[];
  private readonly muzzleMesh: THREE.InstancedMesh;

  private readonly coreSlots: FlashCoreSlot[];
  private readonly coreMesh: THREE.InstancedMesh;

  private readonly transientLights: TransientLightSlot[] = [];
  private lightCursor = 0;

  private readonly shockwaves: ShockwaveSlot[];

  private readonly boltMesh: THREE.InstancedMesh;
  private readonly potMesh: THREE.InstancedMesh;
  private readonly telegraphRings: THREE.Mesh[];

  private readonly decalMesh: THREE.InstancedMesh;
  private readonly decalQuadAttr: THREE.InstancedBufferAttribute;
  private readonly decalAlphaAttr: THREE.InstancedBufferAttribute;
  private decalCursor = 0;
  private decalCount = 0;
  private decalDirty = false;

  private readonly sunDirUniform = { value: new THREE.Vector3(-0.6, 0.7, 0.4).normalize() };
  private smokeEmitAccum = 0;

  // Live diagnostics counters
  private activeDebrisCount = 0;
  private activeFlipbookCount = 0;
  private activeProjCount = 0;

  constructor(textures: ProceduralTextureSet) {
    const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
      this.geometries.push(g);
      return g;
    };
    const trackMat = <T extends THREE.Material>(m: T): T => {
      this.materials.push(m);
      return m;
    };

    // 1. Ring-Buffer Decal Pool (750 persistent battle craters, scorch, blood, scuffs)
    const decalGeo = trackGeo(new THREE.PlaneGeometry(1, 1));
    decalGeo.rotateX(-Math.PI / 2);
    const decalQuads = new Float32Array(DECAL_RING_CAPACITY * 2);
    const decalAlphas = new Float32Array(DECAL_RING_CAPACITY);
    this.decalQuadAttr = new THREE.InstancedBufferAttribute(decalQuads, 2);
    this.decalAlphaAttr = new THREE.InstancedBufferAttribute(decalAlphas, 1);
    this.decalQuadAttr.setUsage(THREE.DynamicDrawUsage);
    this.decalAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    decalGeo.setAttribute('aDecalQuad', this.decalQuadAttr);
    decalGeo.setAttribute('aDecalAlpha', this.decalAlphaAttr);

    const decalMat = trackMat(createDecalMaterial(textures.decalAtlasMap));
    this.decalMesh = new THREE.InstancedMesh(decalGeo, decalMat, DECAL_RING_CAPACITY);
    this.decalMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.decalMesh.frustumCulled = false;
    for (let i = 0; i < DECAL_RING_CAPACITY; i++) {
      _dummy.position.set(0, -50, 0);
      _dummy.scale.setScalar(0.001);
      _dummy.updateMatrix();
      this.decalMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.root.add(this.decalMesh);

    // 2. Material-Aware Debris & Spark Pool (240 instances)
    this.debrisSlots = Array.from({ length: MAX_DEBRIS }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      life: 0,
      maxLife: 0.4,
      size: 0.12,
      color: 0xffd080,
      bounces: true,
    }));
    const debrisGeo = trackGeo(new THREE.OctahedronGeometry(0.11, 0));
    const debrisMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    this.debrisMesh = new THREE.InstancedMesh(debrisGeo, debrisMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      _dummy.position.set(0, -99, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.debrisMesh.setMatrixAt(i, _dummy.matrix);
      this.debrisMesh.setColorAt(i, _color.setHex(0xffd080));
    }
    this.root.add(this.debrisMesh);

    // 3. Fireball Flipbook Pool (48 billboard quads, additive)
    const quadGeo = trackGeo(new THREE.PlaneGeometry(1, 1));
    const fireData = new Float32Array(MAX_FIRE_FLIPBOOKS * 4);
    this.fireAttr = new THREE.InstancedBufferAttribute(fireData, 4);
    this.fireAttr.setUsage(THREE.DynamicDrawUsage);
    const fireGeo = trackGeo(quadGeo.clone());
    fireGeo.setAttribute('aFlipData', this.fireAttr);
    const fireMat = trackMat(createFlipbookMaterial(textures.fireballFlipbookMap, true, this.sunDirUniform));
    this.fireMesh = new THREE.InstancedMesh(fireGeo, fireMat, MAX_FIRE_FLIPBOOKS);
    this.fireMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.fireMesh.frustumCulled = false;
    this.fireSlots = Array.from({ length: MAX_FIRE_FLIPBOOKS }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      life: 0,
      maxLife: 0.45,
      startScale: 1,
      endScale: 3.2,
      rotZ: 0,
      tint: 0xffffff,
    }));
    for (let i = 0; i < MAX_FIRE_FLIPBOOKS; i++) {
      _dummy.position.set(0, -99, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.fireMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.root.add(this.fireMesh);

    // 4. Sun-Lit Lingering Smoke Flipbook Pool (capped at 36 for overdraw budget)
    const smokeData = new Float32Array(MAX_SMOKE_FLIPBOOKS * 4);
    this.smokeAttr = new THREE.InstancedBufferAttribute(smokeData, 4);
    this.smokeAttr.setUsage(THREE.DynamicDrawUsage);
    const smokeGeo = trackGeo(quadGeo.clone());
    smokeGeo.setAttribute('aFlipData', this.smokeAttr);
    const smokeMat = trackMat(createFlipbookMaterial(textures.smokeFlipbookMap, false, this.sunDirUniform));
    this.smokeMesh = new THREE.InstancedMesh(smokeGeo, smokeMat, MAX_SMOKE_FLIPBOOKS);
    this.smokeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.smokeMesh.frustumCulled = false;
    this.smokeSlots = Array.from({ length: MAX_SMOKE_FLIPBOOKS }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      life: 0,
      maxLife: 1.8,
      startScale: 1.5,
      endScale: 3.8,
      rotZ: 0,
      tint: 0xffffff,
    }));
    for (let i = 0; i < MAX_SMOKE_FLIPBOOKS; i++) {
      _dummy.position.set(0, -99, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.smokeMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.root.add(this.smokeMesh);

    // 5. Layer-1 HDR Emissive Cores (24) & Muzzle Flashes (48)
    const coreGeo = trackGeo(new THREE.IcosahedronGeometry(0.55, 1));
    const coreMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.coreMesh = new THREE.InstancedMesh(coreGeo, coreMat, MAX_EMISSIVE_CORES);
    this.coreMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.coreMesh.frustumCulled = false;
    this.coreSlots = Array.from({ length: MAX_EMISSIVE_CORES }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      life: 0,
      maxLife: 0.1,
      maxScale: 1.8,
      color: 0xffd27a,
    }));
    for (let i = 0; i < MAX_EMISSIVE_CORES; i++) {
      _dummy.position.set(0, -99, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.coreMesh.setMatrixAt(i, _dummy.matrix);
      this.coreMesh.setColorAt(i, _color.setHex(0xffd27a));
    }
    this.root.add(this.coreMesh);

    const muzzleGeo = trackGeo(new THREE.OctahedronGeometry(0.28, 0));
    const muzzleMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    this.muzzleMesh = new THREE.InstancedMesh(muzzleGeo, muzzleMat, MAX_MUZZLE_FLASHES);
    this.muzzleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.muzzleMesh.frustumCulled = false;
    this.muzzleSlots = Array.from({ length: MAX_MUZZLE_FLASHES }, () => ({
      active: false,
      x: 0,
      y: 0,
      z: 0,
      life: 0,
      maxLife: 0.08,
      maxScale: 1.0,
      color: 0xffe48c,
    }));
    for (let i = 0; i < MAX_MUZZLE_FLASHES; i++) {
      _dummy.position.set(0, -99, 0);
      _dummy.scale.setScalar(0.0001);
      _dummy.updateMatrix();
      this.muzzleMesh.setMatrixAt(i, _dummy.matrix);
      this.muzzleMesh.setColorAt(i, _color.setHex(0xffe48c));
    }
    this.root.add(this.muzzleMesh);

    // 6. Transient Point Light Pool (6 fixed lights, zero scene graph mutations)
    for (let i = 0; i < MAX_TRANSIENT_LIGHTS; i++) {
      const light = new THREE.PointLight(0xffaa48, 0, 11, 2);
      light.position.set(0, -30, 0);
      this.root.add(light);
      this.transientLights.push({ light, life: 0, maxLife: 0.22, peakIntensity: 10 });
    }

    // 7. Ground Shockwave Rings
    const swGeo = trackGeo(new THREE.RingGeometry(0.84, 1.0, 28));
    swGeo.rotateX(-Math.PI / 2);
    this.shockwaves = Array.from({ length: MAX_SHOCKWAVES }, () => {
      const mat = trackMat(
        new THREE.MeshBasicMaterial({
          color: 0xffc864,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      const mesh = new THREE.Mesh(swGeo, mat);
      mesh.visible = false;
      mesh.position.y = 0.055;
      this.root.add(mesh);
      return { active: false, life: 0, maxLife: 0.45, maxScale: 4.0, mesh, mat };
    });

    // 8. Pooled Projectiles (Glowing Tracer Bolts + Alchemical Fire Pots + Landing Telegraphs)
    const boltGeo = trackGeo(new THREE.BoxGeometry(0.09, 0.09, 1.25));
    const boltMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
      }),
    );
    this.boltMesh = new THREE.InstancedMesh(boltGeo, boltMat, MAX_PROJECTILE_MESHES);
    this.boltMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.boltMesh.frustumCulled = false;
    this.root.add(this.boltMesh);

    const potGeo = trackGeo(new THREE.SphereGeometry(0.24, 10, 8));
    const potMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b281c,
        emissive: 0xff6218,
        emissiveIntensity: 1.6,
        roughness: 0.45,
      }),
    );
    this.potMesh = new THREE.InstancedMesh(potGeo, potMat, MAX_PROJECTILE_MESHES);
    this.potMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.potMesh.frustumCulled = false;
    this.root.add(this.potMesh);

    const teleGeo = trackGeo(new THREE.RingGeometry(0.86, 1.0, 24));
    teleGeo.rotateX(-Math.PI / 2);
    const teleMat = trackMat(
      new THREE.MeshBasicMaterial({
        color: 0xff6a24,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    this.telegraphRings = Array.from({ length: MAX_TELEGRAPH_RINGS }, () => {
      const m = new THREE.Mesh(teleGeo, teleMat);
      m.visible = false;
      m.position.y = 0.05;
      this.root.add(m);
      return m;
    });
  }

  public getDiagnostics(): VfxDiagnostics {
    return {
      activeDebris: this.activeDebrisCount,
      activeFlipbooks: this.activeFlipbookCount,
      activeDecals: this.decalCount,
      activeProjectiles: this.activeProjCount,
    };
  }

  public stampDecal(kind: DecalKind, x: number, z: number, scale: number, yaw = 0, alpha = 0.88): void {
    const slot = this.decalCursor;
    this.decalCursor = (this.decalCursor + 1) % DECAL_RING_CAPACITY;
    if (this.decalCount < DECAL_RING_CAPACITY) this.decalCount++;

    // Slight Y layering inside courtyard vs forest floor to avoid Z-fighting
    const inCourtyard = Math.abs(x) <= 14.0 && Math.abs(z) <= 14.0;
    const baseY = inCourtyard ? 0.036 : -0.014;
    _dummy.position.set(x, baseY + (slot % 7) * 0.0004, z);
    _dummy.rotation.set(0, yaw, 0);
    _dummy.scale.setScalar(scale);
    _dummy.updateMatrix();
    this.decalMesh.setMatrixAt(slot, _dummy.matrix);

    let col = 0;
    let row = 0;
    if (kind === 'scorch') {
      col = 1;
      row = 0;
    } else if (kind === 'blood') {
      col = 0;
      row = 1;
    } else if (kind === 'scuff') {
      col = 1;
      row = 1;
    }
    this.decalQuadAttr.setXY(slot, col, row);
    this.decalAlphaAttr.setX(slot, alpha);
    this.decalDirty = true;
  }

  public spawnBurst(x: number, y: number, z: number, count: number, colorHex: number, speed = 4.2): void {
    let spawned = 0;
    for (let i = 0; i < MAX_DEBRIS && spawned < count; i++) {
      const slot = this.debrisSlots[i];
      if (!slot.active) {
        const ang = Math.random() * Math.PI * 2;
        const spd = speed * (0.45 + Math.random() * 0.85);
        slot.active = true;
        slot.x = x;
        slot.y = y;
        slot.z = z;
        slot.vx = Math.cos(ang) * spd;
        slot.vy = 1.6 + Math.random() * 3.8;
        slot.vz = Math.sin(ang) * spd;
        slot.life = 0;
        slot.maxLife = 0.28 + Math.random() * 0.34;
        slot.size = 0.65 + Math.random() * 0.9;
        slot.color = colorHex;
        slot.bounces = true;
        spawned++;
      }
    }
  }

  public spawnMuzzleFlash(x: number, y: number, z: number, colorHex: number, scale = 0.8): void {
    for (let i = 0; i < MAX_MUZZLE_FLASHES; i++) {
      const s = this.muzzleSlots[i];
      if (!s.active) {
        s.active = true;
        s.x = x;
        s.y = y;
        s.z = z;
        s.life = 0;
        s.maxLife = 0.085;
        s.maxScale = scale;
        s.color = colorHex;
        return;
      }
    }
  }

  private spawnCoreFlash(x: number, y: number, z: number, maxScale: number, colorHex: number): void {
    for (let i = 0; i < MAX_EMISSIVE_CORES; i++) {
      const s = this.coreSlots[i];
      if (!s.active) {
        s.active = true;
        s.x = x;
        s.y = y;
        s.z = z;
        s.life = 0;
        s.maxLife = 0.11;
        s.maxScale = maxScale;
        s.color = colorHex;
        return;
      }
    }
  }

  private triggerTransientLight(x: number, y: number, z: number, colorHex: number, intensity = 12, duration = 0.24): void {
    const slot = this.transientLights[this.lightCursor];
    this.lightCursor = (this.lightCursor + 1) % MAX_TRANSIENT_LIGHTS;
    slot.light.position.set(x, y, z);
    slot.light.color.setHex(colorHex);
    slot.light.intensity = intensity;
    slot.peakIntensity = intensity;
    slot.life = duration;
    slot.maxLife = duration;
  }

  private spawnFireFlipbook(x: number, y: number, z: number, startScale: number, endScale: number, duration = 0.48): void {
    let chosen: FlipbookSlot | null = null;
    for (let i = 0; i < MAX_FIRE_FLIPBOOKS; i++) {
      if (!this.fireSlots[i].active) {
        chosen = this.fireSlots[i];
        break;
      }
    }
    if (!chosen) chosen = this.fireSlots[0];
    chosen.active = true;
    chosen.x = x;
    chosen.y = y;
    chosen.z = z;
    chosen.vx = (Math.random() - 0.5) * 0.4;
    chosen.vy = 1.1;
    chosen.vz = (Math.random() - 0.5) * 0.4;
    chosen.life = 0;
    chosen.maxLife = duration;
    chosen.startScale = startScale;
    chosen.endScale = endScale;
    chosen.rotZ = Math.random() * Math.PI * 2;
  }

  public spawnSmokeFlipbook(
    x: number,
    y: number,
    z: number,
    startScale: number,
    endScale: number,
    duration = 1.9,
  ): void {
    // Enforce strict overdraw cap by recycling oldest active smoke slot if full
    let chosen: FlipbookSlot | null = null;
    let maxRatio = -1;
    for (let i = 0; i < MAX_SMOKE_FLIPBOOKS; i++) {
      const s = this.smokeSlots[i];
      if (!s.active) {
        chosen = s;
        break;
      }
      const ratio = s.life / s.maxLife;
      if (ratio > maxRatio) {
        maxRatio = ratio;
        chosen = s;
      }
    }
    if (!chosen) return;
    chosen.active = true;
    chosen.x = x;
    chosen.y = y;
    chosen.z = z;
    chosen.vx = (Math.random() - 0.5) * 0.65;
    chosen.vy = 1.15 + Math.random() * 0.65;
    chosen.vz = (Math.random() - 0.5) * 0.65;
    chosen.life = 0;
    chosen.maxLife = duration;
    chosen.startScale = startScale;
    chosen.endScale = endScale;
    chosen.rotZ = Math.random() * Math.PI * 2;
  }

  public spawnShockwave(x: number, z: number, maxRadius: number, colorHex: number, duration = 0.45): void {
    const slot = this.shockwaves.find((s) => !s.active) ?? this.shockwaves[0];
    slot.active = true;
    slot.life = 0;
    slot.maxLife = duration;
    slot.maxScale = maxRadius;
    slot.mesh.position.set(x, 0.055, z);
    slot.mesh.scale.setScalar(maxRadius * 0.25);
    slot.mesh.visible = true;
    slot.mat.color.setHex(colorHex);
    slot.mat.opacity = 0.72;
  }

  public triggerFourLayerExplosion(
    x: number,
    z: number,
    radius: number,
    surface: 'stone' | 'earth' | 'metal',
    isSunFire: boolean,
    frustumHalf: number,
  ): void {
    const microVisible = frustumHalf <= 14.5;
    const coreHex = isSunFire ? 0xfff09a : 0xffaa42;
    const lightHex = isSunFire ? 0xffdd78 : 0xff7724;

    // Layer 1: 1-2 frame bright HDR emissive core + dynamic point light flash + shockwave
    this.spawnCoreFlash(x, 0.85, z, radius * 0.95, coreHex);
    this.triggerTransientLight(x, 1.35, z, lightHex, 13.5, 0.24);
    this.spawnShockwave(x, z, radius * 1.45, lightHex, 0.42);

    // Layer 2: Material-aware directional debris/sparks (culled past macro zoom threshold)
    if (microVisible) {
      const debrisColor = surface === 'stone' ? 0x8f8878 : surface === 'metal' ? 0xffe48c : 0x5c462e;
      this.spawnBurst(x, 0.35, z, 16, debrisColor, 6.2);
      this.spawnBurst(x, 0.55, z, 8, coreHex, 7.6);
    }

    // Layer 3: Fast expanding fireball flipbook
    this.spawnFireFlipbook(x, 0.95, z, radius * 0.7, radius * 1.9, 0.44);

    // Layer 4: Sun-lit lingering smoke plume + persistent ground crater/scorch decal
    this.spawnSmokeFlipbook(x, 1.15, z, radius * 0.78, radius * 2.15, 2.0);
    this.spawnSmokeFlipbook(x + (Math.random() - 0.5) * 0.6, 1.5, z + (Math.random() - 0.5) * 0.6, radius * 0.65, radius * 1.8, 2.3);
    this.stampDecal(isSunFire ? 'scorch' : 'crater', x, z, radius * 1.15, Math.random() * Math.PI * 2, 0.88);
  }

  public consumeSimEvents(events: SimEvent[], frustumHalf: number): void {
    const microVisible = frustumHalf <= 14.5;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      switch (ev.type) {
        case 'hit_enemy':
          if (microVisible) this.spawnBurst(ev.x, 1.05, ev.z, 12, 0xffaa44, 5.0);
          break;
        case 'hit_player':
          if (microVisible) this.spawnBurst(ev.x, 0.95, ev.z, 10, 0xc83a2b, 4.4);
          this.stampDecal('blood', ev.x, ev.z, 0.95, Math.random() * Math.PI * 2, 0.72);
          break;
        case 'unit_hit':
          if (microVisible) this.spawnBurst(ev.x, 0.95, ev.z, 6, 0xb83226, 3.8);
          break;
        case 'unit_ko':
          if (microVisible) this.spawnBurst(ev.x, 0.8, ev.z, 10, 0x8f1f1c, 4.4);
          this.stampDecal('blood', ev.x, ev.z, 1.28, Math.random() * Math.PI * 2, 0.85);
          break;
        case 'footstep_scuff':
          if (microVisible) {
            const yaw = ev.nx !== undefined && ev.nz !== undefined ? Math.atan2(ev.nx, ev.nz) : 0;
            this.stampDecal('scuff', ev.x, ev.z, 0.56, yaw, 0.36);
          }
          break;
        case 'parry_success':
          this.spawnCoreFlash(ev.x, 1.15, ev.z, 1.1, 0xffe88c);
          this.triggerTransientLight(ev.x, 1.4, ev.z, 0xffe47a, 9.0, 0.18);
          if (microVisible) this.spawnBurst(ev.x, 1.15, ev.z, 18, 0xffe47a, 6.8);
          this.spawnShockwave(ev.x, ev.z, 2.8, 0xffe27a, 0.36);
          break;
        case 'block_deflect':
          if (microVisible) this.spawnBurst(ev.x, 1.0, ev.z, 9, 0x99b8d8, 4.2);
          break;
        case 'bolt_fire':
          this.spawnMuzzleFlash(ev.x, 1.15, ev.z, 0xffd27a, 0.9);
          break;
        case 'bolt_impact':
          if (microVisible) this.spawnBurst(ev.x, 0.85, ev.z, 6, 0x9b9484, 3.6);
          break;
        case 'pot_explode':
          this.triggerFourLayerExplosion(ev.x, ev.z, ev.radius ?? 2.35, ev.surface ?? 'stone', false, frustumHalf);
          break;
        case 'sun_blast':
          this.triggerFourLayerExplosion(ev.x, ev.z, ev.radius ?? 2.55, ev.surface ?? 'stone', true, frustumHalf);
          break;
        case 'smoke_deploy':
          this.spawnSmokeFlipbook(ev.x, 1.0, ev.z, 1.8, (ev.radius ?? 3.0) * 1.4, 2.4);
          this.spawnSmokeFlipbook(ev.x + 0.6, 1.3, ev.z - 0.5, 1.5, (ev.radius ?? 3.0) * 1.25, 2.6);
          break;
        case 'boss_slam_impact':
          this.triggerFourLayerExplosion(ev.x, ev.z, ev.radius ?? 3.35, ev.surface ?? 'stone', false, frustumHalf);
          break;
        case 'heal':
        case 'shrine_rest':
          this.spawnBurst(ev.x, 1.0, ev.z, 14, 0xf6c963, 3.2);
          this.spawnShockwave(ev.x, ev.z, 2.4, 0xf8ce62, 0.5);
          break;
        case 'altar_claim':
          this.spawnBurst(ev.x, 1.6, ev.z, 20, 0xffe680, 4.8);
          this.spawnShockwave(ev.x, ev.z, 3.6, 0xffe680, 0.6);
          break;
        case 'boss_ko':
          this.triggerFourLayerExplosion(ev.x, ev.z, 3.4, 'stone', true, frustumHalf);
          break;
      }
    }
  }

  public update(
    dt: number,
    camera: THREE.Camera,
    sunDir: THREE.Vector3,
    projectiles: readonly SimProjectile[],
    smokeClouds: readonly SmokeCloud[],
    frustumHalf: number,
  ): void {
    this.sunDirUniform.value.copy(sunDir).normalize();
    _camQuat.copy(camera.quaternion);

    // Emit periodic smoke flipbook puffs for active smoke screens (respecting overdraw cap)
    this.smokeEmitAccum += dt;
    if (this.smokeEmitAccum >= 0.42) {
      this.smokeEmitAccum = 0;
      for (let i = 0; i < smokeClouds.length; i++) {
        const s = smokeClouds[i];
        if (!s.active) continue;
        this.spawnSmokeFlipbook(
          s.x + (Math.random() - 0.5) * s.radius * 0.7,
          0.95,
          s.z + (Math.random() - 0.5) * s.radius * 0.7,
          1.9,
          s.radius * 1.45,
          1.8,
        );
      }
    }

    // Flush decal ring buffer updates
    if (this.decalDirty) {
      this.decalDirty = false;
      this.decalMesh.instanceMatrix.needsUpdate = true;
      this.decalQuadAttr.needsUpdate = true;
      this.decalAlphaAttr.needsUpdate = true;
    }

    // Update transient lights
    for (let i = 0; i < MAX_TRANSIENT_LIGHTS; i++) {
      const tl = this.transientLights[i];
      if (tl.life <= 0) {
        tl.light.intensity = 0;
        continue;
      }
      tl.life = Math.max(0, tl.life - dt);
      const t = tl.life / tl.maxLife;
      tl.light.intensity = tl.peakIntensity * t * t;
    }

    // Update debris
    let debrisActive = 0;
    let debrisChanged = false;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const s = this.debrisSlots[i];
      if (!s.active) continue;
      debrisChanged = true;
      s.life += dt;
      if (s.life >= s.maxLife) {
        s.active = false;
        _dummy.position.set(0, -99, 0);
        _dummy.scale.setScalar(0.0001);
        _dummy.updateMatrix();
        this.debrisMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }
      debrisActive++;
      s.vy -= 12.5 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      if (s.bounces && s.y < 0.06) {
        s.y = 0.06;
        s.vy = Math.abs(s.vy) * 0.36;
        s.vx *= 0.65;
        s.vz *= 0.65;
      }
      const fade = 1 - s.life / s.maxLife;
      _dummy.position.set(s.x, s.y, s.z);
      _dummy.rotation.set(s.life * 8, s.life * 5, 0);
      _dummy.scale.setScalar(s.size * fade);
      _dummy.updateMatrix();
      this.debrisMesh.setMatrixAt(i, _dummy.matrix);
      this.debrisMesh.setColorAt(i, _color.setHex(s.color));
    }
    this.activeDebrisCount = debrisActive;
    if (debrisChanged) {
      this.debrisMesh.instanceMatrix.needsUpdate = true;
      if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
    }

    // Update fireball flipbooks
    let flipActive = 0;
    let fireChanged = false;
    for (let i = 0; i < MAX_FIRE_FLIPBOOKS; i++) {
      const f = this.fireSlots[i];
      if (!f.active) continue;
      fireChanged = true;
      f.life += dt;
      if (f.life >= f.maxLife) {
        f.active = false;
        _dummy.position.set(0, -99, 0);
        _dummy.scale.setScalar(0.0001);
        _dummy.updateMatrix();
        this.fireMesh.setMatrixAt(i, _dummy.matrix);
        this.fireAttr.setXYZW(i, 0, 0, 1, 0);
        continue;
      }
      flipActive++;
      const t = f.life / f.maxLife;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += f.vz * dt;
      const sc = THREE.MathUtils.lerp(f.startScale, f.endScale, Math.pow(t, 0.6));
      _dummy.position.set(f.x, f.y, f.z);
      _dummy.quaternion.copy(_camQuat);
      _euler.setFromQuaternion(_dummy.quaternion);
      _euler.z += f.rotZ;
      _dummy.quaternion.setFromEuler(_euler);
      _dummy.scale.setScalar(sc);
      _dummy.updateMatrix();
      this.fireMesh.setMatrixAt(i, _dummy.matrix);
      this.fireAttr.setXYZW(i, Math.min(15, Math.floor(t * 16)), 1 - t * 0.65, 2.2, 0);
    }
    if (fireChanged) {
      this.fireMesh.instanceMatrix.needsUpdate = true;
      this.fireAttr.needsUpdate = true;
    }

    // Update smoke flipbooks
    let smokeChanged = false;
    for (let i = 0; i < MAX_SMOKE_FLIPBOOKS; i++) {
      const s = this.smokeSlots[i];
      if (!s.active) continue;
      smokeChanged = true;
      s.life += dt;
      if (s.life >= s.maxLife) {
        s.active = false;
        _dummy.position.set(0, -99, 0);
        _dummy.scale.setScalar(0.0001);
        _dummy.updateMatrix();
        this.smokeMesh.setMatrixAt(i, _dummy.matrix);
        this.smokeAttr.setXYZW(i, 0, 0, 1, 0);
        continue;
      }
      flipActive++;
      const t = s.life / s.maxLife;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      const sc = THREE.MathUtils.lerp(s.startScale, s.endScale, Math.pow(t, 0.55));
      const alpha = Math.sin(Math.min(1, t * 4.0) * Math.PI * 0.5) * (1 - Math.pow(t, 1.4)) * 0.78;
      _dummy.position.set(s.x, s.y, s.z);
      _dummy.quaternion.copy(_camQuat);
      _euler.setFromQuaternion(_dummy.quaternion);
      _euler.z += s.rotZ + t * 0.35;
      _dummy.quaternion.setFromEuler(_euler);
      _dummy.scale.setScalar(sc);
      _dummy.updateMatrix();
      this.smokeMesh.setMatrixAt(i, _dummy.matrix);
      this.smokeAttr.setXYZW(i, Math.min(15, Math.floor(t * 16)), alpha, 1.0, 0);
    }
    this.activeFlipbookCount = flipActive;
    if (smokeChanged) {
      this.smokeMesh.instanceMatrix.needsUpdate = true;
      this.smokeAttr.needsUpdate = true;
    }

    // Update HDR cores & muzzle flashes
    let coreChanged = false;
    for (let i = 0; i < MAX_EMISSIVE_CORES; i++) {
      const c = this.coreSlots[i];
      if (!c.active) continue;
      coreChanged = true;
      c.life += dt;
      if (c.life >= c.maxLife) {
        c.active = false;
        _dummy.position.set(0, -99, 0);
        _dummy.scale.setScalar(0.0001);
        _dummy.updateMatrix();
        this.coreMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }
      const p = c.life / c.maxLife;
      _dummy.position.set(c.x, c.y, c.z);
      _dummy.rotation.set(0, p * 3.0, 0);
      _dummy.scale.setScalar(c.maxScale * Math.sin(p * Math.PI));
      _dummy.updateMatrix();
      this.coreMesh.setMatrixAt(i, _dummy.matrix);
      this.coreMesh.setColorAt(i, _color.setHex(c.color).multiplyScalar(2.4));
    }
    if (coreChanged) {
      this.coreMesh.instanceMatrix.needsUpdate = true;
      if (this.coreMesh.instanceColor) this.coreMesh.instanceColor.needsUpdate = true;
    }

    let muzChanged = false;
    for (let i = 0; i < MAX_MUZZLE_FLASHES; i++) {
      const m = this.muzzleSlots[i];
      if (!m.active) continue;
      muzChanged = true;
      m.life += dt;
      if (m.life >= m.maxLife) {
        m.active = false;
        _dummy.position.set(0, -99, 0);
        _dummy.scale.setScalar(0.0001);
        _dummy.updateMatrix();
        this.muzzleMesh.setMatrixAt(i, _dummy.matrix);
        continue;
      }
      const p = m.life / m.maxLife;
      _dummy.position.set(m.x, m.y, m.z);
      _dummy.rotation.set(p * 4, p * 6, 0);
      _dummy.scale.setScalar(m.maxScale * (1 - p));
      _dummy.updateMatrix();
      this.muzzleMesh.setMatrixAt(i, _dummy.matrix);
      this.muzzleMesh.setColorAt(i, _color.setHex(m.color).multiplyScalar(2.1));
    }
    if (muzChanged) {
      this.muzzleMesh.instanceMatrix.needsUpdate = true;
      if (this.muzzleMesh.instanceColor) this.muzzleMesh.instanceColor.needsUpdate = true;
    }

    // Update shockwaves
    for (let i = 0; i < MAX_SHOCKWAVES; i++) {
      const sw = this.shockwaves[i];
      if (!sw.active) continue;
      sw.life += dt;
      if (sw.life >= sw.maxLife) {
        sw.active = false;
        sw.mesh.visible = false;
      } else {
        const p = sw.life / sw.maxLife;
        sw.mesh.scale.setScalar(THREE.MathUtils.lerp(sw.maxScale * 0.22, sw.maxScale, p));
        sw.mat.opacity = 0.72 * (1 - p);
      }
    }

    // Sync active projectiles (glowing tracers + ballistic fire pots + telegraph rings)
    let boltCount = 0;
    let potCount = 0;
    let ringIdx = 0;
    for (let i = 0; i < projectiles.length && i < MAX_PROJECTILE_MESHES; i++) {
      const pr = projectiles[i];
      if (!pr.active) continue;

      if (pr.kind === 'fire_pot' || pr.kind === 'smoke_flask') {
        _dummy.position.set(pr.x, pr.y, pr.z);
        _dummy.rotation.set(pr.life * 7, pr.life * 5, 0);
        _dummy.scale.setScalar(pr.kind === 'smoke_flask' ? 0.85 : 1.05);
        _dummy.updateMatrix();
        this.potMesh.setMatrixAt(potCount, _dummy.matrix);
        potCount++;

        if (pr.kind === 'fire_pot' && ringIdx < MAX_TELEGRAPH_RINGS) {
          const ring = this.telegraphRings[ringIdx++];
          ring.visible = true;
          ring.position.set(pr.targetX, 0.055, pr.targetZ);
          const pulse = 0.82 + Math.sin(pr.life * 18) * 0.12;
          ring.scale.setScalar(pr.splashRadius * pulse);
        }
      } else {
        // Crossbow bolt or Sun-Fire bolt glowing tracer
        const yaw = Math.atan2(pr.vx, pr.vz);
        const tracerLen = pr.kind === 'sun_bolt' ? 1.55 : frustumHalf > 14 ? 1.35 : 0.95;
        _dummy.position.set(pr.x, pr.y, pr.z);
        _dummy.rotation.set(0, yaw, 0);
        _dummy.scale.set(
          pr.kind === 'sun_bolt' ? 1.85 : 1.0,
          pr.kind === 'sun_bolt' ? 1.85 : 1.0,
          tracerLen,
        );
        _dummy.updateMatrix();
        this.boltMesh.setMatrixAt(boltCount, _dummy.matrix);
        _color.setHex(pr.kind === 'sun_bolt' ? 0xffd260 : 0xffe4a4).multiplyScalar(pr.kind === 'sun_bolt' ? 2.6 : 1.9);
        this.boltMesh.setColorAt(boltCount, _color);
        boltCount++;
      }
    }
    this.boltMesh.count = boltCount;
    this.boltMesh.instanceMatrix.needsUpdate = true;
    if (this.boltMesh.instanceColor) this.boltMesh.instanceColor.needsUpdate = true;

    this.potMesh.count = potCount;
    this.potMesh.instanceMatrix.needsUpdate = true;

    for (let i = ringIdx; i < MAX_TELEGRAPH_RINGS; i++) {
      this.telegraphRings[i].visible = false;
    }
    this.activeProjCount = boltCount + potCount;
  }

  public markAllNeedsUpdate(): void {
    this.decalMesh.instanceMatrix.needsUpdate = true;
    this.decalQuadAttr.needsUpdate = true;
    this.decalAlphaAttr.needsUpdate = true;
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    this.fireMesh.instanceMatrix.needsUpdate = true;
    this.smokeMesh.instanceMatrix.needsUpdate = true;
    this.coreMesh.instanceMatrix.needsUpdate = true;
    this.muzzleMesh.instanceMatrix.needsUpdate = true;
    this.boltMesh.instanceMatrix.needsUpdate = true;
    this.potMesh.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.geometries.forEach((g) => g.dispose());
    this.materials.forEach((m) => m.dispose());
  }
}
