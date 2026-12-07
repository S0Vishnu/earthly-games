/**
 * The sky and its light, from a physically based atmosphere (see atmosphere/):
 *
 * - the sky dome is the atmosphere's sky view (sun and moon light scattered by air, haze
 *   and ozone; twilight, the Belt of Venus and the Earth's shadow come out of it), plus the
 *   sun's limb-darkened disc, the airglow of the natural night sky, the Milky Way, and the
 *   glow of towns (light pollution, from the place's surroundings);
 * - the real stars, planets and the moon (atmosphere/nightsky.ts);
 * - sunlight and moonlight coloured and dimmed by the air they pass through; sky light on the
 *   ground and in reflections from the same tables, under the clouds as the weather has them;
 * - aerial perspective (atmosphere/aerial.ts) instead of a fixed fog: the far ground goes blue
 *   and hazy by the true amount, with light shafts through the clouds; the fog that is left
 *   is the weather's own (mist, fog, rain) beyond what the haze already explains;
 * - the haze itself follows the real air: aerosol optical depth from the air-quality data,
 *   or from the visibility when there is none; blowing dust thickens and browns it.
 *
 * Eye adaptation is built in: every light is pre-exposed (multiplied by how open the eye
 * is), so a moonless night and a sunlit noon both land in the display range. The eye opens
 * up in the dark and stops down in daylight, on a compressed scale as real vision does.
 */
import * as THREE from 'three';
import type { SkyState } from './sun';
import { FOG_SUNWARD_GLSL, fogSunColor, fogSunDir } from './fog';
import type { WeatherState } from '../weather/state';
import { cloudTotal } from '../weather/state';
import { Atmosphere, ATMOS_GLSL, ATMOS_SAMPLE_GLSL, SKYVIEW_UV_GLSL, RAYLEIGH_EXT_G, mieExtAtGround } from './atmosphere/atmosphere';
import { CD_PER_UNIT, NightSky } from './atmosphere/nightsky';
import { AerialPerspectiveEffect } from './atmosphere/aerial';
import { cloudShadow } from './clouds/shadow';
import { GROUND_EXTENT } from './terrain-height';
import type { AirNow } from '../weather/airquality';
import type { Setting } from '../place/season';

/** The sun above the air, in scene units (≈ 128,000 lux). */
const SUN_E = 4.2;
/** Full moon illuminance relative to the sun's (0.25 lux). */
const MOON_E_FULL = 1.95e-6;
/** Adaptation: a clear midday (this luminance) gets the exposure DAY_EXPOSURE; darker scenes open the eye on a compressed scale. */
const LA_REF = 0.2;
const DAY_EXPOSURE = 0.85;
const ADAPT_K = 0.82;
/**
 * The exposure the eye settles at for an adapting luminance: compressed (each tenfold drop in
 * light opens it ×6.6), and below dusk levels the rods take over and it keeps opening almost
 * in proportion, so moonlit ground stays visible.
 */
function adaptFor(La: number): number {
  const lr = Math.log10(LA_REF / Math.max(La, 1e-12));
  const k = lr <= 3 ? ADAPT_K * lr : ADAPT_K * 3 + 0.95 * (lr - 3);
  return Math.min(5e8, Math.max(0.05, DAY_EXPOSURE * Math.pow(10, k)));
}
/** The natural night sky at the zenith (airglow, zodiacal light, unresolved stars), cd/m². */
const NIGHT_SKY_CD = 1.7e-4;
/** Light pollution added at the zenith on a clear night (from the Bortle scale), cd/m². */
const LP_CD: Record<Setting, number> = { wild: 0, rural: 1.6e-4, town: 1.5e-3, city: 6.5e-3 };
/** The brightest parts of the Milky Way, cd/m². */
const MILKY_CD = 6e-4;
const GROUND_ALBEDO = 0.2;
const SKY_R = 5000;

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lum = (v: THREE.Vector3) => 0.2126 * v.x + 0.7152 * v.y + 0.0722 * v.z;
const unitLum = (x: number, y: number, z: number) => {
  const l = 0.2126 * x + 0.7152 * y + 0.0722 * z;
  return new THREE.Vector3(x / l, y / l, z / l);
};
const LP_COLOR = unitLum(1.0, 0.74, 0.48); // sodium and warm LED, scattered
const NIGHT_COLOR = unitLum(0.86, 1.0, 1.06);
const MOON_COLOR = unitLum(1.0, 0.96, 0.9); // the regolith reddens sunlight a little
const MILKY_COLOR = unitLum(1.0, 0.96, 0.9);

