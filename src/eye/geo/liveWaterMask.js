/**
 * Permanent / observed water extent for Mithi.
 *
 * Primary (always-on): polygon KML
 *   mula_mutha_river_permanent_water_styled_full.kml
 *   = Merged permanent water (MNDWI 10 m + NDVI fill, gaps closed)
 *
 * Fallback: Sentinel-2 MNDWI GroundOverlay PNG
 *   mithi_river_water_overlay.png / water_depth (1).kml
 *
 * After load, world.js merges a centreline band ∩ river border so canopy /
 * bridge shadows that still look dry get simulated wet (real-life water).
 */
import { localToLonLat, lonLatToLocal } from "./geoReference.js";

/** Always-on permanent water polygons (authoritative footprint). */
export const PERMANENT_WATER_KML_URL = "/data/mithi/permanent_water.kml";
/** Source file kept under src/data + public (same content). */
export const PERMANENT_WATER_SOURCE =
  "mula_mutha_river_permanent_water_styled_full.kml";

/** Preferred public assets written by scripts/polygonize_mithi_water_mask.py */
export const LIVE_WATER_KML_URL = "/data/mithi/mithi_river_water.kml";
export const LIVE_WATER_KML_FALLBACK = "/data/mithi/water_depth_mndwi.kml";
export const LIVE_WATER_PNG_URL = "/data/mithi/mithi_river_water_overlay.png";
export const LIVE_WATER_META_URL = "/data/mithi/live_water_extent.json";
export const LIVE_WATER_POLYGONS_URL = "/data/mithi/mithi_mndwi_water_polygons.geojson";

/** Exact LatLonBox from the uploaded water_depth (1).kml (no pad). */
export const LIVE_WATER_BOUNDS = {
  north: 19.08782672,
  south: 19.04514933,
  east: 72.87929619,
  west: 72.83456075,
};

/** Water area stated in LIVE WATER MITTHI.kml description (hectares). */
export const LIVE_WATER_KML_AREA_HA = 57.770944375323324;

/**
 * Minimum overlay alpha for a pixel to count as water.
 * Calibrated on the uploaded 1497×1428 PNG: α≥77 ≈ 72.98 ha (metadata 72.482 ha).
 * Do not force the area to match by inventing geometry.
 */
export const LIVE_WATER_MIN_ALPHA = 77;

let _promise = null;

/**
 * @returns {Promise<{
 *   available: boolean,
 *   bounds: {north:number,south:number,east:number,west:number},
 *   width: number,
 *   height: number,
 *   mask: Uint8Array|null,
 *   isWaterAtLonLat:(lon:number,lat:number)=>boolean,
 *   isWaterAtLocal:(x:number,z:number)=>boolean,
 *   source: string,
 *   textureUrl: string,
 *   waterPixels?: number,
 *   areaHa?: number,
 * }>}
 */
export function loadLiveWaterMask() {
  if (!_promise) {
    _promise = decode().catch((err) => {
      console.warn("[liveWaterMask] unavailable", err?.message || err);
      _promise = null;
      return empty();
    });
  }
  return _promise;
}

