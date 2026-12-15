/**
 * Ranked Mithi POLLUTION hotspot markers (BOD/COD organic load; see hotspotModel.js).
 * Separate from Silt Analysis: own state, own events, own data file.
 *
 * Positions come from public/data/mithi/pollution_hotspots.json (real Mithi pixels).
 * Ground height: max(water surface, terrain) so markers never sit below the terrain.
 */
import * as THREE from "three";
import { lonLatToLocal } from "../geo/geoReference.js";
import { nearestChainage, formatStation } from "../geo/chainage.js";
import { terrainHeightAt } from "./terrain.js";
import { SURFACE_Y } from "./river.js";
import {
  MITHI_POLLUTION_HOTSPOTS_URL,
  hotspotsForPollutionPeriod,
  hasPollutionObservationForPeriod,
  pollutionObservationPeriods,
  validateHotspotDataset,
} from "../services/pollutionHotspots/hotspotDataset.js";

import { state } from "../state.js";
import { MITHI_NEIGHBORHOODS } from "../geo/mithiNeighborhoods.js";
import { computeHotspotCameraPose } from "./pollution/hotspotCamera.js";

export const HOTSPOT_SELECT_EVENT = "mithi-pollution-hotspot-select";
export const HOTSPOT_UPDATED_EVENT = "mithi-pollution-hotspot-updated";

/** Warn when a marker is farther than this from the corridor centreline. */
const MAX_RIVER_OFFSET_M = 150;
const MARKER_LIFT_M = 0.8;
const COLOR_IDLE = 0xe53935;
const COLOR_SELECTED = 0xffd600;

