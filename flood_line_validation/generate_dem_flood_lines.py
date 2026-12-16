#!/usr/bin/env python3
"""
Isolated Mithi River DEM flood-line generation + validation sandbox.

Reads existing repo DEM/KML in read-only mode (or CLI paths). Writes ONLY under
./flood_line_validation/output/. Does not modify the host application.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Optional
from xml.sax.saxutils import escape

import numpy as np
import rasterio
from rasterio import features, transform as rio_transform
from rasterio.enums import Resampling
from rasterio.merge import merge as rio_merge
from rasterio.warp import reproject as rio_reproject, calculate_default_transform
from scipy import ndimage
from shapely.geometry import (
    LineString,
    MultiLineString,
    MultiPolygon,
    Point,
    Polygon,
    box,
    mapping,
    shape,
)
from shapely.ops import linemerge, nearest_points, unary_union
from skimage import measure

# ---------------------------------------------------------------------------
# Configurable flood stages: local channel baseline + depth (MSL metres)
# ---------------------------------------------------------------------------
FLOOD_TIERS = [
    {
        "id": "alert",
        "name": "Alert (Yellow)",
        "depth_m": 0.80,
        "min_wse_mahim_m": 2.60,
        "corridor_m": 180.0,  # natural floodplain outside CSMIA
        "airport_corridor_m": 35.0,  # concrete wall / apron overtop
        "kml_color": "ff00d4e6",  # aabbggrr
        "html_color": "#e6d400",
    },
    {
        "id": "warning",
        "name": "Warning (Orange)",
        "depth_m": 1.60,
        "min_wse_mahim_m": 3.40,
        "corridor_m": 320.0,
        "airport_corridor_m": 75.0,
        "kml_color": "ff0080ff",
        "html_color": "#ff8000",
    },
    {
        "id": "danger",
        "name": "Danger (Red)",
        "depth_m": 2.60,
        "min_wse_mahim_m": 4.20,
        "corridor_m": 520.0,
        "airport_corridor_m": 140.0,  # perimeter road / taxiway edge only
        "kml_color": "ff0000ff",
        "html_color": "#ff0000",
    },
]

# Mahim Causeway / Bandra Reclamation → Vihar / Powai upstream target
OUTLET_LONLAT = (72.8345, 19.0415)
UPSTREAM_TARGET_LAT = 19.1450
UPSTREAM_HINT_LONLAT = (72.8970, 19.1450)

# Hard cut planes for bank LineStrings (and sea / open-water clip)
DOWNSTREAM_CUT_LAT = 19.0415  # just west of Mahim Causeway
UPSTREAM_CUT_LAT = 19.1435
MAHIM_CLIP_LAT = DOWNSTREAM_CUT_LAT
MAHIM_CLIP_LON = 72.8345

# CSMIA under-runway box culvert / raised flood walls (channelized reach)
AIRPORT_SOUTH_LAT = 19.0835  # north of Kurla / Taximen's Colony
AIRPORT_NORTH_LAT = 19.1015  # south of Safed Pul / Jarimari
# ~300 m–scale tapers into natural floodplain bottlenecks
AIRPORT_TAPER_SOUTH_LAT = 19.0730  # Kurla / Bail Bazar
AIRPORT_TAPER_NORTH_LAT = 19.1080  # Safed Pul / Saki Naka

# Channelized BKC / Vakola concrete embankments (south of CSMIA)
BKC_WALL_SOUTH_LAT = 19.0550
BKC_WALL_NORTH_LAT = 19.0835

# Sub-pixel working grid + wall crest burn-in
TARGET_DEM_RES_M = 5.0
WALL_CREST_ADD_M = 4.5
WALL_BAND_INNER_M = 2.0
WALL_BAND_OUTER_M = 12.0

# Bridge constriction backwater (applied upstream of each span)
BRIDGE_BACKWATER = [
    {"name": "Mahim Causeway", "lat": 19.0440, "head_m": 0.25},
    {"name": "Vakola / BKC Connector", "lat": 19.0600, "head_m": 0.35},
    {"name": "CST Road / Kurla Bridge", "lat": 19.0790, "head_m": 0.40},
    {"name": "LBS Marg / Bail Bazar", "lat": 19.0820, "head_m": 0.45},
    {"name": "Safed Pul / Andheri-Kurla Road", "lat": 19.1030, "head_m": 0.35},
]
BACKWATER_RAMP_M = 100.0  # distance over which head-loss ramps in upstream of span

# Station spacing for channel baseline profile
STATION_SPACING_M = 100.0
MIN_BANK_TURN_ANGLE_DEG = 35.0

# Soft residual end-cap disks (m) — primary clips are lat cut planes
ENDCAP_DOWN_M = 80.0
ENDCAP_UP_M = 80.0

# Channel seed half-width for hydrologic connectivity (m)
CHANNEL_SEED_HALFWIDTH_M = 60.0

# Contour / bank smoothing
GAUSS_SIGMA = 1.5
CHAIKIN_ITERS = 3
POLY_SIMPLIFY_TOL_DEG = 0.00012  # ~12–13 m; kills micro-pinch / tributary necks
SIMPLIFY_TOL_DEG = 0.00005
MAX_BANK_PARTS = 4
MAX_SPREAD_TARGET_M = 520.0
MORPH_STRUCT_3X3 = np.ones((3, 3), dtype=bool)


def _smoothstep01(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def corridor_width_at_lat(lat: float, tier: dict) -> float:
    """
    Lateral corridor half-width (m) from river channel edge.
    Tight CSMIA retaining-wall limits between 19.0835–19.1015°N with smooth
    tapers through Kurla/Bail Bazar and Safed Pul/Saki Naka bottlenecks.
    """
    wide = float(tier["corridor_m"])
    narrow = float(tier.get("airport_corridor_m", wide))
    if lat < AIRPORT_TAPER_SOUTH_LAT or lat > AIRPORT_TAPER_NORTH_LAT:
        return wide
    if AIRPORT_SOUTH_LAT <= lat <= AIRPORT_NORTH_LAT:
        return narrow
    if AIRPORT_TAPER_SOUTH_LAT <= lat < AIRPORT_SOUTH_LAT:
        t = _smoothstep01(
            (lat - AIRPORT_TAPER_SOUTH_LAT) / max(AIRPORT_SOUTH_LAT - AIRPORT_TAPER_SOUTH_LAT, 1e-9)
        )
        return wide + t * (narrow - wide)
    # AIRPORT_NORTH_LAT < lat <= AIRPORT_TAPER_NORTH_LAT
    t = _smoothstep01(
        (lat - AIRPORT_NORTH_LAT) / max(AIRPORT_TAPER_NORTH_LAT - AIRPORT_NORTH_LAT, 1e-9)
    )
    return narrow + t * (wide - narrow)


def corridor_width_grid(lat_grid: np.ndarray, tier: dict) -> np.ndarray:
    """Vectorized corridor half-width (m) for every DEM cell latitude."""
    wide = float(tier["corridor_m"])
    narrow = float(tier.get("airport_corridor_m", wide))
    lat = lat_grid.astype(np.float64, copy=False)
    out = np.full(lat.shape, wide, dtype=np.float64)

    # South taper: wide → narrow
    south = (lat >= AIRPORT_TAPER_SOUTH_LAT) & (lat < AIRPORT_SOUTH_LAT)
    if np.any(south):
        t = (lat[south] - AIRPORT_TAPER_SOUTH_LAT) / max(
            AIRPORT_SOUTH_LAT - AIRPORT_TAPER_SOUTH_LAT, 1e-9
        )
        t = np.clip(t, 0.0, 1.0)
        t = t * t * (3.0 - 2.0 * t)
        out[south] = wide + t * (narrow - wide)

    # Airport box culvert / flood walls
    airport = (lat >= AIRPORT_SOUTH_LAT) & (lat <= AIRPORT_NORTH_LAT)
    out[airport] = narrow

    # North taper: narrow → wide
    north = (lat > AIRPORT_NORTH_LAT) & (lat <= AIRPORT_TAPER_NORTH_LAT)
    if np.any(north):
        t = (lat[north] - AIRPORT_NORTH_LAT) / max(
            AIRPORT_TAPER_NORTH_LAT - AIRPORT_NORTH_LAT, 1e-9
        )
        t = np.clip(t, 0.0, 1.0)
        t = t * t * (3.0 - 2.0 * t)
        out[north] = narrow + t * (wide - narrow)
    return out


def build_variable_corridor_mask(
    river_mask: np.ndarray,
    lat_grid: np.ndarray,
    res_m: float,
    tier: dict,
) -> np.ndarray:
    """
    Corridor = river polygon ∪ cells within latitude-dependent metres of the
    channel edge (CSMIA walls tighter than natural floodplain).
    """
    dist_px = ndimage.distance_transform_edt(~river_mask.astype(bool))
    dist_m = dist_px * float(res_m)
    allowed = corridor_width_grid(lat_grid, tier)
    return river_mask.astype(bool) | (dist_m <= allowed)

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parent
OUT_DIR = HERE / "output"


# ---------------------------------------------------------------------------
# Discovery helpers
# ---------------------------------------------------------------------------
def find_default_dem() -> Optional[Path]:
    candidates = [
        REPO_ROOT / "public" / "data" / "mithi" / "fabdem_dtm.tif",
        REPO_ROOT / "public" / "data" / "FABDEM_DTM_FINAL.tif",
        REPO_ROOT / "public" / "data" / "mithi" / "FABDEM_DTM_FINAL.tif",
    ]
    for p in candidates:
        if p.is_file():
            return p
    for p in (REPO_ROOT / "public" / "data").rglob("*.tif"):
        if "fabdem" in p.name.lower() or "dtm" in p.name.lower() or "dem" in p.name.lower():
            return p
    return None


def find_default_river_kml() -> Optional[Path]:
    candidates = [
        REPO_ROOT / "public" / "data" / "mithi" / "MithiRiver_Border.kml",
        REPO_ROOT / "src" / "data" / "MithiRiver_Border.kml",
        REPO_ROOT / "public" / "data" / "mithi" / "mithi_river_water.kml",
        REPO_ROOT / "src" / "data" / "mithi_river_box.kml",
    ]
    for p in candidates:
        if p.is_file():
            return p
    return None


def find_default_centerline_kml() -> Optional[Path]:
    candidates = [
        REPO_ROOT
        / "public"
        / "data"
        / "mithi"
        / "chainage,upstream,mainstream,locations,livewater,depth"
        / "mithi_river_main_stream.kml",
        REPO_ROOT / "public" / "data" / "mithi" / "mithi_river_main_stream.kml",
        REPO_ROOT / "src" / "eye" / "data" / "mithi" / "mithi_river_main_stream.kml",
    ]
    for p in candidates:
        if p.is_file():
            return p
    return None


# ---------------------------------------------------------------------------
# Geometry I/O
# ---------------------------------------------------------------------------
def _parse_kml_coords(blob: str) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for tok in blob.strip().split():
        parts = tok.split(",")
        if len(parts) < 2:
            continue
        try:
            lon, lat = float(parts[0]), float(parts[1])
        except ValueError:
            continue
        if math.isfinite(lon) and math.isfinite(lat):
            pts.append((lon, lat))
    return pts


def load_polygons_from_kml(path: Path) -> list[Polygon]:
    text = path.read_text(encoding="utf-8", errors="ignore")
    polys: list[Polygon] = []
    for m in re.finditer(
        r"<Polygon\b[\s\S]*?<coordinates>([\s\S]*?)</coordinates>",
        text,
        flags=re.I,
    ):
        coords = _parse_kml_coords(m.group(1))
        if len(coords) >= 4:
            try:
                poly = Polygon(coords)
                if poly.is_valid and not poly.is_empty and poly.area > 0:
                    polys.append(poly)
                elif not poly.is_valid:
                    poly = poly.buffer(0)
                    if isinstance(poly, Polygon) and not poly.is_empty:
                        polys.append(poly)
            except Exception:
                continue
    if not polys:
        for m in re.finditer(
            r"<LinearRing\b[\s\S]*?<coordinates>([\s\S]*?)</coordinates>",
            text,
            flags=re.I,
        ):
            coords = _parse_kml_coords(m.group(1))
            if len(coords) >= 4:
                try:
                    poly = Polygon(coords).buffer(0)
                    if isinstance(poly, Polygon) and not poly.is_empty:
                        polys.append(poly)
                except Exception:
                    continue
    return polys


def load_lines_from_kml(path: Path) -> list[LineString]:
    text = path.read_text(encoding="utf-8", errors="ignore")
    lines: list[LineString] = []
    for m in re.finditer(
        r"<LineString\b[\s\S]*?<coordinates>([\s\S]*?)</coordinates>",
        text,
        flags=re.I,
    ):
        coords = _parse_kml_coords(m.group(1))
        if len(coords) >= 2:
            try:
                lines.append(LineString(coords))
            except Exception:
                continue
    return lines


def load_river_polygon(path: Path) -> Polygon:
    if path.suffix.lower() in {".geojson", ".json"}:
        data = json.loads(path.read_text(encoding="utf-8"))
        geoms = []
        if data.get("type") == "FeatureCollection":
            for f in data.get("features", []):
                g = shape(f["geometry"])
                if isinstance(g, (Polygon, MultiPolygon)):
                    geoms.append(g)
        else:
            g = shape(data)
            geoms.append(g)
        union = unary_union(geoms)
    else:
        polys = load_polygons_from_kml(path)
        if not polys:
            raise SystemExit(f"No polygon found in {path}")
        union = unary_union(polys)
    if isinstance(union, MultiPolygon):
        union = max(union.geoms, key=lambda g: g.area)
    if not isinstance(union, Polygon) or union.is_empty:
        raise SystemExit(f"Could not build river polygon from {path}")
    return union


def orient_line_downstream(line: LineString, outlet: tuple[float, float]) -> LineString:
    a = Point(line.coords[0])
    b = Point(line.coords[-1])
    o = Point(outlet)
    if a.distance(o) <= b.distance(o):
        return line
    return LineString(list(line.coords)[::-1])


def build_centerline_from_polygon(river: Polygon, outlet: tuple[float, float]) -> LineString:
    """N–S medial walk through the river polygon (Mahim → Powai/Vihar)."""
    minx, miny, maxx, maxy = river.bounds
    # Target full reach: Mahim Causeway cut → Powai/Vihar
    y0 = max(miny, DOWNSTREAM_CUT_LAT)
    y1 = min(maxy, UPSTREAM_CUT_LAT + 0.0015)
    n = max(120, int((y1 - y0) * 111_320.0 / 40.0))  # ~40 m steps
    pts: list[tuple[float, float]] = []
    for i in range(n + 1):
        t = i / n
        y = y0 + t * (y1 - y0)
        strip = box(minx - 0.02, y - 8e-5, maxx + 0.02, y + 8e-5)
        inter = river.intersection(strip)
        if inter.is_empty:
            continue
        c = inter.centroid
        if river.buffer(1e-5).contains(c) or river.distance(c) < 1e-4:
            pts.append((c.x, c.y))
    if len(pts) < 2:
        return orient_line_downstream(LineString(river.exterior.coords), outlet)
    # Deduplicate nearly identical points
    cleaned = [pts[0]]
    for p in pts[1:]:
        if math.hypot(p[0] - cleaned[-1][0], p[1] - cleaned[-1][1]) > 1e-6:
            cleaned.append(p)
    return orient_line_downstream(LineString(cleaned), outlet)


def load_or_build_centerline(
    river: Polygon,
    centerline_kml: Optional[Path],
    outlet: tuple[float, float],
) -> LineString:
    """Prefer a full Mahim→Powai polygon walk; stitch KML mainstream if helpful."""
    poly_cl = build_centerline_from_polygon(river, outlet)
    if centerline_kml and centerline_kml.is_file():
        lines = [ln for ln in load_lines_from_kml(centerline_kml) if ln.length > 0]
        if lines:
            merged = unary_union(lines)
            if isinstance(merged, LineString):
                kml_cl = orient_line_downstream(merged, outlet)
            elif isinstance(merged, MultiLineString):
                try:
                    merged = linemerge(merged)
                except ValueError:
                    pass
                if isinstance(merged, MultiLineString):
                    merged = max(merged.geoms, key=lambda g: g.length)
                kml_cl = orient_line_downstream(merged, outlet) if isinstance(merged, LineString) else None
            else:
                kml_cl = None
            if kml_cl is not None:
                kml_max_lat = max(c[1] for c in kml_cl.coords)
                poly_max_lat = max(c[1] for c in poly_cl.coords)
                # If KML stops short of Powai, keep polygon centreline for full reach
                if kml_max_lat >= UPSTREAM_TARGET_LAT - 0.01 and kml_max_lat >= poly_max_lat - 0.005:
                    return kml_cl
    return poly_cl


# ---------------------------------------------------------------------------
# DEM helpers
# ---------------------------------------------------------------------------
def meters_per_degree(lat: float) -> tuple[float, float]:
    m_lat = 111_320.0
    m_lon = 111_320.0 * math.cos(math.radians(lat))
    return m_lon, m_lat


def approx_m_res(transform, lat: float) -> float:
    m_lon, m_lat = meters_per_degree(lat)
    return float(0.5 * (abs(transform.a) * m_lon + abs(transform.e) * m_lat))


def deg_buffer(metres: float, lat: float) -> float:
    m_lon, m_lat = meters_per_degree(lat)
    return metres / max(min(m_lon, m_lat), 1.0)


def reproject_geom_to_crs(geom, src_crs, dst_crs):
    if src_crs == dst_crs:
        return geom
    from pyproj import Transformer
    from shapely.ops import transform as shp_transform

    transformer = Transformer.from_crs(src_crs, dst_crs, always_xy=True)
    return shp_transform(lambda x, y, z=None: transformer.transform(x, y), geom)


COPERNICUS_N19_E072_URL = (
    "https://copernicus-dem-30m.s3.amazonaws.com/"
    "Copernicus_DSM_COG_10_N19_00_E072_00_DEM/"
    "Copernicus_DSM_COG_10_N19_00_E072_00_DEM.tif"
)


def clip_dem_dataset(src, bbox: tuple[float, float, float, float], out_path: Path) -> Path:
    west, south, east, north = bbox
    window = rasterio.windows.from_bounds(west, south, east, north, transform=src.transform)
    window = window.intersection(rasterio.windows.Window(0, 0, src.width, src.height))
    if window.width <= 0 or window.height <= 0:
        raise RuntimeError(f"Clip window empty for bbox={bbox}")
    # Align to integer pixels
    window = window.round_offsets().round_lengths()
    data = src.read(1, window=window)
    transform = src.window_transform(window)
    profile = src.profile.copy()
    profile.update(
        height=int(window.height),
        width=int(window.width),
        transform=transform,
        compress="deflate",
        driver="GTiff",
    )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with rasterio.open(out_path, "w", **profile) as dst:
        dst.write(data, 1)
    return out_path


def fetch_copernicus_window(bbox: tuple[float, float, float, float], out_tif: Path) -> Path:
    """
    Window-read the public AWS Copernicus GLO-30 COG (N19/E072) for the Mithi bbox.
    Prefers /vsicurl/ ranged reads; falls back to a full tile download if needed.
    """
    url = COPERNICUS_N19_E072_URL
    vsi = f"/vsicurl/{url}"
    print(f"[dem] Window-reading Copernicus GLO-30 COG…\n        {url}")
    try:
        with rasterio.open(vsi) as src:
            return clip_dem_dataset(src, bbox, out_tif)
    except Exception as vsi_exc:
        print(f"[dem] /vsicurl/ failed ({vsi_exc}); downloading clipped tile via HTTP…")
        try:
            import requests

            # Stream full tile then clip locally (tile is ~1°; acceptable for sandbox)
            r = requests.get(url, timeout=600, stream=True)
            if r.status_code != 200:
                raise RuntimeError(f"HTTP {r.status_code}")
            raw = OUT_DIR / "copernicus_n19_e072_full.tif"
            raw.parent.mkdir(parents=True, exist_ok=True)
            with open(raw, "wb") as f:
                for chunk in r.iter_content(chunk_size=1 << 20):
                    if chunk:
                        f.write(chunk)
            with rasterio.open(raw) as src:
                return clip_dem_dataset(src, bbox, out_tif)
        except Exception as exc:
            raise SystemExit(
                "Copernicus DEM fetch failed.\n"
                f"  detail: {exc}\n"
                "  Pass --dem covering Mahim Bay → 19.145°N."
            ) from exc


def ensure_dem_covers_river(
    dem_path: Optional[Path],
    river: Polygon,
    buffer_km: float,
) -> Path:
    """
    Use local FABDEM when present; if it does not cover Mahim→19.145°N,
    mosaic / replace with Copernicus GLO-30 clipped to the river bbox.
    """
    minx, miny, maxx, maxy = river.bounds
    lat0 = 0.5 * (miny + maxy)
    m_lon, m_lat = meters_per_degree(lat0)
    bx = (buffer_km * 1000.0) / m_lon
    by = (buffer_km * 1000.0) / m_lat
    # Force coverage of outlet → Powai/Vihar target
    need_south = min(miny, DOWNSTREAM_CUT_LAT) - by
    need_north = max(maxy, UPSTREAM_TARGET_LAT) + by
    need_west = minx - bx
    need_east = maxx + bx
    need_bbox = (need_west, need_south, need_east, need_north)

    def covers(path: Path) -> bool:
        with rasterio.open(path) as ds:
            b = ds.bounds
            return (
                b.left <= need_west + 1e-4
                and b.bottom <= need_south + 1e-4
                and b.right >= need_east - 1e-4
                and b.top >= need_north - 1e-4
            )

    if dem_path and dem_path.is_file() and covers(dem_path):
        return dem_path

    work = OUT_DIR / "working_dem_mithi.tif"
    cop_clip = OUT_DIR / "copernicus_mithi_clip.tif"
    if not (cop_clip.is_file() and covers(cop_clip)):
        fetch_copernicus_window(need_bbox, cop_clip)

    if dem_path and dem_path.is_file():
        print(
            f"[dem] Local DEM incomplete for full reach to {UPSTREAM_TARGET_LAT}°N — "
            "mosaicking FABDEM over Copernicus GLO-30…"
        )
        with rasterio.open(dem_path) as a, rasterio.open(cop_clip) as b:
            mosaic, transform = rio_merge([a, b], method="first")  # prefer FABDEM
            profile = a.profile.copy()
            profile.update(
                height=mosaic.shape[1],
                width=mosaic.shape[2],
                transform=transform,
                compress="deflate",
                driver="GTiff",
            )
            tmp = OUT_DIR / "_mosaic_tmp.tif"
            with rasterio.open(tmp, "w", **profile) as dst:
                dst.write(mosaic)
        with rasterio.open(tmp) as src:
            return clip_dem_dataset(src, need_bbox, work)

    print("[dem] No local DEM — using Copernicus GLO-30 clipped to Mithi bbox…")
    return cop_clip if covers(cop_clip) else fetch_copernicus_window(need_bbox, work)


def resample_dem_to_resolution(
    src_path: Path,
    target_res_m: float,
    out_path: Path,
) -> Path:
    """Bicubic-resample DEM onto a ~target_res_m geographic grid."""
    with rasterio.open(src_path) as src:
        lat_mid = 0.5 * (src.bounds.bottom + src.bounds.top)
        m_lon, m_lat = meters_per_degree(lat_mid)
        dst_res_x = target_res_m / m_lon
        dst_res_y = target_res_m / m_lat
        transform, width, height = calculate_default_transform(
            src.crs,
            src.crs,
            src.width,
            src.height,
            *src.bounds,
            resolution=(dst_res_x, dst_res_y),
        )
        # Guard extreme sizes
        if width * height > 25_000_000:
            raise SystemExit(
                f"Resampled DEM would be {width}×{height} (>25M cells). "
                "Pass a tighter --dem clip or larger --target-res."
            )
        profile = src.profile.copy()
        profile.update(
            transform=transform,
            width=width,
            height=height,
            dtype="float32",
            compress="deflate",
            nodata=np.nan,
            driver="GTiff",
        )
        data = np.full((height, width), np.nan, dtype=np.float32)
        rio_reproject(
            source=rasterio.band(src, 1),
            destination=data,
            src_transform=src.transform,
            src_crs=src.crs,
            dst_transform=transform,
            dst_crs=src.crs,
            resampling=Resampling.cubic,
            src_nodata=src.nodata,
            dst_nodata=np.nan,
        )
        out_path.parent.mkdir(parents=True, exist_ok=True)
        with rasterio.open(out_path, "w", **profile) as dst:
            dst.write(data, 1)
        print(
            f"[dem] resampled   : {src.width}×{src.height} → {width}×{height} "
            f"@ ≈{target_res_m:.1f} m (cubic)"
        )
    return out_path


def burn_retaining_walls(
    dem: np.ndarray,
    transform,
    river: Polygon,
    lat0: float,
) -> tuple[np.ndarray, int]:
    """
    Raise DEM by WALL_CREST_ADD_M along a thin band just outside the channel
    for CSMIA airport culvert walls and channelized BKC embankments.
    """
    out = dem.copy()
    wall_band = river.buffer(deg_buffer(WALL_BAND_OUTER_M, lat0)).difference(
        river.buffer(deg_buffer(WALL_BAND_INNER_M, lat0))
    )
    if wall_band.is_empty:
        return out, 0
    minx, _, maxx, _ = river.bounds
    zones = []
    for y0, y1 in (
        (BKC_WALL_SOUTH_LAT, BKC_WALL_NORTH_LAT),
        (AIRPORT_SOUTH_LAT, AIRPORT_NORTH_LAT),
    ):
        strip = box(minx - 0.05, y0, maxx + 0.05, y1)
        part = wall_band.intersection(strip)
        if not part.is_empty:
            zones.append(part)
    if not zones:
        return out, 0
    wall_geom = unary_union(zones)
    mask = features.geometry_mask(
        [mapping(wall_geom)],
        out_shape=dem.shape,
        transform=transform,
        invert=True,
    )
    n = int(mask.sum())
    if n:
        out[mask] = out[mask] + WALL_CREST_ADD_M
    print(
        f"[dem] wall burn-in : +{WALL_CREST_ADD_M:.1f} m crest on {n} cells "
        f"(BKC {BKC_WALL_SOUTH_LAT}–{BKC_WALL_NORTH_LAT}°N · "
        f"CSMIA {AIRPORT_SOUTH_LAT}–{AIRPORT_NORTH_LAT}°N)"
    )
    return out, n


def bridge_chainages(centerline: LineString, lat0: float) -> list[tuple[str, float, float]]:
    """Map bridge latitudes to centreline chainage (m from outlet)."""
    cum = cumulative_distances(centerline, lat0)
    coords = np.asarray(centerline.coords, dtype=float)
    out = []
    for br in BRIDGE_BACKWATER:
        # nearest centreline vertex to the bridge latitude (same lon preference)
        j = int(np.argmin(np.abs(coords[:, 1] - br["lat"])))
        out.append((br["name"], float(cum[j]), float(br["head_m"])))
    out.sort(key=lambda t: t[1])
    return out


def backwater_addon_grid(
    chainage: np.ndarray,
    bridges: list[tuple[str, float, float]],
) -> np.ndarray:
    """
    Cumulative head-loss upstream of each bridge constriction.
    Ramps over BACKWATER_RAMP_M immediately upstream of the span.
    """
    add = np.zeros(chainage.shape, dtype=np.float64)
    for _name, ch, head in bridges:
        dist_up = chainage - ch
        ramp = np.clip(dist_up / max(BACKWATER_RAMP_M, 1.0), 0.0, 1.0)
        add += head * ramp
    return add


def load_control_points(path: Path) -> list[dict]:
    """
    Load MWRD/BMC control points from CSV or GeoJSON.
    Expected fields: lat, lon, tier (alert|warning|danger), wse_m
    """
    pts: list[dict] = []
    if path.suffix.lower() in {".geojson", ".json"}:
        data = json.loads(path.read_text(encoding="utf-8"))
        feats = data.get("features", [data] if data.get("type") == "Feature" else [])
        for f in feats:
            props = f.get("properties") or {}
            geom = f.get("geometry") or {}
            coords = geom.get("coordinates") or []
            if len(coords) < 2:
                continue
            lon, lat = float(coords[0]), float(coords[1])
            tier = str(props.get("tier") or props.get("Tier_id") or "").strip().lower()
            wse = props.get("wse_m", props.get("wse", props.get("elevation")))
            if not tier or wse is None:
                continue
            pts.append({"lat": lat, "lon": lon, "tier": tier, "wse_m": float(wse)})
    else:
        import csv

        with path.open(newline="", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            for row in reader:
                keys = {k.lower().strip(): v for k, v in row.items() if k}
                try:
                    lat = float(keys.get("lat") or keys.get("latitude"))
                    lon = float(keys.get("lon") or keys.get("lng") or keys.get("longitude"))
                    tier = str(keys.get("tier") or keys.get("tier_id") or "").strip().lower()
                    wse = float(keys.get("wse_m") or keys.get("wse") or keys.get("elevation"))
                except (TypeError, ValueError):
                    continue
                if tier not in {"alert", "warning", "danger", "yellow", "orange", "red"}:
                    continue
                if tier == "yellow":
                    tier = "alert"
                if tier == "orange":
                    tier = "warning"
                if tier == "red":
                    tier = "danger"
                pts.append({"lat": lat, "lon": lon, "tier": tier, "wse_m": wse})
    print(f"[calib] control pts : {len(pts)} from {path}")
    return pts


def calibration_delta_along_chainage(
    control_pts: list[dict],
    tier_id: str,
    centerline: LineString,
    cum: np.ndarray,
    modeled_wse_at_point,
) -> tuple[np.ndarray, np.ndarray]:
    """
    Build (station_chainage, residual_m) so official WSE − modeled WSE can be
    interpolated along the reach for this tier.
    """
    chains: list[float] = []
    resid: list[float] = []
    for p in control_pts:
        if p["tier"] != tier_id:
            continue
        pt = Point(p["lon"], p["lat"])
        # nearest vertex chainage
        coords = np.asarray(centerline.coords, dtype=float)
        j = int(np.argmin((coords[:, 0] - pt.x) ** 2 + (coords[:, 1] - pt.y) ** 2))
        ch = float(cum[j])
        modeled = float(modeled_wse_at_point(pt.x, pt.y))
        if not math.isfinite(modeled):
            continue
        chains.append(ch)
        resid.append(float(p["wse_m"]) - modeled)
    if not chains:
        return np.array([0.0, float(cum[-1])]), np.array([0.0, 0.0])
    order = np.argsort(chains)
    ch_arr = np.asarray(chains, dtype=float)[order]
    r_arr = np.asarray(resid, dtype=float)[order]
    # Anchor ends with zero residual if no control near outlet/upstream
    if ch_arr[0] > 50.0:
        ch_arr = np.insert(ch_arr, 0, 0.0)
        r_arr = np.insert(r_arr, 0, r_arr[0])
    if ch_arr[-1] < float(cum[-1]) - 50.0:
        ch_arr = np.append(ch_arr, float(cum[-1]))
        r_arr = np.append(r_arr, r_arr[-1])
    return ch_arr, r_arr


def prune_sharp_folds(
    coords: list[tuple[float, float]],
    min_angle_deg: float = MIN_BANK_TURN_ANGLE_DEG,
) -> list[tuple[float, float]]:
    """Remove vertices that create hairpin fold-backs (turning angle < min_angle)."""
    if len(coords) < 3:
        return coords
    min_rad = math.radians(min_angle_deg)
    pts = list(coords)
    changed = True
    # Iterate until stable (bounded)
    for _ in range(8):
        if len(pts) < 3:
            break
        keep = [pts[0]]
        changed = False
        for i in range(1, len(pts) - 1):
            ax, ay = keep[-1]
            bx, by = pts[i]
            cx, cy = pts[i + 1]
            v1x, v1y = ax - bx, ay - by
            v2x, v2y = cx - bx, cy - by
            n1 = math.hypot(v1x, v1y)
            n2 = math.hypot(v2x, v2y)
            if n1 < 1e-12 or n2 < 1e-12:
                changed = True
                continue
            cos_a = max(-1.0, min(1.0, (v1x * v2x + v1y * v2y) / (n1 * n2)))
            ang = math.acos(cos_a)  # interior turning 0..π; fold-back ~ small
            if ang < min_rad:
                changed = True
                continue
            keep.append(pts[i])
        keep.append(pts[-1])
        pts = keep
        if not changed:
            break
    return pts


# ---------------------------------------------------------------------------
# Flood computation
# ---------------------------------------------------------------------------
@dataclass
class TierResult:
    tier: dict
    wet_mask: np.ndarray
    bank_line: LineString | MultiLineString
    area_km2: float
    max_spread_m: float
    bank_elev_min: float
    bank_elev_max: float
    endcap_ok: bool
    wse_down_m: float
    wse_up_m: float
    n_bank_parts: int


def cumulative_distances(line: LineString, lat0: float) -> np.ndarray:
    coords = np.asarray(line.coords, dtype=float)
    m_lon, m_lat = meters_per_degree(lat0)
    dxy = np.diff(coords, axis=0)
    seg = np.hypot(dxy[:, 0] * m_lon, dxy[:, 1] * m_lat)
    return np.concatenate([[0.0], np.cumsum(seg)])


def densify_line_metres(line: LineString, spacing_m: float, lat0: float) -> tuple[np.ndarray, np.ndarray]:
    """Return (Nx2 lon/lat stations, chainage_m) at ~spacing_m along line."""
    cum = cumulative_distances(line, lat0)
    total = float(cum[-1])
    if total <= 0:
        coords = np.asarray(line.coords, dtype=float)
        return coords, np.zeros(len(coords))
    targets = np.arange(0.0, total + 0.5 * spacing_m, spacing_m)
    if targets[-1] < total:
        targets = np.append(targets, total)
    coords = np.asarray(line.coords, dtype=float)
    out = np.zeros((targets.size, 2), dtype=float)
    for i, s in enumerate(targets):
        j = int(np.searchsorted(cum, s, side="right") - 1)
        j = max(0, min(j, len(cum) - 2))
        seg_len = cum[j + 1] - cum[j]
        t = 0.0 if seg_len <= 0 else (s - cum[j]) / seg_len
        out[i] = coords[j] * (1 - t) + coords[j + 1] * t
    return out, targets


def sample_channel_baseline_at(
    lon: float,
    lat: float,
    dem: np.ndarray,
    transform,
    river_mask: np.ndarray,
    half_win: int = 2,
) -> float:
    """Local channel baseline = low percentile of DEM inside river polygon near station."""
    r, c = rio_transform.rowcol(transform, lon, lat)
    if not (0 <= r < dem.shape[0] and 0 <= c < dem.shape[1]):
        return float("nan")
    r0, r1 = max(0, r - half_win), min(dem.shape[0], r + half_win + 1)
    c0, c1 = max(0, c - half_win), min(dem.shape[1], c + half_win + 1)
    patch = dem[r0:r1, c0:c1]
    inside = river_mask[r0:r1, c0:c1]
    vals = patch[inside & np.isfinite(patch)]
    if vals.size == 0:
        vals = patch[np.isfinite(patch)]
    if vals.size == 0:
        return float("nan")
    return float(np.nanpercentile(vals, 10))


def build_monotonic_baseline(
    centerline: LineString,
    dem: np.ndarray,
    transform,
    lat0: float,
    river_mask: np.ndarray,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Sample channel baseline every STATION_SPACING_M, then enforce
    non-decreasing elevation from outlet → upstream (backwater-capable).
    Returns station_xy, station_chainage_m, baseline_m.
    """
    xy, chain = densify_line_metres(centerline, STATION_SPACING_M, lat0)
    raw = np.array(
        [
            sample_channel_baseline_at(float(x), float(y), dem, transform, river_mask, half_win=2)
            for x, y in xy
        ],
        dtype=float,
    )
    good = np.isfinite(raw)
    if not good.any():
        raise SystemExit("Could not sample any DEM elevations along centreline.")
    idx = np.arange(raw.size)
    raw[~good] = np.interp(idx[~good], idx[good], raw[good])
    if raw.size >= 5:
        kernel = np.array([0.15, 0.20, 0.30, 0.20, 0.15])
        pad = 2
        padded = np.pad(raw, pad, mode="edge")
        raw = np.convolve(padded, kernel, mode="valid")
    # Soften Mahim tidal stations so bridge/pier samples don't inflate the bed
    tidal_n = max(3, int(800.0 / STATION_SPACING_M))
    raw[0] = min(float(raw[0]), 1.8)
    raw[:tidal_n] = np.minimum(raw[:tidal_n], float(np.nanmedian(raw[:tidal_n])))
    baseline = np.maximum.accumulate(raw)
    return xy, chain, baseline


