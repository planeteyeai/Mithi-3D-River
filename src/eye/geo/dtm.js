import { fromArrayBuffer } from "geotiff";
import { SURFACE_Y } from "../scene/river.js";

/** Exaggerate real relief so hills/valleys read clearly in overview cameras. */
export const TERRAIN_VERTICAL_EXAG = 3.0;
const BANK_ANCHOR_SCENE = SURFACE_Y + 2.5;
/** Cap decoded grid size — full FABDEM decode was blocking the loading screen. */
const MAX_SAMPLE_DIM = 384;
const DTM_CACHE_DB = "planet-eye-mithi-dtm";
const DTM_CACHE_STORE = "grids";
const DTM_CACHE_VERSION = 1;

/** In-flight / warm TIFF buffers keyed by URL. */
const bufferWarm = new Map();
/** Decoded elevation grids keyed by url + sample dim. */
const gridWarm = new Map();

/**
 * Start downloading the DTM early (behind the intro film) so decode can begin sooner.
 * @param {string} url
 */
export function warmFabdemDtmBuffer(url) {
  if (!url || bufferWarm.has(url)) return bufferWarm.get(url);
  const p = fetch(url, { cache: "force-cache" })
    .then((res) => {
      if (!res.ok) throw new Error(`DTM fetch failed (${res.status})`);
      return res.arrayBuffer();
    })
    .catch((err) => {
      bufferWarm.delete(url);
      throw err;
    });
  bufferWarm.set(url, p);
  return p;
}

/**
 * Decode + resample the TIFF as early as possible (no frame needed yet).
 * Safe to call during the intro film; result is reused by loadFabdemDtm.
 */
export function warmFabdemDtmGrid(url, maxSampleDim = MAX_SAMPLE_DIM) {
  const dim = Math.max(96, Number(maxSampleDim) || MAX_SAMPLE_DIM);
  const key = `${url}::${dim}`;
  if (gridWarm.has(key)) return gridWarm.get(key);
  const p = (async () => {
    const cached = await readCachedGrid(key);
    if (cached) return cached;
    const buf = await warmFabdemDtmBuffer(url);
    const grid = await decodeFabdemGrid(buf, dim, url);
    void writeCachedGrid(key, grid);
    return grid;
  })().catch((err) => {
    gridWarm.delete(key);
    throw err;
  });
  gridWarm.set(key, p);
  return p;
}

/**
 * Load FABDEM DTM (EPSG:4326) and build a scene-aligned elevation sampler.
 * Vertical offset anchors median bank elevation; exag amplifies hills/valleys.
 */
export async function loadFabdemDtm(url, frame, corridor, onProgress, options = {}) {
  const maxSampleDim = Math.max(96, Number(options.maxSampleDim) || MAX_SAMPLE_DIM);
  onProgress?.("Loading terrain elevation…");
  const grid = await warmFabdemDtmGrid(url, maxSampleDim);
  return bindFabdemGrid(grid, frame, corridor);
}

/** Race DTM load against a timeout so the app never hangs on terrain. */
export function loadFabdemDtmWithTimeout(url, frame, corridor, onProgress, ms = 90_000, options = {}) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`DTM timed out after ${ms}ms`)), ms);
  });
  return Promise.race([
    loadFabdemDtm(url, frame, corridor, onProgress, options).finally(() => clearTimeout(timer)),
    timeout,
  ]);
}

async function decodeFabdemGrid(buf, maxSampleDim, url) {
  const tiff = await fromArrayBuffer(buf);
  const image = await tiff.getImage();
  const nodata = Number(image.getGDALNoData?.());
  const [west, south, east, north] = image.getBoundingBox();
  const fullW = image.getWidth();
  const fullH = image.getHeight();

  const scale = Math.min(1, maxSampleDim / Math.max(fullW, fullH));
  const width = Math.max(48, Math.floor(fullW * scale));
  const height = Math.max(48, Math.floor(fullH * scale));

  // Nearest is much faster on decode; bilinear still used at sample time.
  const rasters = await image.readRasters({
    width,
    height,
    interleave: true,
    resampleMethod: "nearest",
  });
  const src = rasters;
  const data = src instanceof Float32Array ? src : Float32Array.from(src);

  return {
    source: url,
    nodata,
    west,
    south,
    east,
    north,
    width,
    height,
    fullWidth: fullW,
    fullHeight: fullH,
    data,
  };
}

