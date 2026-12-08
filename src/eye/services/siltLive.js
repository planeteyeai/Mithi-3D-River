/**
 * Loads the monthly silt classification + volume rasters from the backend store
 * (/api/silt-store, filled from JalNetra live) and swaps them into the period catalogs
 * the Silt Analysis panel, 3D tool and charts already use. Bundled rasters remain the fallback.
 */
import { SILT_CLASS_PERIODS, SILT_VOLUME_PERIODS, SILT_PERIOD_BOUNDS } from "../data/siltPeriods.generated.js";
import { buildSiltPeriodCatalog } from "../data/siltPeriodCatalog.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const SILT_SOURCE_EVENT = "silt-periods-updated";

/** @type {{ state: 'idle'|'loading'|'live'|'fallback', reason: string|null, months: number, latest: string|null }} */
let sourceInfo = { state: "idle", reason: null, months: 0, latest: null };
export const getSiltSource = () => ({ ...sourceInfo });

const emit = () => typeof document !== "undefined" && document.dispatchEvent(new CustomEvent(SILT_SOURCE_EVENT, { detail: getSiltSource() }));

async function getJson(url, fetchImpl) {
  const res = await fetchImpl(url, { cache: "no-store" });
  if (!res.ok) {
    let why = `HTTP ${res.status}`;
    try { why = (await res.json())?.error || why; } catch { /* ignore */ }
    throw new Error(why);
  }
  return res.json();
}

