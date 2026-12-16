// Minimal service worker: makes ReelRoom installable as an app. It does not cache calls or API responses.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
