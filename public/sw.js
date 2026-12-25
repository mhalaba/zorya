/* Zorya service worker — app shell, Polish/UA contour geometry, last live state, bounded tile LRU & Web Push */
const CACHE = "zorya-v10";
const TILE_CACHE = "zorya-tiles-v1";
const MAX_TILES = 160;

const PRECACHE = [
  "/",
  "/app",
  "/app/mapa",
  "/manifest.webmanifest",
  "/css/tokens.css",
  "/icons/favicon.svg",
  "/icons/zorya-mark-mono.svg",
  "/fonts/atkinson-hyperlegible-next-latin-wght-normal.woff2",
  "/fonts/atkinson-hyperlegible-next-latin-ext-wght-normal.woff2",
  "/geo/pl-voivodeships.geojson",
  "/geo/pl-admin.topojson",
  "/geo/ua-oblasts.geojson",
];

const CACHED_API_PATHS = new Set([
  "/api/state",
  "/api/status",
  "/api/horizon",
  "/api/local-alerts",
  "/api/airspace",
  "/api/ua-threats",
  "/api/gnss",
  "/api/net-outages",
  "/api/pse",
  "/api/baltic",
  "/api/environment",
  "/api/border",
  "/api/context",
  "/api/place",
]);

/** Minimal self-contained MapLibre Style v8 when tiles.openfreemap.org is completely unreachable and uncached. */
const OFFLINE_STYLE_JSON = JSON.stringify({
  version: 8,
  name: "Zorya Offline Dark",
  glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#0b0f17" } }],
});

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((c) => Promise.allSettled(PRECACHE.map((u) => c.add(u))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== TILE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function putBoundedTile(cache, req, res) {
  await cache.put(req, res);
  const keys = await cache.keys();
  if (keys.length > MAX_TILES) {
    await Promise.all(keys.slice(0, keys.length - MAX_TILES).map((k) => cache.delete(k)));
  }
}

async function handleOpenFreeMap(request, url) {
  const cache = await caches.open(TILE_CACHE);
  const cached = await cache.match(request);
  const isStyle = url.pathname.includes("/styles/");
  const isFont = url.pathname.includes("/fonts/");

  if ((isFont || !isStyle) && cached) return cached;

  try {
    const res = await fetch(request);
    if (res.ok && res.status === 200) {
      void putBoundedTile(cache, request, res.clone());
    }
    return res;
  } catch {
    if (cached) return cached;
    if (isStyle) {
      return new Response(OFFLINE_STYLE_JSON, {
        status: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "X-Zorya-Offline": "1" },
      });
    }
    // Empty protobuf is a valid 0-feature MVT tile / 0-stack glyph PBF, allowing all local GeoJSON layers to render offline!
    return new Response(new Uint8Array(0), {
      status: 200,
      headers: { "Content-Type": "application/x-protobuf", "X-Zorya-Offline": "1" },
    });
  }
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;

  if (url.hostname === "tiles.openfreemap.org") {
    event.respondWith(handleOpenFreeMap(event.request, url));
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Live requests carry a time bucket (`_t`, see src/net.ts) against CDN caching; offline copies are stored without it.
  const cacheKey = new URL(url);
  cacheKey.searchParams.delete("_t");

  if (url.pathname.startsWith("/api") || url.pathname.startsWith("/ws")) {
    if (CACHED_API_PATHS.has(url.pathname) || url.pathname.startsWith("/api/shelters")) {
      event.respondWith(
        fetch(event.request)
          .then((res) => {
            if (res.ok && res.status === 200) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(cacheKey.href, copy));
            }
            return res;
          })
          .catch(async () => {
            const hit = await caches.match(cacheKey.href);
            return hit || new Response(JSON.stringify({ error: "offline", offline: true }), { status: 503, headers: { "Content-Type": "application/json" } });
          })
      );
    }
    return;
  }

  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(event.request);
      const fresh = fetch(event.request)
        .then((res) => {
          if (res.ok && res.status === 200 && res.type === "basic") cache.put(event.request, res.clone());
          return res;
        })
        .catch(() => cached);
      if (
        url.pathname.startsWith("/fonts/") ||
        url.pathname.startsWith("/icons/") ||
        url.pathname.startsWith("/css/") ||
        url.pathname.startsWith("/geo/")
      ) {
        return cached || fresh;
      }
      return fresh.then((r) => r || cached || caches.match("/app/mapa") || caches.match("/"));
    })
  );
});

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      let data = { title: "Zorya", body: "", level: "obserwacja", tag: "zorya", url: "/app/mapa" };
      try {
        data = { ...data, ...(event.data ? event.data.json() : {}) };
      } catch {
        /* ignore */
      }
      const alarm = data.level === "alarm" || data.level === "priority";
      const quietNotice = data.level === "obserwacja" || data.level === "zrodla" || data.level === "odwolanie";
      await self.registration.showNotification(data.title || "Zorya", {
        body: data.body || "",
        silent: quietNotice,
        requireInteraction: alarm,
        tag: data.tag || "zorya",
        icon: "/icons/app-icon-180.png",
        badge: "/icons/favicon-32.png",
        data: { url: data.url || "/app/mapa" },
      });
    })()
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = event.notification.data?.url || "/app/mapa";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const c of clients) {
        if ("focus" in c) {
          c.navigate?.(url);
          return c.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
    })
  );
});
