/**
 * Monthly silt store. JalNetra only publishes a new silt month when a calendar month completes,
 * so we keep every month in Postgres and only call JalNetra again when a month is missing
 * (or on a weekly sanity refresh).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool, dbConfigured } from "./db.js";

const PROJECT = "mithi";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPSTREAM = (process.env.JALNETRA_UPSTREAM || "https://jalnetra-software-production.up.railway.app").replace(/\/$/, "");
const TIMEOUT_MS = Number(process.env.JALNETRA_REFRESH_TIMEOUT_MS) || 280_000;

export const KINDS = { classification: "silt-classification", volume: "silt-volume" };
const pad = (n) => String(n).padStart(2, "0");

/** Latest complete calendar month as YYYY-MM. */
export function latestCompleteMonth(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

/** Normalise a JalNetra silt response into [{period, summary, kmlId}]. Pure — unit tested. */
export function monthsFromResponse(body) {
  const out = [];
  for (const m of Object.values(body?.months || {})) {
    const year = Number(m?.year ?? body?.year);
    const month = Number(m?.month_number);
    if (!Number.isInteger(year) || !(month >= 1 && month <= 12)) continue;
    out.push({
      period: `${year}-${pad(month)}`,
      kmlId: m.kml_id || m.silt_volume?.kml_id || null,
      summary: m,
    });
  }
  return out.sort((a, b) => a.period.localeCompare(b.period));
}

/** Extract { png: Buffer, bounds } from a stored KML (namespace-prefixed or not). Pure. */
export function overlayFromKml(text) {
  const png = String(text || "").match(/data:image\/png;base64,([A-Za-z0-9+/=\s]+)/);
  if (!png) return null;
  const num = (k) => {
    const m = String(text).match(new RegExp(`<(?:\\w+:)?${k}>\\s*([-\\d.eE+]+)\\s*</(?:\\w+:)?${k}>`, "i"));
    return m ? Number(m[1]) : null;
  };
  const bounds = { north: num("north"), south: num("south"), east: num("east"), west: num("west") };
  if (!Object.values(bounds).every(Number.isFinite)) return null;
  return { png: Buffer.from(png[1].replace(/\s+/g, ""), "base64"), bounds };
}

export async function listMonths(kind) {
  const r = await pool.query(
    `SELECT period, summary, (kml_text IS NOT NULL) AS has_kml, fetched_at
       FROM silt_months WHERE project_id=$1 AND kind=$2 ORDER BY period`,
    [PROJECT, kind],
  );
  return r.rows.map((x) => ({ period: x.period, summary: x.summary, hasKml: x.has_kml, fetchedAt: x.fetched_at }));
}

export async function getKml(kind, period) {
  const r = await pool.query(
    "SELECT kml_text FROM silt_months WHERE project_id=$1 AND kind=$2 AND period=$3",
    [PROJECT, kind, period],
  );
  return r.rows[0]?.kml_text || null;
}

async function upsert(kind, period, summary, kmlText) {
  await pool.query(
    `INSERT INTO silt_months (project_id, kind, period, summary, kml_text, fetched_at)
     VALUES ($1,$2,$3,$4,$5,NOW())
     ON CONFLICT (project_id, kind, period) DO UPDATE SET
       summary = EXCLUDED.summary,
       kml_text = COALESCE(EXCLUDED.kml_text, silt_months.kml_text),
       fetched_at = NOW()`,
    [PROJECT, kind, period, JSON.stringify(summary), kmlText],
  );
}

async function timed(url, init) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal, redirect: "follow" });
  } finally {
    clearTimeout(t);
  }
}

function riverKml() {
  for (const f of [
    path.join(__dirname, "../public/data/mithi/mithi_river.kml"),
    path.join(__dirname, "../dist/data/mithi/mithi_river.kml"),
  ]) if (fs.existsSync(f)) return fs.readFileSync(f, "utf8");
  throw new Error("mithi_river.kml not found on server");
}

