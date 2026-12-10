import * as THREE from "three";
import { lonLatToLocal } from "../geo/geoReference.js";
import { SURFACE_Y } from "./river.js";
import { terrainHeightAt } from "./terrain.js";

const MITHI_AOI = {
  south: 19.04224117042548,
  west: 72.8320466806626,
  north: 19.09091346209137,
  east: 72.88733709533764,
};

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const OVERPASS_QUERY = `[out:json][timeout:25];
way["highway"]["name"](${MITHI_AOI.south},${MITHI_AOI.west},${MITHI_AOI.north},${MITHI_AOI.east});
out body;
>;
out skel qt;`;

const MAX_RIVER_DIST_M = 700;
const MIN_REPEAT_DIST_M = 220;
const MAX_CAMERA_VIEW_DIST_M = 1200;

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function paintCalloutCanvas(canvas, name, subtitle = "") {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const label = String(name).slice(0, 34);
  ctx.font = "700 42px Inter, system-ui, sans-serif";
  const nameW = ctx.measureText(label).width;
  let subW = 0;
  if (subtitle) {
    ctx.font = "600 26px Inter, system-ui, sans-serif";
    subW = ctx.measureText(subtitle).width;
  }
  const tw = Math.min(canvas.width - 40, Math.max(nameW, subW) + 56);
  const bh = subtitle ? 98 : 68;
  const bx = (canvas.width - tw) / 2;
  const by = 14;

  // Thin leader line + anchor dot
  ctx.strokeStyle = "rgba(248, 250, 252, 0.8)";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(canvas.width / 2, by + bh);
  ctx.lineTo(canvas.width / 2, canvas.height - 10);
  ctx.stroke();

  ctx.fillStyle = "#FFFFFF";
  ctx.beginPath();
  ctx.arc(canvas.width / 2, canvas.height - 10, 5, 0, Math.PI * 2);
  ctx.fill();

  roundRect(ctx, bx, by, tw, bh, 14);
  ctx.fillStyle = "rgba(15, 23, 42, 0.90)";
  ctx.fill();
  ctx.strokeStyle = "rgba(248, 250, 252, 0.42)";
  ctx.lineWidth = 2.5;
  roundRect(ctx, bx, by, tw, bh, 14);
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "700 42px Inter, system-ui, sans-serif";
  ctx.fillText(label, canvas.width / 2, subtitle ? by + 34 : by + bh / 2);

  if (subtitle) {
    ctx.fillStyle = "rgba(226, 232, 240, 0.95)";
    ctx.font = "600 26px Inter, system-ui, sans-serif";
    ctx.fillText(subtitle, canvas.width / 2, by + 72);
  }
}

function makeRoadCallout(name, subtitle = "", width = 768, height = 140) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  paintCalloutCanvas(canvas, name, subtitle);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;

  const spr = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: tex,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      sizeAttenuation: true,
    }),
  );
  spr.userData.canvas = canvas;
  spr.center.set(0.5, 0);
  spr.renderOrder = 52;
  spr.frustumCulled = false;
  spr.visible = false;
  return spr;
}

async function fetchOverpassRoads() {
  const res = await fetch(OVERPASS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
    body: `data=${encodeURIComponent(OVERPASS_QUERY)}`,
  });
  if (!res.ok) throw new Error(`Overpass HTTP ${res.status}`);
  const data = await res.json();
  const nodes = new Map();
  for (const el of data?.elements || []) {
    if (el.type === "node" && Number.isFinite(el.lat) && Number.isFinite(el.lon)) {
      nodes.set(el.id, { lat: el.lat, lon: el.lon });
    }
  }
  const roads = [];
  for (const el of data?.elements || []) {
    if (el.type !== "way" || !Array.isArray(el.nodes)) continue;
    const name = String(el.tags?.["name:en"] || el.tags?.name || "").trim();
    if (!name || /^unnamed\b/i.test(name)) continue;
    const coords = [];
    for (const nid of el.nodes) {
      const n = nodes.get(nid);
      if (n) coords.push([n.lon, n.lat]);
    }
    if (coords.length >= 2) {
      const first = coords[0];
      const last = coords[coords.length - 1];
      roads.push({
        name,
        start: { lon: first[0], lat: first[1] },
        end: { lon: last[0], lat: last[1] },
        coords,
      });
    }
  }
  return roads;
}

