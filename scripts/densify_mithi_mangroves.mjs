/**
 * Densify Mithi mangrove / wetland / wood canopy from OSM landuse polygons.
 * Samples tree points only inside mapped polygons (never random scatter).
 * Does NOT cull by the river corridor AOI — mangrove flats sit inside that
 * polygon (BKC G-Block / Sion–Bandra) and must stay fully planted.
 *
 * Writes: public/data/mithi/osm_mithi_trees.json (merged with existing OSM trees)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, "../public/data/mithi");
const CORRIDOR = path.join(DATA, "osm_mithi_corridor.json");
const TREES = path.join(DATA, "osm_mithi_trees.json");

const M_PER_DEG_LAT = 110540;

function mLon(lat) {
  return 111320 * Math.cos((lat * Math.PI) / 180);
}

function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const inter = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
    if (inter) inside = !inside;
  }
  return inside;
}

function polygonAreaM2(coords) {
  if (coords.length < 3) return 0;
  const lat0 = coords.reduce((s, c) => s + c[1], 0) / coords.length;
  const sx = mLon(lat0);
  let a = 0;
  for (let i = 0, j = coords.length - 1; i < coords.length; j = i++) {
    const xi = (coords[i][0] - coords[0][0]) * sx;
    const yi = (coords[i][1] - coords[0][1]) * M_PER_DEG_LAT;
    const xj = (coords[j][0] - coords[0][0]) * sx;
    const yj = (coords[j][1] - coords[0][1]) * M_PER_DEG_LAT;
    a += xj * yi - xi * yj;
  }
  return Math.abs(a) * 0.5;
}

function bbox(coords) {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of coords) {
    minLon = Math.min(minLon, lon);
    minLat = Math.min(minLat, lat);
    maxLon = Math.max(maxLon, lon);
    maxLat = Math.max(maxLat, lat);
  }
  return { minLon, minLat, maxLon, maxLat };
}

function mulberry(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Mapped satellite canopy only — wetland / wood / mangrove / nature parks. */
function isCanopyPoly(lu) {
  const natural = String(lu.natural || "");
  const landuse = String(lu.landuse || "");
  const wetland = String(lu.wetland || "");
  const leisure = String(lu.leisure || "");
  const name = String(lu.name || "");
  if (wetland === "mangrove" || /mangrove/i.test(name)) return true;
  if (natural === "wetland" || natural === "wood" || natural === "scrub") return true;
  if (landuse === "forest" || landuse === "orchard") return true;
  // Maharashtra Nature Park + other real parks/gardens from the Google Earth outline.
  if (leisure === "park" || leisure === "nature_reserve" || leisure === "garden") return true;
  if (/nature park|botanical|forest/i.test(name)) return true;
  // CSIA grass / recreation pads are barren airfield in satellite — do not densify.
  // Perimeter trees come from surveyed OSM nodes / wood / park polygons only.
  return false;
}

/**
 * Density tiers from Google Earth:
 *  - wetland / mangrove (I-Block BKC carpet) → dense
 *  - wood → medium
 *  - Maharashtra Nature Park & large parks → lighter / patchy
 *  - small urban parks / gardens → sparse
 */
function canopyTier(lu) {
  const leisure = String(lu.leisure || "");
  const name = String(lu.name || "");
  const landuse = String(lu.landuse || "");
  if (
    String(lu.wetland || "") === "mangrove" ||
    /mangrove/i.test(name) ||
    lu.natural === "wetland"
  ) {
    return "dense";
  }
  if (lu.natural === "wood" || landuse === "forest" || landuse === "orchard") {
    return "medium";
  }
  if (/nature park|botanical/i.test(name) || leisure === "nature_reserve") {
    return "light";
  }
  if (leisure === "park") return "light";
  if (leisure === "garden") return "sparse";
  // Scrub outside wetland stays medium; CSIA grass is no longer densified.
  if (lu.natural === "scrub") return "medium";
  return "medium";
}

function spacingFor(lu, areaM2) {
  const ha = areaM2 / 10000;
  const wide = ha >= 8;
  const tier = canopyTier(lu);
  if (tier === "dense") return wide ? 3.0 : 2.5;
  if (tier === "medium") return wide ? 4.2 : 3.6;
  if (tier === "light") return wide ? 5.5 : 4.8; // Nature Park — patchy like satellite
  if (tier === "sparse") return 6.5;
  if (tier === "airport") return 14; // CSIA landscaping — open grass between trees
  return 5.0;
}

function maxPtsFor(lu, areaM2) {
  const ha = areaM2 / 10000;
  const tier = canopyTier(lu);
  // stems/ha targets matched to Google Earth openness
  const perHa =
    tier === "dense"
      ? 850
      : tier === "medium"
        ? 420
        : tier === "light"
          ? 260
          : tier === "airport"
            ? 55
            : 160;
  const cap =
    tier === "dense" ? 28000 : tier === "medium" ? 12000 : tier === "airport" ? 1200 : 8000;
  const minPts = tier === "airport" ? 12 : 80;
  return Math.min(cap, Math.max(minPts, Math.ceil(ha * perHa)));
}

function distToRingEdgeM(lon, lat, ring) {
  let best = Infinity;
  const sx = mLon(lat);
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const x0 = ring[j][0];
    const y0 = ring[j][1];
    const x1 = ring[i][0];
    const y1 = ring[i][1];
    const dx = (x1 - x0) * sx;
    const dy = (y1 - y0) * M_PER_DEG_LAT;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(
      0,
      Math.min(1, (((lon - x0) * sx) * dx + ((lat - y0) * M_PER_DEG_LAT) * dy) / len2),
    );
    const px = (x0 + (x1 - x0) * t - lon) * sx;
    const py = (y0 + (y1 - y0) * t - lat) * M_PER_DEG_LAT;
    const d = Math.hypot(px, py);
    if (d < best) best = d;
  }
  return best;
}

