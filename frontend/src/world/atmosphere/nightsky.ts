/**
 * The real night sky over the place, at the real time:
 *
 * - 5,044 stars to magnitude 6 (from the Hipparcos-based catalogue in d3-celestial), placed
 *   by right ascension and declination through the local sidereal time; brightness from
 *   magnitude, colour from the B–V index; dimmed and reddened by the air (the same
 *   transmittance tables as the sky); twinkling more near the horizon and in windy air;
 * - the planets Mercury to Saturn from astronomy-engine, as bright steady points;
 * - the Milky Way, from its brightness contours, as a faint band rotated into place;
 * - the moon: a real lunar map, lit by the sun from where the sun really is (so the phase and
 *   the tilt of the crescent are right), with earthshine on the dark part.
 *
 * Whether a star shows depends on the sky behind it: the limiting magnitude follows the sky's
 * brightness (twilight, moonlight, light pollution, haze), as the eye's threshold does.
 * Light values are pre-exposed like everything else in the sky.
 */
import * as THREE from 'three';
import { Body, Equator, Illumination, Observer, SiderealTime } from 'astronomy-engine';
import starsUrl from '../../assets/sky/stars.bin?url';
import moonUrl from '../../assets/sky/moon.webp';
import milky from '../../assets/sky/milkyway.json';
import { ATMOS_GLSL, ATMOS_SAMPLE_GLSL, SKYVIEW_UV_GLSL } from './atmosphere';

/** Scene radiance unit in cd/m² (1 unit of light ≡ this many lux; the sun above the air is 4.2 units ≈ 128,000 lux). */
export const CD_PER_UNIT = 30500;
const SKY_R = 4800;

/** Colour of a star from its B–V index: black-body temperature → linear sRGB, unit luminance. */
function starColor(bv: number): [number, number, number] {
  const T = Math.min(25000, Math.max(1667, 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62))));
  const t = 1000 / T;
  const x = T <= 4000 ? -0.2661239 * t ** 3 - 0.2343589 * t ** 2 + 0.8776956 * t + 0.17991 : -3.0258469 * t ** 3 + 2.1070379 * t ** 2 + 0.2226347 * t + 0.24039;
  const y =
    T <= 2222
      ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
      : T <= 4000
        ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
        : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  const X = x / y;
  const Z = (1 - x - y) / y;
  let r = Math.max(0, 3.2406 * X - 1.5372 - 0.4986 * Z);
  let g = Math.max(0, -0.9689 * X + 1.8758 + 0.0415 * Z);
  let b = Math.max(0, 0.0557 * X - 0.204 + 1.057 * Z);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b || 1;
  r /= lum;
  g /= lum;
  b /= lum;
  // starlight is too faint for the eye to see much colour: about half saturated
  const k = 0.5;
  return [1 + (r - 1) * k, 1 + (g - 1) * k, 1 + (b - 1) * k];
}

