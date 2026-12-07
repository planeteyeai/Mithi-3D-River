/**
 * Rainfall Simulation schemas / defaults.
 * Assumptions are documented — not field-calibrated (ASSUMED / UNCALIBRATED).
 */

/**
 * Direct-draining twin-corridor catchment used for event runoff (ASSUMED).
 * Not the full upper-basin area — sized so stage response stays plausible on the
 * local Mithi AOI channel (separate from liveHydrologyService’s 2000 km² fallback).
 */
export const CATCHMENT_AREA_KM2 = 45;

/** SCS Curve Number for loss model (ASSUMED CN=70 → moderate soils / mixed land use). */
export const CURVE_NUMBER = 70;

/** Catchment lag / travel time to river (hours) — matches liveHydrologyService. */
export const LAG_TIME_HOURS = 2.0;

/** Baseflow when live Q unavailable (m³/s). */
export const BASEFLOW_DRY_M3S = 1.5;
export const BASEFLOW_MONSOON_M3S = 12;

/** Vertical datum label for HUD. */
export const VERTICAL_DATUM = "scene relative · hydraulic depth vs baseline 1.72 m";

/**
 * Modeled twin-corridor reach length used for volume / affected-length (ASSUMED AOI).
 * Matches approxReachVolume length in the engine — not floodplain extent.
 */
export const REACH_LENGTH_M = 8249;

/**
 * Minimum measurable stage rise (m) for counting a river section as “affected”
 * (ASSUMED display threshold — not gauge-calibrated).
 */
export const STAGE_AFFECTED_MIN_M = 0.02;

/**
 * Absolute cap on total hydrological simulation length (storm + response).
 * Documented maximum horizon — not every event uses this full length.
 */
// Seven-day rainfall events need additional time for the routed response to recede.
// 168 h of rain + up to 48 h for routed runoff and reach storage to drain.
export const MAX_SIM_HORIZON_HOURS = 216;

/**
 * Baseline tolerance for recovery: the river is "back to baseline" once its water level is
 * within this distance of the pre-event level after the peak (same threshold as "affected").
 */
export const RECOVERY_TOLERANCE_M = 0.02;

/**
 * Direct-runoff fraction of peak at which the river is treated as stabilized
 * (ASSUMED criterion — not gauge-calibrated).
 */
export const STABILIZE_Q_FRAC = 0.02;

/** Consecutive timesteps below stabilize threshold required. */
export const STABILIZE_HOLD_STEPS = 3;

/**
 * Wall-clock mapping at 1×: selected simulation period → 5 real minutes.
 * Playback speed only changes wall-clock pacing — not hydrological results.
 */
export const REAL_MINUTES_FOR_SIM_PERIOD_AT_1X = 5;

/** Preset rainfall durations: each hour through 24 h, then whole days through 7 days. */
export const RAINFALL_DURATION_PRESETS = Object.freeze([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
  48, 72, 96, 120, 144, 168,
]);
/** Exact labels for the duration presets (hours → "1 hour" … "24 hours", "2 days" … "7 days"). */
export function durationLabel(hours) {
  const h = Number(hours);
  if (h >= 48 && h % 24 === 0) return `${h / 24} days`;
  return h === 1 ? "1 hour" : `${h} hours`;
}
export const PLAYBACK_SPEED_PRESETS = Object.freeze([1, 2, 5, 10, 30]);

export const SIM_STATUSES = Object.freeze({
  READY: "READY",
  RUNNING: "RUNNING",
  PAUSED: "PAUSED",
  COMPLETED: "COMPLETED",
});

/** Live hydrological phase labels (derived from model state). */
export const PHASE_STATUSES = Object.freeze({
  READY: "READY",
  RAINING: "RAINING",
  RUNOFF_ROUTING: "RUNOFF ROUTING",
  RIVER_RISING: "RIVER RISING",
  PEAK_RESPONSE: "PEAK RESPONSE",
  RIVER_RECESSION: "RIVER RECESSION",
  STABILIZED: "STABILIZED",
  PAUSED: "PAUSED",
  /** Completed at max horizon without meeting stabilize criterion */
  HORIZON_REACHED: "HORIZON REACHED",
});

/**
 * @typedef {object} RainfallEventInput
 * @property {number} depthMm
 * @property {number} durationHours
 * @property {number} simulationPeriodHours
 * @property {"uniform"|"front-loaded"|"center-peaked"|"back-loaded"|"intermittent"} [distribution]
 * @property {number} [baseflowM3s]
 * @property {number} [dtHours]
 * @property {number|null} [recessionHours]  null = auto from UH / stabilize
 * @property {number} [playbackSpeed]
 */

/**
 * 1× playback: sim-hours per real second so the selected simulation period maps to ~5 minutes.
 * @param {number} simulationPeriodHours
 */
export function basePlaybackHoursPerSec(simulationPeriodHours) {
  const periodH = Math.max(1, Number(simulationPeriodHours) || 1);
  return periodH / (REAL_MINUTES_FOR_SIM_PERIOD_AT_1X * 60);
}

