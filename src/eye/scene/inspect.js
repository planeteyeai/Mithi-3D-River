import * as THREE from "three";
import { state } from "../state.js";
import { nearestChainage } from "./chainageMarkers.js";
import { SURFACE_Y } from "./river.js";
import { terrainHeightAt } from "./terrain.js";
import { bedYAt, sampleDepthAt } from "../features/fishing/FishingZoneSystem.js";
import { pickNullahAt } from "./drainageLayer.js";
import { pickDepthZoneAt } from "./depthZonesLayer.js";
import { hydrologyStore } from "../services/hydrology/hydrologyStore.js";
import { loadLulcClassGrid } from "../geo/lulcRaster.js";
import { aqiCategory } from "../services/aqiService.js";
import { bathymetryService } from "../services/hydrology/bathymetryService.js";
import {
  ensureBodCodPixels,
  hasBodCodPixels,
  sampleBodCodAtChainage,
  sampleBodCodAtLonLat,
} from "../services/bodCodPixelService.js";
import { streamBodCodAtPoint, streamBodCodOriginal } from "../data/streamsBodCod.js";
import { isRiverConnectedDrainage } from "./drainage/flowDirectionResolver.js";
import { localToLonLat, worldToGeo } from "../geo/geoReference.js";

// Prefetch so top-bar + click tips have BOD/COD ready.
void ensureBodCodPixels().catch((err) => {
  console.warn("[inspect] BOD/COD CSV prefetch failed", err?.message || err);
});

/** Prefer exact click lat/lon pixel (accurate); fall back to chainage sample. */
function sampleBodCodHere(chain, meters, lon, lat) {
  if (Number.isFinite(lon) && Number.isFinite(lat)) {
    const fromLl = sampleBodCodAtLonLat(lon, lat);
    if (fromLl && (Number.isFinite(fromLl.bod) || Number.isFinite(fromLl.cod))) {
      return { ...fromLl, meters: Number.isFinite(meters) ? meters : fromLl.meters };
    }
  }
  const fromChain =
    Number.isFinite(meters) && Array.isArray(chain)
      ? sampleBodCodAtChainage(chain, meters)
      : null;
  if (fromChain && (Number.isFinite(fromChain.bod) || Number.isFinite(fromChain.cod))) {
    return fromChain;
  }
  return null;
}

const LULC_HOVER = {
  water: { label: "Water Bodies", color: "#2196F3" },
  settlement: { label: "Settlements", color: "#C62828" },
  forest: { label: "Forest", color: "#006400" },
  crop: { label: "Crop Land", color: "#E6A23C" },
  barren: { label: "Barren Land", color: "#A9A9A9" },
};

