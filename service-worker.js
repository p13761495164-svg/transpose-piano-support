const CACHE_NAME = "transpose-piano-pwa-v79";
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./piano.html",
  "./piano-sampler.js?v=20261229-cache-v79",
  "./guzheng-synth.js?v=20261229-cache-v79",
  "./assets/lucide-LICENSE.txt",
  ...[62, 64, 66, 69, 71, 74, 76, 78, 81].map(midi => "./assets/guzheng/v1/" + midi + ".wav"),
  "./assets/piano/NOTICE.txt",
  "./manifest.webmanifest",
  "./assets/app-icon.png",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/transpose-piano-screenshot.jpg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => (
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
    ))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const isSameOrigin = url.origin === self.location.origin;
  // Immutable recordings are cached on first use; replay must also work offline.
  if (isSameOrigin && (url.pathname.includes("/assets/piano/") || url.pathname.includes("/assets/guzheng/"))) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })());
    return;
  }
  const isHtmlShell = isSameOrigin && (
    request.mode === "navigate" ||
    url.pathname.endsWith("/") ||
    url.pathname.endsWith("/index.html") ||
    url.pathname.endsWith("/piano.html")
  );

  if (isHtmlShell) {
    event.respondWith(
      fetch(request, { cache: "no-store" })
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put("./piano.html", copy));
          return response;
        })
        .catch(() => caches.match("./piano.html"))
    );
    return;
  }

  if (isSameOrigin && (url.searchParams.has("v") || url.pathname.endsWith("/service-worker.js"))) {
    event.respondWith(fetch(request, { cache: "no-store" }).catch(() => caches.match(request)));
    return;
  }

  event.respondWith(
    fetch(request, { cache: "no-store" })
      .then((response) => {
        if (isSameOrigin && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(() => caches.match(request))
  );
});
