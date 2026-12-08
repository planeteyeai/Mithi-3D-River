const CLASS_IDS = ["none", "low", "moderate", "high", "very_high"];

/**
 * Read the class colors and period ranges from the supplied KML description.
 * Values are shown as periods only when the KML declares that unit.
 */
export function bankErosionClassesFromKml(kmlText) {
  const match = String(kmlText || "").match(
    /<(?:[\w.-]+:)?description\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?description\s*>/i,
  );
  if (!match) return [];
  const description = match[1]
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
  const hasPeriodUnit = /year-to-year periods?|periods with detected erosion/i.test(description);
  const rows = [];
  for (const line of description.split(/\r?\n/)) {
    const row = line.match(/#([0-9a-f]{6})\s+(\d+)\s*=\s*([^()]+?)\s*\(([^)]+)\)/i);
    if (!row) continue;
    const classIndex = Number(row[2]);
    const id = CLASS_IDS[classIndex];
    if (!id) continue;
    const sourceColor = `#${row[1].toUpperCase()}`;
    const range = row[4].trim().replace(/\s*-\s*/g, "–");
    rows.push({
      id,
      label: row[3].trim(),
      sourceColor,
      color: sourceColor,
      range: hasPeriodUnit ? `${range} periods` : range,
      valueText: hasPeriodUnit ? `${range} periods` : null,
      unit: hasPeriodUnit ? "periods" : null,
    });
  }
  return rows;
}

export const BANK_EROSION_CLASSES = [
  { id: "none", label: "No / Very Low Erosion", sourceColor: "#90EE90", color: "#90EE90", range: "0 periods", valueText: "0 periods", unit: "periods" },
  { id: "low", label: "Low Erosion", sourceColor: "#FFFF00", color: "#FFFF00", range: `1\u20132 periods`, valueText: `1\u20132 periods`, unit: "periods" },
  { id: "moderate", label: "Moderate Erosion", sourceColor: "#FFA500", color: "#FFA500", range: `3\u20134 periods`, valueText: `3\u20134 periods`, unit: "periods" },
  { id: "high", label: "High Erosion", sourceColor: "#FF0000", color: "#FF0000", range: `5\u20137 periods`, valueText: `5\u20137 periods`, unit: "periods" },
  { id: "very_high", label: "Very High Erosion", sourceColor: "#800000", color: "#800000", range: "8+ periods", valueText: "8+ periods", unit: "periods" },
];
