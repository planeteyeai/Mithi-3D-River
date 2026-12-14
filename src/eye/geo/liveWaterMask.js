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
import { localToLonLat } from "./geoReference.js";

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
  const res = await fetch(`${PERMANENT_WATER_KML_URL}?v=perm-water-2026-12-14`, {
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

let _osmGapMerged = false;
/**
 * Fill dry permanent-mask cells that OSM marks as water inside a mouth basin.
 * Keeps kmlMask frozen so the shader tints these as simulated (pale cyan).
 * @param {{mask:Uint8Array|null,width:number,height:number,bounds:object,kmlMask?:Uint8Array|null,available?:boolean}} m
 * @param {{isWaterAtLonLat?:(lon:number,lat:number)=>boolean}|null} osmWater
 * @param {{basin?:{west:number,east:number,south:number,north:number}}} [opts]
 * @returns {number} pixels added
 */
export function mergeOsmWaterGapsAsSimulated(m, osmWater, opts = {}) {
  if (_osmGapMerged || !m?.available || !m.mask || !osmWater?.isWaterAtLonLat) return 0;
  const { width, height, bounds } = m;
  if (!width || !height || !bounds) return 0;
  const basin = opts.basin || MAHIM_LAGOON_SIM_BASIN;
  const west = Math.max(bounds.west, basin.west);
  const east = Math.min(bounds.east, basin.east);
  const south = Math.max(bounds.south, basin.south);
  const north = Math.min(bounds.north, basin.north);
  if (!(east > west && north > south)) return 0;

  if (!m.kmlMask || m.kmlMask.length !== m.mask.length) {
    m.kmlMask = Uint8Array.from(m.mask);
  }

  const x0 = Math.max(0, Math.floor(((west - bounds.west) / Math.max(1e-12, bounds.east - bounds.west)) * width));
  const x1 = Math.min(width - 1, Math.ceil(((east - bounds.west) / Math.max(1e-12, bounds.east - bounds.west)) * width));
  const y0 = Math.max(0, Math.floor(((bounds.north - north) / Math.max(1e-12, bounds.north - bounds.south)) * height));
  const y1 = Math.min(height - 1, Math.ceil(((bounds.north - south) / Math.max(1e-12, bounds.north - bounds.south)) * height));

  let added = 0;
  for (let py = y0; py <= y1; py++) {
    const lat = bounds.north - ((py + 0.5) / height) * (bounds.north - bounds.south);
    for (let px = x0; px <= x1; px++) {
      const i = py * width + px;
      if (m.mask[i]) continue;
      const lon = bounds.west + ((px + 0.5) / width) * (bounds.east - bounds.west);
      if (!osmWater.isWaterAtLonLat(lon, lat)) continue;
      m.mask[i] = 1;
      added++;
    }
  }

  _osmGapMerged = true;
  if (added) {
    m.waterPixels = (m.waterPixels || 0) + added;
    m.simulatedPixels = (m.simulatedPixels || 0) + added;
    console.info("[liveWaterMask] Mahim lagoon OSM gaps → simulated water", {
      added,
      basin: { west, east, south, north },
    });
  }
  return added;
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
