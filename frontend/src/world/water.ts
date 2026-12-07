/**
 * Water on the ground, simulated: puddles come from the rain that actually fell, not
 * from how long it has been raining.
 *
 * A 160 m square around the centre, 512 × 512 cells (~31 cm). Each cell holds, in mm:
 *   r: surface water  g: snow (as water)  b: water soaked into the concrete's pores
 *   a: when the last drop landed there (for its ripple ring).
 * Every step:
 *   - every simulated drop and flake that landed adds its water to the cell it hit (see
 *     precip.ts: each stands for many real drops, weighted so the total is the real
 *     rainfall); beyond the area the particles cover, the same rainfall is added evenly;
 *   - the concrete soaks up to ~0.35 mm first (it darkens), the rest lies on top;
 *   - water above the thin film that clings to the surface (~0.06 mm) flows downhill to
 *     its neighbours, over the terrain plus the slab's own 1–4 cm hollows, so it gathers
 *     into puddles exactly where the ground is lowest;
 *   - it evaporates by sun, wind, warmth and humidity; puddles also seep away slowly;
 *   - snow builds up, melts into water above freezing, and soaks up rain falling on it.
 * Water is conserved by the flow (what leaves a cell enters its neighbour).
 */
import * as THREE from 'three';
import { heightAt } from './terrain-height';
import { NOISE_GLSL } from './ground';

import { WATER_DOMAIN_M, WATER_SIZE, waterField } from './water-field';

const QUAD_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;

/** Ground height (m, terrain from the CPU) plus the slab's micro relief, as in the ground shader. */
const RELIEF_FRAG = /* glsl */ `
${NOISE_GLSL}
uniform sampler2D uTerrain;
uniform float uDomain;
varying vec2 vUv;
void main() {
  vec2 gp = ( vUv - 0.5 ) * uDomain;
  float hollow = gFbm( gp * 0.11 + 31.0 ) * 0.7 + gFbm( gp * 0.37 - 7.0 ) * 0.3;
  float micro = -( hollow - 0.5 ) * 0.04; // up to ~2 cm high and low spots, hollows where the shader puts puddles
  gl_FragColor = vec4( texture2D( uTerrain, vUv ).r + micro, micro * 1000.0, 0.0, 1.0 );
}`;

const INIT_FRAG = /* glsl */ `
uniform sampler2D uRelief;
uniform float uWet;
uniform float uPuddles;
uniform float uSnow;
varying vec2 vUv;
void main() {
  float micro = texture2D( uRelief, vUv ).g; // mm, negative in hollows
  // what the recent weather left: the deepest hollows hold water, the slab is damp
  float water = max( 0.0, -micro - ( 1.0 - uPuddles ) * 22.0 ) * uPuddles;
  gl_FragColor = vec4( water, uSnow * 3.0, uWet * 0.35, -1000.0 );
}`;

