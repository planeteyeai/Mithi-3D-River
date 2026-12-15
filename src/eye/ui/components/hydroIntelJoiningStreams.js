/**
 * Hydro-intel Joining Streams board — /streams charts inside Mithi Charts.
 * Point-wise discharge (10 m), hover, card min/max, Main/Branch BOD·COD, Live/Historic clock.
 */
import { attachChartHover } from "../chartHover.js";
import {
  fetchNadiTwinStreams,
  fetchNadiTwinStreamLive,
  fetchNadiTwinStreamProfile,
  fetchNadiTwinStreamSeries,
} from "../../services/hydrology/naditwinApi.js";
import {
  ensureStreamsBodCod,
  streamBodCodFor,
  streamBodCodOriginal,
  streamBodCodAtPoint,
  fmtMgL,
} from "../../data/streamsBodCod.js";
import { state } from "../../state.js";

const STREAM_COL = [
  "#00e5ff", "#ffd600", "#76ff03", "#ff4081", "#ffab40",
  "#e040fb", "#40c4ff", "#69f0ae", "#ff6e40", "#eeff41", "#b388ff",
];

const C = {
  observed: "#9fe7f6",
  forecast: "#c4b5fd",
  rain: "#5dcea0",
  peak: "#E8A13D",
  muted: "rgba(190, 220, 230, 0.72)",
  grid: "rgba(180, 220, 230, 0.12)",
  axis: "rgba(180, 220, 230, 0.45)",
  ink: "#dff8ff",
};

const HYD_WINDOWS = [
  { value: "24", hours: 24, fh: 24, label: "past 1 day + 24 h forecast" },
  { value: "72", hours: 72, fh: 24, label: "past 72 h + 24 h forecast" },
  { value: "168", hours: 168, fh: 72, label: "past 7 days + 72 h forecast" },
  { value: "720", hours: 720, fh: 72, label: "past 30 days + 72 h forecast" },
  { value: "2160", hours: 2160, fh: 72, label: "past 90 days + 72 h forecast" },
  { value: "8760", hours: 8760, fh: 72, label: "past 1 year + 72 h forecast" },
];

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fq(v) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  const n = Number(v);
  return n >= 10 ? n.toFixed(2) : n.toFixed(3);
}

function fmm(v) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  return Number(v).toFixed(1);
}

function km(m) {
  if (!Number.isFinite(Number(m))) return "—";
  return `${(Number(m) / 1000).toFixed(3)} km`;
}

const BRANCH_ACCENT = ["#38bdf8", "#f0c14a", "#e879f9", "#34d399", "#fb923c"];

