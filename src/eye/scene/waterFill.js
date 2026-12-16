import * as THREE from "three";
import { SURFACE_Y } from "./river.js";

/** Keep volume top just under the waving sheet (SURFACE_Y + 0.15) and below dry banks (SURFACE_Y + 0.25). */
const TOP_Y = SURFACE_Y + 0.05;
/** Fallback bed floor when DTM sample is missing — matches deepened carve. */
const DTM_FLOOR_Y = SURFACE_Y - 8.5;

/**
 * Water column under the surface sheet so low-angle views see a filled channel
 * (not empty air above the carved DTM).
 *
 * Prefers live permanent-water surface geometry when provided; otherwise corridor.
 * Bottom of the column follows the DTM (terrain) up to the water surface / water level.
 */
export function createWaterFill(
  _terrainMesh,
  river,
  _dataset,
  _landCover,
  _osmWater,
  liveSurface = null,
  getTerrainY = null,
) {
  const surfGeo = liveSurface?.geometry || river?.mesh?.geometry;
  const bedGeo = liveSurface ? null : river?.bed?.geometry;
  const sAttr = surfGeo?.attributes?.position;
  const index = surfGeo?.index;
  if (!sAttr || !index) return null;

  const sPos = sAttr.array;
  const aAttr = surfGeo?.attributes?.across;
  const aArr = aAttr?.array;
  const depthAttr = surfGeo?.attributes?.aDepth;
  const depthArr = depthAttr?.array;
  const simAttr = surfGeo?.attributes?.aSimulated;
  const simArr = simAttr?.array;
  const bPos = bedGeo?.attributes?.position?.array;
  const idx = index.array;
  const n = sAttr.count;
  if (n < 3 || idx.length < 3) return null;

  const sampleTerrain =
    typeof getTerrainY === "function"
      ? getTerrainY
      : typeof river?.dtmHeightAt === "function"
        ? river.dtmHeightAt
        : null;

  const pos = new Float32Array(n * 6);
  const col = new Float32Array(n * 6);
  const baseTopY = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = sPos[i * 3];
    const z = sPos[i * 3 + 2];
    const acrossV = aArr ? Number(aArr[i]) : 0.5;
    const edgeDrop = Number.isFinite(acrossV) && acrossV < 0.12 ? (1 - acrossV / 0.12) * 0.3 : 0;
    const topY = TOP_Y - edgeDrop;
    baseTopY[i] = topY;

    // Prefer real DTM height so the column fills from bed → water surface.
    let bed = null;
    if (sampleTerrain) {
      const ty = sampleTerrain(x, z);
      if (Number.isFinite(ty)) bed = ty;
    }
    if (!Number.isFinite(bed) && bPos && bPos.length >= (i + 1) * 3) {
      bed = bPos[i * 3 + 1];
    }
    if (!Number.isFinite(bed) && depthArr && Number.isFinite(depthArr[i])) {
      bed = topY - Math.max(0.4, Number(depthArr[i]));
    }
    if (!Number.isFinite(bed)) bed = DTM_FLOOR_Y;

    // Keep a real water column: bed below surface, clamped to carve floor.
    const bot = Math.min(bed, topY - 0.35, DTM_FLOOR_Y + 2.5);
    pos[i * 3] = x;
    pos[i * 3 + 1] = topY;
    pos[i * 3 + 2] = z;
    pos[(n + i) * 3] = x;
    pos[(n + i) * 3 + 1] = bot;
    pos[(n + i) * 3 + 2] = z;
    // Observed (in permanent_water.kml): darker teal. Simulated (outside KML): light blue.
    const sim = simArr ? Number(simArr[i]) > 0.5 : false;
    if (sim) {
      col[i * 3] = 0.55;
      col[i * 3 + 1] = 0.90;
      col[i * 3 + 2] = 0.98;
      col[(n + i) * 3] = 0.40;
      col[(n + i) * 3 + 1] = 0.78;
      col[(n + i) * 3 + 2] = 0.92;
    } else {
      col[i * 3] = 0.08;
      col[i * 3 + 1] = 0.40;
      col[i * 3 + 2] = 0.64;
      col[(n + i) * 3] = 0.04;
      col[(n + i) * 3 + 1] = 0.26;
      col[(n + i) * 3 + 2] = 0.48;
    }
  }

  const tris = [];
  // Bottom + bank walls — top sheet is the live/corridor water surface.
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t];
    const b = idx[t + 1];
    const c = idx[t + 2];
    tris.push(a + n, c + n, b + n);
  }

  const edgeCount = new Map();
  const addEdge = (a, b) => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const e = edgeCount.get(key) || { a, b, count: 0 };
    e.count++;
    edgeCount.set(key, e);
  };
  for (let t = 0; t < idx.length; t += 3) {
    addEdge(idx[t], idx[t + 1]);
    addEdge(idx[t + 1], idx[t + 2]);
    addEdge(idx[t + 2], idx[t]);
  }
  for (const { a, b, count } of edgeCount.values()) {
    if (count !== 1) continue;
    tris.push(a, b, b + n, a, b + n, a + n);
  }

  const simFlags = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const s = simArr && Number(simArr[i]) > 0.5 ? 1 : 0;
    simFlags[i] = s;
    simFlags[n + i] = s;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("aSimulated", new THREE.BufferAttribute(simFlags, 1));
  geo.setIndex(tris);
  geo.computeVertexNormals();

  // Light-blue simulated fill is gated by Layers → Water Animation (uShowSimulated).
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    fog: false,
    side: THREE.DoubleSide,
    uniforms: {
      uOpacity: { value: 0.78 },
      uShowSimulated: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 color;
      attribute float aSimulated;
      varying vec3 vColor;
      varying float vSim;
      void main() {
        vColor = color;
        vSim = aSimulated;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uOpacity;
      uniform float uShowSimulated;
      varying vec3 vColor;
      varying float vSim;
      void main() {
        if (vSim > 0.5 && uShowSimulated < 0.5) discard;
        gl_FragColor = vec4(vColor, uOpacity);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "riverWaterVolume";
  mesh.renderOrder = 2;
  mesh.frustumCulled = false;
  let lastRise = 0;
  mesh.userData.setRise = (rise = 0) => {
    const r = Number.isFinite(Number(rise)) ? Number(rise) : 0;
    if (Math.abs(r - lastRise) < 1e-4) return;
    lastRise = r;
    const posAttr = geo.attributes.position;
    const arr = posAttr.array;
    for (let i = 0; i < n; i++) {
      arr[i * 3 + 1] = baseTopY[i] + r;
    }
    posAttr.needsUpdate = true;
  };
  mesh.userData.setSimulatedVisible = (on) => {
    if (mat.uniforms?.uShowSimulated) mat.uniforms.uShowSimulated.value = on ? 1 : 0;
  };
  console.info("[water-fill] column under water surface (DTM bed → surface)", {
    verts: n,
    tris: tris.length / 3,
    live: !!liveSurface,
    dtm: !!sampleTerrain,
  });
  return mesh;
}
