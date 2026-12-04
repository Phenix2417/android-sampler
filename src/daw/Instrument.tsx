import { A, themed } from '../theme';
import * as DocumentPicker from 'expo-document-picker';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import React from 'react';
import Svg, { Rect, Text as SvgText } from 'react-native-svg';
import { Image, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { onGamepadAction } from './gamepad';

import { Daw, IS_EXPO_GO, Keyboard, keyNotes, MidiDevice, PAD_BASE_NOTE, PadGrid, useEngineCacheVersion } from '../../modules/daw-engine';
import { detectTransients } from '../chop';
import { Button, C, ICON_INLINE, ICON_SIZE, Knob, Slider, ui } from '../ui';
import { useTouchZone } from './touchZones';
import { sfLoaded } from './store';
import { Waveform } from '../Waveform';
import { addAudioClip, noteName, hasPads, AudioClip, ChopState, ChopType, emptyPad, framesToTicks, PadState, RAINBOW, Track, uid } from './model';
import { LIGHT_BRIGHT, LIGHT_DIM, LIGHT_NEXT, LIGHT_OFF } from '../../modules/daw-engine/padLights';
import { getTransportNow, KIT_NAMES, useStore } from './store';
import { SYNTH_DEFAULT, SYNTH_PARAMS, SYNTH_PRESETS, WAVE_NAMES } from './synth';
import { notify, onTransportStop } from './Transport';
import { HelpArea, HelpPressable, useHelp } from './help';
import { openWebRecorder } from './WebRecorder';

/**
 * What the control surface shows: 'pads' (function buttons and the pads) or 'sample' (the
 * screen, its tools and the touch strip). The panel stays mounted when this changes, so the
 * selected pad carries over. 'all' shows everything (one page).
 */
export type PanelMode = 'all' | 'pads' | 'sample';
/** Waveform height on the sample screen (portrait); an empty pad's screen is the same size. */
const SCREEN_H = 84;
/** Selected pad / sample / slice per track, kept across the pads view and the edit page. */
const remembered = new Map<string, unknown>();
const sharedSubs = new Map<string, Set<() => void>>();
/**
 * State shared by every panel showing the same track (the sample screen on top and the pads
 * below), and kept when a panel closes: selected pad, slice, playhead, …
 */
/** Sets a shared value from outside a panel (the game controller moves the selected pad). */
export function setShared<T>(key: string, fn: (prev: T | undefined) => T) {
  const next = fn(remembered.get(key) as T | undefined);
  remembered.set(key, next);
  sharedSubs.get(key)?.forEach((f) => f());
}
export const getShared = <T,>(key: string) => remembered.get(key) as T | undefined;
function useShared<T>(key: string, init: T): [T, (v: T | ((prev: T) => T)) => void] {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    let subs = sharedSubs.get(key);
    if (!subs) sharedSubs.set(key, (subs = new Set()));
    subs.add(force);
    return () => void subs!.delete(force);
  }, [key]);
  const value = (remembered.has(key) ? remembered.get(key) : init) as T;
  const set = useCallback(
    (v: T | ((prev: T) => T)) => {
      const prev = (remembered.has(key) ? remembered.get(key) : init) as T;
      const next = typeof v === 'function' ? (v as (p: T) => T)(prev) : v;
      if (Object.is(next, prev)) return;
      remembered.set(key, next);
      sharedSubs.get(key)?.forEach((f) => f());
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return [value, set];
}
/** Pad grid height in the split view (portrait); the edit page uses it so the pads don't move. */
let splitPadH = 0;
/** Edit page in portrait: function buttons and pads sit exactly where they are in the split. */
const useFixedPads = (mode: PanelMode, landscape: boolean) => mode === 'all' && !landscape && splitPadH > 0;
/** Pages the top half can show for the instrument: its sound (sample screen / knobs), or the keyboard's Scale / Chord / Arp settings. */
export type InstrumentPage = 'sound' | 'scale' | 'chord' | 'arp' | 'prog';
const ModeCtx = React.createContext<{ mode: PanelMode; toggle?: (page?: InstrumentPage) => void; editing: boolean; page: InstrumentPage | null }>({ mode: 'all', editing: false, page: null });
const usePanelPage = () => React.useContext(ModeCtx).page;
const usePanelMode = () => React.useContext(ModeCtx).mode;
/** The Edit (waveform / knob) button: opens or closes the full-screen edit page. */
const usePanelToggle = () => React.useContext(ModeCtx).toggle;
const usePanelEditing = () => React.useContext(ModeCtx).editing;

/**
 * split: the control surface (function buttons and pads only). editing: the full-screen edit
 * page (sample screen, tools, strip and pads), opened by the Edit button. onToggleEdit opens /
 * closes it.
 */
export function InstrumentPanel({ split = false, screen = false, page = null, onToggleEdit }: { split?: boolean; screen?: boolean; page?: InstrumentPage | null; onToggleEdit?: (page?: InstrumentPage) => void }) {
  const editing = page !== null;
  const mode: PanelMode = screen ? 'sample' : split ? 'pads' : 'all';
  const toggle = onToggleEdit;
  const { project, selectedTrackId } = useStore();
  const track = project.tracks.find((t) => t.id === selectedTrackId);
  if (!track) return <Text style={styles.empty}>Select a track on the Tracks tab.</Text>;
  return (
    <ModeCtx.Provider value={{ mode, toggle, editing, page }}>
    <View style={{ flex: 1 }}>
      {mode !== 'pads' ? <View style={styles.title}>
        <View style={[styles.dot, { backgroundColor: track.color }]} />
        <Text style={styles.titleText}>{track.name}</Text>
        <Text style={ui.dim}>{track.type === 'drum' ? 'Drums' : track.type === 'sampler' ? 'Sampler' : track.type === 'synth' ? 'Synth' : track.type === 'midi' ? 'MIDI out' : track.type === 'soundfont' ? 'SoundFont' : 'Audio track'}</Text>
      </View> : null}
      {hasPads(track) ? <SamplerPanel track={track} /> : track.type === 'synth' || track.type === 'midi' || track.type === 'soundfont' ? <SynthPanel track={track} /> : <AudioPanel track={track} />}
    </View>
    </ModeCtx.Provider>
  );
}

// ------------------------------------------------------------------------------------------------
// Sampler
// ------------------------------------------------------------------------------------------------

function SamplerPanel({ track }: { track: Track }) {
  const mode = usePanelMode();
  const toggle = usePanelToggle();
  const editingPage = usePanelEditing();
  const { updateTrack, beginGesture, endGesture } = useStore();
  // The selected pad is kept per track, so the pads and the edit page show the same one.
  const [selected, setSelected] = useShared(`${track.id}:pad`, 0);
  const [loading, setLoading] = useState(false);
  const screenHelp = useHelp('Screen');
  const padsHelp = useHelp('Pads');
  const pad = track.pads[selected];
  const setPad = (i: number, patch: Partial<PadState>, record = true) =>
    updateTrack(track.id, (t) => ({ ...t, pads: t.pads.map((p, k) => (k === i ? { ...p, ...patch } : p)) }), record);

  const load = async () => {
    const r = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
    if (r.canceled) return;
    const asset = r.assets[0];
    const target = selected;
    setLoading(true);
    try {
      await Daw.loadSample(track.slot, target, asset.uri);
      setPad(target, { label: asset.name.replace(/\.[^.]+$/, ''), start: 0, end: -1, chop: [0], version: pad.version + 1 });
    } catch (e) {
      notify('Could not load sample', String(e));
    } finally {
      setLoading(false);
    }
  };

  const loadKit = async () => {
    const names = await Daw.loadDefaultKit(track.slot);
    updateTrack(track.id, (t) => ({ ...t, pads: t.pads.map((p, i) => (names[i] ? { ...p, label: names[i] ?? KIT_NAMES[i], start: 0, end: -1, chop: [0], version: p.version + 1 } : p)) }));
  };
  const hasSample = pad.label !== '';
  const cacheVersion = useEngineCacheVersion();
  const info0 = useMemo(() => Daw.getSampleInfo(track.slot, selected), [track.slot, selected, pad.version, cacheVersion]);
  // While a pad's info is still on its way (Expo Go), keep showing the last screen: no flash.
  const lastInfo = useRef(info0);
  if (info0.frames || !pad.label) lastInfo.current = info0;
  const info = lastInfo.current;
  const frames = info.frames;
  const sr = info.sampleRate || 48000;
  const start = Math.min(pad.start, Math.max(0, frames - 1));
  const end = pad.end < 0 || pad.end > frames ? frames : pad.end;

  // Touch strip (MPC style): it sets whichever knob you touched last; with ZOOM on, it zooms
  // the waveform instead. The waveform view is kept per pad and reset when the sample changes.
  const [focus, setFocus] = useState<'level' | 'tune' | 'start' | 'end' | 'zoom'>('start');
  const base = useRef({ level: 1, tune: 0, start: 0, end: 0, vs: 0, ve: 0 }); // values when a strip slide began
  const [view, setView] = useState<{ s: number; e: number }>({ s: 0, e: 0 });
  useEffect(() => setView({ s: 0, e: frames }), [selected, pad.version, frames]);
  const vs = Math.max(0, Math.min(view.s, frames));
  const ve = view.e > vs ? Math.min(view.e, frames) : frames;
  const zoomBy = (f: number, from?: { s: number; e: number }) => {
    if (!frames) return;
    // Zoom around the marker being edited (End when End is focused, else Start).
    const anchor = focus === 'end' ? end : start;
    const v0 = from ? from.s : vs;
    const v1 = from ? from.e : ve;
    const span = Math.max(256, Math.min(frames, (v1 - v0) / f));
    let s0 = anchor - ((anchor - v0) / (v1 - v0)) * span;
    s0 = Math.max(0, Math.min(frames - span, s0));
    setView({ s: s0, e: s0 + span });
  };
  const fmt = (f: number) => {
    const ms = (f / sr) * 1000;
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
  };

  // Playhead on the screen: runs through the pad's region when the pad is hit.
  // Where the playhead rests: it stays where the last play stopped (per pad), else on Start.
  const [playhead, setPlayhead] = useShared<number | undefined>(`${track.id}:head`, undefined);
  const [tuneX, setTuneX] = useState(132); // Tune icon's x, to put TIME LOCK under it
  const [rest, setRest] = useShared<{ pad: number; frame: number } | null>(`${track.id}:rest`, null);
  const anim = useRef<{ raf: number; t0: number } | null>(null);
  const playing = useRef<{ pad: number; frame: number } | null>(null);
  const stopPlayhead = () => {
    if (anim.current?.raf) cancelAnimationFrame(anim.current.raf);
    anim.current = null;
    playing.current = null;
    setPlayhead(undefined);
    setRest(null); // rests on Start (hidden there)
  };
  const previewing = useRef(false);
  previewing.current = playhead !== undefined;
  useEffect(
    () =>
      onTransportStop(() => {
        const was = previewing.current;
        if (anim.current?.raf) cancelAnimationFrame(anim.current.raf);
        anim.current = null;
        playing.current = null;
        setPlayhead(undefined);
        return was;
      }),
    [],
  );
  const runPlayhead = (p: number) => {
    const ps = track.pads[p];
    if (!ps.label || anim.current?.raf) cancelAnimationFrame(anim.current?.raf ?? 0);
    playing.current = null;
    if (!ps.label) return;
    const inf = Daw.getSampleInfo(track.slot, p);
    if (!inf.frames) return;
    const s0 = Math.min(ps.start, inf.frames - 1);
    const e0 = ps.end < 0 || ps.end > inf.frames ? inf.frames : ps.end;
    const rate = (inf.sampleRate || 48000) * (ps.timeLock ? 1 : Math.pow(2, ps.pitch / 12)); // TIME LOCK keeps the length
    const t0 = Date.now();
    const tick = () => {
      const f = s0 + ((Date.now() - t0) / 1000) * rate;
      if (f >= e0) {
        playing.current = null;
        setPlayhead(undefined);
        setRest({ pad: p, frame: e0 });
        anim.current = null;
        return;
      }
      setPlayhead(f);
      playing.current = { pad: p, frame: f };
      anim.current = { raf: requestAnimationFrame(tick), t0 };
    };
    tick();
  };

  // Landscape: controls on the left, pads on the right (like an MPC on its side).
  // Everything fits on one screen: the pads take whatever space is left, as a square.
  const { width: winW, height: winH } = useWindowDimensions();
  const landscape = winW > winH;
  const [padArea, setPadArea] = useState({ w: 0, h: 0 });
  // The pads fill the space left (wider than tall is fine, up to 1.6 : 1).
  const padSize = Math.max(0, Math.min(padArea.w, padArea.h));
  const padW = padArea.w;
  const fixedPads = useFixedPads(mode, landscape);
  // Edit (top half): the screen fills the space, and the waveform with it.
  const fillScreen = mode === 'sample' && !landscape;
  const [screenH, setScreenH] = useState(0);
  const waveH = landscape ? 52 : fillScreen && screenH ? Math.max(SCREEN_H, screenH - 72) : SCREEN_H;
  const pads = (
    <PadGrid
      slot={track.slot}
      style={{ width: mode === 'all' && !fixedPads ? padSize : padW, height: mode === 'all' && !fixedPads ? padSize : padArea.h, alignSelf: 'center' }}
      labels={track.pads.map((p) => p.label)}
      selectedPad={selected}
      // Sampler: pads with a sound glow in their color (MPC Sample), empty pads are dark.
      lightColors={track.type === 'sampler' ? track.pads.map((p) => p.color ?? '') : undefined}
      lightModes={track.type === 'sampler' ? track.pads.map((p) => (p.label ? LIGHT_DIM : LIGHT_OFF)) : undefined}
      // Status badge: a built-in kit sound or a loaded sample.
      badges={track.pads.map((p) => (!p.label ? '' : (KIT_NAMES as readonly string[]).includes(p.label) ? 'kit' : 'sample'))}
      onPadDown={(e) => {
        const p = e.nativeEvent.pad;
        setSelected(p);
        runPlayhead(p);
      }}
      onPadUp={(e) => {
        // NOTE ON: the sound stops on release, so the playhead goes back to Start.
        if (track.pads[e.nativeEvent.pad]?.gate) stopPlayhead();
      }}
    />
  );

  // Sampler tracks: one page for the sample and its slices (no separate chop mode).
  if (track.type === 'sampler') return <ChopPanel track={track} landscape={landscape} />;

  return (
    <View style={[styles.mpc, landscape && mode === 'all' && styles.mpcLandscape]}>
      <View style={landscape && mode === 'all' ? styles.mpcLeft : [styles.mpcColumn, (fixedPads || fillScreen) && styles.mpcFill]}>
      {mode !== 'pads' ? (<>
      {/* ---- strip tools (above the screen): what the strip edits, and zoom ---- */}
      {/* Always shown (greyed out on an empty pad) so the screen looks the same. */}
      {(
        <View style={[styles.tools, !frames && styles.unavailable]} pointerEvents={frames ? 'auto' : 'none'}>
          {(
            [
              ['start', 'ray-start-arrow', A('#4cd964')],
              ['end', 'ray-end-arrow', C.accent],
              ['level', 'volume-high', track.color],
              ['tune', 'music-note', track.color],
            ] as const
          ).map(([key, icon, color]) => (
            <View key={key} onLayout={key === 'tune' ? (e) => setTuneX(e.nativeEvent.layout.x) : undefined}>
              <ToolButton
              icon={icon}
              icon2={key === 'tune' ? 'arrow-up-down' : undefined}
              pointer={key === 'start' ? 'S' : key === 'end' ? 'E' : undefined}
              label={`Strip: ${key}`}
              active={focus === key}
              color={color}
              onPress={() => setFocus(key)}
            />
            </View>
          ))}
          <View style={styles.toolSep} />
          <ToolButton icon="arrow-expand-horizontal" label="Fit whole sample" onPress={() => setView({ s: 0, e: frames })} />
          <ToolButton
            icon="crop"
            label="Zoom to trim"
            // Exactly Start→End, so the S and E markers sit on the two edges.
            onPress={() => setView({ s: start, e: end })}
          />
        </View>
      )}

      {/* ---- screen ---- */}
      <View ref={screenHelp as never} style={[styles.screen, fillScreen && { flex: 1 }]} onLayout={fillScreen ? (e) => setScreenH(e.nativeEvent.layout.height) : undefined}>
        <View style={styles.screenHead}>
          <Text style={styles.screenPad}>{padName(selected)}</Text>
          <Text style={styles.screenName} numberOfLines={1}>
            {pad.label || 'Empty pad'}
          </Text>
          {frames ? (
            <FocusValue
              text={
                focus === 'start' ? `START  ${fmt(start)}`
                : focus === 'end' ? `END  ${fmt(end)}`
                : focus === 'level' ? `LEVEL  ${Math.round(pad.gain * 100)}%`
                : focus === 'tune' ? `TUNE  ${pad.pitch > 0 ? '+' : ''}${pad.pitch} st`
                : `${fmt(end - start)} · ${(sr / 1000).toFixed(1)}k`
              }
              color={focus === 'start' ? A('#4cd964') : focus === 'end' ? C.accent : C.text}
              onDoubleTap={() => {
                if (focus === 'start') setPad(selected, { start: 0 });
                else if (focus === 'end') setPad(selected, { end: -1 });
                else if (focus === 'level') setPad(selected, { gain: 1 });
                else if (focus === 'tune') setPad(selected, { pitch: 0 });
              }}
            />
          ) : null}
        </View>
        {frames ? (
          <Waveform
            slot={track.slot}
            pad={selected}
            version={pad.version}
            frames={frames}
            viewStart={vs}
            viewEnd={ve}
            height={waveH}
            keep={[start, end]}
            cursor={playhead ?? (rest && rest.pad === selected ? Math.min(rest.frame, end) : start)}
            markers={[
              { frame: start, color: A('#4cd964'), draggable: true, label: 'S' },
              { frame: end, color: C.accent, draggable: true, label: 'E' },
            ]}
            onTap={() => {
              // Same as hitting the pad: plays its Start→End with its settings.
              Daw.previewNote(track.slot, PAD_BASE_NOTE + selected, 0.9, 0, 0);
              runPlayhead(selected);
              if (pad.gate)
                setTimeout(() => {
                  Daw.noteOff(track.slot, PAD_BASE_NOTE + selected);
                  stopPlayhead();
                }, 400);
            }}
            panOnly
            onScroll={(ns) => {
              // Slide to move the whole waveform inside the frame (zoom level kept).
              const span = ve - vs;
              const s0 = Math.max(0, Math.min(frames - span, ns));
              setView({ s: s0, e: s0 + span });
            }}
            onMarkerMove={(i, f) => {
              setFocus(i === 0 ? 'start' : 'end'); // the strip follows the marker being moved
              if (i === 0) setPad(selected, { start: Math.max(0, Math.min(f, end - 64)) }, false);
              else {
                const e = Math.max(start + 64, Math.min(f, frames));
                setPad(selected, { end: e >= frames ? -1 : e }, false);
              }
            }}
          />
        ) : (
          <Pressable onPress={load} style={[styles.screenEmpty, { height: waveH }]}>
            <Text style={styles.screenEmptyText}>{loading ? 'LOADING…' : 'NO SAMPLE · TAP TO LOAD'}</Text>
          </Pressable>
        )}

      {/* ---- touch strip (inside the screen frame): one piece, as wide as the waveform; its ends zoom ---- */}
      {(
        <View style={!frames && styles.unavailable} pointerEvents={frames ? 'auto' : 'none'}>
        <TouchStrip
          label={focus === 'zoom' ? 'ZOOM  ← out · in →' : `${focus.toUpperCase()}  ${focus === 'level' ? `${Math.round(pad.gain * 100)}%` : focus === 'tune' ? `${pad.pitch > 0 ? '+' : ''}${pad.pitch} st` : fmt(focus === 'start' ? start : end)}`}
          onEnd={endGesture}
          onStart={() => {
            base.current = { level: pad.gain, tune: pad.pitch, start, end, vs, ve };
            beginGesture();
          }}
          onDrag={(d) => {
            const b0 = base.current;
            // Zoom: slide right = in, left = out (from the view when the slide began).
            if (focus === 'zoom') zoomBy(Math.exp(d * 3), { s: b0.vs, e: b0.ve });
            else if (focus === 'level') setPad(selected, { gain: Math.max(0, Math.min(2, b0.level + d * 2)) }, false);
            // Tune: semitone steps over -24…+24 (as on MPC Sample); one gap between the strip's
            // lines = one semitone (24 gaps across the strip).
            else if (focus === 'tune') setPad(selected, { pitch: Math.max(-24, Math.min(24, b0.tune + Math.round(d * 24))) }, false);
            else {
              const df = d * (ve - vs); // same scale as the waveform on screen
              if (focus === 'start') setPad(selected, { start: Math.round(Math.max(0, Math.min(b0.start + df, end - 64))) }, false);
              else {
                const e = Math.round(Math.max(start + 64, Math.min(b0.end + df, frames)));
                setPad(selected, { end: e >= frames ? -1 : e }, false);
              }
            }
          }}
          onZoomOut={() => zoomBy(1 / 1.6)}
          onZoomIn={() => zoomBy(1.6)}
        />
        </View>
      )}
      </View>

      {/* ---- buttons for the selected tool only (Start/End/Level have none; Tune: TIME LOCK) ---- */}
      {focus === 'tune' && frames ? (
        <View style={styles.params}>
          {/* Right under the Tune icon in the row above. */}
          <View style={{ marginLeft: tuneX }}>
            <ToolButton icon="clock-outline" badge="lock" label="Time lock" active={!!pad.timeLock} color={track.color} onPress={() => setPad(selected, { timeLock: !pad.timeLock })} />
          </View>
        </View>
      ) : null}

      </>) : null}
      {/* ---- function buttons ---- */}
      <View style={[styles.funcs, styles.funcsOneRow, fixedPads && styles.funcsBottom, mode === 'sample' && { display: 'none' }]}>
        <MpcButton compact={landscape} label={loading ? 'LOADING' : 'LOAD'} onPress={load} disabled={loading} />
        <MpcButton compact={landscape} label="SAMPLE EDIT" led={editingPage} onPress={() => toggle?.()} disabled={!hasSample && !editingPage} />
        <MpcButton compact={landscape} label="NOTE ON" led={pad.gate} onPress={() => setPad(selected, { gate: !pad.gate })} disabled={!hasSample} />
        <MpcButton compact={landscape} label="CHOKE" led={pad.mono} onPress={() => setPad(selected, { mono: !pad.mono })} disabled={!hasSample} />
        <MpcButton
          label="CLEAR"
          onPress={() => {
            Daw.clearPad(track.slot, selected);
            setPad(selected, { label: '', start: 0, end: -1, chop: [0], version: pad.version + 1 });
          }}
          disabled={!hasSample}
        />
        {track.type === 'drum' ? <MpcButton compact={landscape} label="KIT" onPress={loadKit} /> : null}
      </View>

      </View>

      {/* ---- pads ---- */}
      {mode !== 'sample' ? (
        <View ref={padsHelp as never} style={[styles.padArea, fixedPads && { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', height: splitPadH }]} onLayout={(e) => { const l = e.nativeEvent.layout; if (mode === 'pads' && !landscape) splitPadH = l.height; setPadArea({ w: l.width, h: l.height }); }}>
          {padSize > 0 ? pads : null}
        </View>
      ) : null}

    </View>
  );
}

// ------------------------------------------------------------------------------------------------
// Chop Mode (Sampler tracks, as on MPC Sample)
// ------------------------------------------------------------------------------------------------

const MAX_SLICES = 16;
const CHOP_TYPES: ChopType[] = ['manual', 'threshold', 'r4', 'r8', 'r16'];
const CHOP_TYPE_NAME: Record<ChopType, string> = { manual: 'MANUAL', threshold: 'THRESHOLD', r4: 'REGIONS 4', r8: 'REGIONS 8', r16: 'REGIONS 16' };
/** Chop type as an icon: by hand, by level, or into equal regions (with their count). */
const CHOP_TYPE_ICON: Record<ChopType, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = {
  manual: 'gesture-tap',
  threshold: 'chart-bell-curve',
  r4: 'view-column-outline',
  r8: 'view-column-outline',
  r16: 'view-column-outline',
};
const MIN_SLICE = 64; // frames

/**
 * Slices of the sample on pad 1, played by pads 1…N. Manual: tap pad 1 to play the sample and
 * set slice 1; while it plays, tap the next pad (only that one) to add a slice at the playhead.
 */
function ChopPanel({ track, landscape }: { track: Track; landscape: boolean }) {
  const mode = usePanelMode();
  const toggle = usePanelToggle();
  const editingPage = usePanelEditing();
  const { updateTrack, beginGesture, endGesture } = useStore();
  const screenHelp = useHelp('Screen');
  const chopTypeHelp = useHelp('Chop type');
  // Each loaded sample is chopped on its own: its pad (src) is Slice 1 and its slices take the
  // pads after it. `cur` is the sample shown on the screen (the one whose pad was hit last).
  const stored = track.chops ?? (track.chop ? [{ ...track.chop, src: 0 }] : []);
  const chops = stored.filter((c) => track.pads[c.src]?.label && c.version === track.pads[c.src].version);
  const groupOf = (p: number) => chops.find((c) => p >= c.src && p < c.src + c.markers.length);
  const [cur, setCur] = useShared(`${track.id}:cur`, 0);
  const src = cur;
  const pad0 = track.pads[src];
  const cacheVersion = useEngineCacheVersion();
  const info0 = useMemo(() => Daw.getSampleInfo(track.slot, src), [track.slot, src, pad0.version, cacheVersion]);
  const lastInfo = useRef(info0);
  const lastSrc = useRef(src);
  if (info0.frames) {
    lastInfo.current = info0;
    lastSrc.current = src;
  }
  const info = lastInfo.current;
  const frames = pad0.label && info0.frames ? info0.frames : pad0.label && lastSrc.current === src ? info.frames : 0;
  const sr = info.sampleRate || 48000;
  // The chop belongs to the sample on pad 1; a new sample (or none yet) starts with one slice.
  const found = chops.find((c) => c.src === src);
  const valid = !!found;
  const chop: ChopState = found ?? {
    src,
    name: pad0.label,
    markers: [Math.min(pad0.start, Math.max(0, frames - 1))],
    end: pad0.end < 0 || pad0.end > frames ? frames : pad0.end,
    type: 'manual',
    threshold: 50,
    version: pad0.version,
  };
  const saveChop = (t: Track, c: ChopState): ChopState[] => [...(t.chops ?? (t.chop ? [{ ...t.chop, src: 0 }] : [])).filter((x) => x.src !== c.src && t.pads[x.src]?.label), c];
  useEffect(() => {
    if (valid || !pad0.label || !frames) return;
    updateTrack(track.id, (t) => ({ ...t, chop: undefined, chops: saveChop(t, chop) }), false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valid, src, pad0.label, frames]);
  const N = chop.markers.length;
  const hasSample = !!pad0.label && frames > 0;
  const [sel, setSel] = useShared(`${track.id}:sel`, 0);
  const s = Math.min(sel, N - 1);
  const sliceStart = (i: number) => chop.markers[i];
  const sliceEnd = (i: number) => (i + 1 < N ? chop.markers[i + 1] : chop.end);
  const [focus, setFocus] = useState<'start' | 'end' | 'level' | 'tune' | 'threshold'>('start');
  const [loading, setLoading] = useState(false);
  const setPadAt = (i: number, patch: Partial<PadState>, record = true) =>
    updateTrack(track.id, (t) => ({ ...t, pads: t.pads.map((q, k) => (k === i ? { ...q, ...patch } : q)) }), record);
  // LOAD: the sample goes on the selected pad (replacing what's there) and becomes its Slice 1.
  // A chop that ran over that pad now ends just before it; other pads stay as they are.
  const load = async () => {
    const k = src + Math.min(sel, Math.max(0, N - 1));
    const r = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
    if (r.canceled) return;
    const asset = r.assets[0];
    setLoading(true);
    try {
      const res = await Daw.loadSample(track.slot, k, asset.uri);
      const name = asset.name.replace(/\.[^.]+$/, '');
      updateTrack(track.id, (t) => {
        const v = t.pads[k].version + 1;
        const c: ChopState = { src: k, name, markers: [0], end: res.frames, type: 'manual', threshold: 50, version: v };
        const others = (t.chops ?? (t.chop ? [{ ...t.chop, src: 0 }] : []))
          .filter((g) => g.src !== k)
          .map((g) => (k > g.src && k < g.src + g.markers.length ? { ...g, markers: g.markers.slice(0, k - g.src), end: g.markers[k - g.src] } : g));
        return { ...t, chop: undefined, chops: [...others, c], pads: t.pads.map((q, i) => (i === k ? { ...q, label: name, start: 0, end: -1, mono: true, chop: [0], version: v } : q)) };
      });
      setCur(k);
      setSel(0);
    } catch (e) {
      notify('Could not load sample', String(e));
    } finally {
      setLoading(false);
    }
  };
  const [erase, setErase] = useShared(`${track.id}:erase`, false);
  const fmt = (f: number) => {
    const ms = (f / sr) * 1000;
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
  };

  // Slices -> pads (pad i+1 plays slice i+1); pads that stopped being slices are cleared.
  const commit = (next: Partial<ChopState>, record = true) => {
    const c: ChopState = { ...chop, ...next };
    const n = c.markers.length;
    for (let i = Math.max(1, N); i < n; i++) Daw.copyPad(track.slot, src, src + i);
    for (let i = n; i < N; i++) if (i > 0) Daw.clearPad(track.slot, src + i);
    updateTrack(
      track.id,
      (t) => ({
        ...t,
        chop: undefined,
        chops: saveChop(t, c),
        pads: t.pads.map((q, k) => {
          const i = k - src;
          if (i < 0) return q;
          // Slice 1 keeps the sample's name; the others are numbered after it.
          const label = i === 0 ? c.name : `${c.name} ${i + 1}`;
          if (i < n) {
            // New slices choke each other by default (CHOKE on).
            const from = i < N ? q : { ...t.pads[src], mono: true, color: undefined, version: q.version + 1 };
            return { ...from, label, start: c.markers[i], end: i + 1 < n ? c.markers[i + 1] : c.end, chop: [0] };
          }
          if (i < N) return { ...q, label: '', start: 0, end: -1, chop: [0], version: q.version + 1 };
          return q;
        }),
      }),
      record,
    );
  };

  // Most slices possible: up to the first pad holding another sample.
  const cap = () => {
    let k = src + N;
    while (k < MAX_SLICES && !track.pads[k]?.label) k++;
    return Math.max(1, k - src);
  };
  const autoMarkers = (type: ChopType, threshold: number) => {
    const a = chop.markers[0];
    const b = chop.end;
    let m: number[];
    if (type === 'threshold') {
      m = detectTransients((x, y, k) => Daw.getPeaks(track.slot, src, x, y, k), frames, sr, threshold).filter((f) => f > a + MIN_SLICE && f < b - MIN_SLICE);
      m = [a, ...m].slice(0, cap());
    } else {
      const n = Math.min(cap(), type === 'r4' ? 4 : type === 'r8' ? 8 : 16);
      m = Array.from({ length: n }, (_, i) => Math.round(a + ((b - a) * i) / n));
    }
    return m;
  };
  const setType = (type: ChopType) => {
    if (type === 'manual') commit({ type });
    else commit({ type, markers: autoMarkers(type, chop.threshold) });
    setFocus(type === 'threshold' ? 'threshold' : 'start');
    setSel(0);
  };

  // ---- playback + playhead ----
  const [playhead, setPlayhead] = useShared<number | undefined>(`${track.id}:chopHead`, undefined);
  const anim = useRef(0);
  const pass = useRef(false); // manual chop pass running (pad 1 playing the whole sample)
  const [passOn, setPassOn] = useShared(`${track.id}:pass`, false);
  const head = useRef(0);
  const run = (a: number, b: number, isPass: boolean, pad = 0) => {
    cancelAnimationFrame(anim.current);
    pass.current = isPass;
    setPassOn(isPass);
    const ps = track.pads[pad] ?? pad0;
    const rate = sr * (ps.timeLock ? 1 : Math.pow(2, ps.pitch / 12)); // TIME LOCK keeps the length
    const t0 = Date.now();
    const tick = () => {
      const f = a + ((Date.now() - t0) / 1000) * rate;
      if (f >= b) {
        setPlayhead(undefined);
        pass.current = false;
        setPassOn(false);
        return;
      }
      head.current = f;
      setPlayhead(f);
      anim.current = requestAnimationFrame(tick);
    };
    tick();
  };
  const stop = () => {
    cancelAnimationFrame(anim.current);
    pass.current = false;
    setPassOn(false);
    setPlayhead(undefined);
  };
  useEffect(() => () => cancelAnimationFrame(anim.current), []);
  // Transport STOP: end the pass / preview and its playhead.
  const playingNow = useRef(false);
  playingNow.current = playhead !== undefined;
  useEffect(
    () =>
      onTransportStop(() => {
        const was = playingNow.current || pass.current;
        stop();
        return was;
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Chop pass from slice i to the End (the sample on pad 1; its CHOKE cuts the previous pass).
  const passFrom = (i: number) => {
    Daw.previewRegion(track.slot, src, sliceStart(i), chop.end);
    run(sliceStart(i), chop.end, true, src);
  };
  const playSlice = (i: number) => {
    Daw.noteOn(track.slot, PAD_BASE_NOTE + src + i, 1);
    run(sliceStart(i), sliceEnd(i), false, src + i);
  };

  const onPadDown = (pad: number) => {
    // A pad of another sample: that sample comes on screen and the hit works the same there.
    const g = groupOf(pad);
    const gsrc = g ? g.src : track.pads[pad]?.label ? pad : -1;
    // (The pad right after the last slice is the NEXT pad while a pass plays, unless another
    // sample already sits there: then it switches to that sample like any other pad.)
    const nextIsFree = src + N < MAX_SLICES && !track.pads[src + N]?.label;
    if (gsrc >= 0 && gsrc !== src && !(pass.current && pad === src + N && nextIsFree)) {
      stop();
      setCur(gsrc);
      setSel(pad - gsrc);
      setErase(false);
      const gc = g ?? { markers: [track.pads[pad].start], end: track.pads[pad].end, type: 'manual' as ChopType };
      const gN = gc.markers.length;
      const i = pad - gsrc;
      const gs = track.pads[pad];
      if (gc.type === 'manual' && i === gN - 1) {
        // The last slice plays on to the End (and chops), as on its own screen.
        const inf = Daw.getSampleInfo(track.slot, gsrc);
        const e = gc.end < 0 || gc.end > inf.frames ? inf.frames : gc.end;
        Daw.previewRegion(track.slot, gsrc, gc.markers[i], e);
        run(gc.markers[i], e, true, gsrc);
      } else {
        Daw.noteOn(track.slot, PAD_BASE_NOTE + pad, 1);
        run(gs.start, gs.end < 0 ? (gc.markers[i + 1] ?? gc.end) : gs.end, false, pad);
      }
      return;
    }
    const p = pad - src;
    // An empty pad (not the flashing NEXT): select it, so LOAD puts a sample there.
    if (!track.pads[pad]?.label && !(pass.current && p === N)) {
      stop();
      setCur(pad);
      setSel(0);
      return;
    }
    if (!hasSample || p < 0) return;
    if (erase) {
      // ERASE + pad: the slice merges into the previous one. Slice 1 is cut away instead: its pad
      // empties, slice 2 (on its same pad) becomes the first slice, every other mark and pad stays.
      // A sample with one slice goes completely.
      if (p > 0 && p < N) commit({ type: 'manual', markers: chop.markers.filter((_, i) => i !== p) });
      else if (p === 0 && N > 1) {
        stop();
        Daw.clearPad(track.slot, src);
        const color = chop.color ?? track.pads[src]?.color ?? RAINBOW[src % RAINBOW.length];
        updateTrack(track.id, (t) => ({
          ...t,
          chop: undefined,
          chops: [...(t.chops ?? []).filter((x) => x.src !== src), { ...chop, src: src + 1, markers: chop.markers.slice(1), color }],
          pads: t.pads.map((q, k) => (k === src ? { ...emptyPad(), version: q.version + 1 } : q)),
        }));
        setCur(src + 1);
        setSel(0);
        setErase(false);
      } else if (p === 0) {
        stop();
        for (let i = 0; i < N; i++) Daw.clearPad(track.slot, src + i);
        updateTrack(track.id, (t) => ({
          ...t,
          chop: undefined,
          chops: (t.chops ?? []).filter((x) => x.src !== src),
          pads: t.pads.map((q, k) => (k >= src && k < src + N ? { ...emptyPad(), version: q.version + 1 } : q)),
        }));
        setSel(0);
        setErase(false);
      }
      return;
    }
    if (chop.type === 'manual') {
      if (pass.current) {
        // The next pad adds a slice at the playhead; a slice pad plays that slice.
        const f = Math.round(head.current);
        if (p === N && nextFree && f > chop.markers[N - 1] + MIN_SLICE && f < chop.end - MIN_SLICE) {
          commit({ markers: [...chop.markers, f] });
          setSel(p);
        } else if (p < N) {
          // Slices play only up to the next slice; the last one plays on to the End.
          setSel(p);
          if (p === N - 1) passFrom(p);
          else playSlice(p);
        }
        return;
      }
      if (p === N - 1) {
        // The last slice (pad 1 before any chop) plays on to the End: while it plays, the next
        // pad adds a slice. Slices already made are kept.
        setSel(p);
        passFrom(p);
        return;
      }
    }
    if (p < N) {
      setSel(p);
      playSlice(p);
    }
  };
  const onPadUp = (pad: number) => {
    const p = pad - src;
    if (pass.current || p < 0 || p >= N || erase) return;
    Daw.noteOff(track.slot, PAD_BASE_NOTE + pad);
    if (track.pads[pad]?.gate) stop();
  };

  // A new slice needs the next pad free (another sample may sit there).
  const nextFree = src + N < MAX_SLICES && !track.pads[src + N]?.label;
  // ---- pad lights: slices lit in their colors (playing one bright), next pad blinks ----
  const [blink, setBlink] = useState(true);
  const waiting = hasSample && chop.type === 'manual' && !erase && (passOn ? nextFree : N === 1);
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => setBlink((b) => !b), 350);
    return () => clearInterval(id);
  }, [waiting]);
  const playingSlice = playhead === undefined ? -1 : chop.markers.findIndex((m, i) => playhead >= m && playhead < sliceEnd(i));
  // Badges: slice number for pads of a chopped sample, a waveform for a whole sample.
  const badges = track.pads.map((q, k) => {
    if (!q.label) return '';
    const g = groupOf(k) ?? (k >= src && k < src + N && valid ? chop : undefined);
    return g && g.markers.length > 1 ? `slice:${k - g.src + 1}` : 'sample';
  });
  // Slices of one sample share its colour (the first pad's).
  const lightColors = track.pads.map((q, k) => {
    if (!q.label) return '';
    const g: { src: number; color?: string } | undefined = groupOf(k) ?? (k >= src && k < src + N && valid ? { src, color: chop.color } : undefined);
    const p0 = g ? g.src : k;
    return g?.color ?? track.pads[p0]?.color ?? RAINBOW[p0 % RAINBOW.length];
  });
  const lightModes = track.pads.map((_, k) => {
    const i = k - src;
    // The next pad flashes only while the last slice is playing (that's when it can add one).
    if (passOn && i === N && nextFree) return playhead !== undefined && playhead >= chop.markers[N - 1] + MIN_SLICE && blink ? LIGHT_NEXT : LIGHT_OFF;
    if (!passOn && waiting && i === 0) return blink ? LIGHT_BRIGHT : LIGHT_DIM;
    if (i >= 0 && i < N && hasSample) return i === playingSlice ? LIGHT_BRIGHT : LIGHT_DIM;
    return track.pads[k].label ? LIGHT_DIM : LIGHT_OFF;
  });

  // ---- view / zoom ----
  const [view, setView] = useState({ s: 0, e: 0 });
  useEffect(() => setView({ s: 0, e: frames }), [frames]);
  const vs = Math.max(0, Math.min(view.s, frames));
  const ve = view.e > vs ? Math.min(view.e, frames) : frames;
  const zoomBy = (f: number) => {
    const anchor = focus === 'end' ? sliceEnd(s) : sliceStart(s);
    const span = Math.max(256, Math.min(frames, (ve - vs) / f));
    let s0 = anchor - ((anchor - vs) / (ve - vs)) * span;
    s0 = Math.max(0, Math.min(frames - span, s0));
    setView({ s: s0, e: s0 + span });
  };

  // ---- strip: slice Start / End (editing makes the chop Manual), or Threshold ----
  const base = useRef({ a: 0, b: 0, th: 50, level: 1, tune: 0 });
  const moveStart = (f: number, record: boolean) => {
    const lo = s > 0 ? sliceStart(s - 1) + MIN_SLICE : 0;
    const v = Math.round(Math.max(lo, Math.min(f, sliceEnd(s) - MIN_SLICE)));
    commit({ type: 'manual', markers: chop.markers.map((m, i) => (i === s ? v : m)) }, record);
  };
  const moveEnd = (f: number, record: boolean) => {
    const hi = s + 2 < N ? sliceStart(s + 2) - MIN_SLICE : s + 1 < N ? chop.end - MIN_SLICE : frames;
    const v = Math.round(Math.max(sliceStart(s) + MIN_SLICE, Math.min(f, hi)));
    if (s + 1 < N) commit({ type: 'manual', markers: chop.markers.map((m, i) => (i === s + 1 ? v : m)) }, record);
    else commit({ type: 'manual', end: v }, record);
  };

  const sel0 = sliceStart(s);
  const sel1 = sliceEnd(s);
  const sp = track.pads[src + s];
  const tuneText = `${sp.pitch > 0 ? '+' : ''}${sp.pitch} st`;
  const valueText =
    focus === 'threshold' ? `THRESHOLD  ${Math.round(chop.threshold)}%`
    : focus === 'level' ? `LEVEL  ${Math.round(sp.gain * 100)}%`
    : focus === 'tune' ? `TUNE  ${tuneText}`
    : `${focus === 'end' ? 'END' : 'START'}  ${fmt(focus === 'end' ? sel1 : sel0)}`;
  const headText = focus === 'threshold' ? valueText : `SLICE ${s + 1}  ${valueText.replace(/^START {2}/, '')}`;
  const [tuneX, setTuneX] = useState(132);
  const fixedPads = useFixedPads(mode, landscape);
  // Edit (top half): the screen fills the space, and the waveform with it.
  const fillScreen = mode === 'sample' && !landscape;
  const [screenH, setScreenH] = useState(0);
  const waveH = landscape ? 52 : fillScreen && screenH ? Math.max(SCREEN_H, screenH - 72) : SCREEN_H;

  return (
    <View style={[styles.mpc, landscape && mode === 'all' && styles.mpcLandscape]}>
      <View style={landscape && mode === 'all' ? styles.mpcLeft : [styles.mpcColumn, (fixedPads || fillScreen) && styles.mpcFill]}>
        {mode !== 'pads' ? (<>
        {/* ---- tools: Start / End of the selected slice, Level, Tune · Fit, Zoom to slice ---- */}
        <View style={[styles.tools, !hasSample && styles.unavailable]} pointerEvents={hasSample ? 'auto' : 'none'}>
          <ToolButton icon="ray-start-arrow" pointer="S" label="Strip: start" active={focus === 'start'} color={A("#4cd964")} onPress={() => setFocus('start')} />
          <ToolButton icon="ray-end-arrow" pointer="E" label="Strip: end" active={focus === 'end'} color={C.accent} onPress={() => setFocus('end')} />
          <ToolButton icon="volume-high" label="Strip: level" active={focus === 'level'} color={track.color} onPress={() => setFocus('level')} />
          <View onLayout={(e) => setTuneX(e.nativeEvent.layout.x)}>
            <ToolButton icon="music-note" icon2="arrow-up-down" label="Strip: tune" active={focus === 'tune'} color={track.color} onPress={() => setFocus('tune')} />
          </View>
          <View style={styles.toolSep} />
          <ToolButton icon="arrow-expand-horizontal" label="Fit whole sample" onPress={() => setView({ s: 0, e: frames })} />
          <ToolButton icon="crop" label="Zoom to slice" onPress={() => setView({ s: sel0, e: sel1 })} />
        </View>

        {/* ---- screen: the whole sample with numbered slice markers ---- */}
        <View ref={screenHelp as never} style={[styles.screen, fillScreen && { flex: 1 }]} onLayout={fillScreen ? (e) => setScreenH(e.nativeEvent.layout.height) : undefined}>
          <View style={styles.screenHead}>
            <Text style={styles.screenPad}>{padName(src + s)}</Text>
            <Text style={styles.screenName} numberOfLines={1}>
              {hasSample ? chop.name : 'Empty pad'}
            </Text>
            {hasSample ? (
              <FocusValue
                text={headText}
                color={focus === 'end' ? C.accent : focus === 'start' ? A('#4cd964') : C.text}
                onDoubleTap={() => {
                  if (focus === 'threshold') setType('threshold');
                  else if (focus === 'level') setPadAt(src + s, { gain: 1 });
                  else if (focus === 'tune') setPadAt(src + s, { pitch: 0 });
                }}
              />
            ) : null}
          </View>
          {hasSample ? (
            <Waveform
              slot={track.slot}
              pad={src}
              version={pad0.version}
              frames={frames}
              viewStart={vs}
              viewEnd={ve}
              height={waveH}
              keep={[chop.markers[0], chop.end]}
              highlight={[sel0, sel1]}
              highlightColor={A("#4cd964")}
              cursor={playhead}
              markers={[
                ...chop.markers.map((m, i) => ({ frame: m, color: i === s ? A('#4cd964') : A('#ffffff'), draggable: true, label: String(i + 1) })),
                { frame: chop.end, color: C.accent, draggable: true, label: 'E' },
              ]}
              onTap={() => playSlice(s)}
              panOnly
              onScroll={(ns) => {
                const span = ve - vs;
                const s0 = Math.max(0, Math.min(frames - span, ns));
                setView({ s: s0, e: s0 + span });
              }}
            />
          ) : (
            <Pressable onPress={load} style={[styles.screenEmpty, { height: waveH }]}>
              <Text style={styles.screenEmptyText}>{loading ? 'LOADING…' : 'NO SAMPLE · TAP TO LOAD'}</Text>
            </Pressable>
          )}

          {/* ---- touch strip, inside the screen frame ---- */}
        <View style={!hasSample && styles.unavailable} pointerEvents={hasSample ? 'auto' : 'none'}>
          <TouchStrip
            label={valueText}
            onStart={() => {
              base.current = { a: sel0, b: sel1, th: chop.threshold, level: sp.gain, tune: sp.pitch };
              beginGesture();
            }}
            onEnd={endGesture}
            onDrag={(d) => {
              const b0 = base.current;
              if (focus === 'threshold') {
                const th = Math.max(0, Math.min(100, Math.round(b0.th + d * 100)));
                if (th !== chop.threshold) commit({ threshold: th, markers: autoMarkers('threshold', th) }, false);
              } else if (focus === 'level') setPadAt(src + s, { gain: Math.max(0, Math.min(2, b0.level + d * 2)) }, false);
              // Tune: semitone steps over -24…+24 (MPC Sample); one gap between lines = 1 semitone.
              else if (focus === 'tune') setPadAt(src + s, { pitch: Math.max(-24, Math.min(24, b0.tune + Math.round(d * 24))) }, false);
              else if (focus === 'start') moveStart(b0.a + d * (ve - vs), false);
              else moveEnd(b0.b + d * (ve - vs), false);
            }}
            onZoomOut={() => zoomBy(1 / 1.6)}
            onZoomIn={() => zoomBy(1.6)}
          />
        </View>
        </View>

        {/* ---- TIME LOCK, right under the Tune icon (Tune selected) ---- */}
        {focus === 'tune' && hasSample ? (
          <View style={styles.params}>
            <View style={{ marginLeft: tuneX }}>
              <ToolButton icon="clock-outline" badge="lock" label="Time lock" active={!!sp.timeLock} color={track.color} onPress={() => setPadAt(src + s, { timeLock: !sp.timeLock })} />
            </View>
          </View>
        ) : null}

        {/* ---- chop: type (long-press in Threshold: set it on the strip), Split, Merge, Extract, Erase ---- */}
        <View style={[styles.tools, !hasSample && styles.unavailable]} pointerEvents={hasSample ? 'auto' : 'none'}>
          <Pressable
            ref={chopTypeHelp as never}
            onPress={() => setType(CHOP_TYPES[(CHOP_TYPES.indexOf(chop.type) + 1) % CHOP_TYPES.length])}
            onLongPress={() => chop.type === 'threshold' && setFocus('threshold')}
            accessibilityLabel="Chop type"
            style={({ pressed }) => [styles.tool, styles.chopType, focus === 'threshold' && { borderColor: C.text }, pressed && { opacity: 0.6 }]}
          >
            <MaterialCommunityIcons name={CHOP_TYPE_ICON[chop.type]} size={ICON_SIZE} color={C.text} />
            {chop.type.startsWith('r') ? <Text style={styles.chopTypeNum}>{chop.type.slice(1)}</Text> : null}
          </Pressable>
          <View style={styles.toolSep} />
          <ToolButton icon="call-split" label="Split" onPress={() => {
            if (!nextFree || sel1 - sel0 < MIN_SLICE * 2) return;
            const mid = Math.round((sel0 + sel1) / 2);
            commit({ type: 'manual', markers: [...chop.markers.slice(0, s + 1), mid, ...chop.markers.slice(s + 1)] });
          }} />
          <ToolButton icon="call-merge" label="Merge" onPress={() => {
            if (s === 0) return;
            commit({ type: 'manual', markers: chop.markers.filter((_, i) => i !== s) });
            setSel(s - 1);
          }} />
          <ToolButton icon="export" label="Extract" onPress={() => {
            // Selected slice -> the next free pad, as its own sample (the chop stays as it is).
            const k = track.pads.findIndex((q) => !q.label);
            if (k < 0) return notify('Extract', 'No free pad.');
            Daw.copyPad(track.slot, src, k);
            updateTrack(track.id, (t) => ({
              ...t,
              pads: t.pads.map((q, i) => (i === k ? { ...t.pads[src + s], label: `${chop.name} ${s + 1}`, start: sel0, end: sel1, chop: [0], color: undefined, version: q.version + 1 } : q)),
            }));
          }} />
          <ToolButton icon="eraser" label="Erase" active={erase} color={C.accent} onPress={() => setErase((e) => !e)} />
        </View>

        </>) : null}
        {/* ---- function buttons ---- */}
        <View style={[styles.funcs, styles.funcs4, fixedPads && styles.funcsBottom, mode === 'sample' && { display: 'none' }]}>
          <MpcButton compact={landscape} label={loading ? 'LOADING' : 'LOAD'} onPress={load} disabled={loading} />
          {toggle ? <MpcButton label="SAMPLE EDIT" led={editingPage} onPress={() => toggle()} /> : null}
          <MpcButton compact={landscape} label="NOTE ON" led={!!sp.gate} disabled={!hasSample} onPress={() => setPadAt(src + s, { gate: !sp.gate })} />
          <MpcButton compact={landscape} label="CHOKE" led={!!sp.mono} disabled={!hasSample} onPress={() => setPadAt(src + s, { mono: !sp.mono })} />
          <MpcButton compact={landscape} label="CLEAR" disabled={!hasSample || N < 2} onPress={() => { stop(); setSel(0); commit({ type: 'manual', markers: [chop.markers[0]] }); }} />
        </View>
      </View>

      {/* ---- pads ---- */}
      {mode !== 'sample' ? (
        <ChopPads track={track} selected={src + s} badges={badges} lightColors={lightColors} lightModes={lightModes} onPadDown={onPadDown} onPadUp={onPadUp} landscape={landscape && mode === 'all'} square={mode === 'all' && !fixedPads} fixed={fixedPads} split={mode === 'pads' && !landscape} />
      ) : null}
    </View>
  );
}

function ChopPads(props: { track: Track; selected: number; badges: string[]; lightColors: string[]; lightModes: number[]; onPadDown: (p: number) => void; onPadUp: (p: number) => void; landscape: boolean; square?: boolean; fixed?: boolean; split?: boolean }) {
  const [area, setArea] = useState({ w: 0, h: 0 });
  const padsHelp = useHelp('Pads');
  const size = Math.max(0, Math.min(area.w, area.h));
  const w = props.landscape || props.square ? size : area.w;
  return (
    <View ref={padsHelp as never} style={[styles.padArea, props.fixed && { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', height: splitPadH }]} onLayout={(e) => { const l = e.nativeEvent.layout; if (props.split) splitPadH = l.height; setArea({ w: l.width, h: l.height }); }}>
      {size > 0 ? (
        <PadGrid
          slot={props.track.slot}
          style={{ width: w, height: props.landscape || props.square ? size : area.h, alignSelf: 'center' }}
          labels={props.track.pads.map((p) => p.label)}
          selectedPad={props.selected}
          lightColors={props.lightColors}
          lightModes={props.lightModes}
          badges={props.badges}
          muted
          onPadDown={(e) => props.onPadDown(e.nativeEvent.pad)}
          onPadUp={(e) => props.onPadUp(e.nativeEvent.pad)}
        />
      ) : null}
    </View>
  );
}

const STRIP_END = 40; // width of the − / + ends

/**
 * Touch strip under the waveform: one piece, exactly as wide as the waveform, with no
 * indicator. It works like a trackpad: sliding (anywhere, ends included) moves the value from
 * where it is, by the distance slid on the waveform's scale. A tap does nothing, except on the
 * ends: zoom out (−) or in (+).
 */
function TouchStrip(props: { label: string; onDrag: (d: number) => void; onZoomOut: () => void; onZoomIn: () => void; onStart: () => void; onEnd: () => void }) {
  const live = useRef(props);
  live.current = props;
  const wRef = useRef(1);
  // Finger position on the strip, from screen coordinates: locationX can be relative to a line
  // inside the strip on Android, which made the strip feel relative instead of absolute.
  type Measurable = { measure: (cb: (x: number, y: number, w: number, h: number, px: number, py: number) => void) => void };
  const ref = useRef<Measurable | null>(null);
  const helpRef = useHelp('Touch strip');
  const offX = useRef(0);
  const measure = () =>
    ref.current?.measure((_x, _y, w, _h, px) => {
      offX.current = px;
      if (w) wRef.current = w;
    });
  const g = useRef({ pageX: 0, moved: false });
  const xOf = (pageX: number) => pageX - offX.current;
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          g.current = { pageX: e.nativeEvent.pageX, moved: false };
          measure(); // the page may have moved (full screen, rotation)
          live.current.onStart();
        },
        onPanResponderMove: (_e, s) => {
          if (!g.current.moved && Math.abs(s.dx) < 4) return;
          g.current.moved = true;
          // Like a mouse / trackpad: the value moves by how far the finger slid, from wherever
          // it already is (one strip width = one waveform width).
          live.current.onDrag(s.dx / Math.max(1, wRef.current));
        },
        onPanResponderRelease: () => {
          const p = live.current;
          const { pageX, moved } = g.current;
          if (!moved) {
            // A tap changes nothing, except on the ends: zoom out / in.
            const x = xOf(pageX);
            if (x < STRIP_END) p.onZoomOut();
            else if (x > wRef.current - STRIP_END) p.onZoomIn();
          }
          p.onEnd();
        },
        onPanResponderTerminate: () => live.current.onEnd(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return (
    <View
      ref={((n: Measurable | null) => {
        ref.current = n;
        helpRef(n);
      }) as never}
      collapsable={false}
      style={styles.strip}
      onLayout={(e) => {
        wRef.current = e.nativeEvent.layout.width;
        measure();
      }}
      {...responder.panHandlers}
      accessibilityLabel="Touch strip"
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {/* Evenly spaced lines between the ends: a cue that the strip slides (not a value). */}
        <View style={styles.stripLines}>
          {Array.from({ length: 25 }, (_, i) => (
            <View key={i} style={styles.stripLine} />
          ))}
        </View>
        <View style={[styles.stripEnd, { left: 0 }]}>
          <Text selectable={false} style={styles.stripEndText}>−</Text>
        </View>
        <View style={[styles.stripEnd, { right: 0 }]}>
          <Text selectable={false} style={styles.stripEndText}>+</Text>
        </View>
        <View style={styles.stripLabelWrap}>
          <Text selectable={false} style={styles.stripLabel}>
            {props.label}
          </Text>
        </View>
      </View>
    </View>
  );
}

type IconName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];
/** icon2: a second, smaller glyph beside the first (Tune = note + up/down arrow). */
function ToolButton({ icon, icon2, badge, pointer, label, onPress, active, color = C.text }: { icon: IconName; icon2?: IconName; badge?: IconName; pointer?: 'S' | 'E'; label: string; onPress: () => void; active?: boolean; color?: string }) {
  const c = active ? color : A('#d8d8de');
  const ref = useHelp(label);
  return (
    <Pressable
      ref={ref as never}
      onPress={onPress}
      hitSlop={3}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.tool, active && { borderColor: color, backgroundColor: color + '2e' }, pressed && { opacity: 0.6 }]}
    >
      {pointer ? (
        // A waveform marker (head with its letter, line down) and an arrow into the sample.
        <View style={{ flexDirection: pointer === 'S' ? 'row' : 'row-reverse', alignItems: 'center', gap: 1 }}>
          <View style={{ alignItems: 'center' }}>
            <View style={[styles.ptrHead, { backgroundColor: c }]}>
              <Text style={styles.ptrLetter}>{pointer}</Text>
            </View>
            <View style={[styles.ptrLine, { backgroundColor: c }]} />
          </View>
          <MaterialCommunityIcons name={pointer === 'S' ? 'arrow-right' : 'arrow-left'} size={14} color={c} />
        </View>
      ) : (
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <MaterialCommunityIcons name={icon} size={ICON_SIZE} color={c} />
          {icon2 ? <MaterialCommunityIcons name={icon2} size={ICON_INLINE} color={c} style={{ marginLeft: -2 }} /> : null}
          {/* Small badge on the icon's lower-right corner (e.g. a lock on a clock). */}
          {badge ? (
            <View style={styles.badge}>
              <MaterialCommunityIcons name={badge} size={11} color={c} />
            </View>
          ) : null}
        </View>
      )}
    </Pressable>
  );
}

/** A parameter the touch strip can edit: tap to pick it, double-tap to reset it. */
/** The selected tool's value, at the top of the waveform frame. Double-tap resets it. */
function FocusValue({ text, color, onDoubleTap }: { text: string; color: string; onDoubleTap: () => void }) {
  const last = useRef(0);
  return (
    <Pressable
      hitSlop={8}
      onPress={() => {
        const now = Date.now();
        if (now - last.current < 300) onDoubleTap();
        last.current = now;
      }}
      accessibilityLabel={text}
    >
      <Text style={[styles.screenMeta, styles.focusValue, { color }]} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  );
}

const padName = (p: number) => `A${String(p + 1).padStart(2, '0')}`;

/** The function buttons, as icons (the label stays for help and accessibility). */
const MPC_ICON: Record<string, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = {
  LOAD: 'folder-music-outline',
  LOADING: 'timer-sand',
  'SAMPLE EDIT': 'content-cut',
  EDIT: 'content-cut',
  'NOTE ON': 'gesture-tap-hold',
  CHOKE: 'volume-variant-off',
  CLEAR: 'broom',
  KIT: 'view-grid-outline',
  SOUND: 'knob',
  SCALE: 'stairs-up',
  CHORD: 'layers-triple-outline',
  ARP: 'chart-line-variant',
  PROG: 'view-grid-outline',
};

/** The chord's icon: notes stacked like a chord in a piano roll, with uneven gaps (a third, then a smaller third). */
function ChordIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="-2 -2 28 28">
      <Rect x={2.5} y={3} width={19} height={3.6} rx={1.1} fill={color} />
      <Rect x={2.5} y={9.2} width={19} height={3.6} rx={1.1} fill={color} />
      <Rect x={2.5} y={17.4} width={19} height={3.6} rx={1.1} fill={color} />
    </Svg>
  );
}

/** The arpeggiator's icon: notes stepping up and down like its custom pattern (one note per step). */
function ArpIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="-2 -2 28 28">
      {/* Like the custom pattern: notes stepping up 3 steps, then down 3 (one note per step). */}
      {[0, 1, 2, 3, 2, 1, 0].map((row, step) => (
        <Rect key={step} x={0.9 + step * 3.25} y={17.5 - row * 4.6} width={2.8} height={3.4} rx={0.8} fill={color} />
      ))}
    </Svg>
  );
}

/** The progression's icon: 4 solid tall pads side by side, like its chord pads. */
function ProgIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="-2 -2 28 28">
      {[0, 1, 2, 3].map((i) => (
        <Rect key={i} x={1.6 + i * 5.6} y={3.5} width={4} height={17} rx={1.2} fill={color} />
      ))}
    </Svg>
  );
}