function ensureStyles() {
  let s = document.getElementById("hip-js-styles");
  if (!s) {
    s = document.createElement("style");
    s.id = "hip-js-styles";
    document.head.appendChild(s);
  }
  s.textContent = `
.hip-joining-streams {
  position: absolute; inset: 0; z-index: 40;
  display: flex; flex-direction: column;
  background:
    radial-gradient(1200px 480px at 12% -10%, rgba(56, 189, 248, 0.12), transparent 55%),
    radial-gradient(900px 420px at 88% 0%, rgba(240, 193, 74, 0.06), transparent 50%),
    rgba(6, 12, 20, 0.97);
  overflow: hidden;
  color: #e8f6fb;
  font-family: var(--font-ui);
}
.hip-joining-streams[hidden] { display: none !important; }
.hip-js-panel {
  flex: 1; min-height: 0; display: flex; flex-direction: column;
  padding: 0 0 14px; gap: 10px; overflow: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.hip-js-panel::-webkit-scrollbar { display: none; width: 0; height: 0; }
.hip-js-topbar {
  display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap;
  align-items: center;
  padding: 12px 16px;
  border-bottom: 1px solid var(--gis-glass-border, rgba(180, 210, 230, 0.28));
  background: rgba(6, 12, 20, 0.88);
  backdrop-filter: blur(var(--gis-glass-blur, 18px));
}
.hip-js-brand {
  display: flex; flex-direction: column; gap: 2px; min-width: 0;
}
.hip-js-title {
  font-size: 18px; font-weight: 800; color: #fff; letter-spacing: 0.08em;
}
.hip-js-sub {
  font-size: 11px; color: rgba(190, 220, 230, 0.78); font-weight: 600;
}
.hip-js-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.hip-js-btn {
  appearance: none; border: 1px solid rgba(255,255,255,0.2);
  background: rgba(12, 20, 32, 0.72); color: #e8f6fb;
  padding: 8px 12px; font: 700 11px/1 var(--font-ui); letter-spacing: 0.04em;
  cursor: pointer; border-radius: 0;
}
.hip-js-btn:hover { border-color: var(--gis-accent-cyan-soft, rgba(56,189,248,0.55)); color: #7dd3fc; }
.hip-js-btn--primary {
  background: rgba(56, 189, 248, 0.22);
  border-color: rgba(125, 211, 252, 0.55);
  color: #dff8ff;
}
.hip-js-body { padding: 0 14px; display: flex; flex-direction: column; gap: 10px; }
.hip-js-block {
  border: 1px solid var(--gis-glass-border, rgba(180, 210, 230, 0.22));
  background: var(--gis-glass-deep, rgba(6, 12, 20, 0.55));
  backdrop-filter: blur(12px);
  padding: 12px 14px;
}
.hip-js-block__title {
  margin: 0 0 10px; font-size: 13px; font-weight: 800; color: #dff8ff;
  letter-spacing: 0.02em;
}
.hip-js-stream-list {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 8px;
}
.hip-js-sbtn {
  appearance: none; text-align: left; cursor: pointer; border-radius: 0;
  border: 1px solid rgba(255,255,255,0.14);
  background: rgba(10, 18, 28, 0.55);
  color: #e8f6fb; padding: 10px 12px;
  display: flex; flex-direction: column; gap: 5px;
  transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease;
}
.hip-js-sbtn b { font-size: 12px; font-weight: 800; line-height: 1.3; }
.hip-js-sbtn span { font-size: 10px; color: rgba(190, 220, 230, 0.75); line-height: 1.35; }
.hip-js-sbtn:hover { border-color: rgba(135, 220, 255, 0.45); background: rgba(16, 28, 40, 0.72); }
.hip-js-sbtn.on {
  background: rgba(14, 36, 54, 0.92);
  border-color: rgba(125, 211, 252, 0.75);
  box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.28), 0 0 18px rgba(56, 189, 248, 0.14);
  color: #fff;
}
.hip-js-sbtn.on span { color: rgba(210, 235, 245, 0.88); }
.hip-js-sbtn .hip-js-dot {
  width: 8px; height: 8px; border-radius: 0; display: inline-block; margin-right: 7px;
  vertical-align: middle; box-shadow: 0 0 8px currentColor;
}
.hip-js-section-row {
  display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px;
}
.hip-js-chip {
  appearance: none; border: 1px solid rgba(255,255,255,0.16);
  background: rgba(12, 20, 32, 0.65); color: #e8f6fb;
  padding: 7px 11px; font: 700 10px/1.25 var(--font-ui); cursor: pointer; border-radius: 999px;
}
.hip-js-chip.on {
  background: rgba(56, 189, 248, 0.28);
  border-color: rgba(125, 211, 252, 0.75);
  color: #dff8ff;
  box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.2);
}
.hip-js-control {
  display: flex; flex-wrap: wrap; gap: 12px; align-items: center;
  justify-content: space-between;
}
.hip-js-mode-toggle {
  display: inline-flex; gap: 0; border: 1px solid rgba(255,255,255,0.16);
  background: rgba(8, 16, 26, 0.7); padding: 3px;
}
.hip-js-mode-toggle .hip-js-chip {
  border: 0; border-radius: 0; background: transparent; padding: 7px 12px;
}
.hip-js-mode-toggle .hip-js-chip.on[data-mode="live"] {
  background: rgba(52, 211, 153, 0.22);
  color: #bbf7d0;
  box-shadow: inset 0 0 0 1px rgba(52, 211, 153, 0.45);
}
.hip-js-mode-toggle .hip-js-chip.on[data-mode="historic"] {
  background: rgba(56, 189, 248, 0.22);
  color: #dff8ff;
  box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.4);
}
.hip-js-live-dot {
  display: inline-block; width: 7px; height: 7px; margin-right: 6px;
  border-radius: 50%; background: #34d399; box-shadow: 0 0 8px #34d399;
  vertical-align: middle;
}
.hip-js-clock {
  font-size: 11px; color: rgba(190, 220, 230, 0.82); font-weight: 600;
}
.hip-js-clock b { color: #fff; font-weight: 800; }
.hip-js-hist {
  display: flex; flex-wrap: wrap; gap: 8px; align-items: center;
}
.hip-js-hist input, .hip-js-hist select, .hip-js-card__head select {
  appearance: none; border: 1px solid rgba(255,255,255,0.16);
  background: rgba(12, 20, 32, 0.7); color: #e8f6fb;
  padding: 6px 8px; font: 600 11px/1.2 var(--font-ui); border-radius: 0;
}
.hip-js-hist input[type="date"] {
  background: #ffffff;
  color: #0b1420;
  border: 1px solid rgba(255, 255, 255, 0.55);
  color-scheme: light;
}
.hip-js-hist input[type="date"]::-webkit-calendar-picker-indicator {
  opacity: 0.8;
  cursor: pointer;
}
.hip-js-step {
  display: inline-flex; align-items: center; gap: 0;
  border: 1px solid rgba(255,255,255,0.18);
  background: rgba(10, 22, 34, 0.85);
}
.hip-js-step span {
  padding: 0 10px; font: 700 10px/1 var(--font-ui); letter-spacing: 0.06em;
  text-transform: uppercase; color: rgba(190, 220, 230, 0.75);
}
.hip-js-step button {
  appearance: none; width: 30px; height: 30px; border: 0;
  background: rgba(56, 189, 248, 0.12); color: #e8f6fb;
  font: 800 14px/1 var(--font-ui); cursor: pointer;
}
.hip-js-step button:hover { background: rgba(56, 189, 248, 0.28); color: #7dd3fc; }
.hip-js-step input {
  width: 42px; text-align: center; border: 0; border-left: 1px solid rgba(255,255,255,0.12);
  border-right: 1px solid rgba(255,255,255,0.12);
  background: rgba(255,255,255,0.06); color: #fff;
  font: 700 12px/1.2 var(--font-ui); padding: 7px 4px;
}
.hip-js-kpis {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px;
}
.hip-js-kpi {
  border: 1px solid rgba(255,255,255,0.12);
  background: rgba(10, 18, 28, 0.62);
  padding: 12px 12px 11px; border-radius: 0;
}
.hip-js-kpi label {
  display: block; font-size: 10px; font-weight: 700; letter-spacing: 0.02em;
  color: rgba(190, 220, 230, 0.72); margin-bottom: 6px;
}
.hip-js-kpi b {
  font-size: 20px; color: #fff; font-variant-numeric: tabular-nums; font-weight: 800;
  letter-spacing: -0.01em;
}
.hip-js-kpi small { display: block; margin-top: 5px; font-size: 10px; color: rgba(190, 220, 230, 0.62); }
.hip-js-meta {
  font-size: 11px; color: rgba(190, 220, 230, 0.78); line-height: 1.45;
}
.hip-js-meta .badge {
  display: inline-block; margin-left: 8px; padding: 2px 7px;
  border: 1px solid rgba(125, 211, 252, 0.4); color: #9fe7f6; font-size: 10px; font-weight: 700;
}
.hip-js-branch-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 8px;
}
.hip-js-branch {
  appearance: none; text-align: left; width: 100%;
  border: 1px solid rgba(255,255,255,0.14);
  border-left-width: 3px;
  background: rgba(10, 18, 28, 0.62);
  padding: 11px 12px; cursor: pointer; border-radius: 0; color: inherit;
}
.hip-js-branch.on {
  background: rgba(14, 32, 48, 0.88);
  box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.22);
}
.hip-js-branch h4 {
  margin: 0 0 4px; font-size: 12px; font-weight: 800; color: #dff8ff;
}
.hip-js-branch .hip-js-branch-sub {
  font-size: 10px; color: rgba(190, 220, 230, 0.7); margin-bottom: 6px; line-height: 1.35;
}
.hip-js-branch .row {
  display: flex; justify-content: space-between; gap: 8px;
  font-size: 11px; color: rgba(190, 220, 230, 0.85); margin-top: 3px;
}
.hip-js-branch .row b { color: #fff; font-variant-numeric: tabular-nums; }
.hip-js-twin {
  display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between;
}
.hip-js-twin p {
  margin: 0; font-size: 11px; color: rgba(190, 220, 230, 0.78); line-height: 1.45; max-width: 640px;
}
.hip-js-charts {
  display: grid; grid-template-columns: 1fr; gap: 12px;
}
@media (min-width: 1100px) {
  .hip-js-charts { grid-template-columns: 1fr 1fr; }
}
.hip-js-card {
  border: 1px solid var(--gis-glass-border, rgba(180, 210, 230, 0.22));
  background: rgba(8, 16, 26, 0.78);
  padding: 12px 14px 14px; border-radius: 0; min-width: 0;
}
.hip-js-card__head {
  display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  align-items: center; margin-bottom: 10px;
}
.hip-js-card__head h3 {
  margin: 0; font-size: 12px; font-weight: 800; color: #dff8ff; letter-spacing: 0.02em;
}
.hip-js-svg-wrap { position: relative; width: 100%; overflow: hidden; }
.hip-js-svg-wrap svg { display: block; width: 100%; height: auto; }
.hip-js-note { font-size: 10px; color: rgba(190, 220, 230, 0.65); margin-top: 8px; }
.hip-js-err { color: #ff8f8f; font-size: 12px; font-weight: 700; }
.hip-js-empty { padding: 24px; text-align: center; color: rgba(190, 220, 230, 0.7); }
.hip-js-card-actions { display: inline-flex; gap: 4px; align-items: center; }
.hip-js-minmax {
  appearance: none; width: 28px; height: 26px; padding: 0;
  border: 1px solid rgba(255,255,255,0.16);
  background: rgba(12, 20, 32, 0.7); color: #e8f6fb;
  font: 800 12px/1 var(--font-ui); cursor: pointer; border-radius: 0;
  display: inline-flex; align-items: center; justify-content: center;
}
.hip-js-minmax:hover { border-color: rgba(125, 211, 252, 0.55); color: #7dd3fc; }
.hip-js-minmax svg { display: block; }
.hip-js-card.is-minimized .hip-js-svg-wrap,
.hip-js-card.is-minimized .hip-js-note { display: none; }
.hip-js-card.is-minimized { padding-bottom: 10px; }
.hip-js-fs-backdrop {
  position: fixed; inset: 0; z-index: 70;
  background: rgba(2, 8, 16, 0.72);
  border: 0; padding: 0; cursor: pointer;
}
.hip-js-fs-backdrop[hidden] { display: none !important; }
.hip-js-card.is-maximized {
  position: fixed;
  inset: 18px;
  z-index: 75;
  display: flex;
  flex-direction: column;
  min-height: 0;
  width: auto;
  max-width: none;
  background: rgba(6, 12, 20, 0.98);
  border: 1px solid rgba(125, 211, 252, 0.4);
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.55);
  padding: 14px 16px 16px;
}
.hip-js-card.is-maximized .hip-js-card__head { margin-bottom: 12px; flex-shrink: 0; }
.hip-js-card.is-maximized .hip-js-svg-wrap {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: stretch;
}
.hip-js-card.is-maximized .hip-js-svg-wrap svg {
  width: 100%;
  height: 100%;
  min-height: min(68vh, 560px);
}
.hip-js-card.is-maximized .hip-js-note { flex-shrink: 0; }
.hip-joining-streams.is-chart-fs .hip-js-panel { overflow: hidden; }
.hip-joining-streams .chart-tip {
  background: rgba(8, 16, 26, 0.96) !important;
  border: 1px solid rgba(125, 211, 252, 0.35) !important;
  border-radius: 0 !important;
  color: #e8f6fb !important;
  box-shadow: 0 10px 24px rgba(0,0,0,0.45) !important;
}
.hip-joining-streams .chart-tip__row .lb { color: rgba(190, 220, 230, 0.75) !important; }
`;
}