const STEP_FRAG = /* glsl */ `
uniform sampler2D uState;
uniform sampler2D uRelief;
uniform sampler2D uImpacts; // water from drops and flakes that landed since the last step (mm), and hit counts
uniform vec4 uCover;        // viewer x, z; half-sizes of the squares the rain and snow particles cover (m)
uniform vec3 uGrid;         // grid centre x, z, size (m)
uniform float uNow;         // clock shared with the ground shader (s)
uniform float uTexel;
uniform float uDt;
uniform float uRain;   // mm per second of liquid water (used only where no particles fall)
uniform float uSnowIn; // mm per second of snow (as water), likewise
uniform float uEvap;   // mm per second the air could take up
uniform float uMelt;   // mm per second of snow the warmth could melt
uniform float uK;      // flow conductance per step
varying vec2 vUv;
const float PORE = 0.35;
const float FILM = 0.06;

float flowTo( float headA, float headB, float mobileA ) { return clamp( ( headA - headB ) * uK, 0.0, mobileA * 0.24 ); }

void main() {
  vec4 s = texture2D( uState, vUv );
  float z = texture2D( uRelief, vUv ).r * 1000.0;
  float W = s.r;
  float snow = s.g;
  float pore = s.b;

  // flow: water above the clinging film runs to lower neighbours (and arrives from higher ones)
  float head = z + W;
  float mobile = max( W - FILM, 0.0 );
  float outF = 0.0;
  float inF = 0.0;
  vec2 offs[ 4 ];
  offs[ 0 ] = vec2( uTexel, 0.0 );
  offs[ 1 ] = vec2( -uTexel, 0.0 );
  offs[ 2 ] = vec2( 0.0, uTexel );
  offs[ 3 ] = vec2( 0.0, -uTexel );
  for ( int i = 0; i < 4; i ++ ) {
    vec2 uv = vUv + offs[ i ];
    if ( uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0 ) continue;
    vec4 n = texture2D( uState, uv );
    float hn = texture2D( uRelief, uv ).r * 1000.0 + n.r;
    outF += flowTo( head, hn, mobile );
    inF += flowTo( hn, head, max( n.r - FILM, 0.0 ) );
  }
  W += inF - outF;

  // what landed here: the drops and flakes themselves, and the even rainfall beyond them
  vec4 imp = texture2D( uImpacts, vUv );
  vec2 xz = uGrid.xy + ( vUv - 0.5 ) * uGrid.z;
  float far = max( abs( xz.x - uCover.x ), abs( xz.y - uCover.y ) );
  float rainIn = imp.r + uRain * uDt * step( uCover.z, far );
  float snowIn = imp.g + uSnowIn * uDt * step( uCover.w, far );
  // rain falling on snow is held by it; otherwise it lands on the ground
  float onSnow = smoothstep( 0.5, 2.0, snow );
  W += rainIn * ( 1.0 - 0.6 * onSnow );
  snow += rainIn * 0.6 * onSnow + snowIn;
  // a drop just landed in this cell: start its ripple ring (half a step ago, on average)
  float hit = imp.b > 0.5 && W > 0.02 ? uNow - uDt * 0.5 : s.a;
  float melt = min( snow, uMelt * uDt );
  snow -= melt;
  W += melt;

  // the concrete soaks water up first
  float soak = min( W, PORE - pore ) * ( 1.0 - exp( -uDt / 20.0 ) );
  pore += soak;
  W -= soak;

  // evaporation: standing water first, then the damp in the pores (slower)
  float e = uEvap * uDt;
  float fromW = min( W, e );
  W -= fromW;
  pore = max( pore - ( e - fromW ) * 0.6, 0.0 );
  // puddles seep away slowly through cracks and joints
  W *= exp( -uDt / 30000.0 );

  gl_FragColor = vec4( max( W, 0.0 ), max( snow, 0.0 ), clamp( pore, 0.0, PORE ), hit );
}`;

function quad(material: THREE.ShaderMaterial) {
  const scene = new THREE.Scene();
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  mesh.frustumCulled = false;
  scene.add(mesh);
  return scene;
}

export interface WaterInputs {
  /** Rain reaching the ground here, mm/h of liquid (added evenly only beyond the particles). */
  rain: number;
  /** Snow reaching the ground, mm/h of water (likewise). */
  snow: number;
  /** Viewer position and the half-sizes of the squares whose rain and snow the particles deliver. */
  cover: { x: number; z: number; rainHalf: number; snowHalf: number };
  /** The clock the ground shader animates ripples with (s). */
  now: number;
  /** What the air could evaporate, mm/h. */
  evaporation: number;
  /** What the warmth could melt, mm/h. */
  melt: number;
}

export class WaterSim {
  private relief: THREE.WebGLRenderTarget;
  private state: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  /** Drops and flakes landed since the last step, added up by the particle system. */
  readonly impacts: THREE.WebGLRenderTarget;
  private stepMat: THREE.ShaderMaterial;
  private stepScene: THREE.Scene;
  private cam = new THREE.Camera();
  private acc = 0;
  /** Seconds of simulated time per step: short with full float precision, longer with half floats. */
  private stepDt: number;

