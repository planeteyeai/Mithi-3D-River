from __future__ import annotations
import argparse, base64, hashlib, json, re, struct, xml.etree.ElementTree as ET
from pathlib import Path

parser = argparse.ArgumentParser(description='Import Mithi yearly LULC KML rasters into the local project data catalog.')
parser.add_argument('source', nargs='?', default=r'C:\Users\Sahil.Rajankar\Downloads\LULC MITHI', help='Directory containing YYYY.kml files')
parser.add_argument('--root', default='.', help='Mithi project root')
args = parser.parse_args()
source = Path(args.source)
root = Path(args.root)
out_dir = root / 'public/data/hydrology/lulc'
manifest_path = root / 'src/eye/data/mithiLulcYears.generated.json'
out_dir.mkdir(parents=True, exist_ok=True)
manifest_path.parent.mkdir(parents=True, exist_ok=True)


def child(node, name):
    if node is None:
        return None
    return next((x for x in node.iter() if x.tag.rsplit('}', 1)[-1] == name), None)

rows = []
for kml in sorted(source.glob('20??.kml')):
    year_match = re.fullmatch(r'(20\d{2})', kml.stem)
    if not year_match:
        continue
    year = int(year_match.group(1))
    doc = ET.parse(kml).getroot()
    box = child(doc, 'LatLonBox')
    if box is None:
        raise SystemExit(f'{kml.name}: missing GroundOverlay LatLonBox')
    bounds = {name: float((child(box, name).text or '').strip()) for name in ('north', 'south', 'east', 'west')}
    if not (bounds['north'] > bounds['south'] and bounds['east'] > bounds['west']):
        raise SystemExit(f'{kml.name}: invalid bounds {bounds}')
    href = child(doc, 'href')
    encoded = (href.text or '').strip() if href is not None else ''
    match = re.fullmatch(r'data:image/png;base64,([A-Za-z0-9+/=\s]+)', encoded, re.I)
    if not match:
        raise SystemExit(f'{kml.name}: expected embedded PNG data URL')
    png = base64.b64decode(re.sub(r'\s+', '', match.group(1)), validate=True)
    if png[:8] != b'\x89PNG\r\n\x1a\n' or png[12:16] != b'IHDR':
        raise SystemExit(f'{kml.name}: embedded image is not a valid PNG')
    width, height = struct.unpack('>II', png[16:24])
    year_dir = out_dir / str(year)
    year_dir.mkdir(parents=True, exist_ok=True)
    image_path = year_dir / 'overlay.png'
    image_path.write_bytes(png)
    description = child(doc, 'description')
    description_text = (description.text or '').strip() if description is not None else ''
    description_text = description_text.replace('Â·', '·').replace('â€“', '–')
    rows.append({
        'year': year,
        'type': 'groundOverlay',
        'overlay': f'/data/hydrology/lulc/{year}/overlay.png',
        'bounds': bounds,
        'source': 'Mithi supplied annual LULC KML',
        'method': 'Sentinel-2 RF' if year == 2026 else 'AlphaEarth annual LULC',
        'sourceDescription': description_text,
        'width': width,
        'height': height,
        'sha256': hashlib.sha256(png).hexdigest(),
    })
    print(f'{year}: {width}x{height}, {len(png):,} PNG bytes, bounds={bounds}')
if not rows:
    raise SystemExit(f'No 20xx KML files found in {source}')
rows.sort(key=lambda row: row['year'])
manifest_path.write_text(json.dumps(rows, indent=2, ensure_ascii=False) + '\n', encoding='utf-8')
print(f'Wrote {len(rows)} years to {manifest_path}')
