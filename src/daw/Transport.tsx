import { themed } from '../theme';
import React, { useEffect, useMemo, useRef, useState } from "react";
import { MidiInSheet } from "./MidiIn";
import { onGamepadAction, setGamepadSheet } from "./gamepad";
import { setHelpMode, useHelp, useHelpMode } from "./help";
import {
  Alert,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";

import { Daw, PPQ } from "../../modules/daw-engine";
import { C, ICON_SIZE } from "../ui";
import { LCD_GLASS, LCD_INK, LcdNumber } from "./Lcd";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import {
  addAudioClip,
  partLength,
  AudioClip,
  BAR,
  framesToTicks,
  mapPattern,
  Note,
  patternAt,
  uid,
} from "./model";
import {
  getTransportNow,
  useStore,
  useTransport,
  useTransportListener,
} from "./store";
import { openWebRecorder } from "./WebRecorder";

export function notify(title: string, msg: string) {
  if (Platform.OS === "web") window.alert(`${title}\n${msg}`);
  else Alert.alert(title, msg);
}

function Position() {
  const [text, setText] = useState("1.1.1");
  useTransportListener((t) => {
    const bar = Math.floor(t.tick / BAR) + 1;
    const beat = Math.floor((t.tick % BAR) / PPQ) + 1;
    const six = Math.floor((t.tick % PPQ) / (PPQ / 4)) + 1;
    const s = `${bar}.${beat}.${six}`;
    setText((p) => (p === s ? p : s));
  });
  const ref = useHelp("Position");
  return <Text ref={ref as never} style={styles.position}>{text}</Text>;
}

/**
 * STOP also reaches the sampler screens: each listener stops its own playhead (pad preview or
 * chop pass) and returns true if one was running, so STOP then silences every sound too.
 */
const stopListeners = new Set<() => boolean>();
export function onTransportStop(cb: () => boolean) {
  stopListeners.add(cb);
  return () => void stopListeners.delete(cb);
}

/**
 * The tempo, in calculator-style LCD digits. A tap opens a bubble: tempo down / up (hold to
 * run), tap tempo, and the metronome.
 */
function Tempo({ vertical }: { vertical?: boolean }) {
  const { project, update } = useStore();
  const help = useHelp("Tempo");
  type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
  const btn = useRef<Measurable | null>(null);
  const [at, setAt] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [open, setOpen] = useState(false);
  const live = useRef(project.bpm);
  live.current = project.bpm;
  const setBpm = (n: number) => {
    const bpm = Math.max(40, Math.min(300, Math.round(n)));
    update((p) => (p.bpm === bpm ? p : { ...p, bpm }));
  };
  // Hold − / +: one step, then repeating faster.
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startHold = (d: number) => {
    let wait = 120;
    const tick = () => {
      setBpm(live.current + d);
      wait = Math.max(50, wait * 0.8);
      hold.current = setTimeout(tick, wait);
    };
    hold.current = setTimeout(tick, wait);
  };
  const stopHold = () => {
    if (hold.current) clearTimeout(hold.current);
    hold.current = null;
  };
  // Tap tempo: the average of the last few taps (a pause over 2 s starts again).
  const taps = useRef<number[]>([]);
  const tap = () => {
    const now = Date.now();
    const ts = taps.current.filter((x) => now - x < 2000).concat(now).slice(-5);
    taps.current = ts;
    if (ts.length >= 2) setBpm((60000 * (ts.length - 1)) / (ts[ts.length - 1] - ts[0]));
  };
  const win = useWindowDimensions();
  const BW = 236;
  const pos = at
    ? vertical
      ? { left: Math.max(8, at.x - BW - 10), top: Math.max(8, Math.min(win.height - 220, at.y + at.h / 2 - 100)) }
      : { left: Math.max(8, Math.min(win.width - BW - 8, at.x + at.w / 2 - BW / 2)), bottom: win.height - at.y + 10 }
    : null;
  return (
    <>
      <Pressable
        ref={((n: Measurable | null) => {
          btn.current = n;
          (help as (n: unknown) => void)(n);
        }) as never}
        onPress={() => {
          btn.current?.measureInWindow((x, y, w, h) => setAt({ x, y, w, h }));
          setOpen(true);
        }}
        accessibilityRole="button"
        accessibilityLabel={`Tempo ${project.bpm}`}
        hitSlop={6}
        style={({ pressed }) => [styles.lcdBare, pressed && { opacity: 0.6 }]}
      >
        <LcdNumber value={project.bpm} height={20} ink={C.text.length === 7 ? C.text : '#ffffff'} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={StyleSheet.absoluteFill} onPress={() => setOpen(false)}>
          {pos ? (
            <Pressable style={[styles.tempoBubble, { width: BW }, pos]} onPress={() => {}}>
              <View style={[styles.lcd, styles.lcdBig]}>
                <LcdNumber value={project.bpm} height={40} />
                <Text style={styles.lcdUnit}>BPM</Text>
              </View>
              <View style={styles.tempoRow}>
                <Pressable onPress={() => setBpm(live.current + -1)} onLongPress={() => startHold(-1)} delayLongPress={350} onPressOut={stopHold} accessibilityLabel="Tempo down" style={({ pressed }) => [styles.tempoBtn, pressed && styles.tempoBtnOn]}>
                  <Text style={styles.tempoBtnText}>−</Text>
                </Pressable>
                <Pressable onPress={tap} accessibilityLabel="Tap tempo" style={({ pressed }) => [styles.tempoBtn, { flex: 1.4 }, pressed && styles.tempoBtnOn]}>
                  <Text style={styles.tempoBtnSmall}>TAP</Text>
                </Pressable>
                <Pressable onPress={() => setBpm(live.current + 1)} onLongPress={() => startHold(1)} delayLongPress={350} onPressOut={stopHold} accessibilityLabel="Tempo up" style={({ pressed }) => [styles.tempoBtn, pressed && styles.tempoBtnOn]}>
                  <Text style={styles.tempoBtnText}>+</Text>
                </Pressable>
              </View>
              <Pressable
                onPress={() => update((p) => ({ ...p, metronome: !p.metronome }))}
                accessibilityLabel="Metronome"
                style={({ pressed }) => [styles.metro, project.metronome && styles.metroOn, pressed && { opacity: 0.7 }]}
              >
                <MaterialCommunityIcons name="metronome" size={ICON_SIZE} color={project.metronome ? '#fff' : C.text} />
                <Text style={[styles.metroText, project.metronome && { color: '#fff' }]}>Metronome {project.metronome ? 'on' : 'off'}</Text>
              </Pressable>
            </Pressable>
          ) : null}
        </Pressable>
      </Modal>
    </>
  );
}

function TButton({
  label,
  icon,
  iconColor,
  onPress,
  onLongPress,
  active,
  color,
  disabled,
  accessibilityLabel,
  help,
}: {
  label: string;
  icon?: React.ComponentProps<typeof MaterialCommunityIcons>["name"];
  iconColor?: string;
  onPress: () => void;
  onLongPress?: () => void;
  active?: boolean;
  color?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  help?: string;
}) {
  const ref = useHelp(help ?? accessibilityLabel ?? label);
  return (
    <Pressable
      ref={ref as never}
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      disabled={disabled}
      hitSlop={4}
      style={({ pressed }) => [
        styles.tbtn,
        active && { backgroundColor: color ?? C.accentDim },
        (pressed || disabled) && { opacity: 0.4 },
      ]}
    >
      {icon ? (
        // One icon set and size for every button (MaterialCommunityIcons, ICON_SIZE).
        <MaterialCommunityIcons name={icon} size={ICON_SIZE} color={active && color === C.rec ? "#fff" : iconColor ?? C.text} />
      ) : (
        <Text
          style={[
            styles.tbtnText,
            active && color === C.rec && { color: "#fff" },
          ]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/** vertical: the bar down the right edge (landscape full screen). */
export function Transport({ vertical = false }: { vertical?: boolean }) {
  const helpOn = useHelpMode();
  const {
    project,
    update,
    undo,
    redo,
    canUndo,
    canRedo,
    selectedTrackId,
    selectTrack,
    beginGesture,
    endGesture,
  } = useStore();
  const t = useTransport();
  const busy = useRef(false);
  // MPC Sample transport: STOP stops (double-press: also silences all sounds);
  // PLAY starts from the beginning (also while playing); long-press PLAY = continue from
  // the playhead (MPC's SHIFT+PLAY).
  const lastStop = useRef(0);
  const stop = () => {
    const now = Date.now();
    if (t.recording) void stopRecording();
    else if (t.playing) Daw.stop();
    let samplerPlaying = false;
    stopListeners.forEach((cb) => (samplerPlaying = cb() || samplerPlaying));
    // Double-press (or a sampler preview / chop pass running): silence every sound.
    if (samplerPlaying || now - lastStop.current < 350) Daw.allNotesOff();
    lastStop.current = now;
  };
  const playFromStart = () => {
    if (t.recording) return;
    if (t.playing) Daw.stop();
    Daw.setPosition(0);
    Daw.play();
  };
  const continuePlay = () => {
    if (t.recording || t.playing) return;
    Daw.play();
  };

  const startRecording = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      let armed = project.tracks.find((tr) => tr.type === "audio" && tr.armed);
      const sel = project.tracks.find((tr) => tr.id === selectedTrackId);
      if (!armed && sel?.type === "audio") armed = sel;
      if (armed?.inputSource === "browser") {
        // Recording web audio happens in the embedded browser, which has its own ● button.
        openWebRecorder(armed.id);
        return;
      }
      const source = armed ? (armed.inputSource ?? "mic") : "none";
      if (source === "mic") {
        const perm = await Daw.requestMicPermission();
        if (!perm.granted) {
          notify(
            "Microphone",
            "Recording an audio track needs microphone access.",
          );
          return;
        }
      } else if (source === "phone") {
        const perm = await Daw.requestPhoneAudio();
        if (!perm.granted) {
          notify(
            "Phone audio",
            perm.reason || "Permission to capture phone audio was not given.",
          );
          return;
        }
      }
      if (t.playing) Daw.stop();
      await Daw.startRecording(source);
    } catch (e) {
      notify("Recording", String(e));
    } finally {
      busy.current = false;
    }
  };

  const stopRecording = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const endTick = getTransportNow().tick;
      const r = await Daw.stopRecording();
      update((p0) => {
        let p = p0;
        // Audio take -> clip in the pattern playing where the take started.
        if (r.audio) {
          const target =
            p.tracks.find((tr) => tr.type === "audio" && tr.armed) ??
            p.tracks.find(
              (tr) => tr.id === selectedTrackId && tr.type === "audio",
            );
          if (target) {
            const clip: AudioClip = {
              id: uid("c"),
              kind: "audio",
              start: r.audio.startTick,
              length: Math.max(
                PPQ / 4,
                framesToTicks(r.audio.frames, p.bpm, r.audio.sampleRate),
              ),
              assetId: r.audio.assetId,
              offsetFrames: 0,
              frames: r.audio.frames,
              sampleRate: r.audio.sampleRate,
              name: "Take",
            };
            p = addAudioClip(p, target.id, clip, r.audio.startTick);
          }
        }
        // MIDI: pair note-ons/offs per slot, one new clip per track, whole bars.
        const bySlot = new Map<
          number,
          { pitch: number; vel: number; on: number; off: number }[]
        >();
        const open = new Map<
          string,
          { pitch: number; vel: number; on: number }
        >();
        const n = r.notes;
        for (let i = 0; i + 4 < n.length + 1; i += 5) {
          const [slot, pitch, vel, tick, on] = [
            n[i],
            n[i + 1],
            n[i + 2],
            n[i + 3],
            n[i + 4],
          ];
          const key = `${slot}:${pitch}`;
          if (on) open.set(key, { pitch, vel, on: tick });
          else {
            const o = open.get(key);
            if (!o) continue;
            open.delete(key);
            if (!bySlot.has(slot)) bySlot.set(slot, []);
            bySlot.get(slot)!.push({ ...o, off: Math.max(tick, o.on + 30) });
          }
        }
        open.forEach((o, key) => {
          const slot = Number(key.split(":")[0]);
          if (!bySlot.has(slot)) bySlot.set(slot, []);
          bySlot.get(slot)!.push({ ...o, off: Math.max(endTick, o.on + 30) });
        });
        // MIDI goes into the pattern playing where the take started, per track.
        if (!bySlot.size) return p;
        const all = [...bySlot.values()].flat();
        const first = Math.min(...all.map((x) => x.on), r.startTick);
        const at = patternAt(p, first);
        if (!at) return p;
        const pat = at.pattern;
        const base = first - at.offset; // where that pattern started on the timeline
        const q = p.quantizeRecording ? PPQ / 4 : 1;
        const snap = (x: number) => Math.round(x / q) * q;
        const notes = { ...pat.notes };
        bySlot.forEach((list, slot) => {
          const track = p.tracks.find(
            (tr) => tr.slot === slot && tr.type !== "audio",
          );
          if (!track || !list.length) return;
          const add: Note[] = list.map((x) => {
            let tick = Math.max(0, snap(x.on) - base);
            tick %= partLength(pat, track.id); // the track's part loops
            return {
              id: uid("n"),
              tick,
              length: Math.max(q === 1 ? 30 : q, snap(x.off - x.on)),
              pitch: x.pitch,
              vel: x.vel,
            };
          });
          notes[track.id] = [...(notes[track.id] ?? []), ...add];
        });
        return mapPattern(p, pat.id, (x) => ({ ...x, notes }));
      });
    } catch (e) {
      notify("Recording", String(e));
    } finally {
      busy.current = false;
    }
  };

  // Game controller buttons (Settings → Game controller). The latest handlers, read at press time.
  const pad = useRef<(a: string) => void>(() => {});
  pad.current = (a) => {
    const tracks = project.tracks;
    const i = tracks.findIndex((x) => x.id === selectedTrackId);
    switch (a) {
      case "playStop":
        if (t.recording) void stopRecording();
        else if (t.playing) Daw.stop();
        else Daw.play();
        break;
      case "stop":
        stop();
        Daw.setPosition(0);
        break;
      case "record":
        void (t.recording ? stopRecording() : startRecording());
        break;
      case "loop":
        update((p) => ({ ...p, loopOn: !p.loopOn }));
        break;
      case "undo":
        if (canUndo) undo();
        break;
      case "redo":
        if (canRedo) redo();
        break;
      case "mode":
        Daw.setPosition(0);
        update((p) => ({ ...p, songMode: !p.songMode }));
        break;
      case "prevTrack":
      case "nextTrack": {
        if (!tracks.length) break;
        const n = a === "prevTrack" ? Math.max(0, i - 1) : Math.min(tracks.length - 1, i + 1);
        selectTrack(tracks[i < 0 ? 0 : n].id);
        break;
      }
    }
  };
  useEffect(() => onGamepadAction((a) => pad.current(a)), []);

  const modeRef = useHelp("Pattern / Song");
  const [midiOpen, setMidiOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // Lit while a controller is connected and on.
  const [midiOn, setMidiOn] = useState(false);
  useEffect(() => {
    if (!Daw.midiInputs) return;
    const t = setInterval(() => setMidiOn((Daw.midiInputs?.() ?? []).some((d) => d.enabled && d.kind !== 'virtual')), 2000);
    return () => clearInterval(t);
  }, []);
  const items = (
    <>
      <TButton label="■" icon="stop" onPress={stop} accessibilityLabel="Stop" />
      <TButton
        label="▶"
        icon="play"
        onPress={playFromStart}
        onLongPress={continuePlay}
        active={t.playing && !t.recording}
        accessibilityLabel="Play"
      />
      <TButton
        label="●"
        icon="record"
        iconColor={C.rec}
        onPress={() => (t.recording ? stopRecording() : startRecording())}
        active={t.recording}
        color={C.rec}
        help="Record"
      />
      <Pressable
        ref={modeRef as never}
        onPress={() => {
          // Switching between the pattern and the song starts from the top.
          Daw.setPosition(0);
          update((p) => ({ ...p, songMode: !p.songMode }));
        }}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={project.songMode ? "Song mode" : "Pattern mode"}
        style={({ pressed }) => [styles.mode, pressed && { opacity: 0.5 }]}
      >
        <Text style={[styles.modeText, !project.songMode && styles.modeOn]}>
          PAT
        </Text>
        <Text style={[styles.modeText, project.songMode && styles.modeOn]}>
          SONG
        </Text>
      </Pressable>
      <Position />
      <Tempo vertical={vertical} />
      <TButton
        label="⟲"
        icon="repeat"
        onPress={() => update((p) => ({ ...p, loopOn: !p.loopOn }))}
        active={project.loopOn}
        help="Loop"
      />
      <TButton label="↶" icon="undo" onPress={undo} disabled={!canUndo} help="Undo" />
      <TButton label="↷" icon="redo" onPress={redo} disabled={!canRedo} help="Redo" />
      {/* Settings: help and MIDI controllers in one menu. Lit while help is on or a controller is on. */}
      <TButton label="Settings" icon="cog" onPress={() => setMenuOpen(true)} active={helpOn || midiOn} help="Help" accessibilityLabel="Settings" />
    </>
  );
  const menuItem = (icon: React.ComponentProps<typeof MaterialCommunityIcons>["name"], label: string, on: boolean, onPress: () => void) => (
    <Pressable key={label} onPress={() => { setMenuOpen(false); onPress(); }} accessibilityLabel={label} style={({ pressed }) => [styles.menuItem, pressed && { opacity: 0.6 }]}>
      <MaterialCommunityIcons name={icon} size={20} color={on ? C.accent : C.text} />
      <Text style={styles.menuText}>{label}</Text>
      {on ? <Text style={styles.menuOn}>On</Text> : null}
    </Pressable>
  );
  const sheet = (
    <>
      <MidiInSheet open={midiOpen} onClose={() => setMidiOpen(false)} />
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={() => setMenuOpen(false)}>
        <Pressable style={styles.menuScrim} onPress={() => setMenuOpen(false)}>
          <View style={[styles.menu, vertical ? { right: 64, bottom: 12 } : { right: 6, bottom: 60 }]}>
            {menuItem("help-circle-outline", "Help", helpOn, () => setHelpMode(!helpOn))}
            {menuItem("piano", "MIDI controllers", midiOn, () => setMidiOpen(true))}
            {menuItem("gamepad-variant", "Game controller", false, () => setGamepadSheet(true))}
          </View>
        </Pressable>
      </Modal>
    </>
  );
  if (vertical) {
    // Landscape full screen: the whole bar runs down the right edge (scrolls if the screen is short).
    return (
      <View style={styles.barV}>
        <ScrollView
          contentContainerStyle={styles.barVInner}
          showsVerticalScrollIndicator={false}
        >
          {items}
        </ScrollView>
        {sheet}
      </View>
    );
  }
  return <View style={styles.bar}>{items}{sheet}</View>;
}

const styles = themed(() => StyleSheet.create({
  // No gap: the buttons spread evenly across the bar.
  // Same spacing as the tool bar above (gap 4, padding 6): the buttons grow to fill the row.
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 6,
    backgroundColor: C.panel,
    borderTopWidth: 1,
    borderTopColor: C.line,
  },
  barV: {
    width: 66,
    backgroundColor: C.panel,
    borderLeftWidth: 1,
    borderLeftColor: C.line,
  },
  barVInner: {
    flexGrow: 1,
    alignItems: "stretch",
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 6,
  },
  tbtn: {
    flexGrow: 1,
    minWidth: 30,
    height: 36,
    borderRadius: 8,
    backgroundColor: C.raised,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  menuScrim: { flex: 1 },
  menu: { position: "absolute", minWidth: 220, backgroundColor: C.panel, borderRadius: 12, padding: 6, gap: 2, borderWidth: 1, borderColor: C.line, shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 10, elevation: 8 },
  menuItem: { flexDirection: "row", alignItems: "center", gap: 12, height: 46, paddingHorizontal: 12, borderRadius: 8 },
  menuText: { flex: 1, color: C.text, fontSize: 15, fontWeight: "600" },
  menuOn: { color: C.accent, fontSize: 12, fontWeight: "800" },
  tbtnText: { color: C.text, fontSize: 16, fontWeight: "700" },
  position: {
    color: C.text,
    fontSize: 15,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    minWidth: 46,
    textAlign: "center",
  },
  lcd: {
    backgroundColor: LCD_GLASS,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 6,
    borderWidth: 2,
    borderColor: "#00000040",
    alignItems: "center",
    justifyContent: "center",
  },
  lcdBare: { paddingHorizontal: 4, paddingVertical: 6, alignItems: "center", justifyContent: "center" },
  lcdBig: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingVertical: 10 },
  lcdUnit: { color: LCD_INK, fontSize: 11, fontWeight: "800", marginBottom: 2 },
  tempoBubble: {
    position: "absolute",
    padding: 10,
    gap: 8,
    borderRadius: 14,
    backgroundColor: C.panel,
    borderWidth: 1,
    borderColor: C.line,
    shadowColor: "#000",
    shadowOpacity: 0.4,
    shadowRadius: 12,
    elevation: 12,
  },
  tempoRow: { flexDirection: "row", gap: 8 },
  tempoBtn: { flex: 1, height: 44, borderRadius: 10, backgroundColor: C.raised, alignItems: "center", justifyContent: "center" },
  tempoBtnOn: { backgroundColor: C.accent },
  tempoBtnText: { color: C.text, fontSize: 24, fontWeight: "700" },
  tempoBtnSmall: { color: C.text, fontSize: 13, fontWeight: "800", letterSpacing: 1 },
  metro: { height: 44, borderRadius: 10, backgroundColor: C.raised, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  metroOn: { backgroundColor: C.accent },
  metroText: { color: C.text, fontSize: 14, fontWeight: "700" },
  mode: {
    height: 36,
    borderRadius: 8,
    backgroundColor: C.raised,
    paddingHorizontal: 5,
    justifyContent: "center",
  },
  modeText: {
    color: C.dim,
    fontSize: 9,
    fontWeight: "800",
    textAlign: "center",
    lineHeight: 13,
  },
  modeOn: { color: C.accent },
}));
