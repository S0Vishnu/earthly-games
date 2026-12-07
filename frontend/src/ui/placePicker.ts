/**
 * A map to choose where the world is: zoom anywhere, search by name or use this
 * device's location, see the spot's local time and current weather, then switch to it.
 */
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { h, icon } from './dom';
import { localClock } from '../world/sun';
import { compass } from '../weather/state';
import { deviceCoords, lookupName, lookupWeather, searchPlaces, type Place, type PlaceWeather } from '../place/place';

/** WMO weather codes in words. */
function codeWords(code: number): string {
  if (code === 0) return 'Clear';
  if (code <= 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code >= 85 && code <= 86) return 'Snow showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Weather';
}

const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

export class PlacePicker {
  private overlay: HTMLElement | null = null;
  private map: L.Map | null = null;
  private pick: L.CircleMarker | null = null;
  private chosen: { lat: number; lon: number; name: string | null; weather: PlaceWeather | null } | null = null;
  private info = h('div', { class: 'pp-info' });
  private results = h('div', { class: 'pp-results', role: 'listbox', 'aria-label': 'Search results' });
  private searchSeq = 0;
  private pickSeq = 0;
  private onKey = (e: KeyboardEvent) => e.key === 'Escape' && this.close();

  constructor(
    private host: HTMLElement,
    private current: Place,
    private onUse: (p: Place) => void,
  ) {}

