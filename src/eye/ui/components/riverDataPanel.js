import { ChevronRight, Ruler, Waves, X } from "lucide";
import { lucideHtml } from "../icons.js";
import { state } from "../../state.js";
import { interpolateChainage } from "../../geo/chainage.js";
import { metersToStation } from "../../scene/chainageMarkers.js";
import { nearestStationU, stationAt } from "../../scene/riverCamera.js";
import { bathymetryService } from "../../services/hydrology/bathymetryService.js";

/** Cross-platform bubble mark (emoji 🫧 is missing on many Windows fonts). */
const RIVER_BUBBLES_SVG = `<svg class="river-data-bubbles-svg" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8.2" cy="14.2" r="4.35"/><circle cx="15.6" cy="9.1" r="3.35"/><circle cx="17.2" cy="16.6" r="2.35"/></svg>`;

/**
 * Compact River Data HUD.
 * Bubble identity · Depth profile · real two-point Measure.
 * Fresh load = OPEN (no localStorage). Collapse → compact bubble FAB only.
 */
export function mountRiverDataPanel(root, dataset, popupRoot = null) {
  const el = document.createElement("aside");
  el.className = "hud river-data-panel";
  el.id = "river-data-panel";
  el.innerHTML = `
    <button type="button" class="river-data-fab glass-surface glass-btn" id="river-data-fab" hidden aria-label="Open River Data" title="River Data">
      <span class="river-data-emoji" aria-hidden="true">${RIVER_BUBBLES_SVG}</span>
    </button>
    <div class="river-data-shell" id="river-data-shell">
      <header class="river-data-head">
        <div class="river-data-head-main">
          <span class="river-data-emoji river-data-head-icon" aria-hidden="true">${RIVER_BUBBLES_SVG}</span>
          <div class="river-data-head-text">
            <span class="river-data-heading">River Data</span>
            <span class="river-data-station" id="river-data-station">—</span>
          </div>
        </div>
        <button type="button" class="river-data-close" id="river-data-collapse" aria-label="Close River Data" title="Close">
          ${lucideHtml(X, { size: 14, className: "river-data-close-icon" })}
        </button>
      </header>
      <div class="river-data-silt-loaders" id="river-data-silt-loaders" hidden aria-live="polite">
        <div class="river-data-silt-load" data-silt-ep="silt-classification" hidden>
          <span class="river-data-silt-spin" aria-hidden="true"></span>
          <span class="river-data-silt-load-text">SILT CLASSIFICATION LOADING</span>
        </div>
        <div class="river-data-silt-load" data-silt-ep="silt-volume" hidden>
          <span class="river-data-silt-spin" aria-hidden="true"></span>
          <span class="river-data-silt-load-text">SILT VOLUME LOADING</span>
        </div>
      </div>
      <div class="river-data-body" id="river-data-body">
        <div class="river-data-rows" role="group" aria-label="River measurements">
          <button type="button" class="river-data-row" id="depth-survey-btn" data-profile="depth" aria-expanded="false" title="Depth profile">
            <span class="river-data-row-icon" aria-hidden="true">${lucideHtml(Waves, { size: 16, strokeWidth: 1.85 })}</span>
            <span class="river-data-row-label">Depth</span>
            <span class="river-data-row-value" id="river-data-depth">—</span>
            <span class="river-data-row-action" aria-hidden="true">${lucideHtml(ChevronRight, { size: 14 })}</span>
          </button>
          <button type="button" class="river-data-row" id="distance-measure-btn" data-measure="distance" aria-expanded="false" title="Measure distance">
            <span class="river-data-row-icon" aria-hidden="true">${lucideHtml(Ruler, { size: 16, strokeWidth: 1.85 })}</span>
            <span class="river-data-row-label">Measure</span>
            <span class="river-data-row-value river-data-row-value--empty" aria-hidden="true"></span>
            <span class="river-data-row-action" aria-hidden="true">${lucideHtml(ChevronRight, { size: 14 })}</span>
          </button>
        </div>
      </div>
    </div>
    <div class="river-measure-panel" id="river-measure-panel" hidden aria-hidden="true">
      <header class="river-measure-head">
        <div class="river-measure-head-main">
          <span class="river-data-emoji" aria-hidden="true">${lucideHtml(Ruler, { size: 18, strokeWidth: 1.85 })}</span>
          <strong>Measure Distance</strong>
        </div>
        <button type="button" class="river-data-close" id="river-measure-exit" aria-label="Exit measure">
          ${lucideHtml(X, { size: 14, className: "river-data-close-icon" })}
        </button>
      </header>
      <div class="river-measure-body" id="river-measure-body">
        <p class="river-measure-hint" id="river-measure-hint">Click first point</p>
      </div>
    </div>
  `;
  root.appendChild(el);

  // Floating profile popup — outside River Data shell so it is not stacked in the same box
  const popup = document.createElement("div");
  popup.className = "river-profile-popup map-chrome";
  popup.id = "river-profile-popup";
  popup.hidden = true;
  popup.setAttribute("aria-hidden", "true");
  popup.innerHTML = `
    <div class="river-profile-popup-inner" role="dialog" aria-modal="false" aria-labelledby="river-profile-title">
      <header class="river-profile-header">
        <div class="river-profile-heading">
          <span class="river-profile-emoji" id="river-profile-emoji" aria-hidden="true">🌊</span>
          <div>
            <h2 class="river-profile-title" id="river-profile-title">Depth profile</h2>
            <p class="river-profile-station" id="river-profile-station">—</p>
          </div>
        </div>
        <button type="button" class="river-profile-close" id="river-profile-close" aria-label="Close profile">
          ${lucideHtml(X, { size: 16 })}
        </button>
      </header>
      <div class="river-profile-hero">
        <span class="river-profile-hero-lab" id="river-profile-hero-lab">Depth</span>
        <strong class="river-profile-hero-val" id="river-profile-value">—</strong>
      </div>
      <div class="river-profile-chart" id="river-profile-chart"></div>
      <div class="river-profile-axes">
        <span>Chainage</span>
        <span id="river-profile-y-label">Depth (m)</span>
      </div>
    </div>
  `;
  (popupRoot || document.getElementById("ui-root") || document.body).appendChild(popup);

  const fabEl = el.querySelector("#river-data-fab");
  const shellEl = el.querySelector("#river-data-shell");
  const collapseBtn = el.querySelector("#river-data-collapse");
  const siltLoadersEl = el.querySelector("#river-data-silt-loaders");
  const depthBtn = el.querySelector("#depth-survey-btn");
  const measureBtn = el.querySelector("#distance-measure-btn");
  const measurePanel = el.querySelector("#river-measure-panel");
  const measureBody = el.querySelector("#river-measure-body");
  const measureExit = el.querySelector("#river-measure-exit");

  /** Only show River Data silt loaders after user clicks that silt button (not on background preload). */
  const siltLoaderDemand = new Set();

  function syncSiltLoaders() {
    if (!siltLoadersEl) return;
    const session = typeof window !== "undefined" ? window.__RIVER_SESSION__ : null;
    const rows = [
      { ep: "silt-classification", label: "SILT CLASSIFICATION LOADING" },
      { ep: "silt-volume", label: "SILT VOLUME LOADING" },
    ];
    let any = false;
    for (const row of rows) {
      const node = siltLoadersEl.querySelector(`[data-silt-ep="${row.ep}"]`);
      if (!node) continue;
      const demanded = siltLoaderDemand.has(row.ep);
      const pending = !!session?.pending?.[row.ep];
      const ready = !!session?.results?.[row.ep];
      const failed = !!session?.errors?.[row.ep];
      // Clicked + still fetching + not cached → show loader. Never on silent startup preload.
      const show = demanded && pending && !ready && !failed;
      node.hidden = !show;
      if (show) {
        any = true;
        const text = node.querySelector(".river-data-silt-load-text");
        if (text) text.textContent = row.label;
      }
      if (demanded && (ready || failed || !pending)) siltLoaderDemand.delete(row.ep);
    }
    siltLoadersEl.hidden = !any;
  }

  function onSiltLoaderDemand(e) {
    const ep = String(e.detail?.ep || "");
    if (ep !== "silt-classification" && ep !== "silt-volume") return;
    if (e.detail?.on) siltLoaderDemand.add(ep);
    else siltLoaderDemand.delete(ep);
    syncSiltLoaders();
  }

  const onSiltEndpoint = () => syncSiltLoaders();
  window.addEventListener("planeteye-endpoint", onSiltEndpoint);
  window.addEventListener("silt-loader-demand", onSiltLoaderDemand);
  syncSiltLoaders();
  const siltPoll = window.setInterval(syncSiltLoaders, 400);
  const titleEl = popup.querySelector("#river-profile-title");
  const stationEl = popup.querySelector("#river-profile-station");
  const valueEl = popup.querySelector("#river-profile-value");
  const chartEl = popup.querySelector("#river-profile-chart");
  const yLabelEl = popup.querySelector("#river-profile-y-label");
  const heroLabEl = popup.querySelector("#river-profile-hero-lab");
  const emojiEl = popup.querySelector("#river-profile-emoji");
  const closeBtn = popup.querySelector("#river-profile-close");

  let current = null;
  /** @type {null | "depth" | "width"} */
  let openKind = null;
  let closingTimer = 0;
  let profileRaf = 0;
  /** Always start minimized — never auto-expand beside geology / joining streams. */
  let collapsed = true;
  let measureOpen = false;
  /** @type {null | { setToast?: Function, hide?: Function, showFromMeasure?: Function }} */
  let profileAnalysis = null;

  function bindProfileAnalysis(api) {
    profileAnalysis = api || null;
  }

  function setCollapsed(on) {
    collapsed = !!on;
    el.classList.toggle("is-collapsed", collapsed);
    // User-open wins over geology CSS that otherwise forces shell hidden.
    el.classList.toggle("is-user-open", !collapsed);
    if (fabEl) fabEl.hidden = !collapsed;
    if (shellEl) {
      shellEl.hidden = collapsed;
      shellEl.setAttribute("aria-hidden", collapsed ? "true" : "false");
    }
    if (collapsed) {
      closePopup({ immediate: true });
      // Do NOT exit measure here — Measure minimizes the panel on purpose and
      // keeps picking on the map (exit only via Measure toggle / Exit Measure).
    }
  }

  collapseBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    setCollapsed(true);
  });
  fabEl.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    // Click River Data → always open and stay on until user closes.
    setCollapsed(false);
  });

  // Always minimized on mount; open only when user clicks the FAB.
  setCollapsed(true);

  function syncMeasureRowActive() {
    depthBtn.classList.toggle("is-active", !!state.riverMeasureDepthOn);
    depthBtn.setAttribute("aria-expanded", state.riverMeasureDepthOn ? "true" : "false");
    measureBtn.classList.toggle("is-active", !!measureOpen || !!state.distanceMeasureActive);
    measureBtn.setAttribute("aria-expanded", measureOpen ? "true" : "false");
  }

  function buildSeries(kind) {
    const profiles = dataset?.nadiTwinProfiles;
    if (kind === "depth") {
      const raw = profiles?.depth;
      if (raw?.length) return sampleProfile(raw, "depth_m", 120);
      return buildBathymetryDepthSeries(dataset);
    }
    const raw = profiles?.chainage;
    if (raw?.length) return sampleProfile(raw, "width_m", 120);
    return buildCorridorWidthSeries(dataset);
  }

  function renderPopupContent(kind) {
    if (!current) return;
    try {
      const isDepth = kind === "depth";
      titleEl.textContent = isDepth ? "Depth profile" : "Width profile";
      yLabelEl.textContent = isDepth ? "Depth (m)" : "Width (m)";
      heroLabEl.textContent = isDepth ? "Depth at station" : "Width at station";
      emojiEl.textContent = isDepth ? "🌊" : "↔️";
      stationEl.textContent = current.label ? `Station ${current.label}` : "Selected station";
      valueEl.textContent = isDepth ? current.depthText : current.widthText;
      const series = buildSeries(kind);
      const selectedMeters = Number(current.meters) || 0;
      const selectedValue = isDepth ? current.depth : current.width;
      chartEl.innerHTML = profileSvg(series, selectedMeters, selectedValue, isDepth ? "#5bc8e8" : "#7dd3a8");
    } catch (err) {
      console.warn("[river-data] profile render failed", err);
      chartEl.innerHTML = `<p class="river-profile-empty">Profile unavailable.</p>`;
    }
  }

  function openPopup(kind) {
    if (!current) return;
    if (measureOpen) exitMeasure();
    window.clearTimeout(closingTimer);
    openKind = kind;
    renderPopupContent(kind);
    popup.hidden = false;
    popup.setAttribute("aria-hidden", "false");
    void popup.offsetWidth;
    popup.classList.add("is-open");
  }

  function closePopup({ immediate = false } = {}) {
    if (!openKind && popup.hidden) return;
    openKind = null;
    syncMeasureRowActive();
    popup.classList.remove("is-open");
    popup.setAttribute("aria-hidden", "true");
    if (immediate) {
      popup.hidden = true;
      return;
    }
    window.clearTimeout(closingTimer);
    closingTimer = window.setTimeout(() => {
      if (!popup.classList.contains("is-open")) popup.hidden = true;
    }, 260);
  }

  function toggleRiverMeasure(kind) {
    if (!current) return;
    window.__MM_SCENE__?.toggleRiverMeasureKind?.(kind);
    syncMeasureRowActive();
  }

  depthBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const willTurnOff = depthBtn.classList.contains("is-active");
    if (willTurnOff) {
      closePopup();
      toggleRiverMeasure("depth");
    } else {
      openPopup("depth");
      toggleRiverMeasure("depth");
    }
  });
  closeBtn.addEventListener("click", () => closePopup());

  /* ─── Two-point distance measure → Profile Analysis ─── */
  function enterMeasure() {
    closePopup({ immediate: true });
    measureOpen = true;
    // Measure runs from the map — minimize River Data without cancelling measure.
    setCollapsed(true);
    measurePanel.hidden = true;
    measurePanel.classList.remove("is-open");
    window.__MM_SCENE__?.setDistanceMeasureActive?.(true);
    profileAnalysis?.setToast?.("📏 Measure Mode · Select first point");
    profileAnalysis?.hide?.();
    syncMeasureRowActive();
    el.classList.add("is-measuring");
  }

  function exitMeasure() {
    measureOpen = false;
    measurePanel.classList.remove("is-open");
    measurePanel.setAttribute("aria-hidden", "true");
    measurePanel.hidden = true;
    window.__MM_SCENE__?.setDistanceMeasureActive?.(false);
    profileAnalysis?.hide?.();
    profileAnalysis?.setToast?.("");
    if (!collapsed) shellEl.hidden = false;
    syncMeasureRowActive();
    el.classList.remove("is-measuring");
  }

  measureBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (measureOpen || state.distanceMeasureActive) exitMeasure();
    else enterMeasure();
  });
  measureExit.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    exitMeasure();
  });

  function onDistanceChange(e) {
    // Trust scene active flag too — measureOpen used to be cleared by collapse.
    if (!measureOpen && !state.distanceMeasureActive) return;
    if (state.distanceMeasureActive) measureOpen = true;
    const snap = e.detail || {};
    if (snap.phase === "a") {
      profileAnalysis?.setToast?.("📏 Measure Mode · Select first point");
      profileAnalysis?.hide?.();
    } else if (snap.phase === "b") {
      profileAnalysis?.setToast?.("📏 Measure Mode · Select second point");
      profileAnalysis?.hide?.();
    } else if (snap.phase === "done") {
      const text = snap.distanceText || "—";
      profileAnalysis?.setToast?.(`📏 Distance ${text} · click for a new pair`);
      void profileAnalysis?.showFromMeasure?.(snap);
    }
    syncMeasureRowActive();
  }
  document.addEventListener("distance-measure-change", onDistanceChange);

  function onProfileExit() {
    if (measureOpen) exitMeasure();
  }
  function onProfileCleared() {
    // Measure mode stays active for another pair
    if (measureOpen) {
      profileAnalysis?.setToast?.("📏 Measure Mode · Select first point");
    }
  }
  document.addEventListener("profile-analysis-exit", onProfileExit);
  document.addEventListener("profile-analysis-cleared", onProfileCleared);

  document.addEventListener("river-measure-ui-sync", syncMeasureRowActive);
  document.addEventListener("river-measure-clear", () => {
    syncMeasureRowActive();
    closePopup({ immediate: true });
  });

  function update(meters) {
    const p = typeof meters === "object" ? meters : interpolateChainage(dataset.chainage, meters);
    if (!p) return null;
    const stations = dataset.corridor?.stations || [];
    const profiles = dataset.nadiTwinProfiles;
    const profilePoint = profiles ? nearestByMeters(profiles.chainage, p.meters) : null;
    const depthPoint = profiles ? nearestByMeters(profiles.depth, p.meters) : null;
    const u = p.x != null && p.z != null ? nearestStationU(stations, p.x, p.z) : 0;
    const station = stations.length ? stationAt(stations, u) : null;
    const cols = (dataset.bathymetry?.across || 40) + 1;
    const row = Math.min(stations.length - 1, Math.max(0, Math.round(u * Math.max(0, stations.length - 1))));
    const centerIndex = row * cols + Math.floor((cols - 1) / 2);
    const bathy = bathymetryService.ready && Number.isFinite(p.meters)
      ? bathymetryService.getBathymetryAt({ chainageMeters: p.meters, lateralOffsetMeters: 0 })
      : null;
    const depth = (bathy?.depthM != null && Number.isFinite(Number(bathy.depthM)))
      ? Number(bathy.depthM)
      : (Number.isFinite(p.depth)
        ? p.depth
        : (Number.isFinite(p.depth_m)
          ? p.depth_m
          : (Number.isFinite(station?.depth)
            ? station.depth
            : (Number.isFinite(depthPoint?.depth_m) ? depthPoint.depth_m : dataset.bathymetry?.depths?.[centerIndex]))));
    const width = Number.isFinite(p.width_m)
      ? p.width_m
      : (Number.isFinite(profilePoint?.width_m)
        ? profilePoint.width_m
        : (Number.isFinite(station?.width)
          ? station.width
          : (Number.isFinite(station?.half)
            ? station.half * 2
            : null)));

    const label = p.label || profilePoint?.chainage_m || metersToStation(p.meters);
    const depthText = Number.isFinite(depth) ? `${depth.toFixed(2)} m` : "Depth unavailable";
    const widthText = Number.isFinite(width) ? `${width.toFixed(1)} m` : "—";
    const qualityText = Number.isFinite(depth)
      ? (bathy?.provenance || (dataset.isMulaMutha ? "SURVEY DATA" : "MODELED (S2 BAND-RATIO)"))
      : "UNAVAILABLE";
    const nearestSurveyText = Number.isFinite(depth)
      ? (dataset.isMulaMutha
        ? (Number.isFinite(depthPoint?.nearest_survey_m) ? `${depthPoint.nearest_survey_m.toFixed(1)} m` : "—")
        : "Relative estimate (1.5–7.7 m)")
      : "—";

    el.querySelector("#river-data-station").textContent = label || "—";
    el.querySelector("#river-data-depth").textContent = depthText;

    current = {
      ...p,
      label,
      widthText,
      depthText,
      qualityText,
      nearestSurveyText,
      depth,
      width,
      u,
    };

    if (openKind && popup.classList.contains("is-open")) {
      stationEl.textContent = `${label || "—"} selected`;
      valueEl.textContent = openKind === "depth" ? depthText : widthText;
      if (profileRaf) cancelAnimationFrame(profileRaf);
      const kind = openKind;
      profileRaf = requestAnimationFrame(() => {
        profileRaf = 0;
        if (openKind === kind) renderPopupContent(kind);
      });
    }
    return current;
  }

  bathymetryService.init().finally(() => {
    if (current?.meters != null) {
      update(current.meters);
    }
  });

  return {
    el,
    update,
    bindProfileAnalysis,
    setCollapsed,
    closeProfile: () => closePopup({ immediate: true }),
    dispose() {
      document.removeEventListener("distance-measure-change", onDistanceChange);
      document.removeEventListener("profile-analysis-exit", onProfileExit);
      document.removeEventListener("profile-analysis-cleared", onProfileCleared);
      document.removeEventListener("map-focus-change", syncFocusCollapse);
      document.removeEventListener("land-use-focus-change", syncFocusCollapse);
      document.removeEventListener("geology-module-change", syncFocusCollapse);
      window.removeEventListener("planeteye-endpoint", onSiltEndpoint);
      window.removeEventListener("silt-loader-demand", onSiltLoaderDemand);
      window.clearInterval(siltPoll);
      if (measureOpen) exitMeasure();
      window.clearTimeout(closingTimer);
      if (profileRaf) cancelAnimationFrame(profileRaf);
      popup.remove();
    },
  };
}

