import type { ViewProps } from 'react-native';

export const PPQ = 960; // ticks per quarter note
export const PAD_BASE_NOTE = 36; // sampler pad i plays MIDI note 36 + i
export const MAX_TRACKS = 16;

export const INSTRUMENT = { sampler: 0, synth: 1, audio: 2 } as const;

export type EngineInfo = {
  running: boolean;
  sampleRate: number;
  framesPerBurst: number;
  bufferSizeFrames: number;
  api: 'AAudio' | 'OpenSL ES' | 'Web Audio';
  exclusive: boolean;
  /** Estimated output latency in ms (-1 if unknown). */
  outputLatencyMs: number;
  xruns: number;
  activeVoices: number;
};

export type TransportState = { playing: boolean; recording: boolean; tick: number };

export type LoadResult = { frames: number; sampleRate: number; durationMs: number };

export type RecordResult = {
  audio: { assetId: number; startTick: number; frames: number; sampleRate: number } | null;
  startTick: number;
  /** Flat [slot, pitch, velocity, tick, on(1/0)] * n */
  notes: number[];
};

/** A MIDI destination: another app's synth (virtual), or a USB / Bluetooth device. */
export type MidiDevice = { name: string; ports: string[]; kind: 'virtual' | 'usb' | 'bluetooth' | 'other'; /** the app's icon (data URI), virtual devices only */ icon?: string };

/** A loaded SoundFont: its presets, and where the file now lives (kept by the app, so it loads again next time). */
export type SoundFontInfo = { presets: { bank: number; program: number; name: string }[]; uri: string };

/** A MIDI controller the app can play from. */
export type MidiInput = { name: string; kind: 'usb' | 'bluetooth' | 'virtual' | 'other'; enabled: boolean };

export type RecordSource = 'none' | 'mic' | 'phone';

export type AssetInfo = { assetId: number; frames: number; sampleRate: number };

/** Same API on Android (C++ engine) and web (Web Audio stand-in). */
export interface DawApi {
  start(): Promise<EngineInfo>;
  getInfo(): EngineInfo;

  // arrangement (see src/daw/serialize.ts for the song layout)
  setSong(data: number[]): void;
  setTrackInstrument(slot: number, type: number): void;
  setSynthParams(slot: number, values: number[]): void;

  /** SoundFont tracks: loads a .sf2 / .sf3 into the slot; returns its presets. */
  loadSoundFont?(slot: number, uri: string): Promise<SoundFontInfo>;
  /** Which of the loaded SoundFont's presets (index in its list) the slot plays. */
  setSoundFontPreset?(slot: number, index: number): void;

  // MIDI out tracks (Android build only): apps / devices that take MIDI in, and where a track's notes go.
  midiDevices?(): MidiDevice[];
  /** Diagnostics: MIDI supported, and every device Android sees (with its port counts). */
  midiStatus?(): { supported: boolean; all: string[] };
  // MIDI controllers (keyboards, pads) in: their notes play the target slot (the selected track).
  midiInputs?(): MidiInput[];
  setMidiInputEnabled?(name: string, on: boolean): void;
  setMidiInputTarget?(slot: number): void;
  /** Bluetooth LE MIDI: looks for nearby devices for a few seconds (asks for the Bluetooth permission). */
  scanBluetoothMidi?(): Promise<{ address: string; name: string }[]>;
  connectBluetoothMidi?(address: string): Promise<boolean>;
  /** device null = nowhere; channel 0-15. */
  setMidiOut?(slot: number, device: string | null, port: number, channel: number): void;

  // sampler plugin
  loadDefaultKit(slot: number): Promise<string[]>;
  loadSample(slot: number, pad: number, uri: string): Promise<LoadResult>;
  clearPad(slot: number, pad: number): void;
  copyPad(slot: number, src: number, dst: number): void;
  /** end -1 = to the end of the sample */
  setPadParams(slot: number, pad: number, gain: number, pitch: number, gate: boolean, mono: boolean, start: number, end: number): void;
  /** TIME LOCK: tune changes pitch only; the pad keeps its length (time-stretched copy). */
  setPadTimeLock(slot: number, pad: number, on: boolean): void;
  previewRegion(slot: number, pad: number, start: number, end: number): void;
  getSampleInfo(slot: number, pad: number): { frames: number; sampleRate: number };
  getPeaks(slot: number, pad: number, start: number, end: number, buckets: number): number[];

  // live playing (recorded while recording)
  noteOn(slot: number, pitch: number, velocity: number): void;
  noteOff(slot: number, pitch: number): void;
  /** noteOn with per-note pan (-1..1) and fine tune in cents. */
  previewNote(slot: number, pitch: number, velocity: number, pan: number, cents: number): void;
  allNotesOff(): void;
  /** Notes the sequencer is playing on a slot right now (pads and keys light for them). */
  soundingNotes?(slot: number): number[];

  // transport
  play(): void;
  stop(): void;
  setPosition(tick: number): void;
  setMetronome(on: boolean): void;
  getTransport(): TransportState;
  requestMicPermission(): Promise<{ granted: boolean }>;
  /** Phone audio: asks for the mic permission + Android's screen-capture consent (each recording). */
  requestPhoneAudio(): Promise<{ granted: boolean; reason?: string }>;
  /** 'none' records MIDI only; 'mic' or 'phone' also records audio. Starts the transport. */
  startRecording(source: RecordSource): Promise<void>;
  stopRecording(): Promise<RecordResult>;

