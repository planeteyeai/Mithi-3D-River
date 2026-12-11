import { ChevronLeft, ChevronRight } from "lucide";
import * as THREE from "three";
import { lucideHtml } from "../icons.js";
import { state } from "../../state.js";
import { sampleBodCodAtLonLat } from "../../services/bodCodPixelService.js";
import { getMainBodCodCache } from "../../services/mainBodCodService.js";
import {
  streamBodCodOriginal,
  streamBodCodFor,
  streamBodCodAtPoint,
  listStreamsBodCod,
  bodLevel,
  codLevel,
  fmtMgL,
  streamsBodCodMeta,
} from "../../data/streamsBodCod.js";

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
  const byNumber = new Map();
  let selectedNumber = 1;
  let positionPct = 0;
  let riverValues = { bod: null, cod: null };
  let riverSamples = [];
  let riverSamplesLive = false;
  let probeVisible = false;
  let liveOverrides = new Map();
  const probeLabel = document.createElement("div");
  probeLabel.id = "label-probe";
  probeLabel.className = "joining-probe-pill";
  probeLabel.hidden = true;
  probeLabel.innerHTML = '<div><strong id="label-probe-title"></strong><span id="label-probe-pct">0%</span></div><span>BOD <b id="label-probe-bod">--</b> · COD <b id="label-probe-cod">--</b> mg/L</span>';
  probeLabel.innerHTML = '<div><strong id="label-probe-title"></strong><span id="label-probe-pct">\u2022 0%</span></div><span>BOD <b id="label-probe-bod">--</b> | COD <b id="label-probe-cod">--</b> mg/L</span>';
  root.appendChild(probeLabel);
  const hoverTooltip = document.createElement("div");
  hoverTooltip.id = "hover-tooltip";
  hoverTooltip.className = "joining-hover-tooltip";
  hoverTooltip.hidden = true;
  root.appendChild(hoverTooltip);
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
    probeLabel.style.display = probeVisible ? "block" : "none";
    probeLabel.style.pointerEvents = "none";
    probeLabel.style.zIndex = "40";
    hoverTooltip.hidden = true;
    window.__MM_SCENE__?.setJoiningProbeVisible?.(probeVisible);
    if (probeVisible) paintDock();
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
    dock.querySelector("#js-stream-name").textContent = name;
    dock.querySelector("#js-stream-pct").textContent = `${positionPct}%`;
    const { bod, cod } = interpolatedWq(n, positionPct / 100);
    dock.querySelector("#js-stream-bod").textContent = fmtMgL(bod);
    dock.querySelector("#js-stream-cod").textContent = fmtMgL(cod);
    paintRiverReadout();
    dock.querySelector("#js-stream-scrubber").value = String(positionPct);
    dock.querySelector("#js-stream-scrubber").style.setProperty("--progress", `${positionPct}%`);
    probeLabel.querySelector("#label-probe-title").textContent = `Upstream ${String(n).padStart(2, "0")} · ${name}`;
    probeLabel.querySelector("#label-probe-pct").textContent = `\u2022 ${positionPct}%`;
    probeLabel.querySelector("#label-probe-bod").textContent = fmtMgL(bod);
    probeLabel.querySelector("#label-probe-cod").textContent = fmtMgL(cod);
  }

  function selectNumber(n) {
    selectedNumber = Math.min(10, Math.max(1, Number(n) || 1));
    positionPct = 0;
    const rec = selectedRecord();
    if (rec) {
      window.__MM_SCENE__?.selectJoiningStream?.(rec);
      window.__MM_SCENE__?.setJoiningProbePosition?.(0, false);
    } else {
      window.__MM_SCENE__?.selectJoiningStreamNumber?.(selectedNumber);
    }
    paintDock();
  }
  function setPosition(pct) {
    positionPct = Math.min(100, Math.max(0, Math.round(Number(pct))));
    const point = window.__MM_SCENE__?.setJoiningProbePosition?.(positionPct / 100);
    probeWorld = point ? new THREE.Vector3(point.x, point.y, point.z) : null;
    paintDock();
    dock?.querySelector("#js-stream-scrubber")?.style.setProperty("--progress", `${positionPct}%`);
    document.dispatchEvent(new CustomEvent("joining-stream-position", { detail: { stream: selectedNumber, percent: positionPct, point } }));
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
      return {
        ...q,
        progress,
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
    if (camera) {
      probeNdc.copy(probeWorld).project(camera);
      const rect = root.querySelector("canvas")?.getBoundingClientRect?.() || { left: 0, top: 0, width: innerWidth, height: innerHeight };
      const x = rect.left + (probeNdc.x * .5 + .5) * rect.width;
      const y = rect.top + (-probeNdc.y * .5 + .5) * rect.height;
      probeLabel.style.transform = `translate(${x}px, ${y}px) translate(-50%, calc(-100% - 10px))`;
      probeLabel.style.visibility = probeNdc.z < -1 || probeNdc.z > 1 || Math.abs(probeNdc.x) > 1 || Math.abs(probeNdc.y) > 1 ? "hidden" : "visible";
    }
  }

  window.RiverEyeJoiningStreams = {
    updateLiveData,
    getSelected: selectedRecord,
    getPosition: () => positionPct,
    getRiverWq: (n = selectedNumber) => confluenceWq(n),
    getRiverSampleAtGeo,
    getStreamSampleAtPoint,
    getStreamName: (n) => names[Number(n) - 1] || "",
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

  function showHover(data, clientX, clientY) {
    if (!probeVisible || !data) { hoverTooltip.hidden = true; return; }
    const lat = Number(data.lat);
    const lon = Number(data.lon);
    const name = data.name || "Mithi River";
    const bod = fmtMgL(Number(data.bod));
    const cod = fmtMgL(Number(data.cod));
    const mainCache = getMainBodCodCache();
    let sourceText = "";
    if (data.source === "main-bod-cod") {
      sourceText = mainCache?.stale || mainCache?._source === "history"
        ? `Cached JalNetra history · ${mainCache?.dataDate || mainCache?.observationDate || "date unavailable"}`
        : `JalNetra run · observation ${mainCache?.observationDate || "date unavailable"}`;
    } else if (/same-day-cache/i.test(String(data.source || ""))) {
      sourceText = "JalNetra same-day cached analysis · no new POST this session";
    } else if (/cached-result/i.test(String(data.source || ""))) {
      sourceText = "JalNetra cached result · no new POST this session";
    } else if (/live|jalnetra/i.test(String(data.source || ""))) {
      sourceText = `JalNetra live response${data.observation ? ` · ${data.observation}` : ""}`;
    } else if (data.source) {
      sourceText = `${data.source === "default-kml" ? "Reference grid · current date unverified" : data.source}${data.observation ? ` · ${data.observation}` : ""}`;
    }
    const sourceLine = sourceText ? `<small>${escapeHtml(sourceText)}</small>` : "";
    hoverTooltip.innerHTML = `<strong>${escapeHtml(name)}</strong><span>Lat ${lat.toFixed(6)}°N · Lon ${lon.toFixed(6)}°E</span><span>BOD ${bod} · COD ${cod} mg/L</span>${sourceLine}`;
    hoverTooltip.hidden = false;
    const x = Math.min(innerWidth - 18, Math.max(18, Number(clientX) + 14));
    const y = Math.min(innerHeight - 18, Math.max(18, Number(clientY) + 14));
    hoverTooltip.style.transform = `translate(${x}px, ${y}px)`;
  }

  const dockClick = (selector, action) => dock?.querySelector(selector)?.addEventListener("click", (e) => {
    e.preventDefault(); e.stopPropagation(); action(e);
  });
  dockClick("#js-stream-prev", () => selectNumber(selectedNumber - 1));
  dockClick("#js-stream-next", () => selectNumber(selectedNumber + 1));
  dockClick("#js-focus-foam", () => window.__MM_SCENE__?.focusJoiningStreamFoam?.());
  dockClick("#js-focus-all", () => window.__MM_SCENE__?.overviewJoiningStreams?.());
  dockClick("#js-step-back", () => setPosition(positionPct - 1));
  dockClick("#js-step-forward", () => setPosition(positionPct + 1));
  dock?.addEventListener("pointerdown", (e) => e.stopPropagation());
  dock?.querySelector("#js-stream-scrubber")?.addEventListener("input", (e) => {
    e.stopPropagation(); setPosition(e.target.value);
  });
  dock?.querySelector("#js-stream-scrubber")?.addEventListener("click", (e) => e.stopPropagation());
  dock?.querySelector("#js-stream-scrubber")?.addEventListener("change", (e) => {
    e.stopPropagation(); setPosition(e.target.value);
  });
  document.addEventListener("keydown", (e) => {
    if (!state.joiningStreamsMode) return;
    if (e.target?.matches?.("input,textarea,select,[contenteditable=true]")) return;
    if (e.key >= "1" && e.key <= "9") { e.preventDefault(); e.stopPropagation(); selectNumber(Number(e.key)); }
    else if (e.key === "0") { e.preventDefault(); e.stopPropagation(); selectNumber(10); }
    else if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); selectNumber(selectedNumber + 1); }
    else if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); selectNumber(selectedNumber - 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); setPosition(positionPct - 1); }
    else if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); setPosition(positionPct + 1); }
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
