import { MAX_TRACKS, PPQ } from '../../modules/daw-engine';

export const BAR = PPQ * 4; // 4/4 only

/**
 * Per-note attributes (FL Studio style). pan -1..1 and cents (fine tune) default to 0.
 * rel (release), modx (filter cutoff) default to 0.5 = neutral; mody (resonance) defaults to 0.
 */
export type Note = {
  id: string; tick: number; length: number; pitch: number; vel: number;
  pan?: number; cents?: number; rel?: number; modx?: number; mody?: number;
};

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
  /** TIME LOCK: tune keeps the original length (MPC warp-style). */
  timeLock?: boolean;
  start: number;
  end: number; // -1 = end of sample
  version: number; // bumped when the pad's audio changes
  /** Note color: rainbow by pad position while the pad has a sound; none while empty. */
  color?: string;
  chop: number[]; // chop markers (slice start frames)
};

/** drum: pads + kit, trim only. sampler: pads that can chop one sample into slices. */
/** midi: no sound of its own; its notes go out to another app or device (MIDI out). */
export type TrackType = 'drum' | 'sampler' | 'synth' | 'audio' | 'midi' | 'soundfont';
/** Pad-based tracks (both use the engine's sampler instrument). */
export const hasPads = (t: { type: TrackType }) => t.type === 'drum' || t.type === 'sampler';

/** One instrument inside a SoundFont: bank, program number, name. */
export type SfPreset = { bank: number; program: number; name: string };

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
  /** SoundFont tracks: the .sf2 file (name, where it is), its presets, and the one playing. */
  sf?: { name: string; uri: string; presets: SfPreset[]; preset: number };
  /** MIDI out tracks: where the notes go (device by name, so it survives restarts); channel 0-15. */
  midi?: { device: string | null; port: number; channel: number; /** the destination app's icon (data URI) */ icon?: string };
  /** Audio tracks: record from the microphone or from what other apps play. */
  inputSource?: 'mic' | 'phone' | 'browser';
  fx: Fx;
  /** Unused: parts live in patterns. Kept for older saved data. */
  clips: Clip[];
  synth: number[];
  pads: PadState[];
  /** Older single chop (sample on pad 1). */
  chop?: ChopState;
  /** Sampler tracks: each loaded sample's chop; its slices play on pads src, src+1, … */
  chops?: ChopState[];
};

export type ChopType = 'manual' | 'threshold' | 'r4' | 'r8' | 'r16';
export type ChopState = {
  /** Pad holding the sample (= Slice 1). */
  src: number;
  name: string;
  /** Slice start frames, ascending; markers[0] is the sample's Start. Max 16. */
  markers: number[];
  /** End of the last slice (frames). */
  end: number;
  type: ChopType;
  threshold: number; // 0-100
  /** pads[0].version this chop belongs to (a new sample on pad 1 starts a new chop). */
  version: number;
  /** Kept colour for the slices (when the first pad moved on, e.g. slice 1 erased). */
  color?: string;
};

/**
 * A pattern holds a part for every track: notes for instrument tracks, audio clips (starting
 * inside the pattern) for audio tracks. The song plays patterns in order (MPC style).
 */
export type Pattern = {
  id: string;
  name: string;
  color: string;
  length: number;
  notes: Record<string, Note[]>;
  audio?: Record<string, AudioClip[]>;
  /**
   * Per-track part length (default: the pattern length). A shorter part plays once and then
   * stays silent. Notes past a part's end are kept but not played. The pattern is as long as
   * its longest part.
   */
  parts?: Record<string, number>;
  /** The selection that loops in pattern mode (default: the whole pattern). */
  loopStart?: number;
  loopEnd?: number;
};

/** The pattern's loop selection, kept inside the pattern. */
export function patternLoop(pat: Pattern): { start: number; end: number } {
  const end = Math.min(pat.length, pat.loopEnd ?? pat.length);
  const start = Math.max(0, Math.min(end - 240, pat.loopStart ?? 0));
  return { start, end };
}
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

/** Synth notes are always this green (like FL Studio's piano roll). */
export const SYNTH_NOTE_COLOR = '#7ed36b';

/** Notes on a pad with no sound are drawn in this neutral grey. */
export const EMPTY_PAD_COLOR = '#7a7a84';
export const hasSound = (p: PadState) => p.label !== '';
/** Note color for a pitch on a sampler track. */
/** A pad's colour. Slices of one sample all take the colour of their first pad (the sample's). */
export const padColor = (t: Track, pitch: number) => {
  const k = pitch - 36;
  const g = t.chops?.find((c) => k >= c.src && k < c.src + c.markers.length);
  if (g) return g.color ?? t.pads[g.src]?.color ?? RAINBOW[g.src % RAINBOW.length];
  return t.pads[k]?.color ?? EMPTY_PAD_COLOR;
};

/**
 * The 7 rainbow colors, ordered so neighbours contrast (and the last wraps to the first):
 * red, green, violet, yellow, blue, orange, indigo.
 */
export const RAINBOW = ['#ff3b30', '#34c759', '#af52de', '#ffcc00', '#2f8cff', '#ff9500', '#5856d6'];

/**
 * Tracks are colored by position with the 7 rainbow colors repeating; so are pads that have
 * a sound, by pad position
 * (A01 red ... A07 violet, A08 red again); empty pads have no color.
 */
