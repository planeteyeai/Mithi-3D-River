import * as THREE from "three";
import { state } from "../state.js";
import { createTerrain, terrainHeightAt, carveTerrainUnderRiver, setTerrainSatellite, getTerrainBounds } from "./terrain.js";
import { lonLatToLocal, worldToGeo } from "../geo/geoReference.js";
import { BOM_ORIGIN } from "../urban/csiaBomDigitalTwin.js";
import { buildChannelBanks, syncChannelBanks } from "./channelBanks.js";
import { createKmlSkeleton } from "./kmlSkeleton.js";
import { createRiver, applyExaggeration, applyRiverLook, clipRiverToHydrology, SURFACE_Y } from "./river.js";
import {
  fetchJalnetraWaterDepth,
  SURVEY_DEPTH_MIN_M,
  SURVEY_DEPTH_MAX_M,
} from "../services/jalnetraWaterDepthService.js";
import { setWaterSiltMode } from "./waterShader.js";
import { createUrban } from "./urban.js";
import { createVegetation } from "./vegetation.js";
import { createVegetationApiLayer } from "./vegetationApiLayer.js";
import { createPermanentVegetationTypeTrees } from "./vegetationTypeGrowLayer.js";
import { createPermanentVegetationHealthTrees } from "./vegetationHealthGrowLayer.js";
import { createRiparianVegetationLayer, RIPARIAN_LABEL_MIN_M2 } from "./riparianVegetationLayer.js";
import { prefetchTreeAssets } from "./treeRegistry.js";
import { fetchVegetationForAoi } from "../services/vegetationService.js";
import { mountVegetationStatus } from "../ui/components/vegetationStatus.js";
import { createBridges, rebuildBridges, updateBridgeLabels, updateBridgePiers, createMithiBridgeDebugOverlay } from "./bridges.js";
import { createBridgeLabels } from "./bridgeLabels.js";
import { createNearRiverRoadLabels } from "./roadLabels.js";
import { createAreaLabels } from "./areaLabels.js";
import { DEBUG_MITHI_BRIDGES } from "../config/debugFlags.js";
import { VISUAL_LOCK, isVisualLocked } from "../config/visualLock.js";
import { createCameraSystem } from "./cinematic.js";
import { attachInspect } from "./inspect.js";
import { createRiverWidthMeasure } from "./riverWidthMeasure.js";
import { createDistanceMeasure } from "./distanceMeasure.js";
import { createSiltAreaTool } from "./siltAreaTool.js";
import { createPollutionHotspotLayer } from "./pollutionHotspotLayer.js";
import { createFlowParticles } from "./flowParticles.js";
import { createWaterEffects } from "./waterEffects.js";
import { createRiverRain } from "./riverRain.js";
import { createRainfallSimulationParticles } from "./rainfallSimulationParticles.js";
import { createChainageLayer, nearestChainage } from "./chainageMarkers.js";
import { nearestMithiStation } from "../data/mithi/mithiLocations.js";
import { createProjectionValidation } from "./validation.js";
import { createCoordinateGrid, mountCoordinateLabels } from "./coordinateGrid.js";
import { createRiverBankOverlay } from "./riverBanks.js";
import { createDrainageLayer } from "./drainageLayer.js";
import { createNallaFlowSystem } from "./drainage/nallaFlowSystem.js";
import { createJoiningStreamsController } from "./drainage/joiningStreamsController.js";
import { createDepthZonesLayer } from "./depthZonesLayer.js";
import { createFloodLayer } from "./floodLayer.js";
import { createApiFloodLayer } from "./apiFloodLayer.js";
import { createClimateImpactLayer } from "./climateImpactLayer.js";
import { createHydrologyLayer } from "./hydrologyLayer.js";
import { createBodCodLayer } from "./bodCodLayer.js";
import { createAqiRiverLayer } from "./aqiRiverLayer.js";
import { createMainStemLayer } from "./mainStemLayer.js";
import { createFloodLinesLayer } from "./floodLinesLayer.js";
import { createBathymetrySurveyLayer } from "./bathymetrySurveyLayer.js";
import { createProjectLandmarksLayer } from "./projectLandmarksLayer.js";
import { createUpdatesOverlayLayers } from "./updatesOverlayLayers.js";
import { createSeaConnectionLayer } from "./seaConnectionLayer.js";
import {
  loadLiveWaterMask,
  mergeChannelRingIntoMask,
  mergeOsmWaterGapsAsSimulated,
  carveMangroveLandFromWaterMask,
  carveMangroveTreePointsFromWaterMask,
  carveAerowayLandFromWaterMask,
  clipWaterMaskToRiverChannel,
  restorePermanentWaterInChannel,
  restoreAllPermanentWaterFromKml,
} from "../geo/liveWaterMask.js";
import { addLiveWaterSurfaceLayer } from "../layers/liveWaterSurfaceLayer.js";
import {
  fitCorridorBanksToWaterMask,
  syncRibbonPositionsFromStations,
  rebuildSolidRibbonIndices,
  clampCorridorChannelWidth,
} from "../geo/corridor.js";
import { loadUpdatesAssets, projectLandmarksToWorld } from "../geo/updatesData.js";
import { applySurveyBathymetry } from "../geo/applySurveyBathymetry.js";
import {
  loadMithiDepthRaster,
  applyMithiDepthToRiver,
  applyMithiDepthToLiveWater,
  MITHI_DEPTH_MIN_M,
  MITHI_DEPTH_MAX_M,
  MITHI_DEPTH_CLASSES,
} from "../geo/applyMithiRiverDepth.js";
import { estimateWaterVolume } from "../geo/estimateWaterVolume.js";
import {
  fillPierUniforms,
  syncWaterMaterial,
  syncWaterDepthRange,
  applyWaterPreset,
  getWaterDebugInfo,
} from "./waterShader.js";
import { createFishingSystem } from "../features/fishing/createFishingSystem.js";
import { createCinematicController } from "../animation/cinematicController.js";
import { computeActiveSceneBounds, computeSceneBounds } from "../geo/sceneBounds.js";
import { applyPerfAttr, createQualityProfile, createThrottle, isLowMemoryDevice } from "../perf/quality.js";
import { createAtmosphericSky } from "./sky/atmosphericSky.js";
import { interpolateChainage } from "../geo/chainage.js";
import { loadLulcClassGrid } from "../geo/lulcRaster.js";
import { loadOsmWater } from "../geo/osmWater.js";
import { createWaterFill } from "./waterFill.js";
import {
  nearestStationU,
  chainageGisAerialPose,
  CHAINAGE_BACK_M,
  CHAINAGE_EYE_HEIGHT,
  CHAINAGE_FOV,
  CHAINAGE_LOOK_ABOVE,
  CHAINAGE_LOOK_AHEAD,
} from "./riverCamera.js";
import { createRiverJourney, CameraMode, setJourneyTarget, flushSettled } from "./riverJourney.js";
import { createAssetMarkers } from "./assetMarkers.js";
import { createShipsLayer } from "./shipsLayer.js";
import { createCasinoShipsLayer } from "./casinoShipsLayer.js";
import { initHydrologyProfileService, refreshHydrologyProfile } from "../services/hydrology/hydrologyProfileService.js";
import { hydrologyStore } from "../services/hydrology/hydrologyStore.js";
import { hydrologyTransform, BASELINE_DEPTH_M } from "../services/hydrology/hydrologyTransform.js";
import { telemetryService } from "../services/hydrology/hydrologyTelemetryService.js";
import { hydraulicCalibrationService } from "../services/hydrology/hydraulicCalibrationService.js";
import { historicalHydrologyService } from "../services/hydrology/historicalHydrologyService.js";
import { verticalDatumPipeline } from "../services/hydrology/verticalDatumPipeline.js";

