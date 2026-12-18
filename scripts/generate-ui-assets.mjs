import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const OUT_DIR = path.resolve(process.cwd(), 'public/assets/ui');
fs.mkdirSync(OUT_DIR, { recursive: true });

// ---- Pure Node RGBA PNG Encoder ----
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodeRGBA(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 1; // Sub filter for compact compression
    for (let x = 0; x < stride; x++) {
      const cur = rgba[y * stride + x];
      const left = x >= 4 ? rgba[y * stride + x - 4] : 0;
      raw[rowStart + 1 + x] = (cur - left) & 0xff;
    }
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- Drawing Canvas (Float RGBA with Porter-Duff Over + SDF Primitives) ----
class Canvas2D {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.buf = new Float32Array(w * h * 4);
  }

  blendPixel(x, y, r, g, b, a) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0.001) return;
    const idx = (y * this.w + x) * 4;
    const srcA = Math.min(1, Math.max(0, a));
    const dstA = this.buf[idx + 3];
    const outA = srcA + dstA * (1 - srcA);
    if (outA <= 0.0001) return;
    this.buf[idx] = (r * srcA + this.buf[idx] * dstA * (1 - srcA)) / outA;
    this.buf[idx + 1] = (g * srcA + this.buf[idx + 1] * dstA * (1 - srcA)) / outA;
    this.buf[idx + 2] = (b * srcA + this.buf[idx + 2] * dstA * (1 - srcA)) / outA;
    this.buf[idx + 3] = outA;
  }

  clearRect(x0, y0, x1, y1) {
    for (let y = Math.max(0, y0); y < Math.min(this.h, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(this.w, x1); x++) {
        const idx = (y * this.w + x) * 4;
        this.buf[idx] = 0;
        this.buf[idx + 1] = 0;
        this.buf[idx + 2] = 0;
        this.buf[idx + 3] = 0;
      }
    }
  }

  paintSDF(fn, bounds) {
    const x0 = Math.max(0, Math.floor(bounds ? bounds[0] : 0));
    const y0 = Math.max(0, Math.floor(bounds ? bounds[1] : 0));
    const x1 = Math.min(this.w, Math.ceil(bounds ? bounds[2] : this.w));
    const y1 = Math.min(this.h, Math.ceil(bounds ? bounds[3] : this.h));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const res = fn(x + 0.5, y + 0.5);
        if (res && res[3] > 0.001) {
          this.blendPixel(x, y, res[0], res[1], res[2], res[3]);
        }
      }
    }
  }

  toRGBA8() {
    const out = new Uint8Array(this.w * this.h * 4);
    for (let i = 0; i < this.w * this.h; i++) {
      const a = Math.min(1, Math.max(0, this.buf[i * 4 + 3]));
      if (a < 0.004) {
        out[i * 4] = 0;
        out[i * 4 + 1] = 0;
        out[i * 4 + 2] = 0;
        out[i * 4 + 3] = 0;
      } else {
        out[i * 4] = Math.round(Math.min(255, Math.max(0, this.buf[i * 4] * 255)));
        out[i * 4 + 1] = Math.round(Math.min(255, Math.max(0, this.buf[i * 4 + 1] * 255)));
        out[i * 4 + 2] = Math.round(Math.min(255, Math.max(0, this.buf[i * 4 + 2] * 255)));
        out[i * 4 + 3] = Math.round(a * 255);
      }
    }
    return out;
  }
}

// ---- Math & Shading Helpers ----
const clamp = (v, lo = 0, hi = 1) => (v < lo ? lo : v > hi ? hi : v);
const mix = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const hash2 = (x, y) => {
  const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return h - Math.floor(h);
};
const noise2 = (x, y) => {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  return mix(
    mix(hash2(ix, iy), hash2(ix + 1, iy), ux),
    mix(hash2(ix, iy + 1), hash2(ix + 1, iy + 1), ux),
    uy,
  );
};

function sdBox(px, py, cx, cy, hw, hh) {
  const dx = Math.abs(px - cx) - hw;
  const dy = Math.abs(py - cy) - hh;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
}

