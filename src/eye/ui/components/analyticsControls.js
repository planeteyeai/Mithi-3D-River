import {
  Mountain,
  Droplets,
  FlaskConical,
  Sprout,
  Sun,
  Activity,
} from "lucide";
import { lucideHtml } from "../icons.js";
import { mountGeologyWorkspace } from "./geologyWorkspace.js";
import { mountWaterQualityHud } from "./waterQualityHud.js";
import { mountLandUseHud } from "./landUseHud.js";
import { mountLandUseThemeHud } from "./landUseThemeHud.js";
import { mountPollutionHud, POLLUTION_OPTIONS } from "./pollutionHud.js";
import { mountFocusThemeHud } from "../mapFocus.js";
import { mountPollutionKeyPoints } from "./pollutionKeyPoints.js";
import { mountBodCodHud } from "./bodCodHud.js";
import { mountClimateImpactHud } from "./climateImpactHud.js";
import { mountAqiHud } from "./aqiHud.js";
import {
  FORECAST_HORIZONS,
  forecastProfile,
  downsampleProfile,
} from "../../services/forecastService.js";
import { metersToStation } from "../../scene/chainageMarkers.js";
import { AQI_FALLBACK_LL } from "../../services/aqiService.js";
import { activeRiverPoint } from "../../services/areaLive.js";
import { localToLonLat } from "../../geo/geoReference.js";
import { interpolateChainage } from "../../geo/chainage.js";
import { state } from "../../state.js";

const HYDROLOGY_CATEGORIES = [
  { id: "geology", name: "GEOLOGY" },
  { id: "water_quality", name: "WATER QUALITY" },
  { id: "salinity", name: "SALINITY" },
  { id: "pollution", name: "POLLUTION" },
  { id: "landuse", name: "LAND USE" },
  { id: "aqi", name: "AQI" },
];

/** Icon-only transparent toolbar — independent analytics buttons. */
const NAV_ITEMS = [
  { icon: Activity, tip: "3D Digital Twin", name: "Digital Twin", type: "digital_twin", tone: "dt-mode-toggle", badge: null },
  { icon: Mountain, tip: "Geology", name: "Geology", type: "vehicle", tone: "tone-mountain", badge: null },
  { icon: Droplets, tip: "Water Quality", name: "Water Quality", type: "Water Quality", tone: "tone-droplet", badge: null },
  { icon: FlaskConical, tip: "Pollution", name: "Pollution", type: "Pollution", tone: "tone-drill", badge: null },
  { icon: Sprout, tip: "Land Use", name: "Land Use", type: "Land Use", tone: "tone-plant", badge: null },
  { icon: Sun, tip: "Climate & AQI", name: "Climate", type: "Climate impact", tone: "tone-sun", badge: null },
];

/**
 * Top analytics nav — fully transparent strip; each icon is a real <button>.
 * Existing Vehicle / Geology / Hydrology / Hydrograph / Simulations / Flood still work.
 */
