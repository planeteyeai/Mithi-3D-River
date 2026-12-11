import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  airportFacadeColor,
  getBuildingMaterial,
  getMidLodMaterial,
  metalRoofColor,
  neighborhoodPaletteColor,
  styleClassFromClassification,
  terracottaRoofColor,
} from "./buildingMaterials.js";
import { sampleFootprintElevation } from "./footprintPlacement.js";

function isFlatAirportRoof(classification) {
  return (
    classification?.flatRoof === true ||
    classification?.class === "hangar" ||
    classification?.class === "terminal"
  );
}

/**
 * Extrude actual OSM footprints with authentic Goan pitched hip terracotta tile roofs.
 * Hangar / terminal / airport volumes keep flat metal roofs (no pitched tiles).
 */
export function buildFootprintTier(records, stations, opts = {}) {
  const {
    name = "footprintTier",
    maxCount = 4000,
    individualHero = false,
    roofSlab = true,
    useMidMaterial = false,
  } = opts;

  const group = new THREE.Group();
  group.name = name;

  const sorted = [...records].sort((a, b) => a.dist - b.dist).slice(0, maxCount);
  if (individualHero) {
    for (const rec of sorted) {
      const mesh = buildSingleFootprint(rec, stations, { roofSlab, useMidMaterial, hero: true });
      if (mesh) group.add(mesh);
    }
    return group;
  }

  const byStyle = new Map();
  const roofGeos = [];

  for (const rec of sorted) {
    const { building, metrics, classification } = rec;
    const verts = building.vertices;
    if (!verts || verts.length < 4) continue;

    const style = styleClassFromClassification(classification);
    const y = sampleFootprintElevation(metrics, stations, building);
    const h = classification.heightM;
    const shape = makeShape(verts, metrics);
    if (!shape) continue;
    const flatAirport = isFlatAirportRoof(classification);

    let bodyGeo;
    try {
      bodyGeo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, steps: 1 });
    } catch {
      continue;
    }
    bodyGeo.rotateX(-Math.PI / 2);
    bodyGeo.translate(metrics.centroidX, y, metrics.centroidZ);

    const seed = classification.paletteSeed ?? building.id ?? 0;
    const palette = flatAirport
      ? airportFacadeColor(seed)
      : neighborhoodPaletteColor(seed, metrics.centroidX, metrics.centroidZ);
    paintWallRoofGeo(bodyGeo, palette, seed, flatAirport);

    if (!byStyle.has(style)) byStyle.set(style, { geos: [], colors: true });
    byStyle.get(style).geos.push(bodyGeo);

    if (roofSlab && !flatAirport) {
      try {
        const roofGeo = buildGoanPitchedRoofGeo(verts, metrics, y, h, seed);
        if (roofGeo) roofGeos.push(roofGeo);
      } catch {
        /* ignore */
      }
    } else if (flatAirport && classification.class === "terminal") {
      // Flat metal roof + rooftop HVAC volumes for passenger terminals
      try {
        const hvac = buildTerminalRoofGear(verts, metrics, y, h, seed);
        if (hvac) roofGeos.push(hvac);
      } catch {
        /* ignore */
      }
    }
  }

  for (const [style, bucket] of byStyle) {
    if (!bucket.geos.length) continue;
    const merged = mergeGeometries(bucket.geos, false);
    for (const g of bucket.geos) g.dispose();
    if (!merged) continue;
    merged.computeVertexNormals();
    // Terminals / hangars always get the glass / metal PBR facade shader.
    const useAirportMat = style === "terminal" || style === "hangar";
    const mat = useAirportMat || !useMidMaterial
      ? getBuildingMaterial(style)
      : getMidLodMaterial();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.name = `${name}:${style}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  if (roofGeos.length) {
    // Some terminal rooftop detail geometries intentionally omit vertex colors.
    // Three.js cannot merge mixed attribute layouts in one call, so merge
    // compatible groups independently and keep every valid roof mesh.
    const roofGroups = new Map();
    for (const geo of roofGeos) {
      // Merge utility compares the complete BufferGeometry attribute schema,
      // not just vertex colors. Separate mixed schemas before combining.
      const key = Object.keys(geo.attributes).sort().map((name) => {
        const attr = geo.attributes[name];
        return `${name}:${attr.itemSize}:${attr.normalized ? 1 : 0}:${attr.array.constructor.name}`;
      }).join("|") + `:${geo.index ? "indexed" : "flat"}`;
      if (!roofGroups.has(key)) roofGroups.set(key, []);
      roofGroups.get(key).push(geo);
    }
    for (const [key, geos] of roofGroups) {
      let mergedRoof = null;
      try {
        mergedRoof = mergeGeometries(geos, false);
      } catch (err) {
        console.warn(`[buildings] rooftop merge skipped (${key})`, err?.message || err);
      }
      if (!mergedRoof) continue;
      mergedRoof.computeVertexNormals();
      const roofMesh = new THREE.Mesh(
        mergedRoof,
        new THREE.MeshStandardMaterial({
          vertexColors: geos[0].getAttribute("color") != null,
          roughness: 0.82,
          metalness: 0.04,
        }),
      );
      roofMesh.name = `${name}:roofs:${key}`;
      roofMesh.castShadow = true;
      roofMesh.receiveShadow = true;
      group.add(roofMesh);
      for (const geo of geos) geo.dispose();
    }
  }

  return group;
}

function buildSingleFootprint(rec, stations, { roofSlab, useMidMaterial, hero }) {
  const { building, metrics, classification } = rec;
  const verts = building.vertices;
  if (!verts || verts.length < 4) return null;

  const style = styleClassFromClassification(classification);
  const y = sampleFootprintElevation(metrics, stations, building);
  const h = classification.heightM;
  const shape = makeShape(verts, metrics);
  if (!shape) return null;
  const flatAirport = isFlatAirportRoof(classification);

  const sub = new THREE.Group();
  sub.name = `hero:${building.id ?? ""}`;

  try {
    const bodyGeo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false, steps: 1 });
    bodyGeo.rotateX(-Math.PI / 2);
    bodyGeo.translate(metrics.centroidX, y, metrics.centroidZ);
    const mat = getBuildingMaterial(style).clone();
    const seed = classification.paletteSeed ?? building.id ?? 0;
    const col = flatAirport
      ? airportFacadeColor(seed)
      : neighborhoodPaletteColor(seed, metrics.centroidX, metrics.centroidZ);
    mat.color.copy(col);
    const body = new THREE.Mesh(bodyGeo, mat);
    body.castShadow = true;
    body.receiveShadow = true;
    sub.add(body);

    if (roofSlab && !flatAirport) {
      const roofGeo = buildGoanPitchedRoofGeo(verts, metrics, y, h, seed);
      if (roofGeo) {
        const roofMesh = new THREE.Mesh(
          roofGeo,
          new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 0.82,
            metalness: 0.04,
          }),
        );
        roofMesh.castShadow = true;
        roofMesh.receiveShadow = true;
        sub.add(roofMesh);
      }
    } else if (flatAirport && classification.class === "terminal") {
      const hvac = buildTerminalRoofGear(verts, metrics, y, h, seed);
      if (hvac) {
        const roofMesh = new THREE.Mesh(
          hvac,
          new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 0.7,
            metalness: 0.25,
          }),
        );
        roofMesh.castShadow = true;
        sub.add(roofMesh);
      }
      // Entrance canopy along longest footprint edge (approximate).
      const canopy = new THREE.Mesh(
        new THREE.BoxGeometry(Math.min(28, (metrics.widthM || 20) * 0.55), 0.45, 6),
        new THREE.MeshStandardMaterial({ color: "#8a9098", roughness: 0.5, metalness: 0.35 }),
      );
      canopy.position.set(metrics.centroidX, y + 4.2, metrics.centroidZ + (metrics.lengthM || 20) * 0.35);
      canopy.castShadow = true;
      sub.add(canopy);
    }
  } catch {
    return null;
  }

  sub.userData.metrics = metrics;
  return sub;
}

function makeShape(verts, metrics) {
  try {
    const shape = new THREE.Shape();
    shape.moveTo(verts[0].x - metrics.centroidX, -(verts[0].z - metrics.centroidZ));
    for (let k = 1; k < verts.length; k++) {
      shape.lineTo(verts[k].x - metrics.centroidX, -(verts[k].z - metrics.centroidZ));
    }
    return shape;
  } catch {
    return null;
  }
}

function paintGeo(geo, color) {
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    col[i * 3] = color.r;
    col[i * 3 + 1] = color.g;
    col[i * 3 + 2] = color.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
}

/** Wall vs roof vertex colors — makes extrusions read as 3D from oblique views. */
export function paintWallRoofGeo(geo, baseColor, seed = 0, flatAirport = false) {
  geo.computeVertexNormals();
  const norm = geo.attributes.normal;
  const n = norm.count;
  const col = new Float32Array(n * 3);
  const wall = baseColor.clone();
  const roof = flatAirport ? metalRoofColor(seed) : terracottaRoofColor(seed);
  wall.offsetHSL(0, 0, -0.04);
  for (let i = 0; i < n; i++) {
    const ny = Math.abs(norm.getY(i));
    const c = ny > 0.62 ? roof : wall;
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
}

/** Flat-roof HVAC / plant boxes for CSIA passenger terminals. */
function buildTerminalRoofGear(verts, metrics, wallY, wallH, seed = 0) {
  if (!verts || verts.length < 3) return null;
  const roofY = wallY + wallH + 0.15;
  const cx = metrics.centroidX;
  const cz = metrics.centroidZ;
  const boxes = [];
  const n = 3 + (Math.abs(seed) % 3);
  for (let i = 0; i < n; i++) {
    const ox = ((i % 3) - 1) * Math.min(12, (metrics.widthM || 20) * 0.22);
    const oz = (Math.floor(i / 3) - 0.5) * Math.min(10, (metrics.lengthM || 16) * 0.12);
    const geo = new THREE.BoxGeometry(4.5 + (i % 2), 1.6 + (i % 3) * 0.35, 3.2);
    geo.translate(cx + ox, roofY + 0.9, cz + oz);
    const col = metalRoofColor(seed + i);
    paintGeo(geo, col);
    boxes.push(geo);
  }
  if (!boxes.length) return null;
  const merged = mergeGeometries(boxes, false);
  for (const g of boxes) g.dispose();
  return merged;
}

/**
 * Authentic Goan Pitched Hip Roof with terracotta Mangalore clay tiles and eaves overhang.
 */
export function buildGoanPitchedRoofGeo(verts, metrics, wallY, wallH, seed = 0) {
  if (!verts || verts.length < 3) return null;
  const cx = metrics.centroidX;
  const cz = metrics.centroidZ;
  const eavesY = wallY + wallH;

  // Calculate eaves vertices with 0.55m overhang
  const eavesVerts = [];
  const n = verts.length;
  for (let i = 0; i < n; i++) {
    const vx = verts[i].x;
    const vz = verts[i].z;
    const dx = vx - cx;
    const dz = vz - cz;
    const dist = Math.hypot(dx, dz) || 1;
    const overhang = 0.55;
    eavesVerts.push({
      x: vx + (dx / dist) * overhang,
      y: eavesY,
      z: vz + (dz / dist) * overhang,
    });
  }

  // Pitch height: 1.8m to 3.4m based on building dimensions
  const w = metrics.width || 12;
  const d = metrics.length || 14;
  const minDim = Math.min(w, d);
  const pitchH = Math.min(3.4, Math.max(1.8, minDim * 0.38));
  const ridgeY = eavesY + pitchH;

  // Authentic Mangalore clay terracotta tile color with subtle per-house variation
  const tileBase = terracottaRoofColor(seed);
  const tileLight = tileBase.clone().offsetHSL(0.01, 0.04, 0.04);
  const tileDark = tileBase.clone().offsetHSL(-0.01, -0.04, -0.04);

  const positions = [];
  const colors = [];

  function addTri(p0, p1, p2, col) {
    positions.push(p0.x, p0.y, p0.z);
    positions.push(p1.x, p1.y, p1.z);
    positions.push(p2.x, p2.y, p2.z);
    for (let k = 0; k < 3; k++) {
      colors.push(col.r, col.g, col.b);
    }
  }

  // If 4 vertices (quad / rectangular house) -> classic 4-pitch Goan Hip Roof
  if (n === 4) {
    const d01 = Math.hypot(eavesVerts[1].x - eavesVerts[0].x, eavesVerts[1].z - eavesVerts[0].z);
    const d12 = Math.hypot(eavesVerts[2].x - eavesVerts[1].x, eavesVerts[2].z - eavesVerts[1].z);

    let axisX, axisZ, ridgeL;
    if (d01 >= d12) {
      axisX = (eavesVerts[1].x - eavesVerts[0].x) / (d01 || 1);
      axisZ = (eavesVerts[1].z - eavesVerts[0].z) / (d01 || 1);
      ridgeL = Math.max(0.6, (d01 - d12) * 0.65);
    } else {
      axisX = (eavesVerts[2].x - eavesVerts[1].x) / (d12 || 1);
      axisZ = (eavesVerts[2].z - eavesVerts[1].z) / (d12 || 1);
      ridgeL = Math.max(0.6, (d12 - d01) * 0.65);
    }

    const r0 = { x: cx - axisX * (ridgeL * 0.5), y: ridgeY, z: cz - axisZ * (ridgeL * 0.5) };
    const r1 = { x: cx + axisX * (ridgeL * 0.5), y: ridgeY, z: cz + axisZ * (ridgeL * 0.5) };

    const e0 = eavesVerts[0];
    const e1 = eavesVerts[1];
    const e2 = eavesVerts[2];
    const e3 = eavesVerts[3];

    if (d01 >= d12) {
      // Long slopes
      addTri(e0, e1, r1, tileBase);
      addTri(e0, r1, r0, tileBase);
      addTri(e2, e3, r0, tileLight);
      addTri(e2, r0, r1, tileLight);
      // Hip ends
      addTri(e1, e2, r1, tileDark);
      addTri(e3, e0, r0, tileDark);
    } else {
      // Long slopes
      addTri(e1, e2, r1, tileBase);
      addTri(e1, r1, r0, tileBase);
      addTri(e3, e0, r0, tileLight);
      addTri(e3, r0, r1, tileLight);
      // Hip ends
      addTri(e0, e1, r0, tileDark);
      addTri(e2, e3, r1, tileDark);
    }
  } else {
    // Polygonal footprint: central apex hip roof
    const apex = { x: cx, y: ridgeY, z: cz };
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      const c = i % 2 === 0 ? tileBase : tileLight;
      addTri(eavesVerts[i], eavesVerts[next], apex, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}
