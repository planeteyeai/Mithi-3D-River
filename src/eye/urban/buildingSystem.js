import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { terrainHeightAt } from "../scene/terrain.js";
import { computeFootprintMetrics } from "./footprintMetrics.js";
import { classifyBuilding } from "./buildingClassifier.js";
import { setPlacementStations, sampleFootprintElevation } from "./footprintPlacement.js";
import {
  getFarLodMaterial,
  neighborhoodPaletteColor,
} from "./buildingMaterials.js";
import { createRooftopDetails } from "./rooftopDetails.js";
import { createDoorInstances } from "./doorPlacement.js";
import { buildFootprintTier, paintWallRoofGeo } from "./footprintExtrusions.js";
import { buildCityHlod } from "./cityHlod.js";
import { corridorTier, LOD } from "./buildingLodTiers.js";
import { auditBuildingSample } from "./buildingAudit.js";
import { pointInRing } from "../features/fishing/FishingZoneSystem.js";
import { RIVER_SIDE_M } from "../geo/osmContext.js";
import { loadLiveWaterMask } from "../geo/liveWaterMask.js";
import { localToLonLat } from "../geo/geoReference.js";
import { BOM_ORIGIN } from "./csiaBomDigitalTwin.js";

const WATER_CLEAR_M = 3;

/** CSIA airfield bbox (WGS84) — used to drop OSM boxes under the BOM twin. */
function isCsiALonLat(lon, lat) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  return (
    lon >= BOM_ORIGIN.lon - 0.028 &&
    lon <= BOM_ORIGIN.lon + 0.028 &&
    lat >= BOM_ORIGIN.lat - 0.022 &&
    lat <= BOM_ORIGIN.lat + 0.022
  );
}

function isCsiALocal(x, z) {
  try {
    const ll = localToLonLat(x, z);
    return isCsiALonLat(ll.lon, ll.lat);
  } catch {
    return false;
  }
}

/**
 * Four-tier city built from mapped open building footprints (Pune geography).
 * Hero → Near → Mid → Distant/HLOD — source polygons stay georeferenced.
 */
