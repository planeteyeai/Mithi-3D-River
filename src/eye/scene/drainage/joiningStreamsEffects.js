import * as THREE from "three";
import { state } from "../../state.js";
import { SURFACE_Y } from "../river.js";
import { resolveDrainageSourceName, hasDrainageSourceName } from "./joiningStreamsController.js";
import {
  streamBodCodOriginal,
  bodLevel,
  codLevel,
  fmtMgL,
} from "../../data/streamsBodCod.js";
import { isRiverConnectedDrainage } from "./flowDirectionResolver.js";

/**
 * Joining Streams presentation layer on top of existing nullah geometry:
 * - dark blue pipe edge highlight
 * - animated flow arrows along each curve (source → river)
 * - soft confluence mist at river outlets
 * - named glass labels (existing names only)
 * - selection highlight
 *
 * Does not invent drainage coordinates or attributes.
 */

/** Multiple colored arrows flowing source → confluence along the selected drain. */
const FLOW_SPEED = 0.16;
const ARROWS_PER_STREAM_MAX = 7;
/** Extra arrows past the mouth into the main river (stream → downstream). */
const DOWNSTREAM_ARROWS_MAX = 4;
/** Dim companion arrows on other drains in 2D map view. */
const COMPANION_ARROWS_2D_MAX = 3;
const ARROW_SAMPLE_COUNT = 32;
const LABEL_HZ = 10;

/** Fewer / smaller arrows on short drains so they don't blanket the pipe. */
function arrowCountForLength(lengthM, maxCount) {
  const L = Number(lengthM) || 0;
  if (L < 160) return Math.min(2, maxCount);
  if (L < 280) return Math.min(3, maxCount);
  if (L < 500) return Math.min(4, maxCount);
  if (L < 900) return Math.min(5, maxCount);
  if (L < 1600) return Math.min(6, maxCount);
  return maxCount;
}

function arrowScaleFactorForLength(lengthM) {
  const L = Number(lengthM) || 0;
  // Keep chevrons readable on short drains (never tiny pin-dots).
  return THREE.MathUtils.clamp(L / 420, 0.62, 1);
}
/** Discharge color: green (low) → yellow → red (high) — same as Q legend. */
const Q_COLOR_LOW = new THREE.Color("#22c55e");
const Q_COLOR_MID = new THREE.Color("#eab308");
const Q_COLOR_HIGH = new THREE.Color("#ef4444");

function isMap2D() {
  const m = state.cameraMode;
  return m === "aerial" || m === "top" || m === "2d";
}

/**
 * Single flow arrow (❯). Tip along local +Z.
 * Oriented with setFromUnitVectors(+Z → flowDir) so the tip always faces downstream.
 * Sized for readable top-down (2D) chevrons, not pin-dots.
 */
function makeChevronGeometry() {
  // Slightly taller tip so flow direction always reads on dark-blue pipes.
  const geo = new THREE.ConeGeometry(1.25, 3.2, 14);
  geo.rotateX(Math.PI / 2);
  geo.computeBoundingBox();
  return geo;
}

function dischargeColor(t01, out = new THREE.Color()) {
  const t = THREE.MathUtils.clamp(Number(t01) || 0, 0, 1);
  if (t < 0.5) return out.copy(Q_COLOR_LOW).lerp(Q_COLOR_MID, t * 2);
  return out.copy(Q_COLOR_MID).lerp(Q_COLOR_HIGH, (t - 0.5) * 2);
}

/** Build once at ingest — never sort/map inside the rAF loop. */
function normalizeDischargeRows(rows) {
  return (rows || [])
    .map((r) => ({
      ch: Number(r.ch_m ?? r.ch),
      q: r.q_now == null && r.q == null ? null : Number(r.q_now ?? r.q),
    }))
    .filter((r) => Number.isFinite(r.ch))
    .sort((a, b) => a.ch - b.ch);
}

/** Binary search on pre-sorted {ch,q} rows. O(log n) — safe for every frame. */
function sampleQAtCh(sorted, ch_m) {
  if (!sorted?.length) return null;
  if (ch_m <= sorted[0].ch) return Number.isFinite(sorted[0].q) ? sorted[0].q : null;
  const last = sorted[sorted.length - 1];
  if (ch_m >= last.ch) return Number.isFinite(last.q) ? last.q : null;
  let lo = 0;
  let hi = sorted.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].ch <= ch_m) lo = mid;
    else hi = mid;
  }
  const a = sorted[lo];
  const b = sorted[hi] || a;
  const span = (b.ch - a.ch) || 1;
  const u = (ch_m - a.ch) / span;
  const aq = Number.isFinite(a.q) ? a.q : null;
  const bq = Number.isFinite(b.q) ? b.q : null;
  if (aq != null && bq != null) return aq + (bq - aq) * u;
  return aq ?? bq;
}