export function attachInspect(canvas, camera, riverMeshes, terrainMesh, dataset, tooltip, opts = {}) {
  const resolveCam = () => (typeof camera === "function" ? camera() : camera);
  const riverTargets = Array.isArray(riverMeshes) ? [...riverMeshes] : [riverMeshes];
  const targets = [...riverTargets];
  if (terrainMesh) targets.push(terrainMesh);
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  const SNAP2 = 4 * 4;
  const index = buildIndex(dataset.points, 60);
  let raf = 0;
  let lastE = null;
  const getDrainageGroup = opts.getDrainageGroup;
  const getDepthZonesGroup = opts.getDepthZonesGroup;
  const getHydrologyGroup = opts.getHydrologyGroup;
  const getNallaFlow = opts.getNallaFlow;
  const getRawSurveyLayer = opts.getRawSurveyLayer;
  const getProjectLandmarksLayer = opts.getProjectLandmarksLayer;
  const riverWidthMeasure = opts.riverWidthMeasure;
  const distanceMeasure = opts.distanceMeasure;
  const siltAreaTool = opts.siltAreaTool;
  const getAqiLayer = opts.getAqiLayer;
  const getBodCodLayer = opts.getBodCodLayer;
  let lulc = null;
  loadLulcClassGrid()
    .then((g) => { lulc = g; })
    .catch((err) => console.warn("Hover land cover unavailable:", err.message));
  const featureIndex = createFeatureIndex(dataset);
  /** Pointer-down position — a grab/pan must not become a click when the button comes up. */
  let downXY = null;
  let grabMoved = false;
  const GRAB_PX = 6;
  function notePointerDown(e) {
    if (e.button != null && e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    downXY = { x: e.clientX, y: e.clientY, id: e.pointerId };
    grabMoved = false;
  }
  function notePointerMove(e) {
    if (!downXY || (e.pointerId != null && downXY.id != null && e.pointerId !== downXY.id)) return;
    if ((e.buttons & 7) === 0) return;
    if (Math.hypot(e.clientX - downXY.x, e.clientY - downXY.y) > GRAB_PX) grabMoved = true;
  }
  canvas.addEventListener("pointerdown", notePointerDown);
  window.addEventListener("pointermove", notePointerMove, true);
  const SURVEY_PICK_R2 = 14 * 14;
  /** After click, keep the compact card visible for ~5 seconds. */
  let stickySurveyPoint = null;
  let stickySurveyTimer = 0;
  let stickySurveyXY = { x: 0, y: 0 };
  const STICKY_SURVEY_MS = 5000;
  /** Bank-erosion class card stays until click-away / layer off / other module. */
  let stickyBankErosion = null;
  let stickyBankErosionXY = { x: 0, y: 0 };

  function showBankErosionTooltip(clientX, clientY, feat) {
    tooltip.show(clientX, clientY, {
      bankErosionHover: true,
      label: feat.label || feat.class_label || "Bank erosion",
      class_label: feat.class_label || feat.label,
      pct: feat.pct,
      value: feat.value,
      valueText: feat.valueText,
      unit: feat.unit,
      range: feat.range,
      color: feat.color,
      lon: feat.lon,
      lat: feat.lat,
      localX: feat.x,
      localZ: feat.z,
    });
    state.hover = {
      x: feat.x,
      z: feat.z,
      bankErosion: feat.class_label || feat.label,
    };
    state.bankErosionTipActive = true;
    state.chainageTipActive = false;
    riverWidthMeasure?.hide?.();
  }

  function clearStickyBankErosion() {
    stickyBankErosion = null;
    state.bankErosionTipActive = false;
  }

  function holdStickyBankErosion(feat, e) {
    stickyBankErosion = feat;
    stickyBankErosionXY = { x: e.clientX, y: e.clientY };
    showBankErosionTooltip(e.clientX, e.clientY, feat);
  }

  function pickWorldXZ() {
    let wx = null;
    let wz = null;
    const list = [...targets];
    if (terrainMesh) list.push(terrainMesh);
    const planeHit = raycaster.intersectObjects(list, true)[0];
    if (planeHit) {
      wx = planeHit.point.x;
      wz = planeHit.point.z;
    } else {
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -SURFACE_Y);
      const pt = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(plane, pt)) {
        wx = pt.x;
        wz = pt.z;
      }
    }
    return { wx, wz, hit: planeHit || null };
  }

  function pickBankErosionAtPointer() {
    const hydro = getHydrologyGroup?.();
    if (!hydro?.visible || hydro.userData?.getActiveId?.() !== "bank_erosion") {
      return { hydro: null, feat: null, wx: null, wz: null };
    }
    const { wx, wz } = pickWorldXZ();
    if (wx == null) return { hydro, feat: null, wx: null, wz: null };
    const feat = hydro.userData.pickAt?.(wx, wz) || null;
    return { hydro, feat, wx, wz };
  }

  function pickLandUseAtPointer() {
    const hydro = getHydrologyGroup?.();
    const id = hydro?.visible ? hydro.userData?.getActiveId?.() : null;
    if (
      id !== "landuse_lulc" &&
      id !== "silt_classification" &&
      id !== "silt_volume_surface" &&
      id !== "vegetation_extent" &&
      id !== "vegetation_health"
    ) {
      return { hydro: null, feat: null, wx: null, wz: null, id: null };
    }
    const { wx, wz } = pickWorldXZ();
    if (wx == null) return { hydro, feat: null, wx: null, wz: null, id };
    let feat = hydro.userData.pickAt?.(wx, wz) || null;
    // Class filter is for LULC legend chips only — never block silt volume/class hover.
    if (
      feat &&
      state.landUseSelectedClass &&
      id === "landuse_lulc"
    ) {
      const label = String(feat.label || feat.class_label || "");
      if (!label.toLowerCase().includes(String(state.landUseSelectedClass).toLowerCase()) &&
          String(state.landUseSelectedClass).toLowerCase() !== label.toLowerCase()) {
        // Allow fuzzy: selected "Cropland" vs "Crop Land"
        const sel = String(state.landUseSelectedClass).toLowerCase();
        const ok =
          label.toLowerCase().includes(sel.slice(0, 4)) ||
          sel.includes(label.toLowerCase().slice(0, 4));
        if (!ok) feat = null;
      }
    }
    return { hydro, feat, wx, wz, id };
  }

  function ndc(e) {
    const rect = canvas.getBoundingClientRect();
    pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  function nearest(x, z) {
    const near = neighbors(index, x, z);
    let best = null;
    let d = Infinity;
    for (const p of near) {
      const d2 = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d2 < d) {
        d = d2;
        best = p;
      }
    }
    return { best, d };
  }

  function sampleDepth(hit) {
    const attr = hit.object.geometry.attributes.aDepth;
    if (attr && hit.face) {
      const { a, b, c } = hit.face;
      const uv = hit.uv;
      if (uv) {
        const wA = 1 - uv.x - uv.y;
        return attr.getX(a) * wA + attr.getX(b) * uv.x + attr.getX(c) * uv.y;
      }
      return (attr.getX(a) + attr.getX(b) + attr.getX(c)) / 3;
    }
    return null;
  }

  function nearestStationForInspect(x, z, stations) {
    if (!stations?.length) return null;
    let best = stations[0];
    let bestD = Infinity;
    for (let i = 0; i < stations.length; i += 1) {
      const s = stations[i];
      const d = (s.x - x) ** 2 + (s.z - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }

  // Ensure survey service is ready for click inspect
  bathymetryService.init().catch(() => {});

  function showRawSurveyTooltip(e, pick, surveyLayer) {
    surveyLayer?.userData?.setSelected?.(pick);
    const ch = nearestChainage(pick.x, pick.z, dataset.chainage);
    const waterSurface = SURFACE_Y;
    const riverbedY = waterSurface - (Number(pick.depth) || 0);
    const t =
      (pick.depth - dataset.minDepth) /
      Math.max(0.001, dataset.maxDepth - dataset.minDepth);
    state.hover = {
      lon: pick.lon,
      lat: pick.lat,
      x: pick.x,
      z: pick.z,
      depth: pick.depth,
      chainage: ch?.label,
      rawSurvey: true,
    };
    tooltip.show(e.clientX, e.clientY, {
      rawSurveyPoint: true,
      pointId: pick.id,
      lon: pick.lon,
      lat: pick.lat,
      depth: pick.depth,
      riverbedElevation: riverbedY,
      chainage: ch?.label,
      chainageM: ch?.meters,
      color: depthColorHex(t),
    });
  }

  function clearStickySurvey() {
    if (stickySurveyTimer) {
      window.clearTimeout(stickySurveyTimer);
      stickySurveyTimer = 0;
    }
    stickySurveyPoint = null;
    getRawSurveyLayer?.()?.userData?.setSelected?.(null);
  }

  function holdStickySurvey(pick, e) {
    if (stickySurveyTimer) window.clearTimeout(stickySurveyTimer);
    stickySurveyPoint = pick;
    stickySurveyXY = { x: e.clientX, y: e.clientY };
    stickySurveyTimer = window.setTimeout(() => {
      stickySurveyTimer = 0;
      stickySurveyPoint = null;
      getRawSurveyLayer?.()?.userData?.setSelected?.(null);
      tooltip.hide();
      if (state.hover?.rawSurvey) state.hover = null;
    }, STICKY_SURVEY_MS);
  }

  function chainageInfo(x, z) {
    const ch = nearestChainage(x, z, dataset.chainage);
    return { chainageLabel: ch?.label ?? null, chainageM: ch?.meters ?? null };
  }

  function pickMapFeature(x, z) {
    if (state.showFish) {
      for (const zone of dataset.fishingZones || []) {
        if ((zone.x - x) ** 2 + (zone.z - z) ** 2 > zone.radius ** 2) continue;
        return {
          fishingHover: true,
          kind: "fishing",
          name: zone.name || zone.id,
          depthM: sampleDepthAt(zone.x, zone.z, dataset),
          activity: zone.activity,
          species: (zone.dominant || []).join(", "),
          radiusM: zone.radius,
          nearBridge: zone.nearBridge,
          waterValid: zone.waterValid,
          lon: zone.lon,
          lat: zone.lat,
          ...chainageInfo(zone.x, zone.z),
        };
      }
    }
    if (state.showBridges) {
      for (const br of dataset.bridges || []) {
        const a = br.start;
        const b = br.end;
        if (!a || !b) continue;
        const half = (br.widthM || 14) * 0.5 + 6;
        if (distToSegment2(x, z, a.x, a.z, b.x, b.z) > half * half) continue;
        return {
          bridgeHover: true,
          kind: "bridge",
          name: br.name || "Bridge",
          highway: br.highway,
          lengthM: br.lengthM,
          widthM: br.widthM,
          channelWidthM: br.channelHalf != null ? br.channelHalf * 2 : null,
          osmId: br.id,
          source: br.source,
          lon: br.midLon,
          lat: br.midLat,
          ...chainageInfo(br.midX, br.midZ),
        };
      }
    }
    if (state.showUrban && state.showOsmBuildings) {
      const b = featureIndex.buildingAt(x, z);
      if (b) {
        const ll = dataset.frame.toLonLat(b.midX, b.midZ);
        return {
          featureType: "building",
          osmId: b.id,
          name: b.name,
          building: b.building,
          height: b.heightM,
          height_source: b.height_source,
          levels: b.levels,
          amenity: b.amenity,
          address: [b.addr_housenumber, b.addr_street].filter(Boolean).join(" "),
          footprintM2: b.footprintM2,
          lon: ll.lon,
          lat: ll.lat,
        };
      }
    }
    if (state.showVegetation && state.showOsmTrees) {
      const t = featureIndex.treeNear(x, z, 6);
      if (t) {
        return {
          featureType: "tree",
          osmId: t.id,
          name: t.species || t.genus,
          species: t.species,
          genus: t.genus,
          height: t.tree_height,
          height_source: t.height_source,
          lon: t.lon,
          lat: t.lat,
        };
      }
    }
    return null;
  }

  function landHoverInfo(x, z, hitY = null) {
    const geo = dataset.frame.toLonLat(x, z);
    const cls = lulc?.classAtLonLat(geo.lon, geo.lat) || null;
    const lc = cls ? LULC_HOVER[cls] : null;
    // Prefer DTM sample; fall back to corridor / mesh height so TERRAIN is never blank.
    let elev = dataset.dtm?.sampleLonLat?.(geo.lon, geo.lat);
    let elevationSource = "dtm";
    if (!Number.isFinite(elev)) {
      elevationSource = "procedural";
      try {
        const stations = dataset.corridor?.stations;
        if (stations?.length) elev = terrainHeightAt(x, z, stations);
      } catch {
        elev = null;
      }
    }
    if (!Number.isFinite(elev) && Number.isFinite(hitY)) {
      elev = hitY;
      elevationSource = "mesh";
    }
    if (!Number.isFinite(elev)) {
      elev = null;
      elevationSource = dataset.dtm ? "dtm-miss" : "unavailable";
    }
    const bank = distanceToBank(x, z, dataset.corridor?.stations || []);
    return {
      landHover: true,
      lon: geo.lon,
      lat: geo.lat,
      landCover: lc?.label ?? null,
      landCoverColor: lc?.color ?? null,
      lulcYear: lulc?.year ?? null,
      elevationM: elev,
      elevationSource,
      distToRiverM: bank,
      ...chainageInfo(x, z),
    };
  }

  function activeLayerRows(chM) {
    const rows = [];
    if (chM == null) return rows;
    const aqi = getAqiLayer?.();
    if (aqi?.visible) {
      const seg = (aqi.userData?.getSegments?.() || []).find((s) => chM >= s.m0 && chM <= s.m1);
      const r = seg?.reading;
      if (r) {
        if (Number.isFinite(r.aqi)) {
          const cat = aqiCategory(r.aqi)?.label;
          rows.push(["AQI", `${Math.round(r.aqi)}${cat && cat !== "—" ? ` · ${cat}` : ""}`]);
        }
        if (Number.isFinite(r.pm2_5)) rows.push(["PM2.5", `${r.pm2_5.toFixed(1)} µg/m³`]);
        if (Number.isFinite(r.pm10)) rows.push(["PM10", `${r.pm10.toFixed(1)} µg/m³`]);
      }
    }
    const bc = getBodCodLayer?.();
    if (bc?.visible) {
      const reach = bc.userData?.getReachAtMeters?.(chM);
      if (reach) {
        rows.push(["Reach", reach.name || reach.id]);
        if (reach.cls) rows.push(["BOD/COD class", reach.cls]);
        if (Number.isFinite(reach.bod)) rows.push(["BOD", `${reach.bod.toFixed(2)} mg/L`]);
        if (Number.isFinite(reach.cod)) rows.push(["COD", `${reach.cod.toFixed(1)} mg/L`]);
      }
    }
    // Live main-bod-cod (or CSV fallback) at this chainage / lat-lon.
    const chain = window.__MM_DATASET__?.chainage || window.__MM_SCENE__?.dataset?.chainage || [];
    const pixel = sampleBodCodHere(chain, chM, null, null);
    if (pixel && !bc?.visible) {
      const src =
        pixel.source === "main-bod-cod"
          ? pixel.interpolated
            ? "live · neighbour avg"
            : "live · JalNetra"
          : pixel.source === "default-kml"
            ? "default pixels"
            : "survey grid";
      if (Number.isFinite(pixel.bod)) rows.push(["BOD", `${Number(pixel.bod).toFixed(2)} mg/L (${src})`]);
      if (Number.isFinite(pixel.cod)) rows.push(["COD", `${Number(pixel.cod).toFixed(1)} mg/L (${src})`]);
    }
    return rows;
  }

  function inspect(e, { fromClick = false } = {}) {
    ndc(e);
    const cam = resolveCam();
    raycaster.setFromCamera(pointer, cam);

    if (state.cinematicActive) {
      riverWidthMeasure?.hide?.();
      return;
    }

    // Casino / AIS vessel card owns the tooltip until cleared by world.js.
    if (state.shipTipActive) return;

    // 4-point silt area analysis — own clicks; never move camera / chainage; no hover work.
    if (siltAreaTool?.isAccepting?.()) {
      if (!fromClick) return;
      e.preventDefault?.();
      e.stopPropagation?.();
      e.stopImmediatePropagation?.();
      if (grabMoved) return;
      const hotspot = siltAreaTool?.pickHotspot?.(raycaster);
      if (hotspot) {
        siltAreaTool.selectHotspot(hotspot.id);
        return;
      }
      const { wx, wz } = pickWorldXZ();
      if (wx != null && wz != null) siltAreaTool?.addPoint?.(wx, wz);
      return;
    }

    // Two-point distance measure — own clicks; never move camera / chainage.
    if (state.distanceMeasureActive || distanceMeasure?.isActive?.()) {
      if (!fromClick) return;
      const hit = raycaster.intersectObjects(targets, false)[0];
      let x = null;
      let z = null;
      let y = null;
      if (hit) {
        x = hit.point.x;
        z = hit.point.z;
        y = hit.point.y + 0.6;
      } else {
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -SURFACE_Y);
        const pt = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(plane, pt)) {
          x = pt.x;
          z = pt.z;
          y = Math.max(
            terrainHeightAt(pt.x, pt.z, dataset.corridor?.stations || []),
            SURFACE_Y,
          ) + 1.2;
        }
      }
      if (x != null && z != null) {
        const add =
          distanceMeasure?.addPoint ||
          ((xx, zz, yy) => window.__MM_SCENE__?.addDistanceMeasurePoint?.(xx, zz, yy));
        add(x, z, y);
      }
      e.preventDefault?.();
      e.stopPropagation?.();
      e.stopImmediatePropagation?.();
      return;
    }

    // Spectral Lithology — CLICK only (no hover identification).
    if (state.lithologyMode || getHydrologyGroup?.()?.userData?.getActiveId?.() === "geology") {
      if (fromClick) {
        const { wx, wz } = pickWorldXZ();
        const hydro = getHydrologyGroup?.();
        let litho = null;
        if (wx != null && hydro?.userData?.getActiveId?.() === "geology") {
          litho = hydro.userData.pickAt?.(wx, wz);
        }
        if (litho) {
          state.lithologyTipActive = true;
          state.chainageTipActive = false;
          riverWidthMeasure?.hide?.();
          window.__MM_SCENE__?.setLithologyPick?.({
            x: litho.x,
            z: litho.z,
            y: SURFACE_Y + 2.5,
            label: litho.label,
            pct: litho.pct,
            color: litho.color,
            lon: litho.lon,
            lat: litho.lat,
            clientX: e.clientX,
            clientY: e.clientY,
          });
          tooltip.show(e.clientX, e.clientY, {
            lithologyClick: true,
            label: litho.label || litho.class_label,
            pct: litho.pct,
            color: litho.color,
            lon: litho.lon,
            lat: litho.lat,
          });
          state.hover = { x: litho.x, z: litho.z, lithology: litho.label };
          return;
        }
        state.lithologyTipActive = false;
        window.__MM_SCENE__?.clearLithologyPick?.();
        tooltip.hide();
        state.hover = null;
        riverWidthMeasure?.hide?.();
        return;
      }
      if (state.lithologyTipActive) return;
      if (state.lithologyMode) {
        state.hover = null;
        return;
      }
    } else if (state.lithologyTipActive) {
      state.lithologyTipActive = false;
      window.__MM_SCENE__?.clearLithologyPick?.();
    }

    // Silt Area Tool 3D Volume Hover
    if (siltAreaTool?.isActive?.() && !siltAreaTool?.isAccepting?.() && siltAreaTool?.pickVolume) {
      const volInfo = siltAreaTool.pickVolume(raycaster);
      if (volInfo) {
        state.landUseTipActive = true;
        state.chainageTipActive = false;
        riverWidthMeasure?.hide?.();
        tooltip.show(e.clientX, e.clientY, {
          landUseHover: true,
          siltClass: true,
          label: volInfo.label,
          color: volInfo.color,
          layerTitle: "SILT ANALYSIS (SELECTED AREA)"
        });
      }
    }

    // Land Use / LULC / silt / vegetation — hover class under pointer
    {
      const luId = getHydrologyGroup?.()?.userData?.getActiveId?.();
      if (
        luId === "landuse_lulc" ||
        luId === "silt_classification" ||
        luId === "silt_volume_surface" ||
        luId === "vegetation_extent" ||
        luId === "vegetation_health"
      ) {
        const { feat } = pickLandUseAtPointer();
        if (feat) {
          state.landUseTipActive = true;
          state.chainageTipActive = false;
          riverWidthMeasure?.hide?.();
          tooltip.show(e.clientX, e.clientY, {
            landUseHover: true,
            siltVolume: luId === "silt_volume_surface",
            siltClass: luId === "silt_classification",
            label: feat.label || feat.class_label || feat.name,
            class_label: feat.class_label || feat.label,
            color: feat.color,
            sampleColor: feat.sampleColor || feat.color,
            pct: feat.pct || feat.range || null,
            value: feat.value,
            valueMax: feat.valueMax,
            valueText: feat.valueText || null,
            unit: feat.unit || (luId === "silt_volume_surface" ? "m³" : null),
            rampLabel: feat.rampLabel,
            layerTitle:
              feat.layerTitle ||
              (luId === "vegetation_extent"
                ? "VEGETATION TYPE"
                : luId === "vegetation_health"
                  ? "VEGETATION HEALTH"
                  : luId === "silt_volume_surface"
                    ? "SILT VOLUME"
                    : luId === "silt_classification"
                      ? "SILT CLASS"
                      : "LAND USE"),
            lon: feat.lon ?? feat.vertices?.[0]?.lon,
            lat: feat.lat ?? feat.vertices?.[0]?.lat,
          });
          state.hover = {
            x: feat.x,
            z: feat.z,
            layer: luId,
            class: feat.label || feat.class_label,
          };
          if (fromClick) {
            document.dispatchEvent(
              new CustomEvent("river-measure-clear"),
            );
          }
          return;
        }
        if (!fromClick) {
          state.landUseTipActive = false;
          tooltip.hide();
          state.hover = null;
          return;
        }
        state.landUseTipActive = false;
      } else if (state.landUseTipActive) {
        state.landUseTipActive = false;
      }
    }

    // Bank erosion owns map tooltip while its layer is on (before chainage tip).
    if (state.bankErosionMode || getHydrologyGroup?.()?.userData?.getActiveId?.() === "bank_erosion") {
      const { feat } = pickBankErosionAtPointer();
      if (feat) {
        if (fromClick) {
          holdStickyBankErosion(feat, e);
        } else if (stickyBankErosion) {
          showBankErosionTooltip(stickyBankErosionXY.x, stickyBankErosionXY.y, stickyBankErosion);
        } else {
          showBankErosionTooltip(e.clientX, e.clientY, feat);
        }
        return;
      }
      if (fromClick) {
        clearStickyBankErosion();
        // Stay in bank-erosion focus: no river depth/width measure competing.
        tooltip.hide();
        state.hover = null;
        riverWidthMeasure?.hide?.();
        return;
      }
      if (stickyBankErosion) {
        showBankErosionTooltip(stickyBankErosionXY.x, stickyBankErosionXY.y, stickyBankErosion);
        return;
      }
      // Hovering empty area — allow pinned chainage tip; skip depth/width tips.
      if (state.bankErosionMode) {
        state.bankErosionTipActive = false;
        state.hover = null;
        return;
      }
    } else if (stickyBankErosion || state.bankErosionTipActive) {
      clearStickyBankErosion();
    }

    // CSIR-NIO Official Mandovi Bathymetry Survey Beacons
    const surveyStationLayer = opts.getBathymetrySurveyLayer?.();
    if (surveyStationLayer?.visible && surveyStationLayer?.userData?.pickMeshList?.length) {
      const stationHits = raycaster.intersectObjects(surveyStationLayer.userData.pickMeshList, false);
      if (stationHits.length > 0) {
        const hitObj = stationHits[0].object;
        const st = hitObj.userData?.station;
        if (st) {
          tooltip.show(e.clientX, e.clientY, {
            stationSurvey: true,
            station: st,
          });
          state.hover = {
            x: hitObj.position.x,
            z: hitObj.position.z,
            station: st.station_code || `Station ${st.station_no}`,
          };
          return;
        }
      }
    }

    if (state.showRawSurveyPoints && !state.cinematicActive) {
      const surveyLayer = getRawSurveyLayer?.();

      let wx = null;
      let wz = null;
      const planeY = surveyLayer?.userData?.pointY ?? SURFACE_Y + 3;
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -planeY);
      const pt = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(plane, pt)) {
        wx = pt.x;
        wz = pt.z;
      } else {
        const planeHit = raycaster.intersectObjects(targets, false)[0];
        if (planeHit) {
          wx = planeHit.point.x;
          wz = planeHit.point.z;
        }
      }

      if (wx != null) {
        const { best, d } = nearest(wx, wz);
        if (best && d <= SURVEY_PICK_R2) {
          if (fromClick) {
            holdStickySurvey(best, e);
            showRawSurveyTooltip(e, best, surveyLayer);
          } else if (stickySurveyPoint) {
            showRawSurveyTooltip(
              { clientX: stickySurveyXY.x, clientY: stickySurveyXY.y },
              stickySurveyPoint,
              surveyLayer,
            );
          } else {
            showRawSurveyTooltip(e, best, surveyLayer);
          }
          return;
        }
      }

      if (stickySurveyPoint) {
        showRawSurveyTooltip(
          { clientX: stickySurveyXY.x, clientY: stickySurveyXY.y },
          stickySurveyPoint,
          surveyLayer,
        );
        return;
      }

      surveyLayer?.userData?.setSelected?.(null);
    } else if (stickySurveyPoint) {
      clearStickySurvey();
    }

    // Joining Streams — hover = BOD/COD tip; click = select. Never freeze camera.
    if (state.joiningStreamsMode && state.showDrainage && !state.cinematicActive) {
      const { wx, wz, hit: worldHit } = pickWorldXZ();
      if (wx != null) {
        const drainageGroup = getDrainageGroup?.();
        // Wider hit radius so streams are easy to hover with the mouse
        const nullah = pickNullahAt(drainageGroup, wx, wz, 85);
        if (nullah) {
          const m = nullah.meta || {};
          const flowRec = getNallaFlow?.()?.userData?.getRecordByPickMeta?.(m) || null;
          // Connected + given Upstream 01–N
          if (flowRec && Number.isFinite(Number(/upstream\s*0*(\d+)/i.exec(String(flowRec.meta?.name || flowRec.name || ""))?.[1]))) {
            if (fromClick) {
              state.joiningStreamsTipActive = true;
              riverWidthMeasure?.hide?.();
              window.__MM_SCENE__?.hoverJoiningStream?.(null);
              window.__MM_SCENE__?.selectJoiningStream?.(flowRec);
              state.hover = { x: nullah.hit.x, z: nullah.hit.z, nullah: m.name };
              return;
            }
            const geoHit = worldToGeo(nullah.hit.x, nullah.hit.z, nullah.hit.y);
            let lon = Number.isFinite(geoHit?.lon) ? geoHit.lon : nullah.hit.lon ?? flowRec?.outletLon;
            let lat = Number.isFinite(geoHit?.lat) ? geoHit.lat : nullah.hit.lat ?? flowRec?.outletLat;
            if ((!Number.isFinite(lon) || !Number.isFinite(lat)) && dataset.frame?.toLonLat) {
              const ll = dataset.frame.toLonLat(nullah.hit.x, nullah.hit.z);
              lon = ll.lon;
              lat = ll.lat;
            }
            const streamName = (() => {
              const streamNo = Number(/upstream\s*0*(\d+)/i.exec(String(flowRec?.meta?.name || flowRec?.name || flowRec?.displayName || ""))?.[1]);
              const verified = window.RiverEyeJoiningStreams?.getStreamName?.(streamNo);
              if (verified) return verified;
              const n = String(flowRec?.displayName || m.name || m.nameEn || m.intName || "").trim();
              return n && !/^unnamed\b/i.test(n) ? n : "";
            })();
            const streamSample = window.RiverEyeJoiningStreams?.getStreamSampleAtPoint?.(flowRec, nullah.hit);
            const calibrated = streamSample && Number.isFinite(streamSample.bod) && Number.isFinite(streamSample.cod)
              ? streamSample
              : null;
            const tooltipName = calibrated && Number.isFinite(calibrated.progress)
              ? `${streamName} (${Math.round(calibrated.progress * 100)}%)`
              : streamName;
            const wq = calibrated || streamBodCodAtPoint(flowRec || streamName, lon, lat) || streamBodCodOriginal(flowRec || streamName);
            const bodV = Number.isFinite(wq?.bod) ? wq.bod : wq?.bodMean;
            const codV = Number.isFinite(wq?.cod) ? wq.cod : wq?.codMean;
            const sample = wq
              ? {
                  ...wq,
                  bod: bodV,
                  cod: codV,
                  lon: Number.isFinite(wq.lon) ? wq.lon : lon,
                  lat: Number.isFinite(wq.lat) ? wq.lat : lat,
                }
              : { lon, lat, bod: bodV, cod: codV };
            window.__MM_SCENE__?.hoverJoiningStream?.(flowRec, sample);
            document.dispatchEvent(
              new CustomEvent("joining-stream-wq", {
                detail: { rec: flowRec, sample, hover: true },
              }),
            );
            tooltip.show(e.clientX, e.clientY, {
              nullahHover: true,
              joiningHover: true,
              name: tooltipName,
              displayId: m.osmId || "",
              waterway: m.waterway,
              typeLabel: waterwayLabel(m.waterway),
              chainageLabel: flowRec?.nearestChainageLabel || flowRec?.riverChainageLabel || "",
              lengthM: nullah.lengthM,
              lon,
              lat,
              flowDirection: "→ River",
              connectsToRiver: !!flowRec.connectsToRiver,
              bodMgL: Number.isFinite(bodV) ? bodV : null,
              codMgL: Number.isFinite(codV) ? codV : null,
            });
            state.hover = { x: nullah.hit.x, z: nullah.hit.z, nullah: m.name };
            return;
          }
          // Disconnected channel under cursor — ignore in Joining Streams
          window.__MM_SCENE__?.hoverJoiningStream?.(null);
          document.dispatchEvent(
            new CustomEvent("joining-stream-wq", { detail: { rec: null, sample: null } }),
          );
          if (!fromClick) return;
        }
      }
      // Missed drainage — clear hover only; keep selection locked
      window.__MM_SCENE__?.hoverJoiningStream?.(null);
      document.dispatchEvent(
        new CustomEvent("joining-stream-wq", { detail: { rec: null, sample: null } }),
      );
      if (!fromClick) {
        // fall through for other hover tips only when not over a nullah
      }
      // River hover in Joining Streams: report WQ at the exact projected point.
      const riverHit = worldHit && riverTargets.includes(worldHit.object) ? worldHit : null;
      if (riverHit && dataset.frame?.toLonLat) {
        const worldGeo = worldToGeo(riverHit.point.x, riverHit.point.z, riverHit.point.y);
        const geo = Number.isFinite(worldGeo?.lon) && Number.isFinite(worldGeo?.lat)
          ? worldGeo
          : dataset.frame.toLonLat(riverHit.point.x, riverHit.point.z);
        if (geo && Number.isFinite(geo.lon) && Number.isFinite(geo.lat)) {
          const q = sampleBodCodHere(dataset.chainage, null, geo.lon, geo.lat);
          tooltip.show(e.clientX, e.clientY, {
            joiningHover: true, name: "Mithi River", lon: geo.lon, lat: geo.lat,
            bodMgL: Number.isFinite(q?.bod) ? q.bod : null,
            codMgL: Number.isFinite(q?.cod) ? q.cod : null,
            waterway: "river", typeLabel: "Mithi River",
          });
          return;
        }
      }
      // Empty click: do not clear / re-pick drainage; allow river/chainage handlers below
    } else if (state.joiningStreamsTipActive && !state.joiningStreamsMode) {
      state.joiningStreamsTipActive = false;
      window.__MM_SCENE__?.clearJoiningStreamSelection?.();
    }

    // Nullah hover (when Drainage layer is on, outside Joining Streams mode)
    if (state.showDrainage && !state.joiningStreamsMode && !state.cinematicActive) {
      const planeHit = raycaster.intersectObjects(targets, false)[0];
      let wx = null;
      let wz = null;
      if (planeHit) {
        wx = planeHit.point.x;
        wz = planeHit.point.z;
      } else {
        // Fallback: ground plane at SURFACE_Y
        const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -SURFACE_Y);
        const pt = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(plane, pt)) {
          wx = pt.x;
          wz = pt.z;
        }
      }
      if (wx != null) {
        const drainageGroup = getDrainageGroup?.();
        const nullah = pickNullahAt(drainageGroup, wx, wz, 32);
        if (nullah) {
          const m = nullah.meta || {};
          const typeLabel = waterwayLabel(m.waterway);
          let lon = nullah.hit.lon;
          let lat = nullah.hit.lat;
          if ((lon == null || lat == null) && dataset.frame?.toLonLat) {
            const ll = dataset.frame.toLonLat(nullah.hit.x, nullah.hit.z);
            lon = ll.lon;
            lat = ll.lat;
          }
          const flowRec = getNallaFlow?.()?.userData?.getRecordByPickMeta?.(m);
          tooltip.show(e.clientX, e.clientY, {
            nullahHover: true,
            name: (() => {
              const n = String(flowRec?.displayName || m.name || m.nameEn || m.intName || "").trim();
              return n && !/^unnamed\b/i.test(n) ? n : "";
            })(),
            waterway: m.waterway,
            typeLabel,
            osmId: m.osmId,
            lengthM: nullah.lengthM,
            lon,
            lat,
            localX: nullah.hit.x,
            localZ: nullah.hit.z,
            flowDirection: flowRec ? "Flows toward the main river" : null,
            connectsToRiver: flowRec?.connectsToRiver,
          });
          state.hover = { x: nullah.hit.x, z: nullah.hit.z, nullah: m.name };
          return;
        }
      }
    }

    // Salinity / water-quality / pollution features — hover whenever the layer is active.
    if (!state.cinematicActive) {
      const hydro = getHydrologyGroup?.();
      const hydroId = hydro?.visible ? hydro.userData?.getActiveId?.() : null;
      const { wx, wz } =
        hydroId === "salinity" ||
        hydroId === "water_quality_tss" ||
        hydroId === "water_quality_ndwi" ||
        hydroId === "water_quality_ndci" ||
        hydroId === "water_quality_wst" ||
        hydroId === "pollution" ||
        hydroId === "pollution_eutrophication" ||
        hydroId === "pollution_nitrogen" ||
        hydroId === "pollution_coliform" ||
        hydroId === "pollution_foam"
          ? pickWorldXZ()
          : { wx: null, wz: null };
      if (wx != null) {
        const feat = hydro.userData.pickAt?.(wx, wz);
        if (feat) {
          const layerTitles = {
            water_quality_tss: "TSS",
            water_quality_ndwi: "NDWI — Water Detection",
            water_quality_ndci: "Chlorophyll-a",
            water_quality_wst: "WST — Temperature",
            salinity: "SALINITY",
            pollution: "POLLUTION",
            pollution_eutrophication: "EUTROPHICATION",
            pollution_nitrogen: "NITROGEN",
            pollution_coliform: "COLIFORM",
            pollution_foam: "FOAM",
          };

          if (hydroId === "pollution" && fromClick) {
            const layer = hydro.userData.getPollutionLayer?.();
            const selected = layer?.userData?.select?.(feat.id, { focusCamera: true });
            if (selected) {
              state.garbageSelectionActive = true;
              tooltip.show(e.clientX, e.clientY, {
                hydrologyPollution: true,
                garbageSelected: true,
                displayName: selected.name || null,
                displayType: selected.category || null,
                name: selected.name || null,
                description: selected.description || null,
                associationStatus: selected.associationStatus,
                distanceToRiver: selected.distanceToRiver,
                chainageLabel:
                  selected.riverChainageMeters != null
                    ? `${Math.floor(selected.riverChainageMeters / 1000)}+${String(Math.round(selected.riverChainageMeters % 1000)).padStart(3, "0")}`
                    : null,
                color: "#E89A1C",
                lon: selected.lon,
                lat: selected.lat,
                localX: selected.x,
                localZ: selected.z,
                layer: "pollution",
                layerTitle: "POLLUTION",
              });
              state.hover = { x: selected.x, z: selected.z, layer: "pollution" };
              return;
            }
          }

          const isPollutionClass =
            hydroId === "pollution_eutrophication" ||
            hydroId === "pollution_nitrogen" ||
            hydroId === "pollution_coliform" ||
            hydroId === "pollution_foam";
          const hoverCoordinate = isPollutionClass ? localToLonLat(wx, wz) : null;
          tooltip.show(e.clientX, e.clientY, {
            hydrologySalinity: hydroId === "salinity",
            hydrologyWaterQuality:
              hydroId !== "salinity" && hydroId !== "pollution",
            hydrologyPollution: hydroId === "pollution",
            garbageSelected: false,
            displayName: feat.name || null,
            displayType: feat.category || null,
            name: feat.name || feat.class_label || hydroId,
            label: feat.class_label || feat.class || null,
            class_label: feat.class_label,
            class: feat.class,
            range: feat.range,
            unit: feat.unit || null,
            value: feat.value ?? null,
            valueText: feat.valueText || null,
            metric: feat.metric || null,
            description: feat.description,
            associationStatus: feat.associationStatus,
            distanceToRiver: feat.distanceToRiver,
            chainageLabel: feat.chainageLabel,
            color: feat.color || (hydroId === "pollution" ? "#E89A1C" : null),
            localX: feat.x,
            localZ: feat.z,
            lon: hoverCoordinate?.lon ?? feat.lon ?? feat.vertices?.[0]?.lon,
            lat: hoverCoordinate?.lat ?? feat.lat ?? feat.vertices?.[0]?.lat,
            layer: hydroId,
            layerTitle: layerTitles[hydroId] || hydroId,
            pollutionClassHover: isPollutionClass,
          });
          state.hover = { x: feat.x, z: feat.z, salinity: feat.class_label, layer: hydroId };
          return;
        }
        if (hydroId === "pollution" && fromClick) {
          window.__MM_SCENE__?.clearGarbageSelection?.();
        }
      }
    }

    // PROJECT LANDMARKS — click-to-inspect panel with provenance
    if (state.showProjectLandmarks !== false && !state.cinematicActive) {
      const { wx, wz } = pickWorldXZ();
      const lmGroup = getProjectLandmarksLayer?.();
      if (wx != null && lmGroup?.visible) {
        const lm = lmGroup.userData?.pickNearest?.(wx, wz);
        if (lm) {
          if (fromClick) {
            lmGroup.userData?.setSelected?.(lm.id);
            state.selectedProjectLandmark = lm.id;
          }
          tooltip.show(e.clientX, e.clientY, {
            projectLandmark: true,
            name: lm.name,
            lon: lm.lon,
            lat: lm.lat,
            elevation: lm.elevation ?? 0,
            sourceFilename: lm.sourceFilename,
            geometryType: lm.geometryType || "Point",
            provenance: lm.provenance || "OBSERVED",
            description: lm.description,
            localX: lm.x,
            localZ: lm.z,
          });
          state.hover = { x: lm.x, z: lm.z, landmark: lm.name };
          return;
        }
      }
    }

    // Glassy depth-zone polygons (real KML) — inspect without changing coords
    if (state.showDepthZones && !state.cinematicActive) {
      const { wx, wz } = pickWorldXZ();
      if (wx != null) {
        const dzGroup = getDepthZonesGroup?.();
        const feat = pickDepthZoneAt(dzGroup, wx, wz);
        if (feat) {
          let lon = feat.lon;
          let lat = feat.lat;
          if ((lon == null || lat == null) && dataset.frame?.toLonLat) {
            const ll = dataset.frame.toLonLat(feat.x, feat.z);
            lon = ll.lon;
            lat = ll.lat;
          }
          const elev = terrainHeightAt(feat.x, feat.z, dataset.corridor?.stations || []);
          dzGroup?.userData?.setSelected?.(feat);
          state.selectedDepthZoneId = feat.id;
          tooltip.show(e.clientX, e.clientY, {
            depthZoneHover: true,
            name: feat.name || "Depth zone",
            depthClass: feat.depthClass,
            depthMin: feat.depthMin,
            depthMax: feat.depthMax,
            depthMid: feat.depthMid,
            depthLabel: feat.depthLabel,
            areaM2: feat.areaM2,
            featureId: feat.id,
            elevation: elev,
            lon,
            lat,
            localX: feat.x,
            localZ: feat.z,
          });
          state.hover = { x: feat.x, z: feat.z, depthZone: feat.depthClass };
          return;
        }
      }
    }

    // Fishing points, bridges, OSM buildings / trees — hover in both 2D and 3D.
    {
      const { wx, wz } = pickWorldXZ();
      const feature = wx != null ? pickMapFeature(wx, wz) : null;
      if (feature) {
        tooltip.show(e.clientX, e.clientY, feature);
        state.hover = { x: wx, z: wz, feature: feature.featureType || feature.kind };
        return;
      }
    }

    if (state.inspectMode) {
      const osmHit = pickOsmFeature(dataset, pointer, cam, canvas, e);
      if (osmHit) {
        tooltip.show(e.clientX, e.clientY, osmHit);
        return;
      }
    }

    const hit = raycaster.intersectObjects(targets, false)[0];
    if (!hit) {
      tooltip.hide();
      state.hover = null;
      if (fromClick) riverWidthMeasure?.hide?.();
      return;
    }
    const { x, z } = hit.point;
    const hitName = String(hit.object?.name || "");
    const hitIsTerrain =
      hitName === "terrain" ||
      hit.object === terrainMesh ||
      /terrain/i.test(hitName);
    // Carved DTM / bank strip inside or beside the channel still counts as river
    // (live water mesh may be the hit target; corridor mesh is often hidden).
    const bankDist = distanceToBank(x, z, dataset.corridor?.stations || []);
    const nearChannel = bankDist != null && bankDist < 45;
    let isRiver =
      !hitIsTerrain ||
      nearChannel ||
      /livewater|water|channelbank|river/i.test(hitName);
    if (!state.inspectMode && !isRiver) {
      const land = landHoverInfo(x, z, hit?.point?.y);
      // Near-bank land click: still surface BOD/COD + sync top bar chainage.
      const chLand = nearestChainage(x, z, dataset.chainage);
      if (fromClick && chLand?.meters != null && bankDist != null && bankDist < 120) {
        state.selectedChainageMeters = chLand.meters;
        const chain = window.__MM_DATASET__?.chainage || dataset.chainage || [];
        let geoLand = null;
        try {
          geoLand = dataset.frame?.toLonLat?.(x, z);
        } catch {
          /* ignore */
        }
        if (!hasBodCodPixels()) {
          void ensureBodCodPixels()
            .catch(() => null)
            .then(() => {
              if (lastE) inspect(lastE, { fromClick: true });
            });
        }
        const pixel = sampleBodCodHere(
          chain,
          chLand.meters,
          geoLand?.lon,
          geoLand?.lat,
        );
        document.dispatchEvent(
          new CustomEvent("chainage-select", {
            detail: {
              meters: chLand.meters,
              focus: false,
              source: "bank-click",
              lat: geoLand?.lat,
              lon: geoLand?.lon,
              label: chLand.label,
              bodMgL: pixel?.bod ?? null,
              codMgL: pixel?.cod ?? null,
            },
          }),
        );
        document.dispatchEvent(
          new CustomEvent("weather-wq-at", {
            detail: {
              meters: chLand.meters,
              lat: geoLand?.lat,
              lon: geoLand?.lon,
              label: chLand.label,
              bod: pixel?.bod ?? null,
              cod: pixel?.cod ?? null,
              source: pixel?.source || null,
            },
          }),
        );
        tooltip.show(e.clientX, e.clientY, {
          ...land,
          chainageLabel: chLand.label,
          bodMgL: pixel?.bod ?? null,
          codMgL: pixel?.cod ?? null,
          layerRows: activeLayerRows(chLand.meters),
        });
        return;
      }
      tooltip.show(e.clientX, e.clientY, land);
      state.hover = { x, z, land: true };
      if (fromClick) riverWidthMeasure?.hide?.();
      return;
    }
    const geo = dataset.frame.toLonLat(x, z);
    const utm = dataset.frame.toUtm(x, z);
    const ch = nearestChainage(x, z, dataset.chainage);
    const landY = hit.object.name === "terrain" ? hit.point.y : terrainHeightAt(x, z, dataset.corridor.stations);
    const flowDir = flowDirectionAt(x, z, dataset.corridor.stations);
    const flowSpeed = (state.flowSpeed ?? 0.85) * 1.4;
    let depth = isRiver ? sampleDepth(hit) : sampleDepthAt(x, z, dataset);
    let kind = "Interpolated bathymetry";

    const nearestSurvey = bathymetryService.getNearestSurveyStation(geo.lat, geo.lon);
    // Map click to survey chainage (account for mouth-aligned survey CH 0)
    const st = nearestStationForInspect(x, z, dataset.corridor?.stations || []);
    const surveyCh =
      st?.surveyChainageMeters ??
      st?.along ??
      st?.meters ??
      ch?.meters ??
      0;
    const halfW = st?.width ? st.width * 0.5 : 40;
    const latOff = st
      ? ((x - st.x) * (-(st.flowZ || 0)) + (z - st.z) * (st.flowX || 1))
      : 0;
    const bathSounding = bathymetryService.getBathymetryAt({
      chainageMeters: surveyCh,
      lateralOffsetMeters: Math.max(-halfW, Math.min(halfW, latOff)),
    });
    let depthProvenance = "UNAVAILABLE";
    if (bathSounding?.depthM != null && isRiver) {
      depth = bathSounding.depthM;
      depthProvenance = /OBSERVED/i.test(String(bathSounding.provenance || ""))
        ? "OBSERVED"
        : "INTERPOLATED";
      kind =
        depthProvenance === "OBSERVED"
          ? "CSIR-NIO Measured Survey"
          : "Interpolated Bathymetry (CSIR-NIO cross-sections)";
    } else {
      const { best, d } = nearest(x, z);
      if (best && d <= SNAP2) {
        depth = best.depth;
        kind = "Surveyed bathymetry";
        depthProvenance = "OBSERVED";
      } else if (depth == null && best) {
        depth = best.depth;
        kind = "Nearest sample";
        depthProvenance = "INTERPOLATED";
      }
      if (depth == null) {
        depth = sampleDepthAt(x, z, dataset);
        depthProvenance = depth != null ? "MODELLED" : "UNAVAILABLE";
      }
    }

    const riverbedY = SURFACE_Y - (Number(depth) || 0);
    const waterSurface = SURFACE_Y;
    const t = (depth - (dataset.minDepth || 0.8)) / Math.max(0.001, (dataset.maxDepth || 16.5) - (dataset.minDepth || 0.8));
    const color = depthColorHex(t);
    const depthLabel = kind;

    let nearestFishing = "—";
    let bestFd = Infinity;
    for (const zf of dataset.fishingZones || []) {
      const d2 = (zf.x - x) ** 2 + (zf.z - z) ** 2;
      if (d2 < bestFd) {
        bestFd = d2;
        nearestFishing = zf.name || zf.id;
      }
    }
    if (bestFd > 120 * 120) nearestFishing = "—";

    let nearestBridge = "—";
    let bestBd = Infinity;
    for (const br of dataset.bridges || []) {
      const mx = br.midX ?? br.x;
      const mz = br.midZ ?? br.z;
      if (mx == null) continue;
      const d2 = (mx - x) ** 2 + (mz - z) ** 2;
      if (d2 < bestBd) {
        bestBd = d2;
        nearestBridge = br.name || br.road || "Unnamed bridge";
      }
    }
    if (bestBd > 200 * 200) nearestBridge = "—";

    state.hover = {
      lon: geo.lon,
      lat: geo.lat,
      x,
      z,
      depth,
      kind,
      chainage: ch?.label,
    };

    // Check for physical hydraulic station record
    const hydroStation = isRiver && ch?.meters != null ? hydrologyStore.getStationAtChainage(ch.meters) : null;

    if (fromClick && isRiver) {
      const chain = window.__MM_DATASET__?.chainage || dataset.chainage || [];
      if (!hasBodCodPixels()) {
        void ensureBodCodPixels()
          .catch(() => null)
          .then(() => {
            if (lastE) inspect(lastE, { fromClick: true });
          });
      }
      // Sample at exact click lat/lon so top weather BOD/COD matches the popup.
      const pixel = sampleBodCodHere(chain, ch?.meters, geo.lon, geo.lat);

      if (ch?.meters != null) {
        state.selectedChainageMeters = ch.meters;
        document.dispatchEvent(
          new CustomEvent("chainage-select", {
            detail: {
              meters: ch.meters,
              focus: false,
              source: "river-click",
              lat: geo.lat,
              lon: geo.lon,
              label: ch.label,
              bodMgL: pixel?.bod ?? null,
              codMgL: pixel?.cod ?? null,
            },
          }),
        );
      }
      document.dispatchEvent(
        new CustomEvent("weather-wq-at", {
          detail: {
            meters: ch?.meters ?? null,
            lat: geo.lat,
            lon: geo.lon,
            label: ch?.label || null,
            bod: pixel?.bod ?? null,
            cod: pixel?.cod ?? null,
            source: pixel?.source || null,
          },
        }),
      );

      const dtModeActive =
        document.body.classList.contains("dt-mode-active") ||
        document.getElementById("ui-root")?.classList.contains("dt-mode-active");
      if (dtModeActive && ch?.meters != null) {
        window.__MM_SCENE__?.goToChainageView?.(ch.meters);
      }

      const stLabel = hydroStation?.station_label || ch?.label || "0+000";
      const rec = hydroStation || {
        chainage_m: ch?.meters || 0,
        station_label: stLabel,
        survey_depth_m: { value: depth },
        water_depth_m: { value: depth },
        bed_elevation_msl: { value: -depth },
        water_surface_msl: { value: 0.0 },
        width_m: 350,
      };

      document.dispatchEvent(
        new CustomEvent("river-station-selected", {
          detail: {
            chainage_m: ch?.meters || 0,
            stationLabel: stLabel,
            stationRecord: rec,
            worldPosition: { x, z },
          },
        }),
      );

      const surveyDist = nearestSurvey?.distanceMeters ?? nearestSurvey?.distanceM ?? null;
      const stageRise = Math.max(0, Number(state.floodRiseM) || 0);
      const stageLabel = stageRise > 0.01 ? "SIMULATED" : "REFERENCE";
      const waterSurfaceShown = SURFACE_Y + stageRise;
      const vol = window.__MM_SCENE__?.getWaterVolume?.(stageRise) || null;
      tooltip.show(e.clientX, e.clientY, {
        hydrologyInspect: true,
        riverName: "MITHI RIVER",
        chainageLabel: stLabel,
        lon: geo.lon,
        lat: geo.lat,
        widthM: hydroStation?.width_m ?? st?.width ?? 350,
        waterSurface: waterSurfaceShown,
        waterSurfaceElevation: stageRise,
        stageLabel,
        surveyDepthM: depth != null ? depth + stageRise : null,
        dynamicDepthM: depth != null ? depth + stageRise : null,
        bedElevationMsl: depth != null ? -Number(depth) : null,
        riverbedElevation: depth != null ? -Number(depth) : null,
        crossSectionAreaM2: hydroStation?.cross_section_area_m2?.value ?? Math.round(depth * 320),
        hydraulicRadiusM: hydroStation?.hydraulic_radius_m?.value ?? Number((depth * 0.88).toFixed(2)),
        dischargeM3s: hydroStation?.discharge_m3s?.value ?? null,
        velocityMs: hydroStation?.velocity_ms?.value ?? flowSpeed,
        froudeNumber: hydroStation?.froude_number ?? null,
        status: "LIVE",
        source: bathSounding?.source || "CSIR-NIO HYDROGRAPHIC SURVEY",
        confidence: surveyDist != null && surveyDist < 150 ? "HIGH" : "MEDIUM",
        datumStatus: "CHART DATUM (CD) / MSL",
        provenance: depthProvenance,
        dataQuality: depthProvenance,
        waterVolumeM3: vol?.volumeM3 ?? null,
        waterVolumeProvenance: vol?.provenance ?? null,
        nearestSurveyPoint: nearestSurvey
          ? `${nearestSurvey.station_code || nearestSurvey.station?.station_code || ""} (${nearestSurvey.name || nearestSurvey.station?.name || ""})`
          : "—",
        distanceToSurveyPointM: surveyDist,
        surveyDate: nearestSurvey?.survey_date || nearestSurvey?.station?.survey_date || "March 2020 / Jan 2021",
        verticalDatum: "Chart Datum (CD) / MSL [Mormugao Datum]",
        stationRecord: rec,
        bodMgL: pixel?.bod ?? null,
        codMgL: pixel?.cod ?? null,
        bodCodSource: pixel?.source || null,
        layerRows: activeLayerRows(ch?.meters),
      });
      return;
    }

    // Every river hover/click samples BOD/COD at this pixel lat/lon.
    const chainHover = window.__MM_DATASET__?.chainage || dataset.chainage || [];
    if (!hasBodCodPixels()) {
      void ensureBodCodPixels().catch(() => null);
    }
    const wqPixel = isRiver
      ? sampleBodCodHere(chainHover, ch?.meters, geo.lon, geo.lat)
      : null;

    if (!state.inspectMode && isRiver) {
      tooltip.show(e.clientX, e.clientY, {
        compact: true,
        lon: geo.lon,
        lat: geo.lat,
        localX: x,
        localZ: z,
        depth,
        landElevation: landY,
        waterSurface: SURFACE_Y,
        riverbedElevation: riverbedY,
        provenance: depthProvenance,
        flowDirection: flowDir,
        flowSpeed: hydroStation?.velocity_ms?.value ?? flowSpeed,
        chainage: ch?.meters != null ? `${(ch.meters / 1000).toFixed(2)} km` : ch?.label,
        chainageLabel: ch?.label,
        chainageM: ch?.meters,
        depthSource: kind,
        nearestSurveyPoint: nearestSurvey?.station?.station_code,
        distanceToSurveyPointM: nearestSurvey?.distanceM,
        widthM: hydroStation?.width_m ?? null,
        bodMgL: wqPixel?.bod ?? null,
        codMgL: wqPixel?.cod ?? null,
        bodCodSource: wqPixel?.source || null,
        layerRows: activeLayerRows(ch?.meters),
      });
      return;
    }

    tooltip.show(e.clientX, e.clientY, {
      lon: geo.lon,
      lat: geo.lat,
      depth,
      kind,
      depthLabel,
      easting: utm.easting,
      northing: utm.northing,
      localX: x,
      localZ: z,
      flowSpeed: hydroStation?.velocity_ms?.value ?? flowSpeed,
      minDepth: dataset.minDepth,
      maxDepth: dataset.maxDepth,
      color,
      chainage: ch?.label ?? "—",
      chainageM: ch?.meters,
      chainageKm: ch?.meters != null ? ch.meters / 1000 : null,
      landElevation: landY,
      riverbedElevation: riverbedY,
      waterSurface,
      flowDirection: flowDir,
      isTerrain: !isRiver,
      nearestFishing,
      nearestBridge,
      bodMgL: wqPixel?.bod ?? null,
      codMgL: wqPixel?.cod ?? null,
      bodCodSource: wqPixel?.source || null,
    });
  }

  let lastMoveTime = 0;
  
  function onMove(e) {
    lastE = e;
    const now = performance.now();
    // Throttle to roughly 15-20 times per second (~50-60ms interval) to save GPU/CPU cycles
    if (now - lastMoveTime < 60) {
      if (!raf) {
        raf = requestAnimationFrame(() => {
          raf = 0;
          lastMoveTime = performance.now();
          if (lastE) inspect(lastE);
        });
      }
      return;
    }
    
    lastMoveTime = now;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    inspect(e);
  }

  window.addEventListener("pointerdown", notePointerDown, true);

  function inspectClick(e) {
    if (e.__mapClickHandled) return;
    e.__mapClickHandled = true;
    const moved =
      grabMoved ||
      (downXY && Math.hypot(e.clientX - downXY.x, e.clientY - downXY.y) > GRAB_PX);
    grabMoved = false;
    downXY = null;
    if (moved) return;
    inspect(e, { fromClick: true });
  }

  window.addEventListener("click", (e) => {
    if (siltAreaTool?.isAccepting?.()) {
      if (e.target.closest("button, input, select, textarea, .silt-pro-top-bar, .silt-pro-dashboard, .right-toolbar, .gis-tools-stack")) {
        return;
      }
      inspectClick(e);
    }
  }, true);

  canvas.addEventListener("pointermove", onMove);
  canvas.addEventListener("click", inspectClick);
  canvas.addEventListener("pointerleave", () => {
    clearStickySurvey();
    state.landUseTipActive = false;
    tooltip.hide();
    state.hover = null;
  });
}

