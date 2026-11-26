import { useState } from 'react';
import { A, themed } from '../theme';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';

import { Daw } from '../../modules/daw-engine';
import { Button, C, Fader, Knob, Slider, ui } from '../ui';
import { defaultFx, Fx, Track } from './model';

const D = defaultFx();
import { useStore } from './store';
import { useHelp } from './help';
import { MidiOutPage } from './Instrument';
import { TYPE_ICON } from './trackIcons';
import { MaterialCommunityIcons } from '@expo/vector-icons';

const DELAY_TIMES = [
  { label: '1/16', beats: 0.25 },
  { label: '1/8', beats: 0.5 },
  { label: '1/8.', beats: 0.75 },
  { label: '1/4', beats: 1 },
  { label: '1/4.', beats: 1.5 },
  { label: '1/2', beats: 2 },
];
const pct = (v: number) => `${Math.round(v * 100)}%`;
const hz = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${Math.round(v)} Hz`);
const db = (v: number) => (v <= 0.0001 ? '-∞' : `${(20 * Math.log10(v / 0.8)).toFixed(1)} dB`);

/**
 * rack: the channel strips (control surface, bottom half); controls: the selected track's name
 * and effects (top half). Without a part: both, stacked.
 */
export function Mixer({ part }: { part?: 'rack' | 'controls' } = {}) {
  const { project, update, updateTrack, selectedTrackId, selectTrack, beginGesture, endGesture } = useStore();
  const track = project.tracks.find((t) => t.id === selectedTrackId);
  // Everything fits on one screen. Landscape: strips on the left, the track's FX on the right.
  const { width: winW, height: winH } = useWindowDimensions();
  const landscape = winW > winH;
  // The rack alone: the faders take all the height there is.
  const [rackH, setRackH] = useState(0);
  const faderH = part === 'rack' && rackH ? Math.max(50, rackH - 190) : landscape ? Math.max(50, winH - 300) : 120;
  const showRack = part !== 'controls';
  const showControls = part !== 'rack';

  return (
    <View style={[{ flex: 1 }, landscape && { flexDirection: 'row' }]}>
      {showRack ? (
      <ScrollView horizontal style={part === 'rack' ? { flex: 1 } : { flexGrow: 0, flexShrink: 1 }} contentContainerStyle={styles.strips} onLayout={part === 'rack' ? (e) => setRackH(e.nativeEvent.layout.height) : undefined}>
        {project.tracks.map((t) => (
          <Strip key={t.id} track={t} selected={t.id === selectedTrackId} onSelect={() => selectTrack(t.id)} faderH={faderH} />
        ))}
        <View style={[styles.strip, styles.master]}>
          <Text style={styles.name}>Master</Text>
          <Text style={styles.small}>{Math.round(project.masterVolume * 100)}%</Text>
          <Fader help="Volume fader" height={faderH} value={project.masterVolume} defaultValue={0.9} onStart={beginGesture} onEnd={endGesture} onChange={(v) => update((p) => ({ ...p, masterVolume: v }), false)} color={A("#ffffff")} />
        </View>
      </ScrollView>
      ) : null}

      {track && showControls ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={[styles.inspector, part === 'controls' && { paddingTop: 8 }]}>
          <View style={ui.row}>
            <View style={[styles.swatch, { backgroundColor: track.color }]} />
            <TextInput
              value={track.name}
              onChangeText={(name) => updateTrack(track.id, (t) => ({ ...t, name }), false)}
              onEndEditing={() => updateTrack(track.id, (t) => t)}
              style={styles.nameInput}
              maxLength={24}
            />
            <Button
              small
              label="Delete track"
              onPress={() => {
                Daw.allNotesOff();
                update((p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== track.id) }));
                selectTrack(project.tracks.find((t) => t.id !== track.id)?.id ?? null);
              }}
            />
          </View>
          {/* MIDI out: no sound here, so its settings (where the notes go) instead of effects. */}
          {track.type === 'midi' ? <MidiOutPage track={track} bare /> : <FxEditor track={track} landscape={landscape} />}
        </ScrollView>
      ) : null}
    </View>
  );
}

function Strip({ track, selected, onSelect, faderH }: { track: Track; selected: boolean; onSelect: () => void; faderH: number }) {
  const { updateTrack, beginGesture, endGesture } = useStore();
  const muteHelp = useHelp('Mute');
  const soloHelp = useHelp('Solo');
  const stripHelp = useHelp('Mixer strip');
  const fxOn = [track.fx.filterOn && 'F', track.fx.delayOn && 'D', track.fx.reverbOn && 'R'].filter(Boolean).join(' ');
  return (
    <Pressable ref={stripHelp as never} onPress={onSelect} style={[styles.strip, selected && styles.stripSel]}>
      <View style={[styles.colorTop, { backgroundColor: track.color }]} />
      <View style={styles.nameRow}>
        <MaterialCommunityIcons name={TYPE_ICON[track.type]} size={13} color={track.color} />
        <Text style={[styles.name, { marginTop: 0, flexShrink: 1 }]} numberOfLines={1}>
          {track.name}
        </Text>
      </View>
      <Text style={styles.small}>{db(track.volume)}</Text>
      <Fader height={faderH} value={track.volume} defaultValue={0.8} color={track.color} onStart={beginGesture} onEnd={endGesture} onChange={(v) => updateTrack(track.id, (t) => ({ ...t, volume: v }), false)} />
      <PanKnob value={track.pan} onStart={beginGesture} onEnd={endGesture} onChange={(pan) => updateTrack(track.id, (t) => ({ ...t, pan }), false)} />
      <View style={styles.ms}>
        <Pressable ref={muteHelp as never} onPress={() => updateTrack(track.id, (t) => ({ ...t, mute: !t.mute }))} style={[styles.msb, track.mute && { backgroundColor: A('#3a6dff') }]}>
          <Text style={styles.msText}>M</Text>
        </Pressable>
        <Pressable ref={soloHelp as never} onPress={() => updateTrack(track.id, (t) => ({ ...t, solo: !t.solo }))} style={[styles.msb, track.solo && { backgroundColor: A('#e0b300') }]}>
          <Text style={styles.msText}>S</Text>
        </Pressable>
      </View>
      <Text style={[styles.small, { color: fxOn ? C.accent : C.dim }]}>{fxOn || 'no fx'}</Text>
    </Pressable>
  );
}

function PanKnob({ value, onChange, onStart, onEnd }: { value: number; onChange: (v: number) => void; onStart: () => void; onEnd: () => void }) {
  const label = Math.abs(value) < 0.02 ? 'C' : value < 0 ? `L${Math.round(-value * 100)}` : `R${Math.round(value * 100)}`;
  return (
    <View style={{ width: 76 }}>
      <Slider compact label="Pan" help="Pan" value={value} min={-1} max={1} defaultValue={0} format={() => label} onChange={(v) => onChange(Math.abs(v) < 0.04 ? 0 : v)} onStart={onStart} onEnd={onEnd} color={A("#8a8a93")} />
    </View>
  );
}

function FxEditor({ track, landscape }: { track: Track; landscape: boolean }) {
  const { updateTrack, beginGesture, endGesture } = useStore();
  const fx = track.fx;
  const set = (patch: Partial<Fx>, record = true) => updateTrack(track.id, (t) => ({ ...t, fx: { ...t.fx, ...patch } }), record);
  const k = { onStart: beginGesture, onEnd: endGesture, size: landscape ? 30 : 36, color: track.color };
  const delayIdx = Math.max(0, DELAY_TIMES.findIndex((d) => d.beats === fx.delayBeats));
  const FILTERS = ['LP', 'HP', 'BP'];

  // One compact row per effect: on/off, then its knobs.
  return (
    <View style={{ gap: 6 }}>
      <View style={styles.fxBox}>
        <View style={styles.fxHead}>
          <Button small label="Filter" help="FX Filter" active={fx.filterOn} onPress={() => set({ filterOn: !fx.filterOn })} />
          {FILTERS.map((l, i) => (
            <Button key={l} small label={l} help="FX Filter type" active={fx.filterOn && fx.filterType === i} onPress={() => set({ filterType: i as 0 | 1 | 2, filterOn: true })} />
          ))}
        </View>
        <View style={styles.fxKnobs}>
          <Knob label="Cutoff" help="FX Cutoff" value={fx.cutoff} min={40} max={18000} log defaultValue={D.cutoff} format={hz} onChange={(v) => set({ cutoff: v }, false)} {...k} />
          <Knob label="Resonance" help="FX Resonance" value={fx.resonance} min={0} max={1} defaultValue={D.resonance} format={pct} onChange={(v) => set({ resonance: v }, false)} {...k} />
        </View>
      </View>

      <View style={styles.fxBox}>
        <View style={styles.fxHead}>
          <Button small label="Delay" help="FX Delay" active={fx.delayOn} onPress={() => set({ delayOn: !fx.delayOn })} />
        </View>
        <View style={styles.fxKnobs}>
          <Knob
            help="FX Delay time"
            label="Time"
            value={delayIdx}
            min={0}
            max={DELAY_TIMES.length - 1}
            step={1}
            defaultValue={DELAY_TIMES.findIndex((d) => d.beats === D.delayBeats)}
            format={(v) => DELAY_TIMES[Math.round(v)]?.label ?? ''}
            onChange={(v) => set({ delayBeats: DELAY_TIMES[Math.round(v)].beats }, false)}
            {...k}
          />
          <Knob label="Feedback" help="FX Feedback" value={fx.delayFeedback} min={0} max={0.9} defaultValue={D.delayFeedback} format={pct} onChange={(v) => set({ delayFeedback: v }, false)} {...k} />
          <Knob label="Mix" help="FX Delay mix" value={fx.delayMix} min={0} max={1} defaultValue={D.delayMix} format={pct} onChange={(v) => set({ delayMix: v }, false)} {...k} />
        </View>
      </View>

      <View style={styles.fxBox}>
        <View style={styles.fxHead}>
          <Button small label="Reverb" help="FX Reverb" active={fx.reverbOn} onPress={() => set({ reverbOn: !fx.reverbOn })} />
        </View>
        <View style={styles.fxKnobs}>
          <Knob label="Size" help="FX Size" value={fx.reverbSize} min={0} max={1} defaultValue={D.reverbSize} format={pct} onChange={(v) => set({ reverbSize: v }, false)} {...k} />
          <Knob label="Mix" help="FX Reverb mix" value={fx.reverbMix} min={0} max={1} defaultValue={D.reverbMix} format={pct} onChange={(v) => set({ reverbMix: v }, false)} {...k} />
        </View>
      </View>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  strips: { padding: 8, gap: 8, alignItems: 'flex-start' },
  strip: { width: 92, backgroundColor: C.panel, borderRadius: 10, padding: 6, gap: 5, alignItems: 'center', borderWidth: 1, borderColor: 'transparent', overflow: 'hidden' },
  stripSel: { borderColor: A('#ffffff66') },
  master: { backgroundColor: A('#1f1f25') },
  colorTop: { position: 'absolute', top: 0, left: 0, right: 0, height: 4 },
  name: { color: C.text, fontSize: 12, fontWeight: '700', marginTop: 4 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 3, marginTop: 4, maxWidth: '100%' },
  small: { color: C.dim, fontSize: 10, fontVariant: ['tabular-nums'] },
  ms: { flexDirection: 'row', gap: 6 },
  msb: { width: 30, height: 26, borderRadius: 6, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  msText: { color: C.text, fontWeight: '800', fontSize: 12 },
  inspector: { paddingHorizontal: 8, paddingBottom: 8, gap: 6 },
  swatch: { width: 14, height: 14, borderRadius: 7 },
  nameInput: { flex: 1, minWidth: 120, color: C.text, fontSize: 16, fontWeight: '700', backgroundColor: C.raised, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 5 },
  // One row per effect: its buttons on the left, its knobs on the right.
  fxBox: { backgroundColor: C.panel, borderRadius: 10, padding: 6, flexDirection: 'row', alignItems: 'center', gap: 6 },
  fxHead: { flexDirection: 'row', gap: 4, alignItems: 'center' },
  fxKnobs: { flex: 1, flexDirection: 'row', justifyContent: 'space-around' },
}));
