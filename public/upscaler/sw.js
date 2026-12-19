/* Service worker for /upscaler/.
   Served by an Express route at /upscaler/sw.js (not from /public/) so its
   scope covers the page. The page redirects to the trailing-slash URL, which
   keeps it inside that scope. All the work is local, so the whole app shell
   is cached and it keeps running with no connection. */
const CACHE = 'mabrig-upscaler-v4';
const SHELL = [
  '/upscaler/',
  '/upscaler/manifest.webmanifest',
  '/public/css/style.css',
  '/public/css/upscaler.css',
  '/public/js/upscaler.js',
  '/public/upscaler/gifenc.js',
  '/public/upscaler/engine.js',
  '/public/upscaler/jobs.js',
  '/public/upscaler/worker.js',
  '/public/upscaler/mediabunny.js',
  '/public/upscaler/icon-192.png',
  '/public/upscaler/icon-512.png',
  '/public/upscaler/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      // add individually: one missing file must not fail the whole install
      .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => null))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // fonts, analytics: straight to network

  // Never cache the admin area or anything personal.
  if (url.pathname.startsWith('/admin') || url.pathname.startsWith('/api/')
      || url.pathname.startsWith('/remotejobs')) return;

  // Only this tool's own shell is ours to serve.
  const mine = url.pathname.startsWith('/upscaler')
            || url.pathname.startsWith('/public/upscaler/')
            || url.pathname === '/public/css/style.css'
            || url.pathname === '/public/css/upscaler.css'
            || url.pathname === '/public/js/upscaler.js';
  if (!mine) return;

  // Cache first so it opens instantly, then refresh in the background.
  e.respondWith(
    caches.match(req).then((hit) => {
      const net = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => hit);
      return hit || net;
    }),
  );
});
