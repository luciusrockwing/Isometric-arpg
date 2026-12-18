import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CIRCLE_OBSTACLES, PARAPET_SPECS, WORLD_CONSTANTS } from '../sim/worldLayout';
import type { QualityPreset } from '../sim/types';
import type { ProceduralTextureSet } from './textures';

export interface WorldVisualHandles {
  root: THREE.Group;
  shrineFlameGroup: THREE.Group;
  shrineLight: THREE.PointLight;
  altarRelicGroup: THREE.Group;
  altarLight: THREE.PointLight;
  foliageMeshes: THREE.Object3D[];
  setWorldDetail: (detail: QualityPreset) => void;
  setZoomDetail: (frustumHalf: number) => void;
  setShadowsEnabled: (enabled: boolean) => void;
  update: (
    elapsed: number,
    shrineLit: boolean,
    altarClaimed: boolean,
    nightFactor: number,
    sunsetFactor?: number,
  ) => void;
  dispose: () => void;
}

function seeded(n: number): number {
  const s = Math.sin(n * 91.3458) * 47453.5453;
  return s - Math.floor(s);
}

type WindMode = 'bottom' | 'top' | 'canopy';

function applyWindShader(
  mat: THREE.MeshStandardMaterial,
  windUniform: { value: number },
  mode: WindMode,
  amplitude: number,
): void {
  mat.customProgramCacheKey = () => `thornwake-wind-${mode}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = windUniform;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
      uniform float uWindTime;`,
    );

    const weightExpr =
      mode === 'top'
        ? '(1.0 - uv.y)'
        : mode === 'canopy'
          ? '(0.25 + 0.75 * uv.y)'
          : 'uv.y';

    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `vec4 mvPosition = vec4( transformed, 1.0 );
      #ifdef USE_BATCHING
        mvPosition = batchingMatrix * mvPosition;
      #endif
      #ifdef USE_INSTANCING
        mvPosition = instanceMatrix * mvPosition;
      #endif
      float wFactor = ${weightExpr};
      float wPhase = uWindTime * 1.9 + mvPosition.x * 0.45 + mvPosition.z * 0.33;
      mvPosition.x += sin(wPhase) * ${amplitude.toFixed(4)} * wFactor;
      mvPosition.z += cos(wPhase * 0.81) * ${(amplitude * 0.72).toFixed(4)} * wFactor;
      mvPosition = modelViewMatrix * mvPosition;
      gl_Position = projectionMatrix * mvPosition;`,
    );
  };
}

function applyTrailFeatherShader(
  mat: THREE.MeshStandardMaterial,
  radialCircle = false,
): void {
  mat.customProgramCacheKey = () => (radialCircle ? 'thornwake-dirt-circle' : 'thornwake-dirt-trail');
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFeatherUv;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvFeatherUv = uv;');

    const maskGlsl = radialCircle
      ? `float d = length(vFeatherUv - vec2(0.5)) * 2.0;
         float edgeNoise = sin(vFeatherUv.x * 26.0) * 0.04 + cos(vFeatherUv.y * 23.0) * 0.04;
         diffuseColor.a *= (1.0 - smoothstep(0.45, 0.96, d + edgeNoise));`
      : `float edgeNoise = sin(vFeatherUv.y * 22.0) * 0.045 + cos(vFeatherUv.x * 19.0) * 0.025;
         float mx = smoothstep(0.02, 0.30, vFeatherUv.x + edgeNoise) * smoothstep(0.98, 0.70, vFeatherUv.x - edgeNoise);
         float my = smoothstep(0.02, 0.16, vFeatherUv.y) * smoothstep(0.98, 0.84, vFeatherUv.y);
         diffuseColor.a *= mx * my;`;

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vFeatherUv;')
      .replace('#include <alphatest_fragment>', `${maskGlsl}\n#include <alphatest_fragment>`);
  };
}

/**
 * Injects world-space vertical weathering onto masonry & pillars:
 * damp mossy ground AO near y < 0.85m and subtle sunlit ochre crest highlights above 3.0m.
 */
function applyStoneWeatheringShader(mat: THREE.MeshStandardMaterial): void {
  mat.customProgramCacheKey = () => 'thornwake-stone-weather';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vStoneWorldPos;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 swPos = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          swPos = instanceMatrix * swPos;
        #endif
        swPos = modelMatrix * swPos;
        vStoneWorldPos = swPos.xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vStoneWorldPos;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float footMoss = 1.0 - smoothstep(0.0, 0.95, vStoneWorldPos.y);
        float noiseBand = sin(vStoneWorldPos.x * 2.7 + vStoneWorldPos.z * 2.3) * 0.5 + 0.5;
        vec3 dampMossCol = vec3(0.24, 0.30, 0.16);
        diffuseColor.rgb = mix(diffuseColor.rgb, dampMossCol, footMoss * (0.34 + 0.22 * noiseBand));
        float crestSun = smoothstep(2.6, 4.6, vStoneWorldPos.y);
        diffuseColor.rgb *= mix(1.0, 1.09, crestSun);`,
      );
  };
}

/**
 * Breaks up repeating courtyard flagstone UVs with macro stone tonal drift,
 * edge moss encroachment near walls, and weathered mineral staining.
 */
function applyFlagstonePatinaShader(mat: THREE.MeshStandardMaterial): void {
  mat.customProgramCacheKey = () => 'thornwake-flagstone-patina';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTileWorldPos;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 twPos = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          twPos = instanceMatrix * twPos;
        #endif
        twPos = modelMatrix * twPos;
        vTileWorldPos = twPos.xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTileWorldPos;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float macroA = sin(vTileWorldPos.x * 0.37 + vTileWorldPos.z * 0.29) * cos(vTileWorldPos.x * 0.21 - vTileWorldPos.z * 0.43);
        float macroB = sin(vTileWorldPos.x * 1.15 - vTileWorldPos.z * 0.95) * 0.5 + 0.5;
        vec3 warmStone = vec3(1.07, 1.01, 0.90);
        vec3 coolStone = vec3(0.86, 0.90, 0.94);
        diffuseColor.rgb *= mix(coolStone, warmStone, clamp(macroA * 0.5 + 0.5, 0.0, 1.0));
        diffuseColor.rgb *= (0.87 + 0.20 * macroB);

        // Creeping moss & damp earth near outer courtyard walls (|x| or |z| > 9.6)
        float edgeDist = max(abs(vTileWorldPos.x), abs(vTileWorldPos.z));
        float inCourtyard = step(edgeDist, 14.3);
        float edgeFactor = smoothstep(9.5, 13.5, edgeDist) * inCourtyard;
        float mossPatch = smoothstep(0.28, 0.82, sin(vTileWorldPos.x * 1.45) * cos(vTileWorldPos.z * 1.55) * 0.5 + 0.5);
        vec3 lichenMoss = vec3(0.25, 0.32, 0.16);
        diffuseColor.rgb = mix(diffuseColor.rgb, lichenMoss, edgeFactor * mossPatch * 0.62);

        // Subtle battle-worn dark patina ring surrounding central sanctum dais
        float centerDist = length(vTileWorldPos.xz);
        float arenaWear = smoothstep(3.0, 5.8, centerDist) * (1.0 - smoothstep(5.8, 8.6, centerDist));
        diffuseColor.rgb *= (1.0 - arenaWear * 0.09);`,
      );
  };
}

/**
 * Multi-layer terrain splat mask blending damp loam, worn ochre earth, and mossy hollows.
 */
