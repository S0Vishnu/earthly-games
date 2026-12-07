import { h } from './dom';
import {
  CLIMATE_LABEL,
  CLIMATE_SEASONS,
  SEASONS,
  SETTING_LABEL,
  type Climate,
  type SeasonId,
  type SeasonModel,
  type Setting,
} from '../place/season';

/** Climate, season and surroundings for the place: automatic from the map and the date, or set by hand. */
export class SeasonPanel {
  readonly el: HTMLElement;
  onChange: () => void = () => {};
  private climate = h('select', { class: 'wx-select', 'aria-label': 'Climate' });
  private season = h('select', { class: 'wx-select', 'aria-label': 'Season' });
  private setting = h('select', { class: 'wx-select', 'aria-label': 'Surroundings' });

  constructor(
    private model: SeasonModel,
    private month: () => number,
  ) {
    const row = (label: string, sel: HTMLSelectElement) => h('label', { class: 'wx-row wx-row-select' }, h('span', { class: 'wx-lbl' }, label), sel);
    this.el = h(
      'div',
      { class: 'sx' },
      h('div', { class: 'sx-head' }, h('span', { class: 'ts-title' }, 'Season')),
      row('Climate', this.climate),
      row('Season', this.season),
      row('Around', this.setting),
    );
    this.climate.addEventListener('change', () => this.apply({ climate: this.climate.value as Climate | 'auto' }));
    this.season.addEventListener('change', () => this.apply({ season: this.season.value as SeasonId | 'auto' }));
    this.setting.addEventListener('change', () => this.apply({ setting: this.setting.value as Setting }));
    this.refresh();
    // the automatic season can turn over at midnight
    setInterval(() => this.refresh(), 60_000);
  }

  private apply(patch: Parameters<SeasonModel['set']>[0]) {
    this.model.set(patch);
    this.refresh();
    this.onChange();
  }

  refresh() {
    const m = this.model;
    const s = m.settings;
    const opt = (value: string, text: string, selected: boolean) => {
      const o = h('option', { value }, text);
      o.selected = selected;
      return o;
    };
    this.climate.replaceChildren(
      opt('auto', `Auto (${CLIMATE_LABEL[m.autoClimate]})`, s.climate === 'auto'),
      ...(Object.keys(CLIMATE_LABEL) as Climate[]).map((c) => opt(c, CLIMATE_LABEL[c], s.climate === c)),
    );
    this.season.replaceChildren(
      opt('auto', `Auto (${SEASONS[m.autoSeason(this.month())].label})`, s.season === 'auto'),
      ...CLIMATE_SEASONS[m.climate].map((id) => opt(id, SEASONS[id].label, s.season === id)),
    );
    this.setting.replaceChildren(...(Object.keys(SETTING_LABEL) as Setting[]).map((k) => opt(k, SETTING_LABEL[k], s.setting === k)));
  }
}
