/**
 * The weather system: live data (or simulation) as the base, manual overrides on top,
 * a smoothly changing `current` state, the wind, and what the weather leaves on the
 * ground (wetness, puddles, snow).
 */
import { skyAt } from '../world/sun';
import { LiveWeather } from './live';
import type { GroundState, WeatherState } from './state';
import {
  approach,
  clamp,
  clamp01,
  cloudBaseFor,
  dewPoint,
  humidityFrom,
  precipTypeFor,
  smoothstep,
} from './state';
import { Wind } from './wind';
import { CellField } from './cells';
import * as THREE from 'three';

export type Manual = Partial<WeatherState>;

export type PresetId =
  | 'clear'
  | 'cloudy'
  | 'overcast'
  | 'fog'
  | 'drizzle'
  | 'rain'
  | 'storm'
  | 'sunshower'
  | 'snow';

export const PRESETS: Record<PresetId, { label: string; manual: Manual }> = {
  clear: {
    label: 'Clear',
    manual: { cloudLow: 0.02, cloudMid: 0, cloudHigh: 0.08, precipRate: 0, showery: 0, visibility: 30000, cape: 0, lightningRate: 0 },
  },
  cloudy: {
    label: 'Cloudy',
    manual: { cloudLow: 0.45, cloudMid: 0.3, cloudHigh: 0.3, precipRate: 0, visibility: 25000, lightningRate: 0 },
  },
  overcast: {
    label: 'Overcast',
    manual: { cloudLow: 0.97, cloudMid: 0.8, cloudHigh: 0.5, precipRate: 0, visibility: 15000, lightningRate: 0 },
  },
  fog: {
    label: 'Fog',
    manual: { cloudLow: 1, cloudMid: 0.2, cloudHigh: 0, precipRate: 0, visibility: 180, humidity: 0.99, windSpeed: 1, gust: 2, lightningRate: 0 },
  },
  drizzle: {
    label: 'Drizzle',
    manual: { cloudLow: 1, cloudMid: 0.7, cloudHigh: 0.3, precipRate: 0.3, showery: 0, visibility: 4000, humidity: 0.96, lightningRate: 0 },
  },
  rain: {
    label: 'Rain',
    manual: { cloudLow: 1, cloudMid: 0.9, cloudHigh: 0.6, precipRate: 5, showery: 0.2, visibility: 5000, humidity: 0.93, windSpeed: 6, gust: 11, lightningRate: 0 },
  },
  storm: {
    label: 'Storm',
    manual: { cloudLow: 1, cloudMid: 1, cloudHigh: 0.9, precipRate: 28, showery: 1, visibility: 1500, humidity: 0.95, windSpeed: 11, gust: 24, cape: 2500, lightningRate: 4 },
  },
  sunshower: {
    label: 'Sunshower',
    manual: { cloudLow: 0.3, cloudMid: 0.15, cloudHigh: 0.2, precipRate: 2.5, showery: 1, visibility: 20000, cape: 600, lightningRate: 0 },
  },
  snow: {
    label: 'Snow',
    manual: { cloudLow: 1, cloudMid: 0.8, cloudHigh: 0.4, precipRate: 1.5, showery: 0, visibility: 1200, humidity: 0.92, tempC: -3, windSpeed: 4, gust: 7, lightningRate: 0 },
  },
};

/** How long a look back the ground is rebuilt from when jumping in time (rain earlier still leaves puddles). */
const SETTLE_HOURS = 18;

export class WeatherSystem {
  readonly live: LiveWeather;
  readonly wind: Wind;
  /** The weather it is heading toward (live + manual). */
  target: WeatherState;
  /** The weather as it is right now, easing toward `target`. */
  current: WeatherState;
  readonly ground: GroundState = { wetness: 0, puddles: 0, snowCover: 0 };
  manual: Manual = {};
  preset: PresetId | null = null;
  private date = new Date();
  /** Seconds left of a quick blend after a change by hand (instead of a jarring snap). */
  private quick = 0;
  /** Shower cells drifting with the wind. */
  readonly cells = new CellField();
  /** How far rain drifts sideways per metre it falls (wind ÷ fall speed), x and z. */
  readonly rainShear = { x: 0, z: 0 };
  /** Rain reaching the ground where the viewer is, mm/h (set by the cloud system), or null if unknown. */
  private localRate: number | null = null;
  private tmp = new THREE.Vector3();
  /** Called after the ground's history is rebuilt (load, time jumps, back to live). */
  onSettle: (() => void) | null = null;

