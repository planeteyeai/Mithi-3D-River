import { state } from "../../state.js";
import { formatStation } from "../../geo/chainage.js";
import { manningDepth } from "../rainfallSimulation/engine.js";
import { STAGE_AFFECTED_MIN_M } from "../rainfallSimulation/schemas.js";
import { affectedLengthKmFromGeometry, buildReachGeometry } from "../rainfallSimulation/reachGeometry.js";
import {
  getNadiTwinDischargeAtChainage,
  getNadiTwinLiveBundle,
} from "./naditwinHydrologyAdapter.js";

const Q_STEP = 5;
const STAGE_STEP = 0.05;
const Q_DELTA_LIMIT = 1000;
const STAGE_LIMIT = 2;

const scenario = {
  dischargeDeltaM3s: 0,
  stageAdjustM: 0,
};

let lastGoodSource = null;

function num(value) {
  const parsed = Number(value);
  return value == null || !Number.isFinite(parsed) ? null : parsed;
}

function cellFor(live, meters) {
  const count = live?.wse?.length || live?.n_cells || 0;
  if (!count || !Number.isFinite(meters)) return null;
  const chainage = live.chainage_m;
  if (Array.isArray(chainage) && chainage.length === count) {
    let best = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < count; i += 1) {
      const distance = Math.abs(Number(chainage[i]) - meters);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i;
      }
    }
    return best;
  }
  const step = live.chainage_step_m || 10;
  return Math.max(0, Math.min(count - 1, Math.round(meters / step)));
}

export function readLiveSource(meters = state.selectedChainageMeters) {
  const live = getNadiTwinLiveBundle();
  const chainage = Number.isFinite(Number(meters)) ? Number(meters) : null;
  if (!live?.wse?.length && !live?.q_station?.length) {
    if (lastGoodSource) {
      return { ...lastGoodSource, freshness: "STALE", chainage_m: chainage ?? lastGoodSource.chainage_m };
    }
    return {
      available: false,
      freshness: "UNAVAILABLE",
      chainage_m: chainage,
      station: chainage != null ? formatStation(chainage) : "—",
      qChainage: null,
      qUp: null,
      qOut: null,
      stageRel: null,
      depth: null,
      timestamp: null,
      datum: "relative",
    };
  }
  const cell = cellFor(live, chainage ?? 0);
  const hit = chainage != null ? getNadiTwinDischargeAtChainage(chainage) : null;
  const source = {
    available: true,
    freshness: "LIVE",
    chainage_m: chainage,
    station: chainage != null ? formatStation(chainage) : "—",
    qChainage: Number.isFinite(hit?.q_m3s) ? hit.q_m3s : num(live.q_station?.[cell]),
    qUp: num(live.q_up_now),
    qOut: num(live.q_out_now),
    stageRel: cell != null ? num(live.wse?.[cell]) : null,
    depth: cell != null ? num(live.depth?.[cell]) : null,
    timestamp: live.timestamp || null,
    datum: "relative",
    provenance: "NADITWIN API · Mithi",
  };
  lastGoodSource = source;
  return source;
}

export function getScenarioAdjustments() {
  return { ...scenario };
}

export function adjustDischarge(direction) {
  const step = direction < 0 ? -Q_STEP : Q_STEP;
  scenario.dischargeDeltaM3s = clamp(scenario.dischargeDeltaM3s + step, -Q_DELTA_LIMIT, Q_DELTA_LIMIT);
  return publish();
}

export function adjustStage(direction) {
  const step = direction < 0 ? -STAGE_STEP : STAGE_STEP;
  scenario.stageAdjustM = round(clamp(scenario.stageAdjustM + step, -STAGE_LIMIT, STAGE_LIMIT), 2);
  return publish();
}

export function resetDischargeAdjustment() {
  scenario.dischargeDeltaM3s = 0;
  return publish();
}

export function setDischargeDeltaSilent(delta) {
  scenario.dischargeDeltaM3s = clamp(Number(delta) || 0, -Q_DELTA_LIMIT, Q_DELTA_LIMIT);
  const view = composeCoupled();
  state.coupledScenario = view;
  document.dispatchEvent(new CustomEvent("coupled-scenario-change", { detail: view }));
  return view;
}

