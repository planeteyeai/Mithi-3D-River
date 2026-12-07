/**
 * Mithi silt pack generator (equivalent of Mula-Mutha's extractSiltClassification.mjs).
 *
 * Reads the Mithi monthly polygon KMLs
 *   src/data/Classification/*_class*.kml   (silt classification)
 *   src/data/Volume/*_vol.kml              (silt volume surface)
 * rasterises each month onto the Mithi corridor LatLonBox and writes
 *   public/data/hydrology/silt/{classification,volume}/YYYY-MM/{overlay.png,meta.json}
 *   public/data/hydrology/silt/meta.json
 *   src/eye/data/siltPeriods.generated.js
 *
 * Classification palette (same swatches as the Mula-Mutha legend): Low #00FF00, Moderate #FFFF00,
 * High #FFA500, Very High #FF0000. Class is derived from each polygon's KML `value`.
 * Volume uses the YlOrBr ramp, value / 184 (largest KML value) * SILT_VOLUME_MAX.
 *
 * Usage: node scripts/extractSiltClassification.mjs
 */
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = path.join(root, "public/data/hydrology/silt");
const genFile = path.join(root, "src/eye/data/siltPeriods.generated.js");

/** Mithi corridor LatLonBox (matches MITHI_CORRIDOR_BOUNDS in hydrologyLayer.js). */
const BOUNDS = { north: 19.08782672, south: 19.04514933, east: 72.87929619, west: 72.83456075 };
const SIZE = 1024;
const OVERLAY_ALPHA = 178;
const VOLUME_MAX = 96.37;
/** value <= t[i] -> class i ; above the last -> Very High. */
const CLASS_THRESHOLDS = [64, 112, 150];
const CLASS_RGB = [
  [0, 255, 0],
  [255, 255, 0],
  [255, 165, 0],
  [255, 0, 0],
];
const RAMP = [
  [0, [255, 255, 229]],
  [0.25, [254, 196, 79]],
  [0.5, [254, 153, 41]],
  [0.75, [217, 95, 14]],
  [1, [102, 37, 6]],
];

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const YEAR = 2026;

function rampColor(t) {
  t = Math.min(1, Math.max(0, t));
  for (let i = 0; i < RAMP.length - 1; i++) {
    const [t0, c0] = RAMP[i];
    const [t1, c1] = RAMP[i + 1];
    if (t >= t0 && t <= t1) {
      const u = (t - t0) / (t1 - t0);
      return c0.map((v, k) => Math.round(v + (c1[k] - v) * u));
    }
  }
  return RAMP[RAMP.length - 1][1];
}

function classOf(value) {
  const i = CLASS_THRESHOLDS.findIndex((t) => value <= t);
  return i < 0 ? 3 : i;
}

function parseKml(text) {
  const title = text.match(/<Document><name>([^<]+)<\/name>/)?.[1] || "";
  const feats = [];
  for (const m of text.matchAll(/<Placemark>[\s\S]*?<\/Placemark>/g)) {
    const value = Number(m[0].match(/name="value"><value>([^<]+)/)?.[1]);
    const coords = m[0]
      .match(/<coordinates>([^<]+)/)?.[1]
      ?.trim()
      .split(/\s+/)
      .map((s) => s.split(",").map(Number));
    if (!coords || !Number.isFinite(value)) continue;
    feats.push({ value, ring: coords.map(([lon, lat]) => [lon, lat]) });
  }
  return { title, feats };
}