export function createJoiningStreamsEffects(nallaFlowGroup, opts = {}) {
  const group = new THREE.Group();
  group.name = "joiningStreamsEffects";
  group.visible = false;

  const allRecords = nallaFlowGroup?.userData?.records || [];
  // Effects only for Mula–Mutha-connected drainages
  const records = allRecords.filter((r) => isRiverConnectedDrainage(r));
  /** Selected stream + dim 2D companions + short river continuation. */
  const arrowCapacity =
    ARROWS_PER_STREAM_MAX +
    DOWNSTREAM_ARROWS_MAX +
    COMPANION_ARROWS_2D_MAX * Math.min(12, Math.max(0, records.length));
  const uiRoot = opts.uiRoot || document.getElementById("ui-root");
  const getCamera = opts.getCamera;
  const _toOutlet = new THREE.Vector3();
  const _p = new THREE.Vector3();
  const _t = new THREE.Vector3();
  const _downDir = new THREE.Vector3();

  const arrowGeo = makeChevronGeometry();
  const arrowMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 1,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const arrowMesh = new THREE.InstancedMesh(arrowGeo, arrowMat, arrowCapacity);
  arrowMesh.name = "joiningStreamArrows";
  arrowMesh.frustumCulled = false;
  arrowMesh.renderOrder = 36;
  arrowMesh.count = 0;
  arrowMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  group.add(arrowMesh);

  const mist = buildConfluenceMist(records);
  if (mist.root) group.add(mist.root);

  // The nalla flow mesh is the single rendered Joining Streams pipe.
  // Keep the legacy edge helper detached to avoid a duplicate full-length tube.
  const pipeEdges = { setSelected() {}, setHovered() {}, dispose() {} };

  const labels = buildNameLabels(records, uiRoot);

  /** @type {null | object} */
  let selected = null;
  /** @type {null | object} */
  let hovered = null;
  let effectsActive = false;
  let labelAcc = 0;
  /** @type {Map<number, { sorted: {ch:number,q:number|null}[], qMax: number }>} */
  const dischargeByStream = new Map();
  const dummy = new THREE.Object3D();
  const _up = new THREE.Vector3(0, 1, 0);
  const _fwd = new THREE.Vector3(0, 0, 1); // matches chevron tip after rotateX(+π/2)
  const _arrowColor = new THREE.Color();
  const arrowSlots = buildArrowSlots(records);
  let instanceColorReady = false;

  function recordsMatch(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.id != null && b.id != null && String(a.id) === String(b.id)) return true;
    if (a.meta && b.meta && a.meta === b.meta) return true;
    if (a.meta?.osmId && b.meta?.osmId && String(a.meta.osmId) === String(b.meta.osmId)) return true;
    if (a.drainageId && b.drainageId && a.drainageId === b.drainageId) return true;
    if (a.navIndex != null && b.navIndex != null && a.navIndex === b.navIndex) return true;
    return false;
  }

  function ingestDischargePack(streamNum, pack) {
    const n = Number(streamNum);
    if (!(n >= 1)) return;
    // Always normalize to {ch,q} — never trust caller field names in the rAF path.
    const sorted = normalizeDischargeRows(
      pack?.sortedRows || pack?.rows || (Array.isArray(pack) ? pack : []),
    );
    let qMax = Number(pack?.qMax);
    if (!Number.isFinite(qMax) || qMax <= 0) {
      qMax = 0;
      for (const r of sorted) {
        if (Number.isFinite(r.q) && r.q > qMax) qMax = r.q;
      }
    }
    dischargeByStream.set(n, { sorted, qMax: Math.max(qMax, 1e-6) });
  }

  function setActive(on) {
    const next = !!on;
    if (effectsActive === next && group.visible === next) return;
    effectsActive = next;
    group.visible = next;
    labels.setVisible(next);
    if (!next) {
      selected = null;
      hovered = null;
      arrowMesh.count = 0;
      mist.setFoamVisible?.(false);
      mist.setSelected(null);
      pipeEdges.setSelected(null);
      labels.setConfluenceFoamPinned?.(false);
      labels.setSelected(null);
      pipeEdges.setHovered?.(null);
    } else {
      const cached = window.RiverEyeJoiningStreams?.getAllDischargeProfiles?.();
      if (cached) {
        const entries = cached instanceof Map ? cached.entries() : Object.entries(cached);
        for (const [k, pack] of entries) ingestDischargePack(k, pack);
      }
    }
  }

  function setSelected(rec) {
    selected = rec || null;
    mist.setSelected(selected);
    pipeEdges.setSelected(selected);
    labels.setSelected(selected);
    labels.setHovered?.(hovered);
    const meshes = nallaFlowGroup?.children || [];
    for (const m of meshes) {
      const r = m.userData?.record;
      if (!r || !m.isMesh) continue;
      const isSel = recordsMatch(selected, r);
      const isHov = recordsMatch(hovered, r);
      m.scale.setScalar(isHov && !isSel ? 1.08 : 1);
      m.renderOrder = 12;
    }
  }

  function setHovered(rec, sample = null) {
    const prev = hovered;
    hovered = rec || null;
    // Always refresh label BOD/COD so tip + floating chip stay identical.
    labels.setHovered?.(hovered, sample || null);
    const sameRec = recordsMatch(prev, hovered);
    if (sameRec) return;
    pipeEdges.setHovered?.(hovered);
    pipeEdges.setSelected(selected);
    const meshes = nallaFlowGroup?.children || [];
    for (const m of meshes) {
      const r = m.userData?.record;
      if (!r || !m.isMesh) continue;
      const isSel = recordsMatch(selected, r);
      const isHov = recordsMatch(hovered, r);
      m.scale.setScalar(isHov && !isSel ? 1.08 : 1);
      m.renderOrder = 12;
    }
  }

  function sampleArrow(slot, u, outP, outT) {
    const samples = slot.samples;
    if (!samples?.length) {
      outP.copy(slot.curve.getPointAt(u));
      outT.copy(slot.curve.getTangentAt(u)).normalize();
      return;
    }
    const n = samples.length - 1;
    const f = THREE.MathUtils.clamp(u, 0, 1) * n;
    const i = Math.min(n - 1, Math.floor(f));
    const t = f - i;
    const a = samples[i];
    const b = samples[i + 1];
    outP.lerpVectors(a.p, b.p, t);
    outT.lerpVectors(a.t, b.t, t);
    if (outT.lengthSq() > 1e-8) outT.normalize();
    else outT.set(1, 0, 0);
  }

  function writeArrow(pos, dir, scale, color, liftY) {
    if (writtenSlots >= arrowCapacity) return false;
    _t.copy(dir);
    _t.y = 0;
    if (_t.lengthSq() < 1e-8) _t.set(1, 0, 0);
    else _t.normalize();
    dummy.position.copy(pos);
    dummy.position.y += liftY;
    dummy.up.copy(_up);
    dummy.quaternion.setFromUnitVectors(_fwd, _t);
    // Uniform-ish chevron so tip never collapses in 2D ortho.
    const s = Math.max(2.4, scale);
    dummy.scale.set(s, s * 0.85, s * 1.45);
    dummy.updateMatrix();
    arrowMesh.setMatrixAt(writtenSlots, dummy.matrix);
    arrowMesh.setColorAt(writtenSlots, color);
    writtenSlots += 1;
    return true;
  }

  let writtenSlots = 0;

  function update(dt, camera) {
    if (!state.joiningStreamsMode) {
      if (effectsActive) setActive(false);
      return;
    }
    if (!effectsActive) setActive(true);

    const cam = camera || getCamera?.();
    const t = state.elapsed ?? 0;
    const map2d = isMap2D();
    writtenSlots = 0;

    // Primary: selected (or first) drain — big chevrons along source → confluence.
    const slot = selected
      ? arrowSlots.find((s) => recordsMatch(selected, s.rec))
      : arrowSlots[0];
    if (slot && slot.length >= 6) {
      const L = slot.length;
      const isSel = !!selected && recordsMatch(selected, slot.rec);
      const isHov = recordsMatch(hovered, slot.rec);
      const pipeR = Math.max(1.6, slot.rec.channelRadius || 3.2);
      const lenScale = arrowScaleFactorForLength(L);
      // Sit clearly on top of the dark-blue pipe in both 2D and 3D.
      const lift = map2d ? Math.max(2.2, pipeR * 0.38) : Math.max(2.4, pipeR * 0.62);
      const baseScale = (map2d
        ? THREE.MathUtils.clamp(pipeR * 1.35, 4.4, 9.2)
        : THREE.MathUtils.clamp(pipeR * 0.85, 3.0, 5.6)) * lenScale;
      const outlet =
        slot.rec.outletPoint ||
        slot.rec.connection?.riverPoint ||
        slot.rec.connection?.bankPoint ||
        slot.samples?.[slot.samples.length - 1]?.p ||
        null;
      const streamNo = upstreamNumberFromRec(slot.rec);
      const pack = dischargeByStream.get(streamNo);
      const phase = (t * FLOW_SPEED) % 1;
      const nArrows = arrowCountForLength(L, ARROWS_PER_STREAM_MAX);
      for (let k = 0; k < nArrows; k += 1) {
        const u = THREE.MathUtils.clamp((phase + k / nArrows) % 1, 0.06, 0.94);
        sampleArrow(slot, u, _p, _t);
        if (outlet) {
          _toOutlet.set(outlet.x - _p.x, 0, outlet.z - _p.z);
          if (_toOutlet.lengthSq() > 1e-6 && _t.dot(_toOutlet) < 0) _t.negate();
        }
        const ch = u * L;
        const q = pack ? sampleQAtCh(pack.sorted, ch) : null;
        const tQ = Number.isFinite(q) && pack?.qMax ? q / pack.qMax : u;
        // Match discharge Q color exactly (green → yellow → red).
        dischargeColor(tQ, _arrowColor);
        const s = baseScale * (isSel ? 1.18 : isHov ? 1.08 : 1);
        if (!writeArrow(_p, _t, s, _arrowColor, lift)) break;
      }

      // Stream → downstream river: continue a short train past the mouth.
      const bank = slot.rec.connection?.bankPoint;
      const river = slot.rec.connection?.riverPoint || outlet;
      const nDown = arrowCountForLength(Math.max(L * 0.35, 120), DOWNSTREAM_ARROWS_MAX);
      if (river && nDown > 0) {
        if (bank && Math.hypot(river.x - bank.x, river.z - bank.z) > 1.5) {
          _downDir.set(river.x - bank.x, 0, river.z - bank.z).normalize();
        } else {
          sampleArrow(slot, 0.98, _p, _downDir);
          _downDir.y = 0;
          if (_downDir.lengthSq() < 1e-8) _downDir.set(1, 0, 0);
          else _downDir.normalize();
        }
        const step = map2d ? 12 : 9;
        const downScale = baseScale * (map2d ? 0.95 : 0.88);
        const downPhase = (t * FLOW_SPEED * 0.85) % 1;
        for (let k = 0; k < nDown; k += 1) {
          const u = (downPhase + k / nDown) % 1;
          const dist = 6 + u * step * nDown;
          _p.set(
            river.x + _downDir.x * dist,
            (river.y ?? SURFACE_Y) + (map2d ? 1.2 : 0.8),
            river.z + _downDir.z * dist,
          );
          const fade = 1 - k / (nDown + 0.5);
          dischargeColor(0.55 + fade * 0.35, _arrowColor);
          if (!writeArrow(_p, _downDir, downScale * (0.85 + fade * 0.2), _arrowColor, 0)) break;
        }
      }
    }

    // 2D: faint companion arrows on other joining streams (sparse on short drains).
    if (map2d && arrowSlots.length > 1) {
      const phase = (t * FLOW_SPEED * 0.7) % 1;
      for (const other of arrowSlots) {
        if (slot && recordsMatch(other.rec, slot.rec)) continue;
        if (other.length < 6) continue;
        const nComp = arrowCountForLength(other.length, COMPANION_ARROWS_2D_MAX);
        if (nComp < 1) continue;
        const pipeR = Math.max(1.4, other.rec.channelRadius || 2.8);
        const lift = Math.max(1.9, pipeR * 0.32);
        const s = THREE.MathUtils.clamp(pipeR * 0.9, 3.0, 5.4) * arrowScaleFactorForLength(other.length);
        const outlet =
          other.rec.outletPoint ||
          other.rec.connection?.riverPoint ||
          other.samples?.[other.samples.length - 1]?.p ||
          null;
        for (let k = 0; k < nComp; k += 1) {
          const u = THREE.MathUtils.clamp((phase + k / nComp) % 1, 0.08, 0.92);
          sampleArrow(other, u, _p, _t);
          if (outlet) {
            _toOutlet.set(outlet.x - _p.x, 0, outlet.z - _p.z);
            if (_toOutlet.lengthSq() > 1e-6 && _t.dot(_toOutlet) < 0) _t.negate();
          }
          // Companion drains: low-mid discharge band (same palette).
          dischargeColor(0.25 + (k / Math.max(1, nComp - 1)) * 0.45, _arrowColor);
          if (!writeArrow(_p, _t, s * 0.88, _arrowColor, lift)) break;
        }
      }
    }

    if (!instanceColorReady && arrowMesh.instanceColor) {
      arrowMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
      instanceColorReady = true;
    }
    arrowMesh.count = writtenSlots;
    arrowMesh.instanceMatrix.needsUpdate = true;
    if (arrowMesh.instanceColor) arrowMesh.instanceColor.needsUpdate = true;
    arrowMat.opacity = 1;

    mist.update(dt, t, selected, cam);

    labelAcc += dt;
    if (cam && labelAcc >= 1 / LABEL_HZ) {
      labelAcc = 0;
      labels.update(cam, selected);
    }
  }

  group.userData = {
    setActive,
    setSelected,
    setHovered,
    update,
    setDischargeProfile: (streamNum, pack) => ingestDischargePack(streamNum, pack),
    setDischargeProfiles: (map) => {
      if (!map) return;
      const entries = map instanceof Map ? map.entries() : Object.entries(map);
      for (const [k, pack] of entries) ingestDischargePack(k, pack);
    },
    setConfluenceFoamPinned: (on) => {
      const pinned = !!labels.setConfluenceFoamPinned?.(on);
      mist.setFoamVisible?.(pinned);
      return pinned;
    },
    toggleConfluenceFoamPinned: () => {
      const pinned = !!labels.toggleConfluenceFoamPinned?.();
      mist.setFoamVisible?.(pinned);
      return pinned;
    },
    isConfluenceFoamPinned: () => !!labels.isConfluenceFoamPinned?.(),
    getSelected: () => selected,
    dispose() {
      labels.dispose();
      arrowGeo.dispose();
      arrowMat.dispose();
      mist.dispose?.();
      pipeEdges.dispose?.();
    },
  };

  return group;
}

