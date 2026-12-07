/**
 * What else is in the air, by season, place and weather:
 *
 * - dust motes and pollen: specks a few tens of microns across, invisible until the sun
 *   is behind them, when they glint; drifting and swirling with the wind. Dust needs dry
 *   ground and air (rain washes it out), pollen a flowering season and daylight;
 * - seed fluff: a few soft white tufts sinking slowly;
 * - blowing sand: in a strong, dry wind, grains hop along the ground and the air goes brown;
 * - leaves and paper: real objects that lie on the ground, slide and tumble in the wind,
 *   get lifted by gusts, flutter and fall, and stay put when the ground is wet. How many
 *   leaves depends on the season, how much litter on the surroundings.
 */
import * as THREE from 'three';
import type { WeatherSystem } from '../weather/system';
import { smoothstep } from '../weather/state';
import { heightAt } from './terrain-height';
import type { SkySystem } from './sky';
import type { Quality } from './renderer';
import type { Season, Setting } from '../place/season';
import { useCloudShadow } from './clouds/shadow';

// ---------------------------------------------------------------------------------------
// Specks: GPU particles, positions from a seed, the time and the wind (like the rain)

const SPECKS = 24000;
const SPECK_COUNTS: Record<Quality, number> = { low: 8000, balanced: 16000, high: SPECKS };

