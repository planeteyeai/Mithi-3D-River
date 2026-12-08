import * as THREE from "three";
import { SURFACE_Y } from "./river.js";
import { terrainHeightAt } from "./terrain.js";
import { computeSceneBounds } from "../geo/sceneBounds.js";

/**
 * Bathtub / still-water inundation overlay.
 * Wet where groundY < SURFACE_Y + floodRiseM; dry verts buried below terrain.
 * Illustrative elevation fill — not a hydraulic routing model.
 */
export function createFloodLayer(dataset) {
  const stations = dataset.corridor?.stations || [];
  const b = computeSceneBounds(dataset);
  const width = Math.max(40, b.spanX);
  const depth = Math.max(40, b.spanZ);
  // Coarser than full terrain — stage updates must stay interactive
  const segsX = dataset.dtm ? 220 : 160;
  const segsZ = dataset.dtm ? 110 : 80;

  const geo = new THREE.PlaneGeometry(width, depth, segsX, segsZ);
  geo.rotateX(-Math.PI / 2);
  geo.translate(b.cx, 0, b.cz);

  const pos = geo.attributes.position;
  const groundY = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const gy = terrainHeightAt(x, z, stations);
    groundY[i] = gy;
    // Start buried (no flood)
    pos.setY(i, gy - 40);
  }
  geo.computeVertexNormals();

  const colorAttr = new THREE.BufferAttribute(new Float32Array(pos.count * 3).fill(1), 3);
  geo.setAttribute("color", colorAttr);

  const material = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color("#ffffff"),
    vertexColors: true,
    transparent: true,
    opacity: 0.38,
    roughness: 0.18,
    metalness: 0.05,
    transmission: 0.22,
    thickness: 1.2,
    ior: 1.33,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, material);
  mesh.name = "floodInundation";
  mesh.renderOrder = 26;
  mesh.visible = false;
  mesh.frustumCulled = false;

  let targetRise = 0;
  let currentRise = 0;
  let revealDistance = 28;
  let lastCurrentRise = -1;
  let lastPaintedReveal = -1;

  const riverPoints = [];
  for (let i = 0; i + 3 < pos.count && riverPoints.length < 360; i += 1) {
    // Placeholder is replaced below; exact centerline points come from corridor stations.
  }
  for (const s of stations) {
    riverPoints.push(s.x, s.z);
  }

  function distanceToRiver(x, z) {
    let best = Infinity;
    for (let i = 0; i + 3 < riverPoints.length; i += 2) {
      const ax = riverPoints[i];
      const az = riverPoints[i + 1];
      const bx = riverPoints[i + 2];
      const bz = riverPoints[i + 2 + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const len2 = vx * vx + vz * vz;
      const t = len2 > 0 ? THREE.MathUtils.clamp(((x - ax) * vx + (z - az) * vz) / len2, 0, 1) : 0;
      const dx = ax + vx * t - x;
      const dz = az + vz * t - z;
      best = Math.min(best, Math.sqrt(dx * dx + dz * dz));
    }
    return Number.isFinite(best) ? best : 0;
  }

  const distanceAttr = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    distanceAttr[i] = distanceToRiver(pos.getX(i), pos.getZ(i));
  }

  const nx = segsX + 1;
  const nz = segsZ + 1;
  const cellW = width / segsX;
  const cellD = depth / segsZ;
  const cellAreaM2 = cellW * cellD;
  const seedDist = Math.max(cellW, cellD, 15);
  /** Ground at/below this is the normal channel (already wet) — not counted as flooding. */
  const OVERBANK_Y = SURFACE_Y + 0.05;

  // Which side of the centreline each cell sits on (for left / right spread).
  const sideAttr = new Int8Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    let best = Infinity;
    let side = 1;
    for (let k = 0; k + 3 < riverPoints.length; k += 2) {
      const ax = riverPoints[k];
      const az = riverPoints[k + 1];
      const vx = riverPoints[k + 2] - ax;
      const vz = riverPoints[k + 3] - az;
      const len2 = vx * vx + vz * vz;
      const t = len2 > 0 ? THREE.MathUtils.clamp(((x - ax) * vx + (z - az) * vz) / len2, 0, 1) : 0;
      const dx = ax + vx * t - x;
      const dz = az + vz * t - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) {
        best = d2;
        side = vx * (z - az) - vz * (x - ax) >= 0 ? 1 : -1;
      }
    }
    sideAttr[i] = side;
  }

  const mask = new Uint8Array(pos.count);
  const stack = new Int32Array(pos.count);

  /**
   * Hydraulically connected inundation: water only reaches ground that is below the
   * stage AND joined to the river through other flooded ground (no isolated low spots).
   * `spread` limits how far from the channel the front has travelled so far.
   */
  function solveFlood(floodY, spread) {
    mask.fill(0);
    let sp = 0;
    for (let i = 0; i < pos.count; i++) {
      if (distanceAttr[i] <= seedDist && groundY[i] < floodY) {
        mask[i] = 1;
        stack[sp++] = i;
      }
    }
    while (sp > 0) {
      const i = stack[--sp];
      const ix = i % nx;
      const iz = (i / nx) | 0;
      for (let n = 0; n < 4; n++) {
        const jx = n === 0 ? ix - 1 : n === 1 ? ix + 1 : ix;
        const jz = n === 2 ? iz - 1 : n === 3 ? iz + 1 : iz;
        if (jx < 0 || jx >= nx || jz < 0 || jz >= nz) continue;
        const j = jz * nx + jx;
        if (mask[j] || groundY[j] >= floodY || distanceAttr[j] > spread) continue;
        mask[j] = 1;
        stack[sp++] = j;
      }
    }
    let cells = 0;
    let volumeM3 = 0;
    let maxDepthM = 0;
    let left = 0;
    let right = 0;
    for (let i = 0; i < pos.count; i++) {
      if (!mask[i] || groundY[i] <= OVERBANK_Y) continue;
      const d = floodY - groundY[i];
      cells += 1;
      volumeM3 += d * cellAreaM2;
      if (d > maxDepthM) maxDepthM = d;
      if (sideAttr[i] < 0) left = Math.max(left, distanceAttr[i]);
      else right = Math.max(right, distanceAttr[i]);
    }
    const areaM2 = cells * cellAreaM2;
    return {
      areaM2,
      areaKm2: areaM2 / 1e6,
      volumeM3,
      maxDepthM,
      leftM: left,
      rightM: right,
      maxM: Math.max(left, right),
      cells,
      // legacy keys
      floodedAreaM2: areaM2,
      floodedAreaKm2: areaM2 / 1e6,
      visibleCells: cells,
    };
  }

  const _c = new THREE.Color();
  const DEPTH_STOPS = [
    [0, new THREE.Color("#a8e8ff")],
    [0.4, new THREE.Color("#4fb3ea")],
    [1.5, new THREE.Color("#1f6fc4")],
    [3.5, new THREE.Color("#0a2f78")],
  ];
  function depthColor(d, out) {
    if (d <= DEPTH_STOPS[0][0]) return out.copy(DEPTH_STOPS[0][1]);
    for (let k = 1; k < DEPTH_STOPS.length; k++) {
      if (d <= DEPTH_STOPS[k][0]) {
        const [d0, c0] = DEPTH_STOPS[k - 1];
        const [d1, c1] = DEPTH_STOPS[k];
        return out.copy(c0).lerp(c1, (d - d0) / (d1 - d0));
      }
    }
    return out.copy(DEPTH_STOPS[DEPTH_STOPS.length - 1][1]);
  }

  function paintFlood() {
    const floodY = SURFACE_Y + currentRise;
    const attr = mesh.geometry.attributes.position;
    const stats = solveFlood(floodY, revealDistance);
    lastPaintedReveal = revealDistance;

    for (let i = 0; i < attr.count; i++) {
      const gy = groundY[i];
      if (mask[i]) {
        attr.setY(i, floodY + 0.14);
        depthColor(Math.max(0, floodY - gy), _c);
        colorAttr.setXYZ(i, _c.r, _c.g, _c.b);
      } else {
        attr.setY(i, gy - 40);
      }
    }

    attr.needsUpdate = true;
    colorAttr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();

    const t = THREE.MathUtils.clamp(currentRise / 12, 0, 1);
    material.opacity = THREE.MathUtils.lerp(0.5, 0.78, t);
    mesh.visible = currentRise >= 0.02 && stats.cells > 0;

    mesh.userData.visibleAreaM2 = stats.areaM2;
    mesh.userData.visibleCells = stats.cells;
    mesh.userData.floodStats = stats;
  }

  function setFloodRise(riseM) {
    targetRise = Math.max(0, Number(riseM) || 0);
  }

  function resetFloodSpread() {
    targetRise = 0;
    currentRise = 0;
    revealDistance = 28;
    lastCurrentRise = -1;
    paintFlood();
    mesh.visible = false;
  }

  function update(dt) {
    const safeDt = Math.min(0.05, Math.max(0, Number(dt) || 0));

    if (targetRise < 0.02 && currentRise < 0.02) {
      currentRise = 0;
      revealDistance = 28;
      paintFlood();
      mesh.visible = false;
      return;
    }

    const stageStep = 0.018 + Math.abs(targetRise - currentRise) * 0.38;
    if (Math.abs(targetRise - currentRise) > 0.0005) {
      currentRise += Math.sign(targetRise - currentRise) * Math.min(stageStep * safeDt, Math.abs(targetRise - currentRise));
    } else {
      currentRise = targetRise;
    }

    const targetSpread = 28 + currentRise * 145;
    const spreadStep = 95 * safeDt;
    if (Math.abs(targetSpread - revealDistance) > 1) {
      revealDistance += Math.sign(targetSpread - revealDistance) * Math.min(spreadStep, Math.abs(targetSpread - revealDistance));
    } else {
      revealDistance = targetSpread;
    }

    // Repaint when the stage OR the spreading front moved (front grows at constant stage too).
    if (
      Math.abs(currentRise - lastCurrentRise) > 1e-4 ||
      Math.abs(revealDistance - lastPaintedReveal) > 0.75 ||
      targetRise === 0
    ) {
      lastCurrentRise = currentRise;
      paintFlood();
    }
  }

  /** Stage–area curve point for the rainfall engine (same solver as the drawn sheet). */
  function floodStatsForRiseM(riseM) {
    const rise = Math.max(0, Number(riseM) || 0);
    if (rise < 0.02) return { areaM2: 0, areaKm2: 0, volumeM3: 0, maxDepthM: 0, floodedAreaM2: 0, floodedAreaKm2: 0, visibleCells: 0 };
    // solveFlood reuses the shared mask — repaint afterwards so the sheet stays correct.
    const stats = solveFlood(SURFACE_Y + rise, 28 + rise * 145);
    lastCurrentRise = -1;
    return stats;
  }

  mesh.userData.setFloodRise = setFloodRise;
  mesh.userData.resetFloodSpread = resetFloodSpread;
  mesh.userData.update = update;
  mesh.userData.floodStatsForRiseM = floodStatsForRiseM;
  mesh.userData.groundY = groundY;
  mesh.setFloodRise = setFloodRise;
  return mesh;
}
