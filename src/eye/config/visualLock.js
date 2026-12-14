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

  /** Unlocked 2026-11-19: user asked to restore trees on the rejoined bank park. */
  freezeTrees: false,
  // Unlocked 2026-11-19: user asked pier→DTM attach (deck clearance preserved).
  freezeBridges: false,
  // Unlocked 2026-11-19: user asked building foundations on DTM + CSIA airport.
  freezeBuildings: false,
  /** Re-locked 2026-12-14: right-rail glassy gray only; other HUD glass unchanged. */
  freezeHudColors: true,

  vegetation: Object.freeze({
    maxInstances: 18000,
    stepM: 10,
    seed: 0x51e9a01,
    buildingClearM: 16,
    buildingFootprintPadM: 10,
    roadClearM: 4,
    bridgeClearM: 14,
    // Clear only near the main channel — mangrove flats stay plantable.
    riverClearFrac: 0.55,
    /* Densify vacant Sion–Bandra / BKC flats (user 2026-12-14). */
    maxBankOutM: 380,
    alongStepM: 7,
    inlandKeepChance: 0.8,
    farInlandKeepChance: 0.68,
    nearBankKeepChance: 0.92,
    flatFillKeepChance: 0.88,
    overlayDensNear: 0.95,
    overlayDensMid: 0.88,
    overlayDensFar: 0.78,
    vacantNoHitChance: 0.28,
    osmGreenAreaDiv: 90,
    osmGreenMaxN: 40,
    osmGreenKeepChance: 0.7,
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
