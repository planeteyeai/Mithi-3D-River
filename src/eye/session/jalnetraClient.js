/**
 * Posts one river KML to every JalNetra endpoint.
 * Dates follow the OpenAPI contract. The end date is never today.
 *   range  flood-water — the month the user selected
 *   month  salinity, water-quality, vegetation — one full calendar month
 *   year   lithology — 1 January through the selected end date
 *   none   lulc (bundled Mithi years 2021–2026; future years fetched on demand);
 *          silt-classification / silt-volume (monthly KMLs in the response)
 */

import { getRiverSession } from "./riverSession.js";
import {
  storeComponentHistory,
  getLatestComponentHistory,
} from "../../api/historyClient.js";
import { hydrateLocalSnapshotsIntoSession } from "./localJalnetraSnapshots.js";

/** Same-origin proxy (/jalnetra-api) — works on Vite + Vercel without CORS. */
export const API_BASE =
  (typeof import.meta !== "undefined" && import.meta.env?.VITE_JALNETRA_API_BASE) ||
  "/jalnetra-api";

/**
 * Components persisted to PostgreSQL history (live → store → DB fallback).
 * Geology / land-use / water-quality suite (+ related hydrology overlays).
 * Same calendar day + same kml_type never duplicates.
 */
const HISTORY_KML_TYPES = {
  // Geology
  lithology: "spectral",
  "bank-erosion": "bank_erosion",
  // Land use
  lulc: "lulc",
  "vegetation-type": "vegetation_type",
  "vegetation-health": "vegetation_health",
  "silt-classification": "silt_classification",
  "silt-volume": "silt_volume",
  silt: "silt",
  // Water quality
  salinity: "salinity",
  "water-quality": "water_quality",
  "water-depth": "water_depth",
  // Pollution suite (UI pollution_* layers)
  eutrophication: "eutrophication",
  nitrogen: "nitrogen",
  coliform: "coliform",
  foam: "foam",
  "streams-bod-cod": "streams_bod_cod",
  "main-bod-cod": "main_bod_cod",
  // JalNetra /api/drainage → Geology “Joining Streams”
  drainage: "joining_stream",
  "fishing-point": "fishing_point",
  "live-water": "live_water",
};

const HISTORY_COMPONENTS = new Set(Object.keys(HISTORY_KML_TYPES));

export function historyComponentIds() {
  return [...HISTORY_COMPONENTS];
}

/**
 * Stale-while-revalidate step 1:
 *   local jalnetra-history KMLs → Postgres latest → session already has body
 * so layers paint while JalNetra live refresh runs.
 */
export async function hydrateHistoryIntoSession(session) {
  if (!session?.results) return { filled: [] };
  session.resultCachedAt ||= {};
  const filled = [];

  // 1) Local snapshot KMLs (versioned files in /data/mithi/jalnetra-history)
  try {
    const local = await hydrateLocalSnapshotsIntoSession(session);
    filled.push(...(local.filled || []));
  } catch (err) {
    console.warn("[history] local snapshots skipped:", err.message);
  }

  // 2) Postgres wins over local when present (newer live stores). These are
  // read-only cache lookups, so resolve them together; only live JalNetra POSTs
  // below remain strictly sequential.
  await Promise.all([...HISTORY_COMPONENTS].filter((component) => component !== "lulc" && component !== "lithology").map(async (id) => {
    if (session.results[id] && !session.results[id]?.source?.includes?.("local")) {
      window.dispatchEvent(
        new CustomEvent("planeteye-endpoint", {
          detail: { id, ok: true, fromCache: true, hydrated: true, staleOk: true },
        }),
      );
      return;
    }
    try {
      const cached = await getLatestComponentHistory(id);
      if (!cached?.payload) {
        if (session.results[id]) {
          window.dispatchEvent(
            new CustomEvent("planeteye-endpoint", {
              detail: { id, ok: true, fromCache: true, hydrated: true, staleOk: true },
            }),
          );
        }
        return;
      }
      session.results[id] = cached.payload;
      session.resultCachedAt[id] = cached.fetchedAt || new Date().toISOString();
      delete session.errors?.[id];
      if (!filled.includes(id)) filled.push(id);
      window.dispatchEvent(
        new CustomEvent("planeteye-endpoint", {
          detail: {
            id,
            ok: true,
            fromCache: true,
            hydrated: true,
            dataDate: cached.dataDate,
            kmlType: cached.kmlType,
          },
        }),
      );
    } catch {
      /* history API down — keep local / session */
      if (session.results[id]) {
        window.dispatchEvent(
          new CustomEvent("planeteye-endpoint", {
            detail: { id, ok: true, fromCache: true, hydrated: true, staleOk: true },
          }),
        );
      }
    }
  }));
  if (filled.length) {
    console.info("[history] hydrated:", filled.join(", "));
  }

  return { filled };
}

