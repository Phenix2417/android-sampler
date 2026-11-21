import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Daw } from '../../modules/daw-engine';
import { Button, C, Fader, Slider, ui } from '../ui';
import { defaultFx, Fx, Track } from './model';

const D = defaultFx();
import { useStore } from './store';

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

export function Mixer() {
  const { project, update, updateTrack, selectedTrackId, selectTrack, beginGesture, endGesture } = useStore();
  const track = project.tracks.find((t) => t.id === selectedTrackId);

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 24 }}>
      <ScrollView horizontal contentContainerStyle={styles.strips}>
        {project.tracks.map((t) => (
          <Strip key={t.id} track={t} selected={t.id === selectedTrackId} onSelect={() => selectTrack(t.id)} />
        ))}
        <View style={[styles.strip, styles.master]}>
          <Text style={styles.name}>Master</Text>
          <Text style={styles.small}>{Math.round(project.masterVolume * 100)}%</Text>
          <Fader value={project.masterVolume} defaultValue={0.9} onStart={beginGesture} onEnd={endGesture} onChange={(v) => update((p) => ({ ...p, masterVolume: v }), false)} color="#ffffff" />
        </View>
      </ScrollView>

      {track ? (
        <View style={styles.inspector}>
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
          <FxEditor track={track} />
        </View>
      ) : null}
    </ScrollView>
  );
}

function Strip({ track, selected, onSelect }: { track: Track; selected: boolean; onSelect: () => void }) {
  const { updateTrack, beginGesture, endGesture } = useStore();
  const fxOn = [track.fx.filterOn && 'F', track.fx.delayOn && 'D', track.fx.reverbOn && 'R'].filter(Boolean).join(' ');
  return (
    <Pressable onPress={onSelect} style={[styles.strip, selected && styles.stripSel]}>
      <View style={[styles.colorTop, { backgroundColor: track.color }]} />
      <Text style={styles.name} numberOfLines={1}>
        {track.name}
      </Text>
      <Text style={styles.small}>{db(track.volume)}</Text>
      <Fader value={track.volume} defaultValue={0.8} color={track.color} onStart={beginGesture} onEnd={endGesture} onChange={(v) => updateTrack(track.id, (t) => ({ ...t, volume: v }), false)} />
      <PanKnob value={track.pan} onStart={beginGesture} onEnd={endGesture} onChange={(pan) => updateTrack(track.id, (t) => ({ ...t, pan }), false)} />
      <View style={styles.ms}>
        <Pressable onPress={() => updateTrack(track.id, (t) => ({ ...t, mute: !t.mute }))} style={[styles.msb, track.mute && { backgroundColor: '#3a6dff' }]}>
          <Text style={styles.msText}>M</Text>
        </Pressable>
        <Pressable onPress={() => updateTrack(track.id, (t) => ({ ...t, solo: !t.solo }))} style={[styles.msb, track.solo && { backgroundColor: '#e0b300' }]}>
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
      <Slider compact label="Pan" value={value} min={-1} max={1} defaultValue={0} format={() => label} onChange={(v) => onChange(Math.abs(v) < 0.04 ? 0 : v)} onStart={onStart} onEnd={onEnd} color="#8a8a93" />
    </View>
  );
}

function FxEditor({ track }: { track: Track }) {
  const { updateTrack, beginGesture, endGesture } = useStore();
  const fx = track.fx;
  const set = (patch: Partial<Fx>, record = true) => updateTrack(track.id, (t) => ({ ...t, fx: { ...t.fx, ...patch } }), record);
  const slide = { onStart: beginGesture, onEnd: endGesture };

  return (
    <View style={{ gap: 14 }}>
      <View style={styles.fxBox}>
        <View style={ui.row}>
          <Button small label={fx.filterOn ? 'Filter: on' : 'Filter: off'} active={fx.filterOn} onPress={() => set({ filterOn: !fx.filterOn })} />
          {(['Low-pass', 'High-pass', 'Band-pass'] as const).map((l, i) => (
            <Button key={l} small label={l} active={fx.filterType === i} onPress={() => set({ filterType: i as 0 | 1 | 2, filterOn: true })} />
          ))}
        </View>
        <View style={ui.row}>
          <Slider label="Cutoff" defaultValue={D.cutoff} value={fx.cutoff} min={40} max={18000} log format={hz} onChange={(v) => set({ cutoff: v }, false)} {...slide} />
          <Slider label="Resonance" defaultValue={D.resonance} value={fx.resonance} min={0} max={1} format={pct} onChange={(v) => set({ resonance: v }, false)} {...slide} />
        </View>
      </View>

      <View style={styles.fxBox}>
        <View style={ui.row}>
          <Button small label={fx.delayOn ? 'Delay: on' : 'Delay: off'} active={fx.delayOn} onPress={() => set({ delayOn: !fx.delayOn })} />
          {DELAY_TIMES.map((d) => (
            <Button key={d.label} small label={d.label} active={fx.delayBeats === d.beats} onPress={() => set({ delayBeats: d.beats, delayOn: true })} />
          ))}
        </View>
        <View style={ui.row}>
          <Slider label="Feedback" defaultValue={D.delayFeedback} value={fx.delayFeedback} min={0} max={0.9} format={pct} onChange={(v) => set({ delayFeedback: v }, false)} {...slide} />
          <Slider label="Mix" defaultValue={D.delayMix} value={fx.delayMix} min={0} max={1} format={pct} onChange={(v) => set({ delayMix: v }, false)} {...slide} />
        </View>
      </View>

      <View style={styles.fxBox}>
        <View style={ui.row}>
          <Button small label={fx.reverbOn ? 'Reverb: on' : 'Reverb: off'} active={fx.reverbOn} onPress={() => set({ reverbOn: !fx.reverbOn })} />
        </View>
        <View style={ui.row}>
          <Slider label="Size" defaultValue={D.reverbSize} value={fx.reverbSize} min={0} max={1} format={pct} onChange={(v) => set({ reverbSize: v }, false)} {...slide} />
          <Slider label="Mix" defaultValue={D.reverbMix} value={fx.reverbMix} min={0} max={1} format={pct} onChange={(v) => set({ reverbMix: v }, false)} {...slide} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  strips: { padding: 8, paddingTop: 34, gap: 8 },
  strip: { width: 92, backgroundColor: C.panel, borderRadius: 10, padding: 8, gap: 8, alignItems: 'center', borderWidth: 1, borderColor: 'transparent', overflow: 'hidden' },
  stripSel: { borderColor: '#ffffff66' },
  master: { backgroundColor: '#1f1f25' },
  colorTop: { position: 'absolute', top: 0, left: 0, right: 0, height: 4 },
  name: { color: C.text, fontSize: 12, fontWeight: '700', marginTop: 4 },
  small: { color: C.dim, fontSize: 10, fontVariant: ['tabular-nums'] },
  ms: { flexDirection: 'row', gap: 6 },
  msb: { width: 30, height: 26, borderRadius: 6, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  msText: { color: C.text, fontWeight: '800', fontSize: 12 },
  inspector: { padding: 12, gap: 14 },
  swatch: { width: 14, height: 14, borderRadius: 7 },
  nameInput: { flex: 1, minWidth: 120, color: C.text, fontSize: 16, fontWeight: '700', backgroundColor: C.raised, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  fxBox: { backgroundColor: C.panel, borderRadius: 10, padding: 10, gap: 10 },
});
