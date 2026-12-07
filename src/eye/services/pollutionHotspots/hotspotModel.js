/**
 * Mithi pollution hotspot model (pure functions — no DOM, no Three.js).
 *
 * Pollution only. Not related to silt classification or the silt connected-component tool.
 *
 * Inputs that exist in this project:
 *   - BOD / COD pixels (satellite-derived, JalNetra main-bod-cod) → used for the RANK
 *   - Eutrophication / nitrogen / coliform class rasters (JalNetra, Sentinel-2) → shown as
 *     context only; never part of the score (coverage is partial and nitrogen may be missing)
 *
 * Ranking method (transparent, no external thresholds):
 *   score(pixel) = mean( percentile(BOD), percentile(COD) )   — percentile within Mithi pixels
 *   hotspot      = cluster of pixels with score >= MIN_SCORE linked within LINK_M metres
 *   hotspot rank = cluster peak score desc → max BOD desc → max COD desc → id asc
 */

export const MITHI_PLAUSIBLE_BOUNDS = { west: 72.75, east: 73.0, south: 18.95, north: 19.2 };

export const RANKING = Object.freeze({
  scoreName: "relative organic-load percentile",
  minScore: 0.9,
  linkM: 60,
  maxHotspots: 10,
});

const M_PER_DEG_LAT = 111_320;

export function metersBetween(lon1, lat1, lon2, lat2) {
  const midLat = ((lat1 + lat2) / 2) * (Math.PI / 180);
  const dx = (lon2 - lon1) * M_PER_DEG_LAT * Math.cos(midLat);
  const dy = (lat2 - lat1) * M_PER_DEG_LAT;
  return Math.hypot(dx, dy);
}

const finite = (v) => Number.isFinite(Number(v)) && v !== null && v !== "";

/**
 * Parse the JalNetra main BOD/COD pixel KML. Each placemark description carries
 * `Stream / BOD / COD / Latitude / Longitude`.
 * Invalid rows are counted by reason, never silently converted to zero.
 */
export function parseBodCodPixelKml(text) {
  const pixels = [];
  const rejected = { missingField: 0, outOfRange: 0, outsideMithi: 0 };
  const placemarks = String(text || "").match(/<(?:\w+:)?Placemark\b[\s\S]*?<\/(?:\w+:)?Placemark>/gi) || [];
  for (const pm of placemarks) {
    const num = (label) => {
      const m = pm.match(new RegExp(`${label}:\\s*(-?[\\d.]+)`, "i"));
      return m ? Number(m[1]) : null;
    };
    const bod = num("BOD");
    const cod = num("COD");
    const lat = num("Latitude");
    const lon = num("Longitude");
    const stream = (pm.match(/Stream:\s*([^\n<]+)/i)?.[1] || "").trim() || null;
    if (![bod, cod, lat, lon].every(finite)) {
      rejected.missingField += 1;
      continue;
    }
    if (!(bod > 0) || !(cod > 0)) {
      rejected.outOfRange += 1;
      continue;
    }
    const b = MITHI_PLAUSIBLE_BOUNDS;
    if (lon < b.west || lon > b.east || lat < b.south || lat > b.north) {
      rejected.outsideMithi += 1;
      continue;
    }
    pixels.push({ lon, lat, bod, cod, stream });
  }
  return { pixels, rejected, total: placemarks.length };
}

/** Average-rank percentile in [0,1]; ties share the mean rank. */
export function percentileRanks(values) {
  const n = values.length;
  if (n === 0) return [];
  if (n === 1) return [1];
  const idx = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(n);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && idx[j + 1][0] === idx[i][0]) j += 1;
    const pct = ((i + j) / 2) / (n - 1);
    for (let k = i; k <= j; k++) out[idx[k][1]] = pct;
    i = j + 1;
  }
  return out;
}

export function scorePixels(pixels) {
  const pb = percentileRanks(pixels.map((p) => p.bod));
  const pc = percentileRanks(pixels.map((p) => p.cod));
  return pixels.map((p, i) => ({ ...p, bodPercentile: pb[i], codPercentile: pc[i], score: (pb[i] + pc[i]) / 2 }));
}

