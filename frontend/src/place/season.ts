/**
 * Seasons, from the place and the date. The climate is guessed from where the place
 * is (it can be set by hand), the season from the local month and the hemisphere.
 * A season decides what is in the air: dust in a dry hot season, pollen in spring,
 * falling leaves when the trees drop them, and so on. "Surroundings" decides how much
 * litter there is to blow about.
 */
export type Climate = 'monsoon' | 'temperate' | 'arid' | 'tropical' | 'polar';
export type Setting = 'wild' | 'rural' | 'town' | 'city';
export type SeasonId =
  | 'winter'
  | 'spring'
  | 'summer'
  | 'autumn'
  | 'pre-monsoon'
  | 'monsoon'
  | 'post-monsoon'
  | 'dry'
  | 'wet'
  | 'hot'
  | 'cool';

export interface Season {
  id: SeasonId;
  label: string;
  /** How much dust the ground gives up when dry and windy, 0..1. */
  dust: number;
  /** Pollen and seed fluff in the air, 0..1. */
  pollen: number;
  /** How many leaves are falling and lying about, 0..1. */
  leaves: number;
  /** Leaf colours as hues: green → yellow → orange/red → brown. 0 green .. 1 brown. */
  leafAge: number;
  /** Small insects about on warm evenings, 0..1. */
  insects: number;
}

const S = (id: SeasonId, label: string, dust: number, pollen: number, leaves: number, leafAge: number, insects: number): Season => ({
  id,
  label,
  dust,
  pollen,
  leaves,
  leafAge,
  insects,
});

export const SEASONS: Record<SeasonId, Season> = {
  // South Asian monsoon climate: cool dry winter, very hot dusty pre-monsoon (when many trees
  // drop their leaves), the wet monsoon, and a mild post-monsoon
  winter: S('winter', 'Winter', 0.35, 0.2, 0.25, 0.8, 0.1),
  'pre-monsoon': S('pre-monsoon', 'Summer (pre-monsoon)', 1.0, 0.35, 0.8, 0.9, 0.4),
  monsoon: S('monsoon', 'Monsoon', 0.05, 0.1, 0.05, 0.1, 0.8),
  'post-monsoon': S('post-monsoon', 'Post-monsoon', 0.3, 0.4, 0.2, 0.5, 0.5),
  // temperate four seasons
  spring: S('spring', 'Spring', 0.25, 1.0, 0.05, 0.0, 0.3),
  summer: S('summer', 'Summer', 0.5, 0.4, 0.05, 0.1, 1.0),
  autumn: S('autumn', 'Autumn', 0.3, 0.1, 1.0, 0.6, 0.2),
  // tropical wet/dry, desert hot/cool
  dry: S('dry', 'Dry season', 0.7, 0.3, 0.5, 0.8, 0.4),
  wet: S('wet', 'Wet season', 0.05, 0.3, 0.1, 0.0, 0.9),
  hot: S('hot', 'Hot season', 1.0, 0.05, 0.05, 1.0, 0.2),
  cool: S('cool', 'Cool season', 0.6, 0.05, 0.05, 1.0, 0.1),
};

export const CLIMATE_LABEL: Record<Climate, string> = {
  monsoon: 'Monsoon',
  temperate: 'Temperate',
  arid: 'Desert',
  tropical: 'Tropical',
  polar: 'Polar',
};

export const SETTING_LABEL: Record<Setting, string> = {
  wild: 'Wild',
  rural: 'Rural',
  town: 'Town',
  city: 'City',
};

/** The seasons a climate cycles through. */
export const CLIMATE_SEASONS: Record<Climate, SeasonId[]> = {
  monsoon: ['winter', 'pre-monsoon', 'monsoon', 'post-monsoon'],
  temperate: ['spring', 'summer', 'autumn', 'winter'],
  arid: ['hot', 'cool'],
  tropical: ['dry', 'wet'],
  polar: ['summer', 'winter'],
};

const inBox = (lat: number, lon: number, la0: number, la1: number, lo0: number, lo1: number) =>
  lat >= la0 && lat <= la1 && lon >= lo0 && lon <= lo1;

