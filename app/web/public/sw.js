// Montajes, installed: when the server isn't running, the page says so and how to start it, instead of the browser's
// error. The pattern of web.dev «Create an offline fallback page» (https://web.dev/articles/offline-fallback-page):
// the page cached on install, fresh from the network (`cache: "reload"`); only navigations, network first (with
// navigation preload), the page only when the network fails (a 403 or a 500 is the server's answer and goes through).
// Each page that comes from the server asks for it again; changing VERSION drops the old caches.
const VERSION = 1;
const CACHE = `montajes-offline-v${VERSION}`;
const OFFLINE = "/offline.html";

const keepOffline = () => caches.open(CACHE).then((cache) => cache.add(new Request(OFFLINE, { cache: "reload" })));

self.addEventListener("install", (event) => {
  event.waitUntil(keepOffline().then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(
    (async () => {
      try {
        const page = (await event.preloadResponse) || (await fetch(event.request));
        // the server is up: the offline page is asked again, so a rebuilt one is kept without a new worker (a 403,
        // without the cookie, leaves the one kept)
        event.waitUntil(keepOffline().catch(() => {}));
        return page;
      } catch {
        return (await caches.match(OFFLINE, { cacheName: CACHE })) || Response.error();
      }
    })(),
  );
});
