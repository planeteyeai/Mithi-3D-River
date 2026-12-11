import * as THREE from "three";
import { SURFACE_Y } from "./river.js";
import { terrainHeightAt } from "./terrain.js";
import { lonLatToLocal } from "../geo/geoReference.js";
import { state } from "../state.js";
import { applyDrapeDepth } from "./drapeDepth.js";

/** Configurable lift above sampled terrain / water surface (meters). */
export const GLASSY_WATER_LIFT_M = 0.55;

/**
 * Bathymetry GroundOverlay from src/data/mula_mutha_depth_blueshade_smoothed.kmz
 * (extracted to public/data/bathymetry/). LatLonBox copied from its doc.kml.
 */
export const BATHYMETRY_OVERLAY = {
  url: "/data/bathymetry/mula_mutha_depth_overlay.png",
  legendUrl: "/data/bathymetry/depth_legend.png",
  north: 18.54735962,
  south: 18.52083962,
  east: 73.99281512,
  west: 73.85517512,
  minDepth: 1.53,
  maxDepth: 2.0,
};

/** Mithi depth GroundOverlay from WATER DEPTH MITHI.kml (Light Blue → Dark Navy). */
export const MANDOVI_BATHYMETRY_OVERLAY = {
  url: "/data/mithi/mithi_river_depth_styled_full_overlay.png",
  kmlUrl: "/data/mithi/mula_mutha_river_depth_styled_full.kml",
  legendUrl: "/data/mithi/mithi_river_depth_styled_full.json",
  north: 19.08782672,
  south: 19.04514933,
  east: 72.87929619,
  west: 72.83456075,
  minDepth: 1.5,
  maxDepth: 2.0,
  source: "mula_mutha_river_depth_styled_full.kml",
  provenance: "MAPPED DEPTH · Light Blue–Dark Navy depth 1.5–2.0 m",
  /** Source PNG is already Light Blue → Dark Navy — render original KML colours directly. */
  remapToHydroBlues: false,
  remapToLegendClasses: false,
  sourceIsGyor: true,
  sourceIsKmlPalette: true,
};

/** Legend ramp sampled from the KMZ depth_legend.png, shallow → deep. */
export const BATHYMETRY_RAMP = [
  "#abd5f8", "#95bbe3", "#7d9fcc", "#6582b6", "#4e669f", "#364a89", "#1e2d72", "#06115b",
];

/** Legacy GYOR source ramp (older Mandovi false-colour KMLs). */
export const MANDOVI_DEPTH_RAMP_GYOR = [
  "#00A651", // Shallow (<2.0m)
  "#FFFF00", // Moderate (2.0–4.0m)
  "#FFA500", // Medium-Deep (4.0–6.0m)
  "#FF0000", // Deep (>6.0m)
];

/** Bathymetry class colors — Light Blue → Dark Navy (matching WATER DEPTH MITHI.kml). */
export const MANDOVI_DEPTH_RAMP = [
  "#4FC9F6", // Shallow (<1.5 m)
  "#1D8FE1", // Moderate (1.5–3.0 m)
  "#0A569E", // Medium-Deep (3.0–4.5 m)
  "#002A4E", // Deep (>4.5 m)
];

/** Exact 20-bin source palette from mula_mutha_river_depth_styled_full.kml, shallow to deep. */
export const MITHI_KML_DEPTH_COLORS = [
  "#bff0f8", "#a6e9f2", "#8ce1ee", "#73dae8", "#5dcee8",
  "#4cbeeb", "#3baeEE", "#2a9ef1", "#208fed", "#1d84e0",
  "#1a77d3", "#176bc6", "#1460ba", "#1256ac", "#104ba0",
  "#0e4192", "#0c3886", "#0b3179", "#09296c", "#092260",
];

/** Display palette matching Permanent Water reference (cerulean sheet). */
export const MANDOVI_HYDRO_DISPLAY_RAMP = [
  "#7AD4F0",
  "#5EC8F2",
  "#4AAADC",
  "#3AA0D6",
  "#2B86C0",
  "#1E6EAA",
  "#165F96",
  "#0C4A7A",
];

const PICK_MIN_ALPHA = 77;
const GRID_SEG_X = 280;
const GRID_SEG_Z = 56;

