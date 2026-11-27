// Web Audio implementation of the DawApi, so the app runs in a browser for quick testing.
// Same song layout and behaviour as the C++ engine; timing comes from a look-ahead scheduler, so
// it says nothing about the native Android app's latency.
import type { AssetInfo, DawApi, EngineInfo, LoadResult, RecordResult, TransportState } from '../types';
import { MAX_TRACKS, PAD_BASE_NOTE, PPQ } from '../types';
import { buildKit } from './kit';

/** Lets screens showing sample data redraw once a sample is in (web only; no-op in the WebView). */
const redraw = () => setTimeout(() => (globalThis as { __dawBump?: () => void }).__dawBump?.(), 0);
import { stretchWsola } from './stretch';
import { parseSf2, SfData, SfZone, zonesFor } from './sf2';
import { extNoteOff, extNoteOn, keyboards } from '../extNotes';

const NUM_PADS = 16;
const LOOKAHEAD_S = 0.12;
const TICK_MS = 25;
const FADE_S = 0.004;

// ------------------------------------------------------------------------------------------------
// Context
// ------------------------------------------------------------------------------------------------

let ctx: AudioContext | null = null;
let master: GainNode | null = null;

function audio(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.gain.value = 0.9;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.1;
    master.connect(limiter).connect(ctx.destination);
  }
  // Browsers only start audio from a user gesture; every pad/key press and Play retries this.
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

// ------------------------------------------------------------------------------------------------
// Song (same flat layout as Song.h / src/daw/serialize.ts)
// ------------------------------------------------------------------------------------------------

/** Per-note FL-style attributes (same meaning as NoteMod in Instrument.h). Defaults are neutral. */
export type NoteMod = { rel: number; modx: number; mody: number };
const NO_MOD: NoteMod = { rel: 0.5, modx: 0.5, mody: 0 };
type Note = { tick: number; end: number; pitch: number; vel: number; pan: number; cents: number; mod: NoteMod };
type AClip = { start: number; end: number; offsetFrames: number; assetId: number };
type Fx = {
  filterOn: boolean; filterType: number; cutoff: number; resonance: number;
  delayOn: boolean; delayBeats: number; delayFeedback: number; delayMix: number;
  reverbOn: boolean; reverbSize: number; reverbMix: number;
};
type Track = { slot: number; type: number; volume: number; pan: number; mute: boolean; solo: boolean; fx: Fx; notes: Note[]; clips: AClip[] };
type Song = { bpm: number; loopOn: boolean; loopStart: number; loopEnd: number; masterVolume: number; tracks: Track[]; anySolo: boolean };

function parseSong(v: number[]): Song | null {
  let i = 0;
  const next = (fb = 0) => (i < v.length ? v[i++] : (i++, fb));
  if (v.length < 7) return null;
  const version = next();
  if (version < 1 || version > 3) return null;
  const s: Song = { bpm: Math.min(400, Math.max(20, next(120))), loopOn: next() !== 0, loopStart: Math.max(0, next()), loopEnd: next(), masterVolume: next(0.9), tracks: [], anySolo: false };
  if (s.loopEnd <= s.loopStart + PPQ / 4) s.loopOn = false;
  const nt = Math.min(MAX_TRACKS, Math.max(0, next()));
  for (let t = 0; t < nt && i < v.length; t++) {
    const tr: Track = {
      slot: next(), type: next(), volume: next(0.8), pan: next(), mute: next() !== 0, solo: next() !== 0,
      fx: {
        filterOn: next() !== 0, filterType: next(), cutoff: next(2000), resonance: next(0.2),
        delayOn: next() !== 0, delayBeats: next(0.75), delayFeedback: next(0.35), delayMix: next(0.3),
        reverbOn: next() !== 0, reverbSize: next(0.7), reverbMix: next(0.25),
      },
      notes: [], clips: [],
    };
    const nc = Math.max(0, next());
    for (let c = 0; c < nc && i < v.length; c++) {
      const start = next(), length = Math.max(1, next(1)), kind = next();
      if (kind === 0) {
        const nn = Math.max(0, next());
        for (let k = 0; k < nn && i < v.length; k++) {
          const t0 = next(), len = next(1), pitch = next(60), vel = Math.min(1, Math.max(0, next(0.8)));
          const pan = version >= 2 ? Math.max(-1, Math.min(1, next())) : 0;
          const cents = version >= 2 ? next() : 0;
          const cl = (x: number) => Math.max(0, Math.min(1, x));
          const mod: NoteMod = version >= 3 ? { rel: cl(next(0.5)), modx: cl(next(0.5)), mody: cl(next()) } : NO_MOD;
          if (t0 < 0 || t0 >= length || pitch < 0 || pitch > 127) continue;
          tr.notes.push({ tick: start + t0, end: start + Math.min(t0 + Math.max(1, len), length), pitch, vel, pan, cents, mod });
        }
      } else {
        const assetId = next(-1), offsetFrames = Math.max(0, next());
        if (assets.has(assetId)) tr.clips.push({ start, end: start + length, offsetFrames, assetId });
      }
    }
    tr.notes.sort((a, b) => a.tick - b.tick);
    if (tr.solo) s.anySolo = true;
    s.tracks.push(tr);
  }
  return s;
}

let song: Song | null = null;

// ------------------------------------------------------------------------------------------------
// Per-slot channel strip: instrument -> filter -> (dry + delay + reverb) -> pan -> volume -> master
// ------------------------------------------------------------------------------------------------

type Strip = {
  input: GainNode; filter: BiquadFilterNode; dry: GainNode;
  delaySend: GainNode; delay: DelayNode; feedback: GainNode;
  reverbSend: GainNode; convolver: ConvolverNode; reverbSize: number;
  pan: StereoPannerNode; volume: GainNode;
};
const strips: (Strip | null)[] = Array(MAX_TRACKS).fill(null);

