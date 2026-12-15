import * as THREE from "three";
import { state } from "../../state.js";
import { resolveNallaFlow, isRiverConnectedDrainage } from "./flowDirectionResolver.js";
import { createNallaWaterMaterial } from "./nallaWaterMaterial.js";
import { createJoiningStreamsEffects } from "./joiningStreamsEffects.js";
import { metersToStation } from "../chainageMarkers.js";
import { validateLonLat, formatDisplayName } from "./joiningStreamsController.js";
import { terrainHeightAt } from "../terrain.js";
import { SURFACE_Y } from "../river.js";
import { lonLatToLocal } from "../../geo/geoReference.js";
import { computeJoiningStream2dFrame } from "./joiningStreamCamera2d.js";

/** Clearance above terrain so pipes rest on ground without floating or burying (scene metres). */
const PIPE_CLEARANCE = 0.85;
/** Joining Streams drains hug terrain — ignore elevated road decks (prevents sky arches). */
const JOIN_PIPE_CLEARANCE = 0.35;
/** Max vertical jump between successive join-pipe samples (scene metres). */
const JOIN_MAX_Y_STEP = 2.8;

/** Authoritative confluence meters along Mula–Mutha (never drainage-local 0). */
function getActualRiverChainageMeters(rec) {
  if (!rec) return Number.POSITIVE_INFINITY;
  const candidates = [
    rec.riverChainageMeters,
    rec.nearestChainageMeters,
    rec.connection?.riverChainage,
    rec.connection?.bankChainage,
    rec.connection?.alongM,
  ];
  for (const c of candidates) {
    if (Number.isFinite(c)) return c;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * Axis-aligned XZ bounds for a joining stream (full curve + river mouth).
 * Used to center the 2D map on the drain (pan only; zoom stays put).
 * @param {object} rec
 * @returns {{ minX:number, maxX:number, minZ:number, maxZ:number, center: THREE.Vector3 }|null}
 */
export function computeJoiningStreamFitXZ(rec) {
  if (!rec?.curve?.getPointAt) return null;
  const points = [];
  try {
    for (let i = 0; i <= 48; i++) points.push(rec.curve.getPointAt(i / 48));
  } catch {
    return null;
  }
  const river = rec.connection?.riverPoint;
  const bank = rec.connection?.bankPoint;
  for (const p of [river, bank, rec.outletPoint]) {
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
  // Pad short drains so the frame isn't paper-thin.
  const pad = Math.max(28, Math.max(maxX - minX, maxZ - minZ) * 0.08);
  minX -= pad;
  maxX += pad;
  minZ -= pad;
  maxZ += pad;
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    center: new THREE.Vector3((minX + maxX) * 0.5, SURFACE_Y, (minZ + maxZ) * 0.5),
  };
}

/**
 * Oblique aerial camera from drainage curve — NOT main-river chainage.
 * Prefer mid-channel look-at with outlet/confluence in frame.
 * @param {object} rec
 * @param {"drainage-focus"|"overview"} mode
 */
export function computeDrainageFocusPose(rec, mode = "drainage-focus") {
  if (!rec?.curve?.getPointAt) {
    console.warn("[JoiningStreams] Drainage has insufficient camera points");
    return null;
  }
  const points = [];
  try {
    for (let i = 0; i <= 48; i++) points.push(rec.curve.getPointAt(i / 48));
  } catch {
    console.warn("[JoiningStreams] Drainage has insufficient camera points");
    return null;
  }
  const river = rec.connection?.riverPoint;
  if (Number.isFinite(river?.x) && Number.isFinite(river?.z)) {
    points.push(new THREE.Vector3(river.x, Number.isFinite(river.y) ? river.y : SURFACE_Y, river.z));
  }
  const bounds = new THREE.Box3().setFromPoints(points);
  const center = bounds.getCenter(new THREE.Vector3());
  const radius = Math.max(35, bounds.getSize(new THREE.Vector3()).length() * 0.5);
  const source = points[0];
  const outlet = points[Math.min(48, points.length - 1)];
  const direction = new THREE.Vector3().subVectors(outlet, source);
  direction.y = 0;
  if (direction.lengthSq() < 1e-6) direction.set(1, 0, 0);
  else direction.normalize();
  const side = new THREE.Vector3(-direction.z, 0, direction.x);
  // 45-degree isometric view, looking back along the source-to-confluence axis.
  const horizontal = new THREE.Vector3()
    .addScaledVector(direction, -0.82)
    .addScaledVector(side, 0.57)
    .normalize();
  const view = horizontal.multiplyScalar(Math.SQRT1_2)
    .add(new THREE.Vector3(0, Math.SQRT1_2, 0))
    .normalize();
  const fov = mode === "overview" ? 55 : 50;
  const distance = radius / Math.sin(THREE.MathUtils.degToRad(fov * 0.5)) * 1.35;
  const position = center.clone().addScaledVector(view, Math.max(mode === "overview" ? 140 : 90, distance));
  const fitXZ = computeJoiningStream2dFrame(rec) || computeJoiningStreamFitXZ(rec);
  return { position, target: fitXZ?.center || center, fov, fitXZ };
}

/**
 * Continuous nalla water surfaces (shader ribbons).
 * Open ground = surface channel cut into terrain; under buildings = recessed culvert.
 * Joining Streams mode adds slim pipes / arrows / confluence mist via effects child.
 */
export function createNallaFlowSystem(dataset, drainageGroup, opts = {}) {
  const group = new THREE.Group();
  group.name = "nallaFlowSystem";
  group.visible = false;

  const pickables = drainageGroup?.userData?.pickables || [];
  const stations = dataset.corridor?.stations || [];
  const bridgeSpans = opts.getBridgeSpans?.() || dataset.bridgeSpans || [];
  const chainagePts = [...(dataset.chainage || [])].sort(
    (a, b) => (a.meters ?? 0) - (b.meters ?? 0),
  );
  const material = createNallaWaterMaterial();
  const selectedMaterial = createNallaWaterMaterial();
  selectedMaterial.uniforms.uSelectedBoost.value = 1;
  selectedMaterial.uniforms.uJoiningStyle.value = 1;
  selectedMaterial.uniforms.uOpacity.value = 0.9;

  if (!pickables.length) {
    group.userData.update = () => {};
    group.userData.records = [];
    group.userData.stats = { nallas: 0, connected: 0, unknownDir: 0 };
    group.userData.playReveal = () => {};
    group.userData.setActive = () => {};
    group.userData.setSelected = () => {};
    group.userData.setHovered = () => {};
    group.userData.setJoiningStreamsMode = () => {};
    return group;
  }

  const records = [];
  let unknownDir = 0;
  let connected = 0;
  const meshes = [];

  for (let i = 0; i < pickables.length; i++) {
    const path = pickables[i];
    if (!path.pts || path.pts.length < 2) continue;
    const rec = resolveNallaFlow(path, stations);
    rec.index = i;

    let ordered = rec.flowTowardEnd ? path.pts.slice() : path.pts.slice().reverse();

    for (const p of ordered) {
      if (Number.isFinite(p.lon) && Number.isFinite(p.lat)) {
        const fixed = validateLonLat(p.lon, p.lat);
        if (fixed) {
          p.lon = fixed.lon;
          p.lat = fixed.lat;
        }
      }
    }

    enrichChainage(rec, chainagePts, ordered, dataset, stations);

    rec.openGroundShare =
      ordered.reduce((s, p) => s + ((p.under || 0) < 0.2 ? 1 : 0), 0) / Math.max(1, ordered.length);

    const radius = channelRadius(rec);
    rec.channelRadius = radius;

    ordered = snapOutletToBank(ordered, rec, stations);
    enrichChainage(rec, chainagePts, ordered, dataset, stations);

    const curvePts = buildGroundedCurvePts(ordered, stations, rec, bridgeSpans, {
      joinMode: !!rec.connectsToRiver,
    });
    if (curvePts.length < 2) continue;

    // Full grounded path — never cut joining streams short of their chainage.
    const fullCurve = new THREE.CatmullRomCurve3(curvePts, false, "centripetal", 0.18);
    const fullLength = Math.max(1, fullCurve.getLength());
    rec.curve = fullCurve;
    rec.curveLength = fullLength;
    rec.fullCurveLength = fullLength;
    rec.lengthM = rec.lengthM || fullLength;
    rec.displayCurve = fullCurve;
    rec.displayCurveLength = fullLength;
    rec.displayChOffsetM = 0;
    rec.orderedPts = ordered;
    const endPt = fullCurve.getPointAt(1);
    rec.outletPoint = endPt.clone();
    if (rec.connection?.bankPoint) {
      rec.connection.bankPoint.y = endPt.y;
    }

    if (rec.connectsToRiver) connected++;
    if (rec.flowDirectionConfidence === "unknown") unknownDir++;

    // Smooth TubeGeometry: enough radial + tubular segments for professional pipe look
    // Connected Joining Streams nallas get higher quality; others stay lighter
    const isConnected = !!rec.connectsToRiver;
    const tubular = isConnected
      ? Math.max(80, Math.min(220, Math.floor(fullLength / 3.2)))
      : Math.max(24, Math.min(100, Math.floor(fullLength / 6)));
    const radial = isConnected ? 14 : 6;
    let geo;
    try {
      geo = new THREE.TubeGeometry(fullCurve, tubular, radius, radial, false);
    } catch {
      continue;
    }

    const mesh = new THREE.Mesh(geo, material);
    mesh.name = `nallaWater_${rec.id}`;
    mesh.renderOrder = 12;
    mesh.frustumCulled = true;
    mesh.userData.record = rec;
    group.add(mesh);
    meshes.push(mesh);
    records.push(rec);
  }

  // Stable dataset IDs from original pickable order — NEVER overwrite with river-nav order
  for (const r of records) {
    r.drainageId = `D-${(r.index ?? 0) + 1}`;
    r.displayId = r.drainageId;
    r.displayName = formatDisplayName(r);
  }

  // Joining Streams navigation: connected + given Upstream 01–N (one slot per Upstream name)
  const joiningEligible = [...records].filter((r) => isRiverConnectedDrainage(r));
  const byUpstream = new Map();
  const otherConnected = [];
  for (const r of joiningEligible) {
    const name = [r.meta?.name, r.meta?.nameEn, r.name, r.displayName, r.meta?.description].filter(Boolean).join(" ").trim();
    const m = /upstream\s*0*(\d+)/i.exec(name) || /stream[_\s-]*0*(\d+)/i.exec(name);
    if (!m) {
      otherConnected.push(r);
      continue;
    }
    const key = `upstream-${Number(m[1])}`;
    const prev = byUpstream.get(key);
    const len = Number(r.fullCurveLength || r.curveLength || r.lengthM || 0);
    if (!prev || len > Number(prev.fullCurveLength || prev.curveLength || prev.lengthM || 0)) {
      byUpstream.set(key, r);
    }
  }
  const riverOrderedRecords = [...byUpstream.values(), ...otherConnected].sort((a, b) => {
    const am = getActualRiverChainageMeters(a);
    const bm = getActualRiverChainageMeters(b);
    if (am !== bm) return am - bm;
    return String(a.drainageId).localeCompare(String(b.drainageId));
  });
  const navigationCount = riverOrderedRecords.length;
  riverOrderedRecords.forEach((r, i) => {
    r.navigationIndex = i;
    r.navigationNumber = i + 1;
    r.navigationCount = navigationCount;
    r.navIndex = i; // UI counter alias = river order
  });
  const navSet = new Set(riverOrderedRecords);
  for (const r of records) {
    r.navigationCount = navigationCount;
    if (!navSet.has(r)) {
      // Branch LineStrings of the same Upstream — keep mesh for 3D drainage,
      // but hide in Joining Streams (they stack into a solid cyan blotch in 2D).
      r.navigationIndex = undefined;
      r.navigationNumber = undefined;
      r.navIndex = undefined;
      r.isJoiningBranch = true;
    } else {
      r.isJoiningBranch = false;
    }
  }
  console.info("[nalla-flow] joining streams", {
    meshes: records.length,
    navigable: navigationCount,
    names: riverOrderedRecords.map((r) => r.meta?.name || r.name),
  });

  let revealT = 0;
  let active = false;
  let joiningMode = false;
  let activeNavIndex = 0;
  /** @type {null | { focusPose?: Function, startDrainageFlight?: Function, camera?: object, controls?: object, getCamera?: Function }} */
  let cameraSystem = null;
  /** @type {null | object} */
  let selectedRec = null;
  /** @type {null | object} */
  let hoveredRec = null;
  /** Temporary Main/Branch flash so the picked tube is obvious on the twin. */
  let sectionFlashUntil = 0;
  /** When true, only the selected Main/Branch tube(s) are visible (not the full joining network). */
  let isolateToSelected = false;
  /** @type {object[]} Records visible while a Main/Branch chip is active. */
  let isolatedRecs = [];

  group.userData.records = records;
  group.userData.riverOrderedRecords = riverOrderedRecords;
  group.userData.material = material;
  group.userData.getRecords = () => riverOrderedRecords.slice();
  group.userData.getRecordByPickMeta = (meta) => {
    if (!meta) return null;
    return (
      records.find((r) => r.meta === meta) ||
      records.find((r) => r.meta?.osmId && r.meta.osmId === meta.osmId) ||
      records.find((r) => r.name === meta.name)
    );
  };

  /**
   * Zoom-friendly XZ pick against river-connected joining curves.
   * Prefer this over thin TubeGeometry mesh hits when the camera is high.
   * @returns {null | { rec: object, point: THREE.Vector3, distM: number, t: number }}
   */
  group.userData.pickNearestConnected = (wx, wz, maxDistM = 80) => {
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) return null;
    let best = null;
    let bestD = maxDistM;
    for (const rec of riverOrderedRecords) {
      if (!isRiverConnectedDrainage(rec) || !rec?.curve?.getPointAt) continue;
      const len = Number(rec.curveLength || rec.lengthM || 120);
      const steps = Math.max(16, Math.min(96, Math.ceil(len / 6)));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const p = rec.curve.getPointAt(t);
        const d = Math.hypot(p.x - wx, p.z - wz);
        if (d < bestD) {
          bestD = d;
          best = { rec, point: p.clone(), distM: d, t };
        }
      }
    }
    return best;
  };

  group.userData.setCameraSystem = (sys) => {
    cameraSystem = sys || null;
  };

  group.userData.getNavigationRecords = () => riverOrderedRecords.slice();
  group.userData.getRiverOrderedRecords = () => riverOrderedRecords.slice();
  group.userData.getRecordByNavIndex = (index) => {
    if (!riverOrderedRecords.length) return null;
    const i = THREE.MathUtils.clamp(Math.round(Number(index) || 0), 0, riverOrderedRecords.length - 1);
    return riverOrderedRecords[i] || null;
  };
  group.userData.getNavigationIndex = (rec) => {
    if (rec == null) return activeNavIndex;
    if (Number.isFinite(rec.navigationIndex)) return rec.navigationIndex;
    return riverOrderedRecords.findIndex(
      (r) => r === rec || (r.drainageId && r.drainageId === rec.drainageId) || r.id === rec.id,
    );
  };
  group.userData.getRecord = (i) => group.userData.getRecordByNavIndex(i);
  group.userData.getCurrentRecord = () => selectedRec;
  group.userData.getNextRecord = () => {
    if (!riverOrderedRecords.length) return null;
    const i = Math.min(activeNavIndex + 1, riverOrderedRecords.length - 1);
    return riverOrderedRecords[i];
  };
  group.userData.getPreviousRecord = () => {
    if (!riverOrderedRecords.length) return null;
    const i = Math.max(activeNavIndex - 1, 0);
    return riverOrderedRecords[i];
  };
  group.userData.getNearestRecordToChainage = (meters) => {
    const m = Number(meters);
    if (!Number.isFinite(m) || !riverOrderedRecords.length) return null;
    let best = riverOrderedRecords[0];
    let bestD = Infinity;
    for (const r of riverOrderedRecords) {
      const cm = getActualRiverChainageMeters(r);
      if (!Number.isFinite(cm) || cm === Number.POSITIVE_INFINITY) continue;
      const d = Math.abs(cm - m);
      if (d < bestD) {
        bestD = d;
        best = r;
      }
    }
    return best;
  };

  group.userData.selectNavigationIndex = (index) => {
    if (!riverOrderedRecords.length) return null;
    const safeIndex = THREE.MathUtils.clamp(
      Math.round(Number(index) || 0),
      0,
      riverOrderedRecords.length - 1,
    );
    const record = riverOrderedRecords[safeIndex];
    if (!record) return null;
    activeNavIndex = safeIndex;
    group.userData.setSelected(record);
    return record;
  };

  /**
   * Select + fly camera to actual drainage curve. This is the ONLY camera entry for Joining Streams.
   * @param {object|number} recordOrIndex
   * @param {object} [_camera]
   * @param {object} [_controls]
   * @param {{ mode?: string }} [opts]
   */
  group.userData.focusRecord = (recordOrIndex, _camera, _controls, opts = {}) => {
    const record =
      typeof recordOrIndex === "number"
        ? group.userData.getRecordByNavIndex(recordOrIndex)
        : recordOrIndex;
    if (!record?.curve) {
      console.warn("[JoiningStreams] Drainage has insufficient camera points", recordOrIndex);
      return null;
    }
    if (!isRiverConnectedDrainage(record)) {
      console.warn("[JoiningStreams] Skipping non-connected drainage", record.drainageId || record.id);
      return null;
    }

    const index = Number.isFinite(record.navigationIndex)
      ? record.navigationIndex
      : group.userData.getNavigationIndex(record);
    activeNavIndex = Math.max(0, index);
    group.userData.setSelected(record);

    const mode = opts.mode || "drainage-focus";
    const pose = computeDrainageFocusPose(record, mode);
    if (!pose) {
      console.warn("[JoiningStreams] Drainage has insufficient camera points", record.drainageId || record.id);
      return null;
    }

    const sys = cameraSystem;
    const map2d = !!(
      state.cameraMode === "aerial" ||
      state.cameraMode === "top" ||
      state.cameraMode === "2d" ||
      sys?.isMap2D?.() ||
      sys?.camera?.isOrthographicCamera
    );
    if (sys?.startDrainageFlight) {
      const fit = map2d ? pose.fitXZ : null;
      // 2D: zoom+pan to locked screenshot framing (per-stream fit), not pan-only.
      const preserveZoom = map2d ? fit?.preserveZoom === true : false;
      sys.startDrainageFlight(pose.position, pose.target, {
        durMs: mode === "overview" ? 1100 : 900,
        fov: pose.fov,
        fitXZ: fit,
        preserveZoom,
        fitPad: Number.isFinite(fit?.fitPad) ? fit.fitPad : undefined,
      });
    } else if (sys?.focusPose) {
      sys.focusPose({
        toP: pose.position,
        toL: pose.target,
        dur: mode === "overview" ? 1.1 : 0.95,
        ease: "outCubic",
        fov: pose.fov,
      });
    } else {
      const camera = _camera || sys?.camera || sys?.getCamera?.();
      const controls = _controls || sys?.controls;
      if (camera && controls) {
        camera.userData.joiningStreamsFlight = {
          active: true,
          startPosition: camera.position.clone(),
          startTarget: controls.target.clone(),
          endPosition: pose.position.clone(),
          endTarget: pose.target.clone(),
          progress: 0,
          duration: mode === "overview" ? 1100 : 900,
        };
        controls.enabled = false;
      } else {
        console.warn("[JoiningStreams] No camera system bound — cannot fly to drainage");
      }
    }

    return {
      record,
      navigationIndex: activeNavIndex,
      navigationNumber: activeNavIndex + 1,
      chainageMeters: record.nearestChainageMeters ?? record.riverChainageMeters,
      chainageLabel: record.nearestChainageLabel || record.riverChainageLabel,
    };
  };
  group.userData.focusConfluence = (record = selectedRec) => {
    if (!record?.curve?.getPointAt) return null;
    group.userData.setSelected(record);
    const mouth = record.connection?.riverPoint || record.outletPoint || record.curve.getPointAt(1);
    const target = new THREE.Vector3(mouth.x, (Number.isFinite(mouth.y) ? mouth.y : SURFACE_Y) + 0.65, mouth.z);
    const tangent = record.curve.getTangentAt(0.98);
    tangent.y = 0;
    if (tangent.lengthSq() < 1e-6) tangent.set(1, 0, 0);
    tangent.normalize();
    const side = new THREE.Vector3(-tangent.z, 0, tangent.x);
    const position = target.clone()
      .addScaledVector(tangent, -36)
      .addScaledVector(side, 27)
      .add(new THREE.Vector3(0, 24, 0));
    if (cameraSystem?.startDrainageFlight) {
      cameraSystem.startDrainageFlight(position, target, { durMs: 800, fov: 44 });
    } else if (cameraSystem?.focusPose) {
      cameraSystem.focusPose({ toP: position, toL: target, dur: 0.8, ease: "outCubic", fov: 44 });
    }
    return record;
  };
  group.userData.focusDrainage = group.userData.focusRecord;

  const effects = createJoiningStreamsEffects(group, {
    uiRoot: opts.uiRoot,
    getCamera: opts.getCamera,
  });
  group.add(effects);
  group.userData.effects = effects;
  const activeProbeMesh = new THREE.Group();
  activeProbeMesh.name = "RiverEye_JoiningStreams_ActiveProbe";
  activeProbeMesh.visible = false;
  // White map pin head — high contrast on dark-gray joining pipes (2D + 3D).
  // DOM overlay supplies the chainage label above this point.
  const probeCore = new THREE.Mesh(
    new THREE.SphereGeometry(1.55, 24, 18),
    new THREE.MeshBasicMaterial({ color: 0x0f172a, toneMapped: false, depthTest: false }),
  );
  probeCore.renderOrder = 40;
  activeProbeMesh.add(probeCore);
  const probeSphere = new THREE.Mesh(
    new THREE.SphereGeometry(1.2, 24, 18),
    new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, depthTest: false }),
  );
  probeSphere.renderOrder = 41;
  activeProbeMesh.add(probeSphere);
  const probeHalo = new THREE.Mesh(
    new THREE.TorusGeometry(1.85, 0.12, 10, 40),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      toneMapped: false,
      depthTest: false,
    }),
  );
  probeHalo.rotation.x = -Math.PI / 2;
  probeHalo.renderOrder = 39;
  activeProbeMesh.add(probeHalo);
  const probeDisc = new THREE.Mesh(
    new THREE.CircleGeometry(2.3, 36),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.35,
      toneMapped: false,
      depthTest: false,
      side: THREE.DoubleSide,
    }),
  );
  probeDisc.rotation.x = -Math.PI / 2;
  probeDisc.position.y = -0.05;
  probeDisc.renderOrder = 38;
  activeProbeMesh.add(probeDisc);
  group.add(activeProbeMesh);
  group.userData.activeProbeMesh = activeProbeMesh;
  group.userData.setProbeVisible = (on) => { activeProbeMesh.visible = !!on && !!state.joiningStreamsMode; };
  group.userData.stats = {
    nallas: records.length,
    connected,
    joiningNavigable: riverOrderedRecords.length,
    unknownDir,
    style: "terrain-draped-channel",
    riverOrdered: riverOrderedRecords.length,
  };

  group.userData.setActive = (on) => {
    active = !!on;
    state.showNallaFlow = active;
    material.uniforms.uActive.value = active ? 1 : 0;
    selectedMaterial.uniforms.uActive.value = active ? 1 : 0;
    if (active) {
      revealT = 0;
      material.uniforms.uReveal.value = 0;
      selectedMaterial.uniforms.uReveal.value = 0;
      group.visible = true;
    } else {
      group.visible = false;
      material.uniforms.uReveal.value = 0;
      selectedMaterial.uniforms.uReveal.value = 0;
      effects.userData.setActive(false);
      selectedRec = null;
      hoveredRec = null;
    }
  };

  group.userData.playReveal = () => {
    revealT = 0;
    material.uniforms.uReveal.value = 0;
    selectedMaterial.uniforms.uReveal.value = 0;
    active = true;
    state.showNallaFlow = true;
    material.uniforms.uActive.value = 1;
    selectedMaterial.uniforms.uActive.value = 1;
    group.visible = true;
  };

  group.userData.setSelected = (recOrNull) => {
    selectedRec = recOrNull || null;
    if (selectedRec && Number.isFinite(selectedRec.navigationIndex)) {
      activeNavIndex = selectedRec.navigationIndex;
    }
    effects.userData.setSelected(selectedRec);
    if (joiningMode) syncJoiningMeshVisibility();
    for (const mesh of meshes) {
      const r = mesh.userData?.record;
      const isSel =
        isolateToSelected && isolatedRecs.length
          ? isolatedRecs.some((rec) => recordsMatchSel(rec, r))
          : recordsMatchSel(selectedRec, r);
      // Skip hidden non-selected branches; always paint the selected mesh(es).
      if (joiningMode && !mesh.visible && !isSel) continue;
      mesh.material = isSel ? selectedMaterial : material;
      mesh.renderOrder = isSel ? 14 : 12;
      if (isSel) mesh.visible = true;
    }
  };

  /** Geometry parts for Upstream N in KML order (joiningPart), else longest-first. */
  group.userData.getUpstreamBranchRecords = (upstreamNumber) => {
    const n = Math.round(Number(upstreamNumber));
    if (!Number.isFinite(n) || n < 1) return [];
    const hits = records.filter((r) => {
      const name = [r?.meta?.name, r?.meta?.nameEn, r?.name, r?.displayName, r?.meta?.description]
        .filter(Boolean)
        .join(" ");
      return Number(/upstream\s*0*(\d+)/i.exec(name)?.[1]) === n;
    });
    const hasPart = hits.some((r) => Number.isFinite(Number(r.meta?.joiningPart)));
    if (hasPart) {
      return hits.sort(
        (a, b) => Number(a.meta?.joiningPart ?? 0) - Number(b.meta?.joiningPart ?? 0),
      );
    }
    return hits.sort(
      (a, b) =>
        Number(b.fullCurveLength || b.curveLength || b.lengthM || 0) -
        Number(a.fullCurveLength || a.curveLength || a.lengthM || 0),
    );
  };

  /**
   * Logical Main / Branch groups for Upstream N (matches dock chips).
   * KML MultiGeometry: ordered stem lines + last N branch lines (from description
   * "incl. N branch(es)" — Upstream 07/09 = 2, Upstream 10 = 1).
   */
  group.userData.getUpstreamLogicalSections = (upstreamNumber) => {
    const parts = group.userData.getUpstreamBranchRecords(upstreamNumber);
    if (!parts.length) return [];
    let nBranch = 0;
    for (const p of parts) {
      const bc = Number(p.meta?.branchCount);
      if (Number.isFinite(bc) && bc > nBranch) nBranch = bc;
    }
    if (!nBranch) {
      // Fallback when description missing: ≤3 parts → one chip each; else assume 2 forks.
      nBranch = parts.length <= 3 ? Math.max(0, parts.length - 1) : Math.min(2, parts.length - 1);
    }
    nBranch = Math.max(0, Math.min(nBranch, parts.length - 1));
    if (parts.length <= 1 || nBranch <= 0) {
      return [{ j: 0, recs: parts.slice(), pick: parts[0] }];
    }
    // When every LineString is its own chip (3 or fewer total), keep 1:1 mapping.
    if (parts.length <= 3 && parts.length === nBranch + 1) {
      return parts.map((rec, j) => ({ j, recs: [rec], pick: rec }));
    }
    const mainParts = parts.slice(0, parts.length - nBranch);
    const branchParts = parts.slice(parts.length - nBranch);
    const mainPick = [...mainParts].sort(
      (a, b) =>
        Number(b.fullCurveLength || b.curveLength || b.lengthM || 0) -
        Number(a.fullCurveLength || a.curveLength || a.lengthM || 0),
    )[0];
    const out = [{ j: 0, recs: mainParts.length ? mainParts : [parts[0]], pick: mainPick || parts[0] }];
    branchParts.forEach((rec, i) => {
      out.push({ j: i + 1, recs: [rec], pick: rec });
    });
    return out;
  };

  /**
   * Highlight Main (j=0) or Branch j for Upstream N — only that section, not the full network.
   * Pulses the selected tube brightly for a few seconds.
   * @param {number} upstreamNumber 1–10
   * @param {number|string} sectionJ 0=main, 1+=branch, "all"=main stem only
   */
  group.userData.selectUpstreamSection = (upstreamNumber, sectionJ = 0) => {
    const logical = group.userData.getUpstreamLogicalSections(upstreamNumber);
    if (!logical.length) return null;
    let groupSec = logical[0];
    if (!(sectionJ === "all" || sectionJ == null || sectionJ === "")) {
      const j = Math.max(0, Math.round(Number(sectionJ)) || 0);
      groupSec = logical.find((s) => s.j === j) || logical[Math.min(j, logical.length - 1)] || logical[0];
    }
    isolateToSelected = true;
    isolatedRecs = (groupSec.recs || []).filter(Boolean);
    const rec = groupSec.pick || isolatedRecs[0];
    const now = state.elapsed != null ? state.elapsed : performance.now() * 0.001;
    sectionFlashUntil = now + 2.6;
    group.userData.setSelected(rec);
    // setSelected may clear isolatedRecs via re-entry — restore after paint.
    isolatedRecs = (groupSec.recs || []).filter(Boolean);
    syncJoiningMeshVisibility();
    return rec;
  };

  group.userData.setJoiningIsolateSelected = (on) => {
    isolateToSelected = !!on;
    if (!on) isolatedRecs = [];
    syncJoiningMeshVisibility();
    for (const mesh of meshes) {
      const r = mesh.userData?.record;
      const isSel = recordsMatchSel(selectedRec, r);
      mesh.material = isSel ? selectedMaterial : material;
      mesh.renderOrder = isSel ? 14 : 12;
    }
  };

  group.userData.setHovered = (recOrNull, sample = null) => {
    hoveredRec = recOrNull || null;
    effects.userData.setHovered?.(hoveredRec, sample || null);
  };

  function recordsMatchSel(a, b) {
    if (!a || !b) return false;
    // drainageId is unique per tube — never match on shared Upstream display name / id.
    return a === b || (a.drainageId && b.drainageId && a.drainageId === b.drainageId);
  }

  function syncJoiningMeshVisibility() {
    for (const mesh of meshes) {
      const r = mesh.userData?.record;
      if (!joiningMode) {
        mesh.visible = true;
        continue;
      }
      if (!isRiverConnectedDrainage(r)) {
        mesh.visible = false;
        continue;
      }
      // Section / stream pick: only that Main or Branch tube(s) — never the full network.
      if (isolateToSelected) {
        if (isolatedRecs.length) {
          mesh.visible = isolatedRecs.some((rec) => recordsMatchSel(rec, r));
        } else if (selectedRec) {
          mesh.visible = recordsMatchSel(selectedRec, r);
        } else {
          mesh.visible = false;
        }
        continue;
      }
      // Overview: primary Upstream stems only (hide side forks).
      mesh.visible = !r.isJoiningBranch;
    }
  }

  group.userData.setJoiningStreamsMode = (on) => {
    joiningMode = !!on;
    material.uniforms.uJoiningStyle.value = joiningMode ? 1 : 0;
    selectedMaterial.uniforms.uJoiningStyle.value = 1;
    // Dim idle primaries; selected drain stays bright
    material.uniforms.uOpacity.value = joiningMode ? 0.4 : 0.9;
    selectedMaterial.uniforms.uOpacity.value = joiningMode ? 0.92 : 0.94;
    syncJoiningMeshVisibility();
    effects.userData.setActive(joiningMode && active);
    const banks = drainageGroup?.userData?.staticBanks;
    if (banks) banks.visible = !joiningMode;
    const fill = drainageGroup?.userData?.staticFill;
    if (fill) fill.visible = false;
    if (!joiningMode) {
      selectedRec = null;
      hoveredRec = null;
      sectionFlashUntil = 0;
      isolateToSelected = false;
      isolatedRecs = [];
      effects.userData.setSelected(null);
      effects.userData.setHovered?.(null);
      material.uniforms.uSelectedBoost.value = 0;
      selectedMaterial.uniforms.uSelectedBoost.value = 1;
      for (const mesh of meshes) {
        mesh.visible = true;
        mesh.material = material;
      }
      if (banks) banks.visible = true;
    }
  };

  function updateJoiningStreamsAnimation(elapsed, camera) {
    const progress = Number(window.RiverEyeJoiningStreams?.getPosition?.() ?? 0) / 100;
    if (state.joiningStreamsMode && activeProbeMesh.visible && selectedRec?.curve?.getPointAt) {
      const point = selectedRec.curve.getPointAt(THREE.MathUtils.clamp(progress, 0, 1));
      // Sit clearly above the dark pipe so the pin doesn't sink into the mesh.
      const map2d =
        state.cameraMode === "aerial" ||
        state.cameraMode === "top" ||
        state.cameraMode === "2d";
      activeProbeMesh.position.set(point.x, point.y + (map2d ? 2.4 : 1.8), point.z);
      const pulse = 1 + 0.1 * Math.sin(elapsed * 3.6);
      probeHalo.scale.setScalar(pulse);
      probeHalo.material.opacity = 0.75 + 0.2 * (0.5 + 0.5 * Math.sin(elapsed * 3.6));
      // Slightly larger in 2D so it reads on the pipe from top-down.
      const s = map2d ? 1.35 : 1;
      activeProbeMesh.scale.setScalar(s);
    }
    // updateProbe projects the active 3D marker every frame into the UI viewport.
    window.RiverEyeJoiningStreams?.updateProbe?.(camera);
  }

  function update(dt, camera) {
    const want = !!state.showDrainage;
    if (want !== active) {
      if (want) group.userData.playReveal();
      else group.userData.setActive(false);
    }
    if (!want) {
      group.visible = false;
      if (joiningMode || state.joiningStreamsMode) effects.userData.setActive(false);
      return;
    }
    group.visible = true;
    const t = state.elapsed != null ? state.elapsed : material.uniforms.uTime.value + dt;
    material.uniforms.uTime.value = t;
    selectedMaterial.uniforms.uTime.value = t;
    const fxOn = !!(joiningMode || state.joiningStreamsMode);
    updateJoiningStreamsAnimation(t, camera);
    material.uniforms.uFlowSpeed.value = fxOn
      ? Math.min(0.38, state.nallaFlowSpeed ?? 0.38)
      : state.nallaFlowSpeed ?? 0.65;
    selectedMaterial.uniforms.uFlowSpeed.value = material.uniforms.uFlowSpeed.value;
    material.uniforms.uActive.value = 1;
    selectedMaterial.uniforms.uActive.value = 1;
    material.uniforms.uJoiningStyle.value = fxOn ? 1 : 0;
    selectedMaterial.uniforms.uJoiningStyle.value = 1;
    material.uniforms.uOpacity.value = fxOn ? 0.72 : 0.9;
    selectedMaterial.uniforms.uOpacity.value = fxOn ? 0.86 : 0.94;

    if (revealT < 1) {
      revealT = Math.min(1, revealT + dt * 1.4);
      material.uniforms.uReveal.value = revealT;
      selectedMaterial.uniforms.uReveal.value = revealT;
    } else {
      material.uniforms.uReveal.value = 1;
      selectedMaterial.uniforms.uReveal.value = 1;
    }

    // Main / Branch chip flash: pulse only the selected tube (others stay hidden).
    if (fxOn && sectionFlashUntil > 0) {
      const now = t;
      if (now < sectionFlashUntil) {
        const remain = sectionFlashUntil - now;
        const envelope = remain > 0.45 ? 1 : Math.max(0, remain / 0.45);
        const pulse = 0.55 + 0.45 * Math.sin(now * 9.5);
        selectedMaterial.uniforms.uSelectedBoost.value = 1 + 1.35 * pulse * envelope;
        selectedMaterial.uniforms.uOpacity.value = 0.98;
      } else {
        sectionFlashUntil = 0;
        selectedMaterial.uniforms.uSelectedBoost.value = 1;
      }
    }

    // Effects update only while Joining Streams is on — no per-frame mesh visibility loop
    if (fxOn) effects.userData.update(dt, camera);
  }

  group.userData.update = update;
  return group;
}

