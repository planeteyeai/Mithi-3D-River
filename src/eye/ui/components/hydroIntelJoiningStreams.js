/**
 * Hydro-intel Joining Streams board — NadiTwin /streams charts inside Mithi Charts.
 * Point-wise discharge (10 m), hoverable graphs, clickable streams → 3D/2D twin.
 */
import { attachChartHover } from "../chartHover.js";
import {
  fetchNadiTwinStreams,
  fetchNadiTwinStreamLive,
  fetchNadiTwinStreamProfile,
  fetchNadiTwinStreamSeries,
} from "../../services/hydrology/naditwinApi.js";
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

function ensureStyles() {
  if (document.getElementById("hip-js-styles")) return;
  const s = document.createElement("style");
  s.id = "hip-js-styles";
  s.textContent = `
.hip-joining-streams {
  position: absolute; inset: 0; z-index: 40;
  display: flex; flex-direction: column;
  background: rgba(6, 14, 22, 0.96);
  overflow: hidden;
}
.hip-joining-streams[hidden] { display: none !important; }
.hip-js-panel {
  flex: 1; min-height: 0; display: flex; flex-direction: column;
  padding: 12px 14px 14px; gap: 10px; overflow: auto;
}
.hip-js-bar {
  display: flex; justify-content: space-between; gap: 12px;
  flex-wrap: wrap; align-items: flex-start;
}
.hip-js-title { font-size: 16px; font-weight: 800; color: #dff8ff; letter-spacing: 0.04em; }
.hip-js-sub { font-size: 11px; color: rgba(190, 220, 230, 0.78); margin-top: 2px; font-weight: 600; }
.hip-js-actions { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.hip-js-btn {
  appearance: none; border: 1px solid rgba(255,255,255,0.18);
  background: rgba(12, 20, 32, 0.72); color: #e8f6fb;
  padding: 7px 12px; font: 700 11px/1 var(--font-ui); letter-spacing: 0.04em;
  cursor: pointer; border-radius: 0;
}
.hip-js-btn:hover { border-color: rgba(125, 211, 252, 0.55); color: #7dd3fc; }
.hip-js-btn--primary {
  background: rgba(48, 174, 210, 0.28);
  border-color: rgba(125, 211, 252, 0.55);
}
.hip-js-stream-list {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 8px;
}
.hip-js-sbtn {
  appearance: none; text-align: left; cursor: pointer; border-radius: 0;
  border: 1px solid rgba(255,255,255,0.14);
  background: rgba(12, 20, 32, 0.55);
  color: #e8f6fb; padding: 10px 12px;
  display: flex; flex-direction: column; gap: 4px;
  transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease;
}
.hip-js-sbtn b { font-size: 13px; font-weight: 800; }
.hip-js-sbtn span { font-size: 10px; color: rgba(190, 220, 230, 0.75); line-height: 1.35; }
.hip-js-sbtn:hover { border-color: rgba(135, 220, 255, 0.45); }
.hip-js-sbtn.on {
  background: rgba(20, 40, 58, 0.82);
  border-color: rgba(125, 211, 252, 0.7);
  box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.25), 0 0 16px rgba(56, 189, 248, 0.12);
}
.hip-js-sbtn .hip-js-dot {
  width: 8px; height: 8px; border-radius: 0; display: inline-block; margin-right: 6px;
  vertical-align: middle;
}
.hip-js-kpis {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px;
}
.hip-js-kpi {
  border: 1px solid rgba(255,255,255,0.12);
  background: rgba(12, 20, 32, 0.5);
  padding: 10px 12px; border-radius: 0;
}
.hip-js-kpi label {
  display: block; font-size: 9px; font-weight: 700; letter-spacing: 0.08em;
  text-transform: uppercase; color: rgba(190, 220, 230, 0.7); margin-bottom: 4px;
}
.hip-js-kpi b { font-size: 16px; color: #fff; font-variant-numeric: tabular-nums; }
.hip-js-kpi small { display: block; margin-top: 3px; font-size: 10px; color: rgba(190, 220, 230, 0.65); }
.hip-js-meta {
  font-size: 11px; color: rgba(190, 220, 230, 0.78); line-height: 1.45;
}
.hip-js-meta .badge {
  display: inline-block; margin-left: 8px; padding: 2px 7px;
  border: 1px solid rgba(125, 211, 252, 0.4); color: #9fe7f6; font-size: 10px; font-weight: 700;
}
.hip-js-charts {
  display: grid; grid-template-columns: 1fr; gap: 12px;
}
@media (min-width: 1100px) {
  .hip-js-charts { grid-template-columns: 1fr 1fr; }
}
.hip-js-card {
  border: 1px solid rgba(255,255,255,0.12);
  background: rgba(8, 16, 26, 0.72);
  padding: 10px 12px 12px; border-radius: 0; min-width: 0;
}
.hip-js-card__head {
  display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap;
  align-items: baseline; margin-bottom: 8px;
}
.hip-js-card__head h3 {
  margin: 0; font-size: 12px; font-weight: 800; color: #dff8ff; letter-spacing: 0.03em;
}
.hip-js-card__head select {
  appearance: none; border: 1px solid rgba(255,255,255,0.16);
  background: rgba(12, 20, 32, 0.7); color: #e8f6fb;
  padding: 5px 8px; font: 600 10px/1.2 var(--font-ui); border-radius: 0; max-width: 100%;
}
.hip-js-svg-wrap { position: relative; width: 100%; overflow: hidden; }
.hip-js-svg-wrap svg { display: block; width: 100%; height: auto; }
.hip-js-note { font-size: 10px; color: rgba(190, 220, 230, 0.65); margin-top: 6px; }
.hip-js-err { color: #ff8f8f; font-size: 12px; font-weight: 700; }
.hip-js-empty { padding: 24px; text-align: center; color: rgba(190, 220, 230, 0.7); }
.hip-joining-streams .chart-tip {
  background: rgba(8, 16, 26, 0.96) !important;
  border: 1px solid rgba(125, 211, 252, 0.35) !important;
  border-radius: 0 !important;
  color: #e8f6fb !important;
  box-shadow: 0 10px 24px rgba(0,0,0,0.45) !important;
}
.hip-joining-streams .chart-tip__row .lb { color: rgba(190, 220, 230, 0.75) !important; }
`;
  document.head.appendChild(s);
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
    lastSelected = { idx: s.idx ?? cur, name: s.name, number: streamNumberFromName(s.name) ?? (Number(s.idx) + 1) };
  }

  async function loadCatalogue() {
    const pack = await fetchNadiTwinStreams();
    const list = pack?.data?.streams || pack?.raw?.streams || [];
    if (!Array.isArray(list) || !list.length) {
      throw new Error(pack?.data?.error || pack?.raw?.error || "No joining streams returned by NadiTwin");
    }
    streams = list;
    if (cur >= streams.length) cur = 0;
  }

  function streamButtonsHtml() {
    return streams.map((s, i) => {
      const idx = s.idx ?? i;
      const sub = s.n_branches
        ? `${km(s.length_m)} + ${s.n_branches} branch${s.n_branches > 1 ? "es" : ""} = ${km(s.total_length_m)} · ${s.n_chainages} chainages`
        : `${km(s.length_m)} · ${s.n_chainages} chainages`;
      const col = STREAM_COL[idx % STREAM_COL.length];
      return `<button type="button" class="hip-js-sbtn${idx === cur ? " on" : ""}" data-idx="${idx}">
        <b><span class="hip-js-dot" style="background:${col}"></span>${esc(s.name)}</b>
        <span>${esc(sub)}${s.joins ? ` · joins ${esc(s.joins)}` : ""}</span>
      </button>`;
    }).join("");
  }

  function kpiHtml(live) {
    const M = live?.minmax_now;
    const range = M?.min && M?.status !== "unavailable"
      ? `${fq(M.min.q)} – ${fq(M.max.q)} m³/s`
      : "—";
    const rangeSub = M?.min && M?.max
      ? `Min ${fq(M.min.q)} at ${esc(M.min.chainage)} · Max ${fq(M.max.q)} at ${esc(M.max.chainage)}`
      : "";
    return `
      <div class="hip-js-kpi"><label>Discharge now (avg)</label><b>${fq(live?.q_avg_now)} m³/s</b><small>selected stream / section</small></div>
      <div class="hip-js-kpi"><label>Discharge range</label><b>${esc(range)}</b><small>${rangeSub}</small></div>
      <div class="hip-js-kpi"><label>Forecast peak (24 h)</label><b>${fq(live?.q_avg_peak24)} m³/s</b><small>average of selection</small></div>
      <div class="hip-js-kpi"><label>Rainfall now</label><b>${fmm(live?.rain_now_mm)} mm</b><small>this hour</small></div>
      <div class="hip-js-kpi"><label>Temperature now</label><b>${live?.temp_now_c == null ? "—" : `${Number(live.temp_now_c).toFixed(1)} °C`}</b><small>air, Mithi area</small></div>
      <div class="hip-js-kpi"><label>Outfall discharge</label><b>${fq(live?.q_outfall_now)} m³/s</b><small>at confluence</small></div>`;
  }

  function renderProfileChart(profile) {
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
    const L = layout({ W: 700, H: 280 });
    const scX = scaleLinear([xs[0], xs[xs.length - 1]], [L.padL, L.padL + L.plotW]);
    const scY = scaleLinear([yMin, yMax], [L.padT + L.plotH, L.padT]);
    const ticks = niceTicks(yMin, yMax, 4);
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
      note.textContent = "solid = discharge now · dashed = forecast peak (next 24 h) · click a point to focus that chainage on the twin";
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
    if (title) title.textContent = `Discharge (m³/s) — ${win.label}`;
    wrap.innerHTML = `<div class="hip-js-empty">Loading hydrograph…</div>`;
    try {
      const pack = await fetchNadiTwinStreamSeries(cur, {
        section,
        hours: win.hours,
        fh: win.fh,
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
      const L = layout({ W: 700, H: 280, padB: 40 });
      const scX = scaleLinear([0, xs.length - 1 || 1], [L.padL, L.padL + L.plotW]);
      const scY = scaleLinear([0, yMax], [L.padT + L.plotH, L.padT]);
      const scRain = scaleLinear([0, rainMax], [L.padT, L.padT + L.plotH * 0.35]);
      const ticks = niceTicks(0, yMax, 4);
      const nowX = times.length ? scX(Math.max(0, times.length - 1)) : null;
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
        note.textContent = "Live discharge (solid) · Forecast (dashed) · Rainfall bars from top · hover for values";
      }
      const svg = wrap.querySelector("svg");
      attachChartHover(svg, {
        L, xs, scX, scY,
        fmtX: fmtT,
        unit: "m³/s",
        decimals: 3,
        lineColor: "rgba(223, 248, 255, 0.55)",
        series: [
          { label: "Live Q", color: C.observed, ys: ysObs },
          { label: "Forecast Q", color: C.forecast, ys: ysFc },
          { label: "Rain mm", color: C.rain, ys: ysRain, fmt: (v) => (Number.isFinite(v) ? `${v.toFixed(1)} mm` : "—") },
        ],
      });
    } catch (err) {
      wrap.innerHTML = `<div class="hip-js-err">${esc(err.message || "Hydrograph failed")}</div>`;
    }
  }

  async function loadStreamData() {
    const my = ++token;
    const meta = overlay.querySelector("#hip-js-meta");
    const kpis = overlay.querySelector("#hip-js-kpis");
    if (meta) meta.innerHTML = "Loading live discharge…";
    if (kpis) kpis.innerHTML = `<div class="hip-js-empty">Loading…</div>`;
    try {
      const [livePack, profPack] = await Promise.all([
        fetchNadiTwinStreamLive(cur, section),
        fetchNadiTwinStreamProfile(cur),
      ]);
      if (my !== token) return;
      const live = livePack?.data || livePack?.raw || {};
      const profile = profPack?.data || profPack?.raw || {};
      const s = streams[cur];
      const dt = live.data_type || profile.data_type || "";
      if (meta) {
        meta.innerHTML = `Live clock: <b>${new Date().toLocaleString()}</b>
          <span class="badge">${esc(dt || "MODELLED")}</span>
          · ${esc(s?.name || `Stream ${cur}`)}
          · ${s?.n_chainages ?? "—"} chainages @ ${s?.step_m ?? 10} m`;
      }
      if (kpis) kpis.innerHTML = kpiHtml(live);
      renderProfileChart(profile);
      await renderHydroChart();
      rememberSelection();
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
      close({ applyScene: false });
      // Close whole charts panel so user sees the twin with the selected stream.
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
    overlay.querySelector("#hip-js-hyd-win")?.addEventListener("change", (e) => {
      hydWin = e.target.value || "72";
      void renderHydroChart();
    });
  }

  async function render() {
    open = true;
    overlay.hidden = false;
    overlay.innerHTML = `
      <div class="hip-js-panel">
        <div class="hip-js-bar">
          <div>
            <div class="hip-js-title">JOINING STREAMS</div>
            <div class="hip-js-sub">NadiTwin · discharge every 10 m · click a stream · hover charts · show on 2D/3D twin</div>
          </div>
          <div class="hip-js-actions">
            <button type="button" class="hip-js-btn hip-js-btn--primary" id="hip-js-apply" title="Close charts and focus this stream on the twin">Show on map</button>
            <button type="button" class="hip-js-btn" id="hip-js-close">Close</button>
          </div>
        </div>
        <div id="hip-js-stream-list" class="hip-js-stream-list"><div class="hip-js-empty">Loading streams…</div></div>
        <div id="hip-js-meta" class="hip-js-meta"></div>
        <div id="hip-js-kpis" class="hip-js-kpis"></div>
        <div class="hip-js-charts">
          <section class="hip-js-card">
            <div class="hip-js-card__head">
              <h3>Discharge along chainage (m³/s)</h3>
            </div>
            <div id="hip-js-profile-wrap" class="hip-js-svg-wrap"></div>
            <div id="hip-js-profile-note" class="hip-js-note"></div>
          </section>
          <section class="hip-js-card">
            <div class="hip-js-card__head">
              <h3 id="hip-js-hydro-title">Discharge (m³/s)</h3>
              <select id="hip-js-hyd-win" aria-label="Hydrograph window">
                ${HYD_WINDOWS.map((w) => `<option value="${w.value}"${w.value === hydWin ? " selected" : ""}>${esc(w.label)}</option>`).join("")}
              </select>
            </div>
            <div id="hip-js-hydro-wrap" class="hip-js-svg-wrap"></div>
            <div id="hip-js-hydro-note" class="hip-js-note"></div>
          </section>
        </div>
      </div>`;
    bindUi();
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
