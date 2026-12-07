/**
 * A physically based atmosphere (after Hillaire 2020, "A Scalable and Production Ready
 * Sky and Atmosphere Rendering Technique"), on the GPU as lookup tables:
 *
 * - transmittance (256×64): how much light gets through from any height in any direction;
 * - multiple scattering (32×32): the light scattered more than once, as a cheap lookup;
 * - sky view (256×128): the whole sky's radiance around the viewer, lit by the sun and the
 *   moon together (a latitude–longitude map, finer near the horizon), and the air's
 *   transmittance along each direction (for the ground beyond the horizon);
 * - aerial perspective (64×36×32 froxels): in-scattered light and transmittance between the
 *   camera and every distance up to 32 km, for each screen direction, with the sunlight
 *   shadowed by the clouds (light shafts).
 *
 * Rayleigh scattering (air molecules) makes the sky blue and the low sun red; Mie scattering
 * (aerosols: haze, dust, smog) makes the bright glow around the sun and the white-grey
 * horizon; ozone absorbs orange and keeps the twilight zenith blue. The Earth's shadow and
 * the pink Belt of Venus after sunset come out of the same physics.
 *
 * Units: lengths in the shaders in km. Light is pre-exposed: the sun and moon illuminances
 * handed in already include the eye's adaptation, so every table holds display-range values
 * (half floats could not hold a moonless night sky at daylight scale).
 *
 * A small probe pass sums the sky view into the numbers the scene's lights need (sky light
 * on the ground, horizon haze colours, zenith brightness), read back without stalling.
 */
import * as THREE from 'three';

export const RG = 6360; // ground radius, km
export const RT = 6460; // top of the atmosphere, km

export interface AtmosphereParams {
  /** Aerosol optical depth at 550 nm (vertical). Clean ~0.05, typical 0.1–0.2, heavy smog/dust 1–2. */
  aod: number;
  /** Share of aerosol extinction that is scattering, per colour (the rest is absorbed: soot is grey, dust takes the blue). */
  albedo: [number, number, number];
  /** How forward the aerosols scatter (Henyey–Greenstein g). */
  mieG: number;
}

const RAYLEIGH = new THREE.Vector3(5.802e-3, 13.558e-3, 33.1e-3); // scattering per km at sea level
const RAYLEIGH_H = 8.0;
const MIE_H = 1.2;
const OZONE = new THREE.Vector3(0.65e-3, 1.881e-3, 0.085e-3); // absorption per km at the ozone peak
const GROUND_ALBEDO = 0.25;

/** Aerosol extinction per km at the ground for a vertical optical depth. */
export const mieExtAtGround = (aod: number) => aod / MIE_H;
/** Molecular (Rayleigh, green) extinction per km at sea level. */
export const RAYLEIGH_EXT_G = RAYLEIGH.y;
export { RAYLEIGH_H, MIE_H };

// ---------------------------------------------------------------------------------------
// GLSL shared by every pass and every consumer

