import * as DocumentPicker from 'expo-document-picker';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import React from 'react';
import { PanResponder, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { Daw, IS_EXPO_GO, Keyboard, PadGrid, useEngineCacheVersion } from '../../modules/daw-engine';
import type { Slice } from '../chop';
import { SampleEditor } from '../SampleEditor';
import { Button, C, Knob, Slider, ui } from '../ui';
import { Waveform } from '../Waveform';
import { addAudioClip, AudioClip, framesToTicks, PadState, Track, uid } from './model';
import { getTransportNow, KIT_NAMES, useStore } from './store';
import { SYNTH_DEFAULT, SYNTH_PARAMS, SYNTH_PRESETS, WAVE_NAMES } from './synth';
import { notify } from './Transport';
import { openWebRecorder } from './WebRecorder';

export function InstrumentPanel() {
  const { project, selectedTrackId } = useStore();
  const track = project.tracks.find((t) => t.id === selectedTrackId);
  if (!track) return <Text style={styles.empty}>Select a track on the Tracks tab.</Text>;
  return (
    <View style={{ flex: 1 }}>
      <View style={styles.title}>
        <View style={[styles.dot, { backgroundColor: track.color }]} />
        <Text style={styles.titleText}>{track.name}</Text>
        <Text style={ui.dim}>{track.type === 'sampler' ? 'Sampler' : track.type === 'synth' ? 'Synth' : 'Audio track'}</Text>
      </View>
      {track.type === 'sampler' ? <SamplerPanel track={track} /> : track.type === 'synth' ? <SynthPanel track={track} /> : <AudioPanel track={track} />}
    </View>
  );
}

// ------------------------------------------------------------------------------------------------
// Sampler
// ------------------------------------------------------------------------------------------------

function SamplerPanel({ track }: { track: Track }) {
  const { updateTrack, update, beginGesture, endGesture } = useStore();
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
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

  const assignSlices = (slices: Slice[], firstPad: number) => {
    const src = track.pads[selected];
    const base = src.label.replace(/ \d+$/, '') || `Pad ${selected + 1}`;
    slices.forEach((_, i) => {
      const dst = firstPad + i;
      if (dst !== selected) Daw.copyPad(track.slot, selected, dst);
    });
    update((p) => ({
      ...p,
      tracks: p.tracks.map((t) =>
        t.id !== track.id
          ? t
          : {
              ...t,
              pads: t.pads.map((pd, k) => {
                const i = k - firstPad;
                if (i < 0 || i >= slices.length) return pd;
                return { ...pd, label: `${base} ${i + 1}`, start: slices[i].start, end: slices[i].end, gain: 1, pitch: 0, gate: false, mono: true, chop: k === selected ? src.chop : [0], version: pd.version + 1 };
              }),
            },
      ),
    }));
    setEditing(false);
    setSelected(firstPad);
  };

  const hasSample = pad.label !== '';
  const cacheVersion = useEngineCacheVersion();
  const info = useMemo(() => Daw.getSampleInfo(track.slot, selected), [track.slot, selected, pad.version, cacheVersion]);
  const frames = info.frames;
  const sr = info.sampleRate || 48000;
  const start = Math.min(pad.start, Math.max(0, frames - 1));
  const end = pad.end < 0 || pad.end > frames ? frames : pad.end;

  // Touch strip (MPC style): it sets whichever knob you touched last; with ZOOM on, it zooms
  // the waveform instead. The waveform view is kept per pad and reset when the sample changes.
  const [focus, setFocus] = useState<'level' | 'tune' | 'start' | 'end'>('start');
  const [zoomMode, setZoomMode] = useState(false);
  const [view, setView] = useState<{ s: number; e: number }>({ s: 0, e: 0 });
  useEffect(() => setView({ s: 0, e: frames }), [selected, pad.version, frames]);
  const vs = Math.max(0, Math.min(view.s, frames));
  const ve = view.e > vs ? Math.min(view.e, frames) : frames;
  // The strip's end buttons nudge the focused parameter by one small step.
  const nudge = (d: number) => {
    if (focus === 'level') setPad(selected, { gain: Math.max(0, Math.min(2, Math.round((pad.gain + d * 0.01) * 100) / 100)) });
    else if (focus === 'tune') setPad(selected, { pitch: Math.max(-24, Math.min(24, pad.pitch + d)) });
    else {
      const step = Math.max(1, Math.round((ve - vs) / 200));
      if (focus === 'start') setPad(selected, { start: Math.max(0, Math.min(start + d * step, end - 64)) });
      else {
        const e = Math.max(start + 64, Math.min(end + d * step, frames));
        setPad(selected, { end: e >= frames ? -1 : e });
      }
    }
  };
  const zoomBy = (f: number) => {
    if (!frames) return;
    // Zoom around the marker being edited (End when End is focused, else Start).
    const anchor = focus === 'end' ? end : start;
    const span = Math.max(256, Math.min(frames, (ve - vs) / f));
    let s0 = anchor - ((anchor - vs) / (ve - vs)) * span;
    s0 = Math.max(0, Math.min(frames - span, s0));
    setView({ s: s0, e: s0 + span });
  };
  const fmt = (f: number) => {
    const ms = (f / sr) * 1000;
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
  };

  // Playhead on the screen: runs through the pad's region when the pad is hit.
  const [playhead, setPlayhead] = useState<number | undefined>(undefined);
  const anim = useRef<{ raf: number; t0: number } | null>(null);
  const runPlayhead = (p: number) => {
    const ps = track.pads[p];
    if (!ps.label || anim.current?.raf) cancelAnimationFrame(anim.current?.raf ?? 0);
    if (!ps.label) return;
    const inf = Daw.getSampleInfo(track.slot, p);
    if (!inf.frames) return;
    const s0 = Math.min(ps.start, inf.frames - 1);
    const e0 = ps.end < 0 || ps.end > inf.frames ? inf.frames : ps.end;
    const rate = (inf.sampleRate || 48000) * Math.pow(2, ps.pitch / 12);
    const t0 = Date.now();
    const tick = () => {
      const f = s0 + ((Date.now() - t0) / 1000) * rate;
      if (f >= e0) {
        setPlayhead(undefined);
        anim.current = null;
        return;
      }
      setPlayhead(f);
      anim.current = { raf: requestAnimationFrame(tick), t0 };
    };
    tick();
  };

  // Landscape: controls on the left, pads on the right (like an MPC on its side).
  // Everything fits on one screen: the pads take whatever space is left, as a square.
  const { width: winW, height: winH } = useWindowDimensions();
  const landscape = winW > winH;
  const [padArea, setPadArea] = useState({ w: 0, h: 0 });
  // Leave room at the bottom for the floating full-screen button.
  const padSize = Math.max(0, Math.min(padArea.w, padArea.h - (landscape ? 0 : 50)));
  const pads = (
    <PadGrid
      slot={track.slot}
      style={{ width: padSize, height: padSize, alignSelf: 'center' }}
      labels={track.pads.map((p) => p.label)}
      selectedPad={selected}
      onPadDown={(e) => {
        setSelected(e.nativeEvent.pad);
        runPlayhead(e.nativeEvent.pad);
      }}
    />
  );

  return (
    <View style={[styles.mpc, landscape && styles.mpcLandscape]}>
      <View style={landscape ? styles.mpcLeft : styles.mpcColumn}>
      {/* ---- screen ---- */}
      <View style={styles.screen}>
        <View style={styles.screenHead}>
          <Text style={styles.screenPad}>{padName(selected)}</Text>
          <Text style={styles.screenName} numberOfLines={1}>
            {pad.label || 'Empty pad'}
          </Text>
          <Text style={styles.screenMeta}>{frames ? `${fmt(end - start)} · ${(sr / 1000).toFixed(1)}k` : ''}</Text>
        </View>
        {frames ? (
          <Waveform
            slot={track.slot}
            pad={selected}
            version={pad.version}
            frames={frames}
            viewStart={vs}
            viewEnd={ve}
            height={landscape ? 52 : 84}
            keep={[start, end]}
            cursor={playhead}
            markers={[
              { frame: start, color: '#4cd964', draggable: true, label: 'S' },
              { frame: end, color: C.accent, draggable: true, label: 'E' },
            ]}
            onTap={(f) => {
              Daw.previewRegion(track.slot, selected, f, end);
            }}
            onMarkerMove={(i, f) => {
              if (i === 0) setPad(selected, { start: Math.max(0, Math.min(f, end - 64)) }, false);
              else {
                const e = Math.max(start + 64, Math.min(f, frames));
                setPad(selected, { end: e >= frames ? -1 : e }, false);
              }
            }}
          />
        ) : (
          <Pressable onPress={load} style={styles.screenEmpty}>
            <Text style={styles.screenEmptyText}>{loading ? 'LOADING…' : 'NO SAMPLE · TAP TO LOAD'}</Text>
          </Pressable>
        )}
      </View>

      {/* ---- touch strip + zoom ---- */}
      {frames ? (
        <TouchStrip
          zoomMode={zoomMode}
          color={zoomMode ? '#ffffff' : focus === 'start' ? '#4cd964' : focus === 'end' ? C.accent : track.color}
          label={zoomMode ? 'ZOOM' : focus.toUpperCase()}
          position={
            zoomMode
              ? (vs + ve) / 2 / frames
              : focus === 'level'
                ? pad.gain / 2
                : focus === 'tune'
                  ? (pad.pitch + 24) / 48
                  : ((focus === 'start' ? start : end) - vs) / Math.max(1, ve - vs)
          }
          onStart={beginGesture}
          onEnd={endGesture}
          onSlide={(n, dn) => {
            if (zoomMode) return zoomBy(Math.exp(dn * 3));
            // Start / End follow the finger along the waveform above (the strip is as wide).
            if (focus === 'level') setPad(selected, { gain: Math.max(0, Math.min(2, n * 2)) }, false);
            else if (focus === 'tune') setPad(selected, { pitch: Math.round(n * 48 - 24) }, false);
            else {
              const f = Math.round(vs + n * (ve - vs));
              if (focus === 'start') setPad(selected, { start: Math.max(0, Math.min(f, end - 64)) }, false);
              else {
                const e = Math.max(start + 64, Math.min(f, frames));
                setPad(selected, { end: e >= frames ? -1 : e }, false);
              }
            }
          }}
          onLeft={() => {
            if (zoomMode) return zoomBy(1 / 1.6);
            nudge(-1);
          }}
          onRight={() => {
            if (zoomMode) return zoomBy(1.6);
            nudge(1);
          }}
          leftIcon={zoomMode ? 'magnify-minus-outline' : 'minus'}
          rightIcon={zoomMode ? 'magnify-plus-outline' : 'plus'}
        />
      ) : null}
      {frames ? (
        <View style={styles.zoomRow}>
          <MpcButton compact label={zoomMode ? 'ZOOM ON' : 'ZOOM'} led={zoomMode} onPress={() => setZoomMode((z) => !z)} />
          {vs > 0 || ve < frames ? <MpcButton compact label="FULL VIEW" onPress={() => setView({ s: 0, e: frames })} /> : null}
        </View>
      ) : null}

      {/* ---- parameters: tap one to put it on the touch strip, double-tap to reset ---- */}
      <View style={styles.params}>
        {(
          [
            ['level', 'Level', `${Math.round(pad.gain * 100)}%`, track.color, () => setPad(selected, { gain: 1 })],
            ['tune', 'Tune', `${pad.pitch > 0 ? '+' : ''}${pad.pitch} st`, track.color, () => setPad(selected, { pitch: 0 })],
            ['start', 'Start', fmt(start), '#4cd964', () => setPad(selected, { start: 0 })],
            ['end', 'End', fmt(end), C.accent, () => setPad(selected, { end: -1 })],
          ] as const
        ).map(([key, label, value, color, reset]) => (
          <ParamChip
            key={key}
            label={label}
            value={value}
            color={color}
            active={!zoomMode && focus === key}
            onPress={() => {
              setZoomMode(false);
              setFocus(key);
            }}
            onDoubleTap={reset}
          />
        ))}
      </View>

      {/* ---- function buttons ---- */}
      <View style={[styles.funcs, landscape && styles.funcsOneRow]}>
        <MpcButton compact={landscape} label={loading ? 'LOADING' : 'LOAD'} onPress={load} disabled={loading} />
        <MpcButton compact={landscape} label={landscape ? 'EDIT' : 'SAMPLE EDIT'} onPress={() => setEditing(true)} disabled={!hasSample} />
        <MpcButton compact={landscape} label={pad.gate ? 'NOTE ON' : landscape ? '1 SHOT' : 'ONE SHOT'} led={pad.gate} onPress={() => setPad(selected, { gate: !pad.gate })} />
        <MpcButton compact={landscape} label="MONO" led={pad.mono} onPress={() => setPad(selected, { mono: !pad.mono })} />
        <MpcButton
          label="CLEAR"
          onPress={() => {
            Daw.clearPad(track.slot, selected);
            setPad(selected, { label: '', start: 0, end: -1, chop: [0], version: pad.version + 1 });
          }}
          disabled={!hasSample}
        />
        <MpcButton compact={landscape} label="KIT" onPress={loadKit} />
      </View>

      </View>

      {/* ---- pads ---- */}
      <View style={styles.padArea} onLayout={(e) => setPadArea({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
        {padSize > 0 ? pads : null}
      </View>

      <SampleEditor
        visible={editing}
        slot={track.slot}
        pad={selected}
        padState={pad}
        version={pad.version}
        chopMarkers={pad.chop}
        onChopMarkersChange={(chop) => setPad(selected, { chop })}
        onTrim={(s, e) => setPad(selected, { start: s, end: e })}
        onAssign={assignSlices}
        onClose={() => setEditing(false)}
      />
    </View>
  );
}

/**
 * Touch strip under the waveform, as wide as it. Slide on it to set the value (its position
 * matches the waveform for Start / End); the buttons at its ends step down / up. In zoom mode
 * sliding zooms (right = in) and the buttons zoom out / in.
 */
function TouchStrip(props: {
  zoomMode: boolean;
  color: string;
  label: string;
  position: number;
  onSlide: (n: number, dn: number) => void;
  onLeft: () => void;
  onRight: () => void;
  leftIcon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  rightIcon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  onStart: () => void;
  onEnd: () => void;
}) {
  const live = useRef(props);
  live.current = props;
  const [w, setW] = useState(0);
  const g = useRef({ x: 0, last: 0, w: 1 });
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const p = live.current;
          const x = e.nativeEvent.locationX;
          g.current = { x, last: x, w: Math.max(1, wRef.current) };
          p.onStart();
          if (!p.zoomMode) p.onSlide(Math.max(0, Math.min(1, x / g.current.w)), 0);
        },
        onPanResponderMove: (_e, s) => {
          const x = g.current.x + s.dx;
          const dn = (x - g.current.last) / g.current.w;
          g.current.last = x;
          live.current.onSlide(Math.max(0, Math.min(1, x / g.current.w)), dn);
        },
        onPanResponderRelease: () => live.current.onEnd(),
        onPanResponderTerminate: () => live.current.onEnd(),
      }),
    [],
  );
  const wRef = useRef(0);
  wRef.current = w;
  const pos = Math.max(0, Math.min(1, props.position));
  return (
    <View style={styles.stripRow}>
      <View style={styles.strip} onLayout={(e) => setW(e.nativeEvent.layout.width)} {...responder.panHandlers}>
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {props.zoomMode ? null : <View style={[styles.stripFill, { width: pos * w, backgroundColor: props.color + '33' }]} />}
          <View style={[styles.stripThumb, { left: pos * w - 2, backgroundColor: props.color }]} />
          <Text selectable={false} style={styles.stripLabel}>{props.label}</Text>
        </View>
      </View>
      {/* The two buttons sit on the strip's ends, so the strip itself lines up with the waveform. */}
      <Pressable onPress={props.onLeft} hitSlop={4} style={({ pressed }) => [styles.stripBtn, { left: 0 }, pressed && styles.stripBtnDown]} accessibilityLabel={props.zoomMode ? 'Zoom out' : 'Step down'}>
        <MaterialCommunityIcons name={props.leftIcon} size={18} color={C.text} />
      </Pressable>
      <Pressable onPress={props.onRight} hitSlop={4} style={({ pressed }) => [styles.stripBtn, { right: 0 }, pressed && styles.stripBtnDown]} accessibilityLabel={props.zoomMode ? 'Zoom in' : 'Step up'}>
        <MaterialCommunityIcons name={props.rightIcon} size={18} color={C.text} />
      </Pressable>
    </View>
  );
}

