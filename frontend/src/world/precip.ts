/**
 * Rain, snow and hail, drawn entirely on the GPU.
 *
 * Every particle is a fixed random seed. Its position is worked out in the vertex
 * shader from the seed, the time and the wind's integrated drift, then wrapped into a
 * box that follows the camera, so the CPU does no per-drop work and drops stay put in
 * the world as you move.
 *
 * - Drop sizes span 0.2–6 mm; how many of each size show follows the Marshall–Palmer
 *   distribution for the current rain rate, and each falls at its real terminal speed
 *   (Atlas: v = 9.65 − 10.3·e^(−0.6·D) m/s), so drizzle drifts and downpours hammer.
 * - Wind carries every drop sideways. Each streak is drawn along its own velocity, with
 *   the wind stronger higher up and gusts arriving at each spot as they travel downwind,
 *   so a gust visibly sweeps through the rain.
 * - Streaks are motion blur: a drop's path during ~1/90 s, a soft bright core that is
 *   strongest where the drop is now and fades along its tail. A drop that barely moves on
 *   screen (close, or falling toward you) is drawn as what it is: a tiny lens, flattened
 *   when big, showing the sky upside down with a dark rim and a highlight. Drops thinner
 *   than a pixel fade rather than shrink, so distant rain becomes a faint veil.
 * - Drops are lit by the sky, and glint brightly when backlit by a low sun or moon.
 * - Two layers: a dense one near the camera with splashes, and a sparse far one.
 */
import * as THREE from 'three';
import type { WeatherSystem } from '../weather/system';
import { GUST_GLSL } from '../weather/wind';
import { heightAt } from './terrain-height';
import type { SkySystem } from './sky';
import type { Quality } from './renderer';
import { cloudShadow } from './clouds/shadow';
import { WATER_GLSL, waterField } from './water-field';

const MAX_NEAR = 80000;
const COUNTS: Record<Quality, number> = { low: 16000, balanced: 40000, high: MAX_NEAR };
const NEAR = { radius: 14, height: 22, inner: 0 };
const FAR = { radius: 60, height: 40, inner: 12 };
/** Eye/camera exposure that turns drops into streaks, seconds. */
const SHUTTER = 1 / 90;
/** uTime wraps to keep float precision; one invisible reshuffle every ~68 minutes. */
const TIME_WRAP = 4096;

const DROP_GLSL = /* glsl */ `
uniform vec3 uBox;        // box width x, height, width z (m)
uniform vec3 uCamPos;
uniform float uGroundY;
uniform vec2 uDisp;       // wind drift, wrapped to the box (m)
uniform vec2 uDriftVel;   // the steady wind that drift moves with (m/s): where a drop landed is where it is minus this × time since
uniform float uTime;
uniform float uGustTime;
uniform vec2 uWindDir;    // downwind unit vector (x, z)
uniform float uWindMean;
uniform float uWindGust;  // peak gust minus mean
uniform float uDensity;   // share of particles in use, 0..1
uniform float uLambda;    // Marshall–Palmer slope for the current rate, 1/mm
uniform float uSnowFrac;
uniform float uHailFrac;
uniform float uSnowBox;   // box scale for flakes
attribute vec4 seedA;
attribute vec4 seedB;
${GUST_GLSL}

struct Drop { vec3 pos; vec3 vel; float size; float kind; float alive; float phase; float speed; vec3 box; };

// kind: 0 rain, 1 snow, 2 hail
Drop dropAt() {
  Drop d;
  float r = seedB.x;
  d.kind = r < uSnowFrac ? 1.0 : ( r > 1.0 - uHailFrac ? 2.0 : 0.0 );
  float D; float v; float weight;
  if ( d.kind == 0.0 ) {
    // only drops big enough to see are simulated (smaller ones only add haze, which the fog covers)
    D = exp( mix( log( 0.5 ), log( 6.0 ), seedB.y ) );           // mm, spread evenly in log size
    v = max( 9.65 - 10.3 * exp( -0.6 * D ), 0.6 );               // terminal speed, m/s
    float x = D * uLambda;
    weight = pow( x * exp( 1.0 - x ), 0.15 );                     // Marshall–Palmer share (softened: big drops are what you notice)
  } else if ( d.kind == 1.0 ) {
    D = mix( 3.0, 14.0, seedB.y * seedB.y );                       // flakes clump into 0.3–1.4 cm aggregates
    v = mix( 0.6, 1.5, seedB.z );
    weight = 1.0;
  } else {
    D = mix( 5.0, 22.0, seedB.y * seedB.y );
    v = 14.5 * sqrt( D / 10.0 );
    weight = 0.6;
  }
  d.size = D * 0.001;
  d.speed = v;
  d.alive = step( seedA.w, uDensity * weight );
  // flakes are only seen up close (and fall slowly), so they pack into a tighter box: ~10x denser
  d.box = uBox * ( d.kind == 1.0 ? uSnowBox : 1.0 );
  float H = d.box.y;
  d.phase = fract( seedA.y - v * uTime / H );                     // 0 at the ground, 1 at the top
  float y = d.phase * H;
  vec2 p = seedA.xz * d.box.xz + uDisp;
  if ( d.kind == 1.0 ) {
    // flakes flutter and spiral as they fall
    p += vec2( sin( uTime * ( 0.7 + seedB.z ) + seedB.w * 6.283 ), cos( uTime * ( 0.9 + seedB.w ) + seedB.z * 6.283 ) ) * 0.35;
  }
  vec2 lo = uCamPos.xz - d.box.xz * 0.5;
  p = mod( p - lo, d.box.xz ) + lo;
  d.pos = vec3( p.x, uGroundY + y, p.y );
  // wind at this height (log profile), with the gust that is passing this spot
  float hf = clamp( log( max( y, 0.3 ) / 0.03 ) / log( 10.0 / 0.03 ), 0.0, 1.8 );
  float g = gustEnvelope( uGustTime - dot( p, uWindDir ) / max( uWindMean, 1.0 ) );
  vec2 hv = uWindDir * ( uWindMean + uWindGust * g ) * hf;
  d.vel = vec3( hv.x, -v, hv.y );
  return d;
}

#define CULL { gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 ); return; }
`;

