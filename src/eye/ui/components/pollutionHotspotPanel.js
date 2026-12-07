/**
 * Mithi pollution hotspot dock (BOD/COD organic-load ranking).
 * Not related to Silt Analysis. Values that do not exist are shown as "N/A", never 0.
 */
import { hotspotView, CLASS_LAYER_IDS } from "../../services/pollutionHotspots/hotspotDataset.js";

export const HOTSPOT_TOGGLE_EVENT = "mithi-pollution-hotspot-toggle";

const CLASS_TITLES = { eutrophication: "Eutrophication", nitrogen: "Nitrogen", coliform: "Coliform" };

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function row(label, value, extra = "") {
  return `<div class="mph-row"><span class="mph-k">${esc(label)}</span><span class="mph-v">${esc(value)}${extra}</span></div>`;
}

/** Pure: HTML for the dock body. state: loading | error | empty | ready */
export function renderDockHtml({ status, error, dataset, hotspot, total, emptyPeriod = false }) {
  if (status === "loading" || status === "idle") return `<div class="mph-state" role="status">Loading Mithi pollution hotspots…</div>`;
  if (status === "error") return `<div class="mph-state mph-state--error" role="alert">Could not load hotspots: ${esc(error || "unknown error")}</div>`;
  if (emptyPeriod) return `<div class="mph-state">No pollution data for this period.</div>`;
  if (!total || !hotspot) {
    return `<div class="mph-state">No pollution hotspots could be ranked from the available Mithi data.</div>`;
  }
  const v = hotspotView(dataset, hotspot, total);
  const pills = CLASS_LAYER_IDS.map((id) => {
    const p = v.classes[id];
    const dot = p.color ? `<i class="mph-dot" style="background:${esc(p.color)}"></i>` : "";
    const tip = p.reason ? ` title="${esc(p.reason)}"` : "";
    return `<div class="mph-row"><span class="mph-k">${CLASS_TITLES[id]}</span><span class="mph-v mph-v--${p.status}"${tip}>${dot}${esc(p.text)} <small>image ${esc(v.classDates[id])}</small></span></div>`;
  }).join("");
  return `
    <div class="mph-head">
      <span class="mph-rank">#${esc(v.rankText)}</span>
      <span class="mph-name">${esc(v.name)}</span>
    </div>
    <div class="mph-grid">
      ${row("Chainage", v.chainage)}
      ${row("Coordinates", v.coords)}
      ${row("BOD (peak)", v.bod)}
      ${row("COD (peak)", v.cod)}
      ${row("BOD / COD mean", `${v.meanBod} / ${v.meanCod}`)}
      ${row("Score", v.score, `<em class="mph-tag">estimated</em>`)}
      ${row("Percentile BOD / COD", `${v.bodPercentile} / ${v.codPercentile}`)}
      ${row("Pixels in cluster", v.pixelCount)}
    </div>
    <div class="mph-sec">Context classifications · dates may differ from BOD/COD</div>
    <div class="mph-grid">${pills}</div>
    <div class="mph-sec">Provenance</div>
    <div class="mph-grid">
      ${row("Observation date", v.observationDate, v.observationNote ? ` <small>(${esc(v.observationNote)})</small>` : "")}
      ${row("BOD / COD basis", v.bodCodQuality)}
      ${row("Source", v.source)}
    </div>
    <p class="mph-note">Rank = relative organic-load percentile (BOD &amp; COD). It orders Mithi pixels against each other; it is not a regulatory limit.</p>`;
}

