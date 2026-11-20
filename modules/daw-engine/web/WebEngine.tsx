// Web stand-in for the native engine, so the app can be tried in a browser without an APK.
// Same API as the native module, implemented with the Web Audio API. Timing here comes from
// the browser, so it says nothing about the native Android app's latency.
import { useRef, useState } from 'react';
import { View } from 'react-native';

import type { EngineInfo, LoadResult, PadGridProps, SamplerApi } from '../types';

export * from '../types';

const NUM_PADS = 16;
const MAX_VOICES = 48;
const RELEASE_S = 0.004;

type Params = { gain: number; pitch: number; gate: boolean; mono: boolean; start: number; end: number };
type Voice = { pad: number; src: AudioBufferSourceNode; amp: GainNode; started: number };

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
const buffers: (AudioBuffer | null)[] = Array(NUM_PADS).fill(null);
const defaults = (): Params => ({ gain: 1, pitch: 0, gate: false, mono: true, start: 0, end: -1 });
const params: Params[] = Array.from({ length: NUM_PADS }, defaults);
let voices: Voice[] = [];
let counter = 0;

function audio(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: 'interactive' });
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  // Browsers only allow audio to start from a user gesture; every pad press retries this.
  if (ctx.state === 'suspended') void ctx.resume();
  return ctx;
}

function fadeOut(v: Voice) {
  const c = audio();
  const now = c.currentTime;
  v.amp.gain.cancelScheduledValues(now);
  v.amp.gain.setValueAtTime(v.amp.gain.value, now);
  v.amp.gain.linearRampToValueAtTime(0, now + RELEASE_S);
  try {
    v.src.stop(now + RELEASE_S + 0.001);
  } catch {}
}

function noteOn(pad: number, velocity: number, startOverride = -1, endOverride = -1) {
  const c = audio();
  const buf = buffers[pad];
  if (!buf || !master) return;
  const p = params[pad];
  const useOverride = startOverride >= 0;
  let start = useOverride ? startOverride : p.start;
  let end = useOverride ? endOverride : p.end;
  if (end < 0 || end > buf.length) end = buf.length;
  start = Math.max(0, Math.min(start, buf.length - 1));
  if (end - start < 2) return;
  if (p.mono) voices.filter((v) => v.pad === pad).forEach(fadeOut);
  if (voices.length >= MAX_VOICES) {
    const oldest = voices.reduce((a, b) => (a.started < b.started ? a : b));
    fadeOut(oldest);
    voices = voices.filter((v) => v !== oldest);
  }
  const src = c.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = Math.pow(2, p.pitch / 12);
  const amp = c.createGain();
  amp.gain.value = p.gain * velocity;
  src.connect(amp).connect(master);
  const voice: Voice = { pad, src, amp, started: ++counter };
  src.onended = () => {
    voices = voices.filter((v) => v !== voice);
    amp.disconnect();
  };
  voices.push(voice);
  src.start(0, start / buf.sampleRate, (end - start) / buf.sampleRate);
}

function noteOff(pad: number) {
  if (params[pad].gate) voices.filter((v) => v.pad === pad).forEach(fadeOut);
}

// Mono mix per buffer, cached, for waveform peaks.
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

function peaks(pad: number, startFrame: number, endFrame: number, buckets: number): number[] {
  const buf = buffers[pad];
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
    let lo = 0;
    let hi = 0;
    for (let f = from; f < to; f += step) {
      const v = m[f];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    out[b * 2] = lo;
    out[b * 2 + 1] = hi;
  }
  return out;
}

// ---- synthesised starter kit (same sounds as DefaultKit.kt) ----

function render(seconds: number, fn: (t: number) => number): AudioBuffer {
  const c = audio();
  const sr = c.sampleRate;
  const buf = c.createBuffer(2, Math.floor(seconds * sr), sr);
  const l = buf.getChannelData(0);
  for (let i = 0; i < l.length; i++) l[i] = Math.max(-1, Math.min(1, fn(i / sr)));
  buf.copyToChannel(l, 1);
  return buf;
}

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

