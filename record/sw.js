const APP = 'coursnote-app-v10';
const CDN = 'coursnote-cdn-v2';        // moteur de transcription, gardé pour le hors ligne
const INBOX = 'inbox-medscroll';       // fichiers reçus par « Partager vers CoursNote »
const FLAGS = 'flag-mt';               // présence d'une entrée = mode multi-cœurs demandé
const SHELL = ['./', 'index.html', 'style.css', 'config.js', 'medscroll.js', 'app.js', 'worker.js', 'manifest.json',
  'icon.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
// Toujours relu sur le réseau : on doit pouvoir changer l'annonce à tout moment
const LIVE = ['annonce.json'];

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

/* Multi-cœurs : le calcul en parallèle exige une page « isolée » (en-têtes COOP et COEP).
   GitHub Pages ne permet pas de les définir, donc on les ajoute ici, aux réponses de notre propre site,
   et seulement si l'interrupteur de Réglages est allumé. Le choix est gardé dans un cache pour survivre
   à l'arrêt du service worker. */
let mt = null;
async function mtOn() {
  if (mt === null) mt = await caches.has(FLAGS);
  return mt;
}
async function mtSet(on) {
  mt = !!on;
  if (on) await (await caches.open(FLAGS)).put('on', new Response('1'));
  else await caches.delete(FLAGS);
}
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'mt') e.waitUntil(mtSet(e.data.on));
});
function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque' || res.type === 'opaqueredirect' || res.status === 101) return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// Un fichier partagé depuis une autre application arrive en POST : on le met de côté puis on ouvre l'application
async function receive(request) {
  try {
    const form = await request.formData();
    const cache = await caches.open(INBOX);
    let n = 0;
    for (const f of form.getAll('fichiers')) {
      if (f && typeof f !== 'string') await cache.put(`inbox/${Date.now()}-${n++}`, new Response(f));
    }
  } catch (err) {}
  return Response.redirect(new URL('./?import=1', self.registration.scope).href, 303);
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-target')) {
    e.respondWith(receive(e.request));
    return;
  }
  if (e.request.method !== 'GET') return;
  const isCdn = url.hostname === 'cdn.jsdelivr.net';
  if (!isCdn && url.origin !== self.location.origin) return;   // modèles et statistiques : pas de cache ici
  const own = !isCdn;
  if (LIVE.some((f) => url.pathname.endsWith('/' + f))) return; // réseau seul

  e.respondWith((async () => {
    // Lien de secours : ouvrir l'application avec ?mt=0 coupe le multi-cœurs, quoi qu'il arrive
    if (e.request.mode === 'navigate' && url.searchParams.get('mt') === '0') await mtSet(false);
    const iso = own && (await mtOn());
    const cache = await caches.open(isCdn ? CDN : APP);
    const hit = await cache.match(e.request, { ignoreSearch: !isCdn });
    if (hit && isCdn) return hit;
    const net = fetch(e.request).then((res) => {
      if (res.ok) e.waitUntil(cache.put(e.request, res.clone()));
      return res;
    });
    if (hit) { e.waitUntil(net.catch(() => {})); return iso ? isolate(hit) : hit; }
    const res = await net;
    return iso ? isolate(res) : res;
  })());
});
