/**
 * Event-based rainfall–runoff → river response engine (client-side).
 *
 * Model (ASSUMED / UNCALIBRATED — not field-calibrated):
 * 1. A normalized hyetograph distributes the requested depth over the event.
 * 2. Conventional SCS-CN: S = 25400/CN − 254, Ia = 0.2·S.
 *    If cumulative P ≤ Ia, excess Pe = 0 (no fabricated runoff).
 * 3. Triangular unit hydrograph convolution → routed catchment runoff Q(t); rain on the
 *    channel surface enters directly.
 * 4. River inflow = upstream discharge + routed runoff + channel rain.
 * 5. Level-pool reach storage with Manning outflow → depth h(t); rises are measured against the
 *    pre-event level (steady with upstream Q) and the live NadiTwin reference level.
 * 6. Volume from corridor station widths × hydraulic depth along chainage
 *    when geometry is supplied; otherwise volume fields are null (UI → N/A).
 * 7. Affected length from actual chainage span when Δstage ≥ threshold
 *    (lumped uniform stage on AOI — not floodplain area).
 *
 * Floodplain inundation comes from the connected-DTM stage–area curve when the scene supplies it.
 */
import {
  CATCHMENT_AREA_KM2,
  CURVE_NUMBER,
  LAG_TIME_HOURS,
  BASEFLOW_DRY_M3S,
  BASEFLOW_MONSOON_M3S,
  VERTICAL_DATUM,
  MAX_SIM_HORIZON_HOURS,
  STABILIZE_Q_FRAC,
  STABILIZE_HOLD_STEPS,
  STAGE_AFFECTED_MIN_M,
  RECOVERY_TOLERANCE_M,
  REACH_LENGTH_M,
  normalizeRainfallInput,
} from "./schemas.js";
import { BASELINE_DEPTH_M } from "../hydrology/hydrologyTransform.js";
import {
  volumeFromGeometry,
  affectedLengthKmFromGeometry,
  chainageStageResults,
} from "./reachGeometry.js";

const MANNING_N = 0.035;
const BED_SLOPE = 0.0002;
const REF_WIDTH_M = 76;

/**
 * @param {import("./schemas.js").RainfallEventInput} input
 * @param {{ reachGeometry?: object|null, floodStatsAt?: (riseM: number) => object|null }} [opts]
 *
 * Pipeline per 1-minute step (rain starts at t = 0, no fixed delays anywhere):
 *   rain pulse → cumulative P → SCS-CN cumulative excess (losses: Ia + retention) →
 *   triangular-UH routing of the excess to the river (catchment travel time) +
 *   rain falling directly on the channel surface (no losses, no travel time) →
 *   Qin = upstream + routed catchment runoff + channel rain →
 *   reach storage (level pool on mapped width × length + DTM flooded area):
 *     dh/dt = (Qin − Qout(h)) / As(h),  Qout = Manning(h) →
 *   WSE, depth, velocity, flooded area/volume/depth from the DTM stage–area curve.
 */
