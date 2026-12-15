const APP = 'coursnote-app-v4';
const CDN = 'coursnote-cdn-v2';   // moteur de transcription, gardé pour le hors ligne
const SHELL = ['./', 'index.html', 'worker.js', 'manifest.json', 'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((k) => k.startsWith('coursnote-') && k !== APP && k !== CDN)
        .map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  const isCdn = url.hostname === 'cdn.jsdelivr.net';
  if (!isCdn && url.origin !== self.location.origin) return; // les modèles sont gérés par la bibliothèque

  e.respondWith((async () => {
    const cache = await caches.open(isCdn ? CDN : APP);
    const hit = await cache.match(e.request);
    if (hit && isCdn) return hit;
    const net = fetch(e.request).then((res) => {
      if (res.ok) e.waitUntil(cache.put(e.request, res.clone()));
      return res;
    });
    if (hit) { e.waitUntil(net.catch(() => {})); return hit; }
    return net;
  })());
});
