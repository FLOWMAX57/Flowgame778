// In-app (soft) update: downloads new web files from GitHub, verifies SHA-256, stores them in the service
// worker's cache and reloads. No APK reinstall. Native changes (Java) still need a new APK: update.json carries
// a "native" level and the app refuses soft updates that need a newer one.
export const DEFAULT_BASE = 'https://raw.githubusercontent.com/FLOWMAX57/Flowgame778/main/';
const CACHE = 'rs-update';

export const baseUrl = () => { try { return localStorage.getItem('rs.updateBase') || DEFAULT_BASE; } catch { return DEFAULT_BASE; } };

export async function currentVersion() {
  try { return (await (await fetch('version.json', { cache: 'no-store' })).json()).v || 1; } catch { return 1; }
}

export async function registerSw() {
  if (!('serviceWorker' in navigator)) return null;
  try { return await navigator.serviceWorker.register('sw.js'); } catch { return null; }
}
export async function swSend(msg) {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.ready.catch(() => null);
  (reg && reg.active) && reg.active.postMessage(msg);
}

/** Returns {v, native, files} when a newer version exists, null when up to date. Throws when offline. */
export async function checkUpdate(base = baseUrl()) {
  const r = await fetch(base + 'update.json?t=' + Date.now(), { cache: 'no-store' });
  if (!r.ok) throw new Error('http ' + r.status);
  const u = await r.json();
  const cur = await currentVersion();
  return u.v > cur ? u : null;
}

async function sha256Hex(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Downloads everything first, verifies every hash, and only then swaps the cache: all or nothing. */
export async function applyUpdate(u, base = baseUrl()) {
  const staged = [];
  for (const [path, sha] of Object.entries(u.files)) {
    if (!/^[\w./-]+$/.test(path) || path.includes('..') || path === 'sw.js') throw new Error('bad path ' + path);
    const r = await fetch(base + 'www/' + path + '?t=' + u.v, { cache: 'no-store' });
    if (!r.ok) throw new Error('http ' + r.status + ' ' + path);
    const buf = await r.arrayBuffer();
    if ((await sha256Hex(buf)) !== sha) throw new Error('hash mismatch ' + path);
    staged.push([path, buf, r.headers.get('content-type')]);
  }
  const mime = (p) => p.endsWith('.js') ? 'text/javascript' : p.endsWith('.css') ? 'text/css' : p.endsWith('.html') ? 'text/html' : p.endsWith('.json') ? 'application/json' : 'application/octet-stream';
  const next = await caches.open(CACHE + '-next');
  for (const [path, buf] of staged) {
    const res = () => new Response(buf.slice(0), { headers: { 'content-type': mime(path) } });
    const abs = new URL(path, location.href).href;
    await next.put(abs, res());
    if (path === 'index.html') { await next.put(new URL('./', location.href).href, res()); }
  }
  // swap: copy staged entries into the live cache
  const live = await caches.open(CACHE);
  for (const req of await next.keys()) await live.put(req, await next.match(req));
  await caches.delete(CACHE + '-next');
  await swSend({ t: 'pending' });
}

export async function resetUpdates() { await swSend({ t: 'reset' }); }
