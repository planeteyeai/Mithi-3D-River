import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { state } from "../state.js";
import { SURFACE_Y } from "./river.js";
import { computeSceneBounds, computeKmlOverviewBounds, computeActiveSceneBounds } from "../geo/sceneBounds.js";
import {
  stationAt,
  alongRiverPose,
  chainageGisAerialPose,
  fullRiverOverviewPose,
  heightForWidth,
  nearestStationU,
  smoothTangent,
  terrainCameraOpts,
  CHAINAGE_EYE_HEIGHT,
  CHAINAGE_BACK_M,
  CHAINAGE_LOOK_ABOVE,
  CHAINAGE_LOOK_AHEAD,
  CHAINAGE_FOV,
} from "./riverCamera.js";

export function sceneName(mode) {
  switch (mode) {
    case "overview":
      return "OVERVIEW · 3D SCENE";
    case "local":
      return "LOCAL 3D · SELECTED SEGMENT";
    case "bathymetry":
    case "cutaway":
      return "BATHYMETRY INSPECT";
    case "aerial":
    case "top":
    case "2d":
      return "2D · ORTHOGRAPHIC TOP VIEW";
    case "follow":
      return "RIVER PATH FOLLOW";
    case "cinematic":
      return "WATER FLOW CINEMATIC";
    case "orbit":
    default:
      return "FREE ORBIT";
  }
}

