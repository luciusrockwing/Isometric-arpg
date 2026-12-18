import * as THREE from 'three';
import flagstoneImgUrl from '../assets/images/courtyard_flagstone_tile_1797327043164.jpg';
import forestFloorImgUrl from '../assets/images/forest_moss_floor_1797327041733.jpg';
import barkImgUrl from '../assets/images/gnarled_oak_bark_1797327042420.jpg';
import oakFoliageImgUrl from '../assets/images/oak_foliage_sprig_1797327042798.jpg';
import dirtTrailImgUrl from '../assets/images/ochre_dirt_trail_1797327043695.jpg';
import masonryImgUrl from '../assets/images/ruin_ashlar_masonry_1797327043186.jpg';

export interface ProceduralTextureSet {
  stoneTileMap: THREE.CanvasTexture;
  stoneTileNormal: THREE.CanvasTexture;
  stoneTileRough: THREE.CanvasTexture;
  wallStoneMap: THREE.CanvasTexture;
  wallStoneNormal: THREE.CanvasTexture;
  wallStoneRough: THREE.CanvasTexture;
  forestGroundMap: THREE.CanvasTexture;
  forestGroundNormal: THREE.CanvasTexture;
  forestGroundRough: THREE.CanvasTexture;
  dirtTrailMap: THREE.CanvasTexture;
  dirtTrailNormal: THREE.CanvasTexture;
  boulderMap: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;
  barkNormal: THREE.CanvasTexture;
  leafAtlasMap: THREE.CanvasTexture;
  fernAtlasMap: THREE.CanvasTexture;
  vineAtlasMap: THREE.CanvasTexture;
  contactShadowMap: THREE.CanvasTexture;
  moteMap: THREE.CanvasTexture;
  armorSteelNormal: THREE.CanvasTexture;
  armorSteelRough: THREE.CanvasTexture;
  darkIronMap: THREE.CanvasTexture;
  darkIronNormal: THREE.CanvasTexture;
  brigandineMap: THREE.CanvasTexture;
  brigandineNormal: THREE.CanvasTexture;
  fireballFlipbookMap: THREE.CanvasTexture;
  smokeFlipbookMap: THREE.CanvasTexture;
  decalAtlasMap: THREE.CanvasTexture;
  resolution: 256 | 512;
  generationMs: number;
  imagesReady: boolean;
  generatedLoadedCount: number;
  whenImagesReady: Promise<void>;
  markAllNeedsUpdate: () => void;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return [canvas, ctx];
}

function finalizeTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  maxAnisotropy: number,
  repeatX = 1,
  repeatY = 1,
  clamp = false,
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.wrapT = clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  tex.needsUpdate = true;
  return tex;
}

function buildTileableNoiseField(size: number, seed: number): Float32Array {
  const rand = seededRand(seed);
  const out = new Float32Array(size * size);
  const g1 = 16;
  const g2 = 48;
  const n1 = new Float32Array(g1 * g1);
  const n2 = new Float32Array(g2 * g2);
  for (let i = 0; i < n1.length; i++) n1[i] = rand();
  for (let i = 0; i < n2.length; i++) n2[i] = rand();

  const bilerp = (grid: Float32Array, gs: number, u: number, v: number): number => {
    const gx = u * gs;
    const gy = v * gs;
    const x0 = Math.floor(gx) % gs;
    const y0 = Math.floor(gy) % gs;
    const x1 = (x0 + 1) % gs;
    const y1 = (y0 + 1) % gs;
    const fx = gx - Math.floor(gx);
    const fy = gy - Math.floor(gy);
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const a = grid[y0 * gs + x0];
    const b = grid[y0 * gs + x1];
    const c = grid[y1 * gs + x0];
    const d = grid[y1 * gs + x1];
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const coarse = bilerp(n1, g1, u, v);
      const med = bilerp(n2, g2, u, v);
      const fine = rand();
      out[y * size + x] = coarse * 0.52 + med * 0.33 + fine * 0.15;
    }
  }
  return out;
}