function sdRoundBox(px, py, cx, cy, hw, hh, r) {
  return sdBox(px, py, cx, cy, hw - r, hh - r) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay || 1), 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function sdCircle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}

function sdDiamond(px, py, cx, cy, rx, ry) {
  return (Math.abs(px - cx) / rx + Math.abs(py - cy) / ry - 1) * Math.min(rx, ry);
}

// Aged antique bronze / burnished gold material shading (muted, rich, non-neon)
function shadeBronze(x, y, nx, ny, grain = 0.06) {
  const n = (noise2(x * 0.14, y * 0.14) - 0.5) * grain;
  const diff = clamp(-0.52 * nx - 0.72 * ny + 0.45, 0, 1);
  const spec = Math.pow(clamp(-0.45 * nx - 0.82 * ny + 0.35, 0, 1), 5) * 0.36;
  const r = clamp(mix(0.16, 0.62, diff) + spec * 0.75 + n);
  const g = clamp(mix(0.13, 0.50, diff) + spec * 0.62 + n * 0.8);
  const b = clamp(mix(0.07, 0.25, diff) + spec * 0.30 + n * 0.4);
  return [r, g, b];
}

function shadeSteel(x, y, nx, ny) {
  const n = (noise2(x * 0.16, y * 0.16) - 0.5) * 0.06;
  const diff = clamp(-0.58 * nx - 0.78 * ny + 0.52);
  const spec = Math.pow(clamp(-0.5 * nx - 0.85 * ny + 0.48), 6) * 0.45;
  return [
    clamp(mix(0.17, 0.68, diff) + spec + n),
    clamp(mix(0.19, 0.71, diff) + spec + n),
    clamp(mix(0.22, 0.76, diff) + spec + n),
  ];
}

function shadeAmberGlass(nx, ny, glow = 0.4) {
  const fresnel = clamp(1 - Math.abs(nx * 0.4 + ny * 0.4), 0, 1);
  const diff = clamp(-0.5 * nx - 0.7 * ny + 0.6);
  return [
    clamp(0.48 + diff * 0.38 + glow * 0.2),
    clamp(0.22 + diff * 0.40 + fresnel * 0.14),
    clamp(0.05 + diff * 0.12),
  ];
}

function savePNG(name, canvas) {
  const filePath = path.join(OUT_DIR, name);
  const png = encodeRGBA(canvas.w, canvas.h, canvas.toRGBA8());
  fs.writeFileSync(filePath, png);
}

