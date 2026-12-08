/**
 * Bank-erosion KML material. Keep the source class colors and render the
 * masked raster at full opacity for visibility comparable to the source KML.
 */
import * as THREE from "three";
import { applyDrapeDepth } from "../drapeDepth.js";

const VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
uniform sampler2D map;
uniform float uTime;
uniform float uOpacity;
varying vec2 vUv;

void main() {
  vec4 c = texture2D(map, vUv);
  if (c.a < 0.06) discard;

  // The KML uses opaque black for no-data cells; keep those transparent.
  float luma = dot(c.rgb, vec3(0.299, 0.587, 0.114));
  float peak = max(c.r, max(c.g, c.b));
  if (luma < 0.08 && peak < 0.12) discard;

  // Do not recolor or darken the KML's green/yellow/orange/red/maroon classes.
  vec3 col = c.rgb;
  float a = clamp(c.a * uOpacity, 0.0, 1.0);
  gl_FragColor = vec4(col, a);
  #include <colorspace_fragment>
}
`;

/**
 * @param {THREE.Texture} texture
 * @param {{ opacity?: number }} [opts]
 */
export function createBankErosionMaterial(texture, opts = {}) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      map: { value: texture },
      uTime: { value: 0 },
      uOpacity: { value: Number.isFinite(Number(opts.opacity)) ? Number(opts.opacity) : 1.0 },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  applyDrapeDepth(mat);
  mat.userData.bankErosionAnim = true;
  return mat;
}

/**
 * @param {THREE.Material} mat
 * @param {number} timeSec
 */
export function updateBankErosionMaterial(mat, timeSec) {
  if (!mat?.uniforms?.uTime) return;
  mat.uniforms.uTime.value = timeSec;
}