async function persistLiveToHistory(componentId, body, session) {
  if (!HISTORY_COMPONENTS.has(componentId) || !body) return;
  try {
    const refs = collectKmlRefs(body).slice(0, 40);
    await storeComponentHistory(componentId, body, {
      // DB day key = local today so BOD/COD + all suite stay "live" for the full day.
      liveDay: todayYmd(),
      endDate: session?.end_date || null,
      kmlType: HISTORY_KML_TYPES[componentId] || "default",
      kmlRefs: refs.length
        ? refs.map((r) => ({
            path: r.path,
            id: r.id,
            date: r.date,
            year: r.year,
            month: r.month,
            name: r.name,
          }))
        : null,
      source: "jalnetra-live",
    });
  } catch (err) {
    console.warn(`[history] store ${componentId} skipped:`, err.message);
  }
}

/** When live JalNetra fails, use newest stored row for that component. */
async function loadHistoryFallback(componentId) {
  if (!HISTORY_COMPONENTS.has(componentId)) return null;
  try {
    const cached = await getLatestComponentHistory(componentId);
    if (!cached?.payload) return null;
    console.info(
      `[history] ${componentId} using DB fallback (${cached.dataDate} / ${cached.kmlType})`,
    );
    return cached.payload;
  } catch (err) {
    console.warn(`[history] fallback ${componentId} unavailable:`, err.message);
    return null;
  }
}

/** Silt endpoints — still tracked for cache freshness (run last in boot queue). */
const SILT_PRIORITY_IDS = ["silt-classification", "silt-volume"];

/**
 * Full JalNetra production catalog (Swagger):
 * https://jalnetra-software-production.up.railway.app/docs#/
 *
 * Boot hit order (one-by-one):
 *   1. flood-water (simulation catalog → flood-store DB) →
 *   2. pollution suite → bank-erosion → water quality → silt → remaining;
 *   LULC is local data and excluded from boot
 *
 * Not in this batch (dedicated boot paths):
 *   - main-bod-cod  → mainBodCodService.js (every page load)
 *   - /api/all      → optional mega-batch (too heavy for UI boot)
 */
const ENDPOINTS = [
  // Flood simulation first — catalog + scenes land in Postgres flood-store for instant replay.
  { id: "flood-water", path: "/api/flood-water" },
  // Pollution layers are a contiguous, strictly serialized batch. For each
  // layer we finish the API response, resolve any KML documents and persist
  // the complete result before starting the next pollutant request.
  { id: "coliform", path: "/api/coliform" },
  { id: "eutrophication", path: "/api/eutrophication" },
  { id: "nitrogen", path: "/api/nitrogen" },
  { id: "foam", path: "/api/foam" },
  // Other hydrology and environment layers follow the pollution batch.
  { id: "lithology", path: "/api/lithology" },
  { id: "bank-erosion", path: "/api/bank-erosion" },
  // Fishing points early so markers can upgrade from continuous corridor fill
  { id: "fishing-point", path: "/api/fishing-point" },
  // 3 Water quality suite (one by one)
  { id: "salinity", path: "/api/salinity" },
  { id: "water-quality", path: "/api/water-quality" },
  { id: "water-depth", path: "/api/water-depth" },
  // Retained for year-specific requests; runJalNetra skips this endpoint.
  { id: "lulc", path: "/api/lulc" },
  // 5 Silt last among the priority themes
  { id: "silt-classification", path: "/api/silt-classification" },
  { id: "silt-volume", path: "/api/silt-volume" },
  { id: "silt", path: "/api/silt" },
  // Remaining layers
  { id: "vegetation-type", path: "/api/vegetation-type" },
  { id: "vegetation-health", path: "/api/vegetation-health" },
  { id: "streams-bod-cod", path: "/api/streams-bod-cod" },
  { id: "drainage", path: "/api/drainage" },
  { id: "fabdem-dtm", path: "/api/fabdem-dtm" },
  { id: "fabdem-dtm-raw", path: "/api/fabdem-dtm-raw" },
];

