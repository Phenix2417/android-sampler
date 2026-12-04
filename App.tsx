import { rootTouch } from "./src/daw/touchZones";
import { GamepadSheet } from "./src/daw/GamepadSheet";
import { gamepadUsed, onGamepadAction, useGamepadState } from "./src/daw/gamepad";
import { A, isDark, themed, useScheme } from './src/theme';
import { MaterialCommunityIcons } from "@expo/vector-icons";
import Svg, { Circle, Rect } from "react-native-svg";
import { StatusBar } from "expo-status-bar";
import { NavigationBar } from "expo-navigation-bar";
import { ComponentProps, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { Daw, EngineHost, PAD_BASE_NOTE, PPQ } from "./modules/daw-engine";
import { getShared, InstrumentPanel, setShared, type InstrumentPage } from "./src/daw/Instrument";
import { Mixer } from "./src/daw/Mixer";
import { PianoRoll } from "./src/daw/PianoRoll";
import { Song } from "./src/daw/Song";
import { Tracks } from "./src/daw/Tracks";
import { FitPatternRuler } from "./src/daw/PatternRuler";
import { setFocusControl } from "./src/daw/zoom";
import { getTransportNow, StoreProvider, useStore } from "./src/daw/store";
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
  { key: "pads", label: "Pads", icon: "piano" /* drawn as an MPC-style sampler: SynthIcon */ },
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
  // Handheld game consoles (Retroid, AYN Odin, Anbernic...) and phones on their side: a short,
  // wide screen. Every row of height counts: the tabs become a rail down the left edge and the
  // transport a rail down the right, so the views get the full height.
  const handheld = landscape && height < 520;
  const sideBar = (focus && landscape) || handheld;
  const { selectTrack, project, selectedTrackId, updateTrack } = useStore();
  // Game controller: the panel the left stick acts on (the view, or the pads / mixer), outlined
  // once a controller has been used.
  const [padFocus, setPadFocus] = useState<"main" | "control">("main");
  useGamepadState();
  const showFocus = gamepadUsed() && !focus;

  useEffect(() => {
    Daw.start().catch((e) => notify("Audio engine", String(e)));
  }, []);
  // Game controller (tabs button + right stick): left / right through the top views, up / down
  // between the pads and the mixer.
  const tabNav = useRef<(a: string) => void>(() => {});
  tabNav.current = (a) => {
    const tr = project.tracks;
    const cur = tr.find((x) => x.id === selectedTrackId);
    const stepTrack = (d: string) => {
      if (!tr.length) return;
      const i = tr.findIndex((x) => x.id === selectedTrackId);
      const n = i < 0 ? 0 : d === "Up" ? Math.max(0, i - 1) : Math.min(tr.length - 1, i + 1);
      selectTrack(tr[n].id);
    };
    if (a === "focus") return setPadFocus((f) => (f === "main" ? "control" : "main"));
    if (a === "playPad" || a === "playPad:up") {
      if (!cur) return;
      const pad = getShared<number>(`${cur.id}:pad`) ?? 0;
      if (a === "playPad") Daw.previewNote(cur.slot, PAD_BASE_NOTE + pad, 0.9, 0, 0);
      else Daw.noteOff(cur.slot, PAD_BASE_NOTE + pad);
      return;
    }
    // Left stick, in the outlined panel. View: up / down picks the track, left / right moves the
    // playhead a beat. Pads: moves the selected pad. Mixer: up / down picks the track, left / right
    // sets its volume.
    if (a.startsWith("ls:")) {
      const d = a.slice(3);
      if (padFocus === "control") {
        if (!cur) return;
        if (control === "mixer") {
          if (d === "Up" || d === "Down") stepTrack(d);
          else updateTrack(cur.id, (t) => ({ ...t, volume: Math.max(0, Math.min(1, Math.round((t.volume + (d === "Right" ? 0.05 : -0.05)) * 100) / 100)) }), false);
          return;
        }
        // Pads A01 (bottom left) to A16 (top right), 4 by 4.
        setShared<number>(`${cur.id}:pad`, (p = 0) => {
          const r = Math.floor(p / 4), c = p % 4;
          if (d === "Up") return Math.min(3, r + 1) * 4 + c;
          if (d === "Down") return Math.max(0, r - 1) * 4 + c;
          if (d === "Left") return r * 4 + Math.max(0, c - 1);
          return r * 4 + Math.min(3, c + 1);
        });
        return;
      }
      if (editing || control === "mixer") return;
      if (d === "Up" || d === "Down") stepTrack(d);
      else {
        const t = getTransportNow().tick;
        Daw.setPosition(d === "Right" ? (Math.floor(t / PPQ) + 1) * PPQ : Math.max(0, (Math.ceil(t / PPQ) - 1) * PPQ));
      }
      return;
    }
    if (a === "tabLeft" || a === "tabRight") {
      const i = MAIN.indexOf(main);
      const n = MAIN[(i + (a === "tabRight" ? 1 : MAIN.length - 1)) % MAIN.length];
      setEditing(null);
      if (control === "mixer") setControl("pads");
      setMain(n);
    } else if (a === "tabUp" || a === "tabDown") {
      setEditing(null);
      setControl(control === "mixer" ? "pads" : "mixer");
    }
  };
  useEffect(() => onGamepadAction((a) => tabNav.current(a)), []);

  const label = (t: Tab) => TABS.find((x) => x.key === t)!.label;
  // One bar for every page, on top of the control surface: the first three pick the main view
  // (top half), the last two the control surface (bottom half).
  const mainShown = !editing && control !== "mixer";
  const allTabs = (
    <View style={handheld ? styles.rail : styles.tabs}>
      {TABS.filter((t) => MAIN.includes(t.key)).map((t) => (
        <TabButton
          key={t.key}
          t={t}
          rail={handheld}
          on={mainShown && main === t.key}
          onPress={() => {
            setMain(t.key);
            setEditing(null);
            if (control === "mixer") setControl("pads");
          }}
        />
      ))}
      <View style={handheld ? styles.railSep : styles.tabSep} />
      {TABS.filter((t) => CONTROL.includes(t.key)).map((t) => (
        <TabButton key={t.key} t={t} rail={handheld} on={control === t.key} onPress={() => setControl(t.key)} />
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
      {/* Every touch bubbles here: fingers on progression pads are found by position (touchZones). */}
      <View style={{ flex: 1, flexDirection: sideBar ? "row-reverse" : "column" }} {...rootTouch}>
        {sideBar ? <Transport vertical /> : null}
        <View style={[styles.split, landscape && styles.splitRow]}>
          {handheld && !focus ? allTabs : null}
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
          <View style={[styles.half, handheld && width >= 640 && styles.mainWide]}>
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
              {showFocus && padFocus === "main" ? <View pointerEvents="none" style={styles.padFocus} /> : null}
              {mainOpening ? <View style={styles.touchGuard} onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false} /> : null}
            </View>
          </View>
          )}
          {/* ---- control surface: instrument (pads, knobs), mixer ---- */}
          {focus ? null : (
            <View style={[styles.half, styles.controlHalf, landscape && styles.controlHalfRow]}>
              {handheld ? null : allTabs}
              <View style={styles.content}>
                <HelpArea k={`Page ${label(control)}`} style={{ flex: 1 }}>
                  {control === "mixer" ? <Mixer part="rack" /> : <InstrumentPanel split page={editing} onToggleEdit={(p = 'sound') => setEditing((e) => (e === p ? null : p))} />}
                </HelpArea>
                {showFocus && padFocus === "control" ? <View pointerEvents="none" style={styles.padFocus} /> : null}
                {controlOpening ? <View style={styles.touchGuard} onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false} /> : null}
              </View>
            </View>
          )}
        </View>
        {sideBar ? null : <Transport />}
      </View>
      <HelpOverlay />
      <GamepadSheet />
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

/** The instrument tab's icon: an MPC-style sampler (a little screen over a 4×4 grid of pads). */
function SynthIcon({ size, color }: { size: number; color: string }) {
  const pads = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) pads.push(<Rect key={`${r}${c}`} x={4 + c * 4.3} y={10 + r * 3.9} width={3.3} height={3} rx={0.6} fill={color} />);
  return (
    <Svg width={size} height={size} viewBox="-2 -2 28 28">
      <Rect x={1.5} y={2} width={21} height={20.5} rx={2.5} stroke={color} strokeWidth={1.7} fill="none" />
      <Rect x={4} y={4.6} width={9.5} height={3.6} rx={0.6} fill={color} />
      <Circle cx={17.5} cy={6.4} r={1.9} stroke={color} strokeWidth={1.4} fill="none" />
      {pads}
    </Svg>
  );
}