const SPECK_VERT = /* glsl */ `
uniform vec3 uCamPos;
uniform float uGroundY;
uniform vec2 uDisp;
uniform float uTime;
uniform vec4 uDens;      // share in use per kind: dust, pollen, fluff, sand
uniform vec2 uWindVel;   // wind near the ground (x, z), m/s
uniform vec2 uRes;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uAmb;
uniform vec3 uSky;
uniform float uFog;
attribute vec4 seedA;
attribute vec4 seedB;
varying vec2 vC;
varying float vA;
varying vec3 vCol;
varying float vKind;
#define CULL { gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 ); return; }
float hg( float c, float g ) { float g2 = g * g; return ( 1.0 - g2 ) / pow( max( 1.0 + g2 - 2.0 * g * c, 1e-4 ), 1.5 ); }
void main() {
  float kind = floor( seedB.x * 4.0 );
  float dens = kind < 0.5 ? uDens.x : kind < 1.5 ? uDens.y : kind < 2.5 ? uDens.z : uDens.w;
  if ( seedA.w >= dens ) CULL
  vKind = kind;
  // box around the viewer: specks only show up close; sand stays in the lowest few tens of cm
  float R = kind > 2.5 ? 8.0 : 10.0;
  float H = kind > 2.5 ? 0.35 : ( kind > 1.5 ? 8.0 : 5.0 );
  float follow = kind > 2.5 ? 0.6 : 1.0; // sand grains lag the wind
  vec2 p = seedA.xz * 2.0 * R + uDisp * follow;
  float t = uTime;
  float ph = seedB.w * 6.2831853;
  // turbulence: eddies a metre or so across that the specks swirl in
  float amp = kind > 2.5 ? 0.1 : ( kind > 1.5 ? 0.6 : 0.8 );
  p += vec2( sin( t * ( 0.3 + seedB.y * 0.5 ) + ph ), cos( t * ( 0.25 + seedB.z * 0.4 ) + ph * 1.3 ) ) * amp;
  vec2 lo = uCamPos.xz - R;
  p = mod( p - lo, vec2( 2.0 * R ) ) + lo;
  float y;
  if ( kind > 2.5 ) {
    // saltation: short hops, a few cm high
    float hop = fract( t * ( 1.5 + seedB.y ) + seedB.z );
    y = 4.0 * hop * ( 1.0 - hop ) * ( 0.03 + 0.12 * seedB.y );
  } else if ( kind > 1.5 ) {
    y = fract( seedA.y - t * ( 0.15 + 0.15 * seedB.y ) / H ) * H; // fluff sinks slowly
  } else {
    y = seedA.y * H + sin( t * ( 0.2 + seedB.z * 0.3 ) + ph * 2.1 ) * 0.4;
  }
  vec3 pos = vec3( p.x, uGroundY + y, p.y );
  vec3 vel = vec3( uWindVel.x * follow, 0.0, uWindVel.y * follow );

  // sizes: dust 20–120 µm, pollen 25–90 µm, fluff 8–20 mm, sand 0.1–0.5 mm (drawn larger than life
  // where they glint: what the eye sees is the sparkle, not the speck)
  float size = kind < 0.5 ? mix( 2e-5, 1.2e-4, seedB.z ) * 25.0
             : kind < 1.5 ? mix( 2.5e-5, 9e-5, seedB.z ) * 25.0
             : kind < 2.5 ? mix( 0.008, 0.02, seedB.z )
             : mix( 1e-4, 5e-4, seedB.z ) * 6.0;
  mat4 vp = projectionMatrix * viewMatrix;
  vec3 tail = pos - vel * ( 1.0 / 60.0 );
  vec4 cH = vp * vec4( pos, 1.0 );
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
  float wReal = size * focal / cH.w;
  float wPx = max( wReal, 1.0 );
  float energy = wReal / wPx;
  vec2 along = mix( sH, sT, position.y ) + dir * ( 0.5 - position.y ) * wPx;
  vec2 sp = along + nrm * position.x * wPx * 0.5;
  float w = mix( cH.w, cT.w, position.y );
  gl_Position = vec4( sp / hr * w, mix( cH.z / cH.w, cT.z / cT.w, position.y ) * w, w );
  vC = position.xy;

  vec3 V = normalize( pos - cameraPosition );
  float dist = length( pos - cameraPosition );
  float cosS = dot( V, uSunDir );
  vec3 c;
  float a;
  if ( kind < 1.5 ) {
    // forward scattering: specks light up looking toward the sun, all but vanish otherwise
    vec3 tint = kind < 0.5 ? vec3( 1.0, 0.95, 0.88 ) : vec3( 1.0, 0.92, 0.6 );
    c = ( uSunCol * hg( cosS, 0.75 ) * 0.9 + uAmb * 0.15 ) * tint;
    a = clamp( 0.12 + 0.5 * smoothstep( 0.4, 0.95, cosS ), 0.0, 1.0 );
  } else if ( kind < 2.5 ) {
    c = uSky * 1.1 + uAmb * 0.8 + uSunCol * ( 0.25 + 0.6 * hg( cosS, 0.6 ) * 0.3 );
    a = 0.7;
  } else {
    c = vec3( 0.62, 0.5, 0.36 ) * ( uAmb * 1.2 + uSunCol * 0.4 * max( uSunDir.y, 0.1 ) );
    a = 0.85;
  }
  float edge = 1.0 - smoothstep( 0.75, 1.0, length( p - uCamPos.xz ) / R );
  vA = clamp( a * energy * edge * smoothstep( 0.3, 1.0, dist ) * exp( -pow( uFog * dist, 2.0 ) ), 0.0, 1.0 );
  vCol = c;
}`;

const SPECK_FRAG = /* glsl */ `
varying vec2 vC;
varying float vA;
varying vec3 vCol;
varying float vKind;
void main() {
  vec2 q = vec2( vC.x, vC.y * 2.0 - 1.0 );
  float a;
  if ( vKind > 1.5 && vKind < 2.5 ) {
    // a seed tuft: a soft core with a fuzzy halo of fine hairs
    float r = length( q );
    a = ( 1.0 - smoothstep( 0.0, 0.35, r ) ) * 0.8 + ( 1.0 - smoothstep( 0.3, 1.0, r ) ) * 0.35;
  } else {
    a = 1.0 - smoothstep( 0.2, 1.0, length( vec2( q.x, q.y * 0.6 ) ) );
  }
  a *= vA;
  if ( a < 0.003 ) discard;
  gl_FragColor = vec4( vCol, a );
}`;