/** Latest complete calendar month as YYYY-MM (current month excluded). */
export function latestCompleteMonthId(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** Sorted unique YYYY-MM keys found in a silt API body. */
export function extractSiltDateIds(body) {
  const refs = collectKmlRefs(body);
  const ids = new Set();
  for (const ref of refs) {
    const y = Number(ref.year);
    const m = Number(ref.month);
    if (Number.isFinite(y) && Number.isFinite(m) && m >= 1 && m <= 12) {
      ids.add(`${y}-${pad(m)}`);
      continue;
    }
    const raw = String(ref.date || ref.name || ref.path || "");
    const hit = raw.match(/(20\d{2})[-_/](\d{1,2})/);
    if (hit) ids.add(`${hit[1]}-${pad(Number(hit[2]))}`);
  }
  return [...ids].sort();
}

/**
 * Reuse cached silt when date list already covers the latest complete month
 * (same dates → skip API; only refetch when a newer month is missing).
 */
export function siltCacheIsFresh(endpointId) {
  const session = getRiverSession();
  const body = session?.results?.[endpointId];
  if (!body) return false;
  const stored = session.siltDateFingerprints?.[endpointId];
  const dates = stored ? String(stored).split("|").filter(Boolean) : extractSiltDateIds(body);
  if (!dates.length) return false;
  const latest = dates[dates.length - 1];
  const need = latestCompleteMonthId();
  return latest >= need;
}

export function rememberSiltDates(endpointId, body) {
  const session = getRiverSession();
  if (!session.siltDateFingerprints) session.siltDateFingerprints = {};
  const dates = extractSiltDateIds(body);
  if (dates.length) session.siltDateFingerprints[endpointId] = dates.join("|");
  return dates;
}

const TIMEOUT_MS = 300000;

function pad(n) {
  return String(n).padStart(2, "0");
}

function todayYmd(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function yesterdayYmd() {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return todayYmd(d);
}

function clampEnd(ymd) {
  const end = String(ymd || "").slice(0, 10);
  const today = todayYmd();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(end) || end >= today) return yesterdayYmd();
  return end;
}

/** Full calendar month. The current month is not complete, so the previous month is used. */
function monthWindow(endDate) {
  const end = clampEnd(endDate);
  const [yStr, mStr] = end.split("-");
  let year = Number(yStr);
  let month = Number(mStr);
  const now = new Date();
  if (year === now.getFullYear() && month === now.getMonth() + 1) {
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
  }
  const last = new Date(year, month, 0).getDate();
  return { start_date: `${year}-${pad(month)}-01`, end_date: `${year}-${pad(month)}-${pad(last)}` };
}

/** 1 January through the selected end date. Never includes today. */
function yearWindow(endDate) {
  const end = clampEnd(endDate);
  return { start_date: `${end.slice(0, 4)}-01-01`, end_date: end };
}

function dateWindow(spec, session) {
  if (spec.when === "month") return monthWindow(session.end_date);
  if (spec.when === "year") return yearWindow(session.end_date);
  if (spec.when === "range") {
    return { start_date: session.start_date, end_date: clampEnd(session.end_date) };
  }
  return null;
}

function clipFlood(body, start, end) {
  if (!body || !Array.isArray(body.datewise)) return body;
  const today = todayYmd();
  const datewise = body.datewise.filter((scene) => {
    const d = String(scene.date || scene.post_date || scene.end_date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return true;
    return d >= start && d <= end && d < today;
  });
  return { ...body, datewise };
}

function shiftMonth(window, delta) {
  const [y, m] = window.start_date.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  const last = new Date(year, month, 0).getDate();
  return { start_date: `${year}-${pad(month)}-01`, end_date: `${year}-${pad(month)}-${pad(last)}` };
}

/** Drop lines and points so the upload is a single polygon. JalNetra 404s GeometryCollection. */
export function polygonOnlyKml(text) {
  let src = String(text || "");
  if (!/<(?:\w+:)?(?:LineString|Point|MultiGeometry)\b/i.test(src)) return src;
  src = src.replace(/<Placemark\b[^>]*>[\s\S]*?<(?:\w+:)?LineString\b[\s\S]*?<\/(?:\w+:)?LineString>[\s\S]*?<\/Placemark>/gi, "");
  src = src.replace(/<Placemark\b[^>]*>[\s\S]*?<(?:\w+:)?Point\b[\s\S]*?<\/(?:\w+:)?Point>[\s\S]*?<\/Placemark>/gi, "");
  src = src.replace(/<(?:\w+:)?MultiGeometry\b[^>]*>/gi, "");
  src = src.replace(/<\/(?:\w+:)?MultiGeometry>/gi, "");
  return src;
}

/** @deprecated box AOI removed — silt uses the real river polygon like every other layer. */
export function siltAoiKml(text) {
  return polygonOnlyKml(text);
}

function uploadKmlFor(spec, session) {
  const raw = session.kmlText || "";
  // main-bod-cod needs LineString stream KML — never strip to polygon-only.
  if (spec.id === "main-bod-cod") {
    return session.mainStreamKmlText || raw;
  }
  // Always post the real river polygon KML (mithi_river.kml) — never a bbox substitute.
  return polygonOnlyKml(raw);
}

async function postEndpoint(spec, session) {
  const form = new FormData();
  const kmlText = uploadKmlFor(spec, session);
  const blob = new Blob([kmlText], { type: "application/vnd.google-earth.kml+xml" });
  form.append("kml", blob, session.filename || "mithi_river.kml");
  if (spec.id === "water-depth") {
    form.append("depth_min_m", "1.5");
    form.append("depth_max_m", "8.0");
  }
  // KML-only contract: do not attach start_date / end_date unless the OpenAPI
  // schema requires them (currently none of the boot-batch endpoints do).
  const dates = spec.when ? dateWindow(spec, session) : null;
  if (dates && spec.requireDates === true) {
    form.append("start_date", dates.start_date);
    form.append("end_date", dates.end_date);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const attempt = Number(spec.attempt || 0);
  try {
    const res = await fetch(`${API_BASE.replace(/\/$/, "")}${spec.path}`, {
      method: "POST",
      body: form,
      signal: ctrl.signal,
      headers: { "ngrok-skip-browser-warning": "true" },
    });
    const text = await res.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { detail: text };
    }
    if (!res.ok) {
      const detail =
        (typeof body?.detail === "string" && body.detail) ||
        (Array.isArray(body?.detail) && body.detail.map((d) => d.msg || d).join("; ")) ||
        (typeof text === "string" && text.trim()) ||
        `HTTP ${res.status}`;
      // Silt upstream often 502s — retry a few times with backoff.
      const isSilt = SILT_PRIORITY_IDS.includes(spec.id) || spec.id === "silt";
      const maxAttempts = isSilt ? 3 : 1;
      if (res.status >= 500 && attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        return postEndpoint({ ...spec, attempt: attempt + 1 }, session);
      }
      throw new Error(detail);
    }
    if (spec.id === "flood-water") body = clipFlood(body, session.start_date, session.end_date);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

/** KML downloads for silt-* share the /api/silt/kml/{id} route. */
function downloadEndpointId(endpoint) {
  const id = String(endpoint || "");
  if (id === "silt-classification" || id === "silt-volume" || id === "silt") return "silt";
  return id;
}

export function kmlDownloadUrl(endpoint, idOrUrl) {
  if (!idOrUrl) return null;
  const s = String(idOrUrl);
  if (/^https?:\/\//i.test(s)) return s.replace(/^http:\/\//i, "https://");
  // Project-local static files (jalnetra-history snapshots, /data/mithi/…)
  if (s.startsWith("/data/")) return s;
  if (s.startsWith("/")) return `${API_BASE.replace(/\/$/, "")}${s}`;
  const ep = downloadEndpointId(endpoint);
  return `${API_BASE.replace(/\/$/, "")}/api/${ep}/kml/${s}`;
}

export function tifDownloadUrl(endpoint, idOrUrl) {
  if (!idOrUrl) return null;
  const s = String(idOrUrl);
  if (/^https?:\/\//i.test(s)) return s.replace(/^http:\/\//i, "https://");
  if (s.startsWith("/data/")) return s;
  if (s.startsWith("/")) return `${API_BASE.replace(/\/$/, "")}${s}`;
  return `${API_BASE.replace(/\/$/, "")}/api/${endpoint}/tif/${s}`;
}

export async function downloadText(url) {
  const res = await fetch(url, { headers: { "ngrok-skip-browser-warning": "true" } });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  return res.text();
}

function ymFromPath(path) {
  const hit = String(path || "").match(/(20\d{2})[-_/](\d{1,2})/);
  if (!hit) return { year: null, month: null };
  return { year: Number(hit[1]), month: Number(hit[2]) };
}

export function collectKmlRefs(node, acc = [], path = "") {
  if (!node || typeof node !== "object") return acc;
  const inlineKml =
    typeof node.kml === "string" && /<(?:\w+:)?kml[\s>]/i.test(node.kml)
      ? node.kml
      : typeof node.kml_text === "string" && /<(?:\w+:)?kml[\s>]/i.test(node.kml_text)
        ? node.kml_text
        : null;
  if (
    node.kml_download_url ||
    node.kml_id ||
    node.kml_url ||
    node.tif_download_url ||
    node.tif_id ||
    node.download_url ||
    inlineKml
  ) {
    const fromPath = ymFromPath(path);
    acc.push({
      path,
      url: node.kml_download_url || node.kml_url || node.tif_download_url || node.download_url || null,
      id: node.kml_id || node.tif_id || null,
      inlineKml,
      date: node.date || node.post_date || node.end_date || node.label || null,
      year: node.year ?? fromPath.year,
      month: node.month ?? fromPath.month,
      name: node.name || node.layer || node.title || path,
      categories: node.categories || node.legend || node.classes || null,
    });
  }
  if (Array.isArray(node)) {
    node.forEach((child, i) => collectKmlRefs(child, acc, `${path}[${i}]`));
  } else {
    for (const [key, child] of Object.entries(node)) {
      if (key === "_pollutionDocuments") continue;
      if (!child || typeof child !== "object") continue;
      if (key === "categories" || key === "legend" || key === "classes") continue;
      collectKmlRefs(child, acc, path ? `${path}.${key}` : key);
    }
  }
  return acc;
}

const POLLUTION_ENDPOINTS = new Set([
  "coliform",
  "eutrophication",
  "nitrogen",
  "foam",
  "water-quality",
]);

/** Resolve and retain the actual KML payload before the next pollution POST. */
async function resolvePollutionDocuments(componentId, body) {
  if (!POLLUTION_ENDPOINTS.has(componentId) || !body || typeof body !== "object") return;
  if (Array.isArray(body._pollutionDocuments)) return false;
  const refs = collectKmlRefs(body).slice(0, 40);
  const documents = [];
  for (let index = 0; index < refs.length; index++) {
    const ref = refs[index];
    const item = {
      path: ref.path,
      id: ref.id,
      url: ref.url,
      date: ref.date,
      year: ref.year,
      month: ref.month,
      name: ref.name,
      status: "unavailable",
      error: "No KML link in API response",
    };
    if (ref.inlineKml) {
      item.kmlText = ref.inlineKml;
      item.status = "loaded";
      delete item.error;
    } else if (ref.id || ref.url) {
      try {
        const href = kmlDownloadUrl(componentId, ref.url || ref.id);
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), 12_000);
        try {
          const response = await fetch(href, { signal: timeout.signal, headers: { "ngrok-skip-browser-warning": "true" } });
          if (!response.ok) throw new Error(`Download failed (HTTP ${response.status})`);
          item.kmlText = await response.text();
        } finally {
          clearTimeout(timer);
        }
        item.status = "loaded";
        delete item.error;
      } catch (err) {
        item.error = err?.message || String(err);
        console.warn(`[pollution:${componentId}] KML unavailable`, item.error);
      }
    }
    documents.push(item);
  }
  body._pollutionDocuments = documents;
  if (refs.length < collectKmlRefs(body).length) body._pollutionDocumentsTruncated = true;
  if (documents.length) {
    const loaded = documents.filter((doc) => doc.status === "loaded").length;
    console.info(`[pollution:${componentId}] resolved ${loaded}/${documents.length} KML documents`);
  }
  return true;
}

async function mapLimit(items, limit, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) {
      const item = queue.shift();
      await fn(item);
    }
  });
  await Promise.all(workers);
}

export function waitForEndpoint(id, timeoutMs = 90000) {
  const session = getRiverSession();
  if (session.results[id] || session.errors[id] || session.pending[id] === false) {
    return Promise.resolve(session.results[id] || null);
  }
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (session.results[id] || session.errors[id] || session.pending[id] === false) {
        clearInterval(timer);
        clearTimeout(stop);
        resolve(session.results[id] || null);
      }
    }, 400);
    const stop = setTimeout(() => {
      clearInterval(timer);
      resolve(session.results[id] || null);
    }, timeoutMs);
  });
}