def interpolate_profile_to_chainage(
    chainage_grid: np.ndarray,
    station_chain: np.ndarray,
    station_vals: np.ndarray,
) -> np.ndarray:
    return np.interp(
        chainage_grid.ravel(),
        station_chain,
        station_vals,
        left=station_vals[0],
        right=station_vals[-1],
    ).reshape(chainage_grid.shape)


def project_points_to_chainage(
    xs: np.ndarray,
    ys: np.ndarray,
    line: LineString,
    cum: np.ndarray,
) -> np.ndarray:
    coords = np.asarray(line.coords, dtype=float)
    out = np.zeros(xs.shape, dtype=np.float64)
    flat_x = xs.ravel()
    flat_y = ys.ravel()
    chunk = 20000
    for i0 in range(0, flat_x.size, chunk):
        i1 = min(flat_x.size, i0 + chunk)
        qx = flat_x[i0:i1][:, None]
        qy = flat_y[i0:i1][:, None]
        dx = coords[None, :, 0] - qx
        dy = coords[None, :, 1] - qy
        d2 = dx * dx + dy * dy
        j = np.argmin(d2, axis=1)
        out.ravel()[i0:i1] = cum[j]
    return out


def keep_connected_to_seed(mask: np.ndarray, seed: np.ndarray) -> np.ndarray:
    labeled, n = ndimage.label(mask)
    if n == 0:
        return np.zeros_like(mask, dtype=bool)
    seed_labels = set(np.unique(labeled[seed & (labeled > 0)]))
    seed_labels.discard(0)
    if not seed_labels:
        sizes = ndimage.sum(mask, labeled, index=range(1, n + 1))
        keep = int(np.argmax(sizes)) + 1
        return labeled == keep
    out = np.zeros_like(mask, dtype=bool)
    for lab in seed_labels:
        out |= labeled == lab
    return out


