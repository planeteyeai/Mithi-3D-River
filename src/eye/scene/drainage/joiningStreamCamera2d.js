import * as THREE from "three";
import { SURFACE_Y } from "../river.js";

/**
 * Authoring locks for Joining Streams 2D framing (navigationNumber 1..10).
 * Tuned from reference screenshots so each drain recenters + zooms like the locked view.
 *
 * - fitPad: extra margin around the fit box (startDrainageFlight needH multiplier)
 * - minSpanM: minimum world span so short drains still show river context
 * - mouthBias: 0 = center on full drain, 1 = pull look-at toward confluence
 * - riverExtendM: grow the box past the mouth so main-stem context stays on screen
 */
const JOINING_STREAM_2D_DEFAULT = {
  fitPad: 1.35,
  minSpanM: 720,
  mouthBias: 0.55,
  riverExtendM: 260,
};

/** @type {Record<number, typeof JOINING_STREAM_2D_DEFAULT>} */
export const JOINING_STREAM_2D_FRAMES = {
  // 1 — CSMIA / Kurla West: tight confluence, river reading vertical
  1: { fitPad: 1.18, minSpanM: 520, mouthBias: 0.78, riverExtendM: 200 },
  2: { fitPad: 1.28, minSpanM: 640, mouthBias: 0.6, riverExtendM: 240 },
  3: { fitPad: 1.28, minSpanM: 680, mouthBias: 0.58, riverExtendM: 250 },
  // 4 — Kalina / Kolekalyan
  4: { fitPad: 1.22, minSpanM: 680, mouthBias: 0.62, riverExtendM: 260 },
  // 5 — Chunabhatti / Everard: short drain, more river + BKC Connector context
  5: { fitPad: 1.55, minSpanM: 860, mouthBias: 0.88, riverExtendM: 360 },
  // 6 — Vakola / BKC
  6: { fitPad: 1.2, minSpanM: 980, mouthBias: 0.48, riverExtendM: 300 },
  // 7 — Dharavi: wide Mahim ↔ BKC framing
  7: { fitPad: 1.32, minSpanM: 1750, mouthBias: 0.52, riverExtendM: 560 },
  // 8 — Matunga / Dharavi drain
  8: { fitPad: 1.35, minSpanM: 920, mouthBias: 0.7, riverExtendM: 340 },
  9: { fitPad: 1.3, minSpanM: 900, mouthBias: 0.6, riverExtendM: 300 },
  10: { fitPad: 1.3, minSpanM: 900, mouthBias: 0.58, riverExtendM: 300 },
};

/**
 * @param {object|null|undefined} rec
 * @returns {typeof JOINING_STREAM_2D_DEFAULT & { navigationNumber: number }}
 */
export function getJoiningStream2dPreset(rec) {
  const fromNav = Number(rec?.navigationNumber);
  const fromIndex = Number(rec?.navIndex) + 1;
  const n = Math.round(
    Number.isFinite(fromNav) && fromNav > 0
      ? fromNav
      : Number.isFinite(fromIndex) && fromIndex > 0
        ? fromIndex
        : 0,
  );
  const base = n >= 1 && JOINING_STREAM_2D_FRAMES[n] ? JOINING_STREAM_2D_FRAMES[n] : JOINING_STREAM_2D_DEFAULT;
  return { ...JOINING_STREAM_2D_DEFAULT, ...base, navigationNumber: n };
}

/**
 * Build a 2D fit box for a joining stream using the locked screenshot framing.
 * @param {object} rec
 * @returns {{ minX:number, maxX:number, minZ:number, maxZ:number, center: THREE.Vector3, fitPad:number, preserveZoom:false }|null}
 */
export function computeJoiningStream2dFrame(rec) {
  if (!rec?.curve?.getPointAt) return null;
  const preset = getJoiningStream2dPreset(rec);
  const points = [];
  try {
    for (let i = 0; i <= 48; i += 1) points.push(rec.curve.getPointAt(i / 48));
  } catch {
    return null;
  }

  const river = rec.connection?.riverPoint;
  const bank = rec.connection?.bankPoint;
  const outlet = rec.outletPoint;
  for (const p of [river, bank, outlet]) {
    if (Number.isFinite(p?.x) && Number.isFinite(p?.z)) {
      points.push(new THREE.Vector3(p.x, Number.isFinite(p.y) ? p.y : SURFACE_Y, p.z));
    }
  }
  if (points.length < 2) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  if (!Number.isFinite(minX)) return null;

  const mouth =
    (Number.isFinite(river?.x) && Number.isFinite(river?.z) && river) ||
    (Number.isFinite(bank?.x) && Number.isFinite(bank?.z) && bank) ||
    (Number.isFinite(outlet?.x) && Number.isFinite(outlet?.z) && outlet) ||
    points[points.length - 1];

  // Pull look-at toward confluence (screenshot framing is mouth-led).
  let cx = (minX + maxX) * 0.5;
  let cz = (minZ + maxZ) * 0.5;
  if (mouth && Number.isFinite(mouth.x) && Number.isFinite(mouth.z)) {
    const b = THREE.MathUtils.clamp(preset.mouthBias, 0, 1);
    cx = THREE.MathUtils.lerp(cx, mouth.x, b);
    cz = THREE.MathUtils.lerp(cz, mouth.z, b);
  }

  // Grow past the mouth so the main stem stays in frame.
  const extend = Math.max(0, preset.riverExtendM || 0);
  if (extend > 0 && mouth && Number.isFinite(mouth.x)) {
    let tx = 0;
    let tz = 0;
    try {
      const t = rec.curve.getTangentAt(0.98);
      tx = t.x;
      tz = t.z;
    } catch {
      tx = mouth.x - points[0].x;
      tz = mouth.z - points[0].z;
    }
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    const mx = mouth.x + tx * extend;
    const mz = mouth.z + tz * extend;
    const bx = mouth.x - tx * extend * 0.35;
    const bz = mouth.z - tz * extend * 0.35;
    minX = Math.min(minX, mx, bx, mouth.x - extend * 0.25);
    maxX = Math.max(maxX, mx, bx, mouth.x + extend * 0.25);
    minZ = Math.min(minZ, mz, bz, mouth.z - extend * 0.25);
    maxZ = Math.max(maxZ, mz, bz, mouth.z + extend * 0.25);
    // Re-center after river grow, still mouth-biased.
    cx = THREE.MathUtils.lerp((minX + maxX) * 0.5, mouth.x, preset.mouthBias * 0.85);
    cz = THREE.MathUtils.lerp((minZ + maxZ) * 0.5, mouth.z, preset.mouthBias * 0.85);
  }

  let spanX = Math.max(48, maxX - minX);
  let spanZ = Math.max(48, maxZ - minZ);
  const minSpan = Math.max(120, preset.minSpanM || 0);
  const span = Math.max(spanX, spanZ);
  if (span < minSpan) {
    const grow = (minSpan - span) * 0.5;
    spanX += grow * 2;
    spanZ += grow * 2;
  }

  // Soft pad so edges aren't clipped.
  const softPad = Math.max(36, Math.max(spanX, spanZ) * 0.06);
  spanX += softPad * 2;
  spanZ += softPad * 2;

  return {
    minX: cx - spanX * 0.5,
    maxX: cx + spanX * 0.5,
    minZ: cz - spanZ * 0.5,
    maxZ: cz + spanZ * 0.5,
    center: new THREE.Vector3(cx, SURFACE_Y, cz),
    fitPad: preset.fitPad,
    preserveZoom: false,
  };
}