function formatCoord(pt) {
  if (!pt || !Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) return "";
  return `${pt.lat.toFixed(6)}, ${pt.lon.toFixed(6)}`;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function nearestByMeters(points, meters) {
  if (!points?.length) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].chainage_m <= meters) lo = mid;
    else hi = mid;
  }
  return Math.abs(points[lo].chainage_m - meters) <= Math.abs(points[hi].chainage_m - meters)
    ? points[lo]
    : points[hi];
}

function sampleProfile(points, valueKey, maxPoints) {
  if (!points?.length) return [];
  const step = Math.max(1, Math.ceil(points.length / maxPoints));
  const out = [];
  for (let i = 0; i < points.length; i += step) {
    const meters = Number(points[i].chainage_m);
    const value = Number(points[i][valueKey]);
    if (Number.isFinite(meters) && Number.isFinite(value)) out.push({ meters, value });
  }
  const last = points[points.length - 1];
  const lastMeters = Number(last?.chainage_m);
  const lastValue = Number(last?.[valueKey]);
  if (
    Number.isFinite(lastMeters) &&
    Number.isFinite(lastValue) &&
    (!out.length || out[out.length - 1].meters !== lastMeters)
  ) {
    out.push({ meters: lastMeters, value: lastValue });
  }
  return out;
}