// ---- 1. Ornate 9-Slice Frame (288x288) ----
function makeOrnateFrame() {
  const S = 288;
  const c = new Canvas2D(S, S);
  const pad = 18;
  const thick = 24;

  // Main beveled bronze frame band with continuous edge normals (no quadrant seam!)
  c.paintSDF((x, y) => {
    const outerD = sdRoundBox(x, y, S / 2, S / 2, S / 2 - pad, S / 2 - pad, 14);
    const innerD = sdRoundBox(
      x,
      y,
      S / 2,
      S / 2,
      S / 2 - pad - thick,
      S / 2 - pad - thick,
      8,
    );
    const ringD = Math.max(outerD, -innerD);
    if (ringD > 2.2) return null;

    const alpha = smoothstep(1.8, -0.5, ringD);
    const mid = S / 2;
    const dx = x - mid;
    const dy = y - mid;
    // Rounded molding cross-section normal
    const edgeDist = Math.min(-outerD, innerD);
    const profile = clamp(edgeDist / (thick * 0.5), 0, 1);
    const isOuterHalf = -outerD < innerD;
    const radialSign = isOuterHalf ? 1 : -1;
    let nx = 0;
    let ny = 0;
    if (Math.abs(dx) > Math.abs(dy)) {
      nx = Math.sign(dx) * radialSign * (1 - profile) * 0.65;
      ny = -0.25;
    } else {
      nx = -0.25;
      ny = Math.sign(dy) * radialSign * (1 - profile) * 0.65;
    }

    const midChannel = Math.abs(edgeDist - thick * 0.48);
    const groove = smoothstep(3.2, 0.4, midChannel) * 0.5;
    const [r, g, b] = shadeBronze(x, y, nx, ny, 0.05);
    const outline = smoothstep(2.2, 0.3, Math.min(Math.abs(outerD), Math.abs(innerD)));
    return [
      r * (1 - groove) * (1 - outline * 0.62),
      g * (1 - groove) * (1 - outline * 0.62),
      b * (1 - groove) * (1 - outline * 0.62),
      alpha,
    ];
  });

  // Thorny vines wrapping along the 4 straight edges (kept cleanly within the 9-slice edge bands)
  c.paintSDF((x, y) => {
    const mid = S / 2;
    const inHMid = Math.abs(x - mid) < 88 && (y < 48 || y > S - 48);
    const inVMid = Math.abs(y - mid) < 88 && (x < 48 || x > S - 48);
    if (!inHMid && !inVMid) return null;

    let d = 999;
    let ny = -0.5;
    let nx = -0.3;
    if (inHMid) {
      const targetY = y < mid ? pad + thick * 0.5 : S - pad - thick * 0.5;
      const wave = Math.sin(((x - mid) / 88) * Math.PI * 3) * 6.0;
      const wave2 = Math.sin(((x - mid) / 88) * Math.PI * 3 + 2.0) * 4.8;
      d = Math.min(Math.abs(y - (targetY + wave)) - 2.0, Math.abs(y - (targetY + wave2)) - 1.5);
      ny = y < targetY ? -0.65 : 0.35;
    } else {
      const targetX = x < mid ? pad + thick * 0.5 : S - pad - thick * 0.5;
      const wave = Math.sin(((y - mid) / 88) * Math.PI * 3) * 6.0;
      d = Math.abs(x - (targetX + wave)) - 2.0;
      nx = x < targetX ? -0.65 : 0.35;
    }
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    const [r, g, b] = shadeBronze(x, y, nx, ny, 0.04);
    return [r * 1.08, g * 1.04, b * 0.92, a];
  });

  // 4 Corner Ornate Medallions & Filigree Finials (inside 0..88 corner slice!)
  const corners = [
    [pad + thick * 0.5, pad + thick * 0.5, 1, 1],
    [S - pad - thick * 0.5, pad + thick * 0.5, -1, 1],
    [pad + thick * 0.5, S - pad - thick * 0.5, 1, -1],
    [S - pad - thick * 0.5, S - pad - thick * 0.5, -1, -1],
  ];
  for (const [cx, cy, sx, sy] of corners) {
    c.paintSDF(
      (x, y) => {
        const d1 = sdSegment(x, y, cx, cy, cx - sx * 13, cy - sy * 13) - 2.6;
        const d2 = sdSegment(x, y, cx + sx * 10, cy - sy * 4, cx + sx * 32, cy - sy * 9) - 1.8;
        const d3 = sdSegment(x, y, cx - sx * 4, cy + sy * 10, cx - sx * 9, cy + sy * 32) - 1.8;
        const d = Math.min(d1, d2, d3);
        if (d > 1.4) return null;
        const a = smoothstep(1.1, -0.4, d);
        const [r, g, b] = shadeBronze(x, y, -0.5, -0.6, 0.04);
        return [r * 1.1, g * 1.05, b * 0.9, a];
      },
      [cx - 38, cy - 38, cx + 38, cy + 38],
    );
    c.paintSDF(
      (x, y) => {
        const d = sdCircle(x, y, cx, cy, 12);
        if (d > 1.5) return null;
        const a = smoothstep(1.1, -0.5, d);
        const ring = Math.abs(d + 3.0) < 1.6;
        const rim = d > -1.4;
        const nx = (x - cx) / 12;
        const ny = (y - cy) / 12;
        const [r, g, b] = shadeBronze(x, y, nx * 0.85, ny * 0.85, 0.03);
        if (rim || ring) return [r * 0.45, g * 0.42, b * 0.35, a];
        return [r * 1.18, g * 1.12, b * 0.95, a];
      },
      [cx - 15, cy - 15, cx + 15, cy + 15],
    );
  }

  // 4 Edge Midpoint Diamond Finials
  const mids = [
    [S / 2, pad + thick * 0.5, 10, 13],
    [S / 2, S - pad - thick * 0.5, 10, 13],
    [pad + thick * 0.5, S / 2, 13, 10],
    [S - pad - thick * 0.5, S / 2, 13, 10],
  ];
  for (const [mx, my, rx, ry] of mids) {
    c.paintSDF(
      (x, y) => {
        const d = sdDiamond(x, y, mx, my, rx, ry);
        if (d > 1.5) return null;
        const a = smoothstep(1.1, -0.4, d);
        const rim = d > -1.5;
        const nx = (x - mx) / rx;
        const ny = (y - my) / ry;
        const [r, g, b] = shadeBronze(x, y, nx * 0.7, ny * 0.7, 0.03);
        return rim ? [r * 0.45, g * 0.42, b * 0.35, a] : [r * 1.15, g * 1.1, b, a];
      },
      [mx - 16, my - 16, mx + 16, my + 16],
    );
  }

  savePNG('frame-ornate.png', c);
}