function layout(opts = {}) {
  const padL = opts.padL ?? 52;
  const padR = opts.padR ?? 16;
  const padT = opts.padT ?? 18;
  const padB = opts.padB ?? 36;
  const W = opts.W ?? 640;
  const H = opts.H ?? 260;
  return { padL, padR, padT, padB, W, H, plotW: W - padL - padR, plotH: H - padT - padB };
}

function scaleLinear(domain, range) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0 || 1;
  return (v) => r0 + ((v - d0) / span) * (r1 - r0);
}

function svgPath(xs, ys, scX, scY) {
  if (!xs?.length) return "";
  let d = "";
  let penUp = true;
  for (let i = 0; i < xs.length; i++) {
    const y = ys[i];
    if (!Number.isFinite(y) || !Number.isFinite(xs[i])) { penUp = true; continue; }
    d += `${penUp ? "M" : "L"}${scX(xs[i]).toFixed(1)},${scY(y).toFixed(1)}`;
    penUp = false;
  }
  return d;
}

function yTicks(L, ticks, scY, decimals = 3) {
  return ticks.map((v) => {
    const py = scY(v).toFixed(1);
    return `
      <line x1="${L.padL - 4}" y1="${py}" x2="${L.padL + L.plotW}" y2="${py}" stroke="${C.grid}" stroke-dasharray="3,4"/>
      <text x="${L.padL - 6}" y="${parseFloat(py) + 3}" fill="${C.muted}" font-size="9" text-anchor="end">${v.toFixed(decimals)}</text>`;
  }).join("");
}

function axisFrame(L) {
  return `
    <line x1="${L.padL}" y1="${L.padT}" x2="${L.padL}" y2="${L.padT + L.plotH}" stroke="${C.axis}" stroke-width="1"/>
    <line x1="${L.padL}" y1="${L.padT + L.plotH}" x2="${L.padL + L.plotW}" y2="${L.padT + L.plotH}" stroke="${C.axis}" stroke-width="1"/>`;
}

function niceTicks(min, max, n = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (max <= min) max = min + 0.01;
  const step = (max - min) / n;
  return Array.from({ length: n + 1 }, (_, i) => min + i * step);
}

function streamNumberFromName(name) {
  const m = /upstream\s*0*(\d+)/i.exec(String(name || ""));
  return m ? Number(m[1]) : null;
}

/**
 * Enable joining-streams mode and select Upstream N on the 3D/2D twin.
 * Survives after the charts panel is closed.
 */
export function applyJoiningStreamToScene(streamMeta, opts = {}) {
  const name = streamMeta?.name || "";
  const n = streamNumberFromName(name) ?? (Number(streamMeta?.idx) + 1);
  const root = document.getElementById("ui-root");
  try {
    state.joiningStreamsMode = true;
    window.RiverEyeJoiningStreams?.setVisible?.(true);
    root?.classList.add("joining-streams-mode");
    window.__MM_SCENE__?.setJoiningStreams?.(true);
    // Prefer exact Upstream number match used by the twin nav.
    if (Number.isFinite(n)) {
      window.__MM_SCENE__?.selectJoiningStreamNumber?.(n);
      window.RiverEyeJoiningStreams?.refreshDischarge?.(n);
    } else if (name) {
      window.__MM_SCENE__?.selectJoiningStreamByName?.(name);
    }
    window.RiverEyeJoiningStreams?.refreshLiveBodCod?.();
    if (opts.focusCamera) {
      // number select already frames when focusCamera is true inside selectJoiningStreamNumber
    }
    document.dispatchEvent(new CustomEvent("joining-stream-charts-select", {
      detail: {
        idx: streamMeta?.idx ?? null,
        name,
        number: n,
        section: streamMeta?.section ?? null,
        source: opts.source || "hydro-intel-joining-streams",
      },
    }));
    return { ok: true, number: n, name };
  } catch (err) {
    console.warn("[joining-streams-charts] apply to scene failed", err);
    return { ok: false, error: err };
  }
}

/**
 * @param {HTMLElement} host — hydro-intel-panel
 * @param {{ onClose?: Function, onApplyToScene?: Function }} ctx
 */
