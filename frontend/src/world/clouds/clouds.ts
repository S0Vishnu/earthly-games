/**
 * Volumetric clouds.
 *
 * Every frame, a low-resolution pass raymarches the cloud layers for each pixel's view
 * ray through a curved (Earth-radius) shell:
 *
 * - low layer: cumulus to stratus, or towering cumulonimbus in a storm, its base set by
 *   the temperature–dew-point spread and its shape by the weather (convective energy,
 *   showers);
 * - mid layer: altocumulus/altostratus at ~3.6–4.6 km;
 * - high layer: thin, fibrous cirrus at ~8.6–9.8 km, stretched along the wind, with
 *   the 22° halo round the sun;
 * - shower cells (see weather/cells.ts): taller heaps over their rain cores, with an
 *   anvil spreading at the top of a storm;
 * - rain shafts under raining clouds and cells, slanted by the wind, showing a
 *   rainbow where sunlit rain lies opposite the sun.
 *
 * Every layer is volumetric. A small panorama of the same clouds feeds reflections.
 *
 * Light: Beer–Lambert extinction, a short march toward the sun (or moon) for
 * self-shadowing, a two-lobe phase function (bright silver linings), approximate
 * multiple scattering, the "powder" darkening of cloud edges, and sky/ground ambient.
 * Clouds high up stay lit after sunset, as they do for real.
 *
 * Each frame jitters the rays and blends with the previous result (reprojected for
 * camera rotation), so a ¼–½-resolution march converges to a smooth full image.
 * The result is drawn into the sky only (depth = far plane), before rain, so rain
 * falls in front of the clouds. A second small pass renders cloud shadows for the
 * ground around the camera.
 */
import * as THREE from 'three';
import type { WeatherSystem } from '../../weather/system';
import { smoothstep } from '../../weather/state';
import type { SkySystem } from '../sky';
import type { SkyState } from '../sun';
import type { Quality } from '../renderer';
import { makeCloudNoise, type CloudNoise } from './noise';
import { cloudShadow } from './shadow';
import { MAX_CELLS } from '../../weather/cells';

const PRESETS: Record<Quality, { scale: number; steps: number; lightSteps: number }> = {
  low: { scale: 0.25, steps: 36, lightSteps: 4 },
  balanced: { scale: 0.5, steps: 52, lightSteps: 5 },
  high: { scale: 0.67, steps: 72, lightSteps: 6 },
};

const SHADOW_SIZE_M = 8000;
const SHADOW_RES = 256;
/** The reflection panorama: whole sky, re-rendered every few frames. */
const PANO_W = 256;
const PANO_H = 80;
const PANO_EVERY = 20;

/** Rain extinction for a rate in mm/h: ~0.25·R^0.63 per km, exaggerated a little so distant shafts read. */
const rainSigma = (mmh: number) => (mmh > 0.05 ? 0.00025 * Math.pow(mmh, 0.63) * 1.2 : 0);

