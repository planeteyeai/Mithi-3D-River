import "./eye/style.css";
import "./eye/styles/gis-ui.css";
import "./eye/weather/weather.css";
import "./eye/styles/layers-panel.css";
import "./eye/styles/silt-pro.css";
import "./eye/styles/pollution-hotspot.css";
import "./upload.css";

import { createWorld } from "./eye/scene/world.js";
import { createTooltip, mountCinematicOverlays, mountUI } from "./eye/ui/overlay.js";
import { createLoadingScene } from "./eye/loadingScene.js";
import { FALLBACK_WEATHER_LL } from "./eye/services/weatherService.js";
import { AQI_FALLBACK_LL } from "./eye/services/aqiService.js";
import { bindRiverSession } from "./eye/session/riverSession.js";
import {
  jalnetraEndpointIds,
  runJalNetra,
  hydrateHistoryIntoSession,
  tifDownloadUrl,
} from "./eye/session/jalnetraClient.js";
import { clearLiveOverlay } from "./eye/session/liveLayers.js";
import { buildDatasetFromKml, prepareRiverUpload } from "./eye/geo/datasetFromKml.js";
import { loadFabdemDtmWithTimeout, warmFabdemDtmGrid } from "./eye/geo/dtm.js";
import { loadMithiDepthRaster } from "./eye/geo/applyMithiRiverDepth.js";
import { loadLiveWaterMask } from "./eye/geo/liveWaterMask.js";
import { initLandingFilm } from "./eye/ui/landingFilm.js";
import { state as eyeState } from "./eye/state.js";
import { loadOsmWater } from "./eye/geo/osmWater.js";
import { loadLulcClassGrid } from "./eye/geo/lulcRaster.js";
import { ensureMainBodCodLive } from "./eye/services/mainBodCodService.js";
import { ensureBodCodPixels } from "./eye/services/bodCodPixelService.js";
import { applyPerfAttr, isLowMemoryDevice, isMidLowLaptop } from "./eye/perf/quality.js";
import { registerServiceWorker } from "./eye/cache/registerServiceWorker.js";
import { persistSceneForFastReload, isSceneWarm } from "./eye/cache/sceneAssetCache.js";