function bindFabdemGrid(grid, frame, corridor) {
  const {
    source,
    nodata,
    west,
    south,
    east,
    north,
    width,
    height,
    fullWidth,
    fullHeight,
    data,
  } = grid;
  const lonSpan = east - west;
  const latSpan = north - south;

  function usable(v) {
    if (!Number.isFinite(v)) return false;
    if (Number.isFinite(nodata) && Math.abs(v - nodata) < 0.01) return false;
    return v > -100 && v < 9000;
  }

  function sampleLonLat(lon, lat) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    if (lon < west || lon > east || lat < south || lat > north) return null;
    const col = ((lon - west) / lonSpan) * (width - 1);
    const row = ((north - lat) / latSpan) * (height - 1);
    return bilinear(data, width, height, col, row, usable);
  }

  const bankElevs = [];
  const stations = corridor?.stations || [];
  const step = Math.max(1, Math.floor(stations.length / 80));
  for (let i = 0; i < stations.length; i += step) {
    const st = stations[i];
    for (const [bx, bz] of [
      [st.leftX, st.leftZ],
      [st.rightX, st.rightZ],
    ]) {
      const ll = frame.toLonLat(bx, bz);
      const e = sampleLonLat(ll.lon, ll.lat);
      if (e != null) bankElevs.push(e);
    }
  }
  bankElevs.sort((a, b) => a - b);
  let fallbackMedian = 0;
  if (!bankElevs.length) {
    const samples = [];
    for (let r = 0; r < height; r += Math.max(1, Math.floor(height / 30))) {
      for (let c = 0; c < width; c += Math.max(1, Math.floor(width / 30))) {
        const v = data[r * width + c];
        if (usable(v)) samples.push(v);
      }
    }
    if (samples.length) {
      samples.sort((a, b) => a - b);
      fallbackMedian = samples[Math.floor(samples.length * 0.25)];
    }
  }
  const medianBank = bankElevs.length
    ? bankElevs[Math.floor(bankElevs.length * 0.5)]
    : fallbackMedian;
  const verticalOffset = medianBank - BANK_ANCHOR_SCENE;

  function toSceneY(elevM) {
    if (!usable(elevM)) return null;
    if (Math.abs(elevM - medianBank) > 800) return null;
    const base = elevM - verticalOffset;
    const y = BANK_ANCHOR_SCENE + (base - BANK_ANCHOR_SCENE) * TERRAIN_VERTICAL_EXAG;
    const cap = 420;
    return Math.max(BANK_ANCHOR_SCENE - cap, Math.min(BANK_ANCHOR_SCENE + cap, y));
  }

  function sampleSceneXY(x, z) {
    const ll = frame.toLonLat(x, z);
    const elev = sampleLonLat(ll.lon, ll.lat);
    if (elev == null) return null;
    return toSceneY(elev);
  }

  let minSceneY = Infinity;
  let maxSceneY = -Infinity;
  const sampleStep = Math.max(4, Math.floor(Math.min(width, height) / 20));
  for (let r = 0; r < height; r += sampleStep) {
    for (let c = 0; c < width; c += sampleStep) {
      const y = toSceneY(data[r * width + c]);
      if (y == null || !Number.isFinite(y)) continue;
      minSceneY = Math.min(minSceneY, y);
      maxSceneY = Math.max(maxSceneY, y);
    }
  }
  if (!Number.isFinite(minSceneY)) {
    minSceneY = BANK_ANCHOR_SCENE - 20;
    maxSceneY = BANK_ANCHOR_SCENE + 80;
  }

  return {
    source,
    crs: "EPSG:4326",
    bounds: { west, south, east, north },
    width,
    height,
    fullWidth,
    fullHeight,
    verticalOffset,
    medianBankM: medianBank,
    minSceneY,
    maxSceneY,
    exag: TERRAIN_VERTICAL_EXAG,
    sampleLonLat,
    sampleSceneXY,
    toSceneY,
  };
}

function openCacheDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DTM_CACHE_DB, DTM_CACHE_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DTM_CACHE_STORE)) {
        db.createObjectStore(DTM_CACHE_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

async function readCachedGrid(key) {
  try {
    const db = await openCacheDb();
    if (!db) return null;
    const row = await new Promise((resolve) => {
      const tx = db.transaction(DTM_CACHE_STORE, "readonly");
      const store = tx.objectStore(DTM_CACHE_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
    if (!row?.data || !row.width || !row.height) return null;
    return {
      source: row.source,
      nodata: row.nodata,
      west: row.west,
      south: row.south,
      east: row.east,
      north: row.north,
      width: row.width,
      height: row.height,
      fullWidth: row.fullWidth,
      fullHeight: row.fullHeight,
      data: new Float32Array(row.data),
    };
  } catch {
    return null;
  }
}

async function writeCachedGrid(key, grid) {
  try {
    const db = await openCacheDb();
    if (!db) return;
    const payload = {
      source: grid.source,
      nodata: grid.nodata,
      west: grid.west,
      south: grid.south,
      east: grid.east,
      north: grid.north,
      width: grid.width,
      height: grid.height,
      fullWidth: grid.fullWidth,
      fullHeight: grid.fullHeight,
      data: grid.data.buffer.slice(
        grid.data.byteOffset,
        grid.data.byteOffset + grid.data.byteLength,
      ),
    };
    await new Promise((resolve) => {
      const tx = db.transaction(DTM_CACHE_STORE, "readwrite");
      tx.objectStore(DTM_CACHE_STORE).put(payload, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    /* ignore cache write failures */
  }
}

function bilinear(data, w, h, col, row, usable) {
  const c0 = Math.floor(col);
  const r0 = Math.floor(row);
  const c1 = Math.min(c0 + 1, w - 1);
  const r1 = Math.min(r0 + 1, h - 1);
  const fc = col - c0;
  const fr = row - r0;
  const v00 = data[r0 * w + c0];
  const v10 = data[r0 * w + c1];
  const v01 = data[r1 * w + c0];
  const v11 = data[r1 * w + c1];
  const ok = usable || ((v) => Number.isFinite(v));
  if (![v00, v10, v01, v11].every(ok)) return null;
  const v0 = v00 * (1 - fc) + v10 * fc;
  const v1 = v01 * (1 - fc) + v11 * fc;
  return v0 * (1 - fr) + v1 * fr;
}