/** Cloud density and coverage, shared by the march and the shadow pass. */
const DENSITY_GLSL = /* glsl */ `
precision highp sampler3D;
uniform sampler3D uShape;
uniform sampler3D uDetail;
uniform sampler2D uWeatherTex;
uniform float uLowBase;
uniform float uLowTop;
uniform float uMidBase;
uniform float uMidTop;
uniform float uLowT;     // coverage thresholds on the weather signal
uniform float uMidT;
uniform float uType;     // 0 stratiform .. 1 convective
uniform vec2 uDrift;     // wind drift of the cloud field, m
uniform float uEvolve;   // slow boil of the shapes
uniform float uSigma;    // extinction per unit density, 1/m
uniform float uMidSigma;
uniform float uLowThick; // depth of the ordinary low layer (shower towers may reach up to uLowTop)
uniform vec4 uCells[ 6 ];  // shower cells: x, z, rain-core radius (m), strength 0..1
uniform vec4 uCellsB[ 6 ]; // tower top (m), rain extinction at full strength (1/m), -, -
uniform int uCellCount;
uniform float uHighBase;
uniform float uHighTop;
uniform float uHighT;
uniform float uHighSigma;
uniform vec2 uWindDir;   // downwind unit vector (x, z)

float remap( float x, float a, float b, float c, float d ) { return c + ( x - a ) / ( b - a ) * ( d - c ); }
// how much fine detail to carve at the current sample: far away it would only alias into streaks
float gDetail = 1.0;

// where clouds are: patterns a few km across, so the sky you can see matches the reported cover.
// Each scale is turned to its own angle and the coordinates are warped, so the tiling of the
// noise never lines up into a visible grid across 40 km of sky.
const mat2 ROT_A = mat2( 0.8253, 0.5646, -0.5646, 0.8253 );   // 34.4 degrees
const mat2 ROT_B = mat2( -0.3299, 0.9440, -0.9440, -0.3299 ); // 109.3 degrees
float weatherAt( vec2 xz ) {
  vec2 warp = ( texture( uWeatherTex, xz / 61000.0 + vec2( 0.13, 0.58 ) ).rg - 0.5 ) * 9000.0;
  vec2 q = xz + warp;
  float a = texture( uWeatherTex, ( ROT_A * q ) / 12700.0 ).r;
  float b = texture( uWeatherTex, ( ROT_B * q ) / 3900.0 + vec2( 0.37, 0.71 ) ).g;
  return a * 0.65 + b * 0.35;
}
// a broad ramp into each cell: edges only let the strongest noise through, so the 3D noise shapes them
float coverAt( vec2 xz, float T ) { return smoothstep( T - 0.02, T + 0.18, weatherAt( xz ) ); }

float lowDensity( vec3 p, float h, bool detail ) {
  if ( h <= uLowBase || h >= uLowTop ) return 0.0;
  float hf = ( h - uLowBase ) / uLowThick;
  vec2 xz = p.xz - uDrift * ( 1.0 + 0.25 * min( hf, 1.0 ) ); // tops ride faster wind: towers lean downwind
  float cov = 0.0;
  float prof = 0.0;
  if ( hf < 1.0 ) {
    // bulge the cloud sides in and out with height: without this the 2D coverage map
    // extrudes straight up into vertical walls
    // (only in the main march: lighting and shadows don't need the fine silhouette)
    vec2 bulge = detail ? ( texture( uShape, vec3( xz / 1900.0, h / 650.0 + 0.31 ) ).gb - 0.5 ) * 1100.0 : vec2( 0.0 );
    // heaps are domes: only the strongest cores of a cell reach the upper part of the layer
    cov = coverAt( xz + bulge, uLowT ) * clamp( 1.0 - uType * 1.1 * hf * hf, 0.0, 1.0 );
    // flat base; stratus keeps a flat top, cumulus rounds and billows
    prof = smoothstep( 0.0, mix( 0.14, 0.06, uType ), hf ) * ( 1.0 - smoothstep( mix( 0.6, 0.2, uType ), 1.0, hf ) );
  }
  // shower cells: a taller heap over each rain core; a storm spreads into an anvil at the top
  float cc = 0.0;
  float profC = 0.0;
  float hc = 0.0;
  float cellWarp = ( detail && uCellCount > 0 ) ? texture( uShape, vec3( p.xz / 2300.0, h / 700.0 + 0.57 ) ).g - 0.5 : 0.0;
  for ( int i = 0; i < 6; i ++ ) {
    if ( i >= uCellCount ) break;
    vec4 cell = uCells[ i ];
    float top = uCellsB[ i ].x;
    float hci = ( h - uLowBase ) / ( top - uLowBase );
    if ( hci >= 1.0 ) continue;
    float d = length( p.xz - cell.xy ) + cellWarp * cell.z * 0.5;
    if ( d > cell.z * 2.8 ) continue;
    // a dome: widest at the base, narrowing toward a rounded top
    float rH = cell.z * 1.3 * sqrt( max( 1.0 - hci * hci, 0.0 ) );
    float dome = ( 1.0 - smoothstep( rH * 0.25, rH, d ) ) * ( 1.0 - smoothstep( 0.7, 1.0, hci ) );
    float anvil = step( 6500.0, top ) * smoothstep( 0.8, 0.9, hci ) * ( 1.0 - smoothstep( 0.95, 1.0, hci ) )
                * ( 1.0 - smoothstep( cell.z * 1.2, cell.z * 2.8, d ) );
    float v = cell.w * max( dome, anvil );
    if ( v > cc ) {
      cc = v;
      hc = hci;
      profC = smoothstep( 0.0, 0.04, hci ) * ( 1.0 - smoothstep( 0.8, 1.0, hci ) );
    }
  }
  if ( cov <= 0.01 && cc <= 0.01 ) return 0.0;
  // clouds spread sideways: the noise is stretched horizontally, a lot for stratus sheets,
  // less for heaped cumulus (which are still wider than they are tall)
  float scale = mix( 4600.0, 2600.0, uType );
  float wide = mix( 3.0, 1.6, uType );
  vec4 n = texture( uShape, vec3( xz / ( scale * wide ), h / scale + uEvolve ) );
  float fbm = n.g * 0.625 + n.b * 0.25 + n.a * 0.125;
  float body = smoothstep( 0.3, 0.85, remap( n.r, fbm - 1.0, 1.0, 0.0, 1.0 ) ); // more contrast: distinct heaps
  // even fully "covered" ground breaks into separate heaps when the air is convective;
  // a stratus deck (type 0) stays continuous
  float c1 = cov > 0.01 ? clamp( remap( body * prof, 1.0 - cov * mix( 0.97, 0.3, uType ), 1.0, 0.0, 1.0 ), 0.0, 1.0 ) * cov : 0.0;
  float c2 = cc > 0.01 ? clamp( remap( body * profC, 1.0 - cc * 0.55, 1.0, 0.0, 1.0 ), 0.0, 1.0 ) * cc : 0.0;
  float c = max( c1, c2 );
  float hfm = c2 > c1 ? hc : min( hf, 1.0 );
  // real clouds are dense inside with sharp edges and clear air between, not a thin spread haze
  if ( c <= 0.0 || !detail ) return smoothstep( 0.0, 0.2, c );
  vec3 dn = texture( uDetail, vec3( xz / 480.0, h / 300.0 ) + uEvolve * 2.0 ).rgb;
  float dfbm = dn.r * 0.625 + dn.g * 0.25 + dn.b * 0.125;
  float m = mix( dfbm, 1.0 - dfbm, clamp( hfm * 5.0, 0.0, 1.0 ) ); // wispy base, cauliflower top
  return smoothstep( 0.0, 0.2, remap( c, m * 0.45 * gDetail, 1.0, 0.0, 1.0 ) );
}

float midDensity( vec3 p, float h, bool detail ) {
  float hf = ( h - uMidBase ) / ( uMidTop - uMidBase );
  if ( hf <= 0.0 || hf >= 1.0 ) return 0.0;
  vec2 xz = p.xz - uDrift * 1.6 + vec2( 9100.0, -4300.0 );
  float cov = coverAt( xz, uMidT );
  if ( cov <= 0.01 ) return 0.0;
  vec4 n = texture( uShape, vec3( xz / 3600.0, h / 1800.0 + uEvolve * 0.7 + 0.5 ) );
  float fbm = n.g * 0.625 + n.b * 0.25 + n.a * 0.125;
  float body = remap( n.r, fbm - 1.0, 1.0, 0.0, 1.0 );
  float prof = smoothstep( 0.0, 0.25, hf ) * ( 1.0 - smoothstep( 0.55, 1.0, hf ) );
  float c = clamp( remap( body * prof, 1.0 - cov, 1.0, 0.0, 1.0 ), 0.0, 1.0 ) * cov;
  if ( c <= 0.0 || !detail ) return c;
  float d = texture( uDetail, vec3( xz, h ) / 420.0 ).r;
  return clamp( remap( c, d * 0.4 * gDetail, 1.0, 0.0, 1.0 ), 0.0, 1.0 );
}

// cirrus: thin ice cloud in patches and fibres stretched far along the wind,
// sheared with height into hooked fall streaks
float highDensity( vec3 p, float h ) {
  float hf = ( h - uHighBase ) / ( uHighTop - uHighBase );
  if ( hf <= 0.0 || hf >= 1.0 ) return 0.0;
  vec2 xz = p.xz - uDrift * 2.5;
  vec2 uv = vec2( dot( xz, uWindDir ), dot( xz, vec2( -uWindDir.y, uWindDir.x ) ) );
  vec2 warp = ( texture( uWeatherTex, uv / vec2( 70000.0, 41000.0 ) + 0.61 ).rg - 0.5 ) * vec2( 6000.0, 9000.0 );
  vec2 w = uv + warp;
  float n = texture( uWeatherTex, w / vec2( 33000.0, 9700.0 ) ).r * 0.6
          + texture( uWeatherTex, ( ROT_A * w ) / vec2( 8300.0, 4100.0 ) + 0.3 ).g * 0.4;
  float cov = smoothstep( uHighT, uHighT + 0.18, n );
  if ( cov <= 0.01 ) return 0.0;
  vec3 dn = texture( uDetail, vec3( ( w.x + ( h - uHighBase ) * 2.0 ) / 3300.0, w.y / 410.0, h / 600.0 ) ).rgb;
  float fib = dn.r * 0.6 + dn.g * 0.3 + dn.b * 0.1;
  float prof = smoothstep( 0.0, 0.35, hf ) * ( 1.0 - smoothstep( 0.6, 1.0, hf ) );
  return clamp( remap( fib * prof, 1.0 - cov * 0.85, 1.0, 0.0, 1.0 ), 0.0, 1.0 ) * cov;
}
`;

