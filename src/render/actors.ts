import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { BossState, EquipSlot, PlayerState } from '../sim/types';
import type { ProceduralTextureSet } from './textures';

export interface KnightRig {
  group: THREE.Group;
  contactShadow: THREE.Mesh;
  update: (
    player: PlayerState,
    equipped: Partial<Record<EquipSlot, string>>,
    contactShadows: boolean,
    elapsed?: number,
  ) => void;
  dispose: () => void;
}

export interface SentinelRig {
  group: THREE.Group;
  contactShadow: THREE.Mesh;
  telegraphRing: THREE.Mesh;
  update: (boss: BossState, contactShadows: boolean, elapsed?: number) => void;
  dispose: () => void;
}

/**
 * Injects wind & movement cloth ripple into cloak/cape materials.
 * Uses uv.y (1 at shoulder anchor, 0 at hem) so shoulders stay pinned while hem billows.
 */
function applyClothWaveShader(
  mat: THREE.MeshStandardMaterial,
  uniforms: { uTime: { value: number }; uSpeed: { value: number } },
  amplitude: number,
  key: string,
): void {
  mat.customProgramCacheKey = () => `thornwake-cloth-${key}`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uClothTime = uniforms.uTime;
    shader.uniforms.uClothSpeed = uniforms.uSpeed;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
      uniform float uClothTime;
      uniform float uClothSpeed;`,
    );
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      float hang = clamp(1.0 - uv.y, 0.0, 1.0);
      float hang2 = hang * hang;
      float spd = clamp(uClothSpeed, 0.0, 1.6);
      float phase = uClothTime * (2.6 + spd * 3.8) + position.x * 4.5 + position.y * 2.1;
      transformed.z -= hang2 * (0.04 + spd * 0.19) + sin(phase) * ${amplitude.toFixed(4)} * hang2 * (0.55 + spd * 0.9);
      transformed.x += cos(phase * 0.83) * ${(amplitude * 0.52).toFixed(4)} * hang2;`,
    );
  };
}

/**
 * Sculpted anatomical cuirass via elliptical lofted rings: pinched waist, flared ribcage,
 * prominent chest keel ridge, and tapered back taper. Zero box silhouette.
 */
function createSculptedCuirassGeo(
  height: number,
  waistRx: number,
  waistRz: number,
  chestRx: number,
  chestRz: number,
  keelAmount = 0.045,
): THREE.BufferGeometry {
  const radialSegs = 20;
  const rings = 9;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let r = 0; r <= rings; r++) {
    const t = r / rings; // 0 bottom waist -> 1 top collar/shoulders
    const y = (t - 0.45) * height;
    // Anatomical V-taper curve: narrow waist around t=0.18, broad chest around t=0.72, tapers slightly to collar
    let profile: number;
    if (t < 0.2) {
      profile = 1.0 - Math.sin((t / 0.2) * Math.PI) * 0.08;
    } else if (t < 0.78) {
      const k = (t - 0.2) / 0.58;
      profile = 0.94 + Math.sin(k * Math.PI * 0.5) * 1.0;
    } else {
      const k = (t - 0.78) / 0.22;
      profile = 1.94 - k * 0.36;
    }
    const rx = THREE.MathUtils.lerp(waistRx, chestRx, Math.max(0, profile - 0.94));
    const rz = THREE.MathUtils.lerp(waistRz, chestRz, Math.max(0, profile - 0.94));
    const chestBulge = Math.sin(Math.max(0, (t - 0.25) / 0.75) * Math.PI) * keelAmount;

    for (let s = 0; s <= radialSegs; s++) {
      const u = s / radialSegs;
      const ang = u * Math.PI * 2;
      const sinA = Math.sin(ang);
      const cosA = Math.cos(ang);
      // Forward (+Z) gets sculpted pectoral keel ridge; back (-Z) gets shoulder-blade/spine hollow
      const frontWeight = Math.max(0, cosA);
      const keel = Math.pow(frontWeight, 4.0) * chestBulge;
      const backHollow = Math.pow(Math.max(0, -cosA), 3.0) * keelAmount * 0.35;
      const x = sinA * rx;
      const z = cosA * rz + keel + backHollow;
      positions.push(x, y, z);
      uvs.push(u, t);
    }
  }

  const stride = radialSegs + 1;
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < radialSegs; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = (r + 1) * stride + s;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted anatomical limb segment (thigh/greave/vambrace) with organic muscle flare.
 */
function createSculptedLimbGeo(
  length: number,
  rTop: number,
  rMid: number,
  rBot: number,
  calfBulge = 0.018,
): THREE.BufferGeometry {
  const points: THREE.Vector2[] = [];
  const segs = 8;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs; // 0 bottom -> 1 top
    const r =
      t < 0.55
        ? THREE.MathUtils.lerp(rBot, rMid, Math.sin((t / 0.55) * Math.PI * 0.5))
        : THREE.MathUtils.lerp(rMid, rTop, (t - 0.55) / 0.45);
    points.push(new THREE.Vector2(Math.max(0.01, r), (t - 0.5) * length));
  }
  const geo = new THREE.LatheGeometry(points, 12);
  if (calfBulge !== 0) {
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const normY = y / length + 0.5;
      if (z < 0 && normY > 0.25 && normY < 0.85) {
        pos.setZ(i, z - Math.sin(((normY - 0.25) / 0.6) * Math.PI) * calfBulge);
      }
    }
    geo.computeVertexNormals();
  }
  return geo;
}

/**
 * Curved wrap-around armor plate (for tassets, knee cops, pauldron lames) instead of flat boxes.
 */
function createCurvedArmorPlateGeo(
  radius: number,
  height: number,
  arcAngle: number,
  thickness: number,
  taperBottom = 0.82,
): THREE.BufferGeometry {
  const segs = 8;
  const rows = 4;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (const layer of [0, 1]) {
    const rOff = layer === 0 ? 0 : thickness;
    for (let row = 0; row <= rows; row++) {
      const v = row / rows;
      const y = (v - 0.5) * height;
      const widthScale = THREE.MathUtils.lerp(taperBottom, 1.0, v);
      const r = radius * widthScale + rOff;
      for (let s = 0; s <= segs; s++) {
        const u = s / segs;
        const a = (u - 0.5) * arcAngle * widthScale;
        const flare = (1 - v) * 0.018;
        positions.push(Math.sin(a) * (r + flare), y, Math.cos(a) * (r + flare));
        uvs.push(u, v);
      }
    }
  }

  const stride = segs + 1;
  const layerVerts = (rows + 1) * stride;
  for (let row = 0; row < rows; row++) {
    for (let s = 0; s < segs; s++) {
      const a = row * stride + s;
      const b = a + 1;
      const c = (row + 1) * stride + s;
      const d = c + 1;
      // Inner
      indices.push(a, b, c, b, d, c);
      // Outer
      const oa = a + layerVerts;
      const ob = b + layerVerts;
      const oc = c + layerVerts;
      const od = d + layerVerts;
      indices.push(oa, oc, ob, ob, oc, od);
    }
  }
  // Stitch perimeter edges
  for (let s = 0; s < segs; s++) {
    const b0 = s;
    const b1 = s + 1;
    indices.push(b0, b0 + layerVerts, b1, b1, b0 + layerVerts, b1 + layerVerts);
    const t0 = rows * stride + s;
    const t1 = t0 + 1;
    indices.push(t0, t1, t0 + layerVerts, t1, t1 + layerVerts, t0 + layerVerts);
  }
  for (let row = 0; row < rows; row++) {
    const l0 = row * stride;
    const l1 = (row + 1) * stride;
    indices.push(l0, l1, l0 + layerVerts, l1, l1 + layerVerts, l0 + layerVerts);
    const r0 = row * stride + segs;
    const r1 = (row + 1) * stride + segs;
    indices.push(r0, r0 + layerVerts, r1, r1, r0 + layerVerts, r1 + layerVerts);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted Gothic pointed sabaton (armored boot) using extruded side profile.
 */
function createPointedSabatonGeo(length: number, width: number, height: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-length * 0.25, 0);
  shape.lineTo(length * 0.45, 0);
  shape.lineTo(length * 0.78, height * 0.25);
  shape.lineTo(length * 0.42, height * 0.72);
  shape.lineTo(-length * 0.16, height);
  shape.lineTo(-length * 0.3, height * 0.55);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: width * 0.22,
    bevelSize: height * 0.14,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-Math.PI / 2); // +X profile becomes +Z forward toe
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted Gothic sallet visor & beak profile (ExtrudeGeometry with bevel).
 */
function createSalletVisorGeo(width: number, height: number, depth: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-depth * 0.2, height * 0.46);
  shape.lineTo(depth * 0.52, height * 0.26);
  shape.lineTo(depth * 0.62, -height * 0.04);
  shape.lineTo(depth * 0.25, -height * 0.48);
  shape.lineTo(-depth * 0.25, -height * 0.36);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: width,
    bevelEnabled: true,
    bevelThickness: width * 0.18,
    bevelSize: height * 0.1,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -width * 0.5);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createTaperedBladeGeo(length: number, baseWidth: number, thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(-baseWidth * 0.5, 0);
  shape.lineTo(baseWidth * 0.5, 0);
  shape.lineTo(baseWidth * 0.38, length * 0.78);
  shape.lineTo(0, length);
  shape.lineTo(-baseWidth * 0.38, length * 0.78);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: thickness * 0.58,
    bevelSize: baseWidth * 0.2,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -thickness * 0.5);
  geo.computeVertexNormals();
  return geo;
}

