import * as DocumentPicker from 'expo-document-picker';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { EngineInfo, PadGrid, Sampler } from './modules/sampler-engine';
import type { Slice } from './src/chop';
import { SampleEditor } from './src/SampleEditor';
import { Button, Stepper, ui } from './src/ui';

type Pad = {
  label: string;
  gain: number;
  pitch: number;
  gate: boolean;
  mono: boolean;
  start: number;
  end: number; // -1 = end of sample
  /** Bumped whenever the pad's audio changes, so waveforms refetch. */
  version: number;
  /** Chop markers (slice start frames) for this pad's sample. */
  chop: number[];
};

const emptyPad = (): Pad => ({ label: '', gain: 1, pitch: 0, gate: false, mono: true, start: 0, end: -1, version: 0, chop: [0] });

const pushParams = (i: number, p: Pad) => Sampler.setPadParams(i, p.gain, p.pitch, p.gate, p.mono, p.start, p.end);

export default function Root() {
  return (
    <SafeAreaProvider>
      <App />
    </SafeAreaProvider>
  );
}

function App() {
  const [pads, setPadsState] = useState<Pad[]>(() => Array.from({ length: 16 }, emptyPad));
  const padsRef = useRef(pads);
  const setPads = useCallback((next: Pad[]) => {
    padsRef.current = next;
    setPadsState(next);
  }, []);

  const [selected, setSelected] = useState(0);
  const [info, setInfo] = useState<EngineInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const names = await Sampler.loadDefaultKit();
        if (!alive) return;
        setPads(padsRef.current.map((p, i) => (names[i] ? { ...p, label: names[i], version: p.version + 1 } : p)));
        setInfo(await Sampler.start());
      } catch (e) {
        notify('Audio engine', e);
      }
    })();
    const timer = setInterval(() => alive && setInfo(Sampler.getInfo()), 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [setPads]);

  /** Apply patches to several pads at once and push their params to the engine. */
  const updatePads = useCallback(
    (patches: Record<number, Partial<Pad>>) => {
      const next = [...padsRef.current];
      for (const [k, patch] of Object.entries(patches)) {
        const i = Number(k);
        next[i] = { ...next[i], ...patch };
        pushParams(i, next[i]);
      }
      setPads(next);
    },
    [setPads],
  );
  const updatePad = useCallback((i: number, patch: Partial<Pad>) => updatePads({ [i]: patch }), [updatePads]);

  const loadIntoSelected = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
    if (result.canceled) return;
    const asset = result.assets[0];
    const target = selected;
    setLoading(true);
    try {
      await Sampler.loadSample(target, asset.uri);
      const p = padsRef.current[target];
      updatePad(target, {
        label: asset.name.replace(/\.[^.]+$/, ''),
        start: 0,
        end: -1,
        chop: [0],
        version: p.version + 1,
      });
    } catch (e) {
      notify('Could not load sample', e);
    } finally {
      setLoading(false);
    }
  };

  const clearSelected = () => {
    Sampler.clearPad(selected);
    const p = padsRef.current[selected];
    updatePad(selected, { label: '', start: 0, end: -1, chop: [0], version: p.version + 1 });
  };

  /** MPC "convert to pads": every slice becomes a pad sharing the source audio. */
  const assignSlices = (source: number, slices: Slice[], firstPad: number) => {
    const src = padsRef.current[source];
    const base = src.label.replace(/ \d+$/, '') || `Pad ${source + 1}`;
    const patches: Record<number, Partial<Pad>> = {};
    slices.forEach((s, i) => {
      const dst = firstPad + i;
      if (dst !== source) Sampler.copyPad(source, dst);
      const old = padsRef.current[dst];
      patches[dst] = {
        label: `${base} ${i + 1}`,
        start: s.start,
        end: s.end,
        gain: 1,
        pitch: 0,
        gate: false,
        mono: true,
        // The source pad keeps its chop so it can be re-edited; destinations get a fresh one.
        chop: dst === source ? src.chop : [0],
        version: old.version + 1,
      };
    });
    updatePads(patches);
    setEditing(false);
    setSelected(firstPad);
  };

  const pad = pads[selected];
  const hasSample = pad.label !== '';

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <Text style={styles.title}>Sampler</Text>
        <Text style={styles.status}>{formatInfo(info)}</Text>

        <PadGrid
          style={styles.grid}
          labels={pads.map((p) => p.label)}
          selectedPad={selected}
          onPadDown={(e) => setSelected(e.nativeEvent.pad)}
        />

        <View style={styles.panel}>
          <Text style={styles.padName}>
            Pad {selected + 1}
            <Text style={ui.dim}> {pad.label || 'empty'}</Text>
          </Text>

          <View style={ui.row}>
            <Button label={loading ? 'Loading…' : 'Load sample'} onPress={loadIntoSelected} disabled={loading} />
            <Button label="Edit / Chop" onPress={() => setEditing(true)} disabled={!hasSample} active={hasSample} />
            <Button label="Clear" onPress={clearSelected} />
            <Button label="Stop all" onPress={() => Sampler.stopAll()} />
          </View>

          <Stepper
            label="Level"
            value={`${Math.round(pad.gain * 100)}%`}
            onMinus={() => updatePad(selected, { gain: Math.max(0, round1(pad.gain - 0.1)) })}
            onPlus={() => updatePad(selected, { gain: Math.min(2, round1(pad.gain + 0.1)) })}
          />
          <Stepper
            label="Tune"
            value={`${pad.pitch > 0 ? '+' : ''}${pad.pitch} st`}
            onMinus={() => updatePad(selected, { pitch: Math.max(-24, pad.pitch - 1) })}
            onPlus={() => updatePad(selected, { pitch: Math.min(24, pad.pitch + 1) })}
          />

          <View style={ui.row}>
            <Button
              label={pad.gate ? 'Mode: Gate' : 'Mode: One-shot'}
              active={pad.gate}
              onPress={() => updatePad(selected, { gate: !pad.gate })}
            />
            <Button
              label={pad.mono ? 'Choke: on' : 'Choke: off'}
              active={pad.mono}
              onPress={() => updatePad(selected, { mono: !pad.mono })}
            />
          </View>
        </View>
      </ScrollView>

      <SampleEditor
        visible={editing}
        pad={selected}
        padState={pad}
        version={pad.version}
        chopMarkers={pad.chop}
        onChopMarkersChange={(chop) => updatePad(selected, { chop })}
        onTrim={(start, end) => updatePad(selected, { start, end })}
        onAssign={(slices, firstPad) => assignSlices(selected, slices, firstPad)}
        onClose={() => setEditing(false)}
      />
    </SafeAreaView>
  );
}

