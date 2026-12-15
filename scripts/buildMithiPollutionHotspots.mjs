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
  rankByComposite,
  compositeScore,
  classSeverity,
  typicalSeverity,
  roundHotspot,
  classifyAtPoint,
  classAreasHa,
  sameAreaOrdering,
  metersBetween,
  hotspotId,
} from "../src/eye/services/pollutionHotspots/hotspotModel.js";
import { readGroundOverlay } from "./lib/pngDecode.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = path.join(root, "public/data/mithi");
const inputsDir = path.join(dataDir, "pollution-inputs");
// Class rasters are Sentinel-2 open-water masks (~22 ha). 150 m keeps the same river stretch
// while covering enough BOD/COD peaks that every hotspot can carry all 5 labels.
const CLASS_RADIUS_M = 150;
/** Every published hotspot must have BOD + COD + eutrophication + nitrogen + coliform. */
const REQUIRED_CLASS_LAYERS = ["eutrophication", "nitrogen", "coliform"];

const kmlPath = path.join(dataDir, "main_bod_cod_pixels.kml");
const kmlText = fs.readFileSync(kmlPath, "utf8");
const parsed = parseBodCodPixelKml(kmlText);
if (parsed.pixels.length < 50) throw new Error(`Only ${parsed.pixels.length} valid BOD/COD pixels — refusing to rank`);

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
    classAreasHa: apiAreas,
    disclaimer: meta.disclaimer || null,
    sampling: `worst class within ${CLASS_RADIUS_M} m of the hotspot pixel; hotspot sites require all class layers`,
    file: `pollution-inputs/${id}.kml`,
    paletteMatching: {
      method: "hue match: JalNetra PNG palette differs from the published legend hex values",
      apiAreaHa: apiAreas,
      rasterAreaHa: rasterAreas,
      areaOrderingAgrees: sameAreaOrdering(apiAreas, rasterAreas),
    },
  };
}

const missingLayers = REQUIRED_CLASS_LAYERS.filter((id) => !rasters[id]);
if (missingLayers.length) {
  throw new Error(`Cannot require full 5-label hotspots — missing class rasters: ${missingLayers.join(", ")}`);
}

function hasAllClassLabels(lon, lat, radiusM = CLASS_RADIUS_M) {
  return REQUIRED_CLASS_LAYERS.every((id) => !!classifyAtPoint(rasters[id], lon, lat, radiusM));
}

const fullLabelPixels = parsed.pixels.filter((p) => hasAllClassLabels(p.lon, p.lat));
if (fullLabelPixels.length < 50) {
  throw new Error(
    `Only ${fullLabelPixels.length} BOD/COD pixels carry all class labels within ${CLASS_RADIUS_M} m — refusing to rank`,
  );
}

// Rank organic peaks on the full BOD/COD set, then snap each peak onto the nearest
// full-label pixel so every published site keeps BOD/COD/eutrophication/nitrogen/coliform.
const ranked = rankHotspots(parsed.pixels, {
  minScore: RANKING.candidateMinScore,
  maxHotspots: Math.max(RANKING.candidatePool, RANKING.maxHotspots * 4),
});

