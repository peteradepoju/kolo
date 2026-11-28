// Kolo's service worker. It keeps the app's own files so the vault opens with no connection at all.
// It never caches anything from your vault: that lives in IndexedDB, as ciphertext, and in Drive.
const VERSION = "__VERSION__";
const CACHE = `kolo-${VERSION}`;
const BASE = new URL(self.registration.scope).pathname;
const CORE = __FILES__;

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(f => BASE + f))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("kolo-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).then(r => (r.ok || r.status === 404 ? r : Promise.reject())).catch(() => caches.match(BASE + "index.html")));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => {
    if (r.ok && url.pathname.includes("/assets/")) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
    return r;
  })));
});
