/**
 * Six named Mithi River pollution corridor sides (upstream → downstream).
 * Every garbage KML site is assigned to the nearest side so arrow
 * navigation covers the full set.
 */
export const POLLUTION_KEY_SIDES = [
  // Mithi River reaches, upstream -> downstream (points sampled from the Mithi chainage KML).
  { id: "kalina", index: 1, name: "Kalina side", lon: 72.8789, lat: 19.0877 },
  { id: "kurla", index: 2, name: "Kurla side", lon: 72.8718, lat: 19.0744 },
  { id: "bkc", index: 3, name: "Bandra Kurla Complex side", lon: 72.8718, lat: 19.0639 },
  { id: "dharavi", index: 4, name: "Dharavi side", lon: 72.8653, lat: 19.0555 },
  { id: "mahim_creek", index: 5, name: "Mahim Creek side", lon: 72.8451, lat: 19.0517 },
  { id: "mahim_bay", index: 6, name: "Mahim Bay side", lon: 72.8356, lat: 19.0486 },
];

/** Squared lon/lat distance — fine for the local Mithi AOI ranking. */
export function nearestPollutionSide(lon, lat, sides = POLLUTION_KEY_SIDES) {
  let best = sides[0];
  let bestD = Infinity;
  for (const s of sides) {
    const d = (s.lon - lon) ** 2 + (s.lat - lat) ** 2;
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

/**
 * Assign each record to a side; return side summaries with sites sorted west→east.
 * @param {object[]} records
 */
export function buildPollutionSides(records = []) {
  const buckets = POLLUTION_KEY_SIDES.map((s) => ({
    ...s,
    sites: [],
    count: 0,
    meters: null,
  }));
  const byId = new Map(buckets.map((b) => [b.id, b]));

  for (const r of records) {
    const side = nearestPollutionSide(r.lon, r.lat);
    const bucket = byId.get(side.id);
    if (!bucket) continue;
    r.sideId = side.id;
    r.sideName = side.name;
    bucket.sites.push({
      id: r.id,
      name: r.displayLabel || r.name || `Site ${r.sourceIndex ?? r.id}`,
      chainageLabel: r.chainageLabel || null,
      meters: Number.isFinite(r.riverChainageMeters) ? r.riverChainageMeters : null,
      densityLevel: r.densityLevel || null,
      lon: r.lon,
      lat: r.lat,
    });
  }

  for (const b of buckets) {
    // Geographic order along corridor (lon west→east), then lat — not chainage,
    // because many western sites snap to the same CH 0+000.
    b.sites.sort((a, c) => {
      const dLon = (a.lon ?? 0) - (c.lon ?? 0);
      if (Math.abs(dLon) > 1e-7) return dLon;
      return (a.lat ?? 0) - (c.lat ?? 0);
    });
    b.count = b.sites.length;
    if (b.sites.length) {
      const mid = b.sites[Math.floor(b.sites.length / 2)];
      b.meters = mid.meters;
      b.focusSiteId = mid.id;
    }
  }

  return buckets;
}
