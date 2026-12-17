// Usage: node scripts/make-apk-manifest.mjs <apk> <versionCode> <versionName> <url>
// Writes apk.json next to the repo root: what the in-app updater reads to offer a new APK.
import { readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
const [apk, code, name, url] = process.argv.slice(2);
if (!apk || !code || !name || !url) { console.error('usage: make-apk-manifest <apk> <code> <name> <url>'); process.exit(2); }
const notes = JSON.parse(readFileSync('release-notes.json', 'utf8'));
const out = {
  versionCode: Number(code), versionName: name, url,
  sha256: createHash('sha256').update(readFileSync(apk)).digest('hex'),
  size: statSync(apk).size, notes,
};
writeFileSync('apk.json', JSON.stringify(out, null, 2) + '\n');
console.log(out);