export function mountAnalyticsControls(root, dataset) {
  const el = document.createElement("nav");
  el.className = "analytics-controls top-navigation analytics-controls--glass";
  el.setAttribute("aria-label", "River analytics");
  el.setAttribute("role", "toolbar");
  el.innerHTML = NAV_ITEMS.map(
    ({ icon, tip, name, type, tone, badge }) =>
      `<button type="button" class="nav-button glass-surface glass-btn ${tone}" data-analytics="${type}" data-tip="${tip}" aria-label="${tip}" title="${tip}" aria-pressed="false">` +
      `<span class="nav-button-icon" aria-hidden="true">${lucideHtml(icon, { size: 20, strokeWidth: 1.75, className: "nav-icon-svg" })}</span>` +
      `<span class="nav-button-name">${name}</span>` +
      (badge
        ? `<span class="nav-button-badge" aria-hidden="true">${badge}</span>`
        : "") +
      `</button>`,
  ).join("");
  root.appendChild(el);

  const geology = mountGeologyWorkspace(root);

  const waterQualityHud = mountWaterQualityHud(root, {
    async onSelect(opt) {
      await activateWaterQualityMetric(opt);
    },
  });

  const landUseHud = mountLandUseHud(root, {
    async onSelect(opt) {
      await activateLandUseLayer(opt);
    },
  });

  const landUseTheme = mountLandUseThemeHud(root, {
    async onYearChange(year) {
      try {
        const result = await window.__MM_SCENE__?.setLulcYear?.(year);
        if (result?.available) {
          activeHydroId = "landuse_lulc";
          landUseHud.setStatus("");
          renderHydroLegend(result);
        } else if (result) {
          landUseHud.setStatus(
            `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(result.message || result.reason || "Year unavailable")}</span>`,
            { unavailable: true },
          );
        }
      } catch (err) {
        landUseHud.setStatus(
          `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(err?.message || String(err))}</span>`,
          { unavailable: true },
        );
      }
    },
    async onPeriodChange(periodId) {
      const layerId = activeHydroId === "silt_volume_surface" ? "silt_volume_surface" : "silt_classification";
      try {
        const result =
          layerId === "silt_volume_surface"
            ? await window.__MM_SCENE__?.setSiltVolumePeriod?.(periodId)
            : await window.__MM_SCENE__?.setSiltClassificationPeriod?.(periodId);
        if (result?.available) {
          activeHydroId = layerId;
          landUseHud.setStatus("");
          renderHydroLegend(result);
        } else if (result) {
          landUseHud.setStatus(
            `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(result.message || result.reason || "Period unavailable")}</span>`,
            { unavailable: true },
          );
        }
      } catch (err) {
        landUseHud.setStatus(
          `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(err?.message || String(err))}</span>`,
          { unavailable: true },
        );
      }
    },
    onClear() {
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      clearHydroLegend();
    },
    onBack() {
      // Leave focus chrome; clear map layer so user can pick LULC / silt / veg again
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      hydroLegend.hidden = true;
      hydroLegend.innerHTML = "";
      landUseHud.setActiveOption(null);
      landUseHud.setStatus("");
      if (!landUseHud.isOpen()) landUseHud.show();
      setActive("Land Use");
    },
  });

  const pollutionTheme = mountFocusThemeHud(root, {
    onBack() {
      const wasRaster = String(activeHydroId || "").startsWith("pollution_");
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      hydroLegend.hidden = true;
      hydroLegend.innerHTML = "";
      pollutionKeys.hide();
      if (wasRaster) {
        setActive("Pollution");
        if (!pollutionHud.isOpen()) pollutionHud.show();
        else pollutionHud.reposition?.();
      } else {
        setActive(null);
      }
    },
    onClassSelect(label) {
      // Garbage-pin filter only — raster legends are legend-only chips
      if (!String(activeHydroId || "").startsWith("pollution_")) {
        window.__MM_SCENE__?.setGarbageClassFilter?.(label);
        if (label && /density/i.test(label)) {
          window.__MM_SCENE__?.setGarbageDensityVisible?.(true);
        }
        window.__MM_SCENE__?.setGarbageLabelsVisible?.(true);
        pollutionKeys.refresh();
      }
    },
    bindExtra(extraEl) {
      const densBtn = extraEl.querySelector("#focus-garbage-density");
      if (!densBtn) return;
      densBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const on = densBtn.getAttribute("aria-pressed") !== "true";
        window.__MM_SCENE__?.setGarbageDensityVisible?.(on);
        densBtn.classList.toggle("is-active", on);
        densBtn.setAttribute("aria-pressed", on ? "true" : "false");
      });
    },
  });

  const waterQualityTheme = mountFocusThemeHud(root, {
    onBack() {
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      hydroLegend.hidden = true;
      hydroLegend.innerHTML = "";
      if (!waterQualityHud.isOpen()) waterQualityHud.show();
      else waterQualityHud.reposition?.();
      setActive("Water Quality");
    },
    onClassSelect() {
      // Class filter uses shared landUseSelectedClass for polygon highlight
    },
  });

  const pollutionKeys = mountPollutionKeyPoints(root);

  const pollutionHud = mountPollutionHud(root, {
    async onSelect(opt) {
      await activatePollutionLayer(opt);
    },
  });

  async function activatePollutionLayer(opt) {
    // BOD–COD → JalNetra twin ribbon + focused HUD (moved from Water Quality)
    if (opt?.id === "bod_cod") {
      if (activeHydroId === "bod_cod" && bodCodHud.isVisible()) {
        bodCodHud.hide();
        window.__MM_SCENE__?.hideBodCod?.();
        activeHydroId = null;
        pollutionHud.setActiveOption(null);
        pollutionHud.setStatus("");
        return;
      }
      geology.close();
      closeLandUseHud();
      closeClimateAqi();
      closeWaterQualityHud();
      hydroLegend.hidden = true;
      hydroLegend.innerHTML = "";
      landUseTheme.hide();
      pollutionTheme.hide();
      waterQualityTheme.hide();
      pollutionKeys.hide();
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = "bod_cod";
      pollutionHud.setActiveOption("bod_cod");
      pollutionHud.setStatus("");
      pollutionHud.hide();
      await bodCodHud.show();
      return;
    }

    if (bodCodHud.isVisible()) {
      bodCodHud.hide();
      window.__MM_SCENE__?.hideBodCod?.();
    }

    const layerId = opt?.layerId || null;
    if (!layerId) return;
    // Same button again → turn layer off
    if (activeHydroId === layerId) {
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      clearHydroLegend();
      pollutionHud.setActiveOption(null);
      pollutionHud.setStatus("");
      return;
    }
    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = null;
    clearHydroLegend();
    pollutionTheme.hide();
    pollutionKeys.hide();
    pollutionHud.setActiveOption(opt.id);
    pollutionHud.setStatus(`<strong>${escapeHtml(opt.tip)}</strong><span>Loading map…</span>`);
    try {
      const result = await window.__MM_SCENE__?.showHydrologyLayer?.(layerId);
      if (result?.superseded) return;
      if (result?.available) {
        activeHydroId = layerId;
        pollutionHud.setStatus("");
        renderHydroLegend(result);
        // Keep the user's current camera — do not zoom to full KML.
        return;
      }
      pollutionHud.setActiveOption(null);
      clearHydroLegend();
      pollutionHud.setStatus(
        `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(result?.message || result?.reason || "Layer failed to load")}</span>`,
        { unavailable: true },
      );
    } catch (err) {
      pollutionHud.setActiveOption(null);
      clearHydroLegend();
      pollutionHud.setStatus(
        `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(err?.message || String(err))}</span>`,
        { unavailable: true },
      );
    }
  }

  function closePollutionHud() {
    if (pollutionHud.isOpen()) pollutionHud.hide();
    if (bodCodHud.isVisible()) {
      bodCodHud.hide();
      window.__MM_SCENE__?.hideBodCod?.();
    }
    const pollIds = new Set(POLLUTION_OPTIONS.map((o) => o.layerId));
    if (pollIds.has(String(activeHydroId || "")) || activeHydroId === "bod_cod") {
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      clearHydroLegend();
    }
  }

  function emitSubmenuChange(on, kind = null) {
    document.dispatchEvent(
      new CustomEvent("analytics-submenu-change", { detail: { on: !!on, kind } }),
    );
  }

  function openPollutionHud() {
    dismissTopSubmenus("pollution");
    clearHydroLegend();
    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = null;
    setActive("Pollution");
    pollutionHud.show();
    emitSubmenuChange(true, "pollution");
  }

  document.addEventListener("open-bod-cod", async (e) => {
    const meters = Number(e.detail?.meters);
    try {
      await activatePollutionLayer({ id: "bod_cod" });
      if (Number.isFinite(meters)) {
        document.dispatchEvent(
          new CustomEvent("chainage-select", {
            detail: { meters, focus: true, source: "weather-wq" },
          }),
        );
      }
    } catch (err) {
      console.warn("[bod-cod] open from weather failed", err?.message || err);
    }
  });

  const bodCodHud = mountBodCodHud(root, {
    onBack() {
      setActive("Pollution");
      if (!pollutionHud.isOpen()) pollutionHud.show();
      pollutionHud.setActiveOption(null);
      activeHydroId = null;
    },
  });

  const climateImpactHud = mountClimateImpactHud(root);
  const aqiHud = mountAqiHud(root, {
    getPoint() {
      const fromState = Number(state.selectedChainageMeters);
      const meters = Number.isFinite(fromState) ? fromState : selectedMeters;
      return resolveAqiPoint(dataset, meters);
    },
  });
  for (const hud of [climateImpactHud, aqiHud]) {
    const baseHide = hud.hide;
    hud.hide = () => {
      baseHide();
      syncClimateSwitch();
    };
  }

  function closeClimateAqi() {
    if (climateImpactHud.isOpen()) climateImpactHud.hide();
    if (aqiHud.isOpen()) aqiHud.hide();
    emitSubmenuChange(false, "climate");
  }

  const climateSwitch = document.createElement("div");
  climateSwitch.className = "climate-aqi-switch map-chrome";
  climateSwitch.setAttribute("role", "tablist");
  climateSwitch.setAttribute("aria-label", "Climate or AQI view");
  climateSwitch.hidden = true;
  climateSwitch.innerHTML =
    `<button type="button" role="tab" data-climate-view="aqi">AQI</button>`;
  root.appendChild(climateSwitch);
  /** Last Climate & AQI view — the sun button reopens it. */
  let climateView = "aqi";

  const modal = document.createElement("div");
  modal.className = "river-analysis-modal-backdrop";
  modal.hidden = true;
  modal.innerHTML = `
    <section class="river-analysis-modal analytics-modal" role="dialog" aria-modal="true" aria-labelledby="analytics-title">
      <button type="button" class="river-analysis-close" aria-label="Close">×</button>
      <h2 id="analytics-title"></h2>
      <div id="analytics-body"></div>
    </section>`;
  root.appendChild(modal);

  const hydroLegend = document.createElement("aside");
  hydroLegend.className = "hydro-legend-hud";
  hydroLegend.hidden = true;
  hydroLegend.setAttribute("aria-live", "polite");
  root.appendChild(hydroLegend);

  let selectedMeters = dataset?.chainage?.[0]?.meters ?? 0;
  let activeType = null;
  let forecastLead = 24;
  let forecastCache = null;
  let forecastRequestId = 0;
  let activeHydroId = null;
  let pendingSiltOpt = null;

  /** Upgrade offline/preview silt to live months without toggling the layer off. */
  async function refreshActiveSiltLayer(opt) {
    const layerId = opt?.layerId;
    if (!layerId) return;
    const ep = landUseEndpointId(layerId);
    landUseHud.setActiveOption(opt.id || layerId);
    landUseHud.setStatus(
      `<strong>${landUseLoadingTitle(layerId)} UPDATING</strong><span>Applying JalNetra months on Mithi AOI…</span>`,
    );
    try {
      const result =
        (await window.__MM_SCENE__?.showLandUseLayer?.(layerId)) ||
        (await window.__MM_SCENE__?.showHydrologyLayer?.(layerId));
      if (result?.available) {
        activeHydroId = layerId;
        pendingSiltOpt = opt;
        if (ep) {
          window.dispatchEvent(
            new CustomEvent("silt-loader-demand", { detail: { ep, on: false } }),
          );
        }
        landUseHud.setActiveOption(opt.id || layerId);
        landUseHud.setStatus("");
        renderHydroLegend(result);
        return;
      }
      if (result?.loading) {
        landUseHud.setStatus(
          `<strong>${landUseLoadingTitle(layerId)} LOADING</strong><span>${escapeHtml(result.reason || result.message || "Please wait…")}</span>`,
        );
        return;
      }
      landUseHud.setStatus("");
    } catch (err) {
      landUseHud.setStatus(
        `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(err?.message || String(err))}</span>`,
        { unavailable: true },
      );
    }
  }

  function onSiltEndpointReady(e) {
    const ep = String(e.detail?.id || "");
    if (e.detail?.ok !== true) return;
    if (ep !== "silt-classification" && ep !== "silt-volume" && ep !== "silt") return;
    const want =
      ep === "silt-volume"
        ? "silt_volume_surface"
        : "silt_classification";
    const opt =
      pendingSiltOpt ||
      (activeHydroId === want
        ? { id: want, layerId: want }
        : null);
    if (!opt || opt.layerId !== want) return;
    // Do NOT call activateLandUseLayer — same-id click toggles the layer off.
    void refreshActiveSiltLayer(opt);
  }
  window.addEventListener("planeteye-endpoint", onSiltEndpointReady);

  document.addEventListener("chainage-select", (event) => {
    if (event.detail?.meters == null) return;
    selectedMeters = event.detail.meters;
    if (activeType === "forecast" && forecastCache && !modal.hidden) {
      renderForecastBody(forecastCache, selectedMeters, forecastLead);
    }
    if (aqiHud.isOpen()) aqiHud.onChainageChange?.();
  });

  function setActive(type) {
    activeType = type;
    el.querySelectorAll(".nav-button").forEach((btn) => {
      const on = btn.dataset.analytics === type;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function closeModal() {
    modal.hidden = true;
  }

  function closeWaterQualityHud() {
    if (waterQualityHud.isOpen()) waterQualityHud.hide();
    emitSubmenuChange(false, "waterquality");
  }

  function closeLandUseHud() {
    if (landUseHud.isOpen()) landUseHud.hide();
    landUseTheme.hide();
    const luIds = new Set([
      "landuse_lulc",
      "silt_classification",
      "silt_volume_surface",
      "vegetation_extent",
      "vegetation_health",
    ]);
    if (luIds.has(String(activeHydroId || ""))) {
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
    }
    emitSubmenuChange(false, "landuse");
  }

  function closePollutionChrome() {
    closePollutionHud();
    pollutionTheme.hide();
    pollutionKeys.hide();
    emitSubmenuChange(false, "pollution");
  }

  function closeDigitalTwin() {
    const uiRoot = document.getElementById("ui-root");
    const dtPanel = document.querySelector("#dt-panel");
    const dtDock = document.querySelector("#twin-analytics-dock");
    const dtBtn = el.querySelector("[data-analytics='digital_twin']");
    const dtModeBtn = document.querySelector("#dt-mode-toggle");
    if (dtPanel) dtPanel.hidden = true;
    if (dtDock) dtDock.hidden = true;
    // Also close the Hydrology Intelligence Panel backdrop
    window.__MM_HYDRO_INTEL__?.hide?.();
    uiRoot?.classList.remove("dt-mode-active");
    document.body.classList.remove("dt-mode-active");
    for (const btn of [dtBtn, dtModeBtn]) {
      if (!btn) continue;
      btn.classList.remove("active");
      btn.setAttribute("aria-pressed", "false");
    }
  }

  /**
   * Close every top submenu except the one being opened.
   * kind: "dt" | "geology" | "wq" | "landuse" | "pollution" | "climate" | "modal" | null
   */
  function dismissTopSubmenus(except = null) {
    if (except !== "dt") closeDigitalTwin();
    if (except !== "geology") geology.close();
    if (except !== "wq") closeWaterQualityHud();
    if (except !== "landuse") closeLandUseHud();
    if (except !== "pollution") closePollutionChrome();
    if (except !== "climate") {
      closeClimateAqi();
      if (aqiHud.isOpen()) aqiHud.hide();
    }
    if (except !== "modal") closeModal();
    if (except !== "pollution" && bodCodHud.isVisible()) {
      bodCodHud.hide();
      window.__MM_SCENE__?.hideBodCod?.();
    }
    if (except !== "geology" && except !== "wq" && except !== "landuse" && except !== "pollution") {
      clearHydroLegend();
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
    }
  }

  function closeAll() {
    dismissTopSubmenus(null);
    if (bodCodHud.isVisible()) bodCodHud.hide();
    clearHydroLegend();
    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = null;
    setActive(null);
    emitSubmenuChange(false);
  }

  function clearHydroLegend() {
    hydroLegend.hidden = true;
    hydroLegend.innerHTML = "";
    landUseTheme.hide();
    pollutionTheme.hide();
    waterQualityTheme.hide();
    pollutionKeys.hide();
  }

  function isLandUseThemeLegend(leg) {
    if (!leg || leg.type !== "classes") return false;
    if (Array.isArray(leg.years) && leg.years.length) return true;
    if (Array.isArray(leg.periods) && leg.periods.length) return true;
    const id = String(leg.layerId || "");
    return (
      id === "landuse_lulc" ||
      id.startsWith("silt_") ||
      id === "vegetation_extent" ||
      id === "vegetation_health" ||
      /lulc|land\s*use|silt|vegetation/i.test(String(leg.title || ""))
    );
  }

  function isPollutionRasterLegend(leg) {
    if (!leg || leg.type !== "classes") return false;
    const id = String(leg.layerId || "");
    return id === "pollution_eutrophication" || id === "pollution_nitrogen" || id === "pollution_foam";
  }

  function isPollutionThemeLegend(leg) {
    if (!leg || leg.type !== "classes") return false;
    const id = String(leg.layerId || "");
    // Only the garbage-pin Pollution theme (not eutrophication/nitrogen rasters).
    return id === "pollution" || !!leg.garbageDensityToggle;
  }

  function isWaterQualityThemeLegend(leg) {
    if (!leg || leg.type !== "classes") return false;
    if (
      isLandUseThemeLegend(leg) ||
      isPollutionThemeLegend(leg) ||
      isPollutionRasterLegend(leg)
    ) {
      return false;
    }
    const id = String(leg.layerId || activeHydroId || "");
    return (
      id === "salinity" ||
      id.startsWith("water_quality") ||
      id === "pollution_coliform" ||
      /salinity|turbidity|tss|ndci|wst|chlorophyll|temperature|coliform/i.test(
        String(leg.title || ""),
      )
    );
  }

  function showWaterQualityTheme(leg) {
    hydroLegend.hidden = true;
    hydroLegend.innerHTML = "";
    landUseTheme.hide();
    pollutionTheme.hide();
    pollutionKeys.hide();
    const unit = leg.unit ? ` (${leg.unit})` : "";
    const compactLegendTitles = new Set([
      "TSS / Turbidity",
      "Salinity",
      "Chlorophyll-a (NDCI)",
      "Coliform",
    ]);
    const title = leg.title && !compactLegendTitles.has(leg.title)
      ? `${leg.title}${unit}`
      : "";
    waterQualityTheme.showClasses(leg.classes || [], "waterquality", {
      legendOnly: true,
      title,
    });
    if (waterQualityHud.isOpen()) waterQualityHud.reposition?.();
  }

  /** Eutrophication / Nitrogen — compact floating class swatches. */
  function showPollutionRasterTheme(leg) {
    hydroLegend.hidden = true;
    hydroLegend.innerHTML = "";
    landUseTheme.hide();
    waterQualityTheme.hide();
    pollutionKeys.hide();
    pollutionTheme.showClasses(leg.classes || [], "pollution", {
      legendOnly: true,
    });
    // Keep pollution icons in the top focus slot (like Water Quality)
    if (pollutionHud.isOpen()) pollutionHud.reposition?.();
    else pollutionHud.show();
  }

  function showPollutionTheme(leg) {
    hydroLegend.hidden = true;
    hydroLegend.innerHTML = "";
    landUseTheme.hide();
    waterQualityTheme.hide();
    const densityOn = !!leg.densityOn;
    pollutionTheme.showClasses(leg.classes || [], "pollution", {
      extraHtml: leg.garbageDensityToggle
        ? `<button type="button" class="focus-density-btn${densityOn ? " is-active" : ""}" id="focus-garbage-density" aria-pressed="${densityOn ? "true" : "false"}">Garbage Density</button>`
        : "",
    });
    window.__MM_SCENE__?.setGarbageLabelsVisible?.(true);
    window.__MM_SCENE__?.setGarbageClassFilter?.(null);
    pollutionKeys.show();
  }

  async function activateWaterQualityMetric(opt) {
    if (bodCodHud.isVisible()) {
      bodCodHud.hide();
      window.__MM_SCENE__?.hideBodCod?.();
    }
    closePollutionChrome();

    // Bathymetry Colour Overlay lives under Geology — clear it when opening WQ paints.
    if (state.showDepthZones) window.__MM_SCENE__?.setBathymetry?.(false);

    const tryIds = [opt.layerId, opt.fallbackLayerId].filter(Boolean);
    // Same button again → turn layer off (Coliform + other WQ metrics)
    if (tryIds.length && tryIds.includes(String(activeHydroId || ""))) {
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      clearHydroLegend();
      waterQualityHud.setActiveOption(null);
      waterQualityHud.setStatus("");
      return;
    }

    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = null;
    clearHydroLegend();
    waterQualityTheme.hide();
    waterQualityHud.setActiveOption(opt.id);
    waterQualityHud.setStatus(`<strong>${escapeHtml(opt.tip)}</strong><span>Loading map…</span>`);
    let last = null;
    for (const id of tryIds) {
      try {
        const result = await window.__MM_SCENE__?.showHydrologyLayer?.(id);
        if (result?.superseded) return;
        last = result;
        if (!result) continue;
        activeHydroId = id;
        if (result.available) {
          waterQualityHud.setStatus("");
          renderHydroLegend(result);
          if (
            id === "pollution_coliform" ||
            id === "water_quality_tss" ||
            id === "water_quality_ndci" ||
            id === "salinity"
          ) {
            window.__MM_SCENE__?.setBathymetry?.(false);
          }
          // Keep the user's current camera — do not zoom to full KML.
          return;
        }
      } catch (err) {
        last = { available: false, message: err?.message || String(err) };
      }
    }
    waterQualityHud.setActiveOption(null);
    clearHydroLegend();
    const msg =
      last?.message ||
      last?.reason ||
      "No Water Quality dataset is connected for this metric.";
    waterQualityHud.setStatus(
      `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(msg)}</span>`,
      { unavailable: true },
    );
  }

  function landUseLoadingTitle(layerId) {
    if (layerId === "landuse_lulc") return "LULC";
    if (layerId === "vegetation_extent") return "VEGETATION TYPE";
    if (layerId === "vegetation_health") return "VEGETATION CLASSIFICATION";
    if (layerId === "silt_volume_surface") return "SILT VOLUME";
    if (layerId === "silt_classification") return "SILT CLASSIFICATION";
    return "LAND USE";
  }

  function landUseEndpointId(layerId) {
    if (layerId === "silt_volume_surface") return "silt-volume";
    if (layerId === "silt_classification") return "silt-classification";
    if (layerId === "landuse_lulc") return "lulc";
    if (layerId === "vegetation_extent") return "vegetation-type";
    if (layerId === "vegetation_health") return "vegetation-health";
    return null;
  }

  async function activateLandUseLayer(opt) {
    const layerId = opt?.layerId || null;
    // Same button again → turn layer off (keep Land Use HUD open)
    if (layerId && activeHydroId === layerId) {
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      clearHydroLegend();
      landUseHud.setActiveOption(null);
      landUseHud.setStatus("");
      if (!landUseHud.isOpen()) landUseHud.show();
      setActive("Land Use");
      return;
    }

    const silt =
      layerId === "silt_classification" || layerId === "silt_volume_surface";
    const siltEp = landUseEndpointId(layerId);
    const session = typeof window !== "undefined" ? window.__RIVER_SESSION__ : null;
    const siltReady = !!(siltEp && session?.results?.[siltEp]);
    const siltPending = !!(siltEp && session?.pending?.[siltEp] && !siltReady);

    if (silt) {
      pendingSiltOpt = opt;
      landUseHud.setActiveOption(opt.id);
      // River Data loader only when user clicked and data is not already cached.
      if (siltEp && !siltReady) {
        window.dispatchEvent(
          new CustomEvent("silt-loader-demand", { detail: { ep: siltEp, on: true } }),
        );
      }
      if (!siltReady) {
        landUseHud.setStatus(
          `<strong>${landUseLoadingTitle(layerId)} LOADING</strong><span>${siltPending ? "Finishing JalNetra…" : "Preparing date-wise overlay…"}</span>`,
        );
      } else {
        landUseHud.setStatus("");
      }
    } else {
      pendingSiltOpt = null;
      landUseHud.setActiveOption(opt.id);
      if (siltEp && !siltReady) {
        landUseHud.setStatus(
          `<strong>${landUseLoadingTitle(layerId)} LOADING</strong><span>${siltPending ? "Finishing JalNetra…" : "Fetching Mithi AOI overlay…"}</span>`,
        );
      } else {
        landUseHud.setStatus("");
      }
    }

    const tryIds = [opt.layerId, opt.fallbackLayerId].filter(Boolean);
    let last = null;
    for (const id of tryIds) {
      try {
        const result =
          (await window.__MM_SCENE__?.showLandUseLayer?.(id)) ||
          (await window.__MM_SCENE__?.showHydrologyLayer?.(id));
        last = result;
        if (!result) continue;
        activeHydroId = id;
        if (result.available) {
          pendingSiltOpt = silt ? opt : null;
          if (silt && siltEp) {
            window.dispatchEvent(
              new CustomEvent("silt-loader-demand", { detail: { ep: siltEp, on: false } }),
            );
          }
          landUseHud.setActiveOption(opt.id);
          landUseHud.setStatus("");
          renderHydroLegend(result);
          return;
        }
        if (result.loading || /loading/i.test(String(result.unavailableLabel || result.message || ""))) {
          if (silt && siltEp) {
            window.dispatchEvent(
              new CustomEvent("silt-loader-demand", { detail: { ep: siltEp, on: true } }),
            );
          }
          landUseHud.setStatus(
            `<strong>${landUseLoadingTitle(id)} LOADING</strong><span>${escapeHtml(result.reason || result.message || "Please wait…")}</span>`,
          );
          return;
        }
      } catch (err) {
        last = { available: false, message: err?.message || String(err), reason: err?.message };
      }
    }
    if (silt && siltEp) {
      window.dispatchEvent(
        new CustomEvent("silt-loader-demand", { detail: { ep: siltEp, on: false } }),
      );
    }
    clearHydroLegend();
    const msg =
      last?.message ||
      last?.reason ||
      "No Land Use dataset is connected for this layer.";
    landUseHud.setStatus(
      `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(msg)}</span>`,
      { unavailable: true },
    );
  }

  function openWaterQualityHud() {
    dismissTopSubmenus("wq");
    clearHydroLegend();
    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = null;
    setActive("hydrology");
    waterQualityHud.show();
    emitSubmenuChange(true, "waterquality");
  }

  function openLandUseHud() {
    dismissTopSubmenus("landuse");
    clearHydroLegend();
    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = null;
    setActive("Land Use");
    landUseHud.show();
    emitSubmenuChange(true, "landuse");
  }

  function renderHydroLegend(result) {
    if (!result?.available || !result.legend) {
      clearHydroLegend();
      return;
    }
    const leg = result.legend;

    // Land Use theme: top F/C/B/S/W chips + bottom year/period stepper
    if (isLandUseThemeLegend(leg)) {
      pollutionTheme.hide();
      waterQualityTheme.hide();
      hydroLegend.hidden = true;
      hydroLegend.innerHTML = "";
      landUseTheme.showFromLegend(leg);
      return;
    }

    // Water Quality theme: same letter chips + Back as Land Use
    if (isWaterQualityThemeLegend(leg)) {
      showWaterQualityTheme(leg);
      return;
    }

    // Pollution rasters (Eutrophication / Nitrogen) — TSS-style floating scale
    if (isPollutionRasterLegend(leg)) {
      showPollutionRasterTheme(leg);
      return;
    }

    // Pollution theme: top G/L/M/H chips + density toggle + Back
    if (isPollutionThemeLegend(leg)) {
      showPollutionTheme(leg);
      return;
    }

    landUseTheme.hide();
    pollutionTheme.hide();
    waterQualityTheme.hide();

    if (leg.type === "image" && leg.url) {
      hydroLegend.innerHTML = `
        <div class="hydro-legend-hud-title">${escapeHtml(leg.title || "GEOLOGY")}</div>
        <img src="${escapeHtml(leg.url)}" alt="${escapeHtml(leg.title || "Layer")} legend" class="hydro-legend-hud-img"/>
        <button type="button" class="hydro-legend-clear" id="hydro-clear-layer">Clear layer</button>`;
    } else if (leg.type === "classes") {
      const yearRow =
        Array.isArray(leg.years) && leg.years.length
          ? `<div class="hydro-legend-years" role="group" aria-label="Year">` +
            leg.years
              .map((y) => {
                const on = Number(y) === Number(leg.activeYear);
                return `<button type="button" class="hydro-year-btn${on ? " is-active" : ""}" data-lulc-year="${y}" aria-pressed="${on ? "true" : "false"}">${y}</button>`;
              })
              .join("") +
            `</div>`
          : "";
      const periodRow =
        Array.isArray(leg.periods) && leg.periods.length
          ? `<div class="hydro-legend-years" role="group" aria-label="Period">` +
            leg.periods
              .map((p) => {
                const id = typeof p === "object" ? p.id : p;
                const label = typeof p === "object" ? p.label || p.id : p;
                const on = String(id) === String(leg.activePeriod);
                return `<button type="button" class="hydro-year-btn${on ? " is-active" : ""}" data-silt-period="${escapeHtml(id)}" aria-pressed="${on ? "true" : "false"}">${escapeHtml(label)}</button>`;
              })
              .join("") +
            `</div>`
          : "";
      const rows = (leg.classes || [])
        .map(
          (c) =>
            `<div class="hydro-legend-hud-row">` +
            `<span class="hydro-swatch hydro-swatch--dot" style="background:${escapeHtml(c.color || "#888")}"></span>` +
            `<span class="hydro-legend-hud-label">${escapeHtml(c.label)}</span>` +
            `${c.range ? `<span class="hydro-legend-hud-range">${escapeHtml(c.range)}</span>` : ""}` +
            `</div>`,
        )
        .join("");
      const densityBtn = leg.garbageDensityToggle
        ? `<button type="button" class="hydro-year-btn${leg.densityOn ? " is-active" : ""}" id="hydro-garbage-density" aria-pressed="${leg.densityOn ? "true" : "false"}">Garbage Density</button>`
        : "";
      hydroLegend.innerHTML = `
        <div class="hydro-legend-hud-title">${escapeHtml(leg.title || "LAYER")}</div>
        ${leg.subtitle ? `<div class="hydro-legend-hud-sub">${escapeHtml(leg.subtitle)}</div>` : ""}
        ${yearRow}${periodRow}${densityBtn ? `<div class="hydro-legend-years">${densityBtn}</div>` : ""}
        <div class="hydro-legend-hud-classes">${rows}</div>
        <button type="button" class="hydro-legend-clear" id="hydro-clear-layer">Clear layer</button>`;
    } else {
      clearHydroLegend();
      return;
    }
    hydroLegend.hidden = false;
    hydroLegend.querySelector("#hydro-clear-layer")?.addEventListener("click", () => {
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      clearHydroLegend();
      if (activeType === "hydrology" && !modal.hidden) openHydrology();
    });
    hydroLegend.querySelectorAll("[data-lulc-year]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const year = Number(btn.dataset.lulcYear);
        if (!Number.isFinite(year)) return;
        if (year >= 2027) {
          landUseHud.setStatus(
            `<strong>LULC ${year} UPDATING</strong><span>Checking for the new Mithi annual layer after current data updates…</span>`,
          );
        }
        try {
          const result = await window.__MM_SCENE__?.setLulcYear?.(year);
          if (result?.available) {
            activeHydroId = "landuse_lulc";
            landUseHud.setStatus("");
            renderHydroLegend(result);
          } else if (result) {
            landUseHud.setStatus(
              `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(result.message || result.reason || "Year unavailable")}</span>`,
              { unavailable: true },
            );
          }
        } catch (err) {
          landUseHud.setStatus(
            `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(err?.message || String(err))}</span>`,
            { unavailable: true },
          );
        }
      });
    });
    hydroLegend.querySelectorAll("[data-silt-period]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const period = btn.dataset.siltPeriod;
        if (!period) return;
        const layerId = leg.layerId || "silt_classification";
        try {
          const result =
            layerId === "silt_volume_surface"
              ? await window.__MM_SCENE__?.setSiltVolumePeriod?.(period)
              : await window.__MM_SCENE__?.setSiltClassificationPeriod?.(period);
          if (result?.available) {
            activeHydroId = layerId;
            landUseHud.setStatus("");
            renderHydroLegend(result);
          } else if (result) {
            landUseHud.setStatus(
              `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(result.message || result.reason || "Period unavailable")}</span>`,
              { unavailable: true },
            );
          }
        } catch (err) {
          landUseHud.setStatus(
            `<strong>DATA UNAVAILABLE</strong><span>${escapeHtml(err?.message || String(err))}</span>`,
            { unavailable: true },
          );
        }
      });
    });
    const densBtn = hydroLegend.querySelector("#hydro-garbage-density");
    if (densBtn) {
      densBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const on = densBtn.getAttribute("aria-pressed") !== "true";
        window.__MM_SCENE__?.setGarbageDensityVisible?.(on);
        densBtn.classList.toggle("is-active", on);
        densBtn.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
  }

  function isGeologyNav(type) {
    return type === "geology" || type === "vehicle";
  }

  function openGeologyWorkspace(moduleId = null) {
    dismissTopSubmenus("geology");
    clearHydroLegend();
    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = null;
    // Keep top Geology icon unselected — selection lives in the geology toolbar only.
    setActive(null);
    geology.open(moduleId);
    emitSubmenuChange(true, "geology");
  }

  modal.addEventListener("click", (event) => {
    if (event.target === modal) {
      closeModal();
      if (!isGeologyNav(activeType)) setActive(null);
    }
  });
  modal.querySelector(".river-analysis-close").addEventListener("click", () => {
    closeModal();
    if (!isGeologyNav(activeType)) setActive(null);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (aqiHud.isOpen()) {
      aqiHud.hide();
      setActive(null);
      return;
    }
    if (climateImpactHud.isOpen()) {
      climateImpactHud.hide();
      setActive(null);
      return;
    }
    if (waterQualityTheme.isVisible()) {
      waterQualityTheme.hide();
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      if (!waterQualityHud.isOpen()) waterQualityHud.show();
      else waterQualityHud.reposition?.();
      setActive("Water Quality");
      return;
    }
    if (pollutionHud.isOpen()) {
      closePollutionChrome();
      setActive(null);
      return;
    }
    if (pollutionTheme.isVisible()) {
      pollutionTheme.hide();
      pollutionKeys.hide();
      window.__MM_SCENE__?.hideHydrology?.();
      activeHydroId = null;
      setActive(null);
      return;
    }
    if (waterQualityHud.isOpen()) {
      closeWaterQualityHud();
      setActive(null);
      return;
    }
    if (landUseHud.isOpen()) {
      closeLandUseHud();
      setActive(null);
      return;
    }
    if (!modal.hidden) {
      closeModal();
      if (!isGeologyNav(activeType)) setActive(null);
    } else if (geology.isOpen()) {
      closeAll();
    }
  });

  el.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-analytics]");
    if (!button) return;
    document.dispatchEvent(new CustomEvent("river-measure-clear"));
    const type = button.dataset.analytics;

    if (type === "digital_twin") {
      const uiRoot = document.getElementById("ui-root");
      const dtPanel = document.querySelector("#dt-panel");
      const dtDock = document.querySelector("#twin-analytics-dock");
      const hydroOpen = !!(window.__MM_HYDRO_INTEL__?.isOpen?.());
      const isCurrentlyVisible = (dtPanel && !dtPanel.hidden) || hydroOpen;
      const targetState = !isCurrentlyVisible;

      if (targetState) {
        dismissTopSubmenus("dt");
        clearHydroLegend();
        window.__MM_SCENE__?.hideHydrology?.();
        activeHydroId = null;
        setActive("digital_twin");
        // Open Hydrology Intelligence Panel
        window.__MM_HYDRO_INTEL__?.show?.();
      } else {
        closeDigitalTwin();
        setActive(null);
      }

      if (dtPanel) dtPanel.hidden = !targetState;
      if (dtDock) dtDock.hidden = !targetState;

      uiRoot?.classList.toggle("dt-mode-active", targetState);
      document.body.classList.toggle("dt-mode-active", targetState);
      button.classList.toggle("active", targetState);
      button.setAttribute("aria-pressed", targetState ? "true" : "false");
      if (targetState) {
        window.__MM_SCENE__?.setAssetMarkersVisible?.(false);
      }
      return;
    }

    // Soft extras — reuse existing UI without new routing.
    if (type === "monitoring") {
      closeAll();
      window.__MM_SCENE__?.hideHydrology?.();
      clearHydroLegend();
      // Stay at the user's current camera — do not jump to overview / 0+000.
      setActive(null);
      return;
    }
    if (type === "environment") {
      dismissTopSubmenus(null);
      clearHydroLegend();
      setActive("environment");
      document.querySelector("#settings-btn")?.click();
      return;
    }
    if (type === "weather") {
      setActive("weather");
      const weather = document.querySelector(".weather-widget");
      weather?.classList.add("is-nav-pulse");
      window.setTimeout(() => weather?.classList.remove("is-nav-pulse"), 1600);
      document.getElementById("weather-icon-btn")?.click();
      return;
    }

    // Mountain / Vehicle → open Geology workspace (no pre-selected module)
    if (type === "vehicle") {
      openGeologyWorkspace(null);
      return;
    }

    // Pickaxe / Geology → toggle Geology workspace (never leave nav icon “selected”)
    if (type === "geology") {
      if (geology.isOpen()) {
        closeAll();
        return;
      }
      openGeologyWorkspace(null);
      return;
    }

    if (type === "home") {
      closeAll();
      window.__MM_SCENE__?.hideHydrology?.();
      clearHydroLegend();
      setActive(null);
      return;
    }

    // Pollution → floating Eutrophication / Nitrogen / Coliform HUD
    if (type === "Pollution") {
      if (pollutionHud.isOpen()) {
        closeAll();
        return;
      }
      openPollutionHud();
      return;
    }

    // Water Quality (droplet): floating icon HUD only — never open the analytics modal.
    if (type === "hydrology" || type === "Water Quality") {
      if (waterQualityHud.isOpen()) {
        closeAll();
        return;
      }
      openWaterQualityHud();
      return;
    }

    // Land Use (sprout): floating icon-only submenu — never open analytics modal.
    if (type === "Land Use") {
      if (landUseHud.isOpen()) {
        closeAll();
        return;
      }
      openLandUseHud();
      return;
    }

    // Climate & AQI (sun): one button — reopens the last view; switch chip flips Climate ↔ AQI.
    if (type === "Climate impact") {
      if (climateImpactHud.isOpen() || aqiHud.isOpen()) {
        closeAll();
        syncClimateSwitch();
        return;
      }
      openAqiView();
      return;
    }

    dismissTopSubmenus("modal");
    syncClimateSwitch();
    setActive(type);
    modal.hidden = false;

    if (type === "forecast") {
      modal.querySelector("#analytics-title").textContent = "FORECAST";
      await openForecast();
      return;
    }
    await openLegacy(type);
  });

  function openClimateView() {
    climateView = "climate";
    dismissTopSubmenus("climate");
    if (aqiHud.isOpen()) aqiHud.hide();
    clearHydroLegend();
    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = "climate_impact";
    setActive("Climate impact");
    void climateImpactHud.show();
    syncClimateSwitch();
    emitSubmenuChange(true, "climate");
  }

  function openAqiView() {
    climateView = "aqi";
    dismissTopSubmenus("climate");
    if (climateImpactHud.isOpen()) climateImpactHud.hide();
    clearHydroLegend();
    window.__MM_SCENE__?.hideHydrology?.();
    activeHydroId = "aqi";
    setActive("Climate impact");
    void aqiHud.show();
    syncClimateSwitch();
    emitSubmenuChange(true, "aqi");
  }

  function syncClimateSwitch() {
    const climateOn = climateImpactHud.isOpen();
    const aqiOn = aqiHud.isOpen();
    climateSwitch.hidden = !(climateOn || aqiOn);
    climateSwitch.querySelectorAll("[data-climate-view]").forEach((b) => {
      const on = b.dataset.climateView === (aqiOn ? "aqi" : "climate");
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
    if (!climateOn && !aqiOn && activeType === "Climate impact") setActive(null);
  }

  climateSwitch.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-climate-view]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    if (btn.dataset.climateView === "aqi") {
      if (!aqiHud.isOpen()) openAqiView();
    } else if (!climateImpactHud.isOpen()) {
      openClimateView();
    }
  });
  // HUD Back buttons stop propagation — observe them in capture phase, sync after they hide.
  document.addEventListener(
    "click",
    (e) => {
      if (e.target.closest?.(".climate-impact-back, .aqi-back")) window.setTimeout(syncClimateSwitch, 0);
    },
    true,
  );

  async function openLegacy(type) {
    const labels = {
      hydrograph: "HYDROGRAPH",
      simulations: "DATA SIMULATIONS",
      flood: "LIVE FLOOD SCENARIO",
    };
    modal.querySelector("#analytics-title").textContent = labels[type] || type.toUpperCase();
    modal.querySelector("#analytics-body").innerHTML =
      `<p class="analytics-status">Loading model data…</p>`;
    try {
      const payload = await loadLegacyAnalytics(type, selectedMeters, dataset);
      if (activeType !== type) return;
      modal.querySelector("#analytics-body").innerHTML = legacyMarkup(
        type,
        payload,
        selectedMeters,
      );
    } catch (error) {
      if (activeType !== type) return;
      modal.querySelector("#analytics-body").innerHTML = `
        <p class="analytics-unavailable">${escapeHtml(error.message || "Service unavailable")}</p>
        <p class="analytics-note">This modelled analytics endpoint is not available in the production build.</p>`;
    }
  }

  document.addEventListener("click", (event) => {
    const uiRoot = document.getElementById("ui-root");
    const dtOn =
      uiRoot?.classList.contains("dt-mode-active") ||
      document.body.classList.contains("dt-mode-active");
    if (!dtOn) return;
    const isDtPanel    = event.target.closest("#dt-panel");
    const isDtDock     = event.target.closest("#twin-analytics-dock");
    const isDtBtn      =
      event.target.closest("[data-analytics='digital_twin']") ||
      event.target.closest("#dt-mode-toggle");
    const isDtAsset    = event.target.closest(".dt-strip-node");
    const isLeftStack  = event.target.closest("#left-ui-stack");
    // Never close while the Hydrology Intelligence Panel is open —
    // it has pointer-events:none on its backdrop so clicks fall through
    // to this handler, but we must NOT interpret them as "click outside DT".
    const isHydroPanel = event.target.closest("#hydro-intel-panel") ||
                         event.target.closest("#hydro-intel-backdrop");
    const isHydroOpen  = !!(window.__MM_HYDRO_INTEL__?.isOpen?.());
    const isCrossSection = event.target.closest("#cross-section-backdrop");
    if (!isDtPanel && !isDtDock && !isDtBtn && !isDtAsset && !isLeftStack &&
        !isHydroPanel && !isHydroOpen && !isCrossSection) {
      closeDigitalTwin();
    }
  });

  async function openHydrology() {
    const body = modal.querySelector("#analytics-body");
    body.innerHTML = `
      <div class="hydro-panel">
        <p class="model-badge">THEMATIC HYDROLOGY · MULA–MUTHA</p>
        <p class="analytics-note">Select one category. Layers are mutually exclusive.</p>
        <div class="hydro-cat-grid" id="hydro-cat-grid">
          ${HYDROLOGY_CATEGORIES.map(
            (c) =>
              `<button type="button" class="hydro-cat-btn${activeHydroId === c.id ? " is-active" : ""}" data-hydro="${c.id}">${c.name}</button>`,
          ).join("")}
        </div>
        <div id="hydro-status" class="hydro-status" hidden></div>
      </div>`;

    body.querySelectorAll("[data-hydro]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.hydro;

        // Water Quality → floating icon HUD (no panel / no card)
        if (id === "water_quality") {
          openWaterQualityHud();
          return;
        }

        // Land Use → floating icon HUD
        if (id === "landuse") {
          openLandUseHud();
          return;
        }

        // Pollution → floating Eutrophication / Nitrogen / Coliform HUD
        if (id === "pollution") {
          openPollutionHud();
          return;
        }

        closeWaterQualityHud();
        closeLandUseHud();
        closePollutionChrome();
        const status = body.querySelector("#hydro-status");
        status.hidden = false;
        status.textContent = "Loading…";
        body.querySelectorAll(".hydro-cat-btn").forEach((b) => {
          b.classList.toggle("is-active", b.dataset.hydro === id);
        });
        try {
          const result = await window.__MM_SCENE__?.showHydrologyLayer?.(id);
          if (!result) throw new Error("Hydrology layer manager not ready");
          activeHydroId = id;
          if (!result.available) {
            status.hidden = false;
            status.innerHTML = `
              <div class="hydro-unavail">
                <strong>${escapeHtml(result.message || "DATA UNAVAILABLE")}</strong>
                ${result.reason ? `<p>${escapeHtml(result.reason)}</p>` : ""}
              </div>`;
            clearHydroLegend();
            return;
          }
          status.hidden = true;
          renderHydroLegend(result);
          if (result.stats) {
            console.info("[hydrology]", id, result.stats);
            const v = window.__MM_SCENE__?.validateHydrologyExtent?.();
            if (v) console.info("[hydrology] extent check", v);
          }
        } catch (err) {
          status.hidden = false;
          status.innerHTML = `<div class="hydro-unavail"><strong>Unable to load layer</strong><p>${escapeHtml(err.message || String(err))}</p></div>`;
          clearHydroLegend();
        }
      });
    });
  }

  async function openForecast() {
    const reqId = ++forecastRequestId;
    modal.querySelector("#analytics-body").innerHTML =
      `<p class="analytics-status">Loading forecast…</p>`;
    try {
      const raw = await forecastProfile(forecastLead);
      if (reqId !== forecastRequestId || activeType !== "forecast") return;
      forecastCache = raw;
      renderForecastBody(raw, selectedMeters, forecastLead);
    } catch (error) {
      if (reqId !== forecastRequestId || activeType !== "forecast") return;
      forecastCache = null;
      modal.querySelector("#analytics-body").innerHTML = `
        <div class="forecast-panel">
          <p class="analytics-unavailable">Forecast service unavailable</p>
          <p class="analytics-note">Unable to retrieve model forecast.</p>
          <button type="button" class="forecast-retry" id="forecast-retry">Retry</button>
        </div>`;
      modal.querySelector("#forecast-retry")?.addEventListener("click", () => openForecast());
    }
  }

  function renderForecastBody(raw, meters, lead) {
    const data = downsampleProfile(raw, 160, meters);
    const station = metersToStation(meters);
    const body = modal.querySelector("#analytics-body");
    body.innerHTML = `
      <div class="forecast-panel">
        <p class="model-badge">LIVE FORECAST · P10–P90 uncertainty</p>
        <p class="forecast-subtitle">Water Level Forecast · Water Surface Elevation / Stage</p>
        <div class="forecast-horizons" role="group" aria-label="Forecast horizon">
          <span class="forecast-horizons-label">Forecast horizon</span>
          ${FORECAST_HORIZONS.map(
            (h) =>
              `<button type="button" class="forecast-horizon-btn${h === lead ? " is-active" : ""}" data-lead="${h}">${h}h</button>`,
          ).join("")}
        </div>
        <div class="forecast-meta">
          <span>Current chainage <strong>${escapeHtml(station)}</strong></span>
          <span>Lead <strong>+${lead} h</strong></span>
        </div>
        ${forecastChartSvg(data, meters)}
        <div class="forecast-legend">
          <span class="forecast-leg forecast-leg--p90">P90</span>
          <span class="forecast-leg forecast-leg--med">Forecast Median</span>
          <span class="forecast-leg forecast-leg--p10">P10</span>
        </div>
      </div>`;

    body.querySelectorAll("[data-lead]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const next = Number(btn.dataset.lead);
        if (!Number.isFinite(next) || next === forecastLead) return;
        forecastLead = next;
        await openForecast();
      });
    });
  }

  /** Toolbar stays available in both 2D and 3D. */
  function syncViewMode() {
    el.hidden = false;
    el.setAttribute("aria-hidden", "false");
    el.classList.remove("is-map-2d-hidden");
  }

  document.addEventListener("view-mode-change", syncViewMode);
  syncViewMode();

  return {
    el,
    closeAll,
    syncViewMode,
    dispose() {
      document.removeEventListener("view-mode-change", syncViewMode);
    },
  };
}