/** A parameter the touch strip can edit: tap to pick it, double-tap to reset it. */
function ParamChip({ label, value, color, active, onPress, onDoubleTap }: { label: string; value: string; color: string; active: boolean; onPress: () => void; onDoubleTap: () => void }) {
  const last = useRef(0);
  return (
    <Pressable
      onPress={() => {
        const now = Date.now();
        if (now - last.current < 300) onDoubleTap();
        last.current = now;
        onPress();
      }}
      style={({ pressed }) => [styles.chip, active && { borderColor: color, backgroundColor: color + '1f' }, pressed && { opacity: 0.7 }]}
      accessibilityLabel={`${label} ${value}`}
    >
      <Text style={styles.chipValue} numberOfLines={1}>
        {value}
      </Text>
      <Text style={[styles.chipLabel, active && { color, fontWeight: '800' }]}>{label}</Text>
    </Pressable>
  );
}

const padName = (p: number) => `A${String(p + 1).padStart(2, '0')}`;

function MpcButton({ label, onPress, disabled, led, compact }: { label: string; onPress: () => void; disabled?: boolean; led?: boolean; compact?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={4} style={({ pressed }) => [styles.mpcBtn, compact && styles.mpcBtnCompact, pressed && styles.mpcBtnDown, disabled && { opacity: 0.35 }]}>
      {led !== undefined ? <View style={[styles.led, led && styles.ledOn]} /> : null}
      <Text style={[styles.mpcBtnText, compact && styles.mpcBtnTextCompact]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

// ------------------------------------------------------------------------------------------------
// Synth
// ------------------------------------------------------------------------------------------------

// Knob order (4 per row in portrait, 8 in landscape) and short labels where names repeat.
const SYNTH_KNOBS: { i: number; label?: string }[] = [
  { i: 2, label: 'Osc 2' }, { i: 3 }, { i: 4, label: 'Mix' }, { i: 16 },
  { i: 5 }, { i: 6, label: 'Reso' }, { i: 7, label: 'Env amt' }, { i: 17 },
  { i: 8, label: 'F Attack' }, { i: 9, label: 'F Decay' }, { i: 10, label: 'F Sustain' }, { i: 11, label: 'F Release' },
  { i: 12, label: 'Attack' }, { i: 13, label: 'Decay' }, { i: 14, label: 'Sustain' }, { i: 15, label: 'Release' },
];
const WAVE_SHORT = ['Saw', 'Sqr', 'Tri', 'Sin'];

function SynthPanel({ track }: { track: Track }) {
  const { updateTrack, beginGesture, endGesture } = useStore();
  const [octave, setOctave] = useState(3); // lowest C shown = C3 (MIDI 48)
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
        <Button key={w} small label={w} active={(v[i] | 0) === k} onPress={() => setParam(i, k)} />
      ))}
    </View>
  );
  const rows: (typeof SYNTH_KNOBS)[] = [];
  for (let k = 0; k < SYNTH_KNOBS.length; k += perRow) rows.push(SYNTH_KNOBS.slice(k, k + perRow));

  // Everything fits on one screen: the keyboard takes the space that is left.
  return (
    <View style={styles.synth}>
      <View style={[styles.synthTop, landscape && { flexWrap: 'nowrap' }]}>
        {SYNTH_PRESETS.map((p) => (
          <Button key={p.name} small label={p.name} onPress={() => updateTrack(track.id, (t) => ({ ...t, synth: [...p.values] }))} />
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
      {/* Octave arrows beside the keyboard, so the keyboard gets all the height that is left. */}
      <View style={styles.keysRow}>
        <Pressable onPress={() => setOctave((o) => Math.max(0, o - 1))} style={({ pressed }) => [styles.octBtn, pressed && { opacity: 0.6 }]} accessibilityLabel="Octave down">
          <Text style={styles.octArrow}>◀</Text>
          <Text style={styles.octText}>C{octave}</Text>
        </Pressable>
        <Keyboard slot={track.slot} baseNote={(octave + 1) * 12} octaves={2} style={{ flex: 1 }} />
        <Pressable onPress={() => setOctave((o) => Math.min(7, o + 1))} style={({ pressed }) => [styles.octBtn, pressed && { opacity: 0.6 }]} accessibilityLabel="Octave up">
          <Text style={styles.octArrow}>▶</Text>
          <Text style={styles.octText}>C{octave + 2}</Text>
        </Pressable>
      </View>
    </View>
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
        <Button label={track.armed ? '● Armed for recording' : 'Arm for recording'} active={track.armed} color={track.armed ? C.rec : undefined} onPress={() => updateTrack(track.id, (t) => ({ ...t, armed: !t.armed }))} />
        <Button label={busy ? 'Importing…' : 'Import audio file'} onPress={importFile} disabled={busy} />
      </View>
      <Text style={ui.section}>Record from</Text>
      <View style={ui.row}>
        <Button label="Microphone" active={source === 'mic'} onPress={() => updateTrack(track.id, (t) => ({ ...t, inputSource: 'mic' }))} />
        <Button label="Web browser" active={source === 'browser'} onPress={() => updateTrack(track.id, (t) => ({ ...t, inputSource: 'browser', armed: true }))} />
        <Button
          label={IS_EXPO_GO ? 'Phone audio (app only)' : 'Phone audio'}
          active={source === 'phone'}
          disabled={IS_EXPO_GO}
          onPress={() => updateTrack(track.id, (t) => ({ ...t, inputSource: 'phone', armed: true }))}
        />
      </View>
      {source === 'browser' ? (
        <>
          <Button label="🌐 Open browser" active onPress={() => openWebRecorder(track.id)} />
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

const styles = StyleSheet.create({
  mpc: { flex: 1, padding: 8, gap: 6 },
  mpcLandscape: { flexDirection: 'row', paddingRight: 60 },
  mpcColumn: { gap: 6 },
  mpcLeft: { flex: 1, gap: 6 },
  padArea: { flex: 1, justifyContent: 'flex-start' },
  screen: { backgroundColor: '#0b0c0e', borderRadius: 10, borderWidth: 2, borderColor: '#2a2b30', padding: 6, gap: 4 },
  screenHead: { flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  screenPad: { color: C.accent, fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'] },
  screenName: { color: C.text, fontSize: 14, fontWeight: '700', flex: 1 },
  screenMeta: { color: C.dim, fontSize: 11, fontVariant: ['tabular-nums'] },
  screenEmpty: { height: 84, borderRadius: 8, borderWidth: 1, borderStyle: 'dashed', borderColor: '#ffffff22', alignItems: 'center', justifyContent: 'center' },
  screenEmptyText: { color: C.dim, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
  qlinks: { flexDirection: 'row', justifyContent: 'space-around', backgroundColor: C.panel, borderRadius: 10, paddingVertical: 4 },
  funcs: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  funcsOneRow: { flexWrap: 'nowrap' },
  mpcBtn: { flexGrow: 1, flexBasis: '30%', flexShrink: 1, minHeight: 32, borderRadius: 6, backgroundColor: '#26272c', borderBottomWidth: 3, borderBottomColor: '#141518', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 6 },
  // The strip spans the waveform's width; its end buttons sit just outside it.
  // Same inset as the waveform inside the screen (padding 6 + border 2), so they line up.
  stripRow: { height: 34, marginHorizontal: 8 },
  strip: { flex: 1, borderRadius: 6, backgroundColor: '#0b0c0e', borderWidth: 1, borderColor: '#2a2b30', overflow: 'hidden', justifyContent: 'center' },
  stripFill: { position: 'absolute', left: 0, top: 0, bottom: 0 },
  stripThumb: { position: 'absolute', top: 2, bottom: 2, width: 4, borderRadius: 2 },
  stripLabel: { position: 'absolute', alignSelf: 'center', top: 7, color: '#ffffff88', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  stripBtn: { position: 'absolute', top: 0, bottom: 0, width: 38, borderRadius: 6, backgroundColor: '#26272c', borderBottomWidth: 2, borderBottomColor: '#141518', alignItems: 'center', justifyContent: 'center' },
  stripBtnDown: { borderBottomWidth: 0, backgroundColor: '#1f2024' },
  zoomRow: { flexDirection: 'row', gap: 6 },
  params: { flexDirection: 'row', gap: 6 },
  chip: { flex: 1, borderRadius: 8, backgroundColor: C.panel, paddingVertical: 6, alignItems: 'center', borderWidth: 1.5, borderColor: 'transparent' },
  chipValue: { color: C.text, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  chipLabel: { color: C.dim, fontSize: 11 },
  mpcBtnCompact: { paddingHorizontal: 2, gap: 3 },
  mpcBtnTextCompact: { fontSize: 10, letterSpacing: 0 },
  mpcBtnDown: { borderBottomWidth: 1, marginTop: 2, backgroundColor: '#1f2024' },
  mpcBtnText: { color: '#d8d8de', fontSize: 11, fontWeight: '800', letterSpacing: 0.8 },
  led: { width: 7, height: 7, borderRadius: 4, backgroundColor: '#3a2a26' },
  ledOn: { backgroundColor: '#ff5c33', shadowColor: '#ff5c33', shadowOpacity: 0.9, shadowRadius: 4 },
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
  synthTop: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' },
  waveRow: { flexDirection: 'row', gap: 4, alignItems: 'center' },
  waveLabel: { color: C.dim, fontSize: 11, width: 36 },
  knobRow: { flexDirection: 'row', justifyContent: 'space-around' },
  synthKnob: { flex: 1, alignItems: 'center' },
  keysRow: { flex: 1, minHeight: 50, flexDirection: 'row', gap: 4, marginRight: 52 },
  octBtn: { width: 34, borderRadius: 6, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center', gap: 2 },
  octArrow: { color: C.text, fontSize: 14 },
  octText: { color: C.dim, fontSize: 10 },
  help: { color: C.dim, fontSize: 13, lineHeight: 19 },
});

function AudioCount({ track }: { track: Track }) {
  const { project } = useStore();
  const n = project.patterns.reduce((k, p) => k + (p.audio?.[track.id]?.length ?? 0), 0);
  return (
    <Text style={styles.help}>
      {n} clip{n === 1 ? '' : 's'} on this track (across all patterns).
    </Text>
  );
}