/**
 * Densify + drape on terrain. Tube center ≈ ground + radius + clearance.
 * Joining Streams: never lift onto elevated road decks (that caused sky arches).
 */
function buildGroundedCurvePts(ordered, stations, rec, bridgeSpans = [], opts = {}) {
  const joinMode = !!opts.joinMode || !!rec?.connectsToRiver;
  const dense = densifyPolyline(ordered, joinMode ? 5 : 6);
  const clearance = joinMode ? JOIN_PIPE_CLEARANCE : PIPE_CLEARANCE;
  const pts = [];
  for (let i = 0; i < dense.length; i++) {
    const p = dense[i];
    let ground = terrainHeightAt(p.x, p.z, stations);
    if (!Number.isFinite(ground)) ground = Number.isFinite(p.y) ? p.y : SURFACE_Y;

    let y;
    if (joinMode) {
      // Terrain only — drains stay on the ground even beside flyovers.
      y = Math.max(ground, SURFACE_Y - 0.2) + clearance + (rec.channelRadius || 2) * 0.15;
    } else {
      const roadY = roadBridgeYAt(p.x, p.z, bridgeSpans);
      y = Math.max(ground, roadY ?? -Infinity, SURFACE_Y) + clearance;
    }

    // Clamp vertical spikes so CatmullRom cannot arch into the sky.
    if (joinMode && pts.length) {
      const prev = pts[pts.length - 1];
      const dy = y - prev.y;
      if (Math.abs(dy) > JOIN_MAX_Y_STEP) {
        y = prev.y + Math.sign(dy) * JOIN_MAX_Y_STEP;
      }
    }
    pts.push(new THREE.Vector3(p.x, y, p.z));
  }
  return pts;
}