def chaikin_smooth(coords: list[tuple[float, float]], iterations: int = 3) -> list[tuple[float, float]]:
    if len(coords) < 3:
        return coords
    pts = list(coords)
    for _ in range(iterations):
        new: list[tuple[float, float]] = [pts[0]]
        for i in range(len(pts) - 1):
            p, q = pts[i], pts[i + 1]
            new.append((0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1]))
            new.append((0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]))
        new.append(pts[-1])
        pts = new
    return pts


def side_of_line(pt: Point, line: LineString) -> float:
    """Signed cross product vs nearest centreline segment (>0 = left)."""
    d = line.project(pt)
    # local tangent via small epsilon along line
    total = line.length
    d0 = max(0.0, d - total * 1e-4)
    d1 = min(total, d + total * 1e-4)
    a = line.interpolate(d0)
    b = line.interpolate(d1)
    tx, ty = b.x - a.x, b.y - a.y
    c = line.interpolate(d)
    rx, ry = pt.x - c.x, pt.y - c.y
    return tx * ry - ty * rx


def wet_mask_to_polygon(mask: np.ndarray, transform, spine: Optional[LineString] = None) -> Optional[Polygon]:
    """
    Vectorize wet mask → union of components that touch the river spine,
    then simplify to kill stair-step lobes (avoids dropping the narrow northern finger).
    """
    geoms = []
    for geom, val in features.shapes(
        mask.astype(np.uint8),
        mask=mask.astype(bool),
        transform=transform,
    ):
        if int(val) != 1:
            continue
        g = shape(geom)
        if g.is_empty:
            continue
        if not g.is_valid:
            g = g.buffer(0)
        if isinstance(g, (Polygon, MultiPolygon)) and not g.is_empty:
            geoms.append(g)
    if not geoms:
        return None
    if spine is not None:
        buf = spine.buffer(deg_buffer(120.0, 19.09))
        kept = [g for g in geoms if g.intersects(buf)]
        if kept:
            geoms = kept
    union = unary_union(geoms)
    if isinstance(union, MultiPolygon):
        # Prefer union of all spine-touching parts, not only the fattest lobe
        union = unary_union(list(union.geoms))
        if isinstance(union, MultiPolygon):
            union = max(union.geoms, key=lambda g: g.area)
    if not isinstance(union, Polygon) or union.is_empty:
        return None
    simp = union.simplify(POLY_SIMPLIFY_TOL_DEG, preserve_topology=True)
    if isinstance(simp, MultiPolygon):
        simp = unary_union(list(simp.geoms))
        if isinstance(simp, MultiPolygon):
            simp = max(simp.geoms, key=lambda g: g.area)
    if not isinstance(simp, Polygon) or simp.is_empty:
        return None
    return simp


