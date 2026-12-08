/**
 * 2D map tool: 4 clicked points → polygon → silt area analysis (siltAreaAnalysis.js).
 * Scene side only: numbered markers, polygon outline, clipped real silt raster, hotspot markers.
 * Analysis runs once after P4; nothing is computed on pointer move.
 */
import * as THREE from "three";
import { SURFACE_Y } from "./river.js";
import { state } from "../state.js";
import { SILT_CLASS_PERIODS } from "../data/siltPeriods.generated.js";
import { analyzeSiltPolygon } from "./siltAreaAnalysis.js";
import { appendSiltPrism, classifiedRasterCells, decodeSiltClassAlpha, isCurrentSiltRun, revealProgress, createMithiBathymetryIndex, sampleMithiBathymetryDepth } from "./siltModelGeometry.js";

/**
 * Low / Moderate / High / Very High — fraction of the local water column (bed → WSE)
 * filled by silt. Green stays near the bed; red rises from bed almost to the water top.
 */
const SILT_SEVERITY_FACTOR = [0.16, 0.42, 0.72, 0.97];
/** Mithi silt classes: low, moderate, high, and very high. */
const SILT_CLASS_COLORS = [0x00ff00, 0xffff00, 0xffa500, 0xff0000];
const SURFACE_CLEARANCE_M = 0.04;
const RISE_MS = 1400;

function sedimentTopY(bedY, factor) {
  const column = Math.max(0, SURFACE_Y - bedY);
  return Math.max(bedY, Math.min(bedY + column * factor, SURFACE_Y - SURFACE_CLEARANCE_M));
}

const MAX_POINTS = 4;
const POLY_COLOR = 0x00d8ff;
const LINE_Y = SURFACE_Y + 0.1;
const OVERLAY_Y = SURFACE_Y + 0.1;
/** On-screen sizes in CSS pixels (converted to world units per frame). */
const OUTLINE_PX = 1.5;
const MARKER_PX = 6;
const BADGE_PX = 20;
const tmpV = new THREE.Vector3();
const tmpUp = new THREE.Vector3();

function worldPerPixel(camera, at) {
  const h = window.innerHeight || 900;
  if (camera.isOrthographicCamera) return (camera.top - camera.bottom) / (camera.zoom || 1) / h;
  const d = camera.position.distanceTo(at);
  return (2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov || 50) / 2)) / h;
}

/** Flat XZ ribbon along the ring (one quad per edge + square joints). */
function setRibbon(geo, ring, closed, width) {
  const pos = [];
  const idx = [];
  const hw = width / 2;
  const quad = (a, b, c, d) => {
    const i = pos.length / 3;
    pos.push(a.x, LINE_Y, a.z, b.x, LINE_Y, b.z, c.x, LINE_Y, c.z, d.x, LINE_Y, d.z);
    idx.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
  };
  const n = closed ? ring.length : ring.length - 1;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    const len = Math.hypot(q.x - p.x, q.z - p.z) || 1;
    const ox = (-(q.z - p.z) / len) * hw;
    const oz = ((q.x - p.x) / len) * hw;
    quad({ x: p.x + ox, z: p.z + oz }, { x: p.x - ox, z: p.z - oz }, { x: q.x + ox, z: q.z + oz }, { x: q.x - ox, z: q.z - oz });
  }
  for (const p of ring) {
    quad({ x: p.x - hw, z: p.z - hw }, { x: p.x + hw, z: p.z - hw }, { x: p.x - hw, z: p.z + hw }, { x: p.x + hw, z: p.z + hw });
  }
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
}

function getChainageM(x, z) {
  const chainage = window.__MM_SCENE__?.dataset?.chainage;
  if (!chainage || !chainage.length) return 0;
  let best = chainage[0];
  let minD = Infinity;
  for (const pt of chainage) {
    const d = Math.hypot(pt.x - x, pt.z - z);
    if (d < minD) { minD = d; best = pt; }
  }
  return best.meters;
}
function formatStation(meters) {
  const value = Math.max(0, Math.round(Number(meters) || 0));
  return Math.floor(value / 1000) + '+' + String(value % 1000).padStart(3, '0');
}

