import { MAX_TRACKS, PPQ } from '../../modules/daw-engine';

export const BAR = PPQ * 4; // 4/4 only

/** pan -1..1 and cents (fine tune) are per-note; missing = 0. */
export type Note = { id: string; tick: number; length: number; pitch: number; vel: number; pan?: number; cents?: number };

export type MidiClip = { id: string; kind: 'midi'; start: number; length: number; notes: Note[] };
export type AudioClip = {
  id: string;
  kind: 'audio';
  start: number;
  length: number;
  assetId: number;
  offsetFrames: number;
  frames: number;
  sampleRate: number;
  name: string;
};
export type Clip = MidiClip | AudioClip;

export type Fx = {
  filterOn: boolean;
  filterType: 0 | 1 | 2;
  cutoff: number;
  resonance: number;
  delayOn: boolean;
  delayBeats: number;
  delayFeedback: number;
  delayMix: number;
  reverbOn: boolean;
  reverbSize: number;
  reverbMix: number;
};

export type PadState = {
  label: string;
  gain: number;
  pitch: number;
  gate: boolean;
  mono: boolean;
  start: number;
  end: number; // -1 = end of sample
  version: number; // bumped when the pad's audio changes
  chop: number[]; // chop markers (slice start frames)
};

export type TrackType = 'sampler' | 'synth' | 'audio';

export type Track = {
  id: string;
  slot: number; // engine slot (instrument + channel strip)
  name: string;
  type: TrackType;
  color: string;
  volume: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  armed: boolean;
  /** Audio tracks: record from the microphone or from what other apps play. */
  inputSource?: 'mic' | 'phone' | 'browser';
  fx: Fx;
  clips: Clip[];
  synth: number[];
  pads: PadState[];
};

/** A composition: every track's clips plus the loop. The active one lives in tracks[].clips. */
export type Pattern = { id: string; name: string; clips: Record<string, Clip[]>; loopStart: number; loopEnd: number };

export type Project = {
  patterns: Pattern[];
  activePattern: string;
  bpm: number;
  loopOn: boolean;
  loopStart: number;
  loopEnd: number;
  masterVolume: number;
  metronome: boolean;
  quantizeRecording: boolean;
  tracks: Track[];
};

export const COLORS = ['#ff5c33', '#3fb8ff', '#b07cff', '#4cd964', '#ffcc00', '#ff6fae', '#2ee6c8', '#ff9f43'];

let idCounter = 0;
export const uid = (p = 'id') => `${p}${Date.now().toString(36)}${(idCounter++).toString(36)}`;

export const defaultFx = (): Fx => ({
  filterOn: false,
  filterType: 0,
  cutoff: 2000,
  resonance: 0.2,
  delayOn: false,
  delayBeats: 0.75,
  delayFeedback: 0.35,
  delayMix: 0.3,
  reverbOn: false,
  reverbSize: 0.7,
  reverbMix: 0.25,
});

export const emptyPad = (): PadState => ({ label: '', gain: 1, pitch: 0, gate: false, mono: true, start: 0, end: -1, version: 0, chop: [0] });

export const TYPE_CODE: Record<TrackType, number> = { sampler: 0, synth: 1, audio: 2 };

/** Picks an engine slot: never-used slots first so undoing a delete finds its instrument intact. */
const everUsed = new Set<number>();
export function freeSlot(project: Project): number {
  const used = new Set(project.tracks.map((t) => t.slot));
  for (let s = 0; s < MAX_TRACKS; s++) if (!used.has(s) && !everUsed.has(s)) return s;
  for (let s = 0; s < MAX_TRACKS; s++) if (!used.has(s)) return s;
  return -1;
}
export const markSlotUsed = (slot: number) => everUsed.add(slot);

