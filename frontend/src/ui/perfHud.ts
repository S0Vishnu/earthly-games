import * as THREE from 'three';
import { h } from './dom';

type PerfMode = 'fps' | 'ram' | 'gpu' | 'cpu' | 'heap';

const CYCLE: PerfMode[] = ['fps', 'ram', 'gpu', 'cpu', 'heap'];
const LABEL: Record<PerfMode, string> = {
  fps: 'FPS',
  ram: 'RAM',
  gpu: 'GPU',
  cpu: 'CPU',
  heap: 'Heap',
};

interface ChromeMemory {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

/** Top-left perf readout; click cycles FPS → RAM → GPU → CPU → Heap. */
export class PerfHud {
  readonly el: HTMLElement;
  private mode: PerfMode = 'fps';
  private key = h('span', { class: 'perf-key' });
  private val = h('span', { class: 'perf-val' });
  private fps = 0;
  private renderMs = 0;
  private workMs = 0;
  private frameAcc = 0;
  private frameCount = 0;
  private refreshTimer = 0;

  constructor(private webgl: () => THREE.WebGLRenderer) {
    this.el = h(
      'button',
      {
        class: 'perf glass',
        type: 'button',
        title: 'Click to cycle metric',
        'aria-label': 'Performance metrics. Click to cycle.',
        onclick: () => this.cycle(),
      },
      this.key,
      this.val,
    );
    this.paint();
  }

  private cycle() {
    this.mode = CYCLE[(CYCLE.indexOf(this.mode) + 1) % CYCLE.length];
    this.paint();
  }

  /** Call once per animation frame. */
  record(dt: number, renderMs: number, workMs: number) {
    this.renderMs += (renderMs - this.renderMs) * 0.12;
    this.workMs += (workMs - this.workMs) * 0.12;
    this.frameAcc += dt;
    this.frameCount++;
    this.refreshTimer += dt;
    if (this.frameAcc >= 0.45) {
      this.fps = Math.round(this.frameCount / this.frameAcc);
      this.frameAcc = 0;
      this.frameCount = 0;
    }
    if (this.refreshTimer >= 0.2) {
      this.refreshTimer = 0;
      this.paint();
    }
  }

  private paint() {
    this.key.textContent = LABEL[this.mode];
    this.val.textContent = this.valueFor(this.mode);
  }

  private valueFor(mode: PerfMode): string {
    switch (mode) {
      case 'fps':
        return String(this.fps || '—');
      case 'ram':
        return this.ramLabel();
      case 'gpu':
        return this.utilPct(this.renderMs);
      case 'cpu':
        return this.utilPct(this.workMs);
      case 'heap':
        return this.heapLabel();
    }
  }

  private budgetMs() {
    return 1000 / Math.max(this.fps, 1);
  }

  private utilPct(ms: number): string {
    const pct = Math.min(100, (ms / this.budgetMs()) * 100);
    return `${Math.round(pct)}%`;
  }

  private jsMemory(): ChromeMemory | undefined {
    return (performance as Performance & { memory?: ChromeMemory }).memory;
  }

  /** Live app footprint: JS heap + GPU geometry/texture bytes. */
  private ramLabel(): string {
    const gpu = this.webgl().info.memory;
    let bytes = gpu.geometries + gpu.textures;
    const heap = this.jsMemory();
    if (heap) bytes += heap.usedJSHeapSize;
    const usedMb = bytes / (1024 * 1024);
    const nav = navigator as Navigator & { deviceMemory?: number };
    if (nav.deviceMemory != null) {
      const totalMb = nav.deviceMemory * 1024;
      return `${usedMb.toFixed(0)} / ${totalMb} MB`;
    }
    return usedMb >= 0.1 ? `${usedMb.toFixed(0)} MB` : '—';
  }

  private heapLabel(): string {
    const mem = this.jsMemory();
    if (!mem) return '—';
    const used = mem.usedJSHeapSize / (1024 * 1024);
    const total = mem.totalJSHeapSize / (1024 * 1024);
    return `${used.toFixed(0)} / ${total.toFixed(0)} MB`;
  }
}