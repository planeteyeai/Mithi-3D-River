/**
 * CSIA / VABB (BOM) — detailed 3D landmark twin (T1 / T2 / ATC / Sahara Star).
 *
 * Pavement (runways / taxiways / aprons) comes from OSM `createAerowaySystem` so
 * airfield roads match the real satellite footprint. This module only places
 * 3D structures at published OSM / AIP WGS84 anchors — never a guessed origin.
 *
 * Source mesh uses +X east, +Z south; twin frame flipX (+X west) + +Z north.
 * Landmark yaw follows real RWY 09/27 bearing.
 */
import * as THREE from "three";
import { lonLatToLocal } from "../geo/geoReference.js";
import { terrainHeightAt } from "../scene/terrain.js";

/**
 * Real CSIA RWY 09/27 centerline (OpenStreetMap way 477875979).
 * East threshold ≈ 09 side, west ≈ 27 side.
 */
export const CSIA_RWY_09_27 = Object.freeze({
  east: Object.freeze({ lon: 72.8760723, lat: 19.0888005 }),
  west: Object.freeze({ lon: 72.8492441, lat: 19.0884405 }),
});

/** Real CSIA RWY 14/32. */
export const CSIA_RWY_14_32 = Object.freeze({
  se: Object.freeze({ lon: 72.875436, lat: 19.0816933 }),
  nw: Object.freeze({ lon: 72.8599466, lat: 19.0959765 }),
});

/** Midfield — Airport camera focus. */
export const BOM_ORIGIN = Object.freeze({
  lon: (CSIA_RWY_09_27.east.lon + CSIA_RWY_09_27.west.lon) * 0.5,
  lat: (CSIA_RWY_09_27.east.lat + CSIA_RWY_09_27.west.lat) * 0.5,
  elevationM: 11,
});

/** Authoritative landmark anchors (OSM centroids / known sites). */
export const CSIA_LANDMARKS = Object.freeze({
  terminal2: Object.freeze({ lon: 72.8740817, lat: 19.0966637 }),
  terminal1: Object.freeze({ lon: 72.8546759, lat: 19.0925157 }),
  /** Hotel Sahara Star — west of T1 on WEH side. */
  saharaStar: Object.freeze({ lon: 72.85315, lat: 19.09455 }),
  atcTower: Object.freeze({ lon: 72.86755, lat: 19.08935 }),
  /** Cargo / MRO cluster south of 09/27. */
  cargoMro: Object.freeze({ lon: 72.86584, lat: 19.08379 }),
  /** East remote stands near 09 threshold. */
  eastStands: Object.freeze({ lon: 72.8745, lat: 19.0898 }),
});

/** Metres per HTML twin unit (HTML RWY 09/27 length 345 → OSM ~2820 m). */
const BOM_STRUCTURE_SCALE_M = 8.18;

/**
 * Lon/lat from a raw [lon,lat] pair or projected vertex {lon,lat}.
 * @param {any} p
 * @returns {{lon:number,lat:number}|null}
 */
function lonLatOf(p) {
  if (!p) return null;
  if (Array.isArray(p) && p.length >= 2) {
    const lon = Number(p[0]);
    const lat = Number(p[1]);
    return Number.isFinite(lon) && Number.isFinite(lat) ? { lon, lat } : null;
  }
  const lon = Number(p.lon);
  const lat = Number(p.lat);
  return Number.isFinite(lon) && Number.isFinite(lat) ? { lon, lat } : null;
}

/**
 * Prefer live OSM aeroway pack endpoints; else published CSIA_RWY_09_27.
 * @param {object} dataset
 */
function resolveOsmRunway0927(dataset) {
  const features = dataset?.osm?.aeroway || [];
  for (const f of features) {
    if (String(f.aeroway || "").toLowerCase() !== "runway") continue;
    const name = String(f.name || f.ref || "");
    if (!/09\s*\/\s*27/.test(name)) continue;
    const ring = f.vertices || f.coordinates || [];
    if (ring.length < 2) continue;
    const a = lonLatOf(ring[0]);
    const b = lonLatOf(ring[ring.length - 1]);
    if (!a || !b) continue;
    if (a.lon <= b.lon) return { west: a, east: b };
    return { west: b, east: a };
  }
  return null;
}

/**
 * Yaw (rad) that aligns HTML +Z-south / +X-east content with twin ENU after axisFix,
 * using real RWY 09/27 bearing (west → east).
 */
