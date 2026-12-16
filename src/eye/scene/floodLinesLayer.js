import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { lonLatToLocal, localToLonLat } from "../geo/geoReference.js";
import { SURFACE_Y } from "./river.js";
import { terrainHeightAt } from "./terrain.js";

/** Verified DEM flood-line KML (Alert / Warning / Danger bank LineStrings). */
export const FLOOD_LINES_KML_URL = "/data/mithi/mithi_dem_flood_lines.kml";

/** Twin AOI — drop DEM vertices far outside the living Mithi corridor. */
const TWIN_LAT_MIN = 19.041;
const TWIN_LAT_MAX = 19.095;
const TWIN_LON_MIN = 72.832;
const TWIN_LON_MAX = 72.885;

const TIER_STYLE = {
  alert: { color: 0xe6d400, label: "Alert (Yellow)", minBeyondHalfM: 10 },
  warning: { color: 0xff8000, label: "Warning (Orange)", minBeyondHalfM: 28 },
  danger: { color: 0xff0000, label: "Danger (Red)", minBeyondHalfM: 55 },
};

/**
 * DEM-calibrated Mithi flood-zone bank lines for Layers → Flood Lines.
 * Lon/lat from KML → shared geoReference; then registered to the twin corridor
 * so banks sit outside the wet channel (fixes Kalina/Dharavi cut-through).
 */
