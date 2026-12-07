export function decodeSiltClassAlpha(alpha) {
  if (!Number.isFinite(alpha) || alpha < 200 || alpha > 230 || (alpha - 200) % 10 !== 0) return -1;
  return (alpha - 200) / 10;
}

export function classifiedRasterCells(data, width, height) {
  const cells=[];
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const classIndex=decodeSiltClassAlpha(data[(y*width+x)*4+3]);
    if(classIndex>=0) cells.push({x,y,classIndex});
  }
  return cells;
}

export function revealProgress(elapsedMs, durationMs) {
  const t=Math.max(0,Math.min(1,elapsedMs/durationMs));
  return 1-(1-t)**3;
}

export function isCurrentSiltRun(runId, currentRunId, active) {
  return active && runId === currentRunId;
}

const bathymetryIndexes = new WeakMap();

/** Build a spatial lookup only from the Mithi Sentinel-2 relative-depth raster fused into the bed. */
export function createMithiBathymetryIndex(dataset, cellSize = 24) {
  const bath = dataset?.bathymetry;
  if (!dataset || !bath?.mithiDepthApplied || bath.source !== "mithi_river_depth.kml") return null;
  const cached = bathymetryIndexes.get(dataset);
  if (cached?.bath === bath && cached.cellSize === cellSize) return cached.index;
  const positions = bath.positions || dataset.corridor?.positions;
  const depths = bath.depths;
  if (!positions?.length || !depths?.length) return null;
  const bins = new Map();
  const count = Math.min(depths.length, Math.floor(positions.length / 3));
  for (let i = 0; i < count; i++) {
    const depth = Number(depths[i]);
    const x = Number(positions[i * 3]);
    const z = Number(positions[i * 3 + 2]);
    if (!(depth > 0) || !Number.isFinite(depth) || !Number.isFinite(x) || !Number.isFinite(z)) continue;
    const bx = Math.floor(x / cellSize);
    const bz = Math.floor(z / cellSize);
    const key = `${bx},${bz}`;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push({ x, z, depth });
  }
  const index = bins.size ? { bins, cellSize, maxRadius: Math.ceil(60 / cellSize) + 1, source: bath.source } : null;
  bathymetryIndexes.set(dataset, { bath, cellSize, index });
  return index;
}

/** Nearest local Mithi bed depth in metres, or null outside the source raster footprint. */
export function sampleMithiBathymetryDepth(index, x, z, maxDistanceM = 60) {
  if (!index || !Number.isFinite(x) || !Number.isFinite(z)) return null;
  const { cellSize, bins } = index;
  const bx = Math.floor(x / cellSize);
  const bz = Math.floor(z / cellSize);
  const radius = Math.min(index.maxRadius, Math.ceil(maxDistanceM / cellSize) + 1);
  let nearest = null;
  let nearestD2 = maxDistanceM * maxDistanceM;
  for (let dz = -radius; dz <= radius; dz++) {
    for (let dx = -radius; dx <= radius; dx++) {
      for (const point of bins.get(`${bx + dx},${bz + dz}`) || []) {
        const d2 = (point.x - x) ** 2 + (point.z - z) ** 2;
        if (d2 <= nearestD2) { nearestD2 = d2; nearest = point; }
      }
    }
  }
  return nearest?.depth ?? null;
}

/** Append one closed raster-cell prism to CPU-side geometry buffers. */
export function appendSiltPrism(buffers, corners, bedY, topY, color) {
  const {positions,colors,indices,lifts}=buffers;
  const base=positions.length/3;
  for(let i=0;i<4;i++){positions.push(corners[i].x,topY,corners[i].z);colors.push(...color);lifts.push(topY-bedY[i]);}
  for(let i=0;i<4;i++){positions.push(corners[i].x,bedY[i],corners[i].z);colors.push(...color.map(v=>v*.52));lifts.push(0);}
  indices.push(base,base+1,base+2,base,base+2,base+3,base+4,base+6,base+5,base+4,base+7,base+6);
  for(let i=0;i<4;i++){const a=base+i,b=base+(i+1)%4,c=base+4+i,d=base+4+(i+1)%4;indices.push(a,c,b,b,c,d);}
}