/** Hydrograph, simulation state, and flood alerts from the live river APIs. */
async function loadLegacyAnalytics(type, meters, dataset) {
  const profile = dataset?.chainage || [];
  const cell = nearestIndex(profile, meters);
  const base = typeof import.meta !== "undefined" && import.meta.env?.VITE_ANALYTICS_API_BASE
    ? String(import.meta.env.VITE_ANALYTICS_API_BASE).replace(/\/$/, "")
    : "";
  if (base) {
    if (type === "hydrograph") return fetchJson(`${base}/api/hydrograph?cell=${cell}`);
    if (type === "simulations") return fetchJson(`${base}/api/state`);
    const [margins, alerts] = await Promise.all([
      fetchJson(`${base}/api/margins`),
      fetchJson(`${base}/api/alerts`),
    ]);
    return { margins, alerts };
  }

  const { fetchLiveHydrology, getCachedLiveHydrology } = await import("../../services/hydrology/liveHydrologyService.js");
  let live = getCachedLiveHydrology();
  if (!live?.available) {
    try { live = await fetchLiveHydrology(); } catch { live = null; }
  }
  const session = typeof window !== "undefined" ? window.__RIVER_SESSION__ : null;
  const trace = Array.isArray(live?.dischargeTrace) ? live.dischargeTrace : [];
  const observed = trace.filter((row) => row.kind !== "forecast").map((row) => row.Q_total);
  const forecast = trace.filter((row) => row.kind === "forecast").map((row) => row.Q_total);

  if (type === "hydrograph") {
    return {
      observed: observed.length ? observed : [live?.Q_total].filter(Number.isFinite),
      forecast: { median: forecast },
    };
  }
  if (type === "simulations") {
    return {
      q_now: live?.Q_total ?? null,
      wse: profile.map((p) => p.meters),
      source: live?.provenance?.discharge || "",
    };
  }
  const flood = session?.results?.["flood-water"];
  const scenes = Array.isArray(flood?.datewise) ? flood.datewise : [];
  const bodAlerts = session?.results?.["bod-cod"]?.alerts;
  return {
    margins: scenes.map((scene) => ({
      date: scene.date || scene.post_date,
      flood_area_ha: scene.flood_area_ha,
      water_area_ha: scene.water_area_ha,
    })),
    alerts: Array.isArray(bodAlerts) ? bodAlerts : scenes.filter((scene) => Number(scene.flood_area_ha) > 0),
  };
}

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(4500) });
  if (!response.ok) throw new Error(`Analytics endpoint unavailable (${response.status})`);
  return response.json();
}

