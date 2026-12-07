/**
 * Wind: a mean flow from the weather, plus gusts and wandering direction.
 *
 * Gusts are one time series that travels downwind (turbulence carried along by the
 * mean flow), so a gust reaches things upwind first and sweeps across the scene.
 * Wind gets stronger with height (log profile over open ground) and turns slightly
 * clockwise in the northern hemisphere, so clouds drift a little differently from
 * the air at the ground.
 */
import * as THREE from 'three';
import { createNoise2D } from 'simplex-noise';
import type { WeatherState } from './state';
import { smoothstep } from './state';

/** Roughness length of open, short-grass ground, metres. */
const Z0 = 0.03;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const noise = createNoise2D(mulberry32(271828));

/** World velocity for wind blowing *from* `fromDeg` (clockwise from north). +X east, -Z north. */
export function windVector(fromDeg: number, speed: number, out = new THREE.Vector3()): THREE.Vector3 {
  const a = (fromDeg * Math.PI) / 180;
  return out.set(-Math.sin(a) * speed, 0, Math.cos(a) * speed);
}

/** Wind speed at height `h` (m) relative to 10 m. Capped where the boundary layer ends (~1 km). */
export function heightFactor(h: number): number {
  return Math.min(1.8, Math.max(0, Math.log(Math.max(h, Z0 * 1.01) / Z0) / Math.log(10 / Z0)));
}

/**
 * Gust strength over time, 0 (lull) .. 1 (peak): irregular bursts lasting a few to
 * ~20 seconds. Plain sines so the GPU can evaluate exactly the same thing ({@link GUST_GLSL}).
 */
export function gustEnvelope(t: number): number {
  const a =
    0.45 * Math.sin(t * 0.83 + 1.3) +
    0.3 * Math.sin(t * 2.11 + 0.7) * Math.sin(t * 0.37 + 2.1) +
    0.25 * Math.sin(t * 3.73 + 4.2) * Math.sin(t * 0.19 + 0.5);
  return smoothstep(-0.1, 0.6, a);
}

export const GUST_GLSL = /* glsl */ `
float gustEnvelope( float t ) {
  float a = 0.45 * sin( t * 0.83 + 1.3 )
    + 0.3 * sin( t * 2.11 + 0.7 ) * sin( t * 0.37 + 2.1 )
    + 0.25 * sin( t * 3.73 + 4.2 ) * sin( t * 0.19 + 0.5 );
  return smoothstep( -0.1, 0.6, a );
}`;

const tmp = new THREE.Vector3();

export class Wind {
  /** Speed at 10 m right now, gusts included, m/s. */
  speed = 0;
  /** Direction it blows from right now, wander included, degrees. */
  dir = 0;
  /** How far into a gust we are at the origin, 0 (lull) .. 1 (peak). */
  gustiness = 0;
  /** How far the cloud layer has drifted, metres (x east, y south). */
  readonly cloudDrift = new THREE.Vector2();

  /** Seconds of gust time (the clock {@link gustEnvelope} runs on). */
  t = 0;
  /** Mean 10 m speed, peak gust and mean direction (from), as last updated. */
  mean = 0;
  peak = 0;
  meanDir = 0;

  constructor(private hemisphere: 1 | -1 = 1) {}

  update(dt: number, s: WeatherState) {
    this.t += dt;
    this.mean = s.windSpeed;
    this.peak = Math.max(s.gust, s.windSpeed);
    this.meanDir = s.windDir;
    this.gustiness = this.envelope(this.t);
    this.speed = this.mean + (this.peak - this.mean) * this.gustiness;
    this.dir = (this.meanDir + this.wander(this.t) + 360) % 360;
    // the cloud layer rides the steadier wind up at cloud height
    const v = this.velocityAt(Math.max(s.cloudBase, 600), tmp, false);
    this.cloudDrift.x += v.x * dt;
    this.cloudDrift.y += v.z * dt;
  }

  private envelope(t: number): number {
    return gustEnvelope(t);
  }

  /** Direction wander, degrees: large in light air, small in a strong steady wind. */
  private wander(t: number): number {
    return (6 + 22 / (1 + this.mean / 2)) * noise(t / 13, 4.2);
  }

  /** Gust strength at a place: the same gusts, arriving later the further downwind you are. */
  gustAt(x: number, z: number): number {
    const v = windVector(this.meanDir, 1, tmp);
    const along = x * v.x + z * v.z;
    return this.envelope(this.t - along / Math.max(this.mean, 1));
  }

  /** Wind velocity (m/s, the way it blows) at height `h` above the ground, at (x, z). */
  velocityAt(h: number, out = new THREE.Vector3(), gusts = true, x = 0, z = 0): THREE.Vector3 {
    const g = gusts ? (x === 0 && z === 0 ? this.gustiness : this.gustAt(x, z)) : 0;
    const speed = (this.mean + (this.peak - this.mean) * g) * heightFactor(h);
    const veer = this.hemisphere * 20 * smoothstep(10, 1000, h);
    return windVector(this.meanDir + (gusts ? this.wander(this.t) : 0) + veer, speed, out);
  }
}
