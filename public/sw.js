// Minimal service worker: makes the page installable (Add to Home Screen / Install app).
// It does NOT cache anything - every visit loads the newest page and data.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).origin !== self.location.origin) return;   // never touch GitHub / TSETMC requests
  e.respondWith(fetch(e.request));
});