const DOME_VERT = /* glsl */ `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`;

const DOME_FRAG = /* glsl */ `
${ATMOS_GLSL}
${ATMOS_SAMPLE_GLSL}
${SKYVIEW_UV_GLSL}
${FOG_SUNWARD_GLSL}
uniform sampler2D uSkyView;
uniform vec3 uSunDir;
uniform vec3 uSunE;
uniform float uCamH;
uniform vec3 uGroundL;   // the plain beyond the horizon (pre-exposed radiance)
uniform vec3 uNightLU;   // natural night sky at the zenith (pre-exposed)
uniform vec3 uGlowL;     // light pollution at the zenith (pre-exposed)
uniform sampler2D uMilky;
uniform vec3 uMilkyL;
uniform mat3 uEqToWorld;
uniform vec3 uFogCol;
uniform vec3 uFogSunCol;
uniform vec3 uSunHz;
uniform float uFogSky;
uniform float uDiscCap;
varying vec3 vDir;
void main() {
  vec3 dir = normalize( vDir );
  vec4 sv = texture2D( uSkyView, skyViewUv( dir ) );
  vec3 L = sv.rgb;
  float el = asin( clamp( dir.y, -1.0, 1.0 ) );
  if ( dir.y < 0.0 ) {
    L += sv.a * uGroundL; // the ground continues, seen through the air
  } else {
    vec3 T = transmittanceTo( RG + uCamH, dir.y );
    // airglow shines from a thin shell ~90 km up: seen through more of it toward the horizon (van Rhijn)
    float s = ( RG / ( RG + 90.0 ) ) * sqrt( max( 1.0 - dir.y * dir.y, 0.0 ) );
    L += uNightLU * T / sqrt( 1.0 - s * s );
    vec3 eq = transpose( uEqToWorld ) * dir;
    float mw = texture2D( uMilky, vec2( atan( eq.y, eq.x ) / ( 2.0 * PI_A ), 0.5 + asin( clamp( eq.z, -1.0, 1.0 ) ) / PI_A ) ).r;
    L += uMilkyL * pow( mw, 1.3 ) * T;
#ifndef ENV_DOME
    // the sun's disc (0.53°), limb-darkened, dimmed and reddened by the air
    const float R = 0.004654;
    float x = 2.0 * asin( min( length( dir - uSunDir ) * 0.5, 1.0 ) ) / R;
    if ( x < 1.6 ) {
      float mu = sqrt( max( 1.0 - x * x, 0.0 ) );
      float fw = max( fwidth( x ), 1e-3 );
      float aa = 1.0 - smoothstep( 1.0 - fw, 1.0 + fw, x );
      vec3 Ld = uSunE * T / ( PI_A * R * R * 0.8 ) * ( 1.0 - 0.6 * ( 1.0 - mu ) ) * aa;
      float m = max( max( Ld.r, Ld.g ), Ld.b );
      L += Ld * min( 1.0, uDiscCap / max( m, 1e-6 ) );
    }
#endif
  }
  // the glow of towns, strongest low over the horizon
  L += uGlowL * ( 0.4 + 2.4 * exp( -max( el, 0.0 ) / 0.16 ) );
  // in fog the sky becomes the fog, thinning a little overhead
  vec3 haze = mix( uFogCol, uFogSunCol, sunwardFactor( dir.xz, uSunHz ) );
  L = mix( L, haze, uFogSky * ( 1.0 - 0.25 * max( dir.y, 0.0 ) ) );
  gl_FragColor = vec4( L, 1.0 );
}`;

