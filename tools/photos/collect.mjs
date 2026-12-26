// Puts the photos of product.py in the app: node collect.mjs RENDER_DIR
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const from = process.argv[2];
const root = fileURLToPath(new URL('../../', import.meta.url));
// These have a photo of their own, with a changeable cap and liquid (see src/lib/productPhotos.ts).
const SKIP = new Set(['V10', 'S10', 'VR3']);
const out = `${root}public/photos/products`;
mkdirSync(out, { recursive: true });
const files = readdirSync(from);
const shots = {};
for (const file of files.filter((f) => f.endsWith('-shine.webp')).sort()) {
  const id = file.replace('-shine.webp', '');
  if (SKIP.has(id)) continue;
  shots[id] = JSON.parse(readFileSync(`${from}/${id}.json`, 'utf8'));
  for (const layer of ['shine', 'table', 'wall', 'print']) copyFileSync(`${from}/${id}-${layer}.webp`, `${out}/${id}-${layer}.webp`);
}
writeFileSync(`${root}src/lib/productShots.json`, `{\n${Object.entries(shots).map(([id, s]) => `  "${id}": ${JSON.stringify(s)}`).join(',\n')}\n}\n`);
console.log(Object.keys(shots).length, 'photos');