let running = null;
let queueHasRun = false;
let notifyQueueStarted;
const queueStarted = new Promise((resolve) => {
  notifyQueueStarted = resolve;
});

async function runOneEndpoint(spec, session, onProgress) {
  const hadCache = !!session.results[spec.id];
  // Any live success that replaces hydrated/local cache must rebuild overlays.
  const refreshing = hadCache;
  onProgress?.({ id: spec.id, state: "running", refreshing });
  window.dispatchEvent(
    new CustomEvent("planeteye-endpoint", {
      detail: { id: spec.id, ok: null, state: "running", refreshing },
    }),
  );
  try {
    const body = await postEndpoint(spec, session);
    // Keep the API-result queue moving. Resolve downloadable KMLs lazily when that layer is opened.
    if (!POLLUTION_ENDPOINTS.has(spec.id)) await resolvePollutionDocuments(spec.id, body);
    // Live wins: swap over DB/session stale body.
    if (body && typeof body === "object") body._liveOnce = true;
    session.results[spec.id] = body;
    session.resultCachedAt ||= {};
    session.resultCachedAt[spec.id] = new Date().toISOString();
    delete session.errors[spec.id];
    if (SILT_PRIORITY_IDS.includes(spec.id)) rememberSiltDates(spec.id, body);
    if (spec.id === "fishing-point") {
      const ref = collectKmlRefs(body)[0];
      const href = kmlDownloadUrl("fishing-point", ref?.url || ref?.id);
      if (href) {
        try {
          session.fishingKmlText = await downloadText(href);
        } catch (err) {
          console.warn("[fishing-point] KML download", err.message);
        }
      }
    }
    if (spec.id === "streams-bod-cod") {
      const ref = collectKmlRefs(body)[0];
      const href = kmlDownloadUrl("streams-bod-cod", ref?.url || ref?.id || body?.kml_id);
      if (href) {
        try {
          session.streamsBodCodKmlText = await downloadText(href);
        } catch (err) {
          console.warn("[streams-bod-cod] KML download", err.message);
        }
      }
    }
    await persistLiveToHistory(spec.id, body, session);
    if (spec.id === "flood-water" && body?.datewise?.length) {
      void import("../services/jalnetraFloodService.js")
        .then((m) => m.ingestLiveFloodCatalog(body))
        .catch((err) => console.warn("[flood-store] ingest", err?.message || err));
    }
    onProgress?.({ id: spec.id, state: "ok", liveReplace: true });
    window.dispatchEvent(
      new CustomEvent("planeteye-endpoint", {
        detail: { id: spec.id, ok: true, live: true, liveReplace: true },
      }),
    );
  } catch (err) {
    // Keep showing recent DB/session data — productive fallback while live failed.
    if (hadCache) {
      onProgress?.({ id: spec.id, state: "ok", fromCache: true, refreshing });
      window.dispatchEvent(
        new CustomEvent("planeteye-endpoint", {
          detail: { id: spec.id, ok: true, fromCache: true, staleSession: true },
        }),
      );
      return;
    }
    const cached = await loadHistoryFallback(spec.id);
    if (cached) {
      session.results[spec.id] = cached;
      delete session.errors[spec.id];
      onProgress?.({ id: spec.id, state: "ok", fromCache: true });
      window.dispatchEvent(
        new CustomEvent("planeteye-endpoint", {
          detail: { id: spec.id, ok: true, fromCache: true },
        }),
      );
      return;
    }
    // Silt: prefer local Postgres silt-store when JalNetra EE rate-limits (HTTP 500).
    if (SILT_PRIORITY_IDS.includes(spec.id)) {
      try {
        const kind = spec.id === "silt-volume" ? "volume" : "classification";
        const store = await fetch(`/api/silt-store/${kind}/months`).then((r) => (r.ok ? r.json() : null));
        if (store?.ok && Array.isArray(store.items) && store.items.length) {
          const body = {
            ok: true,
            source: "silt-store",
            months: Object.fromEntries(
              store.items.map((m) => [m.period, { ...(m.summary || {}), period: m.period }]),
            ),
            _fromSiltStore: true,
          };
          session.results[spec.id] = body;
          delete session.errors[spec.id];
          rememberSiltDates(spec.id, body);
          onProgress?.({ id: spec.id, state: "ok", fromCache: true });
          window.dispatchEvent(
            new CustomEvent("planeteye-endpoint", {
              detail: { id: spec.id, ok: true, fromCache: true, siltStore: true },
            }),
          );
          return;
        }
      } catch {
        /* fall through to error */
      }
    }
    const message = err?.name === "AbortError" ? "Timed out" : err?.message || String(err);
    session.errors[spec.id] = message;
    onProgress?.({ id: spec.id, state: "error", message });
    window.dispatchEvent(new CustomEvent("planeteye-endpoint", { detail: { id: spec.id, ok: false, message } }));
  } finally {
    session.pending[spec.id] = false;
  }
}