function createHeaterShieldGeo(width: number, height: number, depth: number): THREE.BufferGeometry {
  const w = width * 0.5;
  const h = height * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-w, h);
  shape.lineTo(w, h);
  shape.quadraticCurveTo(w * 0.98, 0, 0, -h);
  shape.quadraticCurveTo(-w * 0.98, 0, -w, h);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: depth * 0.42,
    bevelSize: width * 0.045,
    bevelSegments: 2,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.rotateY(Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Flowing subdivided cloak with asymmetric tattered hem & clean UVs (uv.y = 1 at shoulders, 0 at hem)
 * so the GLSL cloth wave shader ripples naturally from shoulder anchor down to hem.
 */
function createFlowingCloakGeo(
  topRadius: number,
  botRadius: number,
  height: number,
  thetaStart: number,
  thetaLength: number,
  tatterAmp = 0.08,
): THREE.BufferGeometry {
  const radialSegs = 18;
  const heightSegs = 10;
  const geo = new THREE.CylinderGeometry(
    topRadius,
    botRadius,
    height,
    radialSegs,
    heightSegs,
    true,
    thetaStart,
    thetaLength,
  );
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i); // 1 top, 0 bottom
    const hang = 1 - v;
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    // Natural drapery pleats + tattered scalloped bottom edge
    const pleat = Math.sin(u * Math.PI * 5.0) * 0.045 * hang;
    const tatter = (Math.sin(u * Math.PI * 7.0) * 0.6 + Math.cos(u * Math.PI * 13.0) * 0.4) * tatterAmp * hang * hang;
    pos.setX(i, x * (1 + hang * 0.08));
    pos.setY(i, y - tatter);
    pos.setZ(i, z - hang * hang * 0.16 + pleat);
  }
  geo.computeVertexNormals();
  return geo;
}

