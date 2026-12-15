/**
 * Terrain-draped overlay depth handling.
 *
 * Class-color KMLs sit on the terrain and the water, then bridges, trees and
 * roads draw over them. Depth is pulled a few metres toward the camera so the
 * color stays on the water instead of sinking under it. Only depth changes —
 * the projected screen position is untouched.
 */

export const DRAPE_DEPTH_PULL_M = 4.5;

/** Road asphalt / markings. Drawn after the class-color KMLs. */
export const OSM_ROADS_RENDER_ORDER = 60;

/**
 * Lithology, LULC, silt, vegetation and water-quality KMLs.
 * After the river surface (4) so the color shows on the water,
 * before bridges (12) and roads (60) so those stay on top.
 */
export const KML_COLOR_RENDER_ORDER = 6;

/**
 * 3D tree / canopy instances — draw after translucent river + flood sheets
 * (live water 4, api flood 18, illustrative flood 26) so bank trees stay
 * crisp in shallow blue inundation instead of washing out under the sheet.
 * Materials use transparent:true + opacity:1 so Three sorts them in the
 * transparent pass where renderOrder beats water/flood.
 */
export const TREE_CANOPY_RENDER_ORDER = 32;

/**
 * @param {import("three").Material} material
 * @param {number} [pullM]
 * @returns {import("three").Material}
 */
export function applyDrapeDepth(material, pullM = DRAPE_DEPTH_PULL_M) {
  material.depthTest = true;
  material.depthWrite = false;
  material.polygonOffset = true;
  material.polygonOffsetFactor = -3;
  material.polygonOffsetUnits = -3;
  const pull = Number(pullM).toFixed(3);
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace(
      /\}\s*$/,
      `  {
    vec4 drapeView = inverse(projectionMatrix) * gl_Position;
    drapeView /= drapeView.w;
    drapeView.z = min(drapeView.z + ${pull}, drapeView.z * 0.5);
    vec4 drapeClip = projectionMatrix * drapeView;
    gl_Position.z = (drapeClip.z / drapeClip.w) * gl_Position.w;
  }
}
`,
    );
  };
  const prevKey = material.customProgramCacheKey?.bind(material);
  material.customProgramCacheKey = () => `${prevKey ? prevKey() : ""}|drape${pull}`;
  material.needsUpdate = true;
  return material;
}
