import * as THREE from "three";
import { createBuildingSystem } from "../urban/buildingSystem.js";
import { createRoadSystem } from "../urban/roadSystem.js";
import { createAerowaySystem } from "../urban/aerowaySystem.js";
import { createAircraftOpsLayer } from "../urban/aircraftOpsLayer.js";
import { createCsiaBomDigitalTwin } from "../urban/csiaBomDigitalTwin.js";
import { updateBuildingLodVisibility, cacheLodGroupCenters } from "../urban/buildingLodTiers.js";

/**
 * Geospatial urban layer: OSM footprints → classify → GLB (near) / extrusion LOD (far) + roads.
 * CSIA: OSM aeroway pavement (real satellite roads) + BOM landmark twin (T1/T2/ATC).
 */
export async function createUrban(dataset, opts = {}) {
  const group = new THREE.Group();
  group.name = "urban";

  const q = opts.quality || {};
  const aeroOpts = {
    densifyM: q.aerowayDensifyM,
    extras: q.aerowayExtras !== false,
    lite: dataset.lite === true || q.tier === "low",
  };
  const useBomTwin = dataset?.isMandovi !== false && opts.bomAirportTwin !== false;

  const [buildings, roads, osmAeroway, bomTwin] = await Promise.all([
    createBuildingSystem(dataset, {
      heroMax: q.buildingHeroMax,
      nearMax: q.buildingNearMax,
      midMax: q.buildingMidMax,
      // BOM twin owns terminals / hangars — skip duplicate OSM airport boxes.
      skipAirportBuildings: useBomTwin,
    }),
    Promise.resolve(createRoadSystem(dataset)),
    // Always use OSM aeroway for true CSIA runway / taxiway / apron footprint.
    Promise.resolve(createAerowaySystem(dataset, aeroOpts)),
    Promise.resolve(
      useBomTwin ? createCsiaBomDigitalTwin(dataset, { lite: aeroOpts.lite }) : null,
    ),
  ]);

  const aeroway = new THREE.Group();
  aeroway.name = useBomTwin ? "csiaOsmAerowayPlusBomTwin" : "osmAeroway";
  osmAeroway.name = "osmAeroway";
  aeroway.add(osmAeroway);
  if (bomTwin) {
    bomTwin.name = "csiaBomDigitalTwin";
    aeroway.add(bomTwin);
  }
  aeroway.userData.update = (dt) => {
    osmAeroway?.userData?.update?.(dt);
    bomTwin?.userData?.update?.(dt);
  };

  // BOM twin already parks static jets — still run taxi animation on OSM taxiways.
  const aircraftOps = createAircraftOpsLayer(dataset, {
    lite: aeroOpts.lite,
    taxiOnly: useBomTwin,
  });
  aircraftOps.group.name = "aircraftOps";
  buildings.name = "osmBuildings";
  roads.name = "osmRoads";
  group.add(aeroway);
  group.add(buildings);
  group.add(roads);
  group.add(aircraftOps.group);
  group.userData.buildings = buildings;
  group.userData.roads = roads;
  group.userData.aeroway = aeroway;
  group.userData.aircraftOps = aircraftOps;
  group.userData.bomAirportTwin = useBomTwin;
  group.userData.updateLod = (camera) => updateBuildingLodVisibility(buildings, camera);
  group.userData.updateAircraft = (dt) => {
    aircraftOps.update?.(dt);
    aeroway?.userData?.update?.(dt);
  };
  cacheLodGroupCenters(buildings);
  return group;
}