export function resetStageAdjustment() {
  scenario.stageAdjustM = 0;
  return publish();
}

export function resetScenarioAdjustments() {
  scenario.dischargeDeltaM3s = 0;
  scenario.stageAdjustM = 0;
  return publish();
}

function rainfallSample() {
  const snapshot = state.rainfallSim?.lastSnap;
  const current = snapshot?.current_sample || snapshot?.current || snapshot?.result?.current_sample || null;
  const status = state.rainfallSim?.status || "READY";
  const running = status === "RUNNING";
  const paused = status === "PAUSED";
  const active = running || paused || status === "COMPLETED";
  return {
    active: active && status !== "READY",
    running,
    paused,
    status,
    runoffQ: num(current?.qDirect_m3s) ?? 0,
    upstreamQ: num(snapshot?.meta?.input?.baseflowM3s),
    modelStageM: num(current?.stageM),
    engineRiseM: num(current?.deltaStageM) ?? num(snapshot?.result?.current_stage_rise_m) ?? 0,
    rainMmHr: num(current?.rainMmHr) ?? num(snapshot?.result?.rainfall_intensity_mm_hr) ?? 0,
    volumeExtraM3: num(snapshot?.result?.additional_volume_m3) ?? num(current?.volumeExtraM3),
    volumeM3: num(snapshot?.result?.current_volume_m3) ?? num(current?.volumeM3),
    affectedKm: num(snapshot?.result?.affected_length_km) ?? num(current?.affectedLengthKm),
    peakRiseM: num(snapshot?.result?.maximum_stage_rise_m),
    ...engineHydraulics(current),
  };
}

export function engineHydraulics(current) {
  return {
    riseVsRefM: num(current?.riseVsReferenceM),
    eventRiseM: num(current?.deltaStageM),
    riverQ: num(current?.Q_m3s),
    inflowQ: num(current?.inflowQ_m3s),
    rainRunoffQ: num(current?.runoffQ_m3s),
    wseM: num(current?.waterSurfaceElevationM),
    floodAreaKm2: num(current?.floodedAreaKm2),
    floodVolumeM3: num(current?.floodVolumeM3),
    maxFloodDepthM: num(current?.maxFloodDepthM),
  };
}

export function flowRiseM(sourceQ, runoffQ, dischargeDelta, engineRiseM) {
  const runoff = Math.max(0, Number(runoffQ) || 0);
  const delta = Number(dischargeDelta) || 0;
  if (Number.isFinite(sourceQ)) {
    const q0 = Math.max(0.05, sourceQ);
    const q1 = Math.max(0.05, sourceQ + runoff + delta);
    return manningDepth(q1) - manningDepth(q0);
  }
  return Number(engineRiseM) || 0;
}