/**
 * True when Postgres already has a jalnetra-live row for local today.
 * Ignores local-demo / old end-date rows so the suite can refresh into today.
 */
/** Calendar YYYY-MM-DD from API date string / Date (avoids UTC day-shift). */
function asLocalYmd(value) {
  if (value == null || value === "") return "";
  if (typeof value === "string") {
    const s = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    try {
      const d = new Date(s);
      if (!Number.isNaN(d.getTime())) return todayYmd(d);
    } catch {
      /* ignore */
    }
  }
  try {
    const d = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(d.getTime())) return todayYmd(d);
  } catch {
    /* ignore */
  }
  return "";
}

async function hasSameDayHistory(componentId) {
  if (!HISTORY_COMPONENTS.has(componentId)) return false;
  try {
    const cached = await getLatestComponentHistory(componentId);
    if (!cached?.payload) return false;
    const source = String(cached.source || "");
    if (!/jalnetra/i.test(source)) return false;
    return asLocalYmd(cached.dataDate) === todayYmd();
  } catch {
    return false;
  }
}

const RECENT_CACHE_MS = 24 * 60 * 60 * 1000;
function isRecentTimestamp(value) {
  const time = Date.parse(String(value || ""));
  if (!Number.isFinite(time)) return false;
  const age = Date.now() - time;
  // Allow a few hours of clock skew so a row stored "just ahead" is still today's cache.
  return age < RECENT_CACHE_MS && age > -6 * 60 * 60 * 1000;
}