function buildBathymetryDepthSeries(dataset) {
  const stations = dataset?.corridor?.stations || [];
  if (!stations.length) return [];
  const out = [];
  const step = Math.max(1, Math.ceil(stations.length / 100));
  for (let i = 0; i < stations.length; i += step) {
    const s = stations[i];
    const value = Number.isFinite(s.depth)
      ? s.depth
      : dataset?.bathymetry?.depths?.[i];
    if (!Number.isFinite(value)) continue;
    const meters = Number(s.along ?? s.meters ?? s.chainage_m) || i;
    out.push({ meters, value });
  }
  return out;
}

function buildCorridorWidthSeries(dataset) {
  const stations = dataset?.corridor?.stations || [];
  if (!stations.length) return [];
  const out = [];
  const step = Math.max(1, Math.ceil(stations.length / 100));
  for (let i = 0; i < stations.length; i += step) {
    const s = stations[i];
    const value = Number.isFinite(s.width) ? s.width : Number.isFinite(s.half) ? s.half * 2 : null;
    if (!Number.isFinite(value)) continue;
    out.push({ meters: Number(s.along) || i, value });
  }
  return out;
}

function profileSvg(series, selectedMeters, selectedValue, color) {
  if (!series.length) {
    return `<p class="river-profile-empty">No profile data available.</p>`;
  }
  const w = 320;
  const h = 118;
  const padL = 34;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const xs = series.map((p) => p.meters);
  const ys = series.map((p) => p.value);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;

  const toX = (m) => padL + ((m - minX) / spanX) * plotW;
  const toY = (v) => padT + plotH - ((v - minY) / spanY) * plotH;

  const poly = series.map((p) => `${toX(p.meters).toFixed(1)},${toY(p.value).toFixed(1)}`).join(" ");
  const selX = toX(selectedMeters);
  const selY = Number.isFinite(selectedValue) ? toY(selectedValue) : toY((minY + maxY) / 2);
  const yTicks = [minY, (minY + maxY) / 2, maxY];

  return `<svg class="river-profile-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Profile chart">
    <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="rgba(120,200,220,0.25)" stroke-width="1"/>
    <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="rgba(120,200,220,0.25)" stroke-width="1"/>
    ${yTicks
      .map((v) => {
        const y = toY(v);
        return `<text x="${padL - 4}" y="${y + 3}" text-anchor="end" class="river-profile-tick">${v.toFixed(1)}</text>
      <line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="rgba(120,200,220,0.08)" stroke-width="1"/>`;
      })
      .join("")}
    <polyline points="${poly}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <line x1="${selX}" y1="${padT}" x2="${selX}" y2="${padT + plotH}" stroke="rgba(125,211,252,0.55)" stroke-width="1.5" stroke-dasharray="3 3"/>
    <circle cx="${selX}" cy="${selY}" r="4.5" fill="${color}" stroke="#eaf8fb" stroke-width="1.5"/>
    <text x="${padL}" y="${h - 4}" class="river-profile-tick">${formatChainageAxis(minX)}</text>
    <text x="${padL + plotW}" y="${h - 4}" text-anchor="end" class="river-profile-tick">${formatChainageAxis(maxX)}</text>
  </svg>`;
}

function formatChainageAxis(meters) {
  if (!Number.isFinite(meters)) return "—";
  return metersToStation(meters);
}