  constructor(
    private lat: number,
    private lon: number,
  ) {
    this.live = new LiveWeather(lat, lon);
    this.wind = new Wind(lat >= 0 ? 1 : -1);
    this.target = this.targetAt(this.date);
    this.current = { ...this.target };
    this.settle(this.date);
  }

  /** Fetch live data; the first arrival replaces the simulated start. */
  start() {
    let first = true;
    this.live.start(() => {
      if (!first) return;
      first = false;
      // ease in (not snap): from the cached forecast this is a tiny change; from the
      // clear sky shown while loading it is a quick, smooth arrival of the real clouds
      this.ease(this.date, this.isLive);
    });
  }

  /** No manual overrides in effect. */
  get isLive(): boolean {
    return Object.keys(this.manual).length === 0;
  }

  /** The base weather is real data (not simulated) at the current moment. */
  get isReal(): boolean {
    return this.live.covers(this.date.getTime());
  }

  /** Live weather at `date` with the manual overrides applied and kept physically consistent. */
  targetAt(date: Date): WeatherState {
    const base = this.live.at(date.getTime());
    const m = this.manual;
    const s: WeatherState = { ...base, ...m };
    if (m.tempC !== undefined || m.humidity !== undefined) {
      if (m.dewPointC === undefined) s.dewPointC = dewPoint(s.tempC, m.humidity ?? base.humidity);
    }
    s.humidity = humidityFrom(s.tempC, s.dewPointC);
    if (m.cloudBase === undefined) s.cloudBase = cloudBaseFor(s.tempC, s.dewPointC);
    if (m.precipType === undefined && m.tempC !== undefined) s.precipType = precipTypeFor(s.tempC, base.precipType === 'hail');
    if (m.windSpeed !== undefined && m.gust === undefined) {
      const ratio = base.windSpeed > 0.5 ? clamp(base.gust / base.windSpeed, 1.25, 2.2) : 1.5;
      s.gust = s.windSpeed * ratio;
    }
    if (s.precipType === 'hail' && m.lightningRate === undefined && s.precipRate > 1) s.lightningRate = Math.max(s.lightningRate, 1);
    return s;
  }

  /** Override some quantities by hand. Takes effect within about a second. */
  setManual(patch: Manual) {
    this.preset = null;
    Object.assign(this.manual, patch);
    this.ease(this.date, false);
  }

  setPreset(id: PresetId) {
    this.manual = { ...PRESETS[id].manual };
    this.preset = id;
    this.ease(this.date, false);
    // a showery preset should actually rain where you are (and a sunshower in sunshine)
    const m = this.manual;
    if ((m.precipRate ?? 0) > 0 && (m.showery ?? 0) >= 0.5) this.cells.focus();
  }

  /** Rain where the viewer stands (from the clouds overhead and the shower cells), mm/h. */
  get localPrecip(): number {
    return this.localRate ?? this.current.precipRate;
  }

  setLocalPrecip(rate: number) {
    this.localRate = rate;
  }

  /** Back to live data; the ground is rebuilt from the recent real weather. */
  clearManual(date = this.date) {
    this.manual = {};
    this.preset = null;
    this.ease(date, true);
  }

  /** Move to another moment (time slider): the weather glides there quickly rather than snapping. */
  jumpTo(date: Date) {
    this.ease(date, this.isLive);
  }

  /** Aim for the weather at `date` and blend to it over about a second. */
  private ease(date: Date, rebuildGround: boolean) {
    this.date = date;
    this.target = this.targetAt(date);
    this.quick = 2.5;
    if (rebuildGround) this.settle(date);
  }