/**
 * Validate and normalise user inputs.
 * @param {Partial<RainfallEventInput>} raw
 * @returns {RainfallEventInput}
 */
export function normalizeRainfallInput(raw = {}) {
  const depthMm = clamp(Number(raw.depthMm), 0, 800);
  const durationHours = clamp(Number(raw.durationHours), 1, 168);
  // The run length is no longer a user setting: the engine runs until the river is back at its
  // pre-event level (or the horizon). This only sets the minimum run length.
  const simulationPeriodHours = durationHours;
  // No verified temporal rainfall distribution exists for this AOI → uniform scenario distribution.
  const distributions = ["uniform", "front-loaded", "center-peaked", "back-loaded", "intermittent"];
  const distribution = distributions.includes(raw.distribution) ? raw.distribution : "uniform";
  const baseflowM3s = raw.baseflowM3s != null && Number.isFinite(Number(raw.baseflowM3s))
    ? clamp(Number(raw.baseflowM3s), 0, 3000)
    : null;
  // Live (NadiTwin) discharge and WSE at the selected chainage: the hydraulic reference state.
  const referenceQM3s = raw.referenceQM3s != null && Number.isFinite(Number(raw.referenceQM3s))
    ? clamp(Number(raw.referenceQM3s), 0, 5000)
    : null;
  const baselineWseM = raw.baselineWseM != null && Number.isFinite(Number(raw.baselineWseM)) ? Number(raw.baselineWseM) : null;
  // One-minute rainfall pulses. Coarser steps are accepted when a caller sets them.
  const dtHours = clamp(Number(raw.dtHours) || 1 / 60, 1 / 60, 1);
  // null → engine chooses post-rain horizon from UH + stabilize (not a fixed 8–10 h).
  let recessionHours = null;
  if (raw.recessionHours != null && Number.isFinite(Number(raw.recessionHours))) {
    recessionHours = clamp(Number(raw.recessionHours), 1, 24);
  }
  const playbackSpeed = clamp(Number(raw.playbackSpeed) || 1, 0.1, 120);
  return {
    depthMm,
    durationHours,
    simulationPeriodHours,
    distribution,
    baseflowM3s,
    referenceQM3s,
    baselineWseM,
    dtHours,
    recessionHours,
    playbackSpeed,
  };
}

/**
 * Derive phase from actual sample trajectory (not fixed time buckets).
 */
export function derivePhase({
  status,
  tHours,
  stormEndHours,
  timeToPeakHours,
  lagHours = LAG_TIME_HOURS,
  raining = false,
  deltaStageM = 0,
  prevDeltaStageM = null,
  Q_m3s = null,
  peakQm3s = null,
  baseflowM3s = null,
  dtHours = 0.25,
  stabilized = false,
  maxHorizonReached = false,
}) {
  if (status === SIM_STATUSES.READY) return PHASE_STATUSES.READY;
  if (status === SIM_STATUSES.PAUSED) return PHASE_STATUSES.PAUSED;

  const t = Number(tHours) || 0;
  const stormEnd = Number(stormEndHours) || 0;
  const peakT = Number.isFinite(Number(timeToPeakHours))
    ? Number(timeToPeakHours)
    : stormEnd + (Number(lagHours) || LAG_TIME_HOURS);
  const dt = Math.max(0.05, Number(dtHours) || 0.25);
  const lag = Number(lagHours) || LAG_TIME_HOURS;

  if (status === SIM_STATUSES.COMPLETED) {
    if (stabilized) return PHASE_STATUSES.STABILIZED;
    if (maxHorizonReached) return PHASE_STATUSES.HORIZON_REACHED;
    return PHASE_STATUSES.STABILIZED;
  }

  if (raining || t < stormEnd - 1e-9) return PHASE_STATUSES.RAINING;

  // Stabilized: direct runoff nearly gone
  const bf = Number(baseflowM3s);
  const peakQ = Number(peakQm3s);
  if (
    Number.isFinite(Q_m3s) &&
    Number.isFinite(bf) &&
    Number.isFinite(peakQ) &&
    peakQ > bf + 1e-3
  ) {
    const frac = (Q_m3s - bf) / (peakQ - bf);
    if (t >= peakT && frac <= STABILIZE_Q_FRAC) return PHASE_STATUSES.STABILIZED;
  }
  if (stabilized && t >= peakT) return PHASE_STATUSES.STABILIZED;

  // Peak window from model time-to-peak
  if (Math.abs(t - peakT) <= dt * 0.75) return PHASE_STATUSES.PEAK_RESPONSE;

  const rising =
    prevDeltaStageM == null
      ? t < peakT
      : Number(deltaStageM) >= Number(prevDeltaStageM) - 1e-5;

  if (t < peakT || rising) {
    // Delayed runoff still arriving after rain
    if (t < stormEnd + lag) return PHASE_STATUSES.RUNOFF_ROUTING;
    return PHASE_STATUSES.RIVER_RISING;
  }

  return PHASE_STATUSES.RIVER_RECESSION;
}

function clamp(n, lo, hi) {
  if (!Number.isFinite(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}