async function fetchFallbackGeoJsonRoads() {
  for (const url of ["/data/roads.geojson", "/data/osm_roads.geojson"]) {
    try {
      const res = await fetch(url, { cache: "force-cache" });
      if (!res.ok) continue;
      const gj = await res.json();
      const roads = [];
      for (const f of gj?.features || []) {
        const p = f?.properties || {};
        const name = String(p["name:en"] || p.name || "").trim();
        if (!name || /^unnamed\b/i.test(name)) continue;
        const geom = f.geometry;
        const lines =
          geom?.type === "LineString"
            ? [geom.coordinates]
            : geom?.type === "MultiLineString"
              ? geom.coordinates
              : [];
        for (const coords of lines) {
          if (Array.isArray(coords) && coords.length >= 2) {
            const first = coords[0];
            const last = coords[coords.length - 1];
            roads.push({
              name,
              start: { lon: Number(first[0]), lat: Number(first[1]) },
              end: { lon: Number(last[0]), lat: Number(last[1]) },
              coords,
            });
          }
        }
      }
      if (roads.length) return roads;
    } catch {
      /* try next */
    }
  }
  return [];
}

function minRiverDistSq(x, z, stations) {
  let minD2 = Infinity;
  for (let s = 0; s < stations.length; s += 2) {
    const dx = x - stations[s].x;
    const dz = z - stations[s].z;
    const d2 = dx * dx + dz * dz;
    if (d2 < minD2) minD2 = d2;
  }
  return minD2;
}

/**
 * Real-world road network labels within 300m of the Mithi River + camera-facing 400m visibility + segment hover.
 */
