import { MaterialCommunityIcons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import { ComponentProps, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { Daw, EngineHost } from './modules/daw-engine';
import { Arrange } from './src/daw/Arrange';
import { InstrumentPanel } from './src/daw/Instrument';
import { Mixer } from './src/daw/Mixer';
import { PianoRoll } from './src/daw/PianoRoll';
import { Tracks } from './src/daw/Tracks';
import { StoreProvider, useStore } from './src/daw/store';
import { WebRecorderHost } from './src/daw/WebRecorder';
import { notify, Transport } from './src/daw/Transport';
import { C } from './src/ui';

type Tab = 'arrange' | 'tracks' | 'piano' | 'mixer' | 'instrument';
type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];
const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: 'arrange', label: 'Arrange', icon: 'format-align-left' },
  { key: 'tracks', label: 'Tracks', icon: 'view-agenda-outline' },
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
  // Enlarged timeline: hides the tabs, the Arrange toolbar and most transport buttons.
  const [focus, setFocus] = useState(false);
  const focused = focus;
  const { selectClip, selectTrack } = useStore();

  useEffect(() => {
    Daw.start().catch((e) => notify('Audio engine', String(e)));
  }, []);

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom', 'left', 'right']}>
      <StatusBar style="light" />
      <EngineHost />
      <WebRecorderHost />
      {focused ? null : (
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
      )}
      <View style={styles.content}>
        {tab === 'arrange' ? (
          <Arrange
            focus={focused}
            onOpenClip={(id) => {
              selectClip(id);
              setTab('piano');
            }}
          />
        ) : tab === 'tracks' ? (
          <Tracks
            focus={focused}
            onOpenPianoRoll={(id) => {
              selectTrack(id);
              setTab('piano');
            }}
          />
        ) : tab === 'piano' ? (
          <PianoRoll focus={focused} />
        ) : tab === 'mixer' ? (
          <Mixer />
        ) : (
          <InstrumentPanel />
        )}
        {/* Enlarge / shrink: top-right corner of the page (on Arrange it sits on the ruler). */}
        <Pressable
          onPress={() => setFocus((f) => !f)}
          hitSlop={8}
          style={({ pressed }) => [styles.focusBtn, pressed && { opacity: 0.7, transform: [{ scale: 0.94 }] }]}
          accessibilityRole="button"
          accessibilityLabel={focused ? 'Show all controls' : 'Enlarge'}
        >
          <MaterialCommunityIcons name={focused ? 'fullscreen-exit' : 'fullscreen'} size={22} color={C.text} />
        </Pressable>
      </View>
      <Transport compact={focused} />
    </SafeAreaView>
  );
}


const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  content: { flex: 1 },
  // Floating round button, top-right of every page.
  focusBtn: {
    position: 'absolute', top: 6, right: 8, width: 38, height: 38, borderRadius: 19,
    alignItems: 'center', justifyContent: 'center', backgroundColor: '#2a2a31f2',
    borderWidth: 1, borderColor: '#ffffff22', zIndex: 20, elevation: 8,
    shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 8, shadowOffset: { width: 0, height: 3 },
  },
  tabs: { flexDirection: 'row', backgroundColor: C.panel, borderBottomWidth: 1, borderBottomColor: C.line },
  tab: { flex: 1, paddingVertical: 10, alignItems: 'center' },
  tabOn: { borderBottomWidth: 2, borderBottomColor: C.accent, marginBottom: -1 },
});