function waterwayLabel(ww) {
  switch (String(ww || "").toLowerCase()) {
    case "drain":
      return "Minor Drainage";
    case "stream":
      return "Stream / Nullah";
    case "canal":
      return "Canal";
    case "ditch":
      return "Ditch";
    default:
      return "Minor Drainage";
  }
}

function flowDirectionAt(x, z, stations) {
  let best = stations[0];
  let bestD = Infinity;
  const step = Math.max(1, Math.floor(stations.length / 200));
  for (let i = 0; i < stations.length; i += step) {
    const s = stations[i];
    const d2 = (s.x - x) ** 2 + (s.z - z) ** 2;
    if (d2 < bestD) {
      bestD = d2;
      best = s;
    }
  }
  const fx = best.flowX ?? 0;
  const fz = best.flowZ ?? 1;
  const deg = ((Math.atan2(fx, fz) * 180) / Math.PI + 360) % 360;
  if (deg >= 337.5 || deg < 22.5) return "North";
  if (deg < 67.5) return "North-East";
  if (deg < 112.5) return "East";
  if (deg < 157.5) return "South-East";
  if (deg < 202.5) return "South";
  if (deg < 247.5) return "South-West";
  if (deg < 292.5) return "West";
  return "North-West";
}

function depthColorHex(t) {
  const c = Math.max(0, Math.min(1, t));
  // Match floating-water ramp: light sky blue → darkest navy
  const r = Math.round(200 + (4 - 200) * c);
  const g = Math.round(234 + (20 - 234) * c);
  const b = Math.round(255 + (40 - 255) * c);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** Ground-XZ grid over OSM building footprints and trees; rebuilt when `dataset.osm` is replaced. */
function createFeatureIndex(dataset) {
  const CELL = 80;
  let osmRef = null;
  let buildings = new Map();
  let trees = new Map();

  const key = (cx, cz) => `${cx},${cz}`;
  function add(map, cx, cz, item) {
    const k = key(cx, cz);
    let bin = map.get(k);
    if (!bin) map.set(k, (bin = []));
    bin.push(item);
  }

  function sync() {
    if (dataset.osm === osmRef) return;
    osmRef = dataset.osm;
    buildings = new Map();
    trees = new Map();
    for (const b of osmRef?.buildings || []) {
      const v = b.vertices;
      if (!v?.length) continue;
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, area = 0;
      for (let i = 0, j = v.length - 1; i < v.length; j = i++) {
        x0 = Math.min(x0, v[i].x); x1 = Math.max(x1, v[i].x);
        z0 = Math.min(z0, v[i].z); z1 = Math.max(z1, v[i].z);
        area += v[j].x * v[i].z - v[i].x * v[j].z;
      }
      b.footprintM2 ??= Math.abs(area) * 0.5;
      for (let cx = Math.floor(x0 / CELL); cx <= Math.floor(x1 / CELL); cx++) {
        for (let cz = Math.floor(z0 / CELL); cz <= Math.floor(z1 / CELL); cz++) add(buildings, cx, cz, b);
      }
    }
    for (const t of osmRef?.trees || []) {
      if (Number.isFinite(t.x)) add(trees, Math.floor(t.x / CELL), Math.floor(t.z / CELL), t);
    }
  }

  return {
    buildingAt(x, z) {
      sync();
      for (const b of buildings.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) || []) {
        if (pointInPoly(x, z, b.vertices)) return b;
      }
      return null;
    },
    treeNear(x, z, maxM) {
      sync();
      const cx = Math.floor(x / CELL);
      const cz = Math.floor(z / CELL);
      let best = null;
      let bestD = maxM * maxM;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (const t of trees.get(key(cx + dx, cz + dz)) || []) {
            const d = (t.x - x) ** 2 + (t.z - z) ** 2;
            if (d < bestD) { bestD = d; best = t; }
          }
        }
      }
      return best;
    },
  };
}