export const ATMOS_GLSL = /* glsl */ `
uniform vec3 uRayleighScat;
uniform vec3 uMieScat;
uniform vec3 uMieExt;
uniform vec3 uOzoneAbs;
uniform float uMieG;
const float RG = 6360.0;
const float RT = 6460.0;
const float PI_A = 3.14159265;

struct Medium { vec3 scatR; vec3 scatM; vec3 ext; };
Medium mediumAt( float h ) {
  h = max( h, 0.0 );
  float dr = exp( -h / ${RAYLEIGH_H.toFixed(1)} );
  float dm = exp( -h / ${MIE_H.toFixed(1)} );
  float doz = max( 0.0, 1.0 - abs( h - 25.0 ) / 15.0 );
  Medium m;
  m.scatR = uRayleighScat * dr;
  m.scatM = uMieScat * dm;
  m.ext = uRayleighScat * dr + uMieExt * dm + uOzoneAbs * doz;
  return m;
}
float phaseRayleigh( float c ) { return 3.0 / ( 16.0 * PI_A ) * ( 1.0 + c * c ); }
float phaseMie( float c ) {
  // Cornette–Shanks: Henyey–Greenstein with a better backward lobe
  float g = uMieG; float g2 = g * g;
  float k = 3.0 / ( 8.0 * PI_A ) * ( 1.0 - g2 ) / ( 2.0 + g2 );
  return k * ( 1.0 + c * c ) / pow( max( 1.0 + g2 - 2.0 * g * c, 1e-4 ), 1.5 );
}
// distance from radius r along a ray with cosine mu to a sphere of radius R (-1 when missed)
float raySphere( float r, float mu, float R ) {
  float d = r * r * ( mu * mu - 1.0 ) + R * R;
  if ( d < 0.0 ) return -1.0;
  float s = sqrt( d );
  float t1 = -r * mu - s;
  float t2 = -r * mu + s;
  return t1 > 0.0 ? t1 : ( t2 > 0.0 ? t2 : -1.0 );
}
vec2 transmittanceUv( float r, float mu ) {
  float H = sqrt( RT * RT - RG * RG );
  float rho = sqrt( max( r * r - RG * RG, 0.0 ) );
  float d = max( 0.0, -r * mu + sqrt( max( r * r * ( mu * mu - 1.0 ) + RT * RT, 0.0 ) ) );
  float dmin = RT - r;
  float dmax = rho + H;
  return vec2( ( d - dmin ) / max( dmax - dmin, 1e-4 ), rho / H );
}
`;

/** Sampling the base tables. */
export const ATMOS_SAMPLE_GLSL = /* glsl */ `
uniform sampler2D uTransmittance;
uniform sampler2D uMultiScatter;
vec3 transmittanceTo( float r, float mu ) { return texture2D( uTransmittance, transmittanceUv( r, mu ) ).rgb; }
// transmittance toward a light from radius r, zero inside the Earth's shadow
vec3 lightTransmittance( float r, float mu ) {
  float g = raySphere( r, mu, RG );
  return g > 0.0 ? vec3( 0.0 ) : transmittanceTo( r, mu );
}
vec3 multiScatter( float r, float mu ) {
  return texture2D( uMultiScatter, vec2( mu * 0.5 + 0.5, clamp( ( r - RG ) / ( RT - RG ), 0.0, 1.0 ) ) ).rgb;
}
`;

/** Direction ↔ sky-view texture coordinates (latitude–longitude, denser near the horizon). */
export const SKYVIEW_UV_GLSL = /* glsl */ `
vec2 skyViewUv( vec3 dir ) {
  float el = asin( clamp( dir.y, -1.0, 1.0 ) );
  float v = 0.5 + 0.5 * sign( el ) * sqrt( abs( el ) / ( 0.5 * PI_A ) );
  float u = atan( dir.x, -dir.z ) / ( 2.0 * PI_A ) + 0.5;
  return vec2( u, v );
}
vec3 skyViewDir( vec2 uv ) {
  float s = uv.y * 2.0 - 1.0;
  float el = sign( s ) * s * s * 0.5 * PI_A;
  float az = ( uv.x - 0.5 ) * 2.0 * PI_A;
  return vec3( sin( az ) * cos( el ), sin( el ), -cos( az ) * cos( el ) );
}
`;

