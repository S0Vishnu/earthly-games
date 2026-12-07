/**
 * Shower cells: individual convective clouds that grow, rain, and die out while the
 * wind at cloud height carries them across the sky.
 *
 * The weather report gives an area average ("2 mm/h of showers"); in reality that is a
 * few heavy cells with dry gaps between. So the rain where you stand comes and goes, a
 * shower can be seen on the horizon while it is dry here, and — because rain drifts
 * downwind while it falls from a cloud a kilometre or two up — rain can fall on you
 * from a cloud that is not overhead while the sun shines: a sunshower.
 */
import type { WeatherState } from './state';
import { clamp, smoothstep } from './state';

export const MAX_CELLS = 6;

export interface RainCell {
  /** Position of the cloud (world metres); its rain lands downwind of this. */
  x: number;
  z: number;
  /** Radius of the rain core, m. The cloud itself is a little wider. */
  radius: number;
  /** Height of the tower top above the ground, m. */
  top: number;
  /** Seconds since it started growing, and how long it lives. */
  age: number;
  life: number;
  /** Fixed per-cell factor for how hard it rains (0.6–1.4). */
  vigour: number;
}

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

export class CellField {
  readonly cells: RainCell[] = [];
  /** Peak rain rate of a full-strength cell right now, mm/h. */
  peakRate = 0;
  private rnd = mulberry32(90210);
  private spawnIn = 0;
  /** Seconds left to place a shower over the viewer (waits for the weather to ease into showers). */
  private focusFor = 0;

  /** Life cycle: grows over the first fifth, rains hardest in the middle, fades out at the end. */
  strength(c: RainCell): number {
    const t = c.age / c.life;
    return smoothstep(0, 0.2, t) * (1 - smoothstep(0.7, 1, t));
  }

  /** Put a shower over the viewer on the next update (a shower preset was chosen). */
  focus() {
    this.focusFor = 8;
  }

  /** Forget all cells (e.g. the weather went fully stratiform). */
  clear() {
    this.cells.length = 0;
  }

  /**
   * @param wind   cloud-level wind velocity (m/s) carrying the cells
   * @param shear  how far rain drifts per metre of fall (x, z)
   * @param base   cloud base height, m
   * @param sunDir unit vector to the sun (to keep a focused shower's cloud off the sun)
   */
  update(
    dt: number,
    s: WeatherState,
    cam: { x: number; z: number },
    wind: { x: number; z: number },
    shear: { x: number; z: number },
    base: number,
    sunDir: readonly [number, number, number],
  ) {
    const showers = s.precipRate * s.showery; // mm/h of convective rain, area average
    const conv = clamp(s.cape / 1500, 0, 1);
    // how many cells should be around: more and stronger with heavier showers and more energy
    const want = showers < 0.05 && s.cape < 400 ? 0 : Math.min(MAX_CELLS, Math.round(1 + showers * 1.2 + s.cape / 800));
    // a cell rains several times the area average (they cover only part of the sky)
    this.peakRate = showers > 0.02 ? clamp(showers * 3, 2, 60) : 0;
    // a mild shower falls from a heaped cumulus ~1-1.5 km deep (much wider than tall); only with
    // real convective energy does it grow into a tower, and only a thunderstorm reaches the anvil
    const towerAbove = 700 + 1800 * conv * conv + (s.lightningRate > 0.05 ? 6000 : 0);

    for (const c of this.cells) {
      c.x += wind.x * dt;
      c.z += wind.z * dt;
      c.age += dt;
      c.top += (base + towerAbove * (0.7 + 0.3 * c.vigour) - c.top) * (1 - Math.exp(-dt / 60));
    }
    for (let i = this.cells.length - 1; i >= 0; i--) {
      const c = this.cells[i];
      if (c.age > c.life || Math.hypot(c.x - cam.x, c.z - cam.z) > 32000) this.cells.splice(i, 1);
    }
    while (this.cells.length > want) this.cells.shift();

    const spawn = (seeded: boolean) => {
      // upwind of the viewer, so it drifts across the sky toward and past them; cells that
      // appear already grown are placed far out, where the haze hides their arrival
      const wl = Math.hypot(wind.x, wind.z) || 1;
      const ang = Math.atan2(-wind.z / wl, -wind.x / wl) + (this.rnd() - 0.5) * Math.PI * 1.4;
      const dist = seeded ? 12000 + this.rnd() * 12000 : 3000 + this.rnd() * 19000;
      const life = 1800 + this.rnd() * 1800; // 30–60 minutes
      this.cells.push({
        x: cam.x + Math.cos(ang) * dist,
        z: cam.z + Math.sin(ang) * dist,
        radius: 1400 + this.rnd() * 1600 + 1500 * conv,
        top: base + towerAbove * 0.6,
        age: seeded ? this.rnd() * life * 0.8 : 0,
        life,
        vigour: 0.6 + this.rnd() * 0.8,
      });
    };

    // when far short (the weather just turned showery), fill at once with cells at every
    // stage of life, not all born together; otherwise new ones grow in one at a time
    while (this.cells.length < want - 1) spawn(true);
    this.spawnIn -= dt;
    if (this.cells.length < want && this.spawnIn <= 0) {
      spawn(false);
      this.spawnIn = 60 + this.rnd() * 120;
    }

    this.focusFor = Math.max(0, this.focusFor - dt);
    if (this.focusFor > 0 && want > 0 && this.peakRate > 0) {
      this.focusFor = 0;
      // its rain lands `shear × base` downwind of the cloud, so put the cloud upwind of us
      let x = cam.x - shear.x * base;
      let z = cam.z - shear.z * base;
      // and keep the cloud itself out of the sun's way if it can: a sunshower, not just a shower
      const tx = x - cam.x;
      const tz = z - cam.z;
      const toCloud = [tx, base, tz];
      const len = Math.hypot(tx, base, tz);
      const cosSun = (toCloud[0] * sunDir[0] + toCloud[1] * sunDir[1] + toCloud[2] * sunDir[2]) / len;
      const radius = 2600 + 1000 * conv;
      if (cosSun > Math.cos((30 * Math.PI) / 180)) {
        const hl = Math.hypot(sunDir[0], sunDir[2]) || 1;
        x += (-sunDir[2] / hl) * radius * 0.7;
        z += (sunDir[0] / hl) * radius * 0.7;
      }
      if (this.cells.length >= want) this.cells.shift();
      this.cells.push({ x, z, radius, top: base + towerAbove, age: 0.3 * 2700, life: 2700, vigour: 1.1 });
    }
  }

  /** Rain from the cells reaching the ground at (x, z), mm/h. */
  rainAt(x: number, z: number, shear: { x: number; z: number }, base: number): number {
    let r = 0;
    for (const c of this.cells) {
      const d = Math.hypot(x - shear.x * base - c.x, z - shear.z * base - c.z);
      r += this.peakRate * c.vigour * this.strength(c) * smoothstep(c.radius, c.radius * 0.35, d);
    }
    return r;
  }
}