async function decode() {
  let bounds = { ...LIVE_WATER_BOUNDS };
  let kmlAreaHa = LIVE_WATER_KML_AREA_HA;
  try {
    const meta = await fetch(LIVE_WATER_META_URL, { cache: "force-cache" }).then((r) =>
      r.ok ? r.json() : null,
    );
    if (meta?.bounds?.north != null) {
      bounds = {
        north: Number(meta.bounds.north),
        south: Number(meta.bounds.south),
        east: Number(meta.bounds.east),
        west: Number(meta.bounds.west),
      };
    }
    if (Number.isFinite(meta?.kmlAreaHa)) kmlAreaHa = Number(meta.kmlAreaHa);
  } catch {
    /* use LatLonBox defaults from uploaded KML */
  }

  // 1) Preferred: permanent-water polygon KML (always-on footprint).
  const fromPolygons = await decodePermanentWaterPolygons(bounds).catch((err) => {
    console.warn("[liveWaterMask] permanent polygon KML failed — falling back to MNDWI PNG", err?.message || err);
    return null;
  });
  if (fromPolygons?.available) {
    return finalizeMask({
      ...fromPolygons,
      kmlAreaHa: fromPolygons.areaHa ?? kmlAreaHa,
    });
  }

  // 2) Fallback: MNDWI GroundOverlay PNG.
  let blob = null;
  const pngRes = await fetch(`${LIVE_WATER_PNG_URL}?v=mithi-live-water-2026-12-07`, { cache: "force-cache" });
  if (pngRes.ok) {
    blob = await pngRes.blob();
  } else {
    blob =
      (await extractPngFromKml(LIVE_WATER_KML_URL)) ||
      (await extractPngFromKml(LIVE_WATER_KML_FALLBACK));
  }
  if (!blob) throw new Error("Permanent water KML / MNDWI overlay missing");

  const bitmap = await createImageBitmap(blob);
  // Keep native 1497×1428 — do not downsample the authoritative mask.
  const width = Math.max(1, bitmap.width);
  const height = Math.max(1, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  const px = ctx.getImageData(0, 0, width, height).data;
  const mask = new Uint8Array(width * height);
  let waterCount = 0;
  for (let i = 0, p = 0; i < mask.length; i++, p += 4) {
    if (isLiveWaterPixel(px[p], px[p + 1], px[p + 2], px[p + 3])) {
      mask[i] = 1;
      waterCount++;
    }
  }

  // Drop tiny disconnected speckles only — keep genuine disconnected water bodies.
  const cleaned = removeSpeckles(mask, width, height, minSpecklePixels(bounds, width, height));
  waterCount = 0;
  for (let i = 0; i < cleaned.length; i++) if (cleaned[i]) waterCount++;

  return finalizeMask({
    bounds,
    width,
    height,
    mask: cleaned,
    waterCount,
    source: "LIVE WATER MITTHI.kml → mithi_river_water_overlay.png",
    textureUrl: LIVE_WATER_PNG_URL,
    kmlAreaHa,
  });
}

/**
 * Rasterize permanent-water polygons from KML into the same mask interface
 * used by live water surface / DTM carve / water-fill volume.
 */
async function decodePermanentWaterPolygons(fallbackBounds) {
  const res = await fetch(`${PERMANENT_WATER_KML_URL}?v=perm-water-2026-12-15-ponds`, {
    cache: "force-cache",
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  const polygons = parseKmlPolygons(text);
  if (!polygons.length) throw new Error("no polygons in permanent water KML");

  let north = -Infinity;
  let south = Infinity;
  let east = -Infinity;
  let west = Infinity;
  for (const poly of polygons) {
    for (const [lon, lat] of poly.outer) {
      if (lon > east) east = lon;
      if (lon < west) west = lon;
      if (lat > north) north = lat;
      if (lat < south) south = lat;
    }
  }
  // Keep within known Mithi AOI so DTM / chainage stay aligned.
  const bounds = {
    north: Math.min(fallbackBounds.north, north + 0.00015),
    south: Math.max(fallbackBounds.south, south - 0.00015),
    east: Math.min(fallbackBounds.east, east + 0.00015),
    west: Math.max(fallbackBounds.west, west - 0.00015),
  };

  const midLat = ((bounds.north + bounds.south) * 0.5 * Math.PI) / 180;
  const mPerPx = 2.5;
  const width = Math.max(
    256,
    Math.round(((bounds.east - bounds.west) * 111320 * Math.cos(midLat)) / mPerPx),
  );
  const height = Math.max(
    256,
    Math.round(((bounds.north - bounds.south) * 110540) / mPerPx),
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("canvas unavailable");
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = "#fff";
  const toPx = (lon, lat) => [
    ((lon - bounds.west) / Math.max(1e-12, bounds.east - bounds.west)) * width,
    ((bounds.north - lat) / Math.max(1e-12, bounds.north - bounds.south)) * height,
  ];

  for (const poly of polygons) {
    ctx.beginPath();
    poly.outer.forEach(([lon, lat], i) => {
      const [u, v] = toPx(lon, lat);
      if (i) ctx.lineTo(u, v);
      else ctx.moveTo(u, v);
    });
    ctx.closePath();
    for (const hole of poly.holes || []) {
      hole.forEach(([lon, lat], i) => {
        const [u, v] = toPx(lon, lat);
        if (i) ctx.lineTo(u, v);
        else ctx.moveTo(u, v);
      });
      ctx.closePath();
    }
    // evenodd so innerBoundaryIs holes stay dry.
    ctx.fill("evenodd");
  }

  const px = ctx.getImageData(0, 0, width, height).data;
  const mask = new Uint8Array(width * height);
  let waterCount = 0;
  for (let i = 0, p = 3; i < mask.length; i++, p += 4) {
    if (px[p] >= 128) {
      mask[i] = 1;
      waterCount++;
    }
  }
  if (waterCount < 64) throw new Error("permanent water raster empty");

  const cleaned = removeSpeckles(mask, width, height, minSpecklePixels(bounds, width, height));
  waterCount = 0;
  for (let i = 0; i < cleaned.length; i++) if (cleaned[i]) waterCount++;

  return {
    available: waterCount > 0,
    bounds,
    width,
    height,
    mask: cleaned,
    waterCount,
    source: PERMANENT_WATER_SOURCE,
    textureUrl: PERMANENT_WATER_KML_URL,
    polygonCount: polygons.length,
  };
}

function parseKmlPolygons(text) {
  const out = [];
  const polyRe = /<Polygon\b[^>]*>([\s\S]*?)<\/Polygon>/gi;
  let m;
  while ((m = polyRe.exec(text))) {
    const body = m[1];
    const outer = extractBoundaryRing(body, "outerBoundaryIs");
    if (!outer || outer.length < 3) continue;
    const holes = [];
    const holeRe = /<innerBoundaryIs\b[^>]*>([\s\S]*?)<\/innerBoundaryIs>/gi;
    let hm;
    while ((hm = holeRe.exec(body))) {
      const ring = extractCoordinates(hm[1]);
      if (ring.length >= 3) holes.push(ring);
    }
    out.push({ outer, holes });
  }
  return out;
}

function extractBoundaryRing(body, tag) {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = body.match(re);
  return m ? extractCoordinates(m[1]) : [];
}

function extractCoordinates(fragment) {
  const m = fragment.match(/<coordinates\b[^>]*>([\s\S]*?)<\/coordinates>/i);
  if (!m) return [];
  const ring = [];
  for (const tok of m[1].trim().split(/\s+/)) {
    if (!tok) continue;
    const parts = tok.split(",");
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    ring.push([lon, lat]);
  }
  return ring;
}

function finalizeMask({
  bounds,
  width,
  height,
  mask,
  waterCount,
  source,
  textureUrl,
  kmlAreaHa,
  polygonCount,
}) {
  const cleaned = mask;
  const midLat = ((bounds.north + bounds.south) * 0.5 * Math.PI) / 180;
  const boxM2 =
    Math.abs(bounds.east - bounds.west) *
    111320 *
    Math.cos(midLat) *
    Math.abs(bounds.north - bounds.south) *
    110540;
  const areaHa = (boxM2 * waterCount) / Math.max(1, cleaned.length) / 10000;

  const { north, south, east, west } = bounds;
  const isWaterAtLonLat = (lon, lat) => {
    if (!(lon >= west && lon <= east && lat >= south && lat <= north)) return false;
    const u = (lon - west) / Math.max(1e-12, east - west);
    const v = (north - lat) / Math.max(1e-12, north - south);
    const ix = Math.max(0, Math.min(width - 1, Math.floor(u * width)));
    const iy = Math.max(0, Math.min(height - 1, Math.floor(v * height)));
    return cleaned[iy * width + ix] === 1;
  };
  const isWaterAtLocal = (x, z) => {
    try {
      const ll = localToLonLat(x, z);
      return isWaterAtLonLat(ll.lon, ll.lat);
    } catch {
      return false;
    }
  };

  console.info("[liveWaterMask] ready", {
    grid: `${width}x${height}`,
    waterPixels: waterCount,
    areaHa: Number(areaHa.toFixed(2)),
    kmlAreaHa,
    polygonCount: polygonCount || null,
    coveragePct: Number(((100 * waterCount) / Math.max(1, cleaned.length)).toFixed(2)),
    bounds,
    source,
  });

  return {
    available: waterCount > 0,
    bounds,
    width,
    height,
    mask: cleaned,
    /** Frozen copy of KML/observed wet cells — later centreline/bridge fills are “simulated”. */
    kmlMask: Uint8Array.from(cleaned),
    isWaterAtLonLat,
    isWaterAtLocal,
    source,
    textureUrl: textureUrl || PERMANENT_WATER_KML_URL,
    waterPixels: waterCount,
    areaHa,
    kmlAreaHa,
    polygonCount: polygonCount || 0,
  };
}

async function extractPngFromKml(url) {
  const res = await fetch(url, { cache: "force-cache" });
  if (!res.ok) return null;
  const text = await res.text();
  const m = text.match(/data:image\/png;base64,([A-Za-z0-9+/=\s]+)/i);
  if (!m) return null;
  const bin = atob(m[1].replace(/\s+/g, ""));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: "image/png" });
}

/**
 * Solid MNDWI water only — reject near-transparent fringe that inflated older
 * footprints (~188 ha). Threshold matches scripts/polygonize_mithi_water_mask.py.
 */
function isLiveWaterPixel(r, g, b, a) {
  if (a < LIVE_WATER_MIN_ALPHA) return false;
  if (b >= 180 && r <= 40 && g <= 60) return true;
  if (b > 120 && b >= r + 40 && b >= g + 30) return true;
  return false;
}

/** Drop components smaller than ~400 m² (noise). Keep real disconnected ponds. */
function minSpecklePixels(bounds, width, height) {
  const midLat = ((bounds.north + bounds.south) * 0.5 * Math.PI) / 180;
  const boxM2 =
    Math.abs(bounds.east - bounds.west) *
    111320 *
    Math.cos(midLat) *
    Math.abs(bounds.north - bounds.south) *
    110540;
  const pxM2 = boxM2 / Math.max(1, width * height);
  return Math.max(8, Math.round(400 / Math.max(1, pxM2)));
}

function removeSpeckles(src, width, height, minPixels) {
  const out = new Uint8Array(src.length);
  const seen = new Uint8Array(src.length);
  const stack = [];
  for (let i = 0; i < src.length; i++) {
    if (!src[i] || seen[i]) continue;
    stack.length = 0;
    stack.push(i);
    seen[i] = 1;
    const comp = [];
    while (stack.length) {
      const cur = stack.pop();
      comp.push(cur);
      const x = cur % width;
      const y = (cur / width) | 0;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const ni = ny * width + nx;
        if (!src[ni] || seen[ni]) continue;
        seen[ni] = 1;
        stack.push(ni);
      }
    }
    if (comp.length < minPixels) continue;
    for (const id of comp) out[id] = 1;
  }
  return out;
}

function empty() {
  return {
    available: false,
    bounds: { ...LIVE_WATER_BOUNDS },
    width: 0,
    height: 0,
    mask: null,
    kmlMask: null,
    isWaterAtLonLat: () => false,
    isWaterAtLocal: () => false,
    source: "UNAVAILABLE",
    textureUrl: LIVE_WATER_PNG_URL,
  };
}


/**
 * Mahim Creek / Western Railway lagoon (Google Earth): permanent-water KML is thin
 * here while OSM (and real life) show a wide water basin around the mangrove island.
 * Paint OSM∖KML inside this mouth basin as simulated water (light tint).
 */
export const MAHIM_LAGOON_SIM_BASIN = Object.freeze({
  west: 72.844,
  east: 72.8545,
  south: 19.0465,
  north: 19.0555,
});

/** I-Block BKC / Dharavi mangrove creeks + ponds (Google Earth dark water under canopy). */
export const BKC_MANGROVE_POND_BASIN = Object.freeze({
  west: 72.852,
  east: 72.868,
  south: 19.048,
  north: 19.062,
});

/** Basins where OSM∖KML water should paint as simulated permanent water. */
export const OSM_WATER_GAP_BASINS = Object.freeze([
  MAHIM_LAGOON_SIM_BASIN,
  BKC_MANGROVE_POND_BASIN,
]);

const _osmGapMergedKeys = new Set();
/**
 * Fill dry permanent-mask cells that OSM marks as water inside mouth / mangrove basins.
 * Keeps kmlMask frozen so the shader tints these as simulated (pale cyan).
 * @param {{mask:Uint8Array|null,width:number,height:number,bounds:object,kmlMask?:Uint8Array|null,available?:boolean}} m
 * @param {{isWaterAtLonLat?:(lon:number,lat:number)=>boolean}|null} osmWater
 * @param {{basin?:{west:number,east:number,south:number,north:number}, basins?:{west:number,east:number,south:number,north:number}[]}} [opts]
 * @returns {number} pixels added
 */
export function mergeOsmWaterGapsAsSimulated(m, osmWater, opts = {}) {
  if (!m?.available || !m.mask || !osmWater?.isWaterAtLonLat) return 0;
  const { width, height, bounds } = m;
  if (!width || !height || !bounds) return 0;

  const basins = opts.basins
    ? opts.basins
    : opts.basin
      ? [opts.basin]
      : OSM_WATER_GAP_BASINS;

  if (!m.kmlMask || m.kmlMask.length !== m.mask.length) {
    m.kmlMask = Uint8Array.from(m.mask);
  }

  let added = 0;
  for (const basin of basins) {
    if (!basin) continue;
    const key = `${basin.west},${basin.east},${basin.south},${basin.north}`;
    if (_osmGapMergedKeys.has(key)) continue;
    _osmGapMergedKeys.add(key);

    const west = Math.max(bounds.west, basin.west);
    const east = Math.min(bounds.east, basin.east);
    const south = Math.max(bounds.south, basin.south);
    const north = Math.min(bounds.north, basin.north);
    if (!(east > west && north > south)) continue;

    const x0 = Math.max(0, Math.floor(((west - bounds.west) / Math.max(1e-12, bounds.east - bounds.west)) * width));
    const x1 = Math.min(width - 1, Math.ceil(((east - bounds.west) / Math.max(1e-12, bounds.east - bounds.west)) * width));
    const y0 = Math.max(0, Math.floor(((bounds.north - north) / Math.max(1e-12, bounds.north - bounds.south)) * height));
    const y1 = Math.min(height - 1, Math.ceil(((bounds.north - south) / Math.max(1e-12, bounds.north - bounds.south)) * height));

    let basinAdded = 0;
    for (let py = y0; py <= y1; py++) {
      const lat = bounds.north - ((py + 0.5) / height) * (bounds.north - bounds.south);
      for (let px = x0; px <= x1; px++) {
        const i = py * width + px;
        if (m.mask[i]) continue;
        const lon = bounds.west + ((px + 0.5) / width) * (bounds.east - bounds.west);
        if (!osmWater.isWaterAtLonLat(lon, lat)) continue;
        m.mask[i] = 1;
        basinAdded++;
      }
    }
    added += basinAdded;
    if (basinAdded) {
      console.info("[liveWaterMask] OSM water gaps → simulated", {
        added: basinAdded,
        basin: { west, east, south, north },
      });
    }
  }

  if (added) {
    m.waterPixels = (m.waterPixels || 0) + added;
    m.simulatedPixels = (m.simulatedPixels || 0) + added;
  }
  return added;
}

/**
 * Punch OSM wetland / wood / mangrove landuse out of the permanent-water mask
 * so BKC G-Block and Sion–Bandra flats stay dry land (trees only — no cyan sheet).
 * Safe to call more than once (idempotent).
 * @param {{mask:Uint8Array|null,width:number,height:number,bounds:object,available?:boolean,waterPixels?:number}} m
 * @param {{coordinates?:number[][],natural?:string,wetland?:string,landuse?:string,name?:string}[]} landuse
 * @returns {number} pixels cleared
 */
export function carveMangroveLandFromWaterMask(m, landuse) {
  if (!m?.available || !m.mask || !Array.isArray(landuse) || !landuse.length) {
    return 0;
  }
  const { width, height, bounds } = m;
  if (!width || !height || !bounds) return 0;

  const polys = landuse.filter((lu) => {
    const natural = String(lu.natural || "");
    const wetland = String(lu.wetland || "");
    const land = String(lu.landuse || "");
    const leisure = String(lu.leisure || "");
    const name = String(lu.name || "");
    return (
      wetland === "mangrove" ||
      /mangrove|nature park/i.test(name) ||
      natural === "wetland" ||
      natural === "wood" ||
      land === "forest" ||
      land === "orchard" ||
      leisure === "park" ||
      leisure === "nature_reserve" ||
      leisure === "garden"
    );
  });
  if (!polys.length) return 0;

  const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
  if (!canvas) return 0;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return 0;

  const toPx = (lon, lat) => [
    ((lon - bounds.west) / Math.max(1e-12, bounds.east - bounds.west)) * width,
    ((bounds.north - lat) / Math.max(1e-12, bounds.north - bounds.south)) * height,
  ];

  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#fff";
  // Tight edge only — fat expand was eating real channel water from the permanent-water KML.
  // Satellite / MNDWI footprint must stay; carve flats, not the river.
  const edgePx = Math.max(1, Math.min(3, Math.round(width / 900)));
  ctx.lineWidth = edgePx * 2;
  ctx.lineJoin = "round";
  for (const lu of polys) {
    const coords = lu.coordinates || [];
    if (coords.length < 3) continue;
    ctx.beginPath();
    coords.forEach(([lon, lat], i) => {
      const [u, v] = toPx(lon, lat);
      if (i) ctx.lineTo(u, v);
      else ctx.moveTo(u, v);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  const px = ctx.getImageData(0, 0, width, height).data;
  const kml = m.kmlMask && m.kmlMask.length === m.mask.length ? m.kmlMask : null;
  let cleared = 0;
  let keptPonds = 0;
  for (let i = 0, k = 3; i < m.mask.length; i++, k += 4) {
    if (px[k] < 128 || !m.mask[i]) continue;
    // Keep observed permanent-water ponds / creeks inside mangrove (Google Earth).
    if (kml && kml[i]) {
      keptPonds++;
      continue;
    }
    m.mask[i] = 0;
    cleared++;
  }
  if (cleared || keptPonds) {
    m.waterPixels = Math.max(0, (m.waterPixels || 0) - cleared);
    console.info("[liveWaterMask] carved mangrove/wood land from water sheet", {
      cleared,
      keptPermanentPonds: keptPonds,
      polys: polys.length,
    });
  }
  return cleared;
}

/**
 * Punch CSIA airfield pavement + SE peninsula tip dry so the Mithi wraps the
 * rounded airport corner like satellite (water must not flood the tip).
 * @param {{mask:Uint8Array|null,width:number,height:number,bounds:object,available?:boolean,waterPixels?:number}} m
 * @param {{vertices?:{lon?:number,lat?:number}[],aeroway?:string,widthM?:number}[]} aeroway
 * @param {{vertices?:{lon?:number,lat?:number}[],landuse?:string,natural?:string}[]} [green]
 * @returns {number} pixels cleared
 */
export function carveAerowayLandFromWaterMask(m, aeroway = [], green = []) {
  if (!m?.available || !m.mask) return 0;
  const { width, height, bounds } = m;
  if (!width || !height || !bounds) return 0;

  const canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
  if (!canvas) return 0;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return 0;

  const toPx = (lon, lat) => [
    ((lon - bounds.west) / Math.max(1e-12, bounds.east - bounds.west)) * width,
    ((bounds.north - lat) / Math.max(1e-12, bounds.north - bounds.south)) * height,
  ];
  const mPerPxX =
    ((bounds.east - bounds.west) * 111320 * Math.cos((((bounds.north + bounds.south) / 2) * Math.PI) / 180)) /
    Math.max(1, width);
  const mPerPxY = ((bounds.north - bounds.south) * 110540) / Math.max(1, height);
  const mPerPx = Math.max(0.5, (mPerPxX + mPerPxY) * 0.5);

  ctx.fillStyle = "#fff";
  ctx.strokeStyle = "#fff";
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  for (const f of aeroway || []) {
    const verts = f.vertices || [];
    const pts = verts
      .map((v) => (Number.isFinite(v?.lon) && Number.isFinite(v?.lat) ? toPx(v.lon, v.lat) : null))
      .filter(Boolean);
    if (pts.length < 2) continue;
    const kind = String(f.aeroway || "").toLowerCase();
    const wM =
      kind === "runway"
        ? Math.max(55, Number(f.widthM) || 60)
        : kind === "apron"
          ? Math.max(40, Number(f.widthM) || 40)
          : Math.max(28, Number(f.widthM) || 26);
    ctx.lineWidth = Math.max(2, (wM * 1.35) / mPerPx);
    if (kind === "apron" && pts.length >= 3) {
      ctx.beginPath();
      pts.forEach(([u, v], i) => (i ? ctx.lineTo(u, v) : ctx.moveTo(u, v)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      continue;
    }
    ctx.beginPath();
    pts.forEach(([u, v], i) => (i ? ctx.lineTo(u, v) : ctx.moveTo(u, v)));
    ctx.stroke();
  }

  const SE = { west: 72.8742, east: 72.8786, south: 19.0794, north: 19.0854 };
  for (const g of green || []) {
    const lu = String(g.landuse || g.natural || "").toLowerCase();
    if (lu && !/grass|meadow|scrub|farmland/.test(lu)) continue;
    const verts = g.vertices || [];
    const pts = verts
      .map((v) => (Number.isFinite(v?.lon) && Number.isFinite(v?.lat) ? [v.lon, v.lat] : null))
      .filter(Boolean);
    if (pts.length < 3) continue;
    const midLon = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const midLat = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    if (midLon < SE.west || midLon > SE.east || midLat < SE.south || midLat > SE.north) continue;
    ctx.lineWidth = Math.max(2, 12 / mPerPx);
    ctx.beginPath();
    pts.forEach(([lon, lat], i) => {
      const [u, v] = toPx(lon, lat);
      if (i) ctx.lineTo(u, v);
      else ctx.moveTo(u, v);
    });
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  const tipRing = [
    [72.8752, 19.08195],
    [72.87585, 19.08115],
    [72.87642, 19.08079],
    [72.87661, 19.08074],
    [72.8769, 19.0808],
    [72.87712, 19.08114],
    [72.8771, 19.08135],
    [72.87699, 19.08158],
    [72.87667, 19.08217],
    [72.87621, 19.08294],
    [72.87555, 19.08315],
    [72.87495, 19.0827],
    [72.87485, 19.08215],
    [72.8752, 19.08195],
  ];
  ctx.lineWidth = Math.max(2, 18 / mPerPx);
  ctx.beginPath();
  tipRing.forEach(([lon, lat], i) => {
    const [u, v] = toPx(lon, lat);
    if (i) ctx.lineTo(u, v);
    else ctx.moveTo(u, v);
  });
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  const px = ctx.getImageData(0, 0, width, height).data;
  let cleared = 0;
  for (let i = 0, k = 3; i < m.mask.length; i++, k += 4) {
    if (px[k] < 128 || !m.mask[i]) continue;
    m.mask[i] = 0;
    cleared++;
  }
  if (cleared) {
    m.waterPixels = Math.max(0, (m.waterPixels || 0) - cleared);
    console.info("[liveWaterMask] carved CSIA aeroway / SE tip from water", {
      cleared,
      aeroway: (aeroway || []).length,
    });
  }
  return cleared;
}

/**
 * Wherever densified mangrove stems sit, punch the water mask dry so the twin
 * never paints a cyan sheet over the BKC / Dharavi tree carpet.
 * @param {{mask:Uint8Array|null,width:number,height:number,bounds:object,available?:boolean,waterPixels?:number}} m
 * @param {{lon:number,lat:number,from_mangrove_polygon?:boolean,wetland?:string,natural?:string}[]} trees
 * @param {{radiusM?:number}} [opts]
 */
export function carveMangroveTreePointsFromWaterMask(m, trees, opts = {}) {
  if (!m?.available || !m.mask || !Array.isArray(trees) || !trees.length) return 0;
  const { width, height, bounds } = m;
  if (!width || !height || !bounds) return 0;

  const midLat = ((bounds.north + bounds.south) * 0.5 * Math.PI) / 180;
  const mPerPxLon =
    (Math.abs(bounds.east - bounds.west) * 111320 * Math.cos(midLat)) / Math.max(1, width);
  const mPerPxLat = (Math.abs(bounds.north - bounds.south) * 110540) / Math.max(1, height);
  const radiusM = Number(opts.radiusM) > 0 ? Number(opts.radiusM) : 7;
  const rPx = Math.max(2, Math.ceil(radiusM / Math.max(0.4, Math.min(mPerPxLon, mPerPxLat))));
  const r2 = rPx * rPx;

  let cleared = 0;
  for (const t of trees) {
    const mangrove =
      !!t.from_mangrove_polygon ||
      t.wetland === "mangrove" ||
      t.natural === "wetland";
    if (!mangrove) continue;
    const lon = Number(t.lon);
    const lat = Number(t.lat);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lon < bounds.west || lon > bounds.east || lat < bounds.south || lat > bounds.north) {
      continue;
    }
    const cx = Math.floor(((lon - bounds.west) / Math.max(1e-12, bounds.east - bounds.west)) * width);
    const cy = Math.floor(
      ((bounds.north - lat) / Math.max(1e-12, bounds.north - bounds.south)) * height,
    );
    for (let dy = -rPx; dy <= rPx; dy++) {
      for (let dx = -rPx; dx <= rPx; dx++) {
        if (dx * dx + dy * dy > r2) continue;
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const i = y * width + x;
        if (!m.mask[i]) continue;
        // Never punch observed permanent-water ponds under mangrove stems.
        if (m.kmlMask && m.kmlMask.length === m.mask.length && m.kmlMask[i]) continue;
        m.mask[i] = 0;
        cleared++;
      }
    }
  }
  if (cleared) {
    m.waterPixels = Math.max(0, (m.waterPixels || 0) - cleared);
    console.info("[liveWaterMask] carved dry disks at mangrove tree stems", {
      cleared,
      radiusM,
      rPx,
    });
  }
  return cleared;
}

/**
 * Put every observed permanent-water KML pixel back (channel + mangrove ponds).
 * Call after mangrove carve so satellite ponds are not lost.
 * @returns {number} pixels restored
 */
export function restoreAllPermanentWaterFromKml(m) {
  if (!m?.available || !m.mask || !m.kmlMask || m.kmlMask.length !== m.mask.length) return 0;
  let restored = 0;
  for (let i = 0; i < m.mask.length; i++) {
    if (!m.kmlMask[i] || m.mask[i]) continue;
    m.mask[i] = 1;
    restored++;
  }
  if (restored) {
    m.waterPixels = (m.waterPixels || 0) + restored;
    console.info("[liveWaterMask] restored all permanent-water KML cells", { restored });
  }
  return restored;
}

/**
 * After mangrove carve, put permanent-water KML back along the river channel so
 * the sheet matches satellite / MNDWI width (carve must not eat the channel).
 * @param {{mask:Uint8Array|null,kmlMask?:Uint8Array|null,width:number,height:number,bounds:object,available?:boolean,waterPixels?:number}} m
 * @param {{x:number,z:number,halfWidth?:number,wetHalfLeft?:number,wetHalfRight?:number,flowX?:number,flowZ?:number}[]} stations
 * @param {{shrinkM?:number,maxHalfM?:number}} [opts]
 * @returns {number} pixels restored
 */
export function restorePermanentWaterInChannel(m, stations, opts = {}) {
  if (!m?.available || !m.mask || !m.kmlMask || m.kmlMask.length !== m.mask.length) return 0;
  if (!Array.isArray(stations) || stations.length < 2) return 0;
  const { width, height, bounds } = m;
  if (!width || !height || !bounds) return 0;

  const shrinkM = Number.isFinite(opts.shrinkM) ? opts.shrinkM : 2;
  const maxHalfM = Number.isFinite(opts.maxHalfM) ? opts.maxHalfM : 160;

  const cell = 80;
  const bins = new Map();
  const key = (cx, cz) => `${cx}:${cz}`;
  stations.forEach((s, idx) => {
    const cx = Math.floor(s.x / cell);
    const cz = Math.floor(s.z / cell);
    const k = key(cx, cz);
    if (!bins.has(k)) bins.set(k, []);
    bins.get(k).push(idx);
  });
  const nearest = (x, z) => {
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    let best = stations[0];
    let bestD = Infinity;
    for (let r = 0; r <= 4; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (r > 0 && Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const bucket = bins.get(key(cx + dx, cz + dz));
          if (!bucket) continue;
          for (const idx of bucket) {
            const s = stations[idx];
            const d = (s.x - x) ** 2 + (s.z - z) ** 2;
            if (d < bestD) {
              bestD = d;
              best = s;
            }
          }
        }
      }
      if (bestD < (cell * (r + 0.5)) ** 2) break;
    }
    return best;
  };

  let restored = 0;
  for (let py = 0; py < height; py++) {
    const lat = bounds.north - ((py + 0.5) / height) * (bounds.north - bounds.south);
    for (let px = 0; px < width; px++) {
      const i = py * width + px;
      if (!m.kmlMask[i] || m.mask[i]) continue;
      const lon = bounds.west + ((px + 0.5) / width) * (bounds.east - bounds.west);
      let local;
      try {
        local = lonLatToLocal(lon, lat);
      } catch {
        continue;
      }
      if (!local) continue;
      const st = nearest(local.x, local.z);
      const fx = st.flowX || 1;
      const fz = st.flowZ || 0;
      const side = (local.x - st.x) * -fz + (local.z - st.z) * fx;
      const halfL = Math.max(8, Number(st.wetHalfLeft ?? st.halfWidth) || 20);
      const halfR = Math.max(8, Number(st.wetHalfRight ?? st.halfWidth) || 20);
      const half = Math.min(maxHalfM, Math.max(0, (side >= 0 ? halfR : halfL) - shrinkM));
      if (Math.abs(side) > half) continue;
      m.mask[i] = 1;
      restored++;
    }
  }
  if (restored) {
    m.waterPixels = (m.waterPixels || 0) + restored;
    console.info("[liveWaterMask] restored permanent-water KML inside channel", {
      restored,
      shrinkM,
      maxHalfM,
    });
  }
  return restored;
}

/**
 * Soft outer bound only — clear water far outside fitted wet banks.
 * Do NOT use a tight maxHalf: that thins permanent-water KML away from satellite.
 * Mangrove flats are cleared by carveMangrove* (not by this clip).
 * @param {{mask:Uint8Array|null,width:number,height:number,bounds:object,available?:boolean,waterPixels?:number,kmlMask?:Uint8Array|null}} m
 * @param {{x:number,z:number,halfWidth?:number,wetHalfLeft?:number,wetHalfRight?:number,flowX?:number,flowZ?:number}[]} stations
 * @param {{padM?:number,maxHalfM?:number}} [opts]
 * @returns {number} pixels cleared
 */
export function clipWaterMaskToRiverChannel(m, stations, opts = {}) {
  if (!m?.available || !m.mask || !Array.isArray(stations) || stations.length < 2) return 0;
  const { width, height, bounds } = m;
  if (!width || !height || !bounds) return 0;

  // Defaults preserve permanent-water / satellite channel width (wide BKC–Mahim basin).
  const padM = Number.isFinite(opts.padM) ? opts.padM : 18;
  const maxHalfM = Number.isFinite(opts.maxHalfM) ? opts.maxHalfM : 140;

  // Coarse spatial hash — only wet pixels are tested.
  const cell = 80;
  const bins = new Map();
  const key = (cx, cz) => `${cx}:${cz}`;
  stations.forEach((s, idx) => {
    const cx = Math.floor(s.x / cell);
    const cz = Math.floor(s.z / cell);
    const k = key(cx, cz);
    if (!bins.has(k)) bins.set(k, []);
    bins.get(k).push(idx);
  });
  const nearest = (x, z) => {
    const cx = Math.floor(x / cell);
    const cz = Math.floor(z / cell);
    let best = stations[0];
    let bestD = Infinity;
    for (let r = 0; r <= 4; r++) {
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          if (r > 0 && Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const bucket = bins.get(key(cx + dx, cz + dz));
          if (!bucket) continue;
          for (const idx of bucket) {
            const s = stations[idx];
            const d = (s.x - x) ** 2 + (s.z - z) ** 2;
            if (d < bestD) {
              bestD = d;
              best = s;
            }
          }
        }
      }
      if (bestD < (cell * (r + 0.5)) ** 2) break;
    }
    return best;
  };

  let cleared = 0;
  for (let py = 0; py < height; py++) {
    const lat = bounds.north - ((py + 0.5) / height) * (bounds.north - bounds.south);
    for (let px = 0; px < width; px++) {
      const i = py * width + px;
      if (!m.mask[i]) continue;
      const lon = bounds.west + ((px + 0.5) / width) * (bounds.east - bounds.west);
      let local;
      try {
        local = lonLatToLocal(lon, lat);
      } catch {
        continue;
      }
      if (!local) continue;
      const st = nearest(local.x, local.z);
      const fx = st.flowX || 1;
      const fz = st.flowZ || 0;
      const side = (local.x - st.x) * -fz + (local.z - st.z) * fx;
      const halfL = Math.max(8, Number(st.wetHalfLeft ?? st.halfWidth) || 20);
      const halfR = Math.max(8, Number(st.wetHalfRight ?? st.halfWidth) || 20);
      const half = Math.min(maxHalfM, (side >= 0 ? halfR : halfL) + padM);
      if (Math.abs(side) <= half) continue;
      // Keep observed permanent-water ponds/creeks even when far from centreline
      // (I-Block / Dharavi mangrove water in Google Earth).
      if (m.kmlMask && m.kmlMask.length === m.mask.length && m.kmlMask[i]) continue;
      m.mask[i] = 0;
      cleared++;
    }
  }
  if (cleared) {
    m.waterPixels = Math.max(0, (m.waterPixels || 0) - cleared);
    console.info("[liveWaterMask] clipped water far outside channel banks", {
      cleared,
      padM,
      maxHalfM,
    });
  }
  return cleared;
}

let _ringMerged = false;
/**
 * The MNDWI footprint misses water under mangrove canopy (centreline dry over ~1.5 km of the
 * reaches at 1000–2500 m and 5500–6500 m). Fill a centreline band (clipped to the surveyed river border) into the mask
 * (in place) so water, terrain carve and depth all treat the whole channel as river.
 * @param {{mask:Uint8Array|null,width:number,height:number,bounds:object}} m
 * @param {{lon:number,lat:number}[]} ring river border polygon (WGS84)
 * @returns {number} pixels added
 */
export function mergeChannelRingIntoMask(m, ring, stations = []) {
  if (_ringMerged || !m?.available || !m.mask || !Array.isArray(ring) || ring.length < 3) return 0;
  if (typeof document === "undefined") return 0;
  const { width, height, bounds } = m;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return 0;
  const toPx = (lon, lat) => [
    ((lon - bounds.west) / (bounds.east - bounds.west)) * width,
    ((bounds.north - lat) / (bounds.north - bounds.south)) * height,
  ];
  const mPerPx =
    (Math.abs(bounds.east - bounds.west) * 111320 * Math.cos((((bounds.north + bounds.south) / 2) * Math.PI) / 180)) /
    width;
  // 1) A narrow band along the river centreline (corridor half-width) — NOT the whole border
  //    polygon, which also covers the wide mangrove flats that must stay vegetated land.
  ctx.strokeStyle = "#fff";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  let prev = null;
  for (const st of stations) {
    let ll;
    try {
      ll = localToLonLat(st.x, st.z);
    } catch {
      ll = null;
    }
    if (!ll) continue;
    const pt = toPx(ll.lon, ll.lat);
    if (prev) {
      ctx.lineWidth = Math.max(2, (2 * Math.max(8, Number(st.halfWidth) || 20)) / mPerPx);
      ctx.beginPath();
      ctx.moveTo(prev[0], prev[1]);
      ctx.lineTo(pt[0], pt[1]);
      ctx.stroke();
    }
    prev = pt;
  }
  // 2) Keep only where that band lies inside the surveyed river border.
  ctx.globalCompositeOperation = "destination-in";
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ring.forEach((c, i) => {
    const [u, v] = toPx(c.lon, c.lat);
    if (i) ctx.lineTo(u, v);
    else ctx.moveTo(u, v);
  });
  ctx.closePath();
  ctx.fill();
  ctx.globalCompositeOperation = "source-over";
  const px = ctx.getImageData(0, 0, width, height).data;
  let added = 0;
  // Keep kmlMask frozen; only paint wet into mask so callers can tint simulated cells.
  if (!m.kmlMask || m.kmlMask.length !== m.mask.length) {
    m.kmlMask = Uint8Array.from(m.mask);
  }
  for (let i = 0, k = 3; i < m.mask.length; i++, k += 4) {
    if (px[k] >= 128 && !m.mask[i]) {
      m.mask[i] = 1;
      added++;
    }
  }
  _ringMerged = true;
  m.waterPixels = (m.waterPixels || 0) + added;
  console.info("[liveWaterMask] merged centreline band ∩ river border (simulated tint)", { added });
  return added;
}
