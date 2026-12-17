// Service worker used for in-app (soft) updates. Updated web files live in the "rs-update" cache and are served
// before the files bundled in the APK. If an update breaks startup 3 times in a row, the cache is wiped and the
// bundled version runs again. This file itself is never updated this way (it always comes from the APK).
const CACHE = 'rs-update';
const META = 'rs-meta';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

async function guard(req) {
  if (req.mode !== 'navigate') return;
  const meta = await caches.open(META);
  const hit = await meta.match('/pending');
  if (!hit) return;
  const n = ((await hit.json()).n || 0) + 1;
  if (n >= 3) { await caches.delete(CACHE); await caches.delete(META); return; }
  await meta.put('/pending', new Response(JSON.stringify({ n })));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    await guard(req);
    const c = await caches.open(CACHE);
    return (await c.match(req, { ignoreSearch: true })) || fetch(req);
  })());
});

self.addEventListener('message', (e) => {
  const t = e.data && e.data.t;
  if (t === 'pending') e.waitUntil(caches.open(META).then((m) => m.put('/pending', new Response(JSON.stringify({ n: 0 })))));
  if (t === 'ok') e.waitUntil(caches.delete(META));
  if (t === 'reset') e.waitUntil(Promise.all([caches.delete(CACHE), caches.delete(META)]));
});
