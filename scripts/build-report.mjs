import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const DIST = path.resolve(process.cwd(), 'dist');

function walk(dir, list = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, list);
    else list.push(full);
  }
  return list;
}

if (!fs.existsSync(DIST)) {
  console.error('dist/ does not exist. Run vite build first.');
  process.exit(1);
}

const files = walk(DIST).sort();
let totalJsBytes = 0;
let coreJsBytes = 0;

console.log('\nBuild Bundle Per-Chunk Byte Report:');
console.log('File                                              Bytes        KB       Gzip KB');
console.log('-------------------------------------------------------------------------------');

for (const file of files) {
  const rel = path.relative(DIST, file);
  const buf = fs.readFileSync(file);
  const bytes = buf.length;
  const gzipBytes = zlib.gzipSync(buf).length;
  if (rel.endsWith('.js')) {
    totalJsBytes += bytes;
    if (!rel.includes('vendor-three')) {
      coreJsBytes += bytes;
    }
  }
  console.log(
    `${rel.padEnd(48)} ${String(bytes).padStart(8)}  ${(bytes / 1024).toFixed(1).padStart(8)}  ${(gzipBytes / 1024).toFixed(1).padStart(10)}`,
  );
}

console.log('-------------------------------------------------------------------------------');
console.log(`Total JS: ${(totalJsBytes / 1024).toFixed(1)} KB (${(totalJsBytes / (1024 * 1024)).toFixed(3)} MB) [target < 6.0 MB]`);
console.log(`Core Game JS (excl. Three vendor): ${(coreJsBytes / 1024).toFixed(1)} KB (${(coreJsBytes / (1024 * 1024)).toFixed(3)} MB) [target < 2.0 MB]`);

// Verify every expected UI asset exists in dist/assets/ui/
const expectedUi = fs.readdirSync(path.resolve(process.cwd(), 'public/assets/ui')).filter((f) => f.endsWith('.png'));
for (const name of expectedUi) {
  const target = path.join(DIST, 'assets/ui', name);
  if (!fs.existsSync(target)) {
    console.error(`Missing built UI asset: ${target}`);
    process.exit(1);
  }
}

if (totalJsBytes > 6 * 1024 * 1024 || coreJsBytes > 2 * 1024 * 1024) {
  console.error('Bundle size target exceeded!');
  process.exit(1);
}

console.log(`Verified ${expectedUi.length} UI assets present in dist/assets/ui/ and all bundle budgets satisfied.\n`);