function impulse(c: AudioContext, size: number): AudioBuffer {
  const seconds = 0.5 + size * 3.5;
  const len = Math.floor(seconds * c.sampleRate);
  const buf = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
  }
  return buf;
}

function strip(slot: number): Strip {
  const existing = strips[slot];
  if (existing) return existing;
  const c = audio();
  const s: Strip = {
    input: c.createGain(), filter: c.createBiquadFilter(), dry: c.createGain(),
    delaySend: c.createGain(), delay: c.createDelay(2.5), feedback: c.createGain(),
    reverbSend: c.createGain(), convolver: c.createConvolver(), reverbSize: 0.7,
    pan: c.createStereoPanner(), volume: c.createGain(),
  };
  s.convolver.buffer = impulse(c, s.reverbSize);
  s.input.connect(s.filter);
  s.filter.connect(s.dry).connect(s.pan);
  s.filter.connect(s.delaySend).connect(s.delay).connect(s.pan);
  s.delay.connect(s.feedback).connect(s.delay);
  s.filter.connect(s.reverbSend).connect(s.convolver).connect(s.pan);
  s.pan.connect(s.volume).connect(master!);
  s.delaySend.gain.value = 0;
  s.reverbSend.gain.value = 0;
  s.filter.type = 'lowpass';
  s.filter.frequency.value = 22000;
  s.filter.Q.value = 0.0001;
  strips[slot] = s;
  return s;
}

function applyMix(sg: Song) {
  const c = audio();
  const t = c.currentTime;
  master!.gain.setTargetAtTime(sg.masterVolume, t, 0.01);
  for (const tr of sg.tracks) {
    const s = strip(tr.slot);
    const audible = !tr.mute && (!sg.anySolo || tr.solo);
    s.volume.gain.setTargetAtTime(audible ? tr.volume : 0, t, 0.01);
    s.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, tr.pan)), t, 0.01);
    const fx = tr.fx;
    if (fx.filterOn) {
      s.filter.type = (['lowpass', 'highpass', 'bandpass'] as const)[fx.filterType] ?? 'lowpass';
      s.filter.frequency.setTargetAtTime(Math.max(20, Math.min(20000, fx.cutoff)), t, 0.01);
      s.filter.Q.setTargetAtTime(0.5 + fx.resonance * 15, t, 0.01);
    } else {
      s.filter.type = 'lowpass';
      s.filter.frequency.setTargetAtTime(22000, t, 0.01);
      s.filter.Q.setTargetAtTime(0.0001, t, 0.01);
    }
    s.delaySend.gain.setTargetAtTime(fx.delayOn ? fx.delayMix : 0, t, 0.01);
    s.delay.delayTime.setTargetAtTime(Math.min(2.4, (fx.delayBeats * 60) / sg.bpm), t, 0.02);
    s.feedback.gain.setTargetAtTime(fx.delayOn ? Math.min(0.95, fx.delayFeedback) : 0, t, 0.01);
    s.reverbSend.gain.setTargetAtTime(fx.reverbOn ? fx.reverbMix * 1.2 : 0, t, 0.01);
    if (fx.reverbOn && Math.abs(fx.reverbSize - s.reverbSize) > 0.05) {
      s.reverbSize = fx.reverbSize;
      s.convolver.buffer = impulse(c, fx.reverbSize);
    }
  }
  // Slots that left the song go silent.
  strips.forEach((s, slot) => {
    if (s && !sg.tracks.some((tr) => tr.slot === slot)) s.volume.gain.setTargetAtTime(0, t, 0.01);
  });
}

// ------------------------------------------------------------------------------------------------
// Instruments
// ------------------------------------------------------------------------------------------------

type Stoppable = { stop: (when: number) => void; endsAt: number };
let scheduled: Stoppable[] = []; // everything started by the sequencer, so Stop can cut it

interface WebInstrument {
  type: number;
  noteOn(pitch: number, vel: number, when: number, offAt?: number, pan?: number, cents?: number, mod?: NoteMod): Stoppable | null;
  noteOff(pitch: number, when: number): void;
  allNotesOff(when: number): void;
  voices(): number;
}

// ---- sampler ----

type PadP = { gain: number; pitch: number; gate: boolean; mono: boolean; start: number; end: number };
type SVoice = { pad: number; src: AudioBufferSourceNode; amp: GainNode; endsAt: number; rel: number };

class WebSampler implements WebInstrument {
  type = 0;
  buffers: (AudioBuffer | null)[] = Array(NUM_PADS).fill(null);
  /** TIME LOCK per pad: tune changes pitch but keeps the length (via a stretched copy). */
  timeLock: boolean[] = Array(NUM_PADS).fill(false);
  private stretched: ({ src: AudioBuffer; semis: number; buf: AudioBuffer } | null)[] = Array(NUM_PADS).fill(null);
  /** The pad's buffer stretched for its current tune (cached; rebuilt when tune or audio changes). */
  lockedBuffer(pad: number): AudioBuffer | null {
    const src = this.buffers[pad];
    const semis = this.params[pad].pitch;
    if (!src || !this.timeLock[pad] || semis === 0) return null;
    const c = this.stretched[pad];
    if (c && c.src === src && c.semis === semis) return c.buf;
    const chans = Array.from({ length: src.numberOfChannels }, (_, i) => src.getChannelData(i));
    const out = stretchWsola(chans, src.sampleRate, Math.pow(2, semis / 12));
    const buf = audio().createBuffer(out.length, out[0].length, src.sampleRate);
    out.forEach((d, i) => buf.copyToChannel(d as Float32Array<ArrayBuffer>, i));
    this.stretched[pad] = { src, semis, buf };
    return buf;
  }
  params: PadP[] = Array.from({ length: NUM_PADS }, () => ({ gain: 1, pitch: 0, gate: false, mono: true, start: 0, end: -1 }));
  active: SVoice[] = [];
  constructor(private slot: number) {}

