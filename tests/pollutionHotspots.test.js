import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseBodCodPixelKml, percentileRanks, rankHotspots, clusterByDistance, metersBetween } from "../src/eye/services/pollutionHotspots/hotspotModel.js";
import { validateHotspotDataset, hotspotView, classPill } from "../src/eye/services/pollutionHotspots/hotspotDataset.js";
import { renderDockHtml } from "../src/eye/ui/components/pollutionHotspotPanel.js";
import { createPollutionHotspotLayer } from "../src/eye/scene/pollutionHotspotLayer.js";

const pm = (lat, lon, bod, cod) =>
  `<Placemark><description>BOD: ${bod}\nCOD: ${cod}\nLatitude: ${lat}\nLongitude: ${lon}\nStream: Mithi</description></Placemark>`;

test("parse: keeps valid pixels, counts rejects, never turns missing into 0", () => {
  const kml = [pm(19.07, 72.87, 5, 20), pm(19.07, 72.88, "", 20), pm(19.07, 72.89, 0, 10), pm(40, 10, 5, 5)].join("");
  const r = parseBodCodPixelKml(kml);
  assert.equal(r.pixels.length, 1);
  assert.equal(r.rejected.missingField, 1);
  assert.equal(r.rejected.outOfRange, 1);
  assert.equal(r.rejected.outsideMithi, 1);
});

test("percentileRanks: monotone, ties share rank", () => {
  const p = percentileRanks([1, 2, 2, 3]);
  assert.ok(p[0] < p[1] && p[1] === p[2] && p[2] < p[3]);
});

const grid = [];
for (let i = 0; i < 40; i++) grid.push({ lon: 72.85 + i * 0.001, lat: 19.05, bod: 1 + i, cod: 10 + i * 2, stream: null });

test("rank: deterministic, ordered by score, ranks 1..n, markers are real pixels", () => {
  const a = rankHotspots(grid, { minScore: 0.8, linkM: 60 });
  const b = rankHotspots([...grid].reverse(), { minScore: 0.8, linkM: 60 });
  assert.deepEqual(a.hotspots.map((h) => h.id), b.hotspots.map((h) => h.id));
  a.hotspots.forEach((h, i) => assert.equal(h.rank, i + 1));
  for (let i = 1; i < a.hotspots.length; i++) assert.ok(a.hotspots[i - 1].peakScore >= a.hotspots[i].peakScore);
  assert.ok(a.hotspots.every((h) => grid.some((g) => g.lon === h.lon && g.lat === h.lat)));
});

test("cluster: links by ground distance", () => {
  const pts = [{ lon: 72.85, lat: 19.05 }, { lon: 72.8503, lat: 19.05 }, { lon: 72.9, lat: 19.05 }];
  assert.ok(metersBetween(72.85, 19.05, 72.8503, 19.05) < 60);
  assert.equal(clusterByDistance(pts, 60).length, 2);
});

const ds = JSON.parse(readFileSync(new URL("../public/data/mithi/pollution_hotspots.json", import.meta.url), "utf8"));

test("real Mithi dataset validates and is Mithi-only", () => {
  const v = validateHotspotDataset(ds);
  assert.ok(v.ok);
  assert.ok(v.dataset.hotspots.length > 0);
  assert.equal(validateHotspotDataset({ ...ds, river: "Mula-Mutha" }).ok, false);
});

test("validate: drops out-of-Mithi coordinates, keeps null BOD as null", () => {
  const v = validateHotspotDataset({ river: "Mithi", hotspots: [
    { id: "a", rank: 1, lat: 19.07, lon: 72.87, maxBod: null, maxCod: 3 },
    { id: "b", rank: 2, lat: 18.5, lon: 73.85, maxBod: 1, maxCod: 1 },
  ] });
  assert.equal(v.dataset.hotspots.length, 1);
  assert.equal(v.dataset.hotspots[0].maxBod, null);
  assert.equal(validateHotspotDataset(null).ok, false);
  assert.equal(validateHotspotDataset({ river: "Mithi" }).ok, false);
});

test("view model: N/A for unavailable values, never 0", () => {
  const h = { ...ds.hotspots[0], maxBod: null, maxCod: null, meanBod: null, meanCod: null, peakScore: null };
  const v = hotspotView(ds, h, ds.hotspots.length);
  for (const k of ["bod", "cod", "meanBod", "meanCod", "score"]) assert.equal(v[k], "N/A");
  assert.equal(v.observationDate, "N/A");
  assert.equal(classPill({ sources: { classifications: { nitrogen: { available: false, reason: "x" } } } }, {}, "nitrogen").text, "N/A");
});

test("panel html: loading / error / empty / ready", () => {
  assert.match(renderDockHtml({ status: "loading" }), /Loading/);
  assert.match(renderDockHtml({ status: "error", error: "boom <x>" }), /boom &lt;x&gt;/);
  assert.match(renderDockHtml({ status: "ready", total: 0 }), /No pollution hotspots/);
  const h = ds.hotspots[0];
  const html = renderDockHtml({ status: "ready", dataset: ds, hotspot: h, total: ds.hotspots.length });
  assert.match(html, new RegExp(`#${h.rank} / ${ds.hotspots.length}`));
  assert.match(html, /N\/A/);
  assert.match(html, /Coordinates/);
});

test("layer: markers created at projected coords above ground, selection + states", async () => {
  globalThis.document ??= { dispatchEvent() {}, createElement: () => ({ getContext: () => null }) };
  globalThis.CustomEvent ??= class { constructor(t, o) { this.type = t; this.detail = o?.detail; } };
  globalThis.window ??= {};
  const proj = (lon, lat) => ({ x: (lon - 72.8) * 1000, z: (lat - 19) * -1000 });
  const layer = createPollutionHotspotLayer(
    { chainage: [{ x: 0, z: 0, meters: 0 }, { x: 100, z: 0, meters: 100 }], corridor: { stations: [] } },
    { fetchJson: async () => ds, lonLatToLocal: proj, terrainHeightAt: () => 30 },
  );
  const u = layer.userData;
  assert.equal(u.getStatus().status, "idle");
  const p = u.ensureLoaded();
  assert.equal(u.getStatus().status, "loading");
  await p;
  assert.equal(u.getStatus().status, "ready");
  assert.equal(u.getMarkerCount(), ds.hotspots.length);
  const m = u.getMarkers()[0];
  const h = ds.hotspots[0];
  assert.equal(m.x, proj(h.lon, h.lat).x);
  assert.ok(m.y > 30, "marker above terrain");
  u.setSelected(h.id);
  assert.equal(u.getMarkers()[0].selected, true);
  assert.equal(u.getMarkers().filter((k) => k.selected).length, 1);
  assert.ok(u.focusHotspot(h.id));
  assert.equal(u.focusHotspot("nope"), null);
  u.setVisible(true);
  assert.equal(layer.visible, true);
});

test("layer: load failure surfaces error state", async () => {
  const layer = createPollutionHotspotLayer({}, { fetchJson: async () => { throw new Error("HTTP 404"); } });
  await assert.rejects(layer.userData.ensureLoaded());
  const st = layer.userData.getStatus();
  assert.equal(st.status, "error");
  assert.equal(st.error, "HTTP 404");
});