function airportYawFromRwy0927(rwyLl) {
  const osmWest = lonLatToLocal(rwyLl.west.lon, rwyLl.west.lat, 0);
  const osmEast = lonLatToLocal(rwyLl.east.lon, rwyLl.east.lat, 0);
  // After axisFix (-x,-z), HTML 09/27 west→east runs roughly −X (geographic east).
  // Twin OSM west→east is the same geographic vector in flipX frame.
  const vOsm = { x: osmEast.x - osmWest.x, z: osmEast.z - osmWest.z };
  // HTML 09/27 heading after axisFix (verified against mesh): ~atan2(−1, 0) family.
  // Use published HTML strip heading after flip so landmarks face the apron correctly.
  const htmlEnds = htmlRunwayEndsApprox();
  const vHtml = {
    x: htmlEnds.east.x - htmlEnds.west.x,
    z: htmlEnds.east.z - htmlEnds.west.z,
  };
  return Math.atan2(vOsm.x, vOsm.z) - Math.atan2(vHtml.x, vHtml.z);
}

/** HTML RWY 09/27 ends after axisFix (−x,−z), source units. */
function htmlRunwayEndsApprox() {
  const cx = 12;
  const cz = 14;
  const half = 345 * 0.5;
  const rotZ = Math.PI / 2 + 0.09;
  const c = Math.cos(rotZ);
  const s = Math.sin(rotZ);
  const ends = [];
  for (const sy of [-1, 1]) {
    ends.push({ x: -(cx + sy * half * s), z: -(cz + sy * half * c) });
  }
  ends.sort((a, b) => a.x - b.x); // twin +X west → larger x = geographic west
  // After flip, geographic west has higher twin-X.
  return { west: ends[1], east: ends[0] };
}

/**
 * Place a landmark group (HTML local units, already axis-fixed) on a WGS84 anchor.
 */
function placeLandmarkAt(root, content, lon, lat, yaw, scaleM, stations, name) {
  const p = lonLatToLocal(lon, lat, 0);
  if (!Number.isFinite(p.x) || !Number.isFinite(p.z)) return null;
  const groundY = Number.isFinite(terrainHeightAt(p.x, p.z, stations))
    ? terrainHeightAt(p.x, p.z, stations)
    : 0;
  const holder = new THREE.Group();
  holder.name = name || content.name || "BOM_Landmark";
  holder.add(content);
  holder.scale.setScalar(scaleM);
  holder.rotation.y = yaw;
  holder.position.set(p.x, groundY, p.z);
  root.add(holder);
  return holder;
}

/**
 * @param {object} dataset
 * @param {{ lite?: boolean }} [opts]
 * @returns {THREE.Group}
 */