export function createCameraSystem(canvas, dataset) {
  const stations = dataset.corridor.stations;
  const b = dataset.sceneBounds || computeSceneBounds(dataset);
  const fullOverviewBounds =
    dataset.activeSceneBounds ||
    dataset.kmlOverviewBounds ||
    computeActiveSceneBounds(dataset) ||
    computeKmlOverviewBounds(dataset);
  // The initial Mandovi 3D view is a neighborhood-scale riverfront view so
  // mapped houses, roofs and canopy read as models. The 2D map keeps its own
  // inspection framing, and users can still zoom out to the complete corridor.
  const overviewBounds = dataset.isMandovi
    ? mandoviSettlementBounds(stations)
    : fullOverviewBounds;
  const dtmCam = terrainCameraOpts(dataset.dtm);
  const midU = stations[dataset.corridor.midPathIdx ?? Math.floor(stations.length / 2)].t;
  const diag = Math.hypot(b.spanX, b.spanZ);
  const mapLookY =
    dtmCam.terrainLookY != null ? dtmCam.terrainLookY : SURFACE_Y;
  const mapAltitude = Math.max(diag * 0.35, 1800);

  /** Mean open-water width along the corridor (metres). */
  function meanRiverWidthM() {
    let sum = 0;
    let n = 0;
    const step = Math.max(1, Math.floor(stations.length / 100));
    for (let i = 0; i < stations.length; i += step) {
      sum += Math.max(18, stations[i].halfWidth || 40) * 2;
      n += 1;
    }
    return sum / Math.max(1, n);
  }

  /**
   * Inspection frustum height (world metres at zoom=1).
   * Sized so the river band fills ~25–40% of screen height — NOT full AOI fit.
   */
  const riverBandM = Math.max(90, meanRiverWidthM() * 2.05);
  const MAP2D_VIEW_HEIGHT_M = THREE.MathUtils.clamp(riverBandM / 0.3, 900, 2400);
  /** Default ortho zoom for the reference GIS framing (1 = MAP2D_VIEW_HEIGHT_M). */
  const MAP2D_DEFAULT_ZOOM = 1;

  /** Perspective for Overview / orbit / cinematic. */
  const perspCamera = new THREE.PerspectiveCamera(48, 1, 1.2, 120000);
  perspCamera.up.set(0, 1, 0);

  /** Orthographic for true GIS-style 2D top-down. */
  const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 200000);
  orthoCamera.up.set(0, 0, 1);

  let activeCamera = perspCamera;

  const controls = new OrbitControls(perspCamera, canvas);
  controls.enableDamping = true;
  // High factor so the view tracks the grab and stops with the button, instead of coasting.
  controls.dampingFactor = 0.42;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 12;
  controls.maxDistance = diag * 3.2;
  controls.minZoom = 0.35;
  controls.maxZoom = 12;
  controls.enablePan = true;
  controls.screenSpacePanning = true;
  // Slower mouse / wheel so users can study drainage & terrain without overshoot
  const ORBIT_SPEED = { rotate: 0.28, zoom: 0.48, pan: 0.38 };
  controls.rotateSpeed = ORBIT_SPEED.rotate;
  controls.zoomSpeed = ORBIT_SPEED.zoom;
  controls.panSpeed = ORBIT_SPEED.pan;
  controls.enabled = true;

  const tmpP = new THREE.Vector3();
  const tmpL = new THREE.Vector3();
  const tmpUp = new THREE.Vector3(0, 1, 0);
  const smoothP = new THREE.Vector3();
  const smoothL = new THREE.Vector3();
  const smoothUp = new THREE.Vector3(0, 1, 0);
  const NORTH_UP = new THREE.Vector3(0, 0, 1);
  let followInited = false;
  let localTransition = null;
  let orientTransition = null;
  let zoomTransition = null;

  const COMPASS_AZIMUTH = {
    n: Math.PI,
    ne: Math.PI * 0.75,
    e: Math.PI * 0.5,
    se: Math.PI * 0.25,
    s: 0,
    sw: -Math.PI * 0.25,
    w: -Math.PI * 0.5,
    nw: -Math.PI * 0.75,
  };

  function st(u) {
    return stationAt(stations, u);
  }

  function isMap2D() {
    const m = state.cameraMode;
    return m === "aerial" || m === "top" || m === "2d";
  }

  function getCamera() {
    return activeCamera;
  }

  function viewportSize() {
    const w = canvas.clientWidth || window.innerWidth || 1;
    const h = canvas.clientHeight || window.innerHeight || 1;
    return { w, h, aspect: Math.max(0.5, w / Math.max(1, h)) };
  }

  /** Focus XZ for default 2D entry — mid corridor / selection / hover (not full AOI). */
  function map2dFocusXZ() {
    const chain = dataset.chainage;
    if (state.selectedChainageMeters != null && chain?.length) {
      const p = chain.find((c) => c.meters === state.selectedChainageMeters);
      if (p && p.x != null && p.z != null) {
        return {
          x: p.x,
          z: p.z,
          u: nearestStationU(stations, p.x, p.z),
        };
      }
    }
    if (state.hover?.x != null && state.hover?.z != null) {
      return {
        x: state.hover.x,
        z: state.hover.z,
        u: nearestStationU(stations, state.hover.x, state.hover.z),
      };
    }
    const mid = st(midU);
    return { x: mid.x, z: mid.z, u: midU };
  }

  /**
   * Default 2D map bearing: geographic north-up (+Z on screen), matching the
   * RiverEye GIS / orthophoto framing. Compass still spins camera.up freely.
   */
  function map2dUpAt(_u) {
    return NORTH_UP.clone();
  }

  /** Orthographic window at inspection scale (not full-project fit). */
  function syncOrthoFrustum(aspect = viewportSize().aspect) {
    const viewH = MAP2D_VIEW_HEIGHT_M;
    const viewW = viewH * aspect;
    orthoCamera.left = -viewW * 0.5;
    orthoCamera.right = viewW * 0.5;
    orthoCamera.top = viewH * 0.5;
    orthoCamera.bottom = -viewH * 0.5;
    orthoCamera.near = 1;
    orthoCamera.far = 200000;
    orthoCamera.updateProjectionMatrix();
  }

  function lockMap2DControls() {
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = 0;
    // Pan + zoom only — bearing via compass (camera.up). Never tilt.
    controls.enableRotate = false;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
  }

  function unlockPerspectiveControls() {
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.enableRotate = true;
    controls.enablePan = true;
  }

  function enterMap2D({ animate = true } = {}) {
    const fromP = activeCamera.position.clone();
    const fromL = controls.target.clone();
    const fromUp = activeCamera.up.clone().normalize();

    syncOrthoFrustum();
    orthoCamera.zoom = MAP2D_DEFAULT_ZOOM;
    orthoCamera.updateProjectionMatrix();

    activeCamera = orthoCamera;
    controls.object = orthoCamera;
    lockMap2DControls();

    const focus = map2dFocusXZ();
    // True top-down, north-up — same plan view as the reference 2D screenshots
    const up = NORTH_UP.clone();
    tmpP.set(focus.x, mapLookY + mapAltitude, focus.z);
    tmpL.set(focus.x, mapLookY, focus.z);
    tmpUp.copy(up);

    state.cameraMode = "aerial";
    state.playing = false;
    state.visualMode = "landscape";
    controls.enabled = true;
    followInited = false;
    orientTransition = null;
    zoomTransition = null;

    if (!animate) {
      snapTo(tmpP, tmpL, tmpUp);
      return;
    }

    orthoCamera.position.copy(fromP);
    orthoCamera.up.copy(fromUp);
    controls.target.copy(fromL);
    orthoCamera.lookAt(fromL);

    localTransition = {
      fromP,
      fromL,
      fromUp,
      toP: tmpP.clone(),
      toL: tmpL.clone(),
      toUp: up.clone(),
      t: 0,
      dur: 1.05,
      releaseMode: "aerial",
    };
  }

  function exitMap2D({ preserveUp = false } = {}) {
    if (activeCamera === perspCamera) {
      unlockPerspectiveControls();
      if (state.cameraMode === "aerial" || state.cameraMode === "top" || state.cameraMode === "2d") {
        state.cameraMode = "overview";
      }
      return;
    }
    perspCamera.position.copy(orthoCamera.position);
    if (preserveUp) {
      // Keep map bearing for a continuous 2D→3D fly (avoids an instant world-up snap).
      perspCamera.up.copy(orthoCamera.up);
      if (perspCamera.up.lengthSq() < 1e-8) perspCamera.up.set(0, 1, 0);
      else perspCamera.up.normalize();
    } else {
      perspCamera.up.set(0, 1, 0);
    }
    activeCamera = perspCamera;
    controls.object = perspCamera;
    unlockPerspectiveControls();
    perspCamera.lookAt(controls.target);
    controls.update();
    if (state.cameraMode === "aerial" || state.cameraMode === "top" || state.cameraMode === "2d") {
      state.cameraMode = "overview";
    }
  }

  function takeManualControl() {
    if (state.cinematicActive) return;
    // Cancel scripted tweens; keep true 2D top-down when in map mode
    localTransition = null;
    orientTransition = null;
    zoomTransition = null;
    if (isMap2D()) {
      lockMap2DControls();
      // Keep camera directly above target (no tilt); preserve map bearing
      activeCamera.position.x = controls.target.x;
      activeCamera.position.z = controls.target.z;
      activeCamera.position.y = Math.max(activeCamera.position.y, mapLookY + 200);
      activeCamera.up.y = 0;
      if (activeCamera.up.lengthSq() < 1e-8) {
        activeCamera.up.copy(NORTH_UP);
      } else activeCamera.up.normalize();
      activeCamera.lookAt(controls.target);
      controls.enabled = true;
      return;
    }
    if (state.cameraMode === "follow" || state.cameraMode === "local") {
      state.playing = false;
      state.cameraMode = "orbit";
    }
    activeCamera.up.set(0, 1, 0);
    activeCamera.lookAt(controls.target);
    controls.enabled = true;
  }

  controls.addEventListener("start", takeManualControl);
  canvas.addEventListener(
    "wheel",
    () => {
      takeManualControl();
    },
    { passive: true },
  );
  function releaseGrab() {
    const flight = activeCamera.userData?.joiningStreamsFlight;
    if (flight?.active) {
      flight.active = false;
      activeCamera.userData.joiningStreamsFlight = null;
      controls.enabled = true;
      // Stay in 2D if we were map-locked; only 3D drainage flies return to orbit
      if (!isMap2D()) state.cameraMode = "orbit";
      state.playing = false;
    }
    takeManualControl();
  }

  canvas.addEventListener(
    "pointerdown",
    (e) => {
      // A real grab cancels fly-to and Joining Streams flights immediately.
      // A click that does not move still lets those finishes play out.
      if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const onMove = (ev) => {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 3) {
          releaseGrab();
          cleanup();
        }
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", cleanup);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", cleanup);
    },
    { passive: true },
  );

  function snapTo(pos, look, up) {
    const camera = activeCamera;
    camera.up.copy(up).normalize();
    camera.position.copy(pos);
    controls.target.copy(look);
    camera.lookAt(look);
    controls.update();
    smoothP.copy(pos);
    smoothL.copy(look);
    smoothUp.copy(up);
  }

  function applyMode(mode) {
    if (mode === "reset") {
      state.pathT = 0;
      state.playing = false;
      state.cameraMode = "overview";
      state.visualMode = "landscape";
      state.showBathymetry = true;
      state.showWater = true;
      state.showKmlSkeleton = false;
      state.showMapReferenceGrid = false;
      state.showCoordinateGrid = false;
      state.showDrainage = false;
      state.showDepthZones = false;
      state.glassyRevealActive = false;
      state.selectedDepthZoneId = null;
      state.showTerrain = true;
      state.showUrban = true;
      state.showOsmBuildings = true;
      state.showOsmRoads = true;
      state.showVegetation = true;
      state.showOsmTrees = true;
      state.showBridges = true;
      state.showBridgeNames = true;
      state.showFish = true;
      state.showFishDebug = false;
      state.showChainage = true;
      state.showChainageLabels = false;
      state.chainageLabelMode = "station";
      state.selectedChainageMeters = null;
      state.chainageTipActive = false;
      state.showValidation = false;
      state.showWaterDebug = false;
      state.showOsmAlignment = false;
      state.inspectMode = false;
      state.flowSpeed = 0.62;
      state.flowVisibility = 0.55;
      state.waterOpacity = 0.9;
      state.depthExaggeration = 2;
      mode = "overview";
    }

    controls.enabled = true;
    followInited = false;
    localTransition = null;
    orientTransition = null;
    zoomTransition = null;

    if (mode === "aerial" || mode === "top" || mode === "2d") {
      enterMap2D({ animate: true });
      return;
    }

    // All other modes use PerspectiveCamera
    exitMap2D();

    if (mode === "overview" || mode === "full_overview") {
      state.cameraMode = "overview";
      state.playing = false;
      state.visualMode = "landscape";
      if (perspCamera.fov !== 48) {
        perspCamera.fov = 48;
        perspCamera.updateProjectionMatrix();
      }
      // Mandovi/Mithi overview = settlement-scale riverfront (reference twin framing).
      // full_overview keeps the entire KML corridor.
      const useFull = mode === "full_overview" || !dataset.isMandovi;
      const frameBounds = useFull
        ? fullOverviewBounds || overviewBounds
        : overviewBounds || fullOverviewBounds;
      fullRiverOverviewPose(stations, frameBounds, 1, tmpP, tmpL, tmpUp, {
        fovDeg: perspCamera.fov,
        aspect: Math.max(0.5, perspCamera.aspect || viewportSize().aspect),
        fullExtent: useFull,
        pitchDeg: 42,
        ...dtmCam,
      });
      snapTo(tmpP, tmpL, tmpUp);
      return;
    }

    if (mode === "local") {
      state.cameraMode = "local";
      state.playing = false;
      state.visualMode = "landscape";
      let u = THREE.MathUtils.clamp(state.pathT || midU, 0.08, 0.92);
      if (state.hover?.x != null && state.hover?.z != null) {
        u = nearestStationU(stations, state.hover.x, state.hover.z);
      }
      const local = st(u);
      alongRiverPose(stations, {
        u,
        height: heightForWidth(local.half, "detail"),
        pitchDeg: 48,
        lookAhead: 0.04,
        outP: tmpP,
        outL: tmpL,
        outUp: tmpUp,
      });
      localTransition = {
        fromP: activeCamera.position.clone(),
        fromL: controls.target.clone(),
        fromUp: activeCamera.up.clone(),
        toP: tmpP.clone(),
        toL: tmpL.clone(),
        toUp: tmpUp.clone(),
        t: 0,
        dur: 1.25,
        releaseMode: "orbit",
      };
      return;
    }

    if (mode === "follow") {
      state.cameraMode = "follow";
      state.playing = true;
      state.visualMode = "landscape";
      const u = THREE.MathUtils.clamp(state.pathT || 0.02, 0.02, 0.97);
      alongRiverPose(stations, {
        u,
        height: heightForWidth(st(u).half, "medium"),
        pitchDeg: 50,
        lookAhead: 0.05,
        outP: tmpP,
        outL: tmpL,
        outUp: tmpUp,
      });
      snapTo(tmpP, tmpL, tmpUp);
      followInited = true;
      return;
    }

    if (mode === "orbit") {
      state.cameraMode = "orbit";
      state.playing = false;
      state.visualMode = "landscape";
      alongRiverPose(stations, {
        u: 0.5,
        height: Math.max(900, diag * 0.22),
        pitchDeg: 50,
        lookAhead: 0.03,
        outP: tmpP,
        outL: tmpL,
        outUp: tmpUp,
      });
      snapTo(tmpP, tmpL, tmpUp);
      return;
    }

    if (mode === "bathymetry" || mode === "cutaway") {
      state.cameraMode = "bathymetry";
      state.playing = false;
      state.visualMode = "cutaway";
      state.showBathymetry = true;
      const u = THREE.MathUtils.clamp(state.pathT || midU, 0.15, 0.85);
      alongRiverPose(stations, {
        u,
        height: heightForWidth(st(u).half, "close") + 12,
        pitchDeg: 42,
        lookAhead: 0.03,
        lookY: SURFACE_Y - 8,
        outP: tmpP,
        outL: tmpL,
        outUp: tmpUp,
      });
      snapTo(tmpP, tmpL, tmpUp);
      return;
    }
  }

  applyMode("overview");

  function shortestAzimuthDelta(from, to) {
    let d = to - from;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  function cameraOffsetSpherical() {
    const camera = activeCamera;
    const offset = camera.position.clone().sub(controls.target);
    return new THREE.Spherical().setFromVector3(offset);
  }

  function applySpherical(spherical) {
    const camera = activeCamera;
    const offset = new THREE.Vector3().setFromSpherical(spherical);
    camera.position.copy(controls.target).add(offset);
    if (isMap2D()) {
      camera.up.copy(NORTH_UP);
      // Enforce pure nadir: directly above target
      camera.position.x = controls.target.x;
      camera.position.z = controls.target.z;
      camera.position.y = Math.max(Math.abs(spherical.radius), mapLookY + 200);
    }
    camera.lookAt(controls.target);
    controls.update();
  }

  function rotateToCompass(direction, duration = 0.5) {
    if (state.cinematicActive) return;
    const key = String(direction || "n").toLowerCase();
    const targetTheta = COMPASS_AZIMUTH[key];
    if (targetTheta == null) return;
    takeManualControl();
    localTransition = null;
    const camera = activeCamera;
    if (isMap2D()) {
      // Spin map bearing while staying perfectly vertical (north = +Z up on screen)
      const fromUp = camera.up.clone().normalize();
      const angle = key === "n" ? 0 : -targetTheta;
      const toUp = new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle)).normalize();
      orientTransition = {
        map2d: true,
        fromUp,
        toUp,
        t: 0,
        dur: duration,
      };
      return;
    }
    const sph = cameraOffsetSpherical();
    orientTransition = {
      fromTheta: sph.theta,
      toTheta: sph.theta + shortestAzimuthDelta(sph.theta, targetTheta),
      phi: sph.phi,
      radius: sph.radius,
      fromUp: camera.up.clone(),
      toUp: new THREE.Vector3(0, 1, 0),
      resetUp: key === "n",
      t: 0,
      dur: duration,
    };
  }

  function resetOrientation(duration = 0.5) {
    rotateToCompass("n", duration);
  }

  function zoomBy(factor, duration = 0.4) {
    if (state.cinematicActive) return;
    localTransition = null;
    orientTransition = null;
    if (isMap2D()) {
      // Map zoom: change orthographic zoom only — never tilt
      const fromZoom = orthoCamera.zoom;
      const toZoom = THREE.MathUtils.clamp(
        fromZoom / factor,
        controls.minZoom,
        controls.maxZoom,
      );
      zoomTransition = {
        map2d: true,
        fromZoom,
        toZoom,
        t: 0,
        dur: duration,
      };
      return;
    }
    takeManualControl();
    const sph = cameraOffsetSpherical();
    const next = THREE.MathUtils.clamp(
      sph.radius * factor,
      controls.minDistance,
      controls.maxDistance,
    );
    zoomTransition = {
      fromRadius: sph.radius,
      toRadius: next,
      phi: sph.phi,
      theta: sph.theta,
      t: 0,
      dur: duration,
    };
  }

  function zoomIn() {
    zoomBy(0.82);
  }

  function zoomOut() {
    zoomBy(1.22);
  }

  function resize(w, h) {
    const width = w || viewportSize().w;
    const height = h || viewportSize().h;
    const aspect = Math.max(0.5, width / Math.max(1, height));
    perspCamera.aspect = aspect;
    perspCamera.updateProjectionMatrix();
    const prevZoom = orthoCamera.zoom;
    syncOrthoFrustum(aspect);
    orthoCamera.zoom = prevZoom;
    orthoCamera.updateProjectionMatrix();
  }

  /**
   * Smooth drainage fly-to (Joining Streams). Cancels river/chainage transitions.
   * Driven from update() via camera.userData.joiningStreamsFlight.
   */
  function startDrainageFlight(toP, toL, opts = {}) {
    if (state.cinematicActive) return;
    // Must be read BEFORE cameraMode is touched, otherwise 2D is never detected.
    const was2D = isMap2D();
    state.playing = false;
    // Cancel competing river/chainage/local flies
    localTransition = null;
    zoomTransition = null;
    orientTransition = null;

    if (was2D) {
      // Stay in true top-down north-up 2D; pan to fit center (optional zoom-to-fit).
      if (!toP || !toL) return;
      let lookX = toL.x;
      let lookZ = toL.z;
      let zoom2d = Number.isFinite(opts.zoom2d) ? opts.zoom2d : orthoCamera.zoom;
      const fit = opts.fitXZ;
      const preserveZoom = opts.preserveZoom === true;
      if (fit && Number.isFinite(fit.minX) && Number.isFinite(fit.maxX)) {
        lookX = (fit.minX + fit.maxX) * 0.5;
        lookZ = (fit.minZ + fit.maxZ) * 0.5;
        if (!preserveZoom) {
          const spanX = Math.max(48, fit.maxX - fit.minX);
          const spanZ = Math.max(48, fit.maxZ - fit.minZ);
          const { aspect } = viewportSize();
          const pad = Number.isFinite(opts.fitPad) ? opts.fitPad : 1.45;
          // Visible height at zoom=1 is MAP2D_VIEW_HEIGHT_M; zoom = viewH / neededH.
          const needH = Math.max(spanZ, spanX / Math.max(0.5, aspect)) * pad;
          zoom2d = MAP2D_VIEW_HEIGHT_M / Math.max(80, needH);
        }
      }
      const height = Math.max(activeCamera.position.y, mapLookY + 400);
      tmpP.set(lookX, height, lookZ);
      tmpL.set(lookX, mapLookY, lookZ);
      const keepUp = activeCamera.up.clone();
      keepUp.y = 0;
      if (keepUp.lengthSq() < 1e-8) keepUp.copy(NORTH_UP);
      else keepUp.normalize();
      controls.enabled = false;
      localTransition = {
        fromP: activeCamera.position.clone(),
        fromL: controls.target.clone(),
        fromUp: activeCamera.up.clone().normalize(),
        toP: tmpP.clone(),
        toL: tmpL.clone(),
        toUp: keepUp,
        fromZoom: orthoCamera.zoom,
        toZoom: THREE.MathUtils.clamp(zoom2d, controls.minZoom, controls.maxZoom),
        t: 0,
        dur: (opts.durMs ?? 900) / 1000,
        releaseMode: "aerial",
      };
      return;
    }

    state.visualMode = "landscape";
    state.cameraMode = "orbit";

    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.enableRotate = true;
    controls.enablePan = true;
    controls.enabled = false;

    if (!toP || !toL) return;

    if (activeCamera.isPerspectiveCamera && Number.isFinite(opts.fov)) {
      activeCamera.fov = opts.fov;
      activeCamera.updateProjectionMatrix();
    }

    tmpP.set(toP.x, toP.y, toP.z);
    tmpL.set(toL.x, toL.y, toL.z);

    activeCamera.userData.joiningStreamsFlight = {
      active: true,
      startPosition: activeCamera.position.clone(),
      startTarget: controls.target.clone(),
      endPosition: tmpP.clone(),
      endTarget: tmpL.clone(),
      progress: 0,
      duration: opts.durMs ?? 900,
    };
  }

  /** Same smooth flight path as drainage — used for garbage focus (not chainage). */
  function startGarbageFlight(toP, toL, opts = {}) {
    startDrainageFlight(toP, toL, opts);
  }

  function update(dt) {
    const camera = activeCamera;

    const spd = ORBIT_SPEED;
    controls.rotateSpeed = spd.rotate;
    controls.zoomSpeed = spd.zoom;
    controls.panSpeed = spd.pan;

    // Joining Streams drainage flight — highest priority over river chainage flies
    const flight = camera.userData?.joiningStreamsFlight;
    if (flight?.active) {
      flight.progress += dt * 1000;
      const tNorm = Math.min(1, flight.progress / Math.max(1, flight.duration));
      const eased = 1 - Math.pow(1 - tNorm, 3);
      camera.position.lerpVectors(flight.startPosition, flight.endPosition, eased);
      controls.target.lerpVectors(flight.startTarget, flight.endTarget, eased);
      camera.up.set(0, 1, 0);
      camera.lookAt(controls.target);
      controls.enabled = false;
      if (tNorm >= 1) {
        camera.position.copy(flight.endPosition);
        controls.target.copy(flight.endTarget);
        camera.lookAt(controls.target);
        flight.active = false;
        camera.userData.joiningStreamsFlight = null;
        state.cameraMode = "orbit";
        state.playing = false;
        controls.enabled = true;
        controls.update();
      }
      return;
    }

    if (zoomTransition) {
      zoomTransition.t += dt;
      const k = easeInOutCubic(Math.min(1, zoomTransition.t / zoomTransition.dur));
      if (zoomTransition.map2d) {
        orthoCamera.zoom = THREE.MathUtils.lerp(
          zoomTransition.fromZoom,
          zoomTransition.toZoom,
          k,
        );
        orthoCamera.updateProjectionMatrix();
        // Keep nadir while zooming — preserve map bearing
        camera.position.x = controls.target.x;
        camera.position.z = controls.target.z;
        camera.up.y = 0;
        if (camera.up.lengthSq() < 1e-8) camera.up.copy(NORTH_UP);
        else camera.up.normalize();
        camera.lookAt(controls.target);
        controls.update();
      } else {
        const sph = new THREE.Spherical(
          THREE.MathUtils.lerp(zoomTransition.fromRadius, zoomTransition.toRadius, k),
          zoomTransition.phi,
          zoomTransition.theta,
        );
        applySpherical(sph);
      }
      if (zoomTransition.t >= zoomTransition.dur) zoomTransition = null;
      return;
    }

    if (orientTransition) {
      orientTransition.t += dt;
      const k = easeInOutCubic(Math.min(1, orientTransition.t / orientTransition.dur));
      if (orientTransition.map2d) {
        camera.up.copy(orientTransition.fromUp).lerp(orientTransition.toUp, k).normalize();
        camera.position.x = controls.target.x;
        camera.position.z = controls.target.z;
        camera.lookAt(controls.target);
        controls.update();
      } else {
        const sph = new THREE.Spherical(
          orientTransition.radius,
          orientTransition.phi,
          THREE.MathUtils.lerp(orientTransition.fromTheta, orientTransition.toTheta, k),
        );
        applySpherical(sph);
        if (orientTransition.resetUp) {
          camera.up.copy(orientTransition.fromUp).lerp(orientTransition.toUp, k).normalize();
          camera.lookAt(controls.target);
        }
        controls.update();
      }
      if (orientTransition.t >= orientTransition.dur) orientTransition = null;
      return;
    }

    if (localTransition) {
      localTransition.t += dt;
      const tNorm = Math.min(1, localTransition.t / localTransition.dur);
      const easeFn = localTransition.ease === "outCubic" ? easeOutCubic : easeInOutCubic;
      const k = easeFn(tNorm);
      camera.position.lerpVectors(localTransition.fromP, localTransition.toP, k);
      // Arc above the surface mid-flight so the low eye-level path clears houses/buildings.
      // Peak at midpoint (sin πt); settles back to the exact low pose at the end.
      const lift = localTransition.transitLift || 0;
      if (lift > 0) {
        camera.position.y += Math.sin(Math.PI * tNorm) * lift;
      }
      controls.target.lerpVectors(localTransition.fromL, localTransition.toL, k);
      smoothUp.copy(localTransition.fromUp).lerp(localTransition.toUp, k).normalize();
      camera.up.copy(smoothUp);
      if (localTransition.fromZoom != null && localTransition.toZoom != null) {
        orthoCamera.zoom = THREE.MathUtils.lerp(
          localTransition.fromZoom,
          localTransition.toZoom,
          k,
        );
        orthoCamera.updateProjectionMatrix();
      }
      // Drive orientation directly — do NOT controls.update() mid-tween
      // (OrbitControls damping/spherical rewrite fights forward river poses).
      camera.lookAt(controls.target);
      if (localTransition.t >= localTransition.dur) {
        const release = localTransition.releaseMode || "orbit";
        // Snap to exact end pose
        camera.position.copy(localTransition.toP);
        controls.target.copy(localTransition.toL);
        camera.up.copy(localTransition.toUp).normalize();
        camera.lookAt(controls.target);
        localTransition = null;
        state.cameraMode = release;
        state.playing = false;
        controls.enabled = true;
        if (release === "aerial" || release === "top" || release === "2d") {
          lockMap2DControls();
          camera.up.y = 0;
          if (camera.up.lengthSq() < 1e-8) {
            camera.up.copy(NORTH_UP);
          } else {
            camera.up.normalize();
          }
          camera.position.x = controls.target.x;
          camera.position.z = controls.target.z;
          camera.lookAt(controls.target);
          controls.update();
        } else if (release === "orbit") {
          camera.up.set(0, 1, 0);
          camera.lookAt(controls.target);
          // One sync so the next OrbitControls.update uses this pose
          controls.update();
        }
      }
      return;
    }

    if (state.cameraMode === "follow") {
      if (state.playing) {
        state.pathT += dt / state.pathDuration;
        if (state.pathT >= 1) {
          state.pathT = 1;
          state.playing = false;
          state.cameraMode = "orbit";
        }
      }
      const u = THREE.MathUtils.clamp(state.pathT, 0.02, 0.97);
      alongRiverPose(stations, {
        u,
        height: heightForWidth(st(u).half, "medium"),
        pitchDeg: 50,
        lookAhead: 0.05,
        outP: tmpP,
        outL: tmpL,
        outUp: tmpUp,
      });
      const posK = 1 - Math.exp(-dt * 2.2);
      const rotK = 1 - Math.exp(-dt * 2.6);
      if (!followInited) {
        smoothP.copy(tmpP);
        smoothL.copy(tmpL);
        smoothUp.copy(tmpUp);
        followInited = true;
      }
      smoothP.lerp(tmpP, posK);
      smoothL.lerp(tmpL, rotK);
      smoothUp.lerp(tmpUp, rotK).normalize();
      camera.position.copy(smoothP);
      controls.target.copy(smoothL);
      camera.up.copy(smoothUp);
      camera.lookAt(smoothL);
      return;
    }

    if (isMap2D()) {
      // Enforce vertical lock every frame (OrbitControls can drift)
      lockMap2DControls();
      controls.update();
      camera.position.x = controls.target.x;
      camera.position.z = controls.target.z;
      if (camera.position.y < mapLookY + 200) camera.position.y = mapLookY + mapAltitude;
      camera.up.y = 0;
      if (camera.up.lengthSq() < 1e-8) {
        camera.up.copy(NORTH_UP);
      } else {
        camera.up.normalize();
      }
      camera.lookAt(controls.target);
      return;
    }

    controls.update();
  }

  /**
   * Chainage focus:
   * - In 2D: pan/zoom only, stay orthographic top-down
   * - Otherwise: locked forward-looking aerial river profile
   */
  function focusOnXZ(x, z, opts = {}) {
    if (state.cinematicActive) return;
    // Joining Streams owns the camera — never fly to main-river chainage
    if (state.joiningStreamsMode || state.joiningStreamsNavigation) return;
    // Pollution garbage selection owns camera — do not chainage-steal
    if (state.garbageSelectionActive) return;
    state.playing = false;
    state.visualMode = "landscape";
    controls.enabled = true;

    if (isMap2D()) {
      // Pan only — keep current inspection zoom (no sudden close-up)
      const height = Math.max(activeCamera.position.y, mapLookY + 400);
      tmpP.set(x, height, z);
      tmpL.set(x, mapLookY, z);
      const keepUp = activeCamera.up.clone();
      keepUp.y = 0;
      if (keepUp.lengthSq() < 1e-8) keepUp.copy(NORTH_UP);
      else keepUp.normalize();
      const keepZoom = orthoCamera.zoom;
      zoomTransition = null;
      const mapDur = opts.dur ?? 0.85;
      if (mapDur <= 0) {
        localTransition = null;
        activeCamera.position.copy(tmpP);
        controls.target.copy(tmpL);
        activeCamera.up.copy(keepUp);
        orthoCamera.zoom = keepZoom;
        orthoCamera.updateProjectionMatrix();
        activeCamera.lookAt(controls.target);
        state.cameraMode = "aerial";
        state.playing = false;
        controls.enabled = true;
        return;
      }
      localTransition = {
        fromP: activeCamera.position.clone(),
        fromL: controls.target.clone(),
        fromUp: activeCamera.up.clone().normalize(),
        toP: tmpP.clone(),
        toL: tmpL.clone(),
        toUp: keepUp,
        fromZoom: keepZoom,
        toZoom: keepZoom,
        t: 0,
        dur: mapDur,
        releaseMode: "aerial",
      };
      return;
    }

    state.cameraMode = "orbit";
    // Restore free orbit polar range (2D mode locks polar to 0)
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.enableRotate = true;
    controls.enablePan = true;

    const u = nearestStationU(stations, x, z);
    const chain = dataset.chainage || [];
    const meters = Number.isFinite(opts.meters)
      ? opts.meters
      : (state.selectedChainageMeters ?? null);
    chainageGisAerialPose(stations, {
      u,
      x,
      z,
      meters,
      chainage: chain,
      // Along-chainage framing — dots run up screen center
      cameraHeight: opts.cameraHeight ?? CHAINAGE_EYE_HEIGHT,
      cameraDistance: opts.cameraDistance ?? CHAINAGE_BACK_M,
      lookAheadDistance: opts.lookAheadDistance ?? CHAINAGE_LOOK_AHEAD,
      lookY: opts.lookY ?? SURFACE_Y + CHAINAGE_LOOK_ABOVE,
      lateralOffset: opts.lateralOffset ?? 0,
      outP: tmpP,
      outL: tmpL,
      outUp: tmpUp,
    });

    if (activeCamera.isPerspectiveCamera) {
      activeCamera.fov = Number.isFinite(opts.fov) ? opts.fov : CHAINAGE_FOV;
      activeCamera.updateProjectionMatrix();
    }

    // Instant snap (chainage step/ruler): keep river view, no fly/arc.
    const snapDur = opts.dur ?? 0.85;
    if (snapDur <= 0) {
      zoomTransition = null;
      localTransition = null;
      activeCamera.position.copy(tmpP);
      controls.target.copy(tmpL);
      activeCamera.up.set(0, 1, 0);
      activeCamera.lookAt(controls.target);
      state.cameraMode = "orbit";
      state.playing = false;
      controls.enabled = true;
      return;
    }

    // Prevent OrbitControls from fighting the fly-to mid-tween
    controls.enabled = false;

    // Straight along clear river; arc up only when the hop path passes buildings.
    const eyeH = Number.isFinite(opts.cameraHeight) ? opts.cameraHeight : 16;
    const hopDist = Math.hypot(tmpP.x - activeCamera.position.x, tmpP.z - activeCamera.position.z);
    let transitLift = 0;
    if (opts.transitLift != null) {
      transitLift = opts.transitLift;
    } else if (!opts.dragging) {
      transitLift = estimateBuildingTransitLift(
        activeCamera.position,
        tmpP,
        dataset?.osm?.buildings,
        eyeH,
      );
    }

    // Clear-river hops stay quick/straight; building clears get a longer arc so walls read well.
    let dur = snapDur;
    let ease = opts.ease || "outCubic";
    if (transitLift > 0) {
      dur = Math.max(dur, THREE.MathUtils.clamp(0.95 + hopDist * 0.0012, 1.05, 1.45));
      ease = "inOutCubic";
    }

    // Replace any in-flight transition — never stack competing fly-tos
    localTransition = {
      fromP: activeCamera.position.clone(),
      fromL: controls.target.clone(),
      fromUp: activeCamera.up.clone().normalize(),
      toP: tmpP.clone(),
      toL: tmpL.clone(),
      toUp: new THREE.Vector3(0, 1, 0),
      t: 0,
      dur,
      ease,
      releaseMode: "orbit",
      transitLift,
    };
  }

  /**
   * Fly camera to an explicit pose (Joining Streams / drainage focus).
   * Does NOT re-aim along the main river chainage.
   */
  function focusPose(opts = {}) {
    if (state.cinematicActive) return;
    state.playing = false;
    state.visualMode = "landscape";
    state.cameraMode = "orbit";
    controls.enabled = true;
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.enableRotate = true;
    controls.enablePan = true;

    const toP = opts.toP || opts.position;
    const toL = opts.toL || opts.target;
    if (!toP || !toL) return;

    tmpP.set(toP.x, toP.y, toP.z);
    tmpL.set(toL.x, toL.y, toL.z);

    if (isMap2D()) {
      const height = Math.max(activeCamera.position.y, mapLookY + 400);
      tmpP.set(tmpL.x, height, tmpL.z);
      const keepUp = activeCamera.up.clone();
      keepUp.y = 0;
      if (keepUp.lengthSq() < 1e-8) keepUp.copy(NORTH_UP);
      else keepUp.normalize();
      const keepZoom = orthoCamera.zoom;
      zoomTransition = null;
      localTransition = {
        fromP: activeCamera.position.clone(),
        fromL: controls.target.clone(),
        fromUp: activeCamera.up.clone().normalize(),
        toP: tmpP.clone(),
        toL: tmpL.clone(),
        toUp: keepUp,
        fromZoom: keepZoom,
        toZoom: keepZoom,
        t: 0,
        dur: opts.dur ?? 0.85,
        releaseMode: "aerial",
      };
      return;
    }

    if (activeCamera.isPerspectiveCamera && Number.isFinite(opts.fov)) {
      activeCamera.fov = opts.fov;
      activeCamera.updateProjectionMatrix();
    }

    controls.enabled = false;
    localTransition = {
      fromP: activeCamera.position.clone(),
      fromL: controls.target.clone(),
      fromUp: activeCamera.up.clone().normalize(),
      toP: tmpP.clone(),
      toL: tmpL.clone(),
      toUp: new THREE.Vector3(0, 1, 0),
      t: 0,
      dur: opts.dur ?? 0.95,
      ease: opts.ease || "outCubic",
      releaseMode: "orbit",
      transitLift: opts.transitLift ?? 0,
    };
  }

  /** Per-frame pose from a river journey: no tween, cancels any in-flight transition. */
  function setPose(p, l, opts = {}) {
    if (state.cinematicActive) return false;
    if (isMap2D()) {
      if (opts.allowFromMap2D) exitMap2D({ preserveUp: false });
      else return false;
    }
    localTransition = null;
    zoomTransition = null;
    orientTransition = null;
    state.cameraMode = "orbit";
    state.playing = false;
    controls.enabled = true;
    controls.minPolarAngle = 0;
    // Underwater silt dive: allow looking slightly upward / orbiting in the water column.
    controls.maxPolarAngle = opts.underwater ? Math.PI * 0.92 : Math.PI * 0.495;
    if (Number.isFinite(opts.minDistance)) controls.minDistance = opts.minDistance;
    else if (!opts.underwater) controls.minDistance = Math.max(controls.minDistance, 12);
    if (opts.underwater) controls.minDistance = Math.min(controls.minDistance, 2.5);
    if (activeCamera.isPerspectiveCamera && Number.isFinite(opts.fov) && activeCamera.fov !== opts.fov) {
      activeCamera.fov = opts.fov;
      activeCamera.updateProjectionMatrix();
    }
    activeCamera.position.copy(p);
    controls.target.copy(l);
    activeCamera.up.set(0, 1, 0);
    activeCamera.lookAt(controls.target);
    return true;
  }

  /** Pull back to entire Mandovi / KML corridor (Google Earth–style estuary frame). */
  function frameFullRiverOverview() {
    applyMode("full_overview");
  }

  return {
    get camera() {
      return activeCamera;
    },
    getCamera,
    controls,
    applyMode,
    frameFullRiverOverview,
    focusOnXZ,
    setPose,
    focusPose,
    startDrainageFlight,
    startGarbageFlight,
    update,
    resize,
    ensurePerspective: (opts) => exitMap2D(opts),
    stationAt: st,
    rotateToCompass,
    resetOrientation,
    zoomIn,
    zoomOut,
  };
}