const state = { running: false, lastRun: null, results: {} };
export const siltStatus = () => ({ ...state });

/** Pull one kind from JalNetra and store each month (downloads KML only when we don't have it). */
export async function refreshKind(kind, { force = false } = {}) {
  const endpoint = KINDS[kind];
  if (!endpoint) throw new Error(`unknown silt kind ${kind}`);
  const form = new FormData();
  form.append("kml", new Blob([riverKml()], { type: "application/vnd.google-earth.kml+xml" }), "mithi_river.kml");
  // Earth Engine "Restricted Mode" rejects concurrent jobs (HTTP 500 / 429) — back off and retry.
  let res;
  let text = "";
  for (let attempt = 1; attempt <= 5; attempt++) {
    res = await timed(`${UPSTREAM}/api/${endpoint}`, { method: "POST", body: form });
    text = await res.text();
    if (res.ok || !/Too Many Requests|concurrency|429/i.test(text + res.status) || attempt === 5) break;
    console.warn(`[silt] ${endpoint} busy, retry ${attempt}/4 in ${attempt * 45}s`);
    await new Promise((r) => setTimeout(r, attempt * 45_000));
  }
  if (!res.ok) throw new Error(`${endpoint} HTTP ${res.status}: ${text.slice(0, 120)}`);
  const months = monthsFromResponse(JSON.parse(text));
  const have = new Map((await listMonths(kind)).map((m) => [m.period, m]));
  const recent = latestCompleteMonth();
  let stored = 0;
  for (const m of months) {
    let kml = null;
    const needKml = force || !have.get(m.period)?.hasKml || m.period >= recent;
    if (m.kmlId && needKml) {
      try {
        const k = await timed(`${UPSTREAM}/api/silt/kml/${m.kmlId}`);
        if (k.ok) kml = await k.text();
      } catch (err) {
        console.warn(`[silt] ${kind} ${m.period} kml download failed:`, err.message);
      }
    }
    await upsert(kind, m.period, m.summary, kml);
    stored += 1;
  }
  return { kind, months: months.length, stored };
}

export async function refreshAllSilt(opts) {
  if (state.running) return { started: false, reason: "already_running" };
  state.running = true;
  (async () => {
    for (const kind of Object.keys(KINDS)) {
      try {
        state.results[kind] = { ok: true, at: new Date().toISOString(), ...(await refreshKind(kind, opts)) };
        console.info(`[silt] ${kind} stored`, state.results[kind]);
      } catch (err) {
        state.results[kind] = { ok: false, at: new Date().toISOString(), error: err.message };
        console.warn(`[silt] ${kind} failed:`, err.message);
      }
    }
    state.lastRun = new Date().toISOString();
    state.running = false;
  })().catch(() => { state.running = false; });
  return { started: true };
}

/** Boot: fetch if the latest complete month is missing; re-check every 12 h. */
export function startSiltSchedule() {
  if (process.env.JALNETRA_REFRESH === "0" || !dbConfigured || !pool) return;
  const check = async () => {
    try {
      const have = new Set((await listMonths("classification")).map((m) => m.period));
      const volHave = new Set((await listMonths("volume")).map((m) => m.period));
      const need = latestCompleteMonth();
      // JalNetra skips months without imagery, so only re-pull when the month is absent AND
      // we haven't tried in the last 12 h.
      const stale = !state.lastRun || Date.now() - Date.parse(state.lastRun) > 12 * 3_600_000;
      if ((!have.has(need) || !volHave.has(need) || have.size === 0) && stale) await refreshAllSilt();
    } catch (err) {
      console.warn("[silt] schedule check failed:", err.message);
    }
  };
  setTimeout(check, 45_000).unref?.();
  setInterval(check, 12 * 3_600_000).unref?.();
  console.info("[silt] monthly store scheduled");
}
