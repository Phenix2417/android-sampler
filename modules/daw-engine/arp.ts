// Keyboard arpeggiator for the JS keyboards (web, Expo Go). The native KeyboardView has the same
// logic in Kotlin. While keys are held, their notes play one at a time in a pattern.

/** 0 off, 1 up, 2 down, 3 up-down, 4 random, 5 as played, 6 custom pattern. */
export type ArpMode = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export class Arp {
  private held: { note: number; vel: number; order: number }[] = [];
  private counter = 0;
  private step = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private gateTimer: ReturnType<typeof setTimeout> | null = null;
  private sounding = -1;
  mode: ArpMode = 0;
  stepMs = 125;
  octaves = 1;
  /** Custom pattern (mode 6): per step the held note to play (0 = lowest), -1 = rest. */
  pattern: number[] = [];
  /** The note sounding now (-1 = none), for the keyboard to light it. */
  onSound?: (note: number) => void;

  constructor(
    private noteOn: (note: number, vel: number) => void,
    private noteOff: (note: number) => void,
  ) {}

  get on() {
    return this.mode !== 0;
  }

  add(notes: number[], vel: number) {
    for (const n of notes) this.held.push({ note: n, vel, order: this.counter++ });
    if (!this.timer && this.held.length) {
      this.step = 0;
      this.tick();
    }
  }

  remove(notes: number[]) {
    for (const n of notes) {
      const i = this.held.findIndex((h) => h.note === n);
      if (i >= 0) this.held.splice(i, 1);
    }
    if (!this.held.length) this.stop();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    if (this.gateTimer) clearTimeout(this.gateTimer);
    this.timer = this.gateTimer = null;
    this.release();
    this.held = [];
  }

  private release() {
    if (this.sounding >= 0) {
      this.noteOff(this.sounding);
      this.onSound?.(-1);
    }
    this.sounding = -1;
  }

  /** The pattern for the notes held now. */
  private sequence() {
    const base = this.mode === 5 ? [...this.held].sort((a, b) => a.order - b.order) : [...this.held].sort((a, b) => a.note - b.note);
    const unique = base.filter((h, i) => base.findIndex((x) => x.note === h.note) === i);
    const up: { note: number; vel: number }[] = [];
    for (let o = 0; o < Math.max(1, this.octaves); o++) for (const h of unique) if (h.note + o * 12 < 128) up.push({ note: h.note + o * 12, vel: h.vel });
    if (this.mode === 2) return up.reverse();
    if (this.mode === 3) return up.length > 2 ? [...up, ...up.slice(1, -1).reverse()] : up;
    return up;
  }

  private tick = () => {
    this.release();
    const seq = this.sequence();
    if (!seq.length) {
      this.timer = null;
      return;
    }
    let pick: { note: number; vel: number } | null;
    if (this.mode === 6 && this.pattern.length) {
      const v = this.pattern[this.step % this.pattern.length];
      pick = v < 0 ? null : seq[v % seq.length];
    } else pick = this.mode === 4 ? seq[Math.floor(Math.random() * seq.length)] : seq[this.step % seq.length];
    this.step++;
    this.timer = setTimeout(this.tick, Math.max(20, this.stepMs));
    if (!pick) return; // rest
    this.noteOn(pick.note, pick.vel);
    this.sounding = pick.note;
    this.onSound?.(pick.note);
    // Gate: 80% of the step.
    if (this.gateTimer) clearTimeout(this.gateTimer);
    this.gateTimer = setTimeout(() => this.release(), Math.max(20, this.stepMs * 0.8));
  };
}