const MARCH_FRAG = /* glsl */ `
${DENSITY_GLSL}
uniform sampler2D uHistory;
uniform mat4 uProjInv;
uniform mat4 uViewInv;
uniform mat4 uPrevVP;
uniform vec3 uCamPos;
uniform vec2 uRes;
uniform float uFrame;
uniform float uHistoryValid;
uniform float uSteps;
uniform float uLightSteps;
uniform vec3 uKeyDir;    // sun, or the moon at night
uniform vec3 uKeyLight;  // its light above the clouds
uniform float uKeyAlt;   // its altitude, degrees
uniform vec3 uAmbTop;
uniform vec3 uAmbBottom;
uniform float uVis;
uniform float uFogSky;
uniform float uHorizon;
uniform float uAirRay;  // clear air's extinction at the ground, molecules (scale height 8 km), 1/m
uniform float uAirMie;  // and haze (scale height 1.2 km)
uniform float uFogExt;  // the weather's fog near the ground, 1/m
uniform float uHighCover;
uniform float uRainWide;  // extinction of widespread rain under the cloud deck, 1/m
uniform vec2 uRainShear;
uniform sampler2D uShadowMap; // sunlight getting through the clouds, around the camera
uniform vec4 uShadowParams;   // its centre x, z, size, and the shade beyond it
uniform float uLowCover;
uniform float uMidCover;
uniform vec2 uDriftDelta; // how far the wind moved the clouds since last frame, m
uniform float uHistoryBlend;
uniform float uHistoryScale; // the eye's adaptation since last frame (the light is pre-exposed)
uniform vec3 uFlashPos;   // lightning inside or under the cloud
uniform float uFlashI;    // its brightness now
varying vec2 vUv;

const float RE = 6371000.0;
// distance to the cloud this ray mostly sees (for finding it again in last frame's image)
float gDepth = 0.0;

// The Earth's centre is straight below the camera. Everything is written to avoid
// subtracting squares of the Earth's radius, which 32-bit floats get wrong by hundreds of metres.
float altitude( vec3 p ) {
  vec2 d = p.xz - uCamPos.xz;
  float d2 = dot( d, d );
  float Y = RE + p.y;
  return p.y + d2 / ( sqrt( d2 + Y * Y ) + Y ); // = |p − centre| − RE, without cancellation
}
// distance along the ray to the shell at height H above the ground (the camera is below it)
float exitT( vec3 ro, vec3 rd, float H ) {
  float rc = RE + ro.y;
  float b = rc * rd.y;
  float k = ( H - ro.y ) * ( 2.0 * RE + H + ro.y ); // r² − |oc|², > 0 inside
  float s = sqrt( b * b + k );
  return b >= 0.0 ? k / ( b + s ) : s - b;
}
// Henyey–Greenstein, normalised so isotropic scattering = 1
float hg( float c, float g ) { float g2 = g * g; return ( 1.0 - g2 ) / pow( max( 1.0 + g2 - 2.0 * g * c, 1e-4 ), 1.5 ); }
// sunlight still reaches clouds high up a little after sunset (the horizon dips ~1.8° at 3 km)
float keyVisible( float h ) { return smoothstep( -0.8, 0.4, uKeyAlt + degrees( sqrt( 2.0 * max( h, 0.0 ) / RE ) ) ); }

// how much of a cloud at this distance the air hides (fading it into the sky behind, which
// already holds the air's own light): molecules and haze thin out with height, fog stays low
float haze( float dist, vec3 rd ) {
  float mu = max( rd.y, 1e-3 );
  float odR = uAirRay * 8000.0 * ( 1.0 - exp( -dist * mu / 8000.0 ) ) / mu;
  float odM = uAirMie * 1200.0 * ( 1.0 - exp( -dist * mu / 1200.0 ) ) / mu;
  float odF = uFogExt * min( dist, 300.0 / mu );
  float f = 1.0 - exp( -( odR + odM + odF ) );
  float hz = 1.0 - smoothstep( -0.03, 0.2, rd.y );
  f = max( f, hz * hz * hz * uHorizon );
  return max( f, uFogSky );
}

float lightOD( vec3 p, int layer ) {
  float od = 0.0;
  float ds = 70.0;
  vec3 q = p;
  for ( int j = 0; j < 8; j ++ ) {
    if ( float( j ) >= uLightSteps ) break;
    q += uKeyDir * ds;
    float hq = altitude( q );
    od += ( layer == 0 ? lowDensity( q, hq, false ) : midDensity( q, hq, false ) ) * ds;
    ds *= 1.8;
  }
  // light diffuses through cloud far better than a straight beam would: soften the optical depth
  return od * ( layer == 0 ? uSigma : uMidSigma ) * 0.45;
}

vec4 marchLayer( int layer, vec3 ro, vec3 rd, float t0, float t1, float jit, float cosK ) {
  t1 = min( t1, t0 + 40000.0 );
  if ( t1 <= t0 || t0 > 90000.0 ) return vec4( 0.0, 0.0, 0.0, 1.0 );
  float steps = layer == 0 ? uSteps : max( 12.0, uSteps * 0.35 );
  // never step further than the cloud cells are wide (grazing rays would alias into streaks);
  // whatever lies beyond is far enough to be lost in the haze
  float dt = min( ( t1 - t0 ) / steps, layer == 0 ? 260.0 : 400.0 );
  float t = t0 + dt * jit;
  float T = 1.0;
  vec3 L = vec3( 0.0 );
  float tw = 0.0;
  float wsum = 0.0;
  float sig = layer == 0 ? uSigma : uMidSigma;
  float base = layer == 0 ? uLowBase : uMidBase;
  float top = layer == 0 ? uLowBase + uLowThick : uMidTop;
  for ( int i = 0; i < 96; i ++ ) {
    if ( float( i ) >= steps || T < 0.02 ) break;
    vec3 p = ro + rd * t;
    float h = altitude( p );
    gDetail = 1.0 - smoothstep( 2000.0, 8000.0, t );
    float dens = layer == 0 ? lowDensity( p, h, true ) : midDensity( p, h, true );
    if ( dens > 0.002 ) {
      float sigma = dens * sig;
      float od = lightOD( p, layer );
      // multiple scattering, approximated by octaves of ever softer, wider light (Wrenninge)
      float ms = 0.0;
      float a = 1.0, b = 1.0, c = 1.0;
      for ( int k = 0; k < 3; k ++ ) {
        ms += a * mix( hg( cosK, 0.8 * c ), hg( cosK, -0.25 * c ), 0.3 ) * exp( -od * b );
        a *= 0.55; b *= 0.25; c *= 0.5;
      }
      // "powder": thin edges facing you look darker, except against the light
      float powder = mix( 1.0 - exp( -sigma * 150.0 ), 1.0, 0.5 + 0.5 * cosK );
      float hf = clamp( ( h - base ) / ( top - base ), 0.0, 1.0 );
      vec3 Ls = uKeyLight * ms * powder * keyVisible( h ) + mix( uAmbBottom, uAmbTop, hf );
      // a lightning flash lights the cloud around it from within
      if ( uFlashI > 0.001 ) {
        vec3 fd = ( p - uFlashPos ) / 1500.0;
        Ls += vec3( 0.8, 0.85, 1.0 ) * uFlashI * 7.0 / ( 1.0 + dot( fd, fd ) );
      }
      float Tr = exp( -sigma * dt );
      float w = T * ( 1.0 - Tr );
      L += w * Ls;
      tw += t * w;
      wsum += w;
      T *= Tr;
    }
    t += dt;
  }
  if ( wsum > 1e-4 && gDepth == 0.0 ) gDepth = tw / wsum;
  float f = haze( wsum > 1e-4 ? tw / wsum : t0, rd );
  return vec4( L * ( 1.0 - f ), 1.0 - ( 1.0 - T ) * ( 1.0 - f ) );
}

vec4 marchHigh( vec3 ro, vec3 rd, float jit, float cosK ) {
  if ( uHighCover < 0.01 ) return vec4( 0.0, 0.0, 0.0, 1.0 );
  float t0 = exitT( ro, rd, uHighBase );
  float t1 = min( exitT( ro, rd, uHighTop ), t0 + 30000.0 );
  if ( t0 > 160000.0 ) return vec4( 0.0, 0.0, 0.0, 1.0 );
  float dt = ( t1 - t0 ) / 10.0;
  float t = t0 + dt * jit;
  // ice crystals scatter mostly forward, and refract the 22 degree (and faint 46) halo, red on the inside
  float ang = degrees( acos( clamp( cosK, -1.0, 1.0 ) ) );
  float halo = exp( -pow( ( ang - 22.2 ) / 0.8, 2.0 ) ) * 0.5 + exp( -pow( ( ang - 46.0 ) / 1.2, 2.0 ) ) * 0.08;
  vec3 haloCol = mix( vec3( 1.25, 0.8, 0.55 ), vec3( 0.85, 0.95, 1.2 ), smoothstep( 21.6, 23.2, ang ) );
  vec3 lit = uKeyLight * ( 0.2 + 0.35 * hg( cosK, 0.75 ) + halo * haloCol );
  float T = 1.0;
  vec3 L = vec3( 0.0 );
  for ( int i = 0; i < 10; i ++ ) {
    vec3 p = ro + rd * t;
    float h = altitude( p );
    float d = highDensity( p, h );
    if ( d > 0.002 ) {
      float Tr = exp( -d * uHighSigma * dt );
      L += T * ( 1.0 - Tr ) * ( lit * keyVisible( h ) + uAmbTop * 0.9 );
      T *= Tr;
    }
    t += dt;
  }
  float f = haze( t0, rd );
  return vec4( L * ( 1.0 - f ), 1.0 - ( 1.0 - T ) * ( 1.0 - f ) );
}

// rain at a point: widespread rain under the deck, plus the shower cells' cores, each
// shifted downwind by how far the drops drifted since leaving the cloud base
float rainAt( vec3 p, float h ) {
  vec2 sh = uRainShear * ( uLowBase - h );
  float r = 0.0;
  if ( uRainWide > 0.0 ) r += uRainWide * smoothstep( 0.5, 0.85, coverAt( p.xz - uDrift - sh, uLowT ) );
  for ( int i = 0; i < 6; i ++ ) {
    if ( i >= uCellCount ) break;
    vec4 cell = uCells[ i ];
    float d = length( p.xz - sh - cell.xy );
    r += uCellsB[ i ].y * cell.w * ( 1.0 - smoothstep( cell.z * 0.35, cell.z, d ) );
  }
  return r * ( 1.0 - 0.5 * smoothstep( 0.7, 1.0, h / uLowBase ) ); // still forming just under the base
}

float sunThrough( vec2 xz ) {
  vec2 uv = ( xz - uShadowParams.xy ) / uShadowParams.z + 0.5;
  float edge = 1.0 - smoothstep( 0.4, 0.5, max( abs( uv.x - 0.5 ), abs( uv.y - 0.5 ) ) );
  return mix( uShadowParams.w, texture( uShadowMap, uv ).r, edge );
}

vec3 spectrum( float x ) { // 0 violet .. 1 red
  x = clamp( x, 0.0, 1.0 );
  return vec3(
    smoothstep( 0.45, 0.85, x ) + 0.35 * ( 1.0 - smoothstep( 0.0, 0.18, x ) ),
    smoothstep( 0.15, 0.45, x ) * ( 1.0 - smoothstep( 0.62, 0.9, x ) ),
    1.0 - smoothstep( 0.2, 0.5, x ) );
}

// sunlight refracted back out of raindrops, by angle from the point opposite the sun (degrees)
vec3 rainbow( float th ) {
  // primary: violet at ~40.6, red at ~42.4
  float p = ( th - 40.6 ) / 1.8;
  vec3 c = spectrum( p ) * smoothstep( -0.3, 0.05, p ) * ( 1.0 - smoothstep( 0.9, 1.3, p ) );
  // secondary: fainter, colours reversed, red at ~50.4, violet at ~53.6
  float s = ( th - 50.4 ) / 3.2;
  c += 0.43 * spectrum( 1.0 - s ) * smoothstep( -0.2, 0.05, s ) * ( 1.0 - smoothstep( 0.9, 1.2, s ) );
  // rain glows brighter inside the primary; between the bows (Alexander's band) it stays darker
  c += vec3( 0.14 ) * ( 1.0 - smoothstep( 20.0, 41.0, th ) );
  return c;
}

vec4 rainShafts( vec3 ro, vec3 rd, float tBase, float jit, float cosK ) {
  if ( uRainWide <= 0.0 && uCellCount == 0 ) return vec4( 0.0, 0.0, 0.0, 1.0 );
  float t0 = 25.0;
  float t1 = min( tBase, 20000.0 ); // further out the haze has it anyway
  if ( t1 <= t0 ) return vec4( 0.0, 0.0, 0.0, 1.0 );
  // steps spaced geometrically: rain right around you and shafts far away both get samples
  float lr = log( t1 / t0 );
  float anti = degrees( acos( clamp( -cosK, -1.0, 1.0 ) ) );
  vec3 sunPart = uKeyLight * ( 0.2 * hg( cosK, 0.7 ) + 0.28 * rainbow( anti ) ) * keyVisible( 0.0 );
  vec3 skyPart = uAmbBottom * 1.3;
  float T = 1.0;
  vec3 L = vec3( 0.0 );
  float tw = 0.0, wsum = 0.0;
  for ( int i = 0; i < 28; i ++ ) {
    float t = t0 * exp( lr * ( float( i ) + jit ) / 28.0 );
    float dt = t * lr / 28.0;
    vec3 p = ro + rd * t;
    float h = altitude( p );
    if ( h > uLowBase || h < 0.0 ) continue;
    float sig = rainAt( p, h );
    if ( sig <= 0.0 ) continue;
    float Tr = exp( -sig * dt );
    float w = T * ( 1.0 - Tr );
    L += w * ( skyPart + sunPart * sunThrough( p.xz ) );
    tw += t * w;
    wsum += w;
    T *= Tr;
  }
  float f = haze( wsum > 1e-4 ? tw / wsum : t0, rd );
  return vec4( L * ( 1.0 - f ), 1.0 - ( 1.0 - T ) * ( 1.0 - f ) );
}

vec2 halton( float i ) {
  vec2 r = vec2( 0.0 );
  vec2 f = vec2( 0.5, 1.0 / 3.0 );
  vec2 n = vec2( i );
  for ( int k = 0; k < 4; k ++ ) {
    r += f * mod( n, vec2( 2.0, 3.0 ) );
    n = floor( n / vec2( 2.0, 3.0 ) );
    f /= vec2( 2.0, 3.0 );
  }
  return r;
}

vec4 over( vec4 front, vec4 back ) { return vec4( front.rgb + front.a * back.rgb, front.a * back.a ); }

vec3 rayDir( vec2 uv ) {
  vec4 v = uProjInv * vec4( uv * 2.0 - 1.0, 1.0, 1.0 );
  return normalize( ( uViewInv * vec4( v.xyz / v.w, 0.0 ) ).xyz );
}

void main() {
#ifdef PANORAMA
  // the whole sky above the horizon (and a little below), for reflections: azimuth across, elevation up
  float az = ( vUv.x - 0.5 ) * 6.2831853;
  float el = vUv.y * 1.6707963 - 0.1;
  vec3 rd = vec3( sin( az ) * cos( el ), sin( el ), -cos( az ) * cos( el ) );
  vec3 rdC = rd;
  float jit = 0.5;
#else
  // this frame's sample is jittered inside the pixel; the history lookup is not
  vec3 rd = rayDir( vUv + ( halton( mod( uFrame, 16.0 ) + 1.0 ) - 0.5 ) / uRes );
  vec3 rdC = rayDir( vUv );
  float jit = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) + uFrame * 0.618034 );
#endif
  vec3 ro = uCamPos;

  vec4 cur = vec4( 0.0, 0.0, 0.0, 1.0 );
  if ( rd.y > -0.06 ) {
    float cosK = dot( rd, uKeyDir );
    float tBase = exitT( ro, rd, uLowBase );
    vec4 low = vec4( 0.0, 0.0, 0.0, 1.0 );
    if ( uLowCover > 0.005 || uCellCount > 0 ) low = marchLayer( 0, ro, rd, tBase, exitT( ro, rd, uLowTop ), jit, cosK );
    vec4 acc = marchHigh( ro, rd, jit, cosK );
    if ( uMidCover > 0.005 ) acc = over( marchLayer( 1, ro, rd, exitT( ro, rd, uMidBase ), exitT( ro, rd, uMidTop ), jit, cosK ), acc );
    acc = over( low, acc );
    acc = over( rainShafts( ro, rd, tBase, jit, cosK ), acc );
    cur = acc;
  }

#ifndef PANORAMA
  // blend with last frame's result for the same piece of cloud: where it was last frame
  // (it has drifted with the wind since), as the camera saw it then
  float tRep = gDepth > 0.0 ? gDepth : ( rdC.y > 0.0 ? exitT( ro, rdC, uLowBase ) : 20000.0 );
  tRep = clamp( tRep, 500.0, 80000.0 );
  vec3 wasAt = ro + rdC * tRep - vec3( uDriftDelta.x, 0.0, uDriftDelta.y );
  vec4 prev = uPrevVP * vec4( wasAt, 1.0 );
  vec2 puv = prev.xy / prev.w * 0.5 + 0.5;
  if ( uHistoryValid > 0.5 && prev.w > 0.0 && all( greaterThan( puv, vec2( 0.0 ) ) ) && all( lessThan( puv, vec2( 1.0 ) ) ) ) {
    // keep history close to what this frame sees, so nothing old can smear into trails
    vec4 hist = texture( uHistory, puv );
    hist.rgb *= uHistoryScale;
    vec4 spread = vec4( vec3( 0.6 + 0.9 * max( max( cur.r, cur.g ), cur.b ) ), 0.55 );
    hist = clamp( hist, cur - spread, cur + spread );
    cur = mix( cur, hist, uHistoryBlend );
  }
#endif
  gl_FragColor = cur;
}`;

