/**
 * Lightning.
 *
 * Flashes come at the weather's lightning rate (per minute), mostly from the shower and
 * storm cells, at a spread of distances. Most stay inside the cloud (they light it from
 * within); about a third strike the ground: a branching channel from the cloud base,
 * drawn for the few tenths of a second it lives, with one to four return strokes
 * flickering 40–100 ms apart. Each stroke brightens the landscape from its direction and
 * lights the cloud around it. Thunder follows after distance ÷ 343 m/s.
 */
import * as THREE from 'three';
import type { WeatherSystem } from '../weather/system';
import { heightAt } from './terrain-height';

interface Stroke {
  /** Start, seconds after the flash began. */
  t: number;
  /** Peak brightness 0..1 and how fast it decays (s). */
  peak: number;
  tau: number;
}

interface Flash {
  start: number;
  strokes: Stroke[];
  /** Where it is: the brightest point (in cloud, or the channel's middle). */
  pos: THREE.Vector3;
  ground: boolean;
  /** Distance from the viewer when it struck, m. */
  dist: number;
  line: THREE.LineSegments | null;
  thundered: boolean;
}

export interface FlashLight {
  /** Where the light comes from (world) and how strong it is now (0..~1). */
  pos: THREE.Vector3;
  intensity: number;
}

/** Fired once per flash: how far away (m) and how strong, for the thunder. */
export type ThunderHandler = (distance: number, ground: boolean, strength: number) => void;

const BOLT_COLOR = new THREE.Color(0.75, 0.8, 1.0);

export class Lightning {
  readonly group = new THREE.Group();
  /** The light a flash throws on the landscape. */
  readonly light: THREE.DirectionalLight;
  /** The brightest flash happening right now (for the clouds). */
  readonly flash: FlashLight = { pos: new THREE.Vector3(), intensity: 0 };
  onThunder: ThunderHandler = () => {};
  /** Brightness in display terms (the sky's lights are pre-exposed; a flash is not adapted to). */
  gain = 1;
  private flashes: Flash[] = [];
  private time = 0;
  private nextIn = 0;
  private rnd: () => number;

  constructor() {
    let s = 777 >>> 0;
    this.rnd = () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    this.light = new THREE.DirectionalLight(0xc8d4ff, 0);
    this.light.castShadow = false;
    this.group.add(this.light, this.light.target);
    this.group.name = 'lightning';
  }

  update(dt: number, camera: THREE.Camera, wx: WeatherSystem, cloudBase: number, visibility: number) {
    this.time += dt;
    const rate = wx.current.lightningRate; // flashes per minute
    if (rate > 0.01) {
      this.nextIn -= dt;
      if (this.nextIn <= 0) {
        this.strike(camera.position, wx, cloudBase);
        // a Poisson process: exponential waits between flashes
        this.nextIn = (-Math.log(1 - this.rnd()) * 60) / rate;
      }
    } else this.nextIn = 2 + this.rnd() * 5;

    // the brightest flash right now lights the scene and the clouds
    let best = 0;
    for (const f of this.flashes) {
      const age = this.time - f.start;
      let I = 0;
      for (const s of f.strokes) {
        const a = age - s.t;
        if (a >= 0) I += s.peak * Math.exp(-a / s.tau) * (a < 0.002 ? a / 0.002 : 1);
      }
      // nearer flashes are brighter; fog and rain swallow distant ones
      const seen = I * Math.min(1, 3000 / f.dist) * Math.exp(-f.dist / (visibility * 1.5));
      if (f.line) {
        const m = f.line.material as THREE.LineBasicMaterial;
        m.color.copy(BOLT_COLOR).multiplyScalar(40 * I * Math.exp(-f.dist / (visibility * 2)) * this.gain);
        f.line.visible = I > 0.02;
      }
      if (!f.thundered) {
        f.thundered = true;
        this.onThunder(f.dist, f.ground, Math.max(...f.strokes.map((s) => s.peak)));
      }
      if (seen > best) {
        best = seen;
        this.flash.pos.copy(f.pos);
      }
    }
    this.flash.intensity = best * this.gain;
    this.light.intensity = best * 4 * this.gain;
    this.light.position.copy(this.flash.pos);
    this.light.target.position.copy(camera.position);

    // forget finished flashes
    this.flashes = this.flashes.filter((f) => {
      const done = this.time - f.start > 1.5;
      if (done && f.line) {
        this.group.remove(f.line);
        f.line.geometry.dispose();
        (f.line.material as THREE.Material).dispose();
      }
      return !done;
    });
  }

