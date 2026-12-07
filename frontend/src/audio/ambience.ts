/**
 * The sound of the weather, synthesised with Web Audio (no recordings):
 *
 * - rain: a bed of filtered noise that thickens and deepens as the rain gets heavier,
 *   plus individual drop ticks close by, which you hear separately in light rain and
 *   which blur into a roar in a downpour; snow is almost silent;
 * - wind: a low rumble and a broader whoosh, rising and falling with the gusts;
 * - thunder: after distance ÷ 343 m/s. Close: a sharp crack, then the roll. Far: only a
 *   long, low rumble, muffled by the air (high frequencies die out with distance).
 *
 * Browsers only allow sound after the user has interacted with the page, so it starts on
 * the first click or key press (if enabled).
 */

const SPEED_OF_SOUND = 343;
const KEY = 'threeworld.sound';

function noiseBuffer(ctx: AudioContext, seconds: number, kind: 'white' | 'pink' | 'brown'): AudioBuffer {
  const n = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const w = Math.random() * 2 - 1;
    if (kind === 'white') d[i] = w;
    else if (kind === 'pink') {
      // Paul Kellet's filter: -3 dB/octave
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    } else {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.5;
    }
  }
  return buf;
}

export interface SoundInputs {
  /** Rain falling here, mm/h of liquid; snow, mm/h. */
  rain: number;
  snow: number;
  /** Wind at ear height right now (gusts included), m/s. */
  wind: number;
}

export class Ambience {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private rainBed: GainNode | null = null;
  private rainHiss: BiquadFilterNode | null = null;
  private rainLow: GainNode | null = null;
  private windLow: GainNode | null = null;
  private windMid: GainNode | null = null;
  private windBand: BiquadFilterNode | null = null;
  private white: AudioBuffer | null = null;
  private brown: AudioBuffer | null = null;
  private enabledFlag: boolean;
  private lastRain = 0;
  /** Changes in on/off or started state, for the HUD button. */
  onChange: () => void = () => {};

  constructor() {
    let on = true;
    try {
      on = localStorage.getItem(KEY) !== 'off';
    } catch {
      /* storage blocked */
    }
    this.enabledFlag = on;
    // browsers only allow audio after a gesture: start on the first one
    const kick = () => {
      if (this.enabledFlag) this.start();
    };
    window.addEventListener('pointerdown', kick, { once: false });
    window.addEventListener('keydown', kick, { once: false });
  }

  get enabled() {
    return this.enabledFlag;
  }

  /** Playing (enabled and allowed by the browser). */
  get running() {
    return !!this.ctx && this.ctx.state === 'running' && this.enabledFlag;
  }

  setEnabled(on: boolean) {
    this.enabledFlag = on;
    try {
      localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
      /* storage blocked */
    }
    if (on) this.start();
    else if (this.ctx) void this.ctx.suspend();
    this.onChange();
  }