function upstreamNumberFromRec(rec) {
  const text = [rec?.meta?.name, rec?.meta?.nameEn, rec?.name, rec?.displayName, rec?.meta?.description]
    .filter(Boolean)
    .join(" ");
  const m = /upstream\s*0*(\d+)/i.exec(text) || /stream[_\s-]*0*(\d+)/i.exec(text);
  if (m) return Number(m[1]);
  const n = Number(rec?.navigationNumber ?? rec?.navIndex);
  return Number.isFinite(n) && n >= 1 ? n : 0;
}

function buildArrowSlots(records) {
  const out = [];
  for (const rec of records) {
    if (!isRiverConnectedDrainage(rec)) continue;
    // Full stream path — arrows follow complete chainage source → confluence.
    const curve = rec.curve || rec.displayCurve;
    const length = Number(rec.fullCurveLength || rec.curveLength || rec.displayCurveLength || 0);
    if (!curve || !(length > 0)) continue;
    const chOffset = 0;
    const samples = [];
    const n = ARROW_SAMPLE_COUNT;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      try {
        samples.push({
          p: curve.getPointAt(u),
          t: curve.getTangentAt(u).normalize(),
        });
      } catch {
        break;
      }
    }
    if (samples.length < 2) continue;
    out.push({
      rec,
      curve,
      length,
      chOffset: Number.isFinite(chOffset) ? chOffset : 0,
      fullLength: Number(rec.fullCurveLength || rec.curveLength || length),
      samples,
    });
  }
  return out;
}