export function buildRainfallResponseSeries(input, opts = {}) {
  const cfg = normalizeRainfallInput(input);
  const geom = opts.reachGeometry || null;
  const floodStatsAt = typeof opts.floodStatsAt === "function" ? opts.floodStatsAt : null;
  const intensityMmHr = cfg.durationHours > 0 ? cfg.depthMm / cfg.durationHours : 0;
  const upstream = cfg.baseflowM3s != null ? cfg.baseflowM3s : defaultBaseflow();
  const referenceQ = cfg.referenceQM3s != null ? cfg.referenceQM3s : upstream;
  const baselineWse = cfg.baselineWseM;

  // Channel geometry: mapped corridor widths along the actual chainage when available.
  const reachLengthM = geom?.lengthM > 10 ? geom.lengthM : REACH_LENGTH_M;
  const volumePerM = geom ? volumeFromGeometry(geom, 1) : REF_WIDTH_M * reachLengthM; // m³ per m depth
  const widthM = Math.max(20, Math.min(300, volumePerM / reachLengthM));
  const channelAreaM2 = widthM * reachLengthM;
  // The channel surface receives rain directly; SCS losses apply to the remaining land area only.
  const landAreaKm2 = Math.max(0, CATCHMENT_AREA_KM2 - channelAreaM2 / 1e6);

  const S = storageMm(CURVE_NUMBER);
  const Ia = 0.2 * S;
  const dt = cfg.dtHours;
  const dtS = dt * 3600;
  const stormEnd = cfg.durationHours;
  const stormSteps = Math.ceil(stormEnd / dt - 1e-9);
  const uh = triangularUnitHydrograph(dt, landAreaKm2);
  const uhBaseHours = (uh.length - 1) * dt;
  const maxSteps = Math.ceil(MAX_SIM_HORIZON_HOURS / dt);
  const rainfallPulsesMm = buildRainfallPulses(cfg, dt);

  // Effective rainfall (SCS cumulative excess, incremental) — zero until P exceeds Ia.
  const excessMm = new Float64Array(stormSteps);
  {
    let cumP = 0;
    let cumPe = 0;
    for (let i = 0; i < stormSteps; i++) {
      cumP += rainfallPulsesMm[i] || 0;
      const peCum = scsExcessMm(cumP, Ia, S);
      excessMm[i] = Math.max(0, peCum - cumPe);
      cumPe = peCum;
    }
  }
  const qDirect = convolve(Array.from(excessMm), uh, stormSteps + uh.length + 1);

  // Hydraulic states.
  const h0 = manningDepthFor(upstream, widthM); // pre-event: steady with the upstream discharge
  const hRef = manningDepthFor(referenceQ, widthM); // live reference state (NadiTwin)
  const riseRef0 = h0 - hRef; // Case C: high upstream raises the level before any rain
  const v1 = volumePerM;
  const volume0 = v1 * h0;

  // Stage–area curve from the DTM (memoised per 2 cm of rise vs the live reference).
  const floodMemo = new Map();
  const curveAt = (key) => {
    if (!floodMemo.has(key)) {
      let st = null;
      try { st = floodStatsAt(key * 0.02); } catch { st = null; }
      floodMemo.set(key, st && Number.isFinite(st.areaM2) ? st : null);
    }
    return floodMemo.get(key);
  };
  // Linear interpolation between 2 cm points of the curve (area, volume, max depth).
  const floodAt = (riseVsRef) => {
    if (!floodStatsAt || !(riseVsRef > 0)) return null;
    const x = riseVsRef / 0.02;
    const k0 = Math.floor(x);
    const a = curveAt(k0);
    const b = curveAt(k0 + 1);
    if (!a || !b) return a || b;
    const w = x - k0;
    const lerp = (p, q) => p + (q - p) * w;
    return {
      areaM2: lerp(a.areaM2, b.areaM2),
      areaKm2: lerp(a.areaKm2, b.areaKm2),
      volumeM3: lerp(a.volumeM3, b.volumeM3),
      maxDepthM: lerp(a.maxDepthM, b.maxDepthM),
    };
  };

  const samples = [];
  let h = h0;
  let cumRainMm = 0;
  let cumExcessMm = 0;
  let cumInM3 = 0;
  let cumOutM3 = 0;
  let cumRunoffM3 = 0;
  let cumStorageM3 = 0;
  let peakIdx = 0;
  let peakH = h0;
  let recoveredIdx = null;
  let lastIdx = maxSteps;

  for (let i = 0; i <= maxSteps; i++) {
    const tHours = i * dt;
    const raining = i < stormSteps;
    const rainPulse = raining ? rainfallPulsesMm[i] || 0 : 0;
    const rainMmHr = rainPulse / dt;
    const qd = Math.max(0, qDirect[i] || 0);
    const qch = (rainPulse / 1000) * channelAreaM2 / dtS;
    const qIn = upstream + qd + qch;
    const qOut = manningDischarge(h, widthM);
    const riseVsRef = h - hRef;
    const fl = floodAt(riseVsRef);
    const A = widthM * h;

    samples.push({
      tHours: round(tHours, 4),
      step: i,
      rainfallMm: round(rainPulse, 5),
      rainMmHr: round(rainMmHr, 4),
      excessMmHr: round(((raining ? excessMm[i] : 0) || 0) / dt, 4),
      cumRainMm: round(Math.min(cumRainMm, cfg.depthMm), 4),
      cumExcessMm: round(cumExcessMm, 4),
      upstreamDischargeM3s: round(upstream, 3),
      qDirect_m3s: round(qd, 3), // routed catchment runoff reaching the river
      qChannelRain_m3s: round(qch, 3), // rain on the channel surface
      runoffQ_m3s: round(qd + qch, 3), // total rainfall contribution to river inflow
      lateralInflowM3s: round(qd + qch, 3),
      inflowQ_m3s: round(qIn, 3),
      Q_m3s: round(qOut, 3), // river discharge leaving the reach (routed)
      deltaStageM: round(h - h0, 4), // rise over the pre-event level
      riseVsReferenceM: round(riseVsRef, 4), // vs the live NadiTwin level (drives the 3D water)
      stageM: round(BASELINE_DEPTH_M + (h - h0), 4),
      waterSurfaceElevationM: baselineWse != null ? round(baselineWse + riseVsRef, 4) : null,
      waterDepthM: round(h, 4),
      hydraulicDepthM: round(h, 4),
      baselineHydraulicDepthM: round(h0, 4),
      velocityMs: round(qOut / Math.max(A, 1e-3), 3),
      wettedAreaM2: round(A, 2),
      volumeM3: round(v1 * h, 0),
      volumeExtraM3: round(Math.max(0, v1 * (h - h0)), 0),
      affectedLengthKm: geom ? round(affectedLengthKmFromGeometry(geom, h - h0, STAGE_AFFECTED_MIN_M) ?? 0, 3) : null,
      floodedAreaKm2: floodStatsAt ? round(fl?.areaKm2 ?? 0, 4) : null,
      floodVolumeM3: floodStatsAt ? round(fl?.volumeM3 ?? 0, 0) : null,
      maxFloodDepthM: floodStatsAt ? round(fl?.maxDepthM ?? 0, 3) : null,
    });

    if (h > peakH + 1e-9) {
      peakH = h;
      peakIdx = i;
    }
    // Recovery: after the rain and the runoff tail, the first time the level is back within
    // tolerance of the pre-event level following a measurable peak.
    if (
      recoveredIdx == null &&
      tHours >= stormEnd &&
      i > peakIdx &&
      peakH - h0 >= RECOVERY_TOLERANCE_M &&
      h - h0 <= RECOVERY_TOLERANCE_M &&
      qd < 1e-3
    ) {
      recoveredIdx = i;
    }
    // Stop: recovered (plus a tail), or nothing measurable happened and the rain is over.
    const quiet = peakH - h0 < RECOVERY_TOLERANCE_M && tHours >= stormEnd + uhBaseHours && qd < 1e-3;
    if (recoveredIdx != null) {
      const tail = Math.max(1, 0.1 * recoveredIdx * dt);
      if (tHours >= recoveredIdx * dt + tail) { lastIdx = i; break; }
    } else if (quiet && tHours >= Math.max(stormEnd + 1, cfg.simulationPeriodHours)) {
      lastIdx = i;
      break;
    }
    if (i === maxSteps) break;

    // Advance one step: rainfall accounting + reach storage (3 sub-steps for stability).
    cumRainMm += rainPulse;
    cumExcessMm += raining ? excessMm[i] : 0;
    cumRunoffM3 += (qd + qch) * dtS;
    const sub = dtS / 3;
    for (let k = 0; k < 3; k++) {
      const out = manningDischarge(h, widthM);
      const flood = floodAt(h - hRef);
      const As = channelAreaM2 + (flood?.areaM2 || 0);
      const hNew = Math.max(0.05, h + ((qIn - out) * sub) / As);
      cumStorageM3 += (hNew - h) * As;
      h = hNew;
      cumInM3 += qIn * sub;
      cumOutM3 += out * sub;
    }
  }

  const last = samples[samples.length - 1];
  const peakSample = samples[peakIdx];
  let peakQSample = samples[0];
  let peakAreaSample = samples[0];
  let firstResponse = null;
  let floodArrival = null;
  let maxDepth = 0;
  for (const s of samples) {
    if (s.Q_m3s > peakQSample.Q_m3s) peakQSample = s;
    if ((s.floodedAreaKm2 || 0) > (peakAreaSample.floodedAreaKm2 || 0)) peakAreaSample = s;
    if (firstResponse == null && s.deltaStageM >= 0.005) firstResponse = s.tHours;
    if (floodArrival == null && (s.floodedAreaKm2 || 0) > 0) floodArrival = s.tHours;
    if ((s.maxFloodDepthM || 0) > maxDepth) maxDepth = s.maxFloodDepthM;
  }
  const measurable = peakSample.deltaStageM >= RECOVERY_TOLERANCE_M;
  const recoveryHours = recoveredIdx != null ? round(recoveredIdx * dt, 3) : null;
  const totalHours = last.tHours;
  const maxHorizonReached = measurable && recoveredIdx == null;

  // Validation: rainfall volume, runoff volume, reach mass balance (should close to ~0).
  const rainVolumeM3 = (cfg.depthMm / 1000) * CATCHMENT_AREA_KM2 * 1e6;
  const peTotal = last.cumExcessMm;
  const excessVolumeM3 = (peTotal / 1000) * landAreaKm2 * 1e6 + (cfg.depthMm / 1000) * channelAreaM2;
  const massResidualM3 = cumInM3 - cumOutM3 - cumStorageM3;

  return {
    meta: {
      model:
        "Scenario estimate: SCS-CN losses + triangular unit hydrograph + channel rainfall + level-pool reach storage routing with Manning outflow + DTM stage–area inundation",
      dataSources: [
        "Corridor channel widths and chainage length from the scene dataset",
        "FABDEM DTM (connected inundation, stage–area curve)",
        "NadiTwin live discharge and WSE as the reference state",
        "No verified catchment or hydraulic calibration dataset found",
      ],
      spatialResolution: "Lumped catchment runoff; one routed reach; DTM grid for inundation",
      calibrationStatus: "UNCALIBRATED SCENARIO",
      provenance: "Modelled scenario; not live or engineering-verified",
      assumptions: {
        catchmentAreaKm2: CATCHMENT_AREA_KM2,
        landAreaKm2: round(landAreaKm2, 3),
        channelAreaKm2: round(channelAreaM2 / 1e6, 4),
        channelWidthM: round(widthM, 1),
        reachLengthM: round(reachLengthM, 0),
        curveNumber: CURVE_NUMBER,
        potentialRetentionMm: round(S, 3),
        initialAbstractionMm: round(Ia, 3),
        initialAbstractionRatio: 0.2,
        lagHours: LAG_TIME_HOURS,
        manningN: MANNING_N,
        bedSlope: BED_SLOPE,
        distribution: cfg.distribution,
        distributionNote: cfg.distribution === "uniform"
          ? "Uniform scenario distribution (no verified temporal rainfall distribution for this AOI)"
          : cfg.distribution,
        verticalDatum: VERTICAL_DATUM,
        baselineDepthM: BASELINE_DEPTH_M,
        preEventDepthM: round(h0, 4),
        referenceDepthM: round(hRef, 4),
        referenceQM3s: round(referenceQ, 3),
        referenceSource: cfg.referenceQM3s != null ? "NadiTwin live discharge" : "Upstream discharge (live discharge unavailable)",
        baselineWseM: baselineWse,
        preEventWseM: baselineWse != null ? round(baselineWse + riseRef0, 4) : null,
        recoveryToleranceM: RECOVERY_TOLERANCE_M,
        stabilizeQFrac: STABILIZE_Q_FRAC,
        maxSimHorizonHours: MAX_SIM_HORIZON_HOURS,
        stageAffectedMinM: STAGE_AFFECTED_MIN_M,
        baselineVolumeM3: round(volume0, 0),
        volumeMethod: geom ? "corridor_width_x_hydraulic_depth_trapezoidal" : "reference_width_x_reach_length",
        spatialStage: "lumped_uniform_on_aoi_reach",
        floodMethod: floodStatsAt ? "connected_dtm_level_pool_stage_area_curve" : "unavailable",
        note:
          "Rain enters from the first minute. Catchment runoff is zero until cumulative rain exceeds the SCS initial abstraction (Ia); rain on the channel surface reaches the river immediately. Parameters are assumed and not gauge-calibrated.",
      },
      input: {
        depthMm: cfg.depthMm,
        durationHours: cfg.durationHours,
        simulationPeriodHours: totalHours,
        intensityMmHr: round(intensityMmHr, 4),
        distribution: cfg.distribution,
        baseflowM3s: round(upstream, 3),
        referenceQM3s: round(referenceQ, 3),
        dtHours: dt,
        recessionHours: cfg.recessionHours,
        postRainCapHours: round(Math.max(0, totalHours - stormEnd), 3),
      },
      totals: {
        rainfallMm: cfg.depthMm,
        effectiveRainfallMm: round(peTotal, 4),
        rainfallVolumeM3: round(rainVolumeM3, 0),
        runoffVolumeM3: round(cumRunoffM3, 0),
        excessVolumeM3: round(excessVolumeM3, 0),
        peakQm3s: round(peakQSample.Q_m3s, 3),
        peakQTimeHours: peakQSample.tHours,
        peakDeltaStageM: round(peakSample.deltaStageM, 4),
        peakRiseVsReferenceM: round(peakSample.riseVsReferenceM, 4),
        peakStageM: round(peakSample.stageM, 4),
        peakWseM: peakSample.waterSurfaceElevationM,
        peakVelocityMs: round(peakSample.velocityMs, 3),
        peakVolumeM3: peakSample.volumeM3,
        peakVolumeExtraM3: peakSample.volumeExtraM3,
        peakAffectedLengthKm: peakSample.affectedLengthKm,
        peakFloodedAreaKm2: floodStatsAt ? peakAreaSample.floodedAreaKm2 : null,
        peakFloodTimeHours: floodStatsAt && (peakAreaSample.floodedAreaKm2 || 0) > 0 ? peakAreaSample.tHours : null,
        peakFloodVolumeM3: floodStatsAt ? peakAreaSample.floodVolumeM3 : null,
        maxFloodDepthM: floodStatsAt ? round(maxDepth, 3) : null,
        floodArrivalHours: floodArrival,
        responseOnsetHours: firstResponse,
        timeToPeakHours: round(peakSample.tHours, 3),
        stormEndHours: stormEnd,
        responseHours: round(Math.max(0, totalHours - stormEnd), 3),
        totalHours: round(totalHours, 3),
        uhBaseHours: round(uhBaseHours, 3),
        measurableRise: measurable,
        recoveryHours,
        recessionHours: recoveryHours != null ? round(recoveryHours - peakSample.tHours, 3) : null,
        recoveryBeyondHorizon: maxHorizonReached,
        stabilized: !maxHorizonReached,
        stabilizeTimeHours: recoveryHours,
        maxHorizonReached,
        scsZeroExcess: peTotal < 1e-6,
        validation: {
          inflowVolumeM3: round(cumInM3, 0),
          outflowVolumeM3: round(cumOutM3, 0),
          storageChangeM3: round(cumStorageM3, 0),
          massResidualM3: round(massResidualM3, 3),
          note: "Reach continuity: inflow − outflow − storage change (channel + floodplain) ≈ 0.",
        },
      },
    },
    samples,
    peak: peakSample,
    reachGeometry: geom,
  };
}