function buildNormalIntoCanvas(
  sourceCanvas: HTMLCanvasElement,
  targetNormalCanvas: HTMLCanvasElement,
  strength: number,
  useLuminance = false,
  targetRoughCanvas: HTMLCanvasElement | null = null,
  roughMin = 178,
  roughMax = 248,
): void {
  const size = sourceCanvas.width;
  const sCtx = sourceCanvas.getContext('2d', { willReadFrequently: true })!;
  const src = sCtx.getImageData(0, 0, size, size).data;

  const nCtx = targetNormalCanvas.getContext('2d', { willReadFrequently: true })!;
  const nImg = nCtx.createImageData(size, size);
  const dst = nImg.data;

  const rCtx = targetRoughCanvas?.getContext('2d', { willReadFrequently: true }) ?? null;
  const rImg = rCtx ? rCtx.createImageData(size, size) : null;
  const rDst = rImg ? rImg.data : null;

  const height = new Float32Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const p = i * 4;
    const h = useLuminance
      ? (src[p] * 0.299 + src[p + 1] * 0.587 + src[p + 2] * 0.114) / 255
      : src[p] / 255;
    height[i] = h;
    if (rDst) {
      const rv = Math.round(roughMax - h * (roughMax - roughMin));
      rDst[p] = rDst[p + 1] = rDst[p + 2] = rv;
      rDst[p + 3] = 255;
    }
  }

  const mask = size - 1;
  const isPow2 = (size & mask) === 0;
  const sample = (x: number, y: number): number => {
    const wx = isPow2 ? x & mask : ((x % size) + size) % size;
    const wy = isPow2 ? y & mask : ((y % size) + size) % size;
    return height[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;

      const nx = -dX;
      const ny = -dY;
      const nz = 1.0;
      const invLen = 1 / Math.hypot(nx, ny, nz);

      const idx = (y * size + x) * 4;
      dst[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }

  nCtx.putImageData(nImg, 0, 0);
  if (rCtx && rImg) {
    rCtx.putImageData(rImg, 0, 0);
  }
}

function bleedTransparentFoliageRgb(canvas: HTMLCanvasElement, r: number, g: number, b: number): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 16) {
      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = 0;
    } else if (d[i + 3] < 185) {
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

/**
 * Extracts crisp alpha cutout from an isolated oak foliage sprite on a white background,
 * bleeding border RGB to deep leaf olive so mipmaps never show white halo fringes.
 */
function extractWhiteBackdropAlphaCutout(canvas: HTMLCanvasElement, bleedR: number, bleedG: number, bleedB: number): void {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;

    if (minC > 218 && chroma < 30) {
      d[i] = bleedR;
      d[i + 1] = bleedG;
      d[i + 2] = bleedB;
      d[i + 3] = 0;
    } else if (minC > 186 && chroma < 34) {
      const keep = Math.max(0, Math.min(1, (218 - minC) / 32));
      if (keep < 0.36) {
        d[i] = bleedR;
        d[i + 1] = bleedG;
        d[i + 2] = bleedB;
        d[i + 3] = 0;
      } else {
        d[i] = Math.round(r * 0.82);
        d[i + 1] = Math.round(g * 0.84);
        d[i + 2] = Math.round(b * 0.78);
        d[i + 3] = 255;
      }
    } else {
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

function drawOakLeaf(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  len: number,
  wid: number,
  angle: number,
  fill: string,
  vein: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);

  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(wid * 0.55, -len * 0.22, wid * 0.72, -len * 0.45, wid * 0.42, -len * 0.68);
  ctx.bezierCurveTo(wid * 0.58, -len * 0.78, wid * 0.34, -len * 0.92, 0, -len);
  ctx.bezierCurveTo(-wid * 0.34, -len * 0.92, -wid * 0.58, -len * 0.78, -wid * 0.42, -len * 0.68);
  ctx.bezierCurveTo(-wid * 0.72, -len * 0.45, -wid * 0.55, -len * 0.22, 0, 0);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = vein;
  ctx.lineWidth = Math.max(1, len * 0.032);
  ctx.beginPath();
  ctx.moveTo(0, -len * 0.05);
  ctx.lineTo(0, -len * 0.88);
  ctx.stroke();

  ctx.restore();
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}

export function createProceduralTextureSet(
  resolution: 256 | 512,
  maxAnisotropy: number,
): ProceduralTextureSet {
  const t0 = performance.now();
  const S = resolution;
  const sc = S / 512;
  const rand = seededRand(40291);

  // =========================================================================
  // 1. Instant Procedural Base Canvases (Frame 0 ready, upgraded asynchronously)
  // =========================================================================
  const [tileC, tileCtx] = makeCanvas(S);
  const [tileHC, tileHCtx] = makeCanvas(S);
  const [tileNC] = makeCanvas(S);
  const [tileRC, tileRCtx] = makeCanvas(S);

  const tileNoise = buildTileableNoiseField(S, 1101);
  const tileImg = tileCtx.createImageData(S, S);
  const tileHImg = tileHCtx.createImageData(S, S);
  const tileRImg = tileRCtx.createImageData(S, S);

  for (let i = 0; i < S * S; i++) {
    const n = tileNoise[i];
    const p = i * 4;
    const base = 132 + n * 48;
    const pit = n < 0.24 ? -22 : 0;
    tileImg.data[p] = Math.max(0, Math.min(255, Math.round(base + 4 + pit)));
    tileImg.data[p + 1] = Math.max(0, Math.min(255, Math.round(base - 2 + pit)));
    tileImg.data[p + 2] = Math.max(0, Math.min(255, Math.round(base - 18 + pit)));
    tileImg.data[p + 3] = 255;

    const hv = Math.round(135 + n * 90 + pit * 2.2);
    tileHImg.data[p] = tileHImg.data[p + 1] = tileHImg.data[p + 2] = Math.max(0, Math.min(255, hv));
    tileHImg.data[p + 3] = 255;

    const rv = Math.round(188 + (1 - n) * 52);
    tileRImg.data[p] = tileRImg.data[p + 1] = tileRImg.data[p + 2] = Math.min(255, rv);
    tileRImg.data[p + 3] = 255;
  }
  tileCtx.putImageData(tileImg, 0, 0);
  tileHCtx.putImageData(tileHImg, 0, 0);
  tileRCtx.putImageData(tileRImg, 0, 0);

  const pad = Math.round(S * 0.032);
  tileCtx.strokeStyle = 'rgba(42, 39, 30, 0.36)';
  tileCtx.lineWidth = Math.max(2, Math.round(S * 0.018));
  tileCtx.strokeRect(pad * 0.35, pad * 0.35, S - pad * 0.7, S - pad * 0.7);
  tileHCtx.strokeStyle = 'rgb(76, 76, 76)';
  tileHCtx.lineWidth = Math.max(3, Math.round(S * 0.026));
  tileHCtx.strokeRect(pad * 0.35, pad * 0.35, S - pad * 0.7, S - pad * 0.7);
  buildNormalIntoCanvas(tileHC, tileNC, 3.1, false);

  // =========================================================================
  // 2. Ashlar Wall Masonry Base
  // =========================================================================
  const [wallC, wallCtx] = makeCanvas(S);
  const [wallHC, wallHCtx] = makeCanvas(S);
  const [wallNC] = makeCanvas(S);
  const [wallRC, wallRCtx] = makeCanvas(S);
  const wallNoise = buildTileableNoiseField(S, 2203);
  const wallImg = wallCtx.createImageData(S, S);
  const wallHImg = wallHCtx.createImageData(S, S);
  const wallRImg = wallRCtx.createImageData(S, S);

  for (let i = 0; i < S * S; i++) {
    const n = wallNoise[i];
    const p = i * 4;
    const v = 114 + n * 48;
    wallImg.data[p] = Math.round(v + 5);
    wallImg.data[p + 1] = Math.round(v);
    wallImg.data[p + 2] = Math.round(v - 16);
    wallImg.data[p + 3] = 255;

    const hv = Math.round(115 + n * 100);
    wallHImg.data[p] = wallHImg.data[p + 1] = wallHImg.data[p + 2] = hv;
    wallHImg.data[p + 3] = 255;

    const rv = Math.round(196 + (1 - n) * 44);
    wallRImg.data[p] = wallRImg.data[p + 1] = wallRImg.data[p + 2] = rv;
    wallRImg.data[p + 3] = 255;
  }
  wallCtx.putImageData(wallImg, 0, 0);
  wallHCtx.putImageData(wallHImg, 0, 0);
  wallRCtx.putImageData(wallRImg, 0, 0);
  buildNormalIntoCanvas(wallHC, wallNC, 3.6, false);

  // =========================================================================
  // 3. Forest Moss Floor & Golden-Ochre Dirt Trail Base
  // =========================================================================
  const [forestC, forestCtx] = makeCanvas(S);
  const [forestHC, forestHCtx] = makeCanvas(S);
  const [forestNC] = makeCanvas(S);
  const [forestRC, forestRCtx] = makeCanvas(S);
  const forestNoise = buildTileableNoiseField(S, 3307);
  const forestPatch = buildTileableNoiseField(S, 3319);
  const fImg = forestCtx.createImageData(S, S);
  const fHImg = forestHCtx.createImageData(S, S);
  const fRImg = forestRCtx.createImageData(S, S);

  for (let i = 0; i < S * S; i++) {
    const n = forestNoise[i];
    const m = forestPatch[i];
    const p = i * 4;
    const dirtBlend = Math.max(0, Math.min(1, (m - 0.36) * 2.6));
    fImg.data[p] = Math.round((56 + n * 38) * (1 - dirtBlend) + (112 + n * 44) * dirtBlend);
    fImg.data[p + 1] = Math.round((72 + n * 40) * (1 - dirtBlend) + (92 + n * 38) * dirtBlend);
    fImg.data[p + 2] = Math.round((36 + n * 24) * (1 - dirtBlend) + (56 + n * 24) * dirtBlend);
    fImg.data[p + 3] = 255;

    fHImg.data[p] = fHImg.data[p + 1] = fHImg.data[p + 2] = Math.round(80 + n * 130);
    fHImg.data[p + 3] = 255;
    fRImg.data[p] = fRImg.data[p + 1] = fRImg.data[p + 2] = Math.round(220 + (1 - n) * 32);
    fRImg.data[p + 3] = 255;
  }
  forestCtx.putImageData(fImg, 0, 0);
  forestHCtx.putImageData(fHImg, 0, 0);
  forestRCtx.putImageData(fRImg, 0, 0);
  buildNormalIntoCanvas(forestHC, forestNC, 2.5, false);

  const [dirtC, dirtCtx] = makeCanvas(S);
  const [dirtHC, dirtHCtx] = makeCanvas(S);
  const [dirtNC] = makeCanvas(S);
  const dirtNoise = buildTileableNoiseField(S, 4409);
  const dImg = dirtCtx.createImageData(S, S);
  const dHImg = dirtHCtx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    const n = dirtNoise[i];
    const p = i * 4;
    dImg.data[p] = Math.round(138 + n * 48);
    dImg.data[p + 1] = Math.round(112 + n * 40);
    dImg.data[p + 2] = Math.round(70 + n * 28);
    dImg.data[p + 3] = 255;
    dHImg.data[p] = dHImg.data[p + 1] = dHImg.data[p + 2] = Math.round(92 + n * 115);
    dHImg.data[p + 3] = 255;
  }
  dirtCtx.putImageData(dImg, 0, 0);
  dirtHCtx.putImageData(dHImg, 0, 0);
  buildNormalIntoCanvas(dirtHC, dirtNC, 2.3, false);

  // =========================================================================
  // 4. Boulder Granite + Moss Texture Base
  // =========================================================================
  const [boulderC, boulderCtx] = makeCanvas(S);
  const boulderNoise = buildTileableNoiseField(S, 5501);
  const bImg = boulderCtx.createImageData(S, S);
  for (let i = 0; i < S * S; i++) {
    const n = boulderNoise[i];
    const p = i * 4;
    const v = 64 + n * 58;
    bImg.data[p] = Math.round(v * 0.96);
    bImg.data[p + 1] = Math.round(v * 0.98);
    bImg.data[p + 2] = Math.round(v * 0.88);
    bImg.data[p + 3] = 255;
  }
  boulderCtx.putImageData(bImg, 0, 0);

  // =========================================================================
  // 5. Furrowed Dark Oak Bark Base
  // =========================================================================
  const [barkC, barkCtx] = makeCanvas(S);
  const [barkHC, barkHCtx] = makeCanvas(S);
  const [barkNC] = makeCanvas(S);
  barkCtx.fillStyle = '#2d2219';
  barkCtx.fillRect(0, 0, S, S);
  barkHCtx.fillStyle = '#686868';
  barkHCtx.fillRect(0, 0, S, S);
  for (let i = 0; i < 180; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const w = (2 + rand() * 5) * sc;
    const h = (32 + rand() * 110) * sc;
    const ridge = rand() > 0.42;
    const v = ridge ? 62 + Math.floor(rand() * 34) : 20 + Math.floor(rand() * 16);
    barkCtx.fillStyle = `rgba(${v + 14}, ${v + 4}, ${Math.max(0, v - 6)}, 0.62)`;
    barkCtx.fillRect(x, y, w, h);
    const hv = ridge ? 198 + Math.floor(rand() * 45) : 28 + Math.floor(rand() * 35);
    barkHCtx.fillStyle = `rgba(${hv}, ${hv}, ${hv}, 0.68)`;
    barkHCtx.fillRect(x, y, w, h);
  }
  buildNormalIntoCanvas(barkHC, barkNC, 3.1, false);

  // =========================================================================
  // 6. Botanical Foliage Cutouts (Oak Canopy + Serrated Ferns + Hanging Vines)
  // =========================================================================
  const [leafC, leafCtx] = makeCanvas(S);
  leafCtx.clearRect(0, 0, S, S);
  leafCtx.strokeStyle = '#2b2015';
  leafCtx.lineCap = 'round';
  const branchPaths: Array<[number, number, number, number, number]> = [
    [0.5, 0.96, 0.5, 0.14, 10],
    [0.5, 0.72, 0.2, 0.42, 6.5],
    [0.5, 0.66, 0.82, 0.36, 6.5],
    [0.5, 0.45, 0.24, 0.18, 5],
    [0.5, 0.42, 0.78, 0.16, 5],
  ];
  for (const [x0, y0, x1, y1, lw] of branchPaths) {
    leafCtx.lineWidth = lw * sc;
    leafCtx.beginPath();
    leafCtx.moveTo(x0 * S, y0 * S);
    leafCtx.lineTo(x1 * S, y1 * S);
    leafCtx.stroke();
  }
  const leafPalette = [
    ['#344a1c', '#486226'],
    ['#435c23', '#5a7832'],
    ['#536e2c', '#6c8b3c'],
    ['#293a15', '#3b511f'],
    ['#5d7830', '#779542'],
  ];
  for (let i = 0; i < 42; i++) {
    const b = branchPaths[i % branchPaths.length];
    const t = 0.2 + rand() * 0.84;
    const lx = (b[0] + (b[2] - b[0]) * t + (rand() - 0.5) * 0.17) * S;
    const ly = (b[1] + (b[3] - b[1]) * t + (rand() - 0.5) * 0.15) * S;
    if (Math.hypot(lx / S - 0.5, ly / S - 0.46) > 0.44) continue;
    const ang = (rand() - 0.5) * Math.PI * 1.45;
    const lLen = (44 + rand() * 40) * sc;
    const lWid = lLen * (0.42 + rand() * 0.15);
    const pal = leafPalette[Math.floor(rand() * leafPalette.length)];
    drawOakLeaf(leafCtx, lx, ly, lLen, lWid, ang, pal[0], pal[1]);
  }
  bleedTransparentFoliageRgb(leafC, 62, 86, 33);

  const [fernC, fernCtx] = makeCanvas(S);
  fernCtx.clearRect(0, 0, S, S);
  const drawFernFrond = (baseX: number, baseY: number, angle: number, length: number, tint: string) => {
    fernCtx.save();
    fernCtx.translate(baseX, baseY);
    fernCtx.rotate(angle);
    fernCtx.strokeStyle = '#33451d';
    fernCtx.lineWidth = 3 * sc;
    fernCtx.beginPath();
    fernCtx.moveTo(0, 0);
    fernCtx.lineTo(0, -length);
    fernCtx.stroke();

    fernCtx.fillStyle = tint;
    const pairs = 15;
    for (let p = 1; p <= pairs; p++) {
      const f = p / (pairs + 1);
      const y = -length * f;
      const pinnaLen = Math.sin(f * Math.PI) * length * 0.22 + 3 * sc;
      const pinnaW = pinnaLen * 0.22;
      for (const side of [-1, 1]) {
        fernCtx.beginPath();
        fernCtx.moveTo(0, y);
        fernCtx.quadraticCurveTo(side * pinnaLen * 0.5, y - pinnaW * 1.4, side * pinnaLen, y - pinnaLen * 0.22);
        fernCtx.quadraticCurveTo(side * pinnaLen * 0.5, y + pinnaW * 0.8, 0, y + pinnaW * 0.5);
        fernCtx.closePath();
        fernCtx.fill();
      }
    }
    fernCtx.restore();
  };

  drawFernFrond(S * 0.5, S * 0.96, -0.78, S * 0.68, '#3f5623');
  drawFernFrond(S * 0.5, S * 0.96, 0.78, S * 0.68, '#3a4f20');
  drawFernFrond(S * 0.5, S * 0.96, -0.34, S * 0.82, '#4d682b');
  drawFernFrond(S * 0.5, S * 0.96, 0.34, S * 0.82, '#53702f');
  drawFernFrond(S * 0.5, S * 0.96, 0, S * 0.88, '#5f7e36');
  bleedTransparentFoliageRgb(fernC, 65, 88, 36);

  const [vineC, vineCtx] = makeCanvas(S);
  vineCtx.clearRect(0, 0, S, S);
  const vineStrands = 9;
  for (let v = 0; v < vineStrands; v++) {
    let vx = (0.14 + (v / (vineStrands - 1)) * 0.72) * S;
    let vy = S * 0.03;
    const maxLen = S * (0.48 + rand() * 0.45);
    vineCtx.strokeStyle = '#2c3a1a';
    vineCtx.lineWidth = (3 + rand() * 2.2) * sc;
    vineCtx.beginPath();
    vineCtx.moveTo(vx, vy);
    while (vy < maxLen) {
      vx += (rand() - 0.5) * 26 * sc;
      vy += (16 + rand() * 18) * sc;
      vineCtx.lineTo(vx, vy);
      const lSize = (18 + rand() * 22) * sc;
      const pal = leafPalette[Math.floor(rand() * leafPalette.length)];
      drawOakLeaf(vineCtx, vx, vy, lSize, lSize * 0.62, Math.PI + (rand() - 0.5) * 1.1, pal[0], pal[1]);
    }
    vineCtx.stroke();
  }
  bleedTransparentFoliageRgb(vineC, 56, 76, 30);

  // =========================================================================
  // 7. Contact Shadow & Sunlit Mote Discs
  // =========================================================================
  const [shadC, shadCtx] = makeCanvas(128);
  const grad = shadCtx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, 'rgba(8, 10, 8, 0.88)');
  grad.addColorStop(0.55, 'rgba(8, 10, 8, 0.44)');
  grad.addColorStop(1, 'rgba(8, 10, 8, 0.0)');
  shadCtx.fillStyle = grad;
  shadCtx.fillRect(0, 0, 128, 128);

  const [moteC, moteCtx] = makeCanvas(64);
  const mGrad = moteCtx.createRadialGradient(32, 32, 2, 32, 32, 30);
  mGrad.addColorStop(0, 'rgba(255, 250, 230, 1.0)');
  mGrad.addColorStop(0.35, 'rgba(255, 240, 195, 0.65)');
  mGrad.addColorStop(1, 'rgba(255, 230, 170, 0.0)');
  moteCtx.fillStyle = mGrad;
  moteCtx.fillRect(0, 0, 64, 64);

  // =========================================================================
  // 7b. Character Armor Textures (Hammered Steel, Weathered Dark Iron, Brigandine)
  // =========================================================================
  const charS = Math.min(256, S);
  const csc = charS / 256;

  // Hammered & brushed steel normal + roughness
  const [steelHC, steelHCtx] = makeCanvas(charS);
  const [steelNC] = makeCanvas(charS);
  const [steelRC, steelRCtx] = makeCanvas(charS);
  const steelNoise = buildTileableNoiseField(charS, 7701);
  const sHImg = steelHCtx.createImageData(charS, charS);
  const sRImg = steelRCtx.createImageData(charS, charS);
  for (let i = 0; i < charS * charS; i++) {
    const n = steelNoise[i];
    const p = i * 4;
    const hv = Math.round(110 + n * 95);
    sHImg.data[p] = sHImg.data[p + 1] = sHImg.data[p + 2] = hv;
    sHImg.data[p + 3] = 255;
    const rv = Math.round(64 + (1 - n) * 86);
    sRImg.data[p] = sRImg.data[p + 1] = sRImg.data[p + 2] = rv;
    sRImg.data[p + 3] = 255;
  }
  steelHCtx.putImageData(sHImg, 0, 0);
  steelRCtx.putImageData(sRImg, 0, 0);
  // Subtle directional sword/battle polish scratches
  for (let i = 0; i < 110; i++) {
    const sx = rand() * charS;
    const sy = rand() * charS;
    const ang = (rand() - 0.5) * 0.7;
    const len = (14 + rand() * 38) * csc;
    steelHCtx.strokeStyle = rand() > 0.5 ? 'rgba(220,220,220,0.28)' : 'rgba(35,35,35,0.34)';
    steelHCtx.lineWidth = Math.max(1, 1.2 * csc);
    steelHCtx.beginPath();
    steelHCtx.moveTo(sx, sy);
    steelHCtx.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
    steelHCtx.stroke();
  }
  buildNormalIntoCanvas(steelHC, steelNC, 2.2, false);

  // Sentinel ancient weathered bronze-iron patina + moss-stained pits
  const [ironC, ironCtx] = makeCanvas(charS);
  const [ironHC, ironHCtx] = makeCanvas(charS);
  const [ironNC] = makeCanvas(charS);
  const ironNoise = buildTileableNoiseField(charS, 8803);
  const iImg = ironCtx.createImageData(charS, charS);
  const iHImg = ironHCtx.createImageData(charS, charS);
  for (let i = 0; i < charS * charS; i++) {
    const n = ironNoise[i];
    const p = i * 4;
    const verdigris = n > 0.66 ? (n - 0.66) * 2.2 : 0;
    const base = 42 + n * 48;
    iImg.data[p] = Math.round(base * (1 - verdigris * 0.3) + verdigris * 38);
    iImg.data[p + 1] = Math.round((base + 6) * (1 - verdigris * 0.2) + verdigris * 56);
    iImg.data[p + 2] = Math.round((base - 4) * (1 - verdigris * 0.35) + verdigris * 34);
    iImg.data[p + 3] = 255;
    const hv = Math.round(90 + n * 130);
    iHImg.data[p] = iHImg.data[p + 1] = iHImg.data[p + 2] = hv;
    iHImg.data[p + 3] = 255;
  }
  ironCtx.putImageData(iImg, 0, 0);
  ironHCtx.putImageData(iHImg, 0, 0);
  // Hammered dents & ancient runes/scars
  for (let i = 0; i < 65; i++) {
    const cx = rand() * charS;
    const cy = rand() * charS;
    const r = (3 + rand() * 7) * csc;
    ironHCtx.fillStyle = 'rgba(28,28,28,0.42)';
    ironHCtx.beginPath();
    ironHCtx.arc(cx, cy, r, 0, Math.PI * 2);
    ironHCtx.fill();
  }
  buildNormalIntoCanvas(ironHC, ironNC, 3.0, false);

  // Riveted dark leather brigandine
  const [brigC, brigCtx] = makeCanvas(charS);
  const [brigHC, brigHCtx] = makeCanvas(charS);
  const [brigNC] = makeCanvas(charS);
  brigCtx.fillStyle = '#2b231b';
  brigCtx.fillRect(0, 0, charS, charS);
  brigHCtx.fillStyle = '#686868';
  brigHCtx.fillRect(0, 0, charS, charS);
  const rows = 8;
  const cols = 8;
  const cw = charS / cols;
  const ch = charS / rows;
  for (let ry = 0; ry < rows; ry++) {
    for (let rx = 0; rx < cols; rx++) {
      const px = rx * cw;
      const py = ry * ch;
      const shade = 36 + Math.floor(rand() * 14);
      brigCtx.fillStyle = `rgb(${shade + 8}, ${shade + 1}, ${shade - 5})`;
      brigCtx.fillRect(px + 2 * csc, py + 2 * csc, cw - 4 * csc, ch - 4 * csc);
      brigHCtx.fillStyle = '#8e8e8e';
      brigHCtx.fillRect(px + 2 * csc, py + 2 * csc, cw - 4 * csc, ch - 4 * csc);
      // Brass rivet head
      brigCtx.fillStyle = '#b48f48';
      brigCtx.beginPath();
      brigCtx.arc(px + cw * 0.5, py + ch * 0.5, 2.3 * csc, 0, Math.PI * 2);
      brigCtx.fill();
      brigHCtx.fillStyle = '#ececec';
      brigHCtx.beginPath();
      brigHCtx.arc(px + cw * 0.5, py + ch * 0.5, 2.4 * csc, 0, Math.PI * 2);
      brigHCtx.fill();
    }
  }
  buildNormalIntoCanvas(brigHC, brigNC, 2.6, false);

  const stoneTileMap = finalizeTexture(tileC, true, maxAnisotropy, 1, 1);
  const stoneTileNormal = finalizeTexture(tileNC, false, maxAnisotropy, 1, 1);
  const stoneTileRough = finalizeTexture(tileRC, false, maxAnisotropy, 1, 1);

  const wallStoneMap = finalizeTexture(wallC, true, maxAnisotropy, 0.55, 0.45);
  const wallStoneNormal = finalizeTexture(wallNC, false, maxAnisotropy, 0.55, 0.45);
  const wallStoneRough = finalizeTexture(wallRC, false, maxAnisotropy, 0.55, 0.45);

  const forestGroundMap = finalizeTexture(forestC, true, maxAnisotropy, 24, 24);
  const forestGroundNormal = finalizeTexture(forestNC, false, maxAnisotropy, 24, 24);
  const forestGroundRough = finalizeTexture(forestRC, false, maxAnisotropy, 24, 24);

  const dirtTrailMap = finalizeTexture(dirtC, true, maxAnisotropy, 1.8, 5.2);
  const dirtTrailNormal = finalizeTexture(dirtNC, false, maxAnisotropy, 1.8, 5.2);
  const boulderMap = finalizeTexture(boulderC, true, maxAnisotropy, 1.5, 1.5);

  const barkMap = finalizeTexture(barkC, true, maxAnisotropy, 2, 4);
  const barkNormal = finalizeTexture(barkNC, false, maxAnisotropy, 2, 4);

  const leafAtlasMap = finalizeTexture(leafC, true, maxAnisotropy, 1, 1, true);
  const fernAtlasMap = finalizeTexture(fernC, true, maxAnisotropy, 1, 1, true);
  const vineAtlasMap = finalizeTexture(vineC, true, maxAnisotropy, 1, 1, true);

  const contactShadowMap = finalizeTexture(shadC, true, 1, 1, 1, true);
  const moteMap = finalizeTexture(moteC, true, 1, 1, 1, true);

  const armorSteelNormal = finalizeTexture(steelNC, false, maxAnisotropy, 2, 2);
  const armorSteelRough = finalizeTexture(steelRC, false, maxAnisotropy, 2, 2);
  const darkIronMap = finalizeTexture(ironC, true, maxAnisotropy, 2, 2);
  const darkIronNormal = finalizeTexture(ironNC, false, maxAnisotropy, 2, 2);
  const brigandineMap = finalizeTexture(brigC, true, maxAnisotropy, 2, 2);
  const brigandineNormal = finalizeTexture(brigNC, false, maxAnisotropy, 2, 2);

  // =========================================================================
  // 7c. 4x4 Fireball Flipbook, 4x4 Smoke Flipbook & 2x2 Decal Atlas
  // =========================================================================
  const atlasSize = 512;
  const cell = atlasSize / 4; // 128px per flipbook frame
  const [fireC, fireCtx] = makeCanvas(atlasSize);
  fireCtx.clearRect(0, 0, atlasSize, atlasSize);
  for (let frame = 0; frame < 16; frame++) {
    const col = frame % 4;
    const row = Math.floor(frame / 4);
    const t = frame / 15;
    const cx = col * cell + cell * 0.5;
    const cy = row * cell + cell * 0.5;
    const outerR = cell * (0.16 + Math.sin(t * Math.PI * 0.65) * 0.28);
    const fade = Math.max(0, 1 - Math.pow(t, 1.65));

    // Sub-lobe puffs forming irregular roaring fireball
    const lobes = 7;
    for (let l = 0; l < lobes; l++) {
      const ang = (l / lobes) * Math.PI * 2 + t * 0.9;
      const dist = outerR * (0.28 + t * 0.42);
      const lx = cx + Math.cos(ang) * dist;
      const ly = cy + Math.sin(ang) * dist - t * 8;
      const lr = outerR * (0.58 - l * 0.03);
      const fg = fireCtx.createRadialGradient(lx, ly, lr * 0.08, lx, ly, lr);
      fg.addColorStop(0, `rgba(255, 244, 188, ${(0.88 * fade).toFixed(3)})`);
      fg.addColorStop(0.38, `rgba(255, 148, 36, ${(0.82 * fade).toFixed(3)})`);
      fg.addColorStop(0.76, `rgba(196, 48, 12, ${(0.45 * fade).toFixed(3)})`);
      fg.addColorStop(1, 'rgba(60, 14, 6, 0.0)');
      fireCtx.fillStyle = fg;
      fireCtx.beginPath();
      fireCtx.arc(lx, ly, lr, 0, Math.PI * 2);
      fireCtx.fill();
    }
    if (t < 0.55) {
      const coreR = outerR * (0.65 - t * 0.5);
      const cg = fireCtx.createRadialGradient(cx, cy, 1, cx, cy, coreR);
      cg.addColorStop(0, `rgba(255, 255, 245, ${(1 - t * 1.4).toFixed(3)})`);
      cg.addColorStop(1, 'rgba(255, 190, 90, 0.0)');
      fireCtx.fillStyle = cg;
      fireCtx.beginPath();
      fireCtx.arc(cx, cy, coreR, 0, Math.PI * 2);
      fireCtx.fill();
    }
  }

  const [smokeC, smokeCtx] = makeCanvas(atlasSize);
  smokeCtx.clearRect(0, 0, atlasSize, atlasSize);
  for (let frame = 0; frame < 16; frame++) {
    const col = frame % 4;
    const row = Math.floor(frame / 4);
    const t = frame / 15;
    const cx = col * cell + cell * 0.5;
    const cy = row * cell + cell * 0.5;
    const baseR = cell * (0.2 + t * 0.24);
    const alpha = Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.85) * (1 - t * 0.68);

    const puffs = 8;
    for (let p = 0; p < puffs; p++) {
      const ang = (p / puffs) * Math.PI * 2 + 0.4;
      const spread = baseR * (0.34 + (p % 3) * 0.14);
      const px = cx + Math.cos(ang) * spread;
      const py = cy + Math.sin(ang) * spread * 0.85 - t * 6;
      const pr = baseR * (0.52 + (p % 2) * 0.14);
      // Warm sunlit upper highlight vs cool shadowed lower puff
      const sg = smokeCtx.createRadialGradient(px - pr * 0.2, py - pr * 0.25, pr * 0.1, px, py, pr);
      sg.addColorStop(0, `rgba(235, 230, 218, ${(alpha * 0.68).toFixed(3)})`);
      sg.addColorStop(0.58, `rgba(148, 145, 138, ${(alpha * 0.46).toFixed(3)})`);
      sg.addColorStop(1, 'rgba(62, 66, 72, 0.0)');
      smokeCtx.fillStyle = sg;
      smokeCtx.beginPath();
      smokeCtx.arc(px, py, pr, 0, Math.PI * 2);
      smokeCtx.fill();
    }
  }

  const [decalC, decalCtx] = makeCanvas(atlasSize);
  decalCtx.clearRect(0, 0, atlasSize, atlasSize);
  const qSize = atlasSize / 2; // 256px per quadrant
  const qHalf = qSize / 2;

  // Quadrant (0,0) top-left: Blast Crater (soot halo, dark pit, radial stone/soil cracks)
  {
    const cx = qHalf;
    const cy = qHalf;
    const g = decalCtx.createRadialGradient(cx, cy, qHalf * 0.08, cx, cy, qHalf * 0.92);
    g.addColorStop(0, 'rgba(12, 10, 8, 0.94)');
    g.addColorStop(0.38, 'rgba(28, 23, 18, 0.82)');
    g.addColorStop(0.7, 'rgba(54, 44, 32, 0.45)');
    g.addColorStop(1, 'rgba(20, 18, 15, 0.0)');
    decalCtx.fillStyle = g;
    decalCtx.beginPath();
    decalCtx.arc(cx, cy, qHalf * 0.94, 0, Math.PI * 2);
    decalCtx.fill();

    decalCtx.strokeStyle = 'rgba(16, 13, 10, 0.78)';
    decalCtx.lineWidth = 2.4;
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * Math.PI * 2 + (rand() - 0.5) * 0.25;
      const r0 = qHalf * 0.2;
      const r1 = qHalf * (0.58 + rand() * 0.32);
      decalCtx.beginPath();
      decalCtx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      decalCtx.lineTo(cx + Math.cos(a + 0.08) * (r0 + r1) * 0.5, cy + Math.sin(a + 0.08) * (r0 + r1) * 0.5);
      decalCtx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      decalCtx.stroke();
    }
  }

  // Quadrant (1,0) top-right: Sun-Fire / Alchemical Scorch Mark
  {
    const cx = qSize + qHalf;
    const cy = qHalf;
    const g = decalCtx.createRadialGradient(cx, cy, 4, cx, cy, qHalf * 0.88);
    g.addColorStop(0, 'rgba(22, 14, 10, 0.86)');
    g.addColorStop(0.42, 'rgba(64, 34, 14, 0.54)');
    g.addColorStop(0.76, 'rgba(32, 26, 20, 0.28)');
    g.addColorStop(1, 'rgba(18, 16, 14, 0.0)');
    decalCtx.fillStyle = g;
    decalCtx.beginPath();
    decalCtx.arc(cx, cy, qHalf * 0.9, 0, Math.PI * 2);
    decalCtx.fill();
  }

  // Quadrant (0,1) bottom-left: Crimson Battle Splatter
  {
    const cx = qHalf;
    const cy = qSize + qHalf;
    for (let b = 0; b < 14; b++) {
      const ang = rand() * Math.PI * 2;
      const d = rand() * qHalf * 0.52;
      const bx = cx + Math.cos(ang) * d;
      const by = cy + Math.sin(ang) * d;
      const br = qHalf * (0.09 + rand() * 0.22);
      const bg = decalCtx.createRadialGradient(bx, by, 1, bx, by, br);
      bg.addColorStop(0, 'rgba(92, 14, 14, 0.88)');
      bg.addColorStop(0.7, 'rgba(68, 10, 10, 0.65)');
      bg.addColorStop(1, 'rgba(48, 8, 8, 0.0)');
      decalCtx.fillStyle = bg;
      decalCtx.beginPath();
      decalCtx.arc(bx, by, br, 0, Math.PI * 2);
      decalCtx.fill();
    }
  }

  // Quadrant (1,1) bottom-right: Boot / Lunge Scuff Track
  {
    const cx = qSize + qHalf;
    const cy = qSize + qHalf;
    for (const side of [-1, 1]) {
      const sx = cx + side * 24;
      const sy = cy + side * 10;
      const sg = decalCtx.createRadialGradient(sx, sy, 2, sx, sy, 42);
      sg.addColorStop(0, 'rgba(26, 22, 16, 0.52)');
      sg.addColorStop(0.6, 'rgba(34, 28, 20, 0.28)');
      sg.addColorStop(1, 'rgba(26, 22, 16, 0.0)');
      decalCtx.fillStyle = sg;
      decalCtx.save();
      decalCtx.translate(sx, sy);
      decalCtx.scale(0.65, 1.35);
      decalCtx.beginPath();
      decalCtx.arc(0, 0, 38, 0, Math.PI * 2);
      decalCtx.restore();
      decalCtx.fill();
    }
  }

  const fireballFlipbookMap = finalizeTexture(fireC, true, 1, 1, 1, true);
  const smokeFlipbookMap = finalizeTexture(smokeC, true, 1, 1, 1, true);
  const decalAtlasMap = finalizeTexture(decalC, true, maxAnisotropy, 1, 1, true);

  const generationMs = performance.now() - t0;
  let disposed = false;

  const setObj: ProceduralTextureSet = {
    stoneTileMap,
    stoneTileNormal,
    stoneTileRough,
    wallStoneMap,
    wallStoneNormal,
    wallStoneRough,
    forestGroundMap,
    forestGroundNormal,
    forestGroundRough,
    dirtTrailMap,
    dirtTrailNormal,
    boulderMap,
    barkMap,
    barkNormal,
    leafAtlasMap,
    fernAtlasMap,
    vineAtlasMap,
    contactShadowMap,
    moteMap,
    armorSteelNormal,
    armorSteelRough,
    darkIronMap,
    darkIronNormal,
    brigandineMap,
    brigandineNormal,
    fireballFlipbookMap,
    smokeFlipbookMap,
    decalAtlasMap,
    resolution,
    generationMs,
    imagesReady: false,
    generatedLoadedCount: 0,
    whenImagesReady: Promise.resolve(),
    markAllNeedsUpdate() {
      const all = [
        stoneTileMap,
        stoneTileNormal,
        stoneTileRough,
        wallStoneMap,
        wallStoneNormal,
        wallStoneRough,
        forestGroundMap,
        forestGroundNormal,
        forestGroundRough,
        dirtTrailMap,
        dirtTrailNormal,
        boulderMap,
        barkMap,
        barkNormal,
        leafAtlasMap,
        fernAtlasMap,
        vineAtlasMap,
        contactShadowMap,
        moteMap,
        armorSteelNormal,
        armorSteelRough,
        darkIronMap,
        darkIronNormal,
        brigandineMap,
        brigandineNormal,
        fireballFlipbookMap,
        smokeFlipbookMap,
        decalAtlasMap,
      ];
      for (const tex of all) {
        tex.needsUpdate = true;
      }
    },
    dispose() {
      disposed = true;
      stoneTileMap.dispose();
      stoneTileNormal.dispose();
      stoneTileRough.dispose();
      wallStoneMap.dispose();
      wallStoneNormal.dispose();
      wallStoneRough.dispose();
      forestGroundMap.dispose();
      forestGroundNormal.dispose();
      forestGroundRough.dispose();
      dirtTrailMap.dispose();
      dirtTrailNormal.dispose();
      boulderMap.dispose();
      barkMap.dispose();
      barkNormal.dispose();
      leafAtlasMap.dispose();
      fernAtlasMap.dispose();
      vineAtlasMap.dispose();
      contactShadowMap.dispose();
      moteMap.dispose();
      armorSteelNormal.dispose();
      armorSteelRough.dispose();
      darkIronMap.dispose();
      darkIronNormal.dispose();
      brigandineMap.dispose();
      brigandineNormal.dispose();
      fireballFlipbookMap.dispose();
      smokeFlipbookMap.dispose();
      decalAtlasMap.dispose();
    },
  };

  // =========================================================================
  // 8. Async Upgrade from the 6 Generated Gritty Dark-Fantasy Image Assets
  // =========================================================================
  const markLoaded = () => {
    setObj.generatedLoadedCount += 1;
  };

  const whenImagesReady = Promise.all([
    loadImage(flagstoneImgUrl)
      .then((img) => {
        if (disposed) return;
        const inset = Math.round(img.width * 0.065);
        tileCtx.drawImage(
          img,
          inset,
          inset,
          img.width - inset * 2,
          img.height - inset * 2,
          0,
          0,
          S,
          S,
        );
        tileCtx.strokeStyle = 'rgba(34, 31, 23, 0.34)';
        tileCtx.lineWidth = Math.max(2, Math.round(S * 0.01));
        tileCtx.strokeRect(0, 0, S, S);
        buildNormalIntoCanvas(tileC, tileNC, 3.2, true, tileRC, 178, 248);
        stoneTileMap.needsUpdate = true;
        stoneTileNormal.needsUpdate = true;
        stoneTileRough.needsUpdate = true;

        // Build boulder surface from interior stone face (no brick/mortar seams) + mossy rock glaze
        const bInset = Math.round(img.width * 0.16);
        boulderCtx.drawImage(
          img,
          bInset,
          bInset,
          img.width - bInset * 2,
          img.height - bInset * 2,
          0,
          0,
          S,
          S,
        );
        boulderCtx.fillStyle = 'rgba(38, 48, 26, 0.32)';
        boulderCtx.fillRect(0, 0, S, S);
        boulderMap.needsUpdate = true;
        markLoaded();
      })
      .catch(() => {}),
    loadImage(masonryImgUrl)
      .then((img) => {
        if (disposed) return;
        wallCtx.drawImage(img, 0, 0, S, S);
        buildNormalIntoCanvas(wallC, wallNC, 4.2, true, wallRC, 190, 250);
        wallStoneMap.needsUpdate = true;
        wallStoneNormal.needsUpdate = true;
        wallStoneRough.needsUpdate = true;
        markLoaded();
      })
      .catch(() => {}),
    loadImage(forestFloorImgUrl)
      .then((img) => {
        if (disposed) return;
        forestCtx.drawImage(img, 0, 0, S, S);
        buildNormalIntoCanvas(forestC, forestNC, 3.2, true, forestRC, 205, 252);
        forestGroundMap.needsUpdate = true;
        forestGroundNormal.needsUpdate = true;
        forestGroundRough.needsUpdate = true;
        markLoaded();
      })
      .catch(() => {}),
    loadImage(dirtTrailImgUrl)
      .then((img) => {
        if (disposed) return;
        dirtCtx.drawImage(img, 0, 0, S, S);
        buildNormalIntoCanvas(dirtC, dirtNC, 2.9, true);
        dirtTrailMap.needsUpdate = true;
        dirtTrailNormal.needsUpdate = true;
        markLoaded();
      })
      .catch(() => {}),
    loadImage(barkImgUrl)
      .then((img) => {
        if (disposed) return;
        barkCtx.drawImage(img, 0, 0, S, S);
        buildNormalIntoCanvas(barkC, barkNC, 4.0, true);
        barkMap.needsUpdate = true;
        barkNormal.needsUpdate = true;
        markLoaded();
      })
      .catch(() => {}),
    loadImage(oakFoliageImgUrl)
      .then((img) => {
        if (disposed) return;
        leafCtx.clearRect(0, 0, S, S);
        leafCtx.drawImage(img, 0, 0, S, S);
        extractWhiteBackdropAlphaCutout(leafC, 56, 76, 30);
        leafAtlasMap.needsUpdate = true;
        markLoaded();
      })
      .catch(() => {}),
  ]).then(() => {
    setObj.imagesReady = true;
  });

  setObj.whenImagesReady = whenImagesReady;
  return setObj;
}
