import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { SURFACE_Y } from "./river.js";
import { state } from "../state.js";
import { CHAINAGE_DESTINATIONS, interpolateChainage } from "../geo/chainage.js";
import { nearestMithiStation } from "../data/mithi/mithiLocations.js";

/** Flat markers sit just above water surface. */
const MARKER_Y = SURFACE_Y + 0.55;
const LINE_Y = SURFACE_Y + 1.15;
/** Destination name banners float above the river; lower + larger when arrived. */
const DEST_LABEL_Y = SURFACE_Y + 55;
const DEST_LABEL_Y_ARRIVED = SURFACE_Y + 28;
/** Within this distance the name banner grows toward “arrived” size. */
const DEST_NEAR_M = 350;
const DEST_ARRIVED_M = 40;

/**
 * Show each supplied 10 m station as a visible yellow dot. Kilometer stations are
 * slightly larger so they remain easy to pick out along the complete river.
 */
export function createChainageLayer(dataset) {
  const group = new THREE.Group();
  group.name = "chainageMarkers";
  const points = [...(dataset.chainage || [])].sort(
    (a, b) => (a.meters ?? 0) - (b.meters ?? 0),
  );
  if (!points.length) return { group, update() {}, pick() {}, points: [] };

  const majors = points.filter((p) => p.major || (Number(p.meters) % 1000 === 0));
  const minors = points.filter((p) => !majors.includes(p));

  const rimGeo = makeDiscGeometry(2.55);
  const majorGeo = makeDiscGeometry(2.1);
  const minorGeo = makeDiscGeometry(1.45);
  const rimMat = new THREE.MeshBasicMaterial({
    color: "#fff3bd",
    depthTest: false,
    transparent: true,
    opacity: 0.76,
  });
  const majorMat = new THREE.MeshBasicMaterial({
    color: "#ffda55",
    depthTest: false,
    transparent: true,
    opacity: 0.96,
  });
  const minorMat = new THREE.MeshBasicMaterial({
    color: "#ffe27a",
    depthTest: false,
    transparent: true,
    opacity: 0.94,
  });
  const selectFillMat = new THREE.MeshBasicMaterial({
    color: "#ffd54a",
    depthTest: false,
    transparent: true,
    opacity: 0.95,
  });
  const selectRingMat = new THREE.MeshBasicMaterial({
    color: "#ff8a00",
    depthTest: false,
    transparent: true,
    opacity: 0.82,
  });

  const rimMesh = new THREE.InstancedMesh(rimGeo, rimMat, Math.max(1, majors.length));
  const majorMesh = new THREE.InstancedMesh(majorGeo, majorMat, Math.max(1, majors.length));
  const minorMesh = new THREE.InstancedMesh(minorGeo, minorMat, Math.max(1, minors.length));
  rimMesh.name = "chainageMajorRim";
  majorMesh.name = "chainageMajor";
  minorMesh.name = "chainageMinor";
  for (const m of [rimMesh, majorMesh, minorMesh]) {
    m.frustumCulled = false;
    m.renderOrder = m === minorMesh ? 25 : 26;
  }
  majorMesh.userData.pickable = true;
  minorMesh.userData.pickable = true;
  rimMesh.renderOrder = 25;

  // Larger ground pin at the active chainage (readable in both 2D ortho + 3D).
  const selectFill = new THREE.Mesh(makeDiscGeometry(3.6), selectFillMat);
  const selectRing = new THREE.Mesh(makeDiscGeometry(5.0), selectRingMat);
  selectFill.name = "chainageSelectFill";
  selectRing.name = "chainageSelectRing";
  for (const m of [selectFill, selectRing]) {
    m.frustumCulled = false;
    m.visible = false;
    m.renderOrder = 28;
  }

  const dummy = new THREE.Object3D();
  const majorIndex = [];
  for (let i = 0; i < majors.length; i++) {
    const p = majors[i];
    majorIndex[i] = p;
    dummy.position.set(p.x, MARKER_Y, p.z);
    dummy.scale.set(1, 1, 1);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    rimMesh.setMatrixAt(i, dummy.matrix);
    majorMesh.setMatrixAt(i, dummy.matrix);
  }
  rimMesh.count = majors.length;
  majorMesh.count = majors.length;
  rimMesh.instanceMatrix.needsUpdate = true;
  majorMesh.instanceMatrix.needsUpdate = true;

  const minorIndex = [];
  for (let i = 0; i < minors.length; i++) {
    const p = minors[i];
    minorIndex[i] = p;
    dummy.position.set(p.x, MARKER_Y + 0.02, p.z);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    minorMesh.setMatrixAt(i, dummy.matrix);
  }
  minorMesh.count = minors.length;
  minorMesh.instanceMatrix.needsUpdate = true;

  group.add(rimMesh);
  group.add(majorMesh);
  group.add(minorMesh);
  group.add(selectRing);
  group.add(selectFill);

  // White dashed centerline (reference style)
  const resolution = new THREE.Vector2(
    Math.max(1, window.innerWidth),
    Math.max(1, window.innerHeight),
  );
  const positions = [];
  for (const p of points) positions.push(p.x, LINE_Y, p.z);

  const lineGeo = new LineGeometry();
  lineGeo.setPositions(positions);
  const lineMat = new LineMaterial({
    color: 0xffffff,
    linewidth: 1.0,
    transparent: true,
    opacity: 0.08,
    depthTest: false,
    depthWrite: false,
    worldUnits: false,
    dashed: true,
    dashSize: 10,
    gapSize: 6,
    resolution,
  });
  const chainLine = new Line2(lineGeo, lineMat);
  chainLine.computeLineDistances();
  chainLine.name = "chainageConnector";
  chainLine.renderOrder = 24;
  chainLine.frustumCulled = false;
  group.add(chainLine);

  // Orange highlight for the selected chainage segment
  const selLineGeo = new LineGeometry();
  selLineGeo.setPositions([0, 0, 0, 0, 0, 0]);
  const selLineMat = new LineMaterial({
    color: 0xff8a00,
    linewidth: 2.4,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false,
    worldUnits: false,
    resolution,
  });
  const selLine = new Line2(selLineGeo, selLineMat);
  selLine.name = "chainageSelectedSegment";
  selLine.renderOrder = 25;
  selLine.visible = false;
  selLine.frustumCulled = false;
  group.add(selLine);

  group.userData.setResolution = (w, h) => {
    resolution.set(w, h);
    lineMat.resolution.set(w, h);
    selLineMat.resolution.set(w, h);
  };

  // DOM Overlays for Destination Markers
  document.querySelectorAll(".chainage-dom-overlay").forEach((el) => el.remove());
  const domContainer = document.createElement("div");
  domContainer.className = "chainage-dom-overlay";
  domContainer.style.position = "absolute";
  domContainer.style.top = "0";
  domContainer.style.left = "0";
  domContainer.style.width = "100%";
  domContainer.style.height = "100%";
  domContainer.style.pointerEvents = "none";
  domContainer.style.zIndex = "9";
  document.body.appendChild(domContainer);

  const destinationEls = [];
  const isMulaMutha = /mula[\s-]*mutha/i.test(dataset.riverName || "");
  const effectiveDestinations = dataset.isMandovi
    ? (dataset.providedDestinations || [])
    : (dataset.destinations && dataset.destinations.length > 0)
      ? dataset.destinations
      : (dataset.osm?.places && dataset.osm.places.length > 0)
        ? dataset.osm.places.map((p) => ({
            id: p.name || p.id,
            name: p.name,
            chainage_m: p.chainage_m ?? p.meters ?? p.along ?? 0,
          }))
        : (isMulaMutha ? CHAINAGE_DESTINATIONS : []);
  for (const dest of effectiveDestinations) {
    const el = document.createElement("div");
    el.className = "chainage-destination-marker chainage-station-label";
    el.hidden = true;
    const full = dest.fullName || dest.name || "";
    el.title = full;
    el.innerHTML = `
      <div class="chainage-destination-banner chainage-station-stack">
        <div class="chainage-station-ch">${dest.chainageLabel || metersToStation(dest.chainage_m)}</div>
        <div class="chainage-destination-name chainage-station-name">${String(dest.name || "").toUpperCase()}</div>
      </div>
    `;
    domContainer.appendChild(el);
    destinationEls.push({ dest, el, full });
  }

  const currentMarkerEl = document.createElement("div");
  currentMarkerEl.className = "chainage-current-marker";
  currentMarkerEl.hidden = true;
  currentMarkerEl.innerHTML = `
    <div class="chainage-current-pin"></div>
    <div class="chainage-current-label"></div>
    <div class="chainage-current-place"></div>
    <div class="chainage-current-target" aria-hidden="true"></div>
  `;
  domContainer.appendChild(currentMarkerEl);

  function syncSelection() {
    const sel = state.selectedChainageMeters;
    if (sel == null) {
      selLine.visible = false;
      selectFill.visible = false;
      selectRing.visible = false;
      return;
    }
    const cur = interpolateChainage(points, sel);
    if (cur && Number.isFinite(cur.x) && Number.isFinite(cur.z)) {
      selectFill.position.set(cur.x, MARKER_Y + 0.08, cur.z);
      selectRing.position.set(cur.x, MARKER_Y + 0.04, cur.z);
      selectFill.visible = true;
      selectRing.visible = true;
    } else {
      selectFill.visible = false;
      selectRing.visible = false;
    }
    const idx = points.findIndex((c) => Math.abs((c.meters ?? 0) - sel) < 0.5);
    if (idx < 0) {
      selLine.visible = false;
      return;
    }
    const p = points[idx];
    const a = points[Math.max(0, idx - 1)];
    const b = points[Math.min(points.length - 1, idx + 1)];
    if (a !== b) {
      selLineGeo.setPositions([a.x, LINE_Y + 0.05, a.z, p.x, LINE_Y + 0.05, p.z, b.x, LINE_Y + 0.05, b.z]);
      selLine.computeLineDistances();
      selLine.visible = true;
    } else {
      selLine.visible = false;
    }
  }

  function formatRelativeDistance(diff) {
    const sign = diff > 0 ? "+" : "";
    const absDiff = Math.abs(diff);
    if (absDiff >= 1000) {
      return `${sign}${(diff / 1000).toFixed(2)} km`;
    }
    return `${sign}${Math.round(diff)} m`;
  }

  const _v = new THREE.Vector3();
  const formatStation = metersToStation;
  function updateDomBanner(el, x, y, z, camera, distText, opts = {}) {
    if (!el || !camera) return;
    _v.set(x, y, z);
    _v.project(camera);
    // Behind camera or out of frustum depth
    if (_v.z > 1 || _v.z < -1) {
      el.hidden = true;
      return;
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    const sx = (_v.x * 0.5 + 0.5) * w;
    const sy = (1 - (_v.y * 0.5 + 0.5)) * h;
    const scale = Number.isFinite(opts.scale) ? opts.scale : 1;
    el.hidden = false;
    el.classList.toggle("is-arrived", !!opts.arrived);
    el.classList.toggle("is-near", !!opts.near && !opts.arrived);
    el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -100%) scale(${scale})`;

    if (distText !== undefined) {
      const distEl = el.querySelector('.chainage-destination-dist');
      if (distEl) distEl.textContent = distText;
    }
  }

  function update(camera) {
    const show = state.showChainage !== false;
    group.visible = show;
    if (!show || !camera) return;
    const camY = camera.position.y;
    const inspecting = state.selectedChainageMeters != null;
    // Keep every 10 m point available, including when users are zoomed out or in 2D.
    minorMesh.visible = true;
    rimMesh.visible = true;
    majorMesh.visible = true;
    chainLine.visible = false;
    lineMat.linewidth = camY < 500 ? 2.4 : camY > 900 ? 2.2 : 1.95;
    syncSelection();

    // DOM UI for locations
    const isOverview = state.cameraMode === "overview";
    // Joining Streams: hide world chainage banners — HUD + dock already show CH
    // (large 7+580 was stacking on the play/chainage controls).
    if (state.joiningStreamsMode) {
      domContainer.hidden = true;
      currentMarkerEl.hidden = true;
      for (const item of destinationEls) item.el.hidden = true;
      return;
    }
    domContainer.hidden = !show || (!inspecting && !isOverview);

    if (show && (inspecting || isOverview)) {
      const sel = state.selectedChainageMeters;

      // Update the current selection marker first so other station names can step aside.
      let currentScreen = null;
      if (sel != null && !isOverview) {
        const cur = interpolateChainage(points, sel);
        if (cur) {
          const label = currentMarkerEl.querySelector(".chainage-current-label");
          const place = currentMarkerEl.querySelector(".chainage-current-place");
          const station = dataset.isMandovi ? nearestMithiStation(sel) : null;
          if (label) label.textContent = formatStation(sel);
          if (place) {
            place.textContent = station ? String(station.name || "").toUpperCase() : "";
            place.title = station?.fullName || "";
            currentMarkerEl.title = station?.fullName || "";
          }
          if (!camera) {
            currentMarkerEl.hidden = true;
          } else {
            _v.set(cur.x, SURFACE_Y + 3, cur.z);
            _v.project(camera);
            if (_v.z > 1 || _v.z < -1) {
              currentMarkerEl.hidden = true;
            } else {
              const w = window.innerWidth;
              const h = window.innerHeight;
              const sx = (_v.x * 0.5 + 0.5) * w;
              const sy = (1 - (_v.y * 0.5 + 0.5)) * h;
              currentMarkerEl.hidden = false;
              currentMarkerEl.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -50%)`;
              currentScreen = { sx, sy };
            }
          }
        } else {
          currentMarkerEl.hidden = true;
        }
      } else {
        currentMarkerEl.hidden = true;
      }

      // Named stations: chainage number with the place name underneath.
      // Skip any label that would sit on the selected chainage or on another station.
      const shownScreens = currentScreen ? [currentScreen] : [];
      for (const item of destinationEls) {
        const destPoint = interpolateChainage(points, item.dest.chainage_m);
        const nearSelected = sel != null && Math.abs(item.dest.chainage_m - sel) <= 80;
        if (!destPoint || nearSelected) {
          item.el.hidden = true;
          continue;
        }
        _v.set(destPoint.x, SURFACE_Y + 22, destPoint.z);
        _v.project(camera);
        if (_v.z > 1 || _v.z < -1) {
          item.el.hidden = true;
          continue;
        }
        const w = window.innerWidth;
        const h = window.innerHeight;
        const sx = (_v.x * 0.5 + 0.5) * w;
        const sy = (1 - (_v.y * 0.5 + 0.5)) * h;
        const crowded = shownScreens.some((p) => Math.hypot(p.sx - sx, p.sy - sy) < 88);
        if (crowded) {
          item.el.hidden = true;
          continue;
        }
        shownScreens.push({ sx, sy });
        updateDomBanner(item.el, destPoint.x, SURFACE_Y + 48, destPoint.z, camera, undefined, {
          scale: 1,
        });
      }
    }
  }

  /**
   * Resolve nearest chainage under the ray.
   * @param {boolean} [select=false] When true, also update selectedChainageMeters.
   *   Hover/tooltip callers must leave this false so river hover does not move selection.
   */
  function pick(raycaster, camera, maxDistM = 90, select = false) {
    if (!group.visible) return null;
    const hits = raycaster.intersectObjects([majorMesh, minorMesh], false);
    if (hits.length) {
      const h = hits[0];
      const list = h.object === majorMesh ? majorIndex : minorIndex;
      const p = list[h.instanceId];
      if (p) {
        if (select) {
          state.selectedChainageMeters = p.meters;
          syncSelection();
        }
        return p;
      }
    }
    if (camera) {
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -SURFACE_Y);
      const hit = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(plane, hit)) {
        const near = nearestChainage(hit.x, hit.z, points);
        if (near && near.dist <= maxDistM) {
          if (select) {
            state.selectedChainageMeters = near.meters;
            syncSelection();
          }
          return near;
        }
      }
    }
    return null;
  }

  // No auto-select on load — panel / tip only after the user clicks a chainage
  syncSelection();

  console.info("Chainage markers", {
    total: points.length,
    major: majors.length,
    minor: minors.length,
    style: "white dashed · yellow majors · white minors",
  });
  return { group, update, pick, points };
}

function makeDiscGeometry(radius) {
  const geo = new THREE.CircleGeometry(radius, 28);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

export function formatChainageText(p, mode) {
  const m = Number(p.meters);
  const metersTxt = Number.isFinite(m) ? `${Math.round(m)} m` : "—";
  const station = p.label || metersToStation(p.meters);
  if (mode === "meters") return metersTxt;
  if (mode === "both") return `${station}  ·  ${metersTxt}`;
  return station;
}

export function metersToStation(meters) {
  const m = Math.max(0, Math.round(Number(meters) || 0));
  const km = Math.floor(m / 1000);
  const rem = m % 1000;
  return `${km}+${String(rem).padStart(3, "0")}`;
}

/** Nearest chainage label to a local XZ point. */
export function nearestChainage(x, z, chainage) {
  if (!chainage?.length) return null;
  let best = chainage[0];
  let bestD = Infinity;
  for (const c of chainage) {
    const d2 = (c.x - x) ** 2 + (c.z - z) ** 2;
    if (d2 < bestD) {
      bestD = d2;
      best = c;
    }
  }
  return { ...best, dist: Math.sqrt(bestD) };
}