export function createSiltAreaTool() {
  const group = new THREE.Group();
  group.name = "siltAreaTool";
  group.visible = false;
  group.renderOrder = 45;

  const markerMat = new THREE.MeshBasicMaterial({
    color: POLY_COLOR,
    transparent: true,
    opacity: 0.95,
    depthTest: false,
    depthWrite: false,
  });
  const markerGeo = new THREE.SphereGeometry(1.6, 14, 10);
  const markers = [];
  const labels = [];
  for (let i = 0; i < MAX_POINTS; i++) {
    const m = new THREE.Mesh(markerGeo, markerMat);
    m.visible = false;
    m.renderOrder = 47;
    m.frustumCulled = false;
    const s = makeBadgeSprite(`P${i + 1}`, "#ff4fd8");
    s.visible = false;
    markers.push(m);
    labels.push(s);
    group.add(m, s);
  }

  const edge = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshBasicMaterial({
      color: 0x00d8ff,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    }),
  );
  for (const l of [edge]) {
    l.visible = false;
    l.frustumCulled = false;
    group.add(l);
  }
  edge.renderOrder = 46;
  let outlineRing = [];
  let outlineClosed = false;
  let outlineWpp = 0;
  let lastWpp = 0.5;

  /** @type {THREE.Mesh | null} */
  let overlay = null;
  /** @type {THREE.Mesh | null} */
  let mounds = null;
  const hotspotSprites = [];
  let selectedHotspot = null;

  const hoverMarker = new THREE.Mesh(
    new THREE.SphereGeometry(1.5, 16, 16),
    new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false })
  );
  hoverMarker.visible = false;
  hoverMarker.renderOrder = 50;
  group.add(hoverMarker);

  /** @type {{x:number,z:number}[]} */
  let points = [];
  let active = false;
  let suspended = false;
  let result = null;
  let selectedPeriod = SILT_CLASS_PERIODS[SILT_CLASS_PERIODS.length - 1]?.id || null;
  let runId = 0;
  let meshDiagnostics = null;

  function emit(extra = {}) {
    document.dispatchEvent(new CustomEvent("silt-analysis-change", { detail: { ...snapshot(), ...extra } }));
  }

  function snapshot() {
    return {
      active,
      suspended,
      count: points.length,
      phase: !active ? "off" : points.length < MAX_POINTS ? "select" : result ? "done" : "analyzing",
      points: points.map((p, i) => ({ id: `P${i + 1}`, ...p })),
      result,
      mesh: meshDiagnostics ? { ...meshDiagnostics, visible: !!mounds?.visible, animationProgress: mounds?.userData?.growUniform?.value ?? 0 } : null,
    };
  }

  function rebuildOutline(wpp) {
    outlineWpp = wpp;
    setRibbon(edge.geometry, outlineRing, outlineClosed, OUTLINE_PX * wpp);
  }

  function drawOutline(ring, closed) {
    outlineRing = ring.slice();
    outlineClosed = closed;
    if (ring.length < 2) {
      edge.visible = false;
      return;
    }
    rebuildOutline(lastWpp);
    edge.visible = true;
  }

  function clearOverlay() {
    meshDiagnostics = null;
    try {
      window.__MM_SCENE__?.updateSiltWaterMode?.(false);
    } catch (e) {
      console.warn("Failed to clear water silt mode", e);
    }
    setCutaway(false);
    if (overlay) {
      group.remove(overlay);
      if (mounds) {
        mounds.geometry?.dispose?.();
        mounds.material?.dispose?.();
        mounds = null;
      }
      overlay.traverse?.((child) => {
        child.geometry?.dispose?.();
        if (child.material) {
          child.material.map?.dispose?.();
          child.material.dispose?.();
        }
      });
      overlay = null;
    }
    for (const s of hotspotSprites) {
      group.remove(s);
      s.material.map?.dispose();
      s.material.dispose();
    }
    hotspotSprites.length = 0;
    selectedHotspot = null;
  }

  function getDepthAt(x, z) {
    const dataset = window.__MM_SCENE__?.dataset;
    const index = createMithiBathymetryIndex(dataset);
    return sampleMithiBathymetryDepth(index, x, z);
  }

  function bedSceneY(x, z) {
    const exag = Math.max(1, Number(state.depthExaggeration) || 1);
    const depth = getDepthAt(x, z);
    return depth == null ? null : SURFACE_Y - depth * exag;
  }

  function buildOverlay(clip) {
    try {
      window.__MM_SCENE__?.updateSiltWaterMode?.(true, points);
    } catch (e) {
      console.warn("Failed to update water silt mode", e);
    }
    overlay = new THREE.Group();
    
    const cw = clip.width;
    const ch = clip.height;
    const { nw, ne, sw, se } = clip.corners;
    
    const vPos = [];
    const vColor = [];
    const indices = [];
    
    
    const valid = new Uint8Array(cw * ch);
    const topY = new Float32Array(cw * ch);
    const botY = new Float32Array(cw * ch);
    
    const rawFactor = new Float32Array(cw * ch);
    const rawR = new Float32Array(cw * ch);
    const rawG = new Float32Array(cw * ch);
    const rawB = new Float32Array(cw * ch);
    const ptX = new Float32Array(cw * ch);
    const ptZ = new Float32Array(cw * ch);
    
    const colors = SILT_CLASS_COLORS.map((c) => new THREE.Color(c));
    const defaultColor = new THREE.Color(0x4a4036);
    
    // Pass 1: Extract Data
    for (let iy = 0; iy < ch; iy++) {
      for (let ix = 0; ix < cw; ix++) {
        const k = iy * cw + ix;
        const alpha = clip.data[k * 4 + 3];
        
        const u = cw > 1 ? ix / (cw - 1) : 0;
        const v = ch > 1 ? iy / (ch - 1) : 0;
        
        const x = (1 - v) * ((1 - u) * nw.x + u * ne.x) + v * ((1 - u) * sw.x + u * se.x);
        const z = (1 - v) * ((1 - u) * nw.z + u * ne.z) + v * ((1 - u) * sw.z + u * se.z);
        
        const bedY = bedSceneY(x, z);
        let severity = 0.0;
        let col = defaultColor;
        
        if (alpha >= 200) {
          const clsIdx = Math.round((alpha - 200) / 10);
          if (clsIdx >= 0 && clsIdx <= 3) {
            severity = SILT_SEVERITY_FACTOR[clsIdx];
            col = colors[clsIdx];
            valid[k] = 1;
          }
        }
        
        botY[k] = bedY;
        rawFactor[k] = severity;
        
        rawR[k] = col.r;
        rawG[k] = col.g;
        rawB[k] = col.b;
        
        ptX[k] = x;
        ptZ[k] = z;
      }
    }
    
    // Match Mula–Mutha's soft class transitions while keeping the Mithi
    // classified cells and colors tied to this river's own raster.
    const blurRadius = 2;
    for (let iy = 0; iy < ch; iy++) {
      for (let ix = 0; ix < cw; ix++) {
        const k = iy * cw + ix;
        let sumFactor = 0, sumR = 0, sumG = 0, sumB = 0, weight = 0;
        for (let dy = -blurRadius; dy <= blurRadius; dy++) {
          for (let dx = -blurRadius; dx <= blurRadius; dx++) {
            const nx = ix + dx;
            const ny = iy + dy;
            if (nx >= 0 && nx < cw && ny >= 0 && ny < ch) {
              const nk = ny * cw + nx;
              if (valid[nk]) {
                const w = 1.0 / (1.0 + dx*dx + dy*dy);
                sumFactor += rawFactor[nk] * w;
                sumR += rawR[nk] * w;
                sumG += rawG[nk] * w;
                sumB += rawB[nk] * w;
                weight += w;
              }
            }
          }
        }
        
        // If entirely outside valid region, weight is 0. Keep original.
        const factor = weight > 0 ? sumFactor / weight : rawFactor[k];
        topY[k] = sedimentTopY(botY[k], weight > 0 ? factor : 0) + (weight > 0 ? 0.04 : 0);
        vPos.push(ptX[k], topY[k], ptZ[k]);
        if (weight > 0) vColor.push(sumR / weight, sumG / weight, sumB / weight);
        else vColor.push(rawR[k], rawG[k], rawB[k]);
      }
    }
    
    const offset = cw * ch;
    
    for (let iy = 0; iy < ch; iy++) {
      for (let ix = 0; ix < cw; ix++) {
        const k = iy * cw + ix;
        // Bottom Vertex
        vPos.push(ptX[k], botY[k], ptZ[k]);
        // Darken bottom vertices
        vColor.push(rawR[k] * 0.48, rawG[k] * 0.48, rawB[k] * 0.48);
      }
    }
    
    const isQuadDrawn = (qx, qy) => {
      if (qx < 0 || qx >= cw - 1 || qy < 0 || qy >= ch - 1) return false;
      const k00 = qy * cw + qx;
      const k10 = k00 + 1;
      const k01 = (qy + 1) * cw + qx;
      const k11 = k01 + 1;
      return valid[k00] && valid[k10] && valid[k01] && valid[k11];
    };

    for (let iy = 0; iy < ch - 1; iy++) {
      for (let ix = 0; ix < cw - 1; ix++) {
        if (!isQuadDrawn(ix, iy)) continue;
        
        const k00 = iy * cw + ix;
        const k10 = k00 + 1;
        const k01_idx = (iy + 1) * cw + ix;
        const k11_idx = k01_idx + 1;
        
        // TOP FACES
        indices.push(k00, k01_idx, k10);
        indices.push(k10, k01_idx, k11_idx);
        
        // BOTTOM FACES
        indices.push(offset + k00, offset + k10, offset + k01_idx);
        indices.push(offset + k10, offset + k11_idx, offset + k01_idx);
        
        // WALLS
        if (!isQuadDrawn(ix - 1, iy)) {
          indices.push(k00, offset + k00, k01_idx);
          indices.push(k01_idx, offset + k00, offset + k01_idx);
        }
        if (!isQuadDrawn(ix + 1, iy)) {
          indices.push(k11_idx, offset + k11_idx, k10);
          indices.push(k10, offset + k11_idx, offset + k10);
        }
        if (!isQuadDrawn(ix, iy - 1)) {
          indices.push(k10, offset + k10, k00);
          indices.push(k00, offset + k10, offset + k00);
        }
        if (!isQuadDrawn(ix, iy + 1)) {
          indices.push(k01_idx, offset + k01_idx, k11_idx);
          indices.push(k11_idx, offset + k01_idx, offset + k11_idx);
        }
      }
    }
    
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(vPos, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(vColor, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    
    const nTop = cw * ch;
    const lift = new Float32Array(vPos.length / 3);
    for (let i = 0; i < nTop; i++) lift[i] = Math.max(0, vPos[i * 3 + 1] - botY[i]);

    geo.setAttribute("aLift", new THREE.Float32BufferAttribute(lift, 1));
    const growUniform = { value: 0 };
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      depthTest: true,
      depthWrite: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -8,
      polygonOffsetUnits: -4,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGrow = growUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aLift;\nuniform float uGrow;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed.y -= aLift * (1.0 - uGrow);");
    };
    mat.customProgramCacheKey = () => "mithiSiltColumnGrow";

    mounds = new THREE.Mesh(geo, mat);
    mounds.name = "siltSedimentPrism";
    mounds.frustumCulled = false;
    mounds.renderOrder = 44;
    mounds.userData.growUniform = growUniform;
    mounds.userData.growStart = performance.now();
    overlay.add(mounds);
    
    group.add(overlay);
  }

  /**
   * Soil-heap model: each classified raster cell contributes a silt thickness (severity x water column);
   * the thicknesses are blended into one smooth heightfield so the silt reads as heaped sediment,
   * not stacked bricks. Heaps feather out to the bed at the edges; class colour is kept as a tint
   * on a soil base so the legend still maps to the model.
   */
  function buildSparseOverlay(clip) {
    window.__MM_SCENE__?.updateSiltWaterMode?.(true, points);
    overlay = new THREE.Group();
    const { width: cw, height: ch, corners: { nw, ne, sw, se } } = clip;
    const at = (u, v) => ({
      x: (1 - v) * ((1 - u) * nw.x + u * ne.x) + v * ((1 - u) * sw.x + u * se.x),
      z: (1 - v) * ((1 - u) * nw.z + u * ne.z) + v * ((1 - u) * sw.z + u * se.z),
    });
    const classCounts = [0, 0, 0, 0];
    let skippedMissingBed = 0;
    let classifiedCells = 0;
    const N = cw * ch;
    const H = new Float32Array(N); // silt thickness (m) per cell
    const B = new Float32Array(N); // bed Y per cell
    const hasBed = new Uint8Array(N);
    const C = new Int8Array(N).fill(-1);
    for (const { x, y, classIndex: cls } of classifiedRasterCells(clip.data, cw, ch)) {
      const c = at((x + 0.5) / cw, (y + 0.5) / ch);
      const bed = bedSceneY(c.x, c.z);
      if (bed == null) { skippedMissingBed++; continue; }
      const k = y * cw + x;
      C[k] = cls; B[k] = bed; hasBed[k] = 1;
      H[k] = Math.max(0, sedimentTopY(bed, SILT_SEVERITY_FACTOR[cls]) - bed);
      classCounts[cls]++; classifiedCells++;
    }

    const R = 2; // blend radius in cells
    const SIGMA2 = 2 * 1.15 * 1.15;
    const VW = cw + 1;
    const VH = ch + 1;
    const vy = new Float32Array(VW * VH);
    const vlift = new Float32Array(VW * VH);
    const vcol = new Float32Array(VW * VH * 3);
    const vOn = new Uint8Array(VW * VH);
    const soil = [0.43, 0.30, 0.17];
    const hash = (a, b) => { const t = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return t - Math.floor(t); };
    let maxH = 1e-6;
    const tmp = [];
    for (let j = 0; j < VH; j++) {
      for (let i = 0; i < VW; i++) {
        let wSum = 0, hSum = 0, bSum = 0, bW = 0, near = false;
        const cr = [0, 0, 0];
        let cW = 0;
        for (let dj = -R; dj < R; dj++) {
          for (let di = -R; di < R; di++) {
            const cx = i + di, cy = j + dj;
            if (cx < 0 || cy < 0 || cx >= cw || cy >= ch) continue;
            const d2 = (di + 0.5) ** 2 + (dj + 0.5) ** 2;
            const w = Math.exp(-d2 / SIGMA2);
            const k = cy * cw + cx;
            wSum += w; hSum += w * H[k];
            if (hasBed[k]) {
              bSum += w * B[k]; bW += w;
              if (Math.abs(di + 0.5) <= 1 && Math.abs(dj + 0.5) <= 1) near = true;
              const col = new THREE.Color(SILT_CLASS_COLORS[C[k]]);
              cr[0] += w * H[k] * col.r; cr[1] += w * H[k] * col.g; cr[2] += w * H[k] * col.b; cW += w * H[k];
            }
          }
        }
        const idx = j * VW + i;
        if (!bW || !near && hSum / Math.max(wSum, 1e-6) < 0.02) { tmp.push(0); continue; }
        const bed = bSum / bW;
        // Low-frequency undulation + fine grain so the heap surface isn't a perfect blob.
        const grain = 1 + 0.11 * Math.sin(i * 0.85 + j * 0.35) * Math.cos(j * 0.7 - i * 0.2) + (hash(i, j) - 0.5) * 0.09;
        let h = (hSum / wSum) * 1.45 * grain; // x1.45 restores peak height lost to blurring
        const topY = Math.min(bed + h, SURFACE_Y - SURFACE_CLEARANCE_M);
        h = Math.max(0, topY - bed);
        vy[idx] = bed + h; vlift[idx] = h; vOn[idx] = 1; maxH = Math.max(maxH, h);
        const base = cW > 0 ? [cr[0] / cW, cr[1] / cW, cr[2] / cW] : soil;
        for (let k2 = 0; k2 < 3; k2++) vcol[idx * 3 + k2] = base[k2] * 0.5 + soil[k2] * 0.5;
        tmp.push(1);
      }
    }
    // Soil shading: darker in the hollows, lighter on the crests.
    for (let idx = 0; idx < VW * VH; idx++) {
      if (!vOn[idx]) continue;
      const shade = 0.62 + 0.55 * Math.min(1, vlift[idx] / maxH);
      for (let k2 = 0; k2 < 3; k2++) vcol[idx * 3 + k2] = Math.min(1, vcol[idx * 3 + k2] * shade);
    }

    const positions = [], colors = [], lifts = [], indices = [];
    const remap = new Int32Array(VW * VH).fill(-1);
    for (let j = 0; j < VH; j++) for (let i = 0; i < VW; i++) {
      const idx = j * VW + i;
      if (!vOn[idx]) continue;
      const p = at(i / cw, j / ch);
      remap[idx] = positions.length / 3;
      positions.push(p.x, vy[idx], p.z);
      colors.push(vcol[idx * 3], vcol[idx * 3 + 1], vcol[idx * 3 + 2]);
      lifts.push(vlift[idx]);
    }
    for (let j = 0; j < ch; j++) for (let i = 0; i < cw; i++) {
      const a = remap[j * VW + i], b = remap[j * VW + i + 1], c2 = remap[(j + 1) * VW + i + 1], d = remap[(j + 1) * VW + i];
      if (a < 0 || b < 0 || c2 < 0 || d < 0) continue;
      indices.push(a, c2, b, a, d, c2);
    }
    meshDiagnostics = { width: cw, height: ch, classifiedCells, classCounts, skippedMissingBed, vertexCount: positions.length / 3, indexCount: indices.length, period: result?.source?.classPeriod, style: "soil-heaps" };
    console.info("[silt-model] geometry", meshDiagnostics);
    if (!indices.length) { console.warn("[silt-model] no classified cells with nearby bathymetry", meshDiagnostics); return; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute("aLift", new THREE.Float32BufferAttribute(lifts, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const growUniform = { value: 0 };
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.96, metalness: 0, side: THREE.DoubleSide,
      emissive: new THREE.Color(0x2b1b0d), emissiveIntensity: 0.35,
      polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -4,
    });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGrow = growUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute float aLift;\nuniform float uGrow;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\ntransformed.y -= (1.0 - uGrow) * aLift;");
    };
    mat.customProgramCacheKey = () => "mithiSiltHeapGrow";
    mounds = new THREE.Mesh(geo, mat);
    mounds.name = "siltSedimentPrism";
    mounds.frustumCulled = false;
    mounds.renderOrder = 44;
    mounds.userData.growUniform = growUniform;
    mounds.userData.growStart = performance.now();
    overlay.add(mounds);
    group.add(overlay);
  }

  function buildHotspots(list) {
    for (const h of list) {
      const s = makeBadgeSprite(h.id, h.dominant === "Very High" ? "#E74C3C" : "#F39C12");
      const d = getDepthAt(h.x, h.z);
      const bedY = bedSceneY(h.x,h.z);
      if(d==null||bedY==null){s.material.map?.dispose();s.material.dispose();continue;}

      const clsIdx = ["Low", "Moderate", "High", "Very High"].indexOf(h.dominant);
      const topY = sedimentTopY(bedY, SILT_SEVERITY_FACTOR[Math.max(0, clsIdx)]);
      s.position.set(h.x, topY + 0.3, h.z); // 0.3m visual offset
      s.userData.hotspot = h;
      s.renderOrder = 48;
      hotspotSprites.push(s);
      group.add(s);
    }
  }

  async function runAnalysis() {
    const id = ++runId;
    clearOverlay();
    result = null;
    emit();
    const scene = window.__MM_SCENE__;
    try {
      const res = await analyzeSiltPolygon(points, {
        classPeriod: selectedPeriod,
        volumePeriod: selectedPeriod,
        dataset: scene?.dataset ?? undefined,
      });
      if (!isCurrentSiltRun(id, runId, active)) return;
      result = res;
      drawOutline(res.ring, true);
      if (res.clip) buildSparseOverlay(res.clip);
      console.info("[silt-model] analysis", {period:res.source?.classPeriod,raster:res.raster,insideCells:res.insideCells,classifiedCells:res.validCells,classes:res.classes?.map(c=>({label:c.label,cells:c.cells})),mesh:meshDiagnostics});
      if (res.hotspots?.length) buildHotspots(res.hotspots);

      // Default to underwater cutaway: camera dives into the polygon, prism stays on the bed.
      setCutaway(true);
      document.dispatchEvent(
        new CustomEvent("silt-viz-mode", {
          detail: {
            cutaway: true,
            underwater: true,
            classPeriod: res.source?.classPeriod || null,
            classLabel: res.source?.classification || null,
          },
        }),
      );

      emit();
    } catch (err) {
      if (!isCurrentSiltRun(id, runId, active)) return;
      console.warn("[silt-analysis] failed", err);
      result = { available: false, reason: "Silt dataset unavailable", error: String(err?.message || err) };
      emit();
    }
  }

  function addPoint(x, z) {
    if (!active || suspended || points.length >= MAX_POINTS) return snapshot();
    const i = points.length;
    points.push({ x, z });
    markers[i].position.set(x, LINE_Y, z);
    
    const m = getChainageM(x, z);
    const lbl = `P${i + 1}\nCH ${formatStation(m)}`;
    if (labels[i]) {
      group.remove(labels[i]);
      labels[i].material.map?.dispose();
      labels[i].material.dispose();
    }
    const s = makeBadgeSprite(lbl, "#00d8ff");
    s.position.set(x, LINE_Y + 15, z);
    s.renderOrder = 47;
    labels[i] = s;
    group.add(s);
    
    markers[i].visible = true;
    
    labels[i].visible = true;
    drawOutline(points, false);
    if (points.length === MAX_POINTS) void runAnalysis();
    else emit();
    return snapshot();
  }

  async function setPeriod(periodId) {
    if (points.length !== MAX_POINTS) return snapshot();
    selectedPeriod = String(periodId || "");
    await runAnalysis();
    return snapshot();
  }

  function reset({ silent = false } = {}) {
    runId++;
    points = [];
    result = null;
    meshDiagnostics = null;
    for (const m of markers) m.visible = false;
    for (const l of labels) l.visible = false;
    edge.visible = false;
    outlineRing = [];
    clearOverlay();
    hoverMarker.visible = false;
    if (!silent) emit();
  }

  function syncState() {
    if (active && !suspended) state.active2DAnalysis = "silt";
    else if (state.active2DAnalysis === "silt") state.active2DAnalysis = null;
    group.visible = active && !suspended;
  }

  function setActive(on) {
    const next = !!on;
    active = next;
    suspended = false;
    syncState();
    if (!next) reset({ silent: true });
    emit();
  }

  /** Leaving 2D keeps points/results but hides them; returning to 2D restores the same analysis. */
  function setSuspended(on) {
    const next = !!on && active;
    if (next === suspended) return;
    suspended = next;
    syncState();
    emit();
  }

  /** @param {THREE.Raycaster} raycaster */
  function pickHotspot(raycaster) {
    if (!hotspotSprites.length) return null;
    const hit = raycaster.intersectObjects(hotspotSprites, false)[0];
    return hit ? hit.object.userData.hotspot : null;
  }

  function pickVolume(raycaster) {
    if (!active || suspended || !mounds || !result?.clip) return null;
    const hit = raycaster.intersectObject(mounds, false)[0];
    if (!hit) return null;
    
    // Convert world X,Z to clip texture coordinates
    const clip = result.clip;
    const { nw, se } = clip.corners;
    const tX = (hit.point.x - nw.x) / (se.x - nw.x);
    const tY = (hit.point.z - nw.z) / (se.z - nw.z);
    if (tX < 0 || tX >= 1 || tY < 0 || tY >= 1) return null;
    
    const px = Math.floor(tX * clip.width);
    const py = Math.floor(tY * clip.height);
    const idx = (py * clip.width + px) * 4;
    
    if (clip.data[idx + 3] === 0) return null;
    
    // Mandovi palette: green / yellow / orange / red (also accept encoded alpha class).
    const alpha = clip.data[idx + 3];
    const r = clip.data[idx], g = clip.data[idx + 1], b = clip.data[idx + 2];
    let label = "Unknown";
    let col = "transparent";
    if (alpha >= 200) {
      const clsIdx = Math.round((alpha - 200) / 10);
      const names = ["Low", "Moderate", "High", "Very High"];
      const cols = ["#00FF00", "#FFFF00", "#FFA500", "#FF0000"];
      if (clsIdx >= 0 && clsIdx <= 3) {
        label = names[clsIdx];
        col = cols[clsIdx];
      }
    } else if (r > 200 && g < 80 && b < 80) {
      label = "Very High";
      col = "#FF0000";
    } else if (r > 200 && g > 120 && g < 200 && b < 80) {
      label = "High";
      col = "#FFA500";
    } else if (r > 200 && g > 200 && b < 80) {
      label = "Moderate";
      col = "#FFFF00";
    } else if (g > 180 && r < 80) {
      label = "Low";
      col = "#00FF00";
    } else return null;

    return {
      wx: hit.point.x,
      wz: hit.point.z,
      label,
      color: col
    };
  }

  function selectHotspot(id) {
    selectedHotspot = id || null;
    for (const s of hotspotSprites) {
      s.userData.selected = s.userData.hotspot.id === selectedHotspot;
    }
    const h = result?.hotspots?.find((x) => x.id === selectedHotspot) || null;
    document.dispatchEvent(new CustomEvent("silt-hotspot-select", { detail: h }));
    return h;
  }

  function setHoverMarker(wx, wz) {
    const d = getDepthAt(wx, wz);
    if (d == null) { hoverMarker.visible = false; return; }
    hoverMarker.position.set(wx, Math.min(SURFACE_Y - d + 2.0, SURFACE_Y - 0.2), wz);
    hoverMarker.visible = true;
  }

  function removeHoverMarker() {
    hoverMarker.visible = false;
  }

  /** Mean bathymetry depth (m) inside the selected points — used for underwater camera. */
  function meanSelectionDepth() {
    if (!points.length) return null;
    let sum = 0;
    let count=0;
    for (const p of points) { const depth=getDepthAt(p.x,p.z); if(depth!=null){sum+=depth;count++;} }
    return count ? sum/count : null;
  }

  /**
   * Cutaway / Underwater = dive into the selected polygon.
   * Keeps the silt prism on the real bed→WSE heights (no lift) and places the
   * camera below the water surface so columns are read from inside the water.
   */
  function setCutaway(on) {
    const riverMat = window.__MM_SCENE__?.river?.mesh?.material;
    // Always keep silt at true bed elevation — never float it above water.
    if (overlay) {
      overlay.userData.popupTargetY = 0;
      overlay.userData.popupCurrentY = 0;
      overlay.position.y = 0;
    }
    if (mounds?.material) {
      mounds.material.emissiveIntensity = on ? 0.42 : 0.18;
    }

    if (!on || points.length < 3) {
      if (riverMat) {
        riverMat.clippingPlanes = null;
        riverMat.clipIntersection = false;
      }
      try {
        const renderer = window.__MM_SCENE__?.renderer;
        if (renderer) renderer.localClippingEnabled = false;
      } catch {
        /* ignore */
      }
      // Keep the water-surface hole so Surface mode can still see the prism.
      try {
        if (points.length >= 4) window.__MM_SCENE__?.updateSiltWaterMode?.(true, points);
      } catch {
        /* ignore */
      }
      return;
    }

    // Punch a water hole over the polygon so the underwater prism stays visible.
    const planes = [];
    const { cx, cz } = selectionCenter();
    for (let i = 0; i < points.length; i++) {
      const p1 = points[i];
      const p2 = points[(i + 1) % points.length];
      const dx = p2.x - p1.x;
      const dz = p2.z - p1.z;
      const normal = new THREE.Vector3(-dz, 0, dx).normalize();
      const toCenter = new THREE.Vector3(cx - p1.x, 0, cz - p1.z);
      if (normal.dot(toCenter) > 0) normal.negate();
      planes.push(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, new THREE.Vector3(p1.x, 0, p1.z)));
    }
    if (riverMat) {
      riverMat.clipIntersection = true;
      riverMat.clippingPlanes = planes;
    }
    try {
      const renderer = window.__MM_SCENE__?.renderer;
      if (renderer) renderer.localClippingEnabled = true;
    } catch {
      /* ignore */
    }
    try {
      window.__MM_SCENE__?.updateSiltWaterMode?.(true, points);
    } catch {
      /* ignore */
    }

    diveUnderwaterCamera(cx, cz);
  }

  function selectionCenter() {
    if (!points.length) return { cx: 0, cz: 0, diag: 40 };
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of points) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    return {
      cx: (minX + maxX) / 2,
      cz: (minZ + maxZ) / 2,
      diag: Math.hypot(maxX - minX, maxZ - minZ) || 40,
    };
  }

  /** Fraction of the viewport height covered by the bottom dashboard (0 when collapsed/hidden). */
  function dashboardShare() {
    const dash = document.getElementById("silt-dashboard");
    if (!dash || dash.hidden) return 0;
    const r = dash.getBoundingClientRect();
    const vh = window.innerHeight || 1;
    return Math.min(0.6, Math.max(0, r.height / vh));
  }

  /**
   * Elevated oblique view of the whole polygon (Mula-Mutha style).
   * Distance comes from the P1–P4 extent so all four points fit, and the view is panned so the
   * polygon sits in the free upper part of the screen above the dashboard.
   */
  function frameOverview() {
    const camSys = window.__MM_SCENE__?.cameraSystem;
    if (!camSys?.setPose || points.length < 3) return;
    camSys.ensurePerspective?.();
    const { cx, cz, diag } = selectionCenter();
    const fov = 40;
    const span = Math.max(diag, 26);
    const dist = span / 0.58 / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
    const elev = THREE.MathUtils.degToRad(46);
    const horiz = dist * Math.cos(elev);
    const vert = dist * Math.sin(elev);
    // Unit horizontal direction from target toward the camera.
    const hx = 0.28;
    const hz = 1;
    const hl = Math.hypot(hx, hz);
    // Pan toward the camera so the polygon lands in the upper (free) part of the screen.
    const share = dashboardShare();
    const shift = share * dist * Math.tan(THREE.MathUtils.degToRad(fov) / 2) / Math.sin(elev);
    const tx = cx + (hx / hl) * shift;
    const tz = cz + (hz / hl) * shift;
    camSys.setPose(
      new THREE.Vector3(tx + (hx / hl) * horiz, SURFACE_Y + vert, tz + (hz / hl) * horiz),
      new THREE.Vector3(tx, SURFACE_Y + 0.6, tz),
      { allowFromMap2D: true, releaseControls: true, lockControls: false, minDistance: 12, fov },
    );
  }

  /** Cutaway keeps the same readable elevated view (no camera inside the water column). */
  function diveUnderwaterCamera() {
    frameOverview();
  }

  /** Surface mode: same elevated view. */
  function frameSurfaceCamera() {
    frameOverview();
  }

  function update(camera) {
    if (!group.visible || !camera) return;
    const ref = outlineRing[0] ? tmpV.set(outlineRing[0].x, LINE_Y, outlineRing[0].z) : camera.position;
    const wpp = worldPerPixel(camera, ref);
    if (!(wpp > 0)) return;
    lastWpp = wpp;
    if (edge.visible && Math.abs(wpp - outlineWpp) > outlineWpp * 0.08) rebuildOutline(wpp);
    const up = tmpUp.set(0, 1, 0).applyQuaternion(camera.quaternion);
    up.y = 0;
    if (up.lengthSq() < 1e-6) up.set(0, 0, -1);
    up.normalize().multiplyScalar(BADGE_PX * 1.1 * wpp);
    for (let i = 0; i < MAX_POINTS; i++) {
      if (!markers[i].visible) continue;
      const m = markers[i].position;
      markers[i].scale.setScalar((MARKER_PX * wpp) / 1.6);
      labels[i].scale.set(BADGE_PX * 2 * wpp, BADGE_PX * wpp, 1);
      labels[i].position.set(m.x + up.x, LINE_Y, m.z + up.z);
    }
    for (const s of hotspotSprites) {
      const k = BADGE_PX * wpp * (s.userData.selected ? 1.3 : 1);
      s.scale.set(k * 2, k, 1);
      // Lift hotspots along with the block
      const targetBaseY = Math.min(bedSceneY(s.userData.hotspot.x, s.userData.hotspot.z) + 2.0, SURFACE_Y - 0.2);
      s.position.y = targetBaseY + (overlay ? overlay.userData.popupCurrentY : 0);
    }
    
    // Animate block popup
    const grow = mounds?.userData?.growUniform;
    if (grow && grow.value < 1) {
      grow.value = revealProgress(performance.now() - mounds.userData.growStart, RISE_MS);
      if (grow.value === 1) console.info("[silt-model] reveal complete", {period:result?.source?.classPeriod,progress:grow.value,vertices:mounds.geometry.getAttribute("position")?.count,indices:mounds.geometry.index?.count,visible:mounds.visible});
    }
    if (overlay) {
      const target = overlay.userData.popupTargetY || 0;
      let curr = overlay.userData.popupCurrentY || 0;
      if (Math.abs(target - curr) > 0.01) {
        curr += (target - curr) * 0.1;
        overlay.userData.popupCurrentY = curr;
        overlay.position.y = curr;
      }
    }
  }

  return {
    group,
    setActive,
    addPoint,
    setPeriod,
    reset: () => reset(),
    pickHotspot, pickVolume,
    selectHotspot,
    setHoverMarker, removeHoverMarker,
    update,
    setSuspended,
    setCutaway,
    frameSurfaceCamera,
    diveUnderwaterCamera,
    editSiltAnalysis: () => {
      reset({ silent: true });
      emit();
    },
    isActive: () => active,
    isAccepting: () => active && !suspended && points.length < MAX_POINTS,
    getSnapshot: snapshot,
  };
}

function makeBadgeSprite(text, color) {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 64;
  const ctx = canvas.getContext("2d");
  ctx.beginPath();
  ctx.roundRect(6, 6, 116, 52, 24);
  ctx.fillStyle = "rgba(10, 14, 24, 0.9)";
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lines = text.split("\n");
  if (lines.length > 1) {
    ctx.font = "800 24px Inter, system-ui, sans-serif";
    ctx.fillText(lines[0], 64, 24);
    ctx.font = "600 16px Inter, system-ui, sans-serif";
    ctx.fillText(lines[1], 64, 46);
  } else {
    ctx.font = "800 32px Inter, system-ui, sans-serif";
    ctx.fillText(text, 64, 34);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false }),
  );
  spr.renderOrder = 48;
  spr.frustumCulled = false;
  spr.scale.set(12, 6, 1);
  return spr;
}
