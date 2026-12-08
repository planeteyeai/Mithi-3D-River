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

const BUG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2.2l1.7 2.9h3.4v3.4L20 10.2 18.8 12 20 13.8l-2.9 1.7v3.4h-3.4L12 21.8l-1.7-2.9H6.9v-3.4L4 13.8 5.2 12 4 10.2l2.9-1.7V5.1h3.4L12 2.2zM12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6z"/></svg>`;
const FLASK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 2h6v2h-1v5.1l4.6 7.6A3.2 3.2 0 0 1 15.9 22H8.1a3.2 3.2 0 0 1-2.7-5.3L10 9.1V4H9V2z"/></svg>`;
const LEAF = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 19c8-.8 13-7.2 14-15.2C11 5 6.2 10.2 5 19zm2.4-2.1C8.6 12.4 12.2 8.6 16.8 7 15.2 11.2 12.2 14.6 7.4 16.9z"/></svg>`;
const ATOM = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM12 3c2.8 3.2 4.2 6.2 4.2 9S14.8 17.8 12 21c-2.8-3.2-4.2-6.2-4.2-9S9.2 6.2 12 3zm0 0c3.2 2.8 6.2 4.2 9 4.2S15.2 9.2 12 12c-3.2-2.8-6.2-4.2-9-4.2S8.8 5.8 12 3z"/></svg>`;
const TUBE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 2h2.2v10.2a4.2 4.2 0 1 0 3.6 0V2H16v10.6a6.2 6.2 0 1 1-8 0V2z"/></svg>`;

const mg = (v) => (Number.isFinite(Number(v)) ? Number(v).toFixed(2) : "N/A");

function tone(kind, text) {
  const t = String(text || "").toLowerCase();
  if (!text || t === "n/a") return "is-na";
  if (/hyper|extreme|highly|severe/.test(t)) return "is-hot";
  if (kind === "nitrogen" && /high/.test(t)) return "is-high";
  if (/high/.test(t)) return "is-hot";
  if (/moderate|medium|meso/.test(t)) return "is-mid";
  if (/low|good|oligo/.test(t)) return "is-ok";
  return "is-mid";
}

/** Compact bottom bar for the selected hotspot (BOD/COD + context classes). Missing values stay "N/A". */
export function renderBottomDockHtml({ dataset, hotspot, total }) {
  const v = hotspotView(dataset, hotspot, total);
  const pill = (kind, label, icon, cls, suffix) => {
    const raw = v.classes[kind]?.text || "N/A";
    const text = raw === "N/A" || !suffix || new RegExp(suffix, "i").test(raw) ? raw : `${raw} ${suffix}`;
    return `<div class="php-cell php-class"><span class="php-ico ${cls}" aria-hidden="true">${icon}</span><div><span class="php-label">${label}</span><b class="php-pill ${tone(kind, text)}"${v.classes[kind]?.reason ? ` title="${esc(v.classes[kind].reason)}"` : ""}>${esc(text)}</b></div></div>`;
  };
  return `
    <div class="php-cell php-nav">
      <span class="php-badge" aria-hidden="true">${BUG}</span>
      <div class="php-nav-copy"><strong>RANK ${esc(hotspot.rank)} / ${esc(total)}</strong><em>${esc(total)} Sites</em></div>
      <div class="php-steps">
        <button type="button" class="php-step" data-step="-1" aria-label="Previous hotspot">‹</button>
        <button type="button" class="php-step" data-step="1" aria-label="Next hotspot">›</button>
      </div>
    </div>
    <div class="php-cell php-measure"><span class="php-ico" aria-hidden="true">${FLASK}</span><div><span class="php-label">BOD</span><span class="php-value">${mg(hotspot.maxBod)} <small>mg/L</small></span></div></div>
    <div class="php-cell php-measure"><span class="php-ico" aria-hidden="true">${FLASK}</span><div><span class="php-label">COD</span><span class="php-value">${mg(hotspot.maxCod)} <small>mg/L</small></span></div></div>
    ${pill("eutrophication", "Eutrophication", LEAF, "is-algae", "")}
    ${pill("nitrogen", "Nitrogen Risk", ATOM, "is-nitro", "nitrogen risk")}
    ${pill("coliform", "Coliform Risk", TUBE, "is-coli", "coliform")}`;
}

export function mountPollutionHotspotPanel(root, { getLayer, onVisibilityChange } = {}) {
  const dock = document.createElement("section");
  dock.className = "php-dock map-chrome";
  dock.id = "mph-dock";
  dock.hidden = true;
  dock.setAttribute("aria-label", "Selected pollution hotspot");
  root.appendChild(dock);
  let open = false;

  const layer = () => getLayer?.();
  const list = () => layer()?.getHotspots?.() || [];

  function render() {
    const l = layer();
    const st = l?.getStatus?.() || { status: "idle" };
    const hs = list();
    if (st.status === "loading" || st.status === "idle") {
      dock.innerHTML = `<p class="php-empty">Loading pollution hotspots…</p>`;
      return;
    }
    if (st.status === "error") {
      dock.innerHTML = `<p class="php-empty">DATA UNAVAILABLE · ${esc(st.error || "load failed")}</p>`;
      return;
    }
    if (!hs.length) {
      dock.innerHTML = `<p class="php-empty">DATA UNAVAILABLE</p>`;
      return;
    }
    const selId = l?.getSelectedId?.();
    const hotspot = hs.find((h) => h.id === selId) || hs[0];
    dock.innerHTML = renderBottomDockHtml({ dataset: l?.getData?.(), hotspot, total: hs.length });
    dock.querySelectorAll("[data-step]").forEach((btn) => btn.addEventListener("click", () => step(Number(btn.dataset.step))));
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
    if (!open) {
      dock.innerHTML = "";
      return;
    }
    render();
    try {
      await l?.ensureLoaded?.();
    } catch {
      /* status exposes the error */
    }
    render();
    // Open on the top-ranked site so the card + nearby-area labels appear immediately.
    const first = list()[0];
    if (open && first && !l?.getSelectedId?.()) l.focusHotspot(first.id);
  }

  document.addEventListener("mithi-pollution-hotspot-select", () => open && render());
  document.addEventListener("mithi-pollution-hotspot-updated", () => open && render());

  return { open: () => setOpen(true), close: () => setOpen(false), toggle: () => setOpen(!open), isOpen: () => open, render, step };
}