/**
 * Raster bathymetry layer — KMZ image draped just above the river surface.
 * Exposes the same userData API the old depth-zone polygon layer did.
 */
export function createDepthZonesLayer(dataset) {
  const group = new THREE.Group();
  group.name = "depthZones";
  group.visible = false;

  const stations = dataset?.corridor?.stations || [];
  const riverName = String(dataset?.riverName || "").toLowerCase();
  const isMandovi =
    dataset?.isMandovi === true ||
    dataset?.isMulaMutha === false ||
    /mandovi|mandavi|mithi/.test(riverName) ||
    Boolean(dataset?.ringGeo?.[0]?.lat && dataset.ringGeo[0].lat < 17);

  const box = dataset?.depthOverlay || (isMandovi ? MANDOVI_BATHYMETRY_OVERLAY : BATHYMETRY_OVERLAY);
  const ramp = isMandovi ? MANDOVI_DEPTH_RAMP : BATHYMETRY_RAMP;
  // Honour explicit flag — Mithi MNDWI permanent-water overlay is already blue (no false-colour remap).
  const remapHydro =
    typeof box.remapToHydroBlues === "boolean"
      ? box.remapToHydroBlues
      : Boolean(isMandovi && !String(box.source || "").includes("MNDWI"));
  // Mithi bathymetry legend is blue shades — remap source colours into those classes.
  const remapLegend =
    typeof box.remapToLegendClasses === "boolean"
      ? box.remapToLegendClasses
      : Boolean(isMandovi && !remapHydro);
  const sourceIsGyor = box.sourceIsGyor === true;
  // 2 = GYOR source → blue legend; 3 = blue/hydro source → blue legend
  const remapMode = box.sourceIsKmlPalette ? 4 : remapLegend ? (sourceIsGyor ? 2 : 3) : remapHydro ? 1 : 0;

  const geometry = buildDrapedGrid(box, stations);
const texture = new THREE.TextureLoader().load(`${box.url}?v=mithi-source-kml-2026-12-10`, (tex) => {
    pixels = readPixels(tex.image);
  });
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;

  const gyorRamp = MANDOVI_DEPTH_RAMP_GYOR.map((h) => {
    const c = new THREE.Color(h);
    return new THREE.Vector3(c.r, c.g, c.b);
  });
  const srcRamp = sourceIsGyor
    ? gyorRamp
    : MANDOVI_DEPTH_RAMP.map((h) => {
        const c = new THREE.Color(h);
        return new THREE.Vector3(c.r, c.g, c.b);
      });
  const dstRamp = MANDOVI_HYDRO_DISPLAY_RAMP.map((h) => {
    const c = new THREE.Color(h);
    return new THREE.Vector3(c.r, c.g, c.b);
  });
  const legendRamp = (box.sourceIsKmlPalette ? MITHI_KML_DEPTH_COLORS : MANDOVI_DEPTH_RAMP).map((h) => {
    const c = new THREE.Color(h);
    return new THREE.Vector3(c.r, c.g, c.b);
  });

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: texture },
      uOpacity: { value: 1 },
      uReveal: { value: 1 },
      uHighlight: { value: 0 },
      uRemap: { value: remapMode },
      uSrcRamp: { value: srcRamp },
      uDstRamp: { value: dstRamp },
      uLegendRamp: { value: legendRamp },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uOpacity;
      uniform float uReveal;
      uniform float uHighlight;
      uniform float uRemap;
      uniform vec3 uSrcRamp[4];
      uniform vec3 uDstRamp[8];
      uniform vec3 uLegendRamp[20];
      varying vec2 vUv;

      float sourceDepthT(vec3 rgb) {
        float bestT = 0.0;
        float bestD = 1e9;
        for (int s = 0; s <= 64; s++) {
          float t = float(s) / 64.0;
          float f = t * 3.0;
          int k = int(floor(f));
          if (k > 2) k = 2;
          float w = f - float(k);
          vec3 mixc = mix(uSrcRamp[k], uSrcRamp[k + 1], w);
          vec3 d = mixc - rgb;
          float dist = dot(d, d);
          if (dist < bestD) { bestD = dist; bestT = t; }
        }
        return bestT;
      }

      float hydroDepthT(vec3 rgb) {
        float bestT = 0.0;
        float bestD = 1e9;
        for (int s = 0; s <= 64; s++) {
          float t = float(s) / 64.0;
          float f = t * 7.0;
          int k = int(floor(f));
          if (k > 6) k = 6;
          float w = f - float(k);
          vec3 mixc = mix(uDstRamp[k], uDstRamp[k + 1], w);
          vec3 d = mixc - rgb;
          float dist = dot(d, d);
          if (dist < bestD) { bestD = dist; bestT = t; }
        }
        // Fallback: light blue = shallow, dark blue = deep
        float lum = dot(rgb, vec3(0.299, 0.587, 0.114));
        float lumT = 1.0 - smoothstep(0.12, 0.88, lum);
        return mix(lumT, bestT, step(bestD, 0.12));
      }

      float sourceKmlDepthT(vec3 rgb) {
        float bestT = 0.0;
        float bestD = 1e9;
        for (int k = 0; k < 20; k++) {
          vec3 d = uLegendRamp[k] - rgb;
          float dist = dot(d, d);
          if (dist < bestD) { bestD = dist; bestT = (float(k) + 0.5) / 20.0; }
        }
        return bestT;
      }

      vec3 hydroColor(float t) {
        float f = clamp(t, 0.0, 1.0) * 7.0;
        int k = int(floor(f));
        if (k > 6) k = 6;
        float w = f - float(k);
        vec3 col = mix(uDstRamp[k], uDstRamp[k + 1], w);
        col *= mix(1.0, 0.82, smoothstep(0.45, 1.0, t));
        return col;
      }

      // Soft blue ramp — no hard class polygons
      vec3 legendClassColor(float t) {
        if (uRemap > 3.5) {
          int index = int(floor(clamp(t, 0.0, 0.999999) * 20.0));
          return uLegendRamp[index];
        }
        float te = smoothstep(0.0, 1.0, clamp(t, 0.0, 1.0));
        vec3 c = mix(uLegendRamp[0], uLegendRamp[1], smoothstep(0.0, 0.38, te));
        c = mix(c, uLegendRamp[2], smoothstep(0.28, 0.68, te));
        c = mix(c, uLegendRamp[3], smoothstep(0.55, 1.0, te));
        return c;
      }

      void main() {
        vec4 c = texture2D(uMap, vUv);
        float lum = dot(c.rgb, vec3(0.299, 0.587, 0.114));
        // Strictly clip to solid river water pixels (alpha >= 77/255 ≈ 0.30) — never colour banks/land.
        if (c.a < 0.30 || (uRemap > 0.5 && lum < 0.035)) discard;
        float a = clamp((c.a - 0.24) / 0.46, 0.0, 1.0);
        float edge = uReveal * 1.08;
        float mask = 1.0 - smoothstep(edge - 0.08, edge, vUv.x);
        vec3 col = c.rgb;
        if (uRemap > 3.5) {
          float t = sourceKmlDepthT(c.rgb);
          col = legendClassColor(t);
          a = mix(max(a, 0.72), 1.0, smoothstep(0.2, 0.9, t));
        } else if (uRemap > 2.5) {
          // Blue MNDWI intensity → blue depth classes
          float t = hydroDepthT(c.rgb);
          col = legendClassColor(t);
          a = mix(max(a, 0.72), 1.0, smoothstep(0.2, 0.9, t));
        } else if (uRemap > 1.5) {
          // GYOR depth PNG → blue depth classes (match menu)
          float t = sourceDepthT(c.rgb);
          col = legendClassColor(t);
          a = mix(max(a, 0.72), 1.0, smoothstep(0.2, 0.9, t));
        } else if (uRemap > 0.5) {
          float t = sourceDepthT(c.rgb);
          col = hydroColor(t);
          a = mix(max(a, 0.55), 1.0, smoothstep(0.35, 0.95, t));
        }
        col *= (1.0 + uHighlight * 0.25);
        gl_FragColor = vec4(col, a * uOpacity * mask);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  applyDrapeDepth(material);

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = "bathymetryOverlay";
  mesh.renderOrder = 8;
  mesh.frustumCulled = false;
  group.add(mesh);

  const selectRing = new THREE.Mesh(
    new THREE.RingGeometry(4, 6.5, 40),
    new THREE.MeshBasicMaterial({
      color: 0xb8f0ff,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
      depthTest: false,
    }),
  );
  selectRing.rotation.x = -Math.PI / 2;
  selectRing.visible = false;
  selectRing.renderOrder = 10;
  group.add(selectRing);

  /** @type {{ data: Uint8ClampedArray, width: number, height: number } | null} */
  let pixels = null;
  let revealT = 1;

  group.userData.stats = {
    source: isMandovi
      ? (box.source || "src/data/mithi_river_depth.kml — relative water depth")
      : "mula_mutha_depth_blueshade_smoothed.kmz",
    raster: true,
    polygons: 0,
    built: 1,
    classes: ramp.length,
    depthRange: [box.minDepth, box.maxDepth],
    provenance: isMandovi ? "RELATIVE ESTIMATE · mithi_river_depth.kml" : "DERIVED",
    legendRamp: isMandovi ? (box.sourceIsKmlPalette ? MITHI_KML_DEPTH_COLORS.slice() : MANDOVI_DEPTH_RAMP.slice()) : BATHYMETRY_RAMP.slice(),
    remapMode,
    sourceIsGyor,
  };
  group.userData.material = material;
  group.userData.meshes = [mesh];

  group.userData.setVisible = (on) => {
    group.visible = !!on;
  };

  group.userData.setSelected = (feat) => {
    material.uniforms.uHighlight.value = feat ? 1 : 0;
    if (feat) {
      selectRing.visible = true;
      selectRing.position.set(feat.x, waterYAt(feat.x, feat.z, stations) + 0.5, feat.z);
    } else {
      selectRing.visible = false;
    }
  };

  group.userData.playReveal = () => {
    revealT = 0;
    material.uniforms.uReveal.value = 0;
  };

  /** Depth (m) at a local XZ point, read from the KMZ raster colour. */
  group.userData.sampleAt = (x, z) => {
    if (!pixels || !dataset.frame?.toLonLat) return null;
    const { lon, lat } = dataset.frame.toLonLat(x, z);
    const u = (lon - box.west) / (box.east - box.west);
    const v = (box.north - lat) / (box.north - box.south);
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const px = Math.min(pixels.width - 1, Math.floor(u * pixels.width));
    const py = Math.min(pixels.height - 1, Math.floor(v * pixels.height));
    const i = (py * pixels.width + px) * 4;
    const d = pixels.data;
    if (d[i + 3] < PICK_MIN_ALPHA) return null;
    const depth = isMandovi
      ? (box.sourceIsKmlPalette
          ? sourceKmlColorToDepth(d[i], d[i + 1], d[i + 2], box.minDepth, box.maxDepth)
          : sourceIsGyor || remapMode === 2
          ? mandoviColorToDepth(d[i], d[i + 1], d[i + 2], box.minDepth, box.maxDepth)
          : hydroBlueToDepth(d[i], d[i + 1], d[i + 2], box.minDepth, box.maxDepth))
      : colorToDepth(d[i], d[i + 1], d[i + 2], box.minDepth, box.maxDepth);
    return { depth, lon, lat };
  };

  group.userData.update = (dt) => {
    if (!group.visible) return;
    // Render Light Blue → Dark Navy depth overlay crisply like the source KML.
    material.uniforms.uOpacity.value = Math.max(0.82, Math.min(0.96, state.glassyWaterOpacity ?? 0.94));
    if (state.glassyRevealActive || revealT < 1) {
      revealT = Math.min(1, revealT + dt * 0.45);
      material.uniforms.uReveal.value = revealT;
      if (revealT >= 1) state.glassyRevealActive = false;
    }
  };

  console.info("Bathymetry raster layer (KML bins)", group.userData.stats);
  return group;
}