/** The sun and the moon, pre-exposed (shared by the sky view and the aerial perspective). */
const LIGHTS_GLSL = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunE;
uniform vec3 uMoonDir;
uniform vec3 uMoonE;
`;

const QUAD_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

const TRANSMITTANCE_FRAG = /* glsl */ `
${ATMOS_GLSL}
varying vec2 vUv;
void main() {
  float H = sqrt( RT * RT - RG * RG );
  float rho = H * vUv.y;
  float r = sqrt( rho * rho + RG * RG );
  float dmin = RT - r;
  float dmax = rho + H;
  float d = dmin + vUv.x * ( dmax - dmin );
  float mu = d <= 0.0 ? 1.0 : clamp( ( H * H - rho * rho - d * d ) / ( 2.0 * r * d ), -1.0, 1.0 );
  float tMax = raySphere( r, mu, RT );
  vec3 od = vec3( 0.0 );
  const int N = 40;
  float dt = max( tMax, 0.0 ) / float( N );
  for ( int i = 0; i < N; i ++ ) {
    float t = ( float( i ) + 0.5 ) * dt;
    float h = sqrt( t * t + 2.0 * r * mu * t + r * r ) - RG;
    od += mediumAt( h ).ext * dt;
  }
  gl_FragColor = vec4( exp( -od ), 1.0 );
}`;

const MULTISCATTER_FRAG = /* glsl */ `
${ATMOS_GLSL}
${ATMOS_SAMPLE_GLSL}
uniform vec3 uGroundAlbedo;
varying vec2 vUv;
void main() {
  float muS = vUv.x * 2.0 - 1.0;
  float r = RG + clamp( vUv.y, 0.002, 0.999 ) * ( RT - RG );
  vec3 sunDir = vec3( 0.0, muS, sqrt( max( 1.0 - muS * muS, 0.0 ) ) );
  vec3 pos = vec3( 0.0, r, 0.0 );
  vec3 L2 = vec3( 0.0 );
  vec3 fms = vec3( 0.0 );
  const int DIRS = 8;
  for ( int i = 0; i < DIRS; i ++ ) for ( int j = 0; j < DIRS; j ++ ) {
    float theta = 2.0 * PI_A * ( float( i ) + 0.5 ) / float( DIRS );
    float cosPhi = 1.0 - 2.0 * ( float( j ) + 0.5 ) / float( DIRS );
    float sinPhi = sqrt( max( 1.0 - cosPhi * cosPhi, 0.0 ) );
    vec3 dir = vec3( sinPhi * cos( theta ), cosPhi, sinPhi * sin( theta ) );
    float mu = dir.y;
    float tG = raySphere( r, mu, RG );
    float tT = raySphere( r, mu, RT );
    float tMax = tG > 0.0 ? tG : tT;
    const int N = 20;
    float dt = max( tMax, 0.0 ) / float( N );
    vec3 T = vec3( 1.0 );
    vec3 L = vec3( 0.0 );
    vec3 F = vec3( 0.0 );
    for ( int k = 0; k < N; k ++ ) {
      vec3 p = pos + dir * ( ( float( k ) + 0.5 ) * dt );
      float pr = length( p );
      Medium m = mediumAt( pr - RG );
      vec3 scat = m.scatR + m.scatM;
      vec3 Ts = lightTransmittance( pr, dot( p / pr, sunDir ) );
      vec3 trans = exp( -m.ext * dt );
      vec3 integ = ( 1.0 - trans ) / max( m.ext, vec3( 1e-6 ) );
      L += T * scat * Ts * ( 1.0 / ( 4.0 * PI_A ) ) * integ;
      F += T * scat * ( 1.0 / ( 4.0 * PI_A ) ) * integ;
      T *= trans;
    }
    if ( tG > 0.0 ) {
      vec3 gp = pos + dir * tG;
      vec3 n = normalize( gp );
      L += T * transmittanceTo( RG, dot( n, sunDir ) ) * uGroundAlbedo / PI_A * max( dot( n, sunDir ), 0.0 );
    }
    // uniform over the sphere: each direction stands for 4π / N² sr
    L2 += L * ( 4.0 * PI_A ) / float( DIRS * DIRS );
    fms += F * ( 4.0 * PI_A ) / float( DIRS * DIRS );
  }
  // isotropic multiple scattering: an infinite series of bounces, 1 / (1 − f)
  gl_FragColor = vec4( L2 / ( 1.0 - min( fms, vec3( 0.99 ) ) ) / ( 4.0 * PI_A ), 1.0 );
}`;

/** The light scattered toward the viewer along a ray, from the sun and the moon. Needs sunVisibility(). */
const INSCATTER_GLSL = /* glsl */ `
vec3 inscatter( vec3 start, vec3 dir, float len, int steps, out vec3 T, float shadowK ) {
  T = vec3( 1.0 );
  vec3 L = vec3( 0.0 );
  float cS = dot( dir, uSunDir );
  float cM = dot( dir, uMoonDir );
  float prS = phaseRayleigh( cS ), pmS = phaseMie( cS );
  float prM = phaseRayleigh( cM ), pmM = phaseMie( cM );
  float dt = len / float( steps );
  for ( int i = 0; i < 64; i ++ ) {
    if ( i >= steps ) break;
    float t = ( float( i ) + 0.5 ) * dt;
    vec3 p = start + dir * t;
    float r = length( p );
    vec3 up = p / r;
    Medium m = mediumAt( r - RG );
    float muS = dot( up, uSunDir );
    float muM = dot( up, uMoonDir );
    float vis = sunVisibility( p, shadowK );
    vec3 sunL = lightTransmittance( r, muS ) * uSunE * vis;
    vec3 moonL = lightTransmittance( r, muM ) * uMoonE;
    vec3 ms = multiScatter( r, muS ) * uSunE * mix( 1.0, vis, 0.6 ) + multiScatter( r, muM ) * uMoonE;
    vec3 S = m.scatR * ( prS * sunL + prM * moonL ) + m.scatM * ( pmS * sunL + pmM * moonL ) + ( m.scatR + m.scatM ) * ms;
    vec3 trans = exp( -m.ext * dt );
    L += T * S * ( 1.0 - trans ) / max( m.ext, vec3( 1e-7 ) );
    T *= trans;
  }
  return L;
}
`;

const SKYVIEW_FRAG = /* glsl */ `
${ATMOS_GLSL}
${ATMOS_SAMPLE_GLSL}
${SKYVIEW_UV_GLSL}
${LIGHTS_GLSL}
uniform float uCamH; // km above the ground
float sunVisibility( vec3 p, float k ) { return 1.0; }
${INSCATTER_GLSL}
varying vec2 vUv;
void main() {
  vec3 dir = skyViewDir( vUv );
  vec3 start = vec3( 0.0, RG + uCamH, 0.0 );
  float r = RG + uCamH;
  float tG = raySphere( r, dir.y, RG );
  float tT = raySphere( r, dir.y, RT );
  float len = tG > 0.0 ? tG : tT;
  vec3 T;
  // more steps toward the horizon, where the path is long and the colour changes fastest
  int steps = int( mix( 40.0, 20.0, abs( dir.y ) ) );
  vec3 L = inscatter( start, dir, max( len, 0.0 ), steps, T, 0.0 );
  gl_FragColor = vec4( L, dot( T, vec3( 0.2126, 0.7152, 0.0722 ) ) );
}`;

/** Aerial perspective: one slice (depth) of the froxel volume per draw. */
const AERIAL_FRAG = /* glsl */ `
${ATMOS_GLSL}
${ATMOS_SAMPLE_GLSL}
${LIGHTS_GLSL}
uniform mat4 uProjInv;
uniform mat4 uViewInv;
uniform vec3 uCamPos;      // m
uniform float uSliceDist;  // km to this slice
uniform sampler2D uCloudShadow;  // sunlight through the clouds over the ground
uniform vec4 uCloudShadowParams; // centre x, z (m), size (m), shade beyond
uniform float uCloudBase;  // m
uniform float uShafts;     // 0..1: how strongly the clouds shadow the air
float sunVisibility( vec3 p, float k ) {
  if ( k <= 0.0 ) return 1.0;
  // p is Earth-centred km with the camera at ( 0, RG + h, 0 ): back to world metres
  float h = ( length( p ) - RG ) * 1000.0;
  if ( h > uCloudBase ) return 1.0; // the clouds are around, not over it
  vec2 w = vec2( p.x, p.z ) * 1000.0 + uCamPos.xz;
  // where this point's sun ray crosses the ground: the cloud shadow there is the shadow here
  vec2 g = w - uSunDir.xz / max( uSunDir.y, 0.08 ) * h;
  vec2 uv = ( g - uCloudShadowParams.xy ) / uCloudShadowParams.z + 0.5;
  float edge = 1.0 - smoothstep( 0.4, 0.5, max( abs( uv.x - 0.5 ), abs( uv.y - 0.5 ) ) );
  float s = mix( uCloudShadowParams.w, texture2D( uCloudShadow, uv ).r, edge );
  return mix( 1.0, s, k );
}
${INSCATTER_GLSL}
varying vec2 vUv;
void main() {
  vec4 v = uProjInv * vec4( vUv * 2.0 - 1.0, 1.0, 1.0 );
  vec3 dir = normalize( ( uViewInv * vec4( v.xyz / v.w, 0.0 ) ).xyz );
  vec3 start = vec3( 0.0, RG + max( uCamPos.y, 1.0 ) * 0.001, 0.0 );
  vec3 T;
  int steps = int( clamp( 6.0 + uSliceDist * 1.5, 6.0, 40.0 ) );
  float k = uCloudShadowParams.z > 0.0 ? uShafts : 0.0;
  vec3 L = inscatter( start, dir, uSliceDist, steps, T, k );
  gl_FragColor = vec4( L, dot( T, vec3( 0.2126, 0.7152, 0.0722 ) ) );
}`;

/**
 * The probe: sums the sky view into a few numbers, one per pixel:
 * 0 sky irradiance on level ground (cosine-weighted), 1 horizon radiance away from the sun,
 * 2 horizon radiance toward the sun, 3 mean radiance of the upper sky, 4 zenith radiance.
 */
const PROBE_FRAG = /* glsl */ `
${ATMOS_GLSL}
${SKYVIEW_UV_GLSL}
uniform sampler2D uSkyView;
uniform vec3 uSunDir;
varying vec2 vUv;
vec3 sky( vec3 d ) { return texture2D( uSkyView, skyViewUv( d ) ).rgb; }
void main() {
  int px = int( floor( vUv.x * 5.0 ) );
  vec2 hz = length( uSunDir.xz ) > 1e-4 ? normalize( uSunDir.xz ) : vec2( 0.0, -1.0 );
  vec3 outC = vec3( 0.0 );
  if ( px == 0 || px == 3 ) {
    vec3 E = vec3( 0.0 );
    vec3 M = vec3( 0.0 );
    const int NA = 16;
    const int NE = 8;
    for ( int j = 0; j < NE; j ++ ) {
      // equal-area rings: sin(elevation) spaced evenly
      float u = ( float( j ) + 0.5 ) / float( NE );
      float sinEl = u;
      float cosEl = sqrt( 1.0 - u * u );
      for ( int i = 0; i < NA; i ++ ) {
        float az = 2.0 * PI_A * ( float( i ) + 0.5 * float( j - 2 * ( j / 2 ) ) ) / float( NA );
        vec3 d = vec3( sin( az ) * cosEl, sinEl, -cos( az ) * cosEl );
        vec3 L = sky( d );
        E += L * sinEl; // cos θ from the zenith
        M += L;
      }
    }
    float n = float( NA * NE );
    // each equal-area sample of the hemisphere stands for 2π / n sr
    outC = px == 0 ? E * ( 2.0 * PI_A / n ) : M / n;
  } else if ( px == 1 || px == 2 ) {
    vec2 h = px == 1 ? -hz : hz;
    vec3 acc = vec3( 0.0 );
    for ( int i = -2; i <= 2; i ++ ) {
      float a = float( i ) * 0.35;
      vec2 r = vec2( h.x * cos( a ) - h.y * sin( a ), h.x * sin( a ) + h.y * cos( a ) );
      acc += sky( normalize( vec3( r.x, 0.035, r.y ) ) );
    }
    outC = acc / 5.0;
  } else {
    outC = sky( vec3( 0.0, 1.0, 0.0 ) );
  }
  gl_FragColor = vec4( outC, 1.0 );
}`;

/** Distances of the froxel slices: squared, so they are dense close up (km). */
export const AP_SLICES = 32;
export const AP_MAX_KM = 32;
export const apSliceDist = (i: number) => AP_MAX_KM * ((i + 0.5) / AP_SLICES) ** 2;

function quadScene(material: THREE.ShaderMaterial) {
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return scene;
}

function rt2(w: number, h: number, type: THREE.TextureDataType = THREE.HalfFloatType) {
  const nearest = type === THREE.FloatType;
  return new THREE.WebGLRenderTarget(w, h, {
    type,
    format: THREE.RGBAFormat,
    minFilter: nearest ? THREE.NearestFilter : THREE.LinearFilter,
    magFilter: nearest ? THREE.NearestFilter : THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: false,
  });
}

/** What the probe found, in physical units (pre-exposure removed). */
export interface SkyProbe {
  /** Sky irradiance on level ground (clear sky). */
  skyE: THREE.Vector3;
  /** Horizon radiance away from and toward the sun. */
  horizonAway: THREE.Vector3;
  horizonSun: THREE.Vector3;
  /** Mean radiance of the upper sky, and straight up. */
  mean: THREE.Vector3;
  zenith: THREE.Vector3;
}

// ---------------------------------------------------------------------------------------

export class Atmosphere {
  readonly transmittance = rt2(256, 64);
  readonly multiScatter = rt2(32, 32);
  readonly skyView = rt2(256, 128);
  readonly aerial: THREE.WebGL3DRenderTarget;
  private probeRT = rt2(5, 1, THREE.FloatType);
  private probeBuf = new Float32Array(20);
  private probePending = false;
  /** The latest probe (physical units); valid once `probeReady`. */
  readonly probe: SkyProbe = {
    skyE: new THREE.Vector3(),
    horizonAway: new THREE.Vector3(),
    horizonSun: new THREE.Vector3(),
    mean: new THREE.Vector3(),
    zenith: new THREE.Vector3(),
  };
  probeReady = false;
  /** Shared uniforms: give these to any shader that includes the GLSL above. */
  readonly uniforms: Record<string, THREE.IUniform>;
  params: AtmosphereParams = { aod: 0.12, albedo: [0.93, 0.93, 0.93], mieG: 0.78 };
  private cam = new THREE.Camera();
  private tScene: THREE.Scene;
  private mScene: THREE.Scene;
  private sScene: THREE.Scene;
  private aScene: THREE.Scene;
  private pScene: THREE.Scene;
  private aMat: THREE.ShaderMaterial;
  private dirty = true;
  private frame = 0;

  constructor(private renderer: THREE.WebGLRenderer) {
    this.skyView.texture.wrapS = THREE.RepeatWrapping;
    this.aerial = new THREE.WebGL3DRenderTarget(64, 36, AP_SLICES, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
    });
    const at = this.aerial.texture;
    at.wrapS = at.wrapT = at.wrapR = THREE.ClampToEdgeWrapping;
    this.uniforms = {
      uRayleighScat: { value: RAYLEIGH.clone() },
      uMieScat: { value: new THREE.Vector3() },
      uMieExt: { value: new THREE.Vector3() },
      uOzoneAbs: { value: OZONE.clone() },
      uMieG: { value: 0.8 },
      uGroundAlbedo: { value: new THREE.Vector3(GROUND_ALBEDO, GROUND_ALBEDO, GROUND_ALBEDO) },
      uTransmittance: { value: this.transmittance.texture },
      uMultiScatter: { value: this.multiScatter.texture },
      uSkyView: { value: this.skyView.texture },
      uAerial: { value: this.aerial.texture },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunE: { value: new THREE.Vector3() },
      uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
      uMoonE: { value: new THREE.Vector3() },
      uCamH: { value: 0.002 },
    };
    const mat = (frag: string, extra: Record<string, THREE.IUniform> = {}) =>
      new THREE.ShaderMaterial({ uniforms: { ...this.uniforms, ...extra }, vertexShader: QUAD_VERT, fragmentShader: frag, depthTest: false, depthWrite: false });
    this.tScene = quadScene(mat(TRANSMITTANCE_FRAG));
    this.mScene = quadScene(mat(MULTISCATTER_FRAG));
    this.sScene = quadScene(mat(SKYVIEW_FRAG));
    this.pScene = quadScene(mat(PROBE_FRAG));
    this.aMat = mat(AERIAL_FRAG, {
      uProjInv: { value: new THREE.Matrix4() },
      uViewInv: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uSliceDist: { value: 1 },
      uCloudShadow: { value: null },
      uCloudShadowParams: { value: new THREE.Vector4(0, 0, 0, 1) },
      uCloudBase: { value: 1500 },
      uShafts: { value: 1 },
    });
    this.aScene = quadScene(this.aMat);
    this.applyParams();
  }

  /** Change the aerosols (haze, smog, dust). Rebuilds the base tables when it really changed. */
  setParams(p: Partial<AtmosphereParams>) {
    const n = { ...this.params, ...p };
    const o = this.params;
    const same =
      Math.abs(n.aod - o.aod) < 0.002 + 0.01 * o.aod &&
      Math.abs(n.albedo[0] - o.albedo[0]) + Math.abs(n.albedo[1] - o.albedo[1]) + Math.abs(n.albedo[2] - o.albedo[2]) < 0.006 &&
      Math.abs(n.mieG - o.mieG) < 0.005;
    if (same) return;
    this.params = n;
    this.applyParams();
  }

  private applyParams() {
    const ext = mieExtAtGround(this.params.aod);
    (this.uniforms.uMieExt.value as THREE.Vector3).setScalar(ext);
    const a = this.params.albedo;
    (this.uniforms.uMieScat.value as THREE.Vector3).set(ext * a[0], ext * a[1], ext * a[2]);
    this.uniforms.uMieG.value = this.params.mieG;
    this.dirty = true;
  }

  private draw(scene: THREE.Scene, target: THREE.WebGLRenderTarget, layer?: number) {
    const r = this.renderer;
    if (layer === undefined) r.setRenderTarget(target);
    else r.setRenderTarget(target, layer);
    r.render(scene, this.cam);
  }

  /**
   * Bring the tables up to date: the base tables when the air changed; the sky view and the
   * aerial perspective every frame (they follow the sun, the moon, the camera and the eye).
   * `exposure` is the pre-exposure the light values include (removed again from the probe).
   */
  update(
    camera: THREE.PerspectiveCamera,
    light: { sunDir: THREE.Vector3; sunE: THREE.Vector3; moonDir: THREE.Vector3; moonE: THREE.Vector3; exposure: number },
    shadow: { map: THREE.Texture | null; params: THREE.Vector4; cloudBase: number; shafts: number },
    syncProbe = false,
  ) {
    const r = this.renderer;
    const prev = r.getRenderTarget();
    if (this.dirty) {
      this.draw(this.tScene, this.transmittance);
      this.draw(this.mScene, this.multiScatter);
      this.dirty = false;
    }
    const u = this.uniforms;
    (u.uSunDir.value as THREE.Vector3).copy(light.sunDir);
    (u.uSunE.value as THREE.Vector3).copy(light.sunE);
    (u.uMoonDir.value as THREE.Vector3).copy(light.moonDir);
    (u.uMoonE.value as THREE.Vector3).copy(light.moonE);
    u.uCamH.value = Math.max(camera.position.y, 1) * 0.001;
    this.draw(this.sScene, this.skyView);

    camera.updateMatrixWorld();
    const a = this.aMat.uniforms;
    (a.uProjInv.value as THREE.Matrix4).copy(camera.projectionMatrixInverse);
    (a.uViewInv.value as THREE.Matrix4).copy(camera.matrixWorld);
    (a.uCamPos.value as THREE.Vector3).copy(camera.position);
    a.uCloudShadow.value = shadow.map;
    (a.uCloudShadowParams.value as THREE.Vector4).copy(shadow.params);
    a.uCloudBase.value = shadow.cloudBase;
    a.uShafts.value = shadow.map ? shadow.shafts : 0;
    for (let i = 0; i < AP_SLICES; i++) {
      a.uSliceDist.value = apSliceDist(i);
      this.draw(this.aScene, this.aerial as unknown as THREE.WebGLRenderTarget, i);
    }

    // the probe: every few frames without waiting for the GPU; at once when asked (a jump in time)
    this.frame++;
    if (syncProbe || !this.probeReady) {
      this.draw(this.pScene, this.probeRT);
      r.readRenderTargetPixels(this.probeRT, 0, 0, 5, 1, this.probeBuf);
      this.readProbe(light.exposure);
    } else if (!this.probePending && this.frame % 4 === 0) {
      this.draw(this.pScene, this.probeRT);
      this.probePending = true;
      const ex = light.exposure;
      r.readRenderTargetPixelsAsync(this.probeRT, 0, 0, 5, 1, this.probeBuf)
        .then(() => this.readProbe(ex))
        .catch(() => {})
        .finally(() => (this.probePending = false));
    }
    r.setRenderTarget(prev);
  }

  private readProbe(exposure: number) {
    const b = this.probeBuf;
    const k = 1 / Math.max(exposure, 1e-12);
    const p = this.probe;
    const set = (v: THREE.Vector3, i: number) => {
      const x = b[i * 4] * k;
      const y = b[i * 4 + 1] * k;
      const z = b[i * 4 + 2] * k;
      if (Number.isFinite(x + y + z)) v.set(x, y, z);
    };
    set(p.skyE, 0);
    set(p.horizonAway, 1);
    set(p.horizonSun, 2);
    set(p.mean, 3);
    set(p.zenith, 4);
    this.probeReady = true;
  }

  // -------------------------------------------------------------------------------------
  // The same model on the CPU (light colours and strengths)

  /** Transmittance from height h (km) toward a direction with elevation cosine mu; 0 in the Earth's shadow. */
  transmittanceCPU(h: number, mu: number, out = new THREE.Vector3()): THREE.Vector3 {
    const r = RG + h;
    const disc = r * r * (mu * mu - 1) + RG * RG;
    if (mu < 0 && disc >= 0 && -r * mu - Math.sqrt(disc) > 0) return out.set(0, 0, 0);
    const tMax = -r * mu + Math.sqrt(Math.max(r * r * (mu * mu - 1) + RT * RT, 0));
    const N = 64;
    const dt = tMax / N;
    let od0 = 0;
    let od1 = 0;
    let od2 = 0;
    const me = mieExtAtGround(this.params.aod);
    for (let i = 0; i < N; i++) {
      const t = (i + 0.5) * dt;
      const hh = Math.max(Math.sqrt(t * t + 2 * r * mu * t + r * r) - RG, 0);
      const dr = Math.exp(-hh / RAYLEIGH_H);
      const dm = Math.exp(-hh / MIE_H) * me;
      const doz = Math.max(0, 1 - Math.abs(hh - 25) / 15);
      od0 += (RAYLEIGH.x * dr + dm + OZONE.x * doz) * dt;
      od1 += (RAYLEIGH.y * dr + dm + OZONE.y * doz) * dt;
      od2 += (RAYLEIGH.z * dr + dm + OZONE.z * doz) * dt;
    }
    return out.set(Math.exp(-od0), Math.exp(-od1), Math.exp(-od2));
  }

  /** Extinction per metre at the ground (green), molecules plus aerosols: sets the clear-air visibility. */
  get groundExtinction() {
    return (RAYLEIGH.y + mieExtAtGround(this.params.aod)) / 1000;
  }
}