// ---------------------------------------------------------------------------------------
// Leaves and paper: objects with simple aerodynamics, simulated on the CPU

interface Bit {
  kind: 0 | 1; // 0 leaf, 1 paper
  cell: number; // which picture in the atlas
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Quaternion;
  spin: THREE.Vector3;
  size: number;
  /** Wind speed (m/s at its height) that lifts it off the ground. */
  liftAt: number;
  airborne: boolean;
  phase: number;
  tint: THREE.Color;
}

const AREA = 45; // bits live within this radius of the viewer
const MAX_BITS = 220;
const LITTER: Record<Setting, number> = { wild: 0, rural: 2, town: 8, city: 18 };
const TREES: Record<Setting, number> = { wild: 1.2, rural: 1.0, town: 0.6, city: 0.35 };

function makeAtlas(): THREE.CanvasTexture {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, S, S);
  const cell = (i: number, draw: (x: number, y: number, s: number) => void) => draw((i % 2) * 128, Math.floor(i / 2) * 128, 128);
  const veins = (cx: number, cy: number, top: number, bottom: number, n: number) => {
    g.strokeStyle = 'rgba(70,70,70,0.55)';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(cx, bottom);
    g.lineTo(cx, top);
    g.stroke();
    g.lineWidth = 1;
    for (let k = 1; k <= n; k++) {
      const y = bottom - ((bottom - top) * k) / (n + 1);
      for (const sgn of [-1, 1]) {
        g.beginPath();
        g.moveTo(cx, y);
        g.quadraticCurveTo(cx + sgn * 14, y - 8, cx + sgn * 30, y - 20);
        g.stroke();
      }
    }
  };
  // 0: long oval leaf with a pointed tip (mango, eucalyptus)
  cell(0, (x, y, s) => {
    g.fillStyle = '#d8d8d8';
    g.beginPath();
    g.moveTo(x + s / 2, y + 6);
    g.bezierCurveTo(x + s * 0.85, y + s * 0.3, x + s * 0.8, y + s * 0.75, x + s / 2, y + s - 14);
    g.bezierCurveTo(x + s * 0.2, y + s * 0.75, x + s * 0.15, y + s * 0.3, x + s / 2, y + 6);
    g.fill();
    g.fillRect(x + s / 2 - 1.5, y + s - 16, 3, 12); // stalk
    veins(x + s / 2, y + s / 2, y + 16, y + s - 16, 5);
  });
  // 1: heart-shaped leaf with a drip tip (peepal, lime)
  cell(1, (x, y, s) => {
    g.fillStyle = '#d8d8d8';
    g.beginPath();
    g.moveTo(x + s / 2, y + 4);
    g.bezierCurveTo(x + s * 0.56, y + s * 0.2, x + s * 0.98, y + s * 0.42, x + s * 0.82, y + s * 0.72);
    g.bezierCurveTo(x + s * 0.72, y + s * 0.92, x + s * 0.55, y + s * 0.86, x + s / 2, y + s * 0.78);
    g.bezierCurveTo(x + s * 0.45, y + s * 0.86, x + s * 0.28, y + s * 0.92, x + s * 0.18, y + s * 0.72);
    g.bezierCurveTo(x + s * 0.02, y + s * 0.42, x + s * 0.44, y + s * 0.2, x + s / 2, y + 4);
    g.fill();
    g.fillRect(x + s / 2 - 1.5, y + s * 0.76, 3, 22);
    veins(x + s / 2, y + s / 2, y + 12, y + s * 0.76, 4);
  });
  // 2: lobed leaf (maple, plane)
  cell(2, (x, y, s) => {
    g.fillStyle = '#d8d8d8';
    const cx = x + s / 2;
    const cy = y + s * 0.55;
    g.beginPath();
    for (let k = 0; k <= 10; k++) {
      const a = -Math.PI / 2 + (k / 10) * Math.PI * 2;
      const r = (k % 2 === 0 ? 0.46 : 0.22) * s * (k === 5 || k === 6 ? 0.6 : 1);
      g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.95);
    }
    g.closePath();
    g.fill();
    g.fillRect(cx - 1.5, cy, 3, s * 0.42);
    g.strokeStyle = 'rgba(70,70,70,0.55)';
    for (let k = 0; k < 5; k++) {
      const a = -Math.PI / 2 + (k - 2) * 0.9;
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx + Math.cos(a) * s * 0.4, cy + Math.sin(a) * s * 0.38);
      g.stroke();
    }
  });
  // 3: a sheet of newsprint / a flyer
  cell(3, (x, y, s) => {
    g.fillStyle = '#f2f0ea';
    g.fillRect(x + 14, y + 6, s - 28, s - 12);
    g.fillStyle = 'rgba(40,40,40,0.55)';
    g.fillRect(x + 22, y + 14, s - 44, 9); // headline
    for (let row = 0; row < 14; row++) {
      for (let col = 0; col < 2; col++) {
        const w = (s - 50) / 2;
        g.fillStyle = `rgba(60,60,60,${0.25 + 0.15 * ((row * 7 + col) % 3)})`;
        g.fillRect(x + 22 + col * (w + 6), y + 30 + row * 6.5, w * (0.7 + 0.3 * (((row + col) * 13) % 5) / 5), 2.4);
      }
    }
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Leaf colour by age: fresh green → yellow → orange → brown, with a little variety. */
function leafColour(age: number, r: number, out: THREE.Color) {
  const stops = [new THREE.Color(0.2, 0.42, 0.12), new THREE.Color(0.78, 0.68, 0.18), new THREE.Color(0.8, 0.36, 0.1), new THREE.Color(0.42, 0.28, 0.14)];
  const t = Math.min(0.999, Math.max(0, age + (r - 0.5) * 0.45)) * 3;
  const i = Math.floor(t);
  return out.copy(stops[i]).lerp(stops[i + 1], t - i);
}

// ---------------------------------------------------------------------------------------

export class Airborne {
  readonly group = new THREE.Group();
  private specks: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private bitsMesh: THREE.InstancedMesh;
  private bits: Bit[] = [];
  private disp = new THREE.Vector2();
  private time = 0;
  private res = new THREE.Vector2();
  private tmp = new THREE.Vector3();
  private m4 = new THREE.Matrix4();
  private scl = new THREE.Vector3();
  private col = new THREE.Color();
  private rnd: () => number;
  /** How much the air is filled with blowing dust right now, 0..1 (for the haze). */
  dustStorm = 0;

  constructor() {
    let s = 4242 >>> 0;
    this.rnd = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    // specks
    const A = new Float32Array(SPECKS * 4);
    const B = new Float32Array(SPECKS * 4);
    for (let i = 0; i < SPECKS * 4; i++) {
      A[i] = this.rnd();
      B[i] = this.rnd();
    }
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, -1, 1, 0, 1, 1, 0], 3));
    geo.setIndex([0, 2, 1, 2, 3, 1]);
    geo.setAttribute('seedA', new THREE.InstancedBufferAttribute(A, 4));
    geo.setAttribute('seedB', new THREE.InstancedBufferAttribute(B, 4));
    geo.instanceCount = SPECK_COUNTS.balanced;
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uCamPos: { value: new THREE.Vector3() },
        uGroundY: { value: 0 },
        uDisp: { value: this.disp },
        uTime: { value: 0 },
        uDens: { value: new THREE.Vector4() },
        uWindVel: { value: new THREE.Vector2() },
        uRes: { value: this.res },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunCol: { value: new THREE.Color() },
        uAmb: { value: new THREE.Color() },
        uSky: { value: new THREE.Color() },
        uFog: { value: 0 },
      },
      vertexShader: SPECK_VERT,
      fragmentShader: SPECK_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.specks = new THREE.Mesh(geo, mat);
    this.specks.frustumCulled = false;
    this.specks.renderOrder = 3;

    // leaves and paper: lit, shadow-casting cards from a small drawn atlas
    const atlas = makeAtlas();
    const card = new THREE.PlaneGeometry(1, 1, 3, 3);
    // a slight curl, like a real leaf or a sheet that has been rained on and dried
    const pos = card.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) pos.setZ(i, (pos.getX(i) ** 2 + 0.3 * pos.getY(i) ** 2) * 0.18);
    card.computeVertexNormals();
    const cellAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BITS * 2), 2);
    card.setAttribute('aCell', cellAttr);
    const bitMat = new THREE.MeshStandardMaterial({ map: atlas, alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75 });
    bitMat.onBeforeCompile = (shader) => {
      useCloudShadow(shader); // leaves lie in the same cloud shade as the ground
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aCell;')
        .replace('#include <uv_vertex>', '#include <uv_vertex>\n#ifdef USE_MAP\nvMapUv = vMapUv * 0.5 + aCell;\n#endif');
    };
    this.bitsMesh = new THREE.InstancedMesh(card, bitMat, MAX_BITS);
    this.bitsMesh.count = 0;
    this.bitsMesh.castShadow = true;
    this.bitsMesh.receiveShadow = true;
    this.bitsMesh.frustumCulled = false;
    this.bitsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    this.group.add(this.specks, this.bitsMesh);
    this.group.name = 'airborne';
  }

  setQuality(q: Quality) {
    this.specks.geometry.instanceCount = SPECK_COUNTS[q];
  }

  update(
    dt: number,
    camera: THREE.Camera,
    renderer: THREE.WebGLRenderer,
    wx: WeatherSystem,
    sky: SkySystem,
    season: Season,
    setting: Setting,
    sunAlt: number,
  ) {
    const s = wx.current;
    const g = wx.ground;
    const cam = camera.position;
    const raining = wx.localPrecip > 0.05;
    this.time = (this.time + dt) % 4096;
    renderer.getDrawingBufferSize(this.res);

    // --- how much of each is in the air --------------------------------------------------
    const wind2 = wx.wind.velocityAt(2, this.tmp);
    const windSpeed = Math.hypot(wind2.x, wind2.z);
    const dryGround = (1 - g.wetness) * (1 - g.snowCover);
    const dryAir = 1 - smoothstep(0.55, 0.95, s.humidity);
    const washedOut = raining ? 0.1 : 1;
    const day = smoothstep(-4, 10, sunAlt);
    const dust = season.dust * dryGround * dryAir * washedOut * (0.35 + 0.65 * smoothstep(1, 6, windSpeed));
    const pollen = season.pollen * day * washedOut * dryAir * 0.8;
    const fluff = season.pollen * 0.15 * day * washedOut * smoothstep(0.5, 3, windSpeed);
    // sand only moves past the threshold wind for loose dry soil (~6–7 m/s at 2 m)
    this.dustStorm = season.dust * dryGround * dryAir * washedOut * smoothstep(6, 12, windSpeed);
    const u = this.specks.material.uniforms;
    (u.uDens.value as THREE.Vector4).set(Math.min(1, dust), Math.min(1, pollen * 0.6), Math.min(1, fluff * 0.25), Math.min(1, this.dustStorm));
    this.specks.visible = dust + pollen + fluff + this.dustStorm > 0.01;

    if (this.specks.visible) {
      this.disp.x = (((this.disp.x + wind2.x * dt) % 20) + 20) % 20;
      this.disp.y = (((this.disp.y + wind2.z * dt) % 20) + 20) % 20;
      u.uTime.value = this.time;
      (u.uCamPos.value as THREE.Vector3).copy(cam);
      u.uGroundY.value = heightAt(cam.x, cam.z);
      (u.uWindVel.value as THREE.Vector2).set(wind2.x, wind2.z);
      const sun = sky.sun;
      (u.uSunDir.value as THREE.Vector3).subVectors(sun.position, sun.target.position).normalize();
      (u.uSunCol.value as THREE.Color).copy(sun.color).multiplyScalar(sun.intensity);
      (u.uAmb.value as THREE.Color).copy(sky.hemi.color).multiplyScalar(sky.hemi.intensity);
      (u.uSky.value as THREE.Color).copy(sky.fog.color);
      u.uFog.value = sky.fog.density;
    }

    // --- leaves and paper ------------------------------------------------------------------
    const wantLeaves = Math.round(140 * season.leaves * TREES[setting]);
    const wantPaper = LITTER[setting];
    this.populate(wantLeaves, wantPaper, cam, season, wind2);
    this.step(Math.min(dt, 0.1), wx, cam, g.wetness, g.snowCover);
    this.draw(g.snowCover);
  }

  private spawn(kind: 0 | 1, cam: THREE.Vector3, season: Season, wind: THREE.Vector3, inAir: boolean): Bit {
    const r = this.rnd;
    let x: number;
    let z: number;
    const wl = Math.hypot(wind.x, wind.z);
    if (inAir && wl > 0.5) {
      // blown in from upwind
      const ang = Math.atan2(-wind.z, -wind.x) + (r() - 0.5) * 1.6;
      x = cam.x + Math.cos(ang) * AREA * (0.6 + 0.4 * r());
      z = cam.z + Math.sin(ang) * AREA * (0.6 + 0.4 * r());
    } else {
      const ang = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * AREA;
      x = cam.x + Math.cos(ang) * d;
      z = cam.z + Math.sin(ang) * d;
    }
    const y = heightAt(x, z) + (inAir ? 2 + r() * 6 : 0.004);
    const tint = new THREE.Color();
    if (kind === 0) leafColour(season.leafAge, r(), tint);
    else tint.setRGB(0.92 + r() * 0.08, 0.9 + r() * 0.08, 0.86 + r() * 0.1);
    const rot = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2 + (r() - 0.5) * 0.3, 0, r() * Math.PI * 2, 'YXZ'));
    return {
      kind,
      cell: kind === 1 ? 3 : Math.floor(r() * 3),
      pos: new THREE.Vector3(x, y, z),
      vel: new THREE.Vector3(),
      rot,
      spin: new THREE.Vector3(),
      size: kind === 0 ? 0.05 + r() * 0.07 : 0.2 + r() * 0.1,
      liftAt: kind === 0 ? 3 + r() * 2 : 4.5 + r() * 2.5,
      airborne: inAir,
      phase: r() * 100,
      tint,
    };
  }

  private populate(wantLeaves: number, wantPaper: number, cam: THREE.Vector3, season: Season, wind: THREE.Vector3) {
    // drop what has blown out of the area, or what the season/surroundings no longer have
    let leaves = 0;
    let paper = 0;
    this.bits = this.bits.filter((b) => {
      const far = Math.hypot(b.pos.x - cam.x, b.pos.z - cam.z) > AREA * 1.25;
      if (far) return false;
      if (b.kind === 0 ? leaves >= wantLeaves : paper >= wantPaper) return false;
      if (b.kind === 0) leaves++;
      else paper++;
      return true;
    });
    // top up: on the first fill they're already lying about; later ones blow in from upwind
    const first = this.bits.length === 0;
    while (leaves < wantLeaves && this.bits.length < MAX_BITS) {
      this.bits.push(this.spawn(0, cam, season, wind, !first && this.rnd() < 0.7));
      leaves++;
    }
    while (paper < wantPaper && this.bits.length < MAX_BITS) {
      this.bits.push(this.spawn(1, cam, season, wind, false));
      paper++;
    }
  }

  private step(dt: number, wx: WeatherSystem, cam: THREE.Vector3, wetness: number, snow: number) {
    const w = this.tmp;
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const stuck = wetness > 0.45 || snow > 0.5; // wet leaves and soggy paper cling to the ground
    for (const b of this.bits) {
      const ground = heightAt(b.pos.x, b.pos.z) + 0.004;
      const h = Math.max(b.pos.y - ground, 0.05);
      wx.wind.velocityAt(Math.max(h, 0.3), w, true, b.pos.x, b.pos.z);
      const ws = Math.hypot(w.x, w.z);
      b.phase += dt;
      if (!b.airborne) {
        if (stuck) continue;
        if (ws > b.liftAt && this.rnd() < dt * 2) {
          // a gust gets under it
          b.airborne = true;
          b.vel.set(w.x * 0.4, 1 + this.rnd() * 2 * (ws / b.liftAt), w.z * 0.4);
          b.spin.set((this.rnd() - 0.5) * 8, (this.rnd() - 0.5) * 6, (this.rnd() - 0.5) * 8);
        } else if (ws > b.liftAt * 0.6) {
          // slides and flips along the ground
          const k = (ws - b.liftAt * 0.6) / ws;
          b.pos.x += w.x * k * 0.35 * dt;
          b.pos.z += w.z * k * 0.35 * dt;
          e.set(0, 0, (this.rnd() - 0.5) * ws * dt * 0.4);
          b.rot.multiply(q.setFromEuler(e));
        }
        continue;
      }
      // in the air: drag pulls it toward the wind's velocity; it falls at its own slow speed,
      // and flutters (lift swings from side to side as it rocks)
      const vTerm = b.kind === 0 ? 1.1 : 1.6;
      const k = 9.81 / vTerm;
      const flutter = Math.sin(b.phase * (b.kind === 0 ? 7 : 4)) * (b.kind === 0 ? 2.5 : 1.5);
      b.vel.x += ((w.x - b.vel.x) * k + flutter * Math.cos(b.phase * 1.3)) * dt;
      b.vel.z += ((w.z - b.vel.z) * k + flutter * Math.sin(b.phase * 1.1)) * dt;
      b.vel.y += ((0 - b.vel.y) * k - 9.81 + Math.abs(flutter) * 0.8 + (ws > b.liftAt ? (ws - b.liftAt) * 0.9 : 0)) * dt;
      b.pos.addScaledVector(b.vel, dt);
      const rel = Math.hypot(w.x - b.vel.x, w.z - b.vel.z) + 0.5;
      e.set(b.spin.x * rel * dt * 0.3, b.spin.y * dt * 0.3, b.spin.z * rel * dt * 0.3);
      b.rot.multiply(q.setFromEuler(e));
      if (b.pos.y <= ground) {
        // lands, flat-ish
        b.pos.y = ground;
        b.airborne = false;
        b.vel.set(0, 0, 0);
        const yaw = this.rnd() * Math.PI * 2;
        b.rot.setFromEuler(new THREE.Euler(-Math.PI / 2 + (this.rnd() - 0.5) * 0.25, 0, yaw, 'YXZ'));
      }
      if (b.pos.y > ground + 40) b.vel.y = Math.min(b.vel.y, 0);
    }
  }

  private draw(snow: number) {
    const mesh = this.bitsMesh;
    const cells = mesh.geometry.getAttribute('aCell') as THREE.InstancedBufferAttribute;
    let n = 0;
    for (const b of this.bits) {
      // buried under settled snow
      if (!b.airborne && snow > 0.6) continue;
      this.scl.set(b.size, b.size * (b.kind === 1 ? 1.35 : 1), b.size);
      this.m4.compose(b.pos, b.rot, this.scl);
      mesh.setMatrixAt(n, this.m4);
      this.col.copy(b.tint);
      mesh.setColorAt(n, this.col);
      cells.setXY(n, (b.cell % 2) * 0.5, 0.5 - Math.floor(b.cell / 2) * 0.5);
      n++;
    }
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    cells.needsUpdate = true;
  }
}