export function mountJoiningStreamsBoard(host, ctx = {}) {
  ensureStyles();
  let open = false;
  let token = 0;
  let streams = [];
  let cur = 0;
  let section = "all";
  let hydWin = "72";
  let lastSelected = null;
  let mode = "live"; // live | historic
  let histDate = "";
  let histHour = "10";
  let lastSections = [];
  let lastLive = null;
  let lastProfile = null;
  /** @type {{ profile: boolean, hydro: boolean }} */
  let cardMinimized = { profile: false, hydro: false };
  /** @type {"profile"|"hydro"|null} */
  let cardMaximized = null;

  const ICON_EXPAND = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
  const ICON_COLLAPSE = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;

  let overlay = host.querySelector("#hip-joining-streams");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "hip-joining-streams";
    overlay.className = "hip-joining-streams";
    overlay.hidden = true;
    host.appendChild(overlay);
  }

  function rememberSelection() {
    const s = streams[cur];
    if (!s) return;
    lastSelected = {
      idx: s.idx ?? cur,
      name: s.name,
      number: streamNumberFromName(s.name) ?? (Number(s.idx) + 1),
      section,
    };
  }

  function historicAtIso() {
    if (mode !== "historic" || !histDate) return null;
    const hh = String(histHour || "10").padStart(2, "0");
    return `${histDate}T${hh}:00:00+05:30`;
  }

  function applySectionToTwin(focusCamera = false) {
    const s = streams[cur];
    const n = streamNumberFromName(s?.name) ?? (Number(s?.idx) + 1);
    if (!Number.isFinite(n)) return;
    window.__MM_SCENE__?.selectJoiningStreamSection?.(n, section, {
      focusCamera,
      source: "joining-charts-section",
    });
    document.dispatchEvent(
      new CustomEvent("joining-stream-section", {
        detail: { number: n, section, name: s?.name || "", source: "charts" },
      }),
    );
  }

  function branchWqForStream(streamName, sectionMeta) {
    const upstreamLabel = `Upstream ${String((streams[cur]?.idx ?? cur) + 1).padStart(2, "0")}`;
    const base =
      streamBodCodFor(streamName) ||
      streamBodCodOriginal(streamName) ||
      streamBodCodFor(upstreamLabel) ||
      {};
    // Per-branch sample from twin geometry tip/mid (Main + Branch 1 + Branch 2).
    const n = streamNumberFromName(streamName) ?? (Number(streams[cur]?.idx) + 1);
    const branches = window.__MM_SCENE__?.getJoiningUpstreamBranches?.(n) || [];
    const j = Number.isFinite(Number(sectionMeta?.j)) ? Number(sectionMeta.j) : 0;
    const rec = branches[j] || branches[0] || null;
    const pts = rec?.orderedPts?.length ? rec.orderedPts : rec?.pts || [];
    const tip = pts[pts.length - 1] || null;
    const mid = pts[Math.floor(pts.length * 0.55)] || tip;
    let sample = null;
    if (rec && mid && Number.isFinite(mid.lon) && Number.isFinite(mid.lat)) {
      sample =
        window.RiverEyeJoiningStreams?.getStreamSampleAtPoint?.(rec, mid) ||
        streamBodCodAtPoint(rec, mid.lon, mid.lat) ||
        streamBodCodOriginal(rec, mid.lon, mid.lat);
    } else if (rec) {
      sample =
        window.RiverEyeJoiningStreams?.getStreamSampleAtPoint?.(rec, tip) ||
        streamBodCodOriginal(rec);
    }
    return {
      bod: sample?.bod ?? sample?.bodMean ?? base.bodMean ?? base.bod ?? null,
      cod: sample?.cod ?? sample?.codMean ?? base.codMean ?? base.cod ?? null,
      source: sample ? "branch pixel" : "stream BOD/COD",
    };
  }

  async function loadCatalogue() {
    const pack = await fetchNadiTwinStreams();
    const list = pack?.data?.streams || pack?.raw?.streams || [];
    if (!Array.isArray(list) || !list.length) {
      throw new Error(pack?.data?.error || pack?.raw?.error || "No joining streams returned");
    }
    streams = list;
    if (cur >= streams.length) cur = 0;
  }

  function streamLabel(s, i = 0) {
    const idx = s?.idx ?? i;
    const no = String(s?.no || String(idx + 1).padStart(2, "0")).padStart(2, "0");
    const label = s?.label || s?.name || `Stream ${no}`;
    return { no, label, title: `${no} · ${label}` };
  }

  function streamButtonsHtml() {
    return streams.map((s, i) => {
      const idx = s.idx ?? i;
      const { title } = streamLabel(s, i);
      const sub = s.n_branches
        ? `${km(s.length_m)} + ${s.n_branches} branch${s.n_branches > 1 ? "es" : ""} = ${km(s.total_length_m)} · ${s.n_chainages} chainages`
        : `${km(s.length_m)} · ${s.n_chainages} chainages`;
      const col = STREAM_COL[idx % STREAM_COL.length];
      return `<button type="button" class="hip-js-sbtn${idx === cur ? " on" : ""}" data-idx="${idx}">
        <b><span class="hip-js-dot" style="background:${col};color:${col}"></span>${esc(title)}</b>
        <span>${esc(sub)}</span>
      </button>`;
    }).join("");
  }

  function kpiHtml(live) {
    const M = live?.minmax_now;
    const range = M?.min && M?.status !== "unavailable"
      ? `${fq(M.min.q)} – ${fq(M.max.q)} m³/s`
      : "—";
    const rangeSub = M?.min && M?.max
      ? `Min at ${esc(M.min.chainage)} · Max at ${esc(M.max.chainage)}`
      : "";
    return `
      <div class="hip-js-kpi"><label>Discharge now (average)</label><b>${fq(live?.q_avg_now)} m³/s</b></div>
      <div class="hip-js-kpi"><label>Discharge range</label><b>${esc(range)}</b><small>${rangeSub}</small></div>
      <div class="hip-js-kpi"><label>Forecast discharge (peak, next 24 h)</label><b>${fq(live?.q_avg_peak24)} m³/s</b><small>average of the selection</small></div>
      <div class="hip-js-kpi"><label>Rainfall now</label><b>${fmm(live?.rain_now_mm)} mm</b><small>this hour</small></div>
      <div class="hip-js-kpi"><label>Temperature now</label><b>${live?.temp_now_c == null ? "—" : `${Number(live.temp_now_c).toFixed(1)} °C`}</b><small>air, Mithi area</small></div>
      <div class="hip-js-kpi"><label>Outfall discharge</label><b>${fq(live?.q_outfall_now)} m³/s</b><small>at confluence</small></div>`;
  }

  function sectionChipsHtml(sections) {
    const s = streams[cur];
    const nAll = sections?.reduce((a, x) => a + (Number(x.n_chainages) || 0), 0) || s?.n_chainages || 0;
    const chips = [
      `<button type="button" class="hip-js-chip${section === "all" ? " on" : ""}" data-section="all">All sections — average (${nAll || "—"} chainages)</button>`,
    ];
    for (const sec of sections || []) {
      const j = String(sec.j);
      const label = `${sec.name || `Section ${j}`} · ${km(sec.length_m)} · ${sec.n_chainages ?? "—"} ch`;
      chips.push(
        `<button type="button" class="hip-js-chip${String(section) === j ? " on" : ""}" data-section="${esc(j)}">${esc(label)}</button>`,
      );
    }
    return chips.join("");
  }

  function branchCardsHtml(live, streamName) {
    const sections = live?.sections || [];
    const streamJoins = streams[cur]?.joins || "Main stream (Mithi River)";
    if (!sections.length) {
      const wq = branchWqForStream(streamName, { j: 0 });
      return `<button type="button" class="hip-js-branch on" data-section="all" style="border-left-color:${BRANCH_ACCENT[0]}">
        <h4>Main line</h4>
        <div class="hip-js-branch-sub">outfall to ${esc(streamJoins)}</div>
        <div class="row"><span>average</span><b>${fq(live?.q_avg_now)} m³/s</b></div>
        <div class="row"><span>at its end</span><b>${fq(live?.q_outfall_now)} m³/s</b></div>
        <div class="row"><span>BOD</span><b>${fmtMgL(wq.bod)} mg/L</b></div>
        <div class="row"><span>COD</span><b>${fmtMgL(wq.cod)} mg/L</b></div>
      </button>`;
    }
    return sections
      .map((sec, i) => {
        const wq = branchWqForStream(streamName, sec);
        const on = String(section) === String(sec.j) || (section === "all" && sec.j === 0);
        const accent = BRANCH_ACCENT[i % BRANCH_ACCENT.length];
        const meta = lastSections.find((x) => String(x.j) === String(sec.j)) || sec;
        const join = meta.joins
          ? `joins ${meta.joins.section} at ${meta.joins.at_label || meta.joins.at_m}`
          : sec.j === 0
            ? `outfall to ${streamJoins}`
            : "";
        const sub = `${km(sec.length_m)} · ${sec.n_chainages ?? meta.n_chainages ?? "—"} ch${join ? ` · ${join}` : ""}`;
        return `<button type="button" class="hip-js-branch${on ? " on" : ""}" data-section="${esc(String(sec.j))}" style="border-left-color:${accent}">
          <h4>${esc(sec.name || `Section ${sec.j}`)}</h4>
          <div class="hip-js-branch-sub">${esc(sub)}</div>
          <div class="row"><span>average</span><b>${fq(sec.q_avg_now)} m³/s</b></div>
          <div class="row"><span>at its end</span><b>${fq(sec.q_end_now)} m³/s</b></div>
          <div class="row"><span>BOD</span><b>${fmtMgL(wq.bod)} mg/L</b></div>
          <div class="row"><span>COD</span><b>${fmtMgL(wq.cod)} mg/L</b></div>
        </button>`;
      })
      .join("");
  }

  function chartLayoutSize(which) {
    const tall = cardMaximized === which;
    if (tall) {
      const w = Math.max(720, Math.min(1280, (overlay.clientWidth || window.innerWidth) - 48));
      const h = Math.max(420, Math.min(720, (overlay.clientHeight || window.innerHeight) - 120));
      return { W: w, H: h, padB: which === "hydro" ? 44 : 36 };
    }
    return which === "hydro"
      ? { W: 700, H: 280, padB: 40 }
      : { W: 700, H: 280 };
  }

  function syncCardChrome() {
    const backdrop = overlay.querySelector("#hip-js-fs-backdrop");
    const fsOn = !!cardMaximized;
    overlay.classList.toggle("is-chart-fs", fsOn);
    if (backdrop) backdrop.hidden = !fsOn;
    ["profile", "hydro"].forEach((which) => {
      const card = overlay.querySelector(`[data-card="${which}"]`);
      const minBtn = overlay.querySelector(`#hip-js-min-${which}`);
      const maxBtn = overlay.querySelector(`#hip-js-max-${which}`);
      if (!card) return;
      const minimized = !!cardMinimized[which] && cardMaximized !== which;
      const maximized = cardMaximized === which;
      card.classList.toggle("is-minimized", minimized);
      card.classList.toggle("is-maximized", maximized);
      if (minBtn) {
        minBtn.hidden = maximized;
        minBtn.title = minimized ? "Restore" : "Minimize";
        minBtn.setAttribute("aria-label", minimized ? "Restore chart" : "Minimize chart");
        minBtn.setAttribute("aria-expanded", minimized ? "false" : "true");
        minBtn.textContent = minimized ? "▴" : "▾";
      }
      if (maxBtn) {
        maxBtn.title = maximized ? "Exit full screen" : "Full screen";
        maxBtn.setAttribute("aria-label", maximized ? "Exit full screen" : "Full screen chart");
        maxBtn.setAttribute("aria-pressed", maximized ? "true" : "false");
        maxBtn.innerHTML = maximized ? ICON_COLLAPSE : ICON_EXPAND;
      }
    });
  }

  function rerenderMaximizedChart(which) {
    if (which === "profile" && lastProfile) renderProfileChart(lastProfile);
    if (which === "hydro") void renderHydroChart();
  }

  function toggleCardMinimize(which) {
    if (cardMaximized === which) {
      cardMaximized = null;
      cardMinimized[which] = false;
      syncCardChrome();
      rerenderMaximizedChart(which);
      return;
    }
    cardMinimized[which] = !cardMinimized[which];
    syncCardChrome();
  }

  function toggleCardFullscreen(which) {
    if (cardMaximized === which) {
      cardMaximized = null;
      syncCardChrome();
      rerenderMaximizedChart(which);
      return;
    }
    cardMinimized[which] = false;
    cardMaximized = which;
    syncCardChrome();
    rerenderMaximizedChart(which);
  }

  function exitChartFullscreen() {
    if (!cardMaximized) return;
    const which = cardMaximized;
    cardMaximized = null;
    syncCardChrome();
    rerenderMaximizedChart(which);
  }

  function renderProfileChart(profile) {
    lastProfile = profile;
    const secs = (profile?.sections || []).filter((x) => section === "all" || String(x.j) === String(section));
    const rows = secs.flatMap((x) => (x.rows || []).map((r) => ({ ...r, sectionName: x.name, j: x.j })));
    const wrap = overlay.querySelector("#hip-js-profile-wrap");
    const note = overlay.querySelector("#hip-js-profile-note");
    if (!wrap) return;
    if (!rows.length) {
      wrap.innerHTML = `<div class="hip-js-empty">No chainage discharge for this stream</div>`;
      if (note) note.textContent = "";
      return;
    }
    const xs = rows.map((r) => Number(r.ch_m));
    const ysNow = rows.map((r) => (r.q_now == null ? null : Number(r.q_now)));
    const ysPeak = rows.map((r) => (r.q_peak24 == null ? null : Number(r.q_peak24)));
    const finite = [...ysNow, ...ysPeak].filter(Number.isFinite);
    const yMin = 0;
    const yMax = Math.max(0.01, ...(finite.length ? finite : [0.01])) * 1.12;
    const L = layout(chartLayoutSize("profile"));
    const scX = scaleLinear([xs[0], xs[xs.length - 1]], [L.padL, L.padL + L.plotW]);
    const scY = scaleLinear([yMin, yMax], [L.padT + L.plotH, L.padT]);
    const ticks = niceTicks(yMin, yMax, cardMaximized === "profile" ? 6 : 4);
    const xLabs = [0, 0.25, 0.5, 0.75, 1].map((t) => {
      const i = Math.min(xs.length - 1, Math.round(t * (xs.length - 1)));
      const x = xs[i];
      return `<text x="${scX(x).toFixed(1)}" y="${L.H - 10}" fill="${C.muted}" font-size="9" text-anchor="middle">${esc(rows[i].label || `${x}`)}</text>`;
    }).join("");

    wrap.innerHTML = `
      <svg viewBox="0 0 ${L.W} ${L.H}" role="img" aria-label="Discharge along chainage">
        ${axisFrame(L)}
        ${yTicks(L, ticks, scY)}
        ${xLabs}
        <path d="${svgPath(xs, ysPeak, scX, scY)}" fill="none" stroke="${C.peak}" stroke-width="1.6" stroke-dasharray="5,4"/>
        <path d="${svgPath(xs, ysNow, scX, scY)}" fill="none" stroke="${C.observed}" stroke-width="2.1"/>
        ${rows.map((r, i) => Number.isFinite(ysNow[i])
          ? `<circle class="hip-js-ch-dot" data-i="${i}" cx="${scX(xs[i]).toFixed(1)}" cy="${scY(ysNow[i]).toFixed(1)}" r="3.2" fill="${C.observed}" stroke="#0b1420" stroke-width="1" style="cursor:pointer"/>`
          : "").join("")}
        <text x="${L.padL + L.plotW / 2}" y="${L.H - 2}" fill="${C.muted}" font-size="9" text-anchor="middle">Chainage along stream (m)</text>
        <text x="12" y="${L.padT + L.plotH / 2}" fill="${C.muted}" font-size="9" text-anchor="middle" transform="rotate(-90,12,${L.padT + L.plotH / 2})">Discharge (m³/s)</text>
      </svg>`;
    if (note) {
      note.textContent = "solid = discharge now · dashed = forecast peak (next 24 h)";
    }
    const svg = wrap.querySelector("svg");
    attachChartHover(svg, {
      L, xs, scX, scY,
      fmtX: (x) => {
        const i = xs.findIndex((v) => v === x);
        const r = rows[i];
        return r ? `${r.label} · ${r.sectionName}` : String(x);
      },
      unit: "m³/s",
      decimals: 3,
      lineColor: "rgba(223, 248, 255, 0.55)",
      series: [
        { label: "Now", color: C.observed, ys: ysNow },
        { label: "Forecast peak 24 h", color: C.peak, ys: ysPeak },
      ],
    });
    wrap.querySelectorAll(".hip-js-ch-dot").forEach((dot) => {
      dot.addEventListener("click", (e) => {
        e.stopPropagation();
        const i = Number(dot.getAttribute("data-i"));
        const r = rows[i];
        if (!r) return;
        rememberSelection();
        applyJoiningStreamToScene(lastSelected, { source: "profile-chainage" });
        applySectionToTwin(false);
        const s = streams[cur];
        const len = Number(s?.length_m || s?.total_length_m || xs[xs.length - 1] || 1);
        const pct = Math.max(0, Math.min(1, Number(r.ch_m) / Math.max(1e-6, len)));
        window.__MM_SCENE__?.setJoiningProbePosition?.(pct, false, { source: "charts-profile" });
        document.dispatchEvent(new CustomEvent("joining-stream-position", {
          detail: { percent: pct, chainage: r.label, ch_m: r.ch_m, source: "charts-profile" },
        }));
      });
    });
  }

  async function renderHydroChart() {
    const wrap = overlay.querySelector("#hip-js-hydro-wrap");
    const note = overlay.querySelector("#hip-js-hydro-note");
    const title = overlay.querySelector("#hip-js-hydro-title");
    if (!wrap) return;
    const win = HYD_WINDOWS.find((w) => w.value === hydWin) || HYD_WINDOWS[1];
    const at = historicAtIso();
    if (title) {
      title.textContent = at
        ? `Discharge (m³/s) — historic @ ${histDate} ${String(histHour).padStart(2, "0")}:00 IST`
        : `Discharge (m³/s) — ${win.label}`;
    }
    wrap.innerHTML = `<div class="hip-js-empty">Loading hydrograph…</div>`;
    try {
      const pack = await fetchNadiTwinStreamSeries(cur, {
        section,
        hours: win.hours,
        fh: win.fh,
        ...(at ? { at } : {}),
      });
      const S = pack?.data || pack?.raw || {};
      const times = S.times || [];
      const q = S.q || [];
      const rain = S.rain || [];
      const fcTimes = S.forecast?.times || [];
      const fcQ = S.forecast?.q || [];
      const allT = [...times, ...fcTimes];
      if (!allT.length) {
        wrap.innerHTML = `<div class="hip-js-empty">No series for this window</div>`;
        return;
      }
      const xs = allT.map((_, i) => i);
      const ysObs = [...q, ...Array(fcTimes.length).fill(null)];
      const ysFc = [...Array(times.length).fill(null), ...fcQ];
      const ysRain = [...rain, ...(S.forecast?.rain || Array(fcTimes.length).fill(null))];
      const finiteQ = [...ysObs, ...ysFc].filter(Number.isFinite);
      const yMax = Math.max(0.01, ...(finiteQ.length ? finiteQ : [0.01])) * 1.15;
      const rainMax = Math.max(1, ...ysRain.filter(Number.isFinite), 1);
      const L = layout(chartLayoutSize("hydro"));
      const scX = scaleLinear([0, xs.length - 1 || 1], [L.padL, L.padL + L.plotW]);
      const scY = scaleLinear([0, yMax], [L.padT + L.plotH, L.padT]);
      const scRain = scaleLinear([0, rainMax], [L.padT, L.padT + L.plotH * 0.35]);
      const ticks = niceTicks(0, yMax, cardMaximized === "hydro" ? 6 : 4);
      const nowIdx = Math.max(0, times.length - 1);
      const nowX = !at && nowIdx < xs.length ? scX(nowIdx) : null;
      const fmtT = (i) => {
        const iso = allT[i];
        if (!iso) return "";
        const d = new Date(iso);
        return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      };
      const rainBars = ysRain.map((v, i) => {
        if (!Number.isFinite(v) || v <= 0) return "";
        const x = scX(i);
        const y1 = L.padT;
        const y2 = scRain(v);
        const w = Math.max(1.2, L.plotW / Math.max(xs.length, 1) * 0.55);
        return `<rect x="${(x - w / 2).toFixed(1)}" y="${y1}" width="${w.toFixed(1)}" height="${Math.max(0, y2 - y1).toFixed(1)}" fill="${C.rain}" opacity="0.35"/>`;
      }).join("");

      wrap.innerHTML = `
        <svg viewBox="0 0 ${L.W} ${L.H}" role="img" aria-label="Stream discharge hydrograph">
          ${axisFrame(L)}
          ${yTicks(L, ticks, scY)}
          ${rainBars}
          ${nowX != null ? `<line x1="${nowX.toFixed(1)}" y1="${L.padT}" x2="${nowX.toFixed(1)}" y2="${L.padT + L.plotH}" stroke="${C.forecast}" stroke-dasharray="4,3" opacity="0.7"/>
            <text x="${(nowX + 6).toFixed(1)}" y="${L.padT + 12}" fill="${C.forecast}" font-size="10" font-weight="700">NOW → forecast</text>` : ""}
          <path d="${svgPath(xs, ysFc, scX, scY)}" fill="none" stroke="${C.forecast}" stroke-width="1.8" stroke-dasharray="5,4"/>
          <path d="${svgPath(xs, ysObs, scX, scY)}" fill="none" stroke="${C.observed}" stroke-width="2.1"/>
          ${xs.map((i) => Number.isFinite(ysObs[i])
            ? `<circle cx="${scX(i).toFixed(1)}" cy="${scY(ysObs[i]).toFixed(1)}" r="2.4" fill="${C.observed}"/>`
            : Number.isFinite(ysFc[i])
              ? `<circle cx="${scX(i).toFixed(1)}" cy="${scY(ysFc[i]).toFixed(1)}" r="2.4" fill="none" stroke="${C.forecast}" stroke-width="1.4"/>`
              : "").join("")}
          <text x="${L.padL + L.plotW / 2}" y="${L.H - 4}" fill="${C.muted}" font-size="9" text-anchor="middle">Time (IST)</text>
        </svg>`;
      if (note) {
        note.textContent = at
          ? "Historic discharge (solid) · Forecast (dashed)"
          : "Live discharge (solid) · Forecast (dashed) · Rainfall bars from top";
      }
      const svg = wrap.querySelector("svg");
      attachChartHover(svg, {
        L, xs, scX, scY,
        fmtX: fmtT,
        unit: "m³/s",
        decimals: 3,
        lineColor: "rgba(223, 248, 255, 0.55)",
        series: [
          { label: at ? "Historic Q" : "Live Q", color: C.observed, ys: ysObs },
          { label: "Forecast Q", color: C.forecast, ys: ysFc },
          { label: "Rain mm", color: C.rain, ys: ysRain, fmt: (v) => (Number.isFinite(v) ? `${v.toFixed(1)} mm` : "—") },
        ],
      });
    } catch (err) {
      wrap.innerHTML = `<div class="hip-js-err">${esc(err.message || "Hydrograph failed")}</div>`;
    }
  }

  function syncModeUi() {
    overlay.querySelectorAll("[data-mode]").forEach((b) => {
      b.classList.toggle("on", b.getAttribute("data-mode") === mode);
    });
    const hist = overlay.querySelector("#hip-js-hist");
    if (hist) hist.hidden = mode !== "historic";
    const step = overlay.querySelector("#hip-js-step");
    if (step) step.hidden = mode !== "historic";
    const liveDot = overlay.querySelector("#hip-js-live-label");
    if (liveDot) {
      liveDot.innerHTML =
        mode === "live"
          ? `<span class="hip-js-live-dot" aria-hidden="true"></span>Live`
          : `Live`;
    }
  }

  function nudgeHistoricHour(delta) {
    const step = Math.max(1, Number(overlay.querySelector("#hip-js-step-val")?.value) || 1);
    let h = Number(histHour) || 0;
    h = ((h + delta * step) % 24 + 24) % 24;
    histHour = String(h).padStart(2, "0");
    const sel = overlay.querySelector("#hip-js-hist-hour");
    if (sel) sel.value = histHour;
    if (mode === "historic") void loadStreamData();
  }

  function setSection(next, { reload = true, focusCamera = false } = {}) {
    section = next == null || next === "" ? "all" : next;
    rememberSelection();
    overlay.querySelectorAll("[data-section]").forEach((el) => {
      const v = el.getAttribute("data-section");
      const on = String(v) === String(section) || (section === "all" && v === "all");
      el.classList.toggle("on", on);
    });
    // Highlight Main / Branch on the twin (works while dock is minimized).
    applySectionToTwin(focusCamera);
    if (reload) void loadStreamData();
  }

  async function loadStreamData() {
    const my = ++token;
    const meta = overlay.querySelector("#hip-js-meta");
    const kpis = overlay.querySelector("#hip-js-kpis");
    const chips = overlay.querySelector("#hip-js-section-chips");
    const branches = overlay.querySelector("#hip-js-branches");
    if (meta) meta.innerHTML = mode === "historic" ? "Loading historic discharge…" : "Loading live discharge…";
    if (kpis) kpis.innerHTML = `<div class="hip-js-empty">Loading…</div>`;
    try {
      await ensureStreamsBodCod().catch(() => {});
      const at = historicAtIso();
      const [livePack, profPack] = await Promise.all([
        fetchNadiTwinStreamLive(cur, section, at ? { at } : {}),
        fetchNadiTwinStreamProfile(cur, at ? { at } : {}),
      ]);
      if (my !== token) return;
      const live = livePack?.data || livePack?.raw || {};
      const profile = profPack?.data || profPack?.raw || {};
      lastLive = live;
      const s = streams[cur];
      const catSecs = s?.sections || live?.stream?.sections || [];
      const liveSecs = live?.sections || profile?.sections || [];
      // Merge catalogue joins/meta with live discharge per section.
      lastSections = (liveSecs.length ? liveSecs : catSecs).map((sec) => {
        const metaSec = catSecs.find((x) => String(x.j) === String(sec.j)) || {};
        return { ...metaSec, ...sec, joins: sec.joins || metaSec.joins };
      });
      const clockLabel = at
        ? new Date(at).toLocaleString(undefined, { timeZone: "Asia/Kolkata" })
        : new Date().toLocaleString();
      const { title } = streamLabel(s, cur);
      const clockEl = overlay.querySelector("#hip-js-clock");
      if (clockEl) {
        clockEl.innerHTML = `Simulation clock: <b>${esc(clockLabel)}</b> (${mode === "historic" ? "historic" : "live"})`;
      }
      if (meta) {
        meta.innerHTML = `${esc(title)} · ${s?.n_chainages ?? "—"} chainages @ ${s?.step_m ?? 10} m`;
      }
      if (chips) chips.innerHTML = sectionChipsHtml(lastSections);
      if (branches) branches.innerHTML = branchCardsHtml(live, s?.name || s?.label);
      if (kpis) kpis.innerHTML = kpiHtml(live);
      renderProfileChart(profile);
      await renderHydroChart();
      rememberSelection();
      applySectionToTwin(false);
    } catch (err) {
      if (my !== token) return;
      if (meta) meta.innerHTML = `<span class="hip-js-err">${esc(err.message || "Failed to load stream")}</span>`;
    }
  }

  function bindUi() {
    overlay.querySelector("#hip-js-close")?.addEventListener("click", () => close({ applyScene: true }));
    overlay.querySelector("#hip-js-apply")?.addEventListener("click", () => {
      rememberSelection();
      applyJoiningStreamToScene(lastSelected, { source: "charts-apply" });
      applySectionToTwin(true);
      close({ applyScene: false });
      ctx.onApplyToScene?.(lastSelected);
    });
    overlay.querySelector("#hip-js-stream-list")?.addEventListener("click", (e) => {
      const btn = e.target.closest(".hip-js-sbtn");
      if (!btn) return;
      cur = Number(btn.getAttribute("data-idx")) || 0;
      section = "all";
      rememberSelection();
      overlay.querySelectorAll(".hip-js-sbtn").forEach((b) => {
        b.classList.toggle("on", Number(b.getAttribute("data-idx")) === cur);
      });
      void loadStreamData();
    });
    overlay.querySelector("#hip-js-mode-row")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-mode]");
      if (!btn) return;
      mode = btn.getAttribute("data-mode") === "historic" ? "historic" : "live";
      if (mode === "historic" && !histDate) {
        const d = new Date();
        d.setDate(d.getDate() - 3);
        histDate = d.toISOString().slice(0, 10);
      }
      syncModeUi();
      void loadStreamData();
    });
    overlay.querySelector("#hip-js-hist-date")?.addEventListener("change", (e) => {
      histDate = e.target.value || "";
      if (mode === "historic") void loadStreamData();
    });
    overlay.querySelector("#hip-js-hist-hour")?.addEventListener("change", (e) => {
      histHour = e.target.value || "10";
      if (mode === "historic") void loadStreamData();
    });
    overlay.querySelector("#hip-js-section-chips")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-section]");
      if (!btn) return;
      setSection(btn.getAttribute("data-section"), { reload: true, focusCamera: false });
    });
    overlay.querySelector("#hip-js-branches")?.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-section]");
      if (!btn) return;
      setSection(btn.getAttribute("data-section"), { reload: true, focusCamera: true });
    });
    overlay.querySelector("#hip-js-hyd-win")?.addEventListener("change", (e) => {
      hydWin = e.target.value || "72";
      void renderHydroChart();
    });
    overlay.querySelector("#hip-js-min-profile")?.addEventListener("click", () => toggleCardMinimize("profile"));
    overlay.querySelector("#hip-js-min-hydro")?.addEventListener("click", () => toggleCardMinimize("hydro"));
    overlay.querySelector("#hip-js-max-profile")?.addEventListener("click", () => toggleCardFullscreen("profile"));
    overlay.querySelector("#hip-js-max-hydro")?.addEventListener("click", () => toggleCardFullscreen("hydro"));
    overlay.querySelector("#hip-js-fs-backdrop")?.addEventListener("click", () => exitChartFullscreen());
    overlay.querySelector("#hip-js-step-back")?.addEventListener("click", () => nudgeHistoricHour(-1));
    overlay.querySelector("#hip-js-step-fwd")?.addEventListener("click", () => nudgeHistoricHour(1));
  }

  function defaultHistDate() {
    const d = new Date();
    d.setDate(d.getDate() - 3);
    return d.toISOString().slice(0, 10);
  }

  async function render() {
    open = true;
    overlay.hidden = false;
    if (!histDate) histDate = defaultHistDate();
    const hourOpts = Array.from({ length: 24 }, (_, h) => {
      const v = String(h).padStart(2, "0");
      return `<option value="${v}"${v === String(histHour).padStart(2, "0") ? " selected" : ""}>${v}:00 IST</option>`;
    }).join("");
    overlay.innerHTML = `
      <div class="hip-js-panel">
        <div class="hip-js-topbar">
          <div class="hip-js-brand">
            <div class="hip-js-title">JOINING STREAMS</div>
            <div class="hip-js-sub">Mithi River Streams · discharge every 10 m</div>
          </div>
          <div class="hip-js-actions">
            <button type="button" class="hip-js-btn hip-js-btn--primary" id="hip-js-apply" title="Focus this stream on the 2D/3D twin">Show on twin</button>
            <button type="button" class="hip-js-btn" id="hip-js-close">Close</button>
          </div>
        </div>
        <div class="hip-js-body">
          <section class="hip-js-block">
            <h2 class="hip-js-block__title">Select a stream</h2>
            <div id="hip-js-stream-list" class="hip-js-stream-list"><div class="hip-js-empty">Loading streams…</div></div>
            <div class="hip-js-section-row" id="hip-js-section-chips" aria-label="Main and branch sections"></div>
          </section>

          <section class="hip-js-block hip-js-control" id="hip-js-mode-row">
            <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center">
              <div class="hip-js-mode-toggle" role="group" aria-label="Live or Historic">
                <button type="button" class="hip-js-chip${mode === "live" ? " on" : ""}" data-mode="live" id="hip-js-live-label"><span class="hip-js-live-dot" aria-hidden="true"></span>Live</button>
                <button type="button" class="hip-js-chip${mode === "historic" ? " on" : ""}" data-mode="historic">Historic</button>
              </div>
              <div class="hip-js-hist" id="hip-js-hist"${mode === "historic" ? "" : " hidden"}>
                <input type="date" id="hip-js-hist-date" value="${esc(histDate)}" aria-label="Historic date"/>
                <select id="hip-js-hist-hour" aria-label="Historic hour">${hourOpts}</select>
              </div>
              <div class="hip-js-clock" id="hip-js-clock">Simulation clock: —</div>
            </div>
            <div class="hip-js-step" id="hip-js-step"${mode === "historic" ? "" : " hidden"} title="Step historic hour">
              <span>Manual step</span>
              <button type="button" id="hip-js-step-back" aria-label="Step back">−</button>
              <input id="hip-js-step-val" type="number" min="1" max="24" value="1" aria-label="Step hours"/>
              <button type="button" id="hip-js-step-fwd" aria-label="Step forward">+</button>
            </div>
          </section>

          <div id="hip-js-meta" class="hip-js-meta"></div>
          <div id="hip-js-kpis" class="hip-js-kpis"></div>
          <div id="hip-js-branches" class="hip-js-branch-grid" aria-label="Main and branch BOD COD"></div>

          <section class="hip-js-block hip-js-twin">
            <div>
              <h2 class="hip-js-block__title" style="margin-bottom:4px">Digital twin — selected stream</h2>
              <p>Click a stream or branch · Show on twin focuses the 2D/3D view.</p>
            </div>
            <button type="button" class="hip-js-btn hip-js-btn--primary" id="hip-js-apply-2">Show on twin</button>
          </section>

          <button type="button" class="hip-js-fs-backdrop" id="hip-js-fs-backdrop" hidden aria-label="Exit full screen chart"></button>
          <div class="hip-js-charts">
            <section class="hip-js-card" data-card="profile">
              <div class="hip-js-card__head">
                <h3>Discharge along the chainage (m³/s) — now and forecast</h3>
                <div class="hip-js-card-actions">
                  <button type="button" class="hip-js-minmax" id="hip-js-min-profile" title="Minimize" aria-label="Minimize chart" aria-expanded="true">▾</button>
                  <button type="button" class="hip-js-minmax" id="hip-js-max-profile" title="Full screen" aria-label="Full screen chart" aria-pressed="false">${ICON_EXPAND}</button>
                </div>
              </div>
              <div id="hip-js-profile-wrap" class="hip-js-svg-wrap"></div>
              <div id="hip-js-profile-note" class="hip-js-note"></div>
            </section>
            <section class="hip-js-card" data-card="hydro">
              <div class="hip-js-card__head">
                <h3 id="hip-js-hydro-title">Discharge (m³/s) — past 72 h + 24 h forecast</h3>
                <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                  <select id="hip-js-hyd-win" aria-label="Hydrograph window">
                    ${HYD_WINDOWS.map((w) => `<option value="${w.value}"${w.value === hydWin ? " selected" : ""}>${esc(w.label)}</option>`).join("")}
                  </select>
                  <div class="hip-js-card-actions">
                    <button type="button" class="hip-js-minmax" id="hip-js-min-hydro" title="Minimize" aria-label="Minimize chart" aria-expanded="true">▾</button>
                    <button type="button" class="hip-js-minmax" id="hip-js-max-hydro" title="Full screen" aria-label="Full screen chart" aria-pressed="false">${ICON_EXPAND}</button>
                  </div>
                </div>
              </div>
              <div id="hip-js-hydro-wrap" class="hip-js-svg-wrap"></div>
              <div id="hip-js-hydro-note" class="hip-js-note"></div>
            </section>
          </div>
        </div>
      </div>`;
    bindUi();
    overlay.querySelector("#hip-js-apply-2")?.addEventListener("click", () => {
      overlay.querySelector("#hip-js-apply")?.click();
    });
    syncModeUi();
    syncCardChrome();
    if (!overlay.dataset.fsEscBound) {
      overlay.dataset.fsEscBound = "1";
      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && open && cardMaximized) {
          e.preventDefault();
          exitChartFullscreen();
        }
      });
    }
    try {
      await loadCatalogue();
      const list = overlay.querySelector("#hip-js-stream-list");
      if (list) list.innerHTML = streamButtonsHtml();
      await loadStreamData();
    } catch (err) {
      const list = overlay.querySelector("#hip-js-stream-list");
      if (list) list.innerHTML = `<div class="hip-js-err">${esc(err.message || "Could not load streams")}</div>`;
    }
  }

  function close(opts = {}) {
    open = false;
    cardMaximized = null;
    cardMinimized = { profile: false, hydro: false };
    overlay.classList.remove("is-chart-fs");
    overlay.hidden = true;
    overlay.innerHTML = "";
    if (opts.applyScene !== false && lastSelected) {
      applyJoiningStreamToScene(lastSelected, { source: "charts-close" });
    }
    ctx.onClose?.(lastSelected);
  }

  function toggle() {
    if (open) close({ applyScene: true });
    else void render();
  }

  return {
    open: () => void render(),
    close: () => close({ applyScene: true }),
    closeQuiet: () => close({ applyScene: false }),
    toggle,
    isOpen: () => open,
    getSelected: () => lastSelected,
    applySelectedToScene: () => (lastSelected ? applyJoiningStreamToScene(lastSelected, { source: "charts-export" }) : null),
  };
}
