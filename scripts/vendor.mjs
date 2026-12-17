// Copies the two small browser libraries into www/vendor so the app works with NO internet (LAN play).
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www', 'vendor');
mkdirSync(out, { recursive: true });
const pick = (cands) => cands.map((c) => join(root, 'node_modules', c)).find(existsSync);
const jobs = [
  ['jsQR.js', ['jsqr/dist/jsQR.js']],
  ['qrcode.js', ['qrcode-generator/qrcode.js', 'qrcode-generator/dist/qrcode.js']],
];
for (const [name, cands] of jobs) {
  const src = pick(cands);
  if (!src) { console.error('missing ' + name + ' (run npm install first)'); process.exit(1); }
  copyFileSync(src, join(out, name));
  console.log('vendored', name);
}