  private start() {
    if (this.ctx) {
      if (this.ctx.state !== 'running') void this.ctx.resume().then(() => this.onChange());
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = 0.8;
    // a gentle limiter so a close thunderclap doesn't clip
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -10;
    comp.ratio.value = 6;
    master.connect(comp).connect(ctx.destination);
    this.master = master;

    this.white = noiseBuffer(ctx, 3, 'white');
    const pink = noiseBuffer(ctx, 4, 'pink');
    this.brown = noiseBuffer(ctx, 4, 'brown');
    const loop = (buf: AudioBuffer) => {
      const s = ctx.createBufferSource();
      s.buffer = buf;
      s.loop = true;
      s.loopStart = Math.random() * buf.duration * 0.5;
      s.start();
      return s;
    };

    // rain: a hiss (drops on hard ground) and a low wash (the whole downpour)
    const hissSrc = loop(this.white);
    this.rainHiss = ctx.createBiquadFilter();
    this.rainHiss.type = 'bandpass';
    this.rainHiss.frequency.value = 5000;
    this.rainHiss.Q.value = 0.6;
    this.rainBed = ctx.createGain();
    this.rainBed.gain.value = 0;
    hissSrc.connect(this.rainHiss).connect(this.rainBed).connect(master);
    const washSrc = loop(pink);
    const washF = ctx.createBiquadFilter();
    washF.type = 'lowpass';
    washF.frequency.value = 1400;
    this.rainLow = ctx.createGain();
    this.rainLow.gain.value = 0;
    washSrc.connect(washF).connect(this.rainLow).connect(master);

    // wind: a rumble you feel and a whoosh whose pitch rises with speed
    const rumbleSrc = loop(this.brown);
    const rumbleF = ctx.createBiquadFilter();
    rumbleF.type = 'lowpass';
    rumbleF.frequency.value = 160;
    this.windLow = ctx.createGain();
    this.windLow.gain.value = 0;
    rumbleSrc.connect(rumbleF).connect(this.windLow).connect(master);
    const whooshSrc = loop(pink);
    this.windBand = ctx.createBiquadFilter();
    this.windBand.type = 'bandpass';
    this.windBand.frequency.value = 400;
    this.windBand.Q.value = 0.9;
    this.windMid = ctx.createGain();
    this.windMid.gain.value = 0;
    whooshSrc.connect(this.windBand).connect(this.windMid).connect(master);

    void ctx.resume().then(() => this.onChange());
    this.onChange();
  }

  /** Call every frame with what is happening here. */
  update(dt: number, inp: SoundInputs) {
    const ctx = this.ctx;
    if (!ctx || !this.running) return;
    const now = ctx.currentTime;
    const ease = 0.25;
    const r = inp.rain;
    // loudness grows like the number of drops (≈ rate), heard on a log scale
    const level = r > 0.02 ? Math.min(1, Math.log10(1 + r * 2) / 2) : 0;
    this.rainBed!.gain.setTargetAtTime(level * 0.22, now, ease);
    this.rainLow!.gain.setTargetAtTime(Math.min(1, r / 25) * 0.35, now, ease);
    // heavier rain sounds lower and fuller
    this.rainHiss!.frequency.setTargetAtTime(6500 - 2500 * Math.min(1, r / 20), now, ease);
    // snow: just a faint hush
    if (inp.snow > 0.05) this.rainBed!.gain.setTargetAtTime(0.015, now, ease);

    const w = inp.wind;
    this.windLow!.gain.setTargetAtTime(Math.min(1, (w / 14) ** 2) * 0.5, now, 0.15);
    this.windMid!.gain.setTargetAtTime(Math.min(1, (w / 16) ** 1.5) * 0.18, now, 0.15);
    this.windBand!.frequency.setTargetAtTime(220 + w * 45, now, 0.2);

    // separate drops close by: distinct in light rain, merging into the bed as it pours
    this.lastRain = r;
    if (r > 0.05 && r < 25) {
      const perSecond = Math.min(60, r * 6);
      let n = 0;
      let p = perSecond * dt;
      while (p > 0 && n < 4) {
        if (Math.random() < Math.min(1, p)) this.tick(now + Math.random() * dt, 0.03 + 0.05 * (1 - r / 25));
        p -= 1;
        n++;
      }
    }
  }

  /** One drop landing nearby: a tiny, bright click. */
  private tick(at: number, gain: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.white!;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 2500 + Math.random() * 4500;
    f.Q.value = 2 + Math.random() * 4;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(gain * (0.4 + Math.random()), at + 0.001);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.012 + Math.random() * 0.02);
    src.connect(f).connect(g).connect(this.master!);
    src.start(at, Math.random() * 2, 0.05);
  }

  /** Thunder from a flash `distance` metres away, arriving after the sound has travelled. */
  thunder(distance: number, ground: boolean, strength: number) {
    const ctx = this.ctx;
    if (!ctx || !this.running || distance > 18000) return;
    const at = ctx.currentTime + distance / SPEED_OF_SOUND;
    const near = Math.max(0, 1 - distance / 2500);
    const loud = Math.min(1, 1800 / distance) * (0.5 + 0.5 * strength) * (ground ? 1 : 0.6);
    const length = 3 + Math.min(8, distance / 1500) + Math.random() * 2; // far thunder rolls on longer

    // the roll: low noise in a few swells (echoes from the channel's different parts)
    const src = ctx.createBufferSource();
    src.buffer = this.brown!;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    // the air takes the treble away with distance
    lp.frequency.value = 180 + 2600 * Math.exp(-distance / 2000);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    let t = at;
    const swells = 2 + Math.floor(Math.random() * 4);
    for (let i = 0; i < swells; i++) {
      const peak = loud * (i === 0 ? 1 : 0.4 + Math.random() * 0.5);
      t += (i === 0 ? 0.05 + (1 - near) * 0.4 : 0.3 + Math.random() * (length / swells));
      g.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t);
      t += 0.2 + Math.random() * 0.6;
      g.gain.exponentialRampToValueAtTime(Math.max(peak * 0.3, 0.0002), t);
    }
    g.gain.exponentialRampToValueAtTime(0.0001, at + length);
    src.connect(lp).connect(g).connect(this.master!);
    src.start(at, Math.random() * 3);
    src.stop(at + length + 0.1);

    // a close strike: the crack comes first, sharp and bright
    if (near > 0) {
      const crack = ctx.createBufferSource();
      crack.buffer = this.white!;
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 700;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.0001, at);
      cg.gain.exponentialRampToValueAtTime(0.9 * near * loud + 0.0002, at + 0.008);
      cg.gain.exponentialRampToValueAtTime(0.0001, at + 0.25 + 0.3 * near);
      crack.connect(hp).connect(cg).connect(this.master!);
      crack.start(at, Math.random() * 2);
      crack.stop(at + 0.7);
    }
  }
}
