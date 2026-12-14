/**
 * RIVER.EYE landing film for the loading window (ported from the Mula-Mutha landing page).
 *
 * Phases:
 *   1. The 26 s film plays with the 22-module ticker, Replay and Skip buttons.
 *   2. When it ends (or Skip), the RIVER.EYE title card is held.
 *        - loading still running  -> the "Opening the digital twin" card shows (ring, stage, rivers).
 *        - loading already done   -> a short dwell on the title card, then enter the project.
 *   `whenReadyToEnter()` resolves in both cases once the film is over AND loading is done.
 */
import "./landing-film.css";

const TITLE_DWELL_MS = 0;
/**
 * Film time at which the heavy 3D scene build starts.
 * ~23s leaves enough of the 26s film for dataset + DTM + core scene to finish
 * so most devices enter right as the film ends (Skip still starts immediately).
 * Weak devices start a touch later so the film stays smooth while work yields.
 */
function nearEndSeconds() {
  try {
    const cores = Number(navigator.hardwareConcurrency || 0);
    const memoryGb = Number(navigator.deviceMemory || 0);
    if ((cores > 0 && cores <= 4) || (memoryGb > 0 && memoryGb <= 4)) return 24.2;
    if ((cores > 0 && cores <= 8) || (memoryGb > 0 && memoryGb <= 8)) return 23.4;
  } catch {
    /* ignore */
  }
  return 22.8;
}
const NEAR_END_T = nearEndSeconds();
const RIVERS = ["Ganga", "Yamuna", "Brahmaputra", "Godavari", "Narmada", "Krishna", "Mithi"];

const MODULES = [
  "Climate", "AQI", "Land Cover", "Vegetation", "Bathymetry", "Streams BOD / COD", "Nitrogen", "Chlorophyll",
  "Rain Simulation", "Silt", "Bank Erosion", "Eutrophication", "Fish Locations", "Digital Twin", "Garbage Locations",
  "Pollution Hotspot", "Lithology", "Flood Simulation", "Salinity", "TSS", "Coliform", "Foaming",
];
/** Film cues on the stored video's own timeline (seconds). */
const CUES = [
  [0, "Climate"], [1.5, "AQI"], [3, "Land Cover"], [4.5, "Vegetation"], [6, "Bathymetry"],
  [7.6, "Streams BOD / COD"], [9.2, "Nitrogen"], [10.8, "Chlorophyll"], [12.5, "Rain Simulation"],
  [13.7, "Silt"], [14.7, "Bank Erosion"], [15.6, "Eutrophication"], [17.2, "Fish Locations"],
  [19, "Digital Twin"], [20, "Garbage Locations"], [21, "Pollution Hotspot"], [22, "Lithology"],
  [23.35, "Flood Simulation"], [24.3, "Salinity"], [25.1, "TSS"],
];
const LOADING_SEQUENCE = ["Coliform", "Foaming", ...MODULES];
const SLOT_MS = 1700;

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function dotsHtml(idx) {
  return MODULES.map((m, i) => `<i class="${i === idx ? "is-on" : i < idx ? "is-past" : ""}"></i>`).join("");
}

function story(msg) {
  const m = String(msg || "");
  if (/bridge|building|vegetation|urban|tree/i.test(m)) {
    return { title: "Urban GIS data loading", line: "Preparing mapped river-corridor features", kind: "scene" };
  }
  if (/terrain|elevation|dtm/i.test(m)) {
    return { title: "Terrain shaping", line: "FABDEM relief lifting under the corridor", kind: "terrain" };
  }
  if (/river|digital twin|constructing|reading/i.test(m)) {
    return { title: "River awakening", line: "Depth and chainage locking to the channel", kind: "water" };
  }
  return { title: "Digital twin assembling", line: m || "Geographic scene coming into focus", kind: "scene" };
}

/** Play the intro at a constant speed. Changing playbackRate mid-film makes the picture freeze. */

/**
 * @param {HTMLElement} loadingEl  #loading
 */
