import {
  Waves,
  Grid3x3,
  Landmark,
  Layers3,
  Layers,
  X,
  ChevronDown,
  MapPin,
  Satellite,
  Route,
  Droplets,
  Plane,
  TriangleAlert,
} from "lucide";
import { lucideHtml } from "../icons.js";
import {
  layerRowHtml,
  bindAllLayerIndicators,
} from "./layerToggle.js";

/**
 * User-facing layer checkbox IDs — only toggles that actually change the scene.
 * Removed non-responding / locked / duplicate rows (terrain-always, riverbank,
 * water-surface duplicate, riverbed-without-effect, Mandovi-only survey stations).
 */
const LAYER_IDS = [
  "water",
  "sat-drape",
  "map-ref-grid",
  "br-names",
  "osm-roads",
  "aerodrome-layer",
  "bridges-layer",
  "project-landmarks",
  "depth-zones",
  "water-anim-toggle",
  "flood-lines",
];

function sectionHtml(id, title, body, { open = true } = {}) {
  return `
    <details class="lp-section" id="${id}" ${open ? "open" : ""}>
      <summary class="lp-section-head">
        <span class="lp-section-chevron">${lucideHtml(ChevronDown, { size: 14 })}</span>
        <span class="lp-section-title">${title}</span>
      </summary>
      <div class="lp-section-body">${body}</div>
    </details>`;
}

export function mountLayersPanel(root) {
  const panel = document.createElement("section");
  panel.className = "hud layers-panel lp-panel";
  panel.id = "layers-panel";
  panel.innerHTML = `
    <header class="layers-panel-header lp-header">
      <div class="lp-header-title">
        ${lucideHtml(Layers, { size: 16 })}
        <strong>LAYERS</strong>
      </div>
      <button type="button" class="layers-close lp-close" id="layers-close" aria-label="Close layers panel">
        ${lucideHtml(X, { size: 16 })}
      </button>
    </header>
    <div class="layers-panel-body lp-body">
      ${sectionHtml(
        "lp-sec-base",
        "Base Layers",
        `
        ${layerRowHtml({
          icon: Satellite,
          label: "Satellite Terrain Texture",
          id: "sat-drape",
          checked: false,
          hint: "optional orthophoto · off by default",
        })}
        ${layerRowHtml({ icon: Route, label: "Roads", id: "osm-roads", checked: true })}
        ${layerRowHtml({
          icon: Plane,
          label: "CSIA Aerodrome",
          id: "aerodrome-layer",
          checked: true,
          hint: "runways · aprons · aircraft · on by default",
        })}
        ${layerRowHtml({ icon: Waves, label: "River System", id: "water", checked: true })}
        ${layerRowHtml({
          icon: Droplets,
          label: "Simulated Water",
          id: "water-anim-toggle",
          checked: false,
          hint: "light blue = wet outside permanent_water.kml · off by default",
        })}
        ${layerRowHtml({ icon: Landmark, label: "Bridges", id: "bridges-layer", checked: true })}
        ${layerRowHtml({ icon: Landmark, label: "Bridge Names", id: "br-names", checked: true })}
        ${layerRowHtml({
          icon: Grid3x3,
          label: "Map Reference Grid",
          id: "map-ref-grid",
          checked: false,
          hint: "KML + coordinates · off by default",
        })}
      `,
      )}

      ${sectionHtml(
        "lp-sec-landmarks",
        "Project Landmarks",
        `
        ${layerRowHtml({
          icon: MapPin,
          label: "All Project Landmarks",
          id: "project-landmarks",
          checked: true,
          hint: "Updates KMZ points · on by default",
        })}
        <div class="layers-stats lp-stats" id="project-landmarks-stats"></div>
        <div class="lp-landmark-list" id="project-landmarks-list"></div>
      `,
      )}

      ${sectionHtml(
        "lp-sec-depth",
        "Bathymetry",
        `
        <div class="depth-zones-section" id="depth-zones-section">
          ${layerRowHtml({
            icon: Layers3,
            label: "Bathymetry Colour Overlay",
            id: "depth-zones",
            hint: "0.5–8.0 m draped depth",
          })}
          <div class="layers-stats depth lp-stats" id="depth-zones-stats"></div>
        </div>
      `,
      )}

      ${sectionHtml(
        "lp-sec-flood",
        "Flood Hazard",
        `
        ${layerRowHtml({
          icon: TriangleAlert,
          label: "Flood Lines",
          id: "flood-lines",
          checked: false,
          hint: "Alert · Warning · Danger",
        })}
        <p class="lp-hint-text" title="Modeled risk envelopes from DEM water-surface elevation; not official MWRD/BMC survey boundaries.">
          DEM-calibrated flood-zone lines (modeled risk envelopes — not official MWRD/BMC survey boundaries).
          <span class="lp-flood-swatches">
            <span><i class="lp-swatch" style="background:#e6d400"></i>Alert</span>
            <span><i class="lp-swatch" style="background:#ff8000"></i>Warning</span>
            <span><i class="lp-swatch" style="background:#ff0000"></i>Danger</span>
          </span>
        </p>
        <div class="layers-stats lp-stats" id="flood-lines-stats"></div>
      `,
      )}

    </div>
  `;
  root.appendChild(panel);

  bindAllLayerIndicators(root, LAYER_IDS);

  return { panel, layerIds: LAYER_IDS };
}
