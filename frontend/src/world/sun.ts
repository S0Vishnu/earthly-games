/**
 * Sun, moon, and sky phase for the configured location at the current time.
 */
import { getMoonIllumination, getMoonPosition, getPosition, getTimes } from 'suncalc';

export type DayPhase = 'night' | 'dawn' | 'day' | 'dusk';

export interface SkyState {
  sunAlt: number; // degrees
  sunAz: number; // degrees from north, clockwise
  moonAlt: number;
  moonAz: number;
  moonFraction: number; // 0 new .. 1 full
  moonPhase: number; // 0 new, .25 first quarter, .5 full, .75 last quarter
  moonWaxing: boolean;
  sunDir: [number, number, number];
  moonDir: [number, number, number];
  /** 0 at deep night, 1 in full daylight. */
  daylight: number;
  phase: DayPhase;
}

/** World-space unit vector for an altitude/azimuth pair. +X east, -Z north, +Y up. */
export function dirFromAltAz(altDeg: number, azDeg: number): [number, number, number] {
  const h = (altDeg * Math.PI) / 180;
  const a = (azDeg * Math.PI) / 180;
  return [Math.cos(h) * Math.sin(a), Math.sin(h), -Math.cos(h) * Math.cos(a)];
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function skyAt(date: Date, lat: number, lon: number): SkyState {
  const s = getPosition(date, lat, lon);
  const m = getMoonPosition(date, lat, lon);
  const ill = getMoonIllumination(date);
  const daylight = clamp01((s.altitude + 6) / 14); // civil twilight (-6°) .. 8°
  const morning = s.azimuth < 180;
  let phase: DayPhase;
  if (s.altitude > 6) phase = 'day';
  else if (s.altitude > -8) phase = morning ? 'dawn' : 'dusk';
  else phase = 'night';
  return {
    sunAlt: s.altitude,
    sunAz: s.azimuth,
    moonAlt: m.altitude,
    moonAz: m.azimuth,
    moonFraction: ill.fraction,
    moonPhase: ill.phase,
    moonWaxing: ill.waxing,
    sunDir: dirFromAltAz(s.altitude, s.azimuth),
    moonDir: dirFromAltAz(m.altitude, m.azimuth),
    daylight,
    phase,
  };
}

export interface SunTimes {
  sunrise: Date;
  sunset: Date;
  dawn: Date;
  dusk: Date;
}

export function sunTimes(date: Date, lat: number, lon: number): SunTimes {
  const t = getTimes(date, lat, lon);
  // (null only near the poles; India always has a sunrise and sunset)
  return { sunrise: t.sunrise ?? date, sunset: t.sunset ?? date, dawn: t.dawn ?? date, dusk: t.dusk ?? date };
}

export function moonPhaseName(phase: number): string {
  const names = [
    'new moon',
    'waxing crescent',
    'first quarter',
    'waxing gibbous',
    'full moon',
    'waning gibbous',
    'last quarter',
    'waning crescent',
  ];
  return names[Math.round(phase * 8) % 8];
}

/** Local wall-clock parts in a time zone. */
export interface LocalClock {
  hh: number;
  mm: number;
  hour: number; // fractional
  time: string; // "18:42"
  weekday: string; // "Tuesday"
  date: string; // "17 November"
  dateKey: string; // "2026-11-17"
}

export function localClock(date: Date, timeZone: string): LocalClock {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const hh = Number(get('hour'));
  const mm = Number(get('minute'));
  const ss = Number(get('second'));
  const monthNum = new Intl.DateTimeFormat('en-GB', { timeZone, month: '2-digit' }).format(date);
  const dayNum = new Intl.DateTimeFormat('en-GB', { timeZone, day: '2-digit' }).format(date);
  return {
    hh,
    mm,
    hour: hh + mm / 60 + ss / 3600,
    time: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`,
    weekday: get('weekday'),
    date: `${get('day')} ${get('month')}`,
    dateKey: `${get('year')}-${monthNum}-${dayNum}`,
  };
}

/** Format a Date as HH:MM in a time zone. */
export function hhmm(date: Date, timeZone: string): string {
  return localClock(date, timeZone).time;
}
