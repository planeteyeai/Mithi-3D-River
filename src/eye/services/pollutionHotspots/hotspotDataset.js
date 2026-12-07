/**
 * Validation + view-model helpers for public/data/mithi/pollution_hotspots.json.
 * Pure functions (no DOM / Three.js) so they can be unit-tested.
 */
import { MITHI_PLAUSIBLE_BOUNDS, fmtMgL } from "./hotspotModel.js";

export const MITHI_POLLUTION_HOTSPOTS_URL = "/data/mithi/pollution_hotspots.json";
export const CLASS_LAYER_IDS = ["eutrophication", "nitrogen", "coliform"];

function observationDate(value) {
  const match=typeof value==="string"&&value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(!match) return null;
  const date=new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.valueOf())||date.toISOString().slice(0,10)!==value?null:value;
}

/** Calendar periods must come from BOD/COD observations, never image dates or fetch windows. */
export function pollutionObservationPeriods(dataset) {
  const dates=[];
  if(Array.isArray(dataset?.observations)) for(const row of dataset.observations) {
    const date=observationDate(row?.observationDate||row?.date); if(date) dates.push(date);
  }
  const date=observationDate(dataset?.sources?.bodCod?.observationDate);
  if(date) dates.push(date);
  const byMonth=new Map([...new Set(dates)].sort().map(date=>[date.slice(0,7),date]));
  return [...byMonth].map(([id,date])=>({id,date,year:Number(id.slice(0,4)),month:Number(id.slice(5,7))}));
}

/** Strict month selection: an absent month returns no hotspots; it never reuses another month. */
export function hotspotsForPollutionPeriod(dataset, periodId) {
  const [year,month]=String(periodId||"").split("-").map(Number);
  if(!Number.isInteger(year)||!Number.isInteger(month)||month<1||month>12) return [];
  const rows=Array.isArray(dataset?.observations)?dataset.observations:[];
  const row=rows.find(item=>{
    const date=observationDate(item?.observationDate||item?.date);
    return date?.slice(0,7)===periodId;
  });
  if(row) return Array.isArray(row.hotspots)?row.hotspots:[];
  return observationDate(dataset?.sources?.bodCod?.observationDate)?.slice(0,7)===periodId
    ? (Array.isArray(dataset.hotspots)?dataset.hotspots:[])
    : [];
}

export function hasPollutionObservationForPeriod(dataset, periodId) {
  const rows=Array.isArray(dataset?.observations)?dataset.observations:[];
  if(rows.some(item=>observationDate(item?.observationDate||item?.date)?.slice(0,7)===periodId)) return true;
  return observationDate(dataset?.sources?.bodCod?.observationDate)?.slice(0,7)===periodId;
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/**
 * Returns { ok, errors, dataset }. Hotspots with unusable coordinates are dropped and reported;
 * missing BOD/COD stay null (never coerced to 0).
 */
export function validateHotspotDataset(json) {
  const errors = [];
  if (!json || typeof json !== "object") return { ok: false, errors: ["dataset is not an object"], dataset: null };
  if (json.river && json.river !== "Mithi") errors.push(`dataset river is "${json.river}", expected Mithi`);
  if (json.river !== "Mithi") return { ok: false, errors: [...errors, "dataset is not tagged river=Mithi"], dataset: null };
  const list = Array.isArray(json.hotspots) ? json.hotspots : null;
  if (!list) return { ok: false, errors: [...errors, "hotspots array missing"], dataset: null };
  const b = MITHI_PLAUSIBLE_BOUNDS;
  const hotspots = [];
  for (const h of list) {
    if (!h || !isNum(h.lat) || !isNum(h.lon) || h.lon < b.west || h.lon > b.east || h.lat < b.south || h.lat > b.north) {
      errors.push(`hotspot ${h?.id ?? "?"} dropped: coordinates missing or outside Mithi`);
      continue;
    }
    if (!h.id) {
      errors.push("hotspot dropped: missing id");
      continue;
    }
    hotspots.push({
      ...h,
      maxBod: isNum(h.maxBod) ? h.maxBod : null,
      maxCod: isNum(h.maxCod) ? h.maxCod : null,
    });
  }
  hotspots.sort((a, c) => (a.rank ?? 1e9) - (c.rank ?? 1e9));
  return { ok: true, errors, dataset: { ...json, hotspots } };
}

/** Text for one classification pill; "N/A" + reason when there is no class. */
export function classPill(dataset, hotspot, layerId) {
  const meta = dataset?.sources?.classifications?.[layerId];
  const cls = hotspot?.[layerId];
  if (cls?.classLabel) return { text: cls.classLabel, color: cls.color || null, status: "classified" };
  if (!meta?.available) return { text: "N/A", color: null, status: "unavailable", reason: meta?.reason || "layer not available" };
  return {
    text: "N/A",
    color: null,
    status: "no-pixel",
    reason: `no classified pixel within ${hotspot?.[layerId]?.radiusM ?? dataset?.method?.classRadiusM ?? 40} m`,
  };
}

/** Everything the dock needs for one hotspot — missing values are "N/A", never 0. */
export function hotspotView(dataset, hotspot, total) {
  const bod = dataset?.sources?.bodCod || {};
  const classes = Object.fromEntries(CLASS_LAYER_IDS.map((id) => [id, classPill(dataset, hotspot, id)]));
  return {
    id: hotspot.id,
    rankText: `${hotspot.rank ?? "N/A"} / ${total}`,
    name: hotspot.chainageLabel ? `CH ${hotspot.chainageLabel}` : `Hotspot #${hotspot.rank ?? "?"}`,
    chainage: hotspot.chainageLabel || "N/A",
    coords: `${hotspot.lat.toFixed(6)}°N, ${hotspot.lon.toFixed(6)}°E`,
    bod: fmtMgL(hotspot.maxBod),
    cod: fmtMgL(hotspot.maxCod),
    meanBod: fmtMgL(hotspot.meanBod),
    meanCod: fmtMgL(hotspot.meanCod),
    score: Number.isFinite(hotspot.peakScore) ? `${Math.round(hotspot.peakScore * 100)} / 100` : "N/A",
    bodPercentile: Number.isFinite(hotspot.bodPercentile) ? `${Math.round(hotspot.bodPercentile * 100)}th` : "N/A",
    codPercentile: Number.isFinite(hotspot.codPercentile) ? `${Math.round(hotspot.codPercentile * 100)}th` : "N/A",
    pixelCount: hotspot.pixelCount ?? "N/A",
    observationDate: bod.observationDate || "N/A",
    observationNote: bod.observationDate ? "" : "date not recorded in source file",
    classes,
    source: bod.product ? `${bod.product} · ${bod.file}` : "N/A",
    bodCodQuality: hotspot.dataQuality?.bodCod || "N/A",
    classDates: Object.fromEntries(
      CLASS_LAYER_IDS.map((id) => [id, dataset?.sources?.classifications?.[id]?.imageDate || "N/A"]),
    ),
  };
}