/** Re-sample Y after trimming so the short mouth stays glued to terrain. */
function regroundJoinPts(pts, stations) {
  if (!pts?.length) return pts || [];
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    let ground = terrainHeightAt(p.x, p.z, stations);
    if (!Number.isFinite(ground)) ground = p.y;
    let y = Math.max(ground, SURFACE_Y - 0.2) + JOIN_PIPE_CLEARANCE;
    if (out.length) {
      const prev = out[out.length - 1];
      const dy = y - prev.y;
      if (Math.abs(dy) > JOIN_MAX_Y_STEP) y = prev.y + Math.sign(dy) * JOIN_MAX_Y_STEP;
    }
    out.push(new THREE.Vector3(p.x, y, p.z));
  }
  return out;
}

function roadBridgeYAt(x, z, spans) {
  let highest = -Infinity;
  for (const bridge of spans || []) {
    const a = bridge.start;
    const b = bridge.end;
    if (!Number.isFinite(bridge.deckY) || !Number.isFinite(a?.x) || !Number.isFinite(a?.z) || !Number.isFinite(b?.x) || !Number.isFinite(b?.z)) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    if (len2 < 1e-6) continue;
    const t = THREE.MathUtils.clamp(((x - a.x) * dx + (z - a.z) * dz) / len2, 0, 1);
    const px = a.x + dx * t;
    const pz = a.z + dz * t;
    const roadHalfWidth = Math.max(5, Number(bridge.widthM) * 0.5 || 7);
    if ((x - px) ** 2 + (z - pz) ** 2 > roadHalfWidth ** 2) continue;
    highest = Math.max(highest, bridge.deckY + 0.1);
  }
  return Number.isFinite(highest) ? highest : null;
}