async function getRecentHistory(componentId) {
  if (!HISTORY_COMPONENTS.has(componentId)) return null;
  try {
    const cached = await getLatestComponentHistory(componentId);
    if (!cached?.payload) return null;
    if (isRecentTimestamp(cached.fetchedAt)) return cached;
    if (asLocalYmd(cached.dataDate) === todayYmd()) return cached;
    return null;
  } catch {
    return null;
  }
}

async function hydrateCachedStreamsBodCodKml(session) {
  if (session?.streamsBodCodKmlText) return session.streamsBodCodKmlText;
  const body = session?.results?.["streams-bod-cod"] || session?.results?.streams_bod_cod;
  const ref = collectKmlRefs(body)[0];
  if (!ref) return null;
  try {
    const href = kmlDownloadUrl("streams-bod-cod", ref.url || ref.id || body?.kml_id);
    const text = ref.inlineKml || (href ? await downloadText(href) : null);
    if (text && /<(?:\w+:)?Placemark\b/i.test(text)) {
      session.streamsBodCodKmlText = text;
      return text;
    }
  } catch (err) {
    console.warn("[streams-bod-cod] cached KML unavailable", err?.message || err);
  }
  return null;
}

async function markSameDayCached(spec, session, onProgress) {
  // Ensure session has the today's live payload (not only a progress ping).
  if (!session.results?.[spec.id]) {
    try {
      const cached = await getLatestComponentHistory(spec.id);
      if (cached?.payload) session.results[spec.id] = cached.payload;
    } catch {
      /* keep going — UI may already be hydrated */
    }
  }
  // Reuse today's backend-generated per-pixel stream KML as well as its JSON
  // summary. Without this, the UI silently keeps the bundled October snapshot.
  if (spec.id === "streams-bod-cod") await hydrateCachedStreamsBodCodKml(session);
  // Do not download dozens of pollutant KMLs during startup. They resolve when the user opens the layer.
  onProgress?.({ id: spec.id, state: "ok", fromCache: true, sameDay: true });
  window.dispatchEvent(
    new CustomEvent("planeteye-endpoint", {
      detail: { id: spec.id, ok: true, fromCache: true, sameDay: true, hydrated: true },
    }),
  );
  session.pending[spec.id] = false;
}