  /** Jump to the weather at `date` without easing (time slider moves, overrides). */
  snap(date: Date, rebuildGround = this.isLive) {
    this.date = date;
    this.target = this.targetAt(date);
    this.current = { ...this.target };
    if (rebuildGround) this.settle(date);
  }

  /**
   * Call every frame. `date` is the moment shown in the sky; `sunAlt` in degrees;
   * `view` is where the viewer is and where the sun is (for the shower cells).
   */
  update(dt: number, date: Date, sunAlt: number, view?: { x: number; z: number; sunDir: readonly [number, number, number] }) {
    this.date = date;
    this.target = this.targetAt(date);
    if (this.quick > 0) {
      this.quick -= dt;
      approach(this.current, this.target, dt, 0.35);
    } else approach(this.current, this.target, dt);
    const s = this.current;
    this.wind.update(dt, s);

    // rain falls at ~6.5 m/s, so it drifts sideways (wind ÷ 6.5) metres per metre of fall
    const base = Math.min(3000, Math.max(150, s.cloudBase));
    const v = this.wind.velocityAt(Math.max(200, base * 0.5), this.tmp);
    this.rainShear.x = v.x / 6.5;
    this.rainShear.z = v.z / 6.5;
    if (view) {
      const cw = this.wind.velocityAt(Math.max(600, base), this.tmp, false);
      this.cells.update(dt, s, view, { x: cw.x, z: cw.z }, this.rainShear, base, view.sunDir);
    }
    this.accumulate(s, dt, sunAlt, this.localPrecip);
  }

  /** Rebuild wetness, puddles and snow by replaying the last hours of weather. */
  private settle(date: Date) {
    const g = this.ground;
    g.wetness = 0;
    g.puddles = 0;
    g.snowCover = 0;
    const step = 600;
    const end = date.getTime();
    for (let t = end - SETTLE_HOURS * 3_600_000; t <= end; t += step * 1000) {
      const d = new Date(t);
      this.accumulate(this.targetAt(d), step, skyAt(d, this.lat, this.lon).sunAlt);
    }
    this.onSettle?.();
  }

  /**
   * Ground water and snow. Wetting: ~0.4 mm of rain soaks the surface, ~2.5 mm more
   * fills the hollows. Drying: faster with sun, wind and warmth, slower in humid air
   * (about 20 minutes on a hot sunny afternoon, hours on a humid night).
   */
  private accumulate(s: WeatherState, dt: number, sunAlt: number, precipRate = s.precipRate) {
    const g = this.ground;
    const rate = precipRate / 3600; // mm/s
    const liquidShare = s.precipType === 'snow' ? 0 : s.precipType === 'sleet' ? 0.5 : 1;
    const rain = rate * liquidShare;
    const snow = s.precipType === 'snow' || s.precipType === 'sleet' ? rate * (1 - liquidShare) : 0;

    const sun = smoothstep(-2, 25, sunAlt) * (1 - 0.8 * s.cloudLow) * (1 - 0.4 * s.cloudMid);
    const warm = s.tempC > 0 ? 1 + s.tempC / 25 : 0.25;
    const dry = (1 / 3000 + sun / 1200 + s.windSpeed / 24000) * warm * (1 - 0.85 * s.humidity);
    const melt = s.tempC > 0.5 ? (s.tempC - 0.5) / 2400 + sun / 2400 : 0;
    const meltWater = Math.min(g.snowCover, melt * dt) * 0.5;

    g.snowCover = clamp01(g.snowCover + (snow / 2) * (s.tempC < 1.5 ? 1 : 0.2) * dt - melt * dt);
    g.wetness = clamp01(g.wetness + (rain / 0.4) * dt + meltWater - (rain > 0 ? 0 : dry * dt));
    const fill = (rain / 2.5) * (g.wetness > 0.8 ? 1 : 0.2);
    g.puddles = clamp01(g.puddles + fill * dt + meltWater * 0.5 - dry * 0.3 * dt);
  }
}