  constructor(private renderer: THREE.WebGLRenderer) {
    const full = renderer.extensions.has('EXT_color_buffer_float');
    const type = full ? THREE.FloatType : THREE.HalfFloatType;
    this.stepDt = full ? 0.25 : 2.0;
    const rt = () =>
      new THREE.WebGLRenderTarget(WATER_SIZE, WATER_SIZE, {
        type,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        wrapS: THREE.ClampToEdgeWrapping,
        wrapT: THREE.ClampToEdgeWrapping,
      });
    this.relief = rt();
    this.state = [rt(), rt()];
    // additive blending into float targets needs EXT_float_blend; half floats always blend
    this.impacts = new THREE.WebGLRenderTarget(WATER_SIZE, WATER_SIZE, {
      type: full && renderer.extensions.has('EXT_float_blend') ? THREE.FloatType : THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      depthBuffer: false,
    });
    // (linear filtering is safe for the simulation, which always samples exact cell centres,
    // and gives the ground smooth shorelines instead of 31 cm squares)

    // terrain heights from the CPU (the same function everything else uses), then the micro relief on the GPU
    const terrain = new Float32Array(WATER_SIZE * WATER_SIZE * 4);
    for (let j = 0; j < WATER_SIZE; j++) {
      for (let i = 0; i < WATER_SIZE; i++) {
        const x = ((i + 0.5) / WATER_SIZE - 0.5) * WATER_DOMAIN_M;
        const z = ((j + 0.5) / WATER_SIZE - 0.5) * WATER_DOMAIN_M;
        terrain[(j * WATER_SIZE + i) * 4] = heightAt(x, z);
      }
    }
    const terrainTex = new THREE.DataTexture(terrain, WATER_SIZE, WATER_SIZE, THREE.RGBAFormat, THREE.FloatType);
    terrainTex.needsUpdate = true;
    const reliefMat = new THREE.ShaderMaterial({
      uniforms: { uTerrain: { value: terrainTex }, uDomain: { value: WATER_DOMAIN_M } },
      vertexShader: QUAD_VERT,
      fragmentShader: RELIEF_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.render(quad(reliefMat), this.relief);
    reliefMat.dispose();
    terrainTex.dispose();

    this.stepMat = new THREE.ShaderMaterial({
      uniforms: {
        uState: { value: null },
        uRelief: { value: this.relief.texture },
        uImpacts: { value: this.impacts.texture },
        uCover: { value: new THREE.Vector4() },
        uGrid: { value: new THREE.Vector3(0, 0, WATER_DOMAIN_M) },
        uNow: { value: 0 },
        uTexel: { value: 1 / WATER_SIZE },
        uDt: { value: this.stepDt },
        uRain: { value: 0 },
        uSnowIn: { value: 0 },
        uEvap: { value: 0 },
        uMelt: { value: 0 },
        uK: { value: 0.2 },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: STEP_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.stepScene = quad(this.stepMat);
    waterField.uWaterTex.value = this.state[0].texture;
    this.clearImpacts();
  }

  /** Where the particle system should write its landings: the grid's centre, size and cells. */
  get grid() {
    return { x: 0, z: 0, size: WATER_DOMAIN_M, cells: WATER_SIZE };
  }

  private clearColor = new THREE.Color();
  private clearImpacts() {
    const r = this.renderer;
    const prev = r.getRenderTarget();
    r.getClearColor(this.clearColor);
    const alpha = r.getClearAlpha();
    r.setRenderTarget(this.impacts);
    r.setClearColor(0x000000, 0);
    r.clear(true, false, false);
    r.setClearColor(this.clearColor, alpha);
    r.setRenderTarget(prev);
  }

  private render(scene: THREE.Scene, target: THREE.WebGLRenderTarget) {
    const prev = this.renderer.getRenderTarget();
    this.renderer.setRenderTarget(target);
    this.renderer.render(scene, this.cam);
    this.renderer.setRenderTarget(prev);
  }

  /** Start from what the recent weather left (wetness, puddle and snow levels 0..1). */
  reset(ground: { wetness: number; puddles: number; snowCover: number }) {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uRelief: { value: this.relief.texture },
        uWet: { value: ground.wetness },
        uPuddles: { value: ground.puddles },
        uSnow: { value: ground.snowCover },
      },
      vertexShader: QUAD_VERT,
      fragmentShader: INIT_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.render(quad(mat), this.state[0]);
    mat.dispose();
    this.acc = 0;
    waterField.uWaterTex.value = this.state[0].texture;
    waterField.uWaterParams.value.w = 1;
  }

  /** Advance by `dt` seconds of real time. */
  update(dt: number, inp: WaterInputs) {
    const u = this.stepMat.uniforms;
    u.uRain.value = inp.rain / 3600;
    u.uSnowIn.value = inp.snow / 3600;
    u.uEvap.value = inp.evaporation / 3600;
    u.uMelt.value = inp.melt / 3600;
    (u.uCover.value as THREE.Vector4).set(inp.cover.x, inp.cover.z, inp.cover.rainHalf, inp.cover.snowHalf);
    u.uNow.value = inp.now;
    this.acc += dt;
    let steps = 0;
    while (this.acc >= this.stepDt && steps < 4) {
      this.acc -= this.stepDt;
      steps++;
      const [read, write] = this.state;
      u.uState.value = read.texture;
      this.render(this.stepScene, write);
      this.state = [write, read];
      this.clearImpacts(); // those drops are in the water now
    }
    if (this.acc > this.stepDt * 4) this.acc = 0; // fell behind (tab was hidden): don't try to catch up
    waterField.uWaterTex.value = this.state[0].texture;
  }
}