export function syncPadColors(p: Project): Project {
  let changed = false;
  const tracks = p.tracks.map((t0, ti) => {
    // Tracks (and so their mixer strips) are colored the same way, by position.
    const tc = RAINBOW[ti % RAINBOW.length];
    const t = t0.color === tc ? t0 : { ...t0, color: tc };
    if (t !== t0) changed = true;
    if (!hasPads(t)) return t;
    let pads = t.pads;
    t.pads.forEach((pad, i) => {
      const color = hasSound(pad) ? RAINBOW[i % RAINBOW.length] : undefined;
      if (pad.color === color) return;
      if (pads === t.pads) pads = [...t.pads];
      pads[i] = { ...pad, color };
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

export const emptyPad = (): PadState => ({ label: '', gain: 1, pitch: 0, gate: false, mono: false, start: 0, end: -1, version: 0, chop: [0] });

export const TYPE_CODE: Record<TrackType, number> = { drum: 0, sampler: 0, synth: 1, audio: 2, midi: 3, soundfont: 4 };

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
  const names: Record<TrackType, string> = { drum: 'Drums', sampler: 'Sampler', synth: 'Synth', audio: 'Audio', midi: 'MIDI', soundfont: 'SoundFont' };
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
  return { id: uid('p'), name: nextPatternName(p), color: COLORS[(p.patterns.length * 3 + 2) % COLORS.length], length: from?.length ?? BAR, notes, audio, parts: from?.parts ? { ...from.parts } : undefined };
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

/** Where one track's part plays in each placement: once, from the pattern's start (a shorter
 * part does not repeat; the rest of the pattern is silent for that track). */
function partRepeats(pl: { pattern: Pattern; start: number; length: number; key: string }, trackId: string) {
  const P = Math.max(1, partLength(pl.pattern, trackId));
  return [{ start: pl.start, length: Math.min(P, pl.length), key: `${pl.key}:0` }];
}

/** Notes the engine should play for one instrument track, as clips. */
export function channelClips(p: Project, t: Track): MidiClip[] {
  const out: MidiClip[] = [];
  for (const pl of placements(p)) {
    const notes = pl.pattern.notes[t.id];
    if (!notes?.length) continue;
    for (const r of partRepeats(pl, t.id)) {
      const inPart = notes.filter((n) => n.tick < r.length);
      if (inPart.length) out.push({ id: r.key, kind: 'midi', start: r.start, length: r.length, notes: inPart });
    }
  }
  return out;
}

/** Audio clips the engine should play for one audio track (cut at the part's end). */
export function audioClips(p: Project, t: Track): AudioClip[] {
  const out: AudioClip[] = [];
  for (const pl of placements(p)) {
    for (const r of partRepeats(pl, t.id)) {
      for (const c of pl.pattern.audio?.[t.id] ?? []) {
        if (c.start >= r.length) continue;
        out.push({ ...c, id: `${c.id}:${r.key}`, start: r.start + c.start, length: Math.min(c.length, r.length - c.start) });
      }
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

/** Drops empty bars from the end of one track's part (keeps at least one bar). */
export function trimPart(pat: Pattern, trackIds: string[], trackId: string): Pattern {
  const len0 = partLength(pat, trackId);
  let len = len0;
  const notes = pat.notes[trackId] ?? [];
  const audio = pat.audio?.[trackId] ?? [];
  while (len > BAR) {
    const from = len - BAR;
    if (notes.some((n) => n.tick < len && n.tick + n.length > from) || audio.some((c) => c.start < len && c.start + c.length > from)) break;
    len -= BAR;
  }
  return len === len0 ? pat : setPartLength(pat, trackIds, trackId, len);
}

export const partLength = (pat: Pattern, trackId: string) => pat.parts?.[trackId] ?? pat.length;

/**
 * Sets one track's part length. Every other track keeps the length it had, and the pattern
 * becomes as long as its longest part. Notes are never deleted.
 */
export function setPartLength(pat: Pattern, trackIds: string[], trackId: string, len: number): Pattern {
  const parts: Record<string, number> = {};
  for (const id of trackIds) parts[id] = partLength(pat, id);
  parts[trackId] = Math.max(BAR, Math.min(64 * BAR, len));
  const length = Math.max(BAR, ...Object.values(parts));
  return { ...pat, parts, length };
}

export function mapPattern(p: Project, id: string, fn: (x: Pattern) => Pattern): Project {
  return { ...p, patterns: p.patterns.map((x) => (x.id === id ? fn(x) : x)) };
}

/** Puts a new audio clip into the pattern playing at `tick`, growing that track's part to fit. */
export function addAudioClip(p: Project, trackId: string, clip: AudioClip, tick: number): Project {
  const at = patternAt(p, tick);
  if (!at) return p;
  const c = { ...clip, start: Math.round(at.offset % partLength(at.pattern, trackId)) };
  const ids = p.tracks.map((t) => t.id);
  return mapPattern(p, at.pattern.id, (x) => {
    const withClip = { ...x, audio: { ...(x.audio ?? {}), [trackId]: [...(x.audio?.[trackId] ?? []), c] } };
    const need = Math.ceil((c.start + c.length) / BAR) * BAR;
    return need > partLength(x, trackId) ? setPartLength(withClip, ids, trackId, need) : withClip;
  });
}