export async function createWorld(canvas, dataset, tooltip, { onCoreReady } = {}) {
  const __t0 = performance.now();
  const __mark = (n) => console.info(`[perf] ${n} +${Math.round(performance.now() - __t0)}ms (abs ${Math.round(performance.now())})`);
  const quality = createQualityProfile();
  window.__MM_QUALITY__ = quality.get();
  quality.onChange?.((tier, profile) => { window.__MM_QUALITY__ = profile || quality.get(); });
  let q = quality.get();

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: q.antialias,
    // Prefer default on low-memory machines to avoid VRAM-hungry high-perf contexts
    powerPreference: isLowMemoryDevice() ? "default" : "high-performance",
    // preserveDrawingBuffer costs a full GPU copy every frame — only for screenshots
    preserveDrawingBuffer: q.preserveDrawingBuffer,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatioMax));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.28;
  renderer.shadowMap.enabled = q.shadows;
  renderer.shadowMap.type = q.softShadow
    ? THREE.PCFSoftShadowMap
    : THREE.BasicShadowMap;
  renderer.localClippingEnabled = true;

  // Bind water shader cost to render tier at boot (geometry unchanged).
  if (q.waterQuality) state.waterQuality = q.waterQuality;
  console.info(
    `[perf] Quality=${q.tier} · pixelRatio≤${q.pixelRatioMax} · shadows=${q.shadows} · water=${q.waterQuality}. Use ?quality=high|medium|low.`,
  );

  const scene = new THREE.Scene();
  // Match terrain olive so overview doesn’t look like a cut-out on white
  const GROUND_SURROUND = "#6a7e5c";
  // Cooler / clearer fog so distant river stays blue, not milky olive.
  const GROUND_FOG = "#b8cfe0";
  const MAP2D_SURROUND = "#c5d0bc"; // clean GIS surround (no green fog wash)
  scene.background = null; // cinematic sky dome provides background
  const fogDensity = dataset.dtm ? 0.000014 : 0.000026;
  const groundFog = new THREE.FogExp2(GROUND_FOG, fogDensity);
  scene.fog = groundFog;
  scene.userData.groundSurround = GROUND_SURROUND;
  scene.userData.groundFog = GROUND_FOG;

  // Soft daylight — warm sun + cooler sky bounce (buildings / roads / bridges)
  const hemi = new THREE.HemisphereLight(0xd5e4ee, 0x6a5e4c, 0.88);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffe6c8, 1.62);
  sun.position.set(-2400, 3400, 1500);
  sun.castShadow = q.shadows;
  if (q.shadows) {
    sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
    sun.shadow.bias = -0.00015;
    sun.shadow.normalBias = 0.04;
    sun.shadow.camera.left = -5000;
    sun.shadow.camera.right = 5000;
    sun.shadow.camera.top = 2800;
    sun.shadow.camera.bottom = -2800;
    sun.shadow.camera.far = 14000;
  }
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xb4c4d4, 0.38);
  fill.position.set(1600, 900, -1400);
  scene.add(fill);

  const sceneBounds = computeSceneBounds(dataset);
  const atmosphericSky = createAtmosphericSky({
    scene,
    sun,
    hemi,
    fill,
    renderer,
    bounds: sceneBounds,
  });
  // Seed sky quality from render tier when user hasn't forced a sky tier
  if (!new URLSearchParams(location.search).get("skyQuality")) {
    state.skyQuality = q.tier === "low" ? "low" : q.tier === "medium" ? "medium" : "high";
    atmosphericSky.syncFromState();
  }

  // Premium digital-twin lighting — clear building facades + terrain relief (no sat wash).
  const LIGHT_DEFAULT = { hemi: 0.88, sun: 1.62, fill: 0.38 };
  const LIGHT_MAP2D = { hemi: 1.14, sun: 1.05, fill: 0.55 };

  function isMap2DMode() {
    const m = state.cameraMode;
    return m === "aerial" || m === "top" || m === "2d";
  }

  const map2dBackground = new THREE.Color(MAP2D_SURROUND);

  /**
   * Crisp GIS lighting. Fog and the shadow-casting light stay assigned (density /
   * shadow intensity go to 0 instead): toggling either changes every lit material's
   * shader key, so each 2D↔3D switch would recompile all programs and render blank
   * (clear-colour) frames while they link.
   */
  let map2dClarityOn = false;
  function applyMap2DClarity() {
    map2dClarityOn = true;
    if (scene.fog !== groundFog) scene.fog = groundFog;
    groundFog.density = 0;
    atmosphericSky.setVisible(false);
    if (scene.background !== map2dBackground) scene.background = map2dBackground;
    hemi.intensity = LIGHT_MAP2D.hemi;
    sun.intensity = LIGHT_MAP2D.sun;
    fill.intensity = LIGHT_MAP2D.fill;
    sun.castShadow = q.shadows && state.skyEnabled !== false;
    sun.shadow.intensity = 0;
    renderer.toneMappingExposure = 1.22; // flat GIS readability in 2D
  }

  function restoreAtmosphereClarity() {
    if (scene.fog !== groundFog) scene.fog = groundFog;
    scene.background = null;
    atmosphericSky.setVisible(state.skyEnabled !== false);
    sun.castShadow = q.shadows && state.skyEnabled !== false;
    if (map2dClarityOn) {
      map2dClarityOn = false;
      hemi.intensity = LIGHT_DEFAULT.hemi;
      sun.intensity = LIGHT_DEFAULT.sun;
      fill.intensity = LIGHT_DEFAULT.fill;
      sun.shadow.intensity = 1;
      renderer.toneMappingExposure = 1.28;
    }
  }

  // Always yield between heavy stages so the hold % ring can paint (rAF freezes on sync).
  const yieldToUi = () =>
    new Promise((resolve) => {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    });

  const terrain = await createTerrain(dataset);
  __mark("terrain built");
  await yieldToUi();
  // Unlock enter once terrain + river are carved — river/water keep building under the fade.
  let coreSignaled = false;
  const signalCoreReady = () => {
    if (coreSignaled) return;
    coreSignaled = true;
    onCoreReady?.();
    document.dispatchEvent(new CustomEvent("mm-core-ready"));
    __mark("core ready");
  };
  // 3D digital twin: natural DTM materials only — no Google Earth / orthophoto drape.
  // Layers → "Satellite Terrain Texture" remains an optional opt-in.
  setTerrainSatellite(false);
  state.terrainSatellite = false;
  const kmlSkeleton = createKmlSkeleton(dataset);

  // Goa CSIR-NIO survey only — Mithi uses permanent-water polygon KML + DTM fill.
  if (!dataset.isMandovi) {
    try {
      await applySurveyBathymetry(dataset);
    } catch (err) {
      console.warn("[world] survey bathymetry apply failed — keeping corridor depths", err?.message || err);
    }
  }

  // Permanent water / bathymetry mask first — so the ribbon is centred on the
  // water-channel chainage, not the fat AOI bank midpoints.
  const [landCover, osmWater, liveWaterMask] = await Promise.all([
    loadLulcClassGrid(),
    loadOsmWater().catch((e) => {
      console.warn("[river] OSM water unavailable", e);
      return null;
    }),
    loadLiveWaterMask().catch((e) => {
      console.warn("[river] permanent-water mask unavailable", e);
      return null;
    }),
  ]);
  // Simulate real-life water where the KML still looks dry (canopy / bridge shadows):
  // paint a centreline band clipped to the surveyed river border into the permanent mask.
  if (dataset.isMandovi && liveWaterMask?.available) {
    const added = mergeChannelRingIntoMask(
      liveWaterMask,
      dataset.ringLocal,
      dataset.corridor?.stations || [],
    );
    if (added) {
      console.info("[river] simulated permanent-water gaps along centreline", {
        addedPixels: added,
        source: liveWaterMask.source,
      });
    }
    // Load mangrove land first — lagoon fill must not paint water over tree flats.
    let mangroveLanduse = [];
    let mangroveTrees = [];
    try {
      const landRes = await fetch(`/data/mithi/osm_mithi_trees.json?v=${Date.now()}`, {
        cache: "no-store",
      });
      if (landRes.ok) {
        const landJson = await landRes.json();
        mangroveLanduse = landJson.landuse || [];
        mangroveTrees = landJson.trees || [];
        liveWaterMask.mangroveLanduse = mangroveLanduse;
        liveWaterMask.mangroveTrees = mangroveTrees;
      }
    } catch (err) {
      console.warn("[river] mangrove land load skipped", err?.message || err);
    }

    // Clear mangrove land BEFORE any simulated water fill.
    carveMangroveLandFromWaterMask(liveWaterMask, mangroveLanduse);
    carveMangroveTreePointsFromWaterMask(liveWaterMask, mangroveTrees, { radiusM: 8 });

    // Mahim island lagoon (Google Earth): OSM water east of Mahim Causeway / west of
    // Western Railway where permanent KML is still dry — light simulated tint.
    // Never over mangrove stems / wetland polygons.
    const lagoonAdded = mergeOsmWaterGapsAsSimulated(liveWaterMask, osmWater);
    if (lagoonAdded) {
      console.info("[river] simulated Mahim lagoon water from OSM∖KML", {
        addedPixels: lagoonAdded,
      });
    }
    // Final carve — strip invent over tree flats, but keep permanent-water ponds/creeks
    // inside I-Block / Dharavi mangrove (Google Earth dark water under canopy).
    const carvedPolys = carveMangroveLandFromWaterMask(liveWaterMask, mangroveLanduse);
    const carvedStems = carveMangroveTreePointsFromWaterMask(liveWaterMask, mangroveTrees, {
      radiusM: 6,
    });
    if (!liveWaterMask.kmlMask || liveWaterMask.kmlMask.length !== liveWaterMask.mask.length) {
      liveWaterMask.kmlMask = Uint8Array.from(liveWaterMask.mask);
    }
    // Restore every observed KML wet cell (channel + mangrove ponds), then soft channel pad.
    const restoredAll = restoreAllPermanentWaterFromKml(liveWaterMask);
    const restored = restorePermanentWaterInChannel(
      liveWaterMask,
      dataset.corridor?.stations || [],
      { shrinkM: 1, maxHalfM: 160 },
    );
    // Soft outer bound only — do not wipe mangrove ponds far from centreline.
    const clipped = clipWaterMaskToRiverChannel(
      liveWaterMask,
      dataset.corridor?.stations || [],
      { padM: 80, maxHalfM: 220 },
    );
    // Keep CSIA SE tip / pavement dry so the river wraps the rounded corner.
    let carvedAeroway = 0;
    try {
      const aeroRes = await fetch("/data/mithi/osm_mithi_aeroway.json", { cache: "force-cache" });
      if (aeroRes.ok) {
        const aeroJson = await aeroRes.json();
        const aeroFeatures = (aeroJson.aeroway || []).map((a) => ({
          aeroway: a.aeroway,
          widthM: a.widthM,
          vertices: (a.coordinates || []).map(([lon, lat]) => ({ lon, lat })),
        }));
        carvedAeroway = carveAerowayLandFromWaterMask(liveWaterMask, aeroFeatures, []);
      } else {
        carvedAeroway = carveAerowayLandFromWaterMask(liveWaterMask, [], []);
      }
    } catch (err) {
      console.warn("[river] aeroway dry-carve skipped", err?.message || err);
      carvedAeroway = carveAerowayLandFromWaterMask(liveWaterMask, [], []);
    }
    if (carvedPolys || carvedStems || restoredAll || restored || clipped || carvedAeroway) {
      console.info("[river] permanent-water + mangrove ponds (satellite)", {
        clearedPolys: carvedPolys,
        clearedStems: carvedStems,
        restoredAllKml: restoredAll,
        restoredKmlInChannel: restored,
        clippedFarOutside: clipped,
        carvedAerowaySeTip: carvedAeroway,
        trees: mangroveTrees.length,
        areaHa: liveWaterMask.areaHa,
        waterPixels: liveWaterMask.waterPixels,
      });
    }
  }
  dataset.liveWaterMask = liveWaterMask;
  __mark("water mask + rasters ready");
  await yieldToUi();

  if (dataset.isMandovi && liveWaterMask?.available && liveWaterMask.isWaterAtLocal) {
    // Fit wet banks from permanent-water mask, then clamp to channel scale
    // (reference twin: narrow continuous ribbon — not fat AOI triangles).
    const stations = dataset.corridor?.stations || [];
    const fitted = fitCorridorBanksToWaterMask(stations, liveWaterMask.isWaterAtLocal, {
      step: 2,
      maxScan: 160,
      minHalf: 10,
      maxHalf: 140,
      pad: 2,
      // Thin bridge shadows only — do not bridge across park ponds.
      maxDryGap: 14,
      maxNudge: 48,
      smoothWindow: 14,
      collapseRatio: 0.55,
    });
    // Allow wide permanent-water reaches (BKC basin / Mahim) — match satellite, not a thin ribbon.
    clampCorridorChannelWidth(stations, {
      minHalf: 10,
      maxHalf: 120,
      mouthMaxHalf: 160,
      mouthMeters: 1200,
    });
    for (const s of stations) {
      if (!s) continue;
      s.wetHalfLeft = s.leftWidth;
      s.wetHalfRight = s.rightWidth;
      s.wetHalfWidth = s.halfWidth;
    }
    // Second restore with fitted wet halves — permanent-water KML width = satellite.
    const restoredFit = restorePermanentWaterInChannel(liveWaterMask, stations, {
      shrinkM: 0,
      maxHalfM: 160,
    });
    syncRibbonPositionsFromStations(dataset.corridor);
    const solidTris = rebuildSolidRibbonIndices(dataset.corridor);
    if (dataset.bathymetry?.positions && dataset.corridor?.positions) {
      dataset.bathymetry.positions = dataset.corridor.positions;
      dataset.bathymetry.widthM = dataset.corridor.widthM;
      dataset.bathymetry.bounds = dataset.corridor.bounds;
      dataset.bathymetry.indices = dataset.corridor.indices;
    }
    console.info("[river] clamped wet-channel ribbon", {
      stations: fitted,
      solidTris,
      restoredPermanentInChannel: restoredFit,
      source: liveWaterMask.source,
      waterPixels: liveWaterMask.waterPixels,
      areaHa: liveWaterMask.areaHa,
    });
  } else if (dataset.isMandovi) {
    clampCorridorChannelWidth(dataset.corridor?.stations || [], {
      minHalf: 10,
      maxHalf: 48,
      mouthMaxHalf: 70,
      mouthMeters: 900,
    });
    syncRibbonPositionsFromStations(dataset.corridor);
    const solidTris = rebuildSolidRibbonIndices(dataset.corridor);
    if (dataset.bathymetry) {
      dataset.bathymetry.positions = dataset.corridor.positions;
      dataset.bathymetry.widthM = dataset.corridor.widthM;
      dataset.bathymetry.bounds = dataset.corridor.bounds;
      dataset.bathymetry.indices = dataset.corridor.indices;
    }
    console.info("[river] clamped solid corridor ribbon (no live mask)", { solidTris });
  }

  const river = createRiver(dataset);
  // Clip corridor ribbon to the observed MNDWI footprint (ribbon stays hidden when
  // kmlOnlyLiveWater, but depth/debug paths can still show a clipped mesh).
  clipRiverToHydrology(river, landCover, osmWater, dataset, liveWaterMask);
  const seaConnection = createSeaConnectionLayer(dataset, { liveWaterMask });

  // Carve under the observed MNDWI water footprint (not an invented corridor width).
  let carved = carveTerrainUnderRiver(terrain.mesh, dataset.corridor.stations, {
    deepY: SURFACE_Y - (dataset.isMandovi ? 8.5 : 4),
    extraBandM: dataset.isMandovi ? 4 : 3,
    liveWaterMask: dataset.isMandovi ? liveWaterMask : null,
  });
  console.info("[terrain] carved under river water", { vertices: carved, liveWater: !!liveWaterMask?.available });
  __mark("first carve done");
  await yieldToUi();
  signalCoreReady();
  logCorridorLandCover(dataset, landCover);
  river.dtmHeightAt = (x, z) => terrainHeightAt(x, z, dataset.corridor.stations);
  // Mild bed exaggerate so curved DTM carve reads under the original water sheet.
  if (dataset.isMandovi) {
    state.depthExaggeration = Math.min(Math.max(Number(state.depthExaggeration) || 1.45, 1.45), 1.7);
  }

  // Fill mithi_river_water.kml with the EXACT same water material as the corridor river.
  let liveWaterSurface = null;
  if (dataset.isMandovi) {
    liveWaterSurface = await addLiveWaterSurfaceLayer(scene, {
      dataset,
      sharedMaterial: river.material,
      getTerrainY: (x, z) => terrainHeightAt(x, z, dataset.corridor.stations),
      getSurfaceY: () => SURFACE_Y,
      getVisibility: () => state.showWater !== false,
    }).catch((err) => {
      console.warn("[world] live water fill failed", err?.message || err);
      return null;
    });
    // Seal may close under-bridge holes inside the MNDWI apron. Re-carve to that footprint.
    if (liveWaterSurface && liveWaterMask?.isWaterAtLocal) {
      carved = carveTerrainUnderRiver(terrain.mesh, dataset.corridor.stations, {
        deepY: SURFACE_Y - 8.5,
        extraBandM: 6,
        liveWaterMask,
      });
      console.info("[terrain] re-carved after live-water seal", { vertices: carved });
    }
  }

  // Always-on: fuse mithi_river_depth.kml into normal water aDepth (accurate scale).
  __mark("live water surface + re-carve done");
  await yieldToUi();
  signalCoreReady();
  let mithiDepthSampler = null;
  if (dataset.isMandovi) {
    try {
      mithiDepthSampler = await loadMithiDepthRaster();
      const report = applyMithiDepthToRiver(dataset, river, mithiDepthSampler);
      const liveN = applyMithiDepthToLiveWater(liveWaterSurface, mithiDepthSampler);
      dataset.minDepth = mithiDepthSampler.min_m ?? MITHI_DEPTH_MIN_M;
      dataset.maxDepth = mithiDepthSampler.max_m ?? MITHI_DEPTH_MAX_M;
      if (dataset.bathymetry) {
        dataset.bathymetry.minDepth = dataset.minDepth;
        dataset.bathymetry.maxDepth = dataset.maxDepth;
      }
      // Shader class breaks are absolute metres — lock product envelope 1.5–2.0 m.
      const depthScale = { minDepth: MITHI_DEPTH_MIN_M, maxDepth: MITHI_DEPTH_MAX_M };
      syncWaterDepthRange(river.material, depthScale);
      if (liveWaterSurface?.material) syncWaterDepthRange(liveWaterSurface.material, depthScale);
      if (river.material?.uniforms?.uShowDepth) river.material.uniforms.uShowDepth.value = 1;
      if (river.material?.uniforms?.uBathymetryMode) {
        river.material.uniforms.uBathymetryMode.value = 1;
      }
      syncWaterMaterial(river.material);
      if (liveWaterSurface?.material) syncWaterMaterial(liveWaterSurface.material);
      state.mithiDepthAlwaysOn = true;
      state.showRelativeWaterDepth = true;
      state.showLiveWaterExtent = true;
      state.showBathymetry = true;
      state.mithiDepthClasses = MITHI_DEPTH_CLASSES;
      console.info("[river] always-on depth from mithi_river_depth.kml", {
        ...report,
        liveVertices: liveN,
        depthScale: [dataset.minDepth, dataset.maxDepth],
        waterSource: liveWaterMask?.source || "mithi_river_water.kml",
      });
    } catch (err) {
      console.warn("[river] mithi depth KML apply failed", err?.message || err);
    }
  }
  // Dense shore strip over the sunk terrain band — the banks the coarse grid cannot draw.
  const channelBanks = buildChannelBanks(river, terrain.mesh, dataset.corridor.stations, null, landCover);
  river.banksSync = (waterY) => syncChannelBanks(channelBanks, river, waterY);
  // Bed exaggerate after depth KML so relief matches real aDepth.
  applyExaggeration(river, dataset, state.depthExaggeration || 1, 0, null);
  // Volume under the permanent-water sheet: DTM bed → water surface / water level.
  const dtmY = (x, z) => terrainHeightAt(x, z, dataset.corridor.stations);
  let waterFill = createWaterFill(
    terrain.mesh,
    river,
    dataset,
    landCover,
    osmWater,
    liveWaterSurface?.surface || null,
    dtmY,
  );
  /** Water volume follows the permanent-water sheet after refits. */
  function rebuildWaterFill() {
    const fresh = createWaterFill(
      terrain.mesh,
      river,
      dataset,
      landCover,
      osmWater,
      liveWaterSurface?.surface || null,
      dtmY,
    );
    if (!fresh) return;
    if (waterFill) {
      waterFill.geometry.dispose();
      waterFill.geometry = fresh.geometry;
      if (fresh.material !== waterFill.material) {
        waterFill.material?.dispose?.();
        waterFill.material = fresh.material;
      } else {
        fresh.material.dispose();
      }
      waterFill.userData = { ...waterFill.userData, ...fresh.userData };
    } else {
      waterFill = fresh;
      scene.add(waterFill);
    }
    waterFill.userData?.setSimulatedVisible?.(!!state.waterAnimEnabled);
  }

  // JalNetra SAR permanent water + relative depth — tight mask, bridge-gap fuse only.
  // Depth scale 1.69–3.0 m. Non-blocking: LULC ribbon shows first.
  fetchJalnetraWaterDepth({
    depth_min_m: SURVEY_DEPTH_MIN_M,
    depth_max_m: SURVEY_DEPTH_MAX_M,
  })
    .then((wd) => {
      if (!wd?.mask) return;
      state.jalnetraWaterDepth = {
        water_area_ha: wd.water_area_ha,
        depth_min_m: wd.depth_min_m,
        depth_max_m: wd.depth_max_m,
        mean_m: wd.meta?.depth?.mean_m ?? null,
        s1: wd.meta?.sentinel1_image_date ?? null,
        s2: wd.meta?.sentinel2_image_date ?? null,
        provenance: wd.provenance,
      };
      // Keep Mandovi clipped to user live_water_mithi.kml — do not replace with JalNetra invent.
      clipRiverToHydrology(
        river,
        landCover,
        osmWater,
        dataset,
        dataset.isMandovi ? liveWaterMask || wd.mask : wd.mask,
      );
      buildChannelBanks(river, terrain.mesh, dataset.corridor.stations, channelBanks, landCover);
      applyExaggeration(
        river,
        dataset,
        state.depthExaggeration || 1,
        state.floodMode === "api" ? Number(state.floodRiseM) || 0 : 0,
        null,
        { includeBaseStage: false },
      );
      rebuildWaterFill();
      syncWaterDepthRange(river.material, dataset);
      if (liveWaterSurface?.material) syncWaterDepthRange(liveWaterSurface.material, dataset);
      console.info("[river] JalNetra water-depth fused into ribbon", {
        water_area_ha: wd.water_area_ha,
        carved,
        depthScale: [SURVEY_DEPTH_MIN_M, SURVEY_DEPTH_MAX_M],
      });
      document.dispatchEvent(
        new CustomEvent("jalnetra-water-depth-ready", { detail: state.jalnetraWaterDepth }),
      );
    })
    .catch((err) => {
      console.warn("[river] JalNetra water-depth unavailable — keeping LULC/OSM ribbon", err?.message || err);
    });

  const UNDERWATER_COLOR = "#0e5f78";
  /** Thick enough that the view under the surface reads as water, not open air over the DTM. */
  const UNDERWATER_FOG_DENSITY = 0.016;
  const underwaterRay = new THREE.Raycaster();
  const UP = new THREE.Vector3(0, 1, 0);
  let underwaterCheckIn = 0;
  let underwater = false;
  let underwaterLook = false;
  /** Rise of the rendered water surface above SURFACE_Y (stage / flood / simulation), set by the loop. */
  let renderedWaterRiseM = 0;
  /**
   * Camera below the current water surface (normal level + any stage / flood rise) with water around
   * it: inside the river channel, or — when the water is raised — over ground lower than the water.
   */
  function cameraInRiverWater(camera, dt) {
    const waterTopY = SURFACE_Y + renderedWaterRiseM;
    if (camera.position.y >= waterTopY - 0.02 || (!river.mesh.visible && !liveWaterSurface?.surface?.visible)) {
      underwaterCheckIn = 0;
      underwater = false;
      return false;
    }
    underwaterCheckIn -= dt;
    if (underwaterCheckIn > 0) return underwater;
    underwaterCheckIn = 0.25;
    const stations = dataset.corridor.stations;
    let best = stations[0], bestD = Infinity;
    for (const s of stations) {
      const d = (s.x - camera.position.x) ** 2 + (s.z - camera.position.z) ** 2;
      if (d < bestD) { bestD = d; best = s; }
    }
    const lat = Math.sqrt(bestD);
    if (lat < Math.max(18, best.halfWidth) * 1.35) {
      underwater = true;
      return true;
    }
    // Raised water: anywhere the ground is below the water level is under water.
    if (renderedWaterRiseM > 0.05) {
      const ground = terrainHeightAt(camera.position.x, camera.position.z, stations);
      if (Number.isFinite(ground) && ground < waterTopY) {
        underwater = true;
        return true;
      }
    }
    underwaterRay.set(camera.position, UP);
    underwaterRay.far = waterTopY + 2 - camera.position.y;
    underwater = underwaterRay.intersectObject(river.mesh, true).length > 0;
    return underwater;
  }
  function setUnderwaterLook(on) {
    underwaterLook = on;
  }
  const coordinateGrid = createCoordinateGrid(dataset);
  const riverBanks = createRiverBankOverlay(dataset);
  const drainageLayer = createDrainageLayer(dataset);
  const bridges = createBridges(dataset);
  const nallaFlow = createNallaFlowSystem(dataset, drainageLayer, {
    uiRoot: document.getElementById("ui-root"),
    getBridgeSpans: () => dataset.bridgeSpans || [],
  });
  drainageLayer.add(nallaFlow);

  if (!nallaFlow?.userData || !Array.isArray(nallaFlow.userData.records)) {
    throw new Error(
      "Joining Streams: createNallaFlowSystem did not return a valid system with records",
    );
  }
  console.info("[joining-streams] nallaFlowSystem ready", {
    nallas: nallaFlow.userData.stats?.nallas ?? nallaFlow.userData.records.length,
    connected: nallaFlow.userData.stats?.connected,
  });
  const mainStemLayer = createMainStemLayer(dataset, dataset.mainStemKml || "");
  const floodLinesLayer = createFloodLinesLayer(dataset);
  floodLinesLayer.userData.load?.().then((stats) => {
    if (state.showFloodLines) {
      floodLinesLayer.userData.setVisible?.(true);
      floodLinesLayer.visible = true;
    }
    const statsEl = document.querySelector("#flood-lines-stats");
    if (statsEl && state.showFloodLines && stats?.loaded) {
      const t = stats.tiers || {};
      statsEl.textContent = `${stats.paths || 0} bank lines · Alert ${t.alert || 0} · Warning ${t.warning || 0} · Danger ${t.danger || 0}`;
    }
  });
  const depthZonesLayer = createDepthZonesLayer(dataset);
  const rawSurveyPoints = createRawSurveyPointLayer(dataset);

  /** Updates package: landmarks + live water + relative depth (loaded async, projected after geo ref). */
  let projectLandmarksLayer = createProjectLandmarksLayer(dataset, []);
  let updatesOverlayLayers = createUpdatesOverlayLayers(dataset, {});
  let updatesReport = null;
  const updatesReady = loadUpdatesAssets()
    .then((report) => {
      updatesReport = report;
      const projected = projectLandmarksToWorld(report.landmarks || []);
      scene.remove(projectLandmarksLayer);
      projectLandmarksLayer = createProjectLandmarksLayer(dataset, projected);
      scene.add(projectLandmarksLayer);

      scene.remove(updatesOverlayLayers);
      updatesOverlayLayers = createUpdatesOverlayLayers(dataset, {
        liveWater: report.liveWater,
        relativeDepth: report.relativeDepth,
      });
      scene.add(updatesOverlayLayers);

      window.__MM_SCENE__ && Object.assign(window.__MM_SCENE__, {
        projectLandmarksLayer,
        updatesOverlayLayers,
        updatesReport,
      });
      document.dispatchEvent(
        new CustomEvent("mm-updates-ready", { detail: { report, landmarks: projected } }),
      );
      console.info("[updates] integrated", {
        landmarks: projected.length,
        liveWater: !!report.liveWater?.available,
        relativeDepth: !!report.relativeDepth?.available,
        rejected: report.rejected,
      });
      return report;
    })
    .catch((err) => {
      console.warn("[updates] load failed", err?.message || err);
      return null;
    });
  const floodLayer = createFloodLayer(dataset);
  /** MODE A — JalNetra API flood (source of truth for inundation extent). */
  const apiFloodLayer = createApiFloodLayer(dataset);
  /** Climate Impact — RiverEye flood/surface-water heatmap periods. */
  const climateImpactLayer = createClimateImpactLayer(dataset);
  /** Hydrology thematic overlays (Geology + Salinity). */
  const hydrologyLayer = createHydrologyLayer(dataset);
  const bodCodLayer = createBodCodLayer(dataset);
  const aqiRiverLayer = createAqiRiverLayer(dataset);
  const shipsLayer = createShipsLayer(scene);
  const casinoShipsLayer = createCasinoShipsLayer(scene, dataset);
  /** @deprecated alias — prefer apiFloodLayer */
  const floodSimLayer = apiFloodLayer;
  fillPierUniforms(river.material, dataset);
  applyWaterPreset(state.waterPreset || VISUAL_LOCK.river?.waterPreset || "calmRealistic");
  // Keep Layers → Simulated Water default (off) after preset load.
  state.waterAnimEnabled = false;
  state.animateWater = false;
  syncWaterDepthRange(river.material, dataset);
  syncWaterMaterial(river.material);
  if (liveWaterSurface?.material) syncWaterMaterial(liveWaterSurface.material);
  waterFill?.userData?.setSimulatedVisible?.(false);
  console.info(
    "[water] Untitled 2.abc = animated Plane sim (mesh cache 0–400@24fps). " +
      "Calm GPU waves applied to KML river mesh — ABC plane not used as corridor geometry.",
  );
  const particles = createFlowParticles(dataset);
  const waterFx = createWaterEffects(dataset);
  const riverRain = createRiverRain(dataset, {
    getTerrainY: (x, z) => terrainHeightAt(x, z, dataset.corridor.stations),
  });
  const rainfallSimParticles = createRainfallSimulationParticles(dataset);
  const chainage = createChainageLayer(dataset);
  const validation = createProjectionValidation(dataset);
  const bridgeLabels = createBridgeLabels(bridges, dataset);
  const roadLabels = createNearRiverRoadLabels(scene, dataset);
  {
    const roadRay = new THREE.Raycaster();
    const roadNdc = new THREE.Vector2();
    renderer.domElement.addEventListener("pointermove", (ev) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      roadNdc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      roadNdc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      roadRay.setFromCamera(roadNdc, cam.camera);
      const hits = roadRay.intersectObject(terrain.mesh, false);
      if (hits.length) {
        roadLabels.setHoverPoint(hits[0].point.x, hits[0].point.z);
      } else {
        roadLabels.setHoverPoint(NaN, NaN);
      }
    });
  }
  const areaLabels = createAreaLabels(dataset, {
    getNavPosition: () => {
      // Ground-plane navigation focus (orbit target), not camera zoom distance.
      const t = cam?.controls?.target;
      if (t && Number.isFinite(t.x) && Number.isFinite(t.z)) return { x: t.x, z: t.z };
      const m = state.selectedChainageMeters;
      if (Number.isFinite(m) && dataset.chainage?.length) {
        const pt = interpolateChainage(dataset.chainage, m);
        if (pt) return { x: pt.x, z: pt.z };
      }
      return null;
    },
  });
  const mithiBridgeDebug = createMithiBridgeDebugOverlay(bridges);
  mithiBridgeDebug.visible = DEBUG_MITHI_BRIDGES;
  if (DEBUG_MITHI_BRIDGES) {
    console.info(
      "[mithi-bridges] DEBUG ON — RED centerline, GREEN deck outline, YELLOW ends, BLUE water hits, WHITE piers. Off: localStorage.removeItem('mm_debug_mithi_bridges'); location.reload()",
    );
  }
  console.info("[mithi-bridges] scene children", bridges.children.length, bridges.children.map((c) => ({
    name: c.name,
    meshes: c.children?.length,
    debug: !!c.userData?.mithiPolylineDebug,
    len: c.userData?.modelLengthM,
    deckY: c.userData?.modelDeckY,
  })));

  scene.add(terrain.mesh);
  if (channelBanks) {
    // Mithi: one continuous KML ribbon only — bank grid looked like extra water strips.
    channelBanks.visible = !dataset.isMandovi;
    scene.add(channelBanks);
  }
  if (terrain.surround) scene.add(terrain.surround);
  scene.add(terrain.outline);
  // scene.add(kmlSkeleton);
  scene.add(river.bed);
  // Empty wall group kept for API compatibility; never drawn (no vertical cliffs).
  if (river.walls) river.walls.visible = false;
  scene.add(river.walls);
  if (dataset.isMandovi && VISUAL_LOCK.river?.kmlOnlyLiveWater && liveWaterSurface?.surface) {
    river.mesh.visible = false;
  }
  scene.add(river.mesh);
  if (seaConnection) scene.add(seaConnection);
  if (waterFill) {
    // Fill from river bed / DTM bed up to the live water surface (no air gap).
    waterFill.visible = state.showWater !== false;
    scene.add(waterFill);
  }
  if (river.wire) scene.add(river.wire);
  // scene.add(particles.mesh);
  scene.add(waterFx.group);
  scene.add(riverRain.group);
  scene.add(rainfallSimParticles.group);
  scene.add(chainage.group);
  scene.add(bridges);
  scene.add(mithiBridgeDebug);
  scene.add(validation);
  scene.add(coordinateGrid);
  // scene.add(riverBanks);
  scene.add(drainageLayer);
  scene.add(mainStemLayer);
  scene.add(floodLinesLayer);
  scene.add(depthZonesLayer);
  scene.add(rawSurveyPoints);
  scene.add(projectLandmarksLayer);
  scene.add(updatesOverlayLayers);
  scene.add(floodLayer);
  scene.add(apiFloodLayer);
  scene.add(climateImpactLayer);
  scene.add(hydrologyLayer);
  scene.add(bodCodLayer);
  scene.add(aqiRiverLayer);
  scene.add(shipsLayer.group);
  scene.add(casinoShipsLayer.group);
  const bathymetrySurveyLayer = createBathymetrySurveyLayer(scene);

  // ── Digital Twin Asset Markers ───────────────────────────────────────────
  const assetMarkers = createAssetMarkers(scene, {
    getTerrainY: () => SURFACE_Y + 12,
  });

  // Track station water surface scene Y values (1 per corridor station)
  const corridorStationCount = dataset.corridor?.stations?.length || 720;
  let targetStationWaterY = new Float32Array(corridorStationCount).fill(SURFACE_Y);
  let currentStationWaterY = new Float32Array(corridorStationCount).fill(SURFACE_Y);
  let lastWaterYChangeTime = performance.now();
  const RAINFALL_VISUAL_RISE_SCALE = 4;
  const RAINFALL_VISUAL_RISE_FLOOR_M = 0.035;
  const RAINFALL_VISUAL_RISE_CAP_M = 4.5;
  /**
   * Real rise (m) -> drawn rise (m). Starts at exactly 0 (no jump when rain begins), grows
   * smoothly, and saturates softly instead of clipping so the peak keeps its shape.
   */
  function rainfallVisualRise(riseM) {
    const r = Math.max(0, Number(riseM) || 0);
    if (r <= 0) return 0;
    const soft = RAINFALL_VISUAL_RISE_CAP_M * (1 - Math.exp(-(r * RAINFALL_VISUAL_RISE_SCALE) / RAINFALL_VISUAL_RISE_CAP_M));
    // Keep very small rises legible, ramping in from 0 rather than popping to a fixed floor.
    return Math.max(soft, Math.min(RAINFALL_VISUAL_RISE_FLOOR_M, r * 8));
  }
  let hydrologySimulationRiseM = 0;
  let renderedHydrologySimulationRiseM = 0;
  let renderedHydrologySimulationRiseShown = 0;
  let hydrologySimulationActive = false;
  let hydrologySimulationNeedsFinalUpdate = false;

  // Bootstrap dedicated hydrology profile service
  const hydrologyProfileReady = initHydrologyProfileService(dataset.chainage).then(() => {
    console.info("[HydrologyProfileService] Ready with physical 1D hydraulic engine");
  }).catch((err) => console.warn("[HydrologyProfileService] Init deferred:", err));

  // Subscribe to hydrology store updates for water mesh & UI synchronization
  hydrologyStore.subscribe(({ profile, summary }) => {
    if (summary) {
      state.discharge_m3s = summary.discharge_m3s;
      state.meanVelocity_ms = summary.meanVelocity_ms;
      state.totalVolume_m3 = summary.totalVolume_m3;
      state.hydrologyStatus = summary.discharge_status;
      state.liveWaterSource = summary.source || null;
      state.liveWaterUpdatedAt = summary.timestamp || new Date().toISOString();
      // Relative stage: live Manning depth vs survey baseline — keeps the sheet
      // in the carved channel (absolute station Y previously floated banks).
      if (Number.isFinite(summary.meanDepth_m)) {
        const delta = summary.meanDepth_m - BASELINE_DEPTH_M;
        state.liveStageRiseM = Math.max(-0.45, Math.min(2.0, delta));
      }
      // Flow speed in shader derived from physical velocity
      if (summary.meanVelocity_ms != null && river.material?.uniforms?.uFlowSpeed) {
        river.material.uniforms.uFlowSpeed.value = hydrologyTransform.velocityToShaderSpeed(summary.meanVelocity_ms);
      }
    }

    if (profile?.records?.length) {
      // HUD / telemetry station Y (smoothed). Sheet uses uniform liveStageRiseM.
      const cStations = dataset.corridor?.stations || [];
      const newY = new Float32Array(corridorStationCount);
      for (let s = 0; s < corridorStationCount; s++) {
        const meters = cStations[s]?.along ?? (s * ((dataset.chainage?.at(-1)?.meters ?? 16796) / corridorStationCount));
        const rec = hydrologyStore.getStationAtChainage(meters);
        const depth = rec?.water_depth_m?.value ?? BASELINE_DEPTH_M;
        newY[s] = hydrologyTransform.hydraulicDepthToSceneY(depth);
      }
      targetStationWaterY.set(newY);
      lastWaterYChangeTime = performance.now();
    }
  });

  // Asset markers remain available but are not fed by a synthetic local twin.

  // Spectral Lithology click marker (white point + ring)
  const lithologyPick = new THREE.Group();
  lithologyPick.name = "lithologyPick";
  lithologyPick.visible = false;
  const lithoRing = new THREE.Mesh(
    new THREE.RingGeometry(1.8, 2.4, 48),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthTest: false,
    }),
  );
  lithoRing.rotation.x = -Math.PI / 2;
  const lithoDot = new THREE.Mesh(
    new THREE.SphereGeometry(0.55, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }),
  );
  lithologyPick.add(lithoRing, lithoDot);
  lithologyPick.renderOrder = 60;
  scene.add(lithologyPick);
  /** @type {null | { x:number, z:number, y:number, label:string, pct:string, color:string }} */
  let lithologyPickInfo = null;
  const lithoNdc = new THREE.Vector3();

  const uiRoot = document.getElementById("ui-root");

  sun.target.position.set(dataset.corridor.bounds.cx, 0, dataset.corridor.bounds.cz);
  scene.add(sun.target);

  const cam = createCameraSystem(canvas, dataset);
  const getCamera = () => cam.camera;
  // Bind real camera into nalla focusRecord / joining effects
  nallaFlow.userData?.setCameraSystem?.(cam);
  if (nallaFlow.userData?.effects?.userData) {
    nallaFlow.userData._getCamera = getCamera;
  }
  const joiningCtrl = createJoiningStreamsController({
    dataset,
    nallaFlow,
    system: nallaFlow,
    cam,
  });
  const joiningHoverRay = new THREE.Raycaster();
  const joiningHoverPointer = new THREE.Vector2();
  let joiningHoverRaf = 0;
  let joiningHoverEvent = null;
  const findJoiningRecord = (obj) => {
    for (let node = obj; node; node = node.parent) {
      if (node.userData?.record) return node.userData.record;
    }
    return null;
  };
  /** Wider pick when zoomed out so thin drains stay mouse-friendly. */
  function joiningPickRadiusM() {
    const y = Math.abs(cam?.camera?.position?.y ?? 220);
    return Math.max(48, Math.min(280, y * 0.16));
  }
  function joiningGroundPick(event) {
    const rect = canvas.getBoundingClientRect();
    joiningHoverPointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    joiningHoverRay.setFromCamera(joiningHoverPointer, cam.camera);
    const pipes = nallaFlow.children.filter((child) => child.isMesh && child.userData?.record);
    const meshHit = joiningHoverRay.intersectObjects([...pipes, river.mesh], true)[0] || null;
    // Prefer adaptive curve pick so zoomed-out clicks still land on streams
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -SURFACE_Y);
    const ground = new THREE.Vector3();
    let wx = meshHit?.point?.x;
    let wz = meshHit?.point?.z;
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) {
      if (joiningHoverRay.ray.intersectPlane(plane, ground)) {
        wx = ground.x;
        wz = ground.z;
      }
    }
    let rec = meshHit ? findJoiningRecord(meshHit.object) : null;
    let point = meshHit?.point || null;
    if ((!rec || !point) && Number.isFinite(wx) && Number.isFinite(wz)) {
      const soft = nallaFlow.userData?.pickNearestConnected?.(wx, wz, joiningPickRadiusM());
      if (soft?.rec) {
        rec = soft.rec;
        point = soft.point;
      }
    }
    return { rec, point, meshHit, wx, wz };
  }
  function resolveJoiningPrimary(rec) {
    if (!rec) return null;
    const label = [rec.meta?.name, rec.meta?.nameEn, rec.name, rec.displayName, rec.meta?.description].filter(Boolean).join(" ");
    const number = Number((/upstream\s*0*(\d+)/i.exec(label) || /stream[_\s-]*0*(\d+)/i.exec(label) || [])[1]);
    if (!Number.isFinite(number)) return rec;
    return joiningCtrl.getRecords().find((item) => {
      const itemName = [item.meta?.name, item.meta?.nameEn, item.name, item.displayName, item.meta?.description].filter(Boolean).join(" ");
      return Number((/upstream\s*0*(\d+)/i.exec(itemName) || /stream[_\s-]*0*(\d+)/i.exec(itemName) || [])[1]) === number;
    }) || rec;
  }
  function updateJoiningHover(event) {
    if (!state.joiningStreamsMode || !event) {
      window.__MM_JOINING_NAV__?.showHover?.(null);
      return;
    }
    const { rec, point, meshHit } = joiningGroundPick(event);
    if (!rec && !meshHit) {
      window.__MM_JOINING_NAV__?.showHover?.(null);
      nallaFlow.userData?.setHovered?.(null);
      return;
    }
    const hitPt = point || meshHit?.point;
    if (!hitPt) {
      window.__MM_JOINING_NAV__?.showHover?.(null);
      nallaFlow.userData?.setHovered?.(null);
      return;
    }
    const geo = worldToGeo(hitPt.x, hitPt.z, hitPt.y);
    const sample = rec
      ? window.RiverEyeJoiningStreams?.getStreamSampleAtPoint?.(rec, hitPt)
      : window.RiverEyeJoiningStreams?.getRiverSampleAtGeo?.(geo.lon, geo.lat);
    if (rec) nallaFlow.userData?.setHovered?.(rec, sample || null);
    else nallaFlow.userData?.setHovered?.(null);
    const streamLabel = rec
      ? [rec.meta?.name, rec.meta?.nameEn, rec.name, rec.displayName].filter(Boolean).join(" ")
      : "";
    const streamNumber = Number((/upstream\s*0*(\d+)/i.exec(streamLabel) || [])[1]) || null;
    const progress = Number.isFinite(Number(sample?.progress)) ? Number(sample.progress) : null;
    const qPack = streamNumber
      ? window.RiverEyeJoiningStreams?.getDischarge?.(streamNumber, progress ?? 0)
      : null;
    window.__MM_JOINING_NAV__?.showHover?.({
      name: rec ? (rec.displayName || rec.meta?.name || "Joining Stream") : "Mithi River",
      lat: geo.lat,
      lon: geo.lon,
      bod: Number(sample?.bod ?? sample?.bodMean),
      cod: Number(sample?.cod ?? sample?.codMean),
      streamNumber,
      progress,
      // Per-chainage live Q (same as NadiTwin profile), not stream average.
      discharge: sample?.discharge ?? qPack?.qPoint ?? qPack?.q ?? null,
    }, event.clientX, event.clientY);
  }
  let joiningPtrDown = null;
  canvas.addEventListener("pointermove", (event) => {
    if (!state.joiningStreamsMode) return;
    if (joiningPtrDown && Math.hypot(event.clientX - joiningPtrDown.x, event.clientY - joiningPtrDown.y) > 6) {
      joiningPtrDown.moved = true;
    }
    joiningHoverEvent = event;
    if (joiningHoverRaf) return;
    joiningHoverRaf = requestAnimationFrame(() => {
      joiningHoverRaf = 0;
      updateJoiningHover(joiningHoverEvent);
    });
  });
  // Click selects a stream; drag/orbit/zoom keep free mouse control (no forced fly).
  canvas.addEventListener("pointerdown", (event) => {
    if (!state.joiningStreamsMode || event.button !== 0) return;
    joiningPtrDown = { x: event.clientX, y: event.clientY, moved: false };
  });
  canvas.addEventListener("pointerup", (event) => {
    if (!state.joiningStreamsMode || !joiningPtrDown) return;
    const wasClick = !joiningPtrDown.moved && Math.hypot(event.clientX - joiningPtrDown.x, event.clientY - joiningPtrDown.y) <= 6;
    joiningPtrDown = null;
    if (!wasClick || event.button !== 0) return;
    const { rec } = joiningGroundPick(event);
    const primary = resolveJoiningPrimary(rec);
    if (!primary) return;
    // Select + dock sync only — dock arrows / scrubber own camera framing
    joiningCtrl.select(primary, {
      syncChainage: true,
      focusCamera: false,
      source: "click",
    });
  });
  canvas.addEventListener("pointerleave", () => {
    joiningPtrDown = null;
    window.__MM_JOINING_NAV__?.showHover?.(null);
  });
  // Re-bind after controller wrap so system flight still has camera
  nallaFlow.userData?.setCameraSystem?.(cam);
  console.info("[joining-streams] controller ready", {
    records: joiningCtrl.getRecords().length,
  });
  const coordLabels = mountCoordinateLabels(uiRoot, coordinateGrid, getCamera, canvas);
  const riverWidthMeasure = createRiverWidthMeasure(dataset);
  scene.add(riverWidthMeasure.group);
  const distanceMeasure = createDistanceMeasure(dataset);
  scene.add(distanceMeasure.group);
  const siltAreaTool = createSiltAreaTool();
  scene.add(siltAreaTool.group);
  const pollutionHotspotLayer = createPollutionHotspotLayer(dataset);
  scene.add(pollutionHotspotLayer);
  pollutionHotspotLayer.userData.attachPicking(canvas, getCamera);

  // Include live water + fill so river clicks work when the corridor mesh is hidden.
  attachInspect(
    canvas,
    getCamera,
    [river.mesh, river.bed, channelBanks, liveWaterSurface?.surface, waterFill].filter(Boolean),
    terrain.mesh,
    dataset,
    tooltip,
    {
    getDrainageGroup: () => drainageLayer,
    getDepthZonesGroup: () => depthZonesLayer,
    getNallaFlow: () => nallaFlow,
    getHydrologyGroup: () => hydrologyLayer,
    getRawSurveyLayer: () => rawSurveyPoints,
    getAqiLayer: () => aqiRiverLayer,
    getBodCodLayer: () => bodCodLayer,
    getBathymetrySurveyLayer: () => bathymetrySurveyLayer,
    getProjectLandmarksLayer: () => projectLandmarksLayer,
    riverWidthMeasure,
    distanceMeasure,
    siltAreaTool,
  });

  // Core already signaled after river + water; urban/OSM keep streaming.
  await yieldToUi();
  signalCoreReady();

  const urbanGroup = new THREE.Group();
  urbanGroup.name = "urbanPending";
  scene.add(urbanGroup);

  const treesGroup = new THREE.Group();
  treesGroup.name = "treesPending";
  scene.add(treesGroup);

  const vegApiGroup = new THREE.Group();
  vegApiGroup.name = "vegetationApiPending";
  scene.add(vegApiGroup);

  const vegTypeGrowGroup = new THREE.Group();
  vegTypeGrowGroup.name = "vegetationTypePermanent";
  scene.add(vegTypeGrowGroup);

  /** LULC land (forest / bank) inside the river polygon, away from surveyed depth points. */
  let riparianLayer = null;
  async function loadRiparianVegetation() {
    const qNow = quality.get();
    const riparianCap = dataset.isMandovi
      ? qNow.tier === "low"
        ? 3200
        : 7200
      : qNow.tier === "low"
        ? 1800
        : 4200;
    const layer = await createRiparianVegetationLayer(dataset, {
      maxTrees: riparianCap,
      castShadow: !!qNow.treeShadows,
      terrainMesh: terrain.mesh,
    });
    riparianLayer = layer;
    layer.userData.syncToWater(river.mesh, lastFlood);
    scene.add(layer);
    for (const c of layer.userData.clusters) {
      // Intentionally not adding "RIPARIAN / VEGETATED AREA" label per user request
    }
  }

  const fishGroup = new THREE.Group();
  fishGroup.name = "fishPending";
  scene.add(fishGroup);

  let urbanResult = null;
  let treesResult = null;
  let vegApiResult = null;
  /** Permanent trees from vegetation health (Mithi) / vegetation type (legacy) — always on. */
  let vegTypePermanent = null;
  let fishing = null;

  async function loadPermanentVegetationTypeTrees() {
    try {
      const qNow = quality.get();
      const layer = await createPermanentVegetationTypeTrees(dataset, {
        animate: false,
        maxInstances: qNow.maxVegTypeTrees || 8500,
        stepM: qNow.vegTypeStepM || 34,
        castShadow: !!qNow.treeShadows,
        terrainMesh: terrain.mesh,
      });
      if (vegTypePermanent?.userData?.dispose) {
        try {
          vegTypePermanent.userData.dispose();
        } catch {
          /* ignore */
        }
      }
      vegTypePermanent = layer;
      vegTypeGrowGroup.clear();
      vegTypeGrowGroup.add(layer);
      vegTypeGrowGroup.visible = true;
      console.info("[vegetation-type] permanent trees ready", {
        instances: layer.userData?.instanceCount || 0,
        types: layer.userData?.typeCounts || {},
        quality: qNow.tier,
      });
      return layer;
    } catch (err) {
      console.warn("[vegetation-type] permanent place failed:", err?.message || err);
      return null;
    }
  }

  /** Always-on Mithi plants/trees tinted by vegetation_health (1).kml categories. */
  async function loadPermanentVegetationHealthTrees() {
    try {
      const qNow = quality.get();
      // Prefer visualLock vegetation knobs; allow denser fill when trees are unlocked.
      const treesFrozen = VISUAL_LOCK.freezeTrees === true;
      const maxHealth = treesFrozen
        ? VISUAL_LOCK.vegetation.maxInstances
        : Math.max(
            VISUAL_LOCK.vegetation.maxInstances,
            qNow.maxVegTypeTrees || 18000,
            (qNow.maxTrees || 0) * 4,
            22000,
          );
      const layer = await createPermanentVegetationHealthTrees(dataset, {
        maxInstances: maxHealth,
        stepM: treesFrozen ? VISUAL_LOCK.vegetation.stepM : Math.min(VISUAL_LOCK.vegetation.stepM, 8),
        castShadow: !!qNow.treeShadows,
        terrainMesh: terrain.mesh,
      });
      if (treesFrozen) {
        console.info("[visual-lock] vegetation frozen", VISUAL_LOCK.vegetation);
      } else {
        console.info("[vegetation-health] trees unlocked — restoring bank / park canopy", {
          maxHealth,
          knobs: VISUAL_LOCK.vegetation,
        });
      }
      if (layer) layer.visible = true;
      if (vegTypePermanent?.userData?.dispose) {
        try {
          vegTypePermanent.userData.dispose();
        } catch {
          /* ignore */
        }
      }
      vegTypePermanent = layer;
      vegTypeGrowGroup.name = "vegetationHealthPermanent";
      vegTypeGrowGroup.clear();
      vegTypeGrowGroup.add(layer);
      vegTypeGrowGroup.visible = true;
      state.showVegetation = true;
      console.info("[vegetation-health] permanent plants ready", {
        instances: layer.userData?.instanceCount || 0,
        types: layer.userData?.typeCounts || {},
        quality: qNow.tier,
      });
      return layer;
    } catch (err) {
      console.warn("[vegetation-health] permanent place failed:", err?.message || err);
      return null;
    }
  }

  const vegStatus = mountVegetationStatus(uiRoot);

  // 50 m bank strip (buildings, roads, trees) always loads after first paint.
  prefetchTreeAssets();
  const loadUrbanLayers = async () => {
    try {
        const lowTier = quality.get().tier === "low";
      // Lite OSM still loads trees/vegetation; only skips heavy extras
      if (typeof dataset.loadOsmLater === "function" && !dataset.osm?.loaded) {
        const osm = await dataset.loadOsmLater({ lite: dataset.lite === true || lowTier });
        await yieldToUi();
        clipOsmToTerrain(osm, getTerrainBounds());
        dataset.osm = osm;
        // Mandovi keeps survey-curated bridges only — do not swap in OSM road stubs.
        if (
          osm.bridges?.length &&
          (!dataset.bridges || dataset.bridges.length === 0) &&
          !dataset.isMandovi
        ) {
          dataset.bridges = osm.bridges;
        }
        await yieldToUi();
        rebuildBridges(bridges, dataset);
        bridgeLabels?.refresh?.(bridges, dataset);
        areaLabels?.refresh?.(dataset);
        await yieldToUi();

        if (osm.alignment && !osm.alignment.ok) {
          console.error("OSM–KML ALIGNMENT ISSUE", osm.alignment.issues);
        } else if (osm.alignment?.medianDistM != null) {
          console.info("OSM–KML alignment OK", {
            medianBuildingDistM: Math.round(osm.alignment.medianDistM),
            trees: osm.trees?.length || 0,
            buildings: osm.buildings?.length || 0,
            roads: osm.roads?.length || 0,
            aeroway: osm.aeroway?.length || 0,
            bridges: dataset.bridges?.length || 0,
          });
        }
        dataset.activeSceneBounds = computeActiveSceneBounds(dataset);
        if (liveWaterMask?.available && dataset.osm?.aeroway?.length) {
          carveAerowayLandFromWaterMask(
            liveWaterMask,
            dataset.osm.aeroway,
            dataset.osm.green || [],
          );
        }
      }
      const gUrban = await createUrban(dataset, { quality: quality.get() });
      urbanResult = gUrban;
      document.dispatchEvent(new CustomEvent("mm-urban-ready"));
      urbanGroup.add(gUrban);
      await yieldToUi();

      // Always plant trees across the full Mandovi / river corridor — density follows quality
      const qNow = quality.get();
      // Keep compact phones responsive: the corridor-wide visual boost is for
      // desktop only; low-tier profiles already cap instances for mobile GPUs.
      // Mithi mangrove flats (BKC G-Block) need ~full densified OSM carpet.
      const mandoviBoost = dataset.isMandovi && !lowTier ? 2.4 : 1;
      const mithiCarpet = dataset.isMandovi && !lowTier ? 135000 : 0;
      const maxTrees = Math.max(
        mithiCarpet,
        Math.round((qNow.maxTrees || (lowTier ? 5500 : 14000)) * mandoviBoost),
      );
      const pending = [];
      pending.push(yieldToUi().then(() => createVegetation(dataset, {
        maxTrees,
        castShadow: !!qNow.treeShadows,
        terrainMesh: terrain.mesh,
        osmWater,
        liveWaterMask,
      })
        .then((gTrees) => {
          treesResult = gTrees;
          treesGroup.clear();
          treesGroup.add(gTrees);
          treesGroup.visible = true;
          state.showVegetation = true;
          state.showOsmTrees = true;
          gTrees.visible = true;
          console.info("[vegetation] corridor trees ready", {
            meshes: gTrees.children?.length || 0,
            treeCount: gTrees.userData?.treeCount || 0,
            assets: gTrees.userData?.glbAssets || [],
            maxTrees,
            quality: qNow.tier,
            osmTrees: dataset.osm?.trees?.length || 0,
            green: dataset.osm?.green?.length || 0,
            mandovi: !!dataset.isMandovi,
          });
        })
        .catch((err) => console.warn("Vegetation load failed:", err?.message || err))));

      // Mithi: always-on vegetation from vegetation_health (1).kml (category-colored trees).
      // Legacy packs: vegetation_type overlay trees + riparian strip.
      if (dataset.isMandovi) {
        pending.push(loadPermanentVegetationHealthTrees().catch((err) =>
          console.warn("Permanent vegetation health trees:", err?.message || err),
        ));
      } else {
        pending.push(loadPermanentVegetationTypeTrees().catch((err) =>
          console.warn("Permanent vegetation type trees:", err?.message || err),
        ));
        pending.push(loadRiparianVegetation().catch((err) =>
          console.warn("[riparian] vegetation unavailable:", err?.message || err),
        ));
      }
      await Promise.allSettled(pending);
      // After reload: turn buildings + vegetation on unless Joining Streams is open.
      // Aerodrome / roads stay under Layers panel control (do not force on).
      const joiningHide = !!state.joiningStreamsMode;
      if (!joiningHide) {
        state.showUrban = true;
        state.showOsmBuildings = true;
        state.showVegetation = true;
        state.showOsmTrees = true;
      }
      if (urbanResult) urbanResult.visible = !joiningHide || state.showOsmRoads !== false;
      if (urbanResult?.userData?.buildings) urbanResult.userData.buildings.visible = !joiningHide;
      if (urbanResult?.userData?.aeroway) {
        urbanResult.userData.aeroway.visible = !joiningHide && state.showAerodrome !== false;
      }
      urbanResult?.userData?.aircraftOps?.setVisible?.(
        !joiningHide && state.showAerodrome !== false,
      );
      if (treesResult) treesResult.visible = !joiningHide;
      if (treesGroup) treesGroup.visible = !joiningHide;
      if (riparianLayer) riparianLayer.visible = !joiningHide;
      if (vegApiResult) vegApiResult.visible = !joiningHide;
      if (vegApiGroup) vegApiGroup.visible = !joiningHide;
      if (vegTypeGrowGroup) vegTypeGrowGroup.visible = !joiningHide;
    } catch (err) {
      console.warn("Progressive urban/vegetation load:", err.message);
    }
  };

  let jalnetraStarted = false;
  async function loadJalnetraVegetation() {
    if (vegApiResult || jalnetraStarted) return;
    jalnetraStarted = true;
    state.vegetationStatus = "loading";
    state.vegetationMessage = "Analyzing vegetation...";
    vegStatus.show("Analyzing vegetation...", "loading");
    try {
      const data = await fetchVegetationForAoi();
      if (data.empty || !data.features?.length) {
        state.vegetationStatus = "empty";
        state.vegetationMessage =
          "No vegetation detected for the selected AOI and date range.";
        vegStatus.show(state.vegetationMessage, "empty");
        setTimeout(() => vegStatus.hide(), 6000);
        return;
      }
      const layer = await createVegetationApiLayer(dataset, data, { terrainMesh: terrain.mesh });
      // Preserve API legend/category colors for Land Use → Vegetation Extent HUD
      layer.userData.vegetationLegend = {
        type: "classes",
        title: "VEGETATION EXTENT",
        classes: (data.legend || data.categories || [])
          .filter((c) => c?.label || c?.name)
          .map((c) => ({
            label: c.label || c.name,
            color: c.color,
            range: c.range || null,
          })),
      };
      layer.userData.vegetationMeta = {
        total_vegetation_area_ha: data.total_vegetation_area_ha,
        vegetation_cover_percent: data.vegetation_cover_percent,
        end_date: data.end_date,
      };
      vegApiResult = layer;
      vegApiGroup.clear();
      vegApiGroup.add(layer);
      layer.visible = true;
      vegApiGroup.visible = true;
      state.vegetationStatus = "ready";
      state.vegetationMessage = "";
      vegStatus.hide();
    } catch (err) {
      jalnetraStarted = false;
      state.vegetationStatus = "error";
      state.vegetationMessage = err?.message || "Vegetation analysis failed.";
      vegStatus.show(state.vegetationMessage, "error");
      setTimeout(() => vegStatus.hide(), 8000);
    }
  }

  // Mithi vegetation_health trees — wait for OSM when possible so houses stay tree-free.
  // If OSM is already loaded, plant now; otherwise urban loader plants after buildings arrive.
  if (dataset.isMandovi && dataset.osm?.buildings?.length) {
    void loadPermanentVegetationHealthTrees().catch((err) =>
      console.warn("Early vegetation health trees:", err?.message || err),
    );
  }

  // Start local OSM parsing immediately after the core scene reaches first paint.
  // The landing animation must not gate buildings, roads or vegetation.
  const urbanDone = new Promise((resolve) => {
    requestAnimationFrame(() => {
      setTimeout(() => loadUrbanLayers().finally(resolve), 16);
    });
  });

  const fishingDone = createFishingSystem(dataset, canvas, getCamera, uiRoot, {
    waterEffects: waterFx,
    landCover,
    osmWater,
  })
      .then((sys) => {
        fishing = sys;
        fishGroup.add(sys.group);
        if (sys.zones) cinematic.setFishingZones(sys.zones);
        if (dataset.fishingZones?.length) {
          dataset.activeSceneBounds = computeActiveSceneBounds(dataset);
        }
      })
      .catch((err) => console.warn("Fishing system load:", err.message));

  const hydrologyDone = Promise.allSettled([hydrologyProfileReady]);
  const whenReady = Promise.allSettled([urbanDone, fishingDone, hydrologyDone, shipsLayer.ready, casinoShipsLayer.ready]);

  // Click a red chainage pin to select it; hover THAT pin for station/meters.
  // Everywhere else, river water-depth hover stays (inspect).
  const chainPickRay = new THREE.Raycaster();
  const chainPickPtr = new THREE.Vector2();
  let chainHoverRaf = 0;
  const chainTipWorld = new THREE.Vector3();
  const chainTipNdc = new THREE.Vector3();

  /** Show CHAINAGE card only while the cursor is near a marker — never permanently pinned. */
  function showChainageTipAt(clientX, clientY, p) {
    if (!p) return;
    const station = dataset.isMandovi ? nearestMithiStation(p.meters) : null;
    state.chainageTipActive = true;
    tooltip.show(clientX, clientY, {
      chainageHover: true,
      label: p.label,
      meters: p.meters,
      stationName: station?.name || "",
      stationFullName: station?.fullName || station?.name || "",
    });
  }

  function hideChainageTip() {
    if (!state.chainageTipActive) return;
    state.chainageTipActive = false;
    tooltip.hide();
  }

  /** @deprecated kept as no-op so older call sites stay safe */
  function pinSelectedChainageTip() {
    /* intentionally empty — tip is hover-only */
  }

  /** Keep Spectral Lithology click card pinned to the geographic pick marker. */
  function pinLithologyPickTip() {
    if (!state.lithologyTipActive || !lithologyPickInfo) return;
    const info = lithologyPickInfo;
    chainTipWorld.set(info.x, info.y ?? SURFACE_Y + 2.5, info.z);
    lithoNdc.copy(chainTipWorld).project(cam.camera);
    if (lithoNdc.z > 1) return;
    const rect = canvas.getBoundingClientRect();
    const sx = rect.left + (lithoNdc.x * 0.5 + 0.5) * rect.width;
    const sy = rect.top + (-lithoNdc.y * 0.5 + 0.5) * rect.height;
    tooltip.show(sx, sy, {
      lithologyClick: true,
      label: info.label,
      pct: info.pct,
      color: info.color,
      lon: info.lon,
      lat: info.lat,
    });
  }

  function resolveChainageUnderCursor(e, maxDistM = 70) {
    const rect = canvas.getBoundingClientRect();
    chainPickPtr.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    chainPickPtr.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    chainPickRay.setFromCamera(chainPickPtr, cam.camera);
    return chainage.pick?.(chainPickRay, cam.camera, maxDistM) || null;
  }

  const shipPickRay = new THREE.Raycaster();
  const shipPickPointer = new THREE.Vector2();
  let hoveredShipId = null;
  /** Click-pinned vessel card — stays until the user clicks empty water / another ship. */
  let pinnedShip = null;
  function pickShipUnderCursor(e) {
    const rect = canvas.getBoundingClientRect();
    shipPickPointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    shipPickPointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    shipPickRay.setFromCamera(shipPickPointer, cam.camera);
    if (casinoShipsLayer.isVisible()) {
      const casino = casinoShipsLayer.pick(shipPickRay);
      if (casino) return { entry: casino, layer: casinoShipsLayer };
    }
    if (shipsLayer.isVisible()) {
      const det = shipsLayer.pick(shipPickRay);
      if (det) return { entry: det, layer: shipsLayer };
    }
    return null;
  }
  function showShipCard(clientX, clientY, ship, pinned = false) {
    tooltip.show(clientX, clientY, { shipClick: true, shipPinned: pinned, ship });
  }
  function pinShipCard(ship) {
    pinnedShip = ship;
    state.shipTipActive = true;
    // Fixed readable corner so values stay on screen after click
    showShipCard(Math.max(16, window.innerWidth - 340), 96, ship, true);
  }
  function clearPinnedShip() {
    pinnedShip = null;
    hoveredShipId = null;
    state.shipTipActive = false;
    shipsLayer.select(null);
    casinoShipsLayer.select(null);
    tooltip.hide();
  }

  canvas.addEventListener("pointermove", (e) => {
    if (pinnedShip) {
      // Keep the pinned card visible while the cursor moves
      showShipCard(Math.max(16, window.innerWidth - 340), 96, pinnedShip, true);
      return;
    }
    const hit = pickShipUnderCursor(e);
    if (hit) {
      hoveredShipId = hit.entry.info.id;
      showShipCard(e.clientX, e.clientY, hit.entry.info, false);
    } else if (hoveredShipId) {
      hoveredShipId = null;
      tooltip.hide();
    }
  });
  canvas.addEventListener("pointerdown", (e) => {
    const hit = pickShipUnderCursor(e);
    if (hit) {
      e.preventDefault?.();
      e.stopPropagation?.();
      e.stopImmediatePropagation?.();
      shipsLayer.select(null);
      casinoShipsLayer.select(null);
      hit.layer.select(hit.entry.info.id);
      hoveredShipId = hit.entry.info.id;
      pinShipCard(hit.entry.info);
    } else if (pinnedShip || hoveredShipId) {
      clearPinnedShip();
    }
  });
  canvas.addEventListener("pointerleave", () => {
    hoveredShipId = null;
    if (!pinnedShip) tooltip.hide();
  });

  // Same along-chainage framing for every station — path centered, never skewed right.
  function chainageCameraOptions(point, dragging = false) {
    return {
      cameraHeight: CHAINAGE_EYE_HEIGHT,
      cameraDistance: CHAINAGE_BACK_M,
      lookAheadDistance: CHAINAGE_LOOK_AHEAD,
      lookY: SURFACE_Y + CHAINAGE_LOOK_ABOVE,
      lateralOffset: 0,
      fov: CHAINAGE_FOV,
      meters: point?.meters,
      dur: dragging ? 0.12 : 0.85,
      transitLift: 0,
      ease: dragging ? "outCubic" : "inOutCubic",
      dragging: !!dragging,
    };
  }

  /**
   * River journeys for discrete chainage picks (ticks, prev/next, step arrows, twin clicks):
   * the camera travels the centerline between chainages, settling into the aerial-oblique
   * inspection pose. See riverJourney.js.
   */
  const CHAIN_FLIGHT_NEAR_M = 360;
  const CHAIN_FLIGHT_MAX_EYE_Y = 140;
  const journey = createRiverJourney({ dataset, getBridges: () => bridgeLabels.items() });
  let chainFocusM = null;
  let pendingDestinationPose = null;

  function destinationTargetPose(p, dest) {
    const groundY = terrainHeightAt(dest.x, dest.z, dataset.corridor?.stations || []);
    const baseY = Number.isFinite(groundY) ? Math.max(groundY, SURFACE_Y) : SURFACE_Y;
    const anchorY = baseY + 12;
    const dx = p.x - dest.x;
    const dz = p.z - dest.z;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;
    return {
      toP: new THREE.Vector3(dest.x + ux * 160, baseY + 48, dest.z + uz * 160),
      toL: new THREE.Vector3(dest.x, anchorY, dest.z),
    };
  }

  function publishJourney(tr) {
    state.cameraJourney = tr
      ? {
          mode: tr.mode,
          direction: tr.direction,
          startChainage: tr.startChainage,
          targetChainage: tr.targetChainage,
          currentChainage: tr.currentChainage,
          distance: tr.distance,
          duration: tr.duration,
        }
      : null;
    document.dispatchEvent(new CustomEvent("river-journey-progress", { detail: state.cameraJourney }));
  }

  function cancelChainFlight() {
    pendingDestinationPose = null;
    const tr = journey.cancel();
    if (!tr) return;
    chainFocusM = tr.currentChainage;
    publishJourney(null);
    flushSettled();
    cam.controls.enabled = true;
    cam.controls.update?.();
  }
  canvas.addEventListener("pointerdown", cancelChainFlight, { passive: true });
  canvas.addEventListener("wheel", cancelChainFlight, { passive: true });

  function cameraNearChainage(meters) {
    const p = interpolateChainage(dataset.chainage, meters);
    const c = cam.camera?.position;
    if (!p || p.x == null || !c) return false;
    return c.y < CHAIN_FLIGHT_MAX_EYE_Y && Math.hypot(c.x - p.x, c.z - p.z) < CHAIN_FLIGHT_NEAR_M;
  }

  /** Fixed destination framing — identical for every chainage (and near bridges). */
  function destinationPose(_toM) {
    return {
      height: CHAINAGE_EYE_HEIGHT,
      back: CHAINAGE_BACK_M,
      ahead: CHAINAGE_LOOK_AHEAD,
      lookAbove: CHAINAGE_LOOK_ABOVE,
    };
  }

  function nearestChainageToCamera() {
    const c = cam.camera?.position;
    const stations = dataset.corridor?.stations || [];
    if (!c || !stations.length) return dataset.chainage?.[0]?.meters ?? 0;
    let best = stations[0];
    let bestD = Infinity;
    const step = Math.max(1, Math.floor(stations.length / 400));
    for (let i = 0; i < stations.length; i += step) {
      const s = stations[i];
      const d = (s.x - c.x) ** 2 + (s.z - c.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return Number.isFinite(best.along) ? best.along : dataset.chainage?.[0]?.meters ?? 0;
  }

  function startChainFlight(toM, opts = {}) {
    const p = interpolateChainage(dataset.chainage, toM);
    if (!p || p.x == null) return null;

    const c = cam.camera;
    const eyeY = c?.position?.y ?? 0;
    const isHighOverview = eyeY > 200 || isMap2DMode();

    // If coming from high aerial overview or 2D mode, descend smoothly into corridor
    if (isHighOverview && !journey.active) {
      chainFocusM = toM;
      state.selectedChainageMeters = toM;
      const descendDur = Number.isFinite(opts.dur) ? opts.dur : 1.6;
      cam.focusOnXZ(p.x, p.z, {
        ...chainageCameraOptions(p, false),
        ...(opts.pose || {}),
        dur: descendDur,
        ease: opts.ease || "inOutCubic",
      });
      return null;
    }

    const fromM = journey.active
      ? journey.active.currentChainage
      : (chainFocusM ?? nearestChainageToCamera());
    if (cam.controls) cam.controls.enabled = false;
    const tr = journey.start(fromM, toM, { p: c.position, l: cam.controls.target }, {
      targetPose: destinationPose(toM) || undefined,
      ...opts,
    });
    setJourneyTarget(tr.targetChainage, toM, opts.requestedM);
    publishJourney(tr);
    return tr;
  }

  let journeyPublishT = 0;
  function stepChainFlight(dt) {
    if (!journey.active) return;
    if (
      state.cinematicActive ||
      isMap2DMode() ||
      state.joiningStreamsMode ||
      state.joiningStreamsNavigation ||
      state.garbageSelectionActive
    ) {
      cancelChainFlight();
      return;
    }
    const f = journey.step(dt);
    if (!f) return;
    chainFocusM = f.meters;
    cam.setPose?.(f.p, f.l, {
      fov: f.fov,
      lockControls: true,
      releaseControls: !!f.done,
    });
    journeyPublishT += dt;
    if (f.done) {
      const snappedTarget = Math.round(f.transition.targetChainage / 10) * 10;
      chainFocusM = snappedTarget;
      state.selectedChainageMeters = snappedTarget;
      publishJourney(null);
      flushSettled();
      document.dispatchEvent(
        new CustomEvent("river-journey-arrive", {
          detail: { meters: snappedTarget, mode: f.transition.mode },
        }),
      );
      if (pendingDestinationPose) {
        const pose = pendingDestinationPose;
        pendingDestinationPose = null;
        cam.focusPose?.({ ...pose, dur: 0.75, ease: "inOutCubic", fov: CHAINAGE_FOV });
      }
    } else if (journeyPublishT > 0.1) {
      journeyPublishT = 0;
      publishJourney(f.transition);
    }
  }

  function exploreRiver() {
    if (cinematic.isActive() || isMap2DMode()) return false;
    const chain = dataset.chainage || [];
    if (!chain.length) return false;
    const first = chain[0].meters;
    const last = chain[chain.length - 1].meters;
    let fromM = journey.active?.currentChainage ?? chainFocusM ?? state.selectedChainageMeters ?? first;
    // Start at 0+000 unless already underway near the source.
    if (!cameraNearChainage(fromM) || fromM > first + 50) {
      const p0 = interpolateChainage(chain, first);
      journey.cancel();
      chainFocusM = first;
      cam.focusOnXZ?.(p0.x, p0.z, { ...chainageCameraOptions(p0, false), dur: 1.0 });
      fromM = first;
    }
    startChainFlight(last, { mode: CameraMode.FULL_RIVER_JOURNEY });
    return true;
  }
  document.addEventListener("river-explore", () => {
    if (journey.active?.mode === CameraMode.FULL_RIVER_JOURNEY) cancelChainFlight();
    else exploreRiver();
  });

  // Chainage camera movement is UI-only (bottom ruler + top ± arrows).
  // River / 3D chainage-point clicks must not jump the view.

  document.addEventListener("chainage-select", (e) => {
    if (state.cinematicActive) return;
    state.showChainage = true;
    // 3D scene shows only the selected label — do not flood with all station texts
    state.showChainageLabels = false;
    const labelsEl = document.querySelector("#chain-labels");
    if (labelsEl) {
      labelsEl.checked = false;
      labelsEl.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const m = e.detail?.meters;
    const src = e.detail?.source || "";
    // Sources where Joining Streams already frames the nalla confluence
    const joiningOwnsCamera =
      src === "click" ||
      src === "nav" ||
      src === "activate" ||
      src === "view" ||
      src === "refocus" ||
      src === "joining-streams" ||
      src === "next-drainage" ||
      src === "previous-drainage" ||
      src === "focus" ||
      src === "overview" ||
      src === "select-drainage";

    // While Joining Streams is active: chainage only syncs nearest drainage —
    // NEVER fly the camera along the Mula–Mutha centerline.
    if (state.joiningStreamsMode || state.joiningStreamsNavigation || e.detail?.joiningStreamsNavigation) {
      if (state.joiningStreamsMode && m != null && !joiningOwnsCamera) {
        joiningCtrl.onChainageSelect(m, e.detail || {});
      }
      return;
    }

    if (e.detail?.focus === false) return;
    if (m == null) return;

    // Strictly snap chainage to 10m steps (10m 10m only)
    const snappedM = Math.round(Number(m) / 10) * 10;
    const p = interpolateChainage(dataset.chainage, snappedM);
    if (!p || p.x == null) return;
    pendingDestinationPose = null;
    const dragging = !!e.detail?.dragging;
    const destId = e.detail?.destinationId;
    const dest =
      src === "ruler-destination"
        ? (dataset.destinations || []).find((d) => destId && d.id === destId) ||
          (dataset.destinations || []).find((d) => Math.abs((d.chainage_m ?? d.meters) - snappedM) < 5)
        : null;
    const offChannel =
      !!dest &&
      Number.isFinite(dest.x) &&
      Number.isFinite(dest.z) &&
      Math.hypot(dest.x - p.x, dest.z - p.z) > 80;

    if (isMap2DMode()) {
      cancelChainFlight();
      chainFocusM = p.meters;
      state.selectedChainageMeters = p.meters;
      if (offChannel) {
        cam.focusPose?.({
          toP: new THREE.Vector3(dest.x, 500, dest.z),
          toL: new THREE.Vector3(dest.x, SURFACE_Y, dest.z),
          dur: 0.65,
        });
      } else {
        cam.focusOnXZ?.(p.x, p.z, { ...chainageCameraOptions(p, dragging), dur: dragging ? 0 : 0.65, ease: "outCubic" });
      }
      return;
    }
    if (dragging) {
      cancelChainFlight();
      chainFocusM = p.meters;
      state.selectedChainageMeters = p.meters;
      cam.focusOnXZ?.(p.x, p.z, { ...chainageCameraOptions(p, true), dur: 0.12, ease: "outCubic" });
      return;
    }

    if (offChannel) {
      const pose = destinationTargetPose(p, dest);
      const eyeY = cam.camera?.position?.y ?? 0;
      const curM = journey.active?.currentChainage ?? chainFocusM ?? state.selectedChainageMeters ?? p.meters;
      if (eyeY > 200 || Math.abs(curM - p.meters) < 30) {
        cancelChainFlight();
        chainFocusM = p.meters;
        state.selectedChainageMeters = p.meters;
        cam.focusPose?.({ ...pose, dur: 1.35, ease: "inOutCubic", fov: CHAINAGE_FOV });
      } else {
        pendingDestinationPose = pose;
        startChainFlight(p.meters, { requestedM: snappedM, dragging: false });
      }
      return;
    }

    // Move smoothly and swiftly along the river corridor (never teleporting across land)
    startChainFlight(p.meters, { requestedM: snappedM, dragging: false });
  });

  let lastChainMoveTime = 0;
  canvas.addEventListener("pointermove", (e) => {
    const now = performance.now();
    // Throttle chainage tooltips to max 15fps (~65ms) to save main thread cycles
    if (now - lastChainMoveTime < 65) {
      if (!chainHoverRaf) {
    chainHoverRaf = requestAnimationFrame(() => {
      chainHoverRaf = 0;
          lastChainMoveTime = performance.now();
      if (state.cinematicActive || !state.showChainage) {
            hideChainageTip();
            return;
          }
          const hydroId = hydrologyLayer.userData?.getActiveId?.();
          if (
            state.riverMeasureActive ||
            state.bankErosionTipActive ||
            state.lithologyTipActive ||
            state.joiningStreamsTipActive ||
            state.landUseTipActive ||
            hydroId === "landuse_lulc" ||
            hydroId === "silt_classification" ||
            hydroId === "silt_volume_surface" ||
            hydroId === "vegetation_extent" ||
            hydroId === "vegetation_health" ||
            hydroId === "bank_erosion" ||
            hydroId === "geology" ||
            hydroId === "salinity" ||
            hydroId === "water_quality_ndci" ||
            hydroId === "water_quality_tss"
          ) {
            if (state.chainageTipActive) hideChainageTip();
            return;
          }
          // Richer map hover cards (river, land, features) already include the chainage.
          if (state.hover) {
        state.chainageTipActive = false;
        return;
      }
          const hit = resolveChainageUnderCursor(e, 70);
          if (hit) {
            showChainageTipAt(e.clientX + 14, e.clientY - 12, hit);
          } else {
            hideChainageTip();
          }
        });
      }
        return;
      }

    lastChainMoveTime = now;
    if (chainHoverRaf) {
      cancelAnimationFrame(chainHoverRaf);
      chainHoverRaf = 0;
    }
    
    if (state.cinematicActive || !state.showChainage) {
      hideChainageTip();
      return;
    }
    // Land-use / silt / geology / bank-erosion own the shared tooltip on hover.
    const hydroId = hydrologyLayer.userData?.getActiveId?.();
    if (
      state.riverMeasureActive ||
      state.bankErosionTipActive ||
      state.lithologyTipActive ||
      state.joiningStreamsTipActive ||
      state.landUseTipActive ||
      hydroId === "landuse_lulc" ||
      hydroId === "silt_classification" ||
      hydroId === "silt_volume_surface" ||
      hydroId === "vegetation_extent" ||
      hydroId === "vegetation_health" ||
      hydroId === "bank_erosion" ||
      hydroId === "geology" ||
      hydroId === "salinity" ||
      hydroId === "water_quality_ndci" ||
      hydroId === "water_quality_tss"
    ) {
      if (state.chainageTipActive) hideChainageTip();
      return;
    }
    // Richer map hover cards (river, land, features) already include the chainage.
    if (state.hover) {
      state.chainageTipActive = false;
      return;
    }
    const hit = resolveChainageUnderCursor(e, 70);
    if (hit) {
      showChainageTipAt(e.clientX + 14, e.clientY - 12, hit);
    } else {
      hideChainageTip();
    }
  });

  canvas.addEventListener("pointerleave", () => {
    hideChainageTip();
  });

  const cinematic = createCinematicController({
    camera: cam.camera,
    controls: cam.controls,
    dataset,
    getRiverMaterial: () => river.material,
    waterEffects: waterFx,
    flowParticles: particles,
    onComplete: () => cam.applyMode("overview"),
  });

  function resize() {
    // Always match the visible browser area (DevTools / device mode / split panes).
    // Prefer layout size of the canvas host; fall back to window / visualViewport.
    const host = canvas.parentElement || canvas;
    const vv = window.visualViewport;
    const w = Math.max(
      1,
      Math.round(
        host.clientWidth ||
          canvas.clientWidth ||
          vv?.width ||
          window.innerWidth ||
          1,
      ),
    );
    const h = Math.max(
      1,
      Math.round(
        host.clientHeight ||
          canvas.clientHeight ||
          vv?.height ||
          window.innerHeight ||
          1,
      ),
    );
    cam.resize?.(w, h);
    // updateStyle=true keeps CSS size in sync so the scene never sticks to a half pane.
    renderer.setSize(w, h, true);
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    kmlSkeleton.userData?.setResolution?.(w, h);
    mainStemLayer.userData?.setResolution?.(w, h);
    floodLinesLayer.userData?.setResolution?.(w, h);
    // Keep Overview framed to KML after aspect changes
    if (state.cameraMode === "overview" && !cinematic.isActive()) {
      cam.applyMode("overview");
    }
  }
  window.addEventListener("resize", resize);
  window.visualViewport?.addEventListener?.("resize", resize);
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => resize());
    ro.observe(canvas.parentElement || canvas);
  }
  resize();
  // Initial load: oblique 3D perspective. Mandovi opens at settlement scale so
  // houses and canopy are inspectable; the orthographic map remains available in VIEW → 2D.
  // Leave selectedChainageMeters/chainFocusM unset — overlay.js defaults the HUD to the
  // corridor midpoint, and the VIEW → 3D handler falls back to that same midpoint.
  cam.applyMode("overview");

  let lastExag = state.depthExaggeration;
  let lastVisual = state.visualMode;
  let lastFlood = state.floodRiseM ?? 0;
  /** Illustrative water stage as drawn: eases toward state.floodRiseM so the water visibly spreads. */
  let illustrativeRiseShown = 0;
  let lastWaterOn = state.showWater !== false;
  let lastRiverLook = "water";
  let lastApiFlood = false;
  applyRiverLook(river, "water");

  const labelThrottle = createThrottle(q.labelHz);
  const lodThrottle = createThrottle(q.lodHz);
  const chainThrottle = createThrottle(q.chainageHz);
  const coordThrottle = createThrottle(q.coordLabelHz);
  let appliedTier = q.tier;

  function syncQualityRuntime() {
    q = quality.get();
    if (q.tier === appliedTier) return;
    appliedTier = q.tier;
    applyPerfAttr(q.tier);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatioMax));
    renderer.shadowMap.enabled = q.shadows;
    renderer.shadowMap.type = q.softShadow
      ? THREE.PCFSoftShadowMap
      : THREE.BasicShadowMap;
    sun.castShadow = q.shadows && state.skyEnabled !== false;
    if (sun.shadow?.mapSize) {
      sun.shadow.mapSize.set(q.shadowMapSize, q.shadowMapSize);
    }
    labelThrottle.setHz(q.labelHz);
    lodThrottle.setHz(q.lodHz);
    chainThrottle.setHz(q.chainageHz);
    coordThrottle.setHz(q.coordLabelHz);
    // Water shader cost follows render tier — river geometry unchanged.
    if (q.waterQuality && state.waterQuality !== q.waterQuality) {
      state.waterQuality = q.waterQuality;
      syncWaterMaterial(river.material);
    }
  }

  function depthAtLocalXZ(x, z) {
    const stations = dataset.corridor?.stations || [];
    const depths = dataset.bathymetry?.depths;
    if (!stations.length || !depths?.length) return null;
    const cols = (dataset.bathymetry?.across || 40) + 1;
    const u = nearestStationU(stations, x, z);
    const row = Math.min(stations.length - 1, Math.max(0, Math.round(u * Math.max(0, stations.length - 1))));
    const centerIndex = row * cols + Math.floor((cols - 1) / 2);
    const d = depths[centerIndex];
    return Number.isFinite(d) ? d : null;
  }

  function refreshRiverStationMeasure(metersHint) {
    if (!state.riverMeasureDepthOn && !state.riverMeasureWidthOn) {
      riverWidthMeasure.hide();
      return;
    }
    const m = metersHint ?? state.selectedChainageMeters;
    const p = interpolateChainage(dataset.chainage, m);
    if (!p || p.x == null) {
      riverWidthMeasure.hide();
      return;
    }
    const depth = depthAtLocalXZ(p.x, p.z);
    riverWidthMeasure.showAt(
      { x: p.x, z: p.z, depth: depth ?? 0 },
      {
        showDepth: state.riverMeasureDepthOn,
        showWidth: state.riverMeasureWidthOn,
        persist: true,
      },
    );
  }

  function clearRiverStationMeasure() {
    state.riverMeasureDepthOn = false;
    state.riverMeasureWidthOn = false;
    riverWidthMeasure.hide();
    document.dispatchEvent(new CustomEvent("river-measure-ui-sync"));
  }

  document.addEventListener("river-measure-clear", clearRiverStationMeasure);
  document.addEventListener("chainage-select", (e) => {
    if (!state.riverMeasureDepthOn && !state.riverMeasureWidthOn) return;
    refreshRiverStationMeasure(e.detail?.meters);
  });

  window.__MM_SCENE__ = {
    scene,
    dataset,
    river,
    seaConnection,
    liveWaterSurface,
    getWaterVolume(stageRiseM) {
      const rise =
        stageRiseM != null
          ? Number(stageRiseM)
          : state.floodMode === "api"
            ? Number(state.floodRiseM) || 0
            : Math.max(Number(state.floodRiseM) || 0, hydrologySimulationRiseM || 0);
      return estimateWaterVolume(dataset, { stageRiseM: rise });
    },
    getHydrologySimulationRise: () => hydrologySimulationRiseM,
    getRenderedHydrologySimulationRise: () => renderedHydrologySimulationRiseM,
    setHydrologySimulationRise(riseM, settled = false) {
      if (!Number.isFinite(riseM) || (state.floodMode === "api" && apiFloodLayer.userData?.hasFlood)) return false;
      hydrologySimulationRiseM = riseM;
      hydrologySimulationActive = true;
      const visualRise = rainfallVisualRise(hydrologySimulationRiseM);
      state.liveStageRiseM = visualRise;
      liveWaterSurface?.refresh?.();
      hydrologySimulationNeedsFinalUpdate ||= !!settled;
      return true;
    },
    clearHydrologySimulation() {
      hydrologySimulationRiseM = 0;
      hydrologySimulationActive = false;
      floodLayer.resetFloodSpread?.();
      state.liveStageRiseM = 0;
      liveWaterSurface?.refresh?.();
      renderedHydrologySimulationRiseShown = 0;
      hydrologySimulationNeedsFinalUpdate = true;
    },
    cameraSystem: cam,
    seekCinematic: (t) => cinematic.seek(t),
    stopCinematic: () => cinematic.finish(),
    atmosphericSky,
    riverRain,
    rainfallSimParticles,
    bridgeLabelStates: () => bridgeLabels.items(),
    areaLabelStates: () => areaLabels.items(),
    riparianAreas: () => (riparianLayer?.userData.clusters || []).map((c) => ({
      areaM2: c.areaM2, x: c.anchor.x, z: c.anchor.z, waterOffset: c.waterOffset,
    })),
    applyLiveWeather(weather) {
      atmosphericSky.applyLiveWeather?.(weather);
      riverRain.applyLiveWeather?.(weather);
    },
    updateSiltWaterMode(active, points) {
      if (!river || !river.mesh) return;
      if (river.mesh.material) {
        setWaterSiltMode(river.mesh.material, active, points);
      }
      // The translucent water volume under the sheet would still tint (and hide) the silt heap —
      // cut it out over the selected polygon too, so the silt rises from the bed with no water on it.
      for (const fillMat of [waterFill?.material, river.bed?.material, liveWaterSurface?.bed?.material]) {
        if (!fillMat) continue;
        if (active && points && points.length >= 3) {
          let cx = 0, cz = 0;
          for (const q of points) { cx += q.x; cz += q.z; }
          cx /= points.length; cz /= points.length;
          const planes = [];
          for (let i = 0; i < points.length; i++) {
            const p1 = points[i], p2 = points[(i + 1) % points.length];
            const n = new THREE.Vector3(-(p2.z - p1.z), 0, p2.x - p1.x).normalize();
            if (n.dot(new THREE.Vector3(cx - p1.x, 0, cz - p1.z)) > 0) n.negate();
            planes.push(new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(p1.x, 0, p1.z)));
          }
          fillMat.clippingPlanes = planes;
          fillMat.clipIntersection = true;
          renderer.localClippingEnabled = true;
        } else {
          fillMat.clippingPlanes = null;
          fillMat.clipIntersection = false;
        }
        fillMat.needsUpdate = true;
      }
    },
    coordinateGrid,
    riverBanks,
    drainageLayer,
    nallaFlow,
    depthZonesLayer,
    floodLinesLayer,
    setFloodLinesVisible(on) {
      const active = !!on;
      state.showFloodLines = active;
      floodLinesLayer.userData?.setVisible?.(active);
      floodLinesLayer.visible = active;
      const el = document.querySelector("#flood-lines");
      if (el) el.checked = active;
      return {
        ok: true,
        active,
        loaded: !!floodLinesLayer.userData?.stats?.loaded,
        stats: floodLinesLayer.userData?.stats || null,
      };
    },
    get projectLandmarksLayer() {
      return projectLandmarksLayer;
    },
    get updatesOverlayLayers() {
      return updatesOverlayLayers;
    },
    get updatesReport() {
      return updatesReport;
    },
    floodLayer,
    apiFloodLayer,
    floodSimLayer,
    climateImpactLayer,
    hydrologyLayer,
    // Hydrology runtime systems
    hydrologyStore,
    telemetryService,
    hydraulicCalibrationService,
    historicalHydrologyService,
    verticalDatumPipeline,
    async setRiverDischarge(qM3s, source = "USER_SCENARIO", provenance = "LIVE") {
      return refreshHydrologyProfile({
        discharge_m3s: qM3s,
        source,
        provenance,
      });
    },
    async updateHydraulicProfile({ upstreamQ_m3s, downstreamWse_m_msl, dischargeSource, dischargeProvenance, timestamp } = {}) {
      return refreshHydrologyProfile({
        discharge_m3s: upstreamQ_m3s,
        source: dischargeSource,
        provenance: dischargeProvenance,
        timestamp,
      });
    },
    async setHistoricalEvent(eventId) {
      const ev = historicalHydrologyService.selectEvent(eventId);
      if (!ev) return null;
      return refreshHydrologyProfile({
        discharge_m3s: ev.discharge_m3s,
        source: ev.source,
        provenance: ev.provenance,
        timestamp: ev.timestamp,
      });
    },
    setBenchmarkVerification(verified, verificationData = {}) {
      verticalDatumPipeline.setVerification({ verified, ...verificationData });
      state.datumVerified = !!verified;
      return refreshHydrologyProfile();
    },
    calibrateManning(observationPairs) {
      const res = hydraulicCalibrationService.calibrateManning(observationPairs);
      if (res.status === "CALIBRATED") {
        state.manningCalibrated = true;
      }
      return res;
    },
    async showHydrologyLayer(id) {
      // Ships stay visible by default in submenus; left Ships toggle can hide them.
      const shipsOn = state.shipsVisibleInFocus !== false;
      shipsLayer.setThematicSuppressed(!shipsOn);
      casinoShipsLayer.setThematicSuppressed(!shipsOn);
      if (id === "vegetation_extent" || id === "vegetation_health") {
        await loadJalnetraVegetation();
      }
      bodCodLayer.userData?.setVisible?.(false);
      bodCodLayer.visible = false;
      aqiRiverLayer.userData?.setVisible?.(false);
      aqiRiverLayer.visible = false;
      climateImpactLayer.userData?.clear?.();
      climateImpactLayer.visible = false;
      const result = await hydrologyLayer.userData?.showLayer?.(id);
      if (result?.available && !result?.superseded) {
        hydrologyLayer.visible = true;
      }
      // Bank erosion drapes over water — keep the river sheet visible underneath.
      const showErosion =
        id === "bank_erosion" && result?.available && result?.ok !== false && !result?.superseded;
      const showLithology =
        id === "geology" && result?.available && result?.ok !== false && !result?.superseded;
      const showPollution =
        id === "pollution" && result?.available && result?.ok !== false && !result?.superseded;
      state.hydrologyHidesWater = false;
      state.hydrologyHidesFlood = !!showErosion;
      if (showErosion) state.showWater = true;
      state.bankErosionMode = !!showErosion;
      state.lithologyMode = !!showLithology;
      if (!showPollution) state.garbageSelectionActive = false;
      const ui = document.getElementById("ui-root");
      ui?.classList.toggle("bank-erosion-mode", !!showErosion);
      ui?.classList.toggle("lithology-mode", !!showLithology);
      if (!showErosion) state.bankErosionTipActive = false;
      if (!showLithology) {
        state.lithologyTipActive = false;
        lithologyPick.visible = false;
        lithologyPickInfo = null;
      }
      if (showErosion) {
        console.info("[bank_erosion] overlay on", result?.stats || null);
      }
      if (id === "pollution" && result?.available) {
        console.info("[pollution] pins on", result?.stats || null);
      }
      // Keep the user's current camera when opening thematic layers — do not zoom to full KML.
      return result;
    },
    hideHydrology() {
      shipsLayer.setThematicSuppressed(false);
      casinoShipsLayer.setThematicSuppressed(false);
      hydrologyLayer.userData?.hideAll?.();
      climateImpactLayer.userData?.clear?.();
      climateImpactLayer.visible = false;
      aqiRiverLayer.userData?.clear?.();
      aqiRiverLayer.userData?.setVisible?.(false);
      aqiRiverLayer.visible = false;
      state.hydrologyHidesWater = false;
      state.hydrologyHidesFlood = false;
      state.bankErosionMode = false;
      state.bankErosionTipActive = false;
      state.lithologyMode = false;
      state.lithologyTipActive = false;
      state.garbageSelectionActive = false;
      document.getElementById("ui-root")?.classList.remove("bank-erosion-mode", "lithology-mode");
      lithologyPick.visible = false;
      lithologyPickInfo = null;
    },
    isMap2D() {
      return isMap2DMode();
    },
    startGarbageFlight(toP, toL, opts = {}) {
      return cam.startGarbageFlight?.(toP, toL, opts);
    },
    startDrainageFlight(toP, toL, opts = {}) {
      return cam.startDrainageFlight?.(toP, toL, opts);
    },
    selectGarbage(id, opts = {}) {
      const hydro = hydrologyLayer.userData;
      const rec = hydro?.getPollutionLayer?.()?.userData?.select?.(id, opts);
      if (rec) state.garbageSelectionActive = true;
      return rec;
    },
    clearGarbageSelection() {
      state.garbageSelectionActive = false;
      hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.clearSelection?.();
    },
    isPollutionLoaded() {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.isLoaded?.() ?? false;
    },
    setGarbageDensityVisible(v) {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.setShowDensity?.(v);
    },
    showBodCod(data) {
      const shipsOn = state.shipsVisibleInFocus !== false;
      shipsLayer.setThematicSuppressed(!shipsOn);
      casinoShipsLayer.setThematicSuppressed(!shipsOn);
      hydrologyLayer.userData?.hideAll?.();
      climateImpactLayer.userData?.clear?.();
      climateImpactLayer.visible = false;
      aqiRiverLayer.userData?.setVisible?.(false);
      aqiRiverLayer.visible = false;
      bodCodLayer.userData?.setData?.(data);
      bodCodLayer.userData?.setVisible?.(true);
      bodCodLayer.visible = true;
      const n = data?.reaches?.length || 0;
      return { available: n > 0, ok: n > 0, message: n ? undefined : "No BOD/COD reaches" };
    },
    applyBodCodSnapshot(snaps) {
      bodCodLayer.userData?.applySnapshot?.(snaps);
    },
    hideBodCod() {
      shipsLayer.setThematicSuppressed(false);
      casinoShipsLayer.setThematicSuppressed(false);
      bodCodLayer.userData?.setVisible?.(false);
      bodCodLayer.visible = false;
    },
    showClimateImpact(payload, classes = {}) {
      hydrologyLayer.userData?.hideAll?.();
      bodCodLayer.userData?.setVisible?.(false);
      bodCodLayer.visible = false;
      aqiRiverLayer.userData?.setVisible?.(false);
      aqiRiverLayer.visible = false;
      state.hydrologyHidesWater = false;
      state.hydrologyHidesFlood = false;
      // Keep existing WRD lines when switching periods (do not clear them here)
      climateImpactLayer.userData?.setPeriodData?.(payload);
      climateImpactLayer.userData?.setClassVisible?.(classes);
      climateImpactLayer.userData?.setVisible?.(true);
      // Keep the user's current camera — do not jump to overview.
      const info = climateImpactLayer.userData?.getInfo?.() || null;
      const n =
        (info?.nFlood || 0) + (info?.nWater || 0) + (info?.showWrd ? info?.nWrd || 0 : 0);
      return {
        available: n > 0 || !!info?.wrdLoaded,
        ok: n > 0 || !!info?.wrdLoaded,
        info,
        message: n ? undefined : "No climate heatmap points for this period",
      };
    },
    setClimateImpactWrdLines(geo, visible = true) {
      climateImpactLayer.userData?.setWrdFloodLines?.(geo);
      climateImpactLayer.userData?.setClassVisible?.({ wrd: visible });
      climateImpactLayer.userData?.setVisible?.(true);
      return climateImpactLayer.userData?.getInfo?.() || null;
    },
    setClimateImpactClasses(classes) {
      climateImpactLayer.userData?.setClassVisible?.(classes);
      return climateImpactLayer.userData?.getInfo?.() || null;
    },
    hideClimateImpact() {
      climateImpactLayer.userData?.clear?.();
      climateImpactLayer.visible = false;
    },
    showAqiRiver(opts = {}) {
      const shipsOn = state.shipsVisibleInFocus !== false;
      shipsLayer.setThematicSuppressed(!shipsOn);
      casinoShipsLayer.setThematicSuppressed(!shipsOn);
      hydrologyLayer.userData?.hideAll?.();
      bodCodLayer.userData?.setVisible?.(false);
      bodCodLayer.visible = false;
      climateImpactLayer.userData?.clear?.();
      climateImpactLayer.visible = false;
      state.hydrologyHidesWater = false;
      state.hydrologyHidesFlood = false;
      const info = aqiRiverLayer.userData?.prepare?.(opts) || { n: 0 };
      aqiRiverLayer.userData?.setMetric?.(opts.metric || "aqi");
      aqiRiverLayer.userData?.setVisible?.(true);
      aqiRiverLayer.visible = true;
      return { available: info.n > 0, ok: info.n > 0, info };
    },
    setAqiRiverReading(meters, reading) {
      aqiRiverLayer.userData?.setReadingAt?.(meters, reading);
    },
    setAqiRiverMetric(metric) {
      aqiRiverLayer.userData?.setMetric?.(metric);
    },
    setAqiRiverFocus(meters) {
      aqiRiverLayer.userData?.setFocusMeters?.(meters);
    },
    getAqiRiverSamples() {
      return aqiRiverLayer.userData?.getSamplePoints?.() || [];
    },
    hideAqiRiver() {
      shipsLayer.setThematicSuppressed(false);
      casinoShipsLayer.setThematicSuppressed(false);
      aqiRiverLayer.userData?.clear?.();
      aqiRiverLayer.userData?.setVisible?.(false);
      aqiRiverLayer.visible = false;
    },
    focusBodCodReach(reachId, opts = {}) {
      const hit = bodCodLayer.userData?.focusReach?.(reachId, opts);
      // Camera is owned by chainage-select (eye-level river view). Do not aerial-jump here.
      return hit;
    },
    findBodCodReachAtMeters(meters) {
      return bodCodLayer.userData?.findReachIndexAtMeters?.(meters) ?? -1;
    },
    setGarbageLabelsVisible(v) {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.setLabelsEnabled?.(v);
    },
    setGarbageClassFilter(label) {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.setClassFilter?.(label);
    },
    getPollutionSides() {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.getSides?.() || [];
    },
    focusPollutionSide(sideId, opts = {}) {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.focusSide?.(sideId, opts);
    },
    /** Nearest garbage pin to the current camera / chainage — not first site. */
    focusNearestPollutionSite(opts = {}) {
      const layer = hydrologyLayer.userData?.getPollutionLayer?.();
      if (!layer?.userData?.focusNearestToLocal) return null;
      let x = Number(opts.x);
      let z = Number(opts.z);
      if (!Number.isFinite(x) || !Number.isFinite(z)) {
        const m =
          Number.isFinite(Number(opts.meters))
            ? Number(opts.meters)
            : Number.isFinite(Number(state.selectedChainageMeters))
              ? Number(state.selectedChainageMeters)
              : nearestChainageToCamera();
        const p = interpolateChainage(dataset.chainage || [], m);
        if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) {
          x = p.x;
          z = p.z;
        } else {
          const c = cam.camera?.position;
          x = c?.x;
          z = c?.z;
        }
      }
      if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
      return layer.userData.focusNearestToLocal({
        x,
        z,
        focusCamera: opts.focusCamera !== false,
      });
    },
    getViewChainageMeters() {
      return (
        (Number.isFinite(Number(state.selectedChainageMeters))
          ? Number(state.selectedChainageMeters)
          : null) ??
        (Number.isFinite(Number(chainFocusM)) ? Number(chainFocusM) : null) ??
        nearestChainageToCamera()
      );
    },
    clearPollutionSideFilter() {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.clearSideFilter?.();
    },
    getGarbageKeyPoints(opts) {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.getKeyPoints?.(opts) || [];
    },
    focusGarbageSite(id) {
      return hydrologyLayer.userData?.getPollutionLayer?.()?.userData?.select?.(id, {
        focusCamera: true,
      });
    },
    async setLulcYear(year) {
      return hydrologyLayer.userData?.setLulcYear?.(year);
    },
    getLulcYear() {
      return hydrologyLayer.userData?.getLulcYear?.() ?? null;
    },
    async setSiltClassificationPeriod(periodId) {
      return hydrologyLayer.userData?.setSiltClassificationPeriod?.(periodId);
    },
    getSiltClassificationPeriod() {
      return hydrologyLayer.userData?.getSiltClassificationPeriod?.() ?? null;
    },
    async setSiltVolumePeriod(periodId) {
      return hydrologyLayer.userData?.setSiltVolumePeriod?.(periodId);
    },
    getSiltVolumePeriod() {
      return hydrologyLayer.userData?.getSiltVolumePeriod?.() ?? null;
    },
    /**
     * Land Use thematic layers (mutually exclusive with other hydrology overlays).
     * landuse_lulc → Mithi LULC years (JalNetra /api/lulc · LatLonBox filter).
     * vegetation_extent / vegetation_health → draped Mithi AOI overlays.
     * silt_classification / silt_volume_surface → monthly silt rasters (2026).
     */
    async showLandUseLayer(id) {
      state.hydrologyHidesWater = false;
      state.hydrologyHidesFlood = false;
      state.bankErosionMode = false;
      state.lithologyMode = false;
      document.getElementById("ui-root")?.classList.remove("bank-erosion-mode", "lithology-mode");

      // Vegetation Type trees stay permanent; this only toggles the draped overlay / HUD.
      return this.showHydrologyLayer(id);
    },
    setLithologyPick(info) {
      if (!info || info.x == null || info.z == null) {
        lithologyPick.visible = false;
        lithologyPickInfo = null;
        state.lithologyTipActive = false;
        return;
      }
      lithologyPickInfo = info;
      lithologyPick.position.set(info.x, info.y ?? SURFACE_Y + 2.5, info.z);
      lithologyPick.visible = true;
      state.lithologyTipActive = true;
      // Immediate tip at click; pinLithologyPickTip keeps it geo-locked while camera moves
      if (info.clientX != null && info.clientY != null) {
        tooltip.show(info.clientX, info.clientY, {
          lithologyClick: true,
          label: info.label,
          pct: info.pct,
          color: info.color,
          lon: info.lon,
          lat: info.lat,
        });
      }
    },
    clearLithologyPick() {
      lithologyPick.visible = false;
      lithologyPickInfo = null;
      state.lithologyTipActive = false;
      tooltip.hide();
    },
    getHydrologyActiveId() {
      return hydrologyLayer.userData?.getActiveId?.() ?? null;
    },
    validateHydrologyExtent() {
      return hydrologyLayer.userData?.validateExtent?.() ?? null;
    },
    cam,
    /** Travel the whole corridor 0+000 → end along the real chainage profile. */
    exploreRiver,
    riverJourney: journey,
    /** Exit 2D if needed and fly to chainage eye-level view (used by VIEW → 3D). */
    /**
     * Pre-render the 3D view (behind the loader) so the first 2D→3D flight does not stall on
     * shader compiles and first-time GPU uploads of the near-river buildings, trees and bridges.
     */
    warmUp3DView(meters, pose = {}) {
      const p = interpolateChainage(dataset.chainage || [], meters);
      if (!p || p.x == null) return;
      const eye = new THREE.Vector3();
      const look = new THREE.Vector3();
      chainageGisAerialPose(dataset.corridor.stations, {
        x: p.x,
        z: p.z,
        ...chainageCameraOptions(p, false),
        ...pose,
        outP: eye,
        outL: look,
      });
      const size = renderer.getSize(new THREE.Vector2());
      const warmCam = new THREE.PerspectiveCamera(52, size.x / Math.max(1, size.y), 1.2, 120000);
      const prevBg = scene.background;
      restoreAtmosphereClarity();
      // Landing pose, then a mid-descent pose (wide view of the corridor).
      for (const lift of [0, 1500]) {
        warmCam.position.set(eye.x, eye.y + lift, eye.z);
        warmCam.lookAt(look);
        warmCam.updateMatrixWorld();
        renderer.compile(scene, warmCam);
        renderer.render(scene, warmCam);
      }
      scene.background = prevBg;
      // The next frame re-applies the 2D map look for the still-orthographic camera.
    },
    goToChainageView(meters, opts = {}) {
      if (cinematic.isActive()) return;
      const wasMap2d =
        state.cameraMode === "aerial" ||
        state.cameraMode === "top" ||
        state.cameraMode === "2d";
      // Preserve map up so the fly starts from the current top-down pose.
      cam.ensurePerspective?.(wasMap2d ? { preserveUp: true } : undefined);
      const chain = dataset.chainage || [];
      if (!chain.length) return;
      const first = chain[0].meters;
      const last = chain[chain.length - 1].meters;
      let m = Number(meters);
      if (!Number.isFinite(m)) m = 8000;
      m = Math.min(last, Math.max(first, m));
      const p = interpolateChainage(chain, m);
      if (!p || p.x == null) return;
      state.showChainage = true;
      state.showChainageLabels = false;

      if (!wasMap2d) {
        startChainFlight(p.meters, {
          dur: opts.instant ? 0 : opts.dur,
          pose: opts.pose,
          ease: opts.ease,
        });
        document.dispatchEvent(
          new CustomEvent("chainage-select", {
            detail: { meters: p.meters, notes: false, focus: false },
          }),
        );
        return;
      }

      cancelChainFlight();
      chainFocusM = p.meters;
      state.selectedChainageMeters = p.meters;

      cam.focusOnXZ?.(p.x, p.z, {
        ...chainageCameraOptions(p, false),
        ...(opts.pose || {}),
        dur: opts.instant ? 0 : Number.isFinite(opts.dur) ? opts.dur : wasMap2d ? 2.0 : 1.4,
        ease: opts.ease || "inOutCubic",
      });

      document.dispatchEvent(
        new CustomEvent("chainage-select", {
          detail: { meters: p.meters, notes: false, focus: false },
        }),
      );
    },
    /**
     * River click measure: pull camera back for readable width/depth labels,
     * but keep the view locked on the active (or nearest) chainage station.
     */
    frameRiverMeasure(_x, _z, metersHint) {
      if (cinematic.isActive()) return;
      cam.ensurePerspective?.();
      const chain = dataset.chainage || [];
      if (!chain.length) return;
      let m = state.selectedChainageMeters;
      if (m == null && Number.isFinite(metersHint)) m = metersHint;
      if (m == null) {
        const near = nearestChainage(_x, _z, chain);
        m = near?.meters;
      }
      if (m == null) return;
      const p = interpolateChainage(chain, m);
      if (!p || p.x == null) return;
      state.selectedChainageMeters = p.meters;
      cancelChainFlight();
      chainFocusM = p.meters;
      cam.focusOnXZ?.(p.x, p.z, {
        cameraHeight: 26,
        cameraDistance: 92,
        lookAheadDistance: 150,
        lookY: SURFACE_Y + 14,
        lateralOffset: 0,
        fov: 58,
        dur: 1.1,
        ease: "inOutQuint",
      });
    },
    toggleRiverMeasureKind(kind) {
      if (kind === "depth") state.riverMeasureDepthOn = !state.riverMeasureDepthOn;
      else if (kind === "width") state.riverMeasureWidthOn = !state.riverMeasureWidthOn;
      if (!state.riverMeasureDepthOn && !state.riverMeasureWidthOn) {
        riverWidthMeasure.hide();
      } else {
        refreshRiverStationMeasure();
        const p = interpolateChainage(dataset.chainage, state.selectedChainageMeters);
        if (p?.x != null) window.__MM_SCENE__?.frameRiverMeasure?.(p.x, p.z, p.meters);
      }
      document.dispatchEvent(new CustomEvent("river-measure-ui-sync"));
      return {
        depthOn: state.riverMeasureDepthOn,
        widthOn: state.riverMeasureWidthOn,
      };
    },
    clearRiverStationMeasure,
    refreshRiverStationMeasure,
    setDistanceMeasureActive(on) {
      // Leaving depth/width 3D overlays so they don't compete with free pick.
      if (on && siltAreaTool.isActive()) siltAreaTool.setActive(false);
      if (on) {
        state.riverMeasureDepthOn = false;
        state.riverMeasureWidthOn = false;
        riverWidthMeasure.hide();
        document.dispatchEvent(new CustomEvent("river-measure-ui-sync"));
      }
      distanceMeasure.setActive(!!on);
      return distanceMeasure.getSnapshot();
    },
    clearDistanceMeasure() {
      distanceMeasure.clearPoints();
      return distanceMeasure.getSnapshot();
    },
    addDistanceMeasurePoint(x, z, y) {
      return distanceMeasure.addPoint(x, z, y);
    },
    getDistanceMeasureSnapshot() {
      return distanceMeasure.getSnapshot();
    },
    getCamera: () => cam.camera,
    getPollutionHotspotLayer() {
      return pollutionHotspotLayer.userData;
    },
    setSiltAnalysisActive(on) {
      if (on && distanceMeasure.isActive()) {
        distanceMeasure.setActive(false);
        document.dispatchEvent(new CustomEvent("profile-analysis-exit"));
      }
      siltAreaTool.setActive(!!on);
      return siltAreaTool.getSnapshot();
    },
    setSiltAnalysisSuspended(on) {
      siltAreaTool.setSuspended(!!on);
      return siltAreaTool.getSnapshot();
    },
    resetSiltAnalysis() {
      siltAreaTool.reset();
      return siltAreaTool.getSnapshot();
    },
    editSiltAnalysis() {
      if (siltAreaTool.editSiltAnalysis) siltAreaTool.editSiltAnalysis();
      return siltAreaTool.getSnapshot();
    },
    setSiltCutaway(on) {
      if (siltAreaTool.setCutaway) siltAreaTool.setCutaway(on);
    },
    frameSiltSurfaceView() {
      siltAreaTool.frameSurfaceCamera?.();
    },
    frameSiltUnderwaterView() {
      siltAreaTool.diveUnderwaterCamera?.();
    },
    addSiltAnalysisPoint(x, z) {
      return siltAreaTool.addPoint(x, z);
    },
    setSiltAnalysisPeriod(periodId) {
      return siltAreaTool.setPeriod(periodId);
    },
    selectSiltHotspot(id) {
      return siltAreaTool.selectHotspot(id);
    },
    setSiltHoverMarker(wx, wz) { if (siltAreaTool.setHoverMarker) siltAreaTool.setHoverMarker(wx, wz); }, removeSiltHoverMarker() { if (siltAreaTool.removeHoverMarker) siltAreaTool.removeHoverMarker(); }, getSiltAnalysisSnapshot() {
      return siltAreaTool.getSnapshot();
    },
    setDistanceMeasureProfileCursor(sample) {
      distanceMeasure.setProfileCursor?.(sample);
    },
    setRawSurveyPointsVisible(_visible) {
      state.showRawSurveyPoints = false;
      rawSurveyPoints.visible = false;
      rawSurveyPoints.userData?.setSelected?.(null);
    },
    /** Toggle River water surface; when off, show excavated ground deep view. */
    setRiverVisible(on) {
      state.showWater = !!on;
      const waterOn = !!on;
      const kmlOnly = !!(
        dataset.isMandovi &&
        VISUAL_LOCK.river?.kmlOnlyLiveWater &&
        liveWaterSurface?.surface
      );
      // Mithi: only show the live water KML surface when available (never duplicate with corridor ribbon).
      river.mesh.visible = waterOn && !kmlOnly;
      if (river.material) river.material.visible = waterOn;
      liveWaterSurface?.setVisible?.(waterOn);
      if (waterFill) waterFill.visible = waterOn;
      applyRiverLook(river, waterOn ? "water" : "depth");
      lastWaterOn = waterOn;
      lastRiverLook = waterOn ? "water" : "depth";
    },
    setBathymetryVisible(on) {
      state.showBathymetry = !!on;
      applyRiverLook(river, on ? "depth" : "water");
      lastRiverLook = on ? "depth" : "water";
    },
    setWaterSurfaceVisible(on) {
      state.showWater = !!on;
      const kmlOnly = !!(
        dataset.isMandovi &&
        VISUAL_LOCK.river?.kmlOnlyLiveWater &&
        liveWaterSurface?.surface
      );
      river.mesh.visible = !!on && !kmlOnly;
      if (river.material) river.material.visible = !!on;
      liveWaterSurface?.setVisible?.(!!on);
    },
    setRiverbedVisible(on) {
      state.showRiverbed = !!on;
      if (river.bed) river.bed.visible = !!on;
      if (river.walls) river.walls.visible = !!on;
    },
    setSurveyStationsVisible(on) {
      state.showSurveyStations = !!on;
      if (bathymetrySurveyLayer) bathymetrySurveyLayer.visible = !!on;
    },
    setProjectLandmarksVisible(on) {
      state.showProjectLandmarks = !!on;
      projectLandmarksLayer?.userData?.setVisible?.(!!on);
      if (projectLandmarksLayer) projectLandmarksLayer.visible = !!on;
    },
    setLiveWaterExtentVisible(on) {
      state.showLiveWaterExtent = !!on;
      updatesOverlayLayers?.userData?.setLiveWaterVisible?.(!!on);
      liveWaterSurface?.setVisible?.(!!on && state.showWater !== false);
    },
    setRelativeWaterDepthVisible(on) {
      updatesOverlayLayers?.userData?.setRelativeDepthVisible?.(!!on);
    },
    focusProjectLandmark(idOrName) {
      return projectLandmarksLayer?.userData?.focusOn?.(idOrName, cam) || false;
    },
    getUpdatesReport: () => updatesReport,
    getProjectLandmarks: () => projectLandmarksLayer?.userData?.records || [],
    updatesReady,
    /** Drape georeferenced satellite imagery on the 3D terrain (off = natural terrain materials). */
    setTerrainSatellite(on) {
      state.terrainSatellite = !!on;
      setTerrainSatellite(!!on);
    },
    setOsmRoadsVisible(on) {
      state.showOsmRoads = !!on;
      if (urbanResult?.userData?.roads) urbanResult.userData.roads.visible = !!on;
    },
    setAerodromeVisible(on) {
      state.showAerodrome = !!on;
      if (urbanResult?.userData?.aeroway) urbanResult.userData.aeroway.visible = !!on;
      urbanResult?.userData?.aircraftOps?.setVisible?.(!!on);
    },
    setOsmBuildingsVisible(on) {
      state.showOsmBuildings = !!on;
      if (urbanResult?.userData?.buildings) urbanResult.userData.buildings.visible = !!on;
    },
    setBridgesVisible(on) {
      state.showBridges = !!on;
      if (bridges) bridges.visible = !!on;
    },
    setVegetationVisible(on) {
      state.showVegetation = !!on;
      state.showOsmTrees = !!on;
      if (treesResult) treesResult.visible = !!on;
      if (treesGroup) treesGroup.visible = !!on;
      if (riparianLayer) riparianLayer.visible = !!on;
      if (vegApiResult) vegApiResult.visible = !!on;
      if (vegApiGroup) vegApiGroup.visible = !!on;
      // Health vegetation stays always-on for Mithi (category trees from KML).
      if (vegTypeGrowGroup) {
        vegTypeGrowGroup.visible = dataset.isMandovi ? true : !!on;
      }
    },
    setWaterAnimationEnabled(on) {
      const active = !!on;
      state.waterAnimEnabled = active;
      state.animateWater = active;
      // Simulated light-blue water + surface motion (live sheet + corridor + volume fill).
      if (river?.material) syncWaterMaterial(river.material);
      if (liveWaterSurface?.material) syncWaterMaterial(liveWaterSurface.material);
      waterFill?.userData?.setSimulatedVisible?.(active);
      const el = document.querySelector("#water-anim-toggle");
      if (el) el.checked = active;
      return { ok: true, active };
    },
    setDepthExaggeration(val) {
      const v = Math.max(1, Math.min(10, Number(val) || 1));
      state.depthExaggeration = v;
      applyExaggeration(river, dataset, v, state.floodRiseM || 0, null);
    },
    getDrainageStats: () => drainageLayer.userData?.stats || null,
    getNallaFlowStats: () => nallaFlow.userData?.stats || null,
    getDepthZonesStats: () => depthZonesLayer.userData?.stats || null,
    /** Enter MODE A — hide illustrative bathtub, keep prior stage for restore. */
    enterApiFloodMode() {
      if (state.floodMode !== "api") {
        state.savedFloodRiseM = state.floodRiseM ?? 0;
      }
      state.floodMode = "api";
      state.showFloodSimulation = true;
      floodLayer.setFloodRise?.(0);
      floodLayer.visible = false;
      lastFlood = 0;
    },
    /** Leave MODE A — restore illustrative Water Stage Explorer. */
    exitApiFloodMode() {
      apiFloodLayer.clear();
      state.floodMode = "illustrative";
      state.floodSimInfo = null;
      state.floodSimStatus = "idle";
      state.floodSimMessage = "";
      const restore = state.savedFloodRiseM;
      state.savedFloodRiseM = null;
      if (restore != null) {
        state.floodRiseM = restore;
        lastFlood = -1; // force bathtub re-apply next frame
        const floodEl = document.querySelector("#flood");
        const floodLabel = document.querySelector("#flood-label");
        if (floodEl) floodEl.value = String(Math.round(restore * 100));
        if (floodLabel) floodLabel.textContent = `+${restore.toFixed(1)} m`;
      }
    },
    applyFloodSimulation(result) {
      window.__MM_SCENE__.enterApiFloodMode();
      try {
      apiFloodLayer.loadFloodResult(result);
      } catch (err) {
        console.error("[apiFlood] apply failed", err);
        state.floodSimStatus = "error";
        state.floodSimMessage = err?.message || "Flood visualization failed.";
        throw err;
      }
      apiFloodLayer.setVisible(state.showFloodSimulation !== false && state.apiFlood?.showLayer !== false);
      state.floodSimInfo = apiFloodLayer.userData?.info || result?.info || null;
      state.floodSimStatus = "ready";
      apiFloodLayer.userData.onSceneChange = (idx, scene) => {
        state.apiFlood.currentScene = idx;
        state.apiFlood.currentDate = scene?.date || null;
        state.floodSimInfo = apiFloodLayer.userData?.getInfo?.() || state.floodSimInfo;
        document.dispatchEvent(
          new CustomEvent("mm-flood-scene", { detail: { index: idx, scene } }),
        );
      };
    },
    playFloodSimulation() {
      if (!apiFloodLayer.userData?.hasFlood && !apiFloodLayer.hasFlood && !apiFloodLayer.children.length) return;
      apiFloodLayer.setVisible(state.showFloodSimulation !== false);
      apiFloodLayer.replay();
    },
    playFloodTimeline() {
      if (!apiFloodLayer.userData?.hasFlood && !apiFloodLayer.hasFlood && !apiFloodLayer.children.length) return;
      apiFloodLayer.setVisible(state.showFloodSimulation !== false);
      apiFloodLayer.playTimeline?.();
    },
    pauseFloodSimulation() {
      apiFloodLayer.pause?.();
    },
    /** Continue the loaded simulation from its current progress (restarts only if finished). */
    resumeFloodSimulation() {
      if (!apiFloodLayer.userData?.hasFlood && !apiFloodLayer.hasFlood && !apiFloodLayer.children.length) return;
      apiFloodLayer.setVisible(state.showFloodSimulation !== false);
      apiFloodLayer.play();
    },
    /** Stop playback and put the simulation clock back at the river (0). */
    resetFloodSimulation() {
      window.__MM_SCENE__.setFloodProgress(0);
    },
    /** Scrub the simulation clock (0 = river, 1 = full API extent). Pauses playback. */
    setFloodProgress(p) {
      if (!apiFloodLayer.userData?.hasFlood && !apiFloodLayer.hasFlood && !apiFloodLayer.children.length) return;
      apiFloodLayer.pause?.();
      apiFloodLayer.setProgress?.(p);
      window.dispatchEvent(
        new CustomEvent("flood-sim-progress", {
          detail: {
            progress: apiFloodLayer.userData.getProgress?.() ?? p,
            info: apiFloodLayer.userData.getInfo?.(),
          },
        }),
      );
    },
    setFloodScene(index, opts = {}) {
      const animate = opts.animate === true;
      apiFloodLayer.setSceneIndex?.(index, { animate });
      if (!animate) apiFloodLayer.setProgress?.(1);
    },
    replayFloodSimulation() {
      if (!apiFloodLayer.userData?.hasFlood) return;
      apiFloodLayer.setVisible(state.showFloodSimulation !== false);
      apiFloodLayer.replay();
    },
    clearFloodSimulation() {
      window.__MM_SCENE__.exitApiFloodMode();
    },
    focusFloodSimulation() {
      if (cinematic.isActive()) cinematic.stop();
      state.cinematicActive = false;
      const b = apiFloodLayer.userData?.getBounds?.();
      if (!b || !Number.isFinite(b.cx) || !Number.isFinite(b.cz)) return;
      // 2D map: frame the real flood bounding box inside the corridor (no pan to the mass centroid).
      if (cam.focusMap2DBounds?.(b, { dur: 0.9 })) return;
      const span = Math.hypot(b.spanX || 200, b.spanZ || 200);
      const floodHeight = THREE.MathUtils.clamp(span * 0.45, 60, 240);
      const floodBack = THREE.MathUtils.clamp(span * 0.65, 100, 320);
      cam.focusOnXZ?.(b.cx, b.cz, {
        cameraHeight: floodHeight,
        cameraDistance: floodBack,
        lookAheadDistance: 60,
        dur: 1.6,
      });
    },
    /**
     * Fly straight to CSIA / BOM twin (not river chainage framing).
     * Uses free orbit pose so Airport button lands on the airfield immediately.
     */
    focusAirport(mode = "overview") {
      if (cinematic.isActive()) cinematic.stop();
      state.cinematicActive = false;
      state.playing = false;
      state.showAerodrome = true;
      // Don't let Joining Streams / 2D steal this fly-to.
      state.joiningStreamsNavigation = false;
      cam.ensurePerspective?.({ preserveUp: false });
      if (urbanResult?.userData?.aeroway) urbanResult.userData.aeroway.visible = true;
      urbanResult?.userData?.aircraftOps?.setVisible?.(true);

      const midLl =
        mode === "terminal"
          ? { lon: 72.8742, lat: 19.0968 }
          : mode === "runway"
            ? { lon: BOM_ORIGIN.lon, lat: BOM_ORIGIN.lat }
            : mode === "apron"
              ? { lon: 72.8705, lat: 19.0945 }
              : { lon: BOM_ORIGIN.lon, lat: BOM_ORIGIN.lat };
      const mid = lonLatToLocal(midLl.lon, midLl.lat, 0);
      if (!Number.isFinite(mid?.x) || !Number.isFinite(mid?.z)) return;

      const stations = dataset.corridor?.stations || [];
      const groundY = Number.isFinite(terrainHeightAt(mid.x, mid.z, stations))
        ? terrainHeightAt(mid.x, mid.z, stations)
        : SURFACE_Y;
      const lookY = groundY + 12;

      // Twin frame: +X west, +Z north. SW elevated oblique reads both runways + T2.
      const frames = {
        overview: {
          toL: { x: mid.x, y: lookY, z: mid.z },
          toP: { x: mid.x + 720, y: groundY + 520, z: mid.z - 980 },
          dur: 1.35,
          fov: 44,
        },
        runway: {
          toL: { x: mid.x, y: lookY, z: mid.z },
          toP: { x: mid.x + 180, y: groundY + 140, z: mid.z - 420 },
          dur: 1.2,
          fov: 48,
        },
        terminal: {
          toL: { x: mid.x, y: lookY + 8, z: mid.z },
          toP: { x: mid.x + 220, y: groundY + 160, z: mid.z - 280 },
          dur: 1.2,
          fov: 46,
        },
        apron: {
          toL: { x: mid.x, y: lookY, z: mid.z },
          toP: { x: mid.x + 260, y: groundY + 180, z: mid.z - 360 },
          dur: 1.2,
          fov: 46,
        },
      };
      const frame = frames[mode] || frames.overview;
      // Prefer free pose (no chainage re-aim). Fallback to focusOnXZ if needed.
      if (typeof cam.focusPose === "function") {
        cam.focusPose(frame);
      } else {
        cam.focusOnXZ?.(mid.x, mid.z, {
          cameraHeight: frame.toP.y - groundY,
          cameraDistance: Math.hypot(frame.toP.x - mid.x, frame.toP.z - mid.z),
          lookAheadDistance: 40,
          dur: frame.dur,
        });
      }
      state.cameraMode = "orbit";
      state.airportViewActive = true;
    },
    applyWaterPreset,
    getWaterDebugInfo: () => getWaterDebugInfo(river.material, dataset),
    /** @deprecated Drainage flow is driven by showDrainage (Nullahs checkbox) only */
    setDrainageFlow(on) {
      state.showDrainage = !!on;
      state.showNallaFlow = !!on;
      drainageLayer.visible = !!on;
      const dEl = document.querySelector("#drainage");
      if (dEl) dEl.checked = !!on;
      if (on) nallaFlow.userData?.playReveal?.();
      else nallaFlow.userData?.setActive?.(false);
      document.getElementById("drainage-btn")?.setAttribute("aria-pressed", on ? "true" : "false");
      document.getElementById("drainage-btn")?.classList.toggle("active", !!on);
    },
    toggleDrainageFlow() {
      window.__MM_SCENE__.setDrainageFlow(!state.showDrainage);
    },
    /** Paint live discharge beads (yellow→red) on Upstream curves. */
    setJoiningDischargeProfile(streamNum, pack) {
      nallaFlow.userData?.effects?.userData?.setDischargeProfile?.(streamNum, pack);
    },
    setJoiningDischargeProfiles(map) {
      nallaFlow.userData?.effects?.userData?.setDischargeProfiles?.(map);
    },
    /** Geology → Joining Streams: drainage pipes + arrows + mist + click info */
    setJoiningStreams(on) {
      const active = !!on;
      state.joiningStreamsMode = active;
      if (active) {
        state.garbageSelectionActive = false;
        window.__MM_SCENE__?.clearGarbageSelection?.();
      }
      if (!active) {
        joiningCtrl.deactivate();
        nallaFlow.userData?.effects?.userData?.setConfluenceFoamPinned?.(false);
        document.getElementById("js-focus-foam")?.classList.remove("is-on");
      }
      if (cam?.controls) cam.controls.enabled = true;
      nallaFlow.userData?.setJoiningStreamsMode?.(active);
      nallaFlow.userData?.setProbeVisible?.(active);
      // Joining Streams: hide buildings / vegetation so drains stay clear.
      // Outside that mode (incl. reload), keep them on.
      state.showOsmBuildings = !active;
      state.showUrban = !active || state.showOsmRoads !== false;
      state.showVegetation = !active;
      state.showOsmTrees = !active;
      if (urbanResult?.userData?.buildings) urbanResult.userData.buildings.visible = !active;
      if (treesResult) treesResult.visible = !active;
      if (treesGroup) treesGroup.visible = !active;
      if (riparianLayer) riparianLayer.visible = !active;
      if (vegApiResult) vegApiResult.visible = !active;
      if (vegApiGroup) vegApiGroup.visible = !active;
      if (vegTypeGrowGroup) vegTypeGrowGroup.visible = !active;
      // Hide static duplicate bank tubes while Joining Streams is active
      const banks = drainageLayer.userData?.staticBanks;
      if (banks) banks.visible = !active;
      window.__MM_SCENE__.setDrainageFlow(active);
      document.getElementById("ui-root")?.classList.toggle("joining-streams-mode", active);
      if (active) {
        if (typeof joiningCtrl.setEnabled === "function") joiningCtrl.setEnabled(true);
        else joiningCtrl.activate();
        window.RiverEyeJoiningStreams?.setVisible?.(true);
        // Selected stream first — avoids freezing the tab on 10× profile parse.
        window.RiverEyeJoiningStreams?.refreshDischarge?.(undefined);
        window.RiverEyeJoiningStreams?.refreshLiveBodCod?.();
      } else if (banks) {
        banks.visible = true;
      }
      return { ok: true, active, count: joiningCtrl.getRecords().length };
    },
    stepJoiningStream(delta) {
      if (!state.joiningStreamsMode) return null;
      if (!joiningCtrl.isActive()) {
        if (typeof joiningCtrl.setEnabled === "function") joiningCtrl.setEnabled(true);
        else joiningCtrl.activate();
      }
      const d = Number(delta);
      if (!Number.isFinite(d) || d === 0) {
        return joiningCtrl.getSelectedDrainage?.() ?? joiningCtrl.getSelected();
      }
      // River-ordered drainage navigation (NOT main-river chainage)
      return d > 0
        ? joiningCtrl.nextDrainage?.() ?? joiningCtrl.goToNextDrainage?.() ?? joiningCtrl.step(d)
        : joiningCtrl.previousDrainage?.() ?? joiningCtrl.goToPreviousDrainage?.() ?? joiningCtrl.step(d);
    },
    /** Re-pick nearest drainage to current camera / chainage and fly to it. */
    focusNearestJoiningStream() {
      if (!state.joiningStreamsMode) return null;
      return joiningCtrl.selectNearestToView({ source: "refocus" });
    },
    overviewJoiningStreams() {
      if (!state.joiningStreamsMode) return null;
      return joiningCtrl.overviewAllJoiningStreams?.() ?? null;
    },
    focusJoiningStreamFoam() {
      if (!state.joiningStreamsMode) return null;
      const fx = nallaFlow.userData?.effects?.userData;
      const pinned = !!fx?.toggleConfluenceFoamPinned?.();
      const rec = joiningCtrl.getSelected?.() || joiningCtrl.getRecords?.()[0] || null;
      if (!rec) {
        document.getElementById("js-focus-foam")?.classList.toggle("is-on", pinned);
        return { ok: true, pinned };
      }
      if (joiningCtrl.getSelected?.() !== rec) {
        joiningCtrl.select(rec, { syncChainage: true, focusCamera: false, source: "foam-focus" });
      }
      if (pinned) nallaFlow.userData?.focusConfluence?.(rec);
      document.getElementById("js-focus-foam")?.classList.toggle("is-on", pinned);
      return { ok: true, pinned, record: rec };
    },
    getJoiningStreamCount() {
      return joiningCtrl.getRecords().length;
    },
    getJoiningStreamSelected() {
      return joiningCtrl.getSelected();
    },
    getSelectedJoiningStream() {
      return joiningCtrl.getSelected();
    },
    selectJoiningStreamByName(name) {
      const want = String(name || "").trim().toLowerCase();
      if (!want) return null;
      if (!state.joiningStreamsMode) {
        window.__MM_SCENE__?.setJoiningStreams?.(true);
      }
      const hit = joiningCtrl.getRecords().find((r) => {
        const names = [r?.meta?.name, r?.meta?.nameEn, r?.displayName, r?.name];
        return names.some((n) => String(n || "").trim().toLowerCase() === want);
      });
      if (!hit) return null;
      return window.__MM_SCENE__.selectJoiningStream(hit);
    },
    hoverJoiningStream(recOrNull, sample = null) {
      nallaFlow.userData?.setHovered?.(recOrNull || null, sample || null);
    },
    /** Geology → Main Stem: Mula–Mutha centerline from main stream.kml */
    setMainStem(on) {
      const active = !!on;
      state.mainStemMode = active;
      mainStemLayer.userData?.setVisible?.(active);
      document.getElementById("ui-root")?.classList.toggle("main-stem-mode", active);
      return {
        ok: true,
        active,
        available: (mainStemLayer.userData?.stats?.paths || 0) > 0,
        stats: mainStemLayer.userData?.stats || null,
      };
    },
    /** Geology → Bathymetry: mula_mutha_depth_blueshade_smoothed.kmz raster */
    setBathymetry(on) {
      const active = !!on;
      state.bathymetryMode = active;
      state.showDepthZones = active;
      if (active) {
        state.glassyRevealActive = true;
        state.glassyVizMode = "data";
        state.glassyWaterOpacity = Math.max(state.glassyWaterOpacity ?? 0.72, 0.85);
        depthZonesLayer.userData?.playReveal?.();
      } else {
        state.glassyRevealActive = false;
        if (state.glassyVizMode === "data") state.glassyVizMode = "cinematic";
        depthZonesLayer.userData?.setSelected?.(null);
        state.selectedDepthZoneId = null;
      }
      depthZonesLayer.userData?.setVisible?.(active);
      depthZonesLayer.visible = active;
      const el = document.querySelector("#depth-zones");
      if (el && el.checked !== active) {
        el.checked = active;
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      const toolkit = document.querySelector("#glassy-toolkit");
      if (toolkit) toolkit.hidden = !active;
      document.getElementById("ui-root")?.classList.toggle("bathymetry-mode", active);
      const stats = depthZonesLayer.userData?.stats || null;
      return {
        ok: true,
        active,
        available: (stats?.built || stats?.polygons || 0) > 0,
        stats,
      };
    },
    selectJoiningStream(rec, opts = {}) {
      if (!rec) {
        joiningCtrl.select(null);
        return;
      }
      // Default: select without stealing orbit/zoom. Pass focusCamera:true for dock framing.
      const focusCamera = opts.focusCamera === true;
      if (focusCamera && typeof joiningCtrl.focusRecord === "function") {
        return joiningCtrl.focusRecord(rec, { source: opts.source || "click", mode: opts.cameraMode || "drainage-focus" });
      }
      return joiningCtrl.select(rec, {
        syncChainage: opts.syncChainage !== false,
        focusCamera: false,
        source: opts.source || "click",
      });
    },
    selectJoiningStreamNumber(number) {
      const n = Math.round(Number(number));
      const rec = joiningCtrl.getRecords().find((r) => {
        const name = [r?.meta?.name, r?.meta?.nameEn, r?.name, r?.displayName, r?.meta?.description].filter(Boolean).join(" ");
        return Number(/upstream\s*0*(\d+)/i.exec(name)?.[1]) === n;
      });
      // Dock number jump may frame; canvas clicks stay free
      if (rec) return window.__MM_SCENE__?.selectJoiningStream?.(rec, { focusCamera: true, source: "dock-number" });
      return null;
    },
    /**
     * Highlight Main (0) or Branch j for Upstream N on the twin.
     * Used when Charts / dock picks a section so the minimized dock still shows which branch it is.
     */
    selectJoiningStreamSection(upstreamNumber, sectionJ = 0, opts = {}) {
      const n = Math.round(Number(upstreamNumber));
      if (!Number.isFinite(n) || n < 1) return null;
      window.__MM_SCENE__?.setJoiningStreams?.(true);
      const rec =
        nallaFlow.userData?.selectUpstreamSection?.(n, sectionJ) ||
        null;
      if (rec && opts.focusCamera) {
        return joiningCtrl.focusRecord?.(rec, {
          source: opts.source || "section-select",
          mode: "drainage-focus",
        });
      }
      if (rec) {
        joiningCtrl.select?.(rec, {
          syncChainage: true,
          focusCamera: false,
          source: opts.source || "section-select",
        });
      }
      return rec;
    },
    getJoiningUpstreamBranches(upstreamNumber) {
      return nallaFlow.userData?.getUpstreamBranchRecords?.(upstreamNumber) || [];
    },
    getJoiningUpstreamLogicalSections(upstreamNumber) {
      return nallaFlow.userData?.getUpstreamLogicalSections?.(upstreamNumber) || [];
    },
    setJoiningProbePosition(percent, followCamera = true, opts = {}) {
      const rec = joiningCtrl.getSelected();
      const t = Math.max(0, Math.min(1, Number(percent) || 0));
      const point = rec?.curve?.getPointAt?.(t) || null;
      if (!point) return null;
      // Keep the white joining-probe pin in sync while scrubbing / stepping.
      nallaFlow.userData?.setProbeVisible?.(true);
      const probeMesh = nallaFlow.userData?.activeProbeMesh;
      if (probeMesh) {
        probeMesh.visible = !!state.joiningStreamsMode;
        probeMesh.position.set(point.x, point.y + 1.1, point.z);
      }
      if (followCamera && state.joiningStreamsMode && cam.camera && cam.controls) {
        // 2D map keeps full-stream framing — scrub moves the probe only.
        if (!isMap2DMode()) {
          // Trailing elevated view looking toward confluence along the drain.
          const tangent = rec.curve.getTangentAt(t).clone();
          tangent.y = 0;
          if (tangent.lengthSq() < 1e-6) tangent.set(1, 0, 0);
          tangent.normalize();
          const side = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();
          const lookAhead = rec.curve.getPointAt(Math.min(1, t + 0.08));
          const target = (lookAhead || point).clone().add(new THREE.Vector3(0, 2.4, 0));
          const position = point
            .clone()
            .addScaledVector(tangent, -58)
            .addScaledVector(side, 22)
            .add(new THREE.Vector3(0, 38, 0));
          const durMs = Number.isFinite(opts.durMs) ? Math.max(0, opts.durMs) : 360;
          if (durMs <= 0 && typeof cam.snapDrainageView === "function") {
            cam.snapDrainageView?.(position, target, {
              fov: Math.min(cam.camera.fov, 48),
            });
          } else if (durMs <= 0 && cam.camera && cam.controls) {
            cam.camera.position.copy(position);
            cam.controls.target.copy(target);
            cam.controls.update?.();
            if (cam.camera.fov > 48) {
              cam.camera.fov = 48;
              cam.camera.updateProjectionMatrix?.();
            }
          } else {
            cam.startDrainageFlight?.(position, target, {
              durMs,
              fov: Math.min(cam.camera.fov, 48),
            });
          }
        }
      }
      const geo = dataset.frame?.toLonLat?.(point.x, point.z);
      const nearest = rec.orderedPts?.length
        ? rec.orderedPts[Math.round((rec.orderedPts.length - 1) * t)]
        : null;
      return {
        x: point.x, y: point.y, z: point.z,
        lon: geo?.lon ?? nearest?.lon ?? null,
        lat: geo?.lat ?? nearest?.lat ?? null,
        percent: t * 100,
      };
    },
    setJoiningProbeVisible(on) {
      nallaFlow.userData?.setProbeVisible?.(!!on);
    },
    getJoiningProbeWorldPosition() {
      const probe = nallaFlow.userData?.activeProbeMesh;
      if (!probe?.visible) return null;
      probe.updateWorldMatrix(true, false);
      const p = probe.getWorldPosition(new THREE.Vector3());
      return { x: p.x, y: p.y, z: p.z };
    },
    getAllJoiningStreamRecords() {
      return nallaFlow.userData?.records?.filter((r) => {
        const name = String(r?.meta?.name || r?.name || r?.displayName || "");
        return /upstream\s*0*\d+/i.test(name) || /stream[_\s-]*0*\d+/i.test(name);
      }) || [];
    },
    clearJoiningStreamSelection() {
      // Keep last selection on empty terrain click — do not randomly re-pick.
      // Explicit clear only when leaving Joining Streams mode.
      if (!state.joiningStreamsMode) joiningCtrl.select(null);
    },
    startGlassyTour() {
      state.showDepthZones = true;
      state.glassyVizMode = "cinematic";
      state.glassyAnimatedFlow = true;
      state.glassyRevealActive = true;
      depthZonesLayer.visible = true;
      depthZonesLayer.userData?.playReveal?.();
      const dz = document.querySelector("#depth-zones");
      if (dz) {
        dz.checked = true;
        dz.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (!cinematic.isActive()) {
        cam.applyMode("overview");
        setTimeout(() => {
          if (!cinematic.isActive()) cam.applyMode("local");
        }, 3200);
        setTimeout(() => {
          if (!cinematic.isActive()) cam.applyMode("overview");
        }, 9000);
      }
    },
    // Digital Twin asset marker controls
    setAssetMarkersVisible(v) { assetMarkers.setVisible(!!v); },
    getAssetMarkers() { return assetMarkers; },
    getShipsLayer() { return shipsLayer; },
    getCasinoShipsLayer() { return casinoShipsLayer; },
    /** Show/hide detection + casino ships (used by left Ships toggle in submenus). */
    setShipsVisible(on) {
      const show = !!on;
      state.shipsVisibleInFocus = show;
      shipsLayer.setThematicSuppressed(!show);
      casinoShipsLayer.setThematicSuppressed(!show);
      return show;
    },
    isShipsVisible() {
      return shipsLayer.isVisible?.() !== false || casinoShipsLayer.isVisible?.() !== false;
    },
  };

  __mark("before return");
  return {
    whenReady,
    whenUrbanReady: urbanDone,
    setCamera: (mode) => {
      if (cinematic.isActive()) cinematic.finish();
      cam.applyMode(mode);
    },
    frameFullRiverOverview: () => {
      if (cinematic.isActive()) cinematic.finish();
      if (typeof cam.frameFullRiverOverview === "function") cam.frameFullRiverOverview();
      else cam.applyMode("full_overview");
    },
    rotateCompass: (dir) => {
      if (cinematic.isActive()) cinematic.finish();
      cam.rotateToCompass(dir);
    },
    resetOrientation: () => {
      if (cinematic.isActive()) cinematic.finish();
      cam.resetOrientation();
    },
    zoomIn: () => {
      if (cinematic.isActive()) cinematic.finish();
      cam.zoomIn();
    },
    zoomOut: () => {
      if (cinematic.isActive()) cinematic.finish();
      cam.zoomOut();
    },
    startWaterFlow: () => {
      cam.ensurePerspective?.();
      cinematic.start();
    },
    pauseWaterFlow: () => cinematic.pause(),
    resumeWaterFlow: () => cinematic.resume(),
    togglePauseWaterFlow: () => cinematic.togglePause(),
    stopCinematic: () => cinematic.finish(),
    isCinematicActive: () => cinematic.isActive(),
    isCinematicPaused: () => cinematic.isPaused(),
    getQuality: () => quality.get(),
    setQuality(tier) {
      const normalized = tier === "balanced" ? "medium" : tier;
      const profile = quality.setTier?.(normalized) || quality.get();
      // Force sync on next frame even if noteFrame hasn't run.
      if (profile?.tier && profile.tier !== appliedTier) {
        appliedTier = null;
        syncQualityRuntime();
      }
      return profile;
    },
    destroy: () => {
      try {
        if (cinematic?.isActive?.()) cinematic.finish();
        cam?.destroy?.();
        renderer.dispose();
        scene.traverse((obj) => {
          if (obj.geometry) obj.geometry.dispose?.();
          if (obj.material) {
            if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose?.());
            else obj.material.dispose?.();
          }
        });
        scene.clear();
        document.querySelectorAll(".bridge-label-layer, .area-label-layer, .chainage-dom-overlay").forEach((el) => el.remove());
      } catch (e) {
        console.warn("[world] destroy error:", e);
      }
    },
    update(dt) {
      quality.noteFrame(dt);
      syncQualityRuntime();
      state.elapsed += dt;
      river.material.uniforms.uTime.value = state.elapsed;
      if (!cinematic.isActive() && river.material.uniforms.uReveal) {
        river.material.uniforms.uReveal.value = 1.2;
      }
      syncWaterMaterial(river.material);
      const hydroActiveId = hydrologyLayer.userData?.getActiveId?.() || null;
      const wqOnWater =
        hydroActiveId === "salinity" ||
        hydroActiveId === "water_quality_tss" ||
        hydroActiveId === "water_quality_ndci" ||
        hydroActiveId === "water_quality_ndwi" ||
        hydroActiveId === "water_quality_wst" ||
        hydroActiveId === "pollution_coliform" ||
        hydroActiveId === "pollution_eutrophication" ||
        hydroActiveId === "pollution_nitrogen" ||
        hydroActiveId === "pollution_foam";
      if (!cinematic.isActive() && state.showDepthZones && river.material.uniforms.uOpacity) {
        // Bathymetry: keep sheet readable with GYOR depth classes (match legend).
        const cap = state.bathymetryMode ? 0.78 : 0.78;
        river.material.uniforms.uOpacity.value = Math.max(
          state.bathymetryMode ? 0.62 : 0.58,
          Math.min(state.waterOpacity, cap),
        );
      }
      if (river.material.uniforms.uBathymetryMode) {
        river.material.uniforms.uBathymetryMode.value =
          state.bathymetryMode || state.showDepthZones ? 1 : 0;
      }
      // Salinity / WQ class paints sit on the water sheet — dim the blue fill so PSU colours read.
      if (!cinematic.isActive() && wqOnWater && river.material.uniforms.uOpacity) {
        const cap = hydroActiveId === "salinity" ? 0.08 : 0.16;
        river.material.uniforms.uOpacity.value = Math.min(state.waterOpacity, cap);
      }
      // Depth tint competes with salinity — disable while WQ overlays own the river.
      river.material.uniforms.uShowDepth.value = wqOnWater ? 0 : 1;
      const cutaway = state.visualMode === "cutaway";
      river.material.uniforms.uCutaway.value = cutaway ? 1 : 0;
      if (cutaway && !cinematic.isActive()) {
        river.material.uniforms.uOpacity.value = Math.min(state.waterOpacity, 0.28);
      }
      // Bank erosion drapes over water; never blank the river for that layer.
      const waterOn =
        !!state.showWater && (!state.hydrologyHidesWater || !!state.bankErosionMode);
      const erosionDark = false;
      // River OFF → excavated ground deep view (boosted vertical relief)
      const bedExag = cutaway
        ? Math.max(5, state.depthExaggeration)
        : !waterOn
          ? Math.max(6.5, state.depthExaggeration * 3.2)
          : state.depthExaggeration;
      const apiFloodActive = state.floodMode === "api" && !!apiFloodLayer.userData?.hasFlood;
      if (apiFloodActive && hydrologySimulationActive) {
        // Do not resurrect a stale hydrology run after API flood playback ends.
        hydrologySimulationRiseM = 0;
        hydrologySimulationActive = false;
        hydrologySimulationNeedsFinalUpdate = true;
      }
      // River stage follows flood-product water rise (mm→m × progress). Camera/chainage stay fixed.
      let floodRise = state.floodRiseM ?? 0;
      if (apiFloodActive) {
        const info = apiFloodLayer.userData.getInfo?.();
        const p = Math.max(0, Math.min(1, apiFloodLayer.userData.getProgress?.() || 0));
        const explicitRiseM =
          Number.isFinite(info?._target_water_rise_m) && info._target_water_rise_m >= 0
            ? info._target_water_rise_m
            : Number.isFinite(info?.water_rise_m) && info.water_rise_m >= 0
              ? info.water_rise_m
              : null;
        let riseM = explicitRiseM;
        if (riseM == null) {
          const floodHa = Number(info?.flood_area_ha ?? info?.area_ha) || 0;
          const waterHa = Math.max(10, Number(info?.water_area_ha) || 50);
          riseM = floodHa > 0 ? Math.min(4.5, Math.max(0.55, 0.4 + (floodHa / waterHa) * 4.5)) : 0;
        }
        floodRise = p * riseM;
        state.floodRiseM = floodRise;
      }
      // Bank erosion: dark channel so neon green/yellow ribbon pops (reference look)
      const riverLook = cutaway
        ? "cutaway"
        : erosionDark
          ? "erosionDark"
          : (!waterOn || state.showBathymetry)
            ? "depth"
            : "water";
      // Keep a smoothed copy of hydraulic station WSE for HUD / telemetry only.
      // Do NOT bend the rendered ribbon to those Y values in normal mode — that
      // floats the sheet above banks carved to SURFACE_Y (up to +6 m).
      const lerpSpeed = Math.min(1.0, dt * 2.5);
      for (let s = 0; s < corridorStationCount; s++) {
        const diff = targetStationWaterY[s] - currentStationWaterY[s];
        if (Math.abs(diff) > 0.001) {
          currentStationWaterY[s] += diff * lerpSpeed;
        } else {
          currentStationWaterY[s] = targetStationWaterY[s];
        }
      }

      // API flood: river sheet rises with the flood water (SURFACE_Y + rise).
      // Normal mode: leave the river sheet at SURFACE_Y — no extra stage.
      const simulationActive = hydrologySimulationActive && !apiFloodActive;
      const forceRiverRise = apiFloodActive && floodRise >= 0;
      // Illustrative Water Stage (Layers slider): rise / fall smoothly to the chosen stage.
      const illustrativeOn = !apiFloodActive && !simulationActive && state.floodMode !== "api";
      const illustrativeTarget = illustrativeOn ? Math.max(0, Number(state.floodRiseM) || 0) : 0;
      if (Math.abs(illustrativeTarget - illustrativeRiseShown) > 0.005) {
        // ~1.5 m/s, at least 15 % of the remaining gap per second — big jumps still take a few seconds.
        const step = Math.max(1.5, Math.abs(illustrativeTarget - illustrativeRiseShown) * 0.6) * dt;
        illustrativeRiseShown += Math.sign(illustrativeTarget - illustrativeRiseShown) * Math.min(step, Math.abs(illustrativeTarget - illustrativeRiseShown));
      } else {
        illustrativeRiseShown = illustrativeTarget;
      }
      if (illustrativeOn) floodRise = illustrativeRiseShown;
      let hydrologyRiseShown = renderedHydrologySimulationRiseShown;
      if (simulationActive) {
        const targetRise = Math.max(0, hydrologySimulationRiseM);
        if (Math.abs(targetRise - hydrologyRiseShown) > 0.0005) {
          // Slow, asymmetric follow: the drawn water lags the hydrograph so it creeps up
          // from nothing, crests, and then drains back down gently (falls slower than it rises).
          const gap = targetRise - hydrologyRiseShown;
          const rate = gap > 0 ? 0.55 : 0.28; // 1/s  (tau ~1.8 s rising, ~3.6 s falling)
          const step = Math.max(0.01, Math.abs(gap) * rate) * dt;
          hydrologyRiseShown += Math.sign(gap) * Math.min(step, Math.abs(gap));
        } else {
          hydrologyRiseShown = targetRise;
        }
        renderedHydrologySimulationRiseShown = hydrologyRiseShown;
      } else if (!apiFloodActive) {
        // Ease back to the neutral level gradually (was collapsing to ~0 in a single frame).
        renderedHydrologySimulationRiseShown = hydrologyRiseShown * (1 - Math.min(1, dt * 0.28));
        hydrologyRiseShown = renderedHydrologySimulationRiseShown;
        if (hydrologyRiseShown < 0.0005) renderedHydrologySimulationRiseShown = hydrologyRiseShown = 0;
      }

      const sheetRise = apiFloodActive
        ? floodRise
        : simulationActive
          ? rainfallVisualRise(hydrologyRiseShown)
          : illustrativeRiseShown;
      state.liveStageRiseM = simulationActive ? sheetRise : 0;
      liveWaterSurface?.refresh?.(sheetRise);
      waterFill?.userData?.setRise?.(sheetRise);
      if (
        forceRiverRise ||
        bedExag !== lastExag ||
        state.visualMode !== lastVisual ||
        Math.abs(sheetRise - lastFlood) > 0.0005 ||
        hydrologySimulationNeedsFinalUpdate ||
        waterOn !== lastWaterOn ||
        riverLook !== lastRiverLook ||
        apiFloodActive !== lastApiFlood
      ) {
        lastExag = bedExag;
        lastVisual = state.visualMode;
        lastFlood = sheetRise;
        lastWaterOn = waterOn;
        lastRiverLook = riverLook;
        lastApiFlood = apiFloodActive;
        hydrologySimulationNeedsFinalUpdate = false;
        applyExaggeration(
          river,
          dataset,
          bedExag,
          sheetRise,
          null,
          { includeBaseStage: false, allowNegativeRise: simulationActive },
        );
        renderedHydrologySimulationRiseM = simulationActive ? sheetRise : 0;
        renderedWaterRiseM = sheetRise;
        riparianLayer?.userData.syncToWater(river.mesh, sheetRise);
        if (!apiFloodActive && !simulationActive) {
          floodLayer.setFloodRise?.(floodRise);
        } else if (simulationActive) {
          // Rainfall simulation spreads slowly from the channel using the
          // same DTM-aware flood plane at the real stage.
          // Flood sheet uses the TRUE stage (not the x4 river-ribbon exaggeration) so the
          // covered area on the map equals the flooded area reported in the panel.
          floodLayer.setFloodRise?.(hydrologyRiseShown);
        } else {
          // API flood water is the JalNetra extent sheet only.
          floodLayer.setFloodRise?.(0);
          floodLayer.visible = false;
        }
        updateBridgePiers(bridges, bedExag, SURFACE_Y + sheetRise);
        applyRiverLook(river, riverLook);
      }
      // Advance the flood front EVERY frame. It used to run only on frames where the river
      // sheet height changed, so once the stage levelled off the spread froze (worst in 2D).
      if (!apiFloodActive) {
        floodLayer.setFloodRise?.(simulationActive ? hydrologyRiseShown : floodRise);
        floodLayer.userData?.update?.(dt);
      }
      if (state.hydrologyHidesFlood) {
        floodLayer.visible = false;
        apiFloodLayer.visible = false;
      } else if (simulationActive && state.floodMode !== "api") {
        floodLayer.visible = true;
      }
      // Mithi: always show observed MNDWI live water with bathymetry depth shades.
      const mndwiPrimary = !!(dataset.isMandovi && VISUAL_LOCK.river?.kmlOnlyLiveWater);
      const liveFillOn = !!(
        dataset.isMandovi &&
        liveWaterSurface?.group &&
        liveWaterSurface?.surface
      );
      const showSurface = waterOn && state.showWater !== false;
      if (dataset.isMandovi) {
        const showLive =
          showSurface && liveFillOn && riverLook !== "cutaway";
        // Hide invented corridor ribbon when the observed MNDWI sheet is available.
        river.mesh.visible = showSurface && riverLook !== "cutaway" && !(mndwiPrimary && liveFillOn);
        // Bed mesh follows bathymetry/depth look; honour explicit riverbed toggle when present.
        river.bed.visible =
          showSurface && riverLook === "depth" && state.showRiverbed !== false;
        // No artificial vertical bank walls — DTM carve + soft bed edge only.
        river.walls.visible = false;
        if (river.wire) river.wire.visible = !!state.showWaterDebug && showSurface;
        if (liveFillOn) {
          // Live water stays on in depth view too (bathymetry shades on the sheet).
          liveWaterSurface.group.visible = showLive;
          liveWaterSurface.surface.visible = showLive;
          if (liveWaterSurface.bed) {
            liveWaterSurface.bed.visible = false;
          }
          if (liveWaterSurface.material?.uniforms) {
            const lu = liveWaterSurface.material.uniforms;
            if (lu.uShowDepth) lu.uShowDepth.value = wqOnWater ? 0 : 1;
            if (lu.uBathymetryMode) lu.uBathymetryMode.value = 1;
            if (lu.uMinDepth) lu.uMinDepth.value = 0.2;
            if (lu.uMaxDepth) lu.uMaxDepth.value = 5.5;
            syncWaterMaterial(liveWaterSurface.material);
          }
        }
      } else {
        river.mesh.visible = showSurface && riverLook !== "cutaway" && riverLook !== "depth";
        river.bed.visible = showSurface && riverLook === "depth";
        river.walls.visible = false;
        if (river.wire) river.wire.visible = !!state.showWaterDebug && showSurface;
      }
      if (river.material) river.material.visible = showSurface;
      if (seaConnection) seaConnection.visible = false;
      if (waterFill) {
        // Fill space between river bed / DTM bed and the water surface at current stage.
        waterFill.visible =
          showSurface &&
          riverLook !== "cutaway" &&
          (!!liveFillOn || !dataset.isMandovi) &&
          riverLook !== "depth";
      }
      // Keep Mithi live-water + depth legend on; hide only the flat Updates overlay duplicate.
      state.showLiveWaterExtent = !!(dataset.isMandovi && showSurface);
      updatesOverlayLayers?.userData?.setLiveWaterVisible?.(false);
      if (bathymetrySurveyLayer) {
        bathymetrySurveyLayer.visible = state.showSurveyStations !== false;
        bathymetrySurveyLayer.userData?.update?.(dt, cam.camera);
      }
      if (river.wire) river.wire.visible = !!state.showWaterDebug && waterOn;
      // Keep hydrology draped overlays on when a layer is active
      if (hydrologyLayer.userData?.getActiveId?.()) {
        hydrologyLayer.visible = true;
        hydrologyLayer.userData?.setCamera?.(cam.camera);
        hydrologyLayer.userData?.update?.(dt);
      }
      if (bodCodLayer.visible) {
        bodCodLayer.userData?.update?.(dt);
      }
      if (aqiRiverLayer.visible) {
        aqiRiverLayer.userData?.update?.(dt);
      }
      terrain.mesh.visible = true;
      if (channelBanks) channelBanks.visible = !dataset.isMandovi;
      if (terrain.surround) terrain.surround.visible = true;
      state.showTerrain = true;
      kmlSkeleton.visible = state.showMapReferenceGrid || state.showKmlSkeleton;
      coordinateGrid.visible = state.showMapReferenceGrid || state.showCoordinateGrid;
      if (coordThrottle.ready(dt)) {
        coordLabels.setVisible(state.showMapReferenceGrid || state.showCoordinateGrid);
        coordLabels.update();
      }
      // Bank overlay is debug/validation only — not drawn over living water
      riverBanks.visible = state.showValidation || state.showOsmAlignment;
      drainageLayer.visible = state.showDrainage;
      mainStemLayer.visible = !!state.mainStemMode;
      floodLinesLayer.visible = !!state.showFloodLines;
      nallaFlow.userData?.update?.(dt, cam.camera);
      depthZonesLayer.visible = state.showDepthZones;
      depthZonesLayer.userData?.update?.(dt);
      if (projectLandmarksLayer) {
        projectLandmarksLayer.visible = state.showProjectLandmarks !== false;
        projectLandmarksLayer.userData?.update?.(dt, cam.camera);
      }
      updatesOverlayLayers?.userData?.update?.();
      rawSurveyPoints.visible = false;
      const showFloodSim =
        !state.hydrologyHidesFlood &&
        state.floodMode === "api" &&
        state.showFloodSimulation !== false &&
        state.apiFlood?.showLayer !== false &&
        (!!apiFloodLayer.userData?.hasFlood || !!apiFloodLayer.hasFlood || !!apiFloodLayer.children.length);
      apiFloodLayer.visible = showFloodSim;
      if (showFloodSim) {
        apiFloodLayer.update?.(dt);
        // River sheet uses the rise just published by the flood sheet (same frame).
        const riseNow = Math.max(0, Number(state.floodRiseM) || 0);
        if (apiFloodActive && Math.abs(riseNow - lastFlood) > 1e-4) {
          lastFlood = riseNow;
          applyExaggeration(river, dataset, bedExag, riseNow, null, { includeBaseStage: false });
          riparianLayer?.userData.syncToWater(river.mesh, riseNow);
        }
      }
      const joiningHide = !!state.joiningStreamsMode;
      // Outside Joining Streams, keep buildings + vegetation on (no Layers toggles for those).
      // Do NOT force aerodrome/roads — Layers panel owns those.
      if (!joiningHide) {
        state.showUrban = true;
        state.showOsmBuildings = true;
        state.showVegetation = true;
        state.showOsmTrees = true;
      }
      if (urbanResult) urbanResult.visible = state.showUrban !== false;
      if (urbanResult?.userData?.buildings) {
        urbanResult.userData.buildings.visible = !joiningHide;
      }
      if (urbanResult?.userData?.roads) {
        urbanResult.userData.roads.visible = state.showOsmRoads !== false;
      }
      if (urbanResult?.userData?.aeroway) {
        urbanResult.userData.aeroway.visible = joiningHide ? false : state.showAerodrome !== false;
      }
      urbanResult?.userData?.aircraftOps?.setVisible?.(joiningHide ? false : state.showAerodrome !== false);
      if (lodThrottle.ready(dt)) {
        urbanResult?.userData?.updateLod?.(cam.camera);
      }
      urbanResult?.userData?.updateAircraft?.(dt);
      const vegOn = !joiningHide;
      if (treesResult) treesResult.visible = vegOn;
      if (treesGroup) treesGroup.visible = vegOn;
      if (riparianLayer) riparianLayer.visible = vegOn;
      if (vegApiResult) vegApiResult.visible = vegOn;
      if (vegApiGroup) vegApiGroup.visible = vegOn;
      if (vegTypePermanent) {
        vegTypeGrowGroup.visible = vegOn;
        if (vegOn && !vegTypePermanent.userData?.empty) {
          vegTypePermanent.userData?.update?.(dt);
        }
      }
      bridges.visible = state.showBridges !== false;
      if (labelThrottle.ready(dt)) {
        updateBridgeLabels(bridges);
        bridgeLabels.update(cam.camera);
        roadLabels.update(cam.camera);
        {
          const t = cam?.controls?.target;
          const nav =
            t && Number.isFinite(t.x) && Number.isFinite(t.z)
              ? { x: t.x, z: t.z }
              : null;
          areaLabels.update(cam.camera, nav);
        }
      }
      validation.visible = state.showValidation || state.showOsmAlignment;
      terrain.outline.visible = state.showValidation;
      particles.mesh.visible = waterOn && state.flowVisibility > 0.05;
      waterFx.group.visible = waterOn;
      if (particles.mesh.material?.uniforms?.uOpacity) {
        particles.mesh.material.uniforms.uOpacity.value = state.flowVisibility;
      } else if (particles.mesh.material) {
        particles.mesh.material.opacity = Math.min(1, 0.4 + state.flowVisibility * 0.7);
      }
      // Keep FX reveal in sync when idle (full river visible)
      if (!cinematic.isActive()) {
        const r = river.material.uniforms?.uReveal?.value ?? 1.2;
        particles.setReveal?.(r);
        waterFx.setReveal?.(r);
      }
      if (particles.mesh.visible) particles.update(dt);
      if (waterFx.group.visible) waterFx.update(dt);
      riverRain.update(dt);
      rainfallSimParticles.update(dt);
      if (chainThrottle.ready(dt)) {
        chainage.update(cam.camera);
        if (state.lithologyTipActive) pinLithologyPickTip();
      }
      riverWidthMeasure.update?.(cam.camera);
      distanceMeasure.update?.(cam.camera);
      siltAreaTool.update(cam.camera);
      pollutionHotspotLayer.userData.updateScale(cam.camera);
      pollutionHotspotLayer.userData.updateLabels?.(cam.camera);
      assetMarkers.tick(dt);
      cinematic.update(dt);
      if (fishing) fishing.update(dt, cam.camera);
      if (!cinematic.isActive()) {
        stepChainFlight(dt);
        // Orbit damping must not run during a chainage pass — it snaps back
        // to the previous station after the first click.
        if (!journey.active) cam.update(dt);
      }
      const h = cam.camera.position.y;
      if (isMap2DMode() && !state.cinematicActive && cam.camera.isOrthographicCamera) {
        // True 2D GIS view — no fog, haze, or atmospheric wash
        setUnderwaterLook(false);
        floodLayer.userData.setUnderwater?.(false);
        applyMap2DClarity();
      } else if (state.cinematicUnderwater) {
        setUnderwaterLook(true);
        atmosphericSky.setVisible(false);
        if (scene.fog !== groundFog) scene.fog = groundFog;
        groundFog.density = 0.000008;
        groundFog.color.set("#7aabba");
        if (!scene.background) scene.background = new THREE.Color("#5a8fa0");
        else scene.background.set("#5a8fa0");
        renderer.toneMappingExposure = 1.55;
      } else if (cameraInRiverWater(cam.camera, dt)) {
        // Fill the water column without hiding land, depth colour, or banks.
        setUnderwaterLook(true);
        floodLayer.userData.setUnderwater?.(true);
        atmosphericSky.setVisible(state.skyEnabled !== false);
        atmosphericSky.update(dt, cam.camera);
        if (scene.fog !== groundFog) scene.fog = groundFog;
        groundFog.density = UNDERWATER_FOG_DENSITY;
        groundFog.color.set(UNDERWATER_COLOR);
        if (!scene.background) scene.background = new THREE.Color(UNDERWATER_COLOR);
        else scene.background.set(UNDERWATER_COLOR);
      } else {
        setUnderwaterLook(false);
        floodLayer.userData.setUnderwater?.(false);
        restoreAtmosphereClarity();
        // Aerial perspective scaled to the viewing distance: ~15 % haze at the orbit target, so the
        // full-AOI oblique overview keeps terrain relief, buildings and roads readable.
        const viewDist = Math.max(1, cam.camera.position.distanceTo(cam.controls.target));
        const atmospheric = Math.min(0.00006, 0.00003 + h / 7_500_000, 0.4 / viewDist);
        // Mithi: keep fog very light — blue haze read as a water "flood" halo around the KML sheet.
        const fogScale = dataset.isMandovi ? 0.25 : 0.7 + (state.skyAtmosphere ?? 0.55) * 0.5;
        groundFog.density = cutaway ? 0.000028 : atmospheric * fogScale;
        groundFog.color.set(
          dataset.isMandovi
            ? "#c5cfc4"
            : h > 900
              ? "#a3b2b8"
              : scene.userData.groundFog || "#7a8e6e",
        );
        // Sky dome is the backdrop — keep scene.background null
        scene.background = null;
        atmosphericSky.update(dt, cam.camera);
      }
      const belowSurface = cam.camera.position.y < SURFACE_Y - 0.15;
      // Mithi: KML sheet alone — the volume fill was a bright cerulean halo over land.
      if (waterFill && dataset.isMandovi) {
        waterFill.visible = false;
      } else if (waterFill) {
        waterFill.visible = waterOn && (underwaterLook || belowSurface);
      }
      renderer.render(scene, cam.camera);
    },
  };
}

