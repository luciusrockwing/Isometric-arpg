import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const UI_DIR = path.resolve(process.cwd(), 'public/assets/ui');

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function parsePng(filePath) {
  const buf = fs.readFileSync(filePath);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) throw new Error(`Invalid PNG signature: ${filePath}`);
  }

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];

  while (pos < buf.length) {
    const length = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = buf.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + length;
  }

  if (colorType !== 6 || bitDepth !== 8) {
    throw new Error(`${path.basename(filePath)} is not 8-bit RGBA (colorType=${colorType}, bitDepth=${bitDepth})`);
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const bpp = 4;
  const stride = width * bpp;
  const rgba = new Uint8Array(width * height * bpp);

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const rowIn = y * (stride + 1) + 1;
    const rowOut = y * stride;
    for (let x = 0; x < stride; x++) {
      const val = raw[rowIn + x];
      const a = x >= bpp ? rgba[rowOut + x - bpp] : 0;
      const b = y > 0 ? rgba[rowOut - stride + x] : 0;
      const c = x >= bpp && y > 0 ? rgba[rowOut - stride + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff;
      rgba[rowOut + x] = recon;
    }
  }

  return { width, height, colorType, bitDepth, rgba };
}

const files = fs.readdirSync(UI_DIR).filter((f) => f.endsWith('.png')).sort();
if (files.length === 0) {
  console.error('No PNG assets found in public/assets/ui/');
  process.exit(1);
}

let allPass = true;
console.log('UI PNG Asset Transparency & Format Audit:');
console.log('File                          Dim       Mode   Alpha=0 %   Corners Transparent');
console.log('------------------------------------------------------------------------------');

for (const file of files) {
  const full = path.join(UI_DIR, file);
  const { width, height, rgba } = parsePng(full);
  const total = width * height;
  let zeroAlpha = 0;
  let opaqueCount = 0;
  for (let i = 0; i < total; i++) {
    const a = rgba[i * 4 + 3];
    if (a === 0) zeroAlpha++;
    if (a === 255) opaqueCount++;
  }
  const zeroPct = (zeroAlpha / total) * 100;

  // Verify outer 4 corner pixels are genuine alpha=0 (catches baked checkerboard or opaque backdrops)
  const cornerCoords = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ];
  const cornersTransparent = cornerCoords.every(([cx, cy]) => rgba[(cy * width + cx) * 4 + 3] === 0);

  const ok = zeroPct > 10 && opaqueCount > 0 && cornersTransparent;
  if (!ok) allPass = false;
  console.log(
    `${file.padEnd(28)}  ${`${width}x${height}`.padEnd(9)} RGBA   ${zeroPct.toFixed(1).padStart(7)}%    ${cornersTransparent ? 'YES' : 'NO (FAIL)'}`,
  );
}

if (!allPass) {
  console.error('Asset audit FAILED.');
  process.exit(1);
}
console.log(`\nAudit PASSED: All ${files.length} UI PNGs are 8-bit RGBA with >10% genuine alpha=0 margins.`);