const STAR_VERT = /* glsl */ `
${ATMOS_GLSL}
${ATMOS_SAMPLE_GLSL}
${SKYVIEW_UV_GLSL}
attribute vec4 aStar;   // flux relative to magnitude 0, seed, twinkle amount, extra size (px)
attribute vec3 aColor;
uniform mat3 uEqToWorld;
uniform sampler2D uSkyView;
uniform float uCamH;
uniform float uExposure;  // the pre-exposure (to judge the sky's real brightness)
uniform vec3 uNightL;     // sky light the sky view doesn't hold: airglow, light pollution (physical)
uniform float uTime;
uniform float uTwinkle;
uniform vec3 uMoonDirS;
uniform float uCdPerUnit;
uniform float uDisplay;  // display units → the scene's (≈ 1 / the exposure after the sky)
varying vec3 vCol;
varying float vSigma;
void main() {
  vec3 dir = normalize( uEqToWorld * position );
  vec3 T = lightTransmittance( RG + uCamH, dir.y );
  float Tl = dot( T, vec3( 0.2126, 0.7152, 0.0722 ) );
  // the eye's threshold against the sky behind the star (Schaefer's limiting magnitude)
  vec3 sky = texture2D( uSkyView, skyViewUv( dir ) ).rgb / uExposure + uNightL;
  float B = max( dot( sky, vec3( 0.2126, 0.7152, 0.0722 ) ) * uCdPerUnit, 1e-6 );
  float b = 12.58 - 2.5 * log2( B ) * 0.30103;
  float mLim = 7.93 - 5.0 * log2( pow( 10.0, 4.316 - b / 5.0 ) + 1.0 ) * 0.30103;
  float mag = -2.5 * log2( max( aStar.x * Tl, 1e-12 ) ) * 0.30103;
  // how far above the eye's threshold it is, in magnitudes
  float over = mLim - mag;
  float seen = smoothstep( -0.4, 0.8, over );
  // scintillation: stronger through more air (near the horizon) and in turbulent air
  float X = 1.0 / max( dir.y, 0.06 );
  float amp = aStar.z * min( 0.75, uTwinkle * pow( X, 1.25 ) );
  float s = aStar.y * 100.0;
  float tw = 1.0 + amp * ( 0.5 * sin( uTime * 11.3 + s ) + 0.3 * sin( uTime * 17.9 + s * 1.7 ) + 0.2 * sin( uTime * 6.1 + s * 2.3 ) );
  // hidden behind the moon's disc
  float behind = 1.0 - smoothstep( 0.999986, 0.999992, dot( dir, uMoonDirS ) );
  // A point of light looks far brighter to the eye than one dim pixel can show, and the eye
  // compresses the range between stars: a star at the threshold is a faint dot, each magnitude
  // above it ×1.65 brighter (not ×2.5). In display units (not pre-exposed).
  float peak = 0.08 * pow( 10.0, 0.4 * 0.6 * max( over, 0.0 ) ) * seen * max( tw, 0.0 ) * behind;
  peak = min( peak, 6.0 );
  float sigma = 0.7 + aStar.w;
  vCol = aColor * ( T / max( Tl, 1e-4 ) ) * peak * uDisplay; // the air reddens it (its dimming is in the magnitude)
  vSigma = sigma;
  gl_PointSize = ceil( sigma * 6.0 );
  vec4 clip = projectionMatrix * viewMatrix * vec4( cameraPosition + dir * ${SKY_R.toFixed(1)}, 1.0 );
  // below the horizon, or too faint to matter: off the screen
  gl_Position = ( dir.y < -0.02 || peak < 1e-4 ) ? vec4( 2.0, 2.0, 2.0, 1.0 ) : clip;
}`;

const STAR_FRAG = /* glsl */ `
varying vec3 vCol;
varying float vSigma;
void main() {
  vec2 c = ( gl_PointCoord - 0.5 ) * ceil( vSigma * 6.0 );
  float g = exp( -dot( c, c ) / ( 2.0 * vSigma * vSigma ) );
  gl_FragColor = vec4( vCol * g, 1.0 );
}`;

const MOON_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`;

const MOON_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uToward;   // from the moon to the viewer
uniform vec3 uSunDirM;  // toward the sun
uniform float uSunE;    // pre-exposed sunlight on the moon
uniform float uEarthE;  // pre-exposed earthshine on the moon
uniform vec3 uT;        // the air's transmittance toward the moon
uniform float uScale;   // display compression of its brightness (one factor for the whole disc)
varying vec2 vUv;
const float PI_M = 3.14159265;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r2 = dot( p, p );
  float fw = fwidth( r2 ) * 1.5;
  float edge = 1.0 - smoothstep( 1.0 - fw, 1.0, r2 );
  if ( edge <= 0.0 ) discard;
  vec3 nl = vec3( p, sqrt( max( 1.0 - r2, 0.0 ) ) );
  vec3 n = normalize( uRight * nl.x + uUp * nl.y + uToward * nl.z );
  // the near side faces us: longitude 0 at the disc's centre, north up (the moon's axis is close to the sky's)
  float lon = atan( nl.x, nl.z );
  float lat = asin( clamp( nl.y, -1.0, 1.0 ) );
  vec3 albedo = texture2D( uMap, vec2( 0.5 + lon / ( 2.0 * PI_M ), 0.5 + lat / PI_M ) ).rgb;
  // Lommel–Seeliger: the regolith scatters back so the full moon looks flat, not shaded like a ball
  float mu0 = dot( n, uSunDirM );
  float mu = max( nl.z, 0.0 );
  float lit = mu0 > 0.0 ? 2.0 * mu0 / ( mu0 + mu + 1e-4 ) : 0.0;
  // opposition surge near full moon
  float alpha = acos( clamp( dot( uSunDirM, uToward ), -1.0, 1.0 ) );
  lit *= 1.0 + 0.35 * exp( -alpha / 0.12 );
  vec3 L = albedo * 0.115 * ( uSunE * lit + uEarthE ) * uT * uScale;
  gl_FragColor = vec4( L * edge, 1.0 );
}`;

