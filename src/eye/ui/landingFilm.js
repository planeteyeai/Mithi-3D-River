/**
 * Landing film:
 *  1. Intro video always plays through to the end (unless the user hits Skip).
 *  2. 3D twin builds in the background during the reel so it is ready when the film finishes.
 *  3. When the film ends (or Skip): enter 3D if ready; otherwise River.Eye hold until markLoaded.
 */
import "./landing-film.css";

/** Build starts immediately under the film (tick 0). */
const NEAR_END_T = 0;
const RIVERS = ["Mutha", "Ganga", "Yamuna", "Brahmaputra", "Godavari", "Narmada", "Krishna", "Mithi"];

const MODULES = [
  "Climate", "AQI", "Land Cover", "Vegetation", "Bathymetry", "Streams BOD / COD", "Nitrogen", "Chlorophyll",
  "Rain Simulation", "Silt", "Bank Erosion", "Eutrophication", "Fish Locations", "Digital Twin", "Garbage Locations",
  "Pollution Hotspot", "Lithology", "Flood Simulation", "Salinity", "TSS", "Coliform", "Foaming",
];
/** Film length used to spread all 22 module cues evenly across the reel. */
const FILM_END_S = 26.03;
/** One cue per module so every topic reflects on the left ticker during the film. */
const CUES = MODULES.map((name, i) => [
  Number(((i / MODULES.length) * (FILM_END_S - 0.35)).toFixed(2)),
  name,
]);
const LOADING_SEQUENCE = [...MODULES];
const SLOT_MS = 1700;

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function dotsHtml(idx) {
  return MODULES.map((_, i) => `<i class="${i === idx ? "is-on" : i < idx ? "is-past" : ""}"></i>`).join("");
}

function moduleMetaHtml(idx) {
  const n = Math.max(0, idx) + 1;
  const total = MODULES.length;
  const pct = Math.round((n / total) * 100);
  return `<span class="module-ticker__meta">
    <b>${String(n).padStart(2, "0")}</b><span class="module-ticker__of">/ ${String(total).padStart(2, "0")}</span>
    <span class="module-ticker__track" aria-hidden="true"><i style="width:${pct}%"></i></span>
    <span class="module-ticker__dots">${dotsHtml(idx)}</span>
  </span>`;
}