  play(pad: number, vel: number, when: number, s0 = -1, e0 = -1, offAt?: number, pan = 0, cents = 0, mod: NoteMod = NO_MOD): Stoppable | null {
    const orig = this.buffers[pad];
    if (!orig) return null;
    const c = audio();
    const p = this.params[pad];
    let start = s0 >= 0 ? s0 : p.start;
    let end = s0 >= 0 ? e0 : p.end;
    if (end < 0 || end > orig.length) end = orig.length;
    // TIME LOCK: play the stretched copy (positions scale with it) so the length stays the same.
    const locked = this.lockedBuffer(pad);
    const buf = locked ?? orig;
    if (locked) {
      const k = locked.length / orig.length;
      start = Math.round(start * k);
      end = Math.round(end * k);
    }
    start = Math.max(0, Math.min(start, buf.length - 1));
    if (end - start < 2) return null;
    // A hit always cuts the pad's own previous hit. CHOKE: pads with choke on form one group per
    // track - a hit on one cuts the others too, like an MPC mute group (open/closed hats, slices).
    this.active.filter((v) => v.pad === pad || (p.mono && this.params[v.pad]?.mono)).forEach((v) => this.fade(v, when));
    const src = c.createBufferSource();
    src.buffer = buf;
    const rate = Math.pow(2, (p.pitch + cents / 100) / 12);
    src.playbackRate.value = rate;
    const amp = c.createGain();
    amp.gain.value = p.gain * vel;
    const panner = c.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    // Per-note filter: Mod X = cutoff (0.5 open, lower low-pass, higher high-pass), Mod Y = resonance.
    if (Math.abs(mod.modx - 0.5) > 0.01 || mod.mody > 0.01) {
      const f = c.createBiquadFilter();
      const lp = mod.modx <= 0.5;
      f.type = lp ? 'lowpass' : 'highpass';
      f.frequency.value = lp ? 20000 * Math.pow(100 / 20000, (0.5 - mod.modx) * 2) : 20 * Math.pow(6000 / 20, (mod.modx - 0.5) * 2);
      f.Q.value = 0.7 + mod.mody * 15;
      src.connect(f).connect(amp);
    } else src.connect(amp);
    amp.connect(panner).connect(strip(this.slot).input);
    const dur = (end - start) / buf.sampleRate;
    src.start(when, start / buf.sampleRate, dur);
    const v: SVoice = { pad, src, amp, endsAt: when + dur / rate, rel: FADE_S + Math.max(0, mod.rel - 0.5) * 3 };
    src.onended = () => {
      this.active = this.active.filter((x) => x !== v);
      amp.disconnect();
    };
    this.active.push(v);
    if (p.gate && offAt !== undefined) this.fade(v, offAt, true);
    return { stop: (w) => this.fade(v, w), endsAt: v.endsAt };
  }
  /** noteEnd: the note ended, so use its Release time (chokes and Stop stay short). */
  fade(v: SVoice, when: number, noteEnd = false) {
    const w = Math.max(when, audio().currentTime);
    const r = noteEnd ? v.rel : FADE_S;
    v.amp.gain.cancelScheduledValues(w);
    v.amp.gain.setValueAtTime(v.amp.gain.value, w);
    v.amp.gain.linearRampToValueAtTime(0, w + r);
    try { v.src.stop(w + r + 0.001); } catch {}
  }
  noteOn(pitch: number, vel: number, when: number, offAt?: number, pan = 0, cents = 0, mod: NoteMod = NO_MOD) {
    return this.play(pitch - PAD_BASE_NOTE, vel, when, -1, -1, offAt, pan, cents, mod);
  }
  noteOff(pitch: number, when: number) {
    const pad = pitch - PAD_BASE_NOTE;
    if (pad >= 0 && pad < NUM_PADS && this.params[pad].gate) this.active.filter((v) => v.pad === pad).forEach((v) => this.fade(v, when, true));
  }
  allNotesOff(when: number) {
    this.active.forEach((v) => this.fade(v, when));
  }
  voices() {
    return this.active.length;
  }
}

// ---- synth ----

// Same order as SynthParams in SynthInstrument.h / src/daw/synth.ts
type SynthP = number[];
const WAVES: OscillatorType[] = ['sawtooth', 'square', 'triangle', 'sine'];
type YVoice = { pitch: number; oscs: OscillatorNode[]; filter: BiquadFilterNode; amp: GainNode; released: boolean; endsAt: number; relMul: number; cutMul: number };

class WebSynth implements WebInstrument {
  type = 1;
  p: SynthP = [0, 1, 0, 7, 0.5, 1800, 0.3, 3, 0.005, 0.3, 0.2, 0.3, 0.005, 0.2, 0.7, 0.25, 0.6, 0];
  active: YVoice[] = [];
  constructor(private slot: number) {}