/**
 * Same-day cache: first load of the day POSTs JalNetra + stores in Postgres.
 * Later loads on the same date reuse DB — no repeat live fetch.
 */
export function runJalNetra(onProgress) {
  if (running) return running;
  queueHasRun = true;
  notifyQueueStarted?.();
  const session = getRiverSession();
  if (!session.siltDateFingerprints) session.siltDateFingerprints = {};
  // Rebuild fingerprints from saved bodies so restart reuses dates without refetch.
  for (const id of SILT_PRIORITY_IDS) {
    if (session.results?.[id] && !session.siltDateFingerprints[id]) {
      rememberSiltDates(id, session.results[id]);
    }
  }

  running = (async () => {
    const todo = [];
    for (const spec of ENDPOINTS) {
      // Mithi's supplied 2021–2026 LULC rasters are bundled with the project.
      // Keep this endpoint registered for a future-year, user-triggered request only.
      if (spec.id === "lulc" || spec.id === "lithology") {
        // Lithology is the bundled Mithi Lithology.kmz — never POST /api/lithology.
        session.pending[spec.id] = false;
        continue;
      }
      if (session.results?.[spec.id] && isRecentTimestamp(session.resultCachedAt?.[spec.id])) {
        await markSameDayCached(spec, session, onProgress);
        continue;
      }
      // Already fetched+stored today → skip live JalNetra.
      const recentHistory = await getRecentHistory(spec.id);
      if (recentHistory) {
        session.results[spec.id] = recentHistory.payload;
        session.resultCachedAt[spec.id] = recentHistory.fetchedAt;
        await markSameDayCached(spec, session, onProgress);
        continue;
      }
      // Silt: skip while month coverage is still fresh.
      if (SILT_PRIORITY_IDS.includes(spec.id) && siltCacheIsFresh(spec.id)) {
        await markSameDayCached(spec, session, onProgress);
        continue;
      }
      // Non-history endpoints: keep existing session body (no day store).
      if (!HISTORY_COMPONENTS.has(spec.id) && session.results?.[spec.id]) {
        await markSameDayCached(spec, session, onProgress);
        continue;
      }
      todo.push(spec);
      session.pending[spec.id] = true;
    }
    if (!todo.length) {
      console.info("[jalnetra] all endpoints already stored for today — skipping live POSTs");
      return;
    }
    console.info(
      `[jalnetra] live POST ${todo.length}/${ENDPOINTS.length - 1} (others reused from same-day DB)`,
      todo.map((s) => s.id).join(", "),
    );
    // Strict serial queue — one JalNetra POST finishes before the next starts.
    await mapLimit(todo, 1, (spec) => runOneEndpoint(spec, session, onProgress));
  })().finally(() => {
    running = null;
  });
  return running;
}

/** True while either silt endpoint is in flight for the active river. */
export function siltEndpointsPending() {
  const session = getRiverSession();
  return {
    classification: !!(session?.pending?.["silt-classification"] && !session?.results?.["silt-classification"]),
    volume: !!(session?.pending?.["silt-volume"] && !session?.results?.["silt-volume"]),
  };
}

export function jalnetraEndpointIds() {
  return ENDPOINTS.filter((e) => e.id !== "lulc").map((e) => e.id);
}