export function createPollutionHotspotLayer(dataset = {}, opts = {}) {
  const group = new THREE.Group();
  group.name = "mithiPollutionHotspotLayer";
  group.visible = false;

  const stations = dataset?.corridor?.stations || [];
  const chain = dataset?.chainage || [];
  const project = opts.lonLatToLocal || lonLatToLocal;
  const groundAt = opts.terrainHeightAt || terrainHeightAt;
  const fetchJson = opts.fetchJson || (async (url) => {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`Pollution hotspots HTTP ${res.status}`);
    return res.json();
  });

  /** @type {'idle'|'loading'|'ready'|'error'} */
  let status = "idle";
  let errorMessage = "";
  let data = null;
  let selectedData = null;
  let selectedPeriod = null;
  let loadPromise = null;
  let selectedId = null;
  const nodes = [];
  const hitMeshes = [];
  const neighborhoodLabelGroups = [];
  // DOM-free fallback keeps the layer constructible under Node (unit tests).
  const calloutLayer = typeof document !== "undefined"
    ? document.createElement("div")
    : { hidden: true, appendChild() {}, className: "" };
  calloutLayer.className = "hotspot-neighborhood-label-layer";
  calloutLayer.hidden = true;
  if (typeof document !== "undefined") document.body?.appendChild?.(calloutLayer);

  function disposeNode(n) {
    n.traverse?.((o) => {
      o.geometry?.dispose?.();
      const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      mats.forEach((m) => {
        m.map?.dispose?.();
        m.dispose?.();
      });
    });
  }

  function clear() {
    for (const labels of neighborhoodLabelGroups) {
      for (const l of labels) l?.element.remove();
    }
    neighborhoodLabelGroups.length = 0;
    for (const n of nodes) {
      disposeNode(n);
      group.remove(n);
    }
    nodes.length = 0;
    hitMeshes.length = 0;
  }

  function ring(inner, outer, color, opacity) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(inner, outer, 48),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.renderOrder = 47;
    return mesh;
  }

  function distanceToCorridor(x, z) {
    let best = Infinity;
    for (const s of stations) {
      if (!Number.isFinite(s.x) || !Number.isFinite(s.z)) continue;
      const d = Math.hypot(s.x - x, s.z - z);
      if (d < best) best = d;
    }
    return Number.isFinite(best) ? best : null;
  }

  const mg = (v) => (Number.isFinite(Number(v)) ? Number(v).toFixed(2) : "N/A");
  const fmtDist = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`);

  /** Relative organic-load severity from the hotspot's own percentile score (no new data). */
  function severityOf(h) {
    if (h.severity) return String(h.severity);
    const sc = Number(h.peakScore);
    if (!Number.isFinite(sc)) return "Hotspot";
    return sc >= 0.9 ? "Extreme" : sc >= 0.75 ? "Very High" : sc >= 0.5 ? "High" : "Moderate";
  }

  function neighboringNeighborhoods(point) {
    return MITHI_NEIGHBORHOODS.map((area) => {
      const local = project(area.lon, area.lat);
      const ground = groundAt(local.x, local.z, stations);
      return {
        name: area.name,
        distance: Math.hypot(local.x - point.x, local.z - point.z),
        world: new THREE.Vector3(local.x, Math.max(SURFACE_Y, Number.isFinite(ground) ? ground : SURFACE_Y) + 2, local.z),
      };
    }).sort((p, q) => p.distance - q.distance);
  }

  function labelSprite(h, nearbyAreas) {
    if (typeof document === "undefined") return null;
    const c = document.createElement("canvas");
    c.width = 1000;
    c.height = 320;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    const x = 12, y = 8, w = 976, hgt = 254, r = 18;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + hgt, r);
    ctx.arcTo(x + w, y + hgt, x, y + hgt, r);
    ctx.arcTo(x, y + hgt, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    ctx.fillStyle = "rgba(7, 18, 26, 0.94)";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#E53935";
    ctx.stroke();
    const tip = y + hgt;
    ctx.beginPath();
    ctx.moveTo(484, tip - 1);
    ctx.lineTo(516, tip - 1);
    ctx.lineTo(500, tip + 22);
    ctx.closePath();
    ctx.fillStyle = "rgba(7, 18, 26, 0.94)";
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(486, tip);
    ctx.lineTo(500, tip + 20);
    ctx.lineTo(514, tip);
    ctx.strokeStyle = "#E53935";
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = "#E53935";
    ctx.font = "700 30px Segoe UI, Arial, sans-serif";
    ctx.fillText(`#${h.rank}  ·  ${severityOf(h)}`, 500, 60, 340);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "700 29px Segoe UI, Arial, sans-serif";
    ctx.fillText(`LAT ${Number(h.lat).toFixed(6)}  ·  LON ${Number(h.lon).toFixed(6)}`, 500, 142, 920);
    ctx.font = "600 24px Segoe UI, Arial, sans-serif";
    ctx.fillText(`BOD  ${mg(h.maxBod)} mg/L    |    COD  ${mg(h.maxCod)} mg/L`, 500, 188);
    ctx.font = "600 21px Segoe UI, Arial, sans-serif";
    const nearestText = nearbyAreas.slice(0, 2).map((a) => `${a.name} ${fmtDist(a.distance)}`).join("  ·  ");
    ctx.fillText(nearestText, 500, 232, 940);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
    spr.scale.set(20.6, 20.6 * (320 / 1000), 1);
    spr.center.set(0.5, 0);
    spr.position.y = 5.1;
    spr.renderOrder = 50;
    spr.visible = false;
    return spr;
  }

  function makeNeighborhoodLabel(area) {
    if (!area || typeof document === "undefined") return null;
    const el = document.createElement("div");
    el.className = "hotspot-neighborhood-label";
    el.hidden = true;
    const arrow = document.createElement("span");
    arrow.className = "hotspot-neighborhood-label__arrow";
    arrow.setAttribute("aria-hidden", "true");
    const name = document.createElement("strong");
    name.className = "hotspot-neighborhood-label__name";
    name.textContent = area.name;
    const dist = document.createElement("span");
    dist.className = "hotspot-neighborhood-label__distance";
    dist.textContent = fmtDist(area.distance);
    el.append?.(arrow, name, dist);
    calloutLayer.appendChild?.(el);
    return { element: el, world: area.world, distance: area.distance, name: area.name };
  }

  function build(hotspots) {
    clear();
    for (const h of hotspots || []) {
      let local;
      try {
        local = project(h.lon, h.lat);
      } catch {
        continue;
      }
      if (!Number.isFinite(local?.x) || !Number.isFinite(local?.z)) continue;
      const near = nearestChainage(local.x, local.z, chain);
      if (near && Number.isFinite(near.meters)) {
        h.chainageMeters = near.meters;
        h.chainageLabel = formatStation(near.meters);
        h.chainageOffsetM = Math.round(near.dist);
      } else {
        h.chainageMeters = null;
        h.chainageLabel = null;
      }
      h.riverOffsetM = distanceToCorridor(local.x, local.z);
      if (h.riverOffsetM != null && h.riverOffsetM > MAX_RIVER_OFFSET_M) {
        console.warn(`[mithi-pollution-hotspot] #${h.rank} is ${Math.round(h.riverOffsetM)} m from the corridor centreline`);
      }
      const ground = groundAt(local.x, local.z, stations);
      const y = Math.max(SURFACE_Y, Number.isFinite(ground) ? ground : SURFACE_Y) + MARKER_LIFT_M;
      const root = new THREE.Group();
      root.name = `mithiPollutionHotspot_${h.rank}`;
      root.position.set(local.x, y, local.z);
      root.userData.hotspot = h;
      // Area rings sized for under-bridge / bank read in 3D (screenshot reference).
      const outer = ring(6.4, 11.2, 0xf5c518, 0.34);
      const mid = ring(3.0, 5.6, 0x43a047, 0.88);
      const edge = ring(1.15, 2.55, COLOR_IDLE, 0.95);
      const pinMat = new THREE.MeshBasicMaterial({ color: COLOR_IDLE });
      const pin = new THREE.Mesh(new THREE.ConeGeometry(0.78, 3.1, 16), pinMat);
      pin.rotation.x = Math.PI;
      pin.position.y = 1.9;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.62, 16, 12), pinMat);
      head.position.y = 3.35;
      // Generous invisible pick target (raycasting ignores material.visible).
      const hit = new THREE.Mesh(new THREE.SphereGeometry(11, 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.y = 2;
      hit.userData.hotspotId = h.id;
      let nearbyAreas = [];
      try { nearbyAreas = neighboringNeighborhoods(local); } catch { /* labels are optional */ }
      const card = labelSprite(h, nearbyAreas);
      root.userData.parts = { outer, mid, edge, pinMat, card };
      root.userData.neighborhoodLabels = nearbyAreas.map((a) => { try { return makeNeighborhoodLabel(a); } catch { return null; } });
      neighborhoodLabelGroups.push(root.userData.neighborhoodLabels);
      root.add(outer, mid, edge, pin, head, hit);
      if (card) root.add(card);
      group.add(root);
      nodes.push(root);
      hitMeshes.push(hit);
    }
    applySelection();
  }

  function applySelection() {
    for (const n of nodes) {
      const h = n.userData.hotspot;
      const on = h?.id === selectedId;
      const p = n.userData.parts;
      const color = on ? COLOR_SELECTED : COLOR_IDLE;
      n.userData.selected = on;
      // Keep yellow → green → red area rings; selected brightens the rim.
      p.outer.material.color.set(on ? 0xffe066 : 0xf5c518);
      p.outer.material.opacity = on ? 0.5 : 0.34;
      p.mid.material.color.set(on ? 0x66bb6a : 0x43a047);
      p.mid.material.opacity = on ? 0.95 : 0.88;
      p.edge.material.color.set(on ? COLOR_SELECTED : COLOR_IDLE);
      p.edge.material.opacity = on ? 1 : 0.95;
      p.pinMat.color.set(on ? COLOR_SELECTED : COLOR_IDLE);
      if (p.card) p.card.visible = on;
      for (const l of n.userData.neighborhoodLabels || []) if (l) l.element.hidden = !on;
    }
  }

  async function ensureLoaded() {
    if (data) return data;
    if (loadPromise) return loadPromise;
    status = "loading";
    errorMessage = "";
    loadPromise = (async () => {
      const json = await fetchJson(MITHI_POLLUTION_HOTSPOTS_URL);
      const v = validateHotspotDataset(json);
      if (!v.ok) throw new Error(v.errors.join("; "));
      if (v.errors.length) console.warn("[mithi-pollution-hotspot] dataset notes:", v.errors);
      data = v.dataset;
      const periods=pollutionObservationPeriods(data);
      selectedPeriod=periods.at(-1)?.id||null;
      selectedData=selectedPeriod?{...data,hotspots:hotspotsForPollutionPeriod(data,selectedPeriod)}:data;
      build(selectedData.hotspots);
      status = "ready";
      document.dispatchEvent(new CustomEvent(HOTSPOT_UPDATED_EVENT,{detail:{period:selectedPeriod,markerCount:nodes.length,undatedSnapshot:!selectedPeriod}}));
      return data;
    })().catch((err) => {
      status = "error";
      errorMessage = err?.message || String(err);
      loadPromise = null;
      throw err;
    });
    return loadPromise;
  }

  function setVisible(on) {
    group.visible = !!on;
    if (!group.visible) calloutLayer.hidden = true;
  }

  const projectedPt = new THREE.Vector3();
  /** Screen-space "nearest area" callouts beside the selected hotspot (one per side). */
  function updateLabels(camera) {
    const selected = nodes.find((n) => n.userData.hotspot?.id === selectedId);
    const labels = (selected?.userData.neighborhoodLabels || []).filter(Boolean);
    const visible = !!(camera && group.visible && selected?.userData.parts?.card?.visible && !state.cinematicActive && labels.length);
    calloutLayer.hidden = !visible;
    if (!visible) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    projectedPt.set(selected.position.x, selected.position.y + 3.35, selected.position.z).project(camera);
    const hotspotX = (projectedPt.x * 0.5 + 0.5) * width;
    const hotspotY = (1 - (projectedPt.y * 0.5 + 0.5)) * height;
    const nearestBySide = { left: null, right: null };
    const pts = new Map();
    for (const l of labels) {
      projectedPt.copy(l.world).project(camera);
      const x = (projectedPt.x * 0.5 + 0.5) * width;
      const y = (1 - (projectedPt.y * 0.5 + 0.5)) * height;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const side = x < hotspotX ? "left" : "right";
      pts.set(l, { x, y, side });
      if (!nearestBySide[side] || l.distance < nearestBySide[side].distance) nearestBySide[side] = l;
    }
    const shownLabels = Object.values(nearestBySide).filter(Boolean);
    for (const l of [...labels].sort((p, q) => p.distance - q.distance)) {
      if (shownLabels.length >= 2) break;
      if (!shownLabels.includes(l) && pts.has(l)) shownLabels.push(l);
    }
    let shown = 0;
    const sideCounts = { left: 0, right: 0 };
    for (const l of labels) {
      const pt = pts.get(l);
      const side = pt?.side;
      const el = l.element;
      const on = side && shownLabels.includes(l);
      el.hidden = !on;
      if (!on) continue;
      const { x, y } = pt;
      const camDist = camera.position.distanceTo(l.world);
      const zoomOut = Math.max(0, Math.min(1, (camDist - 1200) / 6800));
      const scale = 1 - zoomOut * 0.32;
      const halfW = (el.offsetWidth * scale) / 2;
      const halfH = (el.offsetHeight * scale) / 2;
      const offscreen = x < 0 || x > width || y < 0 || y > height;
      const desiredX = offscreen ? (side === "left" ? hotspotX - halfW - 30 : hotspotX + halfW + 30) : x;
      const stack = sideCounts[side]++;
      const desiredY = offscreen ? hotspotY + stack * 52 : y;
      const cx = Math.max(halfW + 28, Math.min(width - halfW - 28, desiredX));
      const cy = Math.max(halfH + 8, Math.min(height - halfH - 8, desiredY));
      const clamp = offscreen || x < halfW + 8 || x > width - halfW - 8 || y < halfH + 8 || y > height - halfH - 8;
      el.classList.toggle("hotspot-neighborhood-label--left", side === "left");
      el.classList.toggle("hotspot-neighborhood-label--right", side === "right");
      el.classList.toggle("hotspot-neighborhood-label--offscreen", offscreen);
      el.querySelector(".hotspot-neighborhood-label__arrow").textContent = side === "left" ? "←" : "→";
      el.style.left = `${clamp ? cx : x}px`;
      el.style.top = `${clamp ? cy : y}px`;
      el.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      shown++;
    }
    calloutLayer.hidden = shown === 0;
  }

  function setSelected(id) {
    selectedId = id ?? null;
    applySelection();
  }

  function setPeriod(periodId) {
    selectedPeriod=periodId||null;
    selectedId=null;
    if(!data) return null;
    if(!selectedPeriod) selectedData=data;
    else selectedData={...data,hotspots:hotspotsForPollutionPeriod(data,selectedPeriod)};
    build(selectedData.hotspots);
    document.dispatchEvent(new CustomEvent(HOTSPOT_UPDATED_EVENT,{detail:{period:selectedPeriod,markerCount:nodes.length,emptyPeriod:!!selectedPeriod&&!nodes.length,undatedSnapshot:!selectedPeriod&&!pollutionObservationPeriods(data).length}}));
    return selectedData;
  }

  const byId = (id) => nodes.find((n) => n.userData.hotspot?.id === id || n.userData.hotspot?.rank === id);

  function focusHotspot(idOrRank, focusOpts = {}) {
    const node = byId(idOrRank);
    const h = node?.userData?.hotspot;
    if (!h) return null;
    setSelected(h.id);
    const { x, y, z } = node.position;
    try {
      const in2d = !!window.__MM_SCENE__?.isMap2D?.();
      const bridges = dataset.bridges || dataset.bridgeSpans || [];
      const trees = dataset.osm?.trees || [];
      const pose = computeHotspotCameraPose(
        { x, y, z },
        {
          isMap2D: in2d,
          bridges,
          trees,
          stations,
        },
      );
      window.__MM_SCENE__?.startGarbageFlight?.(pose.toP, pose.toL, {
        durMs: focusOpts.durMs ?? pose.durMs ?? 1100,
        fov: pose.fov ?? 48,
      });
      h.cameraMode = pose.mode;
    } catch (err) {
      console.warn("[mithi-pollution-hotspot] camera", err?.message || err);
    }
    document.dispatchEvent(new CustomEvent(HOTSPOT_SELECT_EVENT, { detail: { id: h.id, rank: h.rank, hotspot: h } }));
    return { hotspot: h, x, y, z };
  }

  const _s = new THREE.Vector3();
  /** Keep markers legible from the overview and 2D orthographic cameras. */
  function updateScale(camera) {
    if (!camera || !group.visible) return;
    const orthoSpan = camera.isOrthographicCamera
      ? Math.abs((camera.top - camera.bottom) / (camera.zoom || 1)) * 0.7
      : null;
    for (const n of nodes) {
      const d =
        orthoSpan != null
          ? orthoSpan
          : camera.position.distanceTo(_s.set(n.position.x, n.position.y, n.position.z));
      const k = Math.min(10, Math.max(1, d / 500)) * (n.userData.selected ? 1.15 : 0.85);
      n.scale.setScalar(k);
    }
  }

  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  /** Returns the hotspot under a canvas-relative pointer, or null. */
  function pickAt(clientX, clientY, canvas, camera) {
    if (!group.visible || !hitMeshes.length || !camera) return null;
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -(((clientY - rect.top) / rect.height) * 2 - 1));
    ray.setFromCamera(ndc, camera);
    group.updateMatrixWorld(true);
    const hit = ray.intersectObjects(hitMeshes, false)[0];
    if (!hit) return null;
    return nodes.find((n) => n.userData.hotspot?.id === hit.object.userData.hotspotId)?.userData.hotspot || null;
  }

  /** Click (not drag) on the canvas selects a marker. */
  function attachPicking(canvas, getCamera) {
    let down = null;
    const onDown = (e) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) {
        down = null;
        return;
      }
      down = null;
      const h = pickAt(e.clientX, e.clientY, canvas, getCamera());
      if (h) focusHotspot(h.id);
    };
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
    return () => {
      canvas.removeEventListener("pointerdown", onDown);
      canvas.removeEventListener("pointerup", onUp);
    };
  }

  group.userData = {
    ensureLoaded,
    setVisible,
    setSelected,
    focusHotspot,
    updateLabels,
    updateScale,
    pickAt,
    attachPicking,
    getStatus: () => ({ status, error: errorMessage, period:selectedPeriod, periodOptions:pollutionObservationPeriods(data), undatedSnapshot:!!data&&!pollutionObservationPeriods(data).length, emptyPeriod:!!selectedPeriod&&status==="ready"&&!hasPollutionObservationForPeriod(data,selectedPeriod), emptyHotspots:!!selectedPeriod&&status==="ready"&&hasPollutionObservationForPeriod(data,selectedPeriod)&&!nodes.length }),
    getData: () => selectedData,
    getHotspots: () => selectedData?.hotspots || [],
    getAvailablePeriods: () => pollutionObservationPeriods(data),
    setPeriod,
    getSelectedId: () => selectedId,
    getMarkerCount: () => nodes.length,
    getMarkers: () =>
      nodes.map((n) => ({
        id: n.userData.hotspot.id,
        rank: n.userData.hotspot.rank,
        x: n.position.x,
        y: n.position.y,
        z: n.position.z,
        selected: !!n.userData.selected,
        riverOffsetM: n.userData.hotspot.riverOffsetM,
      })),
    clear,
  };
  return group;
}
