/** Register service worker for KML / OSM / GLB / DTM caching on repeat visits. */
import { SCENE_PRECACHE_URLS, requestScenePrecache, isSceneWarm } from "./sceneAssetCache.js";

const SW_URL = "/sw.js";

export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // Apply warm class early so the boot pill can use the fast path.
  if (isSceneWarm()) document.documentElement.dataset.sceneWarm = "1";

  const start = () => {
    navigator.serviceWorker
      .register(SW_URL)
      .then(async (reg) => {
        if ("caches" in window) {
          const keys = await caches.keys();
          await Promise.all(
            keys
              .filter(
                (k) =>
                  (k.startsWith("mula-mutha-") || k.startsWith("river-eye-")) &&
                  k !== "river-eye-scene-v1",
              )
              .map((k) => caches.delete(k)),
          );
        }
        reg.update?.();
        // If this tab is already controlled, top up the scene cache.
        if (navigator.serviceWorker.controller) {
          requestScenePrecache(SCENE_PRECACHE_URLS);
        } else {
          navigator.serviceWorker.addEventListener(
            "controllerchange",
            () => requestScenePrecache(SCENE_PRECACHE_URLS),
            { once: true },
          );
        }
      })
      .catch((err) => {
        console.warn("Service worker registration failed:", err.message);
      });
  };

  if (document.readyState === "complete") start();
  else window.addEventListener("load", start, { once: true });
}