/** Pure: backend month rows -> period objects used by the catalogs. */
export function periodsFromMonths(kind, items, bounds = SILT_PERIOD_BOUNDS, base = "/api/silt-store") {
  return (items || [])
    .filter((m) => m?.hasKml && /^\d{4}-\d{2}$/.test(m.period))
    .map((m) => {
      const [y, mo] = m.period.split("-").map(Number);
      return {
        id: m.period,
        label: MONTHS[mo - 1],
        year: y,
        month: mo,
        overlay: `${base}/${kind}/${m.period}/overlay.png`,
        bounds,
        source: "jalnetra-live (backend store)",
        summary: m.summary || null,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

function replaceInPlace(target, next) {
  target.splice(0, target.length, ...next);
}

const CLASS_RGB = [[0, 255, 0], [255, 255, 0], [255, 165, 0], [255, 0, 0]];
const CLASS_MAX_D2 = 70 * 70 * 3;

function classOf(r, g, b) {
  let best = -1;
  let bd = Infinity;
  for (let i = 0; i < CLASS_RGB.length; i++) {
    const d = (r - CLASS_RGB[i][0]) ** 2 + (g - CLASS_RGB[i][1]) ** 2 + (b - CLASS_RGB[i][2]) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return bd <= CLASS_MAX_D2 ? best : -1;
}

/**
 * Pure. Estimate a missing month between two real rasters (RGBA arrays, same size).
 * t = 0 -> month A, t = 1 -> month B.
 *  - classification: where both months have silt the class index is interpolated (rounded);
 *    where only one month has silt it is kept only while the target month is closer to that month
 *    (silt presence follows the nearer observation).
 *  - volume: colours are blended where both exist; one-sided cells follow the same nearer-month rule.
 */
export function blendSiltRasters(kind, a, b, t) {
  const out = new Uint8ClampedArray(a.length);
  const isClass = kind === "classification";
  for (let i = 0; i < a.length; i += 4) {
    const aOn = a[i + 3] > 0;
    const bOn = b[i + 3] > 0;
    if (!aOn && !bOn) continue;
    const useA = aOn && !bOn && t < 0.5; // only month A has silt: keep while closer to A
    const useB = bOn && !aOn && t >= 0.5; // only month B has silt: appears once closer to B
    if (aOn && bOn) {
      if (isClass) {
        const ca = classOf(a[i], a[i + 1], a[i + 2]);
        const cb = classOf(b[i], b[i + 1], b[i + 2]);
        const c = ca < 0 ? cb : cb < 0 ? ca : Math.round(ca * (1 - t) + cb * t);
        if (c < 0) continue;
        out[i] = CLASS_RGB[c][0]; out[i + 1] = CLASS_RGB[c][1]; out[i + 2] = CLASS_RGB[c][2];
      } else {
        for (let k = 0; k < 3; k++) out[i + k] = Math.round(a[i + k] * (1 - t) + b[i + k] * t);
      }
      out[i + 3] = Math.max(a[i + 3], b[i + 3]);
    } else {
      const src = useA ? a : useB ? b : null;
      if (!src) continue;
      out[i] = src[i]; out[i + 1] = src[i + 1]; out[i + 2] = src[i + 2]; out[i + 3] = src[i + 3];
    }
  }
  return out;
}

/** Months (YYYY-MM) missing between the first and last real month. Pure. */
export function missingMonthsBetween(periods) {
  const ids = new Set(periods.map((p) => p.id));
  const out = [];
  const sorted = [...ids].sort();
  for (let i = 0; i + 1 < sorted.length; i++) {
    const [y, m] = sorted[i].split("-").map(Number);
    const [y2, m2] = sorted[i + 1].split("-").map(Number);
    let yy = y, mm = m + 1;
    if (mm > 12) { mm = 1; yy += 1; }
    while (yy < y2 || (yy === y2 && mm < m2)) {
      out.push({ id: `${yy}-${String(mm).padStart(2, "0")}`, year: yy, month: mm, before: sorted[i], after: sorted[i + 1] });
      mm += 1;
      if (mm > 12) { mm = 1; yy += 1; }
    }
  }
  return out;
}

async function pixelsOf(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  return { w: c.width, h: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data };
}

/** Browser only: add estimated periods for gap months by blending the neighbouring real months. */
export async function addEstimatedPeriods(kind, periods) {
  if (typeof document === "undefined") return periods;
  const byId = new Map(periods.map((p) => [p.id, p]));
  const extra = [];
  for (const gap of missingMonthsBetween(periods)) {
    try {
      const A = byId.get(gap.before);
      const B = byId.get(gap.after);
      const idx = (id) => Number(id.slice(0, 4)) * 12 + Number(id.slice(5));
      const t = (idx(gap.id) - idx(gap.before)) / (idx(gap.after) - idx(gap.before));
      const [pa, pb] = await Promise.all([pixelsOf(A.overlay), pixelsOf(B.overlay)]);
      if (pa.w !== pb.w || pa.h !== pb.h) continue;
      const out = blendSiltRasters(kind, pa.data, pb.data, t);
      const c = document.createElement("canvas");
      c.width = pa.w; c.height = pa.h;
      const ctx = c.getContext("2d");
      ctx.putImageData(new ImageData(out, pa.w, pa.h), 0, 0);
      extra.push({
        id: gap.id, label: MONTHS[gap.month - 1], year: gap.year, month: gap.month,
        overlay: URL.createObjectURL(await new Promise((res) => c.toBlob(res, "image/png"))), bounds: A.bounds, approximated: true,
        basedOn: [gap.before, gap.after], summary: null,
      });
    } catch (err) {
      console.warn("[silt] could not estimate", kind, gap.id, err?.message || err);
    }
  }
  return [...periods, ...extra].sort((x, y) => x.id.localeCompare(y.id));
}

export function applyLivePeriods(catalog, cls, vol) {
  if (cls.length) replaceInPlace(SILT_CLASS_PERIODS, cls);
  if (vol.length) replaceInPlace(SILT_VOLUME_PERIODS, vol);
  Object.assign(catalog, buildSiltPeriodCatalog(SILT_CLASS_PERIODS, SILT_VOLUME_PERIODS));
}

let inflight = null;

/** Idempotent. Resolves with the source info; never throws (the panel shows the reason). */
export function syncLiveSiltPeriods(catalog, { fetchImpl = fetch, retries = 1 } = {}) {
  if (inflight) return inflight;
  sourceInfo = { state: "loading", reason: null, months: 0, latest: null };
  emit();
  inflight = (async () => {
    try {
      let [c, v] = await Promise.all([
        getJson("/api/silt-store/classification/months", fetchImpl),
        getJson("/api/silt-store/volume/months", fetchImpl),
      ]);
      if (!c.items?.length && retries > 0) {
        // Empty store: ask the backend to pull JalNetra now, then re-read once it finishes.
        await fetchImpl("/api/silt-store/refresh", { method: "POST" }).catch(() => {});
        sourceInfo = { ...sourceInfo, reason: "Backend has no stored silt months yet — fetching from JalNetra…" };
        emit();
        for (let i = 0; i < 40 && !c.items?.length; i++) {
          await new Promise((r) => setTimeout(r, 15_000));
          c = await getJson("/api/silt-store/classification/months", fetchImpl);
          v = await getJson("/api/silt-store/volume/months", fetchImpl);
        }
      }
      let bounds = SILT_PERIOD_BOUNDS;
      const first = c.items?.find((m) => m.hasKml);
      if (first) {
        try { bounds = (await getJson(`/api/silt-store/classification/${first.period}/bounds`, fetchImpl)).bounds || bounds; } catch { /* keep default */ }
      }
      const cls = await addEstimatedPeriods("classification", periodsFromMonths("classification", c.items, bounds));
      const vol = await addEstimatedPeriods("volume", periodsFromMonths("volume", v.items, bounds));
      if (!cls.length) throw new Error("backend store has no silt classification months (JalNetra fetch pending or failed)");
      applyLivePeriods(catalog, cls, vol);
      sourceInfo = { state: "live", reason: null, months: cls.length, latest: cls.filter((p) => !p.approximated).at(-1)?.id || cls.at(-1).id };
    } catch (err) {
      sourceInfo = { state: "fallback", reason: err?.message || String(err), months: SILT_CLASS_PERIODS.length, latest: SILT_CLASS_PERIODS.at(-1)?.id || null };
    }
    emit();
    inflight = null;
    return getSiltSource();
  })();
  return inflight;
}
