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
  /** Note color, given when the pad gets a sound (unique on its track); none while empty. */
  color?: string;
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
  /** Unused: parts live in patterns. Kept for older saved data. */
  clips: Clip[];
  synth: number[];
  pads: PadState[];
};

/**
 * A pattern holds a part for every track: notes for instrument tracks, audio clips (starting
 * inside the pattern) for audio tracks. The song plays patterns in order (MPC style).
 */
export type Pattern = { id: string; name: string; color: string; length: number; notes: Record<string, Note[]>; audio?: Record<string, AudioClip[]> };
export type SongStep = { id: string; patternId: string; repeats: number };

export type Project = {
  patterns: Pattern[];
  activePattern: string;
  song: SongStep[];
  /** true: play the song (patterns in order); false: loop the current pattern. */
  songMode: boolean;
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

/** One color per sampler pad (A01..A16), used for drum notes. */
export const PAD_COLORS = [
  '#ff5c33', '#ffcc00', '#4cd964', '#2ee6c8', '#3fb8ff', '#7c8cff', '#b07cff', '#ff6fae',
  '#ff9f43', '#c6e84a', '#33d3a0', '#5ad1ff', '#9aa6ff', '#d38bff', '#ff8aa8', '#e8c07a',
];
/** Notes on a pad with no sound are drawn in this neutral grey. */
export const EMPTY_PAD_COLOR = '#7a7a84';
export const hasSound = (p: PadState) => p.label !== '';
/** Note color for a pitch on a sampler track. */
export const padColor = (t: Track, pitch: number) => t.pads[pitch - 36]?.color ?? EMPTY_PAD_COLOR;

/**
 * Pads that have a sound get a random color no other pad on the track uses; empty pads lose
 * theirs. Returns the same project if nothing changed.
 */
export function syncPadColors(p: Project): Project {
  let changed = false;
  const tracks = p.tracks.map((t) => {
    if (t.type !== 'sampler') return t;
    const used = new Set(t.pads.filter((x) => hasSound(x) && x.color).map((x) => x.color!));
    let pads = t.pads;
    t.pads.forEach((pad, i) => {
      const want = hasSound(pad);
      if (want && !pad.color) {
        const free = PAD_COLORS.filter((c) => !used.has(c));
        const color = free.length ? free[Math.floor(Math.random() * free.length)] : PAD_COLORS[i % PAD_COLORS.length];
        used.add(color);
        if (pads === t.pads) pads = [...t.pads];
        pads[i] = { ...pad, color };
      } else if (!want && pad.color) {
        if (pads === t.pads) pads = [...t.pads];
        pads[i] = { ...pad, color: undefined };
      }
    });
    if (pads === t.pads) return t;
    changed = true;
    return { ...t, pads };
  });
  return changed ? { ...p, tracks } : p;
}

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

export const isInstrument = (t: Track) => t.type !== 'audio';

export function nextPatternName(p: Project) {
  const used = new Set(p.patterns.map((x) => x.name));
  let n = p.patterns.length + 1;
  while (used.has(`Pattern ${n}`)) n++;
  return `Pattern ${n}`;
}

export function newPattern(p: Project, from?: Pattern): Pattern {
  const notes: Record<string, Note[]> = {};
  const audio: Record<string, AudioClip[]> = {};
  if (from) {
    for (const k of Object.keys(from.notes)) notes[k] = from.notes[k].map((n) => ({ ...n, id: uid('n') }));
    for (const k of Object.keys(from.audio ?? {})) audio[k] = from.audio![k].map((c) => ({ ...c, id: uid('c') }));
  }
  return { id: uid('p'), name: nextPatternName(p), color: COLORS[(p.patterns.length * 3 + 2) % COLORS.length], length: from?.length ?? BAR, notes, audio };
}

export const activePattern = (p: Project) => p.patterns.find((x) => x.id === p.activePattern) ?? p.patterns[0];

/** The song unrolled: every repeat of every step, with its start tick. */
export type SongSlot = { step: SongStep; index: number; repeat: number; pattern: Pattern; start: number; length: number };
export function songLayout(p: Project): SongSlot[] {
  const byId = new Map(p.patterns.map((x) => [x.id, x]));
  const out: SongSlot[] = [];
  let t = 0;
  p.song.forEach((step, index) => {
    const pattern = byId.get(step.patternId);
    if (!pattern) return;
    for (let r = 0; r < step.repeats; r++) {
      out.push({ step, index, repeat: r, pattern, start: t, length: pattern.length });
      t += pattern.length;
    }
  });
  return out;
}
export const songLength = (p: Project) => songLayout(p).reduce((n, s) => n + s.length, 0);

/** Where pattern parts sit on the engine timeline: the current pattern at 0, or the song. */
function placements(p: Project): { pattern: Pattern; start: number; length: number; key: string }[] {
  if (!p.songMode) {
    const pat = activePattern(p);
    return pat ? [{ pattern: pat, start: 0, length: pat.length, key: pat.id }] : [];
  }
  return songLayout(p).map((s) => ({ pattern: s.pattern, start: s.start, length: s.length, key: `${s.step.id}:${s.repeat}` }));
}

/** Notes the engine should play for one instrument track, as clips. */
export function channelClips(p: Project, t: Track): MidiClip[] {
  const out: MidiClip[] = [];
  for (const pl of placements(p)) {
    const notes = pl.pattern.notes[t.id];
    if (notes?.length) out.push({ id: pl.key, kind: 'midi', start: pl.start, length: pl.length, notes: notes.filter((n) => n.tick < pl.length) });
  }
  return out;
}

/** Audio clips the engine should play for one audio track (cut at the pattern's end). */
export function audioClips(p: Project, t: Track): AudioClip[] {
  const out: AudioClip[] = [];
  for (const pl of placements(p)) {
    for (const c of pl.pattern.audio?.[t.id] ?? []) {
      if (c.start >= pl.length) continue;
      out.push({ ...c, start: pl.start + c.start, length: Math.min(c.length, pl.length - c.start) });
    }
  }
  return out;
}

/** The pattern playing at an absolute tick, and where in it. */
export function patternAt(p: Project, tick: number): { pattern: Pattern; offset: number } | null {
  if (!p.songMode) {
    const pat = activePattern(p);
    return pat ? { pattern: pat, offset: Math.max(0, tick) % pat.length } : null;
  }
  const slot = songLayout(p).find((s) => tick >= s.start && tick < s.start + s.length);
  if (slot) return { pattern: slot.pattern, offset: tick - slot.start };
  const pat = activePattern(p);
  return pat ? { pattern: pat, offset: 0 } : null;
}

/** Drops empty bars from the end of a pattern (keeps at least one bar). */
export function trimPattern(pat: Pattern): Pattern {
  let length = pat.length;
  const allNotes = Object.values(pat.notes).flat();
  const allAudio = Object.values(pat.audio ?? {}).flat();
  while (length > BAR) {
    const from = length - BAR;
    if (allNotes.some((n) => n.tick < length && n.tick + n.length > from) || allAudio.some((c) => c.start < length && c.start + c.length > from)) break;
    length -= BAR;
  }
  return length === pat.length ? pat : { ...pat, length };
}

export function mapPattern(p: Project, id: string, fn: (x: Pattern) => Pattern): Project {
  return { ...p, patterns: p.patterns.map((x) => (x.id === id ? fn(x) : x)) };
}

/** Puts a new audio clip into the pattern playing at `tick`, growing the pattern to fit it. */
export function addAudioClip(p: Project, trackId: string, clip: AudioClip, tick: number): Project {
  const at = patternAt(p, tick);
  if (!at) return p;
  const c = { ...clip, start: Math.round(at.offset) };
  return mapPattern(p, at.pattern.id, (x) => ({
    ...x,
    length: Math.min(64 * BAR, Math.max(x.length, Math.ceil((c.start + c.length) / BAR) * BAR)),
    audio: { ...(x.audio ?? {}), [trackId]: [...(x.audio?.[trackId] ?? []), c] },
  }));
}