  noteOn(pitch: number, vel: number, when: number, offAt?: number, pan = 0, cents = 0, mod: NoteMod = NO_MOD): Stoppable | null {
    const c = audio();
    const [w1, w2, semi, detune, mix, cutoff0, reso0, envAmt, fA, fD, fS, , aA, aD, aS, , gain] = this.p;
    const hz = 440 * Math.pow(2, (pitch + cents / 100 - 69) / 12);
    const cutMul = Math.pow(2, (mod.modx - 0.5) * 8);
    const cutoff = cutoff0 * cutMul;
    const reso = Math.min(1, reso0 + mod.mody);
    const relMul = Math.pow(2, (mod.rel - 0.5) * 4);
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.7 + reso * 14;
    const amp = c.createGain();
    amp.gain.value = 0;
    const oscs = [0, 1].map((k) => {
      const o = c.createOscillator();
      o.type = WAVES[(k === 0 ? w1 : w2) | 0] ?? 'sawtooth';
      o.frequency.value = k === 0 ? hz : hz * Math.pow(2, (semi + detune / 100) / 12);
      const g = c.createGain();
      g.gain.value = (k === 0 ? 1 - mix : mix) * 0.5;
      o.connect(g).connect(filter);
      o.start(when);
      return o;
    });
    const panner = c.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pan));
    filter.connect(amp).connect(panner).connect(strip(this.slot).input);

    const peak = Math.min(18000, cutoff * Math.pow(2, envAmt));
    const sus = Math.min(18000, cutoff * Math.pow(2, envAmt * fS));
    filter.frequency.setValueAtTime(cutoff, when);
    filter.frequency.linearRampToValueAtTime(peak, when + Math.max(0.001, fA));
    filter.frequency.setTargetAtTime(sus, when + fA, Math.max(0.001, fD / 3));
    const level = vel * gain * 0.5;
    amp.gain.setValueAtTime(0, when);
    amp.gain.linearRampToValueAtTime(level, when + Math.max(0.001, aA));
    amp.gain.setTargetAtTime(level * aS, when + aA, Math.max(0.001, aD / 3));

    const v: YVoice = { pitch, oscs, filter, amp, released: false, endsAt: Infinity, relMul, cutMul };
    this.active.push(v);
    if (offAt !== undefined) this.release(v, offAt);
    return { stop: (w) => this.release(v, w, 0.01), endsAt: v.endsAt };
  }
  release(v: YVoice, when: number, fast?: number) {
    if (v.released && fast === undefined) return;
    v.released = true;
    const [, , , , , cutoff, , , , , , fR, , , , aR] = this.p;
    const r = fast ?? Math.max(0.005, aR * v.relMul);
    const w = Math.max(when, audio().currentTime);
    const g = v.amp.gain as AudioParam & { cancelAndHoldAtTime?: (t: number) => void };
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(w);
    else g.cancelScheduledValues(w);
    g.setTargetAtTime(0, w, r / 3);
    v.filter.frequency.setTargetAtTime(cutoff * v.cutMul, w, Math.max(0.005, (fast ?? fR * v.relMul) / 3));
    v.endsAt = w + r * 2;
    v.oscs.forEach((o) => {
      try { o.stop(v.endsAt); } catch {}
    });
    v.oscs[0].onended = () => {
      this.active = this.active.filter((x) => x !== v);
      v.amp.disconnect();
    };
  }
  noteOff(pitch: number, when: number) {
    this.active.filter((v) => v.pitch === pitch && !v.released).forEach((v) => this.release(v, when));
  }
  allNotesOff(when: number) {
    this.active.forEach((v) => this.release(v, when, 0.02));
  }
  voices() {
    return this.active.length;
  }
}

// ---- SoundFont ----

type FVoice = { key: number; zone: SfZone; src: AudioBufferSourceNode; amp: GainNode; released: boolean; endsAt: number };
class WebSoundFont implements WebInstrument {
  type = 4;
  sf: SfData | null = null;
  preset = 0;
  /** one AudioBuffer per zone sample range (made on first use) */
  buffers = new Map<string, AudioBuffer>();
  active: FVoice[] = [];
  constructor(private slot: number) {}