function buildKit(): [string, AudioBuffer][] {
  const sr = audio().sampleRate;
  const kick = () => {
    let ph = 0;
    return render(0.5, (t) => {
      ph += (2 * Math.PI * (45 + 110 * Math.exp(-t * 30))) / sr;
      return Math.sin(ph) * Math.exp(-t * 7) * 0.95;
    });
  };
  const snare = () => {
    const r = rng(1);
    return render(0.3, (t) => Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 25) * 0.5 + r() * Math.exp(-t * 14) * 0.6);
  };
  const hat = (decay: number) => {
    const r = rng(2);
    let prev = 0;
    return render(decay * 3, (t) => {
      const n = r();
      const hp = n - prev;
      prev = n;
      return hp * Math.exp(-t / decay) * 0.35;
    });
  };
  const clap = () => {
    const r = rng(3);
    return render(0.35, (t) => {
      let env = 0;
      for (const b of [0, 0.011, 0.022]) if (t >= b) env += Math.exp(-(t - b) * 90) * 0.6;
      if (t > 0.03) env += Math.exp(-(t - 0.03) * 12) * 0.5;
      return r() * env;
    });
  };
  const tom = (f: number) => {
    let ph = 0;
    return render(0.45, (t) => {
      ph += (2 * Math.PI * f * (1 + 0.5 * Math.exp(-t * 20))) / sr;
      return Math.sin(ph) * Math.exp(-t * 8) * 0.8;
    });
  };
  const rim = () =>
    render(0.08, (t) => (Math.sin(2 * Math.PI * 1700 * t) * 0.6 + Math.sin(2 * Math.PI * 820 * t) * 0.4) * Math.exp(-t * 70));
  return [
    ['Kick', kick()],
    ['Snare', snare()],
    ['Hat', hat(0.06)],
    ['Open Hat', hat(0.35)],
    ['Clap', clap()],
    ['Low Tom', tom(110)],
    ['Hi Tom', tom(180)],
    ['Rim', rim()],
  ];
}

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
    activeVoices: voices.length,
  };
}

export const Sampler: SamplerApi = {
  async start() {
    audio();
    return info();
  },
  async stop() {
    await ctx?.suspend();
  },
  getInfo: info,
  async loadDefaultKit() {
    return buildKit().map(([name, buf], pad) => {
      buffers[pad] = buf;
      return name;
    });
  },
  async loadSample(pad: number, uri: string): Promise<LoadResult> {
    const data = await (await fetch(uri)).arrayBuffer();
    const buf = await audio().decodeAudioData(data);
    buffers[pad] = buf;
    return { frames: buf.length, sampleRate: buf.sampleRate, durationMs: buf.duration * 1000 };
  },
  clearPad(pad) {
    buffers[pad] = null;
  },
  trigger: (pad, velocity) => noteOn(pad, velocity),
  release: noteOff,
  setPadParams(pad, gain, pitch, gate, mono, start, end) {
    params[pad] = { gain, pitch, gate, mono, start, end };
  },
  getSampleInfo(pad) {
    const b = buffers[pad];
    return { frames: b?.length ?? 0, sampleRate: b?.sampleRate ?? 0 };
  },
  getPeaks: peaks,
  previewRegion(pad, start, end) {
    noteOn(pad, 1, Math.max(0, start), end);
  },
  copyPad(src, dst) {
    buffers[dst] = buffers[src];
  },
  stopAll() {
    voices.forEach(fadeOut);
  },
};

// Pads in MPC order: row 1 (bottom) = pads 1-4, row 4 (top) = pads 13-16.
const ORDER = [12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3];

export function PadGrid({ labels, selectedPad = -1, onPadDown, style }: PadGridProps) {
  const pointers = useRef(new Map<number, number>());
  const [pressed, setPressed] = useState<number[]>(() => Array(NUM_PADS).fill(0));

  const bump = (pad: number, d: number) =>
    setPressed((prev) => {
      const next = [...prev];
      next[pad] = Math.max(0, next[pad] + d);
      return next;
    });

  const up = (pointerId: number) => {
    const pad = pointers.current.get(pointerId);
    if (pad === undefined) return;
    pointers.current.delete(pointerId);
    if (![...pointers.current.values()].includes(pad)) noteOff(pad);
    bump(pad, -1);
  };

  return (
    <View style={style}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: 8,
          padding: 8,
          width: '100%',
          height: '100%',
          boxSizing: 'border-box',
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {ORDER.map((pad) => {
          const label = labels[pad] ?? '';
          const bg = pressed[pad] > 0 ? '#ff5c33' : label ? '#3a3a40' : '#202024';
          return (
            <div
              key={pad}
              onPointerDown={(e) => {
                e.preventDefault();
                noteOn(pad, 1); // audio first
                pointers.current.set(e.pointerId, pad);
                bump(pad, 1);
                onPadDown?.({ nativeEvent: { pad } });
              }}
              onPointerUp={(e) => up(e.pointerId)}
              onPointerCancel={(e) => up(e.pointerId)}
              onPointerLeave={(e) => up(e.pointerId)}
              style={{
                background: bg,
                borderRadius: 10,
                outline: pad === selectedPad ? '2.5px solid white' : 'none',
                outlineOffset: -2.5,
                position: 'relative',
                cursor: 'pointer',
                fontFamily: 'system-ui, sans-serif',
                color: 'rgba(255,255,255,0.86)',
              }}
            >
              <span style={{ position: 'absolute', top: 6, left: 8, fontSize: 10, opacity: 0.55 }}>{pad + 1}</span>
              {label ? (
                <span
                  style={{
                    position: 'absolute',
                    bottom: 8,
                    left: 8,
                    right: 6,
                    fontSize: 12,
                    fontWeight: 700,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {label}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </View>
  );
}