function createRawSurveyPointLayer(dataset) {
  const points = dataset.points || [];
  const minD = Number(dataset.minDepth) || 0;
  const maxD = Number(dataset.maxDepth) || 1;
  const span = Math.max(0.001, maxD - minD);
  const positions = new Float32Array(points.length * 3);
  const colors = new Float32Array(points.length * 3);
  const y = SURFACE_Y + 3;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    positions[i * 3] = p.x ?? 0;
    positions[i * 3 + 1] = y;
    positions[i * 3 + 2] = p.z ?? 0;
    const t = THREE.MathUtils.clamp(((p.depth ?? minD) - minD) / span, 0, 1);
    // Light sky → deep navy (matches water depth legend)
    colors[i * 3] = (200 + (4 - 200) * t) / 255;
    colors[i * 3 + 1] = (234 + (20 - 234) * t) / 255;
    colors[i * 3 + 2] = (255 + (40 - 255) * t) / 255;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const material = new THREE.PointsMaterial({
    size: 5.5,
    sizeAttenuation: true,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    vertexColors: true,
  });
  const layer = new THREE.Points(geometry, material);
  layer.name = "rawSurveyPoints";
  layer.visible = false;
  layer.userData.points = points;
  layer.userData.pointY = y;

  const highlight = new THREE.Mesh(
    new THREE.BoxGeometry(3.2, 3.2, 3.2),
    new THREE.MeshBasicMaterial({
      color: 0xffcc33,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    }),
  );
  highlight.name = "rawSurveyHighlight";
  highlight.visible = false;
  highlight.renderOrder = 20;
  layer.add(highlight);
  layer.userData.highlight = highlight;

  layer.userData.setSelected = (point) => {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.z)) {
      highlight.visible = false;
      return;
    }
    highlight.position.set(point.x, y, point.z);
    highlight.visible = true;
  };

  return layer;
}

