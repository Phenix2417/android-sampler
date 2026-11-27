import { TrackIcon } from "./TrackIcon";
import { TYPE_ICON } from "./trackIcons";
import { A, playheadColor, themed } from '../theme';
import { BarErase, BarLength, BarPattern, BarSpacer, BottomBar } from "./BottomBar";
import { HelpPressable, useHelp } from "./help";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import React, { useMemo, useRef, useState } from "react";
import {
  LayoutChangeEvent,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import { Daw, MAX_TRACKS, PPQ } from "../../modules/daw-engine";
import { C, IconButton } from "../ui";
import { AudioPreview, MidiPreview } from "./ClipViews";
import {
  activePattern,
  hasPads,
  AudioClip,
  BAR,
  mapPattern,
  MidiClip,
  COLORS,
  newTrack,
  Pattern,
  Project,
  songLayout,
  Track,
  TrackType,
  trimPart,
  partLength,
  setPartLength,
  SYNTH_NOTE_COLOR,
  patternLoop,
} from "./model";
import { PatternRuler } from "./PatternRuler";
import { useStore, useTransportListener } from "./store";
import { SYNTH_DEFAULT } from "./synth";
import { useBottomInset, useZoomHandler } from "./zoom";

const HEADER_W = 96;
const LANE_H = 60;
const RULER_H = 28;

/**
 * Tracks: the current pattern laid out per track (the old Arrange look). Each instrument track
 * shows its part of the pattern as one clip; tap it to select, tap again to edit its notes.
 */
export function Tracks({
  onOpenPianoRoll,
  focus = false,
}: {
  onOpenPianoRoll: (trackId: string) => void;
  focus?: boolean;
}) {
  const {
    project,
    update,
    updateTrack,
    selectedTrackId,
    selectTrack,
    selectedClipId,
    selectClip,
  } = useStore();
  const pat = activePattern(project);
  const [w, setW] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [scrollX, setScrollX] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const addHelp = useHelp("Add track");
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  useZoomHandler(
    (f) => setZoom((z) => Math.max(0.4, Math.min(4, z * f))),
    () => ({ min: 0.4, max: 4, value: zoomNow.current, set: (v) => setZoom(Math.max(0.4, Math.min(4, v))) }),
  );
  if (!pat) return null;

  const bars = Math.max(1, Math.round(pat.length / BAR));
  // Fit the pattern plus one spare bar on screen, then apply zoom.
  const barW = Math.max(40, ((w || 316) / (bars + 1)) * zoom);
  const contentW = Math.max(w, (bars + 1) * barW);
  const ppt = barW / BAR;
  const sel = project.tracks.find((t) => t.id === selectedTrackId);
  const selAudio = Object.entries(pat.audio ?? {})
    .flatMap(([tid, cs]) => cs.map((c) => ({ tid, c })))
    .find((x) => x.c.id === selectedClipId);
  const deleteAudio = (tid: string, id: string) => {
    selectClip(null);
    update((p) =>
      mapPattern(p, pat.id, (x) =>
        trimPart(
          {
            ...x,
            audio: {
              ...(x.audio ?? {}),
              [tid]: (x.audio?.[tid] ?? []).filter((c) => c.id !== id),
            },
          },
          p.tracks.map((t) => t.id),
          tid,
        ),
      ),
    );
  };

  // The length buttons change only the selected track's part (no notes are deleted).
  const lenTrack = sel ?? project.tracks[0];
  const partBars = lenTrack ? Math.max(1, Math.round(partLength(pat, lenTrack.id) / BAR)) : bars;
  const setLength = (n: number) =>
    update((p) => {
      const cur = activePattern(p);
      if (!cur || !lenTrack) return p;
      const len = Math.max(1, Math.min(16, n)) * BAR;
      if (len === partLength(cur, lenTrack.id)) return p;
      return mapPattern(p, cur.id, (x) => setPartLength(x, p.tracks.map((t) => t.id), lenTrack.id, len));
    });

  const clearTrack = (id: string) =>
    update((p) => {
      const cur = activePattern(p);
      return cur
        ? {
            ...p,
            patterns: p.patterns.map((x) =>
              x.id === cur.id ? trimPart({ ...x, notes: { ...x.notes, [id]: [] }, audio: x.audio ? { ...x.audio, [id]: [] } : x.audio }, p.tracks.map((t) => t.id), id) : x,
            ),
          }
        : p;
    });

  // The track menu (the instrument icon in a track's header): replace the instrument, rename,
  // colour, duplicate, delete.
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const menuTrack = project.tracks.find((t) => t.id === menuFor) ?? null;
  const closeMenu = () => {
    setMenuFor(null);
    setRenaming(false);
    setConfirmDelete(false);
  };
  const replaceInstrument = async (t: Track, type: TrackType) => {
    if (t.type === type) return;
    Daw.allNotesOff();
    const names: Record<TrackType, string> = { drum: "Drums", sampler: "Sampler", synth: "Synth", audio: "Audio", midi: "MIDI", soundfont: "SoundFont" };
    // Same track (notes, mixer, colour); a fresh instrument of the new kind.
    const fresh = newTrack(project, type, SYNTH_DEFAULT);
    updateTrack(t.id, (x) => ({
      ...x,
      type,
      name: /^(Drums|Sampler|Synth|Audio|MIDI|SoundFont) \d+$/.test(x.name) ? `${names[type]} ${x.name.split(" ")[1]}` : x.name,
      synth: fresh ? [...fresh.synth] : x.synth,
      pads: fresh ? fresh.pads.map((p, i) => ({ ...p, version: (x.pads[i]?.version ?? 0) + 1 })) : x.pads,
      chop: undefined,
      chops: undefined,
    }));
    if (type === "drum") {
      // Drums start with the built-in kit, as a new drum track does.
      setTimeout(async () => {
        const kit = await Daw.loadDefaultKit(t.slot);
        updateTrack(t.id, (x) => ({ ...x, pads: x.pads.map((p, i) => (kit[i] ? { ...p, label: kit[i], start: 0, end: -1, chop: [0], version: p.version + 1 } : p)) }));
      }, 50);
    }
  };
  const duplicateTrack = (t: Track) =>
    update((p) => {
      const n = newTrack(p, t.type, SYNTH_DEFAULT);
      if (!n) return p;
      // Its notes in every pattern are copied; samples stay with the original (load them again).
      const copy: Track = { ...t, id: n.id, slot: n.slot, name: `${t.name} copy`, pads: t.type === "synth" ? t.pads : n.pads, clips: [], mute: false, solo: false, armed: false };
      const i = p.tracks.findIndex((x) => x.id === t.id);
      selectTrack(copy.id);
      return {
        ...p,
        tracks: [...p.tracks.slice(0, i + 1), copy, ...p.tracks.slice(i + 1)],
        patterns: p.patterns.map((pt) => ({ ...pt, notes: pt.notes[t.id] ? { ...pt.notes, [copy.id]: pt.notes[t.id].map((nn) => ({ ...nn })) } : pt.notes, parts: pt.parts?.[t.id] !== undefined ? { ...pt.parts, [copy.id]: pt.parts[t.id] } : pt.parts })),
      };
    });
  const deleteTrack = (t: Track) => {
    Daw.allNotesOff();
    Daw.setMidiOut?.(t.slot, null, 0, 0);
    update((p) => ({ ...p, tracks: p.tracks.filter((x) => x.id !== t.id) }));
    selectTrack(project.tracks.find((x) => x.id !== t.id)?.id ?? null);
  };

  const addTrack = (type: TrackType) =>
    update((p) => {
      const t = newTrack(p, type, SYNTH_DEFAULT);
      if (!t) return p;
      selectTrack(t.id);
      return { ...p, tracks: [...p.tracks, t] };
    });

  return (
    <View style={styles.root}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: 24 }}
      >
        <View style={{ flexDirection: "row" }}>
          {/* headers */}
          <View style={styles.headers}>
            <View style={styles.corner} />
            {project.tracks.map((t) => (
              <Header
                key={t.id}
                track={t}
                selected={t.id === selectedTrackId}
                onPress={() => selectTrack(t.id)}
                onToggle={(k) =>
                  updateTrack(t.id, (x) => ({ ...x, [k]: !x[k] }))
                }
                onMenu={() => {
                  selectTrack(t.id);
                  setMenuFor(t.id);
                }}
              />
            ))}
            {project.tracks.length < MAX_TRACKS ? (
              <Pressable
                ref={addHelp as never}
                onPress={() => setAddOpen(true)}
                style={({ pressed }) => [
                  styles.addRow,
                  pressed && { opacity: 0.6 },
                ]}
                accessibilityLabel="Add track"
              >
                <Text style={styles.addPlus}>+</Text>
                <Text style={styles.addLabel}>Track</Text>
              </Pressable>
            ) : null}
          </View>

          {/* timeline of the pattern */}
          <View
            style={{ flex: 1 }}
            onLayout={(e: LayoutChangeEvent) =>
              setW(e.nativeEvent.layout.width)
            }
          >
            <PatternRuler pattern={pat} ppt={ppt} scrollPx={scrollX} />
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              onScroll={(e) => setScrollX(e.nativeEvent.contentOffset.x)}
              scrollEventThrottle={16}
            >
              <View style={{ width: contentW }}>
                <View>
                  {project.tracks.map((t) => (
                    <View
                      key={t.id}
                      style={[
                        styles.lane,
                        t.id === selectedTrackId && styles.laneSel,
                      ]}
                    >
                      {Array.from({ length: bars + 2 }, (_, b) => (
                        <View
                          key={b}
                          style={[styles.gridLine, { left: b * barW }]}
                        />
                      ))}
                      {t.type === "audio" ? (
                        (pat.audio?.[t.id] ?? []).length ? (
                          (pat.audio?.[t.id] ?? []).map((c) => (
                            <AudioPart
                              key={c.id}
                              clip={c}
                              track={t}
                              pattern={pat}
                              ppt={ppt}
                              bpm={project.bpm}
                              selected={c.id === selectedClipId}
                              onSelect={() => {
                                selectTrack(t.id);
                                selectClip(c.id);
                              }}
                            />
                          ))
                        ) : (
                          <Text style={styles.audioNote}>
                            Arm R and press ● to record into this pattern
                          </Text>
                        )
                      ) : (
                        <PartClip
                          track={t}
                          pattern={pat}
                          ppt={ppt}
                          selected={t.id === selectedTrackId}
                          onPress={() =>
                            t.id === selectedTrackId
                              ? onOpenPianoRoll(t.id)
                              : selectTrack(t.id)
                          }
                        />
                      )}
                    </View>
                  ))}
                  <Playhead pattern={pat} project={project} ppt={ppt} />
                </View>
              </View>
            </ScrollView>
          </View>
        </View>
      </ScrollView>

      {/* The tool bar stays in full screen (its zoom panel turns full screen off). */}
      {
        <BottomBar>
          <BarPattern />
          <BarErase label="Clear this track's notes" what={sel ? `${sel.name}'s part in this pattern` : ''} disabled={!sel} onConfirm={() => sel && clearTrack(sel.id)} />
          {selAudio ? (
            <IconButton
              icon="trash-can-outline"
              label="Delete audio clip"
              color={A("#ff8a80")}
              onPress={() => deleteAudio(selAudio.tid, selAudio.c.id)}
            />
          ) : null}
          <BarSpacer />
          <BarLength bars={partBars} onChange={setLength} />
        </BottomBar>
      }

      <Modal
        visible={addOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAddOpen(false)}
      >
        <Pressable style={styles.scrim} onPress={() => setAddOpen(false)}>
          <View style={styles.menu}>
            <Text style={styles.menuTitle}>Add track</Text>
            {(
              [
                ["drum", "Drums", "grid"],
                ["sampler", "Sampler", "content-cut"],
                ["synth", "Synth", "sine-wave"],
                ["audio", "Audio", "microphone"],
                ["soundfont", "SoundFont", "piano"],
                ["midi", "MIDI out", "midi-port"],
              ] as const
            ).map(([type, name, icon]) => (
              <Pressable
                key={type}
                onPress={() => {
                  addTrack(type);
                  setAddOpen(false);
                }}
                style={({ pressed }) => [
                  styles.menuItem,
                  pressed && { backgroundColor: "#ffffff14" },
                ]}
              >
                <MaterialCommunityIcons
                  name={icon}
                  size={20}
                  color={C.accent}
                />
                <Text style={styles.menuName}>{name}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>

      {/* Track menu */}
      <Modal visible={!!menuTrack} transparent animationType="fade" onRequestClose={closeMenu}>
        <Pressable style={styles.scrim} onPress={closeMenu}>
          {menuTrack ? (
            <View style={styles.menu} onStartShouldSetResponder={() => true}>
              <View style={styles.menuHead}>
                <TrackIcon track={menuTrack} size={20} color={menuTrack.color} />
                {renaming ? (
                  <TextInput
                    autoFocus
                    value={menuTrack.name}
                    onChangeText={(name) => updateTrack(menuTrack.id, (x) => ({ ...x, name }), false)}
                    onEndEditing={() => {
                      updateTrack(menuTrack.id, (x) => x);
                      setRenaming(false);
                    }}
                    onSubmitEditing={() => setRenaming(false)}
                    maxLength={24}
                    style={styles.renameInput}
                  />
                ) : (
                  <Text style={styles.menuHeadName} numberOfLines={1}>
                    {menuTrack.name}
                  </Text>
                )}
              </View>
              <Text style={styles.menuTitle}>Replace instrument</Text>
              <View style={styles.menuRow}>
                {TYPES.map(([type, name]) => (
                  <Pressable
                    key={type}
                    accessibilityLabel={`Replace with ${name}`}
                    onPress={() => {
                      void replaceInstrument(menuTrack, type);
                      closeMenu();
                    }}
                    style={({ pressed }) => [styles.typeBtn, menuTrack.type === type && styles.typeBtnOn, pressed && { opacity: 0.6 }]}
                  >
                    <MaterialCommunityIcons name={TYPE_ICON[type]} size={20} color={menuTrack.type === type ? "#fff" : C.text} />
                    <Text style={[styles.typeName, menuTrack.type === type && { color: "#fff" }]}>{name}</Text>
                  </Pressable>
                ))}
              </View>
              <Text style={styles.menuTitle}>Colour</Text>
              <View style={styles.menuRow}>
                {COLORS.map((c) => (
                  <Pressable key={c} accessibilityLabel={`Colour ${c}`} onPress={() => updateTrack(menuTrack.id, (x) => ({ ...x, color: c }))} style={[styles.swatch, { backgroundColor: c }, menuTrack.color === c && styles.swatchOn]} />
                ))}
              </View>
              {(
                [
                  ["form-textbox", "Rename", () => setRenaming(true)],
                  ["content-duplicate", "Duplicate", () => (duplicateTrack(menuTrack), closeMenu())],
                  ["trash-can-outline", confirmDelete ? "Tap again to delete" : "Delete track", () => (confirmDelete ? (deleteTrack(menuTrack), closeMenu()) : setConfirmDelete(true))],
                ] as const
              ).map(([icon, label, act]) => (
                <Pressable key={icon} accessibilityLabel={label} onPress={act} style={({ pressed }) => [styles.menuItem, pressed && { backgroundColor: "#ffffff14" }]}>
                  <MaterialCommunityIcons name={icon} size={20} color={icon === "trash-can-outline" ? C.rec : C.accent} />
                  <Text style={[styles.menuName, icon === "trash-can-outline" && confirmDelete && { color: C.rec }]}>{label}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </Pressable>
      </Modal>
    </View>
  );
}

const TYPES: [TrackType, string][] = [
  ["drum", "Drums"],
  ["sampler", "Sampler"],
  ["synth", "Synth"],
  ["audio", "Audio"],
  ["soundfont", "SoundFont"],
  ["midi", "MIDI out"],
];

function Header({
  track,
  selected,
  onPress,
  onToggle,
  onMenu,
}: {
  track: Track;
  selected: boolean;
  onPress: () => void;
  onToggle: (k: "mute" | "solo" | "armed") => void;
  onMenu: () => void;
}) {
  const helpRef = useHelp("Track header");
  return (
    <Pressable
      ref={helpRef as never}
      onPress={onPress}
      style={[styles.header, selected && styles.headerSel]}
    >
      <View style={[styles.colorBar, { backgroundColor: track.color }]} />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={styles.nameRow}>
          <Text style={[styles.trackName, { flex: 1 }]} numberOfLines={1}>
            {track.name}
          </Text>
          {/* The instrument, top right: tap for the track menu (replace, rename, colour, duplicate, delete). */}
          <HelpPressable help="Track menu" onPress={onMenu} accessibilityLabel={`${track.name} menu`} style={[styles.hb, styles.hbInst]}>
            <TrackIcon track={track} size={16} color={track.color} />
          </HelpPressable>
        </View>
        <View style={styles.btns}>
          <HelpPressable
            help="Mute"
            onPress={() => onToggle("mute")}
            style={[styles.hb, track.mute && { backgroundColor: "#3a6dff" }]}
          >
            <Text style={styles.hbText}>M</Text>
          </HelpPressable>
          <HelpPressable
            help="Solo"
            onPress={() => onToggle("solo")}
            style={[styles.hb, track.solo && { backgroundColor: "#e0b300" }]}
          >
            <Text style={styles.hbText}>S</Text>
          </HelpPressable>
          {track.type === "audio" ? (
            <HelpPressable
              help="Arm"
              onPress={() => onToggle("armed")}
              style={[styles.hb, track.armed && { backgroundColor: C.rec }]}
            >
              <Text style={styles.hbText}>R</Text>
            </HelpPressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function PartClip({
  track,
  pattern,
  ppt,
  selected,
  onPress,
}: {
  track: Track;
  pattern: Pattern;
  ppt: number;
  selected: boolean;
  onPress: () => void;
}) {
  const len = partLength(pattern, track.id);
  const width = len * ppt;
  const clip: MidiClip = {
    id: pattern.id,
    kind: "midi",
    start: 0,
    length: len,
    notes: (pattern.notes[track.id] ?? []).filter((n) => n.tick < len),
  };
  const preview = (w: number) => (
    <MidiPreview
      clip={clip}
      width={w}
      color={SYNTH_NOTE_COLOR}
      padColors={track.pads.map((p) => p.color)}
      drum={hasPads(track)}
    />
  );
  return (
    <>
      <HelpPressable
        help="Part"
        onPress={onPress}
        accessibilityLabel={`${track.name} part`}
        style={[
          styles.clipBox,
          {
            width,
            borderColor: selected ? "#fff" : track.color,
            backgroundColor: track.color + "33",
            opacity: track.mute ? 0.45 : 1,
          },
        ]}
      >
        <View style={[styles.clipTop, { backgroundColor: track.color }]} />
        {preview(width)}
      </HelpPressable>
    </>
  );
}


/** An audio clip inside the pattern: tap to select, drag to move (snaps to beats). */
function AudioPart({
  clip,
  track,
  pattern,
  ppt,
  bpm,
  selected,
  onSelect,
}: {
  clip: AudioClip;
  track: Track;
  pattern: Pattern;
  ppt: number;
  bpm: number;
  selected: boolean;
  onSelect: () => void;
}) {
  const { update, beginGesture, endGesture } = useStore();
  const live = useRef({ clip, ppt, pattern, onSelect });
  live.current = { clip, ppt, pattern, onSelect };
  const g = useRef({ start: 0, moved: false });
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          g.current = { start: live.current.clip.start, moved: false };
          beginGesture();
        },
        onPanResponderMove: (_e, s) => {
          if (Math.abs(s.dx) > 4) g.current.moved = true;
          if (!g.current.moved) return;
          const v = live.current;
          const start = Math.max(
            0,
            Math.round((g.current.start + s.dx / v.ppt) / PPQ) * PPQ,
          );
          update(
            (p) =>
              mapPattern(p, v.pattern.id, (x) => ({
                ...x,
                audio: {
                  ...(x.audio ?? {}),
                  [track.id]: (x.audio?.[track.id] ?? []).map((c) =>
                    c.id === v.clip.id
                      ? { ...c, start: Math.min(start, x.length - PPQ) }
                      : c,
                  ),
                },
              })),
            false,
          );
        },
        onPanResponderRelease: () => {
          endGesture();
          if (!g.current.moved) live.current.onSelect();
        },
        onPanResponderTerminate: () => endGesture(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const width = Math.min(clip.length, pattern.length - clip.start) * ppt;
  return (
    <View
      {...responder.panHandlers}
      style={[
        styles.clipBox,
        {
          left: clip.start * ppt,
          width: Math.max(6, width),
          borderColor: selected ? "#fff" : track.color,
          backgroundColor: track.color + "33",
          opacity: track.mute ? 0.45 : 1,
        },
      ]}
    >
      <View style={[styles.clipTop, { backgroundColor: track.color }]} />
      <AudioPreview
        clip={{ ...clip, length: width / ppt }}
        width={width}
        bpm={bpm}
        color={track.color}
      />
    </View>
  );
}

/** Where the current pattern is playing (pattern mode, or a block of it in song mode). */
function Playhead({
  pattern,
  project,
  ppt,
}: {
  pattern: Pattern;
  project: Project;
  ppt: number;
}) {
  const [x, setX] = useState(0);
  const layout = useMemo(() => songLayout(project), [project]);
  useTransportListener((t) => {
    let rel = 0;
    if (!project.songMode) rel = t.tick % pattern.length;
    else {
      const c = layout.find(
        (b) =>
          b.pattern.id === pattern.id &&
          t.tick >= b.start &&
          t.tick < b.start + b.length,
      );
      rel = c ? t.tick - c.start : 0;
    }
    const px = rel * ppt;
    setX((p) => (Math.abs(p - px) < 0.5 ? p : px));
  });
  return <View pointerEvents="none" style={[styles.playhead, { left: x }]} />;
}

const styles = themed(() => StyleSheet.create({
  root: { flex: 1 },
  headers: { width: HEADER_W, borderRightWidth: 1, borderRightColor: C.line },
  corner: {
    height: RULER_H,
    backgroundColor: C.raised,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },
  header: {
    height: LANE_H,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingRight: 6,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },
  headerSel: { backgroundColor: "#ffffff10" },
  colorBar: { width: 4, alignSelf: "stretch" },
  trackName: { color: C.text, fontSize: 12, fontWeight: "700" },
  btns: { flexDirection: "row", gap: 4 },
  hb: {
    width: 22,
    height: 20,
    borderRadius: 4,
    backgroundColor: C.raised,
    alignItems: "center",
    justifyContent: "center",
  },
  hbText: { color: C.text, fontSize: 10, fontWeight: "800" },
  addRow: {
    marginHorizontal: 8,
    marginTop: 8,
    height: LANE_H - 16,
    borderRadius: 10,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: "#ffffff33",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
  },
  addPlus: { color: C.text, fontSize: 24, fontWeight: "300", lineHeight: 26 },
  addLabel: { color: C.dim, fontSize: 12, fontWeight: "600" },
  ruler: {
    height: RULER_H,
    backgroundColor: C.panel,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
  },
  // Dimmed yellow, the usual DAW selection / loop color.
  loop: {
    position: "absolute",
    top: RULER_H / 2,
    height: RULER_H / 2 - 2,
    borderLeftWidth: 3,
    borderRightWidth: 3,
    backgroundColor: "#ffcc0040",
    borderColor: "#d9ad00",
  },
  barNum: { position: "absolute", top: 3, color: C.dim, fontSize: 11 },
  lane: {
    height: LANE_H,
    borderBottomWidth: 1,
    borderBottomColor: C.line,
    justifyContent: "center",
  },
  laneSel: { backgroundColor: "#ffffff08" },
  gridLine: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 1,
    backgroundColor: "#ffffff12",
  },
  clipBox: {
    position: "absolute",
    left: 0,
    top: 3,
    height: LANE_H - 6,
    borderRadius: 6,
    borderWidth: 1.5,
    overflow: "hidden",
  },
  clipTop: { height: 4, opacity: 0.9 },
  audioNote: { color: C.dim, fontSize: 11, paddingLeft: 10 },
  playhead: {
    position: "absolute",
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: playheadColor(),
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    padding: 6,
    backgroundColor: C.panel,
    borderTopWidth: 1,
    borderTopColor: C.line,
    minHeight: 52,
  },
  len: {
    color: C.text,
    fontSize: 12,
    fontWeight: "700",
    minWidth: 42,
    textAlign: "center",
  },
  scrim: {
    flex: 1,
    backgroundColor: "#000a",
    justifyContent: "center",
    padding: 24,
  },
  menu: {
    backgroundColor: C.panel,
    borderRadius: 14,
    padding: 8,
    borderWidth: 1,
    borderColor: C.line,
  },
  menuTitle: { color: C.dim, fontSize: 12, fontWeight: "700", padding: 10 },
  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderRadius: 10,
  },
  menuName: { color: C.text, fontSize: 15, fontWeight: "700" },
  hbInst: { minWidth: 22, width: 22 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 2 },
  menuHead: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10 },
  menuHeadName: { flex: 1, color: C.text, fontSize: 17, fontWeight: "800" },
  renameInput: { flex: 1, color: C.text, fontSize: 16, fontWeight: "700", backgroundColor: C.raised, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  menuRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, paddingHorizontal: 8, paddingBottom: 6 },
  typeBtn: { flex: 1, minWidth: 64, alignItems: "center", gap: 4, paddingVertical: 10, borderRadius: 10, backgroundColor: C.raised },
  typeBtnOn: { backgroundColor: C.accent },
  typeName: { color: C.text, fontSize: 12, fontWeight: "700" },
  swatch: { width: 30, height: 30, borderRadius: 15 },
  swatchOn: { borderWidth: 3, borderColor: C.text },
}));
