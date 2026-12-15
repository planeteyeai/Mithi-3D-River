/**
 * Adaptive render quality — shared/remote sessions struggle with full GPU settings.
 *
 * Force modes via URL:
 *   ?quality=low    — phones / weak GPU / small CPUs
 *   ?quality=medium — default smooth profile (most users)
 *   ?quality=high   — max detail (powerful local GPU)
 *
 * Runtime: setTier() + noteFrame() auto-downgrade when FPS tanks.
 * document.documentElement[data-perf] mirrors the active tier for CSS.
 */

/** Weak CPU / thin laptop / low RAM — keep the scene running like a light build. */
export function isLowMemoryDevice() {
  const memoryGb = Number(navigator.deviceMemory || 0);
  const cores = Number(navigator.hardwareConcurrency || 0);
  const saveData = !!(navigator.connection && navigator.connection.saveData);
  // Capable desktops/laptops must keep full visuals even in a narrow IDE pane.
  if ((memoryGb >= 12 && cores >= 8) || cores >= 12 || memoryGb >= 24) return false;
  const weakCpu = cores > 0 && cores <= 4;
  const thinLaptop = memoryGb > 0 && memoryGb <= 4;
  // Viewport size only counts on real phones/tablets (or unknown hardware),
  // never as the sole reason to strip a desktop twin.
  const phoneLike =
    navigator.maxTouchPoints > 0 &&
    (window.innerWidth < 1100 || window.innerHeight < 700) &&
    (memoryGb === 0 || memoryGb <= 8) &&
    (cores === 0 || cores <= 8);
  return weakCpu || thinLaptop || phoneLike || saveData;
}

/** 8 GB / integrated-class — prefer medium-low defaults when no force flag. */
export function isMidLowLaptop() {
  const memoryGb = Number(navigator.deviceMemory || 0);
  const cores = Number(navigator.hardwareConcurrency || 0);
  if (isLowMemoryDevice()) return false;
  if (memoryGb > 0 && memoryGb <= 8) return true;
  // Many office laptops report 6–8 cores with integrated graphics and struggle at high.
  if (cores > 0 && cores <= 8 && memoryGb > 0 && memoryGb <= 16) return true;
  return false;
}

/** Heuristic for integrated / entry GPUs (best-effort; WebGL may be unavailable). */
export function isLikelyIntegratedGpu() {
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl", { powerPreference: "low-power" }) ||
      canvas.getContext("experimental-webgl");
    if (!gl) return false;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(
      (ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) ||
        gl.getParameter(gl.RENDERER) ||
        "",
    ).toLowerCase();
    gl.getExtension?.("WEBGL_lose_context")?.loseContext?.();
    return /intel|uhd|iris|radeon\(tm\) graphics|vega|mali|adreno|apple gpu|llvmpipe|swiftshader|microsoft basic/.test(
      renderer,
    );
  } catch {
    return false;
  }
}

function readForcedTier() {
  const q = new URLSearchParams(location.search);
  const v = (q.get("quality") || q.get("perf") || "").toLowerCase();
  if (v === "low" || v === "medium" || v === "high") return v;
  return null;
}

/** Map render tier → water shader quality preset (geometry unchanged). */
export function waterQualityForTier(tier) {
  if (tier === "low") return "low";
  if (tier === "medium") return "medium";
  return "high";
}

export function applyPerfAttr(tier) {
  try {
    const el = document.documentElement;
    if (!el) return;
    el.dataset.perf = tier || "medium";
    el.classList.toggle("perf-low", tier === "low");
    el.classList.toggle("perf-medium", tier === "medium");
    el.classList.toggle("perf-high", tier === "high");
  } catch {
    /* ignore */
  }
}