  // audio clips
  importAudio(uri: string): Promise<AssetInfo>;
  getAssetPeaks(assetId: number, start: number, end: number, buckets: number): number[];
}

export type PadGridProps = ViewProps & {
  slot: number;
  /** 16 labels, index = pad (0 = bottom-left). Empty string = empty pad. */
  labels: string[];
  selectedPad?: number;
  haptics?: boolean;
  onPadDown?: (event: { nativeEvent: { pad: number } }) => void;
  /** Pad light colors ("#rrggbb", "" none) and modes (see padLights.ts), per pad. */
  lightColors?: string[];
  lightModes?: number[];
  /** Status badge per pad (top right): '' | 'sample' | 'kit' | 'slice:N'. */
  badges?: string[];
  /** Touches only send events; JS decides what plays (Chop Mode). */
  muted?: boolean;
  /** The last finger left the pad (sent after the note-off). */
  onPadUp?: (event: { nativeEvent: { pad: number } }) => void;
};

export type KeyboardProps = ViewProps & {
  slot: number;
  /** Lowest C shown (MIDI note). */
  baseNote: number;
  octaves?: number;
  /** Scale: 12 entries (pitch classes C … B), 1 = in the scale. Empty = off. Keys outside are dimmed and silent. */
  scale?: number[];
  /** Chord: semitone intervals played from the key (e.g. [0, 4, 7]). Empty = single notes. */
  chord?: number[];
  /** With a scale: number of notes stacked in thirds of the scale (3 = triad, 4 = 7th). 0 = off. */
  chordSteps?: number;
  /** Strum: ms between a chord's notes (low to high). 0 = all at once. */
  strum?: number;
  /** Arpeggiator: 0 off, 1 up, 2 down, 3 up-down, 4 random, 5 as played. */
  arp?: number;
  /** Arpeggiator step length in ms (from the tempo and the rate). */
  arpStep?: number;
  /** Arpeggiator range in octaves (1–3). */
  arpOctaves?: number;
  /** Notes lit from outside (e.g. a progression pad being played). */
  lit?: number[];
  /** Notes held from outside (a progression pad): played like a key, through the strum and the arpeggiator. */
  hold?: number[];
  /** The notes the fingers hold now (after Scale / Chord), each time they change. */
  onNotes?: (event: { nativeEvent: { notes: number[] } }) => void;
  /** A label per pitch class (12 entries, C … B; '' = none), shown on every key of that note (e.g. the progression's I, V, vi). */
  marks?: string[];
  /** Rows of keys (portrait: 2), each `octaves` wide, the higher ones on top. */
  rows?: number;
  /** Custom arpeggiator pattern (mode 6): per step, which held note plays (0 = lowest, counting up through the octaves); -1 = rest. */
  arpPattern?: number[];
};

/** Semitones within an octave → scale steps (for scale-aware chords). */
const SEMI_TO_STEP = [0, 1, 1, 2, 2, 3, 4, 4, 4, 5, 6, 6];

/** The notes one key plays (scale / chord), or null when the key is outside the scale. */
export function keyNotes(note: number, scale?: number[], chord?: number[], chordSteps = 0): number[] | null {
  const on = !!scale && scale.length === 12 && scale.some((v) => v);
  if (on && !scale![((note % 12) + 12) % 12]) return null;
  if (on && chordSteps > 1) {
    const out: number[] = [];
    let k = 0;
    for (let p = note; p < 128 && out.length < chordSteps; p++) {
      if (!scale![p % 12]) continue;
      if (k % 2 === 0) out.push(p);
      k++;
    }
    return out;
  }
  if (chord && chord.length) {
    if (!on) return chord.map((i) => note + i).filter((n) => n >= 0 && n < 128);
    // Scale-aware chords (as in Ableton Live / Logic): with a scale, each chord interval becomes a
    // scale step (3rd → 2 steps, 5th → 4, 7th → 6, 9th → 8 …), so the chord stays in the key.
    const inKey: number[] = [];
    for (let p = note; p < 128 && inKey.length < 24; p++) if (scale![p % 12]) inKey.push(p);
    const steps = chord.map((i) => SEMI_TO_STEP[((i % 12) + 12) % 12] + Math.floor(i / 12) * 7);
    const notes = steps.map((k) => inKey[k]).filter((n) => n !== undefined);
    return notes.filter((n, i) => notes.indexOf(n) === i);
  }
  return [note];
}

/** In the scale (or no scale set). */
export const inScale = (note: number, scale?: number[]) => !scale || scale.length !== 12 || !scale.some((v) => v) || !!scale[((note % 12) + 12) % 12];

/**
 * The key that lights for a note: itself when the keyboard has it, else the key with the same
 * name in the top row (notes above or below what is shown).
 */
export function shownKey(n: number, baseNote: number, octaves: number, rows: number) {
  const max = baseNote + rows * octaves * 12;
  if (n >= baseNote && n <= max) return n;
  const topBase = baseNote + (rows - 1) * octaves * 12;
  return topBase + ((((n - topBase) % 12) + 12) % 12);
}