function pointInPoly(x, z, v) {
  let inside = false;
  for (let i = 0, j = v.length - 1; i < v.length; j = i++) {
    if ((v[i].z > z) !== (v[j].z > z) &&
        x < ((v[j].x - v[i].x) * (z - v[i].z)) / (v[j].z - v[i].z) + v[i].x) inside = !inside;
  }
  return inside;
}

function distToSegment2(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / len2));
  return (px - ax - t * dx) ** 2 + (pz - az - t * dz) ** 2;
}

/** Metres from a land point to the nearest corridor bank (centreline distance minus half-width). */
function distanceToBank(x, z, stations) {
  let best = null;
  let bestD = Infinity;
  const step = Math.max(1, Math.floor(stations.length / 600));
  for (let i = 0; i < stations.length; i += step) {
    const s = stations[i];
    const d2 = (s.x - x) ** 2 + (s.z - z) ** 2;
    if (d2 < bestD) { bestD = d2; best = s; }
  }
  if (!best) return null;
  return Math.max(0, Math.sqrt(bestD) - (best.halfWidth || 0));
}

function buildIndex(points, cell) {
  const map = new Map();
  for (const p of points) {
    const key = `${Math.floor(p.x / cell)},${Math.floor(p.z / cell)}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(p);
  }
  return { cell, map };
}

function neighbors(index, x, z) {
  const { cell, map } = index;
  const kx = Math.floor(x / cell);
  const kz = Math.floor(z / cell);
  const out = [];
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const bin = map.get(`${kx + dx},${kz + dz}`);
      if (bin) out.push(...bin);
    }
  }
  return out;
}

/** Screen-space nearest OSM building centroid or tree (inspect metadata). */
function pickOsmFeature(dataset, pointer, camera, canvas, e) {
  const buildings = dataset.osm?.buildings || [];
  const trees = dataset.osm?.trees || [];
  if (!buildings.length && !trees.length) return null;

  const rect = canvas.getBoundingClientRect();
  const mx = e.clientX - rect.left;
  const my = e.clientY - rect.top;
  const v = new THREE.Vector3();
  let best = null;
  let bestD = 28; // px

  const consider = (wx, wy, wz, payload) => {
    v.set(wx, wy, wz).project(camera);
    const sx = (v.x * 0.5 + 0.5) * rect.width;
    const sy = (-v.y * 0.5 + 0.5) * rect.height;
    const d = Math.hypot(sx - mx, sy - my);
    if (d < bestD) {
      bestD = d;
      best = payload;
    }
  };

  for (const b of buildings) {
    consider(b.midX, 8, b.midZ, {
      featureType: "building",
      osmId: b.id,
      name: b.name,
      lon: b.vertices?.[0]?.lon,
      lat: b.vertices?.[0]?.lat,
      height: b.heightM,
      height_source: b.height_source,
      building: b.building,
    });
  }
  for (const t of trees) {
    consider(t.x, (t.tree_height || 8) * 0.5, t.z, {
      featureType: "tree",
      osmId: t.id,
      name: t.species || t.genus,
      lon: t.lon,
      lat: t.lat,
      height: t.tree_height,
      height_source: t.height_source,
      species: t.species,
      genus: t.genus,
    });
  }
  return best;
}