function densifyPolyline(pts, stepM) {
  if (!pts?.length) return [];
  if (pts.length < 2) return pts.slice();
  const out = [{ ...pts[0] }];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const dist = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(dist / Math.max(2, stepM)));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const under = Math.max(a.under || 0, b.under || 0);
      if (
        Number.isFinite(a.lon) &&
        Number.isFinite(b.lon) &&
        Number.isFinite(a.lat) &&
        Number.isFinite(b.lat)
      ) {
        const lon = a.lon + (b.lon - a.lon) * t;
        const lat = a.lat + (b.lat - a.lat) * t;
        try {
          const loc = lonLatToLocal(lon, lat);
          out.push({
            x: loc.x,
            z: loc.z,
            lon,
            lat,
            y: a.y != null && b.y != null ? a.y + (b.y - a.y) * t : a.y,
            under,
          });
          continue;
        } catch {
          /* XZ fallback */
        }
      }
      out.push({
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        y: a.y != null && b.y != null ? a.y + (b.y - a.y) * t : a.y,
        lon: Number.isFinite(a.lon) && Number.isFinite(b.lon) ? a.lon + (b.lon - a.lon) * t : a.lon,
        lat: Number.isFinite(a.lat) && Number.isFinite(b.lat) ? a.lat + (b.lat - a.lat) * t : a.lat,
        under,
      });
    }
  }
  return out;
}