/** Dev check: LULC class across the Sangam–Bund Garden reach, not the corridor polygon. */
function logCorridorLandCover(dataset, lulc) {
  if (!lulc?.classAtLocal || !dataset?.chainage?.length) return;
  const stations = dataset.corridor?.stations || [];
  const marks = [0, 500, 620, 1000, 1270, 1500, 2000];
  const rows = [];
  for (const m of marks) {
    const p = interpolateChainage(dataset.chainage, m);
    if (!p) continue;
    let st = stations[0];
    let best = Infinity;
    for (let i = 0; i < stations.length; i += 3) {
      const s = stations[i];
      const d = (s.x - p.x) ** 2 + (s.z - p.z) ** 2;
      if (d < best) { best = d; st = s; }
    }
    const px = st ? -st.flowZ : 0;
    const pz = st ? st.flowX : 0;
    const at = (dist) => lulc.classAtLocal(p.x + px * dist, p.z + pz * dist);
    rows.push({
      ch: m,
      left90: at(-90),
      left40: at(-40),
      center: at(0),
      right40: at(40),
      right90: at(90),
    });
  }
  console.info("[land-cover] CH 0+000–2+000", rows);
}

/**
 * Drop OSM context outside the real-terrain tile (FABDEM extent) so no building, road or tree
 * stands on ground the scene does not render. Roads crossing the edge keep their inside runs.
 */