function samplePolygon(coords, spacingM, rng, maxPts, opts = {}) {
  const area = polygonAreaM2(coords);
  if (area < 40) return [];
  const target = Math.min(maxPts, Math.max(6, Math.floor(area / (spacingM * spacingM))));
  const box = bbox(coords);
  const edgeOnlyM = Number(opts.edgeOnlyM) > 0 ? Number(opts.edgeOnlyM) : 0;
  const out = [];
  let attempts = 0;
  const maxAttempts = target * (edgeOnlyM ? 120 : 60);
  while (out.length < target && attempts < maxAttempts) {
    attempts++;
    const lon = box.minLon + rng() * (box.maxLon - box.minLon);
    const lat = box.minLat + rng() * (box.maxLat - box.minLat);
    if (!pointInRing(lon, lat, coords)) continue;
    // Large CSIA grass = runway infield — keep trees on the perimeter only.
    if (edgeOnlyM && distToRingEdgeM(lon, lat, coords) > edgeOnlyM) continue;
    out.push({ lon, lat });
  }
  return out;
}

function main() {
  const corridor = JSON.parse(fs.readFileSync(CORRIDOR, "utf8"));
  const existing = fs.existsSync(TREES) ? JSON.parse(fs.readFileSync(TREES, "utf8")) : { trees: [] };
  const rng = mulberry(0x4d1_711);

  // Only keep surveyed OSM tree nodes — rebuild all polygon samples fresh.
  const mapped = (existing.trees || []).filter(
    (t) =>
      Number.isFinite(t.lon) &&
      Number.isFinite(t.lat) &&
      !t.from_mangrove_polygon &&
      t.source !== "OPENSTREETMAP_LANDCOVER_SAMPLE",
  );
  const densified = [];

  const polys = (corridor.landuse || []).filter((lu) => {
    if (!isCanopyPoly(lu)) return false;
    const coords = lu.coordinates || [];
    if (coords.length < 3) return false;
    // Skip tiny playgrounds — keep Nature Park / mangrove / wood only.
    const ha = polygonAreaM2(coords) / 10000;
    const leisure = String(lu.leisure || "");
    if ((leisure === "park" || leisure === "garden") && ha < 0.35 && !/nature|botanical|forest/i.test(lu.name || "")) {
      return false;
    }
    return true;
  });
  let airportSamples = 0;
  for (const lu of polys) {
    const coords = lu.coordinates || [];
    if (coords.length < 3) continue;
    const areaM2 = polygonAreaM2(coords);
    const spacing = spacingFor(lu, areaM2);
    const tier = canopyTier(lu);
    const mangrove = tier === "dense";
    const park = tier === "light" || tier === "sparse";
    const airport = tier === "airport";
    const maxPts = maxPtsFor(lu, areaM2);
    const ha = areaM2 / 10000;
    // Big CSIA grass pads = open airside — trees only along the edge (satellite).
    const edgeOnlyM = airport && ha >= 2.5 ? 28 : 0;
    const samples = samplePolygon(coords, spacing, rng, maxPts, { edgeOnlyM });
    for (const s of samples) {
      if (airport) airportSamples++;
      densified.push({
        id: `canopy_${lu.id}_${densified.length}`,
        lon: s.lon,
        lat: s.lat,
        natural: mangrove ? "wetland" : airport ? "tree" : park ? "wood" : lu.natural || "wood",
        wetland: lu.wetland || (mangrove ? "mangrove" : null),
        landuse: lu.landuse || null,
        leisure: lu.leisure || null,
        name: lu.name || (airport ? "CSIA landscaping" : null),
        genus: mangrove ? "Avicennia" : park || airport ? "Ficus" : null,
        species: mangrove
          ? "Avicennia marina"
          : park || airport
            ? "Ficus benghalensis"
            : null,
        leaf_type: "broadleaved",
        heightM: mangrove
          ? 5 + rng() * 4
          : airport
            ? 7 + rng() * 5
            : park
              ? 8 + rng() * 6
              : 7 + rng() * 5,
        canopyTier: tier,
        from_mangrove_polygon: true,
        from_airport_landscaping: airport,
        polygonId: String(lu.id),
        source: "OPENSTREETMAP_LANDCOVER_SAMPLE",
      });
    }
  }

  // Keep original mapped nodes first; append densified canopy samples.
  const seen = new Set(mapped.map((t) => `${t.lon.toFixed(6)},${t.lat.toFixed(6)}`));
  const merged = [...mapped];
  for (const t of densified) {
    const key = `${t.lon.toFixed(6)},${t.lat.toFixed(6)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(t);
  }

  const payload = {
    metadata: {
      source: "OpenStreetMap + landcover densification inside mapped polygons",
      attribution: "© OpenStreetMap contributors",
      river: "Mithi River, Mumbai, India",
      bounds: corridor.metadata?.bounds || null,
      fetchedAt: new Date().toISOString(),
      counts: {
        mappedTrees: mapped.length,
        densifiedFromPolygons: densified.length,
        airportLandscaping: airportSamples,
        trees: merged.length,
        mangrovePolygons: polys.length,
      },
    },
    trees: merged,
    buildings: [],
    landuse: polys.map((p) => ({
      id: p.id,
      name: p.name || "",
      natural: p.natural,
      landuse: p.landuse,
      leisure: p.leisure || null,
      wetland: p.wetland || null,
      coordinates: p.coordinates,
    })),
  };

  fs.writeFileSync(TREES, JSON.stringify(payload));
  console.info("[mithi-mangroves]", payload.metadata.counts);
}

main();
