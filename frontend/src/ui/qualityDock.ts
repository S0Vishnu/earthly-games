import { h } from './dom';
import type { Quality } from '../world/renderer';

const LABEL: Record<Quality, string> = {
  balanced: 'Balanced',
  high: 'High',
  low: 'Low',
};

export class QualityDock {
  readonly el: HTMLElement;
  private label = h('span', { class: 'qd-val' });

  constructor(initial: Quality, private onCycle: () => Quality) {
    const btn = h(
      'button',
      {
        class: 'qd-btn',
        type: 'button',
        'aria-label': 'Cycle render quality',
        onclick: () => this.set(onCycle()),
      },
      h('span', { class: 'qd-lbl' }, 'Quality'),
      this.label,
    );
    this.el = h('section', { class: 'qd glass', 'aria-label': 'Render quality' }, btn);
    this.set(initial);
  }

  set(q: Quality) {
    this.label.textContent = LABEL[q];
  }
}