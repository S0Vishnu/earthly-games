import { h, icon } from './dom';
import type { WeatherSystem, PresetId } from '../weather/system';
import { PRESETS } from '../weather/system';
import { cloudTotal, compass, layersForTotal } from '../weather/state';

/** Precipitation slider: logarithmic, 0 then 0.1 … 50 mm/h. */
const precipFrom = (p: number) => (p <= 0 ? 0 : 0.1 * Math.pow(500, p / 100));
const precipTo = (mm: number) => (mm < 0.1 ? 0 : (Math.log(mm / 0.1) / Math.log(500)) * 100);
/** Visibility slider: logarithmic, 100 m … 30 km. */
const visFrom = (p: number) => 100 * Math.pow(300, p / 100);
const visTo = (m: number) => (Math.log(Math.max(m, 100) / 100) / Math.log(300)) * 100;

const fmtPrecip = (mm: number) => (mm < 0.05 ? 'None' : `${mm < 1 ? mm.toFixed(1) : Math.round(mm)} mm/h`);
const fmtVis = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${m < 10000 ? (m / 1000).toFixed(1) : Math.round(m / 1000)} km`);

interface Row {
  input: HTMLInputElement;
  value: HTMLElement;
  row: HTMLElement;
}

const OPEN_KEY = 'threeworld.weatherOpen';

/** Weather controls in the clock card: presets, sliders and a wind-direction dial. */
export class WeatherPanel {
  readonly el: HTMLElement;
  /** Something was changed by hand. */
  onChange: () => void = () => {};

  private chips = new Map<PresetId, HTMLButtonElement>();
  private body: HTMLElement;
  private toggle: HTMLButtonElement;
  private mode = h('span', { class: 'wx-mode' });
  private clouds: Row;
  private precip: Row;
  private wind: Row;
  private temp: Row;
  private vis: Row;
  private dial: SVGSVGElement;
  private dialArrow: SVGGElement;
  private dialValue = h('span', { class: 'wx-val' });
  private dialRow: HTMLElement;
  private dragging = false;
  private airText = h('span', { class: 'wx-air-text' });
  private airVal = h('span', { class: 'wx-val' });
  private airRow: HTMLElement;
  /** The air now (haze): aerosol optical depth, and PM2.5 when it comes from air-quality data. */
  air: (() => { aod: number; fromData: boolean; pm25: number }) | null = null;

  constructor(private wx: WeatherSystem) {
    this.toggle = h(
      'button',
      {
        class: 'wx-toggle',
        type: 'button',
        'aria-expanded': 'true',
        'aria-label': 'Weather controls',
        onclick: () => this.setOpen(this.body.hidden),
      },
      h('span', { class: 'ts-title' }, 'Weather'),
      this.mode,
      icon('chevron'),
    );

    const presets = h('div', { class: 'wx-presets', role: 'group', 'aria-label': 'Weather presets' });
    for (const id of Object.keys(PRESETS) as PresetId[]) {
      const b = h('button', { class: 'wx-chip', type: 'button', onclick: () => this.pick(id) }, PRESETS[id].label);
      this.chips.set(id, b);
      presets.append(b);
    }

    this.clouds = this.slider('Clouds', 0, 100, 1, (v) => this.wx.setManual(layersForTotal(v / 100)));
    this.precip = this.slider('Rain', 0, 100, 1, (v) => {
      const mm = precipFrom(v);
      // rain needs cloud: make sure there is at least some overhead
      const patch: Parameters<WeatherSystem['setManual']>[0] = { precipRate: mm };
      if (mm > 0 && this.wx.target.precipRate < 0.05 && cloudTotal(this.wx.target) < 0.2) Object.assign(patch, layersForTotal(0.3));
      this.wx.setManual(patch);
    });
    this.wind = this.slider('Wind', 0, 30, 0.5, (v) => this.wx.setManual({ windSpeed: v }));
    this.temp = this.slider('Temp', -20, 45, 1, (v) => this.wx.setManual({ tempC: v }));
    this.vis = this.slider('Visibility', 0, 100, 1, (v) => this.wx.setManual({ visibility: visFrom(v) }));

    // wind direction dial: the arrow points where the wind blows to; north is up
    this.dialArrow = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.dialArrow.innerHTML = '<path d="M16 6 L16 26 M11 21 L16 26 L21 21" />';
    this.dial = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.dial.setAttribute('viewBox', '0 0 32 32');
    this.dial.setAttribute('class', 'wx-dial');
    this.dial.setAttribute('role', 'slider');
    this.dial.setAttribute('tabindex', '0');
    this.dial.setAttribute('aria-label', 'Wind direction');
    this.dial.setAttribute('aria-valuemin', '0');
    this.dial.setAttribute('aria-valuemax', '359');
    this.dial.innerHTML =
      '<circle cx="16" cy="16" r="14.5" class="wx-dial-ring" /><text x="16" y="7.5" class="wx-dial-n">N</text>';
    this.dial.append(this.dialArrow);
    this.dial.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.dial.setPointerCapture(e.pointerId);
      this.dirFromPointer(e);
    });
    this.dial.addEventListener('pointermove', (e) => this.dragging && this.dirFromPointer(e));
    this.dial.addEventListener('pointerup', () => (this.dragging = false));
    this.dial.addEventListener('keydown', (e) => {
      const step = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 15 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -15 : 0;
      if (!step) return;
      e.preventDefault();
      this.setDir(this.wx.target.windDir + step);
    });
    this.dialRow = h('div', { class: 'wx-row' }, h('span', { class: 'wx-lbl' }, 'From'), h('div', { class: 'wx-dial-wrap' }, this.dial), this.dialValue);
    this.airRow = h(
      'div',
      { class: 'wx-row wx-air', title: 'Haze from live air-quality data (aerosol optical depth), or from the visibility when there is none' },
      h('span', { class: 'wx-lbl' }, 'Air'),
      this.airText,
      this.airVal,
    );

    this.body = h(
      'div',
      { class: 'wx-body' },
      presets,
      this.clouds.row,
      this.precip.row,
      this.wind.row,
      this.dialRow,
      this.temp.row,
      this.vis.row,
      this.airRow,
    );
    this.el = h('div', { class: 'wx' }, this.toggle, this.body);

    let open = true;
    try {
      open = localStorage.getItem(OPEN_KEY) !== '0';
    } catch {
      /* storage blocked */
    }
    this.setOpen(open);
    this.refresh();
    setInterval(() => this.refresh(), 500);
  }

  private slider(label: string, min: number, max: number, step: number, apply: (v: number) => void): Row {
    const input = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), class: 'ts-range', 'aria-label': label });
    const value = h('span', { class: 'wx-val' });
    input.addEventListener('input', () => {
      apply(Number(input.value));
      this.changed();
    });
    const row = h('div', { class: 'wx-row' }, h('span', { class: 'wx-lbl' }, label), input, value);
    return { input, value, row };
  }

  private pick(id: PresetId) {
    this.wx.setPreset(id);
    this.changed();
  }

  private dirFromPointer(e: PointerEvent) {
    const r = this.dial.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    const toward = (Math.atan2(dx, -dy) * 180) / Math.PI; // compass bearing the arrow points to
    this.setDir(toward + 180); // wind is named for where it comes from
  }

  private setDir(fromDeg: number) {
    this.wx.setManual({ windDir: (Math.round(fromDeg) % 360 + 360) % 360 });
    this.changed();
  }

  private changed() {
    this.refresh();
    this.onChange();
  }

  private setOpen(open: boolean) {
    this.body.hidden = !open;
    this.toggle.setAttribute('aria-expanded', String(open));
    this.el.classList.toggle('open', open);
    try {
      localStorage.setItem(OPEN_KEY, open ? '1' : '0');
    } catch {
      /* storage blocked */
    }
  }

  /** Show the weather being aimed for (live or manual); manual values are highlighted. */
  refresh() {
    const t = this.wx.target;
    const m = this.wx.manual;
    const live = this.wx.isLive;
    this.mode.textContent = live ? (this.wx.isReal ? 'Live' : 'Simulated') : this.wx.preset ? PRESETS[this.wx.preset].label : 'Manual';
    this.mode.classList.toggle('manual', !live);
    for (const [id, b] of this.chips) b.classList.toggle('active', this.wx.preset === id);

    const set = (row: Row, pos: number, text: string, manual: boolean) => {
      if (document.activeElement !== row.input) row.input.value = String(pos);
      row.value.textContent = text;
      row.row.classList.toggle('manual', manual);
    };
    const total = cloudTotal(t);
    set(this.clouds, Math.round(total * 100), `${Math.round(total * 100)}%`, m.cloudLow !== undefined);
    const precipLabel = t.precipType === 'rain' ? 'Rain' : t.precipType === 'snow' ? 'Snow' : t.precipType === 'hail' ? 'Hail' : 'Sleet';
    (this.precip.row.firstChild as HTMLElement).textContent = precipLabel;
    set(this.precip, precipTo(t.precipRate), fmtPrecip(t.precipRate), m.precipRate !== undefined);
    set(this.wind, t.windSpeed, `${t.windSpeed < 10 ? t.windSpeed.toFixed(1) : Math.round(t.windSpeed)} m/s`, m.windSpeed !== undefined);
    set(this.temp, Math.round(t.tempC), `${Math.round(t.tempC)}°C`, m.tempC !== undefined);
    set(this.vis, visTo(t.visibility), fmtVis(t.visibility), m.visibility !== undefined);

    this.dialArrow.setAttribute('transform', `rotate(${t.windDir} 16 16)`); // arrow drawn pointing south = wind from north
    this.dial.setAttribute('aria-valuenow', String(Math.round(t.windDir)));
    this.dial.setAttribute('aria-valuetext', `from ${compass(t.windDir)}`);
    this.dialValue.textContent = `${compass(t.windDir)} ${Math.round(t.windDir)}°`;
    this.dialRow.classList.toggle('manual', m.windDir !== undefined);

    const a = this.air?.();
    this.airRow.hidden = !a;
    if (a) {
      const d = a.aod;
      const word = d < 0.1 ? 'Very clean' : d < 0.2 ? 'Clean' : d < 0.4 ? 'Light haze' : d < 0.7 ? 'Hazy' : d < 1.2 ? 'Smoggy' : 'Heavy smog';
      this.airText.textContent = a.fromData ? `${word} · PM2.5 ${Math.round(a.pm25)}` : `${word} · from visibility`;
      this.airVal.textContent = `AOD ${d < 1 ? d.toFixed(2) : d.toFixed(1)}`;
    }
  }
}
