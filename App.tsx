import { A, isDark, themed, useScheme } from './src/theme';
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { StatusBar } from "expo-status-bar";
import { NavigationBar } from "expo-navigation-bar";
import { ComponentProps, useEffect, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { Daw, EngineHost } from "./modules/daw-engine";
import { InstrumentPanel } from "./src/daw/Instrument";
import { Mixer } from "./src/daw/Mixer";
import { PianoRoll } from "./src/daw/PianoRoll";
import { Song } from "./src/daw/Song";
import { Tracks } from "./src/daw/Tracks";
import { FitPatternRuler } from "./src/daw/PatternRuler";
import { useFloatingBottom, useFloatingCovered, useHasZoom, zoomBy } from "./src/daw/zoom";
import { StoreProvider, useStore } from "./src/daw/store";
import { WebRecorderHost } from "./src/daw/WebRecorder";
import { notify, Transport } from "./src/daw/Transport";
import { C } from "./src/ui";
import { HelpArea, HelpOverlay, setHelpMode, useHelp, useHelpMode } from "./src/daw/help";

type Tab = "song" | "tracks" | "piano" | "mixer" | "instrument";
type IconName = ComponentProps<typeof MaterialCommunityIcons>["name"];
const TABS: { key: Tab; label: string; icon: IconName }[] = [
  { key: "tracks", label: "Tracks", icon: "view-agenda-outline" },
  { key: "piano", label: "Piano roll", icon: "piano" },
  { key: "instrument", label: "Instrument", icon: "knob" },
  { key: "mixer", label: "Mixer", icon: "tune-vertical" },
  { key: "song", label: "Song", icon: "playlist-music" },
];

/** The open page, kept when the app redraws for a dark / light switch. */
let lastTab: Tab = "tracks";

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
  const [tab, setTab0] = useState<Tab>(lastTab);
  const setTab = (t: Tab) => {
    lastTab = t;
    setTab0(t);
  };
  // For 300 ms after a page opens it ignores touches, so the second tap of a double tap that
  // opened it can't land on it.
  const [opening, setOpening] = useState(true);
  useEffect(() => {
    setOpening(true);
    const t = setTimeout(() => setOpening(false), 300);
    return () => clearTimeout(t);
  }, [tab]);
  const [justOpened, setJustOpened] = useState(false);
  useEffect(() => {
    setJustOpened(true);
    const t = setTimeout(() => setJustOpened(false), 300);
    return () => clearTimeout(t);
  }, [tab]);
  // Full screen: hides the tabs and page toolbars; the transport bar stays (down the right edge in landscape).
  const [focus, setFocus] = useState(false);
  const focused = focus;
  const { width, height } = useWindowDimensions();
  const sideBar = focused && width > height;
  const { selectTrack } = useStore();

  useEffect(() => {
    Daw.start().catch((e) => notify("Audio engine", String(e)));
  }, []);

  return (
    <SafeAreaView
      style={styles.root}
      edges={["top", "bottom", "left", "right"]}
    >
      {/* Landscape: no status bar (time, battery) - more room. */}
      <StatusBar style={isDark() ? "light" : "dark"} hidden={width > height} />
      {/* Android: hide the system navigation bar (swipe up from the edge to get it back). */}
      <NavigationBar hidden />
      <EngineHost />
      <WebRecorderHost />
      {focused ? null : (
        <View style={styles.tabs}>
          {TABS.map((t) => (
            <TabButton key={t.key} t={t} on={tab === t.key} onPress={() => setTab(t.key)} />
          ))}
        </View>
      )}
      {/* Full screen in landscape: the whole transport bar runs down the right edge. */}
      <View
        style={{ flex: 1, flexDirection: sideBar ? "row-reverse" : "column" }}
      >
        {sideBar ? <Transport vertical /> : null}
        <View style={styles.content}>
          {/* Every page shows the pattern ruler; Tracks and the piano roll have their own. */}
          {tab !== "tracks" && tab !== "piano" ? <FitPatternRuler /> : null}
          {/* Help mode: a tap on no particular control explains the page. */}
          <HelpArea k={`Page ${TABS.find((x) => x.key === tab)!.label}`} style={{ flex: 1 }}>
          {tab === "song" ? (
            <Song onEditPattern={() => setTab("tracks")} />
          ) : tab === "tracks" ? (
            <Tracks
              focus={focused}
              onOpenPianoRoll={(id) => {
                selectTrack(id);
                setTab("piano");
              }}
            />
          ) : tab === "piano" ? (
            <PianoRoll focus={focused} />
          ) : tab === "mixer" ? (
            <Mixer />
          ) : (
            <InstrumentPanel />
          )}
          </HelpArea>
          <FloatingBar focused={focused} onToggle={() => setFocus((f) => !f)} />
          {opening ? (
            <View
              style={styles.touchGuard}
              onStartShouldSetResponder={() => true}
              onResponderTerminationRequest={() => false}
            />
          ) : null}
          {/* A page ignores touches for its first 300 ms, so a tap that opened it (e.g. the
              second tap of a double-tap) can't also act on it. */}
          {justOpened ? <View style={StyleSheet.absoluteFill} onStartShouldSetResponder={() => true} /> : null}
        </View>
        {sideBar ? null : <Transport />}
      </View>
      <HelpOverlay />
    </SafeAreaView>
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
          {btn("magnify-plus-outline", "Zoom in", () => zoomBy(1 / 0.7))}
          <View style={styles.barSep} />
          {btn("magnify-minus-outline", "Zoom out", () => zoomBy(0.7))}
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
  tab: { flex: 1, paddingVertical: 10, alignItems: "center" },
  tabOn: {
    borderBottomWidth: 2,
    borderBottomColor: C.accent,
    marginBottom: -1,
  },
}));
