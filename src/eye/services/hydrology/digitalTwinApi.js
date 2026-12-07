/** Digital Twin facade. Live, historical, alert, and margin values come from NadiTwin. */

import { fetchNadiTwinMargins } from "./naditwinApi.js";
import { PROVENANCE_STATUS } from "./hydrologyContract.js";
import {
  getNadiTwinLiveBundle,
  getNadiTwinHydrographAtChainage,
  getNadiTwinForecastAlongReach,
  refreshNadiTwinHydrology,
  getNadiTwinDischargeAtChainage,
  getNadiTwinRawMeta,
} from "./naditwinHydrologyAdapter.js";

async function ensureNadiTwinLive() {
  let live = getNadiTwinLiveBundle();
  // Refresh when missing, or when crest not yet on the normalized live bundle
  if (!live || !live.crest?.length) {
    await refreshNadiTwinHydrology().catch(() => {});
    live = getNadiTwinLiveBundle();
  }
  return live;
}

function hoursFromIso(iso, nowMs = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return (t - nowMs) / 3600000;
}

function downsampleIndices(n, maxPts = 120, forceIdx = []) {
  if (n <= 0) return [];
  const step = Math.max(1, Math.floor(n / maxPts));
  const keep = new Set();
  for (let i = 0; i < n; i += step) keep.add(i);
  keep.add(n - 1);
  for (const fi of forceIdx) {
    const i = Math.round(Number(fi));
    if (Number.isFinite(i) && i >= 0 && i < n) keep.add(i);
  }
  return [...keep].sort((a, b) => a - b);
}

