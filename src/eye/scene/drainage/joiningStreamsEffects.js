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
 * - dark navy pipe edge highlight
 * - animated flow arrows along each curve (source → river)
 * - soft confluence mist at river outlets
 * - named glass labels (existing names only)
 * - selection highlight
 *
 * Does not invent drainage coordinates or attributes.
 */

const FLOW_SPEED = 0.25;
/** Dense ❯❯❯❯ chevrons inside connected drainage pipes */
const ARROW_SPACING_M = 12;
const ARROW_SAMPLE_COUNT = 32;
const LABEL_HZ = 10;

/** Flat chevron (❯). Tip along local −Z so Object3D.lookAt aligns tip with flow tangent. */
function makeChevronGeometry() {
  const geo = new THREE.ConeGeometry(0.32, 0.85, 8);
  geo.rotateX(-Math.PI / 2);
  geo.computeBoundingBox();
  return geo;
}

export function createJoiningStreamsEffects(nallaFlowGroup, opts = {}) {
  const group = new THREE.Group();
  group.name = "joiningStreamsEffects";
  group.visible = false;

  const allRecords = nallaFlowGroup?.userData?.records || [];
  // Effects only for Mula–Mutha-connected drainages
  const records = allRecords.filter((r) => isRiverConnectedDrainage(r));
  const arrowCapacity = Math.max(1, records.reduce((sum, rec) => sum + Math.ceil((rec.curveLength || 0) / ARROW_SPACING_M), 0));
  const uiRoot = opts.uiRoot || document.getElementById("ui-root");
  const getCamera = opts.getCamera;

  const arrowGeo = makeChevronGeometry();
  const arrowMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.95,
    // Always readable inside dark pipes (pipe is transparent DoubleSide)
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const arrowMesh = new THREE.InstancedMesh(arrowGeo, arrowMat, arrowCapacity);
  arrowMesh.name = "joiningStreamArrows";
  arrowMesh.frustumCulled = true;
  arrowMesh.renderOrder = 20;
  arrowMesh.count = 0;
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
  const dummy = new THREE.Object3D();
  const _up = new THREE.Vector3(0, 1, 0);
  const arrowSlots = buildArrowSlots(records);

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
      mist.setSelected(null);
      pipeEdges.setSelected(null);
      labels.setSelected(null);
      pipeEdges.setHovered?.(null);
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

  const _p = new THREE.Vector3();
  const _t = new THREE.Vector3();
  const _toOutlet = new THREE.Vector3();

  function update(dt, camera) {
    if (!state.joiningStreamsMode) {
      if (effectsActive) setActive(false);
      return;
    }
    if (!effectsActive) setActive(true);

    const cam = camera || getCamera?.();
    const t = state.elapsed ?? 0;

    // White ❯❯❯❯ chevrons animated inside every connected drainage pipe
    let written = 0;
    for (const slot of arrowSlots) {
      const L = slot.length;
      if (L < 6) continue;
      const isSel = recordsMatch(selected, slot.rec);
      const isHov = recordsMatch(hovered, slot.rec);
      const pipeR = Math.max(1.1, slot.rec.channelRadius || 2);
      // Tighter spacing on selected so ❯❯❯❯ reads clearly inside the tube
      const spacing = ARROW_SPACING_M;
      const n = Math.max(1, Math.floor(L / spacing));
      // Keep chevrons inside the pipe: slightly above centerline, scaled to radius
      const lift = pipeR * 0.22;
      const baseScale = THREE.MathUtils.clamp(pipeR * 0.5, 0.9, 1.25);
      for (let i = 0; i < n && written < arrowCapacity; i++) {
        // Animate toward river (increasing u = toward outlet / confluence)
        const phase = (i / n + t * FLOW_SPEED) % 1;
        const u = THREE.MathUtils.clamp(phase, 0.03, 0.97);
        sampleArrow(slot, u, _p, _t);
        // Force tangent toward outlet (u→1)
        const outlet = slot.samples?.[slot.samples.length - 1]?.p;
        if (outlet) {
          _toOutlet.subVectors(outlet, _p);
          if (_t.dot(_toOutlet) < 0) _t.negate();
        }
        dummy.position.copy(_p);
        dummy.position.y += lift;
        dummy.up.copy(_up);
        // Tip is −Z; lookAt aims −Z at target → tip points toward river
        dummy.lookAt(_p.x + _t.x, _p.y + _t.y, _p.z + _t.z);
        const s = baseScale * (isSel ? 1.15 : isHov ? 1.0 : 0.95);
        dummy.scale.set(s, s * 0.85, s * 1.15);
        dummy.updateMatrix();
        arrowMesh.setMatrixAt(written, dummy.matrix);
        written++;
      }
    }
    arrowMesh.count = written;
    arrowMesh.instanceMatrix.needsUpdate = written > 0;
    arrowMat.opacity = 0.98;
    arrowMat.color.setHex(0xffffff);

    mist.update(dt, t, selected, cam);
    // pipeEdges only refresh on setSelected/setHovered — not every frame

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

function buildArrowSlots(records) {
  const out = [];
  for (const rec of records) {
    if (!isRiverConnectedDrainage(rec)) continue;
    if (!rec.curve || !(rec.curveLength > 0)) continue;
    const samples = [];
    const n = ARROW_SAMPLE_COUNT;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      try {
        samples.push({
          p: rec.curve.getPointAt(u),
          t: rec.curve.getTangentAt(u).normalize(),
        });
      } catch {
        break;
      }
    }
    if (samples.length < 2) continue;
    out.push({
      rec,
      curve: rec.curve,
      length: rec.curveLength,
      samples,
    });
  }
  return out;
}

function buildPipeEdges(records) {
  const root = new THREE.Group();
  root.name = "joiningPipeEdges";
  const defaultMat = new THREE.MeshBasicMaterial({
    color: 0x0a2a4a,
    transparent: true,
    // Keep non-selected Upstream pipes readable in overview (all 5 visible)
    opacity: 0.45,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const glowMat = new THREE.MeshBasicMaterial({
    color: 0x1a5a8a,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const selMat = new THREE.MeshBasicMaterial({
    color: 0x0e3a68,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    depthTest: true,
    side: THREE.BackSide,
    toneMapped: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const selGlow = new THREE.MeshBasicMaterial({
    color: 0x2a7aaa,
    transparent: true,
    opacity: 0.22,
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

  function matchRec(sel, rec) {
    if (!sel || !rec) return false;
    if (sel === rec) return true;
    if (sel.id != null && rec.id != null && String(sel.id) === String(rec.id)) return true;
    if (sel.navIndex != null && rec.navIndex != null && sel.navIndex === rec.navIndex) return true;
    if (sel.meta?.osmId && rec.meta?.osmId && String(sel.meta.osmId) === String(rec.meta.osmId)) return true;
    return false;
  }

  // Outlet mist only at bank/confluence — keep compact so it doesn't float as "clouds"
  const outlets = [];
  for (const rec of records) {
    if (!rec.connection) continue;
    const ordered = rec.orderedPts?.length ? rec.orderedPts : rec.pts;
    if (!ordered?.length) continue;
    const end = ordered[ordered.length - 1];
    const bank = rec.connection.bankPoint;
    const river = rec.connection.riverPoint;
    const curveEnd = rec.outletPoint || rec.curve?.getPointAt?.(1);
    const x = river?.x ?? bank?.x ?? curveEnd?.x ?? end.x;
    const z = river?.z ?? bank?.z ?? curveEnd?.z ?? end.z;
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    // Anchor mist once at confluence world position — never follows camera/river roam
    const tangent = rec.curve?.getTangentAt?.(0.98) || new THREE.Vector3(1, 0, 0);
    tangent.y = 0;
    if (tangent.lengthSq() < 1e-6) tangent.set(1, 0, 0);
    tangent.normalize();
    outlets.push({ rec, x, y: SURFACE_Y + 0.65, z, tx: tangent.x, tz: tangent.z });
  }

  if (!outlets.length) {
    return { root: null, setSelected() {}, update() {}, dispose() {} };
  }

  const spriteTex = makeMistSpriteTexture();
  const sharedRingMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.42,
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
    opacity: 0.82,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  // Compact confluence mist — marks the outlet without hiding the drainage pipe
  const ringGeo = new THREE.RingGeometry(0.6, 2.8, 32);

  const COUNT = 28;
  const plumeSites = outlets.map((outlet) => {
    const site = new THREE.Group();
    site.name = `confluenceFoam_${outlet.rec.id}`;
    site.position.set(outlet.x, outlet.y, outlet.z);
    const ring = new THREE.Mesh(ringGeo, sharedRingMat);
    ring.rotation.x = -Math.PI / 2;
    ring.renderOrder = 25;
    site.add(ring);
    const particles = [];
    for (let i = 0; i < COUNT; i++) {
      const spr = new THREE.Sprite(sharedSpriteMat);
      const side = Math.random() < 0.5 ? -1 : 1;
      const s = 1.6 + Math.random() * 0.8;
      spr.scale.set(s, s, 1);
      spr.renderOrder = 25;
      site.add(spr);
      particles.push({
        spr,
        phase: Math.random(),
        side: side * (0.5 + Math.random() * 2.8),
        rise: 0.9 + Math.random() * 2.1,
        travel: 1.5 + Math.random() * 5.5,
        baseScale: s,
        activeScale: 2.8 + Math.random() * 1.7,
      });
    }
    root.add(site);
    return { outlet, site, ring, particles };
  });

  let selectedRec = null;

  function setSelected(rec) {
    selectedRec = rec || null;
  }

  function update(_dt, t, sel) {
    selectedRec = sel ?? selectedRec;
    for (const plume of plumeSites) {
      const { outlet, site, ring, particles } = plume;
      const isSelected = selectedRec && matchRec(selectedRec, outlet.rec);
      site.scale.setScalar(1);
      const tx = outlet.tx;
      const tz = outlet.tz;
      const sx = -tz;
      const sz = tx;
      ring.scale.setScalar(0.75 + ((t * 0.32) % 1) * 0.85);
      for (const p of particles) {
        const u = (t * 0.2 + p.phase) % 1;
        const drift = u * p.travel;
        p.spr.position.set(tx * drift + sx * p.side, 0.48 + u * p.rise, tz * drift + sz * p.side);
        const fade = u < 0.15 ? u / 0.15 : u > 0.7 ? (1 - u) / 0.3 : 1;
        const puffScale = isSelected ? p.activeScale : p.baseScale;
        const sc = puffScale * (0.8 + u * 0.2) * (0.85 + fade * 0.15);
        p.spr.scale.set(sc, sc, 1);
      }
    }
  }

  return {
    root,
    setSelected,
    update,
    dispose() {
      spriteTex.dispose();
      sharedRingMat.dispose();
      sharedSpriteMat.dispose();
      ringGeo.dispose();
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

  function setVisible(on) {
    wrap.style.display = on ? "block" : "none";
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
    const cAnchor = focus ? confluenceAnchor(focus) : null;
    refreshConfluenceWq(focus);
    if (cAnchor) {
      confluenceItem.rec = focus;
      confluenceItem.world.copy(cAnchor);
      confluenceEl.hidden = false;
      confluenceEl.classList.toggle("is-selected", !!sel && matchRec(sel, focus));
      confluenceEl.classList.toggle("is-hovered", !!hov && matchRec(hov, focus));
    } else {
      confluenceItem.rec = null;
      confluenceEl.hidden = true;
    }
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
    refreshConfluenceWq(hoveredRec || lastSelectedRec);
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
  return { setVisible, setSelected, setHovered, update, dispose };
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