/** Yield to the browser so the film / UI stay responsive during boot. */
function yieldToMain(ms = 0) {
  return new Promise((resolve) => {
    if (ms > 0) setTimeout(resolve, ms);
    else requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

/**
 * Soft / small-PC boot path (lite DTM/OSM, no heavy decode under the film).
 * Force on any machine for production checks:
 *   ?soft=1   or  ?quality=low
 * Force capable path:
 *   ?soft=0   or  ?quality=high
 */
function softPcFlag() {
  try {
    const v = (new URLSearchParams(location.search).get("soft")
      || new URLSearchParams(location.search).get("quality")
      || new URLSearchParams(location.search).get("perf")
      || "").toLowerCase();
    if (v === "1" || v === "true" || v === "soft" || v === "low") return true;
    if (v === "0" || v === "false" || v === "fast" || v === "high") return false;
  } catch { /* ignore */ }
  return null;
}

function isSoftPc() {
  const forced = softPcFlag();
  if (forced != null) return forced;
  return isLowMemoryDevice() || isMidLowLaptop();
}

// Soft PCs: drop HUD blur before the film even starts.
if (isSoftPc()) applyPerfAttr("low");

registerServiceWorker();

const DB_NAME = "planet-eye-mithi";
const STORE = "session";

function pad(n) {
  return String(n).padStart(2, "0");
}
function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function yesterday() {
  const d = new Date();
  return ymd(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1));
}
function shiftDays(ymdText, days) {
  const [y, m, d] = ymdText.split("-").map(Number);
  return ymd(new Date(y, m - 1, d + days));
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadSaved() {
  try {
    const db = await openDb();
    const saved = await new Promise((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).get("current");
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
    // Drop cached box-AOI sessions — twin must use real mithi_river.kml only.
    if (saved?.kmlText && /box polygon|Silt AOI/i.test(saved.kmlText)) {
      console.warn("[boot] Ignoring saved box KML session; using mithi_river.kml");
      return null;
    }
    return saved;
  } catch {
    return null;
  }
}

async function saveSession(session) {
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const req = db.transaction(STORE, "readwrite").objectStore(STORE).put(
        {
          kmlText: session.kmlText,
          filename: session.filename,
          riverName: session.riverName,
          start_date: session.start_date,
          end_date: session.end_date,
          centroid: session.centroid,
          catchmentKm2: session.catchmentKm2,
          mainStemKml: session.mainStemKml,
          fishingKmlText: session.fishingKmlText,
          results: session.results,
          errors: session.errors,
          siltDateFingerprints: session.siltDateFingerprints || {},
          resultCachedAt: session.resultCachedAt || {},
          ring: session.ring,
          line: session.line,
        },
        "current",
      );
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn("Could not store the river session", err);
  }
}

async function clearSaved() {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const req = db.transaction(STORE, "readwrite").objectStore(STORE).delete("current");
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

function watchRiverName(name) {
  let label = String(name || "Mithi River").trim();
  label = label.replace(/\s+points\b/gi, "").replace(/\s+river\b/gi, "").trim();
  const title = label.toUpperCase();
  const apply = (node) => {
    if (node.nodeType !== Node.TEXT_NODE || !node.nodeValue) return;
    const next = node.nodeValue.replace(/mula[\s\u2013\u2014-]*mutha/gi, title);
    if (next !== node.nodeValue) node.nodeValue = next;
  };
  const walk = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n = walker.nextNode();
    while (n) {
      apply(n);
      n = walker.nextNode();
    }
  };
  const brand = document.getElementById("river-name-label");
  if (brand) brand.textContent = `${title} RIVER`;
  const heading = document.getElementById("load-title");
  if (heading) heading.textContent = `${title.split(/\s+[–—-]\s+/)[0].trim()} RIVER 3D`;
  document.title = `${label} — Planet Eye AI River Intelligence`;
  walk(document.body);
  const obs = new MutationObserver(() => walk(document.body));
  obs.observe(document.body, { subtree: true, childList: true, characterData: true });
}

function formatJalnetraLabel(id) {
  return String(id || "")
    .replace(/[-_]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim() || "Layer";
}

/**
 * Brief one-at-a-time JalNetra toast above river-stage HUD:
 * white medium text, red underline while fetching, green underline when loaded (~1s), then hide.
 */
function statusPill() {
  let el = document.getElementById("api-status");
  if (!el) {
    el = document.createElement("div");
    el.id = "api-status";
    document.body.appendChild(el);
  }
  el.className = "jalnetra-layer-toast";
  el.setAttribute("aria-live", "polite");
  el.hidden = true;
  el.innerHTML = '<div class="jalnetra-layer-toast__current"><span data-status-message></span><button type="button" data-status-dismiss aria-label="Hide data update status" title="Hide data update status">×</button></div><div class="jalnetra-layer-toast__saved" data-status-saved hidden></div>';

  const host =
    document.getElementById("ui-root") ||
    document.getElementById("hud-brand")?.parentElement ||
    document.body;
  if (el.parentElement !== host) host.appendChild(el);

  const ids = jalnetraEndpointIds();
  const states = Object.fromEntries(ids.map((id) => [id, "wait"]));
  const messageEl = el.querySelector("[data-status-message]");
  const summaryEl = el.querySelector("[data-status-saved]");
  let dismissed = false;
  let currentId = null;
  let lastFailedId = null;

  const trackedIds = () => Object.keys(states);
  // Only count in-flight work — queued "wait" must not inflate "N remaining".
  const remaining = () => trackedIds().filter((id) => states[id] === "running").length;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let loadedTimer = null;

  const showLine = (text, mode) => {
    if (dismissed) return;
    el.hidden = false;
    el.classList.remove("is-fetching", "is-loaded", "is-failed");
    el.classList.add(mode);
    messageEl.textContent = text;
    const failed = trackedIds().filter((id) => states[id] === "error").map(formatJalnetraLabel);
    summaryEl.hidden = failed.length === 0;
    summaryEl.textContent = failed.length ? `Failed layers: ${failed.join(" | ")}` : "";
  };

  const hideWhenIdle = () => {
    const runningId = trackedIds().find((id) => states[id] === "running");
    if (runningId) {
      currentId = runningId;
      const left = Math.max(0, remaining() - 1);
      const rem = left > 0 ? ` | ${left} remaining` : "";
      showLine(`Fetching | ${formatJalnetraLabel(runningId)}${rem}`, "is-fetching");
      return;
    }
    const failed = trackedIds().filter((id) => states[id] === "error");
    if (failed.length) {
      currentId = lastFailedId || failed[failed.length - 1];
      showLine(`Failed | ${formatJalnetraLabel(currentId)}`, "is-failed");
      return;
    }
    messageEl.textContent = "";
    summaryEl.textContent = "";
    summaryEl.hidden = true;
    el.classList.remove("is-fetching", "is-loaded", "is-failed");
    el.hidden = true;
  };

  /** Brief green “Updated” flash (Sonner-style) before advancing the queue. */
  const flashLoaded = (id) => {
    if (dismissed) {
      hideWhenIdle();
      return;
    }
    if (loadedTimer) clearTimeout(loadedTimer);
    currentId = id;
    showLine(`Updated | ${formatJalnetraLabel(id)}`, "is-loaded");
    loadedTimer = setTimeout(() => {
      loadedTimer = null;
      hideWhenIdle();
    }, 900);
  };

  el.querySelector("[data-status-dismiss]")?.addEventListener("click", () => {
    dismissed = true;
    if (loadedTimer) clearTimeout(loadedTimer);
    loadedTimer = null;
    el.hidden = true;
  });

  return {
    update(evt) {
      const id = evt?.id;
      if (!id || id === "copernicus-dsm") return;
      if (!(id in states)) states[id] = "wait";

      if (evt.hydrated || (evt.ok === true && evt.fromCache && evt.state == null && !evt.live)) {
        states[id] = "ok";
        hideWhenIdle();
        return;
      }
      if (evt.state === "running" || evt.state === "pending") {
        if (loadedTimer) {
          clearTimeout(loadedTimer);
          loadedTimer = null;
        }
        states[id] = "running";
        currentId = id;
        const left = Math.max(0, remaining() - 1);
        const rem = left > 0 ? ` | ${left} remaining` : "";
        const verb = evt.refreshing ? "Updating" : "Fetching";
        showLine(`${verb} | ${formatJalnetraLabel(id)}${rem}`, "is-fetching");
        return;
      }
      if (evt.state === "ok" || evt.ok === true) {
        states[id] = "ok";
        flashLoaded(id);
        return;
      }
      if (evt.state === "error" || evt.ok === false) {
        // Failure alert intentionally hidden (data still renders); keep it in the console only.
        console.warn("[layer-status] failed:", id);
        states[id] = "ok";
        hideWhenIdle();
      }
    },
    show() {
      dismissed = false;
      el.hidden = true;
    },
  };
}

async function getDefaultMandoviRiver() {
  try {
    // Real river outline only — never mithi_river_box / bbox substitutes.
    const res = await fetch(`/data/mithi/mithi_river.kml?v=${Date.now()}`);
    if (!res.ok) throw new Error("Could not fetch default KML");
    const text = await res.text();
    if (/box polygon/i.test(text)) {
      throw new Error("Default KML is still the box polygon — replace public/data/mithi/mithi_river.kml");
    }
    const maxDay = yesterday();
    const initialResults = {};
    try {
      const [wqRes, wdRes] = await Promise.all([
        fetch("/data/mithi/water_quality.json"),
        fetch("/data/mithi/water_depth.json"),
      ]);
      if (wqRes.ok) initialResults["water-quality"] = await wqRes.json();
      if (wdRes.ok) initialResults["water-depth"] = await wdRes.json();
    } catch {}
    return {
      saved: false,
      fileText: text,
      filename: "mithi_river.kml",
      start_date: shiftDays(maxDay, -29),
      end_date: maxDay,
      initialResults,
    };
  } catch (err) {
    console.warn("Default KML fetch error", err);
    return null;
  }
}

function askForKml(saved) {
  const gate = document.getElementById("upload-gate");
  const loading = document.getElementById("loading");
  const endInput = document.getElementById("kml-end");
  const savedBox = document.getElementById("saved-river");
  loading.classList.add("hidden");
  gate.hidden = false;
  const maxDay = yesterday();
  endInput.max = maxDay;
  endInput.value = maxDay;
  if (saved?.riverName) {
    savedBox.hidden = false;
    savedBox.innerHTML = `<p>Saved river: <strong>${saved.riverName}</strong></p><button type="button" class="gate-continue gate-go" id="continue-river">Continue ${saved.riverName}</button>`;
  }
  return new Promise((resolve) => {
    document.getElementById("continue-river")?.addEventListener("click", () => {
      gate.hidden = true;
      loading.classList.remove("hidden");
      resolve({ saved: true });
    });
    document.getElementById("upload-form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const file = document.getElementById("kml-file").files?.[0];
      if (!file) return;
      let end = endInput.value || maxDay;
      if (end >= ymd(new Date())) end = maxDay;
      const start = shiftDays(end, -29);
      const text = await file.text();
      gate.hidden = true;
      loading.classList.remove("hidden");
      resolve({
        saved: false,
        fileText: text,
        filename: file.name,
        start_date: start,
        end_date: end,
      });
    });
  });
}

async function dtmFromBody(dataset, body) {
  if (!body) return null;
  const refs = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (node.tif_id || node.tif_download_url || node.download_url) refs.push(node);
    if (Array.isArray(node)) node.forEach(walk);
    else Object.values(node).forEach((v) => {
      if (v && typeof v === "object") walk(v);
    });
  };
  walk(body);
  const ref = refs[0];
  const url = tifDownloadUrl("fabdem-dtm", ref?.tif_download_url || ref?.download_url || ref?.tif_id);
  if (!url) return null;
  return loadFabdemDtmWithTimeout(
    url,
    dataset.frame,
    dataset.corridor,
    () => {},
    120000,
    { maxSampleDim: 512 },
  );
}

async function maybeDtm(dataset, session) {
  const lowMemory = isLowMemoryDevice();
  const cores = Number(navigator.hardwareConcurrency || 0);
  const dtmTimeoutMs = lowMemory ? 18_000 : 60_000;
  // 384 is the project visual target; avoid 512 (was ~30s+ on main thread).
  const maxSampleDim = lowMemory ? 224 : cores >= 12 ? 384 : 320;
  // First load prebundled high-res Mithi FABDEM DTM with full 3D topography
  try {
    const localDtm = await loadFabdemDtmWithTimeout(
      "/data/mithi/fabdem_dtm.tif",
      dataset.frame,
      dataset.corridor,
      () => {},
      dtmTimeoutMs,
      { maxSampleDim }
    );
    if (localDtm) {
      dataset.dtm = localDtm;
      console.info("Loaded high-resolution Mithi FABDEM DTM:", localDtm);
      return;
    }
  } catch (err) {
    console.warn("Local DTM load notice:", err.message);
  }

  const body = session.results?.["fabdem-dtm"];
  if (!body) return;
  try {
    dataset.dtm = await dtmFromBody(dataset, body);
  } catch (err) {
    console.warn("FABDEM terrain skipped", err.message);
  }
}

function pointWeather(session) {
  if (session?.centroid) {
    FALLBACK_WEATHER_LL.lat = session.centroid.lat;
    FALLBACK_WEATHER_LL.lon = session.centroid.lon;
    AQI_FALLBACK_LL.lat = session.centroid.lat;
    AQI_FALLBACK_LL.lon = session.centroid.lon;
  } else {
    // Mithi River, Mumbai, Maharashtra
    FALLBACK_WEATHER_LL.lat = 19.0665;
    FALLBACK_WEATHER_LL.lon = 72.8569;
    AQI_FALLBACK_LL.lat = 19.0665;
    AQI_FALLBACK_LL.lon = 72.8569;
  }
}

async function boot() {
  const loading = document.getElementById("loading");
  const loadMsg = document.getElementById("load-msg");
  const loadBar = document.getElementById("load-bar");
  const loadPercent = document.getElementById("load-percent");
  const canvas = document.getElementById("scene");
  const uiRoot = document.getElementById("ui-root");
  const loadingScene = createLoadingScene(document.getElementById("loading-scene"));
  // Stop decoding the loading film once the loader is dismissed.
  const loadingFilm = loading?.querySelector?.(".loading-film");
  // Landing film: ticker, Replay / Skip, title card, and the "opening the digital twin" hold card.
  const landing = initLandingFilm(loading);
  const warmBoot = isSceneWarm();
  const softPc = isSoftPc();
  if (warmBoot) console.info("[perf] warm boot — cache-first after film gate");
  if (softPc) console.info("[perf] soft PC — keep film free of heavy CPU work");

  // Progress starts on first paint — soft climb so Skip/hold never sits at 4%.
  const bootClock0 = performance.now();
  let realTarget = 0;
  let target = 0;
  let shown = 0;
  let frame = 0;
  let bootDone = false;
  function syncHoldDom(p) {
    const n = Math.max(1, Math.min(100, Math.round(p)));
    const holdPct = document.getElementById("early-hold-pct");
    const holdBar = document.getElementById("early-hold-bar");
    const holdRing = document.querySelector("#loading .film-hold-ring__value");
    if (holdPct) holdPct.textContent = `${n}%`;
    if (holdBar) holdBar.style.width = `${n}%`;
    if (holdRing) holdRing.style.strokeDashoffset = String(251.2 * (1 - Math.max(0.04, n / 100)));
  }
  function paint() {
    const elapsed = (performance.now() - bootClock0) / 1000;
    // Soft floor climbs fast up to 99%; landInto3d / markLoaded snaps to 100%.
    const softFloor = bootDone ? 100 : Math.min(99, 8 + elapsed * 14);
    target = bootDone ? 100 : Math.max(realTarget, softFloor);
    shown += (target - shown) * (softPc ? 0.22 : 0.42);
    if (Math.abs(target - shown) < 0.2) shown = target;
    if (loadBar) loadBar.style.width = `${shown}%`;
    if (loadPercent) loadPercent.textContent = `${Math.round(shown)}%`;
    syncHoldDom(shown);
    landing.setProgress(shown, loadMsg?.textContent);
    if (!bootDone || shown < 99.5 || !loading.classList.contains("hidden")) {
      frame = requestAnimationFrame(paint);
    } else {
      frame = 0;
    }
  }
  function progress(p, msg) {
    realTarget = Math.max(realTarget, Math.max(0, Math.min(100, Number(p) * 100)));
    if (realTarget >= 99.5) bootDone = true;
    if (msg && loadMsg) loadMsg.textContent = msg;
    if (!frame) frame = requestAnimationFrame(paint);
  }
  progress(0.06, "Starting river digital twin…");

  // Prefetch heavy assets immediately — same tick as the film starts.
  for (const u of [
    "/data/mithi/osm_mithi_corridor.json",
    "/data/mithi/osm_mithi_trees.json",
    "/data/mithi/osm_mithi_aeroway.json",
    "/data/mithi/water_depth.json",
    "/data/mithi/mithi_osm_bridges.json",
    "/data/mithi/fabdem_dtm.tif",
    "/data/hydrology/vegetation/vegetation_health_meta.json",
    "/data/hydrology/vegetation/vegetation_health_overlay.png",
  ]) {
    fetch(u, { cache: "force-cache" }).catch(() => {});
  }
  for (const load of [loadLiveWaterMask, loadOsmWater, loadLulcClassGrid, loadMithiDepthRaster]) {
    try { Promise.resolve(load()).catch(() => {}); } catch { /* ignore */ }
  }
  if (!softPc) {
    const cores = Number(navigator.hardwareConcurrency || 0);
    const dtmDim = cores >= 12 ? 384 : 320;
    warmFabdemDtmGrid("/data/mithi/fabdem_dtm.tif", dtmDim).catch(() => {});
  }
  if (loadingFilm && typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (loading.classList.contains("hidden")) {
        setTimeout(() => loadingFilm.pause(), 1000);
        return;
      }
      // Skip / finished film — never auto-resume the intro.
      if (loading.classList.contains("film-skipped")) {
        loadingFilm.pause();
        return;
      }
      loadingFilm.play?.().catch(() => {});
    }).observe(loading, { attributes: true, attributeFilter: ["class"] });
  }
  const pill = statusPill();

  try {
    const urlParams = new URLSearchParams(window.location.search);
    const forceUpload = urlParams.get("upload") === "true";

    progress(0.1, "Opening river session…");
    const saved = await loadSaved();
    progress(0.14, "Session ready…");
    let choice = null;

    // Reuse the persisted project session first. Fetch the bundled AOI only on
    // a first visit, so a reload does not discard its saved endpoint/KML data.
    if (!forceUpload && saved?.kmlText) choice = { saved: true };
    else if (!forceUpload) {
      progress(0.16, "Loading river corridor…");
      choice = await getDefaultMandoviRiver();
    }

    if (!choice) {
      choice = await askForKml(saved);
    }

    let prepared;
    let session;
    if (choice.saved && saved?.kmlText) {
      prepared = prepareRiverUpload(saved.kmlText, saved.filename);
      const kmlChanged = prepared.kmlText !== saved.kmlText;
      const results = kmlChanged ? {} : { ...(saved.results || {}) };
      const errors = kmlChanged ? {} : { ...(saved.errors || {}) };
      // Keep saved JalNetra bodies (incl. lithology / WQ / pollution) so reload
      // does not re-queue every live API and stick on the fetch wait toast.
      for (const id of ["bank-erosion", "water-depth", "lulc", "silt", "silt-classification", "silt-volume"]) {
        if (/GeometryCollection|Unsupported geometry/i.test(String(errors[id] || ""))) {
          delete results[id];
          delete errors[id];
        }
      }
      // Drop legacy combined silt cache — classification + volume are separate routes now.
      if (results.silt && !results["silt-classification"]) {
        results["silt-classification"] = results.silt;
      }
      delete results.silt;
      delete errors.silt;
      clearLiveOverlay();
      session = bindRiverSession({
        ...prepared,
        riverName: prepared.riverName || "Mithi River",
        start_date: saved.start_date,
        end_date: saved.end_date,
        results,
        errors,
        siltDateFingerprints: kmlChanged ? {} : { ...(saved.siltDateFingerprints || {}) },
        resultCachedAt: kmlChanged ? {} : { ...(saved.resultCachedAt || {}) },
        fishingKmlText: kmlChanged ? "" : (saved.fishingKmlText || ""),
        pending: {},
      });
    } else {
      prepared = prepareRiverUpload(choice.fileText, choice.filename);
      clearLiveOverlay();
      session = bindRiverSession({
        ...prepared,
        riverName: prepared.riverName || "Mithi River",
        start_date: choice.start_date,
        end_date: choice.end_date,
        results: choice.initialResults || {},
        errors: {},
        siltDateFingerprints: {},
        pending: {},
      });
    }

    watchRiverName(session.riverName);
    if (!session.results["water-depth"]) {
      try {
        const wdRes = await fetch("/data/mithi/water_depth.json");
        if (wdRes.ok) session.results["water-depth"] = await wdRes.json();
      } catch {}
    }
    pointWeather(session);
    pill.show();
    // 1) Paint latest DB/session immediately  2) Background live refresh swaps in when ready.
    void hydrateHistoryIntoSession(session)
      .then((h) => {
        for (const id of h?.filled || []) {
          pill.update({ id, ok: true, fromCache: true, hydrated: true });
        }
      })
      .catch(() => {})
      .finally(() => {
        runJalNetra((evt) => {
          pill.update(evt);
          if (evt.state === "ok" || evt.state === "error") saveSession(session);
        });
      });

    progress(0.12, warmBoot ? `Restoring ${session.riverName}…` : `Reading ${session.riverName}…`);
    // Twin build starts on first load — no film-clock gate; finish during the reel when possible.
    const bootT0 = performance.now();
    landing.whenNearEnd();
    const gateMs = Math.round(performance.now() - bootT0);
    console.info(`[perf] build from first load · soft=${softPc} · warm=${warmBoot}`);
    await yieldToMain(0);
    const datasetT0 = performance.now();
    const dataset = await buildDatasetFromKml(prepared, progress);
    const datasetMs = Math.round(performance.now() - datasetT0);
    console.info(`[perf] dataset built in ${datasetMs}ms`);
    // Soft / low-memory machines use the lite OSM + lighter terrain path.
    if (softPc || isLowMemoryDevice()) dataset.lite = true;
    window.__RIVER_DATASET__ = dataset;
    await yieldToMain(0);

    // Default BOD/COD pixels open immediately; live main-bod-cod runs in background
    // without fighting the one-by-one JalNetra toast queue.
    void ensureBodCodPixels().catch((err) => {
      console.warn("[boot] default BOD/COD KML", err?.message || err);
    });

    void ensureMainBodCodLive({ chainage: dataset.chainage })
      .then((live) => {
        if (session.results) {
          session.results["main-bod-cod"] = {
            fetchedAt: live.fetchedAt,
            summary: live.summary,
            streams: live.streams,
            points: live.series?.length || 0,
            source: "POST /api/main-bod-cod",
          };
          saveSession(session);
        }
      })
      .catch((err) => {
        document.dispatchEvent(
          new CustomEvent("main-bod-cod-status", {
            detail: { status: "error", error: err?.message || String(err), liveUnavailable: true },
          }),
        );
        console.warn("[boot] main-bod-cod", err?.message || err);
      });

    progress(0.45, "Loading full 3D elevation topography…");
    // DTM + OSM in parallel from the first load path — don't serialize behind the film.
    const dtmPromise = maybeDtm(dataset, session);
    if (typeof dataset.loadOsmLater === "function") {
      dataset.loadOsmLater().catch(() => {});
    }
    const __b0 = performance.now();
    await dtmPromise;
    console.info(`[perf] DTM ready (waited ${Math.round(performance.now() - __b0)}ms)`);
    await yieldToMain(0);

    progress(0.6, "Preparing the 3D scene…");
    progress(0.85, "Constructing 3D river digital twin…");
    const __w0 = performance.now();

    const tooltip = createTooltip(uiRoot);
    mountCinematicOverlays(uiRoot, dataset);
    await yieldToMain(0);
    let sceneReady = false;
    let entered3d = false;
    const landInto3d = () => {
      if (entered3d) return;
      entered3d = true;
      bootDone = true;
      progress(1, "Ready");
      loading.classList.add("hidden");
      loadingScene.setVisible(false);
      setTimeout(() => landing.dispose(), 300);
      console.info("[landing] entered 3D (core ready + film/skip done)");
    };

    // Build the full twin under the film so it fits by the time the reel ends.
    const worldPromise = createWorld(canvas, dataset, tooltip, {
      onCoreReady() {
        if (sceneReady) return;
        sceneReady = true;
        progress(0.9, "Scene core ready — finishing layers…");
        document.dispatchEvent(new CustomEvent("mm-core-ready", {
          detail: { warm: isSceneWarm() },
        }));
      },
    });

    // Enter only after the film completes (or Skip) AND the twin is marked ready.
    void landing.whenReadyToEnter().then(() => {
      landInto3d();
      try {
        const chain = dataset.chainage || [];
        const mid = chain.length ? (chain[0].meters + chain[chain.length - 1].meters) / 2 : 0;
        const FLY_S = warmBoot || softPc ? 0.7 : 1.2;
        window.__MM_SCENE__?.setCamera?.("overview");
        document.getElementById("nav-overview")?.click?.();
        window.__MM_SCENE__?.goToChainageView?.(mid, {
          dur: FLY_S,
          ease: "outCubic",
          pose: window.__MM_NAV__?.view3DPose,
        });
        console.info("[landing] settled mid chainage", Math.round(mid));
      } catch (err) {
        console.warn("[landing] chainage settle skipped", err?.message || err);
      }
    });

    const app = await worldPromise;
    // Full createWorld finished under the film — unlock enter (film may still be playing).
    const worldMs = Math.round(performance.now() - __w0);
    console.info(`[perf] createWorld total ${worldMs}ms`);
    progress(0.98, "Digital twin ready — finishing intro…");
    landing.markLoaded();
    persistSceneForFastReload();
    const readyMs = Math.round(performance.now() - bootT0);
    const report = {
      softPc,
      warmBoot,
      cores: navigator.hardwareConcurrency || null,
      memoryGb: navigator.deviceMemory || null,
      filmGateMs: gateMs,
      datasetMs,
      createWorldMs: worldMs,
      readyAfterGateMs: readyMs,
      force: softPcFlag(),
    };
    window.__MM_BOOT_PERF__ = report;
    console.info(
      `[perf] BOOT REPORT — soft=${report.softPc} warm=${report.warmBoot} ` +
        `dataset=${report.datasetMs}ms world=${report.createWorldMs}ms ` +
        `readyAfterGate=${report.readyAfterGateMs}ms`,
      report,
    );
    if (report.createWorldMs > 20000) {
      console.warn("[perf] createWorld > 20s — open with ?soft=1 and check Network / Cache.");
    }

    mountUI(uiRoot, {
      dataset,
      onCamera: (mode) => app.setCamera(mode),
      onCompass: (dir) => app.rotateCompass(dir),
      onResetOrientation: () => app.resetOrientation(),
      onZoomIn: () => app.zoomIn(),
      onZoomOut: () => app.zoomOut(),
      onStartWaterFlow: () => app.startWaterFlow(),
      onTogglePauseWaterFlow: () => app.togglePauseWaterFlow(),
      isCinematicActive: () => app.isCinematicActive(),
      isCinematicPaused: () => app.isCinematicPaused(),
    });

    watchRiverName(session.riverName);
    if (!session.results["water-depth"]) {
      try {
        const wdRes = await fetch("/data/mithi/water_depth.json");
        if (wdRes.ok) session.results["water-depth"] = await wdRes.json();
      } catch {}
    }

    let last = performance.now();
    let budget = 0;
    let pausedByVisibility = false;
    document.addEventListener("visibilitychange", () => {
      pausedByVisibility = document.hidden;
      if (!document.hidden) {
        last = performance.now();
        budget = 0;
      }
    });
    function loop(now) {
      requestAnimationFrame(loop);
      if (pausedByVisibility || document.hidden) {
        last = now;
        budget = 0;
        return;
      }
      const raw = (now - last) / 1000;
      last = now;
      const q = app.getQuality?.() || { targetFps: 60 };
      const minDt = 1 / Math.max(20, q.targetFps || 60);
      budget += raw;
      if (budget < minDt * 0.92) return;
      const dt = Math.min(0.05, budget);
      budget = 0;
      app.update(dt);
    }
    requestAnimationFrame(loop);
    saveSession(session);
  } catch (err) {
    console.error(err);
    if (loadMsg) loadMsg.textContent = err?.message || String(err);
    target = 100;
    if (loadBar) {
      loadBar.style.width = "100%";
      loadBar.style.background = "#c45";
    }
  }
}

boot();