/** @param {{ lon:number, lat:number }} peak */
function snapToFullLabelPixel(peak, maxSnapM = Math.max(CLASS_RADIUS_M, RANKING.linkM * 2)) {
  if (hasAllClassLabels(peak.lon, peak.lat)) {
    const hit = parsed.pixels.find((p) => p.lon === peak.lon && p.lat === peak.lat) || peak;
    return { pixel: hit, snapM: 0 };
  }
  let best = null;
  let bestD = Infinity;
  for (const p of fullLabelPixels) {
    const d = metersBetween(peak.lon, peak.lat, p.lon, p.lat);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  if (!best || bestD > maxSnapM) return null;
  return { pixel: best, snapM: bestD };
}

const candidates = [];
const usedAnchors = new Set();
for (const h of ranked.hotspots) {
  const snap = snapToFullLabelPixel(h);
  if (!snap) continue;
  const anchor = snap.pixel;
  const key = hotspotId(anchor.lon, anchor.lat);
  if (usedAnchors.has(key)) continue;
  usedAnchors.add(key);

  const out = roundHotspot({
    ...h,
    id: key,
    lat: anchor.lat,
    lon: anchor.lon,
    // Keep cluster organic stats; marker sits on the full-label anchor pixel.
    maxBod: Math.max(h.maxBod, anchor.bod),
    maxCod: Math.max(h.maxCod, anchor.cod),
  });
  out.snapDistanceM = Math.round(snap.snapM * 10) / 10;
  for (const id of Object.keys(LAYERS)) {
    out[id] = rasters[id] ? classifyAtPoint(rasters[id], out.lon, out.lat, CLASS_RADIUS_M) : null;
    if (out[id]) out[id].severity = classSeverity(out[id].classId, rasters[id].classes);
  }
  const typical = Object.fromEntries(
    Object.keys(LAYERS).map((id) => [
      id,
      layerMeta[id].available
        ? typicalSeverity(layerMeta[id].classes.map((c) => ({ ...c, area_ha: layerMeta[id].classAreasHa?.[c.id] })))
        : null,
    ]),
  );
  const comp = compositeScore({
    organic: h.peakScore,
    eutrophication: out.eutrophication?.severity,
    nitrogen: out.nitrogen?.severity,
    coliform: out.coliform?.severity,
  }, typical);
  out.compositeScore = comp.score == null ? null : Math.round(comp.score * 10000) / 10000;
  out.componentScores = {
    organic: Math.round(h.peakScore * 10000) / 10000,
    eutrophication: out.eutrophication?.severity ?? null,
    nitrogen: out.nitrogen?.severity ?? null,
    coliform: out.coliform?.severity ?? null,
  };
  out.componentsUsed = comp.used;
  out.componentsImputed = comp.imputed;
  out.componentsMissing = comp.missing;
  out.labelsComplete = REQUIRED_CLASS_LAYERS.every((id) => !!out[id]) && Number.isFinite(out.maxBod) && Number.isFinite(out.maxCod);
  if (out.labelsComplete) candidates.push(out);
}

const complete = candidates;
if (complete.length < RANKING.maxHotspots) {
  throw new Error(
    `Only ${complete.length} full-label hotspot candidates (need ${RANKING.maxHotspots}). Expand class radius or refresh KMLs.`,
  );
}

const hotspots = rankByComposite(complete, RANKING.maxHotspots).map((out) => {
  out.dataQuality = {
    bodCod: "satellite-derived estimate (Landsat via JalNetra main-bod-cod), not a laboratory measurement",
    classifications: Object.fromEntries(
      Object.keys(LAYERS).map((id) => [
        id,
        !layerMeta[id].available ? "unavailable" : out[id] ? "classified (Sentinel-2 relative class)" : "no classified pixel within radius",
      ]),
    ),
    labelsRequired: ["bod", "cod", ...REQUIRED_CLASS_LAYERS],
    labelsComplete: true,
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
      "Hotspot sites are picked only where all 5 labels exist: BOD, COD, eutrophication, nitrogen, and coliform. Organic load = mean(percentile of BOD, percentile of COD) on that full-label pixel set; clusters of high-score pixels become candidates. Each site carries class severities from eutrophication / nitrogen / coliform. Composite = equal-weight mean of organic + the three class severities. Ranked by composite, then organic load, then max BOD, then max COD. Severity: Extreme >= 0.85, High >= 0.70, Moderate >= 0.50, else Low.",
    scoreName: RANKING.scoreName,
    minScore: RANKING.minScore,
    linkDistanceM: RANKING.linkM,
    maxHotspots: RANKING.maxHotspots,
    candidateMinScore: RANKING.candidateMinScore,
    weights: "equal",
    weightsNote: "Equal weights: Mithi has no data/methodology supporting unequal class weights.",
    severityBands: { extreme: 0.85, high: 0.7, moderate: 0.5 },
    tssUsed: false,
    classRadiusM: CLASS_RADIUS_M,
    requireAllLabels: true,
    requiredLabels: ["bod", "cod", ...REQUIRED_CLASS_LAYERS],
    fullLabelPixelCount: fullLabelPixels.length,
    caveats: [
      "Percentiles are relative to Mithi only; they are not regulatory (CPCB) classes.",
      "BOD/COD pixels carry no observation date in the source file.",
      "Class rasters are dated Sentinel-2 scenes and may not match the BOD/COD date.",
      "Sites outside fully classified open water are excluded so every hotspot shows all 5 labels.",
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
  `wrote ${path.relative(root, outFile)}: ${hotspots.length} full-label hotspots of ${complete.length} complete / ${ranked.candidateCount} organic candidates ` +
    `(${fullLabelPixels.length}/${parsed.pixels.length} full-label pixels, rejected ${JSON.stringify(parsed.rejected)})`,
);
for (const h of hotspots) {
  const missing = REQUIRED_CLASS_LAYERS.filter((k) => !h[k]?.classLabel);
  if (missing.length) throw new Error(`#${h.rank} missing labels: ${missing.join(",")}`);
  console.log(
    `#${h.rank} ${h.lat.toFixed(5)},${h.lon.toFixed(5)} score ${h.peakScore} BOD ${h.maxBod} COD ${h.maxCod} px ${h.pixelCount} ` +
      Object.keys(LAYERS).map((k) => `${k}:${h[k].classLabel}`).join(" "),
  );
}