function mandoviSettlementBounds(stations) {
  if (!stations?.length) return null;
  const center = stations[Math.min(stations.length - 1, Math.round((stations.length - 1) * 0.32))];
  return {
    cx: center.x,
    cz: center.z,
    spanX: 1900,
    spanZ: 1400,
  };
}

/**
 * Lift only when the camera hop chord passes near buildings taller than eye height.
 * Clear river stretches (typical 100 m chainage steps) return 0 → straight path.
 */
function estimateBuildingTransitLift(from, to, buildings, eyeHeight = 16) {
  if (!buildings?.length) return 0;
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dz);
  // Short open-river hops stay flat (100 m slider steps along clear water)
  if (dist < 45) return 0;

  const pad = 85;
  const minX = Math.min(from.x, to.x) - pad;
  const maxX = Math.max(from.x, to.x) + pad;
  const minZ = Math.min(from.z, to.z) - pad;
  const maxZ = Math.max(from.z, to.z) + pad;
  const distSq = dist * dist;
  let maxClear = 0;
  let hits = 0;

  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    const bx = b.midX;
    const bz = b.midZ;
    if (!Number.isFinite(bx) || !Number.isFinite(bz)) continue;
    if (bx < minX || bx > maxX || bz < minZ || bz > maxZ) continue;

    const t = THREE.MathUtils.clamp(((bx - from.x) * dx + (bz - from.z) * dz) / distSq, 0, 1);
    const px = from.x + dx * t;
    const pz = from.z + dz * t;
    const lat = Math.hypot(bx - px, bz - pz);
    // Only buildings that sit near the flight path (not far bank scenery)
    if (lat > 62) continue;

    const bh = Math.max(8, Number(b.heightM) || 12);
    if (bh + 6 <= eyeHeight) continue;
    hits += 1;
    // Clear the roof with extra air so façades read during the arc
    maxClear = Math.max(maxClear, bh - eyeHeight + 26);
  }

  if (!hits) return 0;
  return THREE.MathUtils.clamp(maxClear, 26, 52);
}

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function easeOutCubic(t) {
  return 1 - (1 - t) ** 3;
}

function sceneBounds(dataset) {
  const b = dataset.corridor.bounds;
  const ring = dataset.ringLocal;
  if (!ring?.length) return b;
  let minX = b.minX;
  let maxX = b.maxX;
  let minZ = b.minZ;
  let maxZ = b.maxZ;
  for (const c of ring) {
    minX = Math.min(minX, c.x);
    maxX = Math.max(maxX, c.x);
    minZ = Math.min(minZ, c.z);
    maxZ = Math.max(maxZ, c.z);
  }
  return {
    minX,
    maxX,
    minZ,
    maxZ,
    spanX: maxX - minX,
    spanZ: maxZ - minZ,
    cx: (minX + maxX) * 0.5,
    cz: (minZ + maxZ) * 0.5,
  };
}
