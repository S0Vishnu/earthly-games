/**
 * The ground: one smooth mesh out to the horizon (fine near the centre, coarse
 * far away), dark concrete with a painted survey grid, like an engine's
 * animation-sample plain. Grid, concrete grain and paint are all in the shader,
 * so they stay crisp at any distance.
 */
import * as THREE from 'three';
import { GROUND_EXTENT, heightAt } from './terrain-height';
import { useCloudShadow } from './clouds/shadow';
import { WATER_GLSL, waterField } from './water-field';

function buildGeometry(rings: number, segments: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  positions.push(0, heightAt(0, 0), 0);
  for (let i = 1; i <= rings; i++) {
    const r = GROUND_EXTENT * Math.pow(i / rings, 2.3);
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      positions.push(x, heightAt(x, z), z);
    }
  }
  const ring = (i: number, s: number) => 1 + (i - 1) * segments + (s % segments);
  for (let s = 0; s < segments; s++) indices.push(0, ring(1, s + 1), ring(1, s));
  for (let i = 1; i < rings; i++) {
    for (let s = 0; s < segments; s++) {
      const a = ring(i, s);
      const b = ring(i, s + 1);
      const c = ring(i + 1, s);
      const d = ring(i + 1, s + 1);
      indices.push(a, b, c, b, d, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

export const NOISE_GLSL = /* glsl */ `
float gHash( vec2 p ) { p = fract( p * vec2( 123.34, 456.21 ) ); p += dot( p, p + 45.32 ); return fract( p.x * p.y ); }
float gNoise( vec2 p ) {
  vec2 i = floor( p ); vec2 f = fract( p );
  vec2 u = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( gHash( i ), gHash( i + vec2( 1.0, 0.0 ) ), u.x ), mix( gHash( i + vec2( 0.0, 1.0 ) ), gHash( i + vec2( 1.0, 1.0 ) ), u.x ), u.y );
}
float gFbm( vec2 p ) {
  float v = 0.0; float a = 0.5;
  for ( int i = 0; i < 5; i ++ ) { v += a * gNoise( p ); p = p * 2.03 + 17.1; a *= 0.5; }
  return v;
}
// anti-aliased line mask for a coordinate repeating every 'period', line width 'w' (metres)
float gLine( float coord, float period, float w ) {
  float d = abs( fract( coord / period - 0.5 ) - 0.5 ) * period;
  float fw = max( fwidth( coord ), 1e-4 );
  return 1.0 - smoothstep( w * 0.5 - fw, w * 0.5 + fw, d );
}
float gBand( float d, float w ) {
  float fw = max( fwidth( d ), 1e-4 );
  return 1.0 - smoothstep( w * 0.5 - fw, w * 0.5 + fw, abs( d ) );
}
// band along an ellipse with radii r (approximate distance, fine for thin lines)
float gEllipse( vec2 p, vec2 r, float w ) {
  float d = ( length( p / r ) - 1.0 ) / max( length( p / ( r * r ) ), 1e-4 );
  return gBand( d, w );
}
float gDisc( vec2 p, float rad ) {
  float d = length( p ) - rad;
  float fw = max( fwidth( d ), 1e-4 );
  return 1.0 - smoothstep( -fw, fw, d );
}
// band along a circular arc from angle a0 to a1 (radians, +y = south), with round caps
float gArc( vec2 p, vec2 c, float r, float a0, float a1, float w ) {
  vec2 d = p - c;
  float a = atan( d.y, d.x );
  float body = gBand( length( d ) - r, w ) * step( a0, a ) * step( a, a1 );
  float caps = max( gDisc( d - r * vec2( cos( a0 ), sin( a0 ) ), w * 0.5 ), gDisc( d - r * vec2( cos( a1 ), sin( a1 ) ), w * 0.5 ) );
  return max( body, caps );
}
`;

/**
 * What the weather has left on the ground, shared with the shader. Set every frame
 * from the weather system (see {@link setGroundWeather}).
 */
export const groundWeather = {
  uWet: { value: 0 },
  uPuddles: { value: 0 },
  uSnow: { value: 0 },
  /** Rain hitting the ground, mm/h (drives ripples). */
  uRain: { value: 0 },
  uWxTime: { value: 0 },
  /** Wind drift for ruffling puddles (m) and its strength 0..1. */
  uWindOff: { value: new THREE.Vector2() },
  uWindAmt: { value: 0 },
};

const WEATHER_GLSL = /* glsl */ `
uniform float uWet;
uniform float uPuddles;
uniform float uSnow;
uniform float uRain;
uniform float uWxTime;
uniform vec2 uWindOff;
uniform float uWindAmt;
float gWet = 0.0;
float gPud = 0.0;
float gSnow = 0.0;
${WATER_GLSL}
// the ring from the last drop that landed in this ~31 cm cell of the water grid: it starts
// where the drop hit and spreads at capillary-wave speed (~22 cm/s), fading within a second
vec2 impactRing( vec2 xz ) {
  if ( uWaterParams.w < 0.5 ) return vec2( 0.0 );
  vec2 uv = ( xz - uWaterParams.xy ) / uWaterParams.z + 0.5;
  vec2 cell = floor( uv * 512.0 );
  float t0 = texture2D( uWaterTex, ( cell + 0.5 ) / 512.0 ).a;
  float age = uWxTime - t0;
  if ( age < 0.0 ) age += 4096.0;
  if ( age > 1.1 ) return vec2( 0.0 );
  vec2 jitter = vec2( gHash( cell + fract( t0 * 0.37 ) * 91.0 ), gHash( cell * 1.31 + fract( t0 * 0.53 ) * 57.0 ) ) - 0.5;
  vec2 centre = ( ( cell + 0.5 + jitter * 0.4 ) / 512.0 - 0.5 ) * uWaterParams.z + uWaterParams.xy;
  vec2 d = xz - centre;
  float r = length( d );
  float R = age * 0.22;
  float ring = sin( ( r - R ) * 110.0 ) * ( 1.0 - smoothstep( 0.0, 0.035, abs( r - R ) ) ) * pow( 1.0 - age / 1.1, 2.0 );
  return d / max( r, 1e-4 ) * ring;
}
// raindrop rings on standing water: one drop point per ~38 cm cell, two staggered grids
vec2 gRipples( vec2 p ) {
  vec2 sum = vec2( 0.0 );
  float rate = 0.7 + uRain * 0.06;                 // drops per second per cell
  float hitShare = clamp( uRain / 6.0, 0.15, 1.0 );  // share of cells being hit
  for ( int layer = 0; layer < 2; layer ++ ) {
    vec2 q = p * 2.6 + float( layer ) * vec2( 13.7, 5.3 );
    vec2 cell = floor( q );
    vec2 f = fract( q );
    float h = gHash( cell + float( layer ) * 5.1 );
    if ( h > hitShare ) continue;
    float life = fract( uWxTime * rate + h * 7.0 );
    vec2 c = vec2( gHash( cell * 1.7 + 3.1 ), gHash( cell * 2.3 + 7.7 ) ) * 0.4 + 0.3;
    vec2 d = f - c;
    float r = length( d );
    float size = 0.15 + 0.15 * gHash( cell * 3.1 + 1.3 );  // bigger drops make bigger rings
    float R = life * size;
    // a thin wave train that flattens as it spreads
    float ring = sin( ( r - R ) * 110.0 ) * ( 1.0 - smoothstep( 0.0, 0.035, abs( r - R ) ) ) * pow( 1.0 - life, 2.0 );
    sum += d / max( r, 1e-4 ) * ring;
  }
  return sum;
}
`;

/** Push the weather system's ground state into the terrain shader. */
export function setGroundWeather(
  ground: { wetness: number; puddles: number; snowCover: number },
  rainMmH: number,
  windOffset: THREE.Vector2,
  windSpeed: number,
  dt: number,
) {
  const g = groundWeather;
  g.uWet.value = ground.wetness;
  g.uPuddles.value = ground.puddles;
  g.uSnow.value = ground.snowCover;
  g.uRain.value = rainMmH;
  g.uWxTime.value = (g.uWxTime.value + dt) % 4096;
  g.uWindOff.value.copy(windOffset);
  g.uWindAmt.value = Math.min(1, windSpeed / 10);
}

export function createTerrain(): THREE.Mesh {
  const material = new THREE.MeshStandardMaterial({
    color: 0x5a5c61, // mid-dark concrete: grey under the sun, not navy from the sky it reflects
    roughness: 0.88,
    metalness: 0.0,
  });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, groundWeather, waterField);
    useCloudShadow(shader);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGWorld;')
      .replace(
        '#include <worldpos_vertex>',
        '#include <worldpos_vertex>\nvGWorld = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;',
      );

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGWorld;\nfloat gPaint = 0.0;\n${NOISE_GLSL}\n${WEATHER_GLSL}`)
      .replace(
        '#include <map_fragment>',
        /* glsl */ `#include <map_fragment>
        vec2 gp = vGWorld.xz;
        float gr = length( gp );
        // concrete: large blotches, mid mottling, fine grain
        float blot = gFbm( gp * 0.045 );
        float mott = gFbm( gp * 0.6 + 3.7 );
        float grain = gNoise( gp * 9.0 );
        float tone = 0.80 + blot * 0.30 + mott * 0.14 + ( grain - 0.5 ) * 0.06;
        diffuseColor.rgb *= tone;

        // survey grid: 1 m minor lines (fade with distance), 10 m major lines, crosses at 10 m
        float dist = length( vGWorld - cameraPosition );
        float minorFade = 1.0 - smoothstep( 25.0, 70.0, dist );
        float minor = max( gLine( gp.x, 1.0, 0.012 ), gLine( gp.y, 1.0, 0.012 ) ) * minorFade;
        float major = max( gLine( gp.x, 10.0, 0.035 ), gLine( gp.y, 10.0, 0.035 ) );
        vec2 cell = abs( fract( gp / 10.0 - 0.5 ) - 0.5 ) * 10.0; // distance to the nearest 10 m crossing
        float cross = ( 1.0 - step( 0.6, max( cell.x, cell.y ) ) ) * max( gBand( cell.x, 0.09 ), gBand( cell.y, 0.09 ) );
        // dashes along the 50 m lines
        float dash = step( 0.5, fract( ( gp.x + gp.y ) / 2.0 ) );
        float major50 = max( gLine( gp.x, 50.0, 0.09 ), gLine( gp.y, 50.0, 0.09 ) ) * dash;

        // the Three World mark painted at the centre (same shape as src/brand/mark.svg, 1 svg unit = 0.5 m):
        // a globe (ring, latitudes, meridians) with a "3" ribbon across it, read upright facing north
        float ring = gBand( gr - 13.5, 0.4 );
        float inGlobe = 1.0 - step( 13.5, gr ); // lines run to the ring's centreline, so they end under it with no gap
        float lat = max( gBand( gp.y, 0.1 ), max( gBand( gp.y - 6.5, 0.1 ), gBand( gp.y + 6.5, 0.1 ) ) );
        float mer = max( gEllipse( gp, vec2( 6.0, 13.5 ), 0.1 ), gEllipse( gp, vec2( 11.0, 13.5 ), 0.1 ) );
        float globeGrid = max( lat, mer ) * inGlobe;
        float three = max(
          gArc( gp, vec2( 0.5, -5.0 ), 5.0, -2.618, 1.745, 1.6 ),
          gArc( gp, vec2( 0.5, 5.5 ), 5.5, -1.745, 2.618, 1.6 )
        );

        float wear = smoothstep( 0.25, 0.75, gFbm( gp * 0.35 + 9.0 ) );
        float wearMix = mix( 0.55, 1.0, wear );
        float gLines = clamp( ring + globeGrid * 0.45, 0.0, 1.0 ) * ( 1.0 - three ) * wearMix;
        float gThree = three * wearMix;
        gPaint = max( gLines, gThree );
        // the survey grid belongs to the plain, not the far hills
        // and stays off the logo: no survey lines inside the globe
        float gridFade = ( 1.0 - smoothstep( 220.0, 650.0, dist ) ) * smoothstep( 13.7, 13.9, gr );
        float lines = clamp( minor * 0.22 + major * 0.55 + cross * 0.75 + major50 * 0.25, 0.0, 1.0 ) * gridFade;

        vec3 lineCol = vec3( 0.25, 0.28, 0.32 );
        vec3 paintCol = vec3( 0.30, 0.33, 0.38 );
        diffuseColor.rgb = mix( diffuseColor.rgb, lineCol, lines * ( 0.6 + grain * 0.25 ) );
        diffuseColor.rgb = mix( diffuseColor.rgb, paintCol, gPaint * 0.85 );

        // weather on the ground
        // far out: an estimate from the recent weather (puddles in the deepest hollows first)
        float hollow = gFbm( gp * 0.11 + 31.0 ) * 0.7 + gFbm( gp * 0.37 - 7.0 ) * 0.3;
        float pudLevel = mix( 0.84, 0.52, uPuddles );
        float estPud = smoothstep( pudLevel, pudLevel + 0.025, hollow );
        float estWet = max( clamp( uWet * 1.6 - gFbm( gp * 0.8 + 3.0 ) * 0.7 + ( hollow - 0.5 ) * 0.5, 0.0, 1.0 ), estPud );
        float estSnow = smoothstep( 0.0, 0.3, uSnow * 1.4 - gFbm( gp * 0.5 + 11.0 ) * 0.45 - estPud * 0.3 );
        // near: the simulated water itself, in mm (see water.ts)
        vec4 wtr = waterAt( gp );
        float edgeN = ( gFbm( gp * 2.3 + 5.0 ) - 0.5 ) * 0.35; // ragged puddle shorelines
        float simPud = smoothstep( 0.25, 1.1, wtr.r + edgeN );      // water deeper than the concrete's texture
        float simWet = max( max( clamp( wtr.b / 0.3, 0.0, 1.0 ), smoothstep( 0.02, 0.15, wtr.r ) ), simPud );
        float simSnow = smoothstep( 0.0, 0.25, wtr.g * 0.6 - gFbm( gp * 0.5 + 11.0 ) * 0.4 + 0.15 ) * step( 0.05, wtr.g );
        gPud = mix( estPud, simPud, wtr.a );
        gWet = mix( estWet, simWet, wtr.a );
        gSnow = mix( estSnow, simSnow, wtr.a );
        diffuseColor.rgb *= mix( 1.0, 0.52, gWet );                 // soaked concrete is darker
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * 0.32 + vec3( 0.006, 0.008, 0.01 ), gPud ); // standing water
        diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.88, 0.9, 0.94 ), gSnow );`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `#include <roughnessmap_fragment>
        roughnessFactor = clamp( roughnessFactor * ( 0.86 + gFbm( vGWorld.xz * 1.3 ) * 0.28 ) - gPaint * 0.22, 0.35, 1.0 );
        roughnessFactor = mix( roughnessFactor, 0.3, gWet * 0.85 );   // a film of water: glossy
        roughnessFactor = mix( roughnessFactor, 0.03, gPud );          // standing water: a mirror
        roughnessFactor = mix( roughnessFactor, 0.8, gSnow );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        {
          vec2 q = vGWorld.xz * 2.2;
          float e = 0.08;
          float h0 = gFbm( q );
          float hx = gFbm( q + vec2( e, 0.0 ) ) - h0;
          float hz = gFbm( q + vec2( 0.0, e ) ) - h0;
          float nFade = 1.0 - smoothstep( 8.0, 40.0, length( vGWorld - cameraPosition ) );
          // water fills the texture and snow buries it
          vec3 bumpW = vec3( -hx, 0.0, -hz ) * 0.9 * nFade * ( 1.0 - gPaint * 0.6 ) * ( 1.0 - gPud ) * ( 1.0 - 0.85 * gSnow );
          float near = 1.0 - smoothstep( 6.0, 30.0, length( vGWorld - cameraPosition ) );
          if ( near > 0.0 ) {
            // raindrop rings. Where the water is simulated, each ring starts where a drop
            // really landed and stays put while it spreads; further out, a statistical stand-in
            vec4 w0 = waterAt( vGWorld.xz );
            vec2 rp = mix( uRain > 0.02 ? gRipples( vGWorld.xz ) : vec2( 0.0 ), impactRing( vGWorld.xz ), w0.a );
            bumpW += vec3( -rp.x, 0.0, -rp.y ) * near * ( 0.16 * gPud + 0.02 * gWet ) * ( 1.0 - gSnow );
          }
          if ( uWindAmt > 0.0 && gPud > 0.0 ) {
            // wind ruffles standing water in patches that swell and fade where they are
            // (two fixed ripple patterns cross-fading: nothing slides across the puddle)
            vec2 wq = vGWorld.xz * 3.0;
            float sw = 0.5 + 0.5 * sin( uWxTime * ( 1.2 + 2.0 * uWindAmt ) + gNoise( vGWorld.xz * 0.3 ) * 6.283 );
            vec2 wqB = wq + vec2( 17.3, 9.1 );
            float w0 = mix( gNoise( wq ), gNoise( wqB ), sw );
            float wx = mix( gNoise( wq + vec2( 0.05, 0.0 ) ), gNoise( wqB + vec2( 0.05, 0.0 ) ), sw ) - w0;
            float wz = mix( gNoise( wq + vec2( 0.0, 0.05 ) ), gNoise( wqB + vec2( 0.0, 0.05 ) ), sw ) - w0;
            float gust = smoothstep( 0.35, 0.75, gNoise( vGWorld.xz * 0.08 ) * 0.6 + 0.4 * ( 0.5 + 0.5 * sin( uWxTime * 0.35 + gNoise( vGWorld.xz * 0.05 ) * 6.283 ) ) );
            bumpW += vec3( -wx, 0.0, -wz ) * 2.2 * uWindAmt * gust * gPud * ( 0.3 + 0.7 * near );
          }
          normal = normalize( normal + mat3( viewMatrix ) * bumpW );
        }`,
      );
  };

  const mesh = new THREE.Mesh(buildGeometry(240, 288), material);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return mesh;
}
