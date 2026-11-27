import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import { Daw, TransportState } from '../../modules/daw-engine';
import { BAR, hasPads, markSlotUsed, newTrack, Project, syncPadColors, Track, TYPE_CODE } from './model';
import { serialize } from './serialize';
import { SYNTH_DEFAULT, SYNTH_PRESETS } from './synth';

export const KIT_NAMES = ['Kick', 'Snare', 'Hat', 'Open Hat', 'Clap', 'Low Tom', 'Hi Tom', 'Rim'];

// ------------------------------------------------------------------------------------------------
// Transport polling: one rAF loop; components subscribe instead of re-rendering the whole app.
// ------------------------------------------------------------------------------------------------

type Listener = (t: TransportState) => void;
const listeners = new Set<Listener>();
let last: TransportState = { playing: false, recording: false, tick: 0 };
let loopRunning = false;

function pollLoop() {
  if (!loopRunning) return;
  try {
    last = Daw.getTransport();
    listeners.forEach((l) => l(last));
  } catch {}
  requestAnimationFrame(pollLoop);
}

export function useTransportListener(fn: Listener) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const l: Listener = (t) => ref.current(t);
    listeners.add(l);
    if (!loopRunning) {
      loopRunning = true;
      requestAnimationFrame(pollLoop);
    }
    return () => {
      listeners.delete(l);
    };
  }, []);
}

/** Transport state at a low re-render rate (only when playing/recording flags or the bar change). */
export function useTransport(): TransportState {
  const [t, setT] = useState(last);
  useTransportListener((n) => {
    setT((prev) =>
      prev.playing !== n.playing || prev.recording !== n.recording || Math.floor(prev.tick / (BAR / 16)) !== Math.floor(n.tick / (BAR / 16))
        ? n
        : prev,
    );
  });
  return t;
}

export const getTransportNow = () => last;

// ------------------------------------------------------------------------------------------------
// Project store with undo/redo
// ------------------------------------------------------------------------------------------------

type Store = {
  project: Project;
  /** Replace the project. record=false for intermediate drag states (call endGesture after). */
  update: (fn: (p: Project) => Project, record?: boolean) => void;
  beginGesture: () => void;
  endGesture: () => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  selectedTrackId: string | null;
  selectTrack: (id: string | null) => void;
  selectedClipId: string | null;
  selectClip: (id: string | null) => void;
  updateTrack: (id: string, fn: (t: Track) => Track, record?: boolean) => void;
};

const Ctx = createContext<Store | null>(null);
export const useStore = () => {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore outside provider');
  return s;
};