export function mountPollutionHotspotPanel(root, { getLayer, onVisibilityChange } = {}) {
  const dock = document.createElement("aside");
  dock.className = "mph-dock";
  dock.id = "mph-dock";
  dock.hidden = true;
  dock.setAttribute("aria-label", "Mithi pollution hotspots");
  dock.innerHTML = `
    <div class="mph-bar">
      <div class="mph-title"><strong>Pollution hotspots</strong><div class="mph-period-controls" aria-label="Pollution observation period">
        <select class="mph-year" aria-label="Pollution year" disabled><option value="">Year unavailable</option></select>
        <select class="mph-month" aria-label="Pollution month" disabled><option value="">Month unavailable</option></select>
      </div></div>
      <button type="button" class="mph-close" aria-label="Close pollution hotspots">×</button>
    </div>
    <div class="mph-period-note" role="status"></div>
    <div class="mph-body"></div>
    <div class="mph-nav">
      <button type="button" class="mph-prev" aria-label="Previous hotspot">‹ Prev</button>
      <button type="button" class="mph-next" aria-label="Next hotspot">Next ›</button>
    </div>`;
  root.appendChild(dock);
  const body = dock.querySelector(".mph-body");
  const prev = dock.querySelector(".mph-prev");
  const next = dock.querySelector(".mph-next");
  const yearSelect = dock.querySelector(".mph-year");
  const monthSelect = dock.querySelector(".mph-month");
  let open = false;
  let index = 0;

  const layer = () => getLayer?.();
  const list = () => layer()?.getHotspots?.() || [];

  function render() {
    const l = layer();
    const st = l?.getStatus?.() || { status: "idle" };
    const periods=st.periodOptions||[];
    if(periods.length) {
      const years=[...new Set(periods.map(p=>p.year))].sort((a,b)=>a-b);
      yearSelect.innerHTML=years.map(y=>`<option value="${y}">${y}</option>`).join("");
      monthSelect.innerHTML=`<option value="">Select month</option>${Array.from({length:12},(_,i)=>`<option value="${String(i+1).padStart(2,"0")}">${new Date(2000,i,1).toLocaleString("en",{month:"long"})}</option>`).join("")}`;
      yearSelect.disabled=monthSelect.disabled=false;
      const [year,month]=(st.period||"").split("-");yearSelect.value=year||"";monthSelect.value=month||"";
      dock.querySelector(".mph-period-note").textContent=st.emptyPeriod?"No pollution data for this period.":`Showing BOD/COD observations for ${month?new Date(2000,Number(month)-1,1).toLocaleString("en",{month:"long"})+" ":""}${year}.`;
    } else {
      yearSelect.disabled=monthSelect.disabled=true;
      yearSelect.innerHTML='<option value="">Year unavailable</option>';
      monthSelect.innerHTML='<option value="">Month unavailable</option>';
      dock.querySelector(".mph-period-note").textContent=st.undatedSnapshot
        ? "Undated BOD/COD snapshot · month/year filtering requires dated observations. This is not a time series."
        : "No dated pollution observations are available.";
    }
    const hs = list();
    const selId = l?.getSelectedId?.();
    const i = hs.findIndex((h) => h.id === selId);
    if (i >= 0) index = i;
    const hotspot = i >= 0 ? hs[i] : null;
    if (st.status === "ready" && st.emptyPeriod) {
      body.innerHTML = `<div class="mph-state">No pollution data for this period.</div>`;
    } else if(st.status === "ready" && st.emptyHotspots) {
      body.innerHTML = `<div class="mph-state">Pollution observations are available for this period, but no hotspots met the ranking criteria.</div>`;
    } else if (st.status === "ready" && hs.length && !hotspot) {
      body.innerHTML = `<div class="mph-state">${hs.length} ranked hotspots${st.undatedSnapshot?" in the undated snapshot":" for the selected period"}. Click a marker or press Next to inspect one.</div>`;
    } else {
      body.innerHTML = renderDockHtml({ status: st.status, error: st.error, dataset: l?.getData?.(), hotspot, total: hs.length, emptyPeriod:st.emptyPeriod });
    }
    prev.disabled = next.disabled = hs.length === 0;
  }

  function step(delta) {
    const hs = list();
    if (!hs.length) return;
    const l = layer();
    const cur = hs.findIndex((h) => h.id === l.getSelectedId());
    const n = cur < 0 ? (delta > 0 ? 0 : hs.length - 1) : (cur + delta + hs.length) % hs.length;
    l.focusHotspot(hs[n].id);
  }

  async function setOpen(on) {
    open = !!on;
    dock.hidden = !open;
    const l = layer();
    l?.setVisible?.(open);
    onVisibilityChange?.(open);
    document.dispatchEvent(new CustomEvent(HOTSPOT_TOGGLE_EVENT, { detail: { open } }));
    if (!open) return;
    render();
    try {
      await l?.ensureLoaded?.();
    } catch {
      /* status exposes the error */
    }
    render();
  }

  prev.addEventListener("click", () => step(-1));
  next.addEventListener("click", () => step(1));
  const changePeriod=()=>{
    const year=yearSelect.value,month=monthSelect.value;
    if(year&&month) layer()?.setPeriod?.(`${year}-${month}`);
    else layer()?.setPeriod?.(null);
  };
  yearSelect.addEventListener("change",changePeriod);
  monthSelect.addEventListener("change",changePeriod);
  dock.querySelector(".mph-close").addEventListener("click", () => setOpen(false));
  document.addEventListener("mithi-pollution-hotspot-select", render);
  document.addEventListener("mithi-pollution-hotspot-updated", render);

  return { open: () => setOpen(true), close: () => setOpen(false), toggle: () => setOpen(!open), isOpen: () => open, render, step };
}
