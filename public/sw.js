// Cantavoci Judge Training — service worker.
// Makes the app installable and shows a friendly page when there's no connection.
// It deliberately caches almost nothing: judging data must always be live, so pages and the API
// always come from the network. Only the offline page and its icon are stored.
const CACHE = 'cv-judges-v1';
// Cloudflare serves /offline.html at /offline; cache the final address (a redirected response can't answer a page load).
const OFFLINE = ['/offline', '/icons/icon-192.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(OFFLINE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  // Only page loads get the offline fallback; everything else goes straight to the network as normal.
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => caches.match('/offline')));
});
