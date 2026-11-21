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
  View,
} from "react-native";

import { Daw, MAX_TRACKS, PPQ } from "../../modules/daw-engine";
import { C, IconButton } from "../ui";
import { AudioPreview, MidiPreview } from "./ClipViews";
import {
  activePattern,
  AudioClip,
  BAR,
  mapPattern,
  MidiClip,
  newTrack,
  Pattern,
  Project,
  songLayout,
  Track,
  TrackType,
  trimPattern,
  SYNTH_NOTE_COLOR,
  patternLoop,
} from "./model";
import { PatternPicker } from "./Patterns";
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
  useZoomHandler((f) => setZoom((z) => Math.max(0.4, Math.min(4, z * f))));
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
        trimPattern({
          ...x,
          audio: {
            ...(x.audio ?? {}),
            [tid]: (x.audio?.[tid] ?? []).filter((c) => c.id !== id),
          },
        }),
      ),
    );
  };

  const setLength = (n: number) =>
    update((p) => {
      const cur = activePattern(p);
      if (!cur) return p;
      const length = Math.max(1, Math.min(16, n)) * BAR;
      if (length === cur.length) return p;
      const notes = Object.fromEntries(
        Object.entries(cur.notes).map(([k, v]) => [
          k,
          v.filter((x) => x.tick < length),
        ]),
      );
      return {
        ...p,
        patterns: p.patterns.map((x) =>
          x.id === cur.id ? { ...x, length, notes } : x,
        ),
      };
    });

  const clearTrack = (id: string) =>
    update((p) => {
      const cur = activePattern(p);
      return cur
        ? {
            ...p,
            patterns: p.patterns.map((x) =>
              x.id === cur.id ? trimPattern({ ...x, notes: { ...x.notes, [id]: [] } }) : x,
            ),
          }
        : p;
    });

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
            <View style={styles.corner}>
              <PatternPicker small />
            </View>
            {project.tracks.map((t) => (
              <Header
                key={t.id}
                track={t}
                selected={t.id === selectedTrackId}
                onPress={() => selectTrack(t.id)}
                onToggle={(k) =>
                  updateTrack(t.id, (x) => ({ ...x, [k]: !x[k] }))
                }
              />
            ))}
            {project.tracks.length < MAX_TRACKS ? (
              <Pressable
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
            <Ruler pattern={pat} ppt={ppt} barW={barW} bars={bars} contentW={contentW} scrollX={scrollX} />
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
                          width={pat.length * ppt}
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

      {focus ? null : (
        <Toolbar>
          {selAudio ? (
            <IconButton
              icon="trash-can-outline"
              label="Delete audio clip"
              color="#ff8a80"
              onPress={() => deleteAudio(selAudio.tid, selAudio.c.id)}
            />
          ) : sel && sel.type !== "audio" ? (
            <>
              <IconButton
                icon="pencil-outline"
                label="Edit notes"
                onPress={() => onOpenPianoRoll(sel.id)}
                active
              />
              <IconButton
                icon="eraser"
                label="Clear this track's notes"
                color="#ff8a80"
                onPress={() => clearTrack(sel.id)}
              />
            </>
          ) : null}
          <View style={{ flex: 1 }} />
          <IconButton
            icon="minus"
            label="Shorter pattern"
            onPress={() => setLength(bars - 1)}
            disabled={bars <= 1}
          />
          <Text style={styles.len}>
            {bars} bar{bars === 1 ? "" : "s"}
          </Text>
          <IconButton
            icon="plus"
            label="Longer pattern"
            onPress={() => setLength(bars + 1)}
            disabled={bars >= 16}
          />
        </Toolbar>
      )}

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
                ["sampler", "Drums · Sampler", "grid"],
                ["synth", "Synth", "sine-wave"],
                ["audio", "Audio", "microphone"],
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
    </View>
  );
}