export function newTrack(project: Project, type: TrackType, synthDefaults: number[]): Track | null {
  const slot = freeSlot(project);
  if (slot < 0) return null;
  const n = project.tracks.filter((t) => t.type === type).length + 1;
  const names: Record<TrackType, string> = { sampler: 'Drums', synth: 'Synth', audio: 'Audio' };
  return {
    id: uid('t'),
    slot,
    name: `${names[type]} ${n}`,
    type,
    color: COLORS[project.tracks.length % COLORS.length],
    volume: 0.8,
    pan: 0,
    mute: false,
    solo: false,
    armed: false,
    fx: defaultFx(),
    clips: [],
    synth: [...synthDefaults],
    pads: Array.from({ length: 16 }, emptyPad),
  };
}

export const ticksToFrames = (ticks: number, bpm: number, sr: number) => (ticks / ((bpm * PPQ) / 60)) * sr;
export const framesToTicks = (frames: number, bpm: number, sr: number) => (frames / sr) * ((bpm * PPQ) / 60);

export function formatPosition(tick: number) {
  const bar = Math.floor(tick / BAR) + 1;
  const beat = Math.floor((tick % BAR) / PPQ) + 1;
  const six = Math.floor((tick % PPQ) / (PPQ / 4)) + 1;
  return `${bar}.${beat}.${six}`;
}

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (p: number) => `${NOTE_NAMES[p % 12]}${Math.floor(p / 12) - 1}`;

/** Next free "Pattern N" name. */
export function nextPatternName(p: Project) {
  const used = new Set(p.patterns.map((x) => x.name));
  let n = p.patterns.length + 1;
  while (used.has(`Pattern ${n}`)) n++;
  return `Pattern ${n}`;
}

/** Saves the live clips into the active pattern's slot. */
export function stashPattern(p: Project): Pattern[] {
  const clips: Record<string, Clip[]> = {};
  p.tracks.forEach((t) => (clips[t.id] = t.clips));
  return p.patterns.map((x) => (x.id === p.activePattern ? { ...x, clips, loopStart: p.loopStart, loopEnd: p.loopEnd } : x));
}

/** Makes another pattern the live one. */
export function switchPattern(p: Project, id: string): Project {
  if (id === p.activePattern) return p;
  const patterns = stashPattern(p);
  const target = patterns.find((x) => x.id === id);
  if (!target) return p;
  return {
    ...p,
    patterns,
    activePattern: id,
    loopStart: target.loopStart,
    loopEnd: target.loopEnd,
    tracks: p.tracks.map((t) => ({ ...t, clips: target.clips[t.id] ?? [] })),
  };
}

/** Adds a pattern (empty, or a copy of the live one with fresh ids) and switches to it. */
export function addPattern(p: Project, copy: boolean): Project {
  const clips: Record<string, Clip[]> = {};
  if (copy)
    p.tracks.forEach(
      (t) => (clips[t.id] = t.clips.map((c) => (c.kind === 'midi' ? { ...c, id: uid('c'), notes: c.notes.map((n) => ({ ...n, id: uid('n') })) } : { ...c, id: uid('c') }))),
    );
  const pat: Pattern = { id: uid('p'), name: nextPatternName(p), clips, loopStart: p.loopStart, loopEnd: p.loopEnd };
  return switchPattern({ ...p, patterns: [...p.patterns, pat] }, pat.id);
}

export function deletePattern(p: Project, id: string): Project {
  if (p.patterns.length < 2) return p;
  const idx = p.patterns.findIndex((x) => x.id === id);
  const next = id === p.activePattern ? switchPattern(p, p.patterns[idx === 0 ? 1 : idx - 1].id) : p;
  return { ...next, patterns: next.patterns.filter((x) => x.id !== id) };
}

/** Clip count of a pattern (live clips for the active one). */
export const patternClipCount = (p: Project, pat: Pattern) =>
  pat.id === p.activePattern ? p.tracks.reduce((n, t) => n + t.clips.length, 0) : Object.values(pat.clips).reduce((n, c) => n + c.length, 0);
