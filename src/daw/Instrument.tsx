import * as DocumentPicker from 'expo-document-picker';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Daw, IS_EXPO_GO, Keyboard, PadGrid } from '../../modules/daw-engine';
import type { Slice } from '../chop';
import { SampleEditor } from '../SampleEditor';
import { Button, C, Slider, Stepper, ui } from '../ui';
import { Clip, framesToTicks, PadState, Track, uid } from './model';
import { getTransportNow, KIT_NAMES, useStore } from './store';
import { SYNTH_DEFAULT, SYNTH_PARAMS, SYNTH_PRESETS, WAVE_NAMES } from './synth';
import { notify } from './Transport';
import { openWebRecorder } from './WebRecorder';

export function InstrumentPanel() {
  const { project, selectedTrackId } = useStore();
  const track = project.tracks.find((t) => t.id === selectedTrackId);
  if (!track) return <Text style={styles.empty}>Select a track in Arrange.</Text>;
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
  const { updateTrack, update } = useStore();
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
  return (
    <ScrollView contentContainerStyle={styles.body}>
      <PadGrid slot={track.slot} style={styles.grid} labels={track.pads.map((p) => p.label)} selectedPad={selected} onPadDown={(e) => setSelected(e.nativeEvent.pad)} />
      <Text style={styles.padName}>
        Pad {selected + 1} <Text style={ui.dim}>{pad.label || 'empty'}</Text>
      </Text>
      <View style={ui.row}>
        <Button small label={loading ? 'Loading…' : 'Load sample'} onPress={load} disabled={loading} />
        <Button small label="Edit / Chop" onPress={() => setEditing(true)} disabled={!hasSample} active={hasSample} />
        <Button
          small
          label="Clear"
          onPress={() => {
            Daw.clearPad(track.slot, selected);
            setPad(selected, { label: '', start: 0, end: -1, chop: [0], version: pad.version + 1 });
          }}
        />
        <Button small label="Starter kit" onPress={loadKit} />
      </View>
      <Stepper label="Level" value={`${Math.round(pad.gain * 100)}%`} onMinus={() => setPad(selected, { gain: Math.max(0, Math.round((pad.gain - 0.1) * 10) / 10) })} onPlus={() => setPad(selected, { gain: Math.min(2, Math.round((pad.gain + 0.1) * 10) / 10) })} />
      <Stepper label="Tune" value={`${pad.pitch > 0 ? '+' : ''}${pad.pitch} st`} onMinus={() => setPad(selected, { pitch: Math.max(-24, pad.pitch - 1) })} onPlus={() => setPad(selected, { pitch: Math.min(24, pad.pitch + 1) })} />
      <View style={ui.row}>
        <Button small label={pad.gate ? 'Mode: Gate' : 'Mode: One-shot'} active={pad.gate} onPress={() => setPad(selected, { gate: !pad.gate })} />
        <Button small label={pad.mono ? 'Choke: on' : 'Choke: off'} active={pad.mono} onPress={() => setPad(selected, { mono: !pad.mono })} />
      </View>
      <SampleEditor
        visible={editing}
        slot={track.slot}
        pad={selected}
        padState={pad}
        version={pad.version}
        chopMarkers={pad.chop}
        onChopMarkersChange={(chop) => setPad(selected, { chop })}
        onTrim={(start, end) => setPad(selected, { start, end })}
        onAssign={assignSlices}
        onClose={() => setEditing(false)}
      />
    </ScrollView>
  );
}

// ------------------------------------------------------------------------------------------------
// Synth
// ------------------------------------------------------------------------------------------------

function SynthPanel({ track }: { track: Track }) {
  const { updateTrack, beginGesture, endGesture } = useStore();
  const [octave, setOctave] = useState(3); // lowest C shown = C3 (MIDI 48)
  const v = track.synth;
  const setParam = (i: number, value: number, record = true) => updateTrack(track.id, (t) => ({ ...t, synth: t.synth.map((x, k) => (k === i ? value : x)) }), record);
  const slider = (i: number) => {
    const d = SYNTH_PARAMS[i];
    return (
      <Slider key={d.key} label={d.label} defaultValue={SYNTH_DEFAULT[i]} value={v[i]} min={d.min} max={d.max} log={d.curve === 'log'} step={d.key === 'osc2Semitones' ? 1 : undefined} format={d.format} onChange={(x) => setParam(i, x, false)} onStart={beginGesture} onEnd={endGesture} color={track.color} />
    );
  };
  const waves = (i: number) => (
    <View style={ui.row}>
      <Text style={styles.label}>{SYNTH_PARAMS[i].label}</Text>
      {WAVE_NAMES.map((w, k) => (
        <Button key={w} small label={w} active={(v[i] | 0) === k} onPress={() => setParam(i, k)} />
      ))}
    </View>
  );

  return (
    <View style={{ flex: 1 }}>
      <View style={styles.keysBar}>
        <Button small label="◀ Oct" onPress={() => setOctave((o) => Math.max(0, o - 1))} />
        <Text style={styles.label}>C{octave}–C{octave + 2}</Text>
        <Button small label="Oct ▶" onPress={() => setOctave((o) => Math.min(7, o + 1))} />
      </View>
      <Keyboard slot={track.slot} baseNote={(octave + 1) * 12} octaves={2} style={styles.keyboard} />
      <ScrollView contentContainerStyle={styles.body}>
        <View style={ui.row}>
          {SYNTH_PRESETS.map((p) => (
            <Button key={p.name} small label={p.name} onPress={() => updateTrack(track.id, (t) => ({ ...t, synth: [...p.values] }))} />
          ))}
        </View>
        <Text style={ui.section}>Oscillators</Text>
        {waves(0)}
        {waves(1)}
        <View style={ui.row}>{[2, 3, 4].map(slider)}</View>
        <Text style={ui.section}>Filter</Text>
        <View style={ui.row}>{[5, 6, 7].map(slider)}</View>
        <Text style={ui.section}>Filter envelope</Text>
        <View style={ui.row}>{[8, 9, 10, 11].map(slider)}</View>
        <Text style={ui.section}>Amp envelope</Text>
        <View style={ui.row}>{[12, 13, 14, 15, 16].map(slider)}</View>
      </ScrollView>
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
        const clip: Clip = {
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
        return { ...p, tracks: p.tracks.map((t) => (t.id === track.id ? { ...t, clips: [...t.clips, clip] } : t)) };
      });
    } catch (e) {
      notify('Could not import', String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ScrollView contentContainerStyle={styles.body}>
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
      <Text style={styles.help}>{track.clips.length} clip{track.clips.length === 1 ? '' : 's'} on this track.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  empty: { color: C.dim, padding: 24, textAlign: 'center' },
  title: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  dot: { width: 12, height: 12, borderRadius: 6 },
  titleText: { color: C.text, fontSize: 16, fontWeight: '700' },
  body: { padding: 12, gap: 10, paddingBottom: 32 },
  grid: { width: '100%', aspectRatio: 1, maxWidth: 480, alignSelf: 'center' },
  padName: { color: C.text, fontSize: 15, fontWeight: '600' },
  label: { color: C.dim, fontSize: 12, minWidth: 44 },
  keysBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingBottom: 6 },
  keyboard: { height: 150, marginHorizontal: 8 },
  help: { color: C.dim, fontSize: 13, lineHeight: 19 },
});
