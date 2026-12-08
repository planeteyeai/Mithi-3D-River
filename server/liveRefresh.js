/**
 * Server-side live refresh: posts the Mithi river KML to JalNetra and stores the
 * result in Postgres (component_history) so the twin loads stored data instantly,
 * even when no browser is open. The downloaded KML is embedded as `kml_text`
 * because JalNetra kml_ids expire.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { storeSnapshot, localTodayYmd } from "./historyStore.js";
import { dbConfigured, pool } from "./db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPSTREAM = (
  process.env.JALNETRA_UPSTREAM || "https://jalnetra-software-production.up.railway.app"
).replace(/\/$/, "");

export const LIVE_COMPONENTS = ["salinity", "water-quality", "eutrophication", "nitrogen", "coliform", "foam"];
const TIMEOUT_MS = Number(process.env.JALNETRA_REFRESH_TIMEOUT_MS) || 280_000;

const KML_CANDIDATES = [
  path.join(__dirname, "../public/data/mithi/mithi_river.kml"),
  path.join(__dirname, "../dist/data/mithi/mithi_river.kml"),
  path.join(__dirname, "../mithi_river.kml"),
];

function loadRiverKml() {
  for (const f of KML_CANDIDATES) if (fs.existsSync(f)) return fs.readFileSync(f, "utf8");
  throw new Error("mithi_river.kml not found on server");
}

/** JalNetra 404s GeometryCollection — upload the polygon only (same as the client). */
function polygonOnly(text) {
  let s = String(text || "");
  if (!/<(?:\w+:)?(?:LineString|Point|MultiGeometry)\b/i.test(s)) return s;
  s = s.replace(/<Placemark\b[^>]*>[\s\S]*?<(?:\w+:)?LineString\b[\s\S]*?<\/(?:\w+:)?LineString>[\s\S]*?<\/Placemark>/gi, "");
  s = s.replace(/<Placemark\b[^>]*>[\s\S]*?<(?:\w+:)?Point\b[\s\S]*?<\/(?:\w+:)?Point>[\s\S]*?<\/Placemark>/gi, "");
  return s.replace(/<\/?(?:\w+:)?MultiGeometry\b[^>]*>/gi, "");
}

async function fetchTimed(url, init) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

export async function refreshComponent(id, kmlText = polygonOnly(loadRiverKml())) {
  const form = new FormData();
  form.append("kml", new Blob([kmlText], { type: "application/vnd.google-earth.kml+xml" }), "mithi_river.kml");
  const res = await fetchTimed(`${UPSTREAM}/api/${id}`, { method: "POST", body: form });
  const text = await res.text();
  if (!res.ok) throw new Error(`${id} HTTP ${res.status}: ${text.slice(0, 160)}`);
  const body = JSON.parse(text);

  // Persist the KML(s) themselves so stored rows survive JalNetra's kml_id expiry.
  const docRefs = [];
  if (body.kml_id) {
    try {
      const kres = await fetchTimed(`${UPSTREAM}/api/${id}/kml/${body.kml_id}`);
      if (kres.ok) body.kml_text = await kres.text();
    } catch (err) {
      console.warn(`[live-refresh] ${id} kml download failed:`, err.message);
    }
    docRefs.push({ id: body.kml_id, name: body.title || id });
  }
  if (id === "water-quality") {
    const docs = [];
    for (const key of ["tss", "ndci", "ndwi", "wst"]) {
      const sub = body[key];
      if (!sub || (!sub.kml_id && !sub.kml_download_url)) continue;
      const doc = {
        path: key,
        id: sub.kml_id || null,
        url: sub.kml_download_url || null,
        name: sub.title || key,
        status: "unavailable",
      };
      try {
        const href = sub.kml_id
          ? `${UPSTREAM}/api/${id}/kml/${sub.kml_id}`
          : String(sub.kml_download_url).replace(/^http:\/\//i, "https://");
        const kres = await fetchTimed(href);
        if (kres.ok) {
          doc.kmlText = await kres.text();
          doc.status = "loaded";
        }
      } catch (err) {
        doc.error = err.message;
        console.warn(`[live-refresh] ${id}:${key} kml download failed:`, err.message);
      }
      docs.push(doc);
      docRefs.push({ path: key, id: sub.kml_id || null, name: sub.title || key });
    }
    if (docs.length) body._pollutionDocuments = docs;
  }
  const out = await storeSnapshot(id, body, {
    liveDay: localTodayYmd(),
    source: "jalnetra-live",
    kmlRefs: docRefs.length ? docRefs : null,
  });
  return { id, inserted: out.inserted, dataDate: out.dataDate, kmlBytes: body.kml_text?.length || 0 };
}

const state = { running: false, lastRun: null, results: {} };
export const refreshStatus = () => ({ ...state, components: LIVE_COMPONENTS });

/** Sequential on purpose — JalNetra jobs are heavy; one failure never blocks the rest. */
export async function refreshAll(ids = LIVE_COMPONENTS) {
  if (state.running) return { started: false, reason: "already_running" };
  state.running = true;
  (async () => {
    const kml = polygonOnly(loadRiverKml());
    for (const id of ids) {
      try {
        state.results[id] = { ok: true, at: new Date().toISOString(), ...(await refreshComponent(id, kml)) };
        console.info(`[live-refresh] ${id} stored`);
      } catch (err) {
        state.results[id] = { ok: false, at: new Date().toISOString(), error: err.message };
        console.warn(`[live-refresh] ${id} failed:`, err.message);
      }
    }
    state.lastRun = new Date().toISOString();
    state.running = false;
  })().catch((e) => {
    state.running = false;
    console.warn("[live-refresh] crashed", e.message);
  });
  return { started: true, components: ids };
}

/** Run once shortly after boot, then every JALNETRA_REFRESH_HOURS (default 6). */
export function startLiveRefreshSchedule() {
  if (process.env.JALNETRA_REFRESH === "0" || !dbConfigured || !pool) return;
  const hours = Number(process.env.JALNETRA_REFRESH_HOURS) || 6;
  setTimeout(() => refreshAll(), 20_000).unref?.();
  setInterval(() => refreshAll(), hours * 3_600_000).unref?.();
  console.info(`[live-refresh] scheduled every ${hours}h for ${LIVE_COMPONENTS.join(", ")}`);
}
