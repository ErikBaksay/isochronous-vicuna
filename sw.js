/* Keeps a copy of the app so it opens without internet. Only fetches the app's own files, never sends data. */
const NAME = 'ring-app', FILES = ['./', 'manifest.webmanifest', 'icons/192.png', 'icons/512.png', 'icons/maskable.png'];
const load = r => fetch(r, { cache: 'no-cache' });
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(NAME).then(c => Promise.all(FILES.map(async f => { const r = await load(f); if (!r.ok) throw new Error(f); return c.put(f, r); })))); });
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
/* Newest version first. If the network needs more than 3 seconds, the saved copy opens instead. */
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url), home = new URL('./', self.registration.scope);
  if (e.request.method !== 'GET' || u.origin !== home.origin || !u.pathname.startsWith(home.pathname)) return;
  const key = e.request.mode === 'navigate' ? './' : u.pathname;
  e.respondWith((async () => {
    const c = await caches.open(NAME), old = await c.match(key);
    const net = load(e.request.mode === 'navigate' ? home : e.request).then(async r => { if (r.ok && old) await c.put(key, r.clone()); return r; });
    e.waitUntil(net.catch(() => {}));
    if (!old) return net;
    return Promise.race([net.then(r => r.ok ? r : old.clone(), () => old.clone()), new Promise(r => setTimeout(() => r(old.clone()), 3000))]);
  })());
});