function story(msg) {
  const m = String(msg || "");
  if (/bridge/i.test(m)) {
    return { title: "Bridges rising", line: "Piers and decks assembling over the river", kind: "bridges" };
  }
  if (/building|urban/i.test(m)) {
    return { title: "Buildings locking in", line: "Corridor footprints settling into place", kind: "buildings" };
  }
  if (/vegetation|tree|seed|rain|grow/i.test(m)) {
    return { title: "Vegetation waking", line: "Canopy bands seeding along the banks", kind: "grow" };
  }
  if (/terrain|elevation|dtm|topograph/i.test(m)) {
    return { title: "Terrain shaping", line: "FABDEM relief lifting under the corridor", kind: "terrain" };
  }
  if (/scene ready|finishing intro|ready/i.test(m)) {
    return { title: "Digital twin open", line: "River intelligence modules coming online", kind: "water" };
  }
  if (/constructing|digital twin|preparing the 3d|river/i.test(m)) {
    return { title: "River awakening", line: "Depth and chainage locking to the channel", kind: "water" };
  }
  if (/restoring|reading/i.test(m)) {
    return { title: "Corridor syncing", line: "Mapped river geometry coming into focus", kind: "scene" };
  }
  return { title: "Digital twin assembling", line: m || "Geographic scene coming into focus", kind: "scene" };
}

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
      whenFilmEnded: () => Promise.resolve(),
      skipNow() {},
      dispose() {},
    };
  }
  loadingEl.classList.add("film-video-mode");
  try {
    window.__MM_EARLY_FILM__?.markAdopted?.();
  } catch {
    /* ignore */
  }

  // ── DOM: reuse HTML chrome if present, else create ─────────────────────────
  let ui = loadingEl.querySelector(".landing-film-ui");
  if (!ui) {
    ui = document.createElement("div");
    ui.className = "landing-film-ui";
    loadingEl.appendChild(ui);
  }
  if (!ui.querySelector(".flood-spill-overlay")) {
    ui.insertAdjacentHTML("afterbegin", `<canvas class="flood-spill-overlay" aria-hidden="true"></canvas>`);
  }
  if (!ui.querySelector(".module-ticker")) {
    ui.insertAdjacentHTML(
      "beforeend",
      `<div class="module-ticker" aria-live="polite">
        <i class="module-ticker__scan" aria-hidden="true"></i>
        <span class="module-ticker__kicker">River.Eye · Intelligence modules</span>
        <div class="module-ticker__body"></div>
      </div>`,
    );
  } else if (!ui.querySelector(".module-ticker__body")) {
    ui.querySelector(".module-ticker")?.insertAdjacentHTML("beforeend", `<div class="module-ticker__body"></div>`);
  } else if (!ui.querySelector(".module-ticker__scan")) {
    ui.querySelector(".module-ticker")?.insertAdjacentHTML(
      "afterbegin",
      `<i class="module-ticker__scan" aria-hidden="true"></i>`,
    );
  }
  if (!ui.querySelector(".film-live-title")) {
    ui.insertAdjacentHTML(
      "beforeend",
      `<div class="film-live-title" hidden>
        <span class="film-live-kicker">Geospatial river intelligence</span>
        <strong>RIVER.<span class="film-eye">EYE</span></strong>
        <em>See the river. Understand the flow. Protect the future.</em>
      </div>`,
    );
  } else {
    const liveTitleEl = ui.querySelector(".film-live-title");
    const liveStrong = liveTitleEl?.querySelector("strong");
    const kicker = liveTitleEl?.querySelector(":scope > span, :scope > .film-live-kicker");
    if (kicker && !kicker.classList.contains("film-live-kicker")) {
      kicker.classList.add("film-live-kicker");
    }
    if (liveStrong) {
      liveStrong.innerHTML = `RIVER.<span class="film-eye">EYE</span>`;
    }
  }
  if (!ui.querySelector(".film-quick-controls")) {
    ui.insertAdjacentHTML(
      "beforeend",
      `<div class="film-quick-controls">
        <button type="button" data-act="replay" aria-label="Replay cinematic">↺ Replay</button>
        <button type="button" data-act="skip" aria-label="Skip intro">Skip ▸</button>
      </div>`,
    );
  }
  if (!ui.querySelector(".film-hold-overlay")) {
    ui.insertAdjacentHTML(
      "beforeend",
      `<div class="film-hold-overlay" role="status" aria-live="polite" hidden>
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
      </div>`,
    );
  } else if (!ui.querySelector(".film-river-track") && ui.querySelector(".film-river-marquee")) {
    ui.querySelector(".film-river-marquee").innerHTML = ["left", "right"]
      .map(
        (d) =>
          `<div class="film-river-track film-river-track--${d}">${[...RIVERS, ...RIVERS]
            .map((n) => `<span class="film-river-name">${esc(n)}<i aria-hidden="true">◆</i></span>`)
            .join("")}</div>`,
      )
      .join("");
  }
  ui.style.zIndex = "100001";
  ui.style.position = "absolute";
  ui.style.inset = "0";
  ui.style.pointerEvents = "none";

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
  const replayBtnEl = $('[data-act="replay"]');

  let ended = false;
  let loaded = false;
  let pct = 6;
  let lastMsg = "";
  let enterResolve = null;
  let raf = 0;
  let disposed = false;
  let holdClock0 = 0;
  let holdTicker = 0;
  let externalPct = 0;

  const entered = new Promise((r) => (enterResolve = r));
  let nearEndResolve = null;
  const nearEnd = new Promise((r) => (nearEndResolve = r));
  let filmEndedResolve = null;
  const filmEnded = new Promise((r) => (filmEndedResolve = r));
  const signalFilmEnded = () => {
    nearEndResolve?.();
    filmEndedResolve?.();
  };

  // ── Ticker (film phase): all 22 modules, timed to the reel ─────────────────
  function buildFilmTicker() {
    ticker.classList.remove("is-cycle");
    ticker.hidden = false;
    ticker.style.visibility = "visible";
    ticker.style.opacity = "1";
    activeStart = -1;
    tickerBody.innerHTML = `<div class="module-ticker__film"><i class="module-ticker__bar"></i>${CUES.map(([start, name], i) => {
      const idx = MODULES.indexOf(name);
      return `<div class="mt-film-slide${i === 0 ? " is-active" : ""}" data-start="${start}"><span class="module-ticker__cname">${esc(name)}</span>${moduleMetaHtml(idx)}</div>`;
    }).join("")}</div>`;
    activeStart = CUES[0][0];
  }

  /** Hold / loading phase: pure-CSS cycle through all 22 modules. */
  function startCycle() {
    ticker.classList.add("is-cycle");
    const n = Math.max(1, LOADING_SEQUENCE.length);
    ticker.style.setProperty("--dur", `${n * SLOT_MS}ms`);
    ticker.style.setProperty("--slot", `${SLOT_MS}ms`);
    ticker.hidden = false;
    tickerBody.innerHTML = `<div class="module-ticker__cycle"><i class="module-ticker__bar"></i>${LOADING_SEQUENCE.map((name, k) => {
      const idx = MODULES.indexOf(name);
      return `<div class="module-ticker__slide" style="--k:${k}"><span class="module-ticker__cname">${esc(name)}</span>${moduleMetaHtml(idx)}</div>`;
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

  // ── River.Eye branded hold (Skip / film-end before twin is ready) ──────────
  function paintHold() {
    const s = story(lastMsg);
    const p = Math.max(1, Math.min(100, Math.round(pct)));
    if (ringValue) ringValue.style.strokeDashoffset = String(251.2 * (1 - Math.max(0.04, p / 100)));
    if (ringText) ringText.textContent = `${p}%`;
    // Also hit early-hold ids directly (survives className / query misses).
    const earlyPct = document.getElementById("early-hold-pct");
    const earlyBar = document.getElementById("early-hold-bar");
    if (earlyPct) earlyPct.textContent = `${p}%`;
    if (earlyBar) earlyBar.style.width = `${p}%`;
    if (msgEl) msgEl.textContent = s.title;
    if (liveEl) liveEl.textContent = s.line;
    if (barFill) barFill.style.width = `${p}%`;
    if (hold) {
      // Keep base class; only toggle kind.
      hold.classList.add("film-hold-overlay");
      for (const c of [...hold.classList]) {
        if (c.startsWith("is-")) hold.classList.remove(c);
      }
      hold.classList.add(`is-${s.kind}`);
    }
  }

  function stopHoldTicker() {
    if (holdTicker) {
      clearInterval(holdTicker);
      holdTicker = 0;
    }
  }

  function startHoldTicker() {
    stopHoldTicker();
    holdClock0 = performance.now();
    // Independent of rAF — still runs between long tasks when the thread breathes.
    holdTicker = window.setInterval(() => {
      if (disposed || loaded || !ended) {
        stopHoldTicker();
        return;
      }
      const elapsed = (performance.now() - holdClock0) / 1000;
      // Climb fast toward 99%; markLoaded snaps to 100% and enters 3D.
      const soft = Math.min(99, 10 + elapsed * 18);
      pct = Math.max(pct, soft, externalPct);
      paintHold();
      // Safety only after Skip / film-end hold — film itself always runs full length.
      if (elapsed >= 20) {
        console.warn("[landing] hold timeout — forcing enter");
        loaded = true;
        pct = 100;
        paintHold();
        enterNow();
        stopHoldTicker();
      }
    }, 80);
  }

  function ensureRiverMarquee() {
    const marquee = hold?.querySelector?.(".film-river-marquee");
    if (!marquee) return;
    marquee.hidden = false;
    marquee.removeAttribute("hidden");
    marquee.style.display = "grid";
    marquee.style.visibility = "visible";
    marquee.style.opacity = "1";
    if (!marquee.querySelector(".film-river-track")) {
      marquee.innerHTML = ["left", "right"]
        .map(
          (d) =>
            `<div class="film-river-track film-river-track--${d}">${[...RIVERS, ...RIVERS]
              .map((n) => `<span class="film-river-name">${esc(n)}<i aria-hidden="true">◆</i></span>`)
              .join("")}</div>`,
        )
        .join("");
    }
  }

  function showHoldLoader() {
    loadingEl.classList.add("film-skipped");
    if (liveTitle) {
      liveTitle.hidden = false;
      liveTitle.removeAttribute("hidden");
    }
    if (hold) {
      hold.hidden = false;
      hold.removeAttribute("hidden");
    }
    ensureRiverMarquee();
    if (skipBtn) {
      skipBtn.hidden = true;
      skipBtn.setAttribute("hidden", "");
    }
    if (replayBtnEl) {
      replayBtnEl.hidden = false;
      replayBtnEl.removeAttribute("hidden");
    }
    const controls = $(".film-quick-controls");
    if (controls) {
      controls.hidden = false;
      controls.removeAttribute("hidden");
    }
    startCycle();
    startHoldTicker();
    paintHold();
  }

  function hideHoldLoader() {
    stopHoldTicker();
    if (hold) hold.hidden = true;
    if (liveTitle) liveTitle.hidden = true;
    if (skipBtn) {
      skipBtn.hidden = false;
      skipBtn.removeAttribute("hidden");
    }
  }

  function enterNow() {
    if (!ended || !loaded) return;
    stopHoldTicker();
    if (hold) hold.hidden = true;
    if (liveTitle) liveTitle.hidden = true;
    enterResolve?.();
  }

  function stopVideoHard() {
    try {
      video.pause();
      video.removeAttribute("autoplay");
      const dur = Number(video.duration);
      if (Number.isFinite(dur) && dur > 0) video.currentTime = Math.max(0, dur - 0.05);
    } catch {
      /* ignore seek errors on unloaded media */
    }
  }

  /** Cut film + mark ended so enterNow can fire. */
  function endFilmGate() {
    if (ended) return false;
    ended = true;
    signalFilmEnded();
    stopVideoHard();
    loadingEl.classList.add("film-skipped");
    // Hide film chrome immediately so it never sits over the 3D scene.
    if (ticker) ticker.hidden = true;
    const controlsEl = $(".film-quick-controls");
    if (controlsEl) controlsEl.hidden = true;
    if (skipBtn) skipBtn.hidden = true;
    if (replayBtnEl) replayBtnEl.hidden = true;
    return true;
  }

  /** Natural end of the video — land if ready, otherwise brief hold. */
  function onFilmEnded() {
    endFilmGate();
    if (loaded) {
      enterNow();
      return;
    }
    showHoldLoader();
  }

  /** Skip / error / autoplay-blocked — enter now if ready, else brief hold. */
  function finishFilmEarly() {
    endFilmGate();
    if (loaded) {
      enterNow();
      return;
    }
    showHoldLoader();
  }

  function restart() {
    ended = false;
    loadingEl.classList.remove("film-skipped");
    hideHoldLoader();
    buildFilmTicker();
    if (hold) hold.hidden = true;
    if (liveTitle) liveTitle.hidden = true;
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
      finishFilmEarly();
      return;
    }
    if (loaded) {
      enterNow();
      return;
    }
    showHoldLoader();
  }

  video.addEventListener("ended", onFilmEnded);
  video.addEventListener("error", finishFilmEarly);
  const bindSkip = (el) => {
    if (!el) return;
    el.addEventListener("pointerdown", onSkipClick);
    el.addEventListener("click", onSkipClick);
  };
  bindSkip(skipBtn);
  const replayBtn = replayBtnEl || $('[data-act="replay"]');
  replayBtn?.addEventListener("click", (e) => {
    e?.preventDefault?.();
    e?.stopPropagation?.();
    restart();
  });
  // Force Skip / Replay visible for the whole film.
  for (const btn of [skipBtn, replayBtn]) {
    if (!btn) continue;
    btn.hidden = false;
    btn.removeAttribute("hidden");
    btn.style.visibility = "visible";
    btn.style.opacity = "1";
    btn.style.pointerEvents = "auto";
    btn.style.display = "inline-flex";
  }
  const controls = $(".film-quick-controls");
  if (controls) {
    controls.style.visibility = "visible";
    controls.style.opacity = "1";
    controls.style.pointerEvents = "auto";
    controls.style.display = "flex";
    controls.style.zIndex = "100002";
  }
  const startGuard = setTimeout(() => {
    if (video.paused && video.currentTime === 0) finishFilmEarly();
  }, 5000);
  video.addEventListener("playing", () => clearTimeout(startGuard), { once: true });
  const onEarlySkip = () => finishFilmEarly();
  const onEarlyReplay = () => restart();
  document.addEventListener("landing-film-early-skip", onEarlySkip);
  document.addEventListener("landing-film-early-replay", onEarlyReplay);
  if (loadingEl.classList.contains("film-skipped") && video.paused) {
    finishFilmEarly();
  }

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

  buildFilmTicker();
  video.playbackRate = 1;
  raf = requestAnimationFrame(tick);
  video.play?.().catch(() => {});

  return {
    /** @param {number} p 0..100  @param {string} [msg] */
    setProgress(p, msg) {
      const next = Number(p);
      if (Number.isFinite(next)) {
        externalPct = next;
        pct = Math.max(pct, next);
      }
      if (msg) lastMsg = msg;
      // Always refresh the hold ring while Skip/end wait is showing.
      if ((ended && !loaded) || loadingEl.classList.contains("film-skipped")) paintHold();
    },
    /**
     * Twin ready under the film.
     * Do NOT cut the video — keep playing to the end; enter when the film ends (or Skip).
     */
    markLoaded() {
      loaded = true;
      pct = 100;
      externalPct = 100;
      // Film still playing → stay quiet (no hold). Film already ended / skipped → enter now.
      if (ended) {
        stopHoldTicker();
        paintHold();
        enterNow();
      } else {
        if (hold) hold.hidden = true;
        if (liveTitle) liveTitle.hidden = true;
      }
    },
    whenReadyToEnter() {
      return entered;
    },
    whenNearEnd() {
      nearEndResolve?.();
      return nearEnd;
    },
    whenFilmEnded() {
      return filmEnded;
    },
    skipNow() {
      finishFilmEarly();
    },
    dispose() {
      disposed = true;
      stopHoldTicker();
      cancelAnimationFrame(raf);
      cancelAnimationFrame(spillFrame);
      document.removeEventListener("landing-film-early-skip", onEarlySkip);
      document.removeEventListener("landing-film-early-replay", onEarlyReplay);
      ui.remove();
    },
  };
}
