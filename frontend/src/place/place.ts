/**
 * Where in the world the scene is. The chosen place lives in this browser's storage
 * (not in the config): first the place picked on the map, else this device's location
 * (asked for once), else config/location.json.
 */
import type { LocationConfig } from '../world/types';

export interface Place extends LocationConfig {
  /** How it was chosen. */
  source: 'config' | 'device' | 'map';
}

const KEY = 'threeworld.place';
const ASKED_KEY = 'threeworld.placeAsked';

export function loadPlace(config: LocationConfig): Place {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Place;
      if (Number.isFinite(p.lat) && Number.isFinite(p.lon) && p.timezone && isValidZone(p.timezone)) return p;
    }
  } catch {
    /* storage blocked or corrupt */
  }
  return { ...config, source: 'config' };
}

export function savePlace(p: Place) {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage blocked: the choice lasts this session only */
  }
}

export function clearPlace() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

function isValidZone(tz: string) {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Ask for the device location once (first visit, nothing chosen yet). */
export function shouldAskForDevicePlace(current: Place): boolean {
  if (current.source !== 'config' || !('geolocation' in navigator)) return false;
  try {
    if (localStorage.getItem(ASKED_KEY)) return false;
    localStorage.setItem(ASKED_KEY, '1');
  } catch {
    return false;
  }
  return true;
}

export function deviceCoords(timeoutMs = 15000): Promise<{ lat: number; lon: number } | null> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: false, timeout: timeoutMs, maximumAge: 3_600_000 },
    );
  });
}

// ---------------------------------------------------------------------------------------
// Lookups (Open-Meteo for weather, time zone and name search; OpenStreetMap for names)

async function getJson<T>(url: string, ms = 10000): Promise<T | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export interface PlaceWeather {
  timezone: string;
  tempC: number;
  cloud: number;
  precip: number;
  windSpeed: number;
  windDir: number;
  code: number;
  isDay: boolean;
  elevation: number;
}

/** Time zone and current conditions at a point. */
export async function lookupWeather(lat: number, lon: number): Promise<PlaceWeather | null> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    '&current=temperature_2m,cloud_cover,precipitation,wind_speed_10m,wind_direction_10m,weather_code,is_day' +
    '&wind_speed_unit=ms&timezone=auto';
  const j = await getJson<{ timezone?: string; elevation?: number; current?: Record<string, number> }>(url);
  if (!j?.timezone || !j.current) return null;
  const c = j.current;
  return {
    timezone: j.timezone,
    tempC: c.temperature_2m,
    cloud: c.cloud_cover,
    precip: c.precipitation,
    windSpeed: c.wind_speed_10m,
    windDir: c.wind_direction_10m,
    code: c.weather_code,
    isDay: c.is_day === 1,
    elevation: j.elevation ?? 0,
  };
}

/** A readable name for a point ("Nagpur, Maharashtra"), or null. */
export async function lookupName(lat: number, lon: number): Promise<string | null> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&zoom=10&accept-language=en`;
  const j = await getJson<{ address?: Record<string, string>; name?: string }>(url);
  const a = j?.address;
  if (!a) return null;
  const town = a.city || a.town || a.village || a.municipality || a.county || a.state_district || j?.name;
  const region = a.state || a.region || a.country;
  if (town && region && town !== region) return `${town}, ${region}`;
  return town || region || a.country || null;
}

export interface SearchHit {
  name: string;
  detail: string;
  lat: number;
  lon: number;
  timezone?: string;
}

/** Places matching a name. */
export async function searchPlaces(q: string): Promise<SearchHit[]> {
  if (q.trim().length < 2) return [];
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q.trim())}&count=8&language=en&format=json`;
  const j = await getJson<{ results?: { name: string; admin1?: string; country?: string; latitude: number; longitude: number; timezone?: string }[] }>(url);
  return (j?.results ?? []).map((r) => ({
    name: r.name,
    detail: [r.admin1, r.country].filter(Boolean).join(', '),
    lat: r.latitude,
    lon: r.longitude,
    timezone: r.timezone,
  }));
}

/** Everything needed to switch to a point: its time zone and a name. */
export async function placeAt(lat: number, lon: number, source: Place['source'], name?: string): Promise<Place | null> {
  const [w, n] = await Promise.all([lookupWeather(lat, lon), name ? Promise.resolve(name) : lookupName(lat, lon)]);
  if (!w) return null;
  return {
    label: n ?? `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
    lat,
    lon,
    timezone: w.timezone,
    source,
  };
}
