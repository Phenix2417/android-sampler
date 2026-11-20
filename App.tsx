import * as DocumentPicker from 'expo-document-picker';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { EngineInfo, PadGrid, Sampler } from './modules/sampler-engine';

type Pad = { label: string; gain: number; pitch: number; gate: boolean; mono: boolean };

const emptyPad = (): Pad => ({ label: '', gain: 1, pitch: 0, gate: false, mono: true });

export default function Root() {
  return (
    <SafeAreaProvider>
      <App />
    </SafeAreaProvider>
  );
}

function App() {
  const [pads, setPads] = useState<Pad[]>(() => Array.from({ length: 16 }, emptyPad));
  const [selected, setSelected] = useState(0);
  const [info, setInfo] = useState<EngineInfo | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const names = await Sampler.loadDefaultKit();
        if (!alive) return;
        setPads((prev) => prev.map((p, i) => (names[i] ? { ...p, label: names[i] } : p)));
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
  }, []);

  const updatePad = useCallback((index: number, patch: Partial<Pad>) => {
    setPads((prev) => {
      const next = [...prev];
      const p = { ...next[index], ...patch };
      next[index] = p;
      Sampler.setPadParams(index, p.gain, p.pitch, p.gate, p.mono);
      return next;
    });
  }, []);

  const loadIntoSelected = async () => {
    const result = await DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true });
    if (result.canceled) return;
    const asset = result.assets[0];
    setLoading(true);
    try {
      await Sampler.loadSample(selected, asset.uri);
      updatePad(selected, { label: asset.name.replace(/\.[^.]+$/, '') });
    } catch (e) {
      notify('Could not load sample', e);
    } finally {
      setLoading(false);
    }
  };

  const clearSelected = () => {
    Sampler.clearPad(selected);
    updatePad(selected, { label: '' });
  };

  const pad = pads[selected];

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" />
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
          <Text style={styles.dim}>  {pad.label || 'empty'}</Text>
        </Text>

        <View style={styles.row}>
          <Button label={loading ? 'Loading…' : 'Load sample'} onPress={loadIntoSelected} disabled={loading} />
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

        <View style={styles.row}>
          <Toggle
            label={pad.gate ? 'Mode: Gate' : 'Mode: One-shot'}
            on={pad.gate}
            onPress={() => updatePad(selected, { gate: !pad.gate })}
          />
          <Toggle
            label={pad.mono ? 'Choke: on' : 'Choke: off'}
            on={pad.mono}
            onPress={() => updatePad(selected, { mono: !pad.mono })}
          />
        </View>
      </View>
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

function Button({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={({ pressed }) => [styles.button, (pressed || disabled) && styles.pressed]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Toggle({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[styles.button, on && styles.toggleOn]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Stepper(props: { label: string; value: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <View style={styles.stepper}>
      <Text style={styles.stepLabel}>{props.label}</Text>
      <Pressable onPress={props.onMinus} style={styles.stepButton}>
        <Text style={styles.buttonText}>−</Text>
      </Pressable>
      <Text style={styles.stepValue}>{props.value}</Text>
      <Pressable onPress={props.onPlus} style={styles.stepButton}>
        <Text style={styles.buttonText}>+</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#121214', paddingHorizontal: 12 },
  title: { color: 'white', fontSize: 22, fontWeight: '700', marginTop: 8 },
  status: { color: '#8a8a93', fontSize: 11, marginTop: 2, marginBottom: 8 },
  grid: { width: '100%', aspectRatio: 1 },
  panel: { marginTop: 12, gap: 10 },
  padName: { color: 'white', fontSize: 16, fontWeight: '600' },
  dim: { color: '#8a8a93', fontWeight: '400' },
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  button: { backgroundColor: '#2a2a30', paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8 },
  pressed: { opacity: 0.5 },
  toggleOn: { backgroundColor: '#5a3326' },
  buttonText: { color: 'white', fontSize: 14, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepLabel: { color: '#8a8a93', width: 48 },
  stepButton: { backgroundColor: '#2a2a30', width: 40, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  stepValue: { color: 'white', width: 64, textAlign: 'center', fontVariant: ['tabular-nums'] },
});