  private strike(cam: THREE.Vector3, wx: WeatherSystem, cloudBase: number) {
    const r = this.rnd;
    // where: in a storm cell if there is one (weighted by strength), else somewhere around
    let x: number;
    let z: number;
    const cells = wx.cells.cells.filter((c) => wx.cells.strength(c) > 0.3);
    if (cells.length && r() < 0.85) {
      // the cells nearest and strongest strike most often (under a storm, most flashes are close)
      const weights = cells.map((c) => wx.cells.strength(c) / (1 + Math.hypot(c.x - cam.x, c.z - cam.z) / 4000));
      let pick = r() * weights.reduce((a, b) => a + b, 0);
      let c = cells[0];
      for (let i = 0; i < cells.length; i++) {
        pick -= weights[i];
        if (pick <= 0) {
          c = cells[i];
          break;
        }
      }
      const a = r() * Math.PI * 2;
      const d = Math.sqrt(r()) * c.radius * 1.2;
      x = c.x + Math.cos(a) * d;
      z = c.z + Math.sin(a) * d;
    } else {
      const a = r() * Math.PI * 2;
      const d = 700 + 15000 * Math.pow(r(), 1.6); // mostly far, now and then close
      x = cam.x + Math.cos(a) * d;
      z = cam.z + Math.sin(a) * d;
    }
    const ground = r() < 0.32;
    const base = Math.max(cloudBase, 400);
    const strokes: Stroke[] = [];
    const n = ground ? 1 + Math.floor(r() * 4) : 1 + Math.floor(r() * 2);
    let t = 0;
    for (let i = 0; i < n; i++) {
      // the first return stroke is the strongest; some carry a "continuing current" that glows longer
      strokes.push({ t, peak: (i === 0 ? 1 : 0.4 + 0.5 * r()) * (ground ? 1 : 0.5), tau: r() < 0.25 ? 0.12 : 0.035 + 0.04 * r() });
      t += 0.04 + 0.07 * r();
    }
    const gy = heightAt(x, z);
    const pos = ground ? new THREE.Vector3(x, gy + base * 0.5, z) : new THREE.Vector3(x, base + 800 + r() * 3000, z);
    const flash: Flash = {
      start: this.time,
      strokes,
      pos,
      ground,
      dist: Math.hypot(x - cam.x, pos.y - cam.y, z - cam.z),
      line: null,
      thundered: false,
    };
    if (ground) {
      flash.line = this.bolt(new THREE.Vector3(x + (r() - 0.5) * 600, base, z + (r() - 0.5) * 600), new THREE.Vector3(x, gy, z));
      this.group.add(flash.line);
    }
    this.flashes.push(flash);
  }

  /** A branching channel: midpoint displacement, with side branches that fade out before the ground. */
  private bolt(top: THREE.Vector3, bottom: THREE.Vector3): THREE.LineSegments {
    const r = this.rnd;
    const pos: number[] = [];
    const col: number[] = [];
    const channel = (a: THREE.Vector3, b: THREE.Vector3, depth: number, bright: number) => {
      let pts = [a.clone(), b.clone()];
      const len = a.distanceTo(b);
      for (let level = 0; level < 7; level++) {
        const next: THREE.Vector3[] = [pts[0]];
        const amp = (len / Math.pow(2, level)) * 0.22;
        for (let i = 0; i < pts.length - 1; i++) {
          const m = pts[i].clone().lerp(pts[i + 1], 0.5);
          m.x += (r() - 0.5) * amp;
          m.z += (r() - 0.5) * amp;
          m.y += (r() - 0.5) * amp * 0.25;
          next.push(m, pts[i + 1]);
        }
        pts = next;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        pos.push(pts[i].x, pts[i].y, pts[i].z, pts[i + 1].x, pts[i + 1].y, pts[i + 1].z);
        // branches fade toward their tips
        const f = depth === 0 ? 1 : 1 - i / pts.length;
        col.push(bright * f, bright * f, bright * f, bright * f, bright * f, bright * f);
        if (depth < 2 && r() < (depth === 0 ? 0.05 : 0.02)) {
          // a branch heads off downward and sideways, then dies out
          const p = pts[i];
          const dir = new THREE.Vector3((r() - 0.5) * 2, -0.6 - r(), (r() - 0.5) * 2).normalize();
          const blen = len * (0.12 + r() * 0.2) / (depth + 1);
          channel(p, p.clone().addScaledVector(dir, blen), depth + 1, bright * 0.35);
        }
      }
    };
    channel(top, bottom, 0, 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const m = new THREE.LineBasicMaterial({ vertexColors: true, color: BOLT_COLOR.clone(), fog: false, toneMapped: false });
    const line = new THREE.LineSegments(g, m);
    line.frustumCulled = false;
    line.visible = false;
    return line;
  }
}
