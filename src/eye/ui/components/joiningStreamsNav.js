import { ChevronLeft, ChevronRight, Minimize2, Maximize2 } from "lucide";
import * as THREE from "three";
import { lucideHtml } from "../icons.js";
import { state } from "../../state.js";
import { sampleBodCodAtLonLat } from "../../services/bodCodPixelService.js";
import {
  streamBodCodOriginal,
  streamBodCodFor,
  streamBodCodAtPoint,
  listStreamsBodCod,
  bodLevel,
  codLevel,
  fmtMgL,
  streamsBodCodMeta,
  ensureStreamsBodCod,
} from "../../data/streamsBodCod.js";
import {
  fetchNadiTwinStreamLive,
  fetchNadiTwinStreamProfile,
} from "../../services/hydrology/naditwinApi.js";
import { metersToStation } from "../../scene/chainageMarkers.js";

/**
 * Compact drainage navigator above the chainage ruler.
 * ‹  Name (D-n)  i / N  ›
 */
export function mountJoiningStreamsNav(root) {
  const names = [
    "CSMIA Runway / Kurla West Drain", "Kapadia Nagar / Kurla West Drain",
    "BKC East / Trade Centre Drain", "Kalina / Kolekalyan Nallah",
    "Chunabhatti / Everard Nagar Drain", "Vakola Nallah (Kherwadi / BKC)",
    "Dharavi Nallah (Sion–Dharavi)", "Matunga Labour Camp / Dharavi Drain",
    "Bandra East / Kalanagar Nallah", "Mahim Nature Park / Dharavi West Nallah",
  ];
  const official = new Set([6, 7, 10]);
  const el = document.createElement("div");
  el.className = "joining-streams-nav map-chrome";
  el.id = "joining-streams-nav";
  el.hidden = true;
  el.setAttribute("aria-label", "Joining streams navigation");
  el.innerHTML = `
    <button type="button" class="joining-streams-nav__btn" id="js-nav-prev" aria-label="Previous drainage">
      ${lucideHtml(ChevronLeft, { size: 18, strokeWidth: 2.25 })}
    </button>
    <div class="joining-streams-nav__body">
      <div class="joining-streams-nav__name" id="js-nav-name">—</div>
      <div class="joining-streams-nav__meta" id="js-nav-meta">0 / 0</div>
      <div class="joining-streams-nav__wq" id="js-nav-wq" hidden></div>
    </div>
    <button type="button" class="joining-streams-nav__btn" id="js-nav-next" aria-label="Next drainage">
      ${lucideHtml(ChevronRight, { size: 18, strokeWidth: 2.25 })}
    </button>
  `;
  root.appendChild(el);

  const nameEl = el.querySelector("#js-nav-name");
  const metaEl = el.querySelector("#js-nav-meta");
  const wqEl = el.querySelector("#js-nav-wq");
  const dock = document.getElementById("joining-streams-dock");
  if (dock) el.appendChild(dock);
  let dockMinimized = false;
  const minmaxBtn = dock?.querySelector("#js-dock-minmax");
  if (minmaxBtn) {
    minmaxBtn.innerHTML = lucideHtml(Minimize2, { size: 13, strokeWidth: 2.25 });
  }
  function setDockMinimized(on) {
    dockMinimized = !!on;
    dock?.classList.toggle("is-minimized", dockMinimized);
    if (minmaxBtn) {
      minmaxBtn.setAttribute("aria-expanded", dockMinimized ? "false" : "true");
      minmaxBtn.setAttribute(
        "aria-label",
        dockMinimized ? "Maximize joining streams panel" : "Minimize joining streams panel",
      );
      minmaxBtn.title = dockMinimized ? "Maximize" : "Minimize";
      minmaxBtn.innerHTML = lucideHtml(dockMinimized ? Maximize2 : Minimize2, {
        size: 13,
        strokeWidth: 2.25,
      });
    }
  }
  const byNumber = new Map();
  let selectedNumber = 1;
  /** @type {string|number} "all" | 0 | 1 | 2 … */
  let selectedSection = "all";
  /** @type {Map<number, Array<{j:number,name:string,length_m?:number}>>} */
  const sectionsByNumber = new Map();
  let positionPct = 0;
  let riverValues = { bod: null, cod: null };
  let riverSamples = [];
  let riverSamplesLive = false;
  let probeVisible = false;
  let liveOverrides = new Map();
  /** @type {Map<number, { qAvg: number|null, qOutfall: number|null, qPeak24: number|null, qMin: number|null, qMax: number|null, lengthM: number|null, rows: object[], fetchedAt: number }>} */
  const dischargeByNumber = new Map();
  let dischargeToken = 0;
  const probeLabel = document.createElement("div");
  probeLabel.id = "label-probe";
  probeLabel.className = "joining-probe-pin";
  probeLabel.hidden = true;
  probeLabel.setAttribute("aria-hidden", "true");
  probeLabel.innerHTML =
    '<div class="joining-probe-pin__label" id="label-probe-ch-text">—</div>' +
    '<div class="joining-probe-pin__head" aria-hidden="true"></div>' +
    '<div class="joining-probe-pin__stick" aria-hidden="true"></div>' +
    // Keep hidden fields so existing paintRiverReadout queries still resolve.
    '<span hidden id="label-probe-title"></span>' +
    '<span hidden id="label-probe-pct"></span>' +
    '<span hidden id="label-probe-q"></span>' +
    '<span hidden id="label-probe-ch"></span>' +
    '<span hidden id="label-probe-bod"></span>' +
    '<span hidden id="label-probe-cod"></span>';
  root.appendChild(probeLabel);
  const hoverTooltip = document.createElement("div");
  hoverTooltip.id = "hover-tooltip";
  hoverTooltip.className = "joining-hover-tooltip joining-hover-tooltip--logo";
  hoverTooltip.hidden = true;
  root.appendChild(hoverTooltip);
  /** Tiny map pin only — full data lives beside the logo. */
  const hoverPin = document.createElement("div");
  hoverPin.id = "joining-hover-pin";
  hoverPin.className = "joining-hover-pin";
  hoverPin.hidden = true;
  hoverPin.setAttribute("aria-hidden", "true");
  root.appendChild(hoverPin);
  let probeWorld = null;
  const probeNdc = new THREE.Vector3();
  const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function computeWangS2BodCod(bands = {}) {
    const B2 = Number(bands.B2 ?? bands.b2);
    const B3 = Number(bands.B3 ?? bands.b3);
    const B4 = Number(bands.B4 ?? bands.b4);
    const B4s2 = Number(bands.B4_s2 ?? bands.b4_s2 ?? bands.B4S2);
    const B5s2 = Number(bands.B5_s2 ?? bands.b5_s2 ?? bands.B5S2);
    const B8s2 = Number(bands.B8_s2 ?? bands.b8_s2 ?? bands.B8S2);
    if (![B2, B3, B4, B4s2, B5s2, B8s2].every(Number.isFinite)) return null;
    const bodWang = 1.79 - 0.789 * B2 + 52.36 * B3 - 3.28 * B4;
    const bod = Math.max(0, bodWang * 4.641372171364311 - 20.97234943238684);
    const tss = clamp01((B4s2 / Math.max(1e-9, B8s2)) / 5);
    const ndci = clamp01(((B5s2 - B4s2) / Math.max(1e-9, B5s2 + B4s2) + 1) / 2);
    return { bod, cod: Math.max(0, bod * 2 + tss * 8 + ndci * 6) };
  }

  function endpointBands(data, endpoint) {
    const candidates = endpoint === "source"
      ? [data?.sourceBands, data?.srcBands, data?.source_bands, data?.src_bands, data?.bands?.source, data?.bands?.src, data?.sentinel2?.source, data?.sentinel_2?.source]
      : [data?.confluenceBands, data?.outfallBands, data?.confBands, data?.confluence_bands, data?.outfall_bands, data?.conf_bands, data?.bands?.confluence, data?.bands?.outfall, data?.bands?.conf, data?.sentinel2?.confluence, data?.sentinel_2?.confluence];
    return candidates.find((candidate) => candidate && typeof candidate === "object") || null;
  }

  function recordNumber(rec) {
    const text = [rec?.meta?.name, rec?.meta?.nameEn, rec?.name, rec?.displayName, rec?.meta?.description].filter(Boolean).join(" ");
    const m = /upstream\s*0*(\d+)/i.exec(text) || /stream[_\s-]*0*(\d+)/i.exec(text);
    return m ? Number(m[1]) : 0;
  }

  function selectedRecord() { return byNumber.get(selectedNumber) || null; }
  function telemetryRiverWq() {
    const read = (id) => {
      const raw = document.getElementById(id)?.textContent || "";
      const value = Number.parseFloat(raw.replace(/,/g, ""));
      return Number.isFinite(value) ? value : null;
    };
    return { bod: read("weather-bod"), cod: read("weather-cod") };
  }
  function confluenceWq(n) {
    const live = liveOverrides.get(n) || byNumber.get(n)?.liveWaterQuality || {};
    const conf = live.confWq || live.conf_wq || {};
    const river = live.riverWq || live.river_wq || {};
    const telemetry = telemetryRiverWq();
    const pick = (...values) => {
      const valid = values
        .map((v) => v == null || v === "" ? NaN : Number(v))
        .filter((v) => Number.isFinite(v));
      return valid.find((v) => v > 0) ?? valid.find((v) => v !== 0) ?? null;
    };
    return {
      // Never substitute a stream outfall/mean for a missing river reading.
      bod: pick(river.bod, river.bod_mean, live.river_bod, live.river_bod_mean, riverValues.bod, telemetry.bod, conf.river_bod),
      cod: pick(river.cod, river.cod_mean, live.river_cod, live.river_cod_mean, riverValues.cod, telemetry.cod, conf.river_cod),
    };
  }

  function paintRiverReadout() {
    if (!dock) return;
    const river = confluenceWq(selectedNumber);
    const bod = fmtMgL(river.bod);
    const cod = fmtMgL(river.cod);
    const bodEl = dock.querySelector("#js-river-bod");
    const codEl = dock.querySelector("#js-river-cod");
    if (bodEl && bodEl.textContent !== bod) bodEl.textContent = bod;
    if (codEl && codEl.textContent !== cod) codEl.textContent = cod;
  }

  function interpolatedWq(n, progress) {
    const rec = byNumber.get(n);
    const base = streamBodCodFor(rec || `Upstream ${String(n).padStart(2, "0")}`) || streamBodCodOriginal(rec) || {};
    const ordered = rec?.orderedPts || rec?.pts || [];
    const sourcePoint = ordered[0];
    const outfallPoint = ordered[ordered.length - 1];
    const sourceSample = Number.isFinite(sourcePoint?.lon) && Number.isFinite(sourcePoint?.lat)
      ? streamBodCodAtPoint(rec, sourcePoint.lon, sourcePoint.lat) : null;
    const outfallSample = Number.isFinite(outfallPoint?.lon) && Number.isFinite(outfallPoint?.lat)
      ? streamBodCodAtPoint(rec, outfallPoint.lon, outfallPoint.lat) : null;
    const live = liveOverrides.get(n) || rec?.liveWaterQuality || {};
    // A stream-wide band sample is not enough to infer both endpoints.
    const srcComputed = computeWangS2BodCod(endpointBands(live, "source") || {});
    const confComputed = computeWangS2BodCod(endpointBands(live, "confluence") || {});
    const src = live.srcWq || live.src_wq || {
      bod: live.bod_src ?? live.bod_src_mean ?? srcComputed?.bod ?? sourceSample?.bod ?? base.bodMean ?? base.bod,
      cod: live.cod_src ?? live.cod_src_mean ?? srcComputed?.cod ?? sourceSample?.cod ?? base.codMean ?? base.cod,
    };
    const conf = live.confWq || live.conf_wq || {
      // A stream's 100% value is its own outfall sample. Never substitute
      // the separate Mithi River value when the stream sample is absent.
      bod: live.bod_conf ?? live.bod_confluence ?? live.conf_bod ?? live.confBod ?? live.bod_outfall ?? confComputed?.bod ?? outfallSample?.bod ?? base.bodMean ?? base.bod ?? src.bod,
      cod: live.cod_conf ?? live.cod_confluence ?? live.conf_cod ?? live.confCod ?? live.cod_outfall ?? confComputed?.cod ?? outfallSample?.cod ?? base.codMean ?? base.cod ?? src.cod,
    };
    const t = clamp01(progress);
    const eased = t * t * (3 - 2 * t);
    const mix = (a, b) => {
      const av = a == null || a === "" ? NaN : Number(a);
      const bv = b == null || b === "" ? NaN : Number(b);
      if (Number.isFinite(av) && Number.isFinite(bv)) return av + (bv - av) * eased;
      return Number.isFinite(av) ? av : Number.isFinite(bv) ? bv : null;
    };
    return { bod: mix(src.bod ?? src.bod_src ?? src.bod_mean, conf.bod ?? conf.bod_src ?? conf.bod_mean), cod: mix(src.cod ?? src.cod_src ?? src.cod_mean, conf.cod ?? conf.cod_src ?? conf.cod_mean) };
  }

  function setLayerVisible(on) {
    probeVisible = !!on;
    if (dock) dock.hidden = !probeVisible;
    probeLabel.hidden = !probeVisible;
    probeLabel.style.display = probeVisible ? "flex" : "none";
    probeLabel.style.pointerEvents = "none";
    probeLabel.style.zIndex = "70";
    hoverTooltip.hidden = true;
    window.__MM_SCENE__?.setJoiningProbeVisible?.(probeVisible);
    if (probeVisible) {
      paintDock();
      void refreshDischarge(selectedNumber);
      void refreshLiveBodCod();
    }
  }

  function fmtQ(v) {
    if (v == null || !Number.isFinite(Number(v))) return "--";
    const n = Number(v);
    return n >= 10 ? n.toFixed(2) : n.toFixed(3);
  }

  function fmtLen(m) {
    if (m == null || !Number.isFinite(Number(m)) || Number(m) <= 0) return "--";
    const n = Number(m);
    if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 1 : 2)} km`;
    return `${Math.round(n)} m`;
  }

  function rangeFromRows(rows) {
    let qMin = null;
    let qMax = null;
    for (const r of rows || []) {
      const q = r?.q_now == null ? NaN : Number(r.q_now);
      if (!Number.isFinite(q)) continue;
      if (qMin == null || q < qMin) qMin = q;
      if (qMax == null || q > qMax) qMax = q;
    }
    return { qMin, qMax };
  }

  function lengthFromPack(pack, rec) {
    const fromCurve = Number(rec?.fullCurveLength || rec?.lengthM || rec?.curveLength);
    if (Number.isFinite(fromCurve) && fromCurve > 0) return fromCurve;
    const fromLive = Number(pack?.lengthM);
    if (Number.isFinite(fromLive) && fromLive > 0) return fromLive;
    const rows = pack?.rows || [];
    if (rows.length) {
      const chs = rows.map((r) => Number(r.ch_m)).filter(Number.isFinite);
      if (chs.length) return Math.max(...chs) - Math.min(...chs);
    }
    return null;
  }

  /**
   * Live discharge at a position along the stream — matches NadiTwin
   * "Discharge along chainage" (~10 m points), not the stream average.
   */
  function buildSortedRows(rows) {
    return (rows || [])
      .map((r) => ({
        ch_m: Number(r.ch_m),
        q_now: r.q_now == null ? null : Number(r.q_now),
        q_peak24: r.q_peak24 == null ? null : Number(r.q_peak24),
        label: r.label || null,
      }))
      .filter((r) => Number.isFinite(r.ch_m))
      .sort((a, b) => a.ch_m - b.ch_m);
  }

  function dischargeAtProgress(n, progress01) {
    const pack = dischargeByNumber.get(n);
    if (!pack) {
      return { q: null, qPoint: null, qAvg: null, qOutfall: null, qPeak24: null, label: null, ch_m: null };
    }
    // Use rows sorted once at fetch time — never re-sort on scrub/hover/paint.
    const rows = pack.sortedRows || pack.rows || [];
    let qPoint = null;
    let label = null;
    let ch_m = null;
    if (rows.length) {
      const t = clamp01(progress01);
      const chMin = rows[0].ch_m;
      const chMax = rows[rows.length - 1].ch_m;
      const targetCh = Number.isFinite(chMax) && chMax > chMin
        ? chMin + t * (chMax - chMin)
        : chMin;
      ch_m = targetCh;
      if (rows.length === 1 || targetCh <= rows[0].ch_m) {
        qPoint = Number.isFinite(rows[0].q_now) ? rows[0].q_now : null;
        label = rows[0].label;
      } else if (targetCh >= rows[rows.length - 1].ch_m) {
        const last = rows[rows.length - 1];
        qPoint = Number.isFinite(last.q_now) ? last.q_now : null;
        label = last.label;
      } else {
        let lo = 0;
        let hi = rows.length - 1;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (rows[mid].ch_m <= targetCh) lo = mid;
          else hi = mid;
        }
        const a = rows[lo];
        const b = rows[hi] || a;
        const span = (b.ch_m - a.ch_m) || 1;
        const u = (targetCh - a.ch_m) / span;
        const aq = Number.isFinite(a.q_now) ? a.q_now : null;
        const bq = Number.isFinite(b.q_now) ? b.q_now : null;
        if (aq != null && bq != null) qPoint = aq + (bq - aq) * u;
        else qPoint = aq ?? bq;
        label = u < 0.5 ? a.label : b.label;
      }
    }
    // Prefer chainage-local live Q; fall back to outfall / avg only if missing.
    // Treat non-finite only as missing — real 0.0 near the source is valid.
    const q = Number.isFinite(qPoint) ? qPoint : (pack.qOutfall ?? pack.qAvg);
    return {
      q,
      qPoint: Number.isFinite(qPoint) ? qPoint : null,
      qAvg: pack.qAvg,
      qOutfall: pack.qOutfall,
      qPeak24: pack.qPeak24,
      label,
      ch_m,
    };
  }

  let dischargeInFlight = null;

  async function refreshDischarge(streamNum = null) {
    // Prefer the selected stream first so the dock/arrow stay responsive.
    // Full catalogue refresh is staggered to avoid main-thread freezes.
    const fetchAll = streamNum == null;
    // Collapse overlapping full refreshes (geology + setJoiningStreams both fire).
    if (fetchAll && dischargeInFlight) return dischargeInFlight;

    const primary = Math.min(10, Math.max(1, Number(streamNum) || selectedNumber || 1));
    const my = ++dischargeToken;

    async function fetchOne(n) {
      const idx = n - 1;
      const [livePack, profPack] = await Promise.all([
        fetchNadiTwinStreamLive(idx, "all"),
        fetchNadiTwinStreamProfile(idx),
      ]);
      if (my !== dischargeToken) return null;
      const live = livePack?.data || livePack?.raw || {};
      const profile = profPack?.data || profPack?.raw || {};
      const sectionMeta =
        live.sections ||
        live.stream?.sections ||
        (profile.sections || []).map((s) => ({
          j: s.j,
          name: s.name,
          length_m: s.length_m,
          n_chainages: (s.rows || []).length,
        })) ||
        [];
      if (Array.isArray(sectionMeta) && sectionMeta.length) {
        sectionsByNumber.set(n, sectionMeta);
      }
      const rows = (profile.sections || []).flatMap((s) => s.rows || []);
      const sortedRows = buildSortedRows(rows);
      const mm = live.minmax_now;
      const fromLiveMin = Number(mm?.min?.q);
      const fromLiveMax = Number(mm?.max?.q);
      const fromRows = rangeFromRows(sortedRows.map((r) => ({ q_now: r.q_now })));
      const lengthM = Number(
        live.length_m ?? live.total_length_m ?? profile.length_m ?? profile.total_length_m,
      );
      const pack = {
        qAvg: Number.isFinite(Number(live.q_avg_now)) ? Number(live.q_avg_now) : null,
        qOutfall: Number.isFinite(Number(live.q_outfall_now)) ? Number(live.q_outfall_now) : null,
        qPeak24: Number.isFinite(Number(live.q_avg_peak24)) ? Number(live.q_avg_peak24) : null,
        qMin: Number.isFinite(fromLiveMin) ? fromLiveMin : fromRows.qMin,
        qMax: Number.isFinite(fromLiveMax) ? fromLiveMax : fromRows.qMax,
        lengthM: Number.isFinite(lengthM) && lengthM > 0 ? lengthM : null,
        rows: sortedRows,
        sortedRows,
        sections: sectionMeta,
        fetchedAt: Date.now(),
      };
      dischargeByNumber.set(n, pack);
      window.__MM_SCENE__?.setJoiningDischargeProfile?.(n, pack);
      return pack;
    }

    const run = (async () => {
      try {
        await fetchOne(primary);
        if (my === dischargeToken) paintDock();
        if (!fetchAll || my !== dischargeToken) return;
        // Background: remaining streams one-by-one with a yield between each.
        for (let n = 1; n <= 10; n += 1) {
          if (n === primary) continue;
          if (my !== dischargeToken) break;
          await new Promise((r) => setTimeout(r, 0));
          try {
            await fetchOne(n);
          } catch (err) {
            console.warn("[joining-streams] discharge", n, err?.message || err);
          }
        }
        if (my === dischargeToken) {
          paintDock();
          window.__MM_SCENE__?.setJoiningDischargeProfiles?.(dischargeByNumber);
        }
      } catch (err) {
        console.warn("[joining-streams] discharge", primary, err?.message || err);
      } finally {
        if (dischargeInFlight === run) dischargeInFlight = null;
      }
    })();

    if (fetchAll) dischargeInFlight = run;
    return run;
  }

  async function refreshLiveBodCod() {
    try {
      await ensureStreamsBodCod();
      const session = window.__RIVER_SESSION__ || {};
      const payload = session.results?.["streams-bod-cod"] || session.results?.streams_bod_cod || {};
      const liveStreams = payload.streams || payload.streams_bod_cod || payload.data?.streams || listStreamsBodCod();
      if (liveStreams) {
        updateLiveData({
          streams: liveStreams,
          riverWq: payload.riverWq || payload.river_wq,
          source: streamsBodCodMeta.source || "jalnetra-live",
        });
      }
      paintDock();
    } catch (err) {
      console.warn("[joining-streams] BOD/COD refresh", err?.message || err);
    }
  }

  function paintBranchChips() {
    if (!dock) return;
    const host = dock.querySelector("#js-dock-branches");
    if (!host) return;
    const sections = sectionsByNumber.get(selectedNumber) || dischargeByNumber.get(selectedNumber)?.sections || [];
    const twinBranches = window.__MM_SCENE__?.getJoiningUpstreamBranches?.(selectedNumber) || [];
    // Prefer live/API section count; else twin logical Main+Branch count (09=3, 10=2).
    const logical =
      window.__MM_SCENE__?.getJoiningUpstreamLogicalSections?.(selectedNumber) || null;
    const twinLogical = Array.isArray(logical) ? logical.length : 0;
    const count =
      sections.length > 1
        ? sections.length
        : Math.max(
            sections.length,
            twinLogical || Math.min(3, twinBranches.length),
          );
    if (count <= 1) {
      host.hidden = true;
      host.innerHTML = "";
      return;
    }
    const chips = [];
    for (let j = 0; j < count; j++) {
      const meta = sections[j] || {};
      const label = meta.name || (j === 0 ? "Main line" : `Branch ${j}`);
      const tip =
        j === 0
          ? "Main line — longest stem for this stream (highlights on twin)"
          : `Branch ${j} — side fork of this stream (highlights on twin)`;
      const on =
        String(selectedSection) === String(j) ||
        (selectedSection === "all" && j === 0);
      chips.push(
        `<button type="button" class="js-dock-branch${on ? " on" : ""}" data-section="${j}" title="${tip}">${label}</button>`,
      );
    }
    host.hidden = false;
    host.innerHTML = chips.join("");
  }

  function selectSection(sectionJ, opts = {}) {
    selectedSection = sectionJ == null || sectionJ === "" ? "all" : sectionJ;
    const focusCamera = opts.focusCamera !== false;
    window.__MM_SCENE__?.selectJoiningStreamSection?.(selectedNumber, selectedSection, {
      focusCamera,
      source: opts.source || "dock-section",
    });
    // Sync selectedRecord map to the highlighted branch geometry.
    const branches = window.__MM_SCENE__?.getJoiningUpstreamBranches?.(selectedNumber) || [];
    const j =
      selectedSection === "all"
        ? 0
        : Math.max(0, Math.min(branches.length - 1, Math.round(Number(selectedSection)) || 0));
    if (branches[j]) byNumber.set(selectedNumber, branches[j]);
    paintBranchChips();
    paintDock();
    document.dispatchEvent(
      new CustomEvent("joining-stream-section", {
        detail: {
          number: selectedNumber,
          section: selectedSection,
          source: opts.source || "dock-section",
        },
      }),
    );
  }

  function paintDock() {
    if (!dock) return;
    const n = selectedNumber;
    const rec = selectedRecord();
    const name = names[n - 1] || rec?.displayName || `Stream ${String(n).padStart(2, "0")}`;
    dock.querySelector("#js-stream-number").textContent = `#${String(n).padStart(2, "0")}`;
    dock.querySelector("#js-stream-kind").textContent = official.has(n) ? "Original Name" : "Neighbour Area";
    dock.querySelector("#js-stream-kind").classList.toggle("is-official", official.has(n));
    dock.querySelector("#js-stream-count").textContent = `${n} / 10`;
    const sectionLabel =
      selectedSection === "all" || selectedSection === 0 || selectedSection === "0"
        ? ""
        : ` · ${sectionsByNumber.get(n)?.[Number(selectedSection)]?.name || `Branch ${selectedSection}`}`;
    dock.querySelector("#js-stream-name").textContent = `${name}${sectionLabel}`;
    paintBranchChips();
    const progress = positionPct / 100;
    const { bod, cod } = interpolatedWq(n, progress);
    const qPack = dischargeAtProgress(n, progress);
    const pack = dischargeByNumber.get(n);
    const qEl = dock.querySelector("#js-stream-q");
    if (qEl) qEl.textContent = fmtQ(qPack.q);
    const avgEl = dock.querySelector("#js-stream-q-avg");
    if (avgEl) avgEl.textContent = fmtQ(pack?.qAvg ?? qPack.qAvg);
    const rangeEl = dock.querySelector("#js-stream-q-range");
    if (rangeEl) {
      const qMin = pack?.qMin;
      const qMax = pack?.qMax;
      rangeEl.textContent =
        qMin != null && qMax != null
          ? `${fmtQ(qMin)} – ${fmtQ(qMax)} m³/s`
          : "--";
    }
    const lenEl = dock.querySelector("#js-stream-len");
    if (lenEl) lenEl.textContent = fmtLen(lengthFromPack(pack, rec));
    const pctEl = dock.querySelector("#js-stream-pct");
    if (pctEl) {
      pctEl.textContent = qPack.label
        ? `${positionPct}% · ${qPack.label}`
        : `${positionPct}%`;
    }
    dock.querySelector("#js-stream-bod").textContent = fmtMgL(bod);
    dock.querySelector("#js-stream-cod").textContent = fmtMgL(cod);
    paintRiverReadout();
    dock.querySelector("#js-stream-scrubber").value = String(positionPct);
    dock.querySelector("#js-stream-scrubber").style.setProperty("--progress", `${positionPct}%`);
    probeLabel.querySelector("#label-probe-title").textContent = `Upstream ${String(n).padStart(2, "0")} · ${name}`;
    probeLabel.querySelector("#label-probe-pct").textContent = `\u2022 ${positionPct}%`;
    const probeQ = probeLabel.querySelector("#label-probe-q");
    if (probeQ) probeQ.textContent = fmtQ(qPack.q);
    const probeCh = probeLabel.querySelector("#label-probe-ch");
    if (probeCh) probeCh.textContent = qPack.label ? `· ${qPack.label}` : "";
    probeLabel.querySelector("#label-probe-bod").textContent = fmtMgL(bod);
    probeLabel.querySelector("#label-probe-cod").textContent = fmtMgL(cod);
    // White pin label: river chainage at confluence (or scrub % along drain).
    const pinText = probeLabel.querySelector("#label-probe-ch-text");
    if (pinText) {
      const chM =
        Number(rec?.riverChainageMeters) ||
        Number(rec?.nearestChainageMeters) ||
        Number(rec?.connection?.riverChainage) ||
        Number(rec?.connection?.bankChainage) ||
        Number(rec?.connection?.alongM);
      if (Number.isFinite(chM)) {
        pinText.textContent = metersToStation(chM);
      } else if (qPack.label) {
        pinText.textContent = String(qPack.label).replace(/^·\s*/, "");
      } else {
        pinText.textContent = `#${String(n).padStart(2, "0")} · ${positionPct}%`;
      }
    }
  }

  function selectNumber(n) {
    // Circular: after 10 → 1, before 1 → 10
    const count = Math.max(1, byNumber.size || 10);
    let i = Math.round(Number(n) || 1) - 1;
    i = ((i % count) + count) % count;
    selectedNumber = i + 1;
    selectedSection = "all";
    positionPct = 0;
    const rec = selectedRecord();
    const map2d =
      state.cameraMode === "aerial" ||
      state.cameraMode === "top" ||
      state.cameraMode === "2d";
    if (rec) {
      // 2D: frame the full drain; 3D: dock number may fly the camera.
      window.__MM_SCENE__?.selectJoiningStream?.(rec, {
        focusCamera: true,
        source: "dock-number",
      });
    } else {
      window.__MM_SCENE__?.selectJoiningStreamNumber?.(selectedNumber);
    }
    // Keep Main highlighted by default; branch chips can switch while dock minimized.
    window.__MM_SCENE__?.selectJoiningStreamSection?.(selectedNumber, "all", {
      focusCamera: false,
      source: "dock-number",
    });
    window.setTimeout(() => {
      // Probe at source — camera already framed full stream in 2D (no tip-only pan).
      setPosition(0, { fly: !map2d, durMs: map2d ? 0 : 520 });
    }, 40);
    paintDock();
    void refreshDischarge(selectedNumber);
  }
  /** Step along the drain in ~10 m chainage increments (NadiTwin profile step). */
  function stepSizePct() {
    const rec = selectedRecord();
    const len = Number(rec?.fullCurveLength || rec?.curveLength) || 0;
    if (!(len > 1)) return 5;
    return Math.max(1, Math.min(10, Math.round((10 / len) * 100)));
  }

  /**
   * @param {number} pct
   * @param {{ fly?: boolean, durMs?: number }} [opts]
   */
  function setPosition(pct, opts = {}) {
    positionPct = Math.min(100, Math.max(0, Math.round(Number(pct))));
    if (!probeVisible && state.joiningStreamsMode) setLayerVisible(true);
    window.__MM_SCENE__?.setJoiningProbeVisible?.(true);
    const fly = opts.fly !== false;
    const point = window.__MM_SCENE__?.setJoiningProbePosition?.(positionPct / 100, fly, {
      durMs: opts.durMs,
    });
    probeWorld = point ? new THREE.Vector3(point.x, point.y, point.z) : null;
    paintDock();
    dock?.querySelector("#js-stream-scrubber")?.style.setProperty("--progress", `${positionPct}%`);
    document.dispatchEvent(
      new CustomEvent("joining-stream-position", {
        detail: { stream: selectedNumber, percent: positionPct, point },
      }),
    );
  }
  function updateLiveData(liveArray) {
    const streamRows = liveArray?.streams || liveArray?.streams_bod_cod || liveArray?.data?.streams || liveArray?.records;
    const rows = Array.isArray(streamRows) ? streamRows : Array.isArray(liveArray)
      ? liveArray
      : liveArray && typeof liveArray === "object"
        ? Object.entries(streamRows || liveArray).filter(([, value]) => value && typeof value === "object").map(([name, value]) => ({ name, ...(value || {}) }))
        : null;
    const envelopeRiver = liveArray?.riverWq || liveArray?.river_wq || liveArray?.mainRiverWq || liveArray?.main_bod_cod || {};
    const hasRiverData = Object.keys(envelopeRiver).length > 0 || liveArray?.riverSamples || liveArray?.mainRiverSamples;
    if (!rows && !hasRiverData) return false;
    if (Array.isArray(liveArray?.riverSamples || liveArray?.river_samples || liveArray?.mainRiverSamples || liveArray?.main_river_samples || envelopeRiver.samples || envelopeRiver.points)) {
      riverSamples = liveArray.riverSamples || liveArray.river_samples || liveArray.mainRiverSamples || liveArray.main_river_samples || envelopeRiver.samples || envelopeRiver.points;
      riverSamplesLive = /live|jalnetra/i.test(String(liveArray?.source || ""));
    }
    if (envelopeRiver.bod != null || envelopeRiver.bod_mean != null) riverValues.bod = Number(envelopeRiver.bod ?? envelopeRiver.bod_mean);
    if (envelopeRiver.cod != null || envelopeRiver.cod_mean != null) riverValues.cod = Number(envelopeRiver.cod ?? envelopeRiver.cod_mean);
    for (const row of rows || []) {
      const rawNum = row?.stream ?? row?.stream_id ?? row?.id ?? row?.upstream_number ?? row?.upstream ?? /\d+/.exec(String(row?.name || row?.stream_name || ""))?.[0];
      const n = Number(/\d+/.exec(String(rawNum ?? ""))?.[0] ?? rawNum);
      const num = Number.isFinite(n) ? n : 0;
      const river = row?.riverWq || row?.river_wq || {};
      if (row?.river_bod != null || row?.river_bod_mean != null || river.bod != null || river.bod_mean != null) riverValues.bod = Number(row.river_bod ?? row.river_bod_mean ?? river.bod ?? river.bod_mean);
      if (row?.river_cod != null || row?.river_cod_mean != null || river.cod != null || river.cod_mean != null) riverValues.cod = Number(row.river_cod ?? row.river_cod_mean ?? river.cod ?? river.cod_mean);
      if (num >= 1 && num <= 10) {
        const prior = liveOverrides.get(num) || {};
        const srcCalibrated = computeWangS2BodCod(endpointBands(row, "source") || {});
        const confCalibrated = computeWangS2BodCod(endpointBands(row, "confluence") || {});
        liveOverrides.set(num, {
          ...prior, ...row,
          bod_src: row.bod_src ?? row.bod_src_mean ?? row.bod_source ?? srcCalibrated?.bod ?? prior.bod_src,
          cod_src: row.cod_src ?? row.cod_src_mean ?? row.cod_source ?? srcCalibrated?.cod ?? prior.cod_src,
          // A stream aggregate is not the confluence endpoint; retain only
          // explicit endpoint/band values and otherwise sample its own pixels.
          bod_conf: row.bod_conf ?? row.bod_confluence ?? row.bod_outfall ?? confCalibrated?.bod ?? prior.bod_conf,
          cod_conf: row.cod_conf ?? row.cod_confluence ?? row.cod_outfall ?? confCalibrated?.cod ?? prior.cod_conf,
          srcWq: row.srcWq || row.src_wq || prior.srcWq || prior.src_wq,
          confWq: row.confWq || row.conf_wq || prior.confWq || prior.conf_wq,
          riverWq: row.riverWq || row.river_wq || prior.riverWq || prior.river_wq,
        });
        const target = byNumber.get(num);
        if (target) {
          target.liveWaterQuality = { ...target.liveWaterQuality, ...liveOverrides.get(num) };
          window.__MM_SCENE__?.hoverJoiningStream?.(target, target.liveWaterQuality);
        }
      }
    }
    document.dispatchEvent(new CustomEvent("joining-stream-live-data", { detail: { streams: rows } }));
    paintDock();
    return true;
  }

  function getRiverSampleAtGeo(lon, lat) {
    const pts = riverSamples.map((p) => ({
      lon: Number(p.lon ?? p.longitude), lat: Number(p.lat ?? p.latitude),
      bod: Number(p.bod ?? p.bod_mean ?? p.BOD), cod: Number(p.cod ?? p.cod_mean ?? p.COD),
    })).filter((p) => [p.lon, p.lat, p.bod, p.cod].every(Number.isFinite));
    const samplePoints = () => {
      if (!pts.length) return null;
      const nearest = pts.map((p) => ({ p, d2: (p.lon - lon) ** 2 + (p.lat - lat) ** 2 }))
        .sort((a, b) => a.d2 - b.d2).slice(0, 4);
      // Do not report a distant river pixel as if it were local to this hit.
      if (nearest[0].d2 > 0.011 * 0.011) return null;
      const exact = nearest.find((q) => q.d2 < 1e-12);
      if (exact) return { ...exact.p, source: riverSamplesLive ? "JalNetra live river samples" : "cached river samples" };
      const weighted = (key) => {
        const sumW = nearest.reduce((sum, q) => sum + 1 / Math.max(1e-12, q.d2), 0);
        return nearest.reduce((sum, q) => sum + q.p[key] / Math.max(1e-12, q.d2), 0) / sumW;
      };
      return { bod: weighted("bod"), cod: weighted("cod"), source: riverSamplesLive ? "JalNetra live river samples" : "cached river samples" };
    };
    // Current endpoint samples take priority; otherwise use the shared
    // main-river sampler, which itself prioritizes the fresh JalNetra run.
    if (riverSamplesLive) {
      const endpointSample = samplePoints();
      if (endpointSample) return endpointSample;
    }
    const sharedSample = sampleBodCodAtLonLat(lon, lat);
    if (sharedSample && Number.isFinite(sharedSample.bod) && Number.isFinite(sharedSample.cod)) return sharedSample;
    return samplePoints();
  }

  function getStreamSampleAtPoint(rec, point) {
    if (!rec || !point) return null;
    const n = recordNumber(rec);
    const curve = rec.curve;
    let progress = 0;
    if (n >= 1 && n <= 10 && curve?.getPointAt) {
      let bestD2 = Infinity;
      const sampleCount = 64;
      for (let i = 0; i <= sampleCount; i++) {
        const t = i / sampleCount;
        const p = curve.getPointAt(t);
        const d2 = (p.x - point.x) ** 2 + (p.z - point.z) ** 2;
        if (d2 < bestD2) { bestD2 = d2; progress = t; }
      }
      const q = interpolatedWq(n, progress);
      const qPack = dischargeAtProgress(n, progress);
      return {
        ...q,
        progress,
        discharge: qPack.q,
        dischargeLabel: qPack.label,
        stream: names[n - 1] || rec.displayName,
        source: streamsBodCodMeta.source || "stream reference data",
        observation: !/live|jalnetra/i.test(String(streamsBodCodMeta.source || "")) && streamsBodCodMeta.startDate && streamsBodCodMeta.endDate
          ? `${streamsBodCodMeta.startDate}–${streamsBodCodMeta.endDate}` : "",
      };
    }
    return null;
  }

  function updateProbe(camera) {
    if (!probeVisible) return;
    paintRiverReadout();
    const rec = selectedRecord();
    if (!rec?.curve?.getPointAt) return;
    const p = rec.curve.getPointAt(positionPct / 100);
    const sceneProbe = window.__MM_SCENE__?.getJoiningProbeWorldPosition?.();
    const worldPoint = sceneProbe || { x: p.x, y: p.y + 1.1, z: p.z };
    probeWorld = new THREE.Vector3(worldPoint.x, worldPoint.y, worldPoint.z);
    // Keep pill suppressed while the hover tip is showing (avoids double data).
    if (!hoverTooltip.hidden) {
      probeLabel.hidden = true;
      probeLabel.style.display = "none";
      return;
    }
    if (probeLabel.hidden) {
      probeLabel.hidden = false;
      probeLabel.style.display = "flex";
    }
    if (camera) {
      probeNdc.copy(probeWorld).project(camera);
      const rect = root.querySelector("canvas")?.getBoundingClientRect?.() || { left: 0, top: 0, width: innerWidth, height: innerHeight };
      const x = rect.left + (probeNdc.x * .5 + .5) * rect.width;
      const y = rect.top + (-probeNdc.y * .5 + .5) * rect.height;
      // Anchor pin tip on the 3D probe; label stacks above.
      probeLabel.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
      probeLabel.style.visibility = probeNdc.z < -1 || probeNdc.z > 1 || Math.abs(probeNdc.x) > 1 || Math.abs(probeNdc.y) > 1 ? "hidden" : "visible";
    }
  }

  window.RiverEyeJoiningStreams = {
    updateLiveData,
    getSelected: selectedRecord,
    getPosition: () => positionPct,
    getSelectedSection: () => selectedSection,
    selectSection,
    getRiverWq: (n = selectedNumber) => confluenceWq(n),
    getRiverSampleAtGeo,
    getStreamSampleAtPoint,
    getStreamName: (n) => names[Number(n) - 1] || "",
    getDischarge: (n = selectedNumber, progress01 = positionPct / 100) => dischargeAtProgress(n, progress01),
    getAllDischargeProfiles: () => dischargeByNumber,
    refreshDischarge,
    refreshLiveBodCod,
    setVisible,
    updateProbe,
    computeWangS2BodCod,
  };
  window.updateRiverEyeLiveData = updateLiveData;
  window.addEventListener("planeteye-endpoint", (event) => {
    const session = window.__RIVER_SESSION__ || {};
    if (event.detail?.id === "main-bod-cod" && event.detail?.ok === true) {
      const riverPayload = session.results?.["main-bod-cod"] || session.results?.main_bod_cod || {};
      const points = riverPayload.samples || riverPayload.points || riverPayload.data?.samples || riverPayload.data?.points;
      const q = riverPayload.riverWq || riverPayload.river_wq || riverPayload;
      updateLiveData({ riverWq: q, riverSamples: points, source: event.detail?.live ? "jalnetra-live" : "main-bod-cod-fallback" });
      return;
    }
    if (event.detail?.id !== "streams-bod-cod" || event.detail?.ok !== true) return;
    const payload = session.results?.["streams-bod-cod"] || session.results?.streams_bod_cod || {};
    const liveStreams = payload.streams || payload.streams_bod_cod || payload.data?.streams || listStreamsBodCod();
    if (liveStreams) updateLiveData({ streams: liveStreams, riverWq: payload.riverWq || payload.river_wq });
  });
  window.addEventListener("streams-bod-cod-ready", (event) => {
    if (event.detail?.backend !== true || !Array.isArray(event.detail?.streams)) return;
    updateLiveData({ streams: event.detail.streams, source: event.detail.meta?.source || "jalnetra-live" });
  });

  function dockHoverBesideLogo() {
    const brand = document.getElementById("hud-brand");
    const br = brand?.getBoundingClientRect?.();
    if (br && br.width > 0) {
      const left = Math.min(innerWidth - 280, Math.max(12, br.right + 10));
      const top = Math.max(12, br.top);
      hoverTooltip.style.left = `${left}px`;
      hoverTooltip.style.top = `${top}px`;
      hoverTooltip.style.transform = "none";
      return;
    }
    hoverTooltip.style.left = "max(14px, env(safe-area-inset-left))";
    hoverTooltip.style.top = "max(110px, calc(env(safe-area-inset-top) + 96px))";
    hoverTooltip.style.transform = "none";
  }

  function showHover(data, clientX, clientY) {
    if (!data) {
      hoverTooltip.hidden = true;
      hoverPin.hidden = true;
      // Restore white probe pin once hover tip is gone.
      if (probeVisible) {
        probeLabel.hidden = false;
        probeLabel.style.display = "flex";
      }
      return;
    }
    const lat = Number(data.lat);
    const lon = Number(data.lon);
    const name = data.name || "Mithi River";
    const bod = fmtMgL(Number(data.bod));
    const cod = fmtMgL(Number(data.cod));
    const streamNo = Number(
      data.streamNumber
      ?? (/upstream\s*0*(\d+)/i.exec(String(name))?.[1])
      ?? selectedNumber,
    );
    const progress = Number.isFinite(Number(data.progress)) ? Number(data.progress) : positionPct / 100;
    const qPack = dischargeAtProgress(streamNo, progress);
    const pointQ = Number.isFinite(Number(data.discharge))
      ? Number(data.discharge)
      : (qPack.qPoint ?? qPack.q);
    const qTxt = fmtQ(pointQ);
    const chBit = qPack.label ? ` · ${escapeHtml(qPack.label)}` : "";
    const qLine = qTxt !== "--"
      ? `<span class="js-hov-q">Discharge ${qTxt} m³/s${chBit}</span>`
      : "";
    // Data card docks beside the logo; map keeps only a pin.
    hoverTooltip.innerHTML = `<strong>${escapeHtml(name)}</strong><span>Lat ${Number.isFinite(lat) ? lat.toFixed(6) : "—"}°N · Lon ${Number.isFinite(lon) ? lon.toFixed(6) : "—"}°E</span>${qLine}<span>BOD ${bod} · COD ${cod} mg/L</span>`;
    hoverTooltip.hidden = false;
    dockHoverBesideLogo();
    const px = Math.min(innerWidth - 8, Math.max(8, Number(clientX) || 0));
    const py = Math.min(innerHeight - 8, Math.max(8, Number(clientY) || 0));
    hoverPin.hidden = false;
    hoverPin.style.transform = `translate(${px}px, ${py}px) translate(-50%, -50%)`;
    // Hide probe pill while hover tip is up — same stream data, was stacking.
    probeLabel.hidden = true;
    probeLabel.style.display = "none";
  }

  const dockClick = (selector, action) => dock?.querySelector(selector)?.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation(); action(e);
  });
  dockClick("#js-stream-prev", () => selectNumber(selectedNumber - 1)); // wraps to 10
  dockClick("#js-stream-next", () => selectNumber(selectedNumber + 1)); // wraps to 1
  dockClick("#js-focus-foam", () => window.__MM_SCENE__?.focusJoiningStreamFoam?.());
  dockClick("#js-focus-all", () => window.__MM_SCENE__?.overviewJoiningStreams?.());
  dockClick("#js-dock-minmax", () => setDockMinimized(!dockMinimized));
  dockClick("#js-step-back", () => setPosition(positionPct - stepSizePct(), { fly: true, durMs: 420 }));
  dockClick("#js-step-forward", () => setPosition(positionPct + stepSizePct(), { fly: true, durMs: 420 }));
  dock?.querySelector("#js-dock-branches")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-section]");
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    selectSection(btn.getAttribute("data-section"), { focusCamera: true, source: "dock-branch" });
  });
  document.addEventListener("joining-stream-section", (e) => {
    if (e.detail?.source === "dock-section" || e.detail?.source === "dock-branch") return;
    const n = Number(e.detail?.number);
    if (Number.isFinite(n) && n >= 1) selectedNumber = n;
    if (e.detail?.section != null) selectedSection = e.detail.section;
    paintBranchChips();
    paintDock();
  });
  document.addEventListener("joining-stream-charts-select", (e) => {
    const n = Number(e.detail?.number);
    if (!Number.isFinite(n) || n < 1) return;
    selectedNumber = n;
    if (e.detail?.section != null) selectedSection = e.detail.section;
    paintDock();
  });
  dock?.addEventListener("pointerdown", (e) => e.stopPropagation());
  let scrubFlyTimer = 0;
  dock?.querySelector("#js-stream-scrubber")?.addEventListener("pointerdown", (e) => e.stopPropagation());
  dock?.querySelector("#js-stream-scrubber")?.addEventListener("input", (e) => {
    e.stopPropagation();
    // Live scrub: move probe immediately; soft-follow camera (no stacked flights).
    setPosition(e.target.value, { fly: true, durMs: 0 });
    window.clearTimeout(scrubFlyTimer);
    scrubFlyTimer = window.setTimeout(() => {
      setPosition(positionPct, { fly: true, durMs: 380 });
    }, 140);
  });
  dock?.querySelector("#js-stream-scrubber")?.addEventListener("click", (e) => e.stopPropagation());
  dock?.querySelector("#js-stream-scrubber")?.addEventListener("change", (e) => {
    e.stopPropagation();
    window.clearTimeout(scrubFlyTimer);
    setPosition(e.target.value, { fly: true, durMs: 480 });
  });
  document.addEventListener("keydown", (e) => {
    if (!state.joiningStreamsMode) return;
    if (e.target?.matches?.("input,textarea,select,[contenteditable=true]")) return;
    if (e.key >= "1" && e.key <= "9") { e.preventDefault(); e.stopPropagation(); selectNumber(Number(e.key)); }
    else if (e.key === "0") { e.preventDefault(); e.stopPropagation(); selectNumber(10); }
    else if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); selectNumber(selectedNumber + 1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); selectNumber(selectedNumber - 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); setPosition(positionPct - stepSizePct(), { fly: true, durMs: 420 }); }
    else if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); setPosition(positionPct + stepSizePct(), { fly: true, durMs: 420 }); }
  });

  /** @type {object|null} */
  let lastRec = null;
  /** @type {object|null} */
  let hoverSample = null;

  function setWq(rec, sample) {
    lastRec = rec || null;
    if (sample !== undefined) hoverSample = sample || null;
    const q = hoverSample || (rec ? streamBodCodOriginal(rec) : null);
    if (!wqEl) return;
    const bod = Number.isFinite(q?.bod) ? q.bod : q?.bodMean;
    const cod = Number.isFinite(q?.cod) ? q.cod : q?.codMean;
    const ok = Number.isFinite(bod) || Number.isFinite(cod);
    wqEl.hidden = !ok;
    wqEl.innerHTML = ok
      ? `<span class="jsl-wq" data-level="${bodLevel(bod)}">BOD <b>${fmtMgL(bod)}</b></span>` +
        `<span class="jsl-wq" data-level="${codLevel(cod)}">COD <b>${fmtMgL(cod)}</b></span>` +
        `<span class="jsl-wq-unit">mg/L</span>`
      : "";
  }

  function onJoiningWq(e) {
    const rec = e?.detail?.rec;
    const sample = e?.detail?.sample;
    if (!rec) {
      setWq(lastRec, null);
      return;
    }
    const sameId =
      lastRec &&
      ((lastRec.id != null && rec.id != null && String(lastRec.id) === String(rec.id)) ||
        String(lastRec.displayName || lastRec.meta?.name || "")
          .trim()
          .toLowerCase() ===
          String(rec.displayName || rec.meta?.name || "")
            .trim()
            .toLowerCase());
    if (sameId) setWq(lastRec, sample || null);
  }
  document.addEventListener("joining-stream-wq", onJoiningWq);

  el.querySelector("#js-nav-prev")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.__MM_SCENE__?.stepJoiningStream?.(-1);
  });
  el.querySelector("#js-nav-next")?.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    window.__MM_SCENE__?.stepJoiningStream?.(1);
  });
  el.querySelector("#js-nav-prev")?.addEventListener("pointerdown", (e) => e.stopPropagation());
  el.querySelector("#js-nav-next")?.addEventListener("pointerdown", (e) => e.stopPropagation());

  function setVisible(on) {
    const show = !!on && !!state.joiningStreamsMode;
    el.hidden = !show;
    setLayerVisible(show);
    if (show) el.style.pointerEvents = "auto";
  }

  function update(rec, list = []) {
    byNumber.clear();
    for (const item of window.__MM_SCENE__?.getAllJoiningStreamRecords?.() || list) {
      const n = recordNumber(item);
      const prior = byNumber.get(n);
      if (n >= 1 && n <= 10 && (!prior || (item.curveLength || 0) > (prior.curveLength || 0))) byNumber.set(n, item);
    }
    if (rec) selectedNumber = recordNumber(rec) || selectedNumber;
    if (rec) positionPct = positionPct || 0;
    if (state.joiningStreamsMode) el.hidden = false;
    paintDock();
    const total = 10;
    if (!rec || !total) {
      if (nameEl) nameEl.textContent = "—";
      if (metaEl) metaEl.textContent = total ? `0 / ${total}` : "0 / 0";
      setWq(null, null);
      return;
    }
    const idx = recordNumber(rec) || rec.navigationNumber || (rec.navIndex ?? 0) + 1;
    const totalNav = total;
    // Source name only — never fall back to D-ID / Unnamed …
    const raw = String(rec.displayName || rec.meta?.name || rec.meta?.nameEn || rec.name || "").trim();
    const name = raw && !/^unnamed\b/i.test(raw) ? raw : "";
    if (nameEl) {
      nameEl.textContent = name;
      nameEl.hidden = !name;
      nameEl.style.display = name ? "" : "none";
    }
    if (metaEl) metaEl.textContent = `${idx} / ${totalNav}`;
    setWq(rec, null);
  }

  window.__MM_JOINING_NAV__ = { update, setVisible, showHover, el };

  return {
    el,
    update,
    updateProbe,
    setVisible,
    dispose() {
      document.removeEventListener("joining-stream-wq", onJoiningWq);
      el.remove();
      if (window.__MM_JOINING_NAV__?.el === el) delete window.__MM_JOINING_NAV__;
    },
  };
}
