/**
 * Same-system scene warm cache — Cache Storage + warm-boot flag.
 * After the first successful load, reloads skip network for heavy /data assets
 * and the top "Loading 3D scene…" pill finishes much sooner.
 */

const WARM_KEY = "mm-scene-warm-v1";
const WARM_AT_KEY = "mm-scene-warm-at";

/** Critical assets for Mithi 3D twin (also listed in public/sw.js PRECACHE). */
export const SCENE_PRECACHE_URLS = [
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

export function isSceneWarm() {
  try {
    return localStorage.getItem(WARM_KEY) === "1";
  } catch {
    return false;
  }
}

export function markSceneWarm() {
  try {
    localStorage.setItem(WARM_KEY, "1");
    localStorage.setItem(WARM_AT_KEY, String(Date.now()));
  } catch {
    /* private mode */
  }
  document.documentElement.dataset.sceneWarm = "1";
}

/** Tell the SW (if controlling) to fill Cache Storage with scene URLs. */
export function requestScenePrecache(urls = SCENE_PRECACHE_URLS) {
  try {
    const list = Array.isArray(urls) ? urls.filter(Boolean) : SCENE_PRECACHE_URLS;
    navigator.serviceWorker?.controller?.postMessage?.({
      type: "PRECACHE_URLS",
      urls: list,
    });
  } catch {
    /* no SW yet */
  }
}

/**
 * Browser Cache Storage fallback when SW is not yet controlling this tab
 * (first visit after register still benefits next reload).
 */
export async function warmSceneCacheStorage(urls = SCENE_PRECACHE_URLS) {
  if (!("caches" in window)) return { ok: false, reason: "no-caches" };
  const CACHE = "river-eye-scene-v1";
  try {
    const cache = await caches.open(CACHE);
    let stored = 0;
    await Promise.allSettled(
      urls.map(async (url) => {
        try {
          if (await cache.match(url)) {
            stored += 1;
            return;
          }
          const res = await fetch(url, { cache: "force-cache" });
          if (res.ok) {
            await cache.put(url, res.clone());
            stored += 1;
          }
        } catch {
          /* ignore */
        }
      }),
    );
    return { ok: true, stored };
  } catch (err) {
    return { ok: false, reason: err?.message || String(err) };
  }
}

/** Call once core 3D scene is usable — marks warm + fills persistent caches. */
export function persistSceneForFastReload() {
  markSceneWarm();
  requestScenePrecache();
  void warmSceneCacheStorage().then((r) => {
    if (r?.ok) console.info(`[scene-cache] warm store ready (${r.stored} assets)`);
  });
}