// ---- 2. Sun Medallion Crest (128x96) ----
function makeSunMedallion() {
  const W = 128;
  const H = 96;
  const c = new Canvas2D(W, H);
  const cx = W / 2;
  const cy = H / 2 + 2;

  c.paintSDF((x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const dist = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const rayWave = Math.cos(angle * 16) * 0.5 + 0.5;
    const longRay = Math.cos(angle * 8) * 0.5 + 0.5;
    const maxR = 22 + rayWave * 8 + longRay * 10;
    const dRay = dist - maxR;
    const dCore = dist - 17;
    const d = Math.min(dRay, dCore);
    if (d > 1.5) return null;

    const a = smoothstep(1.1, -0.5, d);
    const nx = dx / (dist || 1);
    const ny = dy / (dist || 1);
    const [r, g, b] = shadeBronze(x, y, nx * 0.65, ny * 0.65 - 0.25, 0.04);
    const innerRing = Math.abs(dist - 14) < 1.8;
    const rim = d > -1.2;
    if (rim || innerRing) {
      return [r * 0.42, g * 0.38, b * 0.3, a];
    }
    return [clamp(r * 1.15), clamp(g * 1.1), b, a];
  });

  savePNG('frame-medallion.png', c);
}

// ---- 3. Vitality Orb Bezel (192x192) ----
function makeOrbBezel() {
  const S = 192;
  const c = new Canvas2D(S, S);
  const cx = S / 2;
  const cy = S / 2 + 4;

  c.paintSDF((x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.hypot(dx, dy);
    const ringD = Math.abs(r - 68) - 9.5;
    const crownD = sdDiamond(x, y, cx, cy - 75, 11, 14);
    const sideL = sdDiamond(x, y, cx - 72, cy, 8, 8);
    const sideR = sdDiamond(x, y, cx + 72, cy, 8, 8);
    const d = Math.min(ringD, crownD, sideL, sideR);
    if (d > 1.5) return null;

    const a = smoothstep(1.1, -0.5, d);
    const nx = dx / (r || 1);
    const ny = dy / (r || 1);
    const [cr, cg, cb] = shadeBronze(x, y, nx * 0.65, ny * 0.65, 0.04);
    const groove = smoothstep(2.0, 0.3, Math.abs(r - 68)) * 0.42;
    const rim = d > -1.3;
    if (rim) return [cr * 0.45, cg * 0.4, cb * 0.3, a];
    return [cr * (1 - groove) * 1.12, cg * (1 - groove) * 1.06, cb * (1 - groove), a];
  });

  savePNG('orb-bezel.png', c);
}