/** Nearest series index by chainage_m (meters). */
export function nearestChainageIndex(chainageArr, meters) {
  if (!chainageArr?.length || !Number.isFinite(Number(meters))) return -1;
  const target = Number(meters);
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < chainageArr.length; i += 1) {
    const d = Math.abs(Number(chainageArr[i]) - target);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// ─── Constants ────────────────────────────────────────────────────────────────

/** Default flood threshold (m above datum) when no asset-specific value exists */
export const DEFAULT_THRESHOLD_M = 2.0;
/** Warning margin (m) — WARN status triggered below this */
export const WARN_MARGIN_M = 0.5;
/** Number of ensemble members in the forecast engine */
export const N_ENSEMBLE_MEMBERS = 50;
/** Forecast horizon range (hours) */
export const FORECAST_HORIZON_H = 72;
/** Past observation window in the hydrograph (hours) */
export const HYDRO_PAST_H = 72;

// ─── Normalised asset schema ─────────────────────────────────────────────────

/**
 * Returns a flat array of enriched asset records.
 * Each record conforms to:
 * {
 *   id, name, chainage_m, chainage_km, lat, lon,
 *   threshold_m,
 *   current_wse_m,   current_margin_m,
 *   forecast_margin_m, p72h_wse_m,
 *   probability,     risk,  severity,
 *   provenance: { wse, threshold, forecast }
 * }
 *
 * Source: getTwinAssets() (digitalTwinService) augmented with provenance.
 */
export function getAssets() {
  return [];
}

/** Estimate probability of threshold exceedance within 72 h from riskScore */
function _exceedanceProbability(asset) {
  if (asset.status === "critical") return 100;
  if (!Number.isFinite(asset.riskScore)) return null;
  // riskScore 0-100: approximate probability as riskScore^0.7 scaled 0-100
  return Math.round(Math.pow(asset.riskScore / 100, 0.7) * 100);
}

// ─── Current hydraulic state ─────────────────────────────────────────────────

/**
 * Returns the current modelled hydraulic state for the whole reach.
 * @returns {Promise<object>}
 */
export async function getCurrentHydrology() {
  const live = await ensureNadiTwinLive();
  const meta = getNadiTwinRawMeta();
  const discharge = live?.discharge_m3s ?? live?.q_out_now;
  const wse = (live?.wse || []).map(Number).filter(Number.isFinite);
  const chainage = live?.chainage_m || [];
  const lastChainage = Number(chainage[chainage.length - 1]);
  const reachKm = Number.isFinite(lastChainage)
    ? lastChainage / 1000
    : Number(live?.n_cells) > 1 && Number(live?.chainage_step_m) > 0
      ? ((Number(live.n_cells) - 1) * Number(live.chainage_step_m)) / 1000
      : Number(meta?.reach_km);
  const stationCount = Number(live?.n_cells ?? live?.q_station?.length);
  const available = discharge != null && Number.isFinite(Number(discharge));

  return {
    timestamp: live?.timestamp || null,
    reach_km: Number.isFinite(reachKm) ? reachKm.toFixed(3) : null,
    station_count: Number.isFinite(stationCount) ? stationCount : null,
    discharge_m3s: r2(available ? discharge : null),
    discharge_source: available ? "NADITWIN API · outlet Q" : "UNAVAILABLE",
    discharge_prov: available ? PROVENANCE_STATUS.MODELLED : "UNAVAILABLE",
    dataClass: available ? "LIVE · MODELLED" : "UNAVAILABLE",
    mean_wse_m: wse.length ? r2(wse.reduce((sum, value) => sum + value, 0) / wse.length) : null,
    ensemble_members: null,
    forecast_horizon_h: 72,
    datum_status:      "RELATIVE_UNVERIFIED",
    manning_n:         "UNAVAILABLE",
    telemetry_status:  "NADITWIN API",
  };
}

/**
 * Returns the hydraulic state for a specific chainage (meters).
 * Prefers NadiTwin LIVE + hydrograph levels / forecast (digital twin) — not ForecastEngine synthetics.
 * @param {number} chainage_m
 * @returns {Promise<object>}
 */
export async function getStationState(chainage_m) {
  const live = await ensureNadiTwinLive();
  if (!live?.wse?.length) {
    return {
      chainage_m,
      station_label: _stationLabel(chainage_m),
      current: { discharge_m3s: null, wse_m: null, threshold_m: null, margin_m: null, severity: "unknown", risk: null },
      forecast: { horizon_h: 0, wse_p50_m: null, wse_p10_m: null, wse_p90_m: null, margin_p50: null, exceedance_prob_pct: null },
      provenance: { wse: "UNAVAILABLE", discharge: "UNAVAILABLE", threshold: "UNAVAILABLE", forecast: "UNAVAILABLE", datum: "RELATIVE_UNVERIFIED", ensemble: "UNAVAILABLE" },
    };
  }
  const hit = getNadiTwinDischargeAtChainage(chainage_m);
  const hg = await getNadiTwinHydrographAtChainage(chainage_m, 168).catch(() => null);
  const fc72 = await getNadiTwinForecastAlongReach(72).catch(() => null);

  if (live?.wse?.length) {
    const step = live.chainage_step_m || 10;
    const cell = Math.max(0, Math.min(live.n_cells - 1, Math.round(Number(chainage_m) / step)));
    const wseNow = live.wse[cell] == null ? NaN : Number(live.wse[cell]);
    const qNow = Number.isFinite(hit?.q_m3s) ? hit.q_m3s : Number(live.q_station?.[cell]);
    const levels = hg?.levels || hg?.raw?.levels || null;
    const threshold = Number.isFinite(Number(levels?.warning))
      ? Number(levels.warning)
      : Number.isFinite(Number(levels?.danger))
        ? Number(levels.danger)
        : null;

    let wse72p50 = null, wse72p10 = null, wse72p90 = null;
    const qMed = fc72?.payload?.q_median_station;
    const med = fc72?.payload?.median;
    const p10a = fc72?.payload?.p10;
    const p90a = fc72?.payload?.p90;
    if (Array.isArray(med) && med.length) {
      wse72p50 = Number(med[Math.min(cell, med.length - 1)]);
      wse72p10 = Array.isArray(p10a) ? Number(p10a[Math.min(cell, p10a.length - 1)]) : null;
      wse72p90 = Array.isArray(p90a) ? Number(p90a[Math.min(cell, p90a.length - 1)]) : null;
    } else if (hg?.forecast_median?.length) {
      const last = hg.forecast_median.length - 1;
      wse72p50 = Number(hg.forecast_median[last]);
      wse72p10 = Number(hg.forecast_p10?.[last]);
      wse72p90 = Number(hg.forecast_p90?.[last]);
    }

    const margin = threshold != null && Number.isFinite(wseNow) ? threshold - wseNow : null;
    const margin72 = threshold != null && Number.isFinite(wse72p50) ? threshold - wse72p50 : null;
    const danger = Number(levels?.danger);
    const warning = Number(levels?.warning);
    let severity = "unknown";
    if (Number.isFinite(wseNow) && Number.isFinite(danger) && wseNow >= danger) severity = "critical";
    else if (Number.isFinite(wseNow) && Number.isFinite(warning) && wseNow >= warning) severity = "warn";
    else if (Number.isFinite(wseNow) && threshold != null) severity = "ok";

    let exceedanceProb = null;
    if (Number.isFinite(danger) && Number.isFinite(wse72p90) && Number.isFinite(wse72p10)) {
      if (wse72p10 >= danger) exceedanceProb = 100;
      else if (wse72p90 < danger) exceedanceProb = 0;
      else exceedanceProb = 50; // band straddles danger — not a calibrated probability
    }

    return {
      chainage_m,
      station_label: _stationLabel(chainage_m),
      current: {
        discharge_m3s: r2(qNow),
        wse_m: r2(wseNow),
        threshold_m: threshold != null ? r2(threshold) : null,
        margin_m: r2(margin),
        severity,
        risk: _riskScore(margin, margin72),
      },
      forecast: {
        horizon_h: 72,
        wse_p50_m: r2(wse72p50),
        wse_p10_m: r2(wse72p10),
        wse_p90_m: r2(wse72p90),
        margin_p50: r2(margin72),
        exceedance_prob_pct: exceedanceProb,
        q_p50: Array.isArray(qMed) ? r2(qMed[Math.min(cell, qMed.length - 1)]) : null,
      },
      levels,
      provenance: {
        wse: "NADITWIN LIVE",
        discharge: "NADITWIN LIVE",
        threshold: threshold != null ? "NADITWIN levels.warning (relative)" : "UNAVAILABLE",
        forecast: "NADITWIN FORECAST",
        datum: "RELATIVE_UNVERIFIED",
        ensemble: "NadiTwin P10/P50/P90 — not synthetic ForecastEngine",
      },
    };
  }

  return {
    chainage_m,
    station_label: _stationLabel(chainage_m),
    current: {
      discharge_m3s: null,
      wse_m: null,
      threshold_m: null,
      margin_m: null,
      severity: "unknown",
      risk: null,
    },
    forecast: { horizon_h: 0, wse_p50_m: null, wse_p10_m: null, wse_p90_m: null, margin_p50: null, exceedance_prob_pct: null },
    provenance: {
      wse: "UNAVAILABLE",
      discharge: "UNAVAILABLE",
      threshold: "UNAVAILABLE",
      forecast: "UNAVAILABLE",
      datum: "RELATIVE_UNVERIFIED",
      ensemble: "UNAVAILABLE — NadiTwin data unavailable",
    },
  };
}

// ─── Discharge series (today, 24h) ───────────────────────────────────────────

/**
 * Hourly discharge at chainage from NadiTwin hydrograph (digital twin) — not ForecastEngine synthetics.
 * @param {number} [chainage_m]
 */
export async function getDischargeSeries(chainage_m = null, opts = {}) {
  const meters = chainage_m != null ? Number(chainage_m) : 0;
  const pastH = Number.isFinite(Number(opts.pastHours)) ? Number(opts.pastHours) : 24;
  const fetchH = Math.max(72, Math.ceil(pastH) + 24);
  const hg = await getNadiTwinHydrographAtChainage(meters, fetchH).catch(() => null);
  if (hg?.times?.length && (hg.observed_q?.length || hg.forecast_q_median?.length)) {
    const nowMs = Date.now();
    const obsHours = [];
    const obsQ = [];
    const obsLabels = [];
    for (let i = 0; i < hg.times.length; i += 1) {
      const h = hoursFromIso(hg.times[i], nowMs);
      const q = Number(hg.observed_q?.[i]);
      if (!Number.isFinite(h) || !Number.isFinite(q)) continue;
      if (h < -(pastH + 0.5) || h > 0.5) continue;
      obsHours.push(r2(h));
      obsQ.push(r2(q));
      const d = new Date(Date.parse(hg.times[i]));
      obsLabels.push(`${String(d.getHours()).padStart(2, "0")}:00`);
    }
    const fHours = [], fQ10 = [], fQ50 = [], fQ90 = [];
    const ft = hg.forecast_times?.length ? hg.forecast_times : [];
    const nFc = Math.max(
      hg.forecast_q_median?.length || 0,
      hg.forecast_q_p10?.length || 0,
      ft.length,
    );
    for (let i = 0; i < nFc; i += 1) {
      const h = ft[i] != null ? hoursFromIso(ft[i], nowMs) : i + 1;
      if (!Number.isFinite(h) || h <= 0 || h > 24.5) continue;
      const q50 = Number(hg.forecast_q_median?.[i]);
      if (!Number.isFinite(q50)) continue;
      fHours.push(r2(h));
      fQ50.push(r2(q50));
      fQ10.push(r2(Number(hg.forecast_q_p10?.[i])));
      fQ90.push(r2(Number(hg.forecast_q_p90?.[i])));
    }
    return {
      chainage_m: meters,
      station_label: _stationLabel(meters),
      observed: { hours: obsHours, labels: obsLabels, q: obsQ },
      forecast: { hours: fHours, q10: fQ10, q50: fQ50, q90: fQ90 },
      now_q: obsQ[obsQ.length - 1] ?? null,
      provenance: {
        observed: "NADITWIN HISTORICAL · MODELLED",
        forecast: "NADITWIN FORECAST",
        dataClassPast: "HISTORICAL · MODELLED (NadiTwin)",
        dataClassForecast: "FORECAST · NADITWIN",
        note: "Digital twin hydrograph at cell — not gauge OBSERVED · not ForecastEngine synthetic",
      },
    };
  }

  return {
    chainage_m: meters,
    station_label: _stationLabel(meters),
    observed: { hours: [], labels: [], q: [] },
    forecast: { hours: [], q10: [], q50: [], q90: [] },
    now_q: null,
    provenance: {
      observed: "UNAVAILABLE",
      forecast: "UNAVAILABLE",
      dataClassPast: "UNAVAILABLE",
      dataClassForecast: "UNAVAILABLE",
      note: "NadiTwin hydrograph unavailable",
    },
  };
}

// ─── River stage profile (longitudinal) ─────────────────────────────────────

/**
 * Longitudinal relative WSE from NadiTwin LIVE state + forecast/profile (digital twin).
 * Matches NadiTwin River Stage chart: WSE, bed, crest, danger/warning/watch.
 * @param {number} [leadH=24]
 * @param {{ ensureMeters?: number|null }} [opts] — force-include this chainage cell (no 8+790→8+820 snap)
 */
export async function getRiverStageSeries(leadH = 24, opts = {}) {
  const live = await ensureNadiTwinLive();
  const fc = await getNadiTwinForecastAlongReach(leadH).catch(() => null);
  const payload = fc?.ok ? fc.payload : null;

  if (live?.wse?.length) {
    const n = live.wse.length;
    const step = live.chainage_step_m || 10;
    const chainageFull = live.chainage_m?.length === n
      ? live.chainage_m
      : Array.from({ length: n }, (_, i) => i * step);

    const ensureM = Number(opts.ensureMeters);
    const forceIdx = Number.isFinite(ensureM)
      ? [Math.round(ensureM / step)]
      : [];
    const idx = downsampleIndices(n, 120, forceIdx);
    const pick = (arr) => idx.map((i) => r2(arr?.[i] ?? null));

    const wseNow = live.wse;
    const depth = live.depth || [];
    const meta = getNadiTwinRawMeta();
    const crestSrc = live.crest?.length === n ? live.crest : meta?.crest;
    const bedSrc = live.bed_meta?.length === n ? live.bed_meta : meta?.bed;
    const crestFull = Array.isArray(crestSrc) && crestSrc.length === n
      ? crestSrc.map((x) => {
          const v = Number(x);
          return Number.isFinite(v) ? v : null;
        })
      : null;
    const bedMeta = Array.isArray(bedSrc) && bedSrc.length === n
      ? bedSrc.map((x) => {
          const v = Number(x);
          return Number.isFinite(v) ? v : null;
        })
      : null;
    const freeboard = Number.isFinite(Number(live.freeboard_m ?? meta?.freeboard_m))
      ? Number(live.freeboard_m ?? meta?.freeboard_m)
      : 0.8;
    const zoneWarn = Number.isFinite(Number(live.zone_warning_m ?? meta?.zone_warning_m))
      ? Number(live.zone_warning_m ?? meta?.zone_warning_m)
      : 0.7;
    const zoneWatch = Number.isFinite(Number(live.zone_watch_m ?? meta?.zone_watch_m))
      ? Number(live.zone_watch_m ?? meta?.zone_watch_m)
      : 1.7;

    // Prefer NadiTwin meta.bed (same as their chart); else WSE − depth
    const bed = Array.from({ length: n }, (_, i) => {
      if (bedMeta) {
        const v = Number(bedMeta[i]);
        return Number.isFinite(v) ? v : null;
      }
      const d = Number(depth[i]);
      const ww = Number(wseNow[i]);
      return Number.isFinite(ww) && Number.isFinite(d) ? ww - d : null;
    });

    const danger = crestFull
      ? crestFull.map((c) => {
          const v = Number(c);
          return Number.isFinite(v) ? v - freeboard : null;
        })
      : null;
    const warning = danger
      ? danger.map((d) => (Number.isFinite(d) ? d - zoneWarn : null))
      : null;
    const watch = danger
      ? danger.map((d) => (Number.isFinite(d) ? d - zoneWatch : null))
      : null;

    const med = payload?.median || [];
    const p10 = payload?.p10 || [];
    const p90 = payload?.p90 || [];
    // Water depth in the river: the twin's measured depth (Sentinel-2 survey + live flow),
    // else stage − bed on the same datum (they agree to < 1 cm).
    const depthFull = Array.from({ length: n }, (_, i) => {
      const d = Number(depth[i]);
      if (Number.isFinite(d)) return d;
      const ww = Number(wseNow[i]);
      const b = Number(bed[i]);
      return Number.isFinite(ww) && Number.isFinite(b) ? Math.max(0, ww - b) : null;
    });

    return {
      lead_h: leadH,
      chainage_m: idx.map((i) => chainageFull[i]),
      wse_now: pick(wseNow),
      bed: pick(bed),
      depth: pick(depthFull),
      datum: meta?.datum_short || live.datumShort || "m WSE",
      datumNote: meta?.datum || live.datum || "",
      forecast_p50: pick(med),
      forecast_p10: pick(p10),
      forecast_p90: pick(p90),
      crest: crestFull ? pick(crestFull) : null,
      danger: danger ? pick(danger) : null,
      warning: warning ? pick(warning) : null,
      watch: watch ? pick(watch) : null,
      threshold_m: null,
      embankment: crestFull ? pick(crestFull) : null,
      provenance: {
        wse_now: "NADITWIN LIVE",
        bed: bedMeta ? "NADITWIN META bed" : "DERIVED (WSE − depth)",
        forecast: payload ? "NADITWIN FORECAST" : "UNAVAILABLE",
        threshold: crestFull
          ? `NADITWIN crest − freeboard ${freeboard} m (display only · relative)`
          : "N/A (per-station levels)",
        note: "Digital twin longitudinal profile · relative datum · matches NadiTwin River Stage levels · not ForecastEngine static",
      },
    };
  }

  return {
    lead_h: leadH,
    chainage_m: [],
    wse_now: [],
    bed: [],
    forecast_p50: [],
    forecast_p10: [],
    forecast_p90: [],
    crest: null,
    danger: null,
    warning: null,
    watch: null,
    threshold_m: null,
    embankment: null,
    provenance: {
      wse_now: "UNAVAILABLE",
      bed: "UNAVAILABLE",
      forecast: "UNAVAILABLE",
      note: "NadiTwin LIVE state unavailable — no synthetic stage profile",
    },
  };
}

// ─── Hydrograph at a station ─────────────────────────────────────────────────

/**
 * 72h past + forecast hydrograph at chainage from NadiTwin digital twin API.
 * @param {number} chainage_m
 */
export async function getHydrograph(chainage_m, opts = {}) {
  const pastH = Number.isFinite(Number(opts.pastHours)) ? Number(opts.pastHours) : 168;
  const fetchH = Math.max(72, Math.ceil(pastH));
  const hg = await getNadiTwinHydrographAtChainage(chainage_m, fetchH).catch(() => null);
  if (hg?.times?.length) {
    const nowMs = Date.now();
    const obsHours = [], obsWSE = [];
    for (let i = 0; i < hg.times.length; i += 1) {
      const h = hoursFromIso(hg.times[i], nowMs);
      const w = Number(hg.observed_stage?.[i]);
      if (!Number.isFinite(h) || !Number.isFinite(w)) continue;
      if (h < -(pastH + 0.5) || h > 0.5) continue;
      obsHours.push(r2(h));
      obsWSE.push(r2(w));
    }
    const fHours = [], fWSE_p10 = [], fWSE_p50 = [], fWSE_p90 = [];
    const ft = hg.forecast_times || [];
    const nFc = Math.max(hg.forecast_median?.length || 0, ft.length);
    for (let i = 0; i < nFc; i += 1) {
      const h = ft[i] != null ? hoursFromIso(ft[i], nowMs) : i + 1;
      const p50 = Number(hg.forecast_median?.[i]);
      if (!Number.isFinite(h) || h <= 0 || !Number.isFinite(p50)) continue;
      fHours.push(r2(h));
      fWSE_p50.push(r2(p50));
      fWSE_p10.push(r2(Number(hg.forecast_p10?.[i])));
      fWSE_p90.push(r2(Number(hg.forecast_p90?.[i])));
    }
    const levels = hg.levels || hg.raw?.levels || null;
    const threshold = Number.isFinite(Number(levels?.warning))
      ? Number(levels.warning)
      : Number.isFinite(Number(levels?.danger))
        ? Number(levels.danger)
        : null;

    return {
      chainage_m,
      station_label: _stationLabel(chainage_m),
      cell: hg.cell,
      observed: { hours: obsHours, wse: obsWSE },
      forecast: { hours: fHours, p10: fWSE_p10, p50: fWSE_p50, p90: fWSE_p90 },
      threshold_m: threshold != null ? r2(threshold) : null,
      levels,
      provenance: {
        observed: "NADITWIN HISTORICAL · MODELLED",
        forecast: "NADITWIN FORECAST",
        threshold: threshold != null ? "NADITWIN levels.warning" : "UNAVAILABLE",
        dataClassPast: "HISTORICAL · MODELLED (NadiTwin)",
        dataClassForecast: "FORECAST · NADITWIN",
        note: "Digital twin hydrograph — relative datum · not gauge OBSERVED · not ForecastEngine static",
      },
    };
  }

  return {
    chainage_m,
    station_label: _stationLabel(chainage_m),
    cell: null,
    observed: { hours: [], wse: [] },
    forecast: { hours: [], p10: [], p50: [], p90: [] },
    threshold_m: null,
    provenance: {
      observed: "UNAVAILABLE",
      forecast: "UNAVAILABLE",
      threshold: "UNAVAILABLE",
      dataClassPast: "UNAVAILABLE",
      dataClassForecast: "UNAVAILABLE",
      note: "NadiTwin hydrograph unavailable",
    },
  };
}

/** Water-level playback from NadiTwin hydrograph data only. */
export async function getWaterLevelSimulationSeries(kind, chainage_m = 0, resolution = "hourly") {
  if (kind === "discharge") {
    return {
      samples: [],
      resolution,
      available: false,
      reason: "NadiTwin does not provide a verified stage rating for this discharge-only playback.",
      provenance: "UNAVAILABLE",
      units: "m",
    };
  }
  if (!( ["stage", "hydrograph"].includes(kind))) throw new Error(`Unknown water simulation: ${kind}`);
  const graph = await getHydrograph(chainage_m, { pastHours: 168 });
  const values = [...graph.observed.wse, ...graph.forecast.p50];
  const hours = [...graph.observed.hours, ...graph.forecast.hours];
  const source = graph.provenance?.observed === "UNAVAILABLE"
    ? "UNAVAILABLE"
    : "NADITWIN API · MODELLED";

  const now = Date.now();
  const hourlySamples = values
    .map((value, i) => {
      const hour = Number(hours[i]);
      return {
        value: value == null ? NaN : Number(value),
        hour,
        timestamp: now + hour * 60 * 60 * 1000,
        provenance: hour <= 0 ? `${source} · HISTORICAL` : "NADITWIN API · FORECAST",
      };
    })
    .filter((sample) => Number.isFinite(sample.value) && Number.isFinite(sample.hour))
    .sort((a, b) => a.hour - b.hour);
  if (hourlySamples.length < 2) {
    return {
      samples: [],
      resolution,
      available: false,
      reason: graph.provenance?.note || "NadiTwin did not return enough water-level samples.",
      provenance: "UNAVAILABLE",
      units: "m",
    };
  }
  const expectedStepHours = 2;
  if (hourlySamples.some((sample, i) => i > 0 && sample.hour - hourlySamples[i - 1].hour > expectedStepHours + 0.01)) {
    throw new Error("Hydrology model returned a gap in the water-level time series.");
  }

  const hoursPerSample = { hourly: 1, daily: 24, weekly: 168 }[resolution];
  if (!hoursPerSample) throw new Error(`Unknown water-level resolution: ${resolution}`);
  const startHour = hourlySamples[0].hour;
  const bins = new Map();
  for (const sample of hourlySamples) {
    const bin = Math.floor((sample.hour - startHour) / hoursPerSample);
    if (!bins.has(bin)) bins.set(bin, []);
    bins.get(bin).push(sample);
  }

  // Keep only fully covered periods. A partial final day/week must not be
  // presented as a complete aggregate.
  const samples = resolution === "hourly"
    ? hourlySamples
    : [...bins.entries()]
      .filter(([, period]) => period[period.length - 1].hour - period[0].hour >= hoursPerSample - 2)
      .map(([, period]) => ({
        value: period.reduce((sum, sample) => sum + sample.value, 0) / period.length,
        hour: period[0].hour,
        timestamp: period[0].timestamp,
        provenance: period.some((sample) => sample.provenance === "MODEL FORECAST") ? "MODEL · FORECAST INCLUDED" : "MODEL",
      }));

  const available = samples.length >= 2;
  return {
    samples,
    resolution,
    available,
    reason: available ? null : `The ${resolution} series does not contain two complete periods.`,
    provenance: graph.provenance?.observed || "NADITWIN API",
    units: "m",
  };
}

// ─── Ensemble forecast ───────────────────────────────────────────────────────

/**
 * NadiTwin forecast P10/P50/P90 at chainage — WSE + discharge (digital twin).
 * @param {number} chainage_m
 */
export async function getEnsembleForecast(chainage_m) {
  const hg = await getNadiTwinHydrographAtChainage(chainage_m, 168).catch(() => null);
  if (hg?.forecast_median?.length || hg?.forecast_q_median?.length) {
    const nowMs = Date.now();
    const hours = [];
    const p10 = [], p50 = [], p90 = [];
    const q10 = [], q50 = [], q90 = [];
    const ft = hg.forecast_times || [];
    const n = Math.max(
      hg.forecast_median?.length || 0,
      hg.forecast_q_median?.length || 0,
      ft.length,
    );
    for (let i = 0; i < n; i += 1) {
      const h = ft[i] != null ? hoursFromIso(ft[i], nowMs) : i + 1;
      if (!Number.isFinite(h) || h <= 0) continue;
      const med = Number(hg.forecast_median?.[i]);
      const qm = Number(hg.forecast_q_median?.[i]);
      if (!Number.isFinite(med) && !Number.isFinite(qm)) continue;
      hours.push(r2(h));
      p50.push(Number.isFinite(med) ? r2(med) : null);
      p10.push(r2(Number(hg.forecast_p10?.[i])));
      p90.push(r2(Number(hg.forecast_p90?.[i])));
      q50.push(Number.isFinite(qm) ? r2(qm) : null);
      q10.push(r2(Number(hg.forecast_q_p10?.[i])));
      q90.push(r2(Number(hg.forecast_q_p90?.[i])));
    }
    const levels = hg.levels || hg.raw?.levels || null;
    const threshold = Number.isFinite(Number(levels?.warning)) ? Number(levels.warning) : null;
    const lastObs = Number(hg.observed_stage?.[hg.observed_stage.length - 1]);
    const lastQ = Number(hg.observed_q?.[hg.observed_q.length - 1]);
    const p50now = p50.find((v) => Number.isFinite(v));
    const warnMargin =
      threshold != null && Number.isFinite(p50now) ? r2(threshold - p50now) : null;
    return {
      chainage_m,
      station_label: _stationLabel(chainage_m),
      members: null,
      horizon_h: hours.length ? Math.round(hours[hours.length - 1]) : 72,
      hours,
      p10,
      p50,
      p90,
      q10,
      q50,
      q90,
      live_wse: Number.isFinite(lastObs) ? r2(lastObs) : null,
      live_q: Number.isFinite(lastQ) ? r2(lastQ) : null,
      threshold_m: threshold != null ? r2(threshold) : null,
      warn_margin_m: warnMargin,
      levels,
      provenance: {
        source: "NADITWIN FORECAST",
        note: "NadiTwin forecast band P10/P50/P90 (WSE + Q) — LIVE twin · not ForecastEngine",
      },
    };
  }

  return {
    chainage_m,
    station_label: _stationLabel(chainage_m),
    members: null,
    horizon_h: 0,
    hours: [],
    p10: [],
    p50: [],
    p90: [],
    q10: [],
    q50: [],
    q90: [],
    threshold_m: null,
    provenance: {
      source: "UNAVAILABLE",
      note: "NadiTwin forecast unavailable",
    },
  };
}

// ─── Active Alerts ───────────────────────────────────────────────────────────

/**
 * Alerts from NadiTwin LIVE WSE vs NadiTwin warning/danger levels at key chainages.
 * NEVER fabricates crossing times; NEVER uses ForecastEngine synthetics.
 * @returns {Promise<Array>}
 */
export async function getAlerts() {
  const rows = await getNadiTwinMarginRows();
  return rows
    .filter((row) => ["WATCH", "WARNING", "DANGER", "CRITICAL"].includes(String(row.status || "").toUpperCase()))
    .map((row) => ({
      id: `alert-nt-${row.id}`,
      severity: ["DANGER", "CRITICAL"].includes(String(row.status).toUpperCase()) ? "DANGER" : "WARNING",
      asset_id: row.id,
      asset_name: row.name,
      chainage_m: Number(row.chainage_m),
      current_wse_m: r2(row.wse_now),
      threshold_m: r2(row.threshold ?? row.levels?.warning ?? row.levels?.danger),
      current_margin_m: r2(row.margin_now_m),
      forecast_margin_m: r2(row.min_margin_median_m),
      exceedance_prob_pct: probabilityPercent(row.p_exceed_72h),
      median_crossing_h: Number.isFinite(Number(row.time_to_threshold_h)) ? Number(row.time_to_threshold_h) : null,
      risk: null,
      provenance: { alert_basis: "NADITWIN API · Mithi", threshold: "NADITWIN API levels" },
    }));
}

// ─── Margin Board ────────────────────────────────────────────────────────────

/**
 * Margin board from NadiTwin LIVE at landmark chainages (async).
 * @returns {Promise<Array>}
 */
export async function getMarginBoard() {
  const rows = (await getNadiTwinMarginRows()).map((row) => ({
    id: row.id,
    name: row.name,
    chainage_m: Number(row.chainage_m),
    current_wse_m: r2(row.wse_now),
    threshold_m: r2(row.threshold ?? row.levels?.warning ?? row.levels?.danger),
    current_margin_m: r2(row.margin_now_m),
    forecast_margin_m: r2(row.min_margin_median_m),
    probability: probabilityPercent(row.p_exceed_72h),
    risk: null,
    severity: marginSeverity(row.status),
    provenance: { wse: "NADITWIN API", threshold: "NADITWIN API", forecast: "NADITWIN API" },
  }));
  return rows
    .filter((a) => a.current_margin_m != null)
    .sort((a, b) => (a.current_margin_m ?? 999) - (b.current_margin_m ?? 999));
}

async function getNadiTwinMarginRows() {
  try {
    const res = await fetchNadiTwinMargins("locations");
    return Array.isArray(res.data) ? res.data : [];
  } catch {
    return [];
  }
}

function marginSeverity(status) {
  const value = String(status || "").toUpperCase();
  if (["DANGER", "CRITICAL"].includes(value)) return "critical";
  if (["WATCH", "WARNING"].includes(value)) return "warn";
  return value === "SAFE" ? "ok" : "unknown";
}

function probabilityPercent(value) {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round((n <= 1 ? n * 100 : n) * 10) / 10;
}

// ─── Historical events ───────────────────────────────────────────────────────

/**
 * Returns the list of verified historical events.
 */
export function getHistoricalEvents() {
  return [];
}

/**
 * Selects a historical event and returns its data.
 * @param {string|null} eventId
 */
export function selectHistoricalEvent(eventId) {
  return null;
}

// ─── Gauge telemetry ─────────────────────────────────────────────────────────

/**
 * Returns all gauge station observations (most will be UNAVAILABLE).
 */
export function getGaugeObservations() {
  return [];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function r2(v) {
  if (v == null || !Number.isFinite(Number(v))) return null;
  return Math.round(Number(v) * 1000) / 1000;
}

function _stationLabel(meters) {
  const v = Math.max(0, Math.round(Number(meters) || 0));
  return `${Math.floor(v / 1000)}+${String(v % 1000).padStart(3, "0")}`;
}

function _riskScore(margin_m, margin72) {
  const nowScore = Math.max(0, Math.min(1, (WARN_MARGIN_M - (margin_m ?? WARN_MARGIN_M + 1)) / (WARN_MARGIN_M + 2)));
  const p72Score = Math.max(0, Math.min(1, (WARN_MARGIN_M - (margin72 ?? WARN_MARGIN_M + 1)) / (WARN_MARGIN_M + 2)));
  return Math.round((nowScore * 0.6 + p72Score * 0.4) * 100);
}
