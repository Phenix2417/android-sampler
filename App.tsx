import { A, isDark, themed, useScheme } from './src/theme';
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";
import { NavigationBar } from "expo-navigation-bar";
import { ComponentProps, useEffect, useRef, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { Daw, EngineHost } from "./modules/daw-engine";
import { InstrumentPanel } from "./src/daw/Instrument";
import { Mixer } from "./src/daw/Mixer";
import { PianoRoll } from "./src/daw/PianoRoll";
import { Song } from "./src/daw/Song";
import { Tracks } from "./src/daw/Tracks";
import { FitPatternRuler } from "./src/daw/PatternRuler";
import { useFloatingBottom, useFloatingCovered, useHasZoom, zoomRange } from "./src/daw/zoom";
import { StoreProvider, useStore } from "./src/daw/store";
import { WebRecorderHost } from "./src/daw/WebRecorder";
import { notify, Transport } from "./src/daw/Transport";
import { C } from "./src/ui";
import { HelpArea, HelpOverlay, setHelpMode, useHelp, useHelpMode } from "./src/daw/help";

type Tab = "song" | "tracks" | "piano" | "mixer" | "instrument" | "pads";
/** The screen is split: the main view on top (or left in landscape), the control surface below. */
const MAIN: Tab[] = ["tracks", "piano", "song"];
const CONTROL: Tab[] = ["pads", "mixer"];
type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];
const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: "tracks", label: "Tracks", icon: "view-agenda-outline" },
  { key: "piano", label: "Piano roll", icon: "piano" },
  { key: "pads", label: "Pads", icon: "view-grid-outline" },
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
  // The Edit button on the pads opens the instrument's edit page over the whole screen.
  const [editing, setEditing] = useState(false);
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const sideBar = focus && landscape;
  const { selectTrack } = useStore();

  useEffect(() => {
    Daw.start().catch((e) => notify("Audio engine", String(e)));
  }, []);

  const tabs = (keys: Tab[], on: Tab, set: (t: Tab) => void) => (
    <View style={styles.tabs}>
      {TABS.filter((t) => keys.includes(t.key)).map((t) => (
        <TabButton key={t.key} t={t} on={on === t.key} onPress={() => set(t.key)} />
      ))}
    </View>
  );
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
            setEditing(false);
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
                  {control === "mixer" ? <Mixer part="controls" /> : <InstrumentPanel screen />}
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
              <FloatingBar focused={focus} onToggle={() => setFocus((f) => !f)} />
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
                  {control === "mixer" ? <Mixer part="rack" /> : <InstrumentPanel split editing={editing} onToggleEdit={() => setEditing((e) => !e)} />}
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
      <MaterialCommunityIcons name={t.icon} size={24} color={on ? C.text : C.dim} />
    </Pressable>
  );
}

function BarButton({ icon, label, help, onPress, lit }: { icon: IconName; label: string; help: string; onPress: () => void; lit?: boolean }) {
  const ref = useHelp(help);
  return (
    <Pressable
      ref={ref as never}
      onPress={onPress}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.barBtn, lit && styles.barBtnLit, pressed && { opacity: 0.6, transform: [{ scale: 0.92 }] }]}
    >
      <MaterialCommunityIcons name={icon} size={22} color={C.text} />
    </Pressable>
  );
}

