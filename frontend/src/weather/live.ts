/**
 * Live weather from Open-Meteo: an hourly series from yesterday to tomorrow,
 * interpolated to the minute so nothing jumps when the data refreshes, and so the
 * time slider shows the forecast weather for the hour it previews.
 * Without data (offline, blocked), a gentle simulation stands in.
 */
import type { PrecipType, WeatherState } from './state';
import { clamp01, cloudBaseFor, dewPoint, precipTypeFor } from './state';

const REFRESH_MS = 15 * 60_000;
const RETRY_MS = 60_000;

const HOURLY = [
  'temperature_2m',
  'relative_humidity_2m',
  'dew_point_2m',
  'precipitation',
  'rain',
  'showers',
  'snowfall',
  'weather_code',
  'cloud_cover_low',
  'cloud_cover_mid',
  'cloud_cover_high',
  'visibility',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'cape',
] as const;
type Var = (typeof HOURLY)[number];

interface Series {
  time: number[]; // unix seconds, hourly
  v: Record<Var, (number | null)[]>;
}

/** Hourly sums (rain, snow) cover the hour *before* their timestamp; sample them half an hour earlier. */
const SUM_SHIFT = 1800;

/** Cached forecasts older than this are not trusted at startup. */
const CACHE_MAX_AGE_MS = 6 * 3_600_000;

export class LiveWeather {
  private series: Series | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Still waiting for the first answer (no cached data either). */
  private loading = true;

  constructor(
    private lat: number,
    private lon: number,
  ) {
    // start from the last forecast this browser saw, so a refresh shows the real sky at once
    try {
      const raw = localStorage.getItem(this.cacheKey);
      if (raw) {
        const c = JSON.parse(raw) as { at: number; series: Series };
        if (Date.now() - c.at < CACHE_MAX_AGE_MS && c.series?.time?.length > 1) this.series = c.series;
      }
    } catch {
      /* storage blocked or corrupt: fetch as normal */
    }
  }

  private get cacheKey() {
    return `threeworld.weather.${this.lat.toFixed(2)},${this.lon.toFixed(2)}`;
  }

  /** True once real data has arrived. */
  get hasData() {
    return this.series !== null;
  }

  covers(ms: number): boolean {
    const s = this.series;
    if (!s) return false;
    const t = ms / 1000;
    return t >= s.time[0] && t <= s.time[s.time.length - 1];
  }

