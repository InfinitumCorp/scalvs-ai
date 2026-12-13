// SCALVS.ai service worker: makes the app installable (Chromebook, Windows, Mac)
// and lets the app shell open offline. Network first, so every deploy shows up
// at once; the cache is only a fallback. /api/* is never cached.
const CACHE = 'scalvs-shell-v1';
const SHELL = ['/', '/index.html', '/src/styles.css', '/src/app.js', '/public/favicon.svg', '/public/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(fetch(req).then((res) => {
    // no-store responses stay out of the cache. The write is kept alive with waitUntil (the worker
    // may stop once the page has its response) and a full disk is not an unhandled rejection.
    if (res.ok && res.type === 'basic' && !/no-store/i.test(res.headers.get('cache-control') || '')) {
      const copy = res.clone();
      event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}));
    }
    return res;
  }).catch(async () => {
    const cached = await caches.match(req);
    if (cached) return cached;
    // The MIL edition is a different page. An offline miss must not open the commercial shell.
    if (req.mode === 'navigate' && !url.pathname.startsWith('/mil')) return caches.match('/index.html');
    return Response.error();
  }));
});