export async function createBuildingSystem(dataset, opts = {}) {
  const group = new THREE.Group();
  group.name = "buildings";

  const stations = dataset.corridor.stations;
  const ring = dataset.ringLocal || [];
  setPlacementStations(stations);
  const raw = dataset.osm?.buildings || [];
  group.userData.provenance = raw.length > 0 ? "SOURCE_MAPPED (OpenStreetMap Building Polygons)" : "UNAVAILABLE (0 mapped footprints)";
  group.userData.buildingCount = raw.length;
  if (!raw.length) {
    console.warn("No OSM building footprints — building layer empty");
    return group;
  }
  const heroCap = Number(opts.heroMax) || LOD.HERO_MAX;
  const nearCap = Number(opts.nearMax) || LOD.NEAR_MAX;
  const midCap = Number(opts.midMax) || LOD.MID_MAX;

  const isMithi = /mithi/i.test(String(dataset.riverName || ""));
  const liveMask =
    dataset.liveWaterMask ||
    (isMithi ? await loadLiveWaterMask().catch(() => null) : null);

  const heroRecs = [];
  const nearRecs = [];
  const midRecs = [];
  const distantRecs = [];
  let skippedWater = 0;

  for (const b of raw) {
    const metrics = computeFootprintMetrics(b);
    if (!metrics) continue;
    const info = nearestCorridorInfo(metrics.centroidX, metrics.centroidZ, stations);
    // Mithi: only exclude footprints whose centroid falls inside the ORIGINAL water
    // polygon (lat/lon mask). Never invent a random clearance band.
    if (isMithi && liveMask?.available && liveMask.isWaterAtLocal?.(metrics.centroidX, metrics.centroidZ)) {
      skippedWater++;
      continue;
    }
    if (!isMithi && info.lat < info.half * 0.72) {
      skippedWater++;
      continue;
    }
    const isAirportBldg =
      /hangar|terminal|transportation|airport/i.test(String(b.building || "")) ||
      /hangar|terminal/i.test(String(b.aeroway || "")) ||
      /hangar|terminal|aviation|airport/i.test(String(b.name || ""));
    // Detailed CSIA BOM twin replaces OSM airport volumes (T1/T2/hangars + pad).
    if (opts.skipAirportBuildings) {
      if (isAirportBldg) continue;
      const lon = Number(b.lon ?? b.centroidLon);
      const lat = Number(b.lat ?? b.centroidLat);
      if (isCsiALonLat(lon, lat) || isCsiALocal(metrics.centroidX, metrics.centroidZ)) {
        continue;
      }
    }
    const bankReach = isMithi
      ? Math.max(isAirportBldg ? 2800 : 900, (Number(info.half) || 40) + (isAirportBldg ? 2400 : 750))
      : dataset.isMandovi
        ? Math.max(3200, info.half + 2800)
        : Math.max(1200, info.half + 1100);
    if (info.lat > bankReach) continue;
    if (!isMithi && ring.length && info.lat <= info.half + WATER_CLEAR_M + 15) {
      if (overlapsWater(metrics, b, ring, WATER_CLEAR_M)) {
        skippedWater++;
        continue;
      }
    }

    const classification = classifyBuilding(b, metrics);
    // Mandovi overview: lift short houses so settlements read as 3D blocks, not red dots.
    if (dataset.isMandovi && Number.isFinite(classification.heightM)) {
      classification.heightM = Math.max(classification.heightM * 1.35, 7.5);
    }
    const record = { building: b, metrics, classification, dist: info.dist };
    const tier = corridorTier(info.dist, classification);
    if (tier === "hero") heroRecs.push(record);
    else if (tier === "near") nearRecs.push(record);
    else if (tier === "mid") midRecs.push(record);
    else distantRecs.push(record);
  }

  // A tier cap must not drop real footprints: the overflow is drawn by the next, cheaper tier.
  const spill = (from, cap, to) => {
    if (from.length <= cap) return;
    from.sort((a, b) => a.dist - b.dist);
    to.push(...from.splice(cap));
  };
  spill(heroRecs, heroCap, nearRecs);
  spill(nearRecs, nearCap, midRecs);
  spill(midRecs, midCap, distantRecs);

  const allRecs = [...heroRecs, ...nearRecs, ...midRecs, ...distantRecs];
  auditBuildingSample(allRecs, stations, 20);

  const isLite = dataset.lite === true;
  // Reference twin: pitched terracotta roofs on corridor buildings (airport stays flat metal).
  const roofSlab = true;
  const heroGroup = buildFootprintTier(heroRecs, stations, {
    name: "buildingsHero",
    maxCount: isLite ? 80 : heroCap,
    individualHero: !isLite,
    roofSlab,
  });

  const nearGroup = buildFootprintTier(nearRecs, stations, {
    name: "buildingsNear",
    maxCount: isLite ? 1600 : nearCap,
    roofSlab,
  });

  const midGroup = buildFootprintTier(midRecs, stations, {
    name: "buildingsMid",
    maxCount: isLite ? 2400 : midCap,
    roofSlab,
    useMidMaterial: true,
  });

  const distantGroup = await buildFarLodExtrusions(distantRecs, stations);
  const hlodGroup = buildCityHlod(distantRecs, stations);

  group.add(heroGroup);
  group.add(nearGroup);
  group.add(midGroup);
  if (!isLite) group.add(distantGroup);
  group.add(hlodGroup);

  group.userData.lod = {
    hero: heroGroup,
    near: nearGroup,
    mid: midGroup,
    distant: distantGroup,
    hlod: hlodGroup,
  };

  const doorPlacements = [...heroRecs, ...nearRecs].sort((a, b) => a.dist - b.dist);
  group.add(createDoorInstances(doorPlacements, dataset, { maxDoors: isLite ? 350 : 2200, corridorM: LOD.NEAR_M }));

  const roofSubset = doorPlacements
    .filter((r) => r.dist < 650 && !r.classification?.flatRoof)
    .slice(0, isLite ? 200 : 1100);
  group.add(createRooftopDetails(roofSubset, stations));

  console.info("Urban buildings (4-tier open footprints)", {
    footprints: raw.length,
    hero: heroRecs.length,
    near: nearRecs.length,
    mid: midRecs.length,
    distant: distantRecs.length,
    skippedWater,
    source: "Open building footprints + geoReference",
  });

  return group;
}