export function composeCoupled(sample = rainfallSample()) {
  const source = readLiveSource();
  const sourceQ = source.qChainage ?? source.qOut ?? source.qUp;
  const upstreamQ = Number.isFinite(sample.upstreamQ) ? sample.upstreamQ : sourceQ;
  const runoffQ = sample.active ? Math.max(0, sample.runoffQ || 0) : 0;
  const dischargeDeltaM3s = scenario.dischargeDeltaM3s;
  const stageAdjustM = scenario.stageAdjustM;
  const upstreamChange = Number.isFinite(sourceQ) && Number.isFinite(upstreamQ) ? upstreamQ - sourceQ : 0;
  const engine = sample.active && Number.isFinite(sample.riseVsRefM);
  const riseFromFlow = engine
    ? sample.riseVsRefM
    : flowRiseM(sourceQ, runoffQ, dischargeDeltaM3s + upstreamChange, sample.active ? sample.engineRiseM : 0);
  const visualRiseM = riseFromFlow + stageAdjustM;
  const combinedQ = engine && Number.isFinite(sample.riverQ)
    ? sample.riverQ
    : Number.isFinite(upstreamQ) ? upstreamQ + runoffQ + dischargeDeltaM3s : null;
  const hydrologyActive = Math.abs(dischargeDeltaM3s) > 1e-6 || Math.abs(upstreamChange) > 1e-6 || Math.abs(stageAdjustM) > 1e-6;
  const rainfallActive = !!sample.running;
  let mode = "READY";
  if (sample.paused) mode = "PAUSED";
  else if (rainfallActive && hydrologyActive) mode = "COUPLED";
  else if (rainfallActive) mode = "RAINFALL";
  else if (hydrologyActive) mode = "HYDROLOGY";
  else if (sample.active && sample.status === "COMPLETED") mode = "RAINFALL";

  const sourceStageRel = source.stageRel;
  const simulatedStageRel = engine && Number.isFinite(sample.wseM)
    ? sample.wseM + stageAdjustM
    : sourceStageRel != null ? sourceStageRel + visualRiseM : null;
  const depthM = source.depth != null ? source.depth + visualRiseM : null;
  const geometry = typeof window !== "undefined" ? buildReachGeometry(window.__MM_SCENE__?.dataset) : null;
  const affectedLengthKm = geometry
    ? affectedLengthKmFromGeometry(geometry, visualRiseM, STAGE_AFFECTED_MIN_M)
    : null;

  return {
    source,
    sourceQ,
    upstreamQ,
    runoffQ,
    dischargeDeltaM3s,
    stageAdjustM,
    combinedQ,
    engineDriven: engine,
    eventRiseM: engine ? sample.eventRiseM : null,
    inflowQ: engine ? sample.inflowQ : null,
    rainRunoffQ: engine ? sample.rainRunoffQ : runoffQ,
    floodAreaKm2: engine ? sample.floodAreaKm2 : null,
    floodVolumeM3: engine ? sample.floodVolumeM3 : null,
    maxFloodDepthM: engine ? sample.maxFloodDepthM : null,
    riseFromFlowM: riseFromFlow,
    visualRiseM,
    sourceStageRel,
    simulatedStageRel,
    modelStageM: sample.modelStageM,
    depthM,
    volumeM3: sample.volumeM3,
    volumeExtraM3: sample.active && Math.abs(dischargeDeltaM3s) < 1e-6 && Math.abs(stageAdjustM) < 1e-6 ? sample.volumeExtraM3 : null,
    volumeExtraClass: sample.volumeExtraM3 != null && Math.abs(dischargeDeltaM3s) < 1e-6 && Math.abs(stageAdjustM) < 1e-6 ? "MODELLED" : "UNAVAILABLE",
    affectedLengthKm,
    affectedClass: affectedLengthKm != null ? "APPROXIMATED" : "UNAVAILABLE",
    floodplainArea: "UNAVAILABLE",
    buildings: "UNAVAILABLE",
    rainMmHr: sample.running ? sample.rainMmHr : 0,
    peakRiseM: sample.peakRiseM,
    mode,
    rainfallActive,
    hydrologyActive,
    rainfallStatus: sample.status,
    datumNote: "relative · not MSL",
    runoffNote: "Scenario SCS excess only. NadiTwin Q is not increased by the same rain again.",
  };
}

export function publish(sample) {
  const view = composeCoupled(sample || rainfallSample());
  state.coupledScenario = view;
  applyVisual(view);
  document.dispatchEvent(new CustomEvent("coupled-scenario-change", { detail: view }));
  return view;
}

function applyVisual(view) {
  if (state.riverFill?.ownsVisual) return;
  const scene = window.__MM_SCENE__;
  if (!scene?.setHydrologySimulationRise) return;
  const rise = Number(view.visualRiseM);
  if (!Number.isFinite(rise) || Math.abs(rise) < 0.0005) {
    scene.clearHydrologySimulation?.();
    return;
  }
  scene.setHydrologySimulationRise(rise, false);
}

export function currentView() {
  return state.coupledScenario || composeCoupled();
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round(value, digits) {
  const place = 10 ** digits;
  return Math.round(value * place) / place;
}