function buildRainfallPulses(cfg, dt) {
  const count = Math.ceil(cfg.durationHours / dt);
  const weightedIntervals = [];
  let totalWeight = 0;
  for (let i = 0; i < count; i++) {
    const start = i * dt;
    const intervalHours = Math.min(dt, cfg.durationHours - start);
    const position = (start + intervalHours / 2) / cfg.durationHours;
    let profile = 1;
    if (cfg.distribution === "front-loaded") profile = 2 * (1 - position);
    else if (cfg.distribution === "back-loaded") profile = 2 * position;
    else if (cfg.distribution === "center-peaked") profile = 2 * (1 - Math.abs(2 * position - 1));
    // Three equal bursts with dry spells between them (weights are renormalised to the total depth).
    else if (cfg.distribution === "intermittent") profile = Math.floor(position * 6) % 2 === 0 ? 1 : 0;
    const weight = Math.max(0, profile) * intervalHours;
    weightedIntervals.push({ index: i, weight });
    totalWeight += weight;
  }
  const pulses = new Array(count).fill(0);
  if (totalWeight > 0) {
    for (const { index, weight } of weightedIntervals) {
      pulses[index] = cfg.depthMm * weight / totalWeight;
    }
  }
  return pulses;
}

function storageMm(cn) {
  return 25400 / Math.max(1, cn) - 254;
}

