// ManyHawk Strike service worker.
// The app shell is served from the phone first (fast with weak signal at sea) and refreshed in the background.
// Chart tiles are kept in their own cache, filled by "Download chart" in Settings.
const VERSION = 'mh-v3';
const SHELL_CACHE = 'mh-shell-' + VERSION;
const TILE_CACHE = 'mh-tiles';
const SHELL = [
  './', 'index.html', 'style.css', 'app.js', 'config.js', 'manifest.json',
  'vendor/leaflet/leaflet.js', 'vendor/leaflet/leaflet.css',
  'vendor/leaflet/images/marker-icon.png', 'vendor/leaflet/images/marker-shadow.png',
  'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png',
  'img/splash.jpg', 'img/icon.jpg',
  'img/species/snapper.jpg', 'img/species/kahawai.jpg', 'img/species/trevally.jpg',
  'img/species/john-dory.jpg', 'img/species/kingfish.jpg', 'img/species/tarakihi.jpg',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(
    ks.filter(k => k.startsWith('mh-shell-') && k !== SHELL_CACHE).map(k => caches.delete(k)))));
  self.clients.claim();
});

function isTile(url) {
  return /data-cdn\.linz\.govt\.nz|basemaps\.linz\.govt\.nz/.test(url.hostname) ||
    (url.origin === location.origin && /\/chart\/\d+\/\d+\/\d+\.png$/.test(url.pathname));
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (isTile(url)) {
    // Chart tiles: saved copy first, network only if missing.
    e.respondWith(caches.open(TILE_CACHE).then(async c => {
      const hit = await c.match(req, { ignoreVary: true });
      if (hit) return hit;
      try {
        const r = await fetch(req);
        if (r.ok || r.type === 'opaque') c.put(req, r.clone()).catch(() => {});
        return r;
      } catch (err) {
        return new Response('', { status: 504 });
      }
    }));
    return;
  }

  if (url.origin !== location.origin) return; // weather APIs go straight to the network

  // App files: saved copy first, refresh in the background.
  e.respondWith(caches.open(SHELL_CACHE).then(async c => {
    const hit = await c.match(req, { ignoreSearch: true });
    const net = fetch(req).then(r => {
      if (r.ok) c.put(req, r.clone()).catch(() => {});
      return r;
    }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    const r = await net;
    return r || (await c.match('index.html')) || new Response('Offline', { status: 503 });
  }));
});