export function createCsiaBomDigitalTwin(dataset, opts = {}) {
  const lite = !!opts.lite;
  const stations = dataset?.corridor?.stations || [];

  const root = new THREE.Group();
  root.name = "csiaBomDigitalTwin";

  const rwyLl = resolveOsmRunway0927(dataset) || CSIA_RWY_09_27;
  let yaw = 0;
  try {
    yaw = airportYawFromRwy0927(rwyLl);
  } catch (err) {
    console.warn("[csia] yaw from RWY 09/27 failed", err?.message || err);
  }
  const scaleM = BOM_STRUCTURE_SCALE_M;

  const mid = lonLatToLocal(BOM_ORIGIN.lon, BOM_ORIGIN.lat, 0);
  const groundY = Number.isFinite(mid?.x)
    ? terrainHeightAt(mid.x, mid.z, stations) || 0
    : 0;

  // Structures only — pavement is OSM aeroway (real satellite roads).
  const packs = buildBomAirportStructures(lite);

  const axisWrap = (obj) => {
    const g = new THREE.Group();
    g.scale.set(-1, 1, -1);
    g.add(obj);
    return g;
  };

  placeLandmarkAt(
    root,
    axisWrap(packs.terminal2),
    CSIA_LANDMARKS.terminal2.lon,
    CSIA_LANDMARKS.terminal2.lat,
    yaw,
    scaleM,
    stations,
    "BOM_Terminal_2_Geo",
  );
  placeLandmarkAt(
    root,
    axisWrap(packs.terminal1),
    CSIA_LANDMARKS.terminal1.lon,
    CSIA_LANDMARKS.terminal1.lat,
    yaw,
    scaleM,
    stations,
    "BOM_Terminal_1_Geo",
  );
  placeLandmarkAt(
    root,
    axisWrap(packs.saharaStar),
    CSIA_LANDMARKS.saharaStar.lon,
    CSIA_LANDMARKS.saharaStar.lat,
    yaw,
    scaleM,
    stations,
    "BOM_Sahara_Star_Geo",
  );
  placeLandmarkAt(
    root,
    axisWrap(packs.atcTower),
    CSIA_LANDMARKS.atcTower.lon,
    CSIA_LANDMARKS.atcTower.lat,
    yaw,
    scaleM,
    stations,
    "BOM_ATC_Geo",
  );
  placeLandmarkAt(
    root,
    axisWrap(packs.cargo),
    CSIA_LANDMARKS.cargoMro.lon,
    CSIA_LANDMARKS.cargoMro.lat,
    yaw,
    scaleM,
    stations,
    "BOM_Cargo_MRO_Geo",
  );
  placeLandmarkAt(
    root,
    axisWrap(packs.eastOps),
    CSIA_LANDMARKS.eastStands.lon,
    CSIA_LANDMARKS.eastStands.lat,
    yaw,
    scaleM,
    stations,
    "BOM_East_Stands_Geo",
  );

  root.userData.bomOrigin = {
    lon: BOM_ORIGIN.lon,
    lat: BOM_ORIGIN.lat,
    local: mid,
    groundY,
  };
  root.userData.geoFit = {
    mode: "landmarkAnchors+osmPavement",
    scaleM,
    yawRad: yaw,
    yawDeg: (yaw * 180) / Math.PI,
    rwy0927: {
      west: { lon: rwyLl.west.lon, lat: rwyLl.west.lat },
      east: { lon: rwyLl.east.lon, lat: rwyLl.east.lat },
    },
    landmarks: CSIA_LANDMARKS,
  };
  root.userData.update = (dt) => {
    const spinner = root.getObjectByName("ATC_Radar_Spinner");
    if (spinner) spinner.rotation.y += (dt || 0.016) * 1.8;
  };

  console.info("[csia] BOM landmarks on OSM anchors (pavement = OSM aeroway)", {
    lite,
    scaleM,
    yawDeg: Number(((yaw * 180) / Math.PI).toFixed(3)),
    west: rwyLl.west,
    east: rwyLl.east,
    t2: CSIA_LANDMARKS.terminal2,
    t1: CSIA_LANDMARKS.terminal1,
  });
  return root;
}

/**
 * Landmark meshes only (no runways / taxiways / aprons / perimeter road).
 * Each pack is authored around local origin so it can be geo-anchored.
 */
function buildBomAirportStructures(lite) {
  const t2RoofTex = createT2CanopyTexture();
  const facadeTex = createBuildingFacadeTexture();
  const t2RoofMat = new THREE.MeshStandardMaterial({
    map: t2RoofTex,
    roughness: 0.32,
    metalness: 0.14,
  });
  const t2GlassMat = new THREE.MeshStandardMaterial({
    map: facadeTex,
    color: 0x7dd3fc,
    roughness: 0.16,
    metalness: 0.72,
    emissive: 0x0284c7,
    emissiveIntensity: 0.15,
  });
  const concreteStructMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    roughness: 0.55,
  });

  const terminal2 = new THREE.Group();
  terminal2.name = "Terminal_2_Complex";
  buildTerminal2(terminal2, t2RoofMat, t2GlassMat, concreteStructMat);
  if (!lite) buildGroundSupport(terminal2);
  buildParkedAircraft(terminal2, lite ? 8 : 10, "t2");

  const terminal1 = new THREE.Group();
  terminal1.name = "Terminal_1_Complex";
  // Local yaw vs RWY 09/27 — matches former HTML T1 orientation.
  terminal1.rotation.y = 0.56;
  buildTerminal1(terminal1, t2RoofMat, t2GlassMat, concreteStructMat);
  buildParkedAircraft(terminal1, lite ? 3 : 4, "t1");

  const saharaStar = new THREE.Group();
  saharaStar.name = "Hotel_Sahara_Star";
  buildSaharaStar(saharaStar, t2GlassMat);

  const atcTower = new THREE.Group();
  atcTower.name = "ATC_Control_Tower";
  buildAtcTower(atcTower, t2GlassMat, concreteStructMat);

  const cargo = new THREE.Group();
  cargo.name = "Cargo_MRO_Cluster";
  buildHangars(cargo);
  buildFuelFarm(cargo);

  const eastOps = new THREE.Group();
  eastOps.name = "East_Remote_Stands";
  buildParkedAircraft(eastOps, lite ? 2 : 3, "east");

  return { terminal2, terminal1, saharaStar, atcTower, cargo, eastOps };
}