export function createQualityProfile() {
  const forced = readForcedTier();
  const integrated = isLikelyIntegratedGpu();
  // Default medium so visuals stay accurate; weak devices start low; FPS auto-adapts down.
  // Hosted sessions stay medium unless the machine is actually weak (auto-downgrade handles FPS).
  // Weak devices start low; mid laptops stay medium and auto-downgrade if FPS tanks.
  let tier =
    forced ||
    (isLowMemoryDevice() ? "low" : "medium");

  const settings = () => profileFor(tier);

  let fpsSamples = [];
  let lastAdapt = 0;
  /** @type {Array<(tier: string, profile: object) => void>} */
  const listeners = [];

  function emit() {
    const p = settings();
    applyPerfAttr(tier);
    for (const fn of listeners) {
      try {
        fn(tier, p);
      } catch {
        /* ignore listener errors */
      }
    }
  }

  applyPerfAttr(tier);

  return {
    get tier() {
      return tier;
    },
    get forced() {
      return !!forced;
    },
    get() {
      return settings();
    },
    /** Subscribe to tier changes (setTier / auto-adapt). */
    onChange(fn) {
      if (typeof fn === "function") listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
    /**
     * Switch quality tier at runtime. Returns applied profile.
     * URL-forced tiers still allow explicit setTier (user Settings).
     */
    setTier(next) {
      const n = String(next || "").toLowerCase();
      const mapped = n === "balanced" ? "medium" : n;
      if (mapped !== "low" && mapped !== "medium" && mapped !== "high") {
        return settings();
      }
      if (mapped === tier) return settings();
      tier = mapped;
      fpsSamples = [];
      console.info(`[perf] Quality → ${tier}`);
      emit();
      return settings();
    },
    /** Call once per rendered frame with dt seconds. Auto-downgrades if FPS tanks. */
    noteFrame(dt) {
      if (forced || tier === "low") return;
      if (!dt || dt <= 0 || dt > 0.25) return;
      const fps = 1 / dt;
      fpsSamples.push(fps);
      if (fpsSamples.length > 40) fpsSamples.shift();
      const now = performance.now();
      // Adapt a bit faster on mid/low laptops so they settle into a smooth tier.
      const adaptMs = isMidLowLaptop() || integrated ? 1400 : 2000;
      if (now - lastAdapt < adaptMs || fpsSamples.length < 20) return;
      lastAdapt = now;
      const avg = fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length;
      if (avg < 34 && tier === "high") {
        tier = "medium";
        fpsSamples = [];
        console.info("[perf] Auto quality → medium (avg FPS", avg.toFixed(0), ")");
        emit();
      } else if (avg < 28 && tier === "medium") {
        tier = "low";
        fpsSamples = [];
        console.info("[perf] Auto quality → low (avg FPS", avg.toFixed(0), ")");
        emit();
      }
    },
  };
}

function profileFor(tier) {
  if (tier === "low") {
    return {
      tier,
      pixelRatioMax: 1,
      antialias: false,
      shadows: false,
      shadowMapSize: 512,
      preserveDrawingBuffer: false,
      targetFps: 28,
      labelHz: 5,
      lodHz: 3,
      chainageHz: 6,
      coordLabelHz: 2,
      softShadow: false,
      maxTrees: 750,
      maxVegTypeTrees: 1800,
      treeShadows: false,
      enableVegApi: false,
      enableFishing: false,
      vegTypeStepM: 72,
      lightTreesOnly: true,
      waterQuality: "low",
      aerowayExtras: false,
      aerowayDensifyM: 16,
      buildingHeroMax: 80,
      buildingNearMax: 1400,
      buildingMidMax: 2800,
      glassBlur: false,
    };
  }
  if (tier === "medium") {
    return {
      tier,
      pixelRatioMax: isMidLowLaptop() ? 1.0 : 1.15,
      antialias: !isMidLowLaptop(),
      shadows: false,
      shadowMapSize: 1024,
      preserveDrawingBuffer: false,
      targetFps: isMidLowLaptop() ? 40 : 50,
      labelHz: 8,
      lodHz: 5,
      chainageHz: 10,
      coordLabelHz: 4,
      softShadow: false,
      maxTrees: 2800,
      maxVegTypeTrees: 3500,
      treeShadows: false,
      enableVegApi: false,
      enableFishing: true,
      vegTypeStepM: 55,
      lightTreesOnly: true,
      waterQuality: "medium",
      aerowayExtras: true,
      aerowayDensifyM: 12,
      buildingHeroMax: 400,
      buildingNearMax: 6000,
      buildingMidMax: 12000,
      glassBlur: true,
    };
  }
  return {
    tier: "high",
    pixelRatioMax: 1.25,
    antialias: true,
    shadows: true,
    shadowMapSize: 1024,
    preserveDrawingBuffer: false,
    targetFps: 60,
    labelHz: 16,
    lodHz: 10,
    chainageHz: 24,
    coordLabelHz: 10,
    softShadow: true,
    maxTrees: 48000,
    maxVegTypeTrees: 36000,
    treeShadows: true,
    enableVegApi: true,
    enableFishing: true,
    vegTypeStepM: 45,
    lightTreesOnly: true,
    waterQuality: "high",
    aerowayExtras: true,
    aerowayDensifyM: 8,
    buildingHeroMax: 600,
    buildingNearMax: 8000,
    buildingMidMax: 18000,
    glassBlur: true,
  };
}

/** Simple rate limiter: returns true when enough time elapsed. */
export function createThrottle(hz) {
  let acc = 0;
  let interval = 1 / Math.max(1, hz);
  return {
    setHz(h) {
      interval = 1 / Math.max(1, h);
    },
    ready(dt) {
      acc += dt;
      if (acc < interval) return false;
      acc = 0;
      return true;
    },
  };
}