def clip_polygon_to_reach_band(poly: Polygon) -> Optional[Polygon]:
    """Keep only the flood polygon between Mahim and Powai cut latitudes."""
    minx, _, maxx, _ = poly.bounds
    band = box(minx - 0.05, DOWNSTREAM_CUT_LAT, maxx + 0.05, UPSTREAM_CUT_LAT)
    clipped = poly.intersection(band)
    if clipped.is_empty:
        return None
    if isinstance(clipped, MultiPolygon):
        clipped = unary_union(list(clipped.geoms))
        if isinstance(clipped, MultiPolygon):
            clipped = max(clipped.geoms, key=lambda g: g.area)
    if not isinstance(clipped, Polygon) or clipped.is_empty:
        return None
    return clipped


def _arc_between_indices(coords: list[tuple[float, float]], i0: int, i1: int) -> list[tuple[float, float]]:
    n = len(coords)
    if n < 2 or i0 == i1:
        return []
    out = [coords[i0]]
    i = i0
    while i != i1:
        i = (i + 1) % n
        out.append(coords[i])
        if len(out) > n + 2:
            break
    return out


def enforce_monotonic_chainage(
    pts: list[tuple[float, float]],
    centerline: LineString,
    m_lon: float,
    m_lat: float,
) -> list[tuple[float, float]]:
    """
    Keep a strictly increasing projection along the centreline so banks cannot
    hairpin / fold back on themselves.
    """
    if len(pts) < 3:
        return pts
    scored = []
    for x, y in pts:
        p = Point(x, y)
        scored.append((centerline.project(p), x, y))
    # Prefer downstream→upstream order
    if scored[0][0] > scored[-1][0]:
        scored = list(reversed(scored))

    mono: list[tuple[float, float, float]] = [scored[0]]
    min_step = 1e-7  # degrees-of-line projection
    for s, x, y in scored[1:]:
        if s + min_step >= mono[-1][0]:
            # also reject huge lateral spikes vs previous
            d = math.hypot((x - mono[-1][1]) * m_lon, (y - mono[-1][2]) * m_lat)
            if d < 350.0 or s - mono[-1][0] > 0.00015:
                mono.append((s, x, y))
    # densify gaps lightly by keeping only chainage-sorted unique
    out = [(x, y) for _, x, y in mono]
    # Drop residual local reversals in latitude-along-progress sense
    if len(out) >= 4:
        cleaned = [out[0]]
        last_s = centerline.project(Point(out[0]))
        for p in out[1:]:
            s = centerline.project(Point(p))
            if s >= last_s - 1e-9:
                cleaned.append(p)
                last_s = max(last_s, s)
        out = cleaned
    return out


def _finalize_bank_polyline(
    pts: list[tuple[float, float]],
    centerline: LineString,
    m_lon: float,
    m_lat: float,
) -> Optional[LineString]:
    if len(pts) < 6:
        return None
    pts = [
        (x, y)
        for x, y in pts
        if y >= DOWNSTREAM_CUT_LAT - 1e-6
        and y <= UPSTREAM_CUT_LAT + 1e-6
        and x >= MAHIM_CLIP_LON
    ]
    pts = enforce_monotonic_chainage(pts, centerline, m_lon, m_lat)
    if len(pts) < 6:
        return None
    if len(pts) >= 5:
        arr = np.asarray(pts, dtype=float)
        ker = np.array([0.1, 0.2, 0.4, 0.2, 0.1])
        pad = 2
        sm = np.vstack(
            [
                np.convolve(np.pad(arr[:, 0], pad, mode="edge"), ker, mode="valid"),
                np.convolve(np.pad(arr[:, 1], pad, mode="edge"), ker, mode="valid"),
            ]
        ).T
        pts = [(float(x), float(y)) for x, y in sm]
        pts = enforce_monotonic_chainage(pts, centerline, m_lon, m_lat)
    smoothed = chaikin_smooth(pts, iterations=CHAIKIN_ITERS)
    smoothed = enforce_monotonic_chainage(smoothed, centerline, m_lon, m_lat)
    smoothed = prune_sharp_folds(smoothed, MIN_BANK_TURN_ANGLE_DEG)
    try:
        ln = LineString(smoothed).simplify(SIMPLIFY_TOL_DEG, preserve_topology=True)
    except Exception:
        return None
    if ln.is_empty or ln.length < 0.005:
        return None
    # Final monotonic + fold prune on simplified vertices
    final_pts = enforce_monotonic_chainage(list(ln.coords), centerline, m_lon, m_lat)
    final_pts = prune_sharp_folds(final_pts, MIN_BANK_TURN_ANGLE_DEG)
    if len(final_pts) < 4:
        return None
    try:
        return LineString(final_pts)
    except Exception:
        return None