/** Wait until the startup JalNetra queue has finished before an updated-year request. */
export async function waitForJalNetraQueue() {
  if (!queueHasRun) await queueStarted;
  if (running) await running;
}

/** Reuse a stored LULC catalog when it contains the requested newer year. */
export async function loadLulcYearBody(year) {
  const targetYear = Number(year);
  if (!Number.isInteger(targetYear) || targetYear < 2027) return null;
  await waitForJalNetraQueue();
  const session = getRiverSession();
  try {
    const cached = await getLatestComponentHistory("lulc");
    const refs = collectKmlRefs(cached?.payload);
    const hasTargetYear = refs.some((ref) => {
      const raw = Number(
        ref?.year ||
          String(ref?.date || ref?.name || ref?.path || "").match(/20\d{2}/)?.[0],
      );
      return Number.isInteger(raw) && raw === targetYear;
    });
    if (cached?.payload && hasTargetYear) {
      session.results.lulc = cached.payload;
      return cached.payload;
    }
  } catch {
    // The history store is optional; request a new year from JalNetra below.
  }
  return fetchEndpointNow("lulc", { forceLive: true });
}

/**
 * On-demand POST for one endpoint (e.g. silt layers opened before the batch finishes).
 * Uses the uploaded river KML from the active session.
 * @param {string} id
 * @param {{ forceLive?: boolean }} [opts] forceLive skips same-day DB reuse when KML URLs expired
 */
export async function fetchEndpointNow(id, opts = {}) {
  if (id === "lithology") {
    return {
      source: "local-kmz",
      name: "Mithi Lithology.kmz",
      kml_download_url: "/data/mithi/lithology/doc.kml",
      kml_url: "/data/mithi/lithology/doc.kml",
    };
  }
  const session = getRiverSession();
  if (!session?.kmlText) throw new Error("Upload a river KML before requesting JalNetra layers");
  const spec = ENDPOINTS.find((e) => e.id === id);
  if (!spec) throw new Error(`Unknown JalNetra endpoint: ${id}`);
  const forceLive = !!opts.forceLive;
  // If the live-once boot queue is already fetching this id, wait for it.
  if (session.pending?.[id]) {
    return waitForEndpoint(id, TIMEOUT_MS);
  }
  // Same calendar day already in Postgres → reuse (no second live POST), unless forceLive.
  if (!forceLive && (await hasSameDayHistory(id))) {
    if (session.results?.[id]) {
      if (id === "streams-bod-cod") await hydrateCachedStreamsBodCodKml(session);
      return session.results[id];
    }
    const cached = await getLatestComponentHistory(id);
    if (cached?.payload) {
      session.results[id] = cached.payload;
      if (id === "streams-bod-cod") await hydrateCachedStreamsBodCodKml(session);
      window.dispatchEvent(
        new CustomEvent("planeteye-endpoint", {
          detail: { id, ok: true, fromCache: true, sameDay: true },
        }),
      );
      return cached.payload;
    }
  }
  // Live result already landed this session → reuse (unless caller needs a fresh KML).
  if (!forceLive && session.results?.[id] && session.results[id]?._liveOnce) {
    return session.results[id];
  }
  session.pending[id] = true;
  try {
    const body = await postEndpoint(spec, session);
    await resolvePollutionDocuments(id, body);
    if (body && typeof body === "object") body._liveOnce = true;
    session.results[id] = body;
    session.resultCachedAt ||= {};
    session.resultCachedAt[id] = new Date().toISOString();
    delete session.errors[id];
    if (SILT_PRIORITY_IDS.includes(id)) rememberSiltDates(id, body);
    if (id === "streams-bod-cod") {
      const ref = collectKmlRefs(body)[0];
      const href = kmlDownloadUrl("streams-bod-cod", ref?.url || ref?.id || body?.kml_id);
      if (href) {
        try {
          session.streamsBodCodKmlText = await downloadText(href);
        } catch (err) {
          console.warn("[streams-bod-cod] KML download", err.message);
        }
      }
    }
    await persistLiveToHistory(id, body, session);
    window.dispatchEvent(
      new CustomEvent("planeteye-endpoint", { detail: { id, ok: true, live: true, liveReplace: true } }),
    );
    return body;
  } catch (err) {
    const cached = await loadHistoryFallback(id);
    if (cached) {
      session.results[id] = cached;
      delete session.errors[id];
      window.dispatchEvent(
        new CustomEvent("planeteye-endpoint", { detail: { id, ok: true, fromCache: true } }),
      );
      return cached;
    }
    const message = err?.name === "AbortError" ? "Timed out" : err?.message || String(err);
    session.errors[id] = message;
    window.dispatchEvent(new CustomEvent("planeteye-endpoint", { detail: { id, ok: false, message } }));
    throw err;
  } finally {
    session.pending[id] = false;
  }
}
