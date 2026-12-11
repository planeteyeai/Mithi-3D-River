import json
import re
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
source = ROOT / "public/data/mithi/mula_mutha_river_depth_styled_full.kml"
output = ROOT / "public/data/mithi/mithi_river_depth_styled_full_overlay.png"
metadata_output = ROOT / "public/data/mithi/mithi_river_depth_styled_full.json"
width = height = 2048
bounds = {"north": 19.08782672, "south": 19.04514933, "east": 72.87929619, "west": 72.83456075}
xml = source.read_text(encoding="utf-8")
styles = {}
for style_id, abgr in re.findall(r'<Style\s+id="([^"]+)"[^>]*>[\s\S]*?<color>([\da-fA-F]{8})</color>[\s\S]*?</Style>', xml):
    styles[style_id] = ((int(abgr[6:8], 16), int(abgr[4:6], 16), int(abgr[2:4], 16), int(abgr[:2], 16)))

image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
draw = ImageDraw.Draw(image)
feature_rings = 0
for placemark in re.findall(r"<Placemark>([\s\S]*?)</Placemark>", xml):
    style_id = re.search(r"<styleUrl>#([^<]+)</styleUrl>", placemark)
    if not style_id or style_id.group(1) not in styles:
        continue
    rgba = styles[style_id.group(1)]
    for coordinates in re.findall(r"<coordinates>([\s\S]*?)</coordinates>", placemark):
        points = []
        for coord in coordinates.strip().split():
            vals = coord.split(",")
            if len(vals) < 2:
                continue
            lon, lat = float(vals[0]), float(vals[1])
            x = round((lon - bounds["west"]) / (bounds["east"] - bounds["west"]) * (width - 1))
            y = round((bounds["north"] - lat) / (bounds["north"] - bounds["south"]) * (height - 1))
            points.append((x, y))
        if len(points) >= 3:
            draw.polygon(points, fill=rgba)
            feature_rings += 1

image.save(output, optimize=True)
metadata_output.write_text(json.dumps({"source": str(source.relative_to(ROOT)), "generatedAt": datetime.now(timezone.utc).isoformat(), "bounds": bounds, "width": width, "height": height, "minDepth": 1.5, "maxDepth": 2.0, "binSize": 0.025, "featureRings": feature_rings, "palette": [{"id": key, "rgba": value} for key, value in styles.items()]}, indent=2), encoding="utf-8")
print(f"Wrote {output.relative_to(ROOT)} ({width}x{height}; {feature_rings} polygon rings)")