function legacyMarkup(type, data, meters) {
  if (type === "hydrograph") {
    return `<p class="model-badge">LIVE HYDROGRAPH</p>${svgChart(data.observed || [], "#7fb8d8", "Modelled history")}${svgChart(data.forecast?.median || [], "#8f78d8", "Modelled forecast")}`;
  }
  if (type === "simulations") {
    return `<p class="model-badge">LIVE DATA · THIS RIVER</p><p><b>Discharge</b> ${data.q_now != null ? `${Number(data.q_now).toFixed(1)} m³/s` : "Waiting for the river discharge API"}</p><p><b>Chainage stations</b> ${data.wse?.length ?? 0}</p>${data.source ? `<p class="analytics-note">${escapeHtml(data.source)}</p>` : ""}`;
  }
  return `<p class="model-badge">LIVE FLOOD SCENARIO</p><p><b>Landmark margins</b> ${data.margins?.length ?? 0}</p><p><b>Active modelled alerts</b> ${data.alerts?.length ?? 0}</p><p><b>Selected chainage</b> ${Math.round(meters)} m</p>`;
}

function forecastChartSvg(data, selectedMeters) {
  const med = (data.median || []).map(Number);
  const p10 = (data.p10 || []).map(Number);
  const p90 = (data.p90 || []).map(Number);
  const ch = (data.chainage_m || []).map(Number);
  if (!med.length || med.length !== p10.length || med.length !== p90.length) {
    return `<p class="analytics-note">No forecast series available.</p>`;
  }

  const w = 520;
  const h = 200;
  const padL = 48;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const all = [...med, ...p10, ...p90].filter(Number.isFinite);
  const minY = Math.min(...all);
  const maxY = Math.max(...all);
  const spanY = maxY - minY || 1;
  const minX = ch[0] ?? 0;
  const maxX = ch[ch.length - 1] ?? 1;
  const spanX = maxX - minX || 1;

  const toX = (meters) => padL + ((meters - minX) / spanX) * plotW;
  const toY = (v) => padT + plotH - ((v - minY) / spanY) * plotH;

  const poly = (arr) =>
    arr
      .map((v, i) => `${toX(ch[i]).toFixed(1)},${toY(v).toFixed(1)}`)
      .join(" ");

  // Uncertainty envelope (p90 top → p10 bottom reversed)
  const band = [
    ...p90.map((v, i) => `${toX(ch[i]).toFixed(1)},${toY(v).toFixed(1)}`),
    ...[...p10]
      .map((v, i) => ({ v, i }))
      .reverse()
      .map(({ v, i }) => `${toX(ch[i]).toFixed(1)},${toY(v).toFixed(1)}`),
  ].join(" ");

  let selX = null;
  let selY = null;
  let selLabel = "";
  if (Number.isFinite(selectedMeters) && ch.length) {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < ch.length; i += 1) {
      const d = Math.abs(ch[i] - selectedMeters);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    selX = toX(ch[best]);
    selY = toY(med[best]);
    selLabel = metersToStation(ch[best]);
  }

  const yTicks = [minY, (minY + maxY) / 2, maxY];

  return `<div class="forecast-chart analytics-chart">
    <svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Water surface elevation forecast along chainage">
      <text x="12" y="${padT + plotH / 2}" class="forecast-axis-label" transform="rotate(-90 12 ${padT + plotH / 2})">WSE (m)</text>
      ${yTicks
        .map((v) => {
          const y = toY(v);
          return `<line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="rgba(120,200,220,0.1)" />
            <text x="${padL - 6}" y="${y + 3}" text-anchor="end" class="forecast-tick">${v.toFixed(2)}</text>`;
        })
        .join("")}
      <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="rgba(120,200,220,0.28)" />
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="rgba(120,200,220,0.28)" />
      <polygon points="${band}" fill="rgba(91,200,232,0.16)" stroke="none" />
      <polyline points="${poly(p90)}" fill="none" stroke="rgba(125,211,252,0.55)" stroke-width="1.2" stroke-dasharray="4 3" />
      <polyline points="${poly(p10)}" fill="none" stroke="rgba(125,211,252,0.55)" stroke-width="1.2" stroke-dasharray="4 3" />
      <polyline points="${poly(med)}" fill="none" stroke="#5bc8e8" stroke-width="2.4" stroke-linejoin="round" />
      ${
        selX != null
          ? `<line x1="${selX}" y1="${padT}" x2="${selX}" y2="${padT + plotH}" stroke="rgba(245,158,11,0.7)" stroke-width="1.5" stroke-dasharray="3 3" />
             <circle cx="${selX}" cy="${selY}" r="5" fill="#f59e0b" stroke="#eaf8fb" stroke-width="1.5" />
             <text x="${selX}" y="${padT + 12}" text-anchor="middle" class="forecast-sel-label">${escapeHtml(selLabel)}</text>`
          : ""
      }
      <text x="${padL}" y="${h - 6}" class="forecast-tick">${formatCh(minX)}</text>
      <text x="${padL + plotW}" y="${h - 6}" text-anchor="end" class="forecast-tick">${formatCh(maxX)}</text>
      <text x="${padL + plotW / 2}" y="${h - 6}" text-anchor="middle" class="forecast-axis-label">Chainage</text>
    </svg>
  </div>`;
}