/** Conventional SCS: Pe = 0 when P ≤ Ia. */
function scsExcessMm(P, Ia, S) {
  if (P <= Ia) return 0;
  const num = (P - Ia) ** 2;
  const den = P - Ia + S;
  return den > 0 ? num / den : 0;
}

function triangularUnitHydrograph(dtHours, areaKm2 = CATCHMENT_AREA_KM2) {
  const tLag = LAG_TIME_HOURS;
  const D = dtHours;
  const Tp = D / 2 + tLag;
  const Tb = 2.67 * Tp;
  // SCS triangular UH peak (m³/s per mm of excess): qp = 0.208·A/Tp, then rescaled below so the
  // discrete ordinates carry exactly 1 mm over the area (volume conservation at 1-minute steps).
  const qp = (0.208 * areaKm2) / Math.max(0.25, Tp);
  const n = Math.max(3, Math.ceil(Tb / dtHours) + 1);
  const u = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    // Ordinate at the middle of the timestep so the first rainy minute is not dropped.
    const t = (i + 0.5) * dtHours;
    if (t <= Tp) u[i] = qp * (t / Tp);
    else if (t <= Tb) u[i] = (qp * (Tb - t)) / (Tb - Tp);
    else u[i] = 0;
  }
  const target = (areaKm2 * 1e6 * 0.001) / (dtHours * 3600); // Σu = 1 mm over A per step length
  const sum = u.reduce((acc, v) => acc + v, 0);
  if (sum > 0) for (let i = 0; i < n; i++) u[i] *= target / sum;
  return u;
}