export function createNearRiverRoadLabels(scene, dataset) {
  const group = new THREE.Group();
  group.name = "nearRiverRoadLabels";
  scene.add(group);

  /** @type {{ name: string, start: {lon:number,lat:number}, end: {lon:number,lat:number}, x: number, z: number, sprite: THREE.Sprite }[]} */
  const items = [];
  /** @type {{ name: string, start: {lon:number,lat:number}, end: {lon:number,lat:number}, distanceToRiverM: number, points3D: {x:number,y:number,z:number,lon:number,lat:number}[] }[]} */
  const roadPolylines = [];
  const stations = dataset?.corridor?.stations || [];

  const hoverSprite = makeRoadCallout("", "", 860, 176);
  hoverSprite.visible = false;
  hoverSprite.renderOrder = 60;
  group.add(hoverSprite);
  let lastHoverKey = "";

  const camDir = new THREE.Vector3();

  (async () => {
    let roads = [];
    try {
      roads = await fetchOverpassRoads();
    } catch {
      roads = [];
    }
    if (!roads.length) {
      roads = await fetchFallbackGeoJsonRoads();
    }
    if (!roads.length) return;

    const maxRiverD2 = MAX_RIVER_DIST_M * MAX_RIVER_DIST_M;
    /** @type {Map<string, { x: number, z: number }[]>} */
    const placedByName = new Map();

    for (const r of roads) {
      const points3D = [];
      let minRoadRiverD2 = Infinity;
      for (const c of r.coords) {
        const lon = Number(c?.[0]);
        const lat = Number(c?.[1]);
        if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
        const w = lonLatToLocal(lon, lat);
        const d2 = stations.length ? minRiverDistSq(w.x, w.z, stations) : 0;
        if (d2 < minRoadRiverD2) minRoadRiverD2 = d2;
        if (d2 <= maxRiverD2) {
          const ty = terrainHeightAt(w.x, w.z, stations);
          const y = Number.isFinite(ty) ? ty + 16 : SURFACE_Y + 16;
          points3D.push({ x: w.x, y, z: w.z, lon, lat });
        }
      }
      if (points3D.length < 2) continue;

      roadPolylines.push({
        name: r.name,
        start: r.start,
        end: r.end,
        distanceToRiverM: Math.sqrt(minRoadRiverD2),
        points3D,
      });

      const list = placedByName.get(r.name) || [];
      for (const pt of points3D) {
        const tooClose = list.some(
          (p) => (p.x - pt.x) ** 2 + (p.z - pt.z) ** 2 < MIN_REPEAT_DIST_M ** 2,
        );
        if (tooClose) continue;
        list.push({ x: pt.x, z: pt.z });
        const sprite = makeRoadCallout(r.name, "", 768, 140);
        sprite.position.set(pt.x, pt.y, pt.z);
        group.add(sprite);
        items.push({ name: r.name, start: r.start, end: r.end, x: pt.x, z: pt.z, sprite });
      }
      placedByName.set(r.name, list);
    }
  })();

  function findNearestRiverRoad(x, z, maxHoverDistM = 28) {
    let best = null;
    let bestD2 = maxHoverDistM * maxHoverDistM;
    for (const r of roadPolylines) {
      const pts = r.points3D;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const len2 = abx * abx + abz * abz;
        let t = len2 > 1e-6 ? ((x - a.x) * abx + (z - a.z) * abz) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const px = a.x + t * abx;
        const pz = a.z + t * abz;
        const py = a.y + t * (b.y - a.y);
        const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
        if (d2 < bestD2) {
          bestD2 = d2;
          const lat = a.lat + t * (b.lat - a.lat);
          const lng = a.lon + t * (b.lon - a.lon);
          best = {
            name: r.name,
            lat,
            lng,
            start: r.start,
            end: r.end,
            distanceToRiverM: r.distanceToRiverM,
            point: { x: px, y: py, z: pz },
          };
        }
      }
    }
    return best;
  }

  function setHoverPoint(x, z) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      hoverSprite.visible = false;
      return null;
    }
    const hit = findNearestRiverRoad(x, z, 28);
    if (!hit) {
      hoverSprite.visible = false;
      return null;
    }
    const coordStr = `${hit.lat.toFixed(6)}° N, ${hit.lng.toFixed(6)}° E`;
    const key = `${hit.name}|${coordStr}`;
    if (key !== lastHoverKey) {
      lastHoverKey = key;
      paintCalloutCanvas(hoverSprite.userData.canvas, hit.name, coordStr);
      hoverSprite.material.map.needsUpdate = true;
    }
    hoverSprite.position.set(hit.point.x, hit.point.y + 1.5, hit.point.z);
    hoverSprite.visible = true;
    return hit;
  }

  function update(camera) {
    if (!camera) return;
    const cx = camera.position.x;
    const cz = camera.position.z;

    for (const item of items) {
      item.sprite.visible = true;
      const dist = Math.hypot(item.x - cx, item.z - cz);
      const s = THREE.MathUtils.clamp(dist * 0.05, 12, 32);
      item.sprite.scale.set(s * 2.8, s * 0.52, 1);
    }

    if (hoverSprite.visible) {
      const dist = Math.hypot(cx - hoverSprite.position.x, cz - hoverSprite.position.z);
      const s = THREE.MathUtils.clamp(dist * 0.065, 14, 32);
      hoverSprite.scale.set(s * 2.8, s * 0.58, 1);
    }
  }

  if (typeof window !== "undefined") {
    window.__MM_ROAD_AT__ = findNearestRiverRoad;
  }

  return { group, update, findRoadAt: findNearestRiverRoad, findNearestRiverRoad, setHoverPoint };
}