function clipOsmToTerrain(osm, b) {
  if (!osm || !b) return;
  const pad = 5;
  const inside = (x, z) => x >= b.minX + pad && x <= b.maxX - pad && z >= b.minZ + pad && z <= b.maxZ - pad;
  const before = { buildings: osm.buildings?.length || 0, roads: osm.roads?.length || 0, trees: osm.trees?.length || 0 };
  for (const key of ["buildings", "green"]) {
    if (Array.isArray(osm[key])) osm[key] = osm[key].filter((f) => inside(f.midX, f.midZ));
  }
  if (Array.isArray(osm.trees)) osm.trees = osm.trees.filter((t) => inside(t.x, t.z));
  if (Array.isArray(osm.roads)) {
    const roads = [];
    for (const r of osm.roads) {
      const verts = r.vertices || [];
      if (verts.every((v) => inside(v.x, v.z))) {
        roads.push(r);
        continue;
      }
      let run = [];
      const flush = () => {
        if (run.length >= 2) {
          let lengthM = 0;
          for (let i = 1; i < run.length; i++) lengthM += Math.hypot(run[i].x - run[i - 1].x, run[i].z - run[i - 1].z);
          const mid = run[Math.floor(run.length / 2)];
          roads.push({ ...r, vertices: run, lengthM, midX: mid.x, midZ: mid.z });
        }
        run = [];
      };
      for (const v of verts) {
        if (inside(v.x, v.z)) run.push(v);
        else flush();
      }
      flush();
    }
    osm.roads = roads;
  }
  console.info("[terrain] OSM clipped to real DTM extent", {
    buildings: `${osm.buildings?.length || 0}/${before.buildings}`,
    roads: `${osm.roads?.length || 0}/${before.roads}`,
    trees: `${osm.trees?.length || 0}/${before.trees}`,
  });
}
