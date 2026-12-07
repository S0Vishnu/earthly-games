import { h } from './dom';

const fmt = (minutes: number) => {
  const m = Math.round(minutes);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export class TimeSlider {
  /** Minutes past midnight to show, or null to follow the real clock. */
  minutes: number | null = null;
  /** The time moved (slider or Live). */
  onChange: () => void = () => {};
  /** Live was pressed: everything else on the card should go back to live too. */
  onLive: () => void = () => {};
  /** Whether the rest of the card (weather) is live; Live stays active until it all is. */
  othersLive: () => boolean = () => true;
  readonly el: HTMLElement;
  private range = h('input', {
    type: 'range',
    min: '0',
    max: '1440',
    step: '5',
    class: 'ts-range',
    'aria-label': 'Preview the sky at another time',
  });
  private time = h('span', { class: 'ts-time' });
  private live = h('button', { class: 'ts-live', type: 'button', title: 'Back to the real time and weather' }, 'Live');

  constructor(private realMinutes: () => number) {
    this.range.addEventListener('input', () => this.set(Number(this.range.value)));
    this.live.addEventListener('click', () => {
      this.minutes = null;
      this.onLive();
      this.show();
      this.onChange();
    });
    this.el = h(
      'div',
      { class: 'ts live' },
      h('div', { class: 'ts-head' }, h('span', { class: 'ts-title' }, 'Time'), this.time, this.live),
      this.range,
      h('div', { class: 'ts-ticks', 'aria-hidden': 'true' }, ...['00', '06', '12', '18', '24'].map((t) => h('span', null, t))),
    );
    this.show();
    setInterval(() => this.minutes === null && this.show(), 1000);
  }

  set(minutes: number | null) {
    this.minutes = minutes;
    this.show();
    this.onChange();
  }

  /** Re-check the Live button (call when the weather goes manual or live). */
  refresh() {
    this.show();
  }

  private show() {
    const m = this.minutes ?? this.realMinutes();
    const timeLive = this.minutes === null;
    const allLive = timeLive && this.othersLive();
    this.range.value = String(m);
    this.time.textContent = fmt(m);
    this.live.textContent = allLive ? 'Live' : 'Back to live';
    this.live.disabled = allLive;
    this.el.classList.toggle('live', timeLive);
  }
}
