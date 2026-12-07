import { h, icon } from './dom';
import { moonPhaseName, skyAt, sunTimes, localClock } from '../world/sun';
import type { LocationConfig } from '../world/types';
import type { WeatherSystem } from '../weather/system';
import { cloudTotal, skyWords, windWords } from '../weather/state';

/** Top-right card: time scrubber, clock, sky phase, weather and wind. */
export class EnvHud {
  readonly el: HTMLElement;
  private time = h('div', { class: 'clock-time' });
  private date = h('div', { class: 'clock-date' });
  private sky = h('div', { class: 'clock-sky' });
  private weather = h('div', { class: 'clock-sky clock-weather' });
  private wind = h('div', { class: 'clock-sky clock-wind' });
  private preview = false;
  private getSkyDate: () => Date = () => new Date();
  private wx: WeatherSystem | null = null;
  private lastWeatherIcon = '';
  private lastWindIcon = false;
  /** The place, as a button that opens the map. */
  readonly placeBtn: HTMLButtonElement;
  onPlaceClick: () => void = () => {};

  constructor(private loc: LocationConfig) {
    this.placeBtn = h(
      'button',
      { class: 'clock-place', type: 'button', title: 'Choose a place on the map', onclick: () => this.onPlaceClick() },
      icon('pin'),
      h('span', { class: 'clock-place-name' }, loc.label),
      h('span', { class: 'clock-place-change' }, 'Change'),
    );
    this.el = h(
      'section',
      { class: 'clock glass', 'aria-label': 'Time and weather' },
      h('div', { class: 'clock-brand' }, 'Three World'),
      this.placeBtn,
      this.time,
      this.date,
      this.sky,
      this.weather,
      this.wind,
    );
    this.tick();
    setInterval(() => this.tick(), 1000);
  }

  /** Time slider at the top of the card. */
  mountTimeSlider(sliderEl: HTMLElement) {
    this.el.insertBefore(sliderEl, this.el.firstChild);
  }

  /** Weather controls at the bottom of the card. */
  mountWeatherPanel(panelEl: HTMLElement) {
    this.el.append(panelEl);
  }

  setSkyDate(fn: () => Date) {
    this.getSkyDate = fn;
  }

  setWeather(wx: WeatherSystem) {
    this.wx = wx;
    this.tick();
  }

  setPreviewing(on: boolean) {
    this.preview = on;
    this.el.classList.toggle('clock-preview', on);
    this.tick();
  }

  private tick() {
    const { timezone, lat, lon, label } = this.loc;
    const at = this.getSkyDate();
    const c = localClock(at, timezone);
    const sec = String(at.getSeconds()).padStart(2, '0');
    this.time.replaceChildren(c.time, h('span', { class: 'sec' }, sec));
    const dateParts = this.preview
      ? `${c.weekday} · ${c.date} · preview`
      : `${c.weekday} · ${c.date} · ${label}`;
    this.date.textContent = dateParts;

    if (at.getSeconds() % 15 === 0 || !this.sky.childNodes.length || this.preview) {
      const s = skyAt(at, lat, lon);
      const times = sunTimes(at, lat, lon);
      const hm = (d: Date) => localClock(d, timezone).time;
      let text: string;
      let ic = 'sun';
      if (s.phase === 'day') text = `Sunset ${hm(times.sunset)} · ${label}`;
      else if (s.phase === 'dusk') {
        text = `Dusk · ${label}`;
        ic = 'sunset';
      } else if (s.phase === 'dawn') {
        text = `Sunrise ${hm(times.sunrise)} · ${label}`;
        ic = 'sunset';
      } else {
        const tomorrow = sunTimes(new Date(at.getTime() + 12 * 3_600_000), lat, lon);
        text = `${moonPhaseName(s.moonPhase)} · sunrise ${hm(tomorrow.sunrise)}`;
        ic = 'moon';
      }
      this.sky.replaceChildren(icon(ic), text.charAt(0).toUpperCase() + text.slice(1));
    }

    this.paintWeather();
  }

  private paintWeather() {
    const wx = this.wx;
    if (!wx) {
      this.weather.hidden = true;
      this.wind.hidden = true;
      return;
    }
    const s = wx.current;
    const tag = !wx.isLive ? ' (manual)' : wx.isReal ? '' : ' (simulated)';
    const ic =
      s.lightningRate > 0.05
        ? 'storm'
        : wx.localPrecip >= 0.05
          ? s.precipType === 'snow' || s.precipType === 'sleet'
            ? 'snow'
            : 'rain'
          : s.visibility < 1000
            ? 'fog'
            : cloudTotal(s) > 0.3
              ? 'cloud'
              : 'sun';
    const text = `${skyWords(s, wx.localPrecip)} · ${Math.round(s.tempC)}°C${tag}`;
    // rebuild the icon only when it changes; text updates in place
    if (ic !== this.lastWeatherIcon) {
      this.weather.replaceChildren(icon(ic), document.createTextNode(text));
      this.lastWeatherIcon = ic;
    } else this.weather.lastChild!.textContent = text;
    this.weather.hidden = false;

    const windText = windWords(s.windSpeed, s.gust, s.windDir);
    if (!this.lastWindIcon) {
      this.wind.replaceChildren(icon('wind'), document.createTextNode(windText));
      this.lastWindIcon = true;
    } else this.wind.lastChild!.textContent = windText;
    this.wind.hidden = false;
  }
}