/** text: shown beside the icon (e.g. the current scale / chord). */
function MpcButton({ label, onPress, onLongPress, disabled, led, text }: { label: string; onPress: () => void; onLongPress?: () => void; disabled?: boolean; led?: boolean; compact?: boolean; text?: string }) {
  const key = label === 'LOADING' ? 'LOAD' : label === 'EDIT' ? 'SAMPLE EDIT' : label;
  const ref = useHelp(key);
  return (
    <Pressable
      ref={ref as never}
      onPress={onPress}
      onLongPress={onLongPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={key}
      // No pressed look: the control surface stays perfectly still (only the LED changes).
      style={[styles.mpcBtn, led && styles.mpcBtnOn, disabled && { opacity: 0.35 }]}
    >
      {text ? null : label === 'CHORD' ? <ChordIcon size={ICON_SIZE} color={led ? '#fff' : C.text} /> : label === 'ARP' ? <ArpIcon size={ICON_SIZE} color={led ? '#fff' : C.text} /> : label === 'PROG' ? <ProgIcon size={ICON_SIZE} color={led ? '#fff' : C.text} /> : <MaterialCommunityIcons name={MPC_ICON[label] ?? 'help'} size={ICON_SIZE} color={led ? '#fff' : C.text} />}
      {text ? (
        <Text numberOfLines={1} style={[styles.mpcBtnLabel, led && { color: '#fff' }]}>
          {text}
        </Text>
      ) : null}
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------
// Synth
// ------------------------------------------------------------------------------------------------

/** Keyboard scales (semitones from the root). */
const SCALES: { name: string; short: string; steps: number[] }[] = [
  { name: 'Major', short: 'Maj', steps: [0, 2, 4, 5, 7, 9, 11] },
  { name: 'Minor', short: 'Min', steps: [0, 2, 3, 5, 7, 8, 10] },
  { name: 'Dorian', short: 'Dor', steps: [0, 2, 3, 5, 7, 9, 10] },
  { name: 'Mixolyd.', short: 'Mix', steps: [0, 2, 4, 5, 7, 9, 10] },
  { name: 'Harm. min', short: 'HMin', steps: [0, 2, 3, 5, 7, 8, 11] },
  { name: 'Pent. maj', short: 'PMaj', steps: [0, 2, 4, 7, 9] },
  { name: 'Pent. min', short: 'PMin', steps: [0, 3, 5, 7, 10] },
  { name: 'Blues', short: 'Blues', steps: [0, 3, 5, 6, 7, 10] },
];
const ROOTS = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Chords without a scale: fixed intervals. */
const CHORDS: { name: string; iv: number[] }[] = [
  { name: 'Maj', iv: [0, 4, 7] },
  { name: 'Min', iv: [0, 3, 7] },
  { name: 'Dim', iv: [0, 3, 6] },
  { name: 'Aug', iv: [0, 4, 8] },
  { name: 'Sus2', iv: [0, 2, 7] },
  { name: 'Sus4', iv: [0, 5, 7] },
  { name: '5', iv: [0, 7] },
  { name: '6', iv: [0, 4, 7, 9] },
  { name: 'm6', iv: [0, 3, 7, 9] },
  { name: '7', iv: [0, 4, 7, 10] },
  { name: 'Maj7', iv: [0, 4, 7, 11] },
  { name: 'm7', iv: [0, 3, 7, 10] },
  { name: 'mMaj7', iv: [0, 3, 7, 11] },
  { name: 'dim7', iv: [0, 3, 6, 9] },
  { name: 'm7b5', iv: [0, 3, 6, 10] },
  { name: '7sus4', iv: [0, 5, 7, 10] },
  { name: 'add9', iv: [0, 4, 7, 14] },
  { name: 'madd9', iv: [0, 3, 7, 14] },
  { name: '9', iv: [0, 4, 7, 10, 14] },
  { name: 'Maj9', iv: [0, 4, 7, 11, 14] },
  { name: 'm9', iv: [0, 3, 7, 10, 14] },
  { name: '11', iv: [0, 4, 7, 10, 14, 17] },
  { name: '13', iv: [0, 4, 7, 10, 14, 21] },
  { name: 'Oct', iv: [0, 12] },
];
/** Chords in a scale: notes stacked in the scale's thirds. */
const SCALE_CHORDS: { name: string; steps: number }[] = [
  { name: 'Triad', steps: 3 },
  { name: '7th', steps: 4 },
  { name: '9th', steps: 5 },
];
const NO_NOTES: number[] = [];
/** Arpeggiator patterns (index = the keyboard's arp mode, 0 = off) and rates (in beats). */
const ARP_MODES = ['Off', 'Up', 'Down', 'Up-Dn', 'Random', 'Played', 'Custom'];
/** Custom pattern: rows = which held note (1 = lowest), columns = steps. */
const ARP_ROWS = 4;
const ARP_LENGTHS = [4, 8, 12, 16];

/** Chord progressions: scale degrees (0 = the 1st chord). Their numerals follow the Scale page's key. */
const PROGRESSIONS: number[][] = [
  [0, 4, 5, 3],
  [0, 5, 3, 4],
  [5, 3, 0, 4],
  [1, 4, 0],
  [0, 3, 4],
  [0, 5, 2, 6],
  [0, 6, 5, 4],
  [0, 3, 6, 2],
];
const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
/** A chord built from the key's scale (`steps`): its notes (from octave 3), roman numeral and name. */
function progChord(root: number, steps: number[], degree: number, sevenths: boolean) {
  const n = steps.length;
  degree = degree % n;
  const note = (k: number) => 48 + root + steps[(degree + k) % n] + Math.floor((degree + k) / n) * 12;
  const notes = [0, 2, 4, ...(sevenths ? [6] : [])].map(note);
  const third = notes[1] - notes[0];
  const fifth = notes[2] - notes[0];
  const quality = fifth === 6 ? 'dim' : third === 3 ? 'min' : 'maj';
  const roman = quality === 'maj' ? ROMAN[degree % 7] : ROMAN[degree % 7].toLowerCase() + (quality === 'dim' ? '°' : '');
  const base = ROOTS[(root + steps[degree]) % 12];
  const name = !sevenths
    ? base + (quality === 'min' ? 'm' : quality === 'dim' ? 'dim' : '')
    : base + (quality === 'dim' ? 'm7b5' : quality === 'min' ? 'm7' : notes[3] - notes[0] === 11 ? 'maj7' : '7');
  return { notes, roman, name };
}

/** Chord types that read as minor / diminished (for the numeral's case and °). */
const MINORISH = new Set(['Min', 'm6', 'm7', 'mMaj7', 'madd9', 'm9', 'Dim', 'dim7', 'm7b5']);
const DIMISH = new Set(['Dim', 'dim7', 'm7b5']);
/** A chord played on the keyboard (any notes): its root, numeral in the key and name (e.g. Am7). */
function customChord(notes: number[], keyRoot: number, steps: number[]) {
  const pcs = [...new Set(notes.map((n) => n % 12))];
  let root = notes[0] % 12;
  let type: string | null = null;
  // The bass first, then the other notes as possible roots (inversions).
  for (const r of [notes[0] % 12, ...pcs]) {
    const iv = [...new Set(pcs.map((p) => (p - r + 12) % 12))].sort((a, b) => a - b).join();
    const hit = CHORDS.find((c) => [...new Set(c.iv.map((x) => x % 12))].sort((a, b) => a - b).join() === iv);
    if (hit) {
      root = r;
      type = hit.name;
      break;
    }
  }
  const deg = steps.findIndex((st) => (keyRoot + st) % 12 === root);
  const num = deg >= 0 ? ROMAN[deg % 7] : ROOTS[root];
  const roman = type && MINORISH.has(type) ? num.toLowerCase() + (DIMISH.has(type) ? '°' : '') : num;
  const suffix = type === null ? '' : type === 'Maj' ? '' : type === 'Min' ? 'm' : type;
  const name = type === null ? notes.map((n) => ROOTS[n % 12]).join(' ') : ROOTS[root] + suffix;
  return { notes, roman, name, root, type };
}

/** Short chord symbols for the keys (C, Dm, B°, Cmaj7, Bø7…). */
const SHORT: Record<string, string> = { Maj: '', Min: 'm', Dim: '°', Aug: '+', Maj7: 'maj7', mMaj7: 'mM7', m7b5: 'ø7', dim7: '°7', Maj9: 'maj9', Sus2: 'sus2', Sus4: 'sus4' };
const shortChord = (c: { root: number; type: string | null; name: string }) => (c.type === null ? '' : ROOTS[c.root] + (SHORT[c.type] ?? c.type));

/** General MIDI instrument families (program / 8), for the preset list's sections. */
const GM_FAMILIES = ['Piano', 'Chromatic perc.', 'Organ', 'Guitar', 'Bass', 'Strings', 'Ensemble', 'Brass', 'Reed', 'Pipe', 'Synth lead', 'Synth pad', 'Synth FX', 'Ethnic', 'Percussive', 'Sound FX'];
/** SoundFont track: load a .sf2 file, pick the preset (instrument) it plays. */
function SoundFontPage({ track }: { track: Track }) {
  const { updateTrack } = useStore();
  const sf = track.sf;
  const [family, setFamily] = useState<number | 'drums' | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const load = async () => {
    const r = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
    if (r.canceled || !r.assets?.[0]) return;
    const a = r.assets[0];
    if (!Daw.loadSoundFont) return setStatus('SoundFonts are not supported here.');
    setStatus(`Loading ${a.name}…`);
    try {
      const info = await Daw.loadSoundFont(track.slot, a.uri);
      if (!info.presets.length) return setStatus(`${a.name} has no instruments.`);
      sfLoaded.set(track.slot, info.uri);
      updateTrack(track.id, (t) => ({ ...t, sf: { name: a.name.replace(/\.sf[23]$/i, ''), uri: info.uri, presets: info.presets, preset: 0 } }));
      setStatus(null);
    } catch (e) {
      setStatus(`Could not load ${a.name}: ${String((e as Error)?.message ?? e)}`);
    }
  };
  const pick = (i: number) => {
    updateTrack(track.id, (t) => ({ ...t, sf: t.sf && { ...t.sf, preset: i } }));
    Daw.noteOn(track.slot, 60, 0.8);
    setTimeout(() => Daw.noteOff(track.slot, 60), 350);
  };
  const shown = (sf?.presets ?? []).map((p, i) => ({ p, i })).filter(({ p }) => (family === null ? true : family === 'drums' ? p.bank >= 120 : p.bank < 120 && Math.floor(p.program / 8) === family));
  return (
    <View style={[styles.synth, { gap: 8, paddingTop: 10 }]}>
      <View style={styles.midiHead}>
        <MaterialCommunityIcons name="piano" size={20} color={C.accent} />
        <Text style={styles.midiTitle} numberOfLines={1}>{sf ? sf.name : 'No SoundFont loaded'}</Text>
        <Button small label={sf ? 'Change' : 'Load .sf2'} help="SoundFont" onPress={load} />
      </View>
      {status ? <Text style={styles.midiNote}>{status}</Text> : null}
      {sf ? (
        <>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 4 }}>
            <Button small label="All" active={family === null} onPress={() => setFamily(null)} />
            {GM_FAMILIES.map((n, k) => (sf.presets.some((p) => p.bank < 120 && Math.floor(p.program / 8) === k) ? <Button key={n} small label={n} active={family === k} onPress={() => setFamily(k)} /> : null))}
            {sf.presets.some((p) => p.bank >= 120) ? <Button small label="Drums" active={family === 'drums'} onPress={() => setFamily('drums')} /> : null}
          </ScrollView>
          <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: 4, paddingBottom: 8 }}>
            {shown.map(({ p, i }) => (
              <Pressable key={i} onPress={() => pick(i)} accessibilityLabel={`Preset ${p.name}`} style={[styles.sfRow, sf.preset === i && { borderColor: C.accent }]}>
                <Text style={styles.sfNum}>{`${String(p.bank).padStart(3, '0')}:${String(p.program + 1).padStart(3, '0')}`}</Text>
                <Text style={[styles.midiName, sf.preset === i && { color: C.accent }]} numberOfLines={1}>{p.name}</Text>
                {sf.preset === i ? <MaterialCommunityIcons name="volume-high" size={18} color={C.accent} /> : null}
              </Pressable>
            ))}
          </ScrollView>
        </>
      ) : (
        <Text style={styles.midiNote}>Load a SoundFont (.sf2 or .sf3) from your phone: a General MIDI set (e.g. GeneralUser GS) gives 128 instruments plus drum kits; single-instrument SoundFonts (pianos, strings…) work too. It plays through this mixer with its effects and is recorded like the Synth.</Text>
      )}
    </View>
  );
}

