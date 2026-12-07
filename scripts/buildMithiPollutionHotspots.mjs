/**
 * Build public/data/mithi/pollution_hotspots.json from REAL Mithi pollution inputs only.
 *
 *   node scripts/buildMithiPollutionHotspots.mjs
 *
 * Rank source : public/data/mithi/main_bod_cod_pixels.kml (JalNetra main-bod-cod pixels)
 * Class layers: public/data/mithi/pollution-inputs/{eutrophication,nitrogen,coliform}.{json,kml}
 *               (JalNetra responses for mithi_river.kml). A missing file => "unavailable".
 * Nothing is copied from Mula–Mutha. No silt data is read.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  RANKING,
  parseBodCodPixelKml,
  rankHotspots,
  roundHotspot,
  classifyAtPoint,
  classAreasHa,
  sameAreaOrdering,
} from "../src/eye/services/pollutionHotspots/hotspotModel.js";
import { readGroundOverlay } from "./lib/pngDecode.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(root, "public/data/mithi");
const inputsDir = path.join(dataDir, "pollution-inputs");
const CLASS_RADIUS_M = 40;

const kmlPath = path.join(dataDir, "main_bod_cod_pixels.kml");
const kmlText = fs.readFileSync(kmlPath, "utf8");
const parsed = parseBodCodPixelKml(kmlText);
if (parsed.pixels.length < 50) throw new Error(`Only ${parsed.pixels.length} valid BOD/COD pixels — refusing to rank`);
const ranked = rankHotspots(parsed.pixels);

const LAYERS = {
  eutrophication: { label: "Eutrophication", endpoint: "/api/eutrophication" },
  nitrogen: { label: "Nitrogen risk", endpoint: "/api/nitrogen" },
  coliform: { label: "Coliform", endpoint: "/api/coliform" },
};

const layerMeta = {};
const rasters = {};
for (const [id, def] of Object.entries(LAYERS)) {
  const j = path.join(inputsDir, `${id}.json`);
  const k = path.join(inputsDir, `${id}.kml`);
  if (!fs.existsSync(j) || !fs.existsSync(k)) {
    layerMeta[id] = {
      available: false,
      endpoint: def.endpoint,
      reason: "No JalNetra response stored for this AOI (endpoint timed out / not fetched). Hotspots show N/A.",
    };
    continue;
  }
  const meta = JSON.parse(fs.readFileSync(j, "utf8"));
  const raster = readGroundOverlay(fs.readFileSync(k, "utf8"));
  const classes = (meta.categories || []).map((c) => ({ id: c.id, name: c.name, color: c.color, range: c.range || null }));
  rasters[id] = { ...raster, classes };
  const apiAreas = Object.fromEntries((meta.categories || []).map((c) => [c.id, c.area_ha ?? 0]));
  const rasterAreas = classAreasHa(rasters[id]);
  layerMeta[id] = {
    available: true,
    endpoint: def.endpoint,
    title: meta.title || def.label,
    sensor: meta.scene_selection?.sensor || "Sentinel-2",
    imageDate: meta.scene_selection?.selected_date || meta.latest_sentinel2_date || null,
    resolutionM: meta.resolution_m ?? null,
    classifiedWaterAreaHa: meta.classified_water_area_ha ?? null,
    analysisAreaHa: meta.analysis_area_ha ?? null,
    classes,
    disclaimer: meta.disclaimer || null,
    sampling: `worst class within ${CLASS_RADIUS_M} m of the hotspot pixel; null when no classified pixel is inside that radius`,
    file: `pollution-inputs/${id}.kml`,
    paletteMatching: {
      method: "hue match: JalNetra PNG palette differs from the published legend hex values",
      apiAreaHa: apiAreas,
      rasterAreaHa: rasterAreas,
      areaOrderingAgrees: sameAreaOrdering(apiAreas, rasterAreas),
    },
  };
}

const hotspots = ranked.hotspots.map((h) => {
  const out = roundHotspot(h);
  for (const id of Object.keys(LAYERS)) {
    out[id] = rasters[id] ? classifyAtPoint(rasters[id], h.lon, h.lat, CLASS_RADIUS_M) : null;
  }
  out.dataQuality = {
    bodCod: "satellite-derived estimate (Landsat via JalNetra main-bod-cod), not a laboratory measurement",
    classifications: Object.fromEntries(
      Object.keys(LAYERS).map((id) => [
        id,
        !layerMeta[id].available ? "unavailable" : out[id] ? "classified (Sentinel-2 relative class)" : "no classified pixel within radius",
      ]),
    ),
  };
  return out;
});

const lons = parsed.pixels.map((p) => p.lon);
const lats = parsed.pixels.map((p) => p.lat);
const result = {
  river: "Mithi",
  generated: new Date().toISOString(),
  method: {
    summary:
      "Rank = relative organic load. Each BOD/COD pixel scores mean(percentile of BOD, percentile of COD) within the Mithi pixel set; pixels at/above the minimum score within the link distance form a hotspot; hotspots are ranked by peak score, then max BOD, then max COD. Eutrophication, nitrogen and coliform classes are displayed as context and are NOT part of the score.",
    scoreName: RANKING.scoreName,
    minScore: RANKING.minScore,
    linkDistanceM: RANKING.linkM,
    maxHotspots: RANKING.maxHotspots,
    weights: null,
    weightsNote: "No weighted blend: Mithi has no data/methodology supporting class weights.",
    tssUsed: false,
    classRadiusM: CLASS_RADIUS_M,
    caveats: [
      "Percentiles are relative to Mithi only; they are not regulatory (CPCB) classes.",
      "BOD/COD pixels carry no observation date in the source file.",
      "Class rasters are dated Sentinel-2 scenes and may not match the BOD/COD date.",
    ],
  },
  sources: {
    bodCod: {
      file: "main_bod_cod_pixels.kml",
      product: "JalNetra POST /api/main-bod-cod (Landsat)",
      units: { bod: "mg/L", cod: "mg/L" },
      crs: "EPSG:4326 (lon, lat)",
      observationDate: null,
      observationDateNote: "Not embedded in the file. The history snapshot window 21-10-2026 to 18-11-2026 is the API request window, not a pixel date.",
      pixelCount: parsed.pixels.length,
      rejected: parsed.rejected,
      placemarks: parsed.total,
    },
    classifications: layerMeta,
  },
  studyBounds: {
    west: Math.min(...lons),
    east: Math.max(...lons),
    south: Math.min(...lats),
    north: Math.max(...lats),
  },
  scoredPixelCount: ranked.scoredPixelCount,
  highScorePixelCount: ranked.highPixelCount,
  candidateCount: ranked.candidateCount,
  hotspots,
};

const outFile = path.join(dataDir, "pollution_hotspots.json");
fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + "\n");
console.log(
  `wrote ${path.relative(root, outFile)}: ${hotspots.length} hotspots of ${ranked.candidateCount} candidates ` +
    `(${parsed.pixels.length} pixels, rejected ${JSON.stringify(parsed.rejected)})`,
);
for (const h of hotspots) {
  console.log(
    `#${h.rank} ${h.lat.toFixed(5)},${h.lon.toFixed(5)} score ${h.peakScore} BOD ${h.maxBod} COD ${h.maxCod} px ${h.pixelCount} ` +
      Object.keys(LAYERS).map((k) => `${k}:${h[k]?.classLabel ?? "N/A"}`).join(" "),
  );
}