function applyForestSplatShader(mat: THREE.MeshStandardMaterial): void {
  mat.customProgramCacheKey = () => 'thornwake-forest-splat';
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vForestWorldPos;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vec4 fwPos = modelMatrix * vec4(transformed, 1.0);
        vForestWorldPos = fwPos.xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vForestWorldPos;')
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float splatLow = sin(vForestWorldPos.x * 0.24 + vForestWorldPos.z * 0.19) * cos(vForestWorldPos.x * 0.17 - vForestWorldPos.z * 0.29);
        float splatFine = sin(vForestWorldPos.x * 0.92 - vForestWorldPos.z * 0.78) * 0.5 + 0.5;
        vec3 dampEarth = vec3(0.24, 0.22, 0.16);
        vec3 wornOchre = vec3(0.45, 0.37, 0.23);
        float dampMask = smoothstep(0.18, 0.78, splatLow * 0.5 + 0.5);
        float wornMask = smoothstep(0.55, 0.92, splatFine) * (1.0 - dampMask * 0.65);
        diffuseColor.rgb = mix(diffuseColor.rgb, dampEarth, dampMask * 0.34);
        diffuseColor.rgb = mix(diffuseColor.rgb, wornOchre, wornMask * 0.28);`,
      );
  };
}

function createFlameShaderMaterial(timeUniform: { value: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uBoost: { value: 1.0 },
    },
    vertexShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float h = uv.y;
        float sway = sin(uTime * 6.5 + h * 4.5 + pos.x * 3.0) * 0.085 * h * h;
        float flutter = cos(uTime * 11.2 - h * 6.0) * 0.04 * h;
        pos.x += sway + flutter;
        pos.z += cos(uTime * 5.8 + h * 4.0) * 0.06 * h * h;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uBoost;
      varying vec2 vUv;
      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float vnoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }
      void main() {
        vec2 uv = vUv;
        float centerDist = abs(uv.x - 0.5) * 2.0;
        float taper = mix(0.88, 0.08, pow(uv.y, 0.82));
        float n1 = vnoise(vec2(uv.x * 4.5, uv.y * 5.0 - uTime * 3.8));
        float n2 = vnoise(vec2(uv.x * 9.0 + 3.1, uv.y * 8.5 - uTime * 6.4));
        float turb = n1 * 0.65 + n2 * 0.35;
        float shape = smoothstep(taper, taper * 0.25, centerDist - (turb - 0.5) * 0.36);
        float verticalFade = smoothstep(0.0, 0.14, uv.y) * (1.0 - smoothstep(0.62, 1.0, uv.y + (turb - 0.5) * 0.22));
        float alpha = clamp(shape * verticalFade * 1.25, 0.0, 1.0);
        if (alpha < 0.04) discard;
        vec3 outerCol = vec3(0.92, 0.24, 0.04);
        vec3 midCol = vec3(1.0, 0.62, 0.14);
        vec3 coreCol = vec3(1.0, 0.94, 0.68);
        float heat = clamp((1.0 - uv.y * 0.85) * (1.0 - centerDist * 0.7) + turb * 0.22, 0.0, 1.0);
        vec3 col = mix(outerCol, midCol, smoothstep(0.18, 0.55, heat));
        col = mix(col, coreCol, smoothstep(0.58, 0.92, heat));
        gl_FragColor = vec4(col * uBoost, alpha * 0.92);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

function createSunbeamShaderMaterial(timeUniform: { value: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uColor: { value: new THREE.Color(0xffdfa0) },
      uOpacity: { value: 0.18 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vViewNormal;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vViewNormal;
      void main() {
        // Orthographic camera views along -Z in view space, so view direction is (0, 0, 1)
        float fresnel = pow(abs(normalize(vViewNormal).z), 1.15);
        float yFade = smoothstep(0.0, 0.26, vUv.y) * smoothstep(1.0, 0.22, vUv.y);
        float streak = 0.76 + 0.24 * sin(vUv.x * 18.8495 + uTime * 0.45) * cos(vUv.y * 4.0 - uTime * 0.28);
        float a = fresnel * yFade * streak * uOpacity;
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

function createMistShaderMaterial(timeUniform: { value: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uColor: { value: new THREE.Color(0xb8cbb8) },
      uOpacity: { value: 0.14 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() {
        float d = length(vUv - vec2(0.5)) * 2.0;
        float radial = 1.0 - smoothstep(0.18, 0.98, d);
        float wisp = 0.72 + 0.28 * sin(vUv.x * 9.0 + uTime * 0.38) * cos(vUv.y * 8.0 - uTime * 0.28);
        float a = radial * wisp * uOpacity;
        if (a < 0.005) discard;
        gl_FragColor = vec4(uColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * Builds a tapered organic tube along a 3D spline by scaling cross-section vertices
 * from rStart (at t=0) to rEnd (at t=1) relative to the centerline point.
 */
function createTaperedTubeGeo(
  curve: THREE.CatmullRomCurve3,
  tubularSegments: number,
  rStart: number,
  rEnd: number,
  radialSegments: number,
): THREE.BufferGeometry {
  const geo = new THREE.TubeGeometry(curve, tubularSegments, 1.0, radialSegments, false);
  const pos = geo.attributes.position;
  const ringStride = radialSegments + 1;
  const center = new THREE.Vector3();
  const v = new THREE.Vector3();

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    curve.getPointAt(t, center);
    const radius = rStart + (rEnd - rStart) * Math.pow(t, 0.85);
    for (let j = 0; j < ringStride; j++) {
      const idx = i * ringStride + j;
      v.fromBufferAttribute(pos, idx);
      v.sub(center).multiplyScalar(radius).add(center);
      pos.setXYZ(idx, v.x, v.y, v.z);
    }
  }
  geo.computeVertexNormals();
  return geo.toNonIndexed();
}

function createGnarledTreeTrunkGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // Main crooked oak trunk
  const mainCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.08, 0),
    new THREE.Vector3(0.08, 1.15, -0.05),
    new THREE.Vector3(-0.07, 2.55, 0.08),
    new THREE.Vector3(0.06, 3.85, -0.06),
    new THREE.Vector3(0.14, 4.95, 0.04),
  ]);
  parts.push(createTaperedTubeGeo(mainCurve, 12, 0.44, 0.12, 8));

  // Four spreading root flares anchoring trunk into earth
  for (let r = 0; r < 4; r++) {
    const ang = r * (Math.PI * 0.5) + 0.38;
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const rootCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(dx * 0.14, 0.72, dz * 0.14),
      new THREE.Vector3(dx * 0.44, 0.18, dz * 0.44),
      new THREE.Vector3(dx * 0.74, -0.06, dz * 0.74),
    ]);
    parts.push(createTaperedTubeGeo(rootCurve, 5, 0.18, 0.06, 6));
  }

  // Five diverging primary boughs + twigs (visible inside airy leaf cards)
  const limbs: Array<{ pts: Array<[number, number, number]>; r0: number; r1: number }> = [
    {
      pts: [
        [0.02, 2.65, 0.04],
        [0.85, 3.35, 0.55],
        [1.75, 4.05, 0.95],
        [2.25, 4.45, 1.15],
      ],
      r0: 0.17,
      r1: 0.04,
    },
    {
      pts: [
        [-0.04, 2.95, 0.05],
        [-0.92, 3.62, -0.45],
        [-1.82, 4.28, -0.82],
        [-2.22, 4.68, -1.05],
      ],
      r0: 0.16,
      r1: 0.04,
    },
    {
      pts: [
        [0.02, 3.25, -0.02],
        [0.52, 4.0, -0.85],
        [1.05, 4.7, -1.55],
        [1.45, 5.15, -1.9],
      ],
      r0: 0.14,
      r1: 0.035,
    },
    {
      pts: [
        [-0.02, 3.45, 0.02],
        [-0.56, 4.15, 0.88],
        [-1.12, 4.82, 1.52],
        [-1.48, 5.25, 1.85],
      ],
      r0: 0.14,
      r1: 0.035,
    },
    {
      pts: [
        [0.08, 4.1, 0.0],
        [-0.18, 4.85, 0.28],
        [-0.42, 5.55, 0.45],
      ],
      r0: 0.11,
      r1: 0.035,
    },
  ];

  for (const limb of limbs) {
    const curve = new THREE.CatmullRomCurve3(limb.pts.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
    parts.push(createTaperedTubeGeo(curve, 8, limb.r0, limb.r1, 6));
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged;
}

function createCurvedLeafCardGeo(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(2.1, 2.0, 3, 3);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    // Gentle dome bow so intersecting cards show 3D volume from isometric elevation
    const bend = -0.24 * (x * x + y * y * 0.7);
    pos.setZ(i, bend);
  }
  geo.computeVertexNormals();
  return geo;
}

function createGrassTuftGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const bladeCount = 4;

  for (let b = 0; b < bladeCount; b++) {
    const yaw = (b / bladeCount) * Math.PI * 2 + 0.3;
    const tilt = 0.18 + (b % 2) * 0.11;
    const h = 0.42 + (b % 3) * 0.09;
    const w0 = 0.052;
    const ox = Math.cos(yaw) * 0.06;
    const oz = Math.sin(yaw) * 0.06;

    const segs = 3;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const hw = w0 * (1 - t * 0.92);
      const bend = t * t * tilt;
      const py = t * h;
      const cx = ox + cosY * bend;
      const cz = oz + sinY * bend;
      const px = -sinY * hw;
      const pz = cosY * hw;

      positions.push(cx - px, py, cz - pz, cx + px, py, cz + pz);
      normals.push(cosY * 0.3, 0.95, sinY * 0.3, cosY * 0.3, 0.95, sinY * 0.3);
      uvs.push(0, t, 1, t);

      // Rich root-to-tip ambient occlusion gradient so blades anchor cleanly in moss
      const rootDark = 0.28 + t * 0.72;
      colors.push(rootDark * 0.9, rootDark * 1.02, rootDark * 0.68);
      colors.push(rootDark * 0.9, rootDark * 1.02, rootDark * 0.68);

      if (s < segs) {
        const i0 = s * 2;
        indices.push(i0, i0 + 1, i0 + 2, i0 + 1, i0 + 3, i0 + 2);
      }
    }

    const bladeGeo = new THREE.BufferGeometry();
    bladeGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    bladeGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    bladeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    bladeGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    bladeGeo.setIndex(indices);
    parts.push(bladeGeo.toNonIndexed());
    bladeGeo.dispose();
  }

  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged;
}

function createFernRosetteGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const frondCount = 5;
  for (let i = 0; i < frondCount; i++) {
    const p = new THREE.PlaneGeometry(1.18, 1.02, 2, 3);
    p.translate(0, 0.48, 0);
    const pos = p.attributes.position;
    for (let v = 0; v < pos.count; v++) {
      const y = pos.getY(v);
      // Graceful outward arch: rises gently then droops at tip
      const arch = Math.sin((y / 1.0) * Math.PI) * 0.16 - y * y * 0.12;
      pos.setZ(v, arch);
    }
    // Splay outward low to the forest floor (0.88 - 1.12 rad from vertical) instead of cupping upward
    p.rotateX(0.92 + (i % 2) * 0.18);
    p.rotateY((i / frondCount) * Math.PI * 2 + (i % 2) * 0.22);
    p.computeVertexNormals();
    parts.push(p.toNonIndexed());
    p.dispose();
  }
  const merged = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return merged;
}

function createFlutedPillarGeo(rTop: number, rBot: number, height: number): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(rTop, rBot, height, 24, 3);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r > 0.2) {
      const ang = Math.atan2(z, x);
      const flute = Math.pow(Math.max(0, Math.sin(ang * 12)), 1.6);
      const vertFade = 1 - Math.pow(Math.abs(y) / (height * 0.5), 4);
      const scale = 1 - flute * 0.065 * Math.max(0, vertFade);
      pos.setX(i, x * scale);
      pos.setZ(i, z * scale);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

function createSculptedBoulderGeo(): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1.0, 2);
  const pos = geo.attributes.position;
  const tmp = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    tmp.fromBufferAttribute(pos, i);
    // Stratified angular granite displacement with natural fracture ledges
    const strata = Math.sin(tmp.y * 5.2 + tmp.x * 1.8) * 0.1;
    const ridge =
      Math.abs(Math.sin(tmp.x * 2.6 + tmp.z * 2.0)) * 0.24 +
      Math.cos(tmp.z * 3.3 - tmp.x * 2.1) * 0.14 +
      strata;
    tmp.multiplyScalar(0.86 + ridge);
    if (tmp.y < -0.15) tmp.y *= 0.5;
    if (tmp.y > 0.52) tmp.y = 0.52 + (tmp.y - 0.52) * 0.28;
    pos.setXYZ(i, tmp.x, tmp.y, tmp.z);
  }

  geo.computeVertexNormals();

  const fPos = geo.attributes.position;
  const fNrm = geo.attributes.normal;
  const colors = new Float32Array(fPos.count * 3);
  for (let i = 0; i < fPos.count; i++) {
    const ny = fNrm.getY(i);
    const py = fPos.getY(i);
    const topMoss = THREE.MathUtils.clamp(ny * 0.78 + (py + 0.05) * 0.3, 0, 1);
    colors[i * 3] = THREE.MathUtils.lerp(0.88, 0.56, topMoss);
    colors[i * 3 + 1] = THREE.MathUtils.lerp(0.86, 0.7, topMoss);
    colors[i * 3 + 2] = THREE.MathUtils.lerp(0.8, 0.42, topMoss);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

export function buildProceduralWorld(textures: ProceduralTextureSet): WorldVisualHandles {
  const root = new THREE.Group();
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const foliageMeshes: THREE.Object3D[] = [];
  const windUniform = { value: 0 };

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  // =========================================================================
  // Shared PBR Materials (Normal + Roughness + Botanical Alpha Cutouts)
  // =========================================================================
  const tileMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf7f3ea,
      map: textures.stoneTileMap,
      normalMap: textures.stoneTileNormal,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: textures.stoneTileRough,
      roughness: 0.9,
      metalness: 0.02,
      envMapIntensity: 0.34,
    }),
  );
  applyFlagstonePatinaShader(tileMat);

  const mortarBedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b382b,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.2,
    }),
  );

  const wallMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf4efe4,
      map: textures.wallStoneMap,
      normalMap: textures.wallStoneNormal,
      normalScale: new THREE.Vector2(1.35, 1.35),
      roughnessMap: textures.wallStoneRough,
      roughness: 0.92,
      metalness: 0.02,
      envMapIntensity: 0.3,
    }),
  );
  applyStoneWeatheringShader(wallMat);

  const boulderMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: textures.boulderMap,
      vertexColors: true,
      normalMap: textures.wallStoneNormal,
      normalScale: new THREE.Vector2(1.2, 1.2),
      roughness: 0.9,
      metalness: 0.03,
      envMapIntensity: 0.25,
    }),
  );

  const forestGroundMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf2eedc,
      map: textures.forestGroundMap,
      normalMap: textures.forestGroundNormal,
      normalScale: new THREE.Vector2(1.05, 1.05),
      roughnessMap: textures.forestGroundRough,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.32,
    }),
  );
  applyForestSplatShader(forestGroundMat);

  const dirtTrailMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf8efde,
      map: textures.dirtTrailMap,
      normalMap: textures.dirtTrailNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.3,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  applyTrailFeatherShader(dirtTrailMat, false);

  const dirtClearingMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf8efde,
      map: textures.dirtTrailMap,
      normalMap: textures.dirtTrailNormal,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.3,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  applyTrailFeatherShader(dirtClearingMat, true);

  const barkMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xf2ebe2,
      map: textures.barkMap,
      normalMap: textures.barkNormal,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughness: 0.95,
      metalness: 0.02,
      envMapIntensity: 0.32,
    }),
  );

  const leafMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdce4c4,
      map: textures.leafAtlasMap,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.84,
      metalness: 0.0,
      envMapIntensity: 0.34,
    }),
  );
  applyWindShader(leafMat, windUniform, 'canopy', 0.055);

  const grassMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x768942,
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.32,
    }),
  );
  applyWindShader(grassMat, windUniform, 'bottom', 0.07);

  const fernMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdce4ca,
      map: textures.fernAtlasMap,
      alphaTest: 0.38,
      side: THREE.DoubleSide,
      roughness: 0.86,
      metalness: 0.0,
      envMapIntensity: 0.34,
    }),
  );
  applyWindShader(fernMat, windUniform, 'bottom', 0.045);

  const vineMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdde6ca,
      map: textures.vineAtlasMap,
      alphaTest: 0.38,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.34,
    }),
  );
  applyWindShader(vineMat, windUniform, 'top', 0.04);

  const mossMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x445427,
      map: textures.boulderMap,
      normalMap: textures.forestGroundNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.25,
    }),
  );

  const aoDiscMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.contactShadowMap,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    }),
  );

  const castDecalMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.contactShadowMap,
      transparent: true,
      opacity: 0.44,
      depthWrite: false,
    }),
  );

  const darkIronMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262523,
      roughness: 0.38,
      metalness: 0.88,
    }),
  );

  const emberBedMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b1808,
      emissive: 0xff6214,
      emissiveIntensity: 1.5,
      roughness: 0.8,
    }),
  );

  const relicGoldMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xe3bd60,
      emissive: 0x7e5210,
      emissiveIntensity: 0.65,
      roughness: 0.22,
      metalness: 0.92,
    }),
  );

  // =========================================================================
  // 1. Extended Forest Terrain & Feathered Winding Ochre Trail
  // =========================================================================
  const terrainGeo = trackGeo(new THREE.PlaneGeometry(145, 145, 1, 1));
  terrainGeo.rotateX(-Math.PI / 2);
  const terrainMesh = new THREE.Mesh(terrainGeo, forestGroundMat);
  terrainMesh.position.set(0, -0.05, 12);
  terrainMesh.receiveShadow = true;
  root.add(terrainMesh);

  // Winding golden-ochre dirt trail from Arch (-4, 14) to Pilgrim's Rest (-1.5, 29.5)
  const trailGeo = trackGeo(new THREE.PlaneGeometry(8.2, 26, 10, 20));
  trailGeo.rotateX(-Math.PI / 2);
  const trailPos = trailGeo.attributes.position;
  for (let i = 0; i < trailPos.count; i++) {
    const z = trailPos.getZ(i);
    const t = (z + 13) / 26;
    const curveOffset = Math.sin(t * Math.PI * 0.85) * 1.55;
    trailPos.setX(i, trailPos.getX(i) + curveOffset);
  }
  trailGeo.computeVertexNormals();
  const trailMesh = new THREE.Mesh(trailGeo, dirtTrailMat);
  trailMesh.position.set(-3.3, -0.025, 25.0);
  trailMesh.receiveShadow = true;
  root.add(trailMesh);

  // Warm sunlit earthen clearing disc around Pilgrim's Rest shrine
  const shrineClearing = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(12.5, 11.5, 1, 1)), dirtClearingMat);
  shrineClearing.rotation.x = -Math.PI / 2;
  shrineClearing.position.set(WORLD_CONSTANTS.SHRINE_X - 0.6, -0.02, WORLD_CONSTANTS.SHRINE_Z - 0.8);
  shrineClearing.receiveShadow = true;
  root.add(shrineClearing);

  // Dark mortar sub-floor beneath the courtyard flagstones
  const mortarGeo = trackGeo(new THREE.PlaneGeometry(28.4, 28.4, 1, 1));
  mortarGeo.rotateX(-Math.PI / 2);
  const mortarMesh = new THREE.Mesh(mortarGeo, mortarBedMat);
  mortarMesh.position.set(0, -0.032, 0);
  mortarMesh.receiveShadow = true;
  root.add(mortarMesh);

  // =========================================================================
  // 2. Courtyard Beveled Limestone Flagstones (InstancedMesh 14x14)
  // =========================================================================
  const tileSize = 2.0;
  const gridN = 14;
  const tileGeo = trackGeo(new RoundedBoxGeometry(tileSize - 0.026, 0.16, tileSize - 0.026, 2, 0.03));
  const tileInst = new THREE.InstancedMesh(tileGeo, tileMat, gridN * gridN);
  tileInst.receiveShadow = true;
  tileInst.castShadow = false;

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  let tIdx = 0;
  for (let gx = 0; gx < gridN; gx++) {
    for (let gz = 0; gz < gridN; gz++) {
      const wx = -13 + gx * tileSize;
      const wz = -13 + gz * tileSize;
      const nearCenterDais = Math.hypot(wx, wz) < 4.5;
      const jitterY = nearCenterDais ? 0 : (seeded(tIdx * 3 + 1) - 0.5) * 0.022;
      dummy.position.set(wx, -0.05 + jitterY, wz);
      dummy.rotation.set(
        nearCenterDais ? 0 : (seeded(tIdx * 7 + 2) - 0.5) * 0.016,
        Math.floor(seeded(tIdx * 5) * 4) * (Math.PI / 2),
        nearCenterDais ? 0 : (seeded(tIdx * 11 + 3) - 0.5) * 0.016,
      );
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      tileInst.setMatrixAt(tIdx, dummy.matrix);

      // Subtle warm limestone vs weathered buff stone variation
      const tint = 0.85 + seeded(tIdx * 13 + 7) * 0.19;
      const mossHint = seeded(tIdx * 17) > 0.7 ? 0.93 : 1.0;
      tmpColor.setRGB(tint * mossHint, tint * 0.99, tint * 0.94 * mossHint);
      tileInst.setColorAt(tIdx, tmpColor);
      tIdx++;
    }
  }
  tileInst.instanceMatrix.needsUpdate = true;
  if (tileInst.instanceColor) tileInst.instanceColor.needsUpdate = true;
  tileInst.computeBoundingSphere();
  root.add(tileInst);

  // Carved Fallen Sun Sanctum Dais & Medallion seated cleanly above courtyard flagstones (no Z-fighting)
  const daisGeo = trackGeo(new THREE.CylinderGeometry(3.15, 3.28, 0.058, 32));
  const dPos = daisGeo.attributes.position;
  const dUv = daisGeo.attributes.uv;
  for (let i = 0; i < dPos.count; i++) {
    if (dPos.getY(i) > 0.02) {
      dUv.setXY(i, dPos.getX(i) * 0.48 + 0.5, dPos.getZ(i) * 0.48 + 0.5);
    }
  }
  const daisSlab = new THREE.Mesh(daisGeo, tileMat);
  daisSlab.position.y = 0.028;
  daisSlab.receiveShadow = true;
  const mosaicOuter = new THREE.Mesh(
    trackGeo(new THREE.RingGeometry(2.65, 3.04, 32)),
    wallMat,
  );
  mosaicOuter.rotation.x = -Math.PI / 2;
  mosaicOuter.position.y = 0.06;
  mosaicOuter.receiveShadow = true;
  const mosaicInnerMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x9b7a3a,
      roughness: 0.54,
      metalness: 0.62,
      envMapIntensity: 0.55,
    }),
  );
  const mosaicRing = new THREE.Mesh(trackGeo(new THREE.RingGeometry(1.55, 1.72, 32)), mosaicInnerMat);
  mosaicRing.rotation.x = -Math.PI / 2;
  mosaicRing.position.y = 0.062;
  mosaicRing.receiveShadow = true;
  const mosaicSunCore = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.65, 20)), mosaicInnerMat);
  mosaicSunCore.rotation.x = -Math.PI / 2;
  mosaicSunCore.position.y = 0.062;
  mosaicSunCore.receiveShadow = true;
  root.add(daisSlab, mosaicOuter, mosaicRing, mosaicSunCore);
  for (let r = 0; r < 8; r++) {
    const ray = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(0.14, 1.02)), mosaicInnerMat);
    ray.rotation.x = -Math.PI / 2;
    ray.rotation.z = (r / 8) * Math.PI * 2;
    const ang = (r / 8) * Math.PI * 2;
    ray.position.set(Math.sin(ang) * 2.15, 0.062, Math.cos(ang) * 2.15);
    ray.receiveShadow = true;
    root.add(ray);
  }

  // =========================================================================
  // 3. Irregular Weathered Stepping-Stone Slabs Along Forest Trail
  // =========================================================================
  const slabGeo = trackGeo(new RoundedBoxGeometry(1.52, 0.14, 1.02, 2, 0.04));
  const slabCount = 18;
  const slabInst = new THREE.InstancedMesh(slabGeo, tileMat, slabCount);
  slabInst.receiveShadow = true;
  slabInst.castShadow = true;
  for (let i = 0; i < slabCount; i++) {
    const t = i / (slabCount - 1);
    const sz = 14.3 + t * 14.2;
    const sx = -4.0 + Math.sin(t * Math.PI * 0.85) * 1.55 + (seeded(i * 19) - 0.5) * 0.85;
    dummy.position.set(sx, -0.015 + (seeded(i * 13) - 0.5) * 0.015, sz);
    dummy.rotation.set((seeded(i * 41) - 0.5) * 0.04, (seeded(i * 23) - 0.5) * 0.42, (seeded(i * 43) - 0.5) * 0.04);
    dummy.scale.set(0.84 + seeded(i * 29) * 0.3, 1, 0.84 + seeded(i * 31) * 0.28);
    dummy.updateMatrix();
    slabInst.setMatrixAt(i, dummy.matrix);
    const tint = 0.78 + seeded(i * 37) * 0.18;
    tmpColor.setRGB(tint, tint * 0.97, tint * 0.91);
    slabInst.setColorAt(i, tmpColor);
  }
  slabInst.instanceMatrix.needsUpdate = true;
  if (slabInst.instanceColor) slabInst.instanceColor.needsUpdate = true;
  slabInst.computeBoundingSphere();
  root.add(slabInst);

  // =========================================================================
  // 4. Stepped Crumbling Ashlar Walls, Corner Buttresses & Coping Caps
  // =========================================================================
  const blockPositions: Array<{
    x: number;
    y: number;
    z: number;
    ry: number;
    sx: number;
    sy: number;
    sz: number;
    tint: number;
  }> = [];

  const pushWallLine = (x0: number, z0: number, x1: number, z1: number, horizontal: boolean) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const segs = Math.max(1, Math.round(len / 1.8));
    for (let i = 0; i < segs; i++) {
      const t = (i + 0.5) / segs;
      const wx = x0 + (x1 - x0) * t;
      const wz = z0 + (z1 - z0) * t;
      const roll = seeded(wx * 13.7 + wz * 7.3);
      // Varied stepped ruin skyline (2 to 4 courses high, crumbling crenellations)
      const layers = roll > 0.72 ? 4 : roll > 0.32 ? 3 : 2;
      for (let l = 0; l < layers; l++) {
        // Occasional missing corner/top stone on highest layer
        if (l === 3 && seeded(i * 31 + l * 7) > 0.65) continue;
        const stagger = (l % 2) * 0.14 * (horizontal ? 1 : 0);
        const staggerZ = (l % 2) * 0.14 * (horizontal ? 0 : 1);
        blockPositions.push({
          x: wx + stagger,
          y: 0.65 + l * 1.24,
          z: wz + staggerZ,
          ry: horizontal ? 0 : Math.PI / 2,
          sx: 1.76 - (l === layers - 1 ? seeded(i * 11) * 0.14 : 0),
          sy: 1.22,
          sz: 1.3 - l * 0.03,
          tint: 0.88 + seeded(wx * 5 + l * 19 + i) * 0.16,
        });
      }
      // Coping stone cap on 3+ height walls
      if (layers >= 3 && seeded(wx * 29 + wz * 17) > 0.4) {
        blockPositions.push({
          x: wx,
          y: 0.65 + layers * 1.24 - 0.45,
          z: wz,
          ry: horizontal ? 0 : Math.PI / 2,
          sx: 1.84,
          sy: 0.24,
          sz: 1.42,
          tint: 0.96,
        });
      }
    }
  };

  pushWallLine(-14.0, -14.0, 14.0, -14.0, true);
  pushWallLine(-14.0, -14.0, -14.0, 14.0, false);
  pushWallLine(14.0, -14.0, 14.0, 14.0, false);
  pushWallLine(-14.0, 14.0, -6.5, 14.0, true);
  pushWallLine(-1.5, 14.0, 14.0, 14.0, true);

  // Corner fortified buttress piers at courtyard corners
  for (const [cx, cz] of [
    [-14.0, -14.0],
    [14.0, -14.0],
    [-14.0, 14.0],
    [14.0, 14.0],
  ]) {
    for (let l = 0; l < 4; l++) {
      blockPositions.push({
        x: cx,
        y: 0.7 + l * 1.26,
        z: cz,
        ry: 0,
        sx: 1.85 - l * 0.05,
        sy: 1.24,
        sz: 1.85 - l * 0.05,
        tint: 0.92,
      });
    }
  }

  // Modular low tactical stone parapets matching PARAPET_SPECS cover bounds
  for (const p of PARAPET_SPECS) {
    const px = (p.minX + p.maxX) * 0.5;
    const pz = (p.minZ + p.maxZ) * 0.5;
    const pw = p.maxX - p.minX;
    const pd = p.maxZ - p.minZ;
    // Lower main parapet ashlar wall (waist-high ~0.95m)
    blockPositions.push({
      x: px,
      y: 0.48,
      z: pz,
      ry: 0,
      sx: pw,
      sy: 0.96,
      sz: pd,
      tint: 0.91,
    });
    // Beveled stone coping lip
    blockPositions.push({
      x: px,
      y: 1.02,
      z: pz,
      ry: 0,
      sx: pw + 0.14,
      sy: 0.18,
      sz: pd + 0.14,
      tint: 0.98,
    });
    // Two broken crenellation merlons for firing slits & readable cover breaks
    blockPositions.push({
      x: px - pw * 0.28,
      y: 1.26,
      z: pz,
      ry: 0,
      sx: pw * 0.26,
      sy: 0.34,
      sz: pd * 0.88,
      tint: 0.89,
    });
    blockPositions.push({
      x: px + pw * 0.28,
      y: 1.24,
      z: pz,
      ry: 0,
      sx: pw * 0.24,
      sy: 0.30,
      sz: pd * 0.88,
      tint: 0.87,
    });
  }

  const wallBlockGeo = trackGeo(new RoundedBoxGeometry(1, 1, 1, 2, 0.045));
  const wallInst = new THREE.InstancedMesh(wallBlockGeo, wallMat, blockPositions.length);
  wallInst.castShadow = true;
  wallInst.receiveShadow = true;

  blockPositions.forEach((b, idx) => {
    dummy.position.set(b.x, b.y, b.z);
    dummy.rotation.set(0, b.ry, 0);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.updateMatrix();
    wallInst.setMatrixAt(idx, dummy.matrix);
    tmpColor.setRGB(b.tint, b.tint * 0.99, b.tint * 0.94);
    wallInst.setColorAt(idx, tmpColor);
  });
  wallInst.instanceMatrix.needsUpdate = true;
  if (wallInst.instanceColor) wallInst.instanceColor.needsUpdate = true;
  wallInst.computeBoundingSphere();
  root.add(wallInst);

  // Soft AO shadow strips along inner & outer courtyard wall footings and parapets
  const wallAoGeo = trackGeo(new THREE.PlaneGeometry(2.6, 2.6, 1, 1));
  wallAoGeo.rotateX(-Math.PI / 2);
  const aoStripSpots: Array<[number, number, number, number]> = [
    [0, -13.1, 28, 2.4],
    [-13.1, 0, 2.4, 28],
    [13.1, 0, 2.4, 28],
    [-10.2, 13.1, 8.2, 2.4],
    [6.1, 13.1, 15.8, 2.4],
    ...PARAPET_SPECS.map((p): [number, number, number, number] => [
      (p.minX + p.maxX) * 0.5,
      (p.minZ + p.maxZ) * 0.5,
      p.maxX - p.minX + 1.2,
      p.maxZ - p.minZ + 1.2,
    ]),
  ];
  for (const [ax, az, sw, sd] of aoStripSpots) {
    const ao = new THREE.Mesh(wallAoGeo, aoDiscMat);
    ao.position.set(ax, 0.032, az);
    ao.scale.set(sw / 2.6, 1, sd / 2.6);
    root.add(ao);
  }

  // =========================================================================
  // 5. Sculpted Stone Archway (-4.0, 14.0) with Keystone & Hanging Vines
  // =========================================================================
  const archGroup = new THREE.Group();
  archGroup.position.set(WORLD_CONSTANTS.ARCH_CENTER_X, 0, 14.0);
  const pierGeo = trackGeo(new RoundedBoxGeometry(1.42, 3.65, 1.56, 2, 0.06));
  const pierBaseGeo = trackGeo(new RoundedBoxGeometry(1.68, 0.42, 1.82, 2, 0.05));
  const capGeo = trackGeo(new RoundedBoxGeometry(1.74, 0.36, 1.86, 2, 0.05));

  for (const side of [-1, 1]) {
    const pBase = new THREE.Mesh(pierBaseGeo, tileMat);
    pBase.position.set(side * 2.2, 0.21, 0);
    pBase.castShadow = true;
    pBase.receiveShadow = true;
    archGroup.add(pBase);

    const pier = new THREE.Mesh(pierGeo, wallMat);
    pier.position.set(side * 2.2, 1.98, 0);
    pier.castShadow = true;
    pier.receiveShadow = true;
    archGroup.add(pier);

    const cap = new THREE.Mesh(capGeo, tileMat);
    cap.position.set(side * 2.2, 3.84, 0);
    cap.castShadow = true;
    cap.receiveShadow = true;
    archGroup.add(cap);

    const pAo = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(1.35, 16)), aoDiscMat);
    pAo.rotation.x = -Math.PI / 2;
    pAo.position.set(side * 2.2, 0.035, 0);
    archGroup.add(pAo);
  }

  const voussoirGeo = trackGeo(new RoundedBoxGeometry(0.68, 0.94, 1.5, 2, 0.045));
  const keystoneGeo = trackGeo(new RoundedBoxGeometry(0.84, 1.12, 1.66, 2, 0.055));
  const archCount = 11;
  for (let i = 0; i < archCount; i++) {
    const t = i / (archCount - 1);
    const angle = Math.PI * (1 - t);
    const vx = Math.cos(angle) * 2.2;
    const vy = 3.9 + Math.sin(angle) * 2.15;
    const isKey = i === Math.floor(archCount / 2);
    const vMesh = new THREE.Mesh(isKey ? keystoneGeo : voussoirGeo, isKey ? tileMat : wallMat);
    vMesh.position.set(vx, vy + (isKey ? 0.08 : 0), 0);
    vMesh.rotation.z = angle - Math.PI / 2;
    vMesh.castShadow = true;
    vMesh.receiveShadow = true;
    archGroup.add(vMesh);
  }
  root.add(archGroup);

  // =========================================================================
  // 6. Four Fluted Cracked Stone Pillars with Mossy Plinths & Rubble
  // =========================================================================
  const pillarBaseGeo = trackGeo(new RoundedBoxGeometry(1.72, 0.44, 1.72, 2, 0.05));
  const pillarShaftGeo = trackGeo(createFlutedPillarGeo(0.62, 0.69, 3.5));
  const pillarCapGeo = trackGeo(new RoundedBoxGeometry(1.56, 0.4, 1.56, 2, 0.055));
  const pillarCollarGeo = trackGeo(new THREE.CylinderGeometry(0.76, 0.66, 0.28, 16));
  const rubbleChipGeo = trackGeo(new RoundedBoxGeometry(0.38, 0.22, 0.3, 1, 0.03));

  for (const obs of CIRCLE_OBSTACLES) {
    if (!obs.id.startsWith('pillar-')) continue;
    const g = new THREE.Group();
    g.position.set(obs.x, 0, obs.z);

    const ao = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(1.45, 16)), aoDiscMat);
    ao.rotation.x = -Math.PI / 2;
    ao.position.y = 0.035;
    g.add(ao);

    const base = new THREE.Mesh(pillarBaseGeo, tileMat);
    base.position.y = 0.22;
    base.castShadow = true;
    base.receiveShadow = true;
    g.add(base);

    const isBroken = obs.id === 'pillar-ne';
    const heightScale = isBroken ? 0.62 : 1.0;
    const shaft = new THREE.Mesh(pillarShaftGeo, wallMat);
    shaft.scale.y = heightScale;
    shaft.position.y = 0.44 + (3.5 * heightScale) / 2;
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    g.add(shaft);

    if (!isBroken) {
      const collar = new THREE.Mesh(pillarCollarGeo, tileMat);
      collar.position.y = 0.44 + 3.5 + 0.1;
      collar.castShadow = true;
      g.add(collar);

      const cap = new THREE.Mesh(pillarCapGeo, tileMat);
      cap.position.y = 0.44 + 3.5 + 0.4;
      cap.rotation.y = 0.08;
      cap.castShadow = true;
      g.add(cap);
    } else {
      // Broken angled crown & fallen drum rubble beside NE pillar
      const brokenCap = new THREE.Mesh(pillarCollarGeo, wallMat);
      brokenCap.position.set(0.05, 0.44 + 3.5 * heightScale, 0.02);
      brokenCap.rotation.set(0.22, 0.4, -0.18);
      brokenCap.castShadow = true;
      g.add(brokenCap);

      const fallenDrum = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.46, 0.48, 0.9, 14)), wallMat);
      fallenDrum.position.set(1.05, 0.36, 0.72);
      fallenDrum.rotation.set(Math.PI / 2, 0.35, 0.7);
      fallenDrum.castShadow = true;
      fallenDrum.receiveShadow = true;
      g.add(fallenDrum);
    }

    // Fallen mossy rubble stones & scattered stone chips at pillar base (no smooth potato blobs)
    const mossyStone = new THREE.Mesh(rubbleChipGeo, mossMat);
    mossyStone.position.set(0.72, 0.09, 0.62);
    mossyStone.rotation.set(0.08, 0.9, -0.05);
    mossyStone.scale.set(1.25, 0.85, 1.1);
    mossyStone.castShadow = true;
    mossyStone.receiveShadow = true;
    g.add(mossyStone);

    const chip = new THREE.Mesh(rubbleChipGeo, tileMat);
    chip.position.set(-0.85, 0.1, 0.55);
    chip.rotation.set(0.1, 0.7, 0.2);
    chip.castShadow = true;
    g.add(chip);

    root.add(g);
  }

  // =========================================================================
  // 7. Cascading Hanging Ivy / Moss Vines on Courtyard Walls & Archway
  // =========================================================================
  const vineCardGeo = trackGeo(new THREE.PlaneGeometry(1.75, 2.35, 2, 4));
  const vineSpots: Array<[number, number, number, number, number]> = [
    // Left & right archway piers (prominent mossy vine overhang like reference)
    [WORLD_CONSTANTS.ARCH_CENTER_X - 2.25, 2.75, 13.18, 0, 1.15],
    [WORLD_CONSTANTS.ARCH_CENTER_X - 2.95, 2.65, 14.0, Math.PI / 2, 0.95],
    [WORLD_CONSTANTS.ARCH_CENTER_X + 2.25, 2.65, 13.18, 0, 0.9],
    // Inner north & west & east ruin walls
    [-10.5, 2.6, -13.28, 0, 1.05],
    [-4.2, 2.85, -13.28, 0, 1.2],
    [3.8, 2.7, -13.28, 0, 1.0],
    [10.2, 2.8, -13.28, 0, 1.1],
    [-13.28, 2.75, -8.4, Math.PI / 2, 1.1],
    [-13.28, 2.6, 1.6, Math.PI / 2, 1.05],
    [-13.28, 2.7, 9.2, Math.PI / 2, 0.95],
    [13.28, 2.75, -6.8, -Math.PI / 2, 1.05],
    [13.28, 2.65, 4.5, -Math.PI / 2, 1.15],
    // Pillar upper shafts
    [-7.5, 2.4, -6.78, 0, 0.72],
    [-8.5, 2.35, 7.22, 0, 0.68],
    [7.8, 2.4, 7.92, 0, 0.7],
  ];
  const vineInst = new THREE.InstancedMesh(vineCardGeo, vineMat, vineSpots.length);
  vineSpots.forEach(([vx, vy, vz, ry, sc], idx) => {
    dummy.position.set(vx, vy, vz);
    dummy.rotation.set(0, ry, (seeded(idx * 17) - 0.5) * 0.08);
    dummy.scale.set(sc, sc, 1);
    dummy.updateMatrix();
    vineInst.setMatrixAt(idx, dummy.matrix);
    const g = 0.85 + seeded(idx * 23) * 0.25;
    tmpColor.setRGB(g * 0.92, g * 1.04, g * 0.82);
    vineInst.setColorAt(idx, tmpColor);
  });
  vineInst.instanceMatrix.needsUpdate = true;
  if (vineInst.instanceColor) vineInst.instanceColor.needsUpdate = true;
  vineInst.computeBoundingSphere();
  root.add(vineInst);
  foliageMeshes.push(vineInst);

  // =========================================================================
  // 8. Fallen Sun Sarcophagus / Altar (7.5, -7.5)
  // =========================================================================
  const altarGroup = new THREE.Group();
  altarGroup.position.set(WORLD_CONSTANTS.ALTAR_X, 0, WORLD_CONSTANTS.ALTAR_Z);
  const altarAo = new THREE.Mesh(trackGeo(new THREE.PlaneGeometry(4.4, 3.9)), aoDiscMat);
  altarAo.rotation.x = -Math.PI / 2;
  altarAo.position.y = 0.032;
  altarGroup.add(altarAo);

  const altarStep = new THREE.Mesh(trackGeo(new RoundedBoxGeometry(3.45, 0.26, 3.05, 2, 0.045)), tileMat);
  altarStep.position.y = 0.13;
  altarStep.receiveShadow = true;
  altarStep.castShadow = true;
  altarGroup.add(altarStep);

  const altarStep2 = new THREE.Mesh(trackGeo(new RoundedBoxGeometry(2.92, 0.22, 2.25, 2, 0.04)), tileMat);
  altarStep2.position.y = 0.37;
  altarStep2.receiveShadow = true;
  altarStep2.castShadow = true;
  altarGroup.add(altarStep2);

  const altarBase = new THREE.Mesh(trackGeo(new RoundedBoxGeometry(2.45, 0.72, 1.48, 2, 0.05)), wallMat);
  altarBase.position.y = 0.84;
  altarBase.castShadow = true;
  altarBase.receiveShadow = true;
  altarGroup.add(altarBase);

  const altarLid = new THREE.Mesh(trackGeo(new RoundedBoxGeometry(2.68, 0.26, 1.68, 2, 0.055)), tileMat);
  altarLid.position.y = 1.32;
  altarLid.castShadow = true;
  altarLid.receiveShadow = true;
  altarGroup.add(altarLid);

  const altarRelicGroup = new THREE.Group();
  altarRelicGroup.position.set(0, 1.88, 0);
  const relicRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.32, 0.065, 12, 24)), relicGoldMat);
  const relicCore = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.18, 0)), relicGoldMat);
  altarRelicGroup.add(relicRing, relicCore);
  altarGroup.add(altarRelicGroup);

  const altarLight = new THREE.PointLight(0xffbe55, 1.6, 9, 1.8);
  altarLight.position.set(0, 2.05, 0);
  altarGroup.add(altarLight);
  root.add(altarGroup);

  // =========================================================================
  // 9. Pilgrim's Rest Iron Brazier Shrine (-1.5, 29.5)
  // =========================================================================
  const shrineGroup = new THREE.Group();
  shrineGroup.position.set(WORLD_CONSTANTS.SHRINE_X, 0, WORLD_CONSTANTS.SHRINE_Z);
  const shrineAo = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(2.3, 20)), aoDiscMat);
  shrineAo.rotation.x = -Math.PI / 2;
  shrineAo.position.y = 0.032;
  shrineGroup.add(shrineAo);

  const shrineStep = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(1.78, 1.98, 0.24, 8)), tileMat);
  shrineStep.position.y = 0.12;
  shrineStep.receiveShadow = true;
  shrineStep.castShadow = true;
  shrineGroup.add(shrineStep);

  const shrinePedestal = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.76, 0.94, 0.66, 8)), wallMat);
  shrinePedestal.position.y = 0.56;
  shrinePedestal.castShadow = true;
  shrinePedestal.receiveShadow = true;
  shrineGroup.add(shrinePedestal);

  const shrineBowl = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.86, 0.46, 0.36, 12)), darkIronMat);
  shrineBowl.position.y = 1.04;
  shrineBowl.castShadow = true;
  shrineBowl.receiveShadow = true;
  shrineGroup.add(shrineBowl);

  const shrineRim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.86, 0.085, 8, 16)), darkIronMat);
  shrineRim.rotation.x = Math.PI / 2;
  shrineRim.position.y = 1.21;
  shrineRim.castShadow = true;
  shrineGroup.add(shrineRim);

  const charredCoalMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x261a14,
      emissive: 0xa63208,
      emissiveIntensity: 0.55,
      roughness: 0.92,
      metalness: 0.05,
    }),
  );
  const emberCoal = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.68, 0.56, 0.14, 14)), charredCoalMat);
  emberCoal.position.y = 1.18;
  shrineGroup.add(emberCoal);

  const chunkGeo = trackGeo(new THREE.DodecahedronGeometry(0.13, 0));
  const coalChunkOffsets: Array<[number, number, number, number]> = [
    [-0.26, 1.24, 0.14, 0.4],
    [0.24, 1.23, -0.18, 1.1],
    [-0.08, 1.26, -0.24, 2.2],
    [0.18, 1.24, 0.22, 0.8],
    [0.0, 1.27, 0.02, 1.5],
  ];
  for (const [cx, cy, cz, rot] of coalChunkOffsets) {
    const chunk = new THREE.Mesh(chunkGeo, darkIronMat);
    chunk.position.set(cx, cy, cz);
    chunk.scale.set(1.25, 0.65, 1.0);
    chunk.rotation.set(rot * 0.4, rot, rot * 0.2);
    shrineGroup.add(chunk);
  }

  const shrineFlameGroup = new THREE.Group();
  shrineFlameGroup.position.set(0, 1.2, 0);
  const flameShaderMat = trackMat(createFlameShaderMaterial(windUniform));
  const flamePlaneGeo = trackGeo(new THREE.PlaneGeometry(0.95, 1.35, 4, 8));
  flamePlaneGeo.translate(0, 0.62, 0);
  for (let f = 0; f < 3; f++) {
    const fMesh = new THREE.Mesh(flamePlaneGeo, flameShaderMat);
    fMesh.rotation.y = (f * Math.PI) / 3;
    shrineFlameGroup.add(fMesh);
  }

  const flameGlowMat = trackMat(
    new THREE.SpriteMaterial({
      map: textures.moteMap,
      color: 0xff8224,
      transparent: true,
      opacity: 0.44,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const flameGlow = new THREE.Sprite(flameGlowMat);
  flameGlow.scale.set(2.3, 2.0, 2.0);
  flameGlow.position.y = 0.48;
  shrineFlameGroup.add(flameGlow);
  shrineGroup.add(shrineFlameGroup);

  const shrineLight = new THREE.PointLight(0xff9b3a, 4.4, 20, 1.45);
  shrineLight.position.set(0, 2.15, 0);
  shrineGroup.add(shrineLight);
  root.add(shrineGroup);

  // Forged Iron Courtyard Wall Torch Sconces positioned on camera-visible West & North walls
  const sconceLights: THREE.PointLight[] = [];
  const sconceFlames: THREE.Group[] = [];
  const sconceGlows: THREE.Sprite[] = [];
  const sconceBowlGeo = trackGeo(new THREE.CylinderGeometry(0.26, 0.12, 0.24, 8));
  const sconceBracketGeo = trackGeo(new THREE.BoxGeometry(0.12, 0.12, 0.65));
  const sconceFlameGeo = trackGeo(new THREE.PlaneGeometry(0.58, 0.92, 3, 6));
  sconceFlameGeo.translate(0, 0.42, 0);

  for (const [sx, sy, sz, rotY] of [
    [-13.02, 2.55, 5.2, -Math.PI / 2],
    [-2.4, 2.55, -13.02, Math.PI],
  ] as const) {
    const sconce = new THREE.Group();
    sconce.position.set(sx, sy, sz);
    sconce.rotation.y = rotY;
    const bracket = new THREE.Mesh(sconceBracketGeo, darkIronMat);
    bracket.position.set(0, -0.06, 0.24);
    const bowl = new THREE.Mesh(sconceBowlGeo, darkIronMat);
    bowl.position.set(0, 0.08, -0.1);
    const coal = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.16, 8, 6)), emberBedMat);
    coal.scale.set(1, 0.5, 1);
    coal.position.set(0, 0.19, -0.1);

    const sFlameGrp = new THREE.Group();
    sFlameGrp.position.set(0, 0.18, -0.1);
    for (let r = 0; r < 3; r++) {
      const fm = new THREE.Mesh(sconceFlameGeo, flameShaderMat);
      fm.rotation.y = (r * Math.PI) / 3 + 0.2;
      sFlameGrp.add(fm);
    }
    const sGlow = new THREE.Sprite(
      trackMat(
        new THREE.SpriteMaterial({
          map: textures.moteMap,
          color: 0xff8826,
          transparent: true,
          opacity: 0.44,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    sGlow.scale.set(1.6, 1.6, 1.6);
    sGlow.position.set(0, 0.48, -0.1);
    sconceGlows.push(sGlow);
    sconceFlames.push(sFlameGrp);

    const sLight = new THREE.PointLight(0xff8c2e, 3.0, 14.5, 1.55);
    sLight.position.set(0, 0.55, -0.35);
    sconceLights.push(sLight);

    sconce.add(bracket, bowl, coal, sFlameGrp, sGlow, sLight);
    root.add(sconce);
  }

  // =========================================================================
  // 10. Sculpted Mossy Boulders & Courtyard Corner Moss/Rubble
  // =========================================================================
  const boulderGeo = trackGeo(createSculptedBoulderGeo());
  const boulderCoords: Array<[number, number, number]> = [
    [-8.2, 21.0, 1.1],
    [3.4, 22.8, 1.15],
    [4.0, 31.0, 1.0],
    [-11.2, 17.5, 1.6],
    [7.2, 18.0, 1.7],
    [-9.5, 29.5, 1.5],
    [6.5, 27.5, 1.55],
    [-4.5, 36.2, 1.8],
    [2.5, 36.0, 1.6],
    // Smaller forest accent rocks
    [-6.6, 25.4, 0.55],
    [1.8, 19.6, 0.48],
    [2.6, 27.6, 0.52],
    [-5.8, 32.8, 0.62],
  ];
  const boulderInst = new THREE.InstancedMesh(boulderGeo, boulderMat, boulderCoords.length);
  boulderInst.castShadow = true;
  boulderInst.receiveShadow = true;
  boulderCoords.forEach(([bx, bz, r], i) => {
    dummy.position.set(bx, r * 0.32, bz);
    dummy.rotation.set((seeded(i * 11) - 0.5) * 0.3, seeded(i * 17) * Math.PI * 2, (seeded(i * 23) - 0.5) * 0.3);
    dummy.scale.set(r, r * 0.64, r * 0.9);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(i, dummy.matrix);
    const v = 0.7 + seeded(i * 29) * 0.24;
    tmpColor.setRGB(v * 0.94, v * 0.98, v * 0.88);
    boulderInst.setColorAt(i, tmpColor);
  });
  boulderInst.instanceMatrix.needsUpdate = true;
  if (boulderInst.instanceColor) boulderInst.instanceColor.needsUpdate = true;
  boulderInst.computeBoundingSphere();
  root.add(boulderInst);

  // =========================================================================
  // 11. Gnarled Multi-Limb Forest Trees + Airy Alpha-Cutout Leaf-Sprig Canopies
  //     (Positioned to frame Pilgrim's Rest & trail cleanly without blocking view)
  // =========================================================================
  const treeSpecs: Array<[number, number, number]> = [
    [-10.8, 16.5, 1.14],
    [-11.8, 22.8, 1.24],
    [-11.2, 28.0, 1.12],
    [-9.4, 34.0, 1.3],
    [-8.0, 37.8, 1.22],
    [8.8, 34.8, 1.22],
    [9.8, 30.8, 1.3],
    [9.4, 24.8, 1.18],
    [8.8, 19.2, 1.26],
    [11.4, 15.8, 1.2],
    [-17.5, 4.0, 1.3],
    [-18.0, -7.5, 1.25],
    [17.5, -5.0, 1.35],
    [18.0, 7.0, 1.22],
    [-6.0, -18.5, 1.3],
    [8.5, -18.0, 1.25],
    // Secondary outer woodland ring
    [-15.5, 29.0, 1.4],
    [13.0, 29.0, 1.4],
    [-15.0, 20.0, 1.3],
    [13.5, 21.0, 1.3],
    [-0.8, 43.5, 1.36],
    [-11.5, 40.5, 1.35],
    [11.2, 40.0, 1.35],
  ];

  const trunkGeo = trackGeo(createGnarledTreeTrunkGeo());
  const leafCardGeo = trackGeo(createCurvedLeafCardGeo());
  const cardsPerTree = 28;

  const trunkInst = new THREE.InstancedMesh(trunkGeo, barkMat, treeSpecs.length);
  const crownInst = new THREE.InstancedMesh(leafCardGeo, leafMat, treeSpecs.length * cardsPerTree);
  trunkInst.castShadow = true;
  trunkInst.receiveShadow = true;
  crownInst.castShadow = true;
  crownInst.receiveShadow = true;

  // Limb tip clusters matching createGnarledTreeTrunkGeo branch tips
  const limbAnchors: Array<[number, number, number]> = [
    [2.0, 4.5, 1.05],
    [-2.0, 4.7, -0.95],
    [1.3, 5.1, -1.75],
    [-1.35, 5.2, 1.7],
    [-0.35, 5.65, 0.42],
    [0.95, 4.1, 0.55],
    [-0.95, 4.2, -0.45],
  ];

  let cardIdx = 0;
  const rotM = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const localPos = new THREE.Vector3();

  treeSpecs.forEach(([tx, tz, sc], ti) => {
    const yaw = seeded(ti * 13) * Math.PI * 2;
    const tiltX = (seeded(ti * 7) - 0.5) * 0.08;
    const tiltZ = (seeded(ti * 19) - 0.5) * 0.08;

    dummy.position.set(tx, 0, tz);
    dummy.rotation.set(tiltX, yaw, tiltZ);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(ti, dummy.matrix);

    euler.set(tiltX, yaw, tiltZ);
    quat.setFromEuler(euler);
    rotM.makeRotationFromQuaternion(quat);

    for (let k = 0; k < cardsPerTree; k++) {
      const anchor = limbAnchors[k % limbAnchors.length];
      localPos.set(
        anchor[0] + (seeded(cardIdx * 3 + 1) - 0.5) * 1.45,
        anchor[1] + (seeded(cardIdx * 5 + 2) - 0.5) * 1.15,
        anchor[2] + (seeded(cardIdx * 7 + 3) - 0.5) * 1.45,
      );
      localPos.multiplyScalar(sc).applyMatrix4(rotM);

      dummy.position.set(tx + localPos.x, localPos.y, tz + localPos.z);
      dummy.rotation.set(
        (seeded(cardIdx * 11) - 0.5) * 1.05 - 0.25,
        seeded(cardIdx * 17) * Math.PI * 2,
        (seeded(cardIdx * 23) - 0.5) * 0.9,
      );
      const cardScale = sc * (0.78 + seeded(cardIdx * 29) * 0.46);
      dummy.scale.set(cardScale, cardScale, cardScale);
      dummy.updateMatrix();
      crownInst.setMatrixAt(cardIdx, dummy.matrix);

      // Sunlit canopy variation (warm olive tops, deeper green interior)
      const lightLift = 0.78 + Math.min(1, localPos.y / (6.0 * sc)) * 0.34 + (seeded(cardIdx * 31) - 0.5) * 0.16;
      tmpColor.setRGB(lightLift * 0.94, lightLift * 1.04, lightLift * 0.84);
      crownInst.setColorAt(cardIdx, tmpColor);
      cardIdx++;
    }
  });
  trunkInst.instanceMatrix.needsUpdate = true;
  crownInst.instanceMatrix.needsUpdate = true;
  if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
  trunkInst.computeBoundingSphere();
  crownInst.computeBoundingSphere();
  root.add(trunkInst, crownInst);
  foliageMeshes.push(crownInst);

  // =========================================================================
  // 12. Dense Forest Grass Carpet (2,800 4-blade tufts = 11,200 curved blades)
  // =========================================================================
  const grassGeo = trackGeo(createGrassTuftGeo());
  const maxGrassCount = 2800;
  const grassInst = new THREE.InstancedMesh(grassGeo, grassMat, maxGrassCount);
  grassInst.receiveShadow = true;

  let gIdx = 0;
  let attempt = 0;
  while (gIdx < maxGrassCount && attempt < maxGrassCount * 4) {
    attempt++;
    const inForestZone = seeded(attempt * 11 + 7) < 0.78;
    const rx = inForestZone
      ? -17.5 + seeded(attempt * 17 + 1) * 33.5
      : (seeded(attempt * 17 + 1) - 0.5) * 40;
    const rz = inForestZone
      ? 13.0 + seeded(attempt * 23 + 2) * 28.0
      : -19 + seeded(attempt * 23 + 2) * 34;

    const insideCourtyard = Math.abs(rx) < 13.7 && Math.abs(rz) < 13.7;
    if (insideCourtyard) {
      const nearWallEdge = Math.abs(rx) > 12.1 || Math.abs(rz) > 12.1;
      const nearPillar =
        Math.hypot(rx + 7.5, rz + 7.5) < 1.55 ||
        Math.hypot(rx - 1.5, rz + 8.0) < 1.55 ||
        Math.hypot(rx + 8.5, rz - 6.5) < 1.55 ||
        Math.hypot(rx - 7.8, rz - 7.2) < 1.55;
      if ((!nearWallEdge && !nearPillar) || seeded(attempt * 31) < 0.35) continue;
    }

    if (rz > 14 && rz < 34) {
      const t = (rz - 14) / 20;
      const trailCenterX = -4.0 + Math.sin(t * Math.PI * 0.85) * 1.55;
      if (Math.abs(rx - trailCenterX) < 1.2 && seeded(attempt * 43) < 0.9) continue;
    }
    if (Math.hypot(rx - WORLD_CONSTANTS.SHRINE_X, rz - WORLD_CONSTANTS.SHRINE_Z) < 2.3) continue;

    dummy.position.set(rx, insideCourtyard ? 0.025 : -0.04, rz);
    dummy.rotation.set(
      (seeded(attempt * 11) - 0.5) * 0.16,
      seeded(attempt * 13) * Math.PI * 2,
      (seeded(attempt * 19) - 0.5) * 0.16,
    );
    const gs = 0.92 + seeded(attempt * 29) * 0.72;
    dummy.scale.set(gs, gs * (0.88 + seeded(attempt * 37) * 0.45), gs);
    dummy.updateMatrix();
    grassInst.setMatrixAt(gIdx, dummy.matrix);

    const v = 0.72 + seeded(attempt * 41) * 0.36;
    const dryTip = seeded(attempt * 47) > 0.62 ? 1.14 : 0.94;
    tmpColor.setRGB(v * dryTip, v * 1.03, v * 0.68);
    grassInst.setColorAt(gIdx, tmpColor);
    gIdx++;
  }
  grassInst.count = gIdx;
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  grassInst.computeBoundingSphere();
  root.add(grassInst);
  foliageMeshes.push(grassInst);

  // =========================================================================
  // 13. Splayed Alpha-Cutout Forest Fern Rosettes (250 instances)
  // =========================================================================
  const fernGeo = trackGeo(createFernRosetteGeo());
  const maxFernCount = 250;
  const fernInst = new THREE.InstancedMesh(fernGeo, fernMat, maxFernCount);
  fernInst.castShadow = true;
  fernInst.receiveShadow = true;

  let fIdx = 0;
  let fAttempt = 0;
  while (fIdx < maxFernCount && fAttempt < maxFernCount * 4) {
    fAttempt++;
    const fx = -16.5 + seeded(fAttempt * 53 + 3) * 32.5;
    const fz = 14.3 + seeded(fAttempt * 59 + 5) * 24.5;
    if (Math.hypot(fx - WORLD_CONSTANTS.SHRINE_X, fz - WORLD_CONSTANTS.SHRINE_Z) < 2.8) continue;
    const t = Math.min(1, Math.max(0, (fz - 14.5) / 20));
    const trailCenterX = -4.0 + Math.sin(t * Math.PI * 0.85) * 1.55;
    if (Math.abs(fx - trailCenterX) < 1.9) continue;

    dummy.position.set(fx, 0.01, fz);
    dummy.rotation.set(0, seeded(fAttempt * 61) * Math.PI * 2, 0);
    const fs = 0.82 + seeded(fAttempt * 67) * 0.68;
    dummy.scale.set(fs, fs * 0.88, fs);
    dummy.updateMatrix();
    fernInst.setMatrixAt(fIdx, dummy.matrix);

    const g = 0.72 + seeded(fAttempt * 71) * 0.34;
    tmpColor.setRGB(g * 0.92, g * 1.06, g * 0.8);
    fernInst.setColorAt(fIdx, tmpColor);
    fIdx++;
  }
  fernInst.count = fIdx;
  fernInst.instanceMatrix.needsUpdate = true;
  if (fernInst.instanceColor) fernInst.instanceColor.needsUpdate = true;
  fernInst.computeBoundingSphere();
  root.add(fernInst);
  foliageMeshes.push(fernInst);

  // =========================================================================
  // 14. Directional Architectural Cast-Shadow Decals (Fallback when shadowMap off)
  // =========================================================================
  const castShadowDecalGroup = new THREE.Group();
  const shadowDirX = 0.54;
  const shadowDirZ = -0.84;
  const shadowYaw = Math.atan2(shadowDirX, shadowDirZ);
  const shadowPlaneGeo = trackGeo(new THREE.PlaneGeometry(1, 1, 1, 1));
  shadowPlaneGeo.rotateX(-Math.PI / 2);

  const addDirectionalShadow = (ox: number, oy: number, oz: number, width: number, length: number) => {
    const m = new THREE.Mesh(shadowPlaneGeo, castDecalMat);
    m.position.set(ox + shadowDirX * length * 0.42, oy, oz + shadowDirZ * length * 0.42);
    m.rotation.y = shadowYaw;
    m.scale.set(width, 1, length);
    castShadowDecalGroup.add(m);
  };

  // Pillar elongated shadows stretching toward upper-right like reference
  for (const obs of CIRCLE_OBSTACLES) {
    if (!obs.id.startsWith('pillar-')) continue;
    const len = obs.id === 'pillar-ne' ? 3.4 : 4.8;
    addDirectionalShadow(obs.x, 0.036, obs.z, 2.0, len);
  }
  // Archway piers, Fallen Sun sarcophagus, and Pilgrim's Rest brazier
  addDirectionalShadow(WORLD_CONSTANTS.ARCH_CENTER_X - 2.2, 0.036, 14.0, 2.3, 4.6);
  addDirectionalShadow(WORLD_CONSTANTS.ARCH_CENTER_X + 2.2, 0.036, 14.0, 2.3, 4.6);
  addDirectionalShadow(WORLD_CONSTANTS.ALTAR_X, 0.036, WORLD_CONSTANTS.ALTAR_Z, 3.8, 3.4);
  addDirectionalShadow(WORLD_CONSTANTS.SHRINE_X, 0.02, WORLD_CONSTANTS.SHRINE_Z, 2.8, 3.0);

  // Inner courtyard wall shadow bands (-X wall casts into courtyard, +Z wall casts into courtyard)
  for (let z = -12; z <= 12; z += 3.0) {
    addDirectionalShadow(-13.3, 0.034, z, 3.4, 3.8);
  }
  for (let x = -12; x <= 12; x += 3.2) {
    if (Math.abs(x - WORLD_CONSTANTS.ARCH_CENTER_X) < 2.2) continue;
    addDirectionalShadow(x, 0.034, 13.3, 3.4, 3.6);
  }

  // Tree trunk & canopy dappled shadows + boulders
  for (const [tx, tz, sc] of treeSpecs) {
    addDirectionalShadow(tx, 0.015, tz, 3.2 * sc, 5.2 * sc);
  }
  for (const [bx, bz, br] of boulderCoords) {
    addDirectionalShadow(bx, 0.015, bz, br * 2.1, br * 2.4);
  }
  castShadowDecalGroup.visible = false;
  root.add(castShadowDecalGroup);

  // =========================================================================
  // 15. Scattered Courtyard Fallen Leaves & Mossy Debris
  // =========================================================================
  const fallenLeafGeo = trackGeo(new THREE.PlaneGeometry(0.18, 0.11, 1, 1));
  fallenLeafGeo.rotateX(-Math.PI / 2);
  const fallenLeafMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.86,
      metalness: 0.0,
      side: THREE.DoubleSide,
    }),
  );
  const fallenLeafCount = 260;
  const fallenLeafInst = new THREE.InstancedMesh(fallenLeafGeo, fallenLeafMat, fallenLeafCount);
  for (let i = 0; i < fallenLeafCount; i++) {
    const nearEdge = seeded(i * 13 + 3) < 0.72;
    let lx = (seeded(i * 17 + 1) - 0.5) * 25.4;
    let lz = (seeded(i * 23 + 2) - 0.5) * 25.4;
    if (nearEdge) {
      if (seeded(i * 29) > 0.5) lx = (seeded(i * 31) > 0.5 ? 1 : -1) * (9.5 + seeded(i * 37) * 3.4);
      else lz = (seeded(i * 41) > 0.5 ? 1 : -1) * (9.5 + seeded(i * 43) * 3.4);
    }
    dummy.position.set(lx, 0.036, lz);
    dummy.rotation.set(0, seeded(i * 47) * Math.PI * 2, 0);
    const lsc = 0.75 + seeded(i * 53) * 0.85;
    dummy.scale.set(lsc, 1, lsc);
    dummy.updateMatrix();
    fallenLeafInst.setMatrixAt(i, dummy.matrix);
    const autumnMix = seeded(i * 59);
    if (autumnMix > 0.55) {
      tmpColor.setRGB(0.58 + autumnMix * 0.2, 0.42 + autumnMix * 0.14, 0.16);
    } else {
      tmpColor.setRGB(0.32, 0.42 + autumnMix * 0.14, 0.17);
    }
    fallenLeafInst.setColorAt(i, tmpColor);
  }
  fallenLeafInst.instanceMatrix.needsUpdate = true;
  if (fallenLeafInst.instanceColor) fallenLeafInst.instanceColor.needsUpdate = true;
  fallenLeafInst.computeBoundingSphere();
  root.add(fallenLeafInst);

  // =========================================================================
  // 16. Volumetric Sunbeam Cones, Ground Light Pools & Forest Mist
  // =========================================================================
  const sunbeamMat = trackMat(createSunbeamShaderMaterial(windUniform));
  const beamConeGeo = trackGeo(new THREE.CylinderGeometry(0.65, 1.95, 15.0, 20, 1, true));
  const beamSplashMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.moteMap,
      color: 0xffe4a2,
      transparent: true,
      opacity: 0.16,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  const beamSplashGeo = trackGeo(new THREE.PlaneGeometry(5.6, 5.6));
  beamSplashGeo.rotateX(-Math.PI / 2);

  // Tilted to match sunLight vector (-12, +18, +17 -> streaming toward NE across courtyard & shrine)
  const beamConfigs: Array<[number, number, number]> = [
    [-3.8, 5.2, 7.6],
    [1.6, 5.4, -1.8],
    [-1.4, 5.0, 24.5],
  ];
  const sunDirVec = new THREE.Vector3(-12, 18, 17).normalize();
  const beamQuat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), sunDirVec);
  const beamSplashes: THREE.Mesh[] = [];

  for (const [bx, by, bz] of beamConfigs) {
    const beamCone = new THREE.Mesh(beamConeGeo, sunbeamMat);
    beamCone.position.set(bx, by, bz);
    beamCone.quaternion.copy(beamQuat);
    root.add(beamCone);

    // Ground sunlight pool where shaft lands
    const groundT = by / sunDirVec.y;
    const gx = bx - sunDirVec.x * groundT * 0.55;
    const gz = bz - sunDirVec.z * groundT * 0.55;
    const splash = new THREE.Mesh(beamSplashGeo, beamSplashMat);
    splash.position.set(gx, 0.042, gz);
    root.add(splash);
    beamSplashes.push(splash);
  }

  const mistMat = trackMat(createMistShaderMaterial(windUniform));
  const mistGeo = trackGeo(new THREE.PlaneGeometry(14, 12, 1, 1));
  mistGeo.rotateX(-Math.PI / 2);
  const mistCoords: Array<[number, number, number, number]> = [
    [-3.5, 0.15, 21.0, 1.0],
    [-1.5, 0.17, 29.0, 1.15],
    [-6.0, 0.16, -5.0, 0.85],
    [6.5, 0.16, -7.0, 0.9],
  ];
  for (const [mx, my, mz, msc] of mistCoords) {
    const mist = new THREE.Mesh(mistGeo, mistMat);
    mist.position.set(mx, my, mz);
    mist.scale.setScalar(msc);
    root.add(mist);
  }

  let currentDetail: QualityPreset = 'high';
  let currentZoomScale = 1.0;

  const applyFoliageCounts = () => {
    const detailScale = currentDetail === 'high' ? 1.0 : currentDetail === 'medium' ? 0.55 : 0.25;
    const grassScale = detailScale * currentZoomScale;
    const fernScale = (currentDetail === 'high' ? 1.0 : currentDetail === 'medium' ? 0.6 : 0.3) * Math.max(0.45, currentZoomScale);
    const leafScale = currentDetail === 'low' ? 0 : (currentDetail === 'high' ? 1.0 : 0.5) * currentZoomScale;

    grassInst.count = Math.floor(gIdx * grassScale);
    fernInst.count = Math.floor(fIdx * fernScale);
    fallenLeafInst.count = Math.floor(fallenLeafCount * leafScale);
    grassInst.visible = grassInst.count > 0;
    fernInst.visible = fernInst.count > 0;
    fallenLeafInst.visible = fallenLeafInst.count > 0;
    boulderInst.visible = true;
  };

  return {
    root,
    shrineFlameGroup,
    shrineLight,
    altarRelicGroup,
    altarLight,
    foliageMeshes,
    setWorldDetail(detail: QualityPreset) {
      currentDetail = detail;
      applyFoliageCounts();
    },
    setZoomDetail(frustumHalf: number) {
      const nextScale = frustumHalf >= 18.0 ? 0.22 : frustumHalf >= 14.0 ? 0.52 : 1.0;
      if (Math.abs(nextScale - currentZoomScale) > 0.01) {
        currentZoomScale = nextScale;
        applyFoliageCounts();
      }
    },
    setShadowsEnabled(enabled: boolean) {
      wallInst.castShadow = enabled;
      trunkInst.castShadow = enabled;
      crownInst.castShadow = enabled;
      boulderInst.castShadow = enabled;
      fernInst.castShadow = enabled;
      tileInst.receiveShadow = enabled;
      terrainMesh.receiveShadow = enabled;
      trailMesh.receiveShadow = enabled;
      shrineClearing.receiveShadow = enabled;
      castShadowDecalGroup.visible = !enabled;
    },
    update(elapsed: number, shrineLit: boolean, altarClaimed: boolean, nightFactor: number, sunsetFactor = 0) {
      windUniform.value = elapsed;

      const flicker = 1 + Math.sin(elapsed * 9.5) * 0.08 + Math.sin(elapsed * 16.2) * 0.05;
      flameShaderMat.uniforms.uBoost.value = shrineLit ? 1.25 : 1.0;
      shrineFlameGroup.scale.set(1, (shrineLit ? 1.18 : 0.96) * (0.95 + flicker * 0.05), 1);
      shrineLight.intensity = (shrineLit ? 5.2 : 3.4) * flicker * (1 + nightFactor * 1.15);
      emberBedMat.emissiveIntensity = (shrineLit ? 1.8 : 1.2) * flicker;
      flameGlowMat.opacity = (shrineLit ? 0.54 : 0.38) * flicker;

      const sconceBoost = 1 + nightFactor * 1.45 + sunsetFactor * 0.55;
      for (let i = 0; i < sconceLights.length; i++) {
        const f2 = 1 + Math.sin(elapsed * 10.3 + i * 2.1) * 0.09;
        sconceLights[i].intensity = 2.8 * sconceBoost * f2;
        sconceFlames[i].scale.setScalar(0.95 + f2 * 0.1);
        sconceGlows[i].material.opacity = (0.36 + nightFactor * 0.25 + sunsetFactor * 0.15) * f2;
      }

      // Sunbeam color & intensity smoothly adapt across Day / Sunset / Night
      const beamCol = sunbeamMat.uniforms.uColor.value as THREE.Color;
      beamCol.setRGB(
        THREE.MathUtils.lerp(1.0, 0.52, nightFactor),
        THREE.MathUtils.lerp(THREE.MathUtils.lerp(0.88, 0.56, sunsetFactor), 0.72, nightFactor),
        THREE.MathUtils.lerp(THREE.MathUtils.lerp(0.60, 0.24, sunsetFactor), 0.96, nightFactor),
      );
      sunbeamMat.uniforms.uOpacity.value = 0.26 * (1 - nightFactor * 0.65) * (1 + sunsetFactor * 0.45);
      beamSplashMat.color.copy(beamCol);
      beamSplashMat.opacity = 0.16 * (1 - nightFactor * 0.7) * (1 + sunsetFactor * 0.35);

      const mistCol = mistMat.uniforms.uColor.value as THREE.Color;
      mistCol.setRGB(
        THREE.MathUtils.lerp(0.76, 0.32, nightFactor),
        THREE.MathUtils.lerp(0.82, 0.44, nightFactor),
        THREE.MathUtils.lerp(0.72, 0.64, nightFactor),
      );
      mistMat.uniforms.uOpacity.value = 0.11 + nightFactor * 0.11 + sunsetFactor * 0.05;

      altarRelicGroup.visible = !altarClaimed;
      altarLight.visible = !altarClaimed;
      if (!altarClaimed) {
        altarRelicGroup.rotation.y = elapsed * 1.1;
        altarRelicGroup.position.y = 1.88 + Math.sin(elapsed * 2.2) * 0.08;
        altarLight.intensity = (1.8 + Math.sin(elapsed * 3.0) * 0.25) * (1 + nightFactor * 0.9);
      }
    },
    dispose() {
      geometries.forEach((g) => g.dispose());
      materials.forEach((m) => m.dispose());
    },
  };
}