const MIDI_KIND_ICON: Record<string, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = { virtual: 'application', usb: 'usb', bluetooth: 'bluetooth', other: 'midi-port' };
/** MIDI out track: the app or device its notes go to, and the channel. */
export function MidiOutPage({ track, bare }: { track: Track; bare?: boolean }) {
  const { updateTrack } = useStore();
  const [devices, setDevices] = useState<MidiDevice[]>(() => Daw.midiDevices?.() ?? []);
  const refresh = () => setDevices(Daw.midiDevices?.() ?? []);
  const m = track.midi ?? { device: null, port: 0, channel: 0 };
  const set = (x: Partial<typeof m>) => updateTrack(track.id, (t) => ({ ...t, midi: { ...m, ...x } }));
  // Keep the saved app icon fresh (the app may have been updated).
  useEffect(() => {
    const d = devices.find((x) => x.name === m.device);
    if (d && d.icon !== m.icon) set({ icon: d.icon });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [devices]);
  const missing = m.device !== null && !devices.some((d) => d.name === m.device);
  const test = () => {
    Daw.noteOn(track.slot, 60, 0.8);
    setTimeout(() => Daw.noteOff(track.slot, 60), 400);
  };
  const row = (key: string, icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'], name: string, on: boolean, onPress: () => void, dim = false, image?: string) => (
    <Pressable key={key} onPress={onPress} accessibilityLabel={`MIDI out ${name}`} style={[styles.midiRow, on && { borderColor: C.accent }]}>
      {image ? <Image source={{ uri: image }} style={styles.midiApp} /> : <MaterialCommunityIcons name={icon} size={20} color={on ? C.accent : C.dim} />}
      <Text style={[styles.midiName, dim && { color: C.dim }]} numberOfLines={1}>{name}</Text>
      {on ? <MaterialCommunityIcons name="check" size={18} color={C.accent} /> : null}
    </Pressable>
  );
  const Box = bare ? View : ScrollView;
  return (
    <Box {...(bare ? { style: { gap: 8 } } : { style: styles.synth, contentContainerStyle: { gap: 8, paddingTop: 10, paddingBottom: 12 } })}>
      <View style={styles.midiHead}>
        <Text style={styles.midiTitle}>Send notes to</Text>
        <Button small label="Refresh" help="MIDI out" onPress={refresh} />
        <Button small label="Test" help="MIDI out" onPress={test} />
      </View>
      {row('none', 'close', 'Nowhere', m.device === null, () => set({ device: null }))}
      {devices.map((d) => row(d.name, MIDI_KIND_ICON[d.kind] ?? 'midi-port', d.name, m.device === d.name, () =>
            // A default name (or the last app's) becomes the app / device name.
            updateTrack(track.id, (t) => ({ ...t, name: /^MIDI \d+$/.test(t.name) || t.name === m.device ? d.name.slice(0, 24) : t.name, midi: { ...m, device: d.name, port: 0, icon: d.icon } })), false, d.icon))}
      {missing ? row('missing', 'alert-circle-outline', `${m.device} (not found)`, true, refresh, true) : null}
      {(() => {
        const ports = devices.find((d) => d.name === m.device)?.ports ?? [];
        return ports.length > 1 ? (
          <View style={styles.synthTop}>
            <Text style={styles.midiLabel}>Port</Text>
            {ports.map((p, i) => <Button key={i} small label={p} active={m.port === i} onPress={() => set({ port: i })} />)}
          </View>
        ) : null;
      })()}
      <Text style={styles.midiLabel}>Channel</Text>
      <View style={styles.midiChannels}>
        {Array.from({ length: 16 }, (_, ch) => (
          <Pressable key={ch} onPress={() => set({ channel: ch })} accessibilityLabel={`MIDI channel ${ch + 1}`} style={[styles.midiCh, m.channel === ch && { backgroundColor: C.accent }]}>
            <Text style={[styles.midiChText, m.channel === ch && { color: '#fff' }]}>{ch + 1}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={styles.midiNote}>
        {!Daw.midiDevices
          ? 'MIDI out works in the installed app (APK), not in Expo Go or the web preview.'
          : devices.length === 0
            ? `Nothing takes MIDI in right now. Open the synth app (it has to offer MIDI input), or plug in a USB / Bluetooth MIDI device, then tap Refresh.\n${(() => {
                const st = Daw.midiStatus?.();
                if (!st) return '';
                if (!st.supported) return 'This phone reports no MIDI support.';
                return st.all.length ? `Android sees: ${st.all.join(', ')}` : 'Android sees no MIDI devices or apps at all.';
              })()}`
            : 'The other app makes the sound: keep it open in the background. Its audio does not go through this mixer.'}
      </Text>
    </Box>
  );
}

/** Per track: the notes the fingers hold on the keyboard now (the keyboard and the pads sit in different panels). */
const heldNotes = new Map<string, number[]>();

/** A big chord pad: plays while held (its keys light on the keyboard); long-press to change its chord. */
const WHITE_OF = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6]; // pitch class -> white key index
const IS_BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];
/** A small keyboard around the chord: its keys highlighted and lettered. */
function MiniKeys({ notes, on }: { notes: number[]; on: boolean }) {
  if (!notes.length) return null;
  // White-key index of a note (C-1 = 0); the keyboard spans the chord with one key spare each side,
  // at least 7 white keys, so the keys stay big enough for their letters on a phone.
  const wi = (n: number) => Math.floor(n / 12) * 7 + WHITE_OF[n % 12];
  let first = wi(Math.min(...notes)) - 1;
  let last = wi(Math.max(...notes)) + 1;
  while (last - first + 1 < 7) {
    first--;
    if (last - first + 1 < 7) last++;
  }
  const whites = last - first + 1;
  const ww = 10; // drawing units; scaled to the pad's width
  const h = 40;
  const hit = new Set(notes);
  const lit = on ? '#ffffff' : C.accent;
  const ink = on ? C.accent : '#ffffff';
  const noteOfWhite = (w: number) => Math.floor(w / 7) * 12 + [0, 2, 4, 5, 7, 9, 11][((w % 7) + 7) % 7];
  const letter = (n: number) => noteName(n).replace(/-?\d+$/, '');
  const whiteKeys: React.ReactNode[] = [];
  const blackKeys: React.ReactNode[] = [];
  for (let w = first; w <= last; w++) {
    const n = noteOfWhite(w);
    const x = (w - first) * ww;
    whiteKeys.push(<Rect key={`w${n}`} x={x + 0.5} y={0.5} width={ww - 1} height={h - 1} rx={2} fill={hit.has(n) ? lit : '#f4f4f6'} stroke={on ? '#ffffff88' : '#00000040'} strokeWidth={0.8} />);
    if (hit.has(n))
      whiteKeys.push(
        <SvgText key={`l${n}`} x={x + ww / 2} y={h - 5} fontSize={8} fontWeight="800" textAnchor="middle" fill={ink}>
          {letter(n)}
        </SvgText>,
      );
    // The black key after this white one (not after E or B, and not past the last key).
    const pc = n % 12;
    if (w < last && pc !== 4 && pc !== 11) {
      const bn = n + 1;
      const bx = (w - first + 1) * ww - ww * 0.35;
      blackKeys.push(<Rect key={`b${bn}`} x={bx} y={0} width={ww * 0.7} height={h * 0.6} rx={1.5} fill={hit.has(bn) ? lit : '#2a2a30'} stroke={hit.has(bn) ? '#2a2a30' : 'none'} strokeWidth={0.8} />);
      if (hit.has(bn))
        // The sharp above the letter (the key is too narrow for "C#").
        blackKeys.push(
          <SvgText key={`s${bn}`} x={bx + ww * 0.35} y={h * 0.6 - 9} fontSize={6.5} fontWeight="800" textAnchor="middle" fill={ink}>
            #
          </SvgText>,
          <SvgText key={`l${bn}`} x={bx + ww * 0.35} y={h * 0.6 - 2.5} fontSize={6.5} fontWeight="800" textAnchor="middle" fill={ink}>
            {letter(bn).replace('#', '')}
          </SvgText>,
        );
    }
  }
  // One octave number (60 = C4), under a C key: the second C if two are shown.
  const cs: number[] = [];
  for (let w = first; w <= last; w++) if (((w % 7) + 7) % 7 === 0) cs.push(w);
  const cw = cs.length ? cs[Math.min(1, cs.length - 1)] : null;
  const octave =
    cw === null ? null : (
      <SvgText key="oct" x={(cw - first) * ww + ww / 2} y={h + 10} fontSize={9} fontWeight="800" textAnchor="middle" fill={on ? '#ffffff' : C.dim}>
        {String(Math.floor(noteOfWhite(cw) / 12) - 1)}
      </SvgText>
    );
  const H = h + 12;
  return (
    // Letters on the chord's keys, as on chord charts; the octave under a C.
    <Svg width="88%" viewBox={`0 0 ${whites * ww} ${H}`} style={{ marginTop: 8, aspectRatio: (whites * ww) / H }} accessibilityLabel={`Keys ${notes.map(noteName).join(' ')}`}>
      {whiteKeys}
      {blackKeys}
      {octave}
    </Svg>
  );
}

function ChordPad({ notes, roman, name, editing, modified, onDown, onUp }: { slot: number; notes: number[]; roman: string; name: string; color: string; editing: boolean; modified?: boolean; onDown: () => void; onUp: () => void; onEdit: () => void }) {
  const [down, setDown] = useState(false);
  const start = () => {
    setDown(true);
    onDown();
  };
  const end = () => {
    setDown(false);
    onUp();
  };
  // Touches come through the app root (touchZones): the finger may belong to a gesture that
  // started on the keyboard. Mouse on web.
  const zone = useTouchZone(start, end);
  const lastTouch = useRef(0);
  const web = Platform.OS === 'web'
    ? {
        onTouchStart: () => (lastTouch.current = Date.now()),
        onMouseDown: () => Date.now() - lastTouch.current > 600 && start(),
        onMouseUp: () => Date.now() - lastTouch.current > 600 && down && end(),
        onMouseLeave: () => Date.now() - lastTouch.current > 600 && down && end(),
      }
    : {};
  return (
    <View
      ref={zone.ref}
      onLayout={zone.onLayout}
      collapsable={false}
      accessible
      accessibilityRole="button"
      accessibilityLabel={`Chord ${name}`}
      {...(web as object)}
      style={[styles.progPad, down && { backgroundColor: C.accent }, editing && styles.progPadEdit]}
    >
      {/* * : not the chosen progression's own chord (changed in the row, or learned from the keyboard). */}
      <Text style={[styles.progRoman, down && { color: '#fff' }]}>
        {roman}
        {modified ? <Text style={{ color: down ? '#fff' : C.accent }}>*</Text> : null}
      </Text>
      <Text style={[styles.progName, down && { color: '#fff' }]}>{name}</Text>
      {/* The keys it plays, on a small keyboard. */}
      <MiniKeys notes={notes} on={down} />
    </View>
  );
}
const ARP_RATES: { name: string; beats: number }[] = [
  { name: '1/4', beats: 1 },
  { name: '1/8', beats: 0.5 },
  { name: '1/8T', beats: 1 / 3 },
  { name: '1/16', beats: 0.25 },
  { name: '1/16T', beats: 1 / 6 },
  { name: '1/32', beats: 0.125 },
];
const scaleMasks = new Map<string, number[]>();
/** Stable 12-entry mask per root + scale (the native keyboard gets the same array each render). */
function scaleMask(root: number, scale: number) {
  if (scale < 0) return NO_NOTES;
  const k = `${root}:${scale}`;
  let m = scaleMasks.get(k);
  if (!m) {
    m = Array.from({ length: 12 }, (_, pc) => (SCALES[scale].steps.includes((pc - root + 12) % 12) ? 1 : 0));
    scaleMasks.set(k, m);
  }
  return m;
}


/** A compact row of equal segments (one is on). dim: greyed, still tappable. */
function Seg({ items, on, onPick, dim }: { items: string[]; on: number; onPick: (i: number) => void; dim?: boolean }) {
  return (
    <View style={[styles.seg, dim && { opacity: 0.45 }]}>
      {items.map((it, i) => (
        <Pressable key={it} accessibilityLabel={it} onPress={() => onPick(i)} style={[styles.segItem, i === on && styles.segOn]}>
          <Text numberOfLines={1} style={[styles.segText, i === on && { color: '#fff' }]}>
            {it}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function Choice({ label, on, onPress, wide }: { label: string; on: boolean; onPress: () => void; wide?: boolean }) {
  return (
    <Pressable onPress={onPress} accessibilityLabel={label} style={({ pressed }) => [styles.choice, wide && styles.choiceWide, on && styles.choiceOn, pressed && { opacity: 0.6 }]}>
      <Text style={styles.choiceText}>{label}</Text>
    </Pressable>
  );
}

// Knob order (4 per row in portrait, 8 in landscape) and short labels where names repeat.
const SYNTH_KNOBS: { i: number; label?: string }[] = [
  { i: 2, label: 'Osc 2' }, { i: 3 }, { i: 4, label: 'Mix' }, { i: 16 },
  { i: 5 }, { i: 6, label: 'Reso' }, { i: 7, label: 'Env amt' }, { i: 17 },
  { i: 8, label: 'F Attack' }, { i: 9, label: 'F Decay' }, { i: 10, label: 'F Sustain' }, { i: 11, label: 'F Release' },
  { i: 12, label: 'Attack' }, { i: 13, label: 'Decay' }, { i: 14, label: 'Sustain' }, { i: 15, label: 'Release' },
];
const WAVE_SHORT = ['Saw', 'Sqr', 'Tri', 'Sin'];

function SynthPanel({ track }: { track: Track }) {
  const mode = usePanelMode();
  const toggle = usePanelToggle();
  // Which page the top half shows (the bottom's buttons light for theirs).
  const page = usePanelPage();
  const { updateTrack, beginGesture, endGesture, project } = useStore();
  const bpm = project.bpm;
  const [octave, setOctave] = useState(3); // lowest C shown = C3 (MIDI 48)
  // Game controller: octave buttons.
  useEffect(
    () =>
      onGamepadAction((a) => {
        if (a === 'octDown') setOctave((o) => Math.max(0, o - 1));
        else if (a === 'octUp') setOctave((o) => Math.min(7, o + 1));
      }),
    [],
  );
  // Keyboard helpers (per track, kept while the app runs): scale (root + type, -1 = off) and chord.
  const [scaleSel, setScaleSel] = useShared(`${track.id}:scale`, { root: 0, scale: -1 });
  const [chordSel, setChordSel] = useShared(`${track.id}:chord`, 'Off');
  const [chordNames, setChordNames] = useShared('chordNames', true);
  const scaleOn = scaleSel.scale >= 0;
  const mask = scaleMask(scaleSel.root, scaleSel.scale);
  const chordSteps = scaleOn ? SCALE_CHORDS.find((c) => c.name === chordSel)?.steps ?? 0 : 0;
  // Chord types work with or without a scale (in a scale they become scale-aware: built from the key's notes).
  const chordIv = chordSteps ? NO_NOTES : CHORDS.find((c) => c.name === chordSel)?.iv ?? NO_NOTES;
  const [strum, setStrum] = useShared(`${track.id}:strum`, 0);
  // Chord progression pads (top panel): key, progression, 7ths.
  // The key (root) is shared with the Scale page.
  const keyRoot = scaleSel.root;
  // The key and scale come from the Scale page (Major when it is off).
  const keySteps = scaleSel.scale >= 0 ? SCALES[scaleSel.scale].steps : MAJOR_STEPS;
  // Chord mode on: each key shows the chord it plays (e.g. Cmaj, Dm), by pitch class.
  const chordMarks = useMemo(() => {
    if (!chordNames || (!chordSteps && !chordIv.length)) return undefined;
    return Array.from({ length: 12 }, (_, pc) => {
      const notes = keyNotes(60 + pc, mask, chordIv, chordSteps);
      return notes && notes.length > 1 ? shortChord(customChord(notes, keyRoot, keySteps)) : '';
    });
  }, [chordNames, chordIv, chordSteps, mask, keyRoot, keySteps]);
  // custom[i]: a chord played on the keyboard while holding pad i (replaces its scale chord).
  const [progSel, setProgSel] = useShared<{ prog: number; sevenths: boolean; degrees: number[]; custom: (number[] | null)[] }>(`${track.id}:prog`, { prog: 0, sevenths: false, degrees: [0, 4, 5, 3], custom: [] });
  const padChord = (i: number) => {
    const own = progSel.custom[i];
    if (own && own.length) return customChord(own, keyRoot, keySteps);
    const c = progChord(keyRoot, keySteps, progSel.degrees[i], progSel.sevenths);
    return { ...c, root: c.notes[0] % 12 };
  };
  // The pad whose chord is being changed (long-press a pad), and the notes lit on the keyboard while a pad plays.
  const [editPad, setEditPad] = useShared<number | null>(`${track.id}:progEdit`, null);
  const [litKeys, setLitKeys] = useShared<number[]>(`${track.id}:lit`, NO_NOTES);
  // Arpeggiator: pattern, rate (synced to the tempo) and range.
  const [arpSel, setArpSel] = useShared(`${track.id}:arp`, { mode: 0, rate: 3, octaves: 1 });
  const arpStep = Math.round((60000 / Math.max(20, bpm)) * ARP_RATES[arpSel.rate].beats);
  // Custom pattern: per step the held note to play (0 = lowest), -1 = rest.
  const [arpPat, setArpPat] = useShared(`${track.id}:arpPat`, { len: 8, steps: [0, 1, 2, 3, 2, 1, 0, -1, 0, 1, 2, 3, 2, 1, 0, -1] });
  const arpPattern = useMemo(() => arpPat.steps.slice(0, arpPat.len), [arpPat]);
  const setStepNote = (i: number, row: number) =>
    setArpPat({ ...arpPat, steps: arpPat.steps.map((v, k) => (k === i ? (v === row ? -1 : row) : v)) });
  const chordOn = chordSteps > 0 || chordIv.length > 0;
  const { width: winW, height: winH } = useWindowDimensions();
  const landscape = winW > winH;
  const perRow = landscape ? 8 : 4;
  const v = track.synth;
  const setParam = (i: number, value: number, record = true) => updateTrack(track.id, (t) => ({ ...t, synth: t.synth.map((x, k) => (k === i ? value : x)) }), record);
  const knob = ({ i, label }: { i: number; label?: string }) => {
    const d = SYNTH_PARAMS[i];
    return (
      <View key={d.key} style={styles.synthKnob}>
        <Knob
          label={label ?? d.label}
          help={`Synth ${d.key}`}
          value={v[i]}
          min={d.min}
          max={d.max}
          log={d.curve === 'log'}
          step={d.key === 'osc2Semitones' ? 1 : undefined}
          bipolar={d.min < 0}
          defaultValue={SYNTH_DEFAULT[i]}
          format={d.format}
          onChange={(x) => setParam(i, x, false)}
          onStart={beginGesture}
          onEnd={endGesture}
          color={track.color}
          size={landscape ? 30 : 36}
        />
      </View>
    );
  };
  const waves = (i: number) => (
    <View style={styles.waveRow}>
      <Text style={styles.waveLabel}>{SYNTH_PARAMS[i].label}</Text>
      {WAVE_SHORT.map((w, k) => (
        <Button key={w} small label={w} help={`Synth ${SYNTH_PARAMS[i].key}`} active={(v[i] | 0) === k} onPress={() => setParam(i, k)} />
      ))}
    </View>
  );
  const rows: (typeof SYNTH_KNOBS)[] = [];
  for (let k = 0; k < SYNTH_KNOBS.length; k += perRow) rows.push(SYNTH_KNOBS.slice(k, k + perRow));

  // Everything fits on one screen: the keyboard takes the space that is left. On the control
  // surface the Pads tab shows the keyboard, the Sample tab (knobs) the sound.
  // The knobs alone (Instrument tab of the control surface) scroll if they don't fit.
  // Scale / Chord / Arp settings: shown in the top half (their buttons are on the control surface).
  const settings: Record<'scale' | 'chord' | 'arp', React.ReactNode> = {
    scale: (
      <>
        <Text style={styles.choiceTitle}>Scale</Text>
        <View style={styles.choiceRow}>
          <Choice label="Off" on={!scaleOn} onPress={() => setScaleSel({ ...scaleSel, scale: -1 })} wide />
          {SCALES.map((sc, i) => (
            <Choice key={sc.name} label={sc.name} on={scaleSel.scale === i} onPress={() => setScaleSel({ ...scaleSel, scale: i })} wide />
          ))}
        </View>
        <Text style={styles.choiceTitle}>Root</Text>
        <View style={styles.choiceRow}>
          {ROOTS.map((r, i) => (
            <Choice key={r} label={r} on={scaleSel.root === i} onPress={() => setScaleSel({ root: i, scale: scaleSel.scale < 0 ? 0 : scaleSel.scale })} />
          ))}
        </View>
      </>
    ),
    chord: (
      <>
          <View style={styles.choiceRow}>
            <Choice label="Off" on={!chordOn} onPress={() => setChordSel('Off')} />
            {/* Show / hide the chord names on the keyboard's keys. */}
            <Choice label="Names" on={chordNames} onPress={() => setChordNames(!chordNames)} wide />
          </View>
          {scaleOn ? (
            <>
              <Text style={styles.choiceTitle}>{`In ${ROOTS[scaleSel.root]} ${SCALES[scaleSel.scale].name}`}</Text>
              <View style={styles.choiceRow}>
                {SCALE_CHORDS.map((c) => (
                  <Choice key={c.name} label={c.name} on={chordSel === c.name} onPress={() => setChordSel(c.name)} />
                ))}
              </View>
            </>
          ) : null}
          <Text style={styles.choiceTitle}>Chords</Text>
          <View style={styles.choiceRow}>
            {CHORDS.map((c) => (
              <Choice key={c.name} label={c.name} on={chordSel === c.name} onPress={() => setChordSel(c.name)} />
            ))}
          </View>
          {/* Strum: the chord's notes one after another, low to high. */}
          <Slider compact label="Strum" help="Strum" value={strum} min={0} max={200} step={5} defaultValue={0} format={(v) => (v ? `${Math.round(v)} ms` : 'Off')} onChange={(v) => setStrum(Math.round(v))} />
      </>
    ),
    // Fits the top half without scrolling: compact segmented rows, then the pattern grid fills the rest.
    arp: (
      <View style={styles.arpPage}>
        <Seg items={ARP_MODES} on={arpSel.mode} onPick={(i) => setArpSel({ ...arpSel, mode: i })} />
        <View style={styles.arpLine}>
          <Text style={styles.segLabel}>Rate</Text>
          <View style={{ flex: 1 }}>
            <Seg items={ARP_RATES.map((r) => r.name)} on={arpSel.rate} onPick={(i) => setArpSel({ ...arpSel, rate: i, mode: arpSel.mode || 1 })} />
          </View>
        </View>
        {/* Octaves and steps (steps are for Custom) together in one row. */}
        <View style={styles.arpLine}>
          <Text style={styles.segLabel}>Oct</Text>
          <View style={{ flex: 3 }}>
            <Seg items={['1', '2', '3']} on={arpSel.octaves - 1} onPick={(i) => setArpSel({ ...arpSel, octaves: i + 1, mode: arpSel.mode || 1 })} />
          </View>
          <Text style={styles.segLabel}>Steps</Text>
          <View style={{ flex: 4 }}>
            <Seg items={ARP_LENGTHS.map(String)} on={ARP_LENGTHS.indexOf(arpPat.len)} onPick={(i) => setArpPat({ ...arpPat, len: ARP_LENGTHS[i] })} dim={arpSel.mode !== 6} />
          </View>
        </View>
        {/* Custom pattern (rows: held notes, 1 = lowest; empty column = rest). Tap to set, tap again to clear.
            Editing it switches the arpeggiator to Custom. */}
        <View style={[styles.arpGrid, arpSel.mode !== 6 && { opacity: 0.4 }]}>
          {Array.from({ length: ARP_ROWS }, (_, r) => ARP_ROWS - 1 - r).map((row) => (
            <View key={row} style={styles.arpRow}>
              <Text style={styles.arpRowLabel}>{row + 1}</Text>
              {arpPattern.map((v, i) => (
                <Pressable
                  key={i}
                  accessibilityLabel={`Step ${i + 1} note ${row + 1}`}
                  onPress={() => {
                    setStepNote(i, row);
                    if (arpSel.mode !== 6) setArpSel({ ...arpSel, mode: 6 });
                  }}
                  style={[styles.arpCell, i % 4 === 0 && styles.arpCellBeat, v === row && { backgroundColor: track.color }]}
                />
              ))}
            </View>
          ))}
        </View>
      </View>
    ),
  };
  if (mode === 'sample' && page === 'arp') return <View style={[styles.synth, { paddingTop: 8 }]}>{settings.arp}</View>;
  if (mode === 'sample' && page === 'prog') {
    // Chord progression in the Scale page's key: pick a progression; tap the big pads to play its chords.
    // Tap a pad to play it and select it; change its chord, or remove (−) / copy (+) it, in the row above.
    const pickProg = (i: number) => setProgSel({ ...progSel, prog: i, degrees: PROGRESSIONS[i], custom: [] });
    const degrees = progSel.degrees;
    const edited = progSel.custom.some((c) => c && c.length) || !PROGRESSIONS.some((p) => p.join() === degrees.join());
    const progName = (p: number[]) => p.map((d) => progChord(keyRoot, keySteps, d, false).roman).join('–');
    // The selected pad (its chord can be changed below the progressions).
    const sel = Math.min(editPad ?? 0, degrees.length - 1);
    return (
      <View style={[styles.synth, styles.arpPage, { paddingTop: 8 }]}>
        {/* Progressions and the selected pad's chord, both shown (tap a pad to select it). */}
        <Seg items={PROGRESSIONS.slice(0, 4).map(progName)} on={edited ? -1 : progSel.prog} onPick={pickProg} />
        <View style={styles.arpLine}>
          <View style={{ flex: 4 }}>
            <Seg items={PROGRESSIONS.slice(4).map(progName)} on={edited ? -1 : progSel.prog - 4} onPick={(i) => pickProg(i + 4)} />
          </View>
          <View style={{ flex: 1 }}>
            <Seg items={['7th']} on={progSel.sevenths ? 0 : -1} onPick={() => setProgSel({ ...progSel, sevenths: !progSel.sevenths })} />
          </View>
        </View>
        <View style={styles.arpLine}>
          <Text style={styles.segLabel}>{`Pad ${sel + 1}`}</Text>
          <View style={{ flex: keySteps.length }}>
            <Seg
              items={Array.from({ length: keySteps.length }, (_, d) => progChord(keyRoot, keySteps, d, false).roman)}
              on={progSel.custom[sel]?.length ? -1 : degrees[sel] % keySteps.length}
              onPick={(d) => setProgSel({ ...progSel, degrees: degrees.map((x, k) => (k === sel ? d : x)), custom: degrees.map((_, k) => (k === sel ? null : progSel.custom[k] ?? null)) })}
            />
          </View>
          <View style={{ flex: 2 }}>
            <Seg
              items={['−', '+']}
              on={-1}
              onPick={(i) => {
                if (i === 0 && degrees.length > 1) {
                  setProgSel({ ...progSel, degrees: degrees.filter((_, k) => k !== sel), custom: degrees.map((_, k) => progSel.custom[k] ?? null).filter((_, k) => k !== sel) });
                  setEditPad(Math.min(sel, degrees.length - 2));
                } else if (i === 1 && degrees.length < 8) {
                  const cu = degrees.map((_, k) => progSel.custom[k] ?? null);
                  setProgSel({ ...progSel, degrees: [...degrees.slice(0, sel + 1), degrees[sel], ...degrees.slice(sel + 1)], custom: [...cu.slice(0, sel + 1), cu[sel], ...cu.slice(sel + 1)] });
                  setEditPad(sel + 1);
                }
              }}
            />
          </View>
        </View>
        <View style={styles.progPads}>
          {degrees.map((_, i) => {
            const c = padChord(i);
            return (
              <ChordPad
                key={i}
                slot={track.slot}
                notes={c.notes}
                roman={c.roman}
                name={c.name}
                color={track.color}
                editing={sel === i}
                modified={!!progSel.custom[i]?.length || PROGRESSIONS[progSel.prog]?.[i] !== degrees[i]}
                onDown={() => {
                  setEditPad(i);
                  // Keys held on the keyboard (played or a Chord-page chord): they become this pad's chord.
                  const held = heldNotes.get(track.id) ?? NO_NOTES;
                  if (held.length) {
                    setProgSel({ ...progSel, custom: progSel.degrees.map((_, k) => (k === i ? held : progSel.custom[k] ?? null)) });
                    return;
                  }
                  // Played through the keyboard: always its own chord; the strum and the arpeggiator apply.
                  setLitKeys(c.notes);
                }}
                onUp={() => setLitKeys(NO_NOTES)}
                onEdit={() => setEditPad(i)}
              />
            );
          })}
        </View>
      </View>
    );
  }
  if (mode === 'sample' && page && page !== 'sound') {
    return (
      <ScrollView style={styles.synth} contentContainerStyle={{ gap: 8, paddingTop: 10, paddingBottom: 12 }}>
        {settings[page as 'scale' | 'chord' | 'arp']}
      </ScrollView>
    );
  }

  // MIDI out: its sound page picks where the notes go.
  if (mode === 'sample' && track.type === 'midi') return <MidiOutPage track={track} />;
  if (mode === 'sample' && track.type === 'soundfont') return <SoundFontPage track={track} />;

  const Box = mode === 'sample' ? ScrollView : View;
  return (
    <Box style={styles.synth} {...(mode === 'sample' ? { contentContainerStyle: { gap: 8, paddingBottom: 12 } } : {})}>
      {/* Control surface: knobs, scale, chord and arp open their page in the top half; same button size as the pads' row. */}
      {toggle ? (
        <View style={[styles.funcs, styles.funcsOneRow, { paddingTop: 6 }]}>
          <MpcButton label="SOUND" led={page === 'sound'} onPress={() => toggle?.('sound')} />
          {/* Icons only; lit while on or while their page is open. */}
          <MpcButton label="SCALE" led={scaleOn || page === 'scale'} onPress={() => toggle?.('scale')} />
          <MpcButton label="CHORD" led={chordOn || page === 'chord'} onPress={() => toggle?.('chord')} />
          <MpcButton label="ARP" led={arpSel.mode > 0 || page === 'arp'} onPress={() => toggle?.('arp')} />
          <MpcButton label="PROG" led={page === 'prog'} onPress={() => toggle?.('prog')} />
          <View style={styles.funcsGap} />
        </View>
      ) : null}
      {mode !== 'pads' ? (<>
      <View style={[styles.synthTop, landscape && { flexWrap: 'nowrap' }]}>
        {SYNTH_PRESETS.map((p) => (
          <Button key={p.name} small label={p.name} help="Synth preset" onPress={() => updateTrack(track.id, (t) => ({ ...t, synth: [...p.values] }))} />
        ))}
        {landscape ? (
          <>
            <View style={{ flex: 1 }} />
            {waves(0)}
            {waves(1)}
          </>
        ) : null}
      </View>
      {landscape ? null : (
        <View style={styles.synthTop}>
          {waves(0)}
          {waves(1)}
        </View>
      )}
      {rows.map((r, k) => (
        <View key={k} style={styles.knobRow}>
          {r.map(knob)}
        </View>
      ))}
      </>) : null}
      {mode === 'sample' ? null : (
      /* Octave arrows beside the keyboard, so the keyboard gets all the height that is left. */
      <View style={styles.keysRow}>
        <HelpPressable help="Octave down" onPress={() => setOctave((o) => Math.max(0, o - 1))} style={({ pressed }) => [styles.octBtn, pressed && { opacity: 0.6 }]} accessibilityLabel="Octave down">
          <MaterialCommunityIcons name="menu-left" size={ICON_SIZE} color={C.text} />
          <Text style={styles.octText}>C{octave}</Text>
        </HelpPressable>
        <HelpArea k="Keyboard" style={{ flex: 1, gap: 4 }}>
          {/* Portrait: two rows of one octave each (big keys), the higher octave on top; landscape: one row of two.
              One keyboard, so chords and the arpeggiator light notes in either row. */}
          <Keyboard slot={track.slot} baseNote={(octave + 1) * 12} octaves={landscape ? 2 : 1} rows={landscape ? 1 : 2} scale={mask} chord={chordIv} chordSteps={chordSteps} strum={strum} arp={arpSel.mode} arpStep={arpStep} arpOctaves={arpSel.octaves} arpPattern={arpPattern} hold={litKeys} marks={chordMarks}
            // The notes the fingers hold now; a progression pad pressed meanwhile takes them as its chord.
            onNotes={(e) => {
              heldNotes.set(track.id, e.nativeEvent.notes);
            }} style={{ flex: 1 }} />
        </HelpArea>
        <HelpPressable help="Octave up" onPress={() => setOctave((o) => Math.min(7, o + 1))} style={({ pressed }) => [styles.octBtn, pressed && { opacity: 0.6 }]} accessibilityLabel="Octave up">
          <MaterialCommunityIcons name="menu-right" size={ICON_SIZE} color={C.text} />
          <Text style={styles.octText}>C{octave + 2}</Text>
        </HelpPressable>
      </View>
      )}
    </Box>
  );
}

// ------------------------------------------------------------------------------------------------
// Audio track
// ------------------------------------------------------------------------------------------------

function AudioPanel({ track }: { track: Track }) {
  const { updateTrack, update } = useStore();
  const [busy, setBusy] = useState(false);
  const source = track.inputSource ?? 'mic';
  const importFile = async () => {
    const r = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
    if (r.canceled) return;
    setBusy(true);
    try {
      const a = await Daw.importAudio(r.assets[0].uri);
      const name = r.assets[0].name;
      update((p) => {
        const clip: AudioClip = {
          id: uid('c'),
          kind: 'audio',
          start: Math.round(getTransportNow().tick),
          length: framesToTicks(a.frames, p.bpm, a.sampleRate),
          assetId: a.assetId,
          offsetFrames: 0,
          frames: a.frames,
          sampleRate: a.sampleRate,
          name,
        };
        return addAudioClip(p, track.id, clip, clip.start);
      });
    } catch (e) {
      notify('Could not import', String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={styles.body}>
      <View style={ui.row}>
        <Button help="Audio arm" label={track.armed ? '● Armed for recording' : 'Arm for recording'} active={track.armed} color={track.armed ? C.rec : undefined} onPress={() => updateTrack(track.id, (t) => ({ ...t, armed: !t.armed }))} />
        <Button help="Audio import" label={busy ? 'Importing…' : 'Import audio file'} onPress={importFile} disabled={busy} />
      </View>
      <Text style={ui.section}>Record from</Text>
      <View style={ui.row}>
        <Button help="Audio mic" label="Microphone" active={source === 'mic'} onPress={() => updateTrack(track.id, (t) => ({ ...t, inputSource: 'mic' }))} />
        <Button help="Audio browser" label="Web browser" active={source === 'browser'} onPress={() => updateTrack(track.id, (t) => ({ ...t, inputSource: 'browser', armed: true }))} />
        <Button
          help="Audio phone"
          label={IS_EXPO_GO ? 'Phone audio (app only)' : 'Phone audio'}
          active={source === 'phone'}
          disabled={IS_EXPO_GO}
          onPress={() => updateTrack(track.id, (t) => ({ ...t, inputSource: 'phone', armed: true }))}
        />
      </View>
      {source === 'browser' ? (
        <>
          <Button help="Audio open browser" label="🌐 Open browser" active onPress={() => openWebRecorder(track.id)} />
          <Text style={styles.help}>
            Opens a browser inside the app. Find a video or song (YouTube, SoundCloud…), play it, and press ● at the bottom to record what the page plays. Press ■ to stop: the take is added to this track at the playhead.{'\n'}
            Only audio from the page itself is recorded. Some sites block it (for example music behind DRM, or players inside other sites&apos; frames).
          </Text>
        </>
      ) : source === 'phone' ? (
        <Text style={styles.help}>
          Records what other apps play, like a YouTube video.{'\n'}
          1. Press ● and allow the recording prompt (choose “Entire screen” if Android asks).{'\n'}
          2. Switch to YouTube and play the video. Recording keeps going in the background.{'\n'}
          3. Come back and press ● or ■ to stop. The take appears as a clip on this track.{'\n'}
          The DAW&apos;s own sound isn&apos;t recorded. Some apps block capture, and phone calls never are.
        </Text>
      ) : (
        <Text style={styles.help}>
          Arm this track, then press ● to record from the microphone. Recording starts from the playhead; press ● or ■ to stop and the take appears as a clip. Imported files are placed at the playhead.
        </Text>
      )}
      <AudioCount track={track} />
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  mpc: { flex: 1, padding: 8, gap: 6 },
  mpcLandscape: { flexDirection: 'row' },
  mpcColumn: { gap: 6 },
  mpcFill: { flex: 1 },
  funcsBottom: { marginTop: 'auto' },
  mpcLeft: { flex: 1, gap: 6 },
  padArea: { flex: 1, justifyContent: 'flex-start' },
  screen: { backgroundColor: A('#0b0c0e'), borderRadius: 10, borderWidth: 2, borderColor: A('#2a2b30'), padding: 6, gap: 4 },
  screenHead: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  screenPad: { color: C.accent, fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'] },
  screenName: { color: C.text, fontSize: 14, fontWeight: '700', flex: 1 },
  screenMeta: { color: C.dim, fontSize: 11, fontVariant: ['tabular-nums'] },
  focusValue: { fontSize: 12, fontWeight: '800', letterSpacing: 1 },
  unavailable: { opacity: 0.35 },
  screenEmpty: { height: 84, borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: A('#ffffff22'), alignItems: 'center', justifyContent: 'center' },
  screenEmptyText: { color: C.dim, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  qlinks: { flexDirection: 'row', justifyContent: 'space-around', backgroundColor: C.panel, borderRadius: 10, paddingVertical: 4 },
  funcs: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  funcsOneRow: { flexWrap: 'nowrap' },
  mpcBtn: { flexGrow: 1, flexBasis: 0, flexShrink: 1, minHeight: 40, borderRadius: 6, backgroundColor: A('#26272c'), borderBottomWidth: 3, borderBottomColor: A('#141518'), flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 6 },
  // The strip spans the waveform's width; its end buttons sit just outside it.
  // One piece, with the same inset as the waveform inside the screen (padding 6 + border 2).
  strip: { height: 34, marginHorizontal: 8, borderRadius: 6, backgroundColor: A('#0b0c0e'), borderWidth: 1, borderColor: A('#2a2b30'), overflow: 'hidden' },
  stripEnd: { position: 'absolute', top: 0, bottom: 0, width: STRIP_END, alignItems: 'center', justifyContent: 'center' },
  stripLines: { position: 'absolute', left: STRIP_END, right: STRIP_END, top: 7, bottom: 7, flexDirection: 'row', justifyContent: 'space-between' },
  stripLine: { width: 1, backgroundColor: A('#3a3b42') },
  stripLabelWrap: { position: 'absolute', alignSelf: 'center', top: 8, paddingHorizontal: 6, backgroundColor: A('#0b0c0e') },
  stripEndText: { color: A('#c8c8d0'), fontSize: 18, fontWeight: '600' },
  stripLabel: { color: A('#ffffff88'), fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  params: { flexDirection: 'row', gap: 6 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  tool: { width: 40, height: 34, borderRadius: 6, backgroundColor: A('#26272c'), borderWidth: 1.5, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  ptrHead: { width: 10, height: 10, borderRadius: 2, alignItems: 'center', justifyContent: 'center' },
  ptrLetter: { color: A('#000'), fontSize: 7, fontWeight: '900', lineHeight: 9 },
  ptrLine: { width: 1.5, height: 14 },
  badge: { position: 'absolute', right: -7, bottom: -5 },
  funcs4: { flexWrap: 'nowrap' },
  mpcBtnLabel: { color: C.text, fontSize: 12, fontWeight: '800', flexShrink: 1 },
  funcsGap: { flexGrow: 1, flexBasis: 0, flexShrink: 1 },
  choiceScrim: { flex: 1, backgroundColor: A('#0005') },
  choiceBubble: { position: 'absolute', backgroundColor: C.panel, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 10, gap: 8 },
  choiceTitle: { color: C.dim, fontSize: 12, fontWeight: '700' },
  choiceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: { minWidth: 48, height: 34, paddingHorizontal: 6, borderRadius: 8, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  choiceWide: { minWidth: 82 },
  choiceOn: { backgroundColor: C.accentDim },
  arpPage: { flex: 1, gap: 6 },
  arpLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  seg: { flexDirection: 'row', gap: 3, height: 32 },
  segItem: { flex: 1, borderRadius: 7, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2 },
  segOn: { backgroundColor: C.accent },
  segText: { color: C.text, fontSize: 11, fontWeight: '800' },
  segLabel: { color: C.dim, fontSize: 11, fontWeight: '700', width: 34 },
  arpGrid: { flex: 1, gap: 3, minHeight: 0 },
  progPads: { flex: 1, flexDirection: 'row', gap: 6, minHeight: 0 },
  progPad: { flex: 1, borderRadius: 10, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 2, borderColor: 'transparent' },
  progPadEdit: { borderColor: C.accent },
  progNotes: { color: C.dim, fontSize: 11, fontWeight: '600', textAlign: 'center', paddingHorizontal: 4 },
  progRoman: { color: C.text, fontSize: 22, fontWeight: '800' },
  progName: { color: C.dim, fontSize: 13, fontWeight: '700' },
  arpRow: { flex: 1, flexDirection: 'row', gap: 3, alignItems: 'stretch' },
  arpRowLabel: { width: 14, color: C.dim, fontSize: 11, fontWeight: '700', textAlign: 'center', alignSelf: 'center' },
  arpCell: { flex: 1, borderRadius: 5, backgroundColor: C.raised },
  arpCellBeat: { borderLeftWidth: 2, borderLeftColor: C.line },
  choiceText: { color: C.text, fontSize: 12, fontWeight: '800' },
  chopType: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  chopTypeNum: { color: C.text, fontSize: 11, fontWeight: '800' },
  chopTypeText: { color: C.text, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 },
  toolSep: { width: 1, height: 22, backgroundColor: A('#3c3d44'), marginHorizontal: 4 },
  mpcBtnCompact: { paddingHorizontal: 2, gap: 3 },
  mpcBtnTextCompact: { fontSize: 10, letterSpacing: 0 },
  mpcBtnOn: { backgroundColor: C.accent, borderBottomColor: A('#a8381c') },
  mpcBtnText: { color: A('#d8d8de'), fontSize: 11, fontWeight: '800', letterSpacing: 0.8 },
  led: { width: 7, height: 7, borderRadius: 4, backgroundColor: A('#3a2a26') },
  ledOn: { backgroundColor: A('#ff5c33'), shadowColor: A('#ff5c33'), shadowOpacity: 0.9, shadowRadius: 4 },
  empty: { color: C.dim, padding: 24, textAlign: 'center' },
  title: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 5 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  titleText: { color: C.text, fontSize: 16, fontWeight: '700' },
  body: { flex: 1, padding: 12, gap: 10 },
  grid: { width: '100%', aspectRatio: 1, maxWidth: 480, alignSelf: 'center' },
  padName: { color: C.text, fontSize: 15, fontWeight: '600' },
  label: { color: C.dim, fontSize: 12, minWidth: 44 },
  keysBar: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  keyboard: { height: 150, marginHorizontal: 8 },
  synth: { flex: 1, paddingHorizontal: 8, paddingBottom: 8, gap: 4 },
  midiHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  midiTitle: { flex: 1, color: C.text, fontSize: 15, fontWeight: '700' },
  midiRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, height: 46, borderRadius: 10, borderWidth: 1.5, borderColor: 'transparent', backgroundColor: C.panel },
  sfRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, height: 42, borderRadius: 10, borderWidth: 1.5, borderColor: 'transparent', backgroundColor: C.panel },
  sfNum: { color: C.dim, fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'], width: 56 },
  midiApp: { width: 24, height: 24, borderRadius: 5 },
  midiName: { flex: 1, color: C.text, fontSize: 14, fontWeight: '600' },
  midiLabel: { color: C.dim, fontSize: 12, fontWeight: '600' },
  midiChannels: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  midiCh: { width: '11.5%', height: 34, borderRadius: 8, backgroundColor: C.panel, alignItems: 'center', justifyContent: 'center' },
  midiChText: { color: C.text, fontSize: 13, fontWeight: '700' },
  midiNote: { color: C.dim, fontSize: 12, lineHeight: 17 },
  synthTop: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  waveRow: { flexDirection: 'row', gap: 4, alignItems: 'center' },
  waveLabel: { color: C.dim, fontSize: 11, width: 36 },
  knobRow: { flexDirection: 'row', justifyContent: 'space-around' },
  synthKnob: { flex: 1, alignItems: 'center' },
  keysRow: { flex: 1, minHeight: 50, flexDirection: 'row', gap: 4 },
  octBtn: { width: 34, borderRadius: 6, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center', gap: 2 },
  octArrow: { color: C.text, fontSize: 14 },
  octText: { color: C.dim, fontSize: 10 },
  help: { color: C.dim, fontSize: 13, lineHeight: 19 },
}));

function AudioCount({ track }: { track: Track }) {
  const { project } = useStore();
  const n = project.patterns.reduce((k, p) => k + (p.audio?.[track.id]?.length ?? 0), 0);
  return (
    <Text style={styles.help}>
      {n} clip{n === 1 ? '' : 's'} on this track (across all patterns).
    </Text>
  );
}
