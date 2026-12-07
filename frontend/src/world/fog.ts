/**
 * Exponential height fog for every built-in material: thick near the ground
 * and toward the horizon, thinner higher up, so the far hills rise out of it.
 *
 * Like real haze, it is brighter and warmer toward the sun's side of the sky
 * (at dawn and dusk most of all) and cooler away from it. The sky blends into
 * exactly the same colours at the horizon, so ground and sky meet without a seam.
 * Must be installed before any material compiles.
 */
import * as THREE from 'three';

export const FOG_HEIGHT_FALLOFF = 0.022; // per metre
export const FOG_BASE_HEIGHT = 0.0;

/**
 * Shared by every material. Plain objects (not THREE.Color/Vector3) on purpose:
 * three.js copies those per material but shares plain values, so one update here
 * reaches everything. fogColor itself is the haze away from the sun.
 */
export const fogSunColor = { r: 0, g: 0, b: 0 }; // the haze toward the sun
export const fogSunDir = { x: 0, y: 0, z: -1 }; // the sun's horizontal direction (unit x/z)

/** How much of the sun-side colour the haze shows in a horizontal direction (GLSL, shared with the sky). */
export const FOG_SUNWARD_GLSL = /* glsl */ `
float sunwardFactor( vec2 dirXZ, vec3 sunDir ) {
  float l = length( dirXZ );
  if ( l < 1e-4 ) return 0.0;
  float c = clamp( dot( dirXZ / l, sunDir.xz ) * 0.5 + 0.5, 0.0, 1.0 ); // clamped: a hair below 0 would make pow() NaN
  return c * c * c;
}`;

let installed = false;

export function installHeightFog() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk as Record<string, string>;

  // the extra uniforms ride along with three's own fog uniforms
  const extra = { fogSunColor: { value: fogSunColor }, fogSunDir: { value: fogSunDir } };
  Object.assign(THREE.UniformsLib.fog, extra);
  for (const lib of Object.values(THREE.ShaderLib)) if (lib.uniforms.fogColor) Object.assign(lib.uniforms, extra);

  C.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorldPos;
#endif`;

  // world position from view space: viewMatrix is rotation + translation (no scale)
  C.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogWorldPos = cameraPosition + transpose( mat3( viewMatrix ) ) * mvPosition.xyz;
#endif`;

  C.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  uniform vec3 fogSunColor;
  uniform vec3 fogSunDir;
  varying float vFogDepth;
  varying vec3 vFogWorldPos;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  ${FOG_SUNWARD_GLSL}
#endif`;

  C.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  #ifdef FOG_EXP2
    float fogH = exp( - max( vFogWorldPos.y - ${FOG_BASE_HEIGHT.toFixed(2)}, 0.0 ) * ${FOG_HEIGHT_FALLOFF.toFixed(4)} );
    float fogD = fogDensity * vFogDepth;
    float fogFactor = 1.0 - exp( - fogD * fogD * mix( 0.32, 1.0, fogH ) );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  vec3 fogTint = mix( fogColor, fogSunColor, sunwardFactor( vFogWorldPos.xz - cameraPosition.xz, fogSunDir ) );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogTint, clamp( fogFactor, 0.0, 1.0 ) );
#endif`;
}