function buildTerminal2(root, t2RoofMat, t2GlassMat, concreteStructMat) {
  const t2Group = root;

  const headShape = new THREE.Shape();
  headShape.moveTo(-29, -20);
  headShape.quadraticCurveTo(0, -14, 29, -20);
  headShape.quadraticCurveTo(24, -4, 38, 7);
  headShape.quadraticCurveTo(18, 9, 9, 20);
  headShape.quadraticCurveTo(0, 15, -9, 20);
  headShape.quadraticCurveTo(-18, 9, -38, 7);
  headShape.quadraticCurveTo(-24, -4, -29, -20);
  const headExtrude = new THREE.ExtrudeGeometry(headShape, {
    depth: 1.5,
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 1,
    bevelSize: 1.1,
    bevelThickness: 0.65,
  });
  headExtrude.rotateX(Math.PI / 2);
  const t2HeadRoof = new THREE.Mesh(headExtrude, t2RoofMat);
  t2HeadRoof.position.y = 6.8;
  t2HeadRoof.castShadow = true;
  t2HeadRoof.receiveShadow = true;
  t2Group.add(t2HeadRoof);

  const t2HeadBody = new THREE.Mesh(new THREE.BoxGeometry(46, 5.4, 26), t2GlassMat);
  t2HeadBody.position.set(0, 2.7, -4);
  t2HeadBody.castShadow = true;
  t2Group.add(t2HeadBody);

  const columnMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.35,
    metalness: 0.2,
  });
  [
    [-22, -16],
    [-11, -15],
    [0, -14],
    [11, -15],
    [22, -16],
    [-28, 3],
    [28, 3],
    [-16, 12],
    [16, 12],
  ].forEach(([cx, cz]) => {
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.75, 6.2, 10), columnMat);
    col.position.set(cx, 3.1, cz);
    col.castShadow = true;
    t2Group.add(col);
  });

  const addPier = (x1, z1, x2, z2, width) => {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    const angle = Math.atan2(dx, dz);
    const midX = (x1 + x2) / 2;
    const midZ = (z1 + z2) / 2;
    const body = new THREE.Mesh(new THREE.BoxGeometry(width - 0.8, 3.6, len), t2GlassMat);
    body.position.set(midX, 1.8, midZ);
    body.rotation.y = angle;
    body.castShadow = true;
    t2Group.add(body);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(width + 1.0, 0.65, len + 1.4), t2RoofMat);
    roof.position.set(midX, 3.9, midZ);
    roof.rotation.y = angle;
    roof.castShadow = true;
    t2Group.add(roof);
  };
  addPier(0, -2, 0, 26, 7.8);
  addPier(0, 24, -13, 44, 5.8);
  addPier(0, 24, 13, 44, 5.8);
  addPier(-16, -8, -36, 5, 5.4);
  addPier(16, -8, 36, 5, 5.4);

  const jetwayMat = new THREE.MeshStandardMaterial({
    color: 0xf1f5f9,
    roughness: 0.4,
    metalness: 0.35,
  });
  const addJetway = (x1, z1, x2, z2) => {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    const angle = Math.atan2(dx, dz);
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.95, 1.0, len), jetwayMat);
    bridge.position.set((x1 + x2) / 2, 2.05, (z1 + z2) / 2);
    bridge.rotation.y = angle;
    bridge.castShadow = true;
    t2Group.add(bridge);
    const rotunda = new THREE.Mesh(
      new THREE.CylinderGeometry(0.75, 0.75, 2.4, 12),
      concreteStructMat,
    );
    rotunda.position.set(x2, 1.2, z2);
    t2Group.add(rotunda);
  };
  [
    [-3.5, 10, -10, 12],
    [-3.5, 18, -11, 20],
    [-8, 32, -16, 34],
    [-11, 38, -20, 40],
    [3.5, 10, 10, 12],
    [3.5, 18, 11, 20],
    [8, 32, 16, 34],
    [11, 38, 20, 40],
    [-24, -3, -30, 2],
    [-30, 1, -36, 6],
    [24, -3, 30, 2],
    [30, 1, 36, 6],
  ].forEach(([x1, z1, x2, z2]) => addJetway(x1, z1, x2, z2));

  const rampMat = new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.78 });
  const forecourtDeck = new THREE.Mesh(new THREE.BoxGeometry(50, 0.9, 13), rampMat);
  forecourtDeck.position.set(0, 3.5, -23);
  forecourtDeck.castShadow = true;
  t2Group.add(forecourtDeck);
  const westApproach = new THREE.Mesh(new THREE.BoxGeometry(38, 0.75, 5.5), rampMat);
  westApproach.position.set(-36, 1.9, -25);
  westApproach.rotation.z = -0.08;
  t2Group.add(westApproach);
  const eastApproach = new THREE.Mesh(new THREE.BoxGeometry(38, 0.75, 5.5), rampMat);
  eastApproach.position.set(36, 1.9, -25);
  eastApproach.rotation.z = 0.08;
  t2Group.add(eastApproach);
}

