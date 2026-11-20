import { MaterialCommunityIcons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { ComponentProps, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { Daw, EngineHost, EngineInfo, IS_EXPO_GO } from './modules/daw-engine';
import { Arrange } from './src/daw/Arrange';
import { InstrumentPanel } from './src/daw/Instrument';
import { Mixer } from './src/daw/Mixer';
import { PianoRoll } from './src/daw/PianoRoll';
import { StoreProvider, useStore } from './src/daw/store';
import { WebRecorderHost } from './src/daw/WebRecorder';
import { notify, Transport } from './src/daw/Transport';
import { C } from './src/ui';

type Tab = 'arrange' | 'piano' | 'mixer' | 'instrument';
type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];
const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: 'arrange', label: 'Arrange', icon: 'format-align-left' },
  { key: 'piano', label: 'Piano roll', icon: 'piano' },
  { key: 'instrument', label: 'Instrument', icon: 'knob' },
  { key: 'mixer', label: 'Mixer', icon: 'tune-vertical' },
];

export default function Root() {
  return (
    <SafeAreaProvider>
      <StoreProvider>
        <App />
      </StoreProvider>
    </SafeAreaProvider>
  );
}

function App() {
  const [tab, setTab] = useState<Tab>('arrange');
  const [info, setInfo] = useState<EngineInfo | null>(null);
  const { selectClip } = useStore();

  useEffect(() => {
    Daw.start()
      .then(setInfo)
      .catch((e) => notify('Audio engine', String(e)));
    const t = setInterval(() => setInfo(Daw.getInfo()), 2000);
    return () => clearInterval(t);
  }, []);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
      <StatusBar style="light" />
      <EngineHost />
      <WebRecorderHost />
      <View style={styles.tabs}>
        {TABS.map((t) => (
          <Pressable
            key={t.key}
            onPress={() => setTab(t.key)}
            style={[styles.tab, tab === t.key && styles.tabOn]}
            accessibilityRole="tab"
            accessibilityLabel={t.label}
            accessibilityState={{ selected: tab === t.key }}
          >
            <MaterialCommunityIcons name={t.icon} size={24} color={tab === t.key ? C.text : C.dim} />
          </Pressable>
        ))}
      </View>
      <View style={styles.content}>
        {tab === 'arrange' ? (
          <Arrange
            onOpenClip={(id) => {
              selectClip(id);
              setTab('piano');
            }}
          />
        ) : tab === 'piano' ? (
          <PianoRoll />
        ) : tab === 'mixer' ? (
          <Mixer />
        ) : (
          <InstrumentPanel />
        )}
      </View>
      <Text style={styles.status} numberOfLines={1}>
        {formatInfo(info)}
      </Text>
      <Transport />
    </SafeAreaView>
  );
}

function formatInfo(i: EngineInfo | null) {
  if (!i) return 'Starting audio…';
  if (!i.running) return i.api === 'Web Audio' ? `${IS_EXPO_GO ? 'Expo Go mode' : 'Web preview'} · tap a pad, key or ▶ to start audio` : 'Audio stopped';
  const ms = i.outputLatencyMs >= 0 ? ` · ~${i.outputLatencyMs.toFixed(1)} ms out` : '';
  if (i.api === 'Web Audio') return `${IS_EXPO_GO ? 'Expo Go mode (WebView audio, not native timing)' : 'Web preview (browser audio, not native timing)'} · ${i.sampleRate} Hz${ms}`;
  return `${i.api}${i.exclusive ? ' · exclusive' : ''} · ${i.sampleRate} Hz · buf ${i.bufferSizeFrames}/${i.framesPerBurst}${ms} · voices ${i.activeVoices} · xruns ${i.xruns}`;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  status: { color: C.dim, fontSize: 10, paddingHorizontal: 10, paddingVertical: 3, backgroundColor: C.panel },
  content: { flex: 1 },
  tabs: { flexDirection: 'row', backgroundColor: C.panel, borderBottomWidth: 1, borderBottomColor: C.line },
  tab: { flex: 1, paddingVertical: 10, alignItems: 'center' },
  tabOn: { borderBottomWidth: 2, borderBottomColor: C.accent, marginBottom: -1 },
});
