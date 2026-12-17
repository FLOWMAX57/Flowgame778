// Publishes an in-app update: node scripts/make-update.mjs [--bump]
// --bump raises the version in www/version.json, then update.json is rewritten with the SHA-256 of every web file.
// Commit + push www/ and update.json to main: phones find it the next time they open the app (or tap CHECK FOR UPDATE).
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const www = join(root, 'www');
const verFile = join(www, 'version.json');
let ver = JSON.parse(readFileSync(verFile, 'utf8'));
if (process.argv.includes('--bump')) { ver.v += 1; writeFileSync(verFile, JSON.stringify(ver) + '\n'); }

const walk = (d) => readdirSync(d).flatMap((n) => {
  const p = join(d, n);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const files = {};
for (const p of walk(www).sort()) {
  const rel = relative(www, p).split('\\').join('/');
  if (rel.startsWith('vendor/') || rel === 'sw.js') continue; // vendor is bundled in the APK; sw.js always comes from the APK
  files[rel] = createHash('sha256').update(readFileSync(p)).digest('hex');
}
const NATIVE_LEVEL = 1; // raise when Java code changes in a way the web code depends on
writeFileSync(join(root, 'update.json'), JSON.stringify({ v: ver.v, native: NATIVE_LEVEL, files }, null, 2) + '\n');
console.log('update.json written, version', ver.v, Object.keys(files).length, 'files');