  open() {
    if (this.overlay) return;
    const search = h('input', {
      class: 'pp-search',
      type: 'search',
      placeholder: 'Search a city or place',
      'aria-label': 'Search for a place',
    });
    let timer = 0;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void this.search(search.value), 300);
    });
    const mine = h(
      'button',
      { class: 'pp-btn', type: 'button', onclick: () => void this.useDevice(mine) },
      'Use my location',
    );
    const mapEl = h('div', { class: 'pp-map' });
    const panel = h(
      'section',
      { class: 'pp glass', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Choose a place' },
      h(
        'div',
        { class: 'pp-side' },
        h(
          'div',
          { class: 'pp-head' },
          h('span', { class: 'pp-title' }, 'Choose a place'),
          h('button', { class: 'pp-close', type: 'button', 'aria-label': 'Close', onclick: () => this.close() }, '×'),
        ),
        search,
        this.results,
        mine,
        h('p', { class: 'pp-hint' }, 'Or click anywhere on the map.'),
        this.info,
      ),
      mapEl,
    );
    this.overlay = h(
      'div',
      { class: 'pp-overlay', onclick: (e: Event) => e.target === this.overlay && this.close() },
      panel,
    );
    this.host.append(this.overlay);
    window.addEventListener('keydown', this.onKey);

    const map = L.map(mapEl, { worldCopyJump: true, zoomControl: true }).setView([this.current.lat, this.current.lon], 5);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    }).addTo(map);
    L.circleMarker([this.current.lat, this.current.lon], {
      radius: 7,
      color: '#3fe0d0',
      weight: 2,
      fillColor: '#3fe0d0',
      fillOpacity: 0.35,
    })
      .addTo(map)
      .bindTooltip(`Now: ${this.current.label}`);
    map.on('click', (e: L.LeafletMouseEvent) => void this.select(e.latlng.lat, wrapLon(e.latlng.lng)));
    this.map = map;
    // the panel just got its size: let Leaflet measure it
    requestAnimationFrame(() => map.invalidateSize());
    this.renderInfo();
    search.focus();
  }

  close() {
    window.removeEventListener('keydown', this.onKey);
    this.map?.remove();
    this.map = null;
    this.pick = null;
    this.chosen = null;
    this.overlay?.remove();
    this.overlay = null;
  }

  private async search(q: string) {
    const seq = ++this.searchSeq;
    if (q.trim().length < 2) {
      this.results.replaceChildren();
      return;
    }
    const hits = await searchPlaces(q);
    if (seq !== this.searchSeq) return;
    this.results.replaceChildren(
      ...(hits.length
        ? hits.map((r) =>
            h(
              'button',
              {
                class: 'pp-hit',
                type: 'button',
                role: 'option',
                onclick: () => {
                  this.map?.setView([r.lat, r.lon], 10);
                  void this.select(r.lat, r.lon, r.detail ? `${r.name}, ${r.detail.split(',')[0]}` : r.name);
                  this.results.replaceChildren();
                },
              },
              h('span', { class: 'pp-hit-name' }, r.name),
              h('span', { class: 'pp-hit-detail' }, r.detail),
            ),
          )
        : [h('div', { class: 'pp-empty' }, 'No places found. Try another spelling.')]),
    );
  }

  private async useDevice(btn: HTMLButtonElement) {
    btn.disabled = true;
    btn.textContent = 'Finding you…';
    const c = await deviceCoords();
    btn.disabled = false;
    btn.textContent = 'Use my location';
    if (!c) {
      this.info.replaceChildren(h('p', { class: 'pp-error' }, "Couldn't get your location. Check the browser's location permission, or pick on the map."));
      return;
    }
    this.map?.setView([c.lat, c.lon], 10);
    await this.select(c.lat, c.lon);
  }

  private async select(lat: number, lon: number, name?: string) {
    const seq = ++this.pickSeq;
    if (!this.pick) {
      this.pick = L.circleMarker([lat, lon], { radius: 8, color: '#ffffff', weight: 2, fillColor: '#ffffff', fillOpacity: 0.5 });
      if (this.map) this.pick.addTo(this.map);
    } else this.pick.setLatLng([lat, lon]);
    this.chosen = { lat, lon, name: name ?? null, weather: null };
    this.renderInfo(true);
    const [weather, found] = await Promise.all([lookupWeather(lat, lon), name ? Promise.resolve(name) : lookupName(lat, lon)]);
    if (seq !== this.pickSeq || !this.chosen) return;
    this.chosen = { lat, lon, name: found, weather };
    this.renderInfo();
  }

  private renderInfo(loading = false) {
    const c = this.chosen;
    if (!c) {
      this.info.replaceChildren(
        h('div', { class: 'pp-label' }, 'Current place'),
        h('div', { class: 'pp-name' }, this.current.label),
        h('div', { class: 'pp-detail' }, `${this.current.lat.toFixed(3)}°, ${this.current.lon.toFixed(3)}° · ${this.current.timezone}`),
      );
      return;
    }
    const coords = `${Math.abs(c.lat).toFixed(3)}° ${c.lat >= 0 ? 'N' : 'S'}, ${Math.abs(c.lon).toFixed(3)}° ${c.lon >= 0 ? 'E' : 'W'}`;
    if (loading) {
      this.info.replaceChildren(h('div', { class: 'pp-label' }, 'Selected'), h('div', { class: 'pp-name' }, c.name ?? coords), h('div', { class: 'pp-detail' }, 'Looking up local time and weather…'));
      return;
    }
    const w = c.weather;
    if (!w) {
      this.info.replaceChildren(
        h('div', { class: 'pp-label' }, 'Selected'),
        h('div', { class: 'pp-name' }, c.name ?? coords),
        h('p', { class: 'pp-error' }, "Couldn't load this place's weather. Check your connection and try again."),
      );
      return;
    }
    const clock = localClock(new Date(), w.timezone);
    const use = h(
      'button',
      {
        class: 'pp-use',
        type: 'button',
        onclick: () => {
          this.onUse({ label: c.name ?? coords, lat: c.lat, lon: c.lon, timezone: w.timezone, source: 'map' });
        },
      },
      'Use this place',
    );
    this.info.replaceChildren(
      h('div', { class: 'pp-label' }, 'Selected'),
      h('div', { class: 'pp-name' }, c.name ?? coords),
      h('div', { class: 'pp-detail' }, `${coords} · ${Math.round(w.elevation)} m`),
      h('div', { class: 'pp-row' }, icon(w.isDay ? 'sun' : 'moon'), `${clock.time} local time · ${w.timezone}`),
      h('div', { class: 'pp-row' }, icon(w.precip > 0 ? 'rain' : w.cloud > 50 ? 'cloud' : 'sun'), `${codeWords(w.code)} · ${Math.round(w.tempC)}°C · ${Math.round(w.cloud)}% cloud`),
      h('div', { class: 'pp-row' }, icon('wind'), `Wind ${Math.round(w.windSpeed)} m/s from ${compass(w.windDir)}${w.precip > 0 ? ` · ${w.precip} mm/h` : ''}`),
      use,
    );
  }
}
