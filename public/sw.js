/**
 * RiverEye scene asset service worker.
 * Cache-first for static /data + models so same-system reloads skip network.
 * Never caches Vite HMR, HTML shell, or live API proxies.
 */
const CACHE = "river-eye-scene-v1";
const PRECACHE = [
  "/data/mithi/fabdem_dtm.tif",
  "/data/mithi/osm_mithi_corridor.json",
  "/data/mithi/osm_mithi_trees.json",
  "/data/mithi/osm_mithi_aeroway.json",
  "/data/mithi/mithi_osm_bridges.json",
  "/data/mithi/water_depth.json",
  "/data/mithi/water_quality.json",
  "/data/mithi/mithi_river.kml",
  "/data/mithi/permanent_water.kml",
  "/data/mithi/mithi_river_water.kml",
  "/data/mithi/mithi_river_water_overlay.png",
  "/data/mithi/live_water_extent.json",
  "/data/mithi/mithi_river_depth_styled_full_overlay.png",
  "/data/mithi/mithi_river_depth_styled_full.json",
  "/data/mithi/drainage.kml",
  "/data/hydrology/vegetation/vegetation_health_meta.json",
  "/data/hydrology/vegetation/vegetation_health_overlay.png",
];

function shouldBypass(url) {
  const p = url.pathname;
  if (url.origin !== self.location.origin) return true;
  if (p === "/sw.js") return true;
  if (p.startsWith("/@vite") || p.startsWith("/@fs") || p.startsWith("/@id") || p.startsWith("/src/")) return true;
  if (p.includes(".hot-update") || url.search.includes("t=")) return true;
  if (
    p.startsWith("/api/") ||
    p.startsWith("/naditwin-api") ||
    p.startsWith("/rivereye-api") ||
    p.startsWith("/jalnetra") ||
    p.startsWith("/planeteye")
  ) {
    return true;
  }
  // Never cache HTML navigations — always take the latest SPA shell.
  return false;
}

function shouldCache(url) {
  const p = url.pathname;
  if (shouldBypass(url)) return false;
  return (
    p.startsWith("/data/") ||
    p.startsWith("/models/") ||
    p.startsWith("/video/") ||
    /\.(?:kml|kmz|tif|tiff|json|geojson|png|jpg|jpeg|webp|glb|gltf|bin)$/i.test(p)
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await Promise.allSettled(
        PRECACHE.map(async (url) => {
          try {
            const res = await fetch(url, { cache: "reload" });
            if (res.ok) await cache.put(url, res.clone());
          } catch {
            /* optional asset */
          }
        }),
      );
      self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k !== CACHE && (k.startsWith("river-eye-") || k.startsWith("mula-mutha-")))
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (shouldBypass(url)) return;
  if (req.mode === "navigate") return;
  if (!shouldCache(url)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req, { ignoreSearch: false });
      if (hit) {
        // Soft revalidate in background for long-lived static files.
        event.waitUntil(
          fetch(req)
            .then((res) => {
              if (res && res.ok) return cache.put(req, res.clone());
            })
            .catch(() => {}),
        );
        return hit;
      }
      const res = await fetch(req);
      if (res && res.ok) {
        try {
          await cache.put(req, res.clone());
        } catch {
          /* quota / opaque */
        }
      }
      return res;
    })(),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "PRECACHE_URLS" && Array.isArray(data.urls)) {
    event.waitUntil(
      (async () => {
        const cache = await caches.open(CACHE);
        await Promise.allSettled(
          data.urls.map(async (url) => {
            try {
              if (await cache.match(url)) return;
              const res = await fetch(url, { cache: "reload" });
              if (res.ok) await cache.put(url, res.clone());
            } catch {
              /* ignore */
            }
          }),
        );
      })(),
    );
  }
  if (data.type === "SKIP_WAITING") self.skipWaiting();
});