function buildTerminal1(root, t2RoofMat, t2GlassMat, concreteStructMat) {
  const t1Group = root;

  const t1Main = new THREE.Mesh(new THREE.BoxGeometry(13, 3.8, 54), concreteStructMat);
  t1Main.position.set(0, 1.9, 0);
  t1Main.castShadow = true;
  t1Group.add(t1Main);
  const t1GlassBand = new THREE.Mesh(new THREE.BoxGeometry(13.3, 1.8, 52), t2GlassMat);
  t1GlassBand.position.set(0, 2.2, 0);
  t1Group.add(t1GlassBand);
  const t1Roof = new THREE.Mesh(new THREE.BoxGeometry(15, 0.55, 56), t2RoofMat);
  t1Roof.position.set(0, 4.05, 0);
  t1Roof.castShadow = true;
  t1Group.add(t1Roof);
  const t1PierA = new THREE.Mesh(new THREE.BoxGeometry(19, 3.0, 7.5), t2GlassMat);
  t1PierA.position.set(11.5, 1.5, -16);
  t1PierA.castShadow = true;
  t1Group.add(t1PierA);
  const t1PierB = new THREE.Mesh(new THREE.BoxGeometry(17, 3.0, 7.5), t2GlassMat);
  t1PierB.position.set(10.5, 1.5, 14);
  t1PierB.castShadow = true;
  t1Group.add(t1PierB);
}

function buildSaharaStar(root, t2GlassMat) {
  const saharaGroup = root;
  const saharaDrum = new THREE.Mesh(
    new THREE.CylinderGeometry(9.8, 10.6, 4.4, 36),
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35 }),
  );
  saharaDrum.position.y = 2.2;
  saharaDrum.castShadow = true;
  saharaGroup.add(saharaDrum);
  const saharaDome = new THREE.Mesh(
    new THREE.SphereGeometry(9.7, 36, 18, 0, Math.PI * 2, 0, Math.PI * 0.44),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.15, metalness: 0.72 }),
  );
  saharaDome.position.y = 2.7;
  saharaGroup.add(saharaDome);
}

function buildAtcTower(root, t2GlassMat, concreteStructMat) {
  const atcGroup = root;
  const towerPodium = new THREE.Mesh(new THREE.BoxGeometry(9, 3.2, 7), concreteStructMat);
  towerPodium.position.y = 1.6;
  towerPodium.castShadow = true;
  atcGroup.add(towerPodium);
  const towerShaft = new THREE.Mesh(
    new THREE.CylinderGeometry(1.7, 2.8, 16, 16),
    new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 }),
  );
  towerShaft.position.y = 8.0;
  towerShaft.castShadow = true;
  atcGroup.add(towerShaft);
  const towerCab = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 2.3, 2.4, 20), t2GlassMat);
  towerCab.position.y = 16.8;
  atcGroup.add(towerCab);
  const towerCap = new THREE.Mesh(
    new THREE.CylinderGeometry(4.1, 4.1, 0.5, 20),
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.28 }),
  );
  towerCap.position.y = 18.2;
  atcGroup.add(towerCap);
  const radarSpinner = new THREE.Mesh(
    new THREE.BoxGeometry(3.4, 0.6, 0.45),
    new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.3 }),
  );
  radarSpinner.position.y = 19.0;
  radarSpinner.name = "ATC_Radar_Spinner";
  atcGroup.add(radarSpinner);
}