// ---- 4. Minimap Compass Bezel (192x192) ----
function makeMinimapBezel() {
  const S = 192;
  const c = new Canvas2D(S, S);
  const cx = S / 2;
  const cy = S / 2;

  c.paintSDF((x, y) => {
    const dx = x - cx;
    const dy = y - cy;
    const r = Math.hypot(dx, dy);
    const ringD = Math.abs(r - 74) - 9.5;
    const nPip = sdDiamond(x, y, cx, cy - 79, 9, 13);
    const sPip = sdDiamond(x, y, cx, cy + 79, 8, 11);
    const wPip = sdDiamond(x, y, cx - 79, cy, 11, 8);
    const ePip = sdDiamond(x, y, cx + 79, cy, 11, 8);
    const d = Math.min(ringD, nPip, sPip, wPip, ePip);
    if (d > 1.5) return null;

    const a = smoothstep(1.2, -0.5, d);
    const [cr, cg, cb] = shadeBronze(x, y, dx / (r || 1) * 0.6, dy / (r || 1) * 0.6, 0.05);
    return [cr * 1.12, cg * 1.08, cb, a];
  });

  savePNG('minimap-bezel.png', c);
}

// ---- 5. Action / Equipment Slot Frames (96x96) ----
function makeSlotFrame(active) {
  const S = 96;
  const c = new Canvas2D(S, S);
  const pad = 10; // transparent outer margin
  const thick = 8;

  c.paintSDF((x, y) => {
    const outer = sdRoundBox(x, y, S / 2, S / 2, S / 2 - pad, S / 2 - pad, 5);
    const inner = sdRoundBox(x, y, S / 2, S / 2, S / 2 - pad - thick, S / 2 - pad - thick, 3);
    const d = Math.max(outer, -inner);
    if (d > 1.5) return null;

    const a = smoothstep(1.2, -0.4, d);
    const nx = x < S / 2 ? -0.45 : 0.45;
    const ny = y < S / 2 ? -0.55 : 0.45;
    const [r, g, b] = shadeBronze(x, y, nx, ny, 0.04);
    const mult = active ? 1.32 : 0.96;
    return [clamp(r * mult), clamp(g * mult), clamp(b * (active ? 1.1 : 0.9)), a];
  });

  // Corner studs
  const pts = [
    [pad + 4, pad + 4],
    [S - pad - 4, pad + 4],
    [pad + 4, S - pad - 4],
    [S - pad - 4, S - pad - 4],
  ];
  for (const [px, py] of pts) {
    c.paintSDF(
      (x, y) => {
        const d = sdCircle(x, y, px, py, active ? 4.2 : 3.2);
        if (d > 1.2) return null;
        const a = smoothstep(1.0, -0.4, d);
        const [r, g, b] = shadeBronze(x, y, (x - px) / 4, (y - py) / 4, 0.02);
        return [clamp(r * 1.25), clamp(g * 1.2), b, a];
      },
      [px - 6, py - 6, px + 6, py + 6],
    );
  }

  savePNG(active ? 'slot-frame-active.png' : 'slot-frame.png', c);
}

// ---- 6. Icon Generators (96x96 RGBA, >45% alpha=0 margin) ----
function makeSwordIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    // Rotate coords 45 deg around center so sword points top-right
    const dx = x - S / 2;
    const dy = y - S / 2;
    const u = (dx - dy) * 0.7071; // along blade (-40..+40)
    const v = (dx + dy) * 0.7071; // across blade

    // Blade (-12..34)
    const bladeHalfW = mix(3.8, 0.8, clamp((u + 12) / 44));
    const dBlade = u > -12 && u < 35 ? Math.abs(v) - bladeHalfW : 99;
    // Crossguard (-13..-9, v -13..13)
    const dGuard = sdRoundBox(u, v, -11, 0, 2.5, 12.5, 1.5);
    // Grip (-27..-13)
    const dGrip = sdRoundBox(u, v, -20, 0, 7, 2.2, 1);
    // Pommel (-29)
    const dPommel = sdCircle(u, v, -29, 0, 4.2);

    const d = Math.min(dBlade, dGuard, dGrip, dPommel);
    if (d > 1.5) return null;
    const a = smoothstep(1.1, -0.4, d);

    if (dBlade <= dGuard && dBlade <= dPommel) {
      const ridge = Math.abs(v) < 0.9 ? 0.16 : 0;
      const side = v > 0 ? 0.45 : -0.55;
      const [r, g, b] = shadeSteel(x, y, side, -0.55);
      return [clamp(r + ridge), clamp(g + ridge), clamp(b + ridge), a];
    }
    if (dGrip < dGuard && dGrip < dPommel) {
      return [0.28, 0.18, 0.11, a];
    }
    const [r, g, b] = shadeBronze(x, y, -0.4, -0.6, 0.04);
    return [r * 1.18, g * 1.1, b, a];
  });
  savePNG('icon-sword.png', c);
}

function makeShieldIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    // Heater shield contour
    const topD = -18 - dy;
    const taper = smoothstep(-4, 30, dy);
    const halfW = mix(22, 3, taper * taper);
    const sideD = Math.abs(dx) - halfW;
    const botD = dy - 26;
    const d = Math.max(topD, sideD, botD);
    if (d > 1.6) return null;

    const a = smoothstep(1.2, -0.4, d);
    const rim = d > -4.5;
    const boss = Math.hypot(dx, dy + 2) < 6.5;
    if (rim || boss) {
      const [r, g, b] = shadeBronze(x, y, dx / 24, dy / 24, 0.04);
      return [r * 1.15, g * 1.1, b, a];
    }
    const [r, g, b] = shadeSteel(x, y, dx / 28, dy / 28);
    // Subtle sun emblem lines
    const cross = Math.abs(dx) < 1.6 || Math.abs(dy + 2) < 1.6;
    return cross ? [r * 0.72 + 0.18, g * 0.7 + 0.14, b * 0.6 + 0.04, a] : [r, g, b, a];
  });
  savePNG('icon-shield.png', c);
}

function makeHelmIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    // Dome + neck guard
    const dome = sdCircle(dx, dy, 0, -4, 21);
    const cheek = sdRoundBox(dx, dy, 0, 12, 18, 12, 5);
    const tail = sdRoundBox(dx, dy, 6, 18, 17, 6, 3);
    const visorSlit = sdRoundBox(dx, dy, -4, 2, 14, 2.2, 1);
    let d = Math.min(dome, cheek, tail);
    d = Math.max(d, -visorSlit);
    if (d > 1.5) return null;

    const a = smoothstep(1.2, -0.4, d);
    const brow = Math.abs(dy + 4) < 2.2;
    if (brow) {
      const [r, g, b] = shadeBronze(x, y, dx / 20, -0.5, 0.03);
      return [r * 1.2, g * 1.12, b, a];
    }
    const [r, g, b] = shadeSteel(x, y, dx / 22, (dy + 4) / 22);
    return [r, g, b, a];
  });
  savePNG('icon-helm.png', c);
}

function makeArmorIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const chest = sdRoundBox(dx, dy, 0, 0, 19, 23, 6);
    const shoulderL = sdCircle(dx, dy, -20, -14, 9);
    const shoulderR = sdCircle(dx, dy, 20, -14, 9);
    const neck = sdCircle(dx, dy, 0, -24, 9);
    const d = Math.max(Math.min(chest, shoulderL, shoulderR), -neck);
    if (d > 1.5) return null;

    const a = smoothstep(1.2, -0.4, d);
    const trim = Math.abs(dy + 3) < 2 || Math.abs(dx) < 1.8;
    if (trim) {
      const [r, g, b] = shadeBronze(x, y, dx / 20, dy / 20, 0.04);
      return [r * 1.1, g * 1.05, b, a];
    }
    const [r, g, b] = shadeSteel(x, y, dx / 24, dy / 24);
    return [r * 0.88, g * 0.86, b * 0.84, a];
  });
  savePNG('icon-armor.png', c);
}

function makeBootsIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const shinL = sdRoundBox(dx, dy, -11, -1, 7, 21, 3);
    const footL = sdRoundBox(dx, dy, -7, 17, 11, 5, 3);
    const shinR = sdRoundBox(dx, dy, 10, 2, 7, 20, 3);
    const footR = sdRoundBox(dx, dy, 14, 19, 11, 5, 3);
    const d = Math.min(shinL, footL, shinR, footR);
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    const [r, g, b] = shadeSteel(x, y, (dx % 16) / 16 - 0.5, dy / 22);
    const strap = Math.abs(dy + 8) < 2;
    return strap ? [0.45, 0.34, 0.18, a] : [r, g, b, a];
  });
  savePNG('icon-boots.png', c);
}

function makeCloakIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const halfW = mix(10, 24, smoothstep(-22, 24, dy)) + Math.sin(dx * 0.35) * 1.5;
    const d = Math.max(-22 - dy, dy - 24, Math.abs(dx) - halfW);
    const clasp = sdCircle(dx, dy, 0, -16, 4.5);
    const combined = Math.min(d, clasp);
    if (combined > 1.5) return null;
    const a = smoothstep(1.2, -0.4, combined);
    if (clasp < 1) {
      const [r, g, b] = shadeBronze(x, y, dx / 5, (dy + 16) / 5, 0.03);
      return [r * 1.2, g * 1.15, b, a];
    }
    const fold = Math.sin(dx * 0.42) * 0.14 + 0.5;
    return [0.16 * fold + 0.08, 0.25 * fold + 0.1, 0.14 * fold + 0.06, a];
  });
  savePNG('icon-cloak.png', c);
}

function makeRingIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2 - 4;
    const dist = Math.hypot(dx * 0.95, dy * 1.15);
    const band = Math.abs(dist - 17) - 4.2;
    const gem = sdDiamond(dx, dy, 0, -18, 8, 8);
    const d = Math.min(band, gem);
    if (d > 1.5) return null;
    const a = smoothstep(1.1, -0.4, d);
    if (gem < 0.8) {
      const [r, g, b] = shadeAmberGlass(dx / 8, (dy + 18) / 8, 0.45);
      return [r, g, b, a];
    }
    const [r, g, b] = shadeBronze(x, y, dx / 20, dy / 20, 0.03);
    return [r * 1.25, g * 1.18, b, a];
  });
  savePNG('icon-ring.png', c);
}

function makeSunflaskIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const body = sdCircle(dx, dy, 0, 8, 17);
    const neck = sdRoundBox(dx, dy, 0, -14, 5.5, 9, 2);
    const rim = sdRoundBox(dx, dy, 0, -21, 8, 2.5, 1.5);
    const stopper = sdRoundBox(dx, dy, 0, -26, 4.5, 4, 1.5);
    const d = Math.min(body, neck, rim, stopper);
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    if (stopper < 0.5 || rim < 0.5) {
      const [r, g, b] = shadeBronze(x, y, dx / 8, (dy + 22) / 8, 0.03);
      return [r * 1.22, g * 1.15, b, a];
    }
    const [r, g, b] = shadeAmberGlass(dx / 17, (dy - 8) / 17, 0.55);
    return [r, g, b, a];
  });
  savePNG('icon-sunflask.png', c);
}

function makeQuickCutIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    // Sweeping crescent slash arc
    const dist = Math.hypot(dx + 8, dy + 6);
    const arc = Math.abs(dist - 24) - mix(1.0, 5.5, smoothstep(-25, 25, dx - dy));
    const angle = Math.atan2(dy + 6, dx + 8);
    const clip = angle > -0.9 && angle < 1.9 ? arc : 99;
    const blade = sdSegment(dx, dy, -18, 18, 22, -20) - 2.6;
    const d = Math.min(clip, blade);
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    if (clip < blade) {
      return [0.92, 0.82, 0.55, a * 0.92];
    }
    const [r, g, b] = shadeSteel(x, y, -0.5, -0.5);
    return [r * 1.1, g * 1.1, b * 1.1, a];
  });
  savePNG('icon-quick-cut.png', c);
}

function makeHeavyStrikeIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const blade = sdSegment(dx, dy, -4, -28, 8, 18) - 4.2;
    const guard = sdSegment(dx, dy, -14, -18, 6, -22) - 2.0;
    const shock = Math.abs(Math.hypot(dx - 6, (dy - 18) * 1.8) - 18) - 2.2;
    const d = Math.min(blade, guard, shock);
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    if (shock < blade) {
      return [0.95, 0.65, 0.25, a * 0.95];
    }
    const [r, g, b] = shadeSteel(x, y, -0.4, -0.6);
    return [r * 1.15, g * 1.08, b, a];
  });
  savePNG('icon-heavy-strike.png', c);
}

function makeDodgeIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const arc1 = Math.abs(Math.hypot(dx, dy) - 20) - 3.2;
    const ang = Math.atan2(dy, dx);
    const d1 = ang > -2.4 && ang < 0.7 ? arc1 : 99;
    const streak1 = sdSegment(dx, dy, -26, 12, 8, 12) - 2.0;
    const streak2 = sdSegment(dx, dy, -20, 20, 14, 20) - 1.7;
    const d = Math.min(d1, streak1, streak2);
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    return [0.85, 0.82, 0.7, a];
  });
  savePNG('icon-dodge.png', c);
}

function makeBlockIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const shield = sdRoundBox(dx, dy, 0, 0, 17, 22, 6);
    const boss = sdCircle(dx, dy, 0, 0, 6);
    const d = Math.min(shield, boss);
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    if (boss < 1 || shield > -3.5) {
      const [r, g, b] = shadeBronze(x, y, dx / 18, dy / 22, 0.03);
      return [r * 1.2, g * 1.14, b, a];
    }
    const [r, g, b] = shadeSteel(x, y, dx / 20, dy / 24);
    return [r, g, b, a];
  });
  savePNG('icon-block.png', c);
}

function makeParryIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const s1 = sdSegment(dx, dy, -22, 22, 22, -22) - 3.0;
    const s2 = sdSegment(dx, dy, -22, -22, 22, 22) - 3.0;
    const spark = sdDiamond(dx, dy, 0, 0, 9, 9);
    const d = Math.min(s1, s2, spark);
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    if (spark < 1.2) {
      return [1.0, 0.88, 0.48, a];
    }
    const [r, g, b] = shadeSteel(x, y, -0.4, -0.6);
    return [r * 1.12, g * 1.12, b * 1.15, a];
  });
  savePNG('icon-parry.png', c);
}

function makeCrestIcon() {
  const S = 96;
  const c = new Canvas2D(S, S);
  c.paintSDF((x, y) => {
    const dx = x - S / 2;
    const dy = y - S / 2;
    const dist = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const rays = Math.cos(ang * 8) * 6;
    const d = Math.min(dist - (18 + rays), sdCircle(dx, dy, 0, 0, 12));
    if (d > 1.5) return null;
    const a = smoothstep(1.2, -0.4, d);
    const [r, g, b] = shadeBronze(x, y, dx / 24, dy / 24, 0.03);
    return [r * 1.28, g * 1.18, b * 0.95, a];
  });
  savePNG('icon-crest.png', c);
}

makeOrnateFrame();
makeSunMedallion();
makeOrbBezel();
makeMinimapBezel();
makeSlotFrame(false);
makeSlotFrame(true);
makeSwordIcon();
makeShieldIcon();
makeHelmIcon();
makeArmorIcon();
makeBootsIcon();
makeCloakIcon();
makeRingIcon();
makeSunflaskIcon();
makeQuickCutIcon();
makeHeavyStrikeIcon();
makeDodgeIcon();
makeBlockIcon();
makeParryIcon();
makeCrestIcon();

console.log(`Generated ${fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.png')).length} RGBA PNG assets in ${OUT_DIR}`);