export function createFloodLinesLayer(dataset) {
  const group = new THREE.Group();
  group.name = "floodLinesLayer";
  group.visible = false;

  const stations = dataset.corridor?.stations || [];
  const isWaterAtLocal = dataset.liveWaterMask?.isWaterAtLocal || null;
  const resolution = new THREE.Vector2(
    Math.max(1, window.innerWidth),
    Math.max(1, window.innerHeight),
  );

  const stats = {
    loaded: false,
    paths: 0,
    vertices: 0,
    tiers: { alert: 0, warning: 0, danger: 0 },
    snapped: 0,
    error: "",
  };

  group.userData.stats = stats;
  group.userData.resolution = resolution;
  group.userData.setResolution = (w, h) => {
    resolution.set(w, h);
    group.traverse((obj) => {
      if (obj.material?.resolution) obj.material.resolution.set(w, h);
    });
  };
  group.userData.setVisible = (on) => {
    group.visible = !!on;
  };
  group.userData.dispose = () => {
    group.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  };

  group.userData.load = async (url = FLOOD_LINES_KML_URL) => {
    try {
      const res = await fetch(`${url}?v=flood-align-2026-12-16`, { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const paths = parseFloodLinePaths(text, stations, isWaterAtLocal);
      clearChildren(group);

      let vertices = 0;
      let snapped = 0;
      const tierCounts = { alert: 0, warning: 0, danger: 0 };

      for (const path of paths) {
        const style = TIER_STYLE[path.tier];
        if (!style) continue;
        snapped += path.snapped || 0;
        const curvePts = path.pts.map((p) => {
          const ty = terrainHeightAt(p.x, p.z, stations);
          const y = Number.isFinite(ty)
            ? Math.max(ty, SURFACE_Y) + 2.2
            : SURFACE_Y + 2.2;
          return new THREE.Vector3(p.x, y, p.z);
        });
        if (curvePts.length < 2) continue;
        vertices += curvePts.length;
        tierCounts[path.tier] += 1;

        group.add(
          makeFatLine(curvePts, {
            color: 0x0a0a0a,
            linewidth: 5.5,
            opacity: 0.45,
            resolution,
            renderOrder: 28,
          }),
        );
        group.add(
          makeFatLine(curvePts, {
            color: style.color,
            linewidth: 2.8,
            opacity: 0.96,
            resolution,
            renderOrder: 29,
          }),
        );
      }

      stats.loaded = true;
      stats.paths = paths.length;
      stats.vertices = vertices;
      stats.tiers = tierCounts;
      stats.snapped = snapped;
      stats.error = "";
      console.info("[flood_lines] ready (corridor-aligned lon/lat)", { ...stats, url });
      return stats;
    } catch (err) {
      stats.loaded = false;
      stats.error = err?.message || String(err);
      console.warn("[flood_lines] load failed", stats.error);
      return stats;
    }
  };

  return group;
}

function clearChildren(group) {
  const kids = [...group.children];
  for (const child of kids) {
    group.remove(child);
    child.traverse?.((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
  }
}

function parseFloodLinePaths(text, stations, isWaterAtLocal) {
  const paths = [];
  const placemarks = [...text.matchAll(/<Placemark[\s\S]*?<\/Placemark>/gi)];
  for (const block of placemarks) {
    const content = block[0];
    if (!/<LineString\b/i.test(content)) continue;
    const nameM = content.match(/<name>\s*([^<]*)\s*<\/name>/i);
    const name = nameM?.[1]?.trim() || "";
    const tier = classifyTier(name);
    if (!tier) continue;
    const side = classifySide(name);
    const coordM = content.match(/<coordinates>([\s\S]*?)<\/coordinates>/i);
    if (!coordM) continue;
    const lonLat = parseCoords(coordM[1]).filter(inTwinAoi);
    if (lonLat.length < 2) continue;

    const local = [];
    for (const c of lonLat) {
      try {
        // Authoritative WGS84 lon/lat → twin local frame (same as river / landmarks).
        const p = lonLatToLocal(c.lon, c.lat);
        local.push({ lon: c.lon, lat: c.lat, x: p.x, z: p.z });
      } catch {
        /* skip if geo ref not ready */
      }
    }
    if (local.length < 2) continue;

    const aligned = alignToCorridor(
      densify(local, 18),
      stations,
      side,
      tier,
      isWaterAtLocal,
    );
    paths.push({
      name,
      tier,
      side,
      pts: aligned.pts,
      snapped: aligned.snapped,
    });
  }
  return paths;
}

function inTwinAoi(c) {
  return (
    c.lat >= TWIN_LAT_MIN &&
    c.lat <= TWIN_LAT_MAX &&
    c.lon >= TWIN_LON_MIN &&
    c.lon <= TWIN_LON_MAX
  );
}

function classifyTier(name) {
  const n = String(name || "").toLowerCase();
  if (n.includes("alert") || n.includes("yellow")) return "alert";
  if (n.includes("warning") || n.includes("orange")) return "warning";
  if (n.includes("danger") || n.includes("red")) return "danger";
  return null;
}

function classifySide(name) {
  const n = String(name || "").toLowerCase();
  if (n.includes("right")) return "right";
  if (n.includes("left")) return "left";
  return "left";
}

function parseCoords(blob) {
  const pts = [];
  for (const tok of String(blob || "").trim().split(/\s+/)) {
    const parts = tok.split(",");
    if (parts.length < 2) continue;
    // KML order is lon,lat[,alt] — never swap.
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    // Mithi sanity (reject swapped lat/lon if someone exported wrong).
    if (lon < 70 || lon > 75 || lat < 17 || lat > 21) continue;
    pts.push({ lon, lat });
  }
  return pts;
}

/**
 * Keep DEM cross-track offset when already outside the wet half-width;
 * push outward when a vertex falls inside the twin channel / water mask
 * so Yellow/Orange/Red sit on the correct bank with true lon/lat intent.
 */
function alignToCorridor(pts, stations, side, tier, isWaterAtLocal) {
  if (!stations?.length) return { pts, snapped: 0 };
  const style = TIER_STYLE[tier] || TIER_STYLE.alert;
  const minBeyond = style.minBeyondHalfM;
  let snapped = 0;
  const out = [];

  for (const p of pts) {
    const st = nearestStation(stations, p.x, p.z);
    if (!st) {
      out.push(p);
      continue;
    }
    const fx = Number(st.flowX);
    const fz = Number(st.flowZ);
    const fl = Math.hypot(fx, fz);
    // Outward bank normal: left of downstream flow = (-fz, fx).
    let nx;
    let nz;
    if (fl > 1e-6) {
      nx = -fz / fl;
      nz = fx / fl;
    } else {
      nx = side === "right" ? 1 : -1;
      nz = 0;
    }
    if (side === "right") {
      nx = -nx;
      nz = -nz;
    }

    const dx = p.x - st.x;
    const dz = p.z - st.z;
    let dist = dx * nx + dz * nz;
    const half = Math.max(10, Number(st.halfWidth) || 28);
    let minDist = half + minBeyond;

    // If still inside live water, walk out until dry (or cap).
    if (typeof isWaterAtLocal === "function" && dist > 0) {
      let guard = 0;
      let test = Math.max(dist, half + 2);
      while (guard++ < 40 && isWaterAtLocal(st.x + nx * test, st.z + nz * test)) {
        test += 6;
      }
      minDist = Math.max(minDist, test);
    }

    if (dist < minDist) {
      dist = minDist;
      snapped += 1;
    }

    const x = st.x + nx * dist;
    const z = st.z + nz * dist;
    let lon = p.lon;
    let lat = p.lat;
    try {
      const ll = localToLonLat(x, z);
      if (Number.isFinite(ll.lon) && Number.isFinite(ll.lat)) {
        lon = ll.lon;
        lat = ll.lat;
      }
    } catch {
      /* keep source lon/lat */
    }

    out.push({ lon, lat, x, z });
  }

  return { pts: out, snapped };
}

function nearestStation(stations, x, z) {
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < stations.length; i++) {
    const s = stations[i];
    if (!Number.isFinite(s?.x) || !Number.isFinite(s?.z)) continue;
    const d = (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

function densify(pts, stepM) {
  if (pts.length < 2) return pts.slice();
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const d = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.floor(d / stepM));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      out.push({
        lon: a.lon + (b.lon - a.lon) * t,
        lat: a.lat + (b.lat - a.lat) * t,
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
      });
    }
  }
  return out;
}

function makeFatLine(points, { color, linewidth, opacity, resolution, renderOrder }) {
  const positions = [];
  for (const p of points) positions.push(p.x, p.y, p.z);
  const geo = new LineGeometry();
  geo.setPositions(positions);
  const mat = new LineMaterial({
    color,
    linewidth,
    transparent: true,
    opacity,
    depthTest: false,
    depthWrite: false,
    worldUnits: false,
    resolution,
  });
  const line = new Line2(geo, mat);
  line.computeLineDistances();
  line.renderOrder = renderOrder;
  line.frustumCulled = false;
  return line;
}