def mask_to_left_right_banks(
    mask: np.ndarray,
    transform,
    centerline: LineString,
    lat0: float,
    tier: dict,
) -> MultiLineString | LineString:
    """
    Close + fill wet mask → Gaussian soften → sample Left/Right wet edges on
    every centreline station between Mahim and Powai cut planes → Chaikin /
    Douglas-Peucker with strict chainage monotonicity (no hairpin fold-backs).
    """
    if not mask.any():
        return LineString()

    closed = ndimage.binary_closing(mask, iterations=2)
    closed = ndimage.binary_opening(closed, structure=MORPH_STRUCT_3X3)
    closed = ndimage.binary_fill_holes(closed)
    # Thicken narrow upstream fingers so edges stay continuous
    closed = ndimage.binary_dilation(closed, iterations=1)
    closed = ndimage.binary_fill_holes(closed)
    soft = ndimage.gaussian_filter(closed.astype(np.float64), sigma=GAUSS_SIGMA)
    wet = soft >= 0.45
    wet = ndimage.binary_closing(wet, iterations=1)
    wet = ndimage.binary_opening(wet, structure=MORPH_STRUCT_3X3)
    wet = ndimage.binary_fill_holes(wet)

    m_lon, m_lat = meters_per_degree(lat0)
    spacing_m = 30.0
    xy, _chain = densify_line_metres(centerline, spacing_m, lat0)
    keep = (xy[:, 1] >= DOWNSTREAM_CUT_LAT) & (xy[:, 1] <= UPSTREAM_CUT_LAT)
    xy = xy[keep]
    if xy.shape[0] < 8:
        return LineString()

    step_m = 6.0
    left_pts: list[tuple[float, float]] = []
    right_pts: list[tuple[float, float]] = []

    for i in range(xy.shape[0]):
        lon, lat = float(xy[i, 0]), float(xy[i, 1])
        if lon < MAHIM_CLIP_LON:
            continue
        half_search_m = corridor_width_at_lat(lat, tier) + 40.0
        if i < xy.shape[0] - 1:
            tx, ty = float(xy[i + 1, 0] - lon), float(xy[i + 1, 1] - lat)
        else:
            tx, ty = float(lon - xy[i - 1, 0]), float(lat - xy[i - 1, 1])
        tlen = math.hypot(tx * m_lon, ty * m_lat)
        if tlen < 1e-6:
            continue
        tmx, tmy = (tx * m_lon) / tlen, (ty * m_lat) / tlen
        nx, ny = -tmy, tmx

        def outer(sign: float, half_m: float = half_search_m) -> Optional[tuple[float, float]]:
            last = None
            for s in range(0, int(half_m / step_m) + 1):
                dist = s * step_m
                olon = lon + sign * nx * dist / m_lon
                olat = lat + sign * ny * dist / m_lat
                if olat < DOWNSTREAM_CUT_LAT or olat > UPSTREAM_CUT_LAT or olon < MAHIM_CLIP_LON:
                    break
                r, c = rio_transform.rowcol(transform, olon, olat)
                if not (0 <= r < wet.shape[0] and 0 <= c < wet.shape[1]):
                    break
                if wet[r, c]:
                    last = (olon, olat)
                elif last is not None:
                    return last
            return last

        lp, rp = outer(+1.0), outer(-1.0)
        if lp:
            left_pts.append(lp)
        if rp:
            right_pts.append(rp)

    left = _finalize_bank_polyline(left_pts, centerline, m_lon, m_lat)
    right = _finalize_bank_polyline(right_pts, centerline, m_lon, m_lat)
    parts = [p for p in (left, right) if p is not None]

    # Optional: refine with polygon exterior arcs if they cover a longer reach
    poly = wet_mask_to_polygon(wet, transform, spine=centerline)
    if poly is not None:
        poly = clip_polygon_to_reach_band(poly)
    if poly is not None:
        coords = list(poly.exterior.coords)
        if len(coords) >= 4 and coords[0] == coords[-1]:
            coords = coords[:-1]
        mid_lon = float(np.mean([c[0] for c in centerline.coords]))
        i_down = int(
            np.argmin(
                [math.hypot((x - mid_lon) * m_lon, (y - DOWNSTREAM_CUT_LAT) * m_lat) for x, y in coords]
            )
        )
        i_up = int(
            np.argmin(
                [math.hypot((x - mid_lon) * m_lon, (y - UPSTREAM_CUT_LAT) * m_lat) for x, y in coords]
            )
        )
        if i_down != i_up:
            for arc in (
                _arc_between_indices(coords, i_down, i_up),
                _arc_between_indices(coords, i_up, i_down),
            ):
                ln = _finalize_bank_polyline(arc, centerline, m_lon, m_lat)
                if ln is None:
                    continue
                # Replace a side only if the polygon arc spans a longer chainage
                mid = ln.interpolate(0.5, normalized=True)
                side = side_of_line(mid, centerline)
                span = abs(centerline.project(Point(ln.coords[-1])) - centerline.project(Point(ln.coords[0])))
                replaced = False
                for i, existing in enumerate(parts):
                    emid = existing.interpolate(0.5, normalized=True)
                    if (side_of_line(emid, centerline) >= 0) == (side >= 0):
                        espan = abs(
                            centerline.project(Point(existing.coords[-1]))
                            - centerline.project(Point(existing.coords[0]))
                        )
                        if span > espan * 1.05:
                            parts[i] = ln
                        replaced = True
                        break
                if not replaced and len(parts) < MAX_BANK_PARTS:
                    parts.append(ln)

    # Ensure Left then Right ordering in MultiLineString
    if len(parts) >= 2:
        parts = sorted(
            parts,
            key=lambda g: -side_of_line(g.interpolate(0.5, normalized=True), centerline),
        )[:2]

    parts = parts[:MAX_BANK_PARTS]
    if not parts:
        return LineString()
    if len(parts) == 1:
        return parts[0]
    return MultiLineString(parts)


