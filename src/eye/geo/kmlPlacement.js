/**
 * KML placement guards — keep API-supplied overlays at the right lat/lon and
 * the right way up (north = image top) before anything is draped on the twin.
 */

const MITHI = { south: 18.95, north: 19.2, west: 72.75, east: 73.05 };

const finite = (n) => Number.isFinite(n);

/** True if (lon,lat) is plausible for the Mithi corridor. */
export function inMithiCorridor(lon, lat) {
  return lat >= MITHI.south && lat <= MITHI.north && lon >= MITHI.west && lon <= MITHI.east;
}

/** Fix a coordinate pair written lat,lon (or with lat outside ±90). */
export function fixLonLat(lon, lat) {
  if (!finite(lon) || !finite(lat)) return null;
  if (Math.abs(lat) > 90 && Math.abs(lon) <= 90) return { lon: lat, lat: lon, swapped: true };
  if (!inMithiCorridor(lon, lat) && inMithiCorridor(lat, lon)) return { lon: lat, lat: lon, swapped: true };
  return { lon, lat, swapped: false };
}

/**
 * Normalise a LatLonBox: swapped north/south or east/west are corrected.
 * Returns null when the box is not usable.
 */
export function normalizeLatLonBox(box) {
  if (!box) return null;
  let { north, south, east, west } = box;
  [north, south, east, west] = [north, south, east, west].map(Number);
  if (![north, south, east, west].every(finite)) return null;
  if (north < south) [north, south] = [south, north];
  if (east < west) [east, west] = [west, east];
  if (north - south < 1e-6 || east - west < 1e-6) return null;
  if (Math.abs(north) > 90 || Math.abs(south) > 90 || Math.abs(east) > 180 || Math.abs(west) > 180) return null;
  const out = { north, south, east, west };
  if (box.rotation != null && finite(Number(box.rotation))) out.rotation = Number(box.rotation);
  return out;
}

/** Read <rotation> (degrees, counter-clockwise) from a GroundOverlay's LatLonBox. */
export function parseKmlRotation(kmlText) {
  const m = String(kmlText).match(/<(?:\w+:)?rotation>\s*([-\d.+eE]+)\s*<\/(?:\w+:)?rotation>/i);
  const r = m ? Number(m[1]) : 0;
  return finite(r) && Math.abs(r) > 1e-6 ? r : 0;
}

/**
 * Rotate a (lon,lat) around the box centre by `deg` counter-clockwise,
 * measured on the ground (cos-latitude corrected) like Google Earth.
 */
export function rotateAboutCentre(lon, lat, box, deg) {
  if (!deg) return { lon, lat };
  const cLon = (box.east + box.west) / 2;
  const cLat = (box.north + box.south) / 2;
  const k = Math.cos((cLat * Math.PI) / 180);
  const a = (deg * Math.PI) / 180;
  const dx = (lon - cLon) * k;
  const dy = lat - cLat;
  return {
    lon: cLon + (dx * Math.cos(a) - dy * Math.sin(a)) / k,
    lat: cLat + dx * Math.sin(a) + dy * Math.cos(a),
  };
}

/** Warn (once per label) if a box does not sit on the Mithi corridor. */
const warned = new Set();
export function warnIfOffCorridor(label, box) {
  if (!box || warned.has(label)) return;
  const lon = (box.east + box.west) / 2;
  const lat = (box.north + box.south) / 2;
  if (!inMithiCorridor(lon, lat)) {
    warned.add(label);
    console.warn(`[kml-placement] ${label}: LatLonBox centre (${lat.toFixed(4)}, ${lon.toFixed(4)}) is off the Mithi corridor`, box);
  }
}