function buildPipeEdges(records) {
  const root = new THREE.Group();
  root.name = "joiningPipeEdges";
  const defaultMat = new THREE.MeshBasicMaterial({
    color: 0x12304a,
    transparent: true,
    // Keep non-selected Upstream pipes readable in overview (all 5 visible)
    opacity: 0.52,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0x1e4d72,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const selMat = new THREE.MeshBasicMaterial({
    color: 0x0a1628,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const selGlow = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.2,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const entries = [];
  for (const rec of records) {
    if (!rec.curve) continue;
    const r = rec.channelRadius || Math.min(2.6, Math.max(1.2, (rec.curveLength || 100) * 0.002 + 1.5));
    // Single shell (was outer+rim ×2 tubes) — same navy edge look, half the GPU memory
    const tubular = Math.max(64, Math.min(160, Math.floor((rec.curveLength || 40) / 4)));
    let outer;
    try {
      outer = new THREE.Mesh(new THREE.TubeGeometry(rec.curve, tubular, r * 1.14, 12, false), defaultMat);
    } catch {
      continue;
    }
    outer.name = `pipeOuter_${rec.id}`;
    outer.renderOrder = 10;
    outer.frustumCulled = true;
    outer.userData.recId = rec.id;
    // Soft glow via second draw would cost another TubeGeometry — use material only
    root.add(outer);
    entries.push({ rec, outer, rim: null });
  }

  function matchRec(sel, rec) {
    if (!sel || !rec) return false;
    if (sel === rec) return true;
    if (sel.id != null && rec.id != null && String(sel.id) === String(rec.id)) return true;
    if (sel.drainageId && rec.drainageId && sel.drainageId === rec.drainageId) return true;
    if (sel.navIndex != null && rec.navIndex != null && sel.navIndex === rec.navIndex) return true;
    if (sel.meta?.osmId && rec.meta?.osmId && String(sel.meta.osmId) === String(rec.meta.osmId)) return true;
    return false;
  }

  let selectedRec = null;
  let hoveredRec = null;

  function setSelected(rec) {
    if (recordsMatchSafe(selectedRec, rec) && !hoveredRec) {
      selectedRec = rec || null;
      return;
    }
    selectedRec = rec || null;
    applyPipeState(selectedRec, hoveredRec);
  }

  function setHovered(rec) {
    if (recordsMatchSafe(hoveredRec, rec)) {
      hoveredRec = rec || null;
      return;
    }
    hoveredRec = rec || null;
    applyPipeState(selectedRec, hoveredRec);
  }

  function recordsMatchSafe(a, b) {
    if (!a && !b) return true;
    return matchRec(a, b);
  }

  function applyPipeState(sel, hov) {
    selectedRec = sel;
    hoveredRec = hov;
    for (const e of entries) {
      const on = matchRec(sel, e.rec);
      const hovOn = matchRec(hov, e.rec) && !on;
      e.outer.material = on ? selMat : hovOn ? glowMat : defaultMat;
      e.outer.visible = true;
      e.outer.scale.setScalar(on ? 1.05 : hovOn ? 1.02 : 1);
    }
  }

  return {
    root,
    setSelected,
    setHovered,
    update() {
      /* selection-driven only — no per-frame work */
    },
    dispose() {
      for (const e of entries) {
        e.outer.geometry.dispose();
      }
      defaultMat.dispose();
      glowMat.dispose();
      selMat.dispose();
      selGlow.dispose();
    },
  };
}

function buildConfluenceMist(records) {
  const root = new THREE.Group();
  root.name = "joiningConfluenceMist";
  root.visible = false;

  function matchRec(sel, rec) {
    if (!sel || !rec) return false;
    if (sel === rec) return true;
    if (sel.id != null && rec.id != null && String(sel.id) === String(rec.id)) return true;
    if (sel.navIndex != null && rec.navIndex != null && sel.navIndex === rec.navIndex) return true;
    if (sel.meta?.osmId && rec.meta?.osmId && String(sel.meta.osmId) === String(rec.meta.osmId)) return true;
    return false;
  }

  /** Mouth = stream tip touching water; foam spills a short way into the river. */
  const outlets = [];
  for (const rec of records) {
    if (!rec.connection) continue;
    const ordered = rec.orderedPts?.length ? rec.orderedPts : rec.pts;
    if (!ordered?.length) continue;
    const end = ordered[ordered.length - 1];
    const bank = rec.connection.bankPoint;
    const river = rec.connection.riverPoint;
    const curveEnd = rec.outletPoint || rec.curve?.getPointAt?.(1);
    // Prefer the pipe tip / bank so foam kisses the joining-stream end.
    const mouthX = bank?.x ?? curveEnd?.x ?? end.x;
    const mouthZ = bank?.z ?? curveEnd?.z ?? end.z;
    if (!Number.isFinite(mouthX) || !Number.isFinite(mouthZ)) continue;

    let tx = 0;
    let tz = 0;
    if (river && Number.isFinite(river.x) && Number.isFinite(river.z)) {
      tx = river.x - mouthX;
      tz = river.z - mouthZ;
    }
    if (tx * tx + tz * tz < 1e-4) {
      const tangent = rec.curve?.getTangentAt?.(0.99) || new THREE.Vector3(1, 0, 0);
      tx = tangent.x;
      tz = tangent.z;
    }
    const tLen = Math.hypot(tx, tz) || 1;
    tx /= tLen;
    tz /= tLen;

    // Seat the plume a metre past the tip so it sits in water, still touching the pipe.
    const x = mouthX + tx * 1.2;
    const z = mouthZ + tz * 1.2;
    outlets.push({
      rec,
      x,
      y: SURFACE_Y + 0.22,
      z,
      tx,
      tz,
      mouthX,
      mouthZ,
    });
  }

  if (!outlets.length) {
    return { root: null, setSelected() {}, setFoamVisible() {}, update() {}, dispose() {} };
  }

  const spriteTex = makeMistSpriteTexture();
  const sharedRingMat = new THREE.MeshBasicMaterial({
    color: 0xf8fbff,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const sharedSpriteMat = new THREE.SpriteMaterial({
    map: spriteTex,
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  // Broad foam pad on the water at the mouth.
  const ringGeo = new THREE.RingGeometry(0.4, 5.2, 40);
  const padGeo = new THREE.CircleGeometry(3.6, 28);

  const COUNT = 56;
  const plumeSites = outlets.map((outlet) => {
    const site = new THREE.Group();
    site.name = `confluenceFoam_${outlet.rec.id}`;
    site.position.set(outlet.x, outlet.y, outlet.z);
    site.visible = false;

    const pad = new THREE.Mesh(
      padGeo,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
        depthTest: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.02;
    pad.renderOrder = 24;
    site.add(pad);

    const ring = new THREE.Mesh(ringGeo, sharedRingMat);
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 25;
    site.add(ring);

    const particles = [];
    for (let i = 0; i < COUNT; i++) {
      const spr = new THREE.Sprite(sharedSpriteMat);
      const side = (Math.random() * 2 - 1) * (0.4 + Math.random() * 3.8);
      const s = 2.1 + Math.random() * 2.4;
      spr.scale.set(s, s, 1);
      spr.renderOrder = 26;
      site.add(spr);
      particles.push({
        spr,
        phase: Math.random(),
        side,
        rise: 0.15 + Math.random() * 0.85,
        travel: 0.6 + Math.random() * 7.5,
        baseScale: s,
        activeScale: s * (1.15 + Math.random() * 0.55),
        latched: Math.random() < 0.35,
      });
    }
    root.add(site);
    return { outlet, site, ring, pad, particles };
  });

  let selectedRec = null;
  let foamVisible = false;

  function syncVisibility() {
    root.visible = foamVisible;
    for (const plume of plumeSites) {
      const on = foamVisible && selectedRec && matchRec(selectedRec, plume.outlet.rec);
      plume.site.visible = !!on;
    }
  }

  function setSelected(rec) {
    selectedRec = rec || null;
    syncVisibility();
  }

  function setFoamVisible(on) {
    foamVisible = !!on;
    syncVisibility();
  }

  function update(_dt, t, sel) {
    selectedRec = sel ?? selectedRec;
    syncVisibility();
    if (!foamVisible) return;

    for (const plume of plumeSites) {
      const { outlet, site, ring, pad, particles } = plume;
      if (!site.visible) continue;
      const tx = outlet.tx;
      const tz = outlet.tz;
      const sx = -tz;
      const sz = tx;
      // Keep the pad glued to the stream tip (slight back-bias toward mouth).
      site.position.set(outlet.x, outlet.y, outlet.z);
      ring.scale.setScalar(0.92 + ((t * 0.28) % 1) * 0.55);
      if (pad) pad.scale.setScalar(0.95 + Math.sin(t * 1.1) * 0.06);
      for (const p of particles) {
        const u = (t * 0.16 + p.phase) % 1;
        // Latched puffs hug the pipe tip; others drift into the river.
        const drift = p.latched ? u * Math.min(p.travel, 2.2) : 0.4 + u * p.travel;
        const side = p.side * (p.latched ? 0.55 : 1);
        p.spr.position.set(
          tx * drift + sx * side,
          0.08 + u * p.rise,
          tz * drift + sz * side,
        );
        const fade = u < 0.12 ? u / 0.12 : u > 0.72 ? (1 - u) / 0.28 : 1;
        const sc = p.activeScale * (0.88 + u * 0.22) * (0.8 + fade * 0.2);
        p.spr.scale.set(sc, sc, 1);
      }
    }
  }

  return {
    root,
    setSelected,
    setFoamVisible,
    update,
    dispose() {
      spriteTex.dispose();
      sharedRingMat.dispose();
      sharedSpriteMat.dispose();
      ringGeo.dispose();
      padGeo.dispose();
      for (const plume of plumeSites) {
        plume.pad?.material?.dispose?.();
      }
    },
  };
}

function makeMistSpriteTexture() {
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, "rgba(255, 255, 255, 0.98)");
  g.addColorStop(0.35, "rgba(255, 255, 255, 0.62)");
  g.addColorStop(0.7, "rgba(255, 255, 255, 0.2)");
  g.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

/** "BOD 9.0 · COD 24.7 mg/L" chip (uses point sample when present). */
function bodCodChipHtml(q) {
  if (!q) return "";
  const bod = Number.isFinite(q.bod) ? q.bod : q.bodMean;
  const cod = Number.isFinite(q.cod) ? q.cod : q.codMean;
  if (!Number.isFinite(bod) && !Number.isFinite(cod)) return "";
  return `<span class="joining-stream-label__wq">
    <span class="jsl-wq" data-level="${bodLevel(bod)}">BOD <b>${fmtMgL(bod)}</b></span>
    <span class="jsl-wq" data-level="${codLevel(cod)}">COD <b>${fmtMgL(cod)}</b></span>
    <span class="jsl-wq-unit">mg/L</span>
  </span>`;
}

function wqForRecAtAnchor(rec, lon, lat) {
  return streamBodCodOriginal(rec, lon, lat);
}

function buildNameLabels(records, uiRoot) {
  const wrap = document.createElement("div");
  wrap.className = "joining-stream-labels";
  wrap.setAttribute("aria-hidden", "true");
  if (uiRoot) uiRoot.appendChild(wrap);

  function labelText(rec) {
    // Named drainages only — never invent "Unnamed …" or show D-IDs
    return resolveDrainageSourceName(rec) || String(rec.displayName || "").trim();
  }

  function anchorPoint(rec) {
    // Prefer ~60% along actual curve (upper/mid drainage)
    try {
      if (rec.curve?.getPointAt) {
        const p = rec.curve.getPointAt(0.6);
        return new THREE.Vector3(p.x, p.y + 4.5, p.z);
      }
    } catch {
      /* fall through */
    }
    const ordered = rec.orderedPts?.length ? rec.orderedPts : rec.pts;
    const mid = ordered?.[Math.floor((ordered?.length || 1) * 0.6)] || ordered?.[0];
    return new THREE.Vector3(mid?.x || 0, (mid?.y || SURFACE_Y) + 4.5, mid?.z || 0);
  }

  function confluenceAnchor(rec) {
    const bank = rec.connection?.bankPoint;
    const river = rec.connection?.riverPoint;
    const out = rec.outletPoint;
    const x = river?.x ?? bank?.x ?? out?.x;
    const z = river?.z ?? bank?.z ?? out?.z;
    const y = SURFACE_Y + 2.2;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
    return new THREE.Vector3(x, y, z);
  }

  // World-anchored labels ONLY for drainages with a real source name
  const items = records
    .filter((rec) => hasDrainageSourceName(rec))
    .map((rec) => {
      const text = labelText(rec);
      if (!text) return null;
      const el = document.createElement("div");
      el.className = "joining-stream-label";
      el.dataset.recId = String(rec.id ?? "");
      const wq = bodCodChipHtml(streamBodCodOriginal(rec) || streamBodCodOriginal(text));
      el.innerHTML = `
      <span class="joining-stream-label__text">${escapeHtml(text)}</span>
      ${wq}
      <span class="joining-stream-label__leader" aria-hidden="true"></span>
    `;
      wrap.appendChild(el);
      return {
        rec,
        el,
        world: anchorPoint(rec),
        ndc: new THREE.Vector3(),
        kind: "name",
      };
    })
    .filter(Boolean);

  const confluenceEl = document.createElement("div");
  confluenceEl.id = "label-confluence";
  confluenceEl.className = "joining-stream-label joining-stream-label--confluence";
  confluenceEl.hidden = true;
  confluenceEl.style.visibility = "hidden";
  confluenceEl.style.display = "none";
  confluenceEl.innerHTML = `
    <span class="joining-stream-label__text">CONFLUENCE</span>
    <span class="joining-stream-label__wq-slot"></span>
    <span class="joining-stream-label__leader" aria-hidden="true"></span>
  `;
  wrap.appendChild(confluenceEl);
  const confluenceWq = confluenceEl.querySelector(".joining-stream-label__wq-slot");
  const confluenceItem = {
    el: confluenceEl,
    world: new THREE.Vector3(),
    ndc: new THREE.Vector3(),
    kind: "confluence",
    rec: null,
  };

  function matchRec(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    if (a.id != null && b.id != null && String(a.id) === String(b.id)) return true;
    if (a.navIndex != null && b.navIndex != null && a.navIndex === b.navIndex) return true;
    return false;
  }

  function hideConfluenceLabel() {
    confluenceItem.rec = null;
    confluenceEl.hidden = true;
    confluenceEl.style.visibility = "hidden";
    confluenceEl.style.display = "none";
    refreshConfluenceWq(null);
  }

  function showConfluenceLabel() {
    confluenceEl.hidden = false;
    confluenceEl.style.display = "";
    // visibility set by projectItem once projected
  }

  function setVisible(on) {
    wrap.style.display = on ? "block" : "none";
    if (!on) {
      confluenceFoamPinned = false;
      hideConfluenceLabel();
    }
  }

  function refreshConfluenceWq(focus) {
    if (!confluenceWq) return;
    if (!focus) {
      confluenceWq.innerHTML = "";
      return;
    }
    const streamNo = Number(/upstream\s*0*(\d+)/i.exec(String(focus.meta?.name || focus.name || focus.displayName || ""))?.[1]);
    const riverLive = window.RiverEyeJoiningStreams?.getRiverWq?.(streamNo);
    const directBod = Number(focus.liveWaterQuality?.river_bod ?? focus.liveWaterQuality?.river_bod_mean);
    const directCod = Number(focus.liveWaterQuality?.river_cod ?? focus.liveWaterQuality?.river_cod_mean);
    const positive = (v) => Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null;
    const live = {
      bod: positive(directBod) ?? positive(riverLive?.bod),
      cod: positive(directCod) ?? positive(riverLive?.cod),
    };
    const hasLive = Number.isFinite(live.bod) || Number.isFinite(live.cod);
    const q = hasLive ? live : wqForRecAtAnchor(focus, focus.outletLon, focus.outletLat);
    const html = bodCodChipHtml(q);
    if (confluenceWq.innerHTML !== html) confluenceWq.innerHTML = html;
  }

  let hoveredRec = null;
  /** Confluence BOD/COD chip — off until Foam is clicked. */
  let confluenceFoamPinned = false;
  /** @type {{ lon?:number, lat?:number, bod?:number, cod?:number, bodMean?:number, codMean?:number }|null} */
  let hoverSample = null;

  function applyWqChip(el, q) {
    if (!el || !q) return;
    let wqEl = el.querySelector(".joining-stream-label__wq");
    const html = bodCodChipHtml(q);
    if (!html) return;
    if (!wqEl) {
      const chip = document.createElement("div");
      chip.innerHTML = html;
      const node = chip.firstElementChild;
      if (node) {
        const leader = el.querySelector(".joining-stream-label__leader");
        el.insertBefore(node, leader);
      }
    } else {
      wqEl.outerHTML = html;
    }
  }

  function refreshLabelVisibility(sel, hov) {
    for (const it of items) {
      const on = matchRec(sel, it.rec);
      const hovOn = matchRec(hov, it.rec);
      it.el.classList.toggle("is-selected", on);
      it.el.classList.toggle("is-hovered", hovOn && !on);
      it.el.classList.toggle("is-dim", !!(sel || hov) && !on && !hovOn);
    // The moving probe is the single in-stream label while Joining Streams is active.
      it.el.style.display = state.joiningStreamsMode ? "none" : !sel && !hov ? "" : on || hovOn ? "" : "none";
      if (on || hovOn) {
        it.world.copy(anchorPoint(it.rec));
        const text = it.el.querySelector(".joining-stream-label__text");
        if (text) text.textContent = labelText(it.rec);
        // Hover uses the exact cursor pixel; otherwise shared mid-stream original.
        const q = hovOn && hoverSample
          ? hoverSample
          : streamBodCodOriginal(it.rec) || streamBodCodOriginal(labelText(it.rec));
        applyWqChip(it.el, q);
      }
    }

    const focus = hov || sel;
    const cAnchor = confluenceFoamPinned && focus ? confluenceAnchor(focus) : null;
    refreshConfluenceWq(confluenceFoamPinned ? focus : null);
    if (cAnchor) {
      confluenceItem.rec = focus;
      confluenceItem.world.copy(cAnchor);
      showConfluenceLabel();
      confluenceEl.classList.toggle("is-selected", !!sel && matchRec(sel, focus));
      confluenceEl.classList.toggle("is-hovered", !!hov && matchRec(hov, focus));
    } else {
      hideConfluenceLabel();
    }
  }

  function setConfluenceFoamPinned(on) {
    confluenceFoamPinned = !!on;
    if (!confluenceFoamPinned) hideConfluenceLabel();
    refreshLabelVisibility(lastSelectedRec, hoveredRec);
    return confluenceFoamPinned;
  }

  function toggleConfluenceFoamPinned() {
    return setConfluenceFoamPinned(!confluenceFoamPinned);
  }

  let lastSelectedRec = null;
  function setSelected(rec) {
    lastSelectedRec = rec || null;
    refreshLabelVisibility(lastSelectedRec, hoveredRec);
  }
  function setHovered(rec, sample = null) {
    hoveredRec = rec || null;
    hoverSample = rec && sample ? sample : null;
    refreshLabelVisibility(lastSelectedRec, hoveredRec);
  }

  let cachedRect = null;
  let cachedRectAt = 0;

  function projectItem(it, camera, rect) {
    it.ndc.copy(it.world).project(camera);
    if (it.ndc.z > 1 || it.el.hidden || it.el.style.display === "none") {
      it.el.style.visibility = "hidden";
      return;
    }
    // Cull off-screen NDC early
    if (it.ndc.x < -1.2 || it.ndc.x > 1.2 || it.ndc.y < -1.2 || it.ndc.y > 1.2) {
      it.el.style.visibility = "hidden";
      return;
    }
    const sx = rect.left + (it.ndc.x * 0.5 + 0.5) * rect.width;
    const sy = rect.top + (-it.ndc.y * 0.5 + 0.5) * rect.height;
    it.el.style.visibility = "visible";
    it.el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, calc(-100% - 10px))`;
  }

  function update(camera) {
    if (wrap.style.display === "none") return;
    if (confluenceFoamPinned) refreshConfluenceWq(hoveredRec || lastSelectedRec);
    const now = performance.now();
    if (!cachedRect || now - cachedRectAt > 400) {
      const canvas = camera?.domElement || document.querySelector("canvas");
      cachedRect = canvas?.getBoundingClientRect?.() || {
        left: 0,
        top: 0,
        width: innerWidth,
        height: innerHeight,
      };
      cachedRectAt = now;
    }
    const rect = cachedRect;
    for (const it of items) {
      if (it.el.style.display === "none") continue;
      projectItem(it, camera, rect);
    }
    if (!confluenceEl.hidden) projectItem(confluenceItem, camera, rect);
  }

  function dispose() {
    wrap.remove();
  }

  setVisible(false);
  return {
    setVisible,
    setSelected,
    setHovered,
    setConfluenceFoamPinned,
    toggleConfluenceFoamPinned,
    isConfluenceFoamPinned: () => confluenceFoamPinned,
    update,
    dispose,
  };
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
