const prefix = 'praktiki-007-shell-';
const cacheName = prefix + 'v4';
const files = [
  './index.html', './style.css', './app.mjs', './model.mjs', './storage.mjs', './install.mjs',
  './app.webmanifest', './assets/Inter.woff2', './assets/ts-fsrs-5.2.3.mjs',
  './assets/icon-180.png', './assets/icon-192.png', './assets/icon-512.png', './assets/icon-maskable.png'
];
const scope = self.registration.scope;
const indexURL = new URL('./index.html', scope).href;
const shell = new Set(files.map(file => new URL(file, scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(files.map(file => new Request(new URL(file, scope), { cache: 'reload' })))
  ));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const entry = new URL(url);
  entry.search = '';
  entry.hash = '';
  const key = entry.href === scope || entry.href === indexURL ? indexURL : url.href;
  if (!shell.has(key)) return;
  event.respondWith((async () => {
    const cached = await (await caches.open(cacheName)).match(key);
    return cached ?? fetch(request);
  })());
});