/** Single-link clustering by ground distance (union-find). Returns arrays of indices. */
export function clusterByDistance(points, linkM) {
  const parent = points.map((_, i) => i);
  const find = (a) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (metersBetween(points[i].lon, points[i].lat, points[j].lon, points[j].lat) <= linkM) {
        parent[find(i)] = find(j);
      }
    }
  }
  const groups = new Map();
  points.forEach((_, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(i);
  });
  return [...groups.values()];
}

export function hotspotId(lon, lat) {
  return `mithi-pollution:${lon.toFixed(6)}:${lat.toFixed(6)}`;
}

/** Cluster the high-score pixels and rank them. Returns { hotspots, candidateCount }. */
export function rankHotspots(pixels, opts = {}) {
  const { minScore, linkM, maxHotspots } = { ...RANKING, ...opts };
  const scored = scorePixels(pixels);
  const high = scored.filter((p) => p.score >= minScore);
  const clusters = clusterByDistance(high, linkM).map((idxs) => {
    const members = idxs.map((i) => high[i]);
    // Anchor on the actual peak pixel so the marker sits on a real river pixel.
    const peak = members.reduce((a, b) => (b.score > a.score || (b.score === a.score && b.bod > a.bod) ? b : a));
    const mean = (k) => members.reduce((s, m) => s + m[k], 0) / members.length;
    return {
      id: hotspotId(peak.lon, peak.lat),
      lat: peak.lat,
      lon: peak.lon,
      peakScore: peak.score,
      bodPercentile: peak.bodPercentile,
      codPercentile: peak.codPercentile,
      pixelCount: members.length,
      maxBod: Math.max(...members.map((m) => m.bod)),
      maxCod: Math.max(...members.map((m) => m.cod)),
      meanBod: mean("bod"),
      meanCod: mean("cod"),
    };
  });
  clusters.sort(
    (a, b) =>
      b.peakScore - a.peakScore ||
      b.maxBod - a.maxBod ||
      b.maxCod - a.maxCod ||
      (a.id < b.id ? -1 : 1),
  );
  const hotspots = clusters.slice(0, maxHotspots).map((h, i) => ({ ...h, rank: i + 1 }));
  return { hotspots, candidateCount: clusters.length, scoredPixelCount: scored.length, highPixelCount: high.length };
}

const round = (v, d) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

export function roundHotspot(h) {
  return {
    ...h,
    peakScore: round(h.peakScore, 4),
    bodPercentile: round(h.bodPercentile, 4),
    codPercentile: round(h.codPercentile, 4),
    maxBod: round(h.maxBod, 3),
    maxCod: round(h.maxCod, 3),
    meanBod: round(h.meanBod, 3),
    meanCod: round(h.meanCod, 3),
  };
}

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** RGB 0-255 → { h: 0-360, s: 0-1, l: 0-1 } */
export function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === rn) h = ((gn - bn) / d) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: (h * 60 + 360) % 360, s, l };
}

const hueDiff = (a, b) => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

/**
 * JalNetra's class PNGs are drawn with a different palette than the published legend hex
 * values (e.g. legend #91cf60 vs raster rgb(112,217,30)), so exact RGB matching fails.
 * Hue is preserved, so each solid pixel is assigned to the legend class with the nearest hue
 * (lightness only breaks ties). Grey / washed-out pixels are rejected.
 */
export function makeClassMatcher(classes, { maxHueDiff = 40, minSaturation = 0.3 } = {}) {
  const palette = classes
    .map((c) => {
      const rgb = hexToRgb(c.color);
      return rgb ? { ...c, hsl: rgbToHsl(...rgb) } : null;
    })
    .filter(Boolean);
  return (r, g, b) => {
    const px = rgbToHsl(r, g, b);
    if (px.s < minSaturation) return null;
    let best = null;
    let bestScore = Infinity;
    let bestHue = Infinity;
    for (const c of palette) {
      const hd = hueDiff(px.h, c.hsl.h);
      const score = hd + Math.abs(px.l - c.hsl.l) * 30;
      if (score < bestScore) {
        bestScore = score;
        bestHue = hd;
        best = c;
      }
    }
    return best && bestHue <= maxHueDiff ? best : null;
  };
}