/** Pick the bathymetry depth under a local XZ point. */
export function pickDepthZoneAt(group, x, z) {
  const hit = group?.userData?.sampleAt?.(x, z);
  if (!hit) return null;
  const minDepth = group?.userData?.stats?.depthRange?.[0] ?? 1.5;
  const maxDepth = group?.userData?.stats?.depthRange?.[1] ?? 8.0;
  const src = String(group?.userData?.stats?.source || "");
  const isMandovi =
    src.includes("Sentinel-2") ||
    src.includes("MNDWI") ||
    src.includes("water_depth") ||
    (Array.isArray(group?.userData?.stats?.legendRamp) &&
      (group.userData.stats.legendRamp[0] === "#7AD4F0" ||
        group.userData.stats.legendRamp[0] === "#00A651"));

  if (isMandovi) {
    const d = hit.depth;
    let depthClass = "Shallow (< 1.63 m)";
    let depthMin = 1.5;
    let depthMax = 1.625;
    let color = MANDOVI_DEPTH_RAMP[0];
    if (String(group?.userData?.stats?.source || "").includes("styled_full.kml")) {
      const bin = Math.max(0, Math.min(19, Math.floor((d - minDepth) / 0.025)));
      depthMin = minDepth + bin * 0.025;
      depthMax = Math.min(maxDepth, depthMin + 0.025);
      depthClass = `${depthMin.toFixed(3)}–${depthMax.toFixed(3)} m`;
      color = MITHI_KML_DEPTH_COLORS[bin];
      return {
        id: `bathy-${Math.round(x)}-${Math.round(z)}`,
        name: "Water Depth (source KML)",
        depthClass,
        depthMin,
        depthMax,
        depthMid: hit.depth,
        depthLabel: `${hit.depth.toFixed(3)} m`,
        color,
        x,
        z,
        lon: hit.lon,
        lat: hit.lat,
      };
    } else if (d >= 1.875) {
      depthClass = "Deep (> 1.88 m)";
      depthMin = 1.875;
      depthMax = Math.max(maxDepth, 2.0);
      color = MANDOVI_DEPTH_RAMP[3];
    } else if (d >= 1.75) {
      depthClass = "Medium-Deep (1.75–1.88 m)";
      depthMin = 1.75;
      depthMax = 1.875;
      color = MANDOVI_DEPTH_RAMP[2];
    } else if (d >= 1.625) {
      depthClass = "Moderate (1.63–1.75 m)";
      depthMin = 1.625;
      depthMax = 1.75;
      color = MANDOVI_DEPTH_RAMP[1];
    }
    return {
      id: `bathy-${Math.round(x)}-${Math.round(z)}`,
      name: "Water Depth (Bathymetry)",
      depthClass,
      depthMin,
      depthMax,
      depthMid: hit.depth,
      color,
      x,
      z,
      lon: hit.lon,
      lat: hit.lat,
    };
  }

  const ramp = BATHYMETRY_RAMP;
  const n = ramp.length - 1;
  const step = (maxDepth - minDepth) / n;
  const k = Math.min(n - 1, Math.max(0, Math.floor((hit.depth - minDepth) / step)));
  const lo = minDepth + k * step;
  const hi = lo + step;
  return {
    id: `bathy-${Math.round(x)}-${Math.round(z)}`,
    name: "Bathymetry (KMZ raster)",
    depthClass: `${lo.toFixed(2)}–${hi.toFixed(2)} m`,
    depthMin: lo,
    depthMax: hi,
    depthMid: hit.depth,
    x,
    z,
    lon: hit.lon,
    lat: hit.lat,
  };
}