/** Prefer KML <name> / name:en / int_name — never invent labels or show D-IDs. */
export function formatNallaDisplayName(rec, _displayId) {
  return formatDisplayName(rec);
}

function snapOutletToBank(ordered, rec, stations) {
  // Only extend geometry for drainages already verified as river-connected
  const mouth = rec.connection?.riverPoint || rec.connection?.bankPoint;
  if (!rec.connectsToRiver || !mouth) return ordered;
  const bank = mouth;
  if (!ordered.length) return ordered;
  const last = ordered[ordered.length - 1];
  const gap = Math.hypot(last.x - bank.x, last.z - bank.z);
  const radius = rec.channelRadius || 2;
  const mouthY = SURFACE_Y + Math.max(0.4, radius * 0.35);

  // Refuse long fake bridges — connection should already be near the bank
  if (gap > 80) return ordered;

  const withoutTip = ordered.slice();
  while (withoutTip.length > 2) {
    const t = withoutTip[withoutTip.length - 1];
    if (Math.hypot(t.x - bank.x, t.z - bank.z) < 4) withoutTip.pop();
    else break;
  }

  const stIdx = bank.stationIndex;
  const st = Number.isFinite(stIdx) ? stations[stIdx] : null;
  if (st && gap > 2) {
    const half = Math.max(8, st.halfWidth || 40);
    const fx = st.flowX ?? 0;
    const fz = st.flowZ ?? 1;
    const lx = -fz;
    const lz = fx;
    const tip = withoutTip[withoutTip.length - 1];
    const side = Math.sign((tip.x - st.x) * lx + (tip.z - st.z) * lz) || 1;
    const approach = {
      x: st.x + lx * half * 0.95 * side,
      z: st.z + lz * half * 0.95 * side,
      y: terrainHeightAt(st.x + lx * half * 0.95 * side, st.z + lz * half * 0.95 * side, stations) || tip.y,
      lon: last.lon,
      lat: last.lat,
      under: 0,
    };
    if (Math.hypot(tip.x - approach.x, tip.z - approach.z) > 1.5) {
      withoutTip.push(approach);
    }
  }

  withoutTip.push({
    x: bank.x,
    z: bank.z,
    y: mouthY,
    lon: last.lon,
    lat: last.lat,
    under: 0,
  });
  // Preserve authoritative bank-gap; do NOT invent connectsToRiver here
  if (Number.isFinite(rec.connection?.distanceToBank)) {
    rec.distanceToRiverM = Math.round(rec.connection.distanceToBank * 10) / 10;
  }
  return withoutTip;
}