const LIGHT_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uMoonDir;
uniform vec3 uMoonCol;
uniform vec3 uAmb;
uniform vec3 uSky;   // sky radiance near the horizon (the haze colour)
uniform float uFog;
vec3 dropLight( float kind, vec3 V ) {
  // flakes and hail are white bodies lit by sky and sun
  if ( kind == 1.0 ) return uSky * 1.5 + uAmb * 1.2 + uSunCol * 0.45 * max( uSunDir.y, 0.15 ) + uMoonCol * 0.4;
  if ( kind == 2.0 ) return uSky * 0.8 + uAmb * 0.5 + uSunCol * 0.3 * max( uSunDir.y, 0.15 ) + uMoonCol * 0.2;
  // a water drop shows the sky refracted through it (a touch darker than the sky itself),
  // and forward-scatters a light behind it into a bright glint
  return uSky * 0.85 + uAmb * 0.25
    + uSunCol * ( 0.03 + 2.2 * pow( max( dot( V, uSunDir ), 0.0 ), 10.0 ) )
    + uMoonCol * ( 0.05 + 2.2 * pow( max( dot( V, uMoonDir ), 0.0 ), 10.0 ) );
}
`;

const STREAK_VERT = /* glsl */ `
${DROP_GLSL}
${LIGHT_GLSL}
uniform vec2 uRes;
uniform float uShutter;
uniform float uInner;
uniform float uBright;
varying vec2 vC;
varying float vA;
varying vec3 vCol;
varying float vKind;
varying float vRatio;   // streak length in drop widths
varying float vLens;    // 0 streak .. 1 resolved droplet
varying float vOblate;  // big drops flatten
varying vec3 vSkyCol;   // what a drop shows: the sky (upside down)...
varying vec3 vGroundCol; // ...and the ground
varying float vGlint;
void main() {
  Drop d = dropAt();
  vC = position.xy;
  vKind = d.kind;
  float rh = length( d.pos.xz - uCamPos.xz );
  float fade = d.alive
    * ( 1.0 - smoothstep( 0.75, 1.0, rh / ( d.box.x * 0.5 ) ) )  // round edge of the box
    * ( uInner > 0.0 ? smoothstep( 0.8, 1.0, rh / ( uInner * d.box.x / uBox.x ) ) : 1.0 ) // far layer leaves the near one alone
    * ( 1.0 - smoothstep( 0.85, 1.0, d.phase ) );                   // top of the box
  if ( fade <= 0.001 ) CULL

  vec3 head = d.pos;
  // the eye tracks slow flakes as moving dots; fast rain smears into streaks
  vec3 tail = d.pos - d.vel * uShutter * ( d.kind == 1.0 ? 0.25 : 1.0 );
  mat4 vp = projectionMatrix * viewMatrix;
  vec4 cH = vp * vec4( head, 1.0 );
  vec4 cT = vp * vec4( tail, 1.0 );
  if ( cH.w < 0.1 || cT.w < 0.1 ) CULL
  vec2 hr = uRes * 0.5;
  vec2 sH = cH.xy / cH.w * hr;
  vec2 sT = cT.xy / cT.w * hr;
  vec2 ax = sH - sT;
  float len = length( ax );
  vec2 dir = len > 1e-4 ? ax / len : vec2( 0.0, 1.0 );
  vec2 nrm = vec2( -dir.y, dir.x );
  float focal = projectionMatrix[ 1 ][ 1 ] * hr.y;
  // a drop's refracted glint and a flake's fuzz read larger than the object itself
  float look = d.kind == 0.0 ? 2.2 : ( d.kind == 1.0 ? 2.5 : 1.2 );
  float wReal = d.size * look * focal / cH.w;
  float wPx = max( wReal, 1.0 );
  float energy = wReal / wPx; // sub-pixel drops fade instead of shrinking
  vec2 along = mix( sH, sT, position.y ) + dir * ( 0.5 - position.y ) * wPx;
  vec2 sp = along + nrm * position.x * wPx * 0.5;
  float w = mix( cH.w, cT.w, position.y );
  float z = mix( cH.z / cH.w, cT.z / cT.w, position.y );
  gl_Position = vec4( sp / hr * w, z * w, w );

  vec3 toDrop = head - cameraPosition;
  float dist = length( toDrop );
  // a streak spreads the drop's light along its path: longer streaks are fainter
  float spread = d.kind == 1.0 ? 1.0 : clamp( d.size * look / max( length( head - tail ), 1e-4 ) * 14.0, 0.35, 1.0 );
  float kindA = d.kind == 0.0 ? 0.85 : ( d.kind == 1.0 ? 0.9 : 0.95 );
  float focus = smoothstep( 0.3, 1.5, dist ); // drops right at the lens are out of focus: a faint smear
  // alpha above 1 would subtract the background (and tint it the opposite colour)
  vA = clamp( fade * energy * spread * kindA * uBright * focus * exp( -pow( uFog * dist, 2.0 ) ), 0.0, 1.0 );
  vCol = dropLight( d.kind, toDrop / max( dist, 1e-4 ) );
  vRatio = len / wPx;
  vLens = ( 1.0 - smoothstep( 1.5, 3.5, vRatio ) ) * smoothstep( 3.0, 7.0, wPx );
  vOblate = clamp( ( d.size * 1000.0 - 1.0 ) / 4.0, 0.0, 1.0 ) * 0.4;
  vSkyCol = uSky * 1.15 + uAmb * 0.2;
  vGroundCol = uAmb * 0.35;
  vGlint = dot( uSunCol, vec3( 0.3333 ) ) * 0.6 + dot( uMoonCol, vec3( 0.3333 ) ) * 0.6;
}`;

const STREAK_FRAG = /* glsl */ `
varying vec2 vC;
varying float vA;
varying vec3 vCol;
varying float vKind;
varying float vRatio;
varying float vLens;
varying float vOblate;
varying vec3 vSkyCol;
varying vec3 vGroundCol;
varying float vGlint;
void main() {
  float a;
  vec3 col = vCol;
  if ( vKind == 1.0 ) {
    a = 1.0 - smoothstep( 0.35, 1.0, length( vec2( vC.x, vC.y * 2.0 - 1.0 ) ) );
  } else {
    float x = vC.x;   // across, -1..1
    float y = vC.y;   // 0 = where the drop is now .. 1 = where it was 1/90 s ago
    // streak: a soft core, tapered at both ends, strongest at the drop and fading along the tail
    float core = exp( -x * x * 3.5 );
    float along = smoothstep( 0.0, 0.1, y ) * pow( max( 1.0 - y, 0.0 ), 0.9 );
    float streak = core * along;
    // droplet: a lens. It shows what is behind it upside down: the sky in its lower half, the
    // ground in its upper half; the rim reflects darker; one bright highlight
    vec2 q = vec2( x, ( y - 0.5 ) * 2.0 );
    q.y *= 1.0 + vOblate;
    float r2 = dot( q, q );
    float disc = 1.0 - smoothstep( 0.7, 1.0, r2 );
    float nz = sqrt( max( 1.0 - r2, 0.0 ) );
    vec3 lens = mix( vGroundCol, vSkyCol, smoothstep( 0.6, -0.6, q.y ) ) * mix( 0.55, 1.0, nz );
    vec3 n = normalize( vec3( q.x, -q.y, nz + 1e-3 ) );
    lens += vec3( 1.0 ) * pow( max( dot( n, normalize( vec3( -0.35, 0.55, 0.75 ) ) ), 0.0 ), 60.0 ) * ( 1.5 + vGlint );
    a = mix( streak, disc * 0.9, vLens );
    col = mix( vCol, lens, vLens );
  }
  if ( a * vA < 0.002 ) discard;
  gl_FragColor = vec4( col, clamp( a * vA, 0.0, 1.0 ) );
}`;

/**
 * Splashes: the moment after each near drop lands. What it does depends on what it hits:
 * - drizzle-sized drops (< 1 mm) don't splash, they just wet the ground;
 * - on concrete, a thin crown rim rises and collapses, flinging droplets out on arcs
 *   (more for bigger drops);
 * - into standing water (from the water simulation), a small spray ring, then the rebound
 *   jet rising from the crater, which pinches off a droplet that falls back.
 */
const SPLASH_VERT = /* glsl */ `
${DROP_GLSL}
${LIGHT_GLSL}
${WATER_GLSL}
uniform float uSplashLife;
varying vec2 vC;
varying float vT;
varying float vSeed;
varying vec3 vCol;
varying float vA;
varying float vMode;
varying float vSquash;
varying float vD;
void main() {
  Drop d = dropAt();
  if ( d.kind != 0.0 || d.alive < 0.5 ) CULL
  float D = d.size * 1000.0;
  if ( D < 1.0 ) CULL // drizzle-sized drops just wet the ground
  float age = ( 1.0 - d.phase ) * d.box.y / d.speed; // seconds since it hit (it re-entered at the top)
  if ( age > uSplashLife ) CULL
  // where it landed stays put: undo exactly the drift that has carried the particle since
  vec3 hit = vec3( d.pos.x - uDriftVel.x * age, uGroundY + 0.003, d.pos.z - uDriftVel.y * age );
  vec3 toHit = hit - cameraPosition;
  float dist = length( toHit );
  if ( dist > 12.0 ) CULL
  vec4 w = waterAt( hit.xz );
  vMode = w.r * w.a > 0.6 ? 1.0 : 0.0;
  vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
  float s = d.size * 20.0 + 0.008; // a 3 mm drop throws its spray ~6 cm
  vec3 wp = hit + right * position.x * s + vec3( 0.0, position.y * s * 1.6, 0.0 );
  gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
  vC = position.xy;
  vT = age / uSplashLife;
  vSeed = seedB.w;
  vD = D;
  vSquash = max( abs( toHit.y / dist ), 0.12 ); // how steeply we look down on it
  vCol = dropLight( 0.0, toHit / dist ) * 1.15;
  vA = ( 1.0 - smoothstep( 7.0, 12.0, dist ) ) * 0.8;
}`;

const SPLASH_FRAG = /* glsl */ `
varying vec2 vC;
varying float vT;
varying float vSeed;
varying vec3 vCol;
varying float vA;
varying float vMode;
varying float vSquash;
varying float vD;
float dropDot( vec2 p, vec2 c, float r ) { return 1.0 - smoothstep( r * 0.45, r, length( p - c ) ); }
float ring( vec2 p, float R, float h ) {
  vec2 q = vec2( p.x / R, ( p.y - h ) / max( R * vSquash, 0.04 ) );
  return 1.0 - smoothstep( 0.0, 0.16, abs( length( q ) - 1.0 ) );
}
void main() {
  vec2 p = vec2( vC.x, vC.y * 1.6 ); // in units of the splash size, y up from the ground
  float a = 0.0;
  if ( vMode < 0.5 ) {
    // crown on hard ground: over in a quarter of a second
    float t = vT / 0.6;
    if ( t > 1.0 ) discard;
    float R = 0.22 + 0.7 * sqrt( t );
    float H = 0.3 * sin( min( t * 2.0, 1.0 ) * 3.14159 );
    // the rim, seen at an angle (an ellipse), and the thin sheet below it
    a += ring( p, R, H ) * ( 1.0 - smoothstep( 0.3, 0.55, t ) ) * 0.6;
    a += ( 1.0 - smoothstep( R * 0.85, R, abs( p.x ) ) ) * step( p.y, H ) * ( 1.0 - smoothstep( 0.1, 0.45, t ) ) * 0.25;
    // droplets flung from the rim as it breaks up
    float n = 4.0 + min( vD, 4.0 ) * 2.0;
    for ( int i = 0; i < 12; i ++ ) {
      float fi = float( i );
      if ( fi >= n ) break;
      float hsh = fract( sin( fi * 12.9898 + vSeed * 78.233 ) * 43758.5453 );
      float ang = fi / n * 6.2831853 + vSeed * 6.2831853;
      float tt = max( t - 0.15, 0.0 ) * 1.3;
      vec2 c = vec2( cos( ang ) * ( 0.75 + 1.2 * tt ), 0.22 + 0.25 * hsh + ( 1.1 + 0.8 * hsh ) * tt - 2.4 * tt * tt );
      if ( c.y < 0.0 || t < 0.15 ) continue;
      a += dropDot( p, c, 0.06 + 0.04 * hsh );
    }
  } else {
    // into water: spray ring at impact, then the jet rising from the crater, then its droplet
    float t = vT;
    a += ring( p, 0.3 + 0.55 * sqrt( t ), 0.0 ) * ( 1.0 - smoothstep( 0.0, 0.3, t ) ) * 0.5;
    float jh = 1.3 * sin( clamp( ( t - 0.12 ) * 1.9, 0.0, 1.0 ) * 3.14159 );
    a += ( 1.0 - smoothstep( 0.035, 0.08, abs( p.x ) ) ) * step( p.y, jh ) * step( 0.12, t ) * 0.8;
    float tp = max( t - 0.45, 0.0 ) * 2.2;
    vec2 c = vec2( 0.0, 1.25 + 0.7 * tp - 3.2 * tp * tp );
    if ( t > 0.45 && c.y > 0.0 ) a += dropDot( p, c, 0.1 );
  }
  a = clamp( a, 0.0, 1.0 ) * vA;
  if ( a < 0.003 ) discard;
  gl_FragColor = vec4( vCol, a );
}`;

/**
 * Impacts: every simulated drop or flake that reached the ground during this frame drops
 * its water into the water simulation's grid, where it landed. Each stands for many real
 * drops; the weight is calibrated on the CPU so the total equals the real rainfall.
 */
const IMPACT_VERT = /* glsl */ `
${DROP_GLSL}
uniform float uFrameDt;
uniform vec4 uDomain;   // water grid centre x, z, size (m), cells per side
uniform vec2 uWeight;   // mm³ of real water per mm³ of simulated drop: rain, snow
uniform float uExclude; // half-size of the nearer layer's square (it counts its own drops); 0 for the near layer
varying vec3 vDep;
void main() {
  Drop d = dropAt();
  float age = ( 1.0 - d.phase ) * d.box.y / d.speed;
  if ( d.alive < 0.5 || d.kind == 2.0 || age > uFrameDt ) CULL
  vec2 hit = d.pos.xz - uDriftVel * age;
  float ex = uExclude * ( d.kind == 1.0 ? uSnowBox : 1.0 );
  if ( ex > 0.0 && abs( hit.x - uCamPos.x ) < ex && abs( hit.y - uCamPos.z ) < ex ) CULL
  vec2 uv = ( hit - uDomain.xy ) / uDomain.z + 0.5;
  if ( uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0 ) CULL
  float D = d.size * 1000.0;
  float vol = 0.5236 * D * D * D; // mm³
  float cell = uDomain.z * 1000.0 / uDomain.w;
  float depth = vol * ( d.kind == 1.0 ? uWeight.y : uWeight.x ) / ( cell * cell );
  vDep = d.kind == 1.0 ? vec3( 0.0, depth, 1.0 ) : vec3( depth, 0.0, 1.0 );
  gl_Position = vec4( uv * 2.0 - 1.0, 0.0, 1.0 );
  gl_PointSize = 1.0;
}`;

const IMPACT_FRAG = /* glsl */ `
varying vec3 vDep;
void main() { gl_FragColor = vec4( vDep, 1.0 ); }`;

type U = { value: unknown };

function quadGeometry(seedA: THREE.InstancedBufferAttribute, seedB: THREE.InstancedBufferAttribute) {
  const g = new THREE.InstancedBufferGeometry();
  // x across the streak (-1..1), y along it (0 head .. 1 tail)
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3));
  g.setIndex([0, 2, 1, 2, 3, 1]);
  g.setAttribute('seedA', seedA);
  g.setAttribute('seedB', seedB);
  return g;
}

function seeds(count: number, seed: number) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const A = new Float32Array(count * 4);
  const B = new Float32Array(count * 4);
  for (let i = 0; i < count * 4; i++) {
    A[i] = rnd();
    B[i] = rnd();
  }
  return [new THREE.InstancedBufferAttribute(A, 4), new THREE.InstancedBufferAttribute(B, 4)] as const;
}

class Layer {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  readonly own: { uBox: U; uDisp: U; uInner: U };
  /** The same drops as points, for writing their impacts into the water grid. */
  impacts: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private disp = new THREE.Vector2();
  readonly box: THREE.Vector3;

  constructor(
    shape: { radius: number; height: number; inner: number },
    geometry: THREE.InstancedBufferGeometry,
    common: Record<string, U>,
    bright: number,
  ) {
    this.box = new THREE.Vector3(shape.radius * 2, shape.height, shape.radius * 2);
    this.own = { uBox: { value: this.box }, uDisp: { value: new THREE.Vector2() }, uInner: { value: shape.inner } };
    const material = new THREE.ShaderMaterial({
      uniforms: { ...common, ...this.own, uBright: { value: bright } },
      vertexShader: STREAK_VERT,
      fragmentShader: STREAK_FRAG,
      transparent: true,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide, // streaks are built in screen space, so their winding varies
    });
    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }

  makeImpacts(seedA: THREE.InstancedBufferAttribute, seedB: THREE.InstancedBufferAttribute, common: Record<string, U>, own: Record<string, U>) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(seedA.count * 3), 3));
    g.setAttribute('seedA', new THREE.BufferAttribute(seedA.array, 4));
    g.setAttribute('seedB', new THREE.BufferAttribute(seedB.array, 4));
    const m = new THREE.ShaderMaterial({
      uniforms: { ...common, ...this.own, ...own },
      vertexShader: IMPACT_VERT,
      fragmentShader: IMPACT_FRAG,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.impacts = new THREE.Points(g, m);
    this.impacts.frustumCulled = false;
  }

  /** Integrate the wind drift, kept inside the box so it never loses precision. */
  drift(vx: number, vz: number, dt: number) {
    this.disp.x = (((this.disp.x + vx * dt) % this.box.x) + this.box.x) % this.box.x;
    this.disp.y = (((this.disp.y + vz * dt) % this.box.z) + this.box.z) % this.box.z;
    (this.own.uDisp.value as THREE.Vector2).copy(this.disp);
  }
}

export class Precipitation {
  readonly group = new THREE.Group();
  private common: Record<string, U>;
  private near: Layer;
  private far: Layer;
  private splash: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private count = COUNTS.balanced;
  private seedSets!: { near: [Float32Array, Float32Array]; far: [Float32Array, Float32Array] };
  private impactCommon!: Record<string, U>;
  private impactScene = new THREE.Scene();
  private impactCam = new THREE.Camera();
  private calib = { key: '', nearRain: 0, nearSnow: 0, farRain: 0, farSnow: 0 };
  /** Rain (and snow) falling here, liquid mm/h, and how the fall splits — set in update(). */
  private fall = { rain: 0, snow: 0, active: false };
  private time = 0;
  private res = new THREE.Vector2();
  private tmp = new THREE.Vector3();

  constructor() {
    this.common = {
      uCamPos: { value: new THREE.Vector3() },
      uGroundY: { value: 0 },
      uTime: { value: 0 },
      uGustTime: { value: 0 },
      uWindDir: { value: new THREE.Vector2(1, 0) },
      uWindMean: { value: 0 },
      uWindGust: { value: 0 },
      uDensity: { value: 0 },
      uDriftVel: { value: new THREE.Vector2() },
      uLambda: { value: 4 },
      uSnowFrac: { value: 0 },
      uHailFrac: { value: 0 },
      uSnowBox: { value: 0.45 },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunCol: { value: new THREE.Color() },
      uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
      uMoonCol: { value: new THREE.Color() },
      uAmb: { value: new THREE.Color() },
      uSky: { value: new THREE.Color() },
      uFog: { value: 0 },
      uRes: { value: this.res },
      uShutter: { value: SHUTTER },
      uSplashLife: { value: 0.42 },
    };
    const [nearA, nearB] = seeds(MAX_NEAR, 1234);
    const [farA, farB] = seeds(Math.ceil(MAX_NEAR / 3), 5678);
    const nearGeo = quadGeometry(nearA, nearB);
    this.near = new Layer(NEAR, nearGeo, this.common, 2.0);
    this.far = new Layer(FAR, quadGeometry(farA, farB), this.common, 1.6);
    this.seedSets = { near: [nearA.array as Float32Array, nearB.array as Float32Array], far: [farA.array as Float32Array, farB.array as Float32Array] };
    this.impactCommon = {
      uFrameDt: { value: 0 },
      uDomain: { value: new THREE.Vector4() },
    };
    this.near.makeImpacts(nearA, nearB, { ...this.common, ...this.impactCommon }, { uWeight: { value: new THREE.Vector2() }, uExclude: { value: 0 } });
    this.far.makeImpacts(farA, farB, { ...this.common, ...this.impactCommon }, { uWeight: { value: new THREE.Vector2() }, uExclude: { value: NEAR.radius } });
    this.impactScene.add(this.near.impacts!, this.far.impacts!);

    // splashes reuse the near layer's drops, so each splash is a drop that really landed
    const splashMat = new THREE.ShaderMaterial({
      uniforms: { ...this.common, ...this.near.own, ...waterField },
      vertexShader: SPLASH_VERT,
      fragmentShader: SPLASH_FRAG,
      transparent: true,
      depthWrite: false,
      fog: false,
      side: THREE.DoubleSide, // streaks are built in screen space, so their winding varies
    });
    this.splash = new THREE.Mesh(quadGeometry(nearA, nearB), splashMat);
    this.splash.frustumCulled = false;
    this.splash.renderOrder = 1;

    this.group.add(this.near.mesh, this.far.mesh, this.splash);
    this.group.name = 'precipitation';
    this.setQuality('balanced');
  }

  setQuality(q: Quality) {
    this.count = COUNTS[q];
    this.near.mesh.geometry.instanceCount = this.count;
    this.splash.geometry.instanceCount = this.count;
    this.far.mesh.geometry.instanceCount = Math.ceil(this.count / 3);
    this.near.impacts?.geometry.setDrawRange(0, this.count);
    this.far.impacts?.geometry.setDrawRange(0, Math.ceil(this.count / 3));
    this.calib.key = '';
  }

  update(dt: number, camera: THREE.Camera, renderer: THREE.WebGLRenderer, wx: WeatherSystem, sky: SkySystem) {
    const s = wx.current;
    const R = wx.localPrecip; // what is falling here (showers come and go)
    const raining = R > 0.02;
    this.group.visible = raining;
    this.fall.active = raining;
    if (!raining) return;

    const c = this.common;
    this.time = (this.time + dt) % TIME_WRAP;
    c.uTime.value = this.time;
    renderer.getDrawingBufferSize(this.res);

    const cam = camera.position;
    (c.uCamPos.value as THREE.Vector3).copy(cam);
    c.uGroundY.value = heightAt(cam.x, cam.z);

    // what is falling, and how much of it
    const snowFrac = s.precipType === 'snow' ? 1 : s.precipType === 'sleet' ? 0.5 : 0;
    const hailFrac = s.precipType === 'hail' ? 0.35 : 0;
    c.uSnowFrac.value = snowFrac;
    c.uHailFrac.value = hailFrac;
    c.uLambda.value = 4.1 * Math.pow(Math.max(R, 0.05), -0.21);
    const rainDensity = Math.min(1, 0.2 + 0.8 * Math.sqrt(R / 12));
    const snowDensity = Math.min(1, 0.2 + 0.8 * Math.sqrt(R / 4));
    c.uDensity.value = rainDensity + (snowDensity - rainDensity) * snowFrac;
    const liquid = s.precipType === 'snow' ? 0 : s.precipType === 'sleet' ? 0.5 : s.precipType === 'hail' ? 0 : 1;
    this.fall.rain = R * liquid;
    this.fall.snow = s.precipType === 'snow' || s.precipType === 'sleet' ? R * (1 - liquid) : 0;

    // wind: drift every drop with the wind near the ground, tilt each streak with the local gust
    const w = wx.wind;
    const v = w.velocityAt(8, this.tmp);
    this.near.drift(v.x, v.z, dt);
    this.far.drift(v.x, v.z, dt);
    (c.uDriftVel.value as THREE.Vector2).set(v.x, v.z);
    c.uGustTime.value = w.t;
    const a = (w.dir * Math.PI) / 180;
    (c.uWindDir.value as THREE.Vector2).set(-Math.sin(a), Math.cos(a));
    c.uWindMean.value = w.mean;
    c.uWindGust.value = Math.max(0, w.peak - w.mean);

    // light: what the drops see
    const sun = sky.sun;
    (c.uSunDir.value as THREE.Vector3).subVectors(sun.position, sun.target.position).normalize();
    // (cloud cover overhead dims the glints; the shadow map's far value is the sky's average shade)
    (c.uSunCol.value as THREE.Color).copy(sun.color).multiplyScalar(sun.intensity * cloudShadow.params.value.w);
    const moon = sky.moonLight;
    (c.uMoonDir.value as THREE.Vector3).subVectors(moon.position, moon.target.position).normalize();
    (c.uMoonCol.value as THREE.Color).copy(moon.color).multiplyScalar(moon.intensity);
    (c.uAmb.value as THREE.Color).copy(sky.hemi.color).multiplyScalar(sky.hemi.intensity);
    (c.uSky.value as THREE.Color).copy(sky.fog.color);
    c.uFog.value = sky.fog.density;
  }

  /** Squares around the viewer whose rain and snow the particles deliver (half-sizes, m). */
  get coverage() {
    const snowBox = this.common.uSnowBox.value as number;
    return { rainHalf: FAR.radius, snowHalf: FAR.radius * snowBox };
  }

  /**
   * How much real water each simulated drop stands for, per layer and kind, so that the
   * impacts add up to exactly the rain and snow falling. Mirrors the shader's dropAt():
   * which particles are alive, their sizes and fall speeds, and their box sizes.
   */
  private calibrate() {
    const c = this.common;
    const density = c.uDensity.value as number;
    const lambda = c.uLambda.value as number;
    const snowFrac = c.uSnowFrac.value as number;
    const hailFrac = c.uHailFrac.value as number;
    const snowBox = c.uSnowBox.value as number;
    const key = [density, lambda, snowFrac, hailFrac, this.count].map((v) => v.toFixed(4)).join();
    if (key === this.calib.key) return;
    this.calib.key = key;
    const layer = (A: Float32Array, B: Float32Array, n: number, shape: { radius: number; height: number }) => {
      let rain = 0;
      let snow = 0;
      for (let i = 0; i < n; i++) {
        const r = B[i * 4];
        const kind = r < snowFrac ? 1 : r > 1 - hailFrac ? 2 : 0;
        if (kind === 2) continue;
        const y = B[i * 4 + 1];
        let D: number;
        let v: number;
        let weight: number;
        if (kind === 0) {
          D = Math.exp(Math.log(0.5) + (Math.log(6) - Math.log(0.5)) * y);
          v = Math.max(9.65 - 10.3 * Math.exp(-0.6 * D), 0.6);
          const x = D * lambda;
          weight = Math.pow(x * Math.exp(1 - x), 0.15);
        } else {
          D = 3 + 11 * y * y;
          v = 0.6 + 0.9 * B[i * 4 + 2];
          weight = 1;
        }
        if (A[i * 4 + 3] >= density * weight) continue;
        const s = kind === 1 ? snowBox : 1;
        const H = shape.height * s;
        const area = (shape.radius * 2 * s) ** 2; // m²
        const flux = ((v / H) * 0.5236 * D ** 3) / area; // mm³ per second per m² of ground
        if (kind === 0) rain += flux;
        else snow += flux;
      }
      return { rain, snow };
    };
    const n = layer(this.seedSets.near[0], this.seedSets.near[1], this.count, NEAR);
    const f = layer(this.seedSets.far[0], this.seedSets.far[1], Math.ceil(this.count / 3), FAR);
    Object.assign(this.calib, { nearRain: n.rain, nearSnow: n.snow, farRain: f.rain, farSnow: f.snow });
  }

  /**
   * Write this frame's landings into the water grid (additively): every drop and flake that
   * reached the ground puts its share of water exactly where it landed.
   */
  renderImpacts(renderer: THREE.WebGLRenderer, target: THREE.WebGLRenderTarget, dt: number, domain: { x: number; z: number; size: number; cells: number }) {
    if (!this.fall.active) return;
    this.calibrate();
    const k = this.calib;
    // mm³ of real water per mm³ simulated: (target mm/s × 1e6 mm³ per mm·m²) / (simulated mm³/s per m²)
    const w = (rate: number, flux: number) => (flux > 0 ? ((rate / 3600) * 1e6) / flux : 0);
    ((this.near.impacts!.material.uniforms.uWeight.value) as THREE.Vector2).set(w(this.fall.rain, k.nearRain), w(this.fall.snow, k.nearSnow));
    ((this.far.impacts!.material.uniforms.uWeight.value) as THREE.Vector2).set(w(this.fall.rain, k.farRain), w(this.fall.snow, k.farSnow));
    this.impactCommon.uFrameDt.value = dt;
    (this.impactCommon.uDomain.value as THREE.Vector4).set(domain.x, domain.z, domain.size, domain.cells);
    const prev = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(target);
    renderer.render(this.impactScene, this.impactCam);
    renderer.setRenderTarget(prev);
    renderer.autoClear = autoClear;
  }
}
