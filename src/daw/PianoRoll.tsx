import React, { useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';

import { Daw, PAD_BASE_NOTE, PPQ } from '../../modules/daw-engine';
import { Button, C, Slider, ui } from '../ui';
import { BAR, MidiClip, Note, noteName, Project, Track, uid } from './model';
import { useStore, useTransportListener } from './store';

const KEYS_W = 64;
const GRIDS = [
  { label: '1/4', ticks: PPQ },
  { label: '1/8', ticks: PPQ / 2 },
  { label: '1/16', ticks: PPQ / 4 },
  { label: '1/32', ticks: PPQ / 8 },
];

export function PianoRoll() {
  const { project, update, selectedClipId, beginGesture, endGesture } = useStore();
  const found = project.tracks.flatMap((t) => t.clips.map((c) => ({ t, c }))).find((x) => x.c.id === selectedClipId && x.c.kind === 'midi');
  if (!found) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>Select a MIDI clip in Arrange (or double-tap a lane to make one), then come back here to edit its notes.</Text>
      </View>
    );
  }
  return <Editor track={found.t} clip={found.c as MidiClip} project={project} update={update} beginGesture={beginGesture} endGesture={endGesture} />;
}

function Editor({
  track,
  clip,
  update,
  beginGesture,
  endGesture,
}: {
  track: Track;
  clip: MidiClip;
  project: Project;
  update: ReturnType<typeof useStore>['update'];
  beginGesture: () => void;
  endGesture: () => void;
}) {
  const drum = track.type === 'sampler';
  const rows = useMemo(() => (drum ? Array.from({ length: 16 }, (_, i) => PAD_BASE_NOTE + 15 - i) : Array.from({ length: 73 }, (_, i) => 96 - i)), [drum]);
  const rowH = drum ? 30 : 20;
  const [grid, setGrid] = useState(2);
  const [ppt, setPpt] = useState(0.12); // px per tick
  const [scroll, setScroll] = useState({ x: 0, y: drum ? 0 : (96 - 72) * 20 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [velocity, setVelocity] = useState(0.8);

  const step = GRIDS[grid].ticks;
  const live = useRef({ clip, ppt, scroll, size, step, rows, rowH, velocity, track });
  live.current = { clip, ppt, scroll, size, step, rows, rowH, velocity, track };

  const setClip = (fn: (c: MidiClip) => MidiClip, record = true) =>
    update(
      (p) => ({
        ...p,
        tracks: p.tracks.map((t) => (t.id === track.id ? { ...t, clips: t.clips.map((c) => (c.id === clip.id && c.kind === 'midi' ? fn(c) : c)) } : t)),
      }),
      record,
    );

  const [selectedNote, setSelectedNote] = useState<string | null>(null);
  const selRef = useRef<string | null>(null);
  selRef.current = selectedNote;

  const preview = (pitch: number, vel = live.current.velocity, pan = 0, cents = 0) => {
    Daw.previewNote(live.current.track.slot, pitch, vel, pan, cents);
    setTimeout(() => Daw.noteOff(live.current.track.slot, pitch), 220);
  };

  type G = { mode: 'scroll' | 'move' | 'resize' | 'none'; id?: string; x: number; y: number; moved: boolean; t0: number; len0: number; p0: number; sx: number; sy: number; tick: number; pitch: number };
  const g = useRef<G>({ mode: 'none', x: 0, y: 0, moved: false, t0: 0, len0: 0, p0: 0, sx: 0, sy: 0, tick: 0, pitch: 0 });

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const v = live.current;
          const x = e.nativeEvent.locationX;
          const y = e.nativeEvent.locationY;
          const tick = v.scroll.x + x / v.ppt;
          const row = Math.floor((y + v.scroll.y) / v.rowH);
          const pitch = v.rows[row] ?? -1;
          const note = v.clip.notes.find((n) => n.pitch === pitch && tick >= n.tick && tick <= n.tick + n.length);
          g.current = { mode: 'scroll', x, y, moved: false, t0: 0, len0: 0, p0: pitch, sx: v.scroll.x, sy: v.scroll.y, tick, pitch };
          if (note) {
            const edge = (note.tick + note.length - tick) * v.ppt < 12;
            g.current = { ...g.current, mode: edge ? 'resize' : 'move', id: note.id, t0: note.tick, len0: note.length, p0: note.pitch };
            beginGesture();
          }
        },
        onPanResponderMove: (_e, s) => {
          const v = live.current;
          const st = g.current;
          if (!st.moved && (Math.abs(s.dx) > 4 || Math.abs(s.dy) > 4)) {
            st.moved = true;
            if (selRef.current && selRef.current !== st.id) setSelectedNote(null);
          }
          if (!st.moved) return;
          if (st.mode === 'scroll') {
            const maxY = Math.max(0, v.rows.length * v.rowH - v.size.h);
            setScroll({ x: Math.max(0, st.sx - s.dx / v.ppt), y: Math.max(0, Math.min(maxY, st.sy - s.dy)) });
            return;
          }
          const snap = (t: number) => Math.round(t / v.step) * v.step;
          if (st.mode === 'resize') {
            const len = Math.max(v.step, snap(st.len0 + s.dx / v.ppt));
            setClip((c) => ({ ...c, notes: c.notes.map((n) => (n.id === st.id ? { ...n, length: Math.min(len, c.length - n.tick) } : n)) }), false);
            return;
          }
          const tick = Math.max(0, Math.min(v.clip.length - v.step, snap(st.t0 + s.dx / v.ppt)));
          const rowIdx = Math.max(0, Math.min(v.rows.length - 1, Math.floor((st.y + s.dy + v.scroll.y) / v.rowH)));
          const pitch = v.rows[rowIdx];
          setClip((c) => ({ ...c, notes: c.notes.map((n) => (n.id === st.id ? { ...n, tick, pitch } : n)) }), false);
        },
        onPanResponderRelease: () => {
          const v = live.current;
          const st = g.current;
          if (st.mode === 'move' || st.mode === 'resize') endGesture();
          if (st.moved) {
            if (st.mode === 'move') {
              const n = v.clip.notes.find((x) => x.id === st.id);
              if (n && n.pitch !== st.p0) preview(n.pitch);
            }
            return;
          }
          if (st.id) {
            // Tap a note: open its bubble (velocity, pan, tune...) and play it.
            const n = v.clip.notes.find((x) => x.id === st.id);
            setSelectedNote(st.id);
            if (n) preview(n.pitch, n.vel, n.pan ?? 0, n.cents ?? 0);
            return;
          }
          if (selRef.current) {
            // First tap outside closes the bubble instead of adding a note.
            setSelectedNote(null);
            return;
          }
          if (st.pitch < 0 || st.tick >= v.clip.length) return;
          const tick = Math.floor(st.tick / v.step) * v.step;
          setClip((c) => ({ ...c, notes: [...c.notes, { id: uid('n'), tick, length: v.step, pitch: st.pitch, vel: v.velocity }] }));
          preview(st.pitch);
        },
        onPanResponderTerminate: () => {
          if (g.current.mode === 'move' || g.current.mode === 'resize') endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const quantize = () => setClip((c) => ({ ...c, notes: c.notes.map((n) => ({ ...n, tick: Math.min(c.length - step, Math.round(n.tick / step) * step), length: Math.max(step, Math.round(n.length / step) * step) })) }));
  const setLength = (bars: number) => setClip((c) => ({ ...c, length: bars * BAR, notes: c.notes.filter((n) => n.tick < bars * BAR) }));
  const zoom = (f: number) => setPpt((p) => Math.max(0.02, Math.min(0.8, p * f)));

  const firstRow = Math.max(0, Math.floor(scroll.y / rowH));
  const lastRow = Math.min(rows.length - 1, Math.ceil((scroll.y + size.h) / rowH));
  const stepsVisible = size.w > 0 ? Math.ceil(size.w / (step * ppt)) + 1 : 0;
  const firstStep = Math.floor(scroll.x / step);
  const label = (pitch: number) => (drum ? track.pads[pitch - PAD_BASE_NOTE]?.label || `Pad ${pitch - PAD_BASE_NOTE + 1}` : noteName(pitch));

  return (
    <View style={styles.root}>
      <View style={styles.toolbar}>
        {GRIDS.map((gr, i) => (
          <Button key={gr.label} small label={gr.label} active={i === grid} onPress={() => setGrid(i)} />
        ))}
        <Button small label="Quantize" onPress={quantize} />
        <Button small label="Clear" onPress={() => setClip((c) => ({ ...c, notes: [] }))} />
        <View style={{ flex: 1 }} />
        <Button small label="−" onPress={() => zoom(0.7)} />
        <Button small label="+" onPress={() => zoom(1 / 0.7)} />
      </View>
      <View style={styles.toolbar}>
        <Text style={styles.small}>Length</Text>
        <Button small label="−" onPress={() => setLength(Math.max(1, Math.round(clip.length / BAR) - 1))} />
        <Text style={styles.value}>{Math.round(clip.length / BAR)} bar{clip.length / BAR === 1 ? '' : 's'}</Text>
        <Button small label="+" onPress={() => setLength(Math.min(64, Math.round(clip.length / BAR) + 1))} />
        <Text style={[styles.small, { marginLeft: 8 }]}>Velocity</Text>
        <Button small label="−" onPress={() => setVelocity((v) => Math.max(0.1, Math.round((v - 0.1) * 10) / 10))} />
        <Text style={styles.value}>{Math.round(velocity * 100)}</Text>
        <Button small label="+" onPress={() => setVelocity((v) => Math.min(1, Math.round((v + 0.1) * 10) / 10))} />
      </View>

      <View style={styles.body}>
        <View style={styles.keys}>
          {rows.slice(firstRow, lastRow + 1).map((pitch, k) => {
            const i = firstRow + k;
            const black = !drum && [1, 3, 6, 8, 10].includes(pitch % 12);
            return (
              <View
                key={pitch}
                onStartShouldSetResponder={() => true}
                onResponderGrant={() => preview(pitch)}
                style={[styles.key, { top: i * rowH - scroll.y, height: rowH }, black && styles.keyBlack]}
              >
                <Text style={[styles.keyText, black && { color: '#aaa' }]} numberOfLines={1}>
                  {drum || pitch % 12 === 0 ? label(pitch) : ''}
                </Text>
              </View>
            );
          })}
        </View>
        <View style={styles.grid} onLayout={(e: LayoutChangeEvent) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })} {...responder.panHandlers}>
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            {rows.slice(firstRow, lastRow + 1).map((pitch, k) => {
              const i = firstRow + k;
              const black = !drum && [1, 3, 6, 8, 10].includes(pitch % 12);
              return <View key={pitch} style={[styles.row, { top: i * rowH - scroll.y, height: rowH }, black && styles.rowBlack]} />;
            })}
            {Array.from({ length: stepsVisible }, (_, k) => {
              const s = firstStep + k;
              const t = s * step;
              return <View key={s} style={[styles.vline, { left: (t - scroll.x) * ppt }, t % BAR === 0 ? styles.vbar : t % PPQ === 0 ? styles.vbeat : null]} />;
            })}
            <View style={[styles.outside, { left: (clip.length - scroll.x) * ppt }]} />
            {clip.notes.map((n) => {
              const row = rows.indexOf(n.pitch);
              if (row < 0) return null;
              return (
                <View
                  key={n.id}
                  style={[
                    styles.note,
                    { left: (n.tick - scroll.x) * ppt, top: row * rowH - scroll.y + 1, width: Math.max(4, n.length * ppt - 1), height: rowH - 2, backgroundColor: track.color, opacity: 0.45 + n.vel * 0.55 },
                    n.id === selectedNote && styles.noteSel,
                  ]}
                />
              );
            })}
            <ClipPlayhead clipStart={clip.start} clipLength={clip.length} ppt={ppt} scrollX={scroll.x} />
          </View>
          {(() => {
            const n = clip.notes.find((x) => x.id === selectedNote);
            const row = n ? rows.indexOf(n.pitch) : -1;
            if (!n || row < 0) return null;
            return (
              <NoteBubble
                note={n}
                name={label(n.pitch)}
                x={(n.tick - scroll.x) * ppt}
                y={row * rowH - scroll.y}
                rowH={rowH}
                gridW={size.w}
                gridH={size.h}
                step={step}
                clipLength={clip.length}
                color={track.color}
                onChange={(patch, record) => setClip((c) => ({ ...c, notes: c.notes.map((x) => (x.id === n.id ? { ...x, ...patch } : x)) }), record)}
                onBegin={beginGesture}
                onEnd={() => {
                  endGesture();
                  const cur = live.current.clip.notes.find((x) => x.id === n.id);
                  if (cur) preview(cur.pitch, cur.vel, cur.pan ?? 0, cur.cents ?? 0);
                }}
                onPlay={() => preview(n.pitch, n.vel, n.pan ?? 0, n.cents ?? 0)}
                onDuplicate={() => {
                  const copy = { ...n, id: uid('n'), tick: Math.min(clip.length - step, n.tick + n.length) };
                  setClip((c) => ({ ...c, notes: [...c.notes, copy] }));
                  setSelectedNote(copy.id);
                }}
                onDelete={() => {
                  setClip((c) => ({ ...c, notes: c.notes.filter((x) => x.id !== n.id) }));
                  setSelectedNote(null);
                }}
                onClose={() => setSelectedNote(null)}
              />
            );
          })()}
        </View>
      </View>
      <Text style={styles.hint}>Tap empty: add note · tap a note: edit (velocity, pan, tune, delete) · drag note: move · drag its right edge: resize · drag empty: scroll</Text>
    </View>
  );
}