function enrichChainage(rec, chainagePts, ordered, dataset, stations = []) {
  // River connection chainage — NEVER use drainage-local distance 0
  const focus =
    rec.connection?.bankPoint ||
    rec.connection?.riverPoint ||
    rec.outletPoint ||
    ordered[ordered.length - 1] ||
    ordered[0];

  let meters = null;

  // 1) Nearest corridor station.along (authoritative river meters)
  if (focus && stations?.length) {
    let best = null;
    let bestD = Infinity;
    const step = Math.max(1, Math.floor(stations.length / 400));
    for (let i = 0; i < stations.length; i += step) {
      const st = stations[i];
      const d = Math.hypot(st.x - focus.x, st.z - focus.z);
      if (d < bestD) {
        bestD = d;
        best = st;
      }
    }
    if (best) {
      const i0 = stations.indexOf(best);
      for (let i = Math.max(0, i0 - 24); i <= Math.min(stations.length - 1, i0 + 24); i++) {
        const st = stations[i];
        const d = Math.hypot(st.x - focus.x, st.z - focus.z);
        if (d < bestD) {
          bestD = d;
          best = st;
        }
      }
      if (Number.isFinite(best.along)) meters = best.along;
    }
  }

  // 2) Nearest labeled chainage stake by XZ (if present)
  if (focus && chainagePts?.length) {
    let best = null;
    let bestD = Infinity;
    for (const c of chainagePts) {
      if (!Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
      const d = Math.hypot(c.x - focus.x, c.z - focus.z);
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    if (best && Number.isFinite(best.meters)) {
      // Prefer stake if it is reasonably close; otherwise keep station.along
      if (meters == null || bestD < 80) meters = best.meters;
    }
  }

  // 3) Fallback: connection.alongM only if non-zero / finite
  if (meters == null && Number.isFinite(rec.connection?.alongM)) {
    meters = rec.connection.alongM;
  }

  rec.nearestChainageMeters = Number.isFinite(meters) ? meters : null;
  rec.nearestChainageLabel =
    rec.nearestChainageMeters != null ? metersToStation(rec.nearestChainageMeters) : "—";
  // Explicit river-chainage field (UI must not confuse with local 0+000)
  rec.riverChainageMeters = rec.nearestChainageMeters;
  rec.riverChainageLabel = rec.nearestChainageLabel;
  if (rec.connection) {
    rec.connection.alongM = Number.isFinite(meters) ? meters : rec.connection.alongM;
    rec.connection.riverChainage = rec.connection.alongM;
    rec.connection.bankChainage = rec.connection.alongM;
  }

  if (rec.distanceToRiverM == null && rec.connection?.distanceToBank != null) {
    rec.distanceToRiverM = rec.connection.distanceToBank;
  } else if (rec.distanceToRiverM == null && rec.connection?.distance != null) {
    rec.distanceToRiverM = rec.connection.distance;
  }

  const end = ordered[ordered.length - 1];
  if (end) {
    if (Number.isFinite(end.lon) && Number.isFinite(end.lat)) {
      const fixed = validateLonLat(end.lon, end.lat);
      rec.outletLon = fixed?.lon ?? end.lon;
      rec.outletLat = fixed?.lat ?? end.lat;
    } else if (dataset?.frame?.toLonLat) {
      const ll = dataset.frame.toLonLat(end.x, end.z);
      const fixed = validateLonLat(ll.lon, ll.lat);
      rec.outletLon = fixed?.lon ?? ll.lon;
      rec.outletLat = fixed?.lat ?? ll.lat;
    }
  }
}

/** Max visible length for joining-stream tubes (mouth toward confluence). */
const JOIN_DISPLAY_MAX_M = 120;

/** Keep the outlet end of a polyline, capped to maxM along XZ. */
function trimPolylineToOutletMeters(pts, maxM) {
  if (!pts?.length || pts.length < 2) return pts || [];
  const cap = Math.max(24, Number(maxM) || JOIN_DISPLAY_MAX_M);
  let acc = 0;
  let i = pts.length - 1;
  while (i > 0 && acc < cap) {
    const a = pts[i - 1];
    const b = pts[i];
    acc += Math.hypot(b.x - a.x, b.z - a.z);
    i -= 1;
  }
  const sliced = pts.slice(Math.max(0, i));
  return sliced.length >= 2 ? sliced : pts.slice(-2);
}

/** Channel radii from KML waterway / width when present. */
function channelRadius(rec) {
  // Joining streams: a little wider so the drain reads clearly in 2D/3D.
  if (rec.connectsToRiver) {
    const name = String(rec.meta?.name || rec.name || "");
    return /branch[-\s]*[12]/i.test(name) ? 4.4 : 7.0;
  }
  const ww = String(rec.meta?.waterway || "").toLowerCase();
  const L = rec.lengthM || 100;
  const open = rec.openGroundShare ?? 1;
  const widthM = Number(rec.meta?.width);
  let r = 2.0;
  if (Number.isFinite(widthM) && widthM > 0) {
    r = THREE.MathUtils.clamp(widthM * 0.12, 1.4, 3.6);
  } else if (ww === "canal") r = 2.7;
  else if (ww === "drain") r = 2.4;
  else if (ww === "stream") r = 2.2;
  else if (ww === "ditch") r = 1.7;
  if (L > 900) r *= 1.12;
  else if (L > 450) r *= 1.06;
  r *= 0.92 + open * 0.12;
  return Math.min(3.4, Math.max(1.4, r));
}