const SHADOW_FRAG = /* glsl */ `
${DENSITY_GLSL}
uniform vec2 uShadowCentre;
uniform float uShadowSize;
uniform vec3 uSunDirS;
varying vec2 vUv;
void main() {
  vec3 ro = vec3( uShadowCentre.x + ( vUv.x - 0.5 ) * uShadowSize, 0.0, uShadowCentre.y + ( vUv.y - 0.5 ) * uShadowSize );
  float od = 0.0;
  float t0 = uLowBase / uSunDirS.y;
  float dt = ( uLowTop / uSunDirS.y - t0 ) / 12.0;
  for ( int i = 0; i < 12; i ++ ) {
    vec3 p = ro + uSunDirS * ( t0 + ( float( i ) + 0.5 ) * dt );
    od += lowDensity( p, p.y, false ) * dt;
  }
  od *= uSigma;
  float m0 = uMidBase / uSunDirS.y;
  float mdt = ( uMidTop / uSunDirS.y - m0 ) / 5.0;
  float mod2 = 0.0;
  for ( int i = 0; i < 5; i ++ ) {
    vec3 p = ro + uSunDirS * ( m0 + ( float( i ) + 0.5 ) * mdt );
    mod2 += midDensity( p, p.y, false ) * mdt;
  }
  od += mod2 * uMidSigma;
  // light scattered forward through a cloud keeps some brightness even in its shadow
  gl_FragColor = vec4( mix( exp( -od ), 1.0, 0.0 ) * 0.92 + 0.08 * exp( -od * 0.25 ), 0.0, 0.0, 1.0 );
}`;

