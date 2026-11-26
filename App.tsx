import { A, isDark, themed, useScheme } from './src/theme';
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Svg, { Circle, Line, Rect } from "react-native-svg";
import { StatusBar } from "expo-status-bar";
import { NavigationBar } from "expo-navigation-bar";
import { ComponentProps, useEffect, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { Daw, EngineHost } from "./modules/daw-engine";
import { InstrumentPanel, type InstrumentPage } from "./src/daw/Instrument";
import { Mixer } from "./src/daw/Mixer";
import { PianoRoll } from "./src/daw/PianoRoll";
import { Song } from "./src/daw/Song";
import { Tracks } from "./src/daw/Tracks";
import { FitPatternRuler } from "./src/daw/PatternRuler";
import { setFocusControl } from "./src/daw/zoom";
import { StoreProvider, useStore } from "./src/daw/store";
import { WebRecorderHost } from "./src/daw/WebRecorder";
import { notify, Transport } from "./src/daw/Transport";
import { C } from "./src/ui";
import { HelpArea, HelpOverlay, useHelp } from "./src/daw/help";

type Tab = "song" | "tracks" | "piano" | "mixer" | "instrument" | "pads";
/** The screen is split: the main view on top (or left in landscape), the control surface below. */
const MAIN: Tab[] = ["tracks", "piano", "song"];
const CONTROL: Tab[] = ["pads", "mixer"];
type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];
const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: "tracks", label: "Tracks", icon: "view-agenda-outline" },
  { key: "piano", label: "Piano roll", icon: "piano" },
  { key: "pads", label: "Pads", icon: "piano" /* drawn as a synthesizer: SynthIcon */ },
  { key: "instrument", label: "Instrument", icon: "knob" },
  { key: "mixer", label: "Mixer", icon: "tune-vertical" },
  { key: "song", label: "Song", icon: "playlist-music" },
];

/** The open pages, kept when the app redraws for a dark / light switch. */
let lastMain: Tab = "tracks";
let lastControl: Tab = "pads";

export default function Root() {
  // Follows the phone's dark / light setting: a switch redraws the app (the project stays).
  const scheme = useScheme();
  return (
    <SafeAreaProvider>
      <StoreProvider>
        <App key={scheme} />
      </StoreProvider>
    </SafeAreaProvider>
  );
}

function App() {
  const [main, setMain0] = useState<Tab>(lastMain);
  const [control, setControl0] = useState<Tab>(lastControl);
  const setMain = (t: Tab) => {
    lastMain = t;
    setMain0(t);
  };
  const setControl = (t: Tab) => {
    lastControl = t;
    setControl0(t);
  };
  // For 300 ms after a page opens it ignores touches, so the second tap of a double tap that
  // opened it can't land on it.
  const mainOpening = useJustOpened(main);
  const controlOpening = useJustOpened(control);
  // Full screen: only the main view (no tabs, no control surface); the transport bar stays
  // (down the right edge in landscape).
  const [focus, setFocus] = useState(false);
  // The zoom panel (in each page's tool bar) has the Full screen button.
  useEffect(() => setFocusControl({ on: focus, toggle: () => setFocus((f) => !f) }), [focus]);
  // The Edit button on the pads opens the instrument's edit page over the whole screen.
  // The instrument page in the top half (sound / scale / chord / arp), or none.
  const [editing, setEditing] = useState<InstrumentPage | null>(null);
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const sideBar = focus && landscape;
  const { selectTrack } = useStore();

  useEffect(() => {
    Daw.start().catch((e) => notify("Audio engine", String(e)));
  }, []);

  const label = (t: Tab) => TABS.find((x) => x.key === t)!.label;
  // One bar for every page, on top of the control surface: the first three pick the main view
  // (top half), the last two the control surface (bottom half).
  const mainShown = !editing && control !== "mixer";
  const allTabs = (
    <View style={styles.tabs}>
      {TABS.filter((t) => MAIN.includes(t.key)).map((t) => (
        <TabButton
          key={t.key}
          t={t}
          on={mainShown && main === t.key}
          onPress={() => {
            setMain(t.key);
            setEditing(null);
            if (control === "mixer") setControl("pads");
          }}
        />
      ))}
      <View style={styles.tabSep} />
      {TABS.filter((t) => CONTROL.includes(t.key)).map((t) => (
        <TabButton key={t.key} t={t} on={control === t.key} onPress={() => setControl(t.key)} />
      ))}
    </View>
  );

  return (
    <SafeAreaView style={styles.root} edges={["top", "bottom", "left", "right"]}>
      {/* Landscape: no status bar (time, battery) - more room. */}
      <StatusBar style={isDark() ? "light" : "dark"} hidden={landscape} />
      {/* Android: hide the system navigation bar (swipe up from the edge to get it back). */}
      <NavigationBar hidden />
      <EngineHost />
      <WebRecorderHost />
      <View style={{ flex: 1, flexDirection: sideBar ? "row-reverse" : "column" }}>
        {sideBar ? <Transport vertical /> : null}
        <View style={[styles.split, landscape && styles.splitRow]}>
          {/* ---- main view: tracks, piano roll, song ---- */}
          {/* Edit (scissors / knobs): the top half shows the sound's screen; the pads stay below. */}
          {/* Mixer: the top half shows the selected track's controls (name, effects); the rack below. */}
          {(editing || control === "mixer") && !focus ? (
            <View style={styles.half}>
              <View style={styles.content}>
                <HelpArea k={control === "mixer" ? "Page Mixer" : "Page Instrument"} style={{ flex: 1 }}>
                  {control === "mixer" ? <Mixer part="controls" /> : <InstrumentPanel screen page={editing ?? 'sound'} />}
                </HelpArea>
              </View>
            </View>
          ) : (
          <View style={styles.half}>
            <View style={styles.content}>
              {main === "song" ? <FitPatternRuler /> : null}
              {/* Help mode: a tap on no particular control explains the page. */}
              <HelpArea k={`Page ${label(main)}`} style={{ flex: 1 }}>
                {main === "song" ? (
                  <Song onEditPattern={() => setMain("tracks")} />
                ) : main === "tracks" ? (
                  <Tracks
                    focus={focus}
                    onOpenPianoRoll={(id) => {
                      selectTrack(id);
                      setMain("piano");
                    }}
                  />
                ) : (
                  <PianoRoll focus={focus} />
                )}
              </HelpArea>
              {mainOpening ? <View style={styles.touchGuard} onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false} /> : null}
            </View>
          </View>
          )}
          {/* ---- control surface: instrument (pads, knobs), mixer ---- */}
          {focus ? null : (
            <View style={[styles.half, styles.controlHalf, landscape && styles.controlHalfRow]}>
              {allTabs}
              <View style={styles.content}>
                <HelpArea k={`Page ${label(control)}`} style={{ flex: 1 }}>
                  {control === "mixer" ? <Mixer part="rack" /> : <InstrumentPanel split page={editing} onToggleEdit={(p = 'sound') => setEditing((e) => (e === p ? null : p))} />}
                </HelpArea>
                {controlOpening ? <View style={styles.touchGuard} onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false} /> : null}
              </View>
            </View>
          )}
        </View>
        {sideBar ? null : <Transport />}
      </View>
      <HelpOverlay />
    </SafeAreaView>
  );
}