// Alert is a no-op in browsers, so fall back to window.alert on web.
function notify(title: string, e: unknown) {
  if (Platform.OS === 'web') window.alert(`${title}: ${String(e)}`);
  else Alert.alert(title, String(e));
}

const round1 = (n: number) => Math.round(n * 10) / 10;

function formatInfo(i: EngineInfo | null) {
  if (!i) return 'Starting audio…';
  if (!i.running) return i.api === 'Web Audio' ? 'Tap a pad to start audio' : 'Audio stopped';
  if (i.api === 'Web Audio') {
    const ms = i.outputLatencyMs >= 0 ? ` · ~${i.outputLatencyMs.toFixed(1)} ms out` : '';
    return `Web preview (browser audio, not native timing) · ${i.sampleRate} Hz${ms}`;
  }
  const latency = i.outputLatencyMs >= 0 ? ` · ~${i.outputLatencyMs.toFixed(1)} ms out` : '';
  return `${i.api}${i.exclusive ? ' · exclusive' : ''} · ${i.sampleRate} Hz · buf ${i.bufferSizeFrames}/${i.framesPerBurst}${latency} · xruns ${i.xruns}`;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#121214' },
  scroll: { paddingHorizontal: 12, paddingBottom: 24 },
  title: { color: 'white', fontSize: 22, fontWeight: '700', marginTop: 8 },
  status: { color: '#8a8a93', fontSize: 11, marginTop: 2, marginBottom: 8 },
  grid: { width: '100%', aspectRatio: 1, maxWidth: 560, alignSelf: 'center' },
  panel: { marginTop: 12, gap: 10 },
  padName: { color: 'white', fontSize: 16, fontWeight: '600' },
});
