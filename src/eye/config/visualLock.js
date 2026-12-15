/**
 * HARD VISUAL LOCK — trees, bridges, buildings, and HUD colors must not be retuned.
 *
 * User command (2026-11-17): "NOW NEVER CHANGE THE TREES AND THE BRIDGES AND BUILDINGS"
 * User command (2026-12-14): UI colors like second image — not replaceable without special command
 * Only change these if the user names that layer explicitly again
 * (e.g. "unlock hud colors", "change ui colors", "increase trees").
 */
export const VISUAL_LOCK = Object.freeze({
  LOCKED: true,

  /** Unlocked: user restoring original bank trees (Mahim / Dharavi / Sion–Bandra). */
  freezeTrees: false,
  // Unlocked 2026-11-19: user asked pier→DTM attach (deck clearance preserved).
  freezeBridges: false,
  // Unlocked 2026-11-19: user asked building foundations on DTM + CSIA airport.
  freezeBuildings: false,
  /** Re-locked 2026-12-14: right-rail glassy gray only; other HUD glass unchanged. */
  freezeHudColors: true,

  vegetation: Object.freeze({
    /* Restored denser original bank canopy (user 2026-12-15 — Mahim / Dharavi view). */
    maxInstances: 60000,
    stepM: 5,
    seed: 0x51e9a01,
    buildingClearM: 14,
    buildingFootprintPadM: 8,
    roadClearM: 3.5,
    bridgeClearM: 12,
    // Clear only near the main channel — mangrove flats stay plantable.
    riverClearFrac: 0.42,
    /* Densify vacant Sion–Bandra / BKC / Mahim flats. */
    maxBankOutM: 650,
    alongStepM: 5,
    /* Satellite tiers: dense wetland only; light parks stay open. */
    inlandKeepChance: 0.4,
    farInlandKeepChance: 0.22,
    nearBankKeepChance: 0.65,
    flatFillKeepChance: 0.28,
    overlayDensNear: 0.85,
    overlayDensMid: 0.55,
    overlayDensFar: 0.3,
    vacantNoHitChance: 0.08,
    osmGreenAreaDiv: 70,
    osmGreenMaxN: 55,
    osmGreenKeepChance: 0.82,
  }),

  water: Object.freeze({
    maxDilatePx: 28,
  }),

  buildings: Object.freeze({
    preserveOsmFootprints: true,
  }),

  bridges: Object.freeze({
    preserveSpans: true,
  }),

  river: Object.freeze({
    /**
     * When true: primary water surface is the permanent-water polygon KML
     * (mula_mutha_river_permanent_water_styled_full.kml → live sheet),
     * filled from DTM bed to water surface. Corridor ribbon is hidden so the
     * scene does not show an artificial bank-to-bank polygon.
     */
    kmlOnlyLiveWater: true,
    waterPreset: "calmRealistic",
    bridgeApronM: 120,
    channelSealAlongM: 280,
  }),

  /** Glassy navy chrome + right-rail glassy gray toolbar — keep CSS vars in sync. */
  hud: Object.freeze({
    glass: "rgba(10, 18, 28, 0.42)",
    glassDeep: "rgba(6, 12, 20, 0.55)",
    glassBorder: "rgba(180, 210, 230, 0.28)",
    text: "#ffffff",
    placeGold: "#f0c14a",
    accentCyan: "#38bdf8",
    /* Right-rail only: translucent glassy gray (not plain opaque). */
    toolbarBg: "linear-gradient(155deg, rgba(90, 100, 115, 0.38) 0%, rgba(45, 52, 64, 0.42) 48%, rgba(28, 34, 44, 0.48) 100%)",
    toolbarBorder: "transparent",
  }),
});

export function isVisualLocked() {
  return VISUAL_LOCK.LOCKED === true;
}

export function isTreesFrozen() {
  return VISUAL_LOCK.LOCKED && VISUAL_LOCK.freezeTrees;
}

export function isBridgesFrozen() {
  return VISUAL_LOCK.LOCKED && VISUAL_LOCK.freezeBridges;
}

export function isBuildingsFrozen() {
  return VISUAL_LOCK.LOCKED && VISUAL_LOCK.freezeBuildings;
}

export function isHudColorsFrozen() {
  return VISUAL_LOCK.LOCKED && VISUAL_LOCK.freezeHudColors;
}
