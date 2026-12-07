/**
 * Air quality from Open-Meteo (CAMS): hourly aerosol optical depth, PM2.5, PM10 and dust,
 * from yesterday to tomorrow, so the haze in the sky follows the real air: North Indian
 * winter smog, pre-monsoon dust, clean air after rain. Cached in this browser like the
 * forecast. Without data, the sky falls back to the weather's visibility.
 */

const REFRESH_MS = 60 * 60_000;
const RETRY_MS = 5 * 60_000;
const CACHE_MAX_AGE_MS = 12 * 3_600_000;
const VARS = ['aerosol_optical_depth', 'pm2_5', 'pm10', 'dust'] as const;
type Var = (typeof VARS)[number];

export interface AirNow {
  /** Aerosol optical depth at 550 nm. */
  aod: number;
  /** µg/m³ */
  pm25: number;
  pm10: number;
  dust: number;
}

interface Series {
  time: number[];
  v: Record<Var, (number | null)[]>;
}

export class AirQuality {
  private series: Series | null = null;

  constructor(
    private lat: number,
    private lon: number,
  ) {
    try {
      const raw = localStorage.getItem(this.cacheKey);
      if (raw) {
        const c = JSON.parse(raw) as { at: number; series: Series };
        if (Date.now() - c.at < CACHE_MAX_AGE_MS && c.series?.time?.length > 1) this.series = c.series;
      }
    } catch {
      /* storage blocked or corrupt */
    }
  }

  private get cacheKey() {
    return `threeworld.air.${this.lat.toFixed(2)},${this.lon.toFixed(2)}`;
  }

  start() {
    const run = async () => {
      const ok = await this.refresh();
      setTimeout(run, ok ? REFRESH_MS : RETRY_MS);
    };
    void run();
  }

  private async refresh(): Promise<boolean> {
    try {
      const url =
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${this.lat.toFixed(3)}&longitude=${this.lon.toFixed(3)}` +
        `&hourly=${VARS.join(',')}&timeformat=unixtime&past_days=1&forecast_days=2`;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 10_000);
      const res = await fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(t));
      if (!res.ok) throw new Error(`air ${res.status}`);
      const j = (await res.json()) as { hourly?: Record<string, (number | null)[]> };
      const h = j.hourly;
      if (!h || !Array.isArray(h.time) || h.time.length < 2) throw new Error('air: no data');
      const v = {} as Series['v'];
      for (const name of VARS) v[name] = h[name] ?? [];
      this.series = { time: h.time as number[], v };
      try {
        localStorage.setItem(this.cacheKey, JSON.stringify({ at: Date.now(), series: this.series }));
      } catch {
        /* storage full or blocked */
      }
      return true;
    } catch {
      return false;
    }
  }

  /** The air at a moment, interpolated between the hours; null where there is no data. */
  at(ms: number): AirNow | null {
    const s = this.series;
    if (!s) return null;
    const t = ms / 1000;
    const n = s.time.length;
    if (t < s.time[0] || t > s.time[n - 1]) return null;
    let i = 0;
    while (i < n - 2 && s.time[i + 1] <= t) i++;
    const f = Math.min(1, Math.max(0, (t - s.time[i]) / (s.time[i + 1] - s.time[i])));
    const get = (k: Var) => {
      const a = s.v[k][i];
      const b = s.v[k][i + 1];
      if (a == null && b == null) return null;
      if (a == null) return b!;
      if (b == null) return a;
      return a + (b - a) * f;
    };
    const aod = get('aerosol_optical_depth');
    if (aod == null) return null;
    return { aod, pm25: get('pm2_5') ?? 0, pm10: get('pm10') ?? 0, dust: get('dust') ?? 0 };
  }
}