const BUBBLE_W = 264;
const BUBBLE_H = 300;

function NoteBubble(props: {
  note: Note;
  name: string;
  x: number;
  y: number;
  rowH: number;
  gridW: number;
  gridH: number;
  step: number;
  clipLength: number;
  color: string;
  onChange: (patch: Partial<Note>, record: boolean) => void;
  onBegin: () => void;
  onEnd: () => void;
  onPlay: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const { note: n, x, y, rowH, gridW, gridH, step, color } = props;
  // Above the note if there's room, else below; keep it inside the grid horizontally.
  const above = y - BUBBLE_H - 10 >= 0 || y + rowH + BUBBLE_H + 10 > gridH;
  const top = above ? Math.max(0, y - BUBBLE_H - 10) : y + rowH + 10;
  const left = Math.max(4, Math.min(gridW - BUBBLE_W - 4, x - BUBBLE_W / 2 + 12));
  const arrowX = Math.max(14, Math.min(BUBBLE_W - 26, x + 6 - left));
  const pan = n.pan ?? 0;
  const cents = n.cents ?? 0;
  const pos = `${Math.floor(n.tick / BAR) + 1}.${Math.floor((n.tick % BAR) / PPQ) + 1}.${Math.floor((n.tick % PPQ) / (PPQ / 4)) + 1}`;
  const sixteenths = Math.round((n.length / PPQ) * 4 * 100) / 100;
  const slide = { onStart: props.onBegin, onEnd: props.onEnd, compact: true, color };

  return (
    // Claims touches so taps on the bubble's background don't reach the grid.
    <View style={[styles.bubble, { left, top }]} onStartShouldSetResponder={() => true}>
      <View style={[styles.arrow, above ? { bottom: -7, borderRightWidth: 1, borderBottomWidth: 1 } : { top: -7, borderLeftWidth: 1, borderTopWidth: 1 }, { left: arrowX }]} />
      <View style={styles.bubbleHead}>
        <View style={[styles.bubbleDot, { backgroundColor: color }]} />
        <View style={{ flex: 1 }}>
          <Text style={styles.bubbleTitle} numberOfLines={1}>
            {props.name}
          </Text>
          <Text style={styles.bubbleSub}>
            at {pos} · {sixteenths} sixteenth{sixteenths === 1 ? '' : 's'}
          </Text>
        </View>
        <Pressable onPress={props.onClose} style={styles.bubbleClose} hitSlop={6}>
          <Text style={{ color: C.text, fontWeight: '700' }}>✕</Text>
        </Pressable>
      </View>
      <Slider label="Velocity" value={n.vel} min={0.01} max={1} format={(v) => `${Math.round(v * 127)}`} onChange={(v) => props.onChange({ vel: v }, false)} {...slide} />
      <Slider
        label="Pan"
        value={pan}
        min={-1}
        max={1}
        format={(v) => (Math.abs(v) < 0.02 ? 'Center' : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`)}
        onChange={(v) => props.onChange({ pan: Math.abs(v) < 0.04 ? 0 : v }, false)}
        {...slide}
      />
      <Slider label="Fine tune" value={cents} min={-50} max={50} step={1} format={(v) => `${v > 0 ? '+' : ''}${Math.round(v)} ct`} onChange={(v) => props.onChange({ cents: v }, false)} {...slide} />
      <View style={ui.row}>
        <Text style={styles.small}>Length</Text>
        <Button small label="−" onPress={() => props.onChange({ length: Math.max(step, n.length - step) }, true)} />
        <Button small label="+" onPress={() => props.onChange({ length: Math.min(props.clipLength - n.tick, n.length + step) }, true)} />
        <View style={{ flex: 1 }} />
        <Button small label="▶" onPress={props.onPlay} />
      </View>
      <View style={ui.row}>
        <Button small grow label="Duplicate" onPress={props.onDuplicate} />
        <Button small grow label="Delete" onPress={props.onDelete} color="#5a2626" />
      </View>
    </View>
  );
}

function ClipPlayhead({ clipStart, clipLength, ppt, scrollX }: { clipStart: number; clipLength: number; ppt: number; scrollX: number }) {
  const [x, setX] = useState<number | null>(null);
  const live = useRef({ clipStart, clipLength, ppt, scrollX });
  live.current = { clipStart, clipLength, ppt, scrollX };
  useTransportListener((t) => {
    const v = live.current;
    const rel = t.tick - v.clipStart;
    const nx = rel >= 0 && rel <= v.clipLength ? (rel - v.scrollX) * v.ppt : null;
    setX((p) => (p === nx || (p !== null && nx !== null && Math.abs(p - nx) < 0.5) ? p : nx));
  });
  if (x === null) return null;
  return <View style={[styles.playhead, { left: x }]} />;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyText: { color: C.dim, textAlign: 'center', lineHeight: 20 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 5, backgroundColor: C.panel, flexWrap: 'wrap' },
  small: { color: C.dim, fontSize: 12 },
  value: { color: C.text, fontSize: 12, minWidth: 44, textAlign: 'center', fontVariant: ['tabular-nums'] },
  body: { flex: 1, flexDirection: 'row' },
  keys: { width: KEYS_W, overflow: 'hidden', borderRightWidth: 1, borderRightColor: C.line },
  key: { position: 'absolute', left: 0, right: 0, backgroundColor: '#d8d8de', borderBottomWidth: 1, borderBottomColor: '#999', justifyContent: 'center', paddingLeft: 4 },
  keyBlack: { backgroundColor: '#222226', right: 18 },
  keyText: { fontSize: 10, color: '#333', fontWeight: '700' },
  grid: { flex: 1, overflow: 'hidden' },
  row: { position: 'absolute', left: 0, right: 0, borderBottomWidth: 1, borderBottomColor: '#ffffff0a' },
  rowBlack: { backgroundColor: '#00000033' },
  vline: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: '#ffffff0a' },
  vbeat: { backgroundColor: '#ffffff1a' },
  vbar: { backgroundColor: '#ffffff40' },
  outside: { position: 'absolute', top: 0, bottom: 0, right: -10000, backgroundColor: '#00000088' },
  note: { position: 'absolute', borderRadius: 3, borderWidth: 1, borderColor: '#ffffff55' },
  noteSel: { borderColor: '#fff', borderWidth: 2, opacity: 1 },
  bubble: { position: 'absolute', width: BUBBLE_W, backgroundColor: '#24242a', borderRadius: 12, padding: 12, gap: 10, borderWidth: 1, borderColor: '#ffffff26', shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 12 },
  bubbleHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  bubbleDot: { width: 10, height: 10, borderRadius: 5 },
  bubbleTitle: { color: C.text, fontSize: 14, fontWeight: '700', flex: 1 },
  bubbleSub: { color: C.dim, fontSize: 11 },
  bubbleClose: { width: 28, height: 28, borderRadius: 14, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  arrow: { position: 'absolute', width: 12, height: 12, backgroundColor: '#24242a', transform: [{ rotate: '45deg' }], borderColor: '#ffffff26' },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: '#fff' },
  hint: { color: C.dim, fontSize: 10, padding: 6, textAlign: 'center' },
});