/** True for 300 ms after `key` changes (a page just opened). */
function useJustOpened(key: string) {
  const [on, setOn] = useState(true);
  useEffect(() => {
    setOn(true);
    const t = setTimeout(() => setOn(false), 300);
    return () => clearTimeout(t);
  }, [key]);
  return on;
}

/** The instrument tab's icon: a little synthesizer (knobs over a keyboard). */
function SynthIcon({ size, color }: { size: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24">
      <Rect x={1.5} y={4} width={21} height={16} rx={2.5} stroke={color} strokeWidth={1.8} fill="none" />
      <Circle cx={6} cy={8.3} r={1.5} fill={color} />
      <Circle cx={10.5} cy={8.3} r={1.5} fill={color} />
      <Rect x={14} y={7.4} width={5.5} height={1.8} rx={0.9} fill={color} />
      <Line x1={1.5} y1={11.5} x2={22.5} y2={11.5} stroke={color} strokeWidth={1.4} />
      <Line x1={6.75} y1={11.5} x2={6.75} y2={20} stroke={color} strokeWidth={1.2} />
      <Line x1={12} y1={11.5} x2={12} y2={20} stroke={color} strokeWidth={1.2} />
      <Line x1={17.25} y1={11.5} x2={17.25} y2={20} stroke={color} strokeWidth={1.2} />
      <Rect x={5.3} y={11.5} width={2.9} height={4.6} fill={color} />
      <Rect x={10.55} y={11.5} width={2.9} height={4.6} fill={color} />
      <Rect x={15.8} y={11.5} width={2.9} height={4.6} fill={color} />
    </Svg>
  );
}

function TabButton({ t, on, onPress }: { t: (typeof TABS)[number]; on: boolean; onPress: () => void }) {
  const ref = useHelp(`Tab ${t.label}`);
  return (
    <Pressable
      ref={ref as never}
      onPress={onPress}
      style={[styles.tab, on && styles.tabOn]}
      accessibilityRole="tab"
      accessibilityLabel={t.label}
      accessibilityState={{ selected: on }}
    >
      {t.key === "pads" ? <SynthIcon size={26} color={on ? C.text : C.dim} /> : <MaterialCommunityIcons name={t.icon} size={24} color={on ? C.text : C.dim} />}
    </Pressable>
  );
}


const styles = themed(() => StyleSheet.create({
  touchGuard: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 50, elevation: 50 },
  root: { flex: 1, backgroundColor: C.bg },
  content: { flex: 1 },
  split: { flex: 1, flexDirection: "column" },
  splitRow: { flexDirection: "row" },
  half: { flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden" },
  controlHalf: { borderTopWidth: 3, borderTopColor: C.line },
  controlHalfRow: { borderTopWidth: 0, borderLeftWidth: 3, borderLeftColor: C.line },
  // Floating, see-through vertical bar in the bottom-right corner: zoom in / out, full screen.
  bar: {
    position: "absolute",
    right: 8,
    bottom: 8,
    width: 44,
    borderRadius: 22,
    paddingVertical: 2,
    backgroundColor: A("#2a2a3199"),
    borderWidth: 1,
    borderColor: A("#ffffff26"),
    zIndex: 20,
    elevation: 8,
    shadowColor: A("#000"),
    shadowOpacity: 0.35,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
    alignItems: "center",
  },
  barBtn: {
    width: 42,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  barBtnLit: { backgroundColor: C.accent, borderRadius: 20 },
  barSep: { width: 24, height: 1, backgroundColor: A("#ffffff22") },
  tabs: {
    flexDirection: "row",
    backgroundColor: C.panel,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },
  tab: { flex: 1, paddingVertical: 7, alignItems: "center" },
  tabSep: { width: 1, marginVertical: 8, backgroundColor: C.line },
  tabOn: {
    borderBottomWidth: 2,
    borderBottomColor: C.accent,
    marginBottom: -1,
  },
}));