def max_bank_spread_m(
    wet: np.ndarray,
    transform,
    river: Polygon,
    lat0: float,
) -> float:
    """Max lateral spill (m) of wet cells beyond the river polygon banks."""
    if not wet.any():
        return 0.0
    rows, cols = np.where(wet)
    step = max(1, rows.size // 6000)
    rows, cols = rows[::step], cols[::step]
    lons, lats = rio_transform.xy(transform, rows, cols)
    m_lon, m_lat = meters_per_degree(lat0)
    max_d = 0.0
    for lon, lat in zip(lons, lats):
        p = Point(lon, lat)
        if river.covers(p) or river.contains(p):
            continue
        # Approximate metres from polygon (degree distance × local scale)
        d_deg = river.distance(p)
        d_m = d_deg * max(m_lon, m_lat)
        if d_m > max_d:
            max_d = d_m
    return float(max_d)


def bank_elev_stats(wet: np.ndarray, dem: np.ndarray, transform, bank_line) -> tuple[float, float]:
    if bank_line.is_empty:
        vals = dem[wet]
        if vals.size == 0:
            return float("nan"), float("nan")
        return float(np.nanmin(vals)), float(np.nanmax(vals))
    samples = []
    geoms = bank_line.geoms if isinstance(bank_line, MultiLineString) else [bank_line]
    for g in geoms:
        if g.is_empty or g.length <= 0:
            continue
        n = max(40, int(g.length / 0.00025))
        for i in range(n + 1):
            pt = g.interpolate(i / n, normalized=True)
            r, c = rio_transform.rowcol(transform, pt.x, pt.y)
            if 0 <= r < dem.shape[0] and 0 <= c < dem.shape[1]:
                v = dem[r, c]
                if np.isfinite(v):
                    samples.append(float(v))
    if not samples:
        return float("nan"), float("nan")
    return float(min(samples)), float(max(samples))


def clip_bank_endcaps(bank_line, centerline: LineString, lat0: float):
    """Clip banks to Mahim/Powai cut planes and west-of-causeway sea mask."""
    if bank_line.is_empty:
        return bank_line
    m_lon, m_lat = meters_per_degree(lat0)

    def clean_line(g: LineString) -> Optional[LineString]:
        kept = [
            (x, y)
            for x, y in g.coords
            if DOWNSTREAM_CUT_LAT - 1e-6 <= y <= UPSTREAM_CUT_LAT + 1e-6 and x >= MAHIM_CLIP_LON
        ]
        if len(kept) < 4:
            return None
        kept = enforce_monotonic_chainage(kept, centerline, m_lon, m_lat)
        if len(kept) < 4:
            return None
        try:
            return LineString(kept).simplify(SIMPLIFY_TOL_DEG, preserve_topology=True)
        except Exception:
            return None

    geoms = bank_line.geoms if isinstance(bank_line, MultiLineString) else [bank_line]
    cleaned = [c for g in geoms if (c := clean_line(g)) is not None and c.length > 0.002]
    if not cleaned:
        return LineString()
    if len(cleaned) == 1:
        return cleaned[0]
    return MultiLineString(cleaned[:MAX_BANK_PARTS])


def endcap_artifact_check(bank_line, centerline: LineString, lat0: float) -> bool:
    """True if no bank vertices lie outside the Mahim↔Powai cut band or west of causeway."""
    if bank_line.is_empty:
        return True
    geoms = bank_line.geoms if isinstance(bank_line, MultiLineString) else [bank_line]
    for g in geoms:
        step = max(1, len(g.coords) // 80)
        for x, y in list(g.coords)[::step]:
            if y < DOWNSTREAM_CUT_LAT - 1e-5 or y > UPSTREAM_CUT_LAT + 1e-5:
                return False
            if x < MAHIM_CLIP_LON:
                return False
    return True


def ensure_simple_line(line: LineString, centerline: LineString, lat0: float) -> Optional[LineString]:
    """Force a simple bank LineString: prune folds <35°, simplify, monotonic rebuild."""
    if line.is_empty or line.length <= 0:
        return None
    m_lon, m_lat = meters_per_degree(lat0)
    pts = prune_sharp_folds(list(line.coords), MIN_BANK_TURN_ANGLE_DEG)
    pts = enforce_monotonic_chainage(pts, centerline, m_lon, m_lat)
    if len(pts) < 4:
        return None
    cand0 = LineString(pts)
    if cand0.is_simple and cand0.length > 0.002:
        return cand0
    for tol in (SIMPLIFY_TOL_DEG, POLY_SIMPLIFY_TOL_DEG, POLY_SIMPLIFY_TOL_DEG * 1.5, 0.0002):
        try:
            cand = LineString(pts).simplify(tol, preserve_topology=False)
        except Exception:
            continue
        if cand.is_empty or cand.length <= 0:
            continue
        mono = prune_sharp_folds(
            enforce_monotonic_chainage(list(cand.coords), centerline, m_lon, m_lat),
            MIN_BANK_TURN_ANGLE_DEG,
        )
        if len(mono) < 4:
            continue
        out = LineString(mono)
        if out.is_simple and out.length > 0.002:
            return out
    mono = prune_sharp_folds(
        enforce_monotonic_chainage(pts, centerline, m_lon, m_lat),
        MIN_BANK_TURN_ANGLE_DEG,
    )
    if len(mono) < 4:
        return None
    out = LineString(mono[:: max(1, len(mono) // 200)] if len(mono) > 400 else mono)
    if not out.is_simple:
        out = out.simplify(0.00025, preserve_topology=False)
    return out if (not out.is_empty and out.is_simple and out.length > 0.002) else None


def ensure_simple_banks(bank_line, centerline: LineString, lat0: float):
    if bank_line.is_empty:
        return bank_line
    geoms = bank_line.geoms if isinstance(bank_line, MultiLineString) else [bank_line]
    cleaned = []
    for g in geoms:
        s = ensure_simple_line(g, centerline, lat0)
        if s is not None:
            cleaned.append(s)
    if not cleaned:
        return LineString()
    if len(cleaned) == 1:
        return cleaned[0]
    return MultiLineString(cleaned[:MAX_BANK_PARTS])


def clamp_banks_to_variable_corridor(
    bank_line,
    river: Polygon,
    centerline: LineString,
    tier: dict,
    lat0: float,
):
    """
    Pull bank vertices that overshoot the latitude-dependent corridor
    (esp. CSMIA wall limits) back to the allowed offset from the channel.
    """
    if bank_line.is_empty:
        return bank_line
    m_lon, m_lat = meters_per_degree(lat0)
    scale = max(m_lon, m_lat)

    def clamp_line(g: LineString) -> Optional[LineString]:
        pts: list[tuple[float, float]] = []
        for x, y in g.coords:
            if y < DOWNSTREAM_CUT_LAT or y > UPSTREAM_CUT_LAT or x < MAHIM_CLIP_LON:
                continue
            p = Point(x, y)
            max_w = corridor_width_at_lat(y, tier)
            if river.covers(p) or river.contains(p):
                # Inside channel — push out to a thin edge sample along normal
                pts.append((x, y))
                continue
            d_deg = river.distance(p)
            d_m = d_deg * scale
            if d_m <= max_w + 2.0:
                pts.append((x, y))
                continue
            # Pull back toward nearest river boundary to max_w
            near = nearest_points(river.boundary, p)[0]
            if d_m < 1e-6:
                pts.append((x, y))
                continue
            frac = max_w / d_m
            nx = near.x + (x - near.x) * frac
            ny = near.y + (y - near.y) * frac
            pts.append((nx, ny))
        pts = enforce_monotonic_chainage(pts, centerline, m_lon, m_lat)
        if len(pts) < 4:
            return None
        try:
            out = LineString(pts).simplify(SIMPLIFY_TOL_DEG, preserve_topology=True)
        except Exception:
            return None
        if out.is_empty or out.length < 0.002:
            return None
        if not out.is_simple:
            out = ensure_simple_line(out, centerline, lat0)
        return out

    geoms = bank_line.geoms if isinstance(bank_line, MultiLineString) else [bank_line]
    cleaned = [c for g in geoms if (c := clamp_line(g)) is not None]
    if not cleaned:
        return LineString()
    if len(cleaned) == 1:
        return cleaned[0]
    return MultiLineString(cleaned[:MAX_BANK_PARTS])


def clip_river_active_reach(river: Polygon) -> Polygon:
    """Clip river polygon at Mahim Causeway (lat >= 19.0415°N) for aligned green edge."""
    minx, miny, maxx, maxy = river.bounds
    band = box(minx - 0.02, DOWNSTREAM_CUT_LAT, maxx + 0.02, max(maxy, UPSTREAM_CUT_LAT) + 0.01)
    clipped = river.intersection(band)
    if clipped.is_empty:
        return river
    if isinstance(clipped, MultiPolygon):
        clipped = max(clipped.geoms, key=lambda g: g.area)
    if not isinstance(clipped, Polygon) or clipped.is_empty:
        return river
    # Also drop open-bay west of causeway longitude when present
    west_cut = box(MAHIM_CLIP_LON, DOWNSTREAM_CUT_LAT, maxx + 0.02, max(maxy, UPSTREAM_CUT_LAT) + 0.01)
    clipped2 = clipped.intersection(west_cut)
    if isinstance(clipped2, MultiPolygon):
        clipped2 = max(clipped2.geoms, key=lambda g: g.area)
    if isinstance(clipped2, Polygon) and not clipped2.is_empty:
        return clipped2
    return clipped


def compute_tier(
    dem: np.ndarray,
    transform,
    river: Polygon,
    centerline: LineString,
    baseline_grid: np.ndarray,
    seed_mask: np.ndarray,
    lon_grid: np.ndarray,
    lat_grid: np.ndarray,
    corridor_mask: np.ndarray,
    sea_clip_mask: np.ndarray,
    tier: dict,
    lat0: float,
    pixel_area_m2: float,
    backwater_grid: Optional[np.ndarray] = None,
    calib_delta_grid: Optional[np.ndarray] = None,
) -> TierResult:
    wse = baseline_grid + tier["depth_m"]
    if backwater_grid is not None:
        wse = wse + backwater_grid
    if calib_delta_grid is not None:
        wse = wse + calib_delta_grid
    wse = np.maximum(wse, tier["min_wse_mahim_m"])
    valid = np.isfinite(dem)
    wet = valid & (dem <= wse)
    wet &= corridor_mask
    wet &= sea_clip_mask
    wet = keep_connected_to_seed(wet, seed_mask)
    wet = ndimage.binary_fill_holes(wet)
    # Closing fills urban holes; opening (3×3) removes micro-pinch / tributary necks
    wet = ndimage.binary_closing(wet, iterations=2)
    wet = ndimage.binary_opening(wet, structure=MORPH_STRUCT_3X3)
    wet = ndimage.binary_fill_holes(wet)
    wet &= corridor_mask
    wet &= sea_clip_mask
    wet = keep_connected_to_seed(wet, seed_mask)
    wet = ndimage.binary_fill_holes(wet)

    bank = mask_to_left_right_banks(wet, transform, centerline, lat0, tier=tier)
    bank = clip_bank_endcaps(bank, centerline, lat0)
    bank = clamp_banks_to_variable_corridor(bank, river, centerline, tier, lat0)
    bank = ensure_simple_banks(bank, centerline, lat0)
    area_km2 = float(wet.sum() * pixel_area_m2 / 1e6)
    spread = max_bank_spread_m(wet, transform, river, lat0)
    emin, emax = bank_elev_stats(wet, dem, transform, bank)
    end_ok = endcap_artifact_check(bank, centerline, lat0)
    n_parts = 0 if bank.is_empty else (len(bank.geoms) if isinstance(bank, MultiLineString) else 1)

    # Report WSE range along centreline stations (for balloons / table)
    # Use min/max of wse on seed cells as proxy for down/up
    seed_wse = wse[seed_mask & valid]
    if seed_wse.size:
        wse_down = float(np.nanmin(seed_wse))
        wse_up = float(np.nanmax(seed_wse))
    else:
        wse_down = tier["min_wse_mahim_m"]
        wse_up = tier["min_wse_mahim_m"] + tier["depth_m"]

    return TierResult(
        tier=tier,
        wet_mask=wet,
        bank_line=bank,
        area_km2=area_km2,
        max_spread_m=spread,
        bank_elev_min=emin,
        bank_elev_max=emax,
        endcap_ok=end_ok,
        wse_down_m=wse_down,
        wse_up_m=wse_up,
        n_bank_parts=n_parts,
    )


# ---------------------------------------------------------------------------
# Exports
# ---------------------------------------------------------------------------
def coords_kml(geom) -> str:
    def fmt_line(line: LineString) -> str:
        return " ".join(f"{x:.8f},{y:.8f},0" for x, y in line.coords)

    if isinstance(geom, LineString):
        return fmt_line(geom)
    if isinstance(geom, Polygon):
        return fmt_line(LineString(geom.exterior.coords))
    return ""


def placemark_linestring(name: str, geom, style_url: str, description: str) -> str:
    parts = []
    geoms = geom.geoms if isinstance(geom, MultiLineString) else [geom]
    labels = []
    if len(geoms) == 1:
        labels = [name]
    elif len(geoms) == 2:
        labels = [f"{name} — Left Bank", f"{name} — Right Bank"]
    else:
        labels = [f"{name} — bank {i + 1}" for i in range(len(geoms))]
    for label, g in zip(labels, geoms):
        if g.is_empty or g.length <= 0:
            continue
        parts.append(
            f"""  <Placemark>
    <name>{escape(label)}</name>
    <styleUrl>{style_url}</styleUrl>
    <description><![CDATA[{description}]]></description>
    <LineString><tessellate>1</tessellate><coordinates>{coords_kml(g)}</coordinates></LineString>
  </Placemark>"""
        )
    return "\n".join(parts)


def export_kml(
    river: Polygon,
    active_reach: Polygon,
    results: list[TierResult],
    path: Path,
    meta: dict,
) -> None:
    styles = []
    for t in FLOOD_TIERS:
        styles.append(
            f"""  <Style id="sty_{t['id']}">
    <LineStyle><color>{t['kml_color']}</color><width>3.2</width></LineStyle>
  </Style>"""
        )
    styles.append(
        """  <Style id="sty_river">
    <PolyStyle><color>3300ffff</color><fill>1</fill><outline>1</outline></PolyStyle>
    <LineStyle><color>ff00ffff</color><width>1.2</width></LineStyle>
  </Style>"""
    )
    styles.append(
        """  <Style id="sty_active">
    <PolyStyle><color>9900c800</color><fill>1</fill><outline>1</outline></PolyStyle>
    <LineStyle><color>ff00c800</color><width>2.2</width></LineStyle>
  </Style>"""
    )

    river_coords = " ".join(f"{x:.8f},{y:.8f},0" for x, y in river.exterior.coords)
    active_coords = " ".join(f"{x:.8f},{y:.8f},0" for x, y in active_reach.exterior.coords)
    body = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<kml xmlns="http://www.opengis.net/kml/2.2">',
        "<Document>",
        "  <name>Mithi DEM Flood Lines (validation)</name>",
        f"  <description><![CDATA[Sandbox DEM flood lines. CRS={meta.get('crs')} res≈{meta.get('res_m'):.1f}m · active reach ≥{DOWNSTREAM_CUT_LAT}°N]]></description>",
        *styles,
        f"""  <Placemark>
    <name>Mithi River polygon</name>
    <styleUrl>#sty_river</styleUrl>
    <Polygon><outerBoundaryIs><LinearRing><coordinates>{river_coords}</coordinates></LinearRing></outerBoundaryIs></Polygon>
  </Placemark>""",
        f"""  <Placemark>
    <name>Mithi River Channel (Active Reach)</name>
    <description><![CDATA[Clipped at Mahim Causeway lat ≥ {DOWNSTREAM_CUT_LAT}°N (and lon ≥ {MAHIM_CLIP_LON}°E) so the green channel edge aligns with Alert/Warning/Danger bank ends.]]></description>
    <styleUrl>#sty_active</styleUrl>
    <Polygon><outerBoundaryIs><LinearRing><coordinates>{active_coords}</coordinates></LinearRing></outerBoundaryIs></Polygon>
  </Placemark>""",
    ]
    for r in results:
        desc = (
            f"<b>{escape(r.tier['name'])}</b><br/>"
            f"Stage depth: +{r.tier['depth_m']:.2f} m above channel baseline<br/>"
            f"Mahim floor: ≥ {r.tier['min_wse_mahim_m']:.2f} m MSL<br/>"
            f"WSE along reach: {r.wse_down_m:.2f} → {r.wse_up_m:.2f} m MSL<br/>"
            f"Corridor (natural): {r.tier['corridor_m']:.0f} m · "
            f"CSMIA walls: {r.tier.get('airport_corridor_m', r.tier['corridor_m']):.0f} m<br/>"
            f"Inundated area: {r.area_km2:.4f} km²<br/>"
            f"Max bank spread: {r.max_spread_m:.1f} m<br/>"
            f"Bank elev range: {r.bank_elev_min:.2f} … {r.bank_elev_max:.2f} m<br/>"
            f"Bank parts: {r.n_bank_parts}<br/>"
            f"End-cap clip OK: {r.endcap_ok}"
        )
        body.append(
            placemark_linestring(r.tier["name"], r.bank_line, f"#sty_{r.tier['id']}", desc)
        )
    body.extend(["</Document>", "</kml>"])
    path.write_text("\n".join(body), encoding="utf-8")


def export_html(
    river: Polygon,
    active_reach: Polygon,
    results: list[TierResult],
    path: Path,
    meta: dict,
) -> None:
    def geom_to_latlngs(geom):
        out = []
        geoms = geom.geoms if isinstance(geom, MultiLineString) else [geom]
        for g in geoms:
            if g.is_empty:
                continue
            out.append([[y, x] for x, y in g.coords])
        return out

    river_ring = [[y, x] for x, y in river.exterior.coords]
    active_ring = [[y, x] for x, y in active_reach.exterior.coords]
    payload = {
        "meta": meta,
        "river": river_ring,
        "active_reach": active_ring,
        "tiers": [
            {
                "id": r.tier["id"],
                "name": r.tier["name"],
                "color": r.tier["html_color"],
                "area_km2": r.area_km2,
                "max_spread_m": r.max_spread_m,
                "depth_m": r.tier["depth_m"],
                "min_wse": r.tier["min_wse_mahim_m"],
                "wse_down": r.wse_down_m,
                "wse_up": r.wse_up_m,
                "n_parts": r.n_bank_parts,
                "lines": geom_to_latlngs(r.bank_line),
            }
            for r in results
        ],
    }
    html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>Mithi DEM Flood Lines — verification</title>
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"/>
  <style>
    html, body {{ margin:0; height:100%; font-family:Segoe UI, system-ui, sans-serif; background:#0b1420; color:#e8f6fb; }}
    #map {{ position:absolute; inset:0; }}
    .panel {{
      position:absolute; z-index:1000; top:12px; left:12px; max-width:380px;
      background:rgba(8,16,26,.92); border:1px solid rgba(125,211,252,.35);
      padding:12px 14px; font-size:12px; line-height:1.45;
    }}
    .panel h1 {{ margin:0 0 8px; font-size:14px; letter-spacing:.04em; }}
    .row {{ display:flex; justify-content:space-between; gap:10px; margin:3px 0; }}
    .swatch {{ display:inline-block; width:12px; height:12px; margin-right:6px; vertical-align:middle; }}
    label {{ display:block; margin:4px 0; cursor:pointer; }}
  </style>
</head>
<body>
  <div id="map"></div>
  <div class="panel">
    <h1>Mithi DEM flood lines</h1>
    <div id="meta"></div>
    <div id="toggles" style="margin-top:8px"></div>
    <p style="margin:10px 0 0; opacity:.75">Baseline+depth WSE · corridor-clipped · L/R banks. Toggle OSM / Satellite.</p>
  </div>
  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script>
    const DATA = {json.dumps(payload)};
    const map = L.map('map', {{ zoomControl: true }});
    const osm = L.tileLayer('https://{{s}}.tile.openstreetmap.org/{{z}}/{{x}}/{{y}}.png', {{
      maxZoom: 19, attribution: '&copy; OpenStreetMap'
    }});
    const sat = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{{z}}/{{y}}/{{x}}',
      {{ maxZoom: 19, attribution: 'Esri World Imagery' }}
    );
    osm.addTo(map);
    L.control.layers({{ 'OSM': osm, 'Satellite': sat }}, null, {{ position: 'topright' }}).addTo(map);

    const river = L.polygon(DATA.river, {{
      color: '#00e5ff', weight: 1.0, fillColor: '#00e5ff', fillOpacity: 0.06
    }}).addTo(map);
    const active = L.polygon(DATA.active_reach, {{
      color: '#00c800', weight: 2.2, fillColor: '#00c800', fillOpacity: 0.18
    }}).addTo(map);
    map.fitBounds(active.getBounds(), {{ padding: [30, 30] }});

    const metaEl = document.getElementById('meta');
    metaEl.innerHTML = `
      <div class="row"><span>CRS</span><b>${{DATA.meta.crs}}</b></div>
      <div class="row"><span>DEM res</span><b>${{DATA.meta.res_m.toFixed(1)}} m</b></div>
      <div class="row"><span>DEM elev</span><b>${{DATA.meta.elev_min.toFixed(1)}} … ${{DATA.meta.elev_max.toFixed(1)}} m</b></div>
      <div class="row"><span>Centreline</span><b>${{DATA.meta.centerline_km.toFixed(2)}} km</b></div>
      <div class="row"><span>Reach</span><b>${{DATA.meta.lat_min.toFixed(3)}}°N → ${{DATA.meta.lat_max.toFixed(3)}}°N</b></div>
    `;

    const toggles = document.getElementById('toggles');
    DATA.tiers.forEach((t, idx) => {{
      const group = L.layerGroup();
      t.lines.forEach(latlngs => {{
        L.polyline(latlngs, {{ color: t.color, weight: 3, opacity: 0.95 }}).addTo(group);
      }});
      group.addTo(map);
      const id = 't' + idx;
      const lab = document.createElement('label');
      lab.innerHTML = `<input type="checkbox" id="${{id}}" checked/>
        <span class="swatch" style="background:${{t.color}}"></span>${{t.name}}
        <span style="opacity:.7"> · +${{t.depth_m.toFixed(1)}}m · ${{t.area_km2.toFixed(3)}} km² · ${{t.n_parts}} banks · spread ${{t.max_spread_m.toFixed(0)}} m</span>`;
      toggles.appendChild(lab);
      lab.querySelector('input').addEventListener('change', (e) => {{
        if (e.target.checked) group.addTo(map); else map.removeLayer(group);
      }});
    }});
  </script>
</body>
</html>
"""
    path.write_text(html, encoding="utf-8")


def print_verification(meta: dict, results: list[TierResult]) -> None:
    print("\n=== Mithi DEM flood-line verification ===")
    print(f"CRS                 : {meta['crs']}")
    print(f"DEM resolution      : {meta['res_m']:.2f} m")
    print(f"DEM elev range      : {meta['elev_min']:.2f} … {meta['elev_max']:.2f} m")
    print(f"Vertical datum note : {meta['datum_note']}")
    print(f"Centreline length   : {meta['centerline_km']:.3f} km (outlet→upstream)")
    print(f"Reach latitudes     : {meta['lat_min']:.4f}°N → {meta['lat_max']:.4f}°N")
    print(f"Baseline stations   : every {STATION_SPACING_M:.0f} m, monotonic accumulate")
    print(
        f"CSMIA channel walls : {AIRPORT_SOUTH_LAT}–{AIRPORT_NORTH_LAT}°N "
        f"(taper {AIRPORT_TAPER_SOUTH_LAT} / {AIRPORT_TAPER_NORTH_LAT}°N)"
    )
    if meta.get("target_res_m"):
        print(f"Working DEM grid    : ≈{meta['res_m']:.2f} m (target {meta['target_res_m']:.0f} m cubic)")
    if meta.get("bridges"):
        print(f"Bridge backwater    : {meta['bridges']} constrictions")
    if meta.get("control_points") is not None:
        print(f"Control-point calib : {meta['control_points']} pts")
    print("")
    hdr = (
        f"{'Tier':<18} {'Depth+floor':<14} {'WSE↓→↑ m':<14} "
        f"{'Area km²':>10} {'Spread m':>10} {'Parts':>6} {'Bank elev m':>16} {'Endcap':>8}"
    )
    print(hdr)
    print("-" * len(hdr))
    for r in results:
        depth = f"+{r.tier['depth_m']:.1f}/≥{r.tier['min_wse_mahim_m']:.1f}"
        wse = f"{r.wse_down_m:.2f}→{r.wse_up_m:.2f}"
        elev = f"{r.bank_elev_min:.2f}…{r.bank_elev_max:.2f}"
        print(
            f"{r.tier['name']:<18} {depth:<14} {wse:<14} "
            f"{r.area_km2:>10.4f} {r.max_spread_m:>10.1f} {r.n_bank_parts:>6} "
            f"{elev:>16} {'OK' if r.endcap_ok else 'CHECK':>8}"
        )

    a, w, d = results[0].wet_mask, results[1].wet_mask, results[2].wet_mask
    a_in_w = bool(np.all(w[a]))
    w_in_d = bool(np.all(d[w]))
    # Allow a few DEM pixels of EDT/rasterization tolerance beyond the nominal corridor
    tol_m = 4.0 * float(meta.get("res_m", 30.0)) + 1.0
    spread_ok = all(
        r.max_spread_m <= min(MAX_SPREAD_TARGET_M, r.tier["corridor_m"]) + tol_m for r in results
    )
    parts_ok = all(1 <= r.n_bank_parts <= MAX_BANK_PARTS for r in results)
    reach_up_ok = meta["lat_max"] >= UPSTREAM_CUT_LAT - 0.003
    reach_dn_ok = meta["lat_min"] <= DOWNSTREAM_CUT_LAT + 0.004
    print("")
    print(f"Nesting Alert ⊂ Warning : {'PASS' if a_in_w else 'FAIL'}")
    print(f"Nesting Warning ⊂ Danger: {'PASS' if w_in_d else 'FAIL'}")
    print(f"Zero end-cap / sea spill: {'PASS' if all(r.endcap_ok for r in results) else 'FAIL'}")
    print(f"Spill ≤ corridor (≤{MAX_SPREAD_TARGET_M:.0f} m): {'PASS' if spread_ok else 'FAIL'}")
    print(f"Bank parts ≤ {MAX_BANK_PARTS} per tier  : {'PASS' if parts_ok else 'FAIL'}")
    print(f"Reach down to {DOWNSTREAM_CUT_LAT}°N : {'PASS' if reach_dn_ok else 'FAIL'}")
    print(f"Reach up to {UPSTREAM_CUT_LAT}°N   : {'PASS' if reach_up_ok else 'FAIL'}")

    # All bank LineStrings must be simple (no self-intersections)
    simple_flags: list[tuple[str, bool]] = []
    for r in results:
        geoms = r.bank_line.geoms if isinstance(r.bank_line, MultiLineString) else [r.bank_line]
        labels = (
            ["Left Bank", "Right Bank"]
            if len(geoms) == 2
            else [f"bank {i + 1}" for i in range(len(geoms))]
        )
        for lab, g in zip(labels, geoms):
            simple_flags.append((f"{r.tier['name']} — {lab}", bool(g.is_simple)))
    all_simple = all(flag for _, flag in simple_flags) and len(simple_flags) >= 6
    print(f"Banks is_simple (all 6)  : {'PASS' if all_simple else 'FAIL'}")
    for name, flag in simple_flags:
        print(f"  {name:<32} is_simple={flag}")
    if meta.get("verified_kml"):
        print(f"\nOutputs:\n  {meta['kml']}\n  {meta['verified_kml']}\n  {meta['html']}")
    else:
        print(f"\nOutputs:\n  {meta['kml']}\n  {meta['html']}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main(argv: Optional[Iterable[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="Isolated Mithi DEM flood-line generator")
    ap.add_argument("--dem", type=Path, help="Path to DEM/DTM GeoTIFF")
    ap.add_argument("--river-kml", type=Path, help="Path to Mithi river polygon KML/GeoJSON")
    ap.add_argument("--centerline-kml", type=Path, help="Optional main-stream centreline KML")
    ap.add_argument("--buffer-km", type=float, default=1.5, help="DEM fetch/clip buffer")
    ap.add_argument(
        "--target-res",
        type=float,
        default=TARGET_DEM_RES_M,
        help=f"Working DEM resolution in metres (default {TARGET_DEM_RES_M})",
    )
    ap.add_argument(
        "--control-points",
        type=Path,
        help="Optional MWRD/BMC CSV/GeoJSON: lat,lon,tier,wse_m",
    )
    ap.add_argument(
        "--skip-resample",
        action="store_true",
        help="Skip 5 m cubic resample (debug / speed)",
    )
    args = ap.parse_args(list(argv) if argv is not None else None)

    OUT_DIR.mkdir(parents=True, exist_ok=True)

    river_path = args.river_kml or find_default_river_kml()
    if not river_path or not river_path.is_file():
        raise SystemExit("River polygon KML/GeoJSON not found. Pass --river-kml")
    dem_path = args.dem or find_default_dem()
    centerline_path = args.centerline_kml or find_default_centerline_kml()
    control_pts: list[dict] = []
    if args.control_points:
        if not args.control_points.is_file():
            raise SystemExit(f"Control points file not found: {args.control_points}")
        control_pts = load_control_points(args.control_points)

    print(f"[input] river : {river_path}")
    print(f"[input] dem   : {dem_path or '(none — will try Copernicus GLO-30)'}")
    print(f"[input] cline : {centerline_path or '(derive from polygon)'}")
    if control_pts:
        print(f"[input] ctrl  : {args.control_points} ({len(control_pts)} pts)")

    river = load_river_polygon(river_path)
    src_crs = "EPSG:4326"

    dem_path = ensure_dem_covers_river(dem_path, river, args.buffer_km)
    print(f"[dem] working : {dem_path}")

    # Sub-pixel cubic resample to ~5 m (or --target-res)
    if not args.skip_resample and args.target_res > 0:
        dem_path = resample_dem_to_resolution(
            dem_path,
            target_res_m=float(args.target_res),
            out_path=OUT_DIR / f"dem_{args.target_res:.0f}m_cubic.tif",
        )

    with rasterio.open(dem_path) as ds:
        dem_crs = ds.crs.to_string() if ds.crs else "EPSG:4326"
        print(f"[dem] CRS            : {dem_crs}")
        print(f"[dem] size           : {ds.width} × {ds.height}")
        print(f"[dem] bounds         : {tuple(ds.bounds)}")
        print(f"[dem] transform      : {ds.transform}")
        lat_mid = 0.5 * (ds.bounds.bottom + ds.bounds.top)
        res_m = approx_m_res(ds.transform, lat_mid)
        print(f"[dem] resolution     : ≈ {res_m:.2f} m")
        dem = ds.read(1).astype(np.float64)
        nodata = ds.nodata
        if nodata is not None and np.isfinite(nodata):
            dem = np.where(dem == nodata, np.nan, dem)
        dem = np.where(np.isfinite(dem), dem, np.nan)

        river_dem = reproject_geom_to_crs(river, src_crs, dem_crs)
        centerline = load_or_build_centerline(river, centerline_path, OUTLET_LONLAT)
        centerline = reproject_geom_to_crs(centerline, src_crs, dem_crs)
        outlet_dem = reproject_geom_to_crs(Point(OUTLET_LONLAT), src_crs, dem_crs).coords[0]
        centerline = orient_line_downstream(centerline, outlet_dem)

        lat0 = 19.09 if "4326" not in dem_crs else Point(centerline.coords[len(centerline.coords) // 2]).y

        # Burn BRIMSTOWAD / CSMIA / BKC retaining walls into elevation grid
        dem, _nwalls = burn_retaining_walls(dem, ds.transform, river_dem, lat0)

        elev_min = float(np.nanmin(dem))
        elev_max = float(np.nanmax(dem))
        print(f"[dem] elevation range: {elev_min:.2f} … {elev_max:.2f} m (post wall burn-in)")
        datum_note = (
            "FABDEM / Copernicus orthometric heights (approx EGM2008 / MSL) with "
            f"+{WALL_CREST_ADD_M:.1f} m burned concrete wall crests at CSMIA/BKC. "
            "Treat values as MSL metres for this validation sandbox."
        )
        print(f"[dem] vertical datum : {datum_note}")

        cum = cumulative_distances(centerline, lat0)
        total_len_m = float(cum[-1])
        cl_lats = [c[1] for c in centerline.coords]
        print(f"[hydro] centreline   : {total_len_m / 1000.0:.3f} km")
        print(f"[hydro] reach lat    : {min(cl_lats):.4f}°N → {max(cl_lats):.4f}°N")

        bridges = bridge_chainages(centerline, lat0)
        for name, ch, head in bridges:
            print(f"[hydro] bridge       : {name:<32} @ {ch/1000:.2f} km  +{head:.2f} m head")

        rows = np.arange(ds.height)
        cols = np.arange(ds.width)
        cc, rr = np.meshgrid(cols, rows)
        xs, ys = rio_transform.xy(ds.transform, rr, cc)
        xs = np.asarray(xs, dtype=np.float64).reshape(dem.shape)
        ys = np.asarray(ys, dtype=np.float64).reshape(dem.shape)

        # Sea / causeway clip (geographic lon/lat assumed for EPSG:4326 DEM)
        if "4326" in dem_crs:
            sea_clip = ~((ys < MAHIM_CLIP_LAT) | (xs < MAHIM_CLIP_LON))
        else:
            sea_clip = np.ones(dem.shape, dtype=bool)

        river_mask = features.geometry_mask(
            [mapping(river_dem)],
            out_shape=dem.shape,
            transform=ds.transform,
            invert=True,
        )

        print("[hydro] sampling channel baseline every 100 m…")
        st_xy, st_chain, baseline = build_monotonic_baseline(
            centerline, dem, ds.transform, lat0, river_mask
        )
        print(
            f"[hydro] baseline     : {baseline[0]:.2f} → {baseline[-1]:.2f} m MSL "
            f"({st_xy.shape[0]} stations)"
        )

        print("[hydro] projecting DEM cells to centreline chainage…")
        chainage = project_points_to_chainage(xs, ys, centerline, cum)
        chainage = np.asarray(chainage, dtype=np.float64).reshape(dem.shape)
        baseline_grid = interpolate_profile_to_chainage(chainage, st_chain, baseline)
        backwater_grid = backwater_addon_grid(chainage, bridges)
        print(
            f"[hydro] backwater    : max +{float(np.nanmax(backwater_grid)):.2f} m "
            f"(sum of {len(bridges)} bridge head-losses)"
        )

        # Channel seed
        seed = river_mask.copy()
        dil = max(1, int(round(CHANNEL_SEED_HALFWIDTH_M / max(res_m, 1.0))))
        seed = ndimage.binary_dilation(seed, iterations=dil)
        seed &= sea_clip

        m_lon, m_lat = meters_per_degree(lat0)
        if "4326" in dem_crs:
            pixel_area_m2 = abs(ds.transform.a) * m_lon * abs(ds.transform.e) * m_lat
        else:
            pixel_area_m2 = abs(ds.transform.a * ds.transform.e)

        results: list[TierResult] = []
        print(
            f"[hydro] CSMIA walls : {AIRPORT_SOUTH_LAT}–{AIRPORT_NORTH_LAT}°N "
            f"(taper {AIRPORT_TAPER_SOUTH_LAT}→…→{AIRPORT_TAPER_NORTH_LAT}°N)"
        )
        for tier in FLOOD_TIERS:
            print(
                f"[tier] computing {tier['name']} "
                f"(corridor {tier['corridor_m']:.0f} m · "
                f"airport {tier['airport_corridor_m']:.0f} m)…"
            )
            corridor_mask = build_variable_corridor_mask(
                river_mask=river_mask,
                lat_grid=ys,
                res_m=res_m,
                tier=tier,
            )
            # Soft inward trim — prefer terrain termination over buffer wall
            corridor_mask = ndimage.binary_erosion(corridor_mask, iterations=1)

            calib_grid = None
            if control_pts:
                transform = ds.transform

                def _modeled_wse_at(lon: float, lat: float, _tier=tier) -> float:
                    r, c = rio_transform.rowcol(transform, lon, lat)
                    if not (0 <= r < dem.shape[0] and 0 <= c < dem.shape[1]):
                        return float("nan")
                    v = (
                        float(baseline_grid[r, c])
                        + float(_tier["depth_m"])
                        + float(backwater_grid[r, c])
                    )
                    return max(v, float(_tier["min_wse_mahim_m"]))

                ch_arr, r_arr = calibration_delta_along_chainage(
                    control_pts,
                    tier["id"],
                    centerline,
                    cum,
                    _modeled_wse_at,
                )
                calib_grid = interpolate_profile_to_chainage(chainage, ch_arr, r_arr)
                print(
                    f"[calib] {tier['id']:<8} residual stations={ch_arr.size} "
                    f"ΔWSE {float(np.nanmin(r_arr)):.2f}…{float(np.nanmax(r_arr)):.2f} m"
                )

            results.append(
                compute_tier(
                    dem=dem,
                    transform=ds.transform,
                    river=river_dem,
                    centerline=centerline,
                    baseline_grid=baseline_grid,
                    seed_mask=seed,
                    lon_grid=xs,
                    lat_grid=ys,
                    corridor_mask=corridor_mask,
                    sea_clip_mask=sea_clip,
                    tier=tier,
                    lat0=lat0,
                    pixel_area_m2=pixel_area_m2,
                    backwater_grid=backwater_grid,
                    calib_delta_grid=calib_grid,
                )
            )

        river_wgs = river
        active_reach = clip_river_active_reach(river_wgs)
        print(
            f"[hydro] active reach : lat ≥ {DOWNSTREAM_CUT_LAT}°N · "
            f"bounds {tuple(round(v, 5) for v in active_reach.bounds)}"
        )
        results_wgs: list[TierResult] = []
        for r in results:
            bank = r.bank_line
            cl_wgs = centerline
            lat_wgs = lat0
            if "4326" not in dem_crs:
                bank = reproject_geom_to_crs(bank, dem_crs, src_crs)
                cl_wgs = reproject_geom_to_crs(centerline, dem_crs, src_crs)
                lat_wgs = 19.09
            # Final topological prune (fold angle <35°, is_simple)
            bank = ensure_simple_banks(bank, cl_wgs, lat_wgs)
            results_wgs.append(
                TierResult(
                    tier=r.tier,
                    wet_mask=r.wet_mask,
                    bank_line=bank,
                    area_km2=r.area_km2,
                    max_spread_m=r.max_spread_m,
                    bank_elev_min=r.bank_elev_min,
                    bank_elev_max=r.bank_elev_max,
                    endcap_ok=r.endcap_ok,
                    wse_down_m=r.wse_down_m,
                    wse_up_m=r.wse_up_m,
                    n_bank_parts=(
                        0
                        if bank.is_empty
                        else (len(bank.geoms) if isinstance(bank, MultiLineString) else 1)
                    ),
                )
            )

        kml_path = OUT_DIR / "mithi_dem_flood_lines.kml"
        verified_kml = OUT_DIR / "mithi_flood_lines_verified.kml"
        html_path = OUT_DIR / "verify_flood_lines.html"
        meta = {
            "crs": dem_crs,
            "res_m": res_m,
            "elev_min": elev_min,
            "elev_max": elev_max,
            "datum_note": datum_note,
            "centerline_km": total_len_m / 1000.0,
            "lat_min": float(min(cl_lats)),
            "lat_max": float(max(cl_lats)),
            "kml": str(kml_path),
            "verified_kml": str(verified_kml),
            "html": str(html_path),
            "dem": str(dem_path),
            "river": str(river_path),
            "active_reach_south": DOWNSTREAM_CUT_LAT,
            "target_res_m": float(args.target_res),
            "bridges": len(bridges),
            "control_points": len(control_pts),
        }
        export_kml(river_wgs, active_reach, results_wgs, kml_path, meta)
        # Verified export only when all 6 banks are topologically simple
        all_simple = True
        for r in results_wgs:
            geoms = r.bank_line.geoms if isinstance(r.bank_line, MultiLineString) else [r.bank_line]
            for g in geoms:
                if g.is_empty or not g.is_simple:
                    all_simple = False
        if all_simple:
            export_kml(river_wgs, active_reach, results_wgs, verified_kml, meta)
            print(f"[qa] verified KML  : {verified_kml}")
        else:
            print("[qa] verified KML  : SKIPPED (one or more banks failed is_simple)")
        export_html(river_wgs, active_reach, results_wgs, html_path, meta)
        print_verification(meta, results_wgs)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
