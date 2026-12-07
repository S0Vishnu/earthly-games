/** The simulated ground water, shared by the simulation, the ground shader and the splashes. */
import * as THREE from 'three';

export const WATER_SIZE = 512;
export const WATER_DOMAIN_M = 160;

export const waterField = {
  uWaterTex: { value: null as THREE.Texture | null },
  /** centre x, z (m), domain size (m), 1 when the simulation is running. */
  uWaterParams: { value: new THREE.Vector4(0, 0, WATER_DOMAIN_M, 0) },
};

/** GLSL: sample the water field at a world position. Returns (surface water, snow, pore water) in mm and a 0..1 "inside" weight in w. */
export const WATER_GLSL = /* glsl */ `
uniform sampler2D uWaterTex;
uniform vec4 uWaterParams;
vec4 waterAt( vec2 xz ) {
  if ( uWaterParams.w < 0.5 ) return vec4( 0.0 );
  vec2 uv = ( xz - uWaterParams.xy ) / uWaterParams.z + 0.5;
  float inside = 1.0 - smoothstep( 0.44, 0.5, max( abs( uv.x - 0.5 ), abs( uv.y - 0.5 ) ) );
  return vec4( texture2D( uWaterTex, clamp( uv, 0.0, 1.0 ) ).rgb, inside );
}
`;
