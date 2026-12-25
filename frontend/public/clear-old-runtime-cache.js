// Remove only obsolete Unraid-specific API/page caches. The new worker
// preserves precached static assets and never persists authenticated API bodies.
self.addEventListener("activate", event => {
  event.waitUntil(Promise.all(["unraid-pwa-data","unraid-pwa-pages"].map(name=>caches.delete(name))));
});
