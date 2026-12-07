/**
 * Cloud shadows on lit surfaces. The cloud system renders how much sunlight gets
 * through the clouds over an 8 km square around the camera; this patch multiplies the
 * sun (the first directional light) by it, for every lit material.
 *
 * Install before any material compiles. A material opts in with {@link useCloudShadow}
 * (which defines USE_CLOUD_SHADOW and shares the uniforms); everything else compiles
 * exactly as before, with no extra sampler (an unbound sampler would clash with others).
 */
import * as THREE from 'three';

export const cloudShadow = {
  map: { value: null as THREE.Texture | null },
  /** x, z centre of the map (m), its size (m; 0 = off), and the shade to use beyond it. */
  params: { value: new THREE.Vector4(0, 0, 0, 1) },
};

let installed = false;

export function installCloudShadow() {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk as Record<string, string>;

  C.lights_pars_begin += /* glsl */ `
#ifdef USE_CLOUD_SHADOW
uniform sampler2D cloudShadowMap;
uniform vec4 cloudShadowParams;
float cloudShadowAt( vec3 viewPos ) {
  if ( cloudShadowParams.z <= 0.0 ) return 1.0;
  vec3 wp = cameraPosition + transpose( mat3( viewMatrix ) ) * viewPos;
  vec2 uv = ( wp.xz - cloudShadowParams.xy ) / cloudShadowParams.z + 0.5;
  float edge = 1.0 - smoothstep( 0.4, 0.5, max( abs( uv.x - 0.5 ), abs( uv.y - 0.5 ) ) );
  return mix( cloudShadowParams.w, texture2D( cloudShadowMap, uv ).r, edge );
}
#endif
`;

  const anchor = 'vDirectionalShadowCoord[ i ] ) : 1.0;\n\t\t#endif\n';
  if (!C.lights_fragment_begin.includes(anchor)) {
    console.warn('cloud shadows: three.js light chunk changed; clouds will not shade the ground');
    return;
  }
  C.lights_fragment_begin = C.lights_fragment_begin.replace(
    anchor,
    // the loop is unrolled, so the index is a literal here: only the sun (light 0) is shaded
    `${anchor}\t\t#if defined( USE_CLOUD_SHADOW ) && ( UNROLLED_LOOP_INDEX == 0 )\n\t\tdirectLight.color *= cloudShadowAt( geometryPosition );\n\t\t#endif\n`,
  );
}

/** Give a material's shader the shared cloud-shadow uniforms (call inside onBeforeCompile). */
export function useCloudShadow(shader: { uniforms: Record<string, THREE.IUniform>; defines?: Record<string, unknown> }) {
  shader.uniforms.cloudShadowMap = cloudShadow.map;
  shader.uniforms.cloudShadowParams = cloudShadow.params;
  shader.defines = { ...(shader.defines ?? {}), USE_CLOUD_SHADOW: '' };
}
