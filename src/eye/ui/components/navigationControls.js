import { MapPinned, Layers, Settings, Ruler, Plane, CloudDrizzle, Waves } from "lucide";
import { state } from "../../state.js";
import { lucideHtml } from "../icons.js";

/**
 * Right-side view modes: Overview · Airport · 2D/3D · Silt Measure · Layers · Settings.
 * Drainage toggle lives in Layers / Geology — not on this toolbar.
 * Flood toolbar entry is intentionally omitted from this project.
 */
export function mountNavigationControls(root, {
  onOverview,
  onAirport,
  onRiverSide,
  on3D,
  onSiltToggle,
  onPollutionHotspotToggle,
  onLayersToggle,
  onSettingsToggle,
  onFloodToggle,
  onRainfallToggle,
}) {
  let stack = root.querySelector(".gis-tools-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.className = "gis-tools-stack";
    root.appendChild(stack);
  }

  const modes = document.createElement("div");
  modes.className = "gis-view-modes right-toolbar";
  modes.setAttribute("aria-label", "Map view controls");
  modes.innerHTML = `
    <button type="button" class="map-ctrl-btn map-ctrl-btn--labeled toolbar-button" id="nav-overview" data-mode="overview" aria-label="Overview" data-tip="Overview" title="Overview">
      <span class="map-ctrl-icon" aria-hidden="true">${lucideHtml(MapPinned, { size: 24, strokeWidth: 2.25, className: "map-ctrl-svg" })}</span>
      <span class="map-ctrl-label">Overview</span>
    </button>
    <button type="button" class="map-ctrl-btn map-ctrl-btn--labeled toolbar-button" id="nav-airport" aria-label="CSIA Airport" data-tip="Airport" title="Airport">
      <span class="map-ctrl-icon" aria-hidden="true">${lucideHtml(Plane, { size: 24, strokeWidth: 2.25, className: "map-ctrl-svg" })}</span>
      <span class="map-ctrl-label">Airport</span>
    </button>
    <div class="view-toggle" role="group" aria-label="View mode">
      <span class="view-toggle-title">VIEW</span>
      <div class="view-toggle-segment">
        <button type="button" class="view-toggle-btn" id="nav-2d" data-mode="aerial" aria-label="2D map view" data-tip="2D" title="2D">2D</button>
        <button type="button" class="view-toggle-btn" id="nav-3d" data-mode="overview" aria-label="3D perspective view" data-tip="3D" title="3D">3D</button>
      </div>
    </div>
    <button type="button" class="map-ctrl-btn map-ctrl-btn--labeled toolbar-button silt-toggle-button" id="silt-btn" aria-label="Silt Analysis" data-tip="Silt" title="Silt" aria-pressed="false">
      <span class="map-ctrl-icon" aria-hidden="true">${lucideHtml(Ruler, { size: 24, strokeWidth: 2.25, className: "map-ctrl-svg" })}</span>
      <span class="map-ctrl-label">Silt</span>
    </button>
    <button type="button" class="map-ctrl-btn map-ctrl-btn--labeled toolbar-button pollution-hotspot-toggle-button" id="mph-btn" aria-label="Pollution Hotspots" aria-pressed="false" title="Pollution Hotspots" data-tip="Hotspots">
      <span class="map-ctrl-icon map-ctrl-emoji" aria-hidden="true">☣️</span>
      <span class="map-ctrl-label">Hotspots</span>
    </button>
    <button type="button" class="map-ctrl-btn map-ctrl-btn--labeled toolbar-button layers-toggle-button" id="layers-btn" aria-label="Layers" data-tip="Layers" title="Layers" aria-pressed="false">
      <span class="map-ctrl-icon" aria-hidden="true">${lucideHtml(Layers, { size: 24, strokeWidth: 2.25, className: "map-ctrl-svg" })}</span>
      <span class="map-ctrl-label">Layers</span>
    </button>
    <button type="button" class="map-ctrl-btn map-ctrl-btn--labeled toolbar-button settings-toggle-button" id="settings-btn" aria-label="Settings" data-tip="Settings" title="Settings" aria-pressed="false">
      <span class="map-ctrl-icon" aria-hidden="true">${lucideHtml(Settings, { size: 24, strokeWidth: 2.25, className: "map-ctrl-svg" })}</span>
      <span class="map-ctrl-label">Settings</span>
    </button>
    <button type="button" class="map-ctrl-btn map-ctrl-btn--labeled toolbar-button flood-toggle-button" id="flood-btn" aria-label="Flood Simulation" aria-pressed="false" title="Flood Simulation" data-tip="Flood">
      <span class="map-ctrl-icon" aria-hidden="true">${lucideHtml(Waves, { size: 24, strokeWidth: 2.25, className: "map-ctrl-svg" })}</span>
      <span class="map-ctrl-label">Flood</span>
    </button>
    <button type="button" class="map-ctrl-btn map-ctrl-btn--labeled toolbar-button rainfall-toggle-button" id="rainfall-btn" aria-label="Rainfall Simulation" aria-pressed="false" title="Rainfall Simulation" data-tip="Rain">
      <span class="map-ctrl-icon" aria-hidden="true">${lucideHtml(CloudDrizzle, { size: 24, strokeWidth: 2.25, className: "map-ctrl-svg" })}</span>
      <span class="map-ctrl-label">Rain</span>
    </button>
  `;
  stack.appendChild(modes);

  const overviewBtn = modes.querySelector("#nav-overview");
  const airportBtn = modes.querySelector("#nav-airport");
  const view2dBtn = modes.querySelector("#nav-2d");
  const view3dBtn = modes.querySelector("#nav-3d");
  const siltBtn = modes.querySelector("#silt-btn");
  const hotspotBtn = modes.querySelector("#mph-btn");
  const layersBtn = modes.querySelector("#layers-btn");
  const settingsBtn = modes.querySelector("#settings-btn");
  const floodBtn = modes.querySelector("#flood-btn");
  const rainfallBtn = modes.querySelector("#rainfall-btn");

  const clearRiverMeasure = () => {
    document.dispatchEvent(new CustomEvent("river-measure-clear"));
  };

  overviewBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    clearRiverMeasure();
    state.airportViewActive = false;
    onOverview?.();
    syncActive();
  });
  airportBtn?.addEventListener("click", () => {
    if (state.cinematicActive) return;
    clearRiverMeasure();
    state.airportViewActive = true;
    if (onAirport) onAirport();
    else window.__MM_SCENE__?.focusAirport?.("overview");
    syncActive();
  });
  view2dBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    clearRiverMeasure();
    onRiverSide?.();
    syncActive();
  });
  view3dBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    clearRiverMeasure();
    if (on3D) on3D();
    else onOverview?.();
    syncActive();
  });
  siltBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    onSiltToggle?.();
  });
  hotspotBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    onPollutionHotspotToggle?.();
  });
  document.addEventListener("mithi-pollution-hotspot-toggle", (e) => {
    const on = !!e.detail?.open;
    hotspotBtn.classList.toggle("active", on);
    hotspotBtn.setAttribute("aria-pressed", String(on));
  });
  layersBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    clearRiverMeasure();
    onLayersToggle?.();
  });
  settingsBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    clearRiverMeasure();
    onSettingsToggle?.();
  });
  floodBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    clearRiverMeasure();
    onFloodToggle?.();
  });
  rainfallBtn.addEventListener("click", () => {
    if (state.cinematicActive) return;
    clearRiverMeasure();
    onRainfallToggle?.();
  });
  document.addEventListener("silt-analysis-ui-open", () => {
    siltBtn.classList.add("active");
    siltBtn.setAttribute("aria-pressed", "true");
  });
  document.addEventListener("silt-analysis-ui-close", () => {
    siltBtn.classList.remove("active");
    siltBtn.setAttribute("aria-pressed", "false");
  });

  function syncActive() {
    overviewBtn.classList.toggle("active", state.cameraMode === "overview" && !state.airportViewActive);
    airportBtn?.classList.toggle("active", !!state.airportViewActive);
    airportBtn?.setAttribute("aria-pressed", state.airportViewActive ? "true" : "false");
    const map2d =
      state.cameraMode === "aerial" ||
      state.cameraMode === "top" ||
      state.cameraMode === "2d";
    view2dBtn.classList.toggle("active", map2d);
    view3dBtn.classList.toggle("active", !map2d && !state.airportViewActive);
  }

  function setLayersPressed(open) {
    layersBtn.setAttribute("aria-pressed", open ? "true" : "false");
    layersBtn.classList.toggle("active", !!open);
  }

  function setSettingsPressed(open) {
    settingsBtn.setAttribute("aria-pressed", open ? "true" : "false");
    settingsBtn.classList.toggle("active", !!open);
  }

  function setFloodPressed(open) {
    floodBtn.setAttribute("aria-pressed", open ? "true" : "false");
    floodBtn.classList.toggle("active", !!open);
  }

  function setRainfallPressed(open) {
    rainfallBtn.setAttribute("aria-pressed", open ? "true" : "false");
    rainfallBtn.classList.toggle("active", !!open);
  }

  function setDrainagePressed() {
    /* Drainage toolbar icon removed — Layers / Geology still control drainage. */
  }

  syncActive();
  return { wrap: modes, syncActive, setLayersPressed, setSettingsPressed, setDrainagePressed, setFloodPressed, setRainfallPressed };
}