export class SkySystem {
  readonly atmosphere: Atmosphere;
  readonly night: NightSky;
  readonly sun: THREE.DirectionalLight;
  readonly moonLight: THREE.DirectionalLight;
  /** Not in the scene (sky light reaches surfaces through the environment map): its colour is the sky light on the ground, for the particles. */
  readonly hemi: THREE.HemisphereLight;
  readonly fog: THREE.FogExp2;
  readonly aerial: AerialPerspectiveEffect;
  private dome: THREE.Mesh;
  private domeMat: THREE.ShaderMaterial;
  private pmrem: THREE.PMREMGenerator;
  private envScene = new THREE.Scene();
  private envTarget: THREE.WebGLRenderTarget | null = null;
  private envExposure = 1;
  private lastEnvAt = -1e9;
  private lastEnvAlt = -999;
  private lastEnvCloud = -1;
  private lastEnvAod = -1;
  private envIn = 0;
  private wx: WeatherState | null = null;
  private air: AirNow | null = null;
  private surroundings: Setting = 'town';
  /** Share of direct sun/moon light that gets through the clouds on average, 0..1. */
  private direct = 1;
  /** What still dims the sun where there is no cloud overhead: thin cirrus and rain. (Clouds cast real shadows.) */
  private thin = 1;
  /** How dark the cloud deck is from below: 0 thin or none .. 1 deep storm cloud. */
  private thick = 0;
  /** Blowing dust in the air, 0..1. */
  private dust = 0;
  private adapted = -1;
  private u: Record<string, THREE.IUniform>;
  private tmp = new THREE.Vector3();
  /**
   * Light the volumetric clouds need (pre-exposed): the sun (or moon) as it is above the
   * clouds (still lit after sunset up high), sky light from above, light from below (the
   * ground, and town lights at night), the fog, and the clear air's extinction (per metre at
   * the ground, molecules and haze) for fading distant clouds.
   */
  readonly cloudLight = {
    sun: new THREE.Color(),
    moon: new THREE.Color(),
    ambTop: new THREE.Color(),
    ambBottom: new THREE.Color(),
    fogSky: 0,
    horizon: 0,
    airRay: RAYLEIGH_EXT_G / 1000,
    airMie: 0.0001,
    fogExt: 0,
  };
  /** Pre-exposure: how open the eye is (everything in the sky is multiplied by it). */
  exposure = DAY_EXPOSURE;
  /** For things kept in display units (lightning): what the old fixed exposure curve gave. */
  displayGain = 1;
  /** 0 in daylight .. 1 fully dark-adapted (for the eye's night vision). */
  nightVision = 0;
  /** The air now, for the HUD. */
  airInfo = { aod: 0.12, fromData: false, pm25: 0 };
  state: SkyState | null = null;

  /**
   * Exposure for a particular view on top of the adaptation: like an eye, it stops down when
   * looking toward a low, bright sun, and opens back up looking away.
   */
  exposureFor(camera: THREE.Camera): number {
    const s = this.state;
    if (!s) return 1;
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    const toSun = new THREE.Vector3(...s.sunDir);
    const facing = THREE.MathUtils.smoothstep(fwd.dot(toSun), 0.55, 0.97);
    const sunUp = THREE.MathUtils.smoothstep(s.sunAlt, -2, 6);
    const low = 1 - THREE.MathUtils.smoothstep(s.sunAlt, 20, 60); // a high sun is rarely in view
    return 1 - 0.45 * facing * sunUp * (0.5 + 0.5 * low) * this.thin;
  }