function formatCh(meters) {
  if (!Number.isFinite(meters)) return "—";
  return metersToStation(meters);
}

function svgChart(values, color, label) {
  if (!values.length) return `<p class="analytics-note">No series available.</p>`;
  const nums = values.map(Number).filter(Number.isFinite);
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  const span = max - min || 1;
  const points = nums
    .map((value, i) => `${(i / Math.max(1, nums.length - 1)) * 320},${84 - ((value - min) / span) * 68}`)
    .join(" ");
  return `<div class="analytics-chart"><svg viewBox="0 0 320 92" role="img" aria-label="${label}"><polyline points="${points}" fill="none" stroke="${color}" stroke-width="2" /></svg><small>${label}</small></div>`;
}

function nearestIndex(points, meters) {
  let best = 0;
  let distance = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const d = Math.abs((points[i].meters ?? 0) - meters);
    if (d < distance) {
      distance = d;
      best = i;
    }
  }
  return best;
}

/**
 * Resolve live AQI query point from the selected chainage (true lat/lon).
 * Prefers interpolated KML lon/lat; falls back to local→WGS84.
 */
function resolveAqiPoint(dataset, meters) {
  const m = Number(meters);
  const points = Array.isArray(dataset?.chainage) ? dataset.chainage : [];
  const station = Number.isFinite(m) && points.length ? interpolateChainage(points, m) : null;

  let lat = Number(station?.lat);
  let lon = Number(station?.lon);

  if ((!Number.isFinite(lat) || !Number.isFinite(lon)) && station) {
    const x = Number(station.x);
    const z = Number(station.z);
    if (Number.isFinite(x) && Number.isFinite(z)) {
      try {
        const ll = localToLonLat(x, z);
        lat = Number(ll?.lat);
        lon = Number(ll?.lon);
      } catch {
        /* geo ref not ready */
      }
    }
  }

  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    const stationLabel =
      station?.label || (Number.isFinite(m) ? metersToStation(m) : null);
    return {
      lat,
      lon,
      meters: Number.isFinite(m) ? m : station?.meters ?? null,
      station: stationLabel,
      label: stationLabel ? `Chainage ${stationLabel}` : "Selected chainage",
    };
  }

  const origin = dataset?.origin || dataset?.geoOrigin || null;
  const oLat = Number(origin?.lat ?? origin?.latitude);
  const oLon = Number(origin?.lon ?? origin?.longitude);
  const river = activeRiverPoint();
  const name = dataset?.riverName || river?.name || "This river";
  if (Number.isFinite(oLat) && Number.isFinite(oLon)) {
    return { lat: oLat, lon: oLon, label: name, station: null, meters: null };
  }
  if (river) return { ...river, station: null, meters: null };
  return { ...AQI_FALLBACK_LL, label: name, station: null, meters: null };
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char]),
  );
}