async function buildFarLodExtrusions(list, stations) {
  const group = new THREE.Group();
  group.name = "buildingsFarLod";
  const tmp = new THREE.Color();
  const CHUNK = 2200;
  const geos = [];
  let sliceAt = performance.now();

  for (let i = 0; i < list.length; i++) {
    const { building, metrics, classification } = list[i];
    const verts = building.vertices;
    if (!verts || verts.length < 4) continue;
    const shape = new THREE.Shape();
    shape.moveTo(verts[0].x - metrics.centroidX, -(verts[0].z - metrics.centroidZ));
    for (let k = 1; k < verts.length; k++) {
      shape.lineTo(verts[k].x - metrics.centroidX, -(verts[k].z - metrics.centroidZ));
    }
    let geo;
    try {
      geo = new THREE.ExtrudeGeometry(shape, {
        depth: classification.heightM,
        bevelEnabled: false,
        steps: 1,
      });
    } catch {
      continue;
    }
    geo.rotateX(-Math.PI / 2);
    const y = sampleFootprintElevation(metrics, stations, building);
    geo.translate(metrics.centroidX, y, metrics.centroidZ);
    tmp.copy(neighborhoodPaletteColor(classification.paletteSeed ?? building.id ?? i, metrics.centroidX, metrics.centroidZ));
    paintWallRoofGeo(geo, tmp);
    geos.push(geo);

    if (performance.now() - sliceAt > 28) {
      await new Promise((r) => setTimeout(r, 0));
      sliceAt = performance.now();
    }

    if (geos.length >= CHUNK) {
      const mesh = flushFarChunk(geos);
      if (mesh) group.add(mesh);
      geos.length = 0;
    }
  }

  if (geos.length) {
    const mesh = flushFarChunk(geos);
    if (mesh) group.add(mesh);
  }
  return group;
}

function paintGeo(geo, color, mult) {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col[i * 3] = color.r * mult;
    col[i * 3 + 1] = color.g * mult;
    col[i * 3 + 2] = color.b * mult;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
}

function flushFarChunk(geos) {
  if (!geos.length) return null;
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) return null;
  merged.computeVertexNormals();
  const mesh = new THREE.Mesh(merged, getFarLodMaterial());
  mesh.name = "buildingsFarLodChunk";
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function nearestCorridorInfo(x, z, stations) {
  let best = stations[0];
  let bestD2 = Infinity;
  const len = stations.length;
  const step = Math.max(1, Math.floor(len / 90));
  for (let i = 0; i < len; i += step) {
    const st = stations[i];
    const d2 = (st.x - x) ** 2 + (st.z - z) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = st;
    }
  }
  const lat = Math.abs((x - best.x) * -best.flowZ + (z - best.z) * best.flowX);
  return { dist: Math.sqrt(bestD2), lat, half: best.halfWidth };
}

let cachedRingBbox = null;
function overlapsWater(metrics, building, ring, clearM) {
  if (!cachedRingBbox && ring?.length) {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of ring) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    cachedRingBbox = { minX, maxX, minZ, maxZ };
  }
  if (cachedRingBbox) {
    const pad = clearM + 5;
    if (metrics.centroidX < cachedRingBbox.minX - pad || metrics.centroidX > cachedRingBbox.maxX + pad ||
        metrics.centroidZ < cachedRingBbox.minZ - pad || metrics.centroidZ > cachedRingBbox.maxZ + pad) {
      return false;
    }
  }
  if (pointInRing(metrics.centroidX, metrics.centroidZ, ring)) return true;
  if (distToRingEdge(metrics.centroidX, metrics.centroidZ, ring) < clearM) return true;
  const verts = building.vertices || [];
  for (let i = 0; i < verts.length; i += Math.max(1, Math.floor(verts.length / 6))) {
    const v = verts[i];
    if (pointInRing(v.x, v.z, ring)) return true;
    if (distToRingEdge(v.x, v.z, ring) < clearM * 0.6) return true;
  }
  return false;
}

function distToRingEdge(x, z, ring) {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1;
    let t = ((x - a.x) * dx + (z - a.z) * dz) / len2;
    t = Math.max(0, Math.min(1, t));
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  return best;
}