function initialProject(): Project {
  const p: Project = { patterns: [], activePattern: 'p1', song: [{ id: 's1', patternId: 'p1', repeats: 1 }], songMode: false, bpm: 110, loopOn: true, loopStart: 0, loopEnd: BAR * 4, masterVolume: 0.9, metronome: false, quantizeRecording: true, tracks: [] };
  const drums = newTrack(p, 'drum', SYNTH_DEFAULT)!;
  markSlotUsed(drums.slot);
  KIT_NAMES.forEach((label, i) => (drums.pads[i] = { ...drums.pads[i], label, version: 1 }));
  p.tracks.push(drums);
  const synth = newTrack(p, 'synth', SYNTH_PRESETS.find((x) => x.name === 'Bass')!.values)!;
  synth.name = 'Bass';
  markSlotUsed(synth.slot);
  p.tracks.push(synth);
  // A starter beat and bass line so Play does something straight away.
  const kick = [0, 4, 8, 12].map((s) => ({ s, p: 36 }));
  const snare = [4, 12].map((s) => ({ s, p: 37 }));
  const hat = [0, 2, 4, 6, 8, 10, 12, 14].map((s) => ({ s, p: 38 }));
  const step = BAR / 16;
  const drumNotes = [0, 1].flatMap((bar) =>
      [...kick, ...snare, ...hat].map((n, i) => ({ id: `d${bar}-${i}`, tick: bar * BAR + n.s * step, length: step, pitch: n.p, vel: n.p === 38 ? 0.6 : 0.95 })),
  );
  const bassLine = [36, 36, 48, 36, 39, 36, 43, 41];
  const bassNotes = bassLine.map((pitch, i) => ({ id: `b${i}`, tick: i * BAR * 0.25, length: BAR * 0.2, pitch, vel: 0.85 }));
  p.patterns.push({ id: 'p1', name: 'Pattern 1', color: '#4cd964', length: BAR * 2, notes: { [drums.id]: drumNotes, [synth.id]: bassNotes } });
  return p;
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [project, setProject] = useState<Project>(() => syncPadColors(initialProject()));
  const projectRef = useRef(project);
  const past = useRef<Project[]>([]);
  const future = useRef<Project[]>([]);
  const gestureStart = useRef<Project | null>(null);
  const [, force] = useState(0);
  const [selectedTrackId, selectTrack] = useState<string | null>(() => project.tracks[0]?.id ?? null);
  const [selectedClipId, selectClip] = useState<string | null>(null);

  const set = useCallback((next: Project) => {
    projectRef.current = next;
    setProject(next);
  }, []);

  const update = useCallback(
    (fn: (p: Project) => Project, record = true) => {
      const prev = projectRef.current;
      const raw = fn(prev);
      if (raw === prev) return;
      const next = syncPadColors(raw);
      if (record && !gestureStart.current) {
        past.current.push(prev);
        if (past.current.length > 100) past.current.shift();
        future.current = [];
      }
      set(next);
    },
    [set],
  );

  const beginGesture = useCallback(() => {
    gestureStart.current = projectRef.current;
  }, []);
  const endGesture = useCallback(() => {
    const start = gestureStart.current;
    gestureStart.current = null;
    if (start && start !== projectRef.current) {
      past.current.push(start);
      future.current = [];
      force((n) => n + 1);
    }
  }, []);

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.push(projectRef.current);
    set(prev);
  }, [set]);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    past.current.push(projectRef.current);
    set(next);
  }, [set]);

  const updateTrack = useCallback(
    (id: string, fn: (t: Track) => Track, record = true) =>
      update((p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? fn(t) : t)) }), record),
    [update],
  );

  useEngineSync(project);
  // MIDI controllers play the selected track (an audio track: nothing).
  const midiSlot = project.tracks.find((t) => t.id === selectedTrackId && t.type !== 'audio')?.slot ?? -1;
  useEffect(() => {
    Daw.setMidiInputTarget?.(midiSlot);
  }, [midiSlot]);

  const value = useMemo<Store>(
    () => ({
      project,
      update,
      beginGesture,
      endGesture,
      undo,
      redo,
      canUndo: past.current.length > 0,
      canRedo: future.current.length > 0,
      selectedTrackId,
      selectTrack,
      selectedClipId,
      selectClip,
      updateTrack,
    }),
    [project, update, beginGesture, endGesture, undo, redo, selectedTrackId, selectedClipId, updateTrack],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

// ------------------------------------------------------------------------------------------------
// Engine sync: pushes only what changed (instruments, synth/pad params, song, metronome).
// ------------------------------------------------------------------------------------------------

/** SoundFont file loaded in each engine slot (so a track's file is loaded once). */
export const sfLoaded = new Map<number, string>();

function useEngineSync(project: Project) {
  const prev = useRef<{ types: Map<number, number>; tracks: Map<number, Track>; song: Project | null; metronome?: boolean }>({
    types: new Map(),
    tracks: new Map(),
    song: null,
  });
  const kitLoaded = useRef(new Set<number>());

  useEffect(() => {
    const st = prev.current;
    for (const t of project.tracks) {
      const code = TYPE_CODE[t.type];
      if (st.types.get(t.slot) !== code) {
        Daw.setTrackInstrument(t.slot, code);
        sfLoaded.delete(t.slot);
        st.types.set(t.slot, code);
        st.tracks.delete(t.slot);
        markSlotUsed(t.slot);
        if (hasPads(t) && !kitLoaded.current.has(t.slot) && t.pads.some((p) => p.label)) {
          // Restore the starter kit for the initial drum track.
          kitLoaded.current.add(t.slot);
          void Daw.loadDefaultKit(t.slot);
        }
      }
      const old = st.tracks.get(t.slot);
      if (t.type === 'synth' && old?.synth !== t.synth) Daw.setSynthParams(t.slot, t.synth);
      if (t.type === 'soundfont' && t.sf) {
        const { uri, preset } = t.sf;
        if (sfLoaded.get(t.slot) !== uri) {
          // Load the track's file (app start, undo, a replaced instrument), then its preset.
          sfLoaded.set(t.slot, uri);
          Daw.loadSoundFont?.(t.slot, uri).then(() => Daw.setSoundFontPreset?.(t.slot, preset)).catch(() => sfLoaded.delete(t.slot));
        } else if (old?.sf?.preset !== preset || old?.sf?.uri !== uri) Daw.setSoundFontPreset?.(t.slot, preset);
      }
      if (t.midi !== old?.midi || t.type !== old?.type) {
        const m = t.type === 'midi' ? t.midi : undefined;
        Daw.setMidiOut?.(t.slot, m?.device ?? null, m?.port ?? 0, m?.channel ?? 0);
      }
      if (hasPads(t)) {
        t.pads.forEach((p, i) => {
          if (old?.pads[i] !== p) {
            if (!!old?.pads[i]?.timeLock !== !!p.timeLock || !old) Daw.setPadTimeLock?.(t.slot, i, !!p.timeLock);
            Daw.setPadParams(t.slot, i, p.gain, p.pitch, p.gate, p.mono, p.start, p.end);
          }
        });
      }
      st.tracks.set(t.slot, t);
    }
    if (st.song !== project) {
      Daw.setSong(serialize(project));
      st.song = project;
    }
    if (st.metronome !== project.metronome) {
      Daw.setMetronome(project.metronome);
      st.metronome = project.metronome;
    }
  }, [project]);
}