/** A best guess at the climate from position alone (the big deserts and monsoon regions). */
export function guessClimate(lat: number, lon: number): Climate {
  const a = Math.abs(lat);
  if (a > 66) return 'polar';
  // the great deserts
  if (
    inBox(lat, lon, 15, 32, -17, 35) || // Sahara
    inBox(lat, lon, 15, 32, 35, 60) || // Arabia
    inBox(lat, lon, 25, 37, -117, -105) || // US southwest / northern Mexico
    inBox(lat, lon, -32, -19, 117, 145) || // inland Australia
    inBox(lat, lon, 36, 47, 75, 115) || // Gobi, Taklamakan
    inBox(lat, lon, -30, -18, -71, -68) || // Atacama
    inBox(lat, lon, -28, -18, 15, 25) || // Kalahari, Namib
    inBox(lat, lon, 25, 32, 60, 71) // Thar-Baluchistan west
  )
    return 'arid';
  // the South and Southeast Asian monsoon
  if (inBox(lat, lon, 5, 32, 68, 98) || inBox(lat, lon, 8, 25, 98, 125)) return 'monsoon';
  if (a < 15) return 'tropical';
  return 'temperate';
}

/** The season on a date (local month), for a climate and hemisphere. */
export function seasonFor(month: number, lat: number, climate: Climate): SeasonId {
  // month 1..12; in the southern hemisphere temperate and polar seasons are six months apart
  const south = lat < 0;
  const m = south && (climate === 'temperate' || climate === 'polar' || climate === 'arid') ? ((month + 5) % 12) + 1 : month;
  switch (climate) {
    case 'monsoon':
      return m <= 2 || m === 12 ? 'winter' : m <= 5 ? 'pre-monsoon' : m <= 9 ? 'monsoon' : 'post-monsoon';
    case 'temperate':
      return m <= 2 || m === 12 ? 'winter' : m <= 5 ? 'spring' : m <= 8 ? 'summer' : 'autumn';
    case 'arid':
      return m >= 4 && m <= 9 ? 'hot' : 'cool';
    case 'polar':
      return m >= 5 && m <= 8 ? 'summer' : 'winter';
    case 'tropical':
      // north of the equator the rains come mid-year; south, at the turn of the year
      return south ? (m >= 11 || m <= 4 ? 'wet' : 'dry') : m >= 5 && m <= 10 ? 'wet' : 'dry';
  }
}

export interface PlaceSettings {
  climate: Climate | 'auto';
  season: SeasonId | 'auto';
  setting: Setting;
}

const KEY = 'threeworld.placeSettings';

export function loadSettings(defaults: Partial<PlaceSettings> = {}): PlaceSettings {
  const base: PlaceSettings = { climate: 'auto', season: 'auto', setting: 'town', ...defaults };
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...base, ...(JSON.parse(raw) as Partial<PlaceSettings>) };
  } catch {
    /* storage blocked */
  }
  return base;
}

export function saveSettings(s: PlaceSettings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage blocked */
  }
}

/** Resolves the climate and season in effect for a place and a moment. */
export class SeasonModel {
  settings: PlaceSettings;
  constructor(
    private lat: number,
    private lon: number,
    defaults?: Partial<PlaceSettings>,
  ) {
    this.settings = loadSettings(defaults);
  }

  get autoClimate(): Climate {
    return guessClimate(this.lat, this.lon);
  }

  get climate(): Climate {
    return this.settings.climate === 'auto' ? this.autoClimate : this.settings.climate;
  }

  autoSeason(month: number): SeasonId {
    return seasonFor(month, this.lat, this.climate);
  }

  season(month: number): Season {
    const id = this.settings.season === 'auto' ? this.autoSeason(month) : this.settings.season;
    return SEASONS[id];
  }

  set(patch: Partial<PlaceSettings>) {
    this.settings = { ...this.settings, ...patch };
    // a season that doesn't belong to the new climate goes back to automatic
    if (patch.climate && this.settings.season !== 'auto' && !CLIMATE_SEASONS[this.climate].includes(this.settings.season)) {
      this.settings.season = 'auto';
    }
    saveSettings(this.settings);
  }
}