function rasterGeometry(raster, lat) {
  const { width, height, bounds } = raster;
  const lonSpan = bounds.east - bounds.west;
  const latSpan = bounds.north - bounds.south;
  return {
    lonSpan,
    latSpan,
    mPerPxX: (lonSpan * M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)) / width,
    mPerPxY: (latSpan * M_PER_DEG_LAT) / height,
  };
}

/**
 * Worst classified pixel within `radiusM` of (lon,lat) on a decoded class raster.
 * raster: { width, height, data (RGBA), bounds:{north,south,east,west}, classes:[{id,name,color}] }
 * Classes are ordered by id ascending = increasing severity (JalNetra legend order).
 * Returns null when no solid classified pixel lies inside the radius — never a default class.
 */
export function classifyAtPoint(raster, lon, lat, radiusM = 40, { minAlpha = 150 } = {}) {
  const { width, height, data, bounds, classes } = raster;
  if (!classes?.length || !width || !height) return null;
  const match = makeClassMatcher(classes);
  const { lonSpan, latSpan, mPerPxX, mPerPxY } = rasterGeometry(raster, lat);
  const px = ((lon - bounds.west) / lonSpan) * width;
  const py = ((bounds.north - lat) / latSpan) * height;
  const rx = Math.ceil(radiusM / mPerPxX);
  const ry = Math.ceil(radiusM / mPerPxY);
  const counts = new Map();
  const byId = new Map(classes.map((c) => [c.id, c]));
  let nearest = null;
  for (let y = Math.max(0, Math.floor(py - ry)); y <= Math.min(height - 1, Math.ceil(py + ry)); y++) {
    for (let x = Math.max(0, Math.floor(px - rx)); x <= Math.min(width - 1, Math.ceil(px + rx)); x++) {
      const dM = Math.hypot((x + 0.5 - px) * mPerPxX, (y + 0.5 - py) * mPerPxY);
      if (dM > radiusM) continue;
      const o = (y * width + x) * 4;
      if (data[o + 3] < minAlpha) continue;
      const cls = match(data[o], data[o + 1], data[o + 2]);
      if (!cls) continue;
      counts.set(cls.id, (counts.get(cls.id) || 0) + 1);
      if (!nearest || dM < nearest.dM) nearest = { id: cls.id, dM };
    }
  }
  if (!counts.size) return null;
  const worstId = [...counts.keys()].sort((a, b) => Number(b) - Number(a))[0];
  const worst = byId.get(worstId);
  return {
    classId: worst.id,
    classLabel: worst.name,
    color: worst.color,
    radiusM,
    classifiedPixels: [...counts.values()].reduce((a, b) => a + b, 0),
    nearestClassifiedM: round(nearest.dM, 1),
    method: "worst class within radius (hue-matched to legend)",
  };
}

/**
 * Hectares per class over the whole raster using the same matcher — used to validate the
 * hue mapping against the API's own per-class areas (ordering must agree).
 */
export function classAreasHa(raster, { minAlpha = 150 } = {}) {
  const { width, height, data, bounds, classes } = raster;
  const match = makeClassMatcher(classes);
  const { mPerPxX, mPerPxY } = rasterGeometry(raster, (bounds.north + bounds.south) / 2);
  const counts = new Map();
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (data[o + 3] < minAlpha) continue;
    const cls = match(data[o], data[o + 1], data[o + 2]);
    if (cls) counts.set(cls.id, (counts.get(cls.id) || 0) + 1);
  }
  const ha = (n) => (n * mPerPxX * mPerPxY) / 1e4;
  return Object.fromEntries(classes.map((c) => [c.id, round(ha(counts.get(c.id) || 0), 3)]));
}

/** True when the class ordering by area is the same in both maps (ignoring zero-area classes). */
export function sameAreaOrdering(a, b) {
  const order = (m) =>
    Object.entries(m)
      .filter(([, v]) => Number(v) > 0)
      .sort((x, y) => Number(y[1]) - Number(x[1]) || Number(x[0]) - Number(y[0]))
      .map(([k]) => k)
      .join(",");
  return order(a) === order(b);
}

/** Display helper: missing numbers stay N/A, never 0. */
export function fmtMgL(v, digits = 2) {
  return finite(v) ? Number(v).toFixed(digits) : "N/A";
}