const QUAD_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

/** Draws the clouds into the sky only: at the far plane, so anything nearer (terrain, rain) stays in front. */
const COMPOSITE_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 1.0, 1.0 ); }`;
const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D uClouds;
varying vec2 vUv;
void main() { gl_FragColor = texture( uClouds, vUv ); }`;

type U = { value: unknown };

function target(w: number, h: number, type: THREE.TextureDataType = THREE.HalfFloatType) {
  return new THREE.WebGLRenderTarget(w, h, {
    type,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
  });
}

export class CloudSystem {
  /** Add to the scene: draws the clouds into the sky. */
  readonly composite: THREE.Mesh;
  private noise: CloudNoise;
  private uniforms: Record<string, U>;
  private marchMat: THREE.ShaderMaterial;
  private panoMat: THREE.ShaderMaterial;
  private panoRT: THREE.WebGLRenderTarget;
  private shadowMat: THREE.ShaderMaterial;
  private quadScene = new THREE.Scene();
  private quad: THREE.Mesh;
  private quadCam = new THREE.Camera();
  private history: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private shadowRT: THREE.WebGLRenderTarget;
  private compositeMat: THREE.ShaderMaterial;
  private quality: Quality = 'balanced';
  private frame = 0;
  private prevVP = new THREE.Matrix4();
  private historyValid = false;
  private evolve = 0;
  private size = new THREE.Vector2();

