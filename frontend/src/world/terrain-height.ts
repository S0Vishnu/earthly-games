/**
 * Procedural ground height field. Deterministic so simulation and rendering
 * agree on every bump without streaming terrain data.
 *
 * Coordinates: metres. +X = east, -Z = north, +Y = up.
 */
import { createNoise2D } from 'simplex-noise';

/** Walkable radius from the origin; distant fog hides the world edge. */
export const WORLD_RADIUS = 900;
/** How far the rendered ground extends (beyond the walkable rim, for the horizon). */
export const GROUND_EXTENT = 6000;
/** The flat "plaza" around the origin where the painted circle lives. */
export const PLAZA_RADIUS = 28;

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

const n1 = createNoise2D(mulberry32(1337));
const n2 = createNoise2D(mulberry32(4242));
const n3 = createNoise2D(mulberry32(9001));

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** Ground height in metres at world (x, z). */
export function heightAt(x: number, z: number): number {
  const r = Math.hypot(x, z);
  // gentle rolling bumps, flat near the origin
  const near = smooth(PLAZA_RADIUS, 140, r);
  const bumps =
    (n1(x / 95, z / 95) * 0.65 + n1(x / 41 + 7.3, z / 41 - 2.1) * 0.22 + n2(x / 17, z / 17) * 0.05) * 3.2;
  // the long low hills on the horizon
  const far = smooth(420, 1400, r);
  const hillsN = n3(x / 520, z / 520) * 0.5 + 0.5;
  const hills = Math.pow(hillsN, 1.6) * 95 + (n2(x / 210, z / 210) * 0.5 + 0.5) * 18;
  return bumps * near + hills * far;
}

/** Surface normal at (x, z), as [nx, ny, nz]. */
export function normalAt(x: number, z: number, e = 0.5): [number, number, number] {
  const hx = heightAt(x + e, z) - heightAt(x - e, z);
  const hz = heightAt(x, z + e) - heightAt(x, z - e);
  const nx = -hx;
  const ny = 2 * e;
  const nz = -hz;
  const l = Math.hypot(nx, ny, nz);
  return [nx / l, ny / l, nz / l];
}

/** Clamp a point so it stays inside the walkable disc. Returns whether it was clamped. */
export function clampToWorld(x: number, z: number, margin = 0): { x: number; z: number; clamped: boolean } {
  const r = Math.hypot(x, z);
  const max = WORLD_RADIUS - margin;
  if (r <= max) return { x, z, clamped: false };
  const k = max / r;
  return { x: x * k, z: z * k, clamped: true };
}

/** Compass words for a heading vector or angle. */
export const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'] as const;
export type Compass = (typeof COMPASS)[number];

/** Unit vector (dx, dz) for a compass word. North is -Z. */
export function compassVector(dir: string): { dx: number; dz: number } | null {
  const i = COMPASS.indexOf(dir.toLowerCase().trim() as Compass);
  if (i < 0) return null;
  const a = (i * Math.PI) / 4; // 0 = north, clockwise
  return { dx: Math.sin(a), dz: -Math.cos(a) };
}

/** Compass word for the direction from (x0,z0) to (x1,z1). */
export function compassBetween(x0: number, z0: number, x1: number, z1: number): Compass {
  const a = Math.atan2(x1 - x0, -(z1 - z0)); // 0 = north, clockwise
  const i = ((Math.round(a / (Math.PI / 4)) % 8) + 8) % 8;
  return COMPASS[i];
}
