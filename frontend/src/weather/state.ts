/**
 * The weather as a set of continuous quantities rather than one label, so any mix
 * can happen: rain in sunshine, wind with no rain, drizzle in fog.
 */
export type PrecipType = 'rain' | 'sleet' | 'snow' | 'hail';

export interface WeatherState {
  /** Cover of the low (< 2 km), mid (2–6 km) and high (> 6 km) cloud layers, 0..1. */
  cloudLow: number;
  cloudMid: number;
  cloudHigh: number;
  /** Height of the cloud base above the ground, metres. */
  cloudBase: number;
  /** Precipitation rate, mm/h of liquid water. */
  precipRate: number;
  precipType: PrecipType;
  /** Share of the precipitation that falls from showers (cells) rather than steady rain, 0..1. */
  showery: number;
  /** Mean wind at 10 m, m/s. */
  windSpeed: number;
  /** Direction the wind blows from, degrees clockwise from north. */
  windDir: number;
  /** Peak gust at 10 m, m/s. */
  gust: number;
  tempC: number;
  dewPointC: number;
  /** Relative humidity, 0..1. */
  humidity: number;
  /** Horizontal visibility, metres. */
  visibility: number;
  /** Convective energy, J/kg: the fuel for showers and thunderstorms. */
  cape: number;
  /** Lightning flashes per minute nearby. */
  lightningRate: number;
}

/** What the weather leaves on the ground. Builds up and dries out over time. */
export interface GroundState {
  wetness: number;
  puddles: number;
  snowCover: number;
}

type NumericKey = Exclude<keyof WeatherState, 'precipType'>;

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const clamp01 = (x: number) => clamp(x, 0, 1);
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Sky cover seen from the ground: low cloud hides most, thin high cloud least. */
export function cloudTotal(s: Pick<WeatherState, 'cloudLow' | 'cloudMid' | 'cloudHigh'>): number {
  return 1 - (1 - s.cloudLow) * (1 - 0.6 * s.cloudMid) * (1 - 0.3 * s.cloudHigh);
}

/** Layer covers that add up to a given total sky cover (low-heavy, like most real skies). */
export function layersForTotal(total: number): Pick<WeatherState, 'cloudLow' | 'cloudMid' | 'cloudHigh'> {
  const at = (k: number) => ({ cloudLow: clamp01(k), cloudMid: clamp01(k * 0.6), cloudHigh: clamp01(k * 0.45) });
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (cloudTotal(at(mid)) < total) lo = mid;
    else hi = mid;
  }
  return at((lo + hi) / 2);
}

/** Dew point from temperature and relative humidity (Magnus formula). */
export function dewPoint(tempC: number, humidity: number): number {
  const a = 17.62;
  const b = 243.12;
  const g = Math.log(Math.max(humidity, 0.01)) + (a * tempC) / (b + tempC);
  return (b * g) / (a - g);
}

/** Relative humidity from temperature and dew point. */
export function humidityFrom(tempC: number, dewPointC: number): number {
  const a = 17.62;
  const b = 243.12;
  return clamp01(Math.exp((a * dewPointC) / (b + dewPointC) - (a * tempC) / (b + tempC)));
}

/** Cumulus cloud base: air cools ~8 °C per km while the dew point drops ~2, so ≈ 125 m per °C of spread. */
export function cloudBaseFor(tempC: number, dewPointC: number): number {
  return clamp(125 * (tempC - dewPointC), 150, 4000);
}

export function precipTypeFor(tempC: number, hail: boolean): PrecipType {
  if (hail) return 'hail';
  if (tempC <= 0.5) return 'snow';
  if (tempC <= 2.5) return 'sleet';
  return 'rain';
}

/** Seconds each quantity takes to settle (~63%) when the weather changes. */
const TAU: Record<NumericKey, number> = {
  cloudLow: 90,
  cloudMid: 120,
  cloudHigh: 180,
  cloudBase: 120,
  precipRate: 20,
  showery: 30,
  windSpeed: 15,
  windDir: 30,
  gust: 15,
  tempC: 600,
  dewPointC: 600,
  humidity: 300,
  visibility: 60,
  cape: 300,
  lightningRate: 30,
};

/** Move `cur` toward `tgt` over time, each quantity at its own natural pace (or all at `tau` seconds). */
export function approach(cur: WeatherState, tgt: WeatherState, dt: number, tau?: number) {
  for (const key of Object.keys(TAU) as NumericKey[]) {
    const k = 1 - Math.exp(-dt / (tau ?? TAU[key]));
    if (key === 'windDir') {
      const d = ((((tgt.windDir - cur.windDir) % 360) + 540) % 360) - 180; // shortest way round
      cur.windDir = (cur.windDir + d * k + 360) % 360;
    } else {
      cur[key] += (tgt[key] - cur[key]) * k;
    }
  }
  cur.precipType = tgt.precipType;
}

const COMPASS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

export function compass(deg: number): string {
  return COMPASS16[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

/** "Light rain", "Sunshower", "Showers nearby", "Partly cloudy"… `local` is what falls where you are. */
export function skyWords(s: WeatherState, local = s.precipRate): string {
  const total = cloudTotal(s);
  const r = local;
  if (s.lightningRate > 0.05) return s.precipType === 'hail' ? 'Thunderstorm with hail' : 'Thunderstorm';
  if (r < 0.05 && s.precipRate >= 0.05) {
    const what = s.precipType === 'snow' ? 'Snow' : s.precipType === 'hail' ? 'Hail' : s.showery > 0.5 ? 'Showers' : 'Rain';
    return `${what} nearby`;
  }
  if (r >= 0.05) {
    if (s.precipType === 'hail') return 'Hail';
    if (s.precipType === 'sleet') return 'Sleet';
    if (s.precipType === 'snow') return r < 1 ? 'Light snow' : r < 4 ? 'Snow' : 'Heavy snow';
    if (total < 0.5) return 'Sunshower';
    return r < 0.5 ? 'Drizzle' : r < 2.5 ? 'Light rain' : r < 8 ? 'Rain' : r < 30 ? 'Heavy rain' : 'Violent rain';
  }
  if (s.visibility < 1000) return 'Fog';
  if (s.visibility < 5000) return s.humidity > 0.85 ? 'Mist' : 'Haze';
  if (total < 0.1) return 'Clear';
  if (total < 0.3) return 'Mostly clear';
  if (total < 0.6) return 'Partly cloudy';
  if (total < 0.87) return 'Mostly cloudy';
  return 'Overcast';
}

export function windWords(speed: number, gust: number, fromDeg: number): string {
  if (speed < 0.5) return 'Calm';
  const g = gust > speed + 3 ? `, gusts ${Math.round(gust)}` : '';
  return `Wind ${Math.round(speed)} m/s from ${compass(fromDeg)}${g}`;
}
