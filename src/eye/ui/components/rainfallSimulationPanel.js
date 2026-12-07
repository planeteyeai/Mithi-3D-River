import "../../styles/rainfall-simulation.css";
import {
  CloudDrizzle,
  CloudRain,
  Waves,
  TrendingUp,
  Gauge,
  Map as MapIcon,
  Box,
  Maximize2,
  Minimize2,
  Download,
  X,
  Play,
  Pause,
  RotateCcw,
} from "lucide";
import { lucideHtml } from "../icons.js";
import { state } from "../../state.js";
import {
  startRainfallSimulation,
  updateRainfallSimulation,
  getRainfallStatus,
  pauseRainfallSimulation,
  resumeRainfallSimulation,
  resetRainfallSimulation,
  setRainfallPlaybackSpeed,
  seekRainfallSimulation,
  stepRainfallSimulation,
  previewSeries,
  getSceneReachGeometry,
  getSceneFloodStatsFn,
  SIM_STATUSES,
  PHASE_STATUSES,
  PLAYBACK_SPEED_PRESETS,
  RAINFALL_DURATION_PRESETS,
} from "../../services/rainfallSimulation/RainfallSimulationService.js";
import { durationLabel } from "../../services/rainfallSimulation/schemas.js";
import {
  composeCoupled,
  engineHydraulics,
  flowRiseM,
  getScenarioAdjustments,
  publish,
  readLiveSource,
  resetScenarioAdjustments,
} from "../../services/hydrology/coupledScenario.js";

/**
 * Compact Rainfall Simulation panel — user-facing rainfall + river response.
 * Provenance stays in the info tooltip. Flood Simulation is never invoked.
 */