function buildHangars(root) {
  const hangarMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.5,
    metalness: 0.3,
  });
  const hangarDoorMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 });
  // Relative to cargo/MRO geo anchor (HTML offsets recentered).
  [
    { x: -18, z: 8, w: 25, h: 6.8, d: 17, rot: 0.09 },
    { x: 12, z: -12, w: 21, h: 5.8, d: 15, rot: 0.09 },
    { x: 38, z: -24, w: 19, h: 5.0, d: 14, rot: 0.05 },
    { x: -8, z: 28, w: 23, h: 4.4, d: 13, rot: 0.12 },
    { x: 24, z: 22, w: 19, h: 4.2, d: 12, rot: 0.12 },
  ].forEach((h, idx) => {
    const hGroup = new THREE.Group();
    hGroup.position.set(h.x, 0, h.z);
    hGroup.rotation.y = h.rot;
    const body = new THREE.Mesh(new THREE.BoxGeometry(h.w, h.h, h.d), hangarMat);
    body.position.y = h.h / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    hGroup.add(body);
    const bayDoor = new THREE.Mesh(
      new THREE.BoxGeometry(h.w * 0.78, h.h * 0.72, 0.3),
      hangarDoorMat,
    );
    bayDoor.position.set(0, h.h * 0.36, h.d / 2 + 0.05);
    hGroup.add(bayDoor);
    hGroup.name = `Airport_Hangar_${idx + 1}`;
    root.add(hGroup);
  });
}

function buildFuelFarm(root) {
  const tankMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.32,
    metalness: 0.15,
  });
  [
    [-28, 36],
    [-20, 32],
    [-30, 45],
    [-22, 41],
    [-14, 37],
    [-26, 53],
  ].forEach(([tx, tz], idx) => {
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(3.3, 3.3, 3.2, 24), tankMat);
    tank.position.set(tx, 1.6, tz);
    tank.castShadow = true;
    tank.name = `Fuel_Tank_${idx + 1}`;
    root.add(tank);
  });
}

function buildGroundSupport(root) {
  const gseGeo = new THREE.BoxGeometry(1.1, 0.85, 2.1);
  gseGeo.translate(0, 0.425, 0);
  const gseMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.5 });
  // Relative to T2 landmark origin (was HTML world − T2 HTML origin).
  const gsePositions = [
    [-15, 26],
    [-11, 34],
    [-22, 42],
    [8, 26],
    [13, 34],
    [20, 42],
    [-34, 8],
    [32, 8],
    [-6, 52],
    [6, 52],
    [-14, 18],
    [16, 18],
    [-2, 40],
    [10, 48],
    [-24, 30],
    [22, 28],
    [-8, 22],
  ];
  const gseInstanced = new THREE.InstancedMesh(gseGeo, gseMat, gsePositions.length * 2);
  gseInstanced.castShadow = true;
  gseInstanced.name = "Airport_Ground_Support_Vehicles";
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const gseColors = [0xfacc15, 0xf8fafc, 0x0284c7, 0xef4444];
  let idx = 0;
  gsePositions.forEach(([gx, gz], i) => {
    for (let v = 0; v < 2; v++) {
      dummy.position.set(gx + (v === 0 ? -1.8 : 2.1), 0.1, gz + (v === 0 ? 1.5 : -1.2));
      dummy.rotation.y = i * 0.8 + v * 1.4;
      dummy.scale.set(v === 0 ? 0.85 : 1.15, v === 0 ? 0.75 : 1.35, v === 0 ? 0.85 : 1.45);
      dummy.updateMatrix();
      gseInstanced.setMatrixAt(idx, dummy.matrix);
      color.setHex(gseColors[(i + v) % gseColors.length]);
      gseInstanced.setColorAt(idx, color);
      idx++;
    }
  });
  gseInstanced.instanceMatrix.needsUpdate = true;
  if (gseInstanced.instanceColor) gseInstanced.instanceColor.needsUpdate = true;
  root.add(gseInstanced);
}