export function initLandingFilm(loadingEl) {
  const video = loadingEl?.querySelector?.(".loading-film");
  if (!video) {
    return {
      setProgress() {},
      markLoaded() {},
      whenReadyToEnter: () => Promise.resolve(),
      whenNearEnd: () => Promise.resolve(),
      skipNow() {},
      dispose() {},
    };
  }
  loadingEl.classList.add("film-video-mode");

  // ── DOM ────────────────────────────────────────────────────────────────────
  const ui = document.createElement("div");
  ui.className = "landing-film-ui";
  ui.innerHTML = `
    <canvas class="flood-spill-overlay" aria-hidden="true"></canvas>
    <div class="module-ticker" aria-live="polite">
      <i class="module-ticker__scan" aria-hidden="true"></i>
      <span class="module-ticker__kicker">RIVER.EYE · Intelligence modules</span>
      <div class="module-ticker__body"></div>
    </div>
    <div class="film-live-title" hidden>
      <span>Geospatial river intelligence</span>
      <strong>RIVER.EYE</strong>
      <em>See the river. Understand the flow. Protect the future.</em>
    </div>
    <div class="film-quick-controls">
      <button type="button" data-act="replay" aria-label="Replay cinematic">↺ Replay</button>
      <button type="button" data-act="skip" aria-label="Skip intro">Skip ▸</button>
    </div>
    <div class="film-hold-overlay" role="status" aria-live="polite" hidden>
      <div class="film-build-status">
        <div class="film-hold-ring" aria-hidden="true">
          <svg viewBox="0 0 96 96">
            <circle class="film-hold-ring__track" cx="48" cy="48" r="40"></circle>
            <circle class="film-hold-ring__value" cx="48" cy="48" r="40"></circle>
          </svg>
          <strong>4%</strong>
        </div>
        <div class="film-build-copy">
          <span class="film-build-kicker">Opening the digital twin</span>
          <span class="film-build-message"></span>
          <span class="film-hold-live"><i aria-hidden="true"></i><span class="film-hold-live-text"></span></span>
        </div>
        <div class="film-river-marquee" aria-hidden="true">
          ${["left", "right"]
            .map(
              (d) =>
                `<div class="film-river-track film-river-track--${d}">${[...RIVERS, ...RIVERS]
                  .map((n) => `<span class="film-river-name">${esc(n)}<i aria-hidden="true">◆</i></span>`)
                  .join("")}</div>`,
            )
            .join("")}
        </div>
        <div class="film-build-progress" aria-hidden="true"><i></i></div>
      </div>
    </div>`;
  loadingEl.appendChild(ui);

  const $ = (s) => ui.querySelector(s);
  const ticker = $(".module-ticker");
  const tickerBody = $(".module-ticker__body");
  const hold = $(".film-hold-overlay");
  const ringValue = $(".film-hold-ring__value");
  const ringText = $(".film-hold-ring strong");
  const msgEl = $(".film-build-message");
  const liveEl = $(".film-hold-live-text");
  const barFill = $(".film-build-progress i");
  const skipBtn = $('[data-act="skip"]');
  const liveTitle = $(".film-live-title");
  const canvas = $(".flood-spill-overlay");

  let ended = false;
  let loaded = false;
  let pct = 4;
  let lastMsg = "";
  let enterResolve = null;
  let dwellTimer = 0;
  let curName = "";
  let tickerBuilt = false;
  let raf = 0;
  let disposed = false;

  const entered = new Promise((r) => (enterResolve = r));
  let nearEndResolve = null;
  const nearEnd = new Promise((r) => (nearEndResolve = r));

  // ── Ticker (film phase): CSS timeline built from the cue list ───────────────
  function buildFilmTicker() {
    ticker.classList.remove("is-cycle");
    activeStart = -1;
    const filmEnd = 26.03;
    tickerBody.innerHTML = `<div class="module-ticker__film"><i class="module-ticker__bar"></i>${CUES.map(([start, name], i) => {
      const end = i + 1 < CUES.length ? CUES[i + 1][0] : filmEnd;
      const idx = MODULES.indexOf(name);
      return `<div class="mt-film-slide" data-start="${start}"><span class="module-ticker__cname">${esc(name)}</span><span class="module-ticker__meta"><b>${String(idx + 1).padStart(2, "0")}</b><span>/ ${MODULES.length}</span><span class="module-ticker__dots">${dotsHtml(idx)}</span></span></div>`;
    }).join("")}</div>`;
  }

  /** Loading phase: pure-CSS cycle through all 22 modules (keeps moving while the main thread is busy). */
  function startCycle() {
    ticker.classList.add("is-cycle");
    ticker.style.setProperty("--dur", `${24 * SLOT_MS}ms`);
    ticker.style.setProperty("--slot", `${SLOT_MS}ms`);
    tickerBody.innerHTML = `<div class="module-ticker__cycle"><i class="module-ticker__bar"></i>${LOADING_SEQUENCE.map((name, k) => {
      const idx = MODULES.indexOf(name);
      return `<div class="module-ticker__slide" style="--k:${k}"><span class="module-ticker__cname">${esc(name)}</span><span class="module-ticker__meta"><b>${String(idx + 1).padStart(2, "0")}</b><span>/ ${MODULES.length}</span><span class="module-ticker__dots">${dotsHtml(idx)}</span></span></div>`;
    }).join("")}</div>`;
  }

  let activeStart = -1;
  function setActiveSlide(t) {
    let cue = CUES[0][0];
    for (const [start] of CUES) if (t >= start) cue = start;
    if (cue === activeStart) return;
    activeStart = cue;
    tickerBody.querySelectorAll(".mt-film-slide").forEach((el) => {
      el.classList.toggle("is-active", Number(el.dataset.start) === cue);
    });
  }

  function tick() {
    if (disposed) return;
    const t = video.currentTime || 0;
    if (t >= NEAR_END_T) nearEndResolve?.();
    if (!ended) setActiveSlide(t);
    if (video.playbackRate !== 1) video.playbackRate = 1;
    raf = requestAnimationFrame(tick);
  }

  // ── Hold card ─────────────────────────────────────────────────────────────
  function paintHold() {
    const s = story(lastMsg);
    const p = Math.max(4, Math.min(100, Math.round(pct)));
    ringValue.style.strokeDashoffset = String(251.2 * (1 - Math.max(0.04, p / 100)));
    ringText.textContent = `${p}%`;
    msgEl.textContent = s.title;
    liveEl.textContent = s.line;
    barFill.style.width = `${p}%`;
    hold.className = `film-hold-overlay is-${s.kind}`;
  }

  function maybeEnter() {
    if (!ended || !loaded || dwellTimer) return;
    hold.hidden = true;
    // Loaded before the film ended: let the RIVER.EYE title card breathe, then go.
    dwellTimer = setTimeout(() => enterResolve?.(), TITLE_DWELL_MS);
  }

  function stopVideoHard() {
    try {
      video.pause();
      video.removeAttribute("autoplay");
      const dur = Number(video.duration);
      if (Number.isFinite(dur) && dur > 0) video.currentTime = dur;
    } catch {
      /* ignore seek errors on unloaded media */
    }
  }

  function finishFilm() {
    if (ended) return;
    ended = true;
    nearEndResolve?.();
    loadingEl.classList.add("film-skipped");
    // Replay + Skip stay visible for the whole intro (never hide).
    skipBtn.hidden = false;
    skipBtn.removeAttribute("hidden");
    liveTitle.hidden = false;
    stopVideoHard();
    startCycle();
    if (!loaded) {
      hold.hidden = false;
      paintHold();
    }
    maybeEnter();
  }

  function restart() {
    clearTimeout(dwellTimer);
    dwellTimer = 0;
    ended = false;
    curName = "";
    loadingEl.classList.remove("film-skipped");
    buildFilmTicker();
    hold.hidden = true;
    liveTitle.hidden = true;
    skipBtn.hidden = false;
    skipBtn.removeAttribute("hidden");
    video.currentTime = 0;
    video.playbackRate = 1;
    video.play().catch(() => {});
  }

  function onSkipClick(e) {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    if (!ended) {
      finishFilm();
      return;
    }
    // Film already over — Skip enters as soon as the twin is ready.
    if (loaded) {
      enterResolve?.();
      return;
    }
    hold.hidden = false;
    paintHold();
  }

  video.addEventListener("ended", finishFilm);
  video.addEventListener("error", finishFilm);
  // pointerdown + click: some browsers drop click after the film layer steals focus.
  const bindSkip = (el) => {
    if (!el) return;
    el.addEventListener("pointerdown", onSkipClick);
    el.addEventListener("click", onSkipClick);
  };
  bindSkip(skipBtn);
  $('[data-act="replay"]').addEventListener("click", (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    restart();
  });
  // Autoplay blocked / film never started: never trap the user behind it.
  const startGuard = setTimeout(() => {
    if (video.paused && video.currentTime === 0) finishFilm();
  }, 5000);
  video.addEventListener("playing", () => clearTimeout(startGuard), { once: true });

  // ── Illustrative flood spill over the film's flood chapter ────────────────
  const clamp01 = (n) => Math.max(0, Math.min(1, n));
  const smooth = (n) => n * n * (3 - 2 * n);
  const bankX = (y, side) => {
    const keys =
      side === "right"
        ? [[0, 0.545], [0.2, 0.55], [0.48, 0.565], [0.72, 0.568], [1, 0.57]]
        : [[0, 0.445], [0.2, 0.44], [0.48, 0.43], [0.72, 0.432], [1, 0.44]];
    for (let i = 1; i < keys.length; i++) {
      if (y <= keys[i][0]) {
        const [y0, x0] = keys[i - 1];
        const [y1, x1] = keys[i];
        return x0 + (x1 - x0) * ((y - y0) / (y1 - y0));
      }
    }
    return keys[keys.length - 1][1];
  };
  function drawBank(ctx, w, h, side, progress, time) {
    const dir = side === "right" ? 1 : -1;
    const maxExtent = (side === "right" ? 0.19 : 0.115) * progress;
    const weight =
      side === "right"
        ? (y) => clamp01((y - 0.12) / 0.18) * (0.76 + 0.24 * Math.sin(y * 9 + 0.3))
        : (y) => clamp01((y - 0.17) / 0.19) * (0.72 + 0.28 * Math.sin(y * 10 + 1.2));
    const pts = [];
    for (let i = 0; i <= 44; i++) pts.push([bankX(i / 44, side) * w, (i / 44) * h]);
    for (let i = 44; i >= 0; i--) {
      const y = i / 44;
      const rip = Math.sin(y * 24 + time * 1.7) * 0.0025 + Math.sin(y * 49 - time) * 0.001;
      pts.push([(bankX(y, side) + dir * maxExtent * weight(y) * (0.98 + rip)) * w, y * h]);
    }
    const g = ctx.createLinearGradient(bankX(0.48, side) * w, 0, (bankX(0.48, side) + dir * maxExtent) * w, 0);
    g.addColorStop(0, "rgba(24,139,177,0.18)");
    g.addColorStop(0.44, "rgba(35,161,194,0.42)");
    g.addColorStop(1, "rgba(54,176,201,0.31)");
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = g;
    ctx.fill();
  }
  let spillFrame = 0;
  function drawSpill() {
    spillFrame = 0;
    if (disposed) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    const t = video.currentTime || 0;
    if (!ended && t >= 23.35 && t < 24.7) {
      const p = smooth(clamp01((t - 23.35) / 0.88));
      const sec = performance.now() / 1000;
      drawBank(ctx, w, h, "left", p, sec);
      drawBank(ctx, w, h, "right", p, sec);
      ctx.save();
      ctx.font = `600 ${Math.max(11, 12 * dpr)}px Inter, system-ui, sans-serif`;
      ctx.fillStyle = `rgba(197,246,250,${0.58 + p * 0.32})`;
      ctx.shadowColor = "rgba(3,24,34,0.9)";
      ctx.shadowBlur = 6 * dpr;
      ctx.fillText("ILLUSTRATIVE FLOOD SPREAD", 24 * dpr, 34 * dpr);
      ctx.restore();
      spillFrame = requestAnimationFrame(drawSpill);
    }
  }
  const scheduleSpill = () => {
    if (!spillFrame) spillFrame = requestAnimationFrame(drawSpill);
  };
  video.addEventListener("timeupdate", scheduleSpill);
  video.addEventListener("seeked", scheduleSpill);

  // Slides are time-independent (the active one follows video.currentTime), so build them up front.
  tickerBuilt = true;
  buildFilmTicker();
  video.playbackRate = 1;
  raf = requestAnimationFrame(tick);
  video.play?.().catch(() => {});

  return {
    /** @param {number} p 0..100  @param {string} [msg] */
    setProgress(p, msg) {
      pct = Number(p) || 0;
      if (msg) lastMsg = msg;
      if (ended && !loaded) paintHold();
    },
    markLoaded() {
      loaded = true;
      pct = 100;
      if (ended) {
        paintHold();
        maybeEnter();
      }
    },
    whenReadyToEnter() {
      return entered;
    },
    /** Resolves near the end of the film (or on Skip / error) — cold boot starts heavy build then. */
    whenNearEnd() {
      return nearEnd;
    },
    /**
     * Force-finish the film (Skip / emergency). Warm reload should NOT call this —
     * keep the video playing while the twin builds from cache in parallel.
     */
    skipNow() {
      finishFilm();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(raf);
      cancelAnimationFrame(spillFrame);
      clearTimeout(dwellTimer);
      ui.remove();
    },
  };
}