function TabButton({ t, on, rail, onPress }: { t: (typeof TABS)[number]; on: boolean; rail?: boolean; onPress: () => void }) {
  const ref = useHelp(`Tab ${t.label}`);
  return (
    <Pressable
      ref={ref as never}
      onPress={onPress}
      style={rail ? [styles.railTab, on && styles.railTabOn] : [styles.tab, on && styles.tabOn]}
      accessibilityRole="tab"
      accessibilityLabel={t.label}
      accessibilityState={{ selected: on }}
    >
      {t.key === "pads" ? <SynthIcon size={24} color={on ? C.text : C.dim} /> : <MaterialCommunityIcons name={t.icon} size={24} color={on ? C.text : C.dim} />}
    </Pressable>
  );
}


const styles = themed(() => StyleSheet.create({
  touchGuard: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 50, elevation: 50 },
  root: { flex: 1, backgroundColor: C.bg },
  // The panel the game controller's left stick acts on.
  padFocus: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderWidth: 3, borderColor: C.accent, borderRadius: 6, zIndex: 40, elevation: 40 },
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
  // Handheld: the tabs down the left edge.
  rail: { width: 52, backgroundColor: C.panel, borderRightWidth: 1, borderRightColor: C.line, paddingVertical: 4 },
  railTab: { flex: 1, maxHeight: 64, alignItems: "center", justifyContent: "center", borderLeftWidth: 3, borderLeftColor: "transparent" },
  railTabOn: { borderLeftColor: C.accent, backgroundColor: C.raised },
  railSep: { height: 1, marginHorizontal: 10, marginVertical: 4, backgroundColor: C.line },
  // Handheld: the main view a little wider than the pads.
  mainWide: { flex: 1.2 },
  tabSep: { width: 1, marginVertical: 8, backgroundColor: C.line },
  tabOn: {
    borderBottomWidth: 2,
    borderBottomColor: C.accent,
    marginBottom: -1,
  },
}));