function createAirlinerMesh(liveryColor = 0xdc2626, scale = 1.0) {
  const jet = new THREE.Group();
  const fuselageMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.24,
    metalness: 0.25,
  });
  const liveryMat = new THREE.MeshStandardMaterial({
    color: liveryColor,
    roughness: 0.35,
    metalness: 0.15,
  });
  const cockpitGlassMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.1,
    metalness: 0.85,
  });
  const engineMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    roughness: 0.35,
    metalness: 0.68,
  });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.85 });

  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.58, 0.56, 6.4, 16), fuselageMat);
  body.rotation.x = Math.PI / 2;
  body.position.y = 0.92;
  body.castShadow = true;
  jet.add(body);

  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.58, 16, 12), fuselageMat);
  nose.scale.set(1, 0.96, 1.72);
  nose.position.set(0, 0.9, 3.2);
  jet.add(nose);

  const cockpitWindow = new THREE.Mesh(
    new THREE.SphereGeometry(0.53, 12, 8, 0, Math.PI, 0, Math.PI * 0.42),
    cockpitGlassMat,
  );
  cockpitWindow.rotation.x = -Math.PI * 0.38;
  cockpitWindow.position.set(0, 1.08, 3.22);
  jet.add(cockpitWindow);

  const tailCone = new THREE.Mesh(new THREE.ConeGeometry(0.56, 2.2, 16), liveryMat);
  tailCone.rotation.x = -Math.PI / 2;
  tailCone.position.set(0, 0.96, -4.25);
  jet.add(tailCone);

  const wingShape = new THREE.Shape();
  wingShape.moveTo(0, 0.95);
  wingShape.lineTo(4.6, -1.35);
  wingShape.lineTo(4.6, -1.92);
  wingShape.lineTo(0, -0.55);
  const wingGeo = new THREE.ExtrudeGeometry(wingShape, { depth: 0.14, bevelEnabled: false });
  wingGeo.rotateX(Math.PI / 2);
  const rightWing = new THREE.Mesh(wingGeo, fuselageMat);
  rightWing.position.set(0, 0.85, 0.45);
  rightWing.castShadow = true;
  jet.add(rightWing);
  const leftWing = rightWing.clone();
  leftWing.scale.x = -1;
  jet.add(leftWing);

  [-1.65, 1.65].forEach((ex) => {
    const eng = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.24, 1.25, 12), engineMat);
    eng.rotation.x = Math.PI / 2;
    eng.position.set(ex, 0.56, 0.42);
    eng.castShadow = true;
    jet.add(eng);
  });

  const tailFin = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.75, 1.35), liveryMat);
  tailFin.position.set(0, 1.78, -3.15);
  tailFin.rotation.x = -0.32;
  tailFin.castShadow = true;
  jet.add(tailFin);
  const hStab = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.11, 0.75), liveryMat);
  hStab.position.set(0, 1.02, -3.55);
  jet.add(hStab);

  const gearGroup = new THREE.Group();
  const noseWheel = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.16, 10), tireMat);
  noseWheel.rotation.z = Math.PI / 2;
  noseWheel.position.set(0, 0.14, 2.55);
  gearGroup.add(noseWheel);
  [-0.78, 0.78].forEach((gx) => {
    const mainWheel = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.24, 10), tireMat);
    mainWheel.rotation.z = Math.PI / 2;
    mainWheel.position.set(gx, 0.2, -0.2);
    gearGroup.add(mainWheel);
  });
  jet.add(gearGroup);

  jet.scale.setScalar(scale);
  return jet;
}

function buildParkedAircraft(root, limit = 999, zone = "t2") {
  const byZone = {
    t2: [
      { x: -10, z: 12, rot: 1.5, color: 0xdc2626, s: 1.05 },
      { x: -11, z: 20, rot: 1.5, color: 0x1d4ed8, s: 0.95 },
      { x: -12, z: 28, rot: 1.5, color: 0x6d28d9, s: 1.0 },
      { x: -16, z: 36, rot: 1.1, color: 0xb91c1c, s: 1.08 },
      { x: 14, z: 12, rot: -1.5, color: 0x1d4ed8, s: 1.05 },
      { x: 15, z: 20, rot: -1.5, color: 0xdc2626, s: 1.1 },
      { x: 16, z: 28, rot: -1.5, color: 0x059669, s: 1.0 },
      { x: 20, z: 36, rot: -1.1, color: 0x6d28d9, s: 0.95 },
      { x: -4, z: 54, rot: 3.14, color: 0xdc2626, s: 1.0 },
      { x: 6, z: 54, rot: 3.14, color: 0x1d4ed8, s: 1.0 },
    ],
    t1: [
      { x: -8, z: -16, rot: 2.13, color: 0x1d4ed8, s: 0.88 },
      { x: -2, z: -6, rot: 2.13, color: 0xf97316, s: 0.88 },
      { x: 4, z: 4, rot: 2.13, color: 0x1d4ed8, s: 0.88 },
      { x: 10, z: 14, rot: 2.13, color: 0xdc2626, s: 0.88 },
    ],
    east: [
      { x: -8, z: -4, rot: 0.09, color: 0x1d4ed8, s: 0.9 },
      { x: 2, z: -3, rot: 0.09, color: 0xdc2626, s: 0.9 },
      { x: 12, z: -2, rot: 0.09, color: 0xf97316, s: 0.9 },
    ],
  };
  const parkedStands = byZone[zone] || byZone.t2;
  parkedStands.slice(0, limit).forEach((st, idx) => {
    const jet = createAirlinerMesh(st.color, st.s);
    jet.position.set(st.x, 0.12, st.z);
    jet.rotation.y = st.rot;
    jet.name = `Parked_Aircraft_${zone}_${idx + 1}`;
    root.add(jet);
  });
}