  constructor(
    renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
    lat: number,
    lon: number,
  ) {
    this.atmosphere = new Atmosphere(renderer);
    this.night = new NightSky(lat, lon, this.atmosphere.uniforms);
    scene.add(this.night.group);

    this.u = {
      ...this.atmosphere.uniforms,
      uGroundL: { value: new THREE.Vector3() },
      uNightLU: { value: new THREE.Vector3() },
      uGlowL: { value: new THREE.Vector3() },
      uMilky: { value: this.night.milkyWay },
      uMilkyL: { value: new THREE.Vector3() },
      uEqToWorld: this.night.eqToWorld,
      uFogCol: { value: new THREE.Color() },
      uFogSunCol: { value: new THREE.Color() },
      uSunHz: { value: new THREE.Vector3(0, 0, -1) },
      uFogSky: { value: 0 },
      uDiscCap: { value: 150 },
    };
    const domeMat = (env: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: this.u,
        vertexShader: DOME_VERT,
        fragmentShader: DOME_FRAG,
        defines: env ? { ENV_DOME: '' } : {},
        side: THREE.BackSide,
        depthWrite: false,
        depthTest: false,
        fog: false,
      });
    this.domeMat = domeMat(false);
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(SKY_R, 96, 48), this.domeMat);
    this.dome.renderOrder = -10;
    this.dome.frustumCulled = false;
    this.dome.name = 'sky';
    scene.add(this.dome);
    const envDome = new THREE.Mesh(new THREE.SphereGeometry(4500, 64, 32), domeMat(true));
    envDome.renderOrder = -10;
    this.envScene.add(envDome);
    this.pmrem = new THREE.PMREMGenerator(renderer);

    this.aerial = new AerialPerspectiveEffect(this.atmosphere.aerial.texture, this.atmosphere.skyView.texture, this.u.uGroundL as { value: THREE.Vector3 }, [
      GROUND_EXTENT * 0.7,
      GROUND_EXTENT * 0.985,
    ]);

    this.fog = new THREE.FogExp2(0x1a1e24, 0);
    scene.fog = this.fog;

    this.sun = new THREE.DirectionalLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -14;
    sc.right = 14;
    sc.top = 14;
    sc.bottom = -14;
    sc.near = 1;
    sc.far = 120;
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.025;
    this.sun.shadow.radius = 4;
    scene.add(this.sun, this.sun.target);

    this.moonLight = new THREE.DirectionalLight(0xffffff, 0);
    scene.add(this.moonLight, this.moonLight.target);

    this.hemi = new THREE.HemisphereLight(0xffffff, 0x000000, 1);
  }

  /**
   * Update everything for the sky state. `focus` is where shadows should be sharp; `snap`
   * after a jump in time (the eye adapts at once instead of over a second or two).
   */
  update(s: SkyState, camera: THREE.PerspectiveCamera, focus: THREE.Vector3, timeSec: number, opts: { date: Date; dt: number; snap: boolean }) {
    this.state = s;
    const A = this.atmosphere;
    const sunDir = new THREE.Vector3(...s.sunDir);
    const moonDir = new THREE.Vector3(...s.moonDir);
    const alt = s.sunAlt;
    const wx = this.wx;
    const cov = wx ? cloudTotal(wx) : 0;
    const vis = wx ? Math.max(wx.visibility, 50) : 24000;
    const D = Math.PI / 180;

    // --- the air: aerosols from the air-quality data, else from the visibility -------------
    this.updateAir(vis);

    // --- light reaching the ground (physical units) -------------------------------------
    const camH = Math.max(camera.position.y, 1) * 0.001;
    // the sun's disc sets over half a degree: fade it as it goes
    const discUp = smooth(-0.27, 0.27, alt);
    const Tsun = A.transmittanceCPU(camH, Math.max(sunDir.y, 0.0005), new THREE.Vector3()).multiplyScalar(discUp);
    const moonUp = smooth(-0.27, 0.27, s.moonAlt);
    const Tmoon = A.transmittanceCPU(camH, Math.max(moonDir.y, 0.0005), new THREE.Vector3()).multiplyScalar(moonUp);
    const phaseAngle = 360 * Math.abs(s.moonPhase - 0.5);
    const moonE = SUN_E * MOON_E_FULL * Math.pow(10, -0.4 * (0.026 * phaseAngle + 4e-9 * phaseAngle ** 4));
    if (opts.snap || !A.probeReady) {
      // a jump in time: measure the new sky first, so the eye adapts to it and not to the old one
      // (measured at a rough guess of the eye: the sky dims about tenfold per 3° of twilight)
      const guess = Math.max(LA_REF * Math.pow(10, Math.min(alt, 0) / 3.2), 3e-9);
      const pre = adaptFor(guess);
      A.update(
        camera,
        { sunDir, sunE: new THREE.Vector3(SUN_E * pre, SUN_E * pre, SUN_E * pre), moonDir, moonE: MOON_COLOR.clone().multiplyScalar(moonE * pre), exposure: pre },
        { map: null, params: cloudShadow.params.value, cloudBase: 1500, shafts: 0 },
        true,
      );
    }
    const sinSun = Math.max(Math.sin(alt * D), 0);
    const sinMoon = Math.max(Math.sin(s.moonAlt * D), 0);
    // direct light on level ground, clear sky
    const Edir = Tsun.clone().multiplyScalar(SUN_E * sinSun).add(Tmoon.clone().multiply(MOON_COLOR).multiplyScalar(moonE * sinMoon));
    const P = A.probe;
    const nightL = NIGHT_COLOR.clone().multiplyScalar(NIGHT_SKY_CD / CD_PER_UNIT);
    const lpL = LP_COLOR.clone().multiplyScalar(
      (LP_CD[this.surroundings] / CD_PER_UNIT) * (1 + 1.2 * Math.min(A.params.aod, 1.5)) * (1 + 3 * cov),
    );
    // sky light: the clear part of the sky, plus what the clouds pass on of the light above them (greyed)
    const skyE = P.skyE.clone().addScaledVector(nightL, Math.PI).addScaledVector(lpL, Math.PI * 1.8);
    const tau = THREE.MathUtils.lerp(0.42, 0.05, this.thick);
    const above = Edir.clone().add(P.skyE);
    const grey = lum(above);
    const cloudE = above.lerp(new THREE.Vector3(grey, grey, grey * 1.02), 0.7).multiplyScalar(cov * tau);
    const Ediff = skyE.clone().multiplyScalar(1 - cov).add(cloudE).addScaledVector(lpL, Math.PI * 1.8 * cov);
    const Eground = Edir.clone().multiplyScalar(this.direct).add(Ediff);

    // --- eye adaptation -----------------------------------------------------------------
    const overcastL = lum(cloudE) / Math.PI;
    const skyLum = lum(P.mean) * (1 - cov) + overcastL * cov + lum(nightL) * 1.5 + lum(lpL) * 1.8;
    const La = 0.5 * skyLum + 0.5 * ((GROUND_ALBEDO * lum(Eground)) / Math.PI);
    const target = adaptFor(La);
    if (this.adapted < 0 || opts.snap) this.adapted = target;
    else {
      // brighter: the eye stops down within a second; darker: it opens up more slowly
      const tauA = target < this.adapted ? 0.6 : 1.8;
      this.adapted = Math.exp(Math.log(this.adapted) + (Math.log(target) - Math.log(this.adapted)) * (1 - Math.exp(-opts.dt / tauA)));
    }
    const ex = this.adapted;
    this.exposure = ex;
    this.nightVision = smooth(3.2, 6.2, Math.log10(ex));
    this.displayGain = THREE.MathUtils.lerp(3.6, 0.52, smooth(-10, 14, alt));

    // --- the atmosphere tables (pre-exposed) ------------------------------------------------
    const sunEv = new THREE.Vector3(SUN_E * ex, SUN_E * ex, SUN_E * ex);
    const moonEv = MOON_COLOR.clone().multiplyScalar(moonE * ex);
    const cs = cloudShadow.params.value;
    A.update(
      camera,
      { sunDir, sunE: sunEv, moonDir, moonE: moonEv, exposure: ex },
      { map: cloudShadow.map.value, params: cs, cloudBase: wx ? wx.cloudBase : 1500, shafts: 1 },
      opts.snap,
    );
    this.aerial.setCamera(camera);

    // --- sunlight and moonlight ---------------------------------------------------------
    const tl = lum(Tsun);
    if (tl > 1e-9) this.sun.color.setRGB(Tsun.x / tl, Tsun.y / tl, Tsun.z / tl);
    this.sun.intensity = SUN_E * tl * ex * this.thin;
    this.sun.shadow.radius = 4 + 10 * (1 - this.direct); // a hazy sun casts soft shadows
    this.sun.position.copy(focus).addScaledVector(sunDir, 60);
    this.sun.target.position.copy(focus);
    this.sun.castShadow = tl * this.thin > 0.003;
    const ml = lum(Tmoon);
    if (ml > 1e-9) this.moonLight.color.setRGB((Tmoon.x * MOON_COLOR.x) / ml, (Tmoon.y * MOON_COLOR.y) / ml, (Tmoon.z * MOON_COLOR.z) / ml);
    this.moonLight.intensity = moonE * ml * ex * this.direct;
    this.moonLight.position.copy(focus).addScaledVector(moonDir, 60);
    this.moonLight.target.position.copy(focus);
    this.moonLight.castShadow = false;

    // sky light on the ground (for the particles: the scene gets it from the environment map)
    this.hemi.color.setRGB(Ediff.x * ex, Ediff.y * ex, Ediff.z * ex);
    this.hemi.groundColor.setRGB(Eground.x, Eground.y, Eground.z).multiplyScalar(GROUND_ALBEDO * ex);
    this.hemi.intensity = 1;

    // --- the dome -----------------------------------------------------------------------
    const u = this.u;
    (u.uGroundL.value as THREE.Vector3).copy(Eground).multiplyScalar((GROUND_ALBEDO * ex) / Math.PI);
    (u.uNightLU.value as THREE.Vector3).copy(nightL).multiplyScalar(ex);
    (u.uGlowL.value as THREE.Vector3).copy(lpL).multiplyScalar(ex);
    (u.uMilkyL.value as THREE.Vector3).copy(MILKY_COLOR).multiplyScalar((MILKY_CD / CD_PER_UNIT) * ex);
    this.dome.position.copy(camera.position);
    const hz = new THREE.Vector3(sunDir.x, 0, sunDir.z);
    if (hz.lengthSq() > 1e-8) (u.uSunHz.value as THREE.Vector3).copy(hz.normalize());
    fogSunDir.x = (u.uSunHz.value as THREE.Vector3).x;
    fogSunDir.z = (u.uSunHz.value as THREE.Vector3).z;

    // --- the night sky ------------------------------------------------------------------
    this.night.setTime(opts.date);
    const wind = wx ? wx.windSpeed : 2;
    this.night.update(camera, timeSec, {
      exposure: ex,
      nightL: nightL.clone().add(lpL.clone().multiplyScalar(1.3)),
      sunDir,
      moonDir,
      moonFraction: s.moonFraction,
      sunE: SUN_E * ex,
      moonT: Tmoon.clone().divideScalar(Math.max(moonUp, 1e-6)).multiplyScalar(s.moonAlt > -1 ? 1 : 0),
      turbulence: smooth(1, 14, wind),
    });

    // --- the fog that is left: the weather's mist, fog and rain beyond the haze ----------
    const away = P.horizonAway.clone().multiplyScalar(1 - cov).addScaledVector(new THREE.Vector3(1, 1, 1.03), overcastL * 0.95 * cov);
    const toward = P.horizonSun.clone().multiplyScalar(1 - cov).addScaledVector(new THREE.Vector3(1, 1, 1.03), overcastL * 1.05 * cov);
    const glow = lpL.clone().multiplyScalar(2.8).add(nightL);
    away.add(glow).multiplyScalar(ex);
    toward.add(glow).multiplyScalar(ex);
    this.fog.color.setRGB(away.x, away.y, away.z);
    fogSunColor.r = toward.x;
    fogSunColor.g = toward.y;
    fogSunColor.b = toward.z;
    (u.uFogCol.value as THREE.Color).copy(this.fog.color);
    (u.uFogSunCol.value as THREE.Color).setRGB(toward.x, toward.y, toward.z);
    // visibility = 3.912 / extinction; what the clear air already takes needs no fog
    const fogExt = Math.max(0, 3.912 / vis - A.groundExtinction);
    // exp² fog reaches the Koschmieder 2% at 1.978 / density
    this.fog.density = fogExt * (1.978 / 3.912);
    u.uFogSky.value = smooth(2500, 150, vis);

    // --- the clouds' light ----------------------------------------------------------------
    const cl = this.cloudLight;
    // sunlight a few km up: on a grazing path after sunset (the clouds' own test hides it once the Earth's shadow reaches them)
    const T3 = A.transmittanceCPU(3, Math.max(sunDir.y, -0.03), this.tmp);
    cl.sun.setRGB(T3.x, T3.y, T3.z).multiplyScalar(SUN_E * ex * 1.6);
    const Tm3 = A.transmittanceCPU(3, Math.max(moonDir.y, -0.03), new THREE.Vector3());
    cl.moon.setRGB(Tm3.x * MOON_COLOR.x, Tm3.y * MOON_COLOR.y, Tm3.z * MOON_COLOR.z).multiplyScalar(moonE * ex * 1.6);
    cl.ambTop.setRGB(P.mean.x, P.mean.y, P.mean.z).multiplyScalar(1.1 * ex).add(new THREE.Color(nightL.x, nightL.y, nightL.z).multiplyScalar(ex));
    // from below: the lit ground, the horizon's haze, and town lights reflected off the cloud base
    cl.ambBottom
      .setRGB(Eground.x, Eground.y, Eground.z)
      .multiplyScalar((GROUND_ALBEDO * ex) / Math.PI)
      .add(new THREE.Color(P.horizonAway.x, P.horizonAway.y, P.horizonAway.z).multiplyScalar(0.5 * ex))
      .add(new THREE.Color(lpL.x, lpL.y, lpL.z).multiplyScalar((6 * ex) / (1 + 3 * cov)));
    cl.fogSky = u.uFogSky.value as number;
    cl.horizon = 0;
    cl.airRay = RAYLEIGH_EXT_G / 1000;
    cl.airMie = mieExtAtGround(A.params.aod) / 1000;
    cl.fogExt = fogExt;

    this.updateEnvironment(alt, timeSec, cov, ex);
  }

  /** The aerosols: from the air-quality data when there is some, else from the visibility; dust storms on top. */
  private updateAir(vis: number) {
    const wx = this.wx;
    let aod: number;
    let dustShare = 0;
    let smoke = 0;
    if (this.air) {
      aod = this.air.aod;
      dustShare = Math.min(1, this.air.dust / Math.max(this.air.pm10, 1));
      // lots of fine particles and little dust: smoke and smog, which absorb a little
      smoke = smooth(0.5, 0.8, this.air.pm25 / Math.max(this.air.pm10, 1)) * smooth(40, 150, this.air.pm25);
    } else {
      // visibility = 3.912 / extinction, aerosols mostly in the lowest 1.2 km
      aod = 1.2 * (3.912 / (vis / 1000) - RAYLEIGH_EXT_G) * 0.8;
      // low visibility in rain, fog or very humid air is water, not aerosol
      if (wx && (wx.precipRate > 0.2 || wx.humidity > 0.96)) aod = Math.min(aod, 0.45);
      aod = Math.min(2.5, Math.max(0.05, aod));
    }
    aod += 2.2 * this.dust;
    dustShare = Math.max(dustShare, Math.min(1, this.dust * 1.5));
    const clean = [0.95, 0.95, 0.95];
    const dusty = [0.96, 0.9, 0.76];
    const sooty = [0.86, 0.86, 0.85];
    const albedo = clean.map((c, i) => {
      const d = c + (dusty[i] - c) * dustShare;
      return d + (sooty[i] - d) * smoke;
    }) as [number, number, number];
    this.atmosphere.setParams({ aod: Math.min(3, aod), albedo, mieG: 0.74 + 0.06 * dustShare });
    this.airInfo = { aod: this.atmosphere.params.aod, fromData: !!this.air, pm25: this.air?.pm25 ?? 0 };
  }

  /** Re-light reflections on the next update (e.g. after jumping to another time). */
  refreshEnvironment() {
    // a few frames on: the clouds must redraw their panorama for the new light first
    this.envIn = 3;
  }

  /** Re-light reflections from the sky every so often (or when the light changes a lot). */
  private updateEnvironment(alt: number, timeSec: number, cover: number, ex: number) {
    const aod = this.atmosphere.params.aod;
    const twilight = alt < 12 && alt > -18;
    if (this.envIn > 0) this.envIn--;
    const due =
      this.envIn === 1 ||
      timeSec - this.lastEnvAt > 30 || // the clouds in the reflections drift too
      Math.abs(alt - this.lastEnvAlt) > (twilight ? 0.6 : 2) ||
      Math.abs(cover - this.lastEnvCloud) > 0.04 ||
      Math.abs(aod - this.lastEnvAod) > 0.05 * Math.max(aod, 0.2);
    if (due) {
      this.lastEnvCloud = cover;
      this.lastEnvAt = timeSec;
      this.lastEnvAlt = alt;
      this.lastEnvAod = aod;
      this.envExposure = ex;
      const target = this.pmrem.fromScene(this.envScene, 0, 1, 7000);
      this.envTarget?.dispose();
      this.envTarget = target;
      this.scene.environment = target.texture;
    }
    // the map was lit for the eye of the moment it was made: follow the eye since
    this.scene.environmentIntensity = ex / this.envExposure;
  }

  /**
   * The volumetric clouds as an azimuth × elevation panorama (premultiplied light,
   * transmittance in alpha): laid over the sky that reflections are lit from, so
   * puddles and wet ground reflect the real clouds.
   */
  setCloudPanorama(tex: THREE.Texture) {
    const material = new THREE.ShaderMaterial({
      uniforms: { uPano: { value: tex } },
      vertexShader: /* glsl */ `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uPano; varying vec3 vDir;
        void main() {
          vec3 d = normalize( vDir );
          float el = asin( clamp( d.y, -1.0, 1.0 ) );
          if ( el < -0.1 ) discard;
          vec2 uv = vec2( atan( d.x, -d.z ) / 6.2831853 + 0.5, ( el + 0.1 ) / 1.6707963 );
          gl_FragColor = texture2D( uPano, uv );
        }`,
      side: THREE.BackSide,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.SrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(4000, 48, 24), material);
    dome.renderOrder = 1;
    dome.frustumCulled = false;
    this.envScene.add(dome);
  }

  /** Blowing dust in the air (0..1), from the airborne particles. */
  setDust(amount: number) {
    this.dust += (amount - this.dust) * 0.05;
  }

  /** The air quality now (null without data: the visibility stands in). */
  setAir(a: AirNow | null) {
    this.air = a;
  }

  /** The place's surroundings: how much town light glows in the night sky. */
  setSurroundings(s: Setting) {
    this.surroundings = s;
  }

  /** The weather to show, every frame before {@link update}: how much sun gets through. */
  setWeather(w: WeatherState) {
    this.wx = w;
    const wet = smooth(0, 8, w.precipRate);
    // direct light through the layers: low cloud blocks most, thin high cloud least
    this.thin = (1 - 0.15 * w.cloudHigh) * (1 - 0.3 * wet);
    this.direct =
      (1 - 0.85 * Math.pow(w.cloudLow, 1.5)) *
      (1 - 0.45 * Math.pow(w.cloudMid, 1.5)) *
      (1 - 0.15 * w.cloudHigh) *
      (1 - 0.3 * wet);
    // deep, raining low+mid cloud lets through only a few percent of daylight
    this.thick = Math.min(1, w.cloudLow * w.cloudMid * (0.25 + smooth(0.5, 25, w.precipRate)));
  }

  setShadowSize(size: number) {
    this.sun.shadow.mapSize.set(size, size);
    this.sun.shadow.map?.dispose();
    (this.sun.shadow as any).map = null;
  }
}