/** Even-odd scanline fill of a lon/lat ring into an RGBA buffer. */
function fillRing(buf, ring, rgb) {
  const px = ring.map(([lon, lat]) => [
    ((lon - BOUNDS.west) / (BOUNDS.east - BOUNDS.west)) * SIZE,
    ((BOUNDS.north - lat) / (BOUNDS.north - BOUNDS.south)) * SIZE,
  ]);
  const ys = px.map((p) => p[1]);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const y1 = Math.min(SIZE - 1, Math.ceil(Math.max(...ys)));
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5;
    const xs = [];
    for (let i = 0, j = px.length - 1; i < px.length; j = i++) {
      const a = px[i];
      const b = px[j];
      if (a[1] > yc !== b[1] > yc) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.ceil(xs[k] - 0.5));
      const xb = Math.min(SIZE - 1, Math.floor(xs[k + 1] - 0.5));
      for (let x = xa; x <= xb; x++) {
        const o = (y * SIZE + x) * 4;
        buf[o] = rgb[0];
        buf[o + 1] = rgb[1];
        buf[o + 2] = rgb[2];
        buf[o + 3] = OVERLAY_ALPHA;
      }
    }
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(rgba, w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Month number from the KML <Document><name> ("January classification"). */
function monthFromTitle(title) {
  const i = MONTH_NAMES.findIndex((n) => title.toLowerCase().startsWith(n.toLowerCase()));
  return i < 0 ? null : i + 1;
}

function build(kind, dir) {
  const srcDir = path.join(root, "src/data", dir);
  const periods = [];
  const files = fs.readdirSync(srcDir).filter((f) => /\.kml$/i.test(f));
  const sourceScaleMax = Math.max(0, ...files.flatMap((file) => parseKml(fs.readFileSync(path.join(srcDir, file), "utf8")).feats.map((feature) => feature.value)));
  for (const file of files) {
    const { title, feats } = parseKml(fs.readFileSync(path.join(srcDir, file), "utf8"));
    const month = monthFromTitle(title);
    if (!month || !feats.length) {
      console.warn(`skip ${file}: title "${title}" / ${feats.length} features`);
      continue;
    }
    const buf = new Uint8ClampedArray(SIZE * SIZE * 4);
    // Paint low values first so the strongest silt wins where reaches overlap.
    for (const f of feats.slice().sort((a, b) => a.value - b.value)) {
      const rgb = kind === "classification" ? CLASS_RGB[classOf(f.value)] : rampColor(f.value / sourceScaleMax);
      fillRing(buf, f.ring, rgb);
    }
    const id = `${YEAR}-${String(month).padStart(2, "0")}`;
    const dest = path.join(outRoot, kind, id);
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, "overlay.png"), encodePng(buf, SIZE, SIZE));
    fs.writeFileSync(
      path.join(dest, "meta.json"),
      JSON.stringify(
        {
          id,
          year: YEAR,
          month,
          name: `Silt ${kind === "classification" ? "Classification" : "Volume Surface"} — ${MONTH_NAMES[month - 1]} ${YEAR}`,
          bounds: BOUNDS,
          source: file,
          kind,
          values: feats.map((f) => f.value),
          sourceScaleMax,
        },
        null,
        2,
      ),
    );
    periods.push({ id, label: MONTH_NAMES[month - 1].slice(0, 3), year: YEAR, month, source: file, sourceScaleMax });
    console.log(kind, id, file, feats.map((f) => f.value).join("/"));
  }
  return periods.sort((a, b) => a.id.localeCompare(b.id));
}

fs.mkdirSync(outRoot, { recursive: true });
const cls = build("classification", "Classification");
const vol = build("volume", "Volume");

const volumeScaleMax = Math.max(0, ...vol.map((period) => period.sourceScaleMax));
fs.writeFileSync(
  path.join(outRoot, "meta.json"),
  JSON.stringify({ bounds: BOUNDS, size: SIZE, classPeriods: cls.map((p) => p.id), volumePeriods: vol.map((p) => p.id), volumeScaleMax, volumeUnits: null }, null, 2),
);

const line = (kind) => (p) =>
  `  { id: "${p.id}", label: "${p.label}", year: ${p.year}, month: ${p.month}, overlay: "/data/hydrology/silt/${kind}/${p.id}/overlay.png", bounds: SILT_PERIOD_BOUNDS },`;
const js = `/** AUTO-GENERATED by scripts/extractSiltClassification.mjs from Mithi src/data/{Classification,Volume}/*.kml — do not edit by hand */
export const SILT_PERIOD_BOUNDS = ${JSON.stringify(BOUNDS)};
export const SILT_CLASS_PERIODS = [
${cls.map(line("classification")).join("\n")}
];
export const SILT_VOLUME_PERIODS = [
${vol.map(line("volume")).join("\n")}
];
export const SILT_VOLUME_SCALE_MAX = ${volumeScaleMax};

export const SILT_CLASS_DEFAULT_PERIOD = "${cls.at(-1).id}";
export const SILT_VOLUME_DEFAULT_PERIOD = "${vol.at(-1).id}";
`;
fs.writeFileSync(genFile, js);
console.log("wrote", path.relative(root, genFile));
