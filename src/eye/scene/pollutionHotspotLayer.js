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

  function labelSprite(h) {
    if (typeof document === "undefined") return null;
    const c = document.createElement("canvas");
    c.width = 520;
    c.height = 130;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = "rgba(7,18,26,0.94)";
    ctx.strokeStyle = "#FFD600";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect?.(6, 6, 508, 100, 16);
    if (!ctx.roundRect) ctx.rect(6, 6, 508, 100);
    ctx.fill();
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.fillStyle = "#FFD600";
    ctx.font = "700 30px Segoe UI, Arial, sans-serif";
    ctx.fillText(`#${h.rank}${h.chainageLabel ? `  ·  CH ${h.chainageLabel}` : ""}`, 260, 46);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "600 26px Segoe UI, Arial, sans-serif";
    const f = (v) => (Number.isFinite(v) ? v.toFixed(1) : "N/A");
    ctx.fillText(`BOD ${f(h.maxBod)}  |  COD ${f(h.maxCod)} mg/L`, 260, 86);
    const tex = new THREE.CanvasTexture(c);
    const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
    spr.scale.set(26, 26 * (130 / 520), 1);
    spr.center.set(0.5, 0);
    spr.position.y = 6.5;
    spr.renderOrder = 50;
    spr.visible = false;
    return spr;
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
      const outer = ring(5.6, 9.4, COLOR_IDLE, 0.3);
      const mid = ring(2.5, 4.7, COLOR_IDLE, 0.9);
      const pinMat = new THREE.MeshBasicMaterial({ color: COLOR_IDLE });
      const pin = new THREE.Mesh(new THREE.ConeGeometry(0.78, 3.1, 16), pinMat);
      pin.rotation.x = Math.PI;
      pin.position.y = 1.9;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.62, 16, 12), pinMat);
      head.position.y = 3.35;
      // Generous invisible pick target (raycasting ignores material.visible).
      const hit = new THREE.Mesh(new THREE.SphereGeometry(9, 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.y = 2;
      hit.userData.hotspotId = h.id;
      const card = labelSprite(h);
      root.userData.parts = { outer, mid, pinMat, card };
      root.add(outer, mid, pin, head, hit);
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
      p.outer.material.color.set(color);
      p.outer.material.opacity = on ? 0.45 : 0.3;
      p.mid.material.color.set(color);
      p.pinMat.color.set(color);
      if (p.card) p.card.visible = on;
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
      window.__MM_SCENE__?.startGarbageFlight?.(
        { x: x + 28, y: y + 32, z: z + 36 },
        { x, y, z },
        { durMs: focusOpts.durMs ?? 1200, fov: 48 },
      );
    } catch (err) {
      console.warn("[mithi-pollution-hotspot] camera", err?.message || err);
    }
    document.dispatchEvent(new CustomEvent(HOTSPOT_SELECT_EVENT, { detail: { id: h.id, rank: h.rank, hotspot: h } }));
    return { hotspot: h, x, y, z };
  }

  const _s = new THREE.Vector3();
  /** Keep markers legible from the overview camera. */
  function updateScale(camera) {
    if (!camera || !group.visible) return;
    for (const n of nodes) {
      const d = camera.position.distanceTo(_s.set(n.position.x, n.position.y, n.position.z));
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