  setFont(sf: SfData | null) {
    this.allNotesOff(audio().currentTime);
    this.sf = sf;
    this.buffers.clear();
  }
  bufferFor(z: SfZone): AudioBuffer | null {
    const sf = this.sf!;
    const key = `${z.start}:${z.end}:${z.rate}`;
    let b = this.buffers.get(key);
    if (b) return b;
    const n = Math.min(z.end, sf.pcm.length) - z.start;
    if (n < 2) return null;
    b = audio().createBuffer(1, n, Math.max(3000, Math.min(192000, z.rate)));
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = sf.pcm[z.start + i] / 32768;
    this.buffers.set(key, b);
    return b;
  }
  noteOn(pitch: number, vel: number, when: number, offAt?: number, pan = 0, cents = 0): Stoppable | null {
    const p = this.sf?.presets[this.preset];
    const v127 = Math.max(1, Math.min(127, Math.round(vel * 127)));
    const zones = zonesFor(p, pitch, v127);
    if (!zones.length) return null;
    const c = audio();
    const made: FVoice[] = [];
    for (const z of zones) {
      if (z.exclusive) this.active.filter((v) => v.zone.exclusive === z.exclusive).forEach((v) => this.release(v, when, 0.01));
      const buf = this.bufferFor(z);
      if (!buf) continue;
      const src = c.createBufferSource();
      src.buffer = buf;
      const semis = ((pitch - z.root) * z.scaleTuning + z.tune + cents) / 100;
      src.playbackRate.value = Math.pow(2, semis / 12);
      if (z.loopMode === 1 || z.loopMode === 3) {
        const ls = (z.loopStart - z.start) / buf.sampleRate;
        const le = (z.loopEnd - z.start) / buf.sampleRate;
        if (le > ls + 0.0005) {
          src.loop = true;
          src.loopStart = ls;
          src.loopEnd = le;
        }
      }
      const amp = c.createGain();
      const level = z.gain * vel * vel * 0.6;
      const t0 = when + z.delay;
      amp.gain.setValueAtTime(0, when);
      amp.gain.setValueAtTime(0, t0);
      amp.gain.linearRampToValueAtTime(level, t0 + Math.max(0.002, z.attack));
      const tD = t0 + z.attack + z.hold;
      amp.gain.setValueAtTime(level, tD);
      // Decay toward the sustain level (100 dB over the decay time ≈ 11.5 time constants).
      amp.gain.setTargetAtTime(level * z.sustain, tD, Math.max(0.001, z.decay / 11.5));
      const panner = c.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, z.pan + pan));
      src.connect(amp).connect(panner).connect(strip(this.slot).input);
      src.start(when);
      const v: FVoice = { key: pitch, zone: z, src, amp, released: false, endsAt: src.loop ? Infinity : when + buf.duration / src.playbackRate.value };
      src.onended = () => {
        this.active = this.active.filter((x) => x !== v);
        amp.disconnect();
      };
      this.active.push(v);
      made.push(v);
    }
    if (!made.length) return null;
    if (offAt !== undefined) made.forEach((v) => this.release(v, offAt));
    return { stop: (w) => made.forEach((v) => this.release(v, w, 0.01)), endsAt: Math.max(...made.map((v) => v.endsAt)) };
  }
  release(v: FVoice, when: number, fast?: number) {
    if (v.released && fast === undefined) return;
    v.released = true;
    const r = fast ?? v.zone.release;
    const w = Math.max(when, audio().currentTime);
    const g = v.amp.gain as AudioParam & { cancelAndHoldAtTime?: (t: number) => void };
    if (g.cancelAndHoldAtTime) g.cancelAndHoldAtTime(w);
    else g.cancelScheduledValues(w);
    g.setTargetAtTime(0, w, Math.max(0.001, r / 11.5));
    if (v.zone.loopMode === 3 && fast === undefined) v.src.loop = false; // plays on to the sample's end
    v.endsAt = Math.min(v.endsAt, w + r * 1.5);
    try { v.src.stop(v.endsAt); } catch {}
  }
  noteOff(pitch: number, when: number) {
    this.active.filter((v) => v.key === pitch && !v.released).forEach((v) => this.release(v, when));
  }
  allNotesOff(when: number) {
    this.active.forEach((v) => this.release(v, when, 0.02));
  }
  voices() {
    return this.active.length;
  }
}

const instruments: (WebInstrument | null)[] = Array(MAX_TRACKS).fill(null);
const sampler = (slot: number) => {
  const i = instruments[slot];
  return i instanceof WebSampler ? i : null;
};

// ------------------------------------------------------------------------------------------------
// Audio assets (audio clips)
// ------------------------------------------------------------------------------------------------

const assets = new Map<number, AudioBuffer>();
let nextAsset = 1;