function buildDrapedGrid(box, stations) {
  const nx = GRID_SEG_X;
  const nz = GRID_SEG_Z;
  const count = (nx + 1) * (nz + 1);
  const pos = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  let p = 0;
  let q = 0;
  for (let j = 0; j <= nz; j++) {
    const v = j / nz;
    const lat = box.south + v * (box.north - box.south);
    for (let i = 0; i <= nx; i++) {
      const u = i / nx;
      const lon = box.west + u * (box.east - box.west);
      const loc = lonLatToLocal(lon, lat);
      pos[p++] = loc.x;
      pos[p++] = waterYAt(loc.x, loc.z, stations);
      pos[p++] = loc.z;
      uv[q++] = u;
      uv[q++] = v;
    }
  }
  const idx = [];
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      const b = a + 1;
      const c = a + nx + 1;
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

function readPixels(image) {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, image.width, image.height);
    return { data, width: image.width, height: image.height };
  } catch (err) {
    console.warn("[bathymetry] pixel read failed", err?.message || err);
    return null;
  }
}

const RAMP_RGB = BATHYMETRY_RAMP.map((h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
]);

/** Project an RGB colour onto the legend ramp → depth in metres. */
function colorToDepth(r, g, b, minDepth, maxDepth) {
  let best = 0;
  let bestD = Infinity;
  const steps = 64;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const f = t * (RAMP_RGB.length - 1);
    const k = Math.min(RAMP_RGB.length - 2, Math.floor(f));
    const w = f - k;
    const c0 = RAMP_RGB[k];
    const c1 = RAMP_RGB[k + 1];
    const dr = c0[0] + (c1[0] - c0[0]) * w - r;
    const dg = c0[1] + (c1[1] - c0[1]) * w - g;
    const db = c0[2] + (c1[2] - c0[2]) * w - b;
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  return minDepth + best * (maxDepth - minDepth);
}