/** Zoom levels: 1x = fully zoomed out, then 1.5x, 2x … up to the page's full zoom (Max). */
const ZOOM_STEPS = [1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
function ZoomButton() {
  type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
  const help = useHelp("Zoom");
  const btn = useRef<Measurable | null>(null);
  const [at, setAt] = useState<{ right: number; bottom: number } | null>(null);
  const [open, setOpen] = useState(false);
  const { width: winW, height: winH } = useWindowDimensions();
  const r = open ? zoomRange() : null;
  const steps = r ? ZOOM_STEPS.filter((k) => r.min * k < r.max * 0.97) : [];
  const now = r ? r.value / r.min : 1;
  // The level closest to the current zoom is lit.
  const maxK = r ? r.max / r.min : 1;
  const nearest = [...steps, maxK].reduce((a, k) => (Math.abs(Math.log(now / k)) < Math.abs(Math.log(now / a)) ? k : a), 1);
  const isNow = (k: number) => k === nearest;
  const pick = (v: number) => {
    r?.set(v);
    setOpen(false);
  };
  return (
    <>
      <Pressable
        ref={((n: Measurable | null) => {
          btn.current = n;
          help(n);
        }) as never}
        accessibilityRole="button"
        accessibilityLabel="Zoom"
        onPress={() => {
          btn.current?.measureInWindow((x, y, _w, h) => setAt({ right: winW - x + 8, bottom: Math.max(8, winH - (y + h)) }));
          setOpen(true);
        }}
        style={({ pressed }) => [styles.barBtn, open && styles.barBtnLit, pressed && { opacity: 0.6, transform: [{ scale: 0.92 }] }]}
      >
        <MaterialCommunityIcons name="magnify" size={22} color={C.text} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={styles.zoomScrim} onPress={() => setOpen(false)}>
          {r && at ? (
            <View style={[styles.zoomBubble, { right: at.right, bottom: at.bottom }]}>
              <Text style={styles.zoomTitle}>Zoom</Text>
              <View style={styles.zoomGrid}>
                {steps.map((k) => (
                  <Pressable key={k} onPress={() => pick(r.min * k)} style={({ pressed }) => [styles.zoomOpt, isNow(k) && styles.zoomOptOn, pressed && { opacity: 0.6 }]}>
                    <Text style={styles.zoomText}>{k}x</Text>
                  </Pressable>
                ))}
                <Pressable onPress={() => pick(r.max)} style={({ pressed }) => [styles.zoomOpt, isNow(maxK) && styles.zoomOptOn, pressed && { opacity: 0.6 }]}>
                  <Text style={styles.zoomText}>Max</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </Pressable>
      </Modal>
    </>
  );
}

function FloatingBar({
  focused,
  onToggle,
}: {
  focused: boolean;
  onToggle: () => void;
}) {
  const hasZoom = useHasZoom();
  const bottom = useFloatingBottom(); // height of any bottom bar / panel on the page
  const helpOn = useHelpMode();
  const covered = useFloatingCovered(); // a pop-up panel is over it
  if (covered && !helpOn) return null;
  const btn = (icon: IconName, label: string, onPress: () => void, help = label) => <BarButton icon={icon} label={label} help={help} onPress={onPress} />;
  return (
    <View style={[styles.bar, { bottom: bottom + 8 }]} pointerEvents="box-none">
      {/* Help mode: then a tap on anything explains it. */}
      <BarButton icon="help" label="Help" help="Help" lit={helpOn} onPress={() => setHelpMode(!helpOn)} />
      <View style={styles.barSep} />
      {hasZoom ? (
        <>
          <ZoomButton />
          <View style={styles.barSep} />
        </>
      ) : null}
      {btn(
        focused ? "fullscreen-exit" : "fullscreen",
        focused ? "Show all controls" : "Enlarge",
        onToggle,
        "Enlarge",
      )}
    </View>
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
  zoomScrim: { flex: 1, backgroundColor: A("#0004") },
  zoomBubble: { position: "absolute", width: 194, backgroundColor: C.panel, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 10, gap: 8 },
  zoomTitle: { color: C.dim, fontSize: 12, fontWeight: "700" },
  zoomGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  zoomOpt: { width: 52, height: 36, borderRadius: 8, backgroundColor: C.raised, alignItems: "center", justifyContent: "center" },
  zoomOptOn: { backgroundColor: C.accentDim },
  zoomText: { color: C.text, fontSize: 13, fontWeight: "800" },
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
