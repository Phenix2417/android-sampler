// Synth parameter layout, shared with SynthParams (SynthInstrument.h) and WebDaw.ts.
export type SynthParamDef = {
  key: string;
  label: string;
  min: number;
  max: number;
  /** 'log' for frequencies and times */
  curve?: 'log';
  format: (v: number) => string;
  options?: string[];
};

const sec = (v: number) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
const pct = (v: number) => `${Math.round(v * 100)}%`;
export const WAVE_NAMES = ['Saw', 'Square', 'Triangle', 'Sine'];

export const SYNTH_PARAMS: SynthParamDef[] = [
  { key: 'osc1Wave', label: 'Osc 1', min: 0, max: 3, format: (v) => WAVE_NAMES[v | 0], options: WAVE_NAMES },
  { key: 'osc2Wave', label: 'Osc 2', min: 0, max: 3, format: (v) => WAVE_NAMES[v | 0], options: WAVE_NAMES },
  { key: 'osc2Semitones', label: 'Osc 2 pitch', min: -24, max: 24, format: (v) => `${v > 0 ? '+' : ''}${Math.round(v)} st` },
  { key: 'osc2Detune', label: 'Detune', min: -50, max: 50, format: (v) => `${Math.round(v)} ct` },
  { key: 'oscMix', label: 'Osc mix', min: 0, max: 1, format: (v) => `${Math.round((1 - v) * 100)}/${Math.round(v * 100)}` },
  { key: 'cutoff', label: 'Cutoff', min: 40, max: 16000, curve: 'log', format: (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`) },
  { key: 'resonance', label: 'Resonance', min: 0, max: 1, format: pct },
  { key: 'envAmount', label: 'Env amount', min: 0, max: 6, format: (v) => `${v.toFixed(1)} oct` },
  { key: 'fAttack', label: 'Attack', min: 0.001, max: 4, curve: 'log', format: sec },
  { key: 'fDecay', label: 'Decay', min: 0.01, max: 4, curve: 'log', format: sec },
  { key: 'fSustain', label: 'Sustain', min: 0, max: 1, format: pct },
  { key: 'fRelease', label: 'Release', min: 0.01, max: 6, curve: 'log', format: sec },
  { key: 'aAttack', label: 'Attack', min: 0.001, max: 4, curve: 'log', format: sec },
  { key: 'aDecay', label: 'Decay', min: 0.01, max: 4, curve: 'log', format: sec },
  { key: 'aSustain', label: 'Sustain', min: 0, max: 1, format: pct },
  { key: 'aRelease', label: 'Release', min: 0.01, max: 6, curve: 'log', format: sec },
  { key: 'gain', label: 'Volume', min: 0, max: 1, format: pct },
  { key: 'glide', label: 'Glide', min: 0, max: 1, format: pct },
];

export const SYNTH_DEFAULT = [0, 1, 0, 7, 0.5, 1800, 0.3, 3, 0.005, 0.3, 0.2, 0.3, 0.005, 0.2, 0.7, 0.25, 0.6, 0];

export const SYNTH_PRESETS: { name: string; values: number[] }[] = [
  { name: 'Init', values: SYNTH_DEFAULT },
  { name: 'Bass', values: [0, 1, -12, 4, 0.4, 260, 0.35, 3.2, 0.002, 0.18, 0.1, 0.1, 0.002, 0.3, 0.8, 0.08, 0.8, 0] },
  { name: 'Lead', values: [0, 0, 0, 12, 0.5, 1400, 0.45, 2.5, 0.01, 0.4, 0.4, 0.3, 0.01, 0.2, 0.8, 0.2, 0.55, 0] },
  { name: 'Pad', values: [0, 0, 7, 9, 0.5, 900, 0.2, 1.5, 0.8, 1.5, 0.6, 1.5, 0.9, 1.0, 0.8, 1.6, 0.45, 0] },
  { name: 'Pluck', values: [1, 0, 12, 5, 0.3, 500, 0.4, 4.5, 0.001, 0.22, 0, 0.2, 0.001, 0.35, 0, 0.3, 0.6, 0] },
  { name: 'Keys', values: [2, 3, 12, 0, 0.35, 3000, 0.1, 1, 0.003, 0.6, 0.3, 0.4, 0.003, 1.2, 0.3, 0.5, 0.6, 0] },
];