export function mountRainfallSimulationPanel(root) {
  const dock = document.createElement("div");
  dock.id = "rainfall-left-dock";
  dock.className = "rainfall-left-dock";
  dock.hidden = true;
  root.appendChild(dock);
  const timeline = document.createElement("div");
  timeline.className = "rainfall-timeline map-chrome";
  timeline.hidden = true;
  timeline.setAttribute("aria-label", "Rainfall simulation timeline");
  timeline.innerHTML = `
    <button type="button" class="rainfall-timeline__step" data-timeline-step="-1" aria-label="Previous timestep">‹</button>
    <div class="rainfall-timeline__main">
      <div class="rainfall-timeline__labels">
        <span data-el="sim-date">Simulation not started</span>
        <span data-el="sim-hour">0.00 h</span>
      </div>
      <div class="rainfall-timeline__track">
        <span class="rainfall-timeline__marker rainfall-timeline__marker--rain-start" data-el="rain-start" title="Rainfall starts"></span>
        <span class="rainfall-timeline__marker rainfall-timeline__marker--rain-end" data-el="rain-end" title="Rainfall ends"></span>
        <span class="rainfall-timeline__marker rainfall-timeline__marker--peak-q" data-el="peak-q" title="Peak discharge"></span>
        <span class="rainfall-timeline__marker rainfall-timeline__marker--peak-stage" data-el="peak-stage" title="Peak modelled water level"></span>
        <input type="range" min="0" max="1" step="0.25" value="0" data-el="timeline-range" aria-label="Simulation time" disabled />
      </div>
      <div class="rainfall-timeline__legend"><span>Rain starts</span><span>Rain ends</span><span>Peak flow / level</span></div>
    </div>
    <button type="button" class="rainfall-timeline__step" data-timeline-step="1" aria-label="Next timestep">›</button>
  `;
  root.appendChild(timeline);

  const panel = document.createElement("section");
  panel.className = "rainfall-panel";
  panel.setAttribute("aria-label", "Rainfall Simulation");
  dock.appendChild(panel);

  // Compact single-screen command centre: inputs · results · graph · controls (+ timeline above
  // the chainage ruler). No accordion, no internal scrolling.
  const chartTabs = (active = "stage") => `
    <div class="rainfall-chart-tabs" role="tablist">
      <button type="button"${active === "stage" ? ' class="is-active"' : ""} data-chart="stage">Water Level</button>
      <button type="button"${active === "discharge" ? ' class="is-active"' : ""} data-chart="discharge">Discharge</button>
      <button type="button"${active === "rain" ? ' class="is-active"' : ""} data-chart="rain">Rainfall</button>
      <button type="button"${active === "area" ? ' class="is-active"' : ""} data-chart="area">Flooded Area</button>
    </div>`;
  const hourOptions = (selected) =>
    RAINFALL_DURATION_PRESETS.map(
      (hours) => `<option value="${hours}"${hours === selected ? " selected" : ""}>${durationLabel(hours)}</option>`,
    ).join("");
  const kpi = (key, icon, label) => `
      <div class="rain-kpi rainfall-metric" data-keep>
        <span class="rain-kpi__ico" aria-hidden="true">${lucideHtml(icon, { size: 18 })}</span>
        <div class="rain-kpi__txt"><span>${label}</span><strong data-m="${key}">—</strong></div>
      </div>`;
  panel.innerHTML = `
    <header class="rainfall-panel__head">
      <span class="rainfall-panel__icon" aria-hidden="true">${lucideHtml(CloudDrizzle, { size: 16 })}</span>
      <div class="rainfall-panel__titles">
        <strong>RAINFALL SIMULATION</strong>
        <small>Mithi River Response · 4× visual rise</small>
      </div>
      <div class="rainfall-panel__actions">
        <div class="rainfall-status" data-status="READY" data-el="status">READY</div>
        <button type="button" class="rainfall-expand-btn" data-act="expand" aria-label="Expand rainfall simulation" title="Expand rainfall simulation">
          ${lucideHtml(Maximize2, { size: 13 })}
          <span data-el="expand-label">Expand</span>
        </button>
        <button type="button" class="rainfall-icon-btn" data-act="close" aria-label="Close panel" title="Close">
          ${lucideHtml(X, { size: 13 })}
        </button>
      </div>
    </header>

    <section class="rain-card rain-inputs" aria-label="Scenario inputs">
      <h3>Scenario Inputs</h3>
      <div class="rain-slider">
        <div class="rain-slider__row"><span>Total rainfall</span><b data-el="depth-label">10.0 mm</b><small>0–800 mm</small></div>
        <input type="range" min="0" max="800" step="0.1" value="36" data-el="depth" aria-label="Total rainfall in millimetres" />
      </div>
      <div class="rain-selects">
        <label><span>Rain duration</span>
          <select data-el="dur" aria-label="Rainfall event duration">${hourOptions(6)}</select></label>
        <label><span>Distribution</span>
          <b class="rain-static" title="No verified temporal rainfall distribution exists for this area, so the total is spread evenly over the duration (scenario).">Uniform (scenario)</b></label>
      </div>
      <div class="rain-slider">
        <div class="rain-slider__row"><span>Upstream discharge</span><b data-el="upstream-label">— m³/s</b><small>0–300 m³/s</small></div>
        <input type="range" min="0" max="300" step="0.1" value="1" data-el="upstream" aria-label="Scenario upstream discharge in cubic metres per second" />
      </div>
      <div class="rain-readouts">
        <span>Avg intensity<b data-el="intensity">—</b></span>
        <span>Accumulated<b data-el="accumulated">0.0 mm</b></span>
        <span>Baseline Q<b data-el="baseline">—</b></span>
        <span>Upstream inflow<b data-el="qup">—</b></span>
      </div>
      <input type="range" min="0" max="133.3" step="0.1" value="6" data-el="intensity-control" hidden aria-hidden="true" tabindex="-1" />
      <span data-el="dur-label" hidden></span>
      <span data-el="current-intensity" hidden></span><span data-el="remaining" hidden></span>
    </section>

    <section class="rain-card rain-results" aria-label="Key simulation results">
      <h3>Key Simulation Results</h3>
      <div class="rain-kpis">
        ${kpi("Runoff", CloudRain, "Rainfall runoff")}
        ${kpi("PeakQ", Waves, "Peak discharge")}
        ${kpi("dStage", TrendingUp, "Water-level rise")}
        ${kpi("Stage", Gauge, "Current water level")}
        ${kpi("Flood", MapIcon, "Flooded area")}
        ${kpi("VolFlood", Box, "Flood volume")}
      </div>
    </section>

    <section class="rain-card rain-flood" aria-label="Flood intelligence">
      <h3>Flood Intelligence</h3>
      <div class="rain-flood__row">
        <span class="rainfall-metric" data-keep>Max depth<strong data-m="FloodDepth">—</strong></span>
        <span class="rainfall-metric" data-keep>Flood arrival<strong data-m="FloodArrive">—</strong></span>
        <span class="rainfall-metric" data-keep>Peak flood<strong data-m="FloodPeakT">—</strong></span>
        <span class="rainfall-metric" data-keep>Back to baseline<strong data-m="Recovery">—</strong></span>
      </div>
    </section>

    <section class="rain-card rainfall-graph" aria-label="River response graph">
      <div class="rainfall-graph__head">
        ${chartTabs("stage")}
        <div class="rainfall-graph__tools">
          <button type="button" class="rainfall-icon-btn" data-act="maximize" aria-label="Maximize graph" title="Maximize">${lucideHtml(Maximize2, { size: 13 })}</button>
          <button type="button" class="rainfall-icon-btn" data-act="export" aria-label="Export graph" title="Export graph (PNG)">${lucideHtml(Download, { size: 13 })}</button>
        </div>
      </div>
      <div class="rainfall-graph__sub">
        <strong data-el="graph-title">Water Level Hydrograph</strong>
        <span data-el="graph-now">Now: —</span>
        <span data-el="graph-peak">Peak: —</span>
      </div>
      <div class="rainfall-graph__plot">
        <canvas class="rainfall-chart" data-el="chart" width="320" height="120" aria-label="River response graph"></canvas>
        <div class="rainfall-tip" data-el="chart-tip" hidden></div>
      </div>
      <div class="rainfall-chart-legend">
        <span class="rainfall-chart-legend__stage" data-el="graph-series">Water level</span>
        <span data-el="graph-series2"></span>
        <span data-el="graph-series3" hidden></span>
        <span data-el="graph-marker">Current time</span>
      </div>
    </section>

    <footer class="rain-card rainfall-dock-controls">
      <div class="rainfall-controls rainfall-controls--bar">
        <button type="button" class="rainfall-btn rainfall-btn--primary" data-act="start">${lucideHtml(Play, { size: 12 })} Start</button>
        <button type="button" class="rainfall-btn" data-act="pause" disabled>${lucideHtml(Pause, { size: 12 })} Pause</button>
        <button type="button" class="rainfall-btn" data-act="resume" disabled>${lucideHtml(Play, { size: 12 })} Resume</button>
        <button type="button" class="rainfall-btn" data-act="reset" disabled>${lucideHtml(RotateCcw, { size: 12 })} Reset</button>
      </div>
      <div class="rainfall-speed rainfall-speed--compact" role="group" aria-label="Playback speed">
        <span class="rainfall-speed__label">Speed</span>
        ${PLAYBACK_SPEED_PRESETS.map(
          (s) => `<button type="button" class="rainfall-speed__btn${s === 1 ? " is-active" : ""}" data-speed="${s}">${s}×</button>`,
        ).join("")}
        <span class="rainfall-progress"><span data-el="panel-time">Not started</span> · <span data-el="progress-label">0%</span></span>
      </div>
      <div class="rainfall-progress__track" aria-hidden="true"><span data-el="progress-fill"></span></div>
    </footer>
  `;

  const graphModal = document.createElement("div");
  graphModal.className = "rainfall-graph-modal";
  graphModal.hidden = true;
  graphModal.innerHTML = `
    <div class="rainfall-graph-modal__card" role="dialog" aria-modal="true" aria-label="Expanded river response graph">
      <div class="rainfall-graph__head">
        <div>
          <strong data-el="graph-title">Water Level Hydrograph</strong>
          <small data-el="graph-peak">Peak: —</small>
        </div>
        <div class="rainfall-graph__tools">
          <span data-el="graph-now">Now: —</span>
          <button type="button" class="rainfall-icon-btn" data-act="export" aria-label="Export graph" title="Export">${lucideHtml(Download, { size: 13 })}</button>
          <button type="button" class="rainfall-icon-btn" data-act="close-graph" aria-label="Close expanded graph" title="Close">${lucideHtml(X, { size: 13 })}</button>
        </div>
      </div>
      ${chartTabs("stage")}
      <div class="rainfall-graph__plot rainfall-graph__plot--max">
        <canvas class="rainfall-chart" data-el="chart-max" width="880" height="420" aria-label="Expanded river response graph"></canvas>
        <div class="rainfall-tip" data-el="chart-tip" hidden></div>
      </div>
    </div>`;
  root.appendChild(graphModal);

  const el = (sel) => panel.querySelector(sel) || graphModal.querySelector(sel);
  const all = (sel) => [...panel.querySelectorAll(sel), ...graphModal.querySelectorAll(sel)];
  panel.querySelectorAll(".rainfall-metric strong[data-m]").forEach((node) => {
    const tile = node.closest(".rainfall-metric");
    if (tile?.hasAttribute("data-keep")) return;
    if (node.textContent.trim() === "N/A") tile.style.display = "none";
  });
  const depthInput = el('[data-el="depth"]');
  const intensityInput = el('[data-el="intensity-control"]');
  const durInput = el('[data-el="dur"]');
  const upstreamInput = el('[data-el="upstream"]');
  const chartCanvas = el('[data-el="chart"]');
  const timelineRange = timeline.querySelector('[data-el="timeline-range"]');

  let simId = state.rainfallSim?.id || null;
  let status = state.rainfallSim?.status || SIM_STATUSES.READY;
  let phase = state.rainfallSim?.phase || PHASE_STATUSES.READY;
  let series = state.rainfallSim?.series || null;
  let chartMode = state.rainfallSim?.chartMode || "stage";
  let playbackMult = state.rainfallSim?.playbackMult || 1;
  let raf = 0;
  let generation = 0;
  let applyingRiver = false;
  let areaHistory = state.rainfallSim?.areaHistory || [];
  let areaSampleFrame = 0;
  const initialQ = readLiveSource();
  const initialBaseflow = initialQ.qChainage ?? initialQ.qOut ?? initialQ.qUp;
  upstreamInput.value = String(Math.round(Math.min(300, Math.max(0, Number.isFinite(initialBaseflow) ? initialBaseflow : 1)) * 10) / 10);

  function depthMm() {
    return Number(depthInput.value) || 0;
  }
  function durationHours() {
    return Number(durInput.value) || 6;
  }
  /** Run length is computed by the engine (rain + routed response + recession). */
  function simulationPeriodHours() {
    return durationHours();
  }
  function distribution() {
    return "uniform";
  }
  /** Live reference state + combined upstream for the engine (upstream counted once). */
  function hydraulicInputs() {
    const live = readLiveSource();
    const liveQ = live.qChainage ?? live.qOut ?? live.qUp;
    return {
      baseflowM3s: Math.max(0, sourceBaseflow() + (getScenarioAdjustments().dischargeDeltaM3s || 0)),
      referenceQM3s: Number.isFinite(liveQ) ? liveQ : null,
      baselineWseM: Number.isFinite(live.stageRel) ? live.stageRel : null,
      reachGeometry: getSceneReachGeometry(),
      floodStatsAt: getSceneFloodStatsFn(),
    };
  }

  function syncSpeedButtons() {
    panel.querySelectorAll("[data-speed]").forEach((b) => {
      b.classList.toggle("is-active", Math.abs(Number(b.getAttribute("data-speed")) - playbackMult) < 1e-6);
    });
  }

  function syncLabels() {
    const d = depthMm();
    const h = durationHours();
    const i = h > 0 ? d / h : 0;
    intensityInput.max = String(Math.max(0, 800 / h));
    intensityInput.value = String(i);
    el('[data-el="depth-label"]').textContent = `${d.toFixed(1)} mm`;
    el('[data-el="dur-label"]').textContent = durationLabel(h);
    el('[data-el="intensity"]').textContent = `${i.toFixed(2)} mm/hr`;
    const scenarioText = `${Number(upstreamInput.value || 0).toFixed(1)} m³/s`;
    all('[data-el="upstream-label"]').forEach((node) => { node.textContent = scenarioText; });
    const live = readLiveSource();
    const baseQ = live.qChainage ?? live.qOut ?? live.qUp;
    const baseline = el('[data-el="baseline"]');
    if (baseline) baseline.textContent = Number.isFinite(baseQ) ? `${baseQ.toFixed(1)} m³/s` : "—";
    const qup = el('[data-el="qup"]');
    if (qup) qup.textContent = Number.isFinite(live.qUp) ? `${live.qUp.toFixed(1)} m³/s` : "—";
    const current = state.rainfallSim?.lastSnap;
    const elapsed = Number(current?.elapsed_hours) || 0;
    paintProgress(current);
    el('[data-el="accumulated"]').textContent = `${Number(current?.rainfall_completed_mm || 0).toFixed(1)} mm`;
    el('[data-el="current-intensity"]').textContent = `${Number(current?.current?.rainMmHr || 0).toFixed(2)} mm/hr`;
    el('[data-el="remaining"]').textContent = `${Math.max(0, h - elapsed).toFixed(1)} h`;
  }

  function recordFloodArea() {
    areaSampleFrame = 0;
    const stats = window.__MM_SCENE__?.floodLayer?.userData?.floodStats;
    const snap = state.rainfallSim?.lastSnap;
    const areaKm2 = Number(stats?.areaKm2);
    const tHours = Number(snap?.elapsed_hours);
    if (!Number.isFinite(areaKm2) || !Number.isFinite(tHours)) return;
    const last = areaHistory.at(-1);
    if (last && Math.abs(last.areaKm2 - areaKm2) < 1e-5 && tHours - last.tHours < 1) return;
    const maxDepthM = Number(stats?.maxDepthM) || 0;
    areaHistory = [...areaHistory, { tHours, areaKm2, maxDepthM }].slice(-800);
    if (state.rainfallSim) state.rainfallSim.areaHistory = areaHistory;
    if (chartMode === "area") drawChart(snap);
  }

  function scheduleFloodAreaSample() {
    if (areaSampleFrame) cancelAnimationFrame(areaSampleFrame);
    areaSampleFrame = requestAnimationFrame(recordFloodArea);
  }

  function paintProgress(activeSnap) {
    const total = Math.max(0.25, Number(activeSnap?.total_hours) || simulationPeriodHours());
    const elapsed = Math.min(total, Math.max(0, Number(activeSnap?.elapsed_hours) || 0));
    const pct = activeSnap ? Math.round((elapsed / total) * 100) : 0;
    all('[data-el="progress-label"]').forEach((node) => { node.textContent = `${pct}%`; });
    all('[data-el="progress-fill"]').forEach((node) => { node.style.width = `${pct}%`; });
    const label = activeSnap ? `${elapsed.toFixed(1)} / ${total.toFixed(0)} h` : "Not started";
    all('[data-el="panel-time"]').forEach((node) => { node.textContent = label; });
  }

  function syncTimeline(snap) {
    const activeSnap = snap || state.rainfallSim?.lastSnap;
    paintProgress(activeSnap);
    timeline.hidden = dock.hidden || !simId || !activeSnap;
    if (timeline.hidden) return;
    const total = Math.max(0.25, Number(activeSnap.total_hours) || 0.25);
    const elapsed = Math.min(total, Math.max(0, Number(activeSnap.elapsed_hours) || 0));
    const step = Number(activeSnap.meta?.input?.dtHours) || 0.25;
    timelineRange.max = String(total);
    timelineRange.step = String(step);
    timelineRange.value = String(elapsed);
    timelineRange.disabled = false;
    const start = new Date(activeSnap.simulation_started_at || Date.now());
    const simulated = new Date(start.getTime() + elapsed * 3600000);
    timeline.querySelector('[data-el="sim-date"]').textContent =
      Number.isNaN(simulated.getTime())
        ? "Scenario time"
        : simulated.toLocaleString("en-IN", { weekday: "short", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    const rainLeft = Math.max(0, (Number(activeSnap.storm_end_hours) || 0) - elapsed);
    const hm = (h) => `${Math.floor(h + 1e-9)}:${String(Math.round((h - Math.floor(h + 1e-9)) * 60)).padStart(2, "0")}`;
    timeline.querySelector('[data-el="sim-hour"]').textContent =
      `Elapsed ${hm(elapsed)} / ${hm(total)} h · rain left ${rainLeft > 0 ? hm(rainLeft) + " h" : "none"} · ${Math.round((elapsed / total) * 100)}%`;

    const place = (selector, hours) => {
      const marker = timeline.querySelector(selector);
      marker.style.left = `${Math.max(0, Math.min(100, (Number(hours) || 0) / total * 100))}%`;
    };
    place('[data-el="rain-start"]', 0);
    place('[data-el="rain-end"]', activeSnap.storm_end_hours);
    const totals = activeSnap.meta?.totals || {};
    const peakTime = activeSnap.peak?.tHours ?? activeSnap.peak_metrics?.time_hours ?? 0;
    place('[data-el="peak-q"]', totals.peakQTimeHours ?? peakTime);
    place('[data-el="peak-stage"]', totals.timeToPeakHours ?? peakTime);
  }

  function friendlyPhase(p) {
    if (!p) return status;
    if (p === PHASE_STATUSES.READY || p === "READY") return "READY";
    if (p === PHASE_STATUSES.PAUSED || p === "PAUSED") return "PAUSED";
    if (p === PHASE_STATUSES.RAINING || p === "RAINING") return "RAINING";
    if (p === PHASE_STATUSES.STABILIZED || p === "STABILIZED") return "DONE";
    if (p === PHASE_STATUSES.HORIZON_REACHED) return "DONE";
    if (status === SIM_STATUSES.COMPLETED) return "DONE";
    if (p === PHASE_STATUSES.PEAK_RESPONSE) return "PEAK";
    if (p === PHASE_STATUSES.RIVER_RECESSION) return "RECEDING";
    if (p === PHASE_STATUSES.RIVER_RISING) return "RISING";
    if (p === PHASE_STATUSES.RUNOFF_ROUTING) return "ROUTING";
    return String(p);
  }

  function setStatus(s, phaseLabel) {
    status = s;
    if (phaseLabel) phase = phaseLabel;
    const badge = el('[data-el="status"]');
    const display = friendlyPhase(phase || s);
    badge.dataset.status = String(phase || s).replace(/\s+/g, "_");
    badge.textContent = display;
    const running = s === SIM_STATUSES.RUNNING;
    const paused = s === SIM_STATUSES.PAUSED;
    const ready = s === SIM_STATUSES.READY;
    el('[data-act="start"]').disabled = running;
    el('[data-act="pause"]').disabled = !running;
    el('[data-act="resume"]').disabled = !paused;
    el('[data-act="reset"]').disabled = ready && !simId;
    if (state.rainfallSim) {
      state.rainfallSim.status = s;
      state.rainfallSim.phase = phase;
      state.rainfallSim.id = simId;
    }
  }

  function setMetric(key, text, na = false) {
    const nodes = all(`[data-m="${key}"]`);
    if (!nodes.length) return;
    const missing = !!na || text === "N/A" || text === "—";
    nodes.forEach((node) => {
      const tile = node.closest(".rainfall-metric");
      const keep = tile?.hasAttribute("data-keep");
      node.textContent = missing && keep ? "—" : text;
      node.classList.toggle("is-na", missing && !keep && text !== "—");
      if (tile && !keep) tile.style.display = missing ? "none" : "";
    });
  }

  function fmtVol(n) {
    if (!Number.isFinite(Number(n))) return "—";
    return `${Math.round(Number(n)).toLocaleString()} m³`;
  }

  /** All primary metrics from snap.result (single source of truth). */
  function applyMetrics(sample, snap) {
    const r = snap?.result;
    const totals = snap?.meta?.totals || series?.meta?.totals;
    const peak = snap?.peak || null;
    setMetric(
      "PeakQ",
      Number.isFinite(Number(peak?.Q_m3s ?? totals?.peakQm3s))
        ? `${Number(peak?.Q_m3s ?? totals?.peakQm3s).toFixed(1)} m³/s`
        : "—",
    );
    setMetric(
      "PeakStage",
      Number.isFinite(Number(peak?.stageM ?? totals?.peakStageM))
        ? `${Number(peak?.stageM ?? totals?.peakStageM).toFixed(2)} m rel`
        : "—",
    );
    const peakDs = r?.maximum_stage_rise_m ?? totals?.peakDeltaStageM;
    if (peakDs != null && Number.isFinite(Number(peakDs))) {
      setMetric("peakDs", `${Number(peakDs) >= 0 ? "+" : ""}${Number(peakDs).toFixed(3)} m`);
    } else {
      setMetric("peakDs", "—");
    }
    const peakHours = Number(peak?.tHours ?? snap?.peak_metrics?.time_hours);
    const peakTime = el('[data-el="peak-time"]');
    if (peakTime) peakTime.textContent = Number.isFinite(peakHours) ? `${peakHours.toFixed(1)} h` : "—";
    const arrival = areaHistory.find((point) => point.areaKm2 > 0.0005);
    const arrivalNode = el('[data-el="flood-arrival"]');
    if (arrivalNode) arrivalNode.textContent = arrival ? `${arrival.tHours.toFixed(1)} h` : "—";
    const phaseNote = el('[data-el="flood-phase"]');
    if (phaseNote) {
      phaseNote.textContent = phase === PHASE_STATUSES.RIVER_RECESSION
        ? "Flood recession is underway in the current model phase."
        : `Model phase: ${friendlyPhase(phase)}`;
    }

    const cur = r || sample;
    if (!cur && !sample) {
      paintView(composeCoupled({
        active: false, running: false, paused: false, status, runoffQ: 0, engineRiseM: 0,
        rainMmHr: 0, volumeExtraM3: null, volumeM3: null, affectedKm: null, peakRiseM: null,
      }));
      syncTimeline(snap);
      return;
    }

    paintView(composeCoupled(coupledSample(sample, snap)));
    syncTimeline(snap);
  }

  function paintView(view) {
    if (!view) return;
    paintCouple(view);
    paintFloodStatus(view);
    const fill = !view.engineDriven && state.riverFill?.ownsVisual ? state.riverFill : null;
    const sourceQ = fill?.sourceQ ?? view.sourceQ;
    const runoffQ = fill ? fill.runoffQ : view.engineDriven ? view.rainRunoffQ : view.runoffQ;
    const combinedQ = fill?.qIn ?? view.combinedQ;
    // Event rise: over the pre-event level (upstream already flowing). The level itself shows upstream.
    const rise = view.engineDriven && Number.isFinite(view.eventRiseM) ? view.eventRiseM : fill?.riseM ?? view.visualRiseM ?? 0;
    const stage = fill?.stageRel ?? view.simulatedStageRel ?? view.modelStageM;
    setMetric("SrcQ", Number.isFinite(sourceQ) ? `${sourceQ.toFixed(1)} m³/s` : "N/A", !Number.isFinite(sourceQ));
    const scenarioQ = view.engineDriven ? Number(view.upstreamQ) : Number(view.upstreamQ) + (view.dischargeDeltaM3s || 0);
    setMetric("ScenQ", Number.isFinite(fill?.scenarioQ) ? `${fill.scenarioQ.toFixed(1)} m³/s` : Number.isFinite(scenarioQ) ? `${scenarioQ.toFixed(1)} m³/s` : "N/A");
    setMetric("Runoff", Number.isFinite(runoffQ) ? `${runoffQ.toFixed(1)} m³/s` : "0.0 m³/s");
    setMetric("CombQ", Number.isFinite(combinedQ) ? `${combinedQ.toFixed(1)} m³/s` : "N/A", !Number.isFinite(combinedQ));
    setMetric("dStage", `${rise >= 0 ? "+" : ""}${Number(rise).toFixed(3)} m`);
    setMetric("Stage", Number.isFinite(stage) ? `${stage.toFixed(2)} m` : "N/A", !Number.isFinite(stage));

    const volX = fill?.volumeRiverM3 ?? view.volumeExtraM3;
    const aff = fill?.affectedKm ?? view.affectedLengthKm;
    setMetric("VolExtra", volX != null ? `${fmtVol(volX)}` : "N/A", volX == null);
    const inundation = window.__MM_SCENE__?.floodLayer?.userData?.floodStats || null;
    const leftM = fill?.leftM ?? inundation?.leftM;
    const rightM = fill?.rightM ?? inundation?.rightM;
    const maxM = fill?.maxM ?? inundation?.maxM;
    const areaKm2 = view.engineDriven && view.floodAreaKm2 != null ? view.floodAreaKm2 : fill?.areaKm2 ?? inundation?.areaKm2;
    const volumeFlood = view.engineDriven && view.floodVolumeM3 != null ? view.floodVolumeM3 : fill?.volumeFloodM3 ?? inundation?.volumeM3;
    setMetric("VolFlood", volumeFlood != null ? `${fmtVol(volumeFlood)}` : "N/A", volumeFlood == null);
    setMetric("Left", leftM != null ? `${leftM.toFixed(0)} m` : "N/A", leftM == null);
    setMetric("Right", rightM != null ? `${rightM.toFixed(0)} m` : "N/A", rightM == null);
    setMetric("Spread", maxM != null ? `${maxM.toFixed(0)} m` : "N/A", maxM == null);
    setMetric(
      "Flood",
      areaKm2 != null ? `${areaKm2.toFixed(3)} km²` : "N/A",
      areaKm2 == null,
    );
    // Flood intelligence: deepest wet cell now, and when the flooded area peaked.
    const maxDepth = view.engineDriven && view.maxFloodDepthM != null ? view.maxFloodDepthM : fill?.maxDepthM ?? inundation?.maxDepthM;
    setMetric("FloodDepth", Number.isFinite(maxDepth) && maxDepth > 0 ? `${maxDepth.toFixed(2)} m` : "—");
    const totals = state.rainfallSim?.lastSnap?.meta?.totals || series?.meta?.totals || null;
    if (view.engineDriven && totals) {
      const hrs = (v) => (Number.isFinite(Number(v)) ? `${Number(v).toFixed(1)} h` : "—");
      setMetric("FloodArrive", totals.floodArrivalHours != null ? hrs(totals.floodArrivalHours) : "No overbank");
      setMetric("FloodPeakT", totals.peakFloodTimeHours != null ? hrs(totals.peakFloodTimeHours) : "—");
      setMetric(
        "Recovery",
        totals.recoveryHours != null
          ? `${hrs(totals.recoveryHours)} (${Number(totals.recessionHours).toFixed(1)} h after peak)`
          : totals.recoveryBeyondHorizon
            ? "Recovery beyond simulation period"
            : "No measurable rise",
      );
    } else {
      const areaPts = state.riverFill?.series?.length
        ? state.riverFill.series.map((p) => ({ t: Number(p.tHours), a: Number(p.areaKm2) || 0 }))
        : areaHistory.map((p) => ({ t: p.tHours, a: p.areaKm2 }));
      const peakPt = areaPts.reduce((best, p) => (p.a > (best?.a ?? 0) ? p : best), null);
      setMetric("FloodPeakT", peakPt && peakPt.a > 0 ? `${peakPt.t.toFixed(1)} h` : "—");
      const arrival = areaPts.find((p) => p.a > 0);
      setMetric("FloodArrive", arrival ? `${arrival.t.toFixed(1)} h` : "—");
      setMetric("Recovery", "—");
    }
    setMetric(
      "AffKm",
      aff != null ? `${Number(aff).toFixed(2)} km` : "N/A",
      aff == null,
    );
  }

  function paintFloodStatus(view) {
    const node = el('[data-el="flood-status"]');
    if (!node) return; // compact layout has no threshold panel
    const levels = ["warning", "moderate", "major", "severe"].map((key) => {
      const raw = panel.querySelector(`[data-threshold="${key}"]`).value.trim();
      const value = raw === "" ? null : Number(raw);
      return Number.isFinite(value) ? value : null;
    });
    if (levels.some((value) => value == null)) {
      node.textContent = "Scenario thresholds not set";
      return;
    }
    if (!(levels[0] < levels[1] && levels[1] < levels[2] && levels[2] < levels[3])) {
      node.textContent = "Thresholds must increase";
      return;
    }
    const level = Number(view.modelStageM);
    if (!Number.isFinite(level)) {
      node.textContent = "Model level unavailable";
      return;
    }
    const classes = ["Normal", "Warning", "Moderate Flood", "Major Flood", "Severe Flood"];
    const index = level >= levels[3] ? 4 : level >= levels[2] ? 3 : level >= levels[1] ? 2 : level >= levels[0] ? 1 : 0;
    node.textContent = `${classes[index]} · scenario only`;
  }

  function coupledSample(sample, snap) {
    const cur = sample || snap?.current_sample || snap?.result?.current_sample || null;
    const running = status === SIM_STATUSES.RUNNING;
    const paused = status === SIM_STATUSES.PAUSED;
    const active = running || paused || status === SIM_STATUSES.COMPLETED;
    return {
      active,
      running,
      paused,
      status,
      runoffQ: Number(cur?.qDirect_m3s) || 0,
      engineRiseM: Number(cur?.deltaStageM ?? snap?.result?.current_stage_rise_m) || 0,
      upstreamQ: Number(snap?.meta?.input?.baseflowM3s),
      modelStageM: Number(cur?.stageM),
      rainMmHr: Number(cur?.rainMmHr ?? snap?.result?.rainfall_intensity_mm_hr) || 0,
      volumeExtraM3: snap?.result?.additional_volume_m3 ?? cur?.volumeExtraM3 ?? null,
      volumeM3: snap?.result?.current_volume_m3 ?? cur?.volumeM3 ?? null,
      affectedKm: snap?.result?.affected_length_km ?? cur?.affectedLengthKm ?? null,
      peakRiseM: snap?.result?.maximum_stage_rise_m ?? null,
      ...engineHydraulics(cur),
    };
  }

  function paintCouple(view) {
    const badge = el('[data-el="couple"]');
    if (!badge) return;
    const labels = {
      COUPLED: "COUPLED SIMULATION ACTIVE",
      RAINFALL: "RAINFALL ACTIVE",
      HYDROLOGY: "HYDROLOGY ACTIVE",
      PAUSED: "PAUSED",
      READY: "READY",
    };
    const mode = view?.mode || "READY";
    badge.dataset.status = mode;
    badge.textContent = labels[mode] || mode;
  }

  function sourceBaseflow() {
    return Math.max(0, Math.min(300, Number(upstreamInput.value) || 0));
  }

  async function applyRiver(sample, snap) {
    if (applyingRiver) return;
    applyingRiver = true;
    try {
      const scene = window.__MM_SCENE__;
      const view = publish(coupledSample(sample, snap));
      const rainI = view.rainMmHr || 0;
      scene?.rainfallSimParticles?.setFromIntensity?.(rainI, {
        waterY: 9.4 + (view.visualRiseM || 0),
      });
      if (rainI > 0) scene?.riverRain?.setIntensity?.(0.01, 0);
      else scene?.riverRain?.setIntensity?.(null);
    } finally {
      applyingRiver = false;
    }
  }

  const CHARTS = {
    stage: { title: "Water Level Hydrograph", unit: "m", color: "#5ee0f5", axis: "Water level (m)", series: "Water level" },
    discharge: { title: "Discharge Hydrograph", unit: "m³/s", color: "#7ee0a8", axis: "Discharge (m³/s)", series: "River discharge", zeroBased: true },
    rain: { title: "Rainfall Hyetograph", unit: "mm/hr", color: "#9ecbff", axis: "Rainfall (mm/hr)", series: "Rain intensity", zeroBased: true },
    inflow: { title: "Inflow Hydrograph", unit: "m³/s", color: "#f0c14a", axis: "Inflow (m³/s)", series: "Inflow" },
    area: { title: "Flooded Area", unit: "km²", color: "#f0d080", axis: "Flooded area (km²)", series: "Flooded area", zeroBased: true },
  };

  /**
   * Adds the companion data each graph shows: water level as elevation (live baseline + rise)
   * with the baseline line, upstream inflow next to river discharge, accumulated rainfall.
   */
  function decorateSeries(spec, upstreamQ) {
    if (spec.empty || !spec.xs?.length) return spec;
    if (chartMode === "stage") {
      const base = Number(readLiveSource().stageRel);
      const rises = spec.ys.slice();
      if (!Number.isFinite(base)) return { ...spec, axis: "Water-level rise (m)", series: "Water-level rise", rises };
      return { ...spec, ys: rises.map((r) => base + r), rises, baseline: base, baselineLabel: "Baseline level" };
    }
    if (chartMode === "discharge" && Number.isFinite(upstreamQ)) {
      return {
        ...spec,
        series2: { ys: spec.xs.map(() => upstreamQ), color: "#f0c14a", label: "Upstream inflow", unit: "m³/s" },
      };
    }
    if (chartMode === "rain") {
      let acc = 0;
      const ys2 = spec.xs.map((t, i) => {
        const dt = i > 0 ? t - spec.xs[i - 1] : 0;
        acc += (Number(spec.ys[i]) || 0) * Math.max(0, dt);
        return acc;
      });
      return { ...spec, series2: { ys: ys2, color: "#c4b5fd", label: "Accumulated rainfall", unit: "mm", ownAxis: true } };
    }
    return spec;
  }

  /**
   * All four graphs from the same engine samples (one simulation clock). Long runs are drawn
   * from ≤ ~720 points (peak kept); the "now" value and hover read the exact 1-minute sample.
   */
  function engineSeries(snap) {
    const samples = series?.samples;
    if (!samples?.length || samples[0].riseVsReferenceM === undefined) return null;
    if (!simId && state.riverFill?.series?.length) return null; // Hydrology panel run owns the graph
    const meta = series.meta || snap?.meta || {};
    const A = meta.assumptions || {};
    const base = CHARTS[chartMode] || CHARTS.stage;
    const hasWse = samples[0].waterSurfaceElevationM != null;
    let value;
    let extra = {};
    if (chartMode === "stage") {
      value = (p) => (hasWse ? p.waterSurfaceElevationM : p.riseVsReferenceM);
      extra = {
        title: "Water Level Hydrograph",
        axis: hasWse ? "WSE (m)" : "Level vs live (m)",
        series: hasWse ? "Water surface elevation" : "Water level vs live",
        baseline: hasWse ? A.preEventWseM : samples[0].riseVsReferenceM,
        baselineLabel: "Pre-event level",
      };
    } else if (chartMode === "discharge") {
      value = (p) => p.Q_m3s;
      extra = { series: "Combined river discharge" };
    } else if (chartMode === "rain") {
      value = (p) => p.rainMmHr;
      extra = { axis: "Intensity (mm/hr)" };
    } else {
      if (samples[0].floodedAreaKm2 == null) return null; // no DTM curve → sampled fallback
      value = (p) => p.floodedAreaKm2;
    }
    const n = samples.length;
    const stride = Math.max(1, Math.ceil(n / 720));
    const idx = [];
    for (let i = 0; i < n; i += stride) idx.push(i);
    if (idx.at(-1) !== n - 1) idx.push(n - 1);
    let peakI = 0;
    for (let i = 1; i < n; i++) if (value(samples[i]) > value(samples[peakI])) peakI = i;
    if (!idx.includes(peakI)) { idx.push(peakI); idx.sort((a, b) => a - b); }
    const picked = idx.map((i) => samples[i]);
    const spec = {
      ...base,
      ...extra,
      engine: true,
      samples: picked,
      xs: picked.map((p) => p.tHours),
      ys: picked.map(value),
      xEnd: samples[n - 1].tHours,
      tNow: Number.isFinite(Number(snap?.elapsed_hours)) ? Number(snap.elapsed_hours) : null,
      stormEnd: meta.input?.durationHours ?? durationHours(),
      startedAt: snap?.simulation_started_at || state.rainfallSim?.lastSnap?.simulation_started_at || null,
      dtHours: meta.input?.dtHours || 1 / 60,
      empty: false,
    };
    if (Number.isFinite(spec.tNow)) {
      const k = Math.max(0, Math.min(n - 1, Math.round(spec.tNow / spec.dtHours)));
      spec.nowValue = value(samples[k]);
    }
    if (chartMode === "stage") spec.rises = picked.map((p) => p.deltaStageM);
    if (chartMode === "discharge") {
      spec.series2 = { ys: picked.map((p) => p.upstreamDischargeM3s), color: "#f0c14a", label: "Upstream discharge", unit: "m³/s" };
      spec.series3 = { ys: picked.map((p) => p.runoffQ_m3s), color: "#c4b5fd", label: "Routed rainfall runoff", unit: "m³/s" };
    }
    if (chartMode === "rain") {
      spec.series2 = { ys: picked.map((p) => p.cumRainMm), color: "#c4b5fd", label: "Accumulated rainfall", unit: "mm", ownAxis: true };
    }
    if (chartMode === "area") spec.depths = picked.map((p) => p.maxFloodDepthM || 0);
    return spec;
  }

  function collectSeries(snap) {
    const eng = engineSeries(snap);
    if (eng) return eng;
    const raw = collectSeriesRaw(snap);
    const fill = state.riverFill?.series?.length ? state.riverFill : null;
    const adj = getScenarioAdjustments();
    const upstreamQ = fill
      ? Number(fill.scenarioQ ?? fill.sourceQ)
      : Number(snap?.meta?.input?.baseflowM3s ?? series?.meta?.input?.baseflowM3s ?? sourceBaseflow()) + (adj.dischargeDeltaM3s || 0);
    return decorateSeries(raw, upstreamQ);
  }

  function collectSeriesRaw(snap) {
    const meta = CHARTS[chartMode] || CHARTS.stage;
    const fillSeries = state.riverFill?.series;
    if (fillSeries?.length) {
      const xs = fillSeries.map((p) => Number(p.tHours) || 0);
      const ys = fillSeries.map((p) => {
        if (chartMode === "discharge" || chartMode === "inflow") return Number(p.qIn) || 0;
        if (chartMode === "rain") return Number(p.rain) || 0;
        if (chartMode === "area") return Number(p.areaKm2) || 0;
        return Number(p.riseM) || 0;
      });
      return {
        ...meta,
        xs,
        ys,
        xEnd: state.riverFill.durationH || xs.at(-1) || 1,
        tNow: state.riverFill.tHours,
        stormEnd: null,
        empty: false,
        depths: chartMode === "area" ? fillSeries.map((p) => Number(p.maxDepthM) || 0) : null,
      };
    }
    if (chartMode === "area") {
      if (!areaHistory.length) {
        return { ...meta, xs: [], ys: [], empty: true, note: "Connected DTM area is sampled during playback" };
      }
      return {
        ...meta,
        xs: areaHistory.map((point) => point.tHours),
        ys: areaHistory.map((point) => point.areaKm2),
        depths: areaHistory.map((point) => Number(point.maxDepthM) || 0),
        xEnd: snap?.total_hours || areaHistory.at(-1).tHours,
        tNow: snap?.elapsed_hours,
        stormEnd: null,
        empty: false,
      };
    }
    const pts = series?.samples || snap?.series || previewSeries({
      depthMm: depthMm(),
      durationHours: durationHours(),
      simulationPeriodHours: simulationPeriodHours(),
      distribution: distribution(),
      baseflowM3s: sourceBaseflow(),
    }).samples;
    if (!pts?.length) return { ...meta, xs: [], ys: [], empty: true, note: "No series yet" };
    const stormEnd = snap?.storm_end_hours ?? series?.meta?.input?.durationHours ?? durationHours();
    const src = readLiveSource();
    const sourceQ = src.qChainage ?? src.qOut ?? src.qUp;
    const scenarioBaseflow = Number(snap?.meta?.input?.baseflowM3s ?? series?.meta?.input?.baseflowM3s ?? sourceBaseflow());
    const adj = getScenarioAdjustments();
    return {
      ...meta,
      xs: pts.map((p) => p.tHours),
      ys: pts.map((p) => {
        if (chartMode === "discharge") {
          const runoff = Number(p.qDirect_m3s) || 0;
          return Number.isFinite(scenarioBaseflow) ? scenarioBaseflow + runoff + adj.dischargeDeltaM3s : Number(p.Q_m3s) || 0;
        }
        if (chartMode === "inflow") return Number(p.qDirect_m3s) || 0;
        if (chartMode === "rain") return Number(p.rainMmHr) || 0;
        return flowRiseM(sourceQ, Number(p.qDirect_m3s) || 0, adj.dischargeDeltaM3s, p.deltaStageM) + adj.stageAdjustM;
      }),
      xEnd: pts.at(-1)?.tHours || 1,
      tNow: snap?.elapsed_hours,
      stormEnd,
      empty: false,
    };
  }

  function paintGraphChrome(spec) {
    const finite = spec.ys?.filter((value) => Number.isFinite(value)) || [];
    let peakText = "Peak: —";
    let nowText = "Now: —";
    if (finite.length && spec.xs?.length) {
      let peakI = 0;
      finite.forEach((value, index) => { if (value > finite[peakI]) peakI = index; });
      const peak = finite[peakI];
      const peakT = spec.xs[spec.ys.indexOf(peak)];
      const dp = chartMode === "area" ? 3 : 2;
      peakText = `Peak: ${peak.toFixed(dp)} ${spec.unit}${Number.isFinite(peakT) ? ` (${peakT.toFixed(1)} h)` : ""}`;
      if (chartMode === "area" && spec.depths?.length) {
        peakText += ` · max depth ${Math.max(...spec.depths).toFixed(2)} m`;
      }
      if (Number.isFinite(spec.tNow)) {
        let near = 0;
        let best = Infinity;
        spec.xs.forEach((t, index) => {
          const d = Math.abs(t - spec.tNow);
          if (d < best) { best = d; near = index; }
        });
        const nowV = Number.isFinite(spec.nowValue) ? spec.nowValue : Number(spec.ys[near]);
        nowText = `Now: ${nowV.toFixed(chartMode === "area" ? 3 : 2)} ${spec.unit}`;
      }
    }
    all('[data-el="graph-title"]').forEach((node) => { node.textContent = spec.title; });
    all('[data-el="graph-peak"]').forEach((node) => { node.textContent = peakText; });
    all('[data-el="graph-now"]').forEach((node) => { node.textContent = nowText; });
    const seriesLabel = el('[data-el="graph-series"]');
    if (seriesLabel) seriesLabel.textContent = spec.series;
    const s3 = el('[data-el="graph-series3"]');
    if (s3) {
      s3.textContent = spec.series3?.label || "";
      s3.style.setProperty("--c", spec.series3?.color || "transparent");
      s3.hidden = !spec.series3;
    }
    const s2 = el('[data-el="graph-series2"]');
    if (s2) {
      const label = spec.series2?.label || spec.baselineLabel || "";
      s2.textContent = label;
      s2.style.setProperty("--c", spec.series2?.color || "rgba(220, 235, 245, 0.7)");
      s2.hidden = !label;
    }
  }

  function renderCanvas(canvas, spec, hoverIndex = null) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(120, canvas.clientWidth || canvas.width);
    const h = Math.max(72, canvas.clientHeight || canvas.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const big = w > 520;
    const padL = big ? 58 : 46;
    const padR = spec.series2?.ownAxis ? (big ? 54 : 40) : 10;
    const padT = 10;
    const padB = big ? 30 : 24;
    const font = big ? 12 : 10;
    ctx.font = `${font}px Inter, ui-sans-serif, system-ui, sans-serif`;
    ctx.fillStyle = "rgba(190, 220, 235, 0.72)";
    ctx.fillText("Time (h)", w / 2 - 18, h - 3);
    ctx.save();
    ctx.translate(font, h / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.fillText(spec.axis || "", 0, 0);
    ctx.restore();
    if (spec.empty || !spec.xs?.length) {
      ctx.fillStyle = "rgba(210, 230, 240, 0.8)";
      ctx.fillText(spec.note || "No series yet", padL, h / 2);
      canvas._spec = null;
      return;
    }
    const x0 = spec.xs[0] ?? 0;
    const x1 = Math.max(x0 + 0.25, spec.xEnd || spec.xs.at(-1) || 1);
    const vals = spec.ys.filter(Number.isFinite);
    if (Number.isFinite(spec.baseline)) vals.push(spec.baseline);
    if (spec.series2 && !spec.series2.ownAxis) vals.push(...spec.series2.ys.filter(Number.isFinite));
    if (spec.series3) vals.push(...spec.series3.ys.filter(Number.isFinite));
    let yMin = Math.min(...vals);
    let yMax = Math.max(...vals);
    if (spec.zeroBased) yMin = Math.min(0, yMin);
    const span = Math.max(spec.zeroBased ? 0.01 : 0.2, yMax - yMin);
    if (!spec.zeroBased) yMin -= span * 0.12;
    yMax += span * 0.12;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const xAt = (t) => padL + ((t - x0) / (x1 - x0)) * plotW;
    const yAt = (v) => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
    // Rain window
    if (Number.isFinite(spec.stormEnd)) {
      ctx.fillStyle = "rgba(90, 170, 220, 0.10)";
      ctx.fillRect(xAt(x0), padT, Math.max(0, xAt(spec.stormEnd) - xAt(x0)), plotH);
    }
    // Grid + ticks
    ctx.strokeStyle = "rgba(160, 210, 230, 0.14)";
    ctx.fillStyle = "rgba(190, 220, 235, 0.78)";
    ctx.lineWidth = 1;
    const dec = yMax - yMin >= 50 ? 0 : yMax - yMin >= 5 ? 1 : 2;
    for (let i = 0; i <= 4; i++) {
      const v = yMin + ((yMax - yMin) * i) / 4;
      const y = yAt(v);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.textAlign = "right";
      ctx.fillText(v.toFixed(dec), padL - 4, y + 3);
    }
    const tStep = x1 > 96 ? 24 : x1 > 48 ? 12 : x1 > 12 ? 6 : 2;
    ctx.textAlign = "center";
    for (let t = 0; t <= x1 + 1e-6; t += tStep) ctx.fillText(`${t}h`, xAt(t), h - padB + font + 2);
    ctx.textAlign = "left";
    // Baseline
    if (Number.isFinite(spec.baseline)) {
      ctx.strokeStyle = "rgba(220, 235, 245, 0.55)";
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, yAt(spec.baseline));
      ctx.lineTo(w - padR, yAt(spec.baseline));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Secondary series
    let y2At = null;
    if (spec.series2) {
      const s2 = spec.series2;
      if (s2.ownAxis) {
        const m2 = Math.max(0.01, ...s2.ys.filter(Number.isFinite)) * 1.1;
        y2At = (v) => padT + plotH - (v / m2) * plotH;
        ctx.fillStyle = s2.color;
        ctx.textAlign = "left";
        ctx.fillText(m2.toFixed(m2 >= 10 ? 0 : 1), w - padR + 4, padT + 8);
        ctx.fillText("0", w - padR + 4, padT + plotH);
      } else {
        y2At = yAt;
      }
      ctx.strokeStyle = s2.color;
      ctx.lineWidth = 1.4;
      ctx.setLineDash(s2.ownAxis ? [] : [6, 4]);
      ctx.beginPath();
      spec.xs.forEach((t, i) => (i ? ctx.lineTo(xAt(t), y2At(s2.ys[i])) : ctx.moveTo(xAt(t), y2At(s2.ys[i]))));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (spec.series3) {
      ctx.strokeStyle = spec.series3.color;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      spec.xs.forEach((t, i) => (i ? ctx.lineTo(xAt(t), yAt(spec.series3.ys[i])) : ctx.moveTo(xAt(t), yAt(spec.series3.ys[i]))));
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Main series with soft fill
    const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
    grad.addColorStop(0, `${spec.color}55`);
    grad.addColorStop(1, `${spec.color}05`);
    ctx.beginPath();
    spec.xs.forEach((t, i) => (i ? ctx.lineTo(xAt(t), yAt(spec.ys[i])) : ctx.moveTo(xAt(t), yAt(spec.ys[i]))));
    ctx.lineTo(xAt(spec.xs.at(-1)), padT + plotH);
    ctx.lineTo(xAt(spec.xs[0]), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.strokeStyle = spec.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    spec.xs.forEach((t, i) => (i ? ctx.lineTo(xAt(t), yAt(spec.ys[i])) : ctx.moveTo(xAt(t), yAt(spec.ys[i]))));
    ctx.stroke();
    // Peak
    let peakI = 0;
    spec.ys.forEach((value, index) => { if (value > spec.ys[peakI]) peakI = index; });
    ctx.fillStyle = "#ff6b6b";
    ctx.beginPath();
    ctx.arc(xAt(spec.xs[peakI]), yAt(spec.ys[peakI]), 3.6, 0, Math.PI * 2);
    ctx.fill();
    // Current time
    if (Number.isFinite(spec.tNow)) {
      ctx.strokeStyle = "rgba(255, 210, 100, 0.95)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(xAt(spec.tNow), padT);
      ctx.lineTo(xAt(spec.tNow), padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // Hover crosshair + highlighted point
    if (hoverIndex != null && spec.xs[hoverIndex] != null) {
      const hx = xAt(spec.xs[hoverIndex]);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.7)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hx, yAt(spec.ys[hoverIndex]), 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (spec.series2 && y2At) {
        ctx.fillStyle = spec.series2.color;
        ctx.beginPath();
        ctx.arc(hx, y2At(spec.series2.ys[hoverIndex]), 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    canvas._spec = { ...spec, xAt, yAt, unit: spec.unit };
  }

  function drawChart(snap) {
    const spec = collectSeries(snap);
    paintGraphChrome(spec);
    renderCanvas(chartCanvas, spec);
    const maxCanvas = graphModal.querySelector('[data-el="chart-max"]');
    if (maxCanvas && !graphModal.hidden) renderCanvas(maxCanvas, spec);
  }

  function hoverText(spec, i) {
    const f = (v, d = 2) => (Number.isFinite(Number(v)) ? Number(v).toFixed(d) : "—");
    const sg = (v, d) => (Number(v) >= 0 ? "+" : "") + f(v, d);
    if (spec.engine && spec.samples?.[i]) {
      const p = spec.samples[i];
      const t = Number(p.tHours) || 0;
      const hh = Math.floor(t + 1e-9);
      const mm = Math.round((t - hh) * 60);
      const when = spec.startedAt
        ? new Date(new Date(spec.startedAt).getTime() + t * 3600000).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
        : "Scenario time";
      const rows = ["<b>" + when + "</b>", "T+" + hh + ":" + String(mm).padStart(2, "0") + " · step " + p.step + " (1 min)"];
      const main = {
        stage: p.waterSurfaceElevationM != null ? "WSE: <b>" + f(p.waterSurfaceElevationM, 3) + " m</b>" : "Level vs live: <b>" + f(p.riseVsReferenceM, 3) + " m</b>",
        discharge: "River discharge: <b>" + f(p.Q_m3s, 1) + " m³/s</b>",
        rain: "Rain intensity: <b>" + f(p.rainMmHr, 2) + " mm/hr</b>",
        area: "Flooded area: <b>" + f(p.floodedAreaKm2, 3) + " km²</b>",
      }[chartMode];
      rows.push(main);
      rows.push("Rise vs pre-event: " + sg(p.deltaStageM, 3) + " m" + (chartMode === "stage" ? " · vs live " + sg(p.riseVsReferenceM, 3) + " m" : ""));
      if (chartMode === "discharge") rows.push("Upstream " + f(p.upstreamDischargeM3s, 1) + " · rain runoff " + f(p.runoffQ_m3s, 1) + " · inflow " + f(p.inflowQ_m3s, 1) + " m³/s");
      else rows.push("Discharge: " + f(p.Q_m3s, 1) + " m³/s");
      if (chartMode === "rain") rows.push("Accumulated: " + f(p.cumRainMm, 1) + " mm · effective " + f(p.cumExcessMm, 2) + " mm");
      else rows.push("Rain: " + f(p.rainMmHr, 2) + " mm/hr · total " + f(p.cumRainMm, 1) + " mm");
      if (chartMode === "area") rows.push("Max flood depth: " + f(p.maxFloodDepthM, 2) + " m · volume " + fmtVol(p.floodVolumeM3));
      else if (p.floodedAreaKm2 != null) rows.push("Flooded area: " + f(p.floodedAreaKm2, 3) + " km²");
      return rows.join("<br>");
    }
    const rows = [`<b>${f(spec.xs[i], 1)} h</b>`];
    if (chartMode === "stage") {
      rows.push(`${spec.series}: ${f(spec.ys[i])} m`);
      if (spec.rises) rows.push(`Rise: ${Number(spec.rises[i]) >= 0 ? "+" : ""}${f(spec.rises[i], 3)} m`);
    } else if (chartMode === "discharge") {
      rows.push(`River discharge: ${f(spec.ys[i], 1)} m³/s`);
      if (spec.series2) {
        rows.push(`Upstream inflow: ${f(spec.series2.ys[i], 1)} m³/s`);
        rows.push(`Rainfall runoff: ${f(spec.ys[i] - spec.series2.ys[i], 1)} m³/s`);
      }
    } else if (chartMode === "area") {
      rows.push(`Flooded area: ${f(spec.ys[i], 3)} km²`);
      if (spec.depths) rows.push(`Max flood depth: ${f(spec.depths[i])} m`);
    } else {
      rows.push(`Intensity: ${f(spec.ys[i])} mm/hr`);
      if (spec.series2) rows.push(`Accumulated: ${f(spec.series2.ys[i], 1)} mm`);
    }
    return rows.join("<br>");
  }

  function bindChartHover(canvas) {
    const tip = canvas.parentElement?.querySelector("[data-el='chart-tip']");
    if (!tip) return;
    canvas.addEventListener("mousemove", (event) => {
      const spec = canvas._spec;
      if (!spec?.xs?.length) {
        tip.hidden = true;
        return;
      }
      const x = event.clientX - canvas.getBoundingClientRect().left;
      let best = 0;
      let bestD = Infinity;
      spec.xs.forEach((t, index) => {
        const d = Math.abs(spec.xAt(t) - x);
        if (d < bestD) { bestD = d; best = index; }
      });
      renderCanvas(canvas, spec, best);
      tip.hidden = false;
      tip.innerHTML = hoverText(spec, best);
      const px = spec.xAt(spec.xs[best]);
      tip.style.left = `${Math.max(60, Math.min(canvas.clientWidth - 60, px))}px`;
    });
    canvas.addEventListener("mouseleave", () => {
      tip.hidden = true;
      if (canvas._spec) renderCanvas(canvas, canvas._spec);
    });
  }

  function persist(snap) {
    state.rainfallSim = {
      id: simId,
      status,
      phase,
      series: series || (snap ? { samples: snap.series, meta: snap.meta } : null),
      lastSnap: snap || null,
      depthMm: depthMm(),
      durationHours: durationHours(),
      simulationPeriodHours: simulationPeriodHours(),
      distribution: distribution(),
      baseflowM3s: sourceBaseflow(),
      areaHistory,
      chartMode,
      playbackMult,
    };
    syncLabels();
  }

  async function tick() {
    if (!simId || status === SIM_STATUSES.READY) return;
    const run = generation;
    try {
      const snap = await getRainfallStatus(simId);
      if (run !== generation) return;
      status = snap.status;
      phase = snap.phase || phase;
      setStatus(status, phase);
      series = { samples: snap.series, meta: snap.meta };
      applyMetrics(snap.current, snap);
      const done = status === SIM_STATUSES.COMPLETED;
      await applyRiver(snap.current, snap, { settled: done });
      drawChart(snap);
      persist(snap);
      scheduleFloodAreaSample();
      if (status === SIM_STATUSES.RUNNING) {
        raf = requestAnimationFrame(() => void tick());
      } else {
        raf = 0;
        if (done && snap.current) {
          window.__MM_SCENE__?.rainfallSimParticles?.setFromIntensity?.(0);
          window.__MM_SCENE__?.settleHydrologySimulation?.();
        }
      }
    } catch (err) {
      console.warn("[rainfall-sim]", err);
      raf = 0;
    }
  }

  function stopLoop() {
    generation += 1;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  function restoreDockedGraph() {
    if (!graphModal.hidden) graphModal.hidden = true;
    requestAnimationFrame(() => {
      drawChart(state.rainfallSim?.lastSnap || null);
    });
  }

  function syncExpandButton() {
    const btn = el('[data-act="expand"]');
    if (!btn) return;
    const expanded = dock.classList.contains("is-expanded");
    btn.setAttribute("aria-label", expanded ? "Minimize rainfall simulation" : "Expand rainfall simulation");
    btn.title = expanded ? "Minimize rainfall simulation" : "Expand rainfall simulation";
    btn.classList.toggle("is-expanded", expanded);
    btn.innerHTML = `${lucideHtml(expanded ? Minimize2 : Maximize2, { size: 13 })}<span data-el="expand-label">${expanded ? "Minimize" : "Expand"}</span>`;
  }

  function setPanelExpanded(expanded) {
    const on = !!expanded;
    dock.classList.toggle("is-expanded", on);
    panel.classList.toggle("is-expanded", on);
    root.classList.toggle("rainfall-sim-expanded", on);
    // Clear dock offsets so fullscreen CSS can own the whole rainfall screen.
    dock.style.top = "";
    dock.style.left = "";
    dock.style.right = "";
    dock.style.bottom = "";
    dock.style.width = "";
    dock.classList.remove("is-beside-flood");
    syncExpandButton();
    if (!on) restoreDockedGraph();
    else {
      graphModal.hidden = true;
      // Wait for the no-scroll grid layout to settle, then paint the docked graph at full size.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => drawChart(state.rainfallSim?.lastSnap || null));
      });
    }
    placeRelativeToFlood();
  }

  async function onStart() {
    // Keep the hydrograph in its docked panel position when a run starts.
    restoreDockedGraph();
    stopLoop();
    try {
      const snap = await startRainfallSimulation({
        depthMm: depthMm(),
        durationHours: durationHours(),
        simulationPeriodHours: simulationPeriodHours(),
        distribution: distribution(),
        playbackSpeed: playbackMult,
        ...hydraulicInputs(),
      });
      simId = snap.simulation_id;
      areaHistory = [];
      series = { samples: snap.series, meta: snap.meta };
      setStatus(SIM_STATUSES.RUNNING, snap.phase || PHASE_STATUSES.RAINING);
      syncTimeline(snap);
      applyMetrics(snap.current, snap);
      window.__MM_SCENE__?.rainfallSimParticles?.clear?.();
      await applyRiver(snap.current, snap);
      drawChart(snap);
      persist(snap);
      scheduleFloodAreaSample();
      raf = requestAnimationFrame(() => void tick());
    } catch (err) {
      console.warn("[rainfall-sim] start failed", err);
      setStatus(SIM_STATUSES.READY, PHASE_STATUSES.READY);
    }
  }

  async function onPause() {
    if (!simId) return;
    const snap = await pauseRainfallSimulation(simId);
    stopLoop();
    setStatus(snap.status, snap.phase);
    syncTimeline(snap);
    applyMetrics(snap.current, snap);
    drawChart(snap);
    persist(snap);
    window.__MM_SCENE__?.rainfallSimParticles?.setPaused?.(true);
  }

  async function onResume() {
    if (!simId) return;
    window.__MM_SCENE__?.rainfallSimParticles?.setPaused?.(false);
    const snap = await resumeRainfallSimulation(simId);
    setStatus(snap.status, snap.phase);
    syncTimeline(snap);
    persist(snap);
    raf = requestAnimationFrame(() => void tick());
  }

  async function onReset() {
    stopLoop();
    if (simId) {
      try {
        await resetRainfallSimulation(simId);
      } catch {
        /* ignore */
      }
    }
    simId = null;
    series = null;
    areaHistory = [];
    phase = PHASE_STATUSES.READY;
    setStatus(SIM_STATUSES.READY, PHASE_STATUSES.READY);
    timeline.hidden = true;
    persist(null);
    if (areaSampleFrame) cancelAnimationFrame(areaSampleFrame);
    areaSampleFrame = 0;
    resetScenarioAdjustments();
    window.__MM_SCENE__?.riverRain?.setPaused?.(false);
    window.__MM_SCENE__?.riverRain?.setIntensity?.(null);
    window.__MM_SCENE__?.rainfallSimParticles?.setPaused?.(false);
    window.__MM_SCENE__?.rainfallSimParticles?.clear?.();
    applyMetrics(null, null);
    setMetric("peakDs", "—");
    drawChart(null);
    persist(null);
  }

  async function applySpeed(mult) {
    playbackMult = Math.max(0.1, Math.min(120, Number(mult) || 1));
    syncSpeedButtons();
    if (simId && status !== SIM_STATUSES.READY) {
      try {
        const snap = await setRainfallPlaybackSpeed(simId, playbackMult);
        setStatus(snap.status, snap.phase);
        persist(snap);
      } catch (err) {
        console.warn("[rainfall-sim] speed", err);
      }
    }
    if (state.rainfallSim) state.rainfallSim.playbackMult = playbackMult;
  }

  let updateTimer = 0;
  function onParamsChanged() {
    syncLabels();
    if (simId && status !== SIM_STATUSES.READY) {
      areaHistory = [];
      if (areaSampleFrame) cancelAnimationFrame(areaSampleFrame);
      areaSampleFrame = 0;
    }
    clearTimeout(updateTimer);
    updateTimer = window.setTimeout(async () => {
      if (simId && status !== SIM_STATUSES.READY) {
        try {
          const snap = await updateRainfallSimulation(simId, {
            depthMm: depthMm(),
            durationHours: durationHours(),
            simulationPeriodHours: simulationPeriodHours(),
            distribution: distribution(),
            playbackSpeed: playbackMult,
            ...hydraulicInputs(),
          });
          series = { samples: snap.series, meta: snap.meta };
          setStatus(snap.status, snap.phase);
          syncTimeline(snap);
          applyMetrics(snap.current, snap);
          drawChart(snap);
          persist(snap);
          await applyRiver(snap.current, snap);
          return;
        } catch (err) {
          console.warn("[rainfall-sim] update", err);
        }
      }
      series = previewSeries({
        depthMm: depthMm(),
        durationHours: durationHours(),
        simulationPeriodHours: simulationPeriodHours(),
        distribution: distribution(),
        ...hydraulicInputs(),
      });
      drawChart(null);
      // Preview peak from THIS rainfall only — never leave a stale max from another run
      const pDs = series?.meta?.totals?.peakDeltaStageM;
      setMetric(
        "peakDs",
        pDs != null ? `${Number(pDs) >= 0 ? "+" : ""}${Number(pDs).toFixed(3)} m` : "—",
      );
      const s0 = series?.samples?.[0];
      applyMetrics(s0, {
        result: {
          current_stage_rise_m: s0?.deltaStageM ?? 0,
          maximum_stage_rise_m: pDs ?? 0,
          current_volume_m3: s0?.volumeM3 ?? null,
          additional_volume_m3: s0?.volumeExtraM3 ?? null,
          affected_length_km: s0?.affectedLengthKm ?? null,
        },
        meta: series?.meta,
      });
    }, 120);
  }

  depthInput.addEventListener("input", onParamsChanged);
  intensityInput.addEventListener("input", () => {
    const depth = Math.min(800, Math.max(0, Number(intensityInput.value) * durationHours()));
    depthInput.value = String(depth);
    onParamsChanged();
  });
  durInput.addEventListener("change", onParamsChanged);
  upstreamInput.addEventListener("input", onParamsChanged);

  async function seekTo(tHours) {
    if (!simId) return;
    stopLoop();
    try {
      const snap = await seekRainfallSimulation(simId, tHours);
      series = { samples: snap.series, meta: snap.meta };
      setStatus(snap.status, snap.phase);
      applyMetrics(snap.current, snap);
      drawChart(snap);
      await applyRiver(snap.current, snap);
      persist(snap);
      scheduleFloodAreaSample();
      syncTimeline(snap);
    } catch (err) {
      console.warn("[rainfall-sim] seek", err);
    }
  }

  async function stepBy(direction) {
    if (!simId) return;
    stopLoop();
    try {
      const snap = await stepRainfallSimulation(simId, direction);
      series = { samples: snap.series, meta: snap.meta };
      setStatus(snap.status, snap.phase);
      applyMetrics(snap.current, snap);
      drawChart(snap);
      await applyRiver(snap.current, snap);
      persist(snap);
      scheduleFloodAreaSample();
      syncTimeline(snap);
    } catch (err) {
      console.warn("[rainfall-sim] timestep", err);
    }
  }

  timelineRange.addEventListener("input", () => void seekTo(Number(timelineRange.value)));
  panel.querySelectorAll("[data-threshold]").forEach((input) => {
    input.addEventListener("input", () => paintFloodStatus(state.coupledScenario || composeCoupled()));
  });
  timeline.addEventListener("click", (event) => {
    const button = event.target.closest("[data-timeline-step]");
    if (button) void stepBy(Number(button.getAttribute("data-timeline-step")));
  });

  function syncChartTabs() {
    all("[data-chart]").forEach((button) => {
      button.classList.toggle("is-active", button.getAttribute("data-chart") === chartMode);
    });
  }

  /**
   * Flood view (toolbar Flood button): flood metrics + Flooded Area graph, inputs folded away.
   * Simulation state, inputs and playback are untouched.
   */
  let chartBeforeFlood = null;
  function setFloodView(on) {
    const next = !!on;
    if (next === panel.classList.contains("is-flood-view")) return;
    panel.classList.toggle("is-flood-view", next);
    if (next) {
      chartBeforeFlood = chartMode;
      chartMode = "area";
    } else if (chartBeforeFlood) {
      chartMode = chartBeforeFlood;
      chartBeforeFlood = null;
    }
    if (state.rainfallSim) state.rainfallSim.chartMode = chartMode;
    syncChartTabs();
    drawChart(state.rainfallSim?.lastSnap || null);
  }

  function exportChart() {
    const canvas = graphModal.hidden ? chartCanvas : graphModal.querySelector('[data-el="chart-max"]');
    if (!canvas) return;
    const link = document.createElement("a");
    link.href = canvas.toDataURL("image/png");
    link.download = `mithi-${chartMode}.png`;
    link.click();
  }

  bindChartHover(chartCanvas);
  bindChartHover(graphModal.querySelector('[data-el="chart-max"]'));
  graphModal.addEventListener("click", (event) => {
    if (event.target === graphModal || event.target.closest("[data-act='close-graph']")) {
      restoreDockedGraph();
      return;
    }
    const chart = event.target.closest("[data-chart]");
    if (chart) {
      chartMode = chart.getAttribute("data-chart");
      syncChartTabs();
      drawChart(state.rainfallSim?.lastSnap || null);
      if (state.rainfallSim) state.rainfallSim.chartMode = chartMode;
      return;
    }
    if (event.target.closest("[data-act='export']")) exportChart();
  });

  const hooks = { onClose: null };

  function selectRainMode(id) {
    panel.querySelectorAll("[data-rain-sim]").forEach((b) => {
      b.classList.toggle("is-on", b.getAttribute("data-rain-sim") === id);
    });
  }

  panel.addEventListener("click", (e) => {
    const modeBtn = e.target.closest("[data-rain-sim]");
    if (modeBtn) {
      const mode = modeBtn.getAttribute("data-rain-sim");
      selectRainMode(mode);
      if (mode === "hydrology") document.querySelector("[data-hydrology-panel]")?.click();
      else if (mode === "hydrograph" || mode === "discharge") {
        document.querySelector(`[data-simulation="${mode}"]`)?.click();
      }
      return;
    }
    const btn = e.target.closest("[data-act],[data-chart],[data-speed]");
    if (!btn) return;
    const speed = btn.getAttribute("data-speed");
    if (speed != null) {
      void applySpeed(speed);
      return;
    }
    const chart = btn.getAttribute("data-chart");
    if (chart) {
      chartMode = chart;
      syncChartTabs();
      drawChart(state.rainfallSim?.lastSnap || null);
      if (state.rainfallSim) state.rainfallSim.chartMode = chartMode;
      return;
    }
    const act = btn.getAttribute("data-act");
    if (act === "close") {
      hide();
      hooks.onClose?.();
      return;
    }
    if (act === "expand") {
      setPanelExpanded(!dock.classList.contains("is-expanded"));
      return;
    }
    if (act === "maximize") {
      graphModal.hidden = false;
      syncChartTabs();
      drawChart(state.rainfallSim?.lastSnap || null);
      return;
    }
    if (act === "export") {
      exportChart();
      return;
    }
    if (act === "close-graph") {
      restoreDockedGraph();
      return;
    }
    if (act === "start") void onStart();
    if (act === "pause") void onPause();
    if (act === "resume") void onResume();
    if (act === "reset") void onReset();
  });

  function placeRelativeToFlood() {
    if (dock.classList.contains("is-expanded")) {
      dock.style.top = "";
      dock.style.left = "";
      dock.style.right = "";
      dock.style.bottom = "";
      dock.style.width = "";
      dock.classList.remove("is-beside-flood");
      timeline.style.left = "";
      return;
    }
    // Flood open too: sit BESIDE the flood dock at full height (stacking below it left no room —
    // the flood dock is a full-height column), and start the timeline after the panel.
    const flood = document.getElementById("flood-left-dock");
    if (flood && !flood.hidden && state.showFloodBar) {
      let right = 0;
      for (const child of flood.children) {
        if (child.hidden) continue;
        const r = child.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) right = Math.max(right, r.right);
      }
      if (!right) right = flood.getBoundingClientRect().right;
      dock.style.top = "";
      dock.style.left = `${Math.round(right + 12)}px`;
      dock.classList.add("is-beside-flood");
      requestAnimationFrame(() => {
        const d = dock.getBoundingClientRect();
        timeline.style.left = d.width ? `${Math.round(d.right + 14)}px` : "";
      });
    } else {
      dock.style.top = "";
      dock.style.left = "";
      dock.classList.remove("is-beside-flood");
      timeline.style.left = "";
    }
  }

  window.addEventListener("resize", () => {
    if (!dock.hidden) placeRelativeToFlood();
  });

  function show() {
    dock.hidden = false;
    state.showRainfallBar = true;
    root.classList.add("rainfall-sim-open");
    placeRelativeToFlood();
    syncLabels();
    syncSpeedButtons();
    syncChartTabs();
    if (state.rainfallSim?.id) {
      simId = state.rainfallSim.id;
      status = state.rainfallSim.status || SIM_STATUSES.READY;
      phase = state.rainfallSim.phase || PHASE_STATUSES.READY;
      series = state.rainfallSim.series;
      playbackMult = state.rainfallSim.playbackMult || 1;
      if (state.rainfallSim.depthMm != null) depthInput.value = String(state.rainfallSim.depthMm);
      if (state.rainfallSim.durationHours != null) durInput.value = String(state.rainfallSim.durationHours);
      if (state.rainfallSim.baseflowM3s != null) upstreamInput.value = String(state.rainfallSim.baseflowM3s);
      chartMode = state.rainfallSim.chartMode || "stage";
      syncChartTabs();
      syncLabels();
      syncSpeedButtons();
      setStatus(status, phase);
      syncTimeline(state.rainfallSim.lastSnap);
      if (state.rainfallSim.lastSnap) {
        applyMetrics(state.rainfallSim.lastSnap.current, state.rainfallSim.lastSnap);
        drawChart(state.rainfallSim.lastSnap);
      } else drawChart(null);
      if (status === SIM_STATUSES.RUNNING && !raf) {
        raf = requestAnimationFrame(() => void tick());
      }
    } else {
      setStatus(SIM_STATUSES.READY, PHASE_STATUSES.READY);
      onParamsChanged();
    }
    requestAnimationFrame(() => {
      if (!dock.hidden) drawChart(state.rainfallSim?.lastSnap || null);
    });
  }

  function hide() {
    setPanelExpanded(false);
    dock.hidden = true;
    timeline.hidden = true;
    graphModal.hidden = true;
    state.showRainfallBar = false;
    root.classList.remove("rainfall-sim-open");
  }

  function isOpen() {
    return !dock.hidden;
  }

  document.addEventListener("hydrology-panel-toggle", (e) => {
    const open = !!e.detail?.open;
    const current = panel.querySelector("[data-rain-sim].is-on")?.getAttribute("data-rain-sim");
    if (open) selectRainMode("hydrology");
    else if (current === "hydrology") selectRainMode("rainfall");
  });
  document.addEventListener("coupled-scenario-change", (e) => {
    paintView(e.detail);
    drawChart(state.rainfallSim?.lastSnap || null);
  });
  document.addEventListener("river-fill-tick", () => {
    paintView(state.coupledScenario || composeCoupled());
    drawChart(state.rainfallSim?.lastSnap || null);
  });
  document.addEventListener("coupled-scenario-full-reset", () => { void onReset(); });
  window.addEventListener("resize", () => {
    placeRelativeToFlood();
    if (!dock.hidden) drawChart(state.rainfallSim?.lastSnap || null);
  });
  syncLabels();
  syncSpeedButtons();
  setStatus(SIM_STATUSES.READY, PHASE_STATUSES.READY);
  onParamsChanged();

  return {
    dock,
    panel,
    show,
    hide,
    isOpen,
    placeRelativeToFlood,
    setFloodView,
    set onClose(fn) {
      hooks.onClose = fn;
    },
  };
}
