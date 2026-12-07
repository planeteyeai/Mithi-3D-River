import test from "node:test";
import assert from "node:assert/strict";
import { buildSiltPeriodCatalog, resolveSiltPeriod, selectSiltCalendarPeriod, siltPeriodAvailability, stepSiltCalendarPeriod } from "../src/eye/data/siltPeriodCatalog.js";
import { classifiedRasterCells, decodeSiltClassAlpha, isCurrentSiltRun, revealProgress, createMithiBathymetryIndex, sampleMithiBathymetryDepth } from "../src/eye/scene/siltModelGeometry.js";

const classes = [
  { id: "2025-12", year: 2025, month: 12, source: "Dec_class.kml" },
  { id: "2026-01", year: 2026, month: 1, source: "Jan_class.kml" },
];
const volumes = [
  { id: "2026-01", year: 2026, month: 1, source: "Jan_volume.kml" },
  { id: "2026-02", year: 2026, month: 2, source: "Feb_volume.kml" },
];

test("date catalog derives years and exposes twelve positions per source year", () => {
  const catalog = buildSiltPeriodCatalog(classes, volumes);
  assert.deepEqual(catalog.years, [2025, 2026]);
  assert.equal(catalog.periods.filter((period) => period.year === 2026).length, 12);
  assert.equal(resolveSiltPeriod(catalog, "2026-05").classPeriod, null);
});

test("month/year selection and playback move through calendar positions without carrying data", () => {
  const catalog = buildSiltPeriodCatalog(classes, volumes);
  assert.equal(selectSiltCalendarPeriod(catalog, 2026, 2).id, "2026-02");
  assert.equal(stepSiltCalendarPeriod(catalog, "2026-01", 1).id, "2026-02");
  assert.deepEqual(siltPeriodAvailability(resolveSiltPeriod(catalog, "2026-02")), {
    classification: "unavailable", volume: "available", classificationSource: null, volumeSource: "Feb_volume.kml",
  });
});

test("Mithi alpha classes decode to Low through Very High and ignore other alpha values", () => {
  assert.deepEqual([200, 210, 220, 230].map(decodeSiltClassAlpha), [0, 1, 2, 3]);
  assert.equal(decodeSiltClassAlpha(190), -1);
  assert.equal(decodeSiltClassAlpha(220.5), -1);
  const pixels = new Uint8ClampedArray(4 * 4);
  [200, 210, 220, 230].forEach((alpha, i) => { pixels[i * 4 + 3] = alpha; });
  assert.deepEqual(classifiedRasterCells(pixels, 4, 1).map((cell) => cell.classIndex), [0, 1, 2, 3]);
});

test("period generation guards stale area/date results and reveal reaches completion", () => {
  assert.equal(isCurrentSiltRun(4, 4, true), true);
  assert.equal(isCurrentSiltRun(4, 5, true), false);
  assert.equal(isCurrentSiltRun(5, 5, false), false);
  assert.equal(revealProgress(0, 1400), 0);
  assert.ok(revealProgress(700, 1400) > 0 && revealProgress(700, 1400) < 1);
  assert.equal(revealProgress(1400, 1400), 1);
});

test("3D depth sampling uses the Mithi KML-fused bed and rejects other-river depth sources", () => {
  const dataset = { bathymetry: { mithiDepthApplied: true, source: "mithi_river_depth.kml", positions: [0,0,0, 24,0,0], depths: [1.25,2.5] } };
  const index = createMithiBathymetryIndex(dataset);
  assert.equal(sampleMithiBathymetryDepth(index, 2, 1), 1.25);
  assert.equal(sampleMithiBathymetryDepth(index, 24, 0), 2.5);
  assert.equal(createMithiBathymetryIndex({ bathymetry: { mithiDepthApplied: true, source: "mula_mutha_water_depth.xlsx", positions: [0,0,0], depths: [12] } }), null);
});