/* —— Procedural textures (canvas) —— */

function createRunwayTexture(numA, numB) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 2048;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#252930";
  ctx.fillRect(0, 0, 512, 2048);
  for (let i = 0; i < 3500; i++) {
    ctx.fillStyle = Math.random() > 0.5 ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.07)";
    ctx.fillRect(Math.random() * 512, Math.random() * 2048, 2, 4);
  }
  ctx.fillStyle = "#f1f5f9";
  ctx.fillRect(28, 48, 12, 1952);
  ctx.fillRect(472, 48, 12, 1952);
  for (let k = 0; k < 10; k++) {
    const x = 66 + k * 39;
    ctx.fillRect(x, 68, 22, 92);
    ctx.fillRect(x, 1888, 22, 92);
  }
  ctx.fillStyle = "#f8fafc";
  ctx.font = "bold 68px Arial, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(numA, 256, 220);
  ctx.save();
  ctx.translate(256, 1828);
  ctx.rotate(Math.PI);
  ctx.fillText(numB, 0, 0);
  ctx.restore();
  for (let y = 275; y < 1760; y += 64) ctx.fillRect(251, y, 10, 36);
  ctx.strokeStyle = "#eab308";
  ctx.lineWidth = 7;
  for (let c = 0; c < 3; c++) {
    ctx.beginPath();
    ctx.moveTo(80, 12 + c * 10);
    ctx.lineTo(256, 34 + c * 10);
    ctx.lineTo(432, 12 + c * 10);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(80, 2036 - c * 10);
    ctx.lineTo(256, 2014 - c * 10);
    ctx.lineTo(432, 2036 - c * 10);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createApronTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#a3a198";
  ctx.fillRect(0, 0, 512, 512);
  const grid = 64;
  for (let gx = 0; gx < 512; gx += grid) {
    for (let gy = 0; gy < 512; gy += grid) {
      const shade = 152 + Math.floor(Math.random() * 16);
      ctx.fillStyle = `rgb(${shade},${shade - 3},${shade - 10})`;
      ctx.fillRect(gx + 1, gy + 1, grid - 2, grid - 2);
    }
  }
  ctx.strokeStyle = "#eab308";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(128, 0);
  ctx.lineTo(128, 512);
  ctx.moveTo(384, 0);
  ctx.lineTo(384, 512);
  ctx.stroke();
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(9, 9);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createAirfieldSoilTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#8b664b";
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 4000; i++) {
    const colors = [
      "rgba(162,118,84,0.32)",
      "rgba(112,82,58,0.32)",
      "rgba(92,98,66,0.28)",
      "rgba(74,84,54,0.22)",
    ];
    ctx.fillStyle = colors[i % colors.length];
    ctx.beginPath();
    ctx.arc(Math.random() * 512, Math.random() * 512, 1.5 + Math.random() * 14, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(7, 7);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createT2CanopyTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 0, 512, 512);
  const step = 32;
  for (let gx = 16; gx < 512; gx += step) {
    for (let gy = 16; gy < 512; gy += step) {
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(gx, gy, 13.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = (gx + gy) % 64 === 0 ? "#7dd3fc" : "#fde047";
      ctx.beginPath();
      ctx.arc(gx, gy, 5.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 3);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBuildingFacadeTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#1e293b";
  ctx.fillRect(0, 0, 256, 256);
  for (let y = 8; y < 256; y += 32) {
    for (let x = 8; x < 256; x += 24) {
      ctx.fillStyle = (x + y) % 48 === 0 ? "#38bdf8" : "#0284c7";
      ctx.fillRect(x, y, 18, 22);
      ctx.fillStyle = "rgba(255,255,255,0.25)";
      ctx.fillRect(x + 2, y + 2, 5, 18);
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
