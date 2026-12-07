// Converts a "Joining stream" KML (folders Stream_NN_*, ordered lines) into the
// Upstream NN placemark format that parseDrainageKml / Joining Streams expects.
// Usage: node scripts/importJoiningStreams.mjs "<path to Joining stream.kml>"
import fs from "node:fs";
const src = process.argv[2];
if (!src) throw new Error("usage: importJoiningStreams.mjs <kml>");
const text = fs.readFileSync(src, "utf8");
const folders = [...text.matchAll(/<Folder\b[^>]*>([\s\S]*?)<\/Folder>/g)].map((m) => m[1]);
const out = [];
for (const f of folders) {
  const fname = f.match(/<name>([^<]*)<\/name>/)?.[1] || "";
  const sm = fname.match(/^Stream_(\d+)/i);
  if (!sm) continue; // skips the 00 river folder
  const pms = [...f.matchAll(/<Placemark\b[\s\S]*?<\/Placemark>/g)].map((m) => m[0]);
  const lines = pms.map((p) => ({
    name: p.match(/<name>([^<]*)<\/name>/)?.[1]?.trim() || "",
    coords: (p.match(/<coordinates>([\s\S]*?)<\/coordinates>/)?.[1] || "").trim().replace(/\s+/g, " "),
  })).filter((l) => l.coords.split(" ").length >= 2);
  const merged = lines.find((l) => /^MERGED/i.test(l.name)) || lines[0];
  if (!merged) continue;
  // Every individual digitised line (1st … last, then branches), not the merged duplicate.
  const parts = lines.filter((l) => !/^MERGED/i.test(l.name));
  const branches = parts.filter((l) => /^Branch/i.test(l.name));
  const geom = (parts.length ? parts : [merged]).map((l) => `<LineString><tessellate>1</tessellate><coordinates>${l.coords}</coordinates></LineString>`).join("");
  const nn = sm[1].padStart(2, "0");
  out.push(`<Placemark><name>Upstream ${nn}</name><description>${fname.replace(/&/g, "&amp;")} — ${parts.length} ordered line(s) upstream→downstream${branches.length ? ` incl. ${branches.length} branch(es)` : ""}</description><MultiGeometry>${geom}</MultiGeometry></Placemark>`);
}
if (!out.length) throw new Error("no Stream_NN folders found");
const kml = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>\n<name>mithi river: joining streams (${out.length})</name>\n${out.join("\n")}\n</Document></kml>\n`;
for (const p of ["src/eye/data/mithi/mithi_river_upstreams.kml", "public/data/mithi/drainage.kml"]) fs.writeFileSync(p, kml);
console.log(`wrote ${out.length} streams`);
