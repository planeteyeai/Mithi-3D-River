/**
 * Authoritative Mithi River locations from:
 * public/data/mithi/chainage,upstream,mainstream,locations/Mithi_Location.xlsx (Locations sheet).
 * Chainage (km+m), meters, latitude, and longitude are preserved verbatim.
 */
export const MITHI_LOCATIONS = [
  {
    id: "vakola",
    srNo: 1,
    name: "Vakola",
    fullName: "Vakola, Santacruz East",
    chainageLabel: "1+960",
    chainage_m: 1960,
    lat: 19.0754588,
    lon: 72.8717103,
  },
  {
    id: "kurla",
    srNo: 2,
    name: "Kurla",
    fullName: "Kurla (Mumbai)",
    chainageLabel: "2+430",
    chainage_m: 2430,
    lat: 19.0715042,
    lon: 72.8731081,
  },
  {
    id: "bkc",
    srNo: 3,
    name: "BKC",
    fullName: "Bandra Kurla Complex (BKC)",
    chainageLabel: "3+300",
    chainage_m: 3300,
    lat: 19.0639449,
    lon: 72.871651,
  },
  {
    id: "kalina",
    srNo: 4,
    name: "Kalina",
    fullName: "Kalina, Santacruz East",
    chainageLabel: "5+280",
    chainage_m: 5280,
    lat: 19.0555244,
    lon: 72.8584055,
  },
  {
    id: "dharavi",
    srNo: 5,
    name: "Dharavi",
    fullName: "Dharavi",
    chainageLabel: "6+300",
    chainage_m: 6300,
    lat: 19.0497152,
    lon: 72.85105,
  },
  {
    id: "n-mahim",
    srNo: 6,
    name: "N–Mahim",
    fullName: "North Mahim",
    chainageLabel: "7+700",
    chainage_m: 7700,
    lat: 19.0480387,
    lon: 72.8398131,
  },
  {
    id: "mahim-creek-mouth",
    srNo: 7,
    name: "Mahim Creek mouth",
    fullName: "Mahim Creek mouth (Arabian Sea outfall)",
    chainageLabel: "7+760",
    chainage_m: 7760,
    lat: 19.0480339,
    lon: 72.8392525,
  },
];

/** Nearest named Mithi station to a chainage, with its full place name. */
export function nearestMithiStation(meters) {
  const m = Number(meters);
  if (!Number.isFinite(m) || !MITHI_LOCATIONS.length) return null;
  let best = MITHI_LOCATIONS[0];
  let bestD = Infinity;
  for (const loc of MITHI_LOCATIONS) {
    const d = Math.abs(loc.chainage_m - m);
    if (d < bestD) {
      bestD = d;
      best = loc;
    }
  }
  return {
    ...best,
    fullName: best.fullName || best.name,
    distanceM: bestD,
  };
}