function convolve(excessMm, uh, outLen = excessMm.length) {
  const out = new Array(outLen).fill(0);
  for (let i = 0; i < excessMm.length; i++) {
    const pe = excessMm[i];
    if (pe <= 0) continue;
    for (let j = 0; j < uh.length; j++) {
      const k = i + j;
      if (k >= out.length) break;
      out[k] += pe * uh[j];
    }
  }
  return out;
}

/** Manning conveyance for a wide rectangular channel. n and slope are documented assumptions. */
export function manningDischarge(depthM, widthM = REF_WIDTH_M) {
  const h = Math.max(0.05, Number(depthM) || 0.05);
  const w = Math.max(5, Number(widthM) || REF_WIDTH_M);
  const A = w * h;
  const P = w + 2 * h;
  const R = A / Math.max(P, 1e-3);
  return (1 / MANNING_N) * A * Math.pow(R, 2 / 3) * Math.sqrt(BED_SLOPE);
}

export function manningDepthFor(Q, widthM = REF_WIDTH_M) {
  const q = Math.max(0.05, Number(Q) || 0);
  const w = Math.max(5, Number(widthM) || REF_WIDTH_M);
  let h = 1.0;
  for (let k = 0; k < 14; k++) {
    const A = w * h;
    const P = w + 2 * h;
    const R = A / Math.max(P, 1e-3);
    const Qcalc = (1 / MANNING_N) * A * Math.pow(R, 2 / 3) * Math.sqrt(BED_SLOPE);
    const err = Qcalc - q;
    const dQdh =
      (1 / MANNING_N) *
      Math.sqrt(BED_SLOPE) *
      (Math.pow(R, 2 / 3) * w +
        A * (2 / 3) * Math.pow(Math.max(R, 1e-3), -1 / 3) * ((w * P - A * 2) / (P * P)));
    h = Math.max(0.15, h - err / Math.max(dQdh, 1e-3));
  }
  return h;
}

