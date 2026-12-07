import { X, MousePointerSquareDashed, Trash2, MousePointer2, Play, Pause, ChevronLeft, ChevronRight, Minimize2, Maximize2 } from "lucide";
import { lucideHtml } from "../icons.js";
import { buildSiltMonthlySeries, SILT_PERIOD_CATALOG } from "../../scene/siltAreaAnalysis.js";
import { decodeSiltClassAlpha } from "../../scene/siltModelGeometry.js";
import { SILT_CLASS_PERIODS } from "../../data/siltPeriods.generated.js";
import { selectSiltCalendarPeriod, stepSiltCalendarPeriod } from "../../data/siltPeriodCatalog.js";

const COLORS = ["#00ff00", "#ffff00", "#ffa500", "#ff0000"];
const LABELS = ["Low", "Moderate", "High", "Very High"];
const escape = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const fmt = (value, digits = 1) => Number.isFinite(value) ? value.toLocaleString("en-IN", { maximumFractionDigits: digits }) : "—";

export function mountSiltAnalysisOverlay(root, dataset) {
  const panel = document.createElement("div");
  panel.className = "silt-pro-overlay";
  panel.id = "silt-pro-overlay";
  panel.hidden = true;
  panel.innerHTML = `
    <header class="silt-pro-top-bar">
      <div class="top-bar-left">
        <div class="silt-pro-title"><span class="silt-mark"></span><div><h2>SILT AREA ANALYSIS</h2><div class="subtitle">MITHI RIVER DIGITAL TWIN</div></div></div>
        <div class="top-area-pill"><span class="lbl">SELECTED AREA · 4 POINTS</span><span class="val" id="silt-area-name">Area 1 · P1 → P2 → P3 → P4</span></div>
      </div>
      <div class="silt-pro-toolbar">
        <button class="silt-pro-btn" data-action="minimize" aria-label="Collapse dashboard">${lucideHtml(Minimize2,{size:14})}<span>Collapse</span></button>
        <button class="silt-pro-btn" data-action="edit">${lucideHtml(MousePointerSquareDashed,{size:14})}<span>Edit Points</span></button>
        <button class="silt-pro-btn" data-action="clear">${lucideHtml(Trash2,{size:14})}<span>Clear</span></button>
        <button class="silt-pro-btn silt-pro-btn--toggle active" data-action="surface">Surface</button>
        <button class="silt-pro-btn silt-pro-btn--toggle" data-action="cutaway">Cutaway</button>
        <button class="silt-pro-btn silt-pro-btn--danger" data-action="close">${lucideHtml(X,{size:14})}<span>Close</span></button>
      </div>
    </header>
    <div class="silt-pro-hint-banner" id="silt-hint"><div class="hint-content">${lucideHtml(MousePointer2,{size:16})}<span id="silt-hint-text">Select 4 points around the area to analyze</span></div></div>
    <section class="silt-pro-dashboard" id="silt-dashboard" aria-label="Silt analysis dashboard" hidden>
      <div class="silt-dashboard-head">
        <div class="silt-period-controls">
          <div class="silt-date-heading"><strong id="silt-selected-date">—</strong><span id="silt-raster-status" aria-live="polite">Waiting for area</span></div>
          <div class="silt-year-buttons" id="silt-years" aria-label="Available years"></div>
          <div class="silt-month-buttons" id="silt-months" aria-label="Months in selected year"></div>
          <div class="silt-playback">
            <button type="button" data-action="previous" aria-label="Previous month">${lucideHtml(ChevronLeft,{size:16})}</button>
            <button type="button" data-action="play" aria-label="Play monthly periods">${lucideHtml(Play,{size:15})}<span>Play</span></button>
            <button type="button" data-action="next" aria-label="Next month">${lucideHtml(ChevronRight,{size:16})}</button>
            <span id="silt-playback-state">Paused</span>
          </div>
        </div>
        <div class="silt-kpis" id="silt-kpis"></div>
      </div>
      <div class="silt-analysis-grid">
        <article class="silt-card silt-spatial-card">
          <div class="silt-card-title"><div><h3>Spatial Silt Classification</h3><p id="silt-spatial-meta">Selected polygon · selected period</p></div><span class="silt-card-tag" id="silt-class-tag">WAITING</span></div>
          <div class="silt-spatial-map"><canvas id="silt-spatial-canvas" aria-label="Selected area's Mithi silt classification"></canvas><div class="silt-empty" id="silt-spatial-empty">Draw a four-point area to view classified cells.</div></div>
          <div class="silt-class-legend" id="silt-current-classes"></div>
        </article>
        <article class="silt-card">
          <div class="silt-card-title"><div><h3>Monthly Silt Volume</h3><p>Mean source index · derived from Mithi Volume Surface colors</p></div><span class="silt-card-tag">INDEX</span></div>
          <div class="silt-month-chart" id="silt-volume-chart" aria-label="Monthly Mithi silt volume source index"></div>
          <div class="silt-chart-foot" id="silt-volume-foot">Physical volume units are not documented in the Mithi source.</div>
        </article>
        <article class="silt-card">
          <div class="silt-card-title"><div><h3>Monthly Silt Classification</h3><p>Class mix inside Area 1 · raster coverage by month</p></div><span class="silt-card-tag">SOURCE RASTERS</span></div>
          <div class="silt-month-chart silt-class-chart" id="silt-class-chart" aria-label="Monthly Mithi silt classification by class"></div>
          <div class="silt-class-legend" id="silt-month-legend"></div>
        </article>
      </div>
    </section>
    <div class="silt-pro-minimized-bar" id="silt-minimized" hidden><div> SILT ANALYSIS <span>·</span> <b>Area 1</b> <span>·</span> <b id="silt-min-date">—</b> <span>·</span> <b id="silt-min-status">4 POINTS</b></div><button class="silt-pro-btn" data-action="restore">${lucideHtml(Maximize2,{size:14})}<span>Restore Dashboard</span></button></div>
  `;
  root.appendChild(panel);

  let active = false;
  let collapsed = false;
  let snapshot = null;
  let selectedPeriod = SILT_CLASS_PERIODS[SILT_CLASS_PERIODS.length - 1]?.id || SILT_PERIOD_CATALOG.periods.at(-1)?.id;
  let seriesCacheKey = "";
  let series = null;
  let seriesPromise = null;
  let playbackTimer = null;
  const scene = () => window.__MM_SCENE__;
  const years = SILT_PERIOD_CATALOG.years;

  function currentPeriod() { return SILT_PERIOD_CATALOG.periods.find((period) => period.id === selectedPeriod) || null; }
  function renderPeriodButtons() {
    const year = currentPeriod()?.year ?? years.at(-1);
    panel.querySelector("#silt-years").innerHTML = years.map((value) => `<button type="button" class="silt-year-btn${value === year ? " is-selected" : ""}" data-year="${value}" aria-pressed="${value === year}">${value}</button>`).join("");
    panel.querySelector("#silt-months").innerHTML = Array.from({ length: 12 }, (_, i) => {
      const id = `${year}-${String(i + 1).padStart(2, "0")}`;
      const period = SILT_PERIOD_CATALOG.periods.find((item) => item.id === id);
      const selected = id === selectedPeriod;
      const hasAny = !!(period?.classPeriod || period?.volumePeriod);
      const hasClass = !!period?.classPeriod;
      const status = hasClass ? "Raster available" : period?.volumePeriod ? "Volume index only" : "No source raster";
      return `<button type="button" class="silt-month-btn${selected ? " is-selected" : ""}${hasAny ? "" : " is-empty"}" data-period="${id}" aria-pressed="${selected}" title="${status}">${period?.label || new Intl.DateTimeFormat("en",{month:"short"}).format(new Date(year,i,1))}<i aria-hidden="true"></i></button>`;
    }).join("");
  }

  function renderKpis(result) {
    const period = currentPeriod();
    const values = [
      ["Selected period", period ? `${period.label} ${period.year}` : "—", "Mithi source date"],
      ["Selected area", Number.isFinite(result?.selectedAreaM2) ? `${fmt(result.selectedAreaM2,0)} m²` : "—", "Four-point polygon"],
      ["Class coverage", Number.isFinite(result?.silt?.coveragePct) ? `${fmt(result.silt.coveragePct)}%` : "—", result?.validCells > 0 ? `${fmt(result.validCells,0)} classified cells` : "No classified cells"],
      ["Volume surface", result?.volumeIndex?.status === "DERIVED" ? `Index ${fmt(result.volumeIndex.mean)}` : series?.find((row) => row.id === selectedPeriod)?.volumeAvailable ? `Index ${fmt(series.find((row) => row.id === selectedPeriod).volumeIndex)}` : "—", "Source units undocumented"],
    ];
    panel.querySelector("#silt-kpis").innerHTML = values.map(([label,value,note]) => `<div class="silt-kpi"><span>${label}</span><strong>${escape(value)}</strong><small>${escape(note)}</small></div>`).join("");
  }

  function renderSpatial(result) {
    const canvas = panel.querySelector("#silt-spatial-canvas");
    const empty = panel.querySelector("#silt-spatial-empty");
    const tag = panel.querySelector("#silt-class-tag");
    const classes = panel.querySelector("#silt-current-classes");
    const ctx = canvas.getContext("2d");
    const clip = result?.clip;
    if (!clip || !result?.validCells) {
      canvas.hidden = true;
      ctx.clearRect(0,0,canvas.width,canvas.height);
      empty.hidden = false;
      empty.textContent = result?.available === false ? `No classification raster for ${currentPeriod()?.label || "selected period"} ${currentPeriod()?.year || ""}.` : result?.validCells === 0 ? "No classified cells in this area for the selected period." : "Draw a four-point area to view classified cells.";
      tag.textContent = result?.available === false ? "UNAVAILABLE" : "NO DATA";
      classes.innerHTML = "";
      return;
    }
    canvas.width = clip.width;
    canvas.height = clip.height;
    const image = ctx.createImageData(clip.width, clip.height);
    const counts = [0,0,0,0];
    for (let i = 0; i < clip.width * clip.height; i++) {
      const alpha = clip.data[i * 4 + 3];
      const classIndex = decodeSiltClassAlpha(alpha);
      if (classIndex < 0) continue;
      const c = classIndex;
      counts[c]++;
      const rgb = [parseInt(COLORS[c].slice(1,3),16),parseInt(COLORS[c].slice(3,5),16),parseInt(COLORS[c].slice(5,7),16)];
      image.data.set([...rgb,255], i * 4);
    }
    ctx.putImageData(image,0,0);
    canvas.hidden = false;
    empty.hidden = true;
    tag.textContent = `${fmt(result.validCells,0)} CELLS`;
    classes.innerHTML = LABELS.map((label,i) => `<span><i style="background:${COLORS[i]}"></i>${label}<b>${result.validCells ? fmt(counts[i] / result.validCells * 100,0) : "—"}%</b></span>`).join("");
  }

  function renderCharts() {
    const year = currentPeriod()?.year;
    const months = SILT_PERIOD_CATALOG.periods.filter((period) => period.year === year);
    const records = months.map((period) => series?.find((row) => row.id === period.id) || null);
    const values = records.map((row) => row?.volumeAvailable ? row.volumeIndex : null).filter(Number.isFinite);
    const max = Math.max(1, ...values);
    panel.querySelector("#silt-volume-chart").innerHTML = records.map((row,i) => {
      const period = months[i];
      const value = row?.volumeAvailable ? row.volumeIndex : null;
      const selected = period.id === selectedPeriod;
      const height = Number.isFinite(value) ? Math.max(4, value / max * 100) : 0;
      const title = Number.isFinite(value) ? `${period.label} ${year}: mean source index ${fmt(value)} across ${fmt(row.volumeCells,0)} raster cells; derived from the Mithi Volume Surface raster.` : `${period.label} ${year}: volume raster unavailable for this area.`;
      return `<button type="button" class="silt-bar-slot${selected ? " is-selected" : ""}${Number.isFinite(value) ? "" : " is-empty"}" data-period="${period.id}" title="${escape(title)}"><span class="silt-bar-value">${Number.isFinite(value) ? fmt(value,0) : "—"}</span><span class="silt-bar-track"><i style="height:${height}%;"></i></span><span class="silt-bar-label">${period.label}</span></button>`;
    }).join("");
    panel.querySelector("#silt-volume-foot").textContent = values.length ? "Derived index from Mithi Volume Surface raster colors; source metadata does not define m³ or thickness." : "No volume surface observations intersect this area for the selected year.";
    panel.querySelector("#silt-class-chart").innerHTML = records.map((row,i) => {
      const period = months[i];
      const available = !!row?.classAvailable;
      const segments = available ? row.classes.map((item,j) => item.cells > 0 ? `<i style="height:${Math.max(1,item.pct)}%;background:${COLORS[j]}" title="${LABELS[j]} ${fmt(item.pct,0)}%"></i>` : "").join("") : "";
      const mix = available ? row.classes.filter((item) => item.cells > 0).map((item) => `${item.label} ${fmt(item.pct,0)}%`).join(", ") : "classification unavailable";
      return `<button type="button" class="silt-class-slot${period.id === selectedPeriod ? " is-selected" : ""}${available ? "" : " is-empty"}" data-period="${period.id}" title="${escape(`${period.label} ${year}: ${mix}. Source: Mithi classification raster.`)}"><span class="silt-class-stack">${segments || (!available ? "<i class=\"silt-no-raster\"></i>" : "")}</span><span class="silt-bar-label">${period.label}</span></button>`;
    }).join("");
  }

  async function ensureSeries(result) {
    if (!result?.points || result.points.length !== 4) return;
    const key = result.points.map((point) => `${point.x.toFixed(2)},${point.z.toFixed(2)}`).join(";");
    if (key === seriesCacheKey && (series || seriesPromise)) return;
    seriesCacheKey = key;
    series = null;
    const host = panel.querySelector("#silt-class-chart");
    host.innerHTML = '<div class="silt-chart-loading">Loading available Mithi month rasters…</div>';
    seriesPromise = buildSiltMonthlySeries(result.points, { dataset: scene()?.dataset ?? dataset })
      .then((data) => { if (seriesCacheKey === key) { series = data; renderKpis(snapshot?.result); renderCharts(); } })
      .catch((error) => { if (seriesCacheKey === key) { panel.querySelector("#silt-class-chart").innerHTML = '<div class="silt-chart-loading">Mithi monthly raster history unavailable.</div>'; console.warn("[silt-analysis] monthly series unavailable", error); } })
      .finally(() => { if (seriesCacheKey === key) seriesPromise = null; });
  }

  function render() {
    const hint = panel.querySelector("#silt-hint");
    const dashboard = panel.querySelector("#silt-dashboard");
    const min = panel.querySelector("#silt-minimized");
    if (!active || !snapshot) return;
    const phase = snapshot.phase;
    if (phase === "select") {
      hint.hidden = false;
      panel.querySelector("#silt-hint-text").textContent = `Select 4 points around the area to analyze (${snapshot.count}/4)`;
      dashboard.hidden = true; min.hidden = true;
      return;
    }
    hint.hidden = phase !== "analyzing";
    if (phase === "analyzing") panel.querySelector("#silt-hint-text").textContent = "Loading selected Mithi period…";
    renderPeriodButtons();
    if (collapsed) {
      dashboard.hidden = true;
      min.hidden = false;
      panel.querySelector("#silt-min-date").textContent = currentPeriod()?.id || "—";
      panel.querySelector("#silt-min-status").textContent = phase === "analyzing" ? "LOADING" : "4 POINTS";
      return;
    }
    min.hidden = true;
    dashboard.hidden = false;
    const result = snapshot.result;
    const period = currentPeriod();
    panel.querySelector("#silt-selected-date").textContent = period ? `${period.label} ${period.year}` : "Selected period unavailable";
    const status = panel.querySelector("#silt-raster-status");
    if (phase === "analyzing") status.textContent = "Loading raster and updating 3D…";
    else if (result?.available === false) status.textContent = result.reason || "Raster unavailable";
    else if (result?.validCells > 0) status.textContent = `${fmt(result.validCells,0)} classified cells · ${result.source?.classPeriod || "Mithi source"}`;
    else status.textContent = "No classified cells in this area and period";
    renderKpis(result);
    renderSpatial(result);
    if (result?.points?.length === 4) void ensureSeries(result);
    renderCharts();
  }

  function stopPlayback() {
    if (playbackTimer) clearInterval(playbackTimer);
    playbackTimer = null;
    panel.querySelector("[data-action=play]").innerHTML = `${lucideHtml(Play,{size:15})}<span>Play</span>`;
    panel.querySelector("#silt-playback-state").textContent = "Paused";
  }
  function changePeriod(id) {
    if (!SILT_PERIOD_CATALOG.periods.some((period) => period.id === id) || id === selectedPeriod) return;
    selectedPeriod = id;
    renderPeriodButtons();
    renderCharts();
    void scene()?.setSiltAnalysisPeriod?.(id);
  }
  function stepPeriod(step) {
    const next = stepSiltCalendarPeriod(SILT_PERIOD_CATALOG, selectedPeriod, step);
    if (next) changePeriod(next.id);
  }
  function open() { active = true; collapsed = false; panel.hidden = false; scene()?.setSiltAnalysisActive?.(true); document.body.classList.add("silt-analysis-mode"); }
  function close() { stopPlayback(); active = false; panel.hidden = true; document.body.classList.remove("silt-analysis-mode"); scene()?.removeSiltHoverMarker?.(); scene()?.setSiltAnalysisActive?.(false); }

  panel.addEventListener("click", (event) => {
    const yearButton = event.target.closest("[data-year]");
    if (yearButton) {
      const year = Number(yearButton.dataset.year);
      selectedPeriod = selectSiltCalendarPeriod(SILT_PERIOD_CATALOG, year, currentPeriod()?.month || 1)?.id;
      if (!selectedPeriod) return;
      render();
      void scene()?.setSiltAnalysisPeriod?.(selectedPeriod);
      return;
    }
    const periodButton = event.target.closest("[data-period]");
    if (periodButton) { changePeriod(periodButton.dataset.period); return; }
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (!action) return;
    if (action === "minimize") { collapsed = true; render(); }
    else if (action === "restore") { collapsed = false; render(); }
    else if (action === "clear") { stopPlayback(); series = null; seriesCacheKey = ""; scene()?.resetSiltAnalysis?.(); }
    else if (action === "edit") { stopPlayback(); scene()?.editSiltAnalysis?.(); }
    else if (action === "close") close();
    else if (action === "surface" || action === "cutaway") {
      panel.querySelectorAll(".silt-pro-btn--toggle").forEach((button) => button.classList.toggle("active", button.dataset.action === action));
      scene()?.setSiltCutaway?.(action === "cutaway");
      if (action === "cutaway") scene()?.frameSiltUnderwaterView?.();
      else scene()?.frameSiltSurfaceView?.();
    } else if (action === "previous") stepPeriod(-1);
    else if (action === "next") stepPeriod(1);
    else if (action === "play") {
      if (playbackTimer) stopPlayback();
      else {
        panel.querySelector("[data-action=play]").innerHTML = `${lucideHtml(Pause,{size:15})}<span>Pause</span>`;
        panel.querySelector("#silt-playback-state").textContent = "Playing";
        playbackTimer = setInterval(() => stepPeriod(1), 3200);
      }
    }
  });

  document.addEventListener("silt-analysis-change", (event) => {
    snapshot = event.detail || null;
    if (!snapshot?.active) {
      active = false;
      panel.hidden = true;
      stopPlayback();
      document.body.classList.remove("silt-analysis-mode");
      return;
    }
    active = true;
    panel.hidden = false;
    document.body.classList.add("silt-analysis-mode");
    render();
  });
  document.addEventListener("silt-viz-mode", (event) => {
    const cutaway = !!event.detail?.cutaway;
    panel.querySelectorAll(".silt-pro-btn--toggle").forEach((button) => button.classList.toggle("active", cutaway ? button.dataset.action === "cutaway" : button.dataset.action === "surface"));
  });
  document.addEventListener("silt-analysis-change", () => { if (active && snapshot?.phase === "done") void ensureSeries(snapshot.result); });

  return { open, close, isOpen: () => active && !panel.hidden, el: panel };
}
