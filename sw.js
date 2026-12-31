const APP = 'travelmap-app-v1';
const TILES = 'travelmap-tiles';
const isTile = url => /\/\d+\/\d+\/\d+(@2x)?\.(png|jpe?g|webp)(\?|$)/.test(url);

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.add('./')).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith('http')) return;
  const tile = isTile(req.url);
  // Leave live lookups (e.g. city search) to the network
  if (!tile && !req.destination) return;

  const cached = caches.match(req, { ignoreVary: true });
  const fresh = (async () => {
    let res;
    if (tile) {
      // CORS copies take far less storage than opaque ones
      res = await fetch(req.url, { mode: 'cors', credentials: 'omit', referrer: req.referrer })
        .catch(() => fetch(req));
    } else {
      res = await fetch(req);
    }
    if (res.ok || res.type === 'opaque') {
      const copy = res.clone();
      const cache = await caches.open(tile ? TILES : APP);
      await cache.put(req, copy).catch(() => {});
    }
    return res;
  })();

  e.respondWith(cached.then(hit => hit || fresh));
  e.waitUntil(fresh.catch(() => {}));
});