const monoCache = new WeakMap<AudioBuffer, Float32Array>();
function mono(buf: AudioBuffer): Float32Array {
  let m = monoCache.get(buf);
  if (!m) {
    const l = buf.getChannelData(0);
    const r = buf.numberOfChannels > 1 ? buf.getChannelData(1) : l;
    m = new Float32Array(buf.length);
    for (let i = 0; i < m.length; i++) m[i] = 0.5 * (l[i] + r[i]);
    monoCache.set(buf, m);
  }
  return m;
}
function peaksOf(buf: AudioBuffer | null | undefined, startFrame: number, endFrame: number, buckets: number): number[] {
  if (!buf || buckets <= 0) return [];
  const m = mono(buf);
  const start = Math.max(0, Math.min(Math.floor(startFrame), m.length));
  const end = Math.max(start, Math.min(endFrame < 0 ? m.length : Math.floor(endFrame), m.length));
  const per = (end - start) / buckets;
  const out = new Array<number>(buckets * 2);
  for (let b = 0; b < buckets; b++) {
    const from = start + Math.floor(b * per);
    const to = Math.min(end, Math.max(from + 1, start + Math.floor((b + 1) * per)));
    const step = Math.max(1, Math.floor((to - from) / 2048));
    let lo = 0, hi = 0;
    for (let f = from; f < to; f += step) {
      const x = m[f];
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    out[b * 2] = lo;
    out[b * 2 + 1] = hi;
  }
  return out;
}

// ------------------------------------------------------------------------------------------------
// Transport + look-ahead scheduler
// ------------------------------------------------------------------------------------------------

let playing = false;
let recording = false;
let metronome = false;
let positionTick = 0; // when stopped
let cursor = { tick: 0, time: 0 }; // scheduled up to here
let anchors: { tick: number; time: number }[] = []; // tick at ctx time, for the playhead
let timer: ReturnType<typeof setInterval> | null = null;

const tps = () => ((song?.bpm ?? 120) * PPQ) / 60;

function currentTick(): number {
  if (!playing || !ctx) return positionTick;
  const now = ctx.currentTime;
  let a = anchors[0];
  for (const x of anchors) if (x.time <= now) a = x;
  if (!a) return positionTick;
  return Math.max(0, a.tick + (now - a.time) * tps());
}

function click(when: number, accent: boolean) {
  const c = audio();
  const o = c.createOscillator();
  const g = c.createGain();
  o.frequency.value = accent ? 1600 : 1000;
  g.gain.setValueAtTime(0.35, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.03);
  o.connect(g).connect(master!);
  o.start(when);
  o.stop(when + 0.04);
}

function startClipsAt(tr: Track, tick: number, time: number) {
  // Audio clips already running at `tick` start immediately, part-way through.
  for (const clip of tr.clips) {
    if (clip.start < tick && clip.end > tick) playClip(tr.slot, clip, time, tick - clip.start);
  }
}

function playClip(slot: number, clip: AClip, when: number, ticksIn: number) {
  const buf = assets.get(clip.assetId);
  if (!buf) return;
  const c = audio();
  const src = c.createBufferSource();
  src.buffer = buf;
  src.connect(strip(slot).input);
  const offset = clip.offsetFrames / buf.sampleRate + ticksIn / tps();
  const dur = (clip.end - clip.start - ticksIn) / tps();
  if (offset >= buf.duration || dur <= 0) return;
  src.start(when, offset, dur);
  scheduled.push({ stop: (w) => { try { src.stop(Math.max(w, c.currentTime)); } catch {} }, endsAt: when + dur });
}

function schedule() {
  if (!playing || !ctx || !song) return;
  const until = ctx.currentTime + LOOKAHEAD_S;
  let guard = 0;
  while (cursor.time < until && guard++ < 16) {
    const sg = song;
    const rate = tps();
    let endTime = until;
    let endTick = cursor.tick + (endTime - cursor.time) * rate;
    let wrap = false;
    if (sg.loopOn && cursor.tick < sg.loopEnd && endTick >= sg.loopEnd) {
      endTick = sg.loopEnd;
      endTime = cursor.time + (sg.loopEnd - cursor.tick) / rate;
      wrap = true;
    }
    const at = (tick: number) => cursor.time + (tick - cursor.tick) / rate;
    for (const tr of sg.tracks) {
      const inst = instruments[tr.slot];
      if (inst && tr.type !== 2) {
        for (const n of tr.notes) {
          if (n.tick < cursor.tick) continue;
          if (n.tick >= endTick) break;
          const offTick = wrap ? Math.min(n.end, sg.loopEnd) : n.end;
          const h = inst.noteOn(n.pitch, n.vel, at(n.tick), at(n.tick) + (offTick - n.tick) / rate, n.pan, n.cents, n.mod);
          if (h) scheduled.push(h);
          sounding.push({ slot: tr.slot, pitch: n.pitch, t0: at(n.tick), t1: at(n.tick) + Math.max(0.06, (offTick - n.tick) / rate) });
        }
      }
      for (const clip of tr.clips) {
        if (clip.start >= cursor.tick && clip.start < endTick) playClip(tr.slot, clip, at(clip.start), 0);
      }
    }
    if (metronome) {
      for (let b = Math.ceil(cursor.tick / PPQ) * PPQ; b < endTick; b += PPQ) click(at(b), Math.round(b / PPQ) % 4 === 0);
    }
    if (wrap) {
      scheduled.forEach((s) => s.endsAt > endTime && s.stop(endTime));
      cursor = { tick: sg.loopStart, time: endTime };
      anchors.push({ ...cursor });
      for (const tr of sg.tracks) startClipsAt(tr, cursor.tick, cursor.time);
    } else {
      cursor = { tick: endTick, time: endTime };
    }
  }
  if (anchors.length > 8) anchors = anchors.slice(-8);
  const now = ctx.currentTime;
  scheduled = scheduled.filter((s) => s.endsAt > now);
  sounding = sounding.filter((s) => s.t1 > now);
}

/** Sequenced notes with their start / end times, for the pad and key lights. */
let sounding: { slot: number; pitch: number; t0: number; t1: number }[] = [];
/** Notes played now from the screen / controllers, per slot. */
const liveHeld = new Map<number, Set<number>>();
function soundingNotes(slot: number): number[] {
  const out: number[] = [...(liveHeld.get(slot) ?? [])];
  if (!playing || !ctx) return out;
  const now = ctx.currentTime;
  for (const s of sounding) if (s.slot === slot && s.t0 <= now && s.t1 > now && !out.includes(s.pitch)) out.push(s.pitch);
  return out;
}

function startTransport() {
  const c = audio();
  if (playing) return;
  playing = true;
  const t0 = c.currentTime + 0.03;
  cursor = { tick: positionTick, time: t0 };
  anchors = [{ ...cursor }];
  if (song) for (const tr of song.tracks) startClipsAt(tr, cursor.tick, t0);
  schedule();
  timer = setInterval(schedule, TICK_MS);
}

function stopTransport() {
  if (!playing) return;
  positionTick = currentTick();
  playing = false;
  if (timer) clearInterval(timer);
  timer = null;
  const now = audio().currentTime;
  scheduled.forEach((s) => s.stop(now));
  scheduled = [];
  sounding = [];
  instruments.forEach((i) => i?.allNotesOff(now));
}

// ------------------------------------------------------------------------------------------------
// Recording
// ------------------------------------------------------------------------------------------------

let micStream: MediaStream | null = null;
let displayStream: MediaStream | null = null;
let recNode: ScriptProcessorNode | null = null;
let recChunks: Float32Array[] = [];
let capturing = false;
let recordStartTick = 0;
let recordedNotes: number[] = [];

async function getMic(): Promise<MediaStream> {
  if (micStream) return micStream;
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  return micStream;
}

function live(slot: number, pitch: number, vel: number, on: boolean) {
  if (recording && playing) recordedNotes.push(slot, pitch, vel, currentTick(), on ? 1 : 0);
}

// ------------------------------------------------------------------------------------------------
// API
// ------------------------------------------------------------------------------------------------

function info(): EngineInfo {
  const c = ctx;
  const latency = c ? (c.baseLatency ?? 0) + ((c as AudioContext & { outputLatency?: number }).outputLatency ?? 0) : 0;
  return {
    running: !!c && c.state === 'running',
    sampleRate: c?.sampleRate ?? 0,
    framesPerBurst: 128,
    bufferSizeFrames: c ? Math.round((c.baseLatency ?? 0) * c.sampleRate) : 0,
    api: 'Web Audio',
    exclusive: false,
    outputLatencyMs: c && latency > 0 ? latency * 1000 : -1,
    xruns: 0,
    activeVoices: instruments.reduce((n, i) => n + (i?.voices() ?? 0), 0),
  };
}

export const Daw: DawApi = {
  async start() {
    audio();
    return info();
  },
  getInfo: info,

  setSong(data) {
    const s = parseSong(data);
    if (!s) return;
    if (playing && song) {
      // Re-anchor so a tempo change doesn't jump the playhead; drop notes queued from the old song.
      const tick = currentTick();
      const now = audio().currentTime;
      scheduled.forEach((x) => x.stop(now + 0.005));
      scheduled = [];
      song = s;
      cursor = { tick, time: now + 0.005 };
      anchors = [{ ...cursor }];
      for (const tr of s.tracks) startClipsAt(tr, tick, cursor.time);
    } else {
      song = s;
    }
    applyMix(s);
  },
  setTrackInstrument(slot, type) {
    const old = instruments[slot];
    old?.allNotesOff(audio().currentTime);
    instruments[slot] = type === 0 ? new WebSampler(slot) : type === 1 ? new WebSynth(slot) : type === 4 ? new WebSoundFont(slot) : null;
    strip(slot);
  },
  setSynthParams(slot, values) {
    const i = instruments[slot];
    if (i instanceof WebSynth) i.p = [...values];
  },

  async loadDefaultKit(slot) {
    const s = sampler(slot);
    if (!s) return [];
    const names = buildKit(audio()).map(([name, buf], pad) => {
      s.buffers[pad] = buf;
      return name;
    });
    redraw();
    return names;
  },
  async loadSoundFont(slot, uri) {
    const i = instruments[slot];
    if (!(i instanceof WebSoundFont)) throw new Error('Not a SoundFont track');
    // SF3 samples are Ogg Vorbis: decoded by the browser (at the context's rate).
    const sf = await parseSf2(await (await fetch(uri)).arrayBuffer(), async (ogg) => {
      const ab = await audio().decodeAudioData(ogg.buffer.slice(ogg.byteOffset, ogg.byteOffset + ogg.byteLength) as ArrayBuffer);
      return { data: ab.getChannelData(0), rate: ab.sampleRate };
    });
    if (uri.endsWith('#upload')) URL.revokeObjectURL(uri.slice(0, -7)); // Expo Go chunked upload
    i.setFont(sf);
    i.preset = 0;
    return { presets: sf.presets.map((p) => ({ bank: p.bank, program: p.program, name: p.name })), uri };
  },
  setSoundFontPreset(slot, index) {
    const i = instruments[slot];
    if (i instanceof WebSoundFont) {
      i.allNotesOff(audio().currentTime);
      i.preset = index;
    }
  },
  async loadSample(slot, pad, uri): Promise<LoadResult> {
    const s = sampler(slot);
    if (!s) throw new Error('Not a sampler track');
    const buf = await audio().decodeAudioData(await (await fetch(uri)).arrayBuffer());
    if (uri.endsWith('#upload')) URL.revokeObjectURL(uri.slice(0, -7)); // Expo Go chunked upload
    s.buffers[pad] = buf;
    redraw();
    return { frames: buf.length, sampleRate: buf.sampleRate, durationMs: buf.duration * 1000 };
  },
  clearPad(slot, pad) {
    const s = sampler(slot);
    if (s) s.buffers[pad] = null;
  },
  copyPad(slot, src, dst) {
    const s = sampler(slot);
    if (s) s.buffers[dst] = s.buffers[src];
  },
  setPadParams(slot, pad, gain, pitch, gate, mono, start, end) {
    const s = sampler(slot);
    if (!s) return;
    s.params[pad] = { gain, pitch, gate, mono, start, end };
    if (s.timeLock[pad]) setTimeout(() => s.lockedBuffer(pad), 0); // prepare before the next hit
  },
  setPadTimeLock(slot, pad, on) {
    const s = sampler(slot);
    if (!s) return;
    s.timeLock[pad] = on;
    if (on) setTimeout(() => s.lockedBuffer(pad), 0);
  },
  previewRegion(slot, pad, start, end) {
    sampler(slot)?.play(pad, 1, audio().currentTime, Math.max(0, start), end);
  },
  getSampleInfo(slot, pad) {
    const b = sampler(slot)?.buffers[pad];
    return { frames: b?.length ?? 0, sampleRate: b?.sampleRate ?? 0 };
  },
  getPeaks(slot, pad, start, end, buckets) {
    return peaksOf(sampler(slot)?.buffers[pad], start, end, buckets);
  },

  noteOn(slot, pitch, velocity) {
    instruments[slot]?.noteOn(pitch, velocity, audio().currentTime);
    live(slot, pitch, velocity, true);
    if (!liveHeld.has(slot)) liveHeld.set(slot, new Set());
    liveHeld.get(slot)!.add(pitch);
  },
  previewNote(slot, pitch, velocity, pan, cents) {
    instruments[slot]?.noteOn(pitch, velocity, audio().currentTime, undefined, pan, cents);
  },
  noteOff(slot, pitch) {
    instruments[slot]?.noteOff(pitch, audio().currentTime);
    live(slot, pitch, 0, false);
    liveHeld.get(slot)?.delete(pitch);
  },
  allNotesOff() {
    const now = audio().currentTime;
    instruments.forEach((i) => i?.allNotesOff(now));
    liveHeld.clear();
  },

  play: startTransport,
  stop: stopTransport,
  soundingNotes,
  setPosition(tick) {
    const t = Math.max(0, tick);
    if (playing) {
      stopTransport();
      positionTick = t;
      startTransport();
    } else {
      positionTick = t;
    }
  },
  setMetronome(on) {
    metronome = on;
  },
  getTransport(): TransportState {
    return { playing, recording, tick: currentTick() };
  },

  async requestMicPermission() {
    try {
      await getMic();
      return { granted: true };
    } catch {
      return { granted: false };
    }
  },
  async requestPhoneAudio() {
    // Browser stand-in: share a tab or screen *with audio* (Chrome). Blocked inside some frames.
    try {
      const md = navigator.mediaDevices as MediaDevices & { getDisplayMedia?: (c: unknown) => Promise<MediaStream> };
      if (!md.getDisplayMedia) return { granted: false, reason: 'This browser cannot capture other tabs' };
      const s = await md.getDisplayMedia({ audio: true, video: true });
      if (!s.getAudioTracks().length) {
        s.getTracks().forEach((t) => t.stop());
        return { granted: false, reason: 'No audio was shared — tick "Share audio" in the picker' };
      }
      displayStream = s;
      return { granted: true };
    } catch (e) {
      return { granted: false, reason: `Screen/tab sharing isn't available here (${String(e)})` };
    }
  },
  async startRecording(source) {
    const c = audio();
    recordedNotes = [];
    recChunks = [];
    if (source !== 'none') {
      const stream = source === 'phone' && displayStream ? displayStream : await getMic();
      const srcNode = c.createMediaStreamSource(stream);
      recNode = c.createScriptProcessor(2048, 1, 1);
      recNode.onaudioprocess = (e) => {
        if (capturing) recChunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      const sink = c.createGain();
      sink.gain.value = 0;
      srcNode.connect(recNode).connect(sink).connect(c.destination);
      capturing = true;
    }
    recordStartTick = playing ? currentTick() : positionTick;
    recording = true;
    startTransport();
  },
  async stopRecording(): Promise<RecordResult> {
    const c = audio();
    capturing = false;
    recording = false;
    stopTransport();
    const notes = recordedNotes;
    recordedNotes = [];
    let result: RecordResult['audio'] = null;
    if (displayStream) {
      displayStream.getTracks().forEach((t) => t.stop());
      displayStream = null;
    }
    if (recNode) {
      recNode.disconnect();
      recNode = null;
      const total = recChunks.reduce((n, ch) => n + ch.length, 0);
      const latency = (c.baseLatency ?? 0) + ((c as AudioContext & { outputLatency?: number }).outputLatency ?? 0) + 2048 / c.sampleRate;
      const skip = Math.min(total, Math.round(latency * c.sampleRate));
      const frames = total - skip;
      if (frames > 1) {
        const buf = c.createBuffer(2, frames, c.sampleRate);
        const all = new Float32Array(total);
        let o = 0;
        for (const ch of recChunks) {
          all.set(ch, o);
          o += ch.length;
        }
        buf.copyToChannel(all.subarray(skip), 0);
        buf.copyToChannel(all.subarray(skip), 1);
        const id = nextAsset++;
        assets.set(id, buf);
        result = { assetId: id, startTick: recordStartTick, frames, sampleRate: c.sampleRate };
      }
      recChunks = [];
    }
    return { audio: result, startTick: recordStartTick, notes };
  },

  async importAudio(uri): Promise<AssetInfo> {
    const buf = await audio().decodeAudioData(await (await fetch(uri)).arrayBuffer());
    if (uri.endsWith('#upload')) URL.revokeObjectURL(uri.slice(0, -7)); // Expo Go chunked upload
    const id = nextAsset++;
    assets.set(id, buf);
    return { assetId: id, frames: buf.length, sampleRate: buf.sampleRate };
  },
  getAssetPeaks(id, start, end, buckets) {
    return peaksOf(assets.get(id), start, end, buckets);
  },
};

// ---- MIDI controllers (Web MIDI: Chrome / Edge on a computer) ----

const nav = typeof navigator !== 'undefined' ? navigator : undefined;
if (nav && typeof nav.requestMIDIAccess === 'function') {
  let access: MIDIAccess | null = null;
  let asked = false;
  let target = -1;
  const off = new Set<string>();
  const held = new Map<number, number>(); // note -> slot it started on
  const listen = () => {
    access?.inputs.forEach((inp) => {
      inp.onmidimessage = (e) => {
        if (off.has(inp.name ?? inp.id)) return;
        if (!e.data) return;
        const [st, d1, d2] = e.data;
        const kind = st & 0xf0;
        if (kind === 0x90 && d2 > 0) {
          if (target < 0) return;
          held.set(d1, target);
          const kb = keyboards.get(target);
          if (kb) kb.down(d1, d2 / 127); // through the keyboard: Scale, Chord, Arp
          else {
            Daw.noteOn(target, d1, d2 / 127);
            extNoteOn(target, d1);
          }
        } else if (kind === 0x80 || (kind === 0x90 && d2 === 0)) {
          const slot = held.get(d1);
          held.delete(d1);
          if (slot !== undefined) {
            const kb = keyboards.get(slot);
            if (kb) kb.up(d1);
            else {
              Daw.noteOff(slot, d1);
              extNoteOff(slot, d1);
            }
          }
        }
      };
    });
  };
  const ensure = () => {
    if (asked) return;
    asked = true;
    nav.requestMIDIAccess()
      .then((a) => {
        access = a;
        a.onstatechange = listen;
        listen();
      })
      .catch(() => {});
  };
  Object.assign(Daw, {
    midiInputs() {
      ensure();
      const out: { name: string; kind: 'usb'; enabled: boolean }[] = [];
      access?.inputs.forEach((i) => {
        if (i.state === 'connected') out.push({ name: i.name ?? i.id, kind: 'usb', enabled: !off.has(i.name ?? i.id) });
      });
      return out;
    },
    setMidiInputEnabled(name: string, on: boolean) {
      if (on) off.delete(name);
      else off.add(name);
    },
    setMidiInputTarget(slot: number) {
      target = slot;
    },
  } satisfies Partial<DawApi>);
}
