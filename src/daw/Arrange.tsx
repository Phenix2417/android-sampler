import React, { memo, useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { Daw, MAX_TRACKS, PPQ, useEngineCacheVersion } from '../../modules/daw-engine';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { C, IconButton } from '../ui';
import { AudioClip, BAR, Clip, MidiClip, newTrack, nextPatternName, Project, ticksToFrames, Track, TrackType, uid } from './model';
import { useStore, useTransportListener } from './store';
import { SYNTH_DEFAULT } from './synth';

const HEADER_W = 96;
const LANE_H = 60;
const RULER_H = 28;

const compatible = (clip: Clip, t: Track) => (clip.kind === 'audio' ? t.type === 'audio' : t.type !== 'audio');

export function Arrange({ onOpenClip, focus = false }: { onOpenClip: (clipId: string) => void; focus?: boolean }) {
  const store = useStore();
  const { project, update, updateTrack, selectedTrackId, selectTrack, selectedClipId, selectClip, beginGesture, endGesture } = store;
  const [ppt, setPpt] = useState(110 / BAR); // pixels per tick
  const [scrollTick, setScrollTick] = useState(0);
  const [scrollY, setScrollY] = useState(0);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [addOpen, setAddOpen] = useState(false);
  const [patOpen, setPatOpen] = useState(false);
  /** Per track: the pattern a double-tap on an empty spot places. */
  const [brush, setBrush] = useState<Record<string, string>>({});

  const view = useRef({ ppt, scrollTick, scrollY, size, project, selectedClipId, brush });
  view.current = { ppt, scrollTick, scrollY, size, project, selectedClipId, brush };

  const snapUnit = () => (view.current.ppt * PPQ >= 22 ? PPQ : BAR);
  const snap = (t: number) => Math.round(t / snapUnit()) * snapUnit();
  const lastTap = useRef({ time: 0, lane: -1, bar: -1 });

  // ---------------- lane gestures ----------------
  type G = {
    mode: 'none' | 'move' | 'resize' | 'scroll';
    x: number; y: number; moved: boolean;
    clipId?: string; trackId?: string; origStart: number; origLen: number;
    origScroll: number; origY: number; lane: number; tick: number;
  };
  const g = useRef<G>({ mode: 'none', x: 0, y: 0, moved: false, origStart: 0, origLen: 0, origScroll: 0, origY: 0, lane: -1, tick: 0 });

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const v = view.current;
          const x = e.nativeEvent.locationX;
          const y = e.nativeEvent.locationY;
          const tick = v.scrollTick + x / v.ppt;
          const lane = Math.floor((y + v.scrollY) / LANE_H);
          const track = v.project.tracks[lane];
          const clip = track?.clips.find((c) => tick >= c.start && tick <= c.start + c.length);
          g.current = { mode: 'scroll', x, y, moved: false, origStart: 0, origLen: 0, origScroll: v.scrollTick, origY: v.scrollY, lane, tick };
          if (clip && track) {
            const edge = (clip.start + clip.length - tick) * v.ppt < 16;
            g.current = { ...g.current, mode: edge ? 'resize' : 'move', clipId: clip.id, trackId: track.id, origStart: clip.start, origLen: clip.length };
            beginGesture();
          }
        },
        onPanResponderMove: (_e, s) => {
          const v = view.current;
          const st = g.current;
          if (Math.abs(s.dx) > 4 || Math.abs(s.dy) > 4) st.moved = true;
          if (!st.moved) return;
          if (st.mode === 'scroll') {
            setScrollTick(Math.max(0, st.origScroll - s.dx / v.ppt));
            const maxY = Math.max(0, (v.project.tracks.length + 1) * LANE_H - v.size.h + 40);
            setScrollY(Math.max(0, Math.min(maxY, st.origY - s.dy)));
            return;
          }
          if (st.mode === 'resize') {
            const len = Math.max(snapUnit(), snap(st.origLen + s.dx / v.ppt));
            update((p) => mapClip(p, st.clipId!, (c) => (c.kind === 'audio' ? { ...c, length: Math.min(len, maxAudioLen(c, p.bpm)) } : { ...c, length: len })), false);
            return;
          }
          // move (possibly to another lane)
          const start = Math.max(0, snap(st.origStart + s.dx / v.ppt));
          const lane = Math.max(0, Math.min(v.project.tracks.length - 1, Math.floor((st.y + s.dy + v.scrollY) / LANE_H)));
          update((p) => {
            const from = p.tracks.find((t) => t.clips.some((c) => c.id === st.clipId));
            const clip = from?.clips.find((c) => c.id === st.clipId);
            if (!from || !clip) return p;
            const to = p.tracks[lane] && compatible(clip, p.tracks[lane]) ? p.tracks[lane] : from;
            const moved = { ...clip, start };
            return {
              ...p,
              tracks: p.tracks.map((t) => {
                if (t.id === from.id && t.id === to.id) return { ...t, clips: t.clips.map((c) => (c.id === clip.id ? moved : c)) };
                if (t.id === from.id) return { ...t, clips: t.clips.filter((c) => c.id !== clip.id) };
                if (t.id === to.id) return { ...t, clips: [...t.clips, moved] };
                return t;
              }),
            };
          }, false);
        },
        onPanResponderRelease: () => {
          const v = view.current;
          const st = g.current;
          if (st.mode !== 'scroll') endGesture();
          if (st.moved) return;
          const track = v.project.tracks[st.lane];
          if (!track) {
            selectClip(null);
            return;
          }
          selectTrack(track.id);
          if (st.clipId) {
            if (v.selectedClipId === st.clipId) onOpenClip(st.clipId);
            else selectClip(st.clipId);
            return;
          }
          selectClip(null);
          // Double-tap an empty spot on an instrument lane to add a one-bar clip there.
          const bar = Math.floor(st.tick / BAR);
          const now = Date.now();
          const dbl = now - lastTap.current.time < 400 && lastTap.current.lane === st.lane && lastTap.current.bar === bar;
          lastTap.current = { time: now, lane: st.lane, bar };
          if (dbl && track.type !== 'audio') {
            const patternId = currentPattern(track, v.brush[track.id]);
            const same = track.clips.find((c): c is MidiClip => c.kind === 'midi' && !!patternId && c.patternId === patternId);
            const clip: MidiClip = { id: uid('c'), kind: 'midi', start: bar * BAR, length: same?.length ?? BAR, notes: same?.notes ?? [], patternId };
            updateTrack(track.id, (t) => ({ ...t, clips: [...t.clips, clip] }));
            selectClip(clip.id);
          }
        },
        onPanResponderTerminate: () => {
          if (g.current.mode !== 'scroll') endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // ---------------- ruler gestures (set position, drag loop) ----------------
  const rg = useRef<{ mode: 'pos' | 'loopStart' | 'loopEnd' | 'loopMove'; x: number; s: number; e: number }>({ mode: 'pos', x: 0, s: 0, e: 0 });
  const rulerResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const v = view.current;
          const x = e.nativeEvent.locationX;
          const p = v.project;
          const xs = (p.loopStart - v.scrollTick) * v.ppt;
          const xe = (p.loopEnd - v.scrollTick) * v.ppt;
          let mode: typeof rg.current.mode = 'pos';
          if (Math.abs(x - xs) < 18) mode = 'loopStart';
          else if (Math.abs(x - xe) < 18) mode = 'loopEnd';
          else if (p.loopOn && x > xs && x < xe && e.nativeEvent.locationY > RULER_H / 2) mode = 'loopMove';
          rg.current = { mode, x, s: p.loopStart, e: p.loopEnd };
          if (mode === 'pos') Daw.setPosition(Math.max(0, snap(v.scrollTick + x / v.ppt)));
          else beginGesture();
        },
        onPanResponderMove: (_e, s) => {
          const v = view.current;
          const r = rg.current;
          if (r.mode === 'pos') {
            Daw.setPosition(Math.max(0, snap(v.scrollTick + (r.x + s.dx) / v.ppt)));
            return;
          }
          const d = snap(s.dx / v.ppt);
          update((p) => {
            if (r.mode === 'loopStart') return { ...p, loopOn: true, loopStart: Math.max(0, Math.min(r.e - snapUnit(), r.s + d)) };
            if (r.mode === 'loopEnd') return { ...p, loopOn: true, loopEnd: Math.max(r.s + snapUnit(), r.e + d) };
            const shift = Math.max(-r.s, d);
            return { ...p, loopStart: r.s + shift, loopEnd: r.e + shift };
          }, false);
        },
        onPanResponderRelease: () => {
          if (rg.current.mode !== 'pos') endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Both zoom directions are anchored on the playhead: it keeps its place on screen (or is
  // brought to the middle if it was off-screen).
  const zoom = (f: number) => {
    const next = Math.max(14 / BAR, Math.min(1600 / BAR, ppt * f));
    const head = getTick();
    const x = (head - scrollTick) * ppt;
    const anchorX = x >= 0 && x <= size.w ? x : size.w / 2;
    setPpt(next);
    setScrollTick(Math.max(0, head - anchorX / next));
  };

  const addTrack = (type: TrackType) => {
    update((p) => {
      const t = newTrack(p, type, SYNTH_DEFAULT);
      if (!t) return p;
      selectTrack(t.id);
      return { ...p, tracks: [...p.tracks, t] };
    });
  };

  const selected = project.tracks.flatMap((t) => t.clips.map((c) => ({ t, c }))).find((x) => x.c.id === selectedClipId);

  // ---------------- patterns ----------------
  // The drop-down works on the selected clip's track (or the selected track): with a MIDI clip
  // selected it switches that clip's pattern; otherwise it picks what a double-tap places.
  const patTrack = selected?.t ?? project.tracks.find((t) => t.id === selectedTrackId);
  const selMidi = selected?.c.kind === 'midi' ? selected.c : null;
  const curPat = patTrack ? (selMidi?.patternId ?? currentPattern(patTrack, brush[patTrack.id])) : undefined;
  const patName = patTrack?.patterns?.find((x) => x.id === curPat)?.name ?? 'Pattern';

  const usePattern = (patternId: string, notesFrom?: MidiClip) => {
    if (!patTrack) return;
    setBrush((b) => ({ ...b, [patTrack.id]: patternId }));
    if (!selMidi) return;
    update((p) =>
      mapTracks(p, (t) => {
        if (t.id !== patTrack.id) return t;
        const src = notesFrom ?? t.clips.find((c): c is MidiClip => c.kind === 'midi' && c.patternId === patternId && c.id !== selMidi.id);
        return { ...t, clips: t.clips.map((c) => (c.id === selMidi.id && c.kind === 'midi' ? { ...c, patternId, notes: src ? src.notes.map((n) => ({ ...n })) : [] } : c)) };
      }),
    );
  };
  const newPattern = (clone: boolean) => {
    if (!patTrack) return;
    const pat = { id: uid('p'), name: nextPatternName(patTrack) };
    update((p) => mapTracks(p, (t) => (t.id === patTrack.id ? { ...t, patterns: [...(t.patterns ?? []), pat] } : t)));
    usePattern(pat.id, clone && selMidi ? selMidi : undefined);
  };

  const visibleBars = size.w > 0 ? Math.ceil(size.w / (ppt * BAR)) + 1 : 0;
  const firstBar = Math.floor(scrollTick / BAR);
  const barStep = ppt * BAR < 40 ? 4 : ppt * BAR < 70 ? 2 : 1;

  return (
    <View style={styles.root}>
      <View style={styles.main}>
        {/* track headers */}
        <View style={styles.headers}>
          <View style={{ height: RULER_H }} />
          <View style={styles.clip}>
            {project.tracks.map((t, i) => (
              <TrackHeader key={t.id} track={t} top={i * LANE_H - scrollY} selected={t.id === selectedTrackId} />
            ))}
            {project.tracks.length < MAX_TRACKS ? (
              <Pressable
                onPress={() => setAddOpen(true)}
                style={({ pressed }) => [styles.addRow, { top: project.tracks.length * LANE_H - scrollY }, pressed && { opacity: 0.6 }]}
                accessibilityLabel="Add track"
              >
                <Text style={styles.addPlus}>+</Text>
                <Text style={styles.addLabel}>Track</Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* timeline */}
        <View style={styles.timeline} onLayout={(e: LayoutChangeEvent) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height - RULER_H })}>
          <View style={styles.ruler} {...rulerResponder.panHandlers}>
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              <View
                style={[
                  styles.loop,
                  { left: (project.loopStart - scrollTick) * ppt, width: (project.loopEnd - project.loopStart) * ppt, opacity: project.loopOn ? 1 : 0.35 },
                ]}
              />
              {Array.from({ length: visibleBars }, (_, k) => {
                const bar = firstBar + k;
                if (bar % barStep !== 0) return null;
                return (
                  <Text key={bar} style={[styles.barNum, { left: (bar * BAR - scrollTick) * ppt + 4 }]}>
                    {bar + 1}
                  </Text>
                );
              })}
            </View>
          </View>
          <View style={styles.lanes} {...responder.panHandlers}>
            <View pointerEvents="none" style={StyleSheet.absoluteFill}>
              {project.tracks.map((t, i) => (
                <View key={t.id} style={[styles.lane, { top: i * LANE_H - scrollY }, t.id === selectedTrackId && styles.laneSel]} />
              ))}
              {Array.from({ length: visibleBars }, (_, k) => {
                const bar = firstBar + k;
                return <View key={bar} style={[styles.gridLine, { left: (bar * BAR - scrollTick) * ppt }, bar % 4 === 0 && styles.gridStrong]} />;
              })}
              {project.tracks.map((t, i) =>
                t.clips.map((c) => {
                  const left = (c.start - scrollTick) * ppt;
                  const width = c.length * ppt;
                  if (left > size.w || left + width < 0) return null;
                  return (
                    <ClipView
                      key={c.id}
                      clip={c}
                      color={t.color}
                      left={left}
                      top={i * LANE_H - scrollY + 3}
                      width={width}
                      selected={c.id === selectedClipId}
                      bpm={project.bpm}
                      drum={t.type === 'sampler'}
                    />
                  );
                }),
              )}
              <Playhead ppt={ppt} scrollTick={scrollTick} width={size.w} onFollow={setScrollTick} />
            </View>
          </View>
        </View>
      </View>

      {focus ? null : (
      <View style={styles.toolbar}>
        {patTrack && patTrack.type !== 'audio' ? (
          <Pressable
            onPress={() => setPatOpen(true)}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel="Patterns"
            style={({ pressed }) => [styles.patBtn, selected && styles.patBtnCompact, pressed && { opacity: 0.6 }]}
          >
            {selected ? null : <View style={[styles.patDot, { backgroundColor: patTrack.color }]} />}
            <Text style={styles.patText} numberOfLines={1}>
              {selected ? shortName(patName) : patName}
            </Text>
            <MaterialCommunityIcons name="menu-down" size={18} color={selected ? patTrack.color : C.dim} />
          </Pressable>
        ) : null}
        {selected ? (
          <>
            {selected.c.kind === 'midi' ? <IconButton icon="pencil-outline" label="Edit notes" onPress={() => onOpenClip(selected.c.id)} active /> : null}
            <IconButton icon="content-copy" label="Duplicate clip" onPress={() => update((p) => duplicateClip(p, selected.c.id))} />
            <IconButton icon="content-cut" label="Split clip at playhead" onPress={() => update((p) => splitClip(p, selected.c.id, snap(getTick())))} />
            <IconButton icon="repeat" label="Loop this clip" onPress={() => update((p) => ({ ...p, loopOn: true, loopStart: selected.c.start, loopEnd: selected.c.start + selected.c.length }))} />
            <IconButton
              icon="trash-can-outline"
              label="Delete clip"
              color="#ff8a80"
              onPress={() => {
                update((p) => mapTracks(p, (t) => ({ ...t, clips: t.clips.filter((c) => c.id !== selected.c.id) })));
                selectClip(null);
              }}
            />
          </>
        ) : (
          <>
          </>
        )}
        <View style={{ flex: 1 }} />
        <View style={styles.zoom}>
          <IconButton icon="magnify-minus-outline" label="Zoom out" onPress={() => zoom(0.6)} />
          <IconButton icon="magnify-plus-outline" label="Zoom in" onPress={() => zoom(1 / 0.6)} />
        </View>
      </View>
      )}

      {patOpen && patTrack ? (
        <Pressable style={styles.menuScrim} onPress={() => setPatOpen(false)}>
          <View style={styles.menu}>
            <Text style={styles.menuTitle}>
              Patterns · {patTrack.name}
              {selMidi ? ' · selected clip' : ''}
            </Text>
            <ScrollView style={{ maxHeight: 320 }}>
              {(patTrack.patterns ?? []).map((pat) => {
                const uses = patTrack.clips.filter((c) => c.kind === 'midi' && c.patternId === pat.id).length;
                const on = pat.id === curPat;
                return (
                  <Pressable
                    key={pat.id}
                    onPress={() => {
                      if (!on) usePattern(pat.id);
                      setPatOpen(false);
                    }}
                    style={({ pressed }) => [styles.patRow, on && { backgroundColor: patTrack.color + '26' }, pressed && { backgroundColor: '#ffffff14' }]}
                  >
                    <MaterialCommunityIcons name={on ? 'check' : 'grid'} size={18} color={on ? patTrack.color : C.dim} />
                    <Text style={[styles.menuName, { flex: 1 }]}>{pat.name}</Text>
                    <Text style={styles.menuDesc}>{uses ? `×${uses}` : 'unused'}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={styles.patSep} />
            <Pressable
              onPress={() => {
                newPattern(false);
                setPatOpen(false);
              }}
              style={({ pressed }) => [styles.patRow, pressed && { backgroundColor: '#ffffff14' }]}
            >
              <MaterialCommunityIcons name="plus" size={18} color={C.accent} />
              <Text style={styles.menuName}>New pattern</Text>
            </Pressable>
            {selMidi ? (
              <Pressable
                onPress={() => {
                  newPattern(true);
                  setPatOpen(false);
                }}
                style={({ pressed }) => [styles.patRow, pressed && { backgroundColor: '#ffffff14' }]}
              >
                <MaterialCommunityIcons name="content-duplicate" size={18} color={C.accent} />
                <Text style={styles.menuName}>Make unique (copy)</Text>
              </Pressable>
            ) : null}
          </View>
        </Pressable>
      ) : null}

      {addOpen ? (
        <Pressable style={styles.menuScrim} onPress={() => setAddOpen(false)}>
          <View style={styles.menu}>
            <Text style={styles.menuTitle}>Add track</Text>
            {TRACK_KINDS.map((k) => (
              <Pressable
                key={k.type}
                onPress={() => {
                  addTrack(k.type);
                  setAddOpen(false);
                }}
                style={({ pressed }) => [styles.menuItem, pressed && { backgroundColor: '#ffffff14' }]}
              >
                <Text style={styles.menuIcon}>{k.icon}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.menuName}>{k.name}</Text>
                  <Text style={styles.menuDesc}>{k.desc}</Text>
                </View>
              </Pressable>
            ))}
            <Text style={styles.menuFoot}>
              {project.tracks.length} of {MAX_TRACKS} tracks used
            </Text>
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

const TRACK_KINDS: { type: TrackType; name: string; icon: string; desc: string }[] = [
  { type: 'sampler', name: 'Drums · Sampler', icon: '▦', desc: '16 pads, load and chop samples' },
  { type: 'synth', name: 'Synth', icon: '∿', desc: 'Polyphonic synth played from the keyboard' },
  { type: 'audio', name: 'Audio', icon: '◉', desc: 'Record the mic or import an audio file' },
];

/** The pattern a track is "on": the chosen one if it still exists, else its last pattern. */
function currentPattern(t: Track, chosen?: string) {
  const pats = t.patterns ?? [];
  if (chosen && pats.some((x) => x.id === chosen)) return chosen;
  return pats[pats.length - 1]?.id;
}
const shortName = (n: string) => n.replace(/^Pattern\s*/, 'P');

let tickNow = 0;
const getTick = () => tickNow;

function Playhead({ ppt, scrollTick, width, onFollow }: { ppt: number; scrollTick: number; width: number; onFollow: (t: number) => void }) {
  const [x, setX] = useState(-10);
  const live = useRef({ ppt, scrollTick, width });
  live.current = { ppt, scrollTick, width };
  useTransportListener((t) => {
    tickNow = t.tick;
    const v = live.current;
    const px = (t.tick - v.scrollTick) * v.ppt;
    if (t.playing && v.width > 0 && (px > v.width - 8 || px < 0)) {
      onFollow(Math.max(0, t.tick - 8 / v.ppt));
      return;
    }
    setX((p) => (Math.abs(p - px) < 0.5 ? p : px));
  });
  return <View style={[styles.playhead, { left: x }]} />;
}

function TrackHeader({ track, top, selected }: { track: Track; top: number; selected: boolean }) {
  const { updateTrack, selectTrack } = useStore();
  return (
    <Pressable onPress={() => selectTrack(track.id)} style={[styles.header, { top }, selected && styles.headerSel]}>
      <View style={[styles.colorBar, { backgroundColor: track.color }]} />
      <View style={{ flex: 1, gap: 4 }}>
        <Text style={styles.trackName} numberOfLines={1}>
          {track.name}
        </Text>
        <View style={styles.headerBtns}>
          <Pressable onPress={() => updateTrack(track.id, (t) => ({ ...t, mute: !t.mute }))} style={[styles.hb, track.mute && { backgroundColor: '#3a6dff' }]}>
            <Text style={styles.hbText}>M</Text>
          </Pressable>
          <Pressable onPress={() => updateTrack(track.id, (t) => ({ ...t, solo: !t.solo }))} style={[styles.hb, track.solo && { backgroundColor: '#e0b300' }]}>
            <Text style={styles.hbText}>S</Text>
          </Pressable>
          {track.type === 'audio' ? (
            <Pressable onPress={() => updateTrack(track.id, (t) => ({ ...t, armed: !t.armed }))} style={[styles.hb, track.armed && { backgroundColor: C.rec }]}>
              <Text style={styles.hbText}>R</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

const ClipView = memo(function ClipView(props: { clip: Clip; color: string; left: number; top: number; width: number; selected: boolean; bpm: number; drum: boolean }) {
  const { clip, color, left, top, width, selected } = props;
  return (
    <View style={[styles.clipBox, { left, top, width: Math.max(4, width), borderColor: selected ? '#fff' : color, backgroundColor: color + '33' }]}>
      <View style={[styles.clipTop, { backgroundColor: color }]} />
      {clip.kind === 'midi' ? <MidiPreview clip={clip} width={width} color={color} drum={props.drum} /> : <AudioPreview clip={clip} width={width} bpm={props.bpm} color={color} />}
    </View>
  );
});

function MidiPreview({ clip, width, color, drum }: { clip: MidiClip; width: number; color: string; drum: boolean }) {
  if (!clip.notes.length) return null;
  const lo = drum ? 36 : Math.min(...clip.notes.map((n) => n.pitch));
  const hi = drum ? 51 : Math.max(...clip.notes.map((n) => n.pitch));
  const range = Math.max(1, hi - lo);
  const h = LANE_H - 18;
  return (
    <>
      {clip.notes.slice(0, 300).map((n) => (
        <View
          key={n.id}
          style={{
            position: 'absolute',
            left: (n.tick / clip.length) * width,
            width: Math.max(2, (n.length / clip.length) * width - 1),
            top: 8 + (1 - (n.pitch - lo) / range) * (h - 4),
            height: 3,
            backgroundColor: color,
            borderRadius: 1,
          }}
        />
      ))}
    </>
  );
}

function AudioPreview({ clip, width, bpm, color }: { clip: AudioClip; width: number; bpm: number; color: string }) {
  const h = LANE_H - 14;
  const cols = Math.max(1, Math.min(2000, Math.round(width / 2)));
  const cacheVersion = useEngineCacheVersion();
  const d = useMemo(() => {
    const frames = ticksToFrames(clip.length, bpm, clip.sampleRate);
    const p = Daw.getAssetPeaks(clip.assetId, clip.offsetFrames, clip.offsetFrames + frames, cols);
    let path = '';
    for (let i = 0; i * 2 + 1 < p.length; i++) {
      const x = i * 2;
      path += `M${x} ${(h / 2 - p[i * 2 + 1] * h * 0.5).toFixed(1)}V${(h / 2 - p[i * 2] * h * 0.5 + 0.5).toFixed(1)}`;
    }
    return path;
  }, [clip.assetId, clip.offsetFrames, clip.length, clip.sampleRate, bpm, cols, h, cacheVersion]);
  return (
    <View style={{ position: 'absolute', top: 6, left: 0 }}>
      <Svg width={Math.max(1, width)} height={h}>
        <Path d={d} stroke={color} strokeWidth={1.5} />
      </Svg>
    </View>
  );
}

// ---------------- helpers ----------------

const mapTracks = (p: Project, fn: (t: Track) => Track): Project => ({ ...p, tracks: p.tracks.map(fn) });
const mapClip = (p: Project, id: string, fn: (c: Clip) => Clip): Project =>
  mapTracks(p, (t) => (t.clips.some((c) => c.id === id) ? { ...t, clips: t.clips.map((c) => (c.id === id ? fn(c) : c)) } : t));

const maxAudioLen = (c: AudioClip, bpm: number) => ((c.frames - c.offsetFrames) / c.sampleRate) * ((bpm * PPQ) / 60);

function duplicateClip(p: Project, id: string): Project {
  return mapTracks(p, (t) => {
    const c = t.clips.find((x) => x.id === id);
    if (!c) return t;
    const copy: Clip = c.kind === 'midi' ? { ...c, id: uid('c'), start: c.start + c.length, notes: c.notes.map((n) => ({ ...n, id: uid('n') })) } : { ...c, id: uid('c'), start: c.start + c.length };
    return { ...t, clips: [...t.clips, copy] };
  });
}

function splitClip(p: Project, id: string, at: number): Project {
  return mapTracks(p, (t) => {
    const c = t.clips.find((x) => x.id === id);
    if (!c || at <= c.start || at >= c.start + c.length) return t;
    const cut = at - c.start;
    let a: Clip, b: Clip;
    if (c.kind === 'midi') {
      // The two halves differ from the pattern, so each becomes a pattern of its own.
      a = { ...c, patternId: undefined, length: cut, notes: c.notes.filter((n) => n.tick < cut).map((n) => ({ ...n, length: Math.min(n.length, cut - n.tick) })) };
      b = { ...c, patternId: undefined, id: uid('c'), start: at, length: c.length - cut, notes: c.notes.filter((n) => n.tick >= cut).map((n) => ({ ...n, id: uid('n'), tick: n.tick - cut })) };
    } else {
      const bpm = p.bpm;
      a = { ...c, length: cut };
      b = { ...c, id: uid('c'), start: at, length: c.length - cut, offsetFrames: c.offsetFrames + Math.round(ticksToFrames(cut, bpm, c.sampleRate)) };
    }
    return { ...t, clips: t.clips.flatMap((x) => (x.id === id ? [a, b] : [x])) };
  });
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  main: { flex: 1, flexDirection: 'row' },
  headers: { width: HEADER_W, borderRightWidth: 1, borderRightColor: C.line },
  clip: { flex: 1, overflow: 'hidden' },
  timeline: { flex: 1, overflow: 'hidden' },
  ruler: { height: RULER_H, backgroundColor: C.panel, borderBottomWidth: 1, borderBottomColor: C.line },
  loop: { position: 'absolute', top: RULER_H / 2, height: RULER_H / 2 - 2, backgroundColor: C.accent + '66', borderLeftWidth: 3, borderRightWidth: 3, borderColor: C.accent },
  barNum: { position: 'absolute', top: 3, color: C.dim, fontSize: 11 },
  lanes: { flex: 1, overflow: 'hidden' },
  lane: { position: 'absolute', left: 0, right: 0, height: LANE_H, borderBottomWidth: 1, borderBottomColor: C.line },
  laneSel: { backgroundColor: '#ffffff08' },
  gridLine: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: '#ffffff0d' },
  gridStrong: { backgroundColor: '#ffffff1f' },
  clipBox: { position: 'absolute', height: LANE_H - 6, borderRadius: 6, borderWidth: 1.5, overflow: 'hidden' },
  clipTop: { height: 4, opacity: 0.9 },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: '#fff' },
  header: { position: 'absolute', left: 0, right: 0, height: LANE_H, flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 6, borderBottomWidth: 1, borderBottomColor: C.line },
  headerSel: { backgroundColor: '#ffffff10' },
  colorBar: { width: 4, alignSelf: 'stretch' },
  trackName: { color: C.text, fontSize: 12, fontWeight: '700' },
  headerBtns: { flexDirection: 'row', gap: 4 },
  hb: { width: 22, height: 20, borderRadius: 4, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  hbText: { color: C.text, fontSize: 10, fontWeight: '800' },
  patBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingLeft: 10, paddingRight: 4, borderRadius: 8, backgroundColor: C.raised, flexShrink: 1, minWidth: 0, maxWidth: 170 },
  patBtnCompact: { paddingLeft: 8, paddingRight: 0, gap: 0, flexShrink: 0 },
  patDot: { width: 8, height: 8, borderRadius: 4 },
  patText: { color: C.text, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  patRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 10 },
  patSep: { height: 1, backgroundColor: C.line, marginVertical: 4 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 6, backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: C.line, minHeight: 52 },
  zoom: { flexDirection: 'row', gap: 4, flexShrink: 0 },
  hint: { color: C.dim, fontSize: 11, flexShrink: 1 },
  addRow: { position: 'absolute', left: 8, right: 8, height: LANE_H - 16, marginTop: 8, borderRadius: 10, borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#ffffff33', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  addPlus: { color: C.text, fontSize: 24, fontWeight: '300', lineHeight: 26 },
  addLabel: { color: C.dim, fontSize: 12, fontWeight: '600' },
  menuScrim: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#000a', justifyContent: 'center', padding: 24 },
  menu: { backgroundColor: C.panel, borderRadius: 14, padding: 8, borderWidth: 1, borderColor: C.line },
  menuTitle: { color: C.dim, fontSize: 12, fontWeight: '700', padding: 10 },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 10 },
  menuIcon: { color: C.accent, fontSize: 22, width: 28, textAlign: 'center' },
  menuName: { color: C.text, fontSize: 15, fontWeight: '700' },
  menuDesc: { color: C.dim, fontSize: 12, marginTop: 2 },
  menuFoot: { color: C.dim, fontSize: 11, padding: 10, textAlign: 'center' },
});