  constructor(private renderer: THREE.WebGLRenderer) {
    this.noise = makeCloudNoise(renderer);
    this.history = [target(4, 4), target(4, 4)];
    this.shadowRT = target(SHADOW_RES, SHADOW_RES, THREE.UnsignedByteType);
    this.panoRT = target(PANO_W, PANO_H);
    this.panoRT.texture.wrapS = THREE.RepeatWrapping;
    cloudShadow.map.value = this.shadowRT.texture;

    this.uniforms = {
      uShape: { value: this.noise.shape },
      uDetail: { value: this.noise.detail },
      uWeatherTex: { value: this.noise.weather },
      uLowBase: { value: 1500 },
      uLowTop: { value: 2500 },
      uMidBase: { value: 3600 },
      uMidTop: { value: 4600 },
      uLowT: { value: 0.6 },
      uMidT: { value: 2 },
      uType: { value: 0.5 },
      uDrift: { value: new THREE.Vector2() },
      uEvolve: { value: 0 },
      uSigma: { value: 0.02 },
      uMidSigma: { value: 0.008 },
      uHistory: { value: null },
      uProjInv: { value: new THREE.Matrix4() },
      uViewInv: { value: new THREE.Matrix4() },
      uPrevVP: { value: this.prevVP },
      uCamPos: { value: new THREE.Vector3() },
      uRes: { value: new THREE.Vector2(1, 1) },
      uFrame: { value: 0 },
      uHistoryValid: { value: 0 },
      uSteps: { value: PRESETS.balanced.steps },
      uLightSteps: { value: PRESETS.balanced.lightSteps },
      uKeyDir: { value: new THREE.Vector3(0, 1, 0) },
      uKeyLight: { value: new THREE.Color() },
      uKeyAlt: { value: 0 },
      uAmbTop: { value: new THREE.Color() },
      uAmbBottom: { value: new THREE.Color() },
      uVis: { value: 24000 },
      uAirRay: { value: 1.36e-5 },
      uAirMie: { value: 1e-4 },
      uFogExt: { value: 0 },
      uFogSky: { value: 0 },
      uHorizon: { value: 1 },
      uHighBase: { value: 8600 },
      uHighTop: { value: 9800 },
      uHighT: { value: 2 },
      uHighSigma: { value: 0.0015 },
      uHighCover: { value: 0 },
      uWindDir: { value: new THREE.Vector2(1, 0) },
      uRainWide: { value: 0 },
      uLowThick: { value: 1000 },
      uCells: { value: Array.from({ length: MAX_CELLS }, () => new THREE.Vector4()) },
      uCellsB: { value: Array.from({ length: MAX_CELLS }, () => new THREE.Vector4()) },
      uCellCount: { value: 0 },
      uShadowMap: { value: null },
      uShadowParams: { value: cloudShadow.params.value },
      uRainShear: { value: new THREE.Vector2() },
      uLowCover: { value: 0 },
      uMidCover: { value: 0 },
      uDriftDelta: { value: new THREE.Vector2() },
      uHistoryBlend: { value: 0.9 },
      uHistoryScale: { value: 1 },
      uFlashPos: { value: new THREE.Vector3() },
      uFlashI: { value: 0 },
      uShadowCentre: { value: new THREE.Vector2() },
      uShadowSize: { value: SHADOW_SIZE_M },
      uSunDirS: { value: new THREE.Vector3(0, 1, 0) },
    };

    this.marchMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: QUAD_VERT,
      fragmentShader: MARCH_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.panoMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: QUAD_VERT,
      fragmentShader: MARCH_FRAG,
      defines: { PANORAMA: 1 },
      depthTest: false,
      depthWrite: false,
    });
    this.shadowMat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: QUAD_VERT,
      fragmentShader: SHADOW_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.marchMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    this.compositeMat = new THREE.ShaderMaterial({
      uniforms: { uClouds: { value: null } },
      vertexShader: COMPOSITE_VERT,
      fragmentShader: COMPOSITE_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      // premultiplied cloud light + background × transmittance
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.SrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      fog: false,
    });
    this.composite = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compositeMat);
    this.composite.frustumCulled = false;
    this.composite.renderOrder = -0.5; // after stars and moon, before rain
    this.composite.name = 'clouds';
  }

  /** The whole cloudy sky as a small azimuth × elevation panorama (premultiplied light, transmittance in alpha). */
  get panorama(): THREE.Texture {
    return this.panoRT.texture;
  }

  setQuality(q: Quality) {
    this.quality = q;
    this.resetHistory();
  }

  /** Forget the accumulated image (resolution or quality changed). */
  resetHistory() {
    this.historyValid = false;
  }

  /**
   * The clouds are changing faster than usual (a slider is moving): lean on the new
   * frames more for a moment so they keep up, without throwing the smooth image away.
   */
  nudge() {
    this.fastFor = 0.6;
  }
  private fastFor = 0;
  private lastExposure = 0;

  /** Lightning lighting the clouds: where, and how bright right now. */
  setFlash(pos: THREE.Vector3, intensity: number) {
    (this.uniforms.uFlashPos.value as THREE.Vector3).copy(pos);
    this.uniforms.uFlashI.value = intensity;
  }

  /** Render this frame's clouds and cloud shadows. Call before the scene render. */
  update(dt: number, camera: THREE.PerspectiveCamera, wx: WeatherSystem, sky: SkySystem, skyState: SkyState) {
    const u = this.uniforms;
    const r = this.renderer;
    const s = wx.current;
    const preset = PRESETS[this.quality];

    // --- what the weather says the clouds are ------------------------------------------
    const conv = Math.min(1, (s.cape / 1500) * 0.7 + s.showery * 0.3 * Math.min(1, s.precipRate / 0.5));
    // broken low cloud is heaped (cumulus); a full deck is a sheet (stratus) unless it is convective
    const type = Math.min(1, Math.max(conv, 0.55 * (1 - smoothstep(0.6, 0.95, s.cloudLow))));
    const storm = smoothstep(0.5, 1, conv) * smoothstep(0, 5, s.precipRate);
    const base = Math.min(3000, Math.max(150, s.cloudBase));
    // fair-weather cumulus ~0.5–1 km deep and 1–3 km across; only storms tower
    // (showers grow taller only in their own cells; the general layer stays ordinary cumulus)
    const thick = 400 + 600 * type + 500 * conv * smoothstep(0, 2, s.precipRate) + 6000 * storm;
    u.uLowBase.value = base;
    u.uLowThick.value = thick;
    // shower cells: their towers, and how hard each rains
    const field = wx.cells;
    const shear = wx.rainShear;
    const n = Math.min(MAX_CELLS, field.cells.length);
    let top = base + thick;
    const cellsA = u.uCells.value as THREE.Vector4[];
    const cellsB = u.uCellsB.value as THREE.Vector4[];
    for (let i = 0; i < MAX_CELLS; i++) {
      if (i < n) {
        const c = field.cells[i];
        cellsA[i].set(c.x, c.z, c.radius, field.strength(c));
        cellsB[i].set(Math.max(c.top, base + 300), rainSigma(field.peakRate * c.vigour), 0, 0);
        top = Math.max(top, c.top);
      } else cellsA[i].set(0, 0, 1, 0);
    }
    u.uCellCount.value = n;
    u.uLowTop.value = top;
    u.uMidBase.value = Math.max(3600, base + thick * 0.6);
    u.uMidTop.value = (u.uMidBase.value as number) + 900;
    u.uType.value = type;
    // shape noise only fills part of the covered area: ask the weather map for a little more
    u.uLowCover.value = s.cloudLow;
    u.uMidCover.value = s.cloudMid;
    u.uHighCover.value = s.cloudHigh;
    // Reported cover is how much of the sky dome an observer sees covered. Looking up at an
    // angle through a deep layer, each ray crosses several cells, so deep heaped cloud covers
    // the dome far more than the ground below it: ask the weather map for less.
    const projection = 1.1 + 0.9 * type * smoothstep(400, 2500, thick);
    u.uLowT.value = this.noise.lowThreshold(Math.pow(s.cloudLow, projection));
    u.uMidT.value = this.noise.lowThreshold(Math.pow(s.cloudMid, 1.15));
    u.uHighT.value = this.noise.highThreshold(s.cloudHigh);
    u.uSigma.value = 0.025 + 0.02 * smoothstep(0, 10, s.precipRate) + 0.015 * storm;
    u.uMidSigma.value = 0.006;
    // widespread (non-shower) rain falls under the deck; the showery share comes from the cells
    const wideRate = s.precipRate * (1 - s.showery);
    u.uRainWide.value = rainSigma(wideRate);

    // --- motion: drift with the wind at cloud height, slow boiling --------------------
    const w = wx.wind;
    const drift = u.uDrift.value as THREE.Vector2;
    (u.uDriftDelta.value as THREE.Vector2).subVectors(w.cloudDrift, drift);
    drift.copy(w.cloudDrift);
    this.evolve += dt * (0.000012 + 0.00004 * conv);
    u.uEvolve.value = this.evolve % 1;
    const a = (w.meanDir * Math.PI) / 180;
    (u.uWindDir.value as THREE.Vector2).set(-Math.sin(a), Math.cos(a));
    (u.uRainShear.value as THREE.Vector2).set(shear.x, shear.z);

    // rain reaching the viewer: widespread rain if a raining cloud is overhead (upwind by the
    // drift of the drops), plus any shower cell whose rain lands here
    {
      const cx = camera.position.x - drift.x - shear.x * base;
      const cz = camera.position.z - drift.y - shear.z * base;
      const T = u.uLowT.value as number;
      const cov = smoothstep(T - 0.02, T + 0.18, this.noise.weatherAt(cx, cz));
      const local = wideRate * smoothstep(0.5, 0.85, cov) + field.rainAt(camera.position.x, camera.position.z, shear, base);
      wx.setLocalPrecip(local);
    }

    // --- light ---------------------------------------------------------------------------
    const L = sky.cloudLight;
    const useSun = skyState.sunAlt > -9 || skyState.moonAlt < 0;
    (u.uKeyDir.value as THREE.Vector3).set(...(useSun ? skyState.sunDir : skyState.moonDir));
    (u.uKeyLight.value as THREE.Color).copy(useSun ? L.sun : L.moon);
    u.uKeyAlt.value = useSun ? skyState.sunAlt : skyState.moonAlt;
    (u.uAmbTop.value as THREE.Color).copy(L.ambTop);
    (u.uAmbBottom.value as THREE.Color).copy(L.ambBottom);
    u.uVis.value = Math.max(200, s.visibility);
    u.uFogSky.value = L.fogSky;
    u.uHorizon.value = L.horizon;
    u.uAirRay.value = L.airRay;
    u.uAirMie.value = L.airMie;
    u.uFogExt.value = L.fogExt;

    // --- the march -----------------------------------------------------------------------
    r.getDrawingBufferSize(this.size);
    const w0 = Math.max(16, Math.round(this.size.x * preset.scale));
    const h0 = Math.max(16, Math.round(this.size.y * preset.scale));
    for (const rt of this.history) if (rt.width !== w0 || rt.height !== h0) {
      rt.setSize(w0, h0);
      this.historyValid = false;
    }
    camera.updateMatrixWorld();
    (u.uProjInv.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (u.uViewInv.value as THREE.Matrix4).copy(camera.matrixWorld);
    (u.uCamPos.value as THREE.Vector3).copy(camera.position);
    (u.uRes.value as THREE.Vector2).set(w0, h0);
    u.uSteps.value = preset.steps;
    u.uLightSteps.value = preset.lightSteps;
    u.uFrame.value = this.frame++ % 1024;
    u.uHistoryValid.value = this.historyValid ? 1 : 0;
    this.fastFor = Math.max(0, this.fastFor - dt);
    // a flash lasts tenths of a second: lean on the new frame so it isn't smoothed away
    u.uHistoryBlend.value = (u.uFlashI.value as number) > 0.02 ? 0.25 : this.fastFor > 0 ? 0.75 : 0.9;
    const [read, write] = this.history;
    u.uHistory.value = read.texture;
    u.uHistoryScale.value = this.lastExposure > 0 ? sky.exposure / this.lastExposure : 1;
    this.lastExposure = sky.exposure;

    const prevTarget = r.getRenderTarget();
    u.uShadowMap.value = this.shadowRT.texture;
    this.quad.material = this.marchMat;
    r.setRenderTarget(write);
    r.render(this.quadScene, this.quadCam);

    // --- the reflection panorama (cheap: small, and only now and then) -------------------
    if (this.frame % PANO_EVERY === 1) {
      this.quad.material = this.panoMat;
      r.setRenderTarget(this.panoRT);
      r.render(this.quadScene, this.quadCam);
    }

    // --- cloud shadows for the ground around the camera ------------------------------------
    const sunUp = skyState.sunAlt > -2;
    if (sunUp) {
      const snap = SHADOW_SIZE_M / SHADOW_RES;
      const cx = Math.round(camera.position.x / snap) * snap;
      const cz = Math.round(camera.position.z / snap) * snap;
      (u.uShadowCentre.value as THREE.Vector2).set(cx, cz);
      const sd = new THREE.Vector3(...skyState.sunDir);
      sd.y = Math.max(sd.y, 0.12);
      (u.uSunDirS.value as THREE.Vector3).copy(sd.normalize());
      this.quad.material = this.shadowMat;
      r.setRenderTarget(this.shadowRT);
      r.render(this.quadScene, this.quadCam);
      cloudShadow.params.value.x = cx;
      cloudShadow.params.value.y = cz;
      cloudShadow.params.value.z = SHADOW_SIZE_M;
    }
    // beyond the shadow map: the average shade of the sky's cover
    cloudShadow.params.value.w = 1 - 0.75 * Math.min(1, s.cloudLow * 1.1);
    r.setRenderTarget(prevTarget);

    this.compositeMat.uniforms.uClouds.value = write.texture;
    this.history = [write, read];
    camera.updateMatrixWorld();
    this.prevVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.historyValid = true;
  }
}