const MANDOVI_RAMP_RGB = MANDOVI_DEPTH_RAMP_GYOR.map((h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
]);

const HYDRO_RAMP_RGB = MANDOVI_HYDRO_DISPLAY_RAMP.map((h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
]);

/** Blue MNDWI / hydro sheet → depth (light=shallow, dark=deep). */
function hydroBlueToDepth(r, g, b, minDepth, maxDepth) {
  let best = 0;
  let bestD = Infinity;
  const steps = 64;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const f = t * (HYDRO_RAMP_RGB.length - 1);
    const k = Math.min(HYDRO_RAMP_RGB.length - 2, Math.floor(f));
    const w = f - k;
    const c0 = HYDRO_RAMP_RGB[k];
    const c1 = HYDRO_RAMP_RGB[k + 1];
    const dr = c0[0] + (c1[0] - c0[0]) * w - r;
    const dg = c0[1] + (c1[1] - c0[1]) * w - g;
    const db = c0[2] + (c1[2] - c0[2]) * w - b;
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const lumT = 1 - Math.min(1, Math.max(0, (lum - 0.12) / 0.76));
  const t = bestD < 0.12 * 255 * 255 ? best : lumT;
  return minDepth + t * (maxDepth - minDepth);
}

function mandoviColorToDepth(r, g, b, minDepth, maxDepth) {
  let best = 0;
  let bestD = Infinity;
  const steps = 64;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const f = t * (MANDOVI_RAMP_RGB.length - 1);
    const k = Math.min(MANDOVI_RAMP_RGB.length - 2, Math.floor(f));
    const w = f - k;
    const c0 = MANDOVI_RAMP_RGB[k];
    const c1 = MANDOVI_RAMP_RGB[k + 1];
    const dr = c0[0] + (c1[0] - c0[0]) * w - r;
    const dg = c0[1] + (c1[1] - c0[1]) * w - g;
    const db = c0[2] + (c1[2] - c0[2]) * w - b;
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) {
      bestD = d;
      best = t;
    }
  }
  return minDepth + best * (maxDepth - minDepth);
}

function sourceKmlColorToDepth(r, g, b, minDepth, maxDepth) {
  let bestT = 0;
  let bestD = Infinity;
  for (let i = 0; i < MITHI_KML_DEPTH_COLORS.length; i++) {
    const hex = MITHI_KML_DEPTH_COLORS[i];
    const cr = parseInt(hex.slice(1, 3), 16);
    const cg = parseInt(hex.slice(3, 5), 16);
    const cb = parseInt(hex.slice(5, 7), 16);
    const d = (cr-r)**2 + (cg-g)**2 + (cb-b)**2;
    if (d < bestD) { bestD = d; bestT = i / 20; }
  }
  return minDepth + Math.min(0.999999, bestT) * (maxDepth - minDepth);
}

function waterYAt(x, z, stations) {
  if (stations?.length) {
    const ty = terrainHeightAt(x, z, stations);
    return Math.max(ty, SURFACE_Y) + GLASSY_WATER_LIFT_M;
  }
  return SURFACE_Y + GLASSY_WATER_LIFT_M;
}