function Header({
  track,
  selected,
  onPress,
  onToggle,
}: {
  track: Track;
  selected: boolean;
  onPress: () => void;
  onToggle: (k: "mute" | "solo" | "armed") => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[styles.header, selected && styles.headerSel]}
    >
      <View style={[styles.colorBar, { backgroundColor: track.color }]} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={styles.trackName} numberOfLines={1}>
          {track.name}
        </Text>
        <View style={styles.btns}>
          <Pressable
            onPress={() => onToggle("mute")}
            style={[styles.hb, track.mute && { backgroundColor: "#3a6dff" }]}
          >
            <Text style={styles.hbText}>M</Text>
          </Pressable>
          <Pressable
            onPress={() => onToggle("solo")}
            style={[styles.hb, track.solo && { backgroundColor: "#e0b300" }]}
          >
            <Text style={styles.hbText}>S</Text>
          </Pressable>
          {track.type === "audio" ? (
            <Pressable
              onPress={() => onToggle("armed")}
              style={[styles.hb, track.armed && { backgroundColor: C.rec }]}
            >
              <Text style={styles.hbText}>R</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function PartClip({
  track,
  pattern,
  width,
  selected,
  onPress,
}: {
  track: Track;
  pattern: Pattern;
  width: number;
  selected: boolean;
  onPress: () => void;
}) {
  const clip: MidiClip = {
    id: pattern.id,
    kind: "midi",
    start: 0,
    length: pattern.length,
    notes: pattern.notes[track.id] ?? [],
  };
  return (
    <Pressable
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
      <MidiPreview
        clip={clip}
        width={width}
        color={SYNTH_NOTE_COLOR}
        padColors={track.pads.map((p) => p.color)}
        drum={track.type === "sampler"}
      />
    </Pressable>
  );
}

function Toolbar({ children }: { children: React.ReactNode }) {
  const onLayout = useBottomInset();
  return (
    <View style={styles.toolbar} onLayout={onLayout}>
      {children}
    </View>
  );
}

/**
 * Ruler with the pattern's selection (dimmed yellow). Drag its ends to resize it, drag its
 * middle to move it, tap elsewhere to move the playhead. In PAT mode the selection loops.
 * It sits outside the horizontal scroll view so dragging it never scrolls the lanes.
 */
function Ruler({ pattern, ppt, barW, bars, contentW, scrollX }: { pattern: Pattern; ppt: number; barW: number; bars: number; contentW: number; scrollX: number }) {
  const { update, beginGesture, endGesture } = useStore();
  const live = useRef({ pattern, ppt, barW, scrollX });
  live.current = { pattern, ppt, barW, scrollX };
  const rg = useRef<{ mode: "pos" | "start" | "end" | "move"; x: number; s: number; e: number }>({ mode: "pos", x: 0, s: 0, e: 0 });
  const unit = () => (live.current.barW / 4 >= 22 ? PPQ : BAR);
  const snap = (t: number) => Math.round(t / unit()) * unit();
  const setLoop = (s: number, e: number) =>
    // A selection reaching an edge follows the pattern when its length changes.
    update((p) => mapPattern(p, live.current.pattern.id, (x) => ({ ...x, loopStart: s > 0 ? s : undefined, loopEnd: e < x.length ? e : undefined })), false);
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const v = live.current;
          const x = e.nativeEvent.locationX + v.scrollX;
          const { start, end } = patternLoop(v.pattern);
          const xs = start * v.ppt;
          const xe = end * v.ppt;
          let mode: "pos" | "start" | "end" | "move" = "pos";
          if (Math.abs(x - xe) < 20) mode = "end";
          else if (Math.abs(x - xs) < 20) mode = "start";
          else if (x > xs && x < xe) mode = "move";
          rg.current = { mode, x, s: start, e: end };
          if (mode === "pos") Daw.setPosition(Math.max(0, Math.min(v.pattern.length, snap(x / v.ppt))));
          else beginGesture();
        },
        onPanResponderMove: (_e, g) => {
          const v = live.current;
          const r = rg.current;
          const len = v.pattern.length;
          if (r.mode === "pos") {
            Daw.setPosition(Math.max(0, Math.min(len, snap((r.x + g.dx) / v.ppt))));
            return;
          }
          const d = snap(g.dx / v.ppt);
          const u = unit();
          if (r.mode === "start") setLoop(Math.max(0, Math.min(r.e - u, r.s + d)), r.e);
          else if (r.mode === "end") setLoop(r.s, Math.min(len, Math.max(r.s + u, r.e + d)));
          else {
            const shift = Math.max(-r.s, Math.min(len - r.e, d));
            setLoop(r.s + shift, r.e + shift);
          }
        },
        onPanResponderRelease: () => {
          if (rg.current.mode !== "pos") endGesture();
        },
        onPanResponderTerminate: () => {
          if (rg.current.mode !== "pos") endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const { start, end } = patternLoop(pattern);
  return (
    <View style={[styles.ruler, { overflow: "hidden" }]} {...responder.panHandlers}>
      <View pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: -scrollX, width: contentW }}>
        <View style={[styles.loop, { left: start * ppt, width: (end - start) * ppt }]} />
        {Array.from({ length: bars + 1 }, (_, b) => (
          <Text key={b} selectable={false} style={[styles.barNum, { left: b * barW + 4 }]}>
            {b + 1}
          </Text>
        ))}
      </View>
    </View>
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

const styles = StyleSheet.create({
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
    backgroundColor: "#fff",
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
});