export function manningDepth(Q) {
  return manningDepthFor(Q, REF_WIDTH_M);
}

function approxWettedArea(h) {
  return REF_WIDTH_M * Math.max(0.15, h);
}

function defaultBaseflow() {
  const m = new Date().getMonth() + 1;
  return m >= 6 && m <= 10 ? BASEFLOW_MONSOON_M3S : BASEFLOW_DRY_M3S;
}

function round(n, d) {
  const p = 10 ** d;
  return Math.round(n * p) / p;
}

export function sampleAtTime(samples, tHours) {
  if (!samples?.length) return null;
  if (tHours <= samples[0].tHours) return { ...samples[0] };
  const last = samples[samples.length - 1];
  if (tHours >= last.tHours) return { ...last };
  let chosen = samples[0];
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].tHours <= tHours) chosen = samples[i];
    else break;
  }
  return { ...chosen };
}

export function sampleBeforeTime(samples, tHours) {
  if (!samples?.length) return null;
  let prev = null;
  for (let i = 0; i < samples.length; i++) {
    if (samples[i].tHours < tHours - 1e-9) prev = samples[i];
    else break;
  }
  return prev ? { ...prev } : null;
}

/**
 * Single source of truth for UI + Three.js at simulation time t.
 */
export function buildSimulationResult({ samples, meta, peak, reachGeometry, tHours, status, phase }) {
  const current = sampleAtTime(samples, tHours);
  const totals = meta?.totals || {};
  const assumptions = meta?.assumptions || {};
  const input = meta?.input || {};
  const rise = current?.deltaStageM ?? 0;
  const chainage = reachGeometry
    ? chainageStageResults(
        reachGeometry,
        assumptions.baselineDepthM ?? BASELINE_DEPTH_M,
        rise,
        assumptions.stageAffectedMinM ?? STAGE_AFFECTED_MIN_M,
      )
    : null;

  return {
    simulation_time: round(Number(tHours) || 0, 3),
    status: status || null,
    phase: phase || null,
    rainfall_total_mm: input.depthMm ?? totals.rainfallMm ?? null,
    rainfall_duration_hours: input.durationHours ?? null,
    rainfall_intensity_mm_hr: current?.rainMmHr ?? 0,
    rainfall_completed_mm: current?.cumRainMm ?? 0,
    effective_rainfall_mm: current?.cumExcessMm ?? 0,
    scs: {
      CN: assumptions.curveNumber ?? CURVE_NUMBER,
      S_mm: assumptions.potentialRetentionMm ?? null,
      Ia_mm: assumptions.initialAbstractionMm ?? null,
      Pe_mm: totals.effectiveRainfallMm ?? 0,
      zero_excess: !!totals.scsZeroExcess,
    },
    baseline_stage_m: assumptions.baselineDepthM ?? BASELINE_DEPTH_M,
    current_stage_m: current?.stageM ?? assumptions.baselineDepthM ?? BASELINE_DEPTH_M,
    current_stage_rise_m: rise,
    maximum_stage_rise_m: totals.peakDeltaStageM ?? 0,
    peak_stage_m: totals.peakStageM ?? null,
    peak_stage_time: totals.timeToPeakHours ?? null,
    discharge_m3_s: current?.Q_m3s ?? null,
    velocity_m_s: current?.velocityMs ?? null,
    baseline_volume_m3: assumptions.baselineVolumeM3 ?? null,
    current_volume_m3: current?.volumeM3 ?? null,
    additional_volume_m3: current?.volumeExtraM3 ?? null,
    maximum_volume_m3: totals.peakVolumeM3 ?? null,
    affected_length_km: current?.affectedLengthKm ?? null,
    maximum_affected_length_km: totals.peakAffectedLengthKm ?? null,
    runoff_volume_m3: totals.runoffVolumeM3 ?? null,
    chainage_stage_results: chainage,
    current_sample: current,
    peak_sample: peak || null,
  };
}