function createTaperedHornGeo(
  curve: THREE.CatmullRomCurve3,
  tubularSegs: number,
  rBase: number,
  rTip: number,
  radialSegs: number,
  boneGradient = false,
): THREE.BufferGeometry {
  const geo = new THREE.TubeGeometry(curve, tubularSegs, 1.0, radialSegs, false);
  const pos = geo.attributes.position;
  const ringStride = radialSegs + 1;
  const center = new THREE.Vector3();
  const v = new THREE.Vector3();
  const colors = boneGradient ? new Float32Array(pos.count * 3) : null;

  for (let i = 0; i <= tubularSegs; i++) {
    const t = i / tubularSegs;
    curve.getPointAt(t, center);
    const ridge = 1 + Math.sin(t * Math.PI * 14) * 0.1 * (1 - t);
    const rad = (rBase + (rTip - rBase) * Math.pow(t, 0.76)) * ridge;
    for (let j = 0; j < ringStride; j++) {
      const idx = i * ringStride + j;
      v.fromBufferAttribute(pos, idx);
      v.sub(center).multiplyScalar(rad).add(center);
      pos.setXYZ(idx, v.x, v.y, v.z);
      if (colors) {
        const bone = Math.pow(t, 0.88);
        colors[idx * 3] = THREE.MathUtils.lerp(0.18, 0.68, bone);
        colors[idx * 3 + 1] = THREE.MathUtils.lerp(0.14, 0.56, bone);
        colors[idx * 3 + 2] = THREE.MathUtils.lerp(0.11, 0.38, bone);
      }
    }
  }
  if (colors) {
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  geo.computeVertexNormals();
  return geo;
}

export function createKnightRig(textures: ProceduralTextureSet): KnightRig {
  const group = new THREE.Group();
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  const clothUniforms = { uTime: { value: 0 }, uSpeed: { value: 0 } };

  const steelMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xd8e1ea,
      normalMap: textures.armorSteelNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: textures.armorSteelRough,
      roughness: 0.22,
      metalness: 0.94,
      clearcoat: 0.42,
      clearcoatRoughness: 0.18,
      envMapIntensity: 1.12,
    }),
  );

  const flutedSteelMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x9aa4ae,
      normalMap: textures.armorSteelNormal,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughnessMap: textures.armorSteelRough,
      roughness: 0.34,
      metalness: 0.88,
      clearcoat: 0.24,
      envMapIntensity: 0.85,
    }),
  );

  const chainmailMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x5c646b,
      normalMap: textures.brigandineNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.5,
      metalness: 0.84,
      envMapIntensity: 0.65,
    }),
  );

  const darkBrigandineMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b3128,
      map: textures.brigandineMap,
      normalMap: textures.brigandineNormal,
      normalScale: new THREE.Vector2(1.05, 1.05),
      roughness: 0.74,
      metalness: 0.24,
    }),
  );

  const leatherMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x452b1a,
      roughness: 0.76,
      metalness: 0.08,
    }),
  );

  const brassMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xdab258,
      normalMap: textures.armorSteelNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.24,
      metalness: 0.94,
      clearcoat: 0.38,
      clearcoatRoughness: 0.2,
      envMapIntensity: 1.05,
    }),
  );

  const relicBladeMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xe2e9f0,
      normalMap: textures.armorSteelNormal,
      normalScale: new THREE.Vector2(0.6, 0.6),
      roughness: 0.18,
      metalness: 0.96,
      clearcoat: 0.45,
      emissive: 0x000000,
      emissiveIntensity: 0,
      envMapIntensity: 1.15,
    }),
  );

  const visorSlitMat = trackMat(
    new THREE.MeshStandardMaterial({ color: 0x0b0c0e, roughness: 0.9, metalness: 0.1 }),
  );

  const cloakMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2c4223,
      roughness: 0.88,
      metalness: 0.03,
      side: THREE.DoubleSide,
    }),
  );
  applyClothWaveShader(cloakMat, clothUniforms, 0.065, 'knight');

  const plumeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xa42c20,
      roughness: 0.78,
      metalness: 0.05,
      side: THREE.DoubleSide,
    }),
  );

  const slashMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffe49e,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  const wardMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0x88bef8,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );

  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.contactShadowMap,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    }),
  );
  const contactShadow = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(0.76, 20)), shadowMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.025;
  group.add(contactShadow);

  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  // Articulated Heroic Legs (hipY = 0.74 for athletic proportions, sculpted thigh + calf + pointed sabatons)
  const makeLeg = (side: -1 | 1) => {
    const legRoot = new THREE.Group();
    legRoot.position.set(side * 0.135, 0.74, 0);

    const cuisse = new THREE.Mesh(
      trackGeo(createSculptedLimbGeo(0.32, 0.092, 0.084, 0.068, 0.01)),
      darkBrigandineMat,
    );
    cuisse.position.y = -0.15;
    cuisse.castShadow = true;

    const thighPlate = new THREE.Mesh(
      trackGeo(createCurvedArmorPlateGeo(0.082, 0.22, Math.PI * 0.9, 0.014, 0.85)),
      flutedSteelMat,
    );
    thighPlate.position.set(0, -0.15, 0.01);
    thighPlate.castShadow = true;

    const greave = new THREE.Mesh(
      trackGeo(createSculptedLimbGeo(0.34, 0.072, 0.076, 0.052, 0.024)),
      steelMat,
    );
    greave.position.y = -0.48;
    greave.castShadow = true;

    const kneeCop = new THREE.Mesh(
      trackGeo(createCurvedArmorPlateGeo(0.086, 0.13, Math.PI * 0.95, 0.016, 0.82)),
      steelMat,
    );
    kneeCop.position.set(0, -0.31, 0.016);
    kneeCop.castShadow = true;

    const kneeRim = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(0.074, 0.011, 6, 12, Math.PI * 0.9)),
      brassMat,
    );
    kneeRim.rotation.x = Math.PI / 2;
    kneeRim.rotation.z = -Math.PI * 0.45;
    kneeRim.position.set(0, -0.31, 0.025);

    const sabaton = new THREE.Mesh(
      trackGeo(createPointedSabatonGeo(0.24, 0.092, 0.078)),
      steelMat,
    );
    sabaton.position.set(0, -0.73, 0.035);
    sabaton.castShadow = true;

    legRoot.add(cuisse, thighPlate, greave, kneeCop, kneeRim, sabaton);
    return { legRoot, greave, sabaton };
  };

  const leftLegObj = makeLeg(-1);
  const rightLegObj = makeLeg(1);

  // Waist Mail Skirt + Curved Overlapping Hip Tassets
  const mailSkirt = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.185, 0.255, 0.24, 14)), chainmailMat);
  mailSkirt.position.y = 0.74;
  mailSkirt.castShadow = true;

  const tassetGeo = trackGeo(createCurvedArmorPlateGeo(0.22, 0.22, Math.PI * 0.42, 0.016, 0.88));
  const tassetL = new THREE.Mesh(tassetGeo, steelMat);
  tassetL.position.set(-0.07, 0.72, 0.02);
  tassetL.rotation.set(-0.1, -0.68, 0.06);
  const tassetR = new THREE.Mesh(tassetGeo, steelMat);
  tassetR.position.set(0.07, 0.72, 0.02);
  tassetR.rotation.set(-0.1, 0.68, -0.06);

  // Sculpted Anatomical Under-Tunic & Fluted V-Taper Cuirass (zero box geometry)
  const torso = new THREE.Mesh(
    trackGeo(createSculptedCuirassGeo(0.56, 0.175, 0.135, 0.245, 0.175, 0.025)),
    darkBrigandineMat,
  );
  torso.position.y = 1.04;
  torso.castShadow = true;

  const armorGroup = new THREE.Group();
  const breastplate = new THREE.Mesh(
    trackGeo(createSculptedCuirassGeo(0.42, 0.185, 0.142, 0.262, 0.188, 0.055)),
    steelMat,
  );
  breastplate.position.y = 1.1;
  breastplate.castShadow = true;

  // Center breastplate keel ridge + waist fauld trim
  const chestKeel = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.014, 0.01, 0.34, 6)), brassMat);
  chestKeel.position.set(0, 1.1, 0.198);

  const gorget = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.145, 0.22, 0.11, 14)), steelMat);
  gorget.scale.set(1.06, 1, 0.88);
  gorget.position.y = 1.33;
  const gorgetTrim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.165, 0.015, 8, 18)), brassMat);
  gorgetTrim.rotation.x = Math.PI / 2;
  gorgetTrim.scale.set(1.06, 0.9, 1);
  gorgetTrim.position.y = 1.31;

  // Sun-crest chest emblem
  const sunMedallion = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.055, 0.055, 0.022, 12)), brassMat);
  sunMedallion.rotation.x = Math.PI / 2;
  sunMedallion.position.set(0, 1.14, 0.205);

  // Sculpted diagonal leather baldric
  const baldric = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.225, 0.026, 6, 18)),
    leatherMat,
  );
  baldric.scale.set(1.1, 1.4, 0.78);
  baldric.position.set(0, 1.12, 0);
  baldric.rotation.set(0.12, 0.15, 0.62);

  armorGroup.add(breastplate, chestKeel, gorget, gorgetTrim, sunMedallion, baldric);

  // Waist belt + buckle + hanging scabbard at left hip
  const belt = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.195, 0.205, 0.075, 16)), leatherMat);
  belt.scale.set(1.06, 1, 0.8);
  belt.position.y = 0.82;
  const buckle = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.042, 0)), brassMat);
  buckle.scale.set(1.1, 1.2, 0.45);
  buckle.position.set(0, 0.82, 0.165);

  const scabbard = new THREE.Mesh(trackGeo(createTaperedBladeGeo(0.74, 0.052, 0.026)), leatherMat);
  scabbard.position.set(-0.23, 0.78, -0.02);
  scabbard.rotation.x = Math.PI * 1.18;
  scabbard.rotation.z = 0.16;
  const scabbardChape = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.026, 0.1, 6)), brassMat);
  scabbardChape.position.y = 0.75;
  scabbard.add(scabbardChape);

  // Articulated Sculpted Curved Pauldrons (overlapping curved shells + brass piping)
  const makePauldron = (side: -1 | 1) => {
    const pGroup = new THREE.Group();
    pGroup.position.set(side * 0.275, 1.25, 0);

    const upper = new THREE.Mesh(
      trackGeo(new THREE.SphereGeometry(0.155, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58)),
      steelMat,
    );
    upper.scale.set(1.08, 0.88, 1.15);
    upper.rotation.z = -side * 0.34;
    upper.castShadow = true;

    const rim = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.148, 0.014, 6, 16)), brassMat);
    rim.rotation.x = Math.PI / 2;
    rim.rotation.y = -side * 0.34;
    rim.position.y = -0.015;

    const lowerLame = new THREE.Mesh(
      trackGeo(createCurvedArmorPlateGeo(0.14, 0.1, Math.PI * 0.85, 0.014, 0.86)),
      flutedSteelMat,
    );
    lowerLame.position.set(side * 0.03, -0.085, 0);
    lowerLame.rotation.y = side * Math.PI * 0.5;
    lowerLame.rotation.x = -0.22;

    const besagew = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.048, 0.048, 0.018, 10)), brassMat);
    besagew.rotation.x = Math.PI / 2;
    besagew.position.set(side * 0.02, -0.01, 0.14);

    pGroup.add(upper, rim, lowerLame, besagew);
    return pGroup;
  };
  const pLeft = makePauldron(-1);
  const pRight = makePauldron(1);

  // Flowing Subdivided Cloak with GLSL Cloth Wave Shader + Shoulder Mantle
  const cloakGroup = new THREE.Group();
  const cloakMesh = new THREE.Mesh(
    trackGeo(createFlowingCloakGeo(0.22, 0.36, 0.94, Math.PI * 0.56, Math.PI * 0.88, 0.038)),
    cloakMat,
  );
  cloakMesh.position.set(0, 0.84, -0.06);
  cloakMesh.rotation.x = 0.09;
  cloakMesh.castShadow = true;
  const cloakMantle = new THREE.Mesh(
    trackGeo(createFlowingCloakGeo(0.23, 0.28, 0.16, Math.PI * 0.52, Math.PI * 0.96, 0.01)),
    cloakMat,
  );
  cloakMantle.position.set(0, 1.27, -0.02);
  cloakGroup.add(cloakMesh, cloakMantle);

  // Sculpted Gothic Sallet Helm (curved skull + pointed beak visor + brass brow + curved plume)
  const helmGroup = new THREE.Group();
  helmGroup.position.set(0, 1.5, 0);

  const helmSkull = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.164, 16, 12)), steelMat);
  helmSkull.scale.set(0.94, 1.08, 1.15);
  helmSkull.position.y = 0.04;
  helmSkull.castShadow = true;

  const helmComb = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.172, 0.02, 6, 16, Math.PI * 0.95)),
    brassMat,
  );
  helmComb.rotation.y = Math.PI / 2;
  helmComb.position.set(0, 0.05, -0.01);

  const helmVisor = new THREE.Mesh(
    trackGeo(createSalletVisorGeo(0.235, 0.14, 0.215)),
    steelMat,
  );
  helmVisor.position.set(0, -0.015, 0.08);
  helmVisor.castShadow = true;

  const helmBrow = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.158, 0.015, 6, 14, Math.PI * 0.85)),
    brassMat,
  );
  helmBrow.rotation.x = Math.PI / 2;
  helmBrow.rotation.z = -Math.PI * 0.425;
  helmBrow.position.set(0, 0.045, 0.042);

  const visorSlit = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.18, 0.024, 0.07)), visorSlitMat);
  visorSlit.position.set(0, 0.012, 0.172);

  const bevor = new THREE.Mesh(
    trackGeo(createCurvedArmorPlateGeo(0.158, 0.125, Math.PI * 0.84, 0.016, 0.84)),
    flutedSteelMat,
  );
  bevor.position.set(0, -0.09, 0.022);

  const lobsterTail = new THREE.Mesh(
    trackGeo(createCurvedArmorPlateGeo(0.175, 0.16, Math.PI * 0.72, 0.014, 1.15)),
    flutedSteelMat,
  );
  lobsterTail.position.set(0, -0.095, -0.035);
  lobsterTail.rotation.y = Math.PI;
  lobsterTail.rotation.x = -0.58;

  const plumeSocket = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.034, 0.042, 0.06, 8)), brassMat);
  plumeSocket.position.set(0, 0.21, -0.02);

  const plumeCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0.22, -0.02),
    new THREE.Vector3(0, 0.26, -0.17),
    new THREE.Vector3(0, 0.12, -0.32),
  ]);
  const plume = new THREE.Mesh(trackGeo(createTaperedHornGeo(plumeCurve, 10, 0.05, 0.012, 8)), plumeMat);

  helmGroup.add(helmSkull, helmComb, helmVisor, helmBrow, visorSlit, bevor, lobsterTail, plumeSocket, plume);

  // Right Arm + Articulated Vambrace + Detailed Tapered Longsword
  const rightArm = new THREE.Group();
  rightArm.position.set(0.32, 1.2, 0);
  const rRerebrace = new THREE.Mesh(
    trackGeo(createSculptedLimbGeo(0.22, 0.062, 0.058, 0.048, 0)),
    flutedSteelMat,
  );
  rRerebrace.position.y = -0.1;
  const rCouter = new THREE.Mesh(
    trackGeo(createCurvedArmorPlateGeo(0.065, 0.09, Math.PI * 0.9, 0.014, 0.9)),
    brassMat,
  );
  rCouter.position.set(0, -0.21, -0.01);
  rCouter.rotation.y = Math.PI;
  const rGauntlet = new THREE.Mesh(
    trackGeo(createSculptedLimbGeo(0.23, 0.056, 0.052, 0.042, 0)),
    steelMat,
  );
  rGauntlet.position.y = -0.32;
  rGauntlet.castShadow = true;
  rightArm.add(rRerebrace, rCouter, rGauntlet);

  const swordGroup = new THREE.Group();
  swordGroup.position.set(0, -0.43, 0.13);
  swordGroup.rotation.x = Math.PI * 0.42;
  const hilt = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.02, 0.023, 0.24, 8)), leatherMat);
  const pommel = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.04, 0.04, 0.03, 10)), brassMat);
  pommel.rotation.z = Math.PI / 2;
  pommel.position.y = -0.135;
  const guard = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.02, 0.02, 0.34, 8)), brassMat);
  guard.rotation.z = Math.PI / 2;
  guard.position.y = 0.125;
  const quillonL = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.024, 8, 6)), brassMat);
  quillonL.position.set(-0.175, 0.13, 0);
  const quillonR = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.024, 8, 6)), brassMat);
  quillonR.position.set(0.175, 0.13, 0);
  const blade = new THREE.Mesh(trackGeo(createTaperedBladeGeo(1.14, 0.078, 0.02)), relicBladeMat);
  blade.position.y = 0.145;
  blade.castShadow = true;
  const fuller = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.015, 0.72, 0.028)), darkBrigandineMat);
  fuller.position.y = 0.52;
  swordGroup.add(hilt, pommel, guard, quillonL, quillonR, blade, fuller);
  rightArm.add(swordGroup);

  // Left Arm + Sculpted Sun-Crest Heater Shield + Ward Ring
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.32, 1.2, 0);
  const lRerebrace = new THREE.Mesh(
    trackGeo(createSculptedLimbGeo(0.22, 0.062, 0.058, 0.048, 0)),
    flutedSteelMat,
  );
  lRerebrace.position.y = -0.1;
  const lGauntlet = new THREE.Mesh(
    trackGeo(createSculptedLimbGeo(0.22, 0.056, 0.052, 0.042, 0)),
    steelMat,
  );
  lGauntlet.position.y = -0.31;
  leftArm.add(lRerebrace, lGauntlet);

  const shieldGroup = new THREE.Group();
  shieldGroup.position.set(-0.18, -0.22, 0.16);
  shieldGroup.rotation.y = -0.52;
  const shieldPlate = new THREE.Mesh(trackGeo(createHeaterShieldGeo(0.52, 0.7, 0.046)), brassMat);
  shieldPlate.castShadow = true;
  const shieldInner = new THREE.Mesh(trackGeo(createHeaterShieldGeo(0.43, 0.59, 0.056)), darkBrigandineMat);
  const shieldBoss = new THREE.Mesh(trackGeo(new THREE.SphereGeometry(0.08, 10, 8)), brassMat);
  shieldBoss.scale.set(0.65, 1, 1);
  shieldBoss.position.set(-0.028, 0.04, 0);
  const shieldCrossV = new THREE.Mesh(trackGeo(new RoundedBoxGeometry(0.066, 0.46, 0.032, 1, 0.01)), brassMat);
  const shieldCrossH = new THREE.Mesh(trackGeo(new RoundedBoxGeometry(0.066, 0.032, 0.34, 1, 0.01)), brassMat);
  shieldCrossH.position.y = 0.05;
  const sunRayGeo = trackGeo(new RoundedBoxGeometry(0.064, 0.24, 0.02, 1, 0.008));
  const shieldRayA = new THREE.Mesh(sunRayGeo, brassMat);
  shieldRayA.position.set(0, 0.05, 0);
  shieldRayA.rotation.x = Math.PI * 0.25;
  const shieldRayB = new THREE.Mesh(sunRayGeo, brassMat);
  shieldRayB.position.set(0, 0.05, 0);
  shieldRayB.rotation.x = -Math.PI * 0.25;
  shieldGroup.add(shieldPlate, shieldInner, shieldBoss, shieldCrossV, shieldCrossH, shieldRayA, shieldRayB);
  leftArm.add(shieldGroup);

  const wardMesh = new THREE.Mesh(trackGeo(new THREE.RingGeometry(0.46, 0.58, 24)), wardMat);
  wardMesh.position.set(-0.12, 1.08, 0.62);
  bodyPivot.add(wardMesh);

  const relicAuraMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xffd068,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  const relicRing = new THREE.Mesh(trackGeo(new THREE.RingGeometry(0.54, 0.6, 24)), relicAuraMat);
  relicRing.rotation.x = -Math.PI / 2;
  relicRing.position.y = 0.045;
  group.add(relicRing);

  const slashArc = new THREE.Mesh(
    trackGeo(new THREE.RingGeometry(0.86, 1.92, 24, 1, -Math.PI * 0.45, Math.PI * 0.9)),
    slashMat,
  );
  slashArc.rotation.x = -Math.PI / 2;
  slashArc.position.y = 1.05;
  group.add(slashArc);

  bodyPivot.add(
    leftLegObj.legRoot,
    rightLegObj.legRoot,
    mailSkirt,
    tassetL,
    tassetR,
    torso,
    armorGroup,
    belt,
    buckle,
    scabbard,
    pLeft,
    pRight,
    cloakGroup,
    helmGroup,
    rightArm,
    leftArm,
  );

  return {
    group,
    contactShadow,
    update(player, equipped, contactShadows, elapsed = 0) {
      group.position.set(player.x, 0, player.z);
      const targetYaw = Math.atan2(player.facingX, player.facingZ);
      bodyPivot.rotation.y = targetYaw;
      slashArc.rotation.z = targetYaw - Math.PI / 2;
      contactShadow.visible = contactShadows;

      clothUniforms.uTime.value = elapsed;
      const moveSpeed = Math.hypot(player.vx, player.vz) / 6.2;
      clothUniforms.uSpeed.value = THREE.MathUtils.lerp(clothUniforms.uSpeed.value, moveSpeed, 0.2);

      swordGroup.visible = Boolean(equipped.weapon);
      shieldGroup.visible = Boolean(equipped.shield);
      helmGroup.visible = Boolean(equipped.helm);
      armorGroup.visible = Boolean(equipped.armor);
      cloakGroup.visible = Boolean(equipped.cloak);
      const bootsOn = Boolean(equipped.boots);
      leftLegObj.greave.visible = bootsOn;
      rightLegObj.greave.visible = bootsOn;
      leftLegObj.sabaton.visible = bootsOn;
      rightLegObj.sabaton.visible = bootsOn;

      const hasRelic = equipped.ring === 'amber_ring' || equipped.ring === 'fallen_sun_crest';
      const isSunCrest = equipped.ring === 'fallen_sun_crest';
      relicRing.visible = hasRelic;
      if (hasRelic) {
        relicAuraMat.color.setHex(isSunCrest ? 0xffe07a : 0xffa644);
        relicAuraMat.opacity = 0.25 + Math.sin(elapsed * 3.5) * 0.08;
        relicBladeMat.emissive.setHex(isSunCrest ? 0x62420e : 0x452406);
        relicBladeMat.emissiveIntensity = isSunCrest ? 0.35 : 0.2;
      } else {
        relicBladeMat.emissive.setHex(0x000000);
        relicBladeMat.emissiveIntensity = 0;
      }

      steelMat.emissive.setHex(player.hitFlashTimer > 0 ? 0x992618 : 0x000000);
      steelMat.emissiveIntensity = player.hitFlashTimer > 0 ? 0.55 : 0;

      const gait = player.action === 'move' || player.action === 'block' ? Math.sin(player.distanceMoved * 3.6) : 0;
      const idleBreath = player.action === 'idle' ? Math.sin(elapsed * 2.4) * 0.015 : 0;
      const isIdle = player.action === 'idle';
      leftLegObj.legRoot.rotation.x = isIdle ? -0.14 : gait * 0.56;
      rightLegObj.legRoot.rotation.x = isIdle ? 0.15 : -gait * 0.56;

      bodyPivot.position.y = (isIdle ? -0.015 : Math.abs(gait) * 0.046) + idleBreath;
      bodyPivot.rotation.x = player.action === 'move' ? 0.08 : isIdle ? 0.035 : 0;
      bodyPivot.rotation.z = 0;
      rightArm.rotation.set(isIdle ? -0.34 : -0.16, 0, isIdle ? -0.18 : -0.08);
      leftArm.rotation.set(isIdle ? -0.32 : -0.18, isIdle ? -0.36 : -0.22, 0);
      slashMat.opacity = 0;
      wardMat.opacity = 0;

      if (player.action === 'quick_cut') {
        const p = player.actionTimer / (player.actionDuration || 0.37);
        const swing = p < 0.25 ? -0.95 : Math.sin(((p - 0.25) / 0.75) * Math.PI) * 1.52;
        rightArm.rotation.x = -0.9 + swing * 0.65;
        rightArm.rotation.y = -1.15 + swing * 1.9;
        bodyPivot.rotation.y += (p < 0.25 ? -0.18 : 0.24) * Math.sin(p * Math.PI);
        if (p > 0.2 && p < 0.72) {
          slashMat.opacity = 0.56 * Math.sin(((p - 0.2) / 0.52) * Math.PI);
          slashMat.color.setHex(0xffe6a6);
        }
      } else if (player.action === 'heavy_strike') {
        const p = player.actionTimer / (player.actionDuration || 0.63);
        const swing = p < 0.38 ? -1.45 : Math.sin(((p - 0.38) / 0.62) * Math.PI) * 2.2;
        rightArm.rotation.x = -1.65 + swing * 1.15;
        bodyPivot.rotation.x = p < 0.38 ? -0.18 : 0.26;
        if (p > 0.34 && p < 0.78) {
          slashMat.opacity = 0.68 * Math.sin(((p - 0.34) / 0.44) * Math.PI);
          slashMat.color.setHex(0xff9c4a);
        }
      } else if (player.action === 'dodge') {
        const p = player.actionTimer / (player.actionDuration || 0.34);
        bodyPivot.rotation.x = p * Math.PI * 2;
        bodyPivot.position.y = Math.sin(p * Math.PI) * 0.36;
      } else if (player.action === 'block') {
        leftArm.rotation.y = -0.88;
        leftArm.rotation.x = -0.58;
        bodyPivot.position.y -= 0.04;
        wardMat.opacity = 0.34;
        wardMat.color.setHex(0x88bef8);
      } else if (player.action === 'parry') {
        leftArm.rotation.y = -1.08;
        leftArm.rotation.x = -0.88;
        rightArm.rotation.x = -0.58;
        wardMat.opacity = 0.62;
        wardMat.color.setHex(0xffe484);
      } else if (player.action === 'heal') {
        leftArm.rotation.x = -0.9;
        wardMat.opacity = 0.45;
        wardMat.color.setHex(0xf8ca58);
      } else if (player.action === 'ko') {
        bodyPivot.rotation.x = -Math.PI / 2;
        bodyPivot.position.y = 0.26;
      }
    },
    dispose() {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}

export function createSentinelRig(textures: ProceduralTextureSet): SentinelRig {
  const group = new THREE.Group();
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geos.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    mats.push(m);
    return m;
  };

  const capeUniforms = { uTime: { value: 0 }, uSpeed: { value: 0 } };

  const armorMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x6c775c,
      map: textures.darkIronMap,
      normalMap: textures.darkIronNormal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: textures.stoneTileRough,
      roughness: 0.4,
      metalness: 0.84,
      clearcoat: 0.22,
      clearcoatRoughness: 0.32,
      envMapIntensity: 0.88,
    }),
  );

  const darkIronMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x262922,
      normalMap: textures.darkIronNormal,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughness: 0.46,
      metalness: 0.78,
      envMapIntensity: 0.65,
    }),
  );

  const bladeSteelMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x8e988e,
      normalMap: textures.armorSteelNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: textures.armorSteelRough,
      roughness: 0.26,
      metalness: 0.92,
      clearcoat: 0.28,
      emissive: 0x240b02,
      emissiveIntensity: 0,
      envMapIntensity: 1.0,
    }),
  );

  const hornMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      normalMap: textures.barkNormal,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: 0.44,
      metalness: 0.12,
    }),
  );

  const goldTrimMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xcda44a,
      normalMap: textures.armorSteelNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughness: 0.25,
      metalness: 0.92,
      clearcoat: 0.34,
      envMapIntensity: 1.05,
    }),
  );

  const warCapeMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x351a16,
      roughness: 0.9,
      metalness: 0.04,
      side: THREE.DoubleSide,
    }),
  );
  applyClothWaveShader(warCapeMat, capeUniforms, 0.11, 'sentinel');

  const eyeGlowMat = trackMat(new THREE.MeshBasicMaterial({ color: 0xff8224 }));
  const telegraphMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: 0xe85a24,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );

  const shadowMat = trackMat(
    new THREE.MeshBasicMaterial({
      map: textures.contactShadowMap,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
    }),
  );
  const contactShadow = new THREE.Mesh(trackGeo(new THREE.CircleGeometry(1.5, 24)), shadowMat);
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.025;
  group.add(contactShadow);

  const telegraphRing = new THREE.Mesh(trackGeo(new THREE.RingGeometry(2.85, 3.25, 36)), telegraphMat);
  telegraphRing.rotation.x = -Math.PI / 2;
  telegraphRing.position.y = 0.04;
  group.add(telegraphRing);

  const bodyPivot = new THREE.Group();
  group.add(bodyPivot);

  // Articulated Powerful Colossus Legs (hipY = 1.08, sculpted thighs + flared greaves + spiked sabatons)
  const makeBossLeg = (side: -1 | 1) => {
    const legRoot = new THREE.Group();
    legRoot.position.set(side * 0.255, 1.08, 0);

    const thigh = new THREE.Mesh(
      trackGeo(createSculptedLimbGeo(0.5, 0.175, 0.16, 0.128, 0.015)),
      darkIronMat,
    );
    thigh.position.y = -0.22;
    thigh.castShadow = true;

    const thighArmor = new THREE.Mesh(
      trackGeo(createCurvedArmorPlateGeo(0.155, 0.34, Math.PI * 0.9, 0.024, 0.84)),
      armorMat,
    );
    thighArmor.position.set(0, -0.21, 0.02);
    thighArmor.castShadow = true;

    const greave = new THREE.Mesh(
      trackGeo(createSculptedLimbGeo(0.52, 0.135, 0.148, 0.105, 0.038)),
      armorMat,
    );
    greave.position.y = -0.72;
    greave.castShadow = true;

    const kneeCop = new THREE.Mesh(
      trackGeo(createCurvedArmorPlateGeo(0.155, 0.23, Math.PI * 0.95, 0.028, 0.78)),
      armorMat,
    );
    kneeCop.position.set(0, -0.47, 0.03);
    kneeCop.castShadow = true;

    const kneeSpike = new THREE.Mesh(trackGeo(new THREE.ConeGeometry(0.052, 0.19, 6)), goldTrimMat);
    kneeSpike.rotation.x = Math.PI * 0.34;
    kneeSpike.position.set(0, -0.45, 0.2);

    const sabaton = new THREE.Mesh(
      trackGeo(createPointedSabatonGeo(0.42, 0.19, 0.14)),
      darkIronMat,
    );
    sabaton.position.set(0, -1.07, 0.07);
    sabaton.castShadow = true;

    legRoot.add(thigh, thighArmor, greave, kneeCop, kneeSpike, sabaton);
    return legRoot;
  };
  const leftLeg = makeBossLeg(-1);
  const rightLeg = makeBossLeg(1);

  // Curved Segmented Armored Tassets + Battle Skirt (wrapping hips instead of flat blocks)
  const tassetGeo = trackGeo(createCurvedArmorPlateGeo(0.36, 0.44, Math.PI * 0.44, 0.026, 0.9));
  const tassetL = new THREE.Mesh(tassetGeo, darkIronMat);
  tassetL.position.set(-0.1, 1.0, 0.03);
  tassetL.rotation.set(-0.12, -0.74, 0.08);
  const tassetR = new THREE.Mesh(tassetGeo, darkIronMat);
  tassetR.position.set(0.1, 1.0, 0.03);
  tassetR.rotation.set(-0.12, 0.74, -0.08);

  const tassetTrimGeo = trackGeo(createCurvedArmorPlateGeo(0.368, 0.06, Math.PI * 0.45, 0.03, 0.96));
  const tassetTrimL = new THREE.Mesh(tassetTrimGeo, goldTrimMat);
  tassetTrimL.position.set(-0.1, 0.83, 0.05);
  tassetTrimL.rotation.copy(tassetL.rotation);
  const tassetTrimR = new THREE.Mesh(tassetTrimGeo, goldTrimMat);
  tassetTrimR.position.set(0.1, 0.83, 0.05);
  tassetTrimR.rotation.copy(tassetR.rotation);

  // Dramatic V-Taper Anatomical Cuirass (pinched waist 0.31 -> broad chest 0.54, zero box slabs)
  const abdomen = new THREE.Mesh(
    trackGeo(createSculptedCuirassGeo(0.56, 0.31, 0.23, 0.39, 0.28, 0.03)),
    darkIronMat,
  );
  abdomen.position.y = 1.32;
  abdomen.castShadow = true;

  // Segmented curved waist fauld lames
  const fauldPlates = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const lame = new THREE.Mesh(
      trackGeo(createCurvedArmorPlateGeo(0.35 + i * 0.022, 0.11, Math.PI * 1.15, 0.022, 1.06)),
      i === 1 ? goldTrimMat : armorMat,
    );
    lame.scale.set(1.04, 1, 0.78);
    lame.position.y = 1.12 + i * 0.11;
    fauldPlates.add(lame);
  }

  const torso = new THREE.Mesh(
    trackGeo(createSculptedCuirassGeo(0.76, 0.33, 0.24, 0.54, 0.37, 0.09)),
    armorMat,
  );
  torso.position.y = 1.74;
  torso.castShadow = true;

  // Breastplate keel ridge & chest rib filigree
  const chestKeel = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.032, 0.02, 0.56, 8)), goldTrimMat);
  chestKeel.position.set(0, 1.78, 0.39);

  const shoulderYoke = new THREE.Mesh(
    trackGeo(createSculptedCuirassGeo(0.24, 0.44, 0.31, 0.5, 0.34, 0.02)),
    darkIronMat,
  );
  shoulderYoke.position.y = 2.08;

  const neckCollar = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.31, 0.044, 8, 18)), goldTrimMat);
  neckCollar.rotation.x = Math.PI / 2;
  neckCollar.scale.set(1.08, 0.9, 1);
  neckCollar.position.y = 2.18;

  // Dorsal spine ridge plates for crisp 3/4 rear silhouette
  const spineGroup = new THREE.Group();
  for (let s = 0; s < 5; s++) {
    const fin = new THREE.Mesh(
      trackGeo(new THREE.ConeGeometry(0.075, 0.24, 4)),
      s % 2 === 0 ? goldTrimMat : darkIronMat,
    );
    fin.rotation.x = -Math.PI * 0.42;
    fin.position.set(0, 1.44 + s * 0.17, -0.35);
    spineGroup.add(fin);
  }

  // Molten Eclipse Core embedded in chest
  const eclipseRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.145, 0.026, 8, 18)), goldTrimMat);
  eclipseRing.position.set(0, 1.82, 0.4);
  const eclipseCore = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.095, 0.095, 0.03, 12)), eyeGlowMat);
  eclipseCore.rotation.x = Math.PI / 2;
  eclipseCore.position.set(0, 1.82, 0.39);

  const warBelt = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.34, 0.35, 0.14, 16)), darkIronMat);
  warBelt.scale.set(1.06, 1, 0.78);
  warBelt.position.y = 1.09;
  const beltBuckle = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.11, 0)), goldTrimMat);
  beltBuckle.scale.set(1, 1.2, 0.55);
  beltBuckle.position.set(0, 1.09, 0.285);

  // Tattered Flowing War Cape anchored to shoulder yoke with GLSL cloth motion
  const warCape = new THREE.Mesh(
    trackGeo(createFlowingCloakGeo(0.42, 0.78, 1.62, Math.PI * 0.58, Math.PI * 0.84, 0.11)),
    warCapeMat,
  );
  warCape.position.set(0, 1.38, -0.1);
  warCape.rotation.x = 0.17;
  warCape.castShadow = true;

  // Swept Curved Gothic Pauldrons (curved armor lames + bronze ridges + curved horns, zero box slabs)
  const makeSentinelPauldron = (side: -1 | 1) => {
    const pGroup = new THREE.Group();
    pGroup.position.set(side * 0.56, 2.02, 0);

    const upperDome = new THREE.Mesh(
      trackGeo(new THREE.SphereGeometry(0.34, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58)),
      armorMat,
    );
    upperDome.scale.set(1.05, 0.82, 1.18);
    upperDome.rotation.z = -side * 0.36;
    upperDome.castShadow = true;

    const rimArc = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.32, 0.026, 8, 18)), goldTrimMat);
    rimArc.rotation.x = Math.PI / 2;
    rimArc.rotation.y = -side * 0.36;
    rimArc.scale.set(1.05, 1.16, 1);
    rimArc.position.y = -0.02;

    const midLame = new THREE.Mesh(
      trackGeo(createCurvedArmorPlateGeo(0.28, 0.18, Math.PI * 0.9, 0.026, 0.9)),
      darkIronMat,
    );
    midLame.position.set(side * 0.06, -0.14, 0);
    midLame.rotation.y = side * Math.PI * 0.5;
    midLame.rotation.x = -0.28;
    midLame.castShadow = true;

    const lowLame = new THREE.Mesh(
      trackGeo(createCurvedArmorPlateGeo(0.24, 0.16, Math.PI * 0.85, 0.022, 0.86)),
      armorMat,
    );
    lowLame.position.set(side * 0.1, -0.26, 0);
    lowLame.rotation.y = side * Math.PI * 0.5;
    lowLame.rotation.x = -0.35;

    const crestArc = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(0.36, 0.024, 6, 14, Math.PI * 0.72)),
      goldTrimMat,
    );
    crestArc.rotation.y = Math.PI / 2;
    crestArc.rotation.z = Math.PI * 0.14;
    crestArc.rotation.x = -side * 0.25;
    crestArc.position.set(side * 0.04, 0.02, 0);

    const spikeCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.08, 0.14, 0),
      new THREE.Vector3(side * 0.22, 0.34, -0.04),
      new THREE.Vector3(side * 0.3, 0.52, -0.08),
    ]);
    const spikeTop = new THREE.Mesh(trackGeo(createTaperedHornGeo(spikeCurve, 8, 0.065, 0.01, 7)), goldTrimMat);

    pGroup.add(upperDome, rimArc, midLame, lowLame, crestArc, spikeTop);
    return pGroup;
  };
  const pLeft = makeSentinelPauldron(-1);
  const pRight = makeSentinelPauldron(1);

  // Sculpted Horned Greathelm (contoured tapered helm + angled visor + molten eye slits + ribbed bull horns)
  const helmGroup = new THREE.Group();
  helmGroup.position.set(0, 2.38, 0);

  const head = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.22, 0.265, 0.46, 16)), armorMat);
  head.scale.set(0.95, 1, 1.06);
  head.castShadow = true;

  const helmDome = new THREE.Mesh(
    trackGeo(new THREE.SphereGeometry(0.225, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55)),
    armorMat,
  );
  helmDome.position.y = 0.21;
  helmDome.scale.set(0.95, 0.85, 1.06);

  const browCrown = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.235, 0.028, 8, 18)), goldTrimMat);
  browCrown.rotation.x = Math.PI / 2;
  browCrown.scale.set(0.96, 1.08, 1);
  browCrown.position.y = 0.16;

  const helmCrest = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.26, 0.03, 6, 16, Math.PI * 0.88)),
    goldTrimMat,
  );
  helmCrest.rotation.y = Math.PI / 2;
  helmCrest.position.set(0, 0.14, 0);

  const visorPlate = new THREE.Mesh(
    trackGeo(createSalletVisorGeo(0.28, 0.24, 0.22)),
    darkIronMat,
  );
  visorPlate.position.set(0, -0.02, 0.16);

  // Twin angled molten eye slits (not a flat glowing brick)
  const eyeSlitGeo = trackGeo(new THREE.BoxGeometry(0.085, 0.028, 0.05));
  const eyeL = new THREE.Mesh(eyeSlitGeo, eyeGlowMat);
  eyeL.position.set(-0.075, 0.055, 0.255);
  eyeL.rotation.z = -0.18;
  const eyeR = new THREE.Mesh(eyeSlitGeo, eyeGlowMat);
  eyeR.position.set(0.075, 0.055, 0.255);
  eyeR.rotation.z = 0.18;

  const hornCurveL = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.2, 0.14, 0),
    new THREE.Vector3(-0.62, 0.36, 0.06),
    new THREE.Vector3(-0.6, 0.82, 0.22),
    new THREE.Vector3(-0.36, 1.14, 0.34),
  ]);
  const hornCurveR = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.2, 0.14, 0),
    new THREE.Vector3(0.62, 0.36, 0.06),
    new THREE.Vector3(0.6, 0.82, 0.22),
    new THREE.Vector3(0.36, 1.14, 0.34),
  ]);
  const hornL = new THREE.Mesh(trackGeo(createTaperedHornGeo(hornCurveL, 16, 0.102, 0.014, 10, true)), hornMat);
  hornL.castShadow = true;
  const hornR = new THREE.Mesh(trackGeo(createTaperedHornGeo(hornCurveR, 16, 0.102, 0.014, 10, true)), hornMat);
  hornR.castShadow = true;
  const hornCollarL = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.11, 0.022, 6, 12)), goldTrimMat);
  hornCollarL.position.set(-0.22, 0.15, 0.01);
  hornCollarL.rotation.y = Math.PI * 0.45;
  const hornCollarR = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.11, 0.022, 6, 12)), goldTrimMat);
  hornCollarR.position.set(0.22, 0.15, 0.01);
  hornCollarR.rotation.y = -Math.PI * 0.45;

  helmGroup.add(head, helmDome, browCrown, helmCrest, visorPlate, eyeL, eyeR, hornL, hornR, hornCollarL, hornCollarR);

  // Right Arm + Sculpted Vambrace + Colossal Runic Greatsword
  const rightArm = new THREE.Group();
  rightArm.position.set(0.6, 1.94, 0);
  const rUpper = new THREE.Mesh(
    trackGeo(createSculptedLimbGeo(0.4, 0.118, 0.11, 0.092, 0)),
    darkIronMat,
  );
  rUpper.position.y = -0.17;
  const rCouter = new THREE.Mesh(
    trackGeo(createCurvedArmorPlateGeo(0.125, 0.15, Math.PI * 0.9, 0.02, 0.88)),
    goldTrimMat,
  );
  rCouter.position.set(0, -0.37, -0.02);
  rCouter.rotation.y = Math.PI;
  const rVambrace = new THREE.Mesh(
    trackGeo(createSculptedLimbGeo(0.44, 0.11, 0.105, 0.082, 0)),
    armorMat,
  );
  rVambrace.position.y = -0.56;
  rVambrace.castShadow = true;
  rightArm.add(rUpper, rCouter, rVambrace);

  const greatSword = new THREE.Group();
  greatSword.position.set(0, -0.78, 0.18);
  greatSword.rotation.x = Math.PI * 0.38;
  const gHilt = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.04, 0.042, 0.48, 8)), darkIronMat);
  const gPommel = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.092, 0)), goldTrimMat);
  gPommel.position.y = -0.27;
  const gGuard = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.044, 0.044, 0.76, 8)), goldTrimMat);
  gGuard.rotation.z = Math.PI / 2;
  gGuard.position.y = 0.24;
  const fangGeo = trackGeo(new THREE.ConeGeometry(0.048, 0.22, 5));
  const gFangL = new THREE.Mesh(fangGeo, goldTrimMat);
  gFangL.position.set(-0.36, 0.31, 0);
  gFangL.rotation.z = 0.45;
  const gFangR = new THREE.Mesh(fangGeo, goldTrimMat);
  gFangR.position.set(0.36, 0.31, 0);
  gFangR.rotation.z = -0.45;
  const gBlade = new THREE.Mesh(trackGeo(createTaperedBladeGeo(2.24, 0.23, 0.044)), bladeSteelMat);
  gBlade.position.y = 0.27;
  gBlade.castShadow = true;
  const gFuller = new THREE.Mesh(trackGeo(createTaperedBladeGeo(1.52, 0.064, 0.056)), eyeGlowMat);
  gFuller.position.y = 0.35;
  greatSword.add(gHilt, gPommel, gGuard, gFangL, gFangR, gBlade, gFuller);
  rightArm.add(greatSword);

  // Left Arm + Clawed Armored Gauntlet
  const leftArm = new THREE.Group();
  leftArm.position.set(-0.6, 1.94, 0);
  const lUpper = new THREE.Mesh(
    trackGeo(createSculptedLimbGeo(0.4, 0.118, 0.11, 0.092, 0)),
    darkIronMat,
  );
  lUpper.position.y = -0.17;
  const lCouter = new THREE.Mesh(
    trackGeo(createCurvedArmorPlateGeo(0.125, 0.15, Math.PI * 0.9, 0.02, 0.88)),
    goldTrimMat,
  );
  lCouter.position.set(0, -0.37, -0.02);
  lCouter.rotation.y = Math.PI;
  const lVambrace = new THREE.Mesh(
    trackGeo(createSculptedLimbGeo(0.44, 0.11, 0.105, 0.082, 0)),
    armorMat,
  );
  lVambrace.position.y = -0.56;
  lVambrace.castShadow = true;
  const clawGeo = trackGeo(new THREE.ConeGeometry(0.026, 0.18, 5));
  for (const cx of [-0.06, 0, 0.06]) {
    const claw = new THREE.Mesh(clawGeo, goldTrimMat);
    claw.position.set(cx, -0.84, 0.05);
    claw.rotation.x = Math.PI * 0.88;
    leftArm.add(claw);
  }
  leftArm.add(lUpper, lCouter, lVambrace);

  bodyPivot.add(
    leftLeg,
    rightLeg,
    tassetL,
    tassetR,
    tassetTrimL,
    tassetTrimR,
    abdomen,
    fauldPlates,
    torso,
    chestKeel,
    shoulderYoke,
    neckCollar,
    spineGroup,
    eclipseRing,
    eclipseCore,
    warBelt,
    beltBuckle,
    warCape,
    pLeft,
    pRight,
    helmGroup,
    rightArm,
    leftArm,
  );

  return {
    group,
    contactShadow,
    telegraphRing,
    update(boss, contactShadows, elapsed = 0) {
      group.position.set(boss.x, 0, boss.z);
      const yaw = Math.atan2(boss.facingX, boss.facingZ);
      bodyPivot.rotation.y = yaw;
      contactShadow.visible = contactShadows;

      capeUniforms.uTime.value = elapsed;
      const moveSpeed = boss.action === 'stalk' ? (boss.phase2 ? 1.15 : 0.9) : 0.2;
      capeUniforms.uSpeed.value = THREE.MathUtils.lerp(capeUniforms.uSpeed.value, moveSpeed, 0.15);

      const flash = boss.hitFlashTimer > 0;
      const windup = boss.action === 'windup_sweep' || boss.action === 'windup_slam';

      const eyePulse = 0.82 + 0.18 * Math.sin(elapsed * 7.0);
      eyeGlowMat.color.setRGB(1.0, (boss.phase2 ? 0.32 : 0.52) * eyePulse, 0.12);
      bladeSteelMat.emissiveIntensity = boss.phase2 ? 0.55 + Math.sin(elapsed * 6) * 0.2 : windup ? 0.35 : 0.08;

      armorMat.emissive.setHex(flash ? 0xffffff : windup ? 0x4a1208 : 0x000000);
      armorMat.emissiveIntensity = flash ? 0.55 : windup ? 0.36 : 0;

      if (windup) {
        const p = boss.actionTimer / (boss.actionDuration || 0.56);
        telegraphMat.opacity = 0.3 + p * 0.44;
        telegraphMat.color.setHex(boss.action === 'windup_slam' ? 0xff4c24 : 0xe87b28);
        const sc = boss.action === 'windup_slam' ? 0.9 + p * 0.18 : 0.8 + p * 0.14;
        telegraphRing.scale.set(sc, sc, 1);
      } else {
        telegraphMat.opacity = 0;
      }

      const gait = boss.action === 'stalk' ? Math.sin(boss.distanceMoved * 2.3) : 0;
      const idleBreath = boss.action === 'idle' ? Math.sin(elapsed * 1.9) * 0.025 : 0;
      const isIdle = boss.action === 'idle';
      leftLeg.rotation.x = isIdle ? -0.14 : gait * 0.42;
      rightLeg.rotation.x = isIdle ? 0.15 : -gait * 0.42;
      bodyPivot.position.y = (isIdle ? -0.025 : Math.abs(gait) * 0.045) + idleBreath;
      bodyPivot.rotation.x = isIdle ? 0.065 : 0;
      bodyPivot.rotation.z = 0;
      rightArm.rotation.set(isIdle ? -0.46 : -0.32, isIdle ? -0.24 : -0.16, isIdle ? -0.2 : -0.16);
      leftArm.rotation.set(isIdle ? -0.34 : -0.22, 0, isIdle ? 0.18 : 0.12);

      if (boss.action === 'windup_sweep') {
        const p = boss.actionTimer / (boss.actionDuration || 0.56);
        rightArm.rotation.y = -1.45 * p;
        rightArm.rotation.x = -0.75 * p;
        bodyPivot.rotation.y -= 0.35 * p;
      } else if (boss.action === 'active_sweep') {
        const p = boss.actionTimer / (boss.actionDuration || 0.16);
        rightArm.rotation.y = -1.45 + p * 2.85;
        rightArm.rotation.x = -0.62;
        bodyPivot.rotation.y += -0.35 + p * 0.7;
      } else if (boss.action === 'windup_slam') {
        const p = boss.actionTimer / (boss.actionDuration || 0.72);
        rightArm.rotation.x = -2.25 * p;
        leftArm.rotation.x = -1.85 * p;
        bodyPivot.position.y = p * 0.28;
      } else if (boss.action === 'active_slam') {
        rightArm.rotation.x = 0.58;
        leftArm.rotation.x = 0.48;
        bodyPivot.rotation.x = 0.26;
      } else if (boss.action === 'staggered') {
        bodyPivot.rotation.x = 0.34;
        bodyPivot.rotation.z = 0.15;
        rightArm.rotation.x = 0.52;
        leftArm.rotation.x = 0.42;
      } else if (boss.action === 'ko') {
        const p = Math.min(1, boss.actionTimer / 0.65);
        bodyPivot.rotation.z = -p * (Math.PI * 0.48);
        bodyPivot.rotation.x = p * 0.28;
        bodyPivot.position.y = (1 - p) * 0.15 + 0.34;
        contactShadow.scale.set(1.2, 0.85, 1);
      }
    },
    dispose() {
      geos.forEach((g) => g.dispose());
      mats.forEach((m) => m.dispose());
    },
  };
}
