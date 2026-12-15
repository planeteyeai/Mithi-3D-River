/**
 * 3D camera framing for pollution hotspots.
 * - Under a bridge: low oblique under-deck angle (reference: BKC bridge @ 4+120).
 * - Under / near trees: higher clear view so the rings stay unobstructed.
 * - Open water: mid oblique default.
 */

/**
 * @param {number} x
 * @param {number} z
 * @param {Array} bridges
 * @param {number} [radiusM]
 */
export function isUnderBridge(x, z, bridges = [], radiusM = 22) {
  for (const b of bridges) {
    const verts =
      b.vertices?.length >= 2
        ? b.vertices
        : b.start && b.end
          ? [b.start, b.end]
          : null;
    if (!verts || verts.length < 2) continue;
    const halfW = Math.max(radiusM, (b.widthM || 12) * 0.95 + 8);
    for (let i = 1; i < verts.length; i += 1) {
      const ax = verts[i - 1].x;
      const az = verts[i - 1].z;
      const bx = verts[i].x;
      const bz = verts[i].z;
      const abx = bx - ax;
      const abz = bz - az;
      const ab2 = abx * abx + abz * abz || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / ab2));
      const px = ax + abx * t;
      const pz = az + abz * t;
      if (Math.hypot(x - px, z - pz) <= halfW) {
        // Bridge span direction (along deck) for camera side offset.
        const len = Math.hypot(abx, abz) || 1;
        return {
          under: true,
          alongX: abx / len,
          alongZ: abz / len,
          sideX: -abz / len,
          sideZ: abx / len,
        };
      }
    }
  }
  return { under: false };
}

/**
 * @param {number} x
 * @param {number} z
 * @param {Array} trees
 * @param {number} [radiusM]
 */
export function isUnderTreeCover(x, z, trees = [], radiusM = 28) {
  if (!trees?.length) return false;
  const r2 = radiusM * radiusM;
  let hits = 0;
  for (const t of trees) {
    const px = Number.isFinite(t.x) ? t.x : null;
    const pz = Number.isFinite(t.z) ? t.z : null;
    if (!Number.isFinite(px) || !Number.isFinite(pz)) continue;
    const d2 = (px - x) * (px - x) + (pz - z) * (pz - z);
    if (d2 <= r2) {
      hits += 1;
      if (hits >= 2) return true;
    }
    if (d2 <= (radiusM * 0.55) ** 2) return true;
  }
  return false;
}

/**
 * Flow / bank frame from nearest corridor station.
 * @param {number} x
 * @param {number} z
 * @param {Array} stations
 */
function corridorFrame(x, z, stations = []) {
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < stations.length; i += 1) {
    const s = stations[i];
    if (!Number.isFinite(s?.x) || !Number.isFinite(s?.z)) continue;
    const d = Math.hypot(s.x - x, s.z - z);
    if (d < bestD) {
      bestD = d;
      best = { i, s };
    }
  }
  if (!best) return { fx: 1, fz: 0, sx: 0, sz: 1 };
  const prev = stations[Math.max(0, best.i - 1)];
  const next = stations[Math.min(stations.length - 1, best.i + 1)];
  let fx = (next?.x ?? best.s.x) - (prev?.x ?? best.s.x);
  let fz = (next?.z ?? best.s.z) - (prev?.z ?? best.s.z);
  const fl = Math.hypot(fx, fz) || 1;
  fx /= fl;
  fz /= fl;
  return { fx, fz, sx: -fz, sz: fx };
}

/**
 * @param {{ x:number, y:number, z:number }} target
 * @param {{
 *   isMap2D?: boolean,
 *   bridges?: Array,
 *   trees?: Array,
 *   stations?: Array,
 *   mapLookY?: number,
 * }} [opts]
 */
export function computeHotspotCameraPose(target, opts = {}) {
  const x = target.x;
  const y = target.y;
  const z = target.z;

  if (opts.isMap2D) {
    const height = Math.max(opts.cameraY || 520, (opts.mapLookY ?? 9.4) + 420);
    return {
      toP: { x, y: height, z },
      toL: { x, y: opts.mapLookY ?? 9.4, z },
      durMs: 900,
      mode: "map2d",
    };
  }

  const bridge = isUnderBridge(x, z, opts.bridges || []);
  const underTree = !bridge.under && isUnderTreeCover(x, z, opts.trees || []);
  const { fx, fz, sx, sz } = corridorFrame(x, z, opts.stations || []);

  if (bridge.under) {
    // Reference: low under-deck oblique — rings + piers readable, looking slightly down.
    const alongX = bridge.alongX ?? fx;
    const alongZ = bridge.alongZ ?? fz;
    const sideX = bridge.sideX ?? sx;
    const sideZ = bridge.sideZ ?? sz;
    const side = 26;
    const back = 18;
    const elev = 16;
    return {
      toP: {
        x: x + sideX * side - alongX * back,
        y: y + elev,
        z: z + sideZ * side - alongZ * back,
      },
      toL: { x, y: y + 1.2, z },
      durMs: 1100,
      fov: 46,
      mode: "under-bridge",
    };
  }

  if (underTree) {
    // Clear the canopy: higher + pulled back, steeper look-down onto the rings.
    const side = 42;
    const back = 38;
    const elev = 48;
    return {
      toP: {
        x: x + sx * side - fx * back,
        y: y + elev,
        z: z + sz * side - fz * back,
      },
      toL: { x, y: y + 0.8, z },
      durMs: 1100,
      fov: 50,
      mode: "under-tree",
    };
  }

  // Open stretch — mid oblique similar to garbage focus, a bit tighter for rings.
  const side = 32;
  const back = 28;
  const elev = 26;
  return {
    toP: {
      x: x + sx * side - fx * back,
      y: y + elev,
      z: z + sz * side - fz * back,
    },
    toL: { x, y: y + 1.5, z },
    durMs: 1050,
    fov: 48,
    mode: "open",
  };
}
