/**
 * Aerial perspective as a post effect: every pixel of the scene (not the sky, which already
 * holds its own air) is dimmed by the air between it and the eye and gains the light that
 * air scatters toward the eye, read from the froxel volume (which carries the light shafts).
 *
 * Near the edge of the modelled ground the scene fades into what the sky view shows for the
 * plain beyond, so the world has no visible rim: it simply continues into the haze.
 */
import * as THREE from 'three';
import { Effect, EffectAttribute } from 'postprocessing';
import { AP_MAX_KM, AP_SLICES } from './atmosphere';

const FRAG = /* glsl */ `
uniform highp sampler3D uAerial;
uniform sampler2D uSkyViewAP;
uniform mat4 uProjInvAP;
uniform mat4 uViewInvAP;
uniform vec3 uCamPosAP;
uniform vec3 uGroundL;
uniform vec2 uEdge;
const float PI_AP = 3.14159265;
vec2 skyViewUvAP( vec3 dir ) {
  float el = asin( clamp( dir.y, -1.0, 1.0 ) );
  float v = 0.5 + 0.5 * sign( el ) * sqrt( abs( el ) / ( 0.5 * PI_AP ) );
  float u = atan( dir.x, -dir.z ) / ( 2.0 * PI_AP ) + 0.5;
  return vec2( u, v );
}
void mainImage( const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor ) {
  if ( depth >= 0.999999 ) { outputColor = inputColor; return; } // the sky: its air is in it already
  vec4 v = uProjInvAP * vec4( uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0 );
  vec3 vp = v.xyz / v.w;
  float d = length( vp );
  vec3 dir = normalize( ( uViewInvAP * vec4( vp, 0.0 ) ).xyz );
  float km = d * 0.001;
  // slices are spaced by the square of the distance
  float w = sqrt( km / ${AP_MAX_KM.toFixed(1)} );
  vec4 ap = texture( uAerial, vec3( uv, clamp( w, 0.5 / ${AP_SLICES.toFixed(1)}, 1.0 ) ) );
  float d0 = ${AP_MAX_KM.toFixed(1)} * pow( 0.5 / ${AP_SLICES.toFixed(1)}, 2.0 );
  float k = clamp( km / d0, 0.0, 1.0 ); // closer than the first slice: scale it down
  vec3 c = inputColor.rgb * mix( 1.0, ap.a, k ) + ap.rgb * k;
  // the rim of the modelled ground: hand over to the plain the sky view shows beyond
  vec3 wp = uCamPosAP + dir * d;
  float e = smoothstep( uEdge.x, uEdge.y, length( wp.xz ) );
  if ( e > 0.0 ) {
    vec4 sv = texture2D( uSkyViewAP, skyViewUvAP( dir ) );
    vec3 far = sv.rgb + ( dir.y < 0.0 ? sv.a * uGroundL : vec3( 0.0 ) );
    c = mix( c, far, e );
  }
  outputColor = vec4( c, inputColor.a );
}`;

export class AerialPerspectiveEffect extends Effect {
  constructor(aerial: THREE.Texture, skyView: THREE.Texture, groundL: { value: THREE.Vector3 }, edge: [number, number]) {
    super('AerialPerspectiveEffect', FRAG, {
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['uAerial', new THREE.Uniform(aerial)],
        ['uSkyViewAP', new THREE.Uniform(skyView)],
        ['uProjInvAP', new THREE.Uniform(new THREE.Matrix4())],
        ['uViewInvAP', new THREE.Uniform(new THREE.Matrix4())],
        ['uCamPosAP', new THREE.Uniform(new THREE.Vector3())],
        ['uGroundL', groundL as THREE.Uniform],
        ['uEdge', new THREE.Uniform(new THREE.Vector2(edge[0], edge[1]))],
      ]),
    });
  }

  /** Follow the camera (call before rendering). */
  setCamera(camera: THREE.PerspectiveCamera) {
    (this.uniforms.get('uProjInvAP')!.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (this.uniforms.get('uViewInvAP')!.value as THREE.Matrix4).copy(camera.matrixWorld);
    (this.uniforms.get('uCamPosAP')!.value as THREE.Vector3).copy(camera.position);
  }
}