  start(onData?: () => void) {
    const run = async () => {
      const ok = await this.refresh();
      if (ok) onData?.();
      this.timer = setTimeout(run, ok ? REFRESH_MS : RETRY_MS);
    };
    void run();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  async refresh(): Promise<boolean> {
    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${this.lat.toFixed(3)}&longitude=${this.lon.toFixed(3)}` +
        `&hourly=${HOURLY.join(',')}&wind_speed_unit=ms&timeformat=unixtime&past_days=1&forecast_days=2`;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10_000);
      const res = await fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(t));
      if (!res.ok) throw new Error(`weather ${res.status}`);
      const j = (await res.json()) as { hourly?: Record<string, (number | null)[]> };
      const h = j.hourly;
      if (!h || !Array.isArray(h.time) || h.time.length < 2) throw new Error('weather: no hourly data');
      const v = {} as Series['v'];
      for (const name of HOURLY) v[name] = h[name] ?? [];
      this.series = { time: h.time as number[], v };
      this.loading = false;
      try {
        localStorage.setItem(this.cacheKey, JSON.stringify({ at: Date.now(), series: this.series }));
      } catch {
        /* storage full or blocked */
      }
      return true;
    } catch {
      this.loading = false; // offline: fall back to the simulation
      return false;
    }
  }

  /** The weather at a moment (ms since epoch): live where the data covers it, simulated otherwise. */
  at(ms: number): WeatherState {
    if (!this.covers(ms)) {
      // while the first forecast is on its way, show a quiet clear sky rather than invented clouds
      if (this.loading) return { ...simulate(ms), cloudLow: 0, cloudMid: 0, cloudHigh: 0, precipRate: 0, lightningRate: 0, visibility: 24000 };
      return simulate(ms);
    }
    const t = ms / 1000;
    const val = (name: Var, shift = 0) => this.sample(name, t, shift);

    const tempC = val('temperature_2m');
    const humidity = clamp01(val('relative_humidity_2m') / 100);
    const dewPointC = val('dew_point_2m');
    const precip = Math.max(0, val('precipitation', SUM_SHIFT));
    const liquid = Math.max(0, val('rain', SUM_SHIFT)) + Math.max(0, val('showers', SUM_SHIFT));
    const solid = Math.max(0, val('snowfall', SUM_SHIFT)) / 0.7; // Open-Meteo: 0.7 cm of snow per mm of water
    const showers = Math.max(0, val('showers', SUM_SHIFT));
    const code = this.code(t);
    const cape = Math.max(0, val('cape'));

    let precipType: PrecipType;
    if (code === 96 || code === 99) precipType = 'hail';
    else if (liquid + solid > 0.01) {
      const f = solid / (liquid + solid);
      precipType = f > 0.8 ? 'snow' : f > 0.2 ? 'sleet' : 'rain';
    } else precipType = precipTypeFor(tempC, false);

    let visibility = val('visibility') || 24000;
    if (code === 45 || code === 48) visibility = Math.min(visibility, 600);

    return {
      cloudLow: clamp01(val('cloud_cover_low') / 100),
      cloudMid: clamp01(val('cloud_cover_mid') / 100),
      cloudHigh: clamp01(val('cloud_cover_high') / 100),
      cloudBase: cloudBaseFor(tempC, dewPointC),
      precipRate: precip,
      precipType,
      showery: precip > 0.01 ? clamp01(showers / precip) : code >= 80 ? 1 : 0,
      windSpeed: Math.max(0, val('wind_speed_10m')),
      windDir: this.direction(t),
      gust: Math.max(0, val('wind_gusts_10m')),
      tempC,
      dewPointC,
      humidity,
      visibility,
      cape,
      lightningRate: code >= 95 ? (code === 95 ? 2 : code === 96 ? 3 : 5) * Math.min(1.5, 0.5 + cape / 2000) : 0,
    };
  }

  /** Linear interpolation of an hourly value; `shift` moves the sample times earlier. */
  private sample(name: Var, t: number, shift = 0): number {
    const s = this.series!;
    const arr = s.v[name];
    const f = (t - (s.time[0] - shift)) / 3600;
    const i = Math.max(0, Math.min(s.time.length - 2, Math.floor(f)));
    const k = Math.min(1, Math.max(0, f - i));
    const a = arr[i] ?? arr[i + 1] ?? 0;
    const b = arr[i + 1] ?? a;
    return a + (b - a) * k;
  }

  /** Wind direction, interpolated the short way round (via the wind vector). */
  private direction(t: number): number {
    const s = this.series!;
    const f = (t - s.time[0]) / 3600;
    const i = Math.max(0, Math.min(s.time.length - 2, Math.floor(f)));
    const k = Math.min(1, Math.max(0, f - i));
    const dirs = s.v.wind_direction_10m;
    const sp = s.v.wind_speed_10m;
    const vec = (j: number) => {
      const a = ((dirs[j] ?? 0) * Math.PI) / 180;
      const m = Math.max(sp[j] ?? 1, 0.1);
      return [Math.sin(a) * m, Math.cos(a) * m];
    };
    const [ax, ay] = vec(i);
    const [bx, by] = vec(i + 1);
    const deg = (Math.atan2(ax + (bx - ax) * k, ay + (by - ay) * k) * 180) / Math.PI;
    return (deg + 360) % 360;
  }

  /** WMO weather code for the hour that contains `t` (codes describe the hour up to their timestamp). */
  private code(t: number): number {
    const s = this.series!;
    const i = Math.max(0, Math.min(s.time.length - 1, Math.ceil((t - s.time[0]) / 3600)));
    return s.v.weather_code[i] ?? 0;
  }
}

/** Plausible, slowly changing weather for when there is no live data. */
export function simulate(ms: number): WeatherState {
  const h = ms / 3_600_000;
  const cover = clamp01(0.35 + 0.35 * Math.sin(h / 7.3) + 0.2 * Math.sin(h / 2.1 + 1.3));
  const precipRate = cover > 0.82 ? (cover - 0.82) * 12 : 0;
  const hourOfDay = ((h % 24) + 24) % 24;
  const tempC = 24 + 7 * Math.sin(((hourOfDay - 9) / 24) * Math.PI * 2);
  const humidity = clamp01(0.55 + 0.3 * cover - 0.1 * Math.sin(((hourOfDay - 9) / 24) * Math.PI * 2));
  const dewPointC = dewPoint(tempC, humidity);
  const windSpeed = 2 + 3 * Math.abs(Math.sin(h / 3.7));
  return {
    cloudLow: cover,
    cloudMid: cover * 0.6,
    cloudHigh: clamp01(0.2 + 0.3 * Math.sin(h / 11)),
    cloudBase: cloudBaseFor(tempC, dewPointC),
    precipRate,
    precipType: precipTypeFor(tempC, false),
    showery: 0.5,
    windSpeed,
    windDir: (200 + 40 * Math.sin(h / 9)) % 360,
    gust: windSpeed * 1.7,
    tempC,
    dewPointC,
    humidity,
    visibility: precipRate > 0 ? 8000 : 24000,
    cape: 300,
    lightningRate: 0,
  };
}
