import test from "node:test";
import assert from "node:assert/strict";
import { monthsFromResponse, overlayFromKml, latestCompleteMonth } from "../server/siltStore.js";
import { periodsFromMonths, applyLivePeriods, syncLiveSiltPeriods, getSiltSource } from "../src/eye/services/siltLive.js";
import { SILT_CLASS_PERIODS, SILT_VOLUME_PERIODS } from "../src/eye/data/siltPeriods.generated.js";

const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
const kml = (ns = "ns0:") => `<${ns}kml><${ns}GroundOverlay><${ns}Icon><${ns}href>data:image/png;base64,${png}</${ns}href></${ns}Icon><${ns}LatLonBox><${ns}north>19.1</${ns}north><${ns}south>19.0</${ns}south><${ns}east>72.9</${ns}east><${ns}west>72.8</${ns}west></${ns}LatLonBox></${ns}GroundOverlay></${ns}kml>`;

test("monthsFromResponse: normalises months, skips malformed, sorted", () => {
  const out = monthsFromResponse({ year: 2026, months: {
    october: { month_number: 10, kml_id: "a" },
    january: { month_number: 1, year: 2026, silt_volume: { kml_id: "b" } },
    bad: { month_number: 13 },
  } });
  assert.deepEqual(out.map((m) => [m.period, m.kmlId]), [["2026-01", "b"], ["2026-10", "a"]]);
  assert.deepEqual(monthsFromResponse(null), []);
});

test("overlayFromKml: handles namespace-prefixed KML and missing data", () => {
  const o = overlayFromKml(kml());
  assert.equal(o.bounds.north, 19.1);
  assert.equal(o.png.subarray(1, 4).toString("latin1"), "PNG");
  assert.ok(overlayFromKml(kml("")));
  assert.equal(overlayFromKml("<kml/>"), null);
  assert.equal(overlayFromKml(null), null);
});

test("latestCompleteMonth excludes the current month", () => {
  assert.equal(latestCompleteMonth(new Date(2026, 11, 8)), "2026-11");
  assert.equal(latestCompleteMonth(new Date(2026, 0, 3)), "2025-12");
});

test("periodsFromMonths: only months with a stored KML, with backend overlay URLs", () => {
  const p = periodsFromMonths("classification", [
    { period: "2026-12", hasKml: true }, { period: "2026-11", hasKml: false }, { period: "2026-02", hasKml: true },
  ]);
  assert.deepEqual(p.map((x) => x.id), ["2026-02", "2026-12"]);
  assert.equal(p[1].overlay, "/api/silt-store/classification/2026-12/overlay.png");
  assert.equal(p[1].label, "Dec");
});

test("sync: live months replace bundled ones in place; backend failure falls back with a reason", async () => {
  const catalog = { years: [], periods: [] };
  const json = (b, ok = true, status = 200) => ({ ok, status, json: async () => b });
  const fetchImpl = async (url) => {
    if (url.includes("/classification/months")) return json({ items: [{ period: "2026-11", hasKml: true }, { period: "2026-12", hasKml: true }] });
    if (url.includes("/volume/months")) return json({ items: [{ period: "2026-12", hasKml: true }] });
    return json({ bounds: { north: 1, south: 0, east: 1, west: 0 } });
  };
  const info = await syncLiveSiltPeriods(catalog, { fetchImpl });
  assert.equal(info.state, "live");
  assert.equal(info.latest, "2026-12");
  assert.deepEqual(SILT_CLASS_PERIODS.map((p) => p.id), ["2026-11", "2026-12"]);
  assert.equal(catalog.periods.find((p) => p.id === "2026-12").classPeriod.id, "2026-12");

  const bad = await syncLiveSiltPeriods(catalog, { fetchImpl: async () => json({ error: "database_not_configured" }, false, 503) });
  assert.equal(bad.state, "fallback");
  assert.match(bad.reason, /database_not_configured/);
  assert.equal(getSiltSource().state, "fallback");
});

import { blendSiltRasters, missingMonthsBetween } from "../src/eye/services/siltLive.js";

test("missingMonthsBetween finds the Aug/Sep gap", () => {
  const g = missingMonthsBetween([{ id: "2026-07" }, { id: "2026-10" }, { id: "2026-11" }]);
  assert.deepEqual(g.map((x) => x.id), ["2026-08", "2026-09"]);
  assert.deepEqual(missingMonthsBetween([{ id: "2026-12" }, { id: "2027-02" }]).map((x) => x.id), ["2027-01"]);
});

test("blend classification: both -> interpolated class; one-sided follows the nearer month", () => {
  const px = (r, g, b, a = 255) => [r, g, b, a];
  const A = new Uint8ClampedArray([...px(0, 255, 0), ...px(255, 0, 0), ...px(0, 0, 0, 0)]);
  const B = new Uint8ClampedArray([...px(255, 0, 0), ...px(0, 0, 0, 0), ...px(255, 255, 0)]);
  const near = blendSiltRasters("classification", A, B, 0.34);
  // pixel 0: Low(0) & Very High(3) at t=.34 -> round(1.02) = Moderate (yellow)
  assert.deepEqual([...near.slice(0, 4)], [255, 255, 0, 255]);
  // pixel 1: only month A -> kept while closer to A
  assert.equal(near[7], 255);
  // pixel 2: only month B -> absent while closer to A
  assert.equal(near[11], 0);
  const far = blendSiltRasters("classification", A, B, 0.67);
  assert.equal(far[7], 0);
  assert.equal(far[11], 255);
});

test("blend volume: colours are linearly mixed", () => {
  const A = new Uint8ClampedArray([100, 0, 0, 255]);
  const B = new Uint8ClampedArray([200, 100, 0, 255]);
  assert.deepEqual([...blendSiltRasters("volume", A, B, 0.5)], [150, 50, 0, 255]);
});