export interface NightLight {
  /** Pre-exposure. */
  exposure: number;
  /** Physical sky light not in the sky view (airglow + light pollution at the zenith). */
  nightL: THREE.Vector3;
  sunDir: THREE.Vector3;
  moonDir: THREE.Vector3;
  moonFraction: number;
  /** Pre-exposed sunlight above the air (scalar). */
  sunE: number;
  /** Air transmittance toward the moon. */
  moonT: THREE.Vector3;
  /** Turbulence: 0 calm .. 1 very windy. */
  turbulence: number;
}

export class NightSky {
  readonly group = new THREE.Group();
  /** Equatorial (J2000) → world rotation for the current place and time. */
  readonly eqToWorld = { value: new THREE.Matrix3() };
  /** The Milky Way's brightness (0..1) by right ascension and declination. */
  readonly milkyWay: THREE.CanvasTexture;
  private stars: THREE.Points | null = null;
  private planets: THREE.Points;
  private starMat: THREE.ShaderMaterial;
  private planetMat: THREE.ShaderMaterial;
  private moon: THREE.Mesh;
  private moonMat: THREE.ShaderMaterial;
  private observer: Observer;
  private lastPlanets = -1e12;
  private tmpV = new THREE.Vector3();

  constructor(
    private lat: number,
    private lon: number,
    atmosUniforms: Record<string, THREE.IUniform>,
  ) {
    this.observer = new Observer(lat, lon, 0);
    const common = {
      ...atmosUniforms,
      uEqToWorld: this.eqToWorld,
      uExposure: { value: 1 },
      uNightL: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uTwinkle: { value: 0.1 },
      uMoonDirS: { value: new THREE.Vector3(0, -1, 0) },
      uCdPerUnit: { value: CD_PER_UNIT },
      uDisplay: { value: 1 },
    };
    const mat = () =>
      new THREE.ShaderMaterial({
        uniforms: common,
        vertexShader: STAR_VERT,
        fragmentShader: STAR_FRAG,
        transparent: true,
        depthWrite: false,
        depthTest: true,
        blending: THREE.AdditiveBlending,
        fog: false,
      });
    this.starMat = mat();
    this.planetMat = mat();

    // planets: filled in by update()
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(5 * 3), 3));
    pg.setAttribute('aStar', new THREE.BufferAttribute(new Float32Array(5 * 4), 4));
    const pc = new Float32Array(5 * 3);
    const tints: [number, number, number][] = [starColor(0.9), starColor(0.8), starColor(1.4), starColor(0.85), starColor(1.05)];
    tints.forEach((c, i) => pc.set(c, i * 3));
    pg.setAttribute('aColor', new THREE.BufferAttribute(pc, 3));
    this.planets = new THREE.Points(pg, this.planetMat);
    this.planets.frustumCulled = false;
    this.planets.renderOrder = -2;
    this.group.add(this.planets);

    void this.loadStars();

    this.milkyWay = this.paintMilkyWay();

    const tex = new THREE.TextureLoader().load(moonUrl);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    this.moonMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: tex },
        uRight: { value: new THREE.Vector3(1, 0, 0) },
        uUp: { value: new THREE.Vector3(0, 1, 0) },
        uToward: { value: new THREE.Vector3(0, 0, 1) },
        uSunDirM: { value: new THREE.Vector3(0, 1, 0) },
        uSunE: { value: 0 },
        uEarthE: { value: 0 },
        uT: { value: new THREE.Vector3(1, 1, 1) },
        uScale: { value: 1 },
      },
      vertexShader: MOON_VERT,
      fragmentShader: MOON_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.moon = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.moonMat);
    this.moon.matrixAutoUpdate = false;
    this.moon.frustumCulled = false;
    this.moon.renderOrder = -1;
    this.group.add(this.moon);
  }

  private async loadStars() {
    try {
      const buf = await (await fetch(starsUrl)).arrayBuffer();
      const f = new Float32Array(buf);
      const n = Math.floor(f.length / 4);
      const pos = new Float32Array(n * 3);
      const star = new Float32Array(n * 4);
      const col = new Float32Array(n * 3);
      const D = Math.PI / 180;
      for (let i = 0; i < n; i++) {
        const ra = f[i * 4] * D;
        const dec = f[i * 4 + 1] * D;
        const mag = f[i * 4 + 2];
        const bv = f[i * 4 + 3];
        pos[i * 3] = Math.cos(dec) * Math.cos(ra);
        pos[i * 3 + 1] = Math.cos(dec) * Math.sin(ra);
        pos[i * 3 + 2] = Math.sin(dec);
        const flux = Math.pow(10, -0.4 * mag);
        // the brightest stars look a little bigger to the eye
        star.set([flux, (i * 0.6180339) % 1, 1, Math.max(0, (2 - mag) * 0.16)], i * 4);
        col.set(starColor(Number.isFinite(bv) ? bv : 0.6), i * 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aStar', new THREE.BufferAttribute(star, 4));
      g.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
      this.stars = new THREE.Points(g, this.starMat);
      this.stars.frustumCulled = false;
      this.stars.renderOrder = -2;
      this.group.add(this.stars);
    } catch {
      /* no stars: the sky still works */
    }
  }

  /** The Milky Way's contours (5 nested brightness levels) painted into an RA × Dec map, softened. */
  private paintMilkyWay(): THREE.CanvasTexture {
    const W = 1024;
    const H = 512;
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    const levels = (milky as { levels: number[][][] }).levels;
    const weights = [0.16, 0.16, 0.2, 0.22, 0.26];
    levels.forEach((rings, li) => {
      const a = weights[li] ?? 0.2;
      ctx.fillStyle = `rgba(255,255,255,${a})`;
      for (const shift of [-W, 0, W]) {
        ctx.beginPath();
        for (const ring of rings) {
          let prevRa = ring[0];
          let off = 0;
          for (let i = 0; i < ring.length; i += 2) {
            let ra = ring[i];
            // keep each ring continuous across RA 0/360
            if (ra - prevRa > 180) off -= 360;
            else if (prevRa - ra > 180) off += 360;
            prevRa = ra;
            ra += off;
            const x = (ra / 360) * W + shift;
            const y = ((90 - ring[i + 1]) / 180) * H;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
        }
        ctx.fill('evenodd');
      }
    });
    // soften the contour steps into a smooth glow (where the browser supports canvas filters)
    const soft = document.createElement('canvas');
    soft.width = W;
    soft.height = H;
    const sctx = soft.getContext('2d')!;
    sctx.filter = 'blur(5px)';
    sctx.drawImage(c, 0, 0);
    const tex = new THREE.CanvasTexture(sctx.filter === 'blur(5px)' ? soft : c);
    tex.colorSpace = THREE.NoColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  /** Point the sky at the place and time: sidereal rotation, planet positions. */
  setTime(date: Date) {
    // local apparent sidereal time
    let gst = 0;
    try {
      gst = SiderealTime(date);
    } catch {
      return; // an invalid date: keep the sky as it was
    }
    const lst = ((gst * 15 + this.lon) * Math.PI) / 180;
    const la = (this.lat * Math.PI) / 180;
    // world: +X east, +Y up, −Z north. M: the equator on the meridian; P: the celestial pole
    const M = new THREE.Vector3(0, Math.cos(la), Math.sin(la));
    const E = new THREE.Vector3(1, 0, 0);
    const P = new THREE.Vector3(0, Math.sin(la), -Math.cos(la));
    const X = M.clone().multiplyScalar(Math.cos(lst)).addScaledVector(E, -Math.sin(lst));
    const Y = M.clone().multiplyScalar(Math.sin(lst)).addScaledVector(E, Math.cos(lst));
    this.eqToWorld.value.set(X.x, Y.x, P.x, X.y, Y.y, P.y, X.z, Y.z, P.z);

    if (Math.abs(date.getTime() - this.lastPlanets) > 60_000) {
      this.lastPlanets = date.getTime();
      const bodies = [Body.Mercury, Body.Venus, Body.Mars, Body.Jupiter, Body.Saturn];
      const pos = this.planets.geometry.getAttribute('position') as THREE.BufferAttribute;
      const st = this.planets.geometry.getAttribute('aStar') as THREE.BufferAttribute;
      bodies.forEach((b, i) => {
        try {
          const eq = Equator(b, date, this.observer, false, true);
          const ra = (eq.ra * 15 * Math.PI) / 180;
          const dec = (eq.dec * Math.PI) / 180;
          pos.setXYZ(i, Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec));
          const mag = Illumination(b, date).mag;
          // planets are discs, not points: they hardly twinkle
          st.setXYZW(i, Math.pow(10, -0.4 * mag), i * 0.37, 0.15, Math.max(0, (2 - mag) * 0.16));
        } catch {
          st.setX(i, 0);
        }
      });
      pos.needsUpdate = true;
      st.needsUpdate = true;
    }
  }

  update(camera: THREE.PerspectiveCamera, timeSec: number, l: NightLight) {
    const u = this.starMat.uniforms;
    u.uExposure.value = l.exposure;
    (u.uNightL.value as THREE.Vector3).copy(l.nightL);
    u.uTime.value = timeSec;
    u.uTwinkle.value = 0.05 + 0.12 * l.turbulence;
    (u.uMoonDirS.value as THREE.Vector3).copy(l.moonDir);

    // the moon: a disc of the real size (0.52°), facing the viewer, its north toward the celestial pole
    const m = l.moonDir;
    const mu = this.moonMat.uniforms;
    const toward = this.tmpV.copy(m).negate();
    const la = (this.lat * Math.PI) / 180;
    const pole = new THREE.Vector3(0, Math.sin(la), -Math.cos(la));
    const up = pole.clone().addScaledVector(m, -pole.dot(m));
    if (up.lengthSq() < 1e-6) up.set(0, 0, -1);
    up.normalize();
    const right = new THREE.Vector3().crossVectors(up, toward).normalize();
    (mu.uRight.value as THREE.Vector3).copy(right);
    (mu.uUp.value as THREE.Vector3).copy(up);
    (mu.uToward.value as THREE.Vector3).copy(toward);
    (mu.uSunDirM.value as THREE.Vector3).copy(l.sunDir);
    mu.uSunE.value = l.sunE;
    // earthshine: sunlight off the Earth's day side, strongest at a thin crescent
    mu.uEarthE.value = l.sunE * 1.6e-4 * (1 - l.moonFraction);
    (mu.uT.value as THREE.Vector3).copy(l.moonT);
    // to a dark-adapted eye the moon is dazzling, yet its seas stay plain to see: compress the
    // whole disc by one factor (its typical brightness), keeping the contrast within it
    const typical = 0.115 * 0.2 * l.sunE * Math.max(0.2126 * l.moonT.x + 0.7152 * l.moonT.y + 0.0722 * l.moonT.z, 1e-6);
    const CAP = 2.5;
    mu.uScale.value = CAP / (CAP + typical);
    const size = SKY_R * 2 * Math.tan((0.5205 * Math.PI) / 360);
    const pos = camera.position.clone().addScaledVector(m, SKY_R * 0.98);
    this.moon.matrix.makeBasis(right.multiplyScalar(size), up.multiplyScalar(size), toward).setPosition(pos);
    this.moon.matrixWorldNeedsUpdate = true;
    this.moon.visible = m.y > -0.02;
  }
}
