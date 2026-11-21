import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Animated, LayoutChangeEvent, Modal, PanResponder, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Daw, PAD_BASE_NOTE, PPQ, useEngineCacheVersion } from '../../modules/daw-engine';
import Svg, { Path } from 'react-native-svg';
import { Button, C, Knob } from '../ui';
import { activePattern, hasPads, partLength, Pattern, setPartLength, trimPart, SYNTH_NOTE_COLOR, BAR, padColor, isInstrument, MidiClip, Note, noteName, Project, Track, uid } from './model';
import { useStore, useTransportListener } from './store';
import { useHelp } from './help';
import { PatternRuler, RULER_H } from './PatternRuler';
import { useBottomInset, useZoomHandler } from './zoom';
import { BarLength, BarPattern, BarSpacer, BottomBar } from './BottomBar';
import { IconButton } from '../ui';

const KEYS_W = 64;
/** How far past the end the view goes: 2 beats of ghost notes. */
const GHOST = PPQ * 2;

const GRIDS = [
  { label: '1/4', ticks: PPQ },
  { label: '1/8', ticks: PPQ / 2 },
  { label: '1/16', ticks: PPQ / 4 },
  { label: '1/32', ticks: PPQ / 8 },
];

export function PianoRoll({ focus = false }: { focus?: boolean }) {
  const { project, update, selectedTrackId, beginGesture, endGesture } = useStore();
  const pat = activePattern(project);
  const channels = project.tracks.filter(isInstrument);
  const track = channels.find((t) => t.id === selectedTrackId) ?? channels[0];
  if (!pat || !track) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>Add a sampler or synth track to write notes into a pattern.</Text>
      </View>
    );
  }
  // The editor works on one channel of the current pattern, presented as a clip.
  const clip: MidiClip = { id: `${pat.id}:${track.id}`, kind: 'midi', start: 0, length: partLength(pat, track.id), notes: pat.notes[track.id] ?? [] };
  return (
    <View style={{ flex: 1 }}>
      <Editor key={`${pat.id}:${track.id}`} focus={focus} track={track} clip={clip} project={project} update={update} beginGesture={beginGesture} endGesture={endGesture} />
    </View>
  );
}

function Editor({
  focus,
  track,
  clip,
  project,
  update,
  beginGesture,
  endGesture,
}: {
  focus: boolean;
  track: Track;
  clip: MidiClip;
  project: Project;
  update: ReturnType<typeof useStore>['update'];
  beginGesture: () => void;
  endGesture: () => void;
}) {
  const drum = hasPads(track);
  const pattern = activePattern(project);
  const rows = useMemo(() => (drum ? Array.from({ length: 16 }, (_, i) => PAD_BASE_NOTE + 15 - i) : Array.from({ length: 73 }, (_, i) => 96 - i)), [drum]);
  const rowH = drum ? 30 : 20;
  const [grid, setGrid] = useState(2);
  const [ppt, setPpt] = useState(0.12); // px per tick
  const [scroll, setScroll] = useState({ x: 0, y: drum ? 0 : (96 - 72) * 20 });
  const [size, setSize] = useState({ w: 0, h: 0 });
  const velocity = 0.8; // new notes; each note's velocity is set in its bubble
  const [more, setMore] = useState(false);
  // The ⋯ menu opens right above the ⋯ button (positions in window coordinates).
  type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
  const moreBtn = useRef<Measurable | null>(null);
  const scrimRef = useRef<Measurable | null>(null);
  const [btnAt, setBtnAt] = useState<{ x: number; y: number } | null>(null);
  const [menuAt, setMenuAt] = useState<{ left: number; bottom: number } | null>(null);
  const scrimBox = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  useEffect(() => {
    const b = scrimBox.current;
    if (!more || !btnAt || !b) return;
    setMenuAt({ left: Math.max(8, Math.min(b.w - 238, btnAt.x - b.x)), bottom: b.h - (btnAt.y - b.y) + 8 });
  }, [more, btnAt]);
  const openMore = () => {
    scrimBox.current = null;
    setMenuAt(null);
    if (moreBtn.current) moreBtn.current.measureInWindow((x, y) => setBtnAt({ x, y }));
    setMore(true);
  };

  const step = GRIDS[grid].ticks;
  const live = useRef({ clip, ppt, scroll, size, step, rows, rowH, velocity, track });
  live.current = { clip, ppt, scroll, size, step, rows, rowH, velocity, track };

  // Writes back into the pattern: this track's notes and this track's part length only.
  // Changing the length never deletes notes (ones past the end are kept, just not played).
  const setClip = (fn: (c: MidiClip) => MidiClip, record = true) =>
    update((p) => {
      const pat = activePattern(p);
      if (!pat) return p;
      const ids = p.tracks.map((t) => t.id);
      const cur: MidiClip = { id: clip.id, kind: 'midi', start: 0, length: partLength(pat, track.id), notes: pat.notes[track.id] ?? [] };
      const next = fn(cur);
      if (next === cur) return p;
      let out: Pattern = { ...pat, notes: { ...pat.notes, [track.id]: next.notes } };
      if (next.length !== cur.length) out = setPartLength(out, ids, track.id, next.length);
      // Removing / moving notes: an empty last bar of this part goes away (not mid-drag).
      else if (record && next.notes !== cur.notes) out = trimPart(out, ids, track.id);
      return { ...p, patterns: p.patterns.map((x) => (x.id === pat.id ? out : x)) };
    }, record);
  const trimNow = () =>
    update((p) => {
      const pat = activePattern(p);
      const t = pat && trimPart(pat, p.tracks.map((x) => x.id), track.id);
      return !pat || t === pat ? p : { ...p, patterns: p.patterns.map((x) => (x.id === pat.id ? t! : x)) };
    }, false);

  const [selectedNote, setSelectedNote] = useState<string | null>(null);
  const selRef = useRef<string | null>(null);
  selRef.current = selectedNote;

  const preview = (pitch: number, vel = live.current.velocity, pan = 0, cents = 0) => {
    Daw.previewNote(live.current.track.slot, pitch, vel, pan, cents);
    setTimeout(() => Daw.noteOff(live.current.track.slot, pitch), 220);
  };

  type G = { mode: 'scroll' | 'move' | 'resize' | 'none'; id?: string; x: number; y: number; moved: boolean; t0: number; len0: number; p0: number; sx: number; sy: number; tick: number; pitch: number; dx: number; dy: number; edge: number };
  const g = useRef<G>({ mode: 'none', x: 0, y: 0, moved: false, t0: 0, len0: 0, p0: 0, sx: 0, sy: 0, tick: 0, pitch: 0, dx: 0, dy: 0, edge: 0 });
  const edgeTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  /** The view stops 2 beats past the end of the pattern (where the ghost notes are). */
  const maxScrollX = (len = live.current.clip.length, ppt0 = live.current.ppt, w = live.current.size.w) => Math.max(0, len + GHOST - w / ppt0);
  const stopEdge = () => {
    if (edgeTimer.current) clearInterval(edgeTimer.current);
    edgeTimer.current = null;
    g.current.edge = 0;
  };
  useEffect(() => stopEdge, []);

  /** Moves / stretches the dragged note. Going past the end grows the pattern to that bar. */
  const applyDrag = () => {
    const v = live.current;
    const st = g.current;
    const snap = (t: number) => Math.round(t / v.step) * v.step;
    const shift = st.dx / v.ppt + (v.scroll.x - st.sx); // finger movement + any edge scrolling
    const fit = (end: number, len: number) => (end > len ? Math.min(64 * BAR, Math.ceil(end / BAR) * BAR) : len);
    if (st.mode === 'resize') {
      const len = Math.max(v.step, snap(st.len0 + shift));
      setClip((c) => {
        const length = fit(st.t0 + len, c.length);
        return { ...c, length, notes: c.notes.map((n) => (n.id === st.id ? { ...n, length: Math.min(len, length - n.tick) } : n)) };
      }, false);
      return;
    }
    if (st.mode !== 'move') return;
    const tick = Math.max(0, Math.min(64 * BAR - v.step, v.clip.length + GHOST - v.step, snap(st.t0 + shift)));
    const rowIdx = Math.max(0, Math.min(v.rows.length - 1, Math.floor((st.y + st.dy + v.scroll.y) / v.rowH)));
    const pitch = v.rows[rowIdx];
    setClip((c) => ({ ...c, length: fit(tick + 1, c.length), notes: c.notes.map((n) => (n.id === st.id ? { ...n, tick, pitch } : n)) }), false);
  };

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
          // Notes past the part's end are kept but hidden, so they can't be touched either.
          const note = v.clip.notes.find((n) => n.tick < v.clip.length && n.pitch === pitch && tick >= n.tick && tick <= n.tick + n.length);
          g.current = { mode: 'scroll', x, y, moved: false, t0: 0, len0: 0, p0: pitch, sx: v.scroll.x, sy: v.scroll.y, tick, pitch, dx: 0, dy: 0, edge: 0 };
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
            setScroll({ x: Math.max(0, Math.min(maxScrollX(), st.sx - s.dx / v.ppt)), y: Math.max(0, Math.min(maxY, st.sy - s.dy)) });
            return;
          }
          st.dx = s.dx;
          st.dy = s.dy;
          applyDrag();
          // Holding a dragged note near the left/right edge scrolls the view (so you can drag
          // past what is on screen, including past the end of the pattern).
          const fx = st.x + s.dx;
          st.edge = fx > v.size.w - 36 ? 1 : fx < 24 ? -1 : 0;
          if (st.edge && !edgeTimer.current) {
            edgeTimer.current = setInterval(() => {
              const w = live.current;
              const e = g.current.edge;
              if (!e || (g.current.mode !== 'move' && g.current.mode !== 'resize')) return;
              // Can reach 2 beats past the current end; the pattern grows as the note goes further.
              const nx = Math.max(0, Math.min(maxScrollX(w.clip.length + (e > 0 ? PPQ : 0)), w.scroll.x + (e * 10) / w.ppt));
              if (nx === w.scroll.x) return;
              live.current = { ...w, scroll: { ...w.scroll, x: nx } };
              setScroll((sc) => ({ ...sc, x: nx }));
              applyDrag();
            }, 33);
          }
        },
        onPanResponderRelease: () => {
          stopEdge();
          const v = live.current;
          const st = g.current;
          if (st.mode === 'move' || st.mode === 'resize') {
            if (st.moved) trimNow(); // part of the same undo step
            endGesture();
          }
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
          if (st.pitch < 0 || st.tick < 0 || st.tick >= v.clip.length + GHOST) return;
          const tick = Math.floor(st.tick / v.step) * v.step;
          // Past the end: the pattern grows to the bar the note lands in.
          const grow = (len: number) => (tick >= len ? Math.min(64 * BAR, Math.ceil((tick + 1) / BAR) * BAR) : len);
          if (tick >= 64 * BAR) return;
          setClip((c) => ({ ...c, length: grow(c.length), notes: [...c.notes, { id: uid('n'), tick, length: v.step, pitch: st.pitch, vel: v.velocity }] }));
          preview(st.pitch);
        },
        onPanResponderTerminate: () => {
          stopEdge();
          if (g.current.mode === 'move' || g.current.mode === 'resize') endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const quantize = () => setClip((c) => ({ ...c, notes: c.notes.map((n) => ({ ...n, tick: Math.min(c.length - step, Math.round(n.tick / step) * step), length: Math.max(step, Math.round(n.length / step) * step) })) }));
  const setLength = (bars: number) => setClip((c) => ({ ...c, length: bars * BAR }));
  // Zooming out stops once the whole pattern fits on screen.
  const minPpt = (len = live.current.clip.length, w = live.current.size.w) => (w > 0 ? Math.min(0.8, w / len) : 0.02);
  useZoomHandler((f) => setPpt((p) => Math.max(minPpt(), Math.min(0.8, p * f))));
  useEffect(() => {
    const m = minPpt(clip.length, size.w);
    if (ppt < m) setPpt(m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.length, size.w, ppt]);
  // While the first 2 beats are fully on screen, their ghost copies past the end are hidden.
  const hideGhost = scroll.x < 1 && size.w / ppt >= GHOST;
  // Keep the view inside [0, end + 2 beats] after zooming, resizing or a shorter pattern.
  useEffect(() => {
    const m = Math.max(0, clip.length + GHOST - size.w / ppt);
    if (size.w > 0 && scroll.x > m) setScroll((sc) => ({ ...sc, x: m }));
  }, [ppt, size.w, clip.length, scroll.x]);

  const firstRow = Math.max(0, Math.floor(scroll.y / rowH));
  const lastRow = Math.min(rows.length - 1, Math.ceil((scroll.y + size.h) / rowH));
  const stepsVisible = size.w > 0 ? Math.ceil(size.w / (step * ppt)) + 1 : 0;
  const firstStep = Math.floor(scroll.x / step);
  const label = (pitch: number) => (drum ? track.pads[pitch - PAD_BASE_NOTE]?.label || `Pad ${pitch - PAD_BASE_NOTE + 1}` : noteName(pitch));

  const moreHelp = useHelp('More');
  const gridHelp = useHelp('Note grid');
  const keysHelp = useHelp('Note rows');
  return (
    <View style={styles.root}>
      {focus ? null : (
        <>
      <Modal visible={more} transparent animationType="fade" onRequestClose={() => setMore(false)}>
        <Pressable
          ref={scrimRef as never}
          style={styles.moreScrim}
          onPress={() => setMore(false)}
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            const w = e.nativeEvent.layout.width;
            scrimRef.current?.measureInWindow((sx, sy) => {
              scrimBox.current = { x: sx, y: sy, w, h };
              if (btnAt) setMenuAt({ left: Math.max(8, Math.min(w - 238, btnAt.x - sx)), bottom: h - (btnAt.y - sy) + 8 });
            });
          }}
        >
          <View style={[styles.moreMenu, menuAt ? { position: 'absolute', left: menuAt.left, bottom: menuAt.bottom } : { opacity: 0 }]}>
            <Text style={styles.moreTitle}>Grid</Text>
            <View style={styles.moreGrid}>
              {GRIDS.map((gr, i) => (
                <Button
                  key={gr.label}
                  small
                  label={gr.label}
                  active={i === grid}
                  onPress={() => {
                    setGrid(i);
                    setMore(false);
                  }}
                />
              ))}
            </View>
            <View style={styles.moreSep} />
            <Pressable
              onPress={() => {
                quantize();
                setMore(false);
              }}
              style={({ pressed }) => [styles.moreRow, pressed && { backgroundColor: '#ffffff14' }]}
            >
              <MaterialCommunityIcons name="format-align-justify" size={18} color={C.text} />
              <Text style={styles.moreText}>Quantize to {GRIDS[grid].label}</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setClip((c) => ({ ...c, notes: [] }));
                setMore(false);
              }}
              style={({ pressed }) => [styles.moreRow, pressed && { backgroundColor: '#ffffff14' }]}
            >
              <MaterialCommunityIcons name="eraser" size={18} color="#ff8a80" />
              <Text style={[styles.moreText, { color: '#ff8a80' }]}>Clear {track.name}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

        </>
      )}

      {/* Same selection bar as on Tracks, lined up with the grid. */}
      {pattern ? (
        <View style={styles.rulerRow}>
          <View style={styles.rulerCorner} />
          <View style={{ flex: 1 }}>
            <PatternRuler pattern={pattern} ppt={ppt} scrollPx={scroll.x * ppt} />
          </View>
        </View>
      ) : null}
      <View style={styles.body}>
        <View ref={keysHelp as never} style={styles.keys}>
          {rows.slice(firstRow, lastRow + 1).map((pitch, k) => {
            const i = firstRow + k;
            const black = !drum && [1, 3, 6, 8, 10].includes(pitch % 12);
            return (
              <View
                key={pitch}
                onStartShouldSetResponder={() => true}
                onResponderGrant={() => preview(pitch)}
                style={[styles.key, { top: i * rowH - scroll.y, height: rowH }, black && styles.keyBlack, drum && track.pads[pitch - PAD_BASE_NOTE]?.color ? { borderLeftWidth: 5, borderLeftColor: track.pads[pitch - PAD_BASE_NOTE].color } : null]}
              >
                <Text style={[styles.keyText, black && { color: '#aaa' }]} numberOfLines={1}>
                  {drum || pitch % 12 === 0 ? label(pitch) : ''}
                </Text>
              </View>
            );
          })}
        </View>
        <View ref={gridHelp as never} style={styles.grid} onLayout={(e: LayoutChangeEvent) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })} {...responder.panHandlers}>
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
            <View style={[styles.beyond, { left: (clip.length + GHOST - scroll.x) * ppt }]} />
            {/* Ghost notes: past the end, the pattern's start shown again (it loops). Tap there to extend. */}
            {hideGhost ? null : (() => {
              // Only the first 2 beats of the loop are shown past the end.
              const out: React.ReactNode[] = [];
              {
                const off = clip.length;
                for (const n of clip.notes) {
                  if (n.tick >= GHOST) continue;
                  const t = n.tick + off;
                  const row = rows.indexOf(n.pitch);
                  if (row < 0) continue;
                  out.push(
                    <View
                      key={`g:${n.id}`}
                      style={[styles.note, styles.ghost, { left: (t - scroll.x) * ppt, top: row * rowH - scroll.y + 1, width: Math.max(4, Math.min(n.length, GHOST - n.tick) * ppt - 1), height: rowH - 2, backgroundColor: drum ? padColor(track, n.pitch) : SYNTH_NOTE_COLOR }]}
                    />,
                  );
                }
              }
              return out;
            })()}
            {clip.notes.map((n) => {
              const row = rows.indexOf(n.pitch);
              if (row < 0 || n.tick >= clip.length) return null;
              const w = Math.max(4, n.length * ppt - 1);
              const h = rowH - 2;
              if (drum) {
                // Pad notes: see-through, with the pad's sound drawn inside at tempo (from Start).
                const col = padColor(track, n.pitch);
                return (
                  <View
                    key={n.id}
                    style={[
                      styles.note,
                      { left: (n.tick - scroll.x) * ppt, top: row * rowH - scroll.y + 1, width: w, height: h, backgroundColor: col + '38', borderColor: col, opacity: 0.55 + n.vel * 0.45 },
                      n.id === selectedNote && styles.noteSel,
                    ]}
                  >
                    <NoteWave track={track} pad={n.pitch - PAD_BASE_NOTE} ticks={n.length} width={w} height={h} bpm={project.bpm} color={col} />
                  </View>
                );
              }
              return (
                <View
                  key={n.id}
                  style={[
                    styles.note,
                    { left: (n.tick - scroll.x) * ppt, top: row * rowH - scroll.y + 1, width: w, height: h, backgroundColor: SYNTH_NOTE_COLOR, opacity: 0.45 + n.vel * 0.55 },
                    n.id === selectedNote && styles.noteSel,
                  ]}
                />
              );
            })}
            <ClipPlayhead clipStart={clip.start} clipLength={clip.length} ppt={ppt} scrollX={scroll.x} mirrorOn={!hideGhost} />
          </View>
        </View>
      </View>
      {(() => {
        const n = clip.notes.find((x) => x.id === selectedNote);
        if (!n || !rows.includes(n.pitch)) {
          return null;
        }
        return (
          <NotePanel
            note={n}
            name={label(n.pitch)}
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
      {focus ? null : (
        <BottomBar>
          <BarPattern />
          <View
            ref={((n: Measurable | null) => {
              moreBtn.current = n;
              moreHelp(n);
            }) as never}
            collapsable={false}
          >
            <IconButton icon="dots-horizontal" label="More" onPress={openMore} />
          </View>
          <BarSpacer />
          <BarLength bars={Math.round(clip.length / BAR)} onChange={(n) => setLength(Math.max(1, Math.min(64, n)))} max={64} />
        </BottomBar>
      )}
    </View>
  );
}

function NotePanel(props: {
  note: Note;
  name: string;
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
  const { note: n, step, color } = props;
  const pan = n.pan ?? 0;
  const cents = n.cents ?? 0;
  const pos = `${Math.floor(n.tick / BAR) + 1}.${Math.floor((n.tick % BAR) / PPQ) + 1}.${Math.floor((n.tick % PPQ) / (PPQ / 4)) + 1}`;
  const sixteenths = Math.round((n.length / PPQ) * 4 * 100) / 100;
  const turn = { onStart: props.onBegin, onEnd: props.onEnd, color };

  // Slides up from the bottom when it appears.
  const rise = useRef(new Animated.Value(40)).current;
  const onLayout = useBottomInset();
  useEffect(() => {
    Animated.timing(rise, { toValue: 0, duration: 160, useNativeDriver: Platform.OS !== 'web' }).start();
  }, [rise]);

  return (
    <Animated.View onLayout={onLayout} style={[styles.panel, { transform: [{ translateY: rise }] }]}>
      <View style={styles.panelHead}>
        <View style={[styles.bubbleDot, { backgroundColor: color }]} />
        <Text style={styles.bubbleTitle} numberOfLines={1}>
          {props.name} <Text style={styles.bubbleSub}>at {pos} · {sixteenths} sixteenth{sixteenths === 1 ? '' : 's'}</Text>
        </Text>
        <Button small label="▶" help="Note play" onPress={props.onPlay} />
        <Pressable onPress={props.onClose} style={styles.bubbleClose} hitSlop={6} accessibilityLabel="Close">
          <Text style={{ color: C.text, fontWeight: '700' }}>✕</Text>
        </Pressable>
      </View>
      <View style={styles.panelKnobs}>
        <Knob label="Velocity" help="Note velocity" value={n.vel} min={0.01} max={1} defaultValue={0.8} format={(v) => `${Math.round(v * 127)}`} onChange={(v) => props.onChange({ vel: v }, false)} {...turn} />
        <Knob
          label="Pan"
          value={pan}
          min={-1}
          max={1}
          bipolar
          defaultValue={0}
          format={(v) => (Math.abs(v) < 0.02 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`)}
          onChange={(v) => props.onChange({ pan: Math.abs(v) < 0.04 ? 0 : v }, false)}
          {...turn}
        />
        <Knob label="Tune" help="Note tune" value={cents} min={-50} max={50} step={1} bipolar defaultValue={0} format={(v) => `${v > 0 ? '+' : ''}${Math.round(v)} ct`} onChange={(v) => props.onChange({ cents: v }, false)} {...turn} />
      </View>
      <View style={styles.panelRow}>
        <Text style={styles.small}>Length</Text>
        <Button small label="−" help="Note shorter" onPress={() => props.onChange({ length: Math.max(step, n.length - step) }, true)} />
        <Button small label="+" help="Note longer" onPress={() => props.onChange({ length: Math.min(props.clipLength - n.tick, n.length + step) }, true)} />
        <View style={{ flex: 1 }} />
        <Button small label="Duplicate" help="Note duplicate" onPress={props.onDuplicate} />
        <Button small label="Delete" help="Note delete" onPress={props.onDelete} color="#5a2626" />
      </View>
    </Animated.View>
  );
}

function ClipPlayhead({ clipStart, clipLength, ppt, scrollX, mirrorOn }: { clipStart: number; clipLength: number; ppt: number; scrollX: number; mirrorOn: boolean }) {
  const [pos, setPos] = useState<{ x: number; mirror: number | null } | null>(null);
  const live = useRef({ clipStart, clipLength, ppt, scrollX });
  live.current = { clipStart, clipLength, ppt, scrollX };
  useTransportListener((t) => {
    const v = live.current;
    const rel = t.tick - v.clipStart;
    if (rel < 0 || rel > v.clipLength) {
      setPos((p) => (p === null ? p : null));
      return;
    }
    const x = (rel - v.scrollX) * v.ppt;
    // In the first 2 beats the playhead also runs through the ghost notes past the end,
    // mirroring the loop.
    const mirror = rel < GHOST ? (v.clipLength + rel - v.scrollX) * v.ppt : null;
    setPos((p) =>
      p && Math.abs(p.x - x) < 0.5 && (p.mirror === mirror || (p.mirror !== null && mirror !== null && Math.abs(p.mirror - mirror) < 0.5)) ? p : { x, mirror },
    );
  });
  if (!pos) return null;
  return (
    <>
      <View style={[styles.playhead, { left: pos.x }]} />
      {pos.mirror !== null && mirrorOn ? <View style={[styles.playhead, styles.playheadMirror, { left: pos.mirror }]} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  rulerRow: { flexDirection: 'row', height: RULER_H },
  rulerCorner: { width: KEYS_W, backgroundColor: C.panel, borderBottomWidth: 1, borderBottomColor: C.line, borderRightWidth: 1, borderRightColor: C.line },
  moreBtn: { width: 40, height: 32, borderRadius: 8, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  moreScrim: { flex: 1, backgroundColor: '#0006' },
  moreMenu: { width: 230, backgroundColor: C.panel, borderRadius: 12, padding: 8, borderWidth: 1, borderColor: C.line, gap: 4 },
  moreTitle: { color: C.dim, fontSize: 11, fontWeight: '700', paddingHorizontal: 6, paddingTop: 2 },
  moreGrid: { flexDirection: 'row', gap: 6, padding: 4 },
  moreSep: { height: 1, backgroundColor: C.line, marginVertical: 2 },
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 8, borderRadius: 8 },
  moreText: { color: C.text, fontSize: 14, fontWeight: '600' },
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
  ghost: { borderWidth: 0, opacity: 0.3 },
  beyond: { position: 'absolute', top: 0, bottom: 0, right: -10000, backgroundColor: C.bg },
  outside: { position: 'absolute', top: 0, bottom: 0, right: -10000, backgroundColor: '#00000088' },
  note: { position: 'absolute', borderRadius: 3, borderWidth: 1, borderColor: '#ffffff55', overflow: 'hidden' },
  noteSel: { borderColor: '#fff', borderWidth: 2, opacity: 1 },
  panel: { backgroundColor: '#24242a', borderTopWidth: 1, borderTopColor: '#ffffff26', paddingHorizontal: 10, paddingTop: 8, paddingBottom: 8, gap: 8 },
  panelHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  panelKnobs: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 2 },
  panelRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bubbleDot: { width: 10, height: 10, borderRadius: 5 },
  bubbleTitle: { color: C.text, fontSize: 14, fontWeight: '700', flex: 1 },
  bubbleSub: { color: C.dim, fontSize: 11 },
  bubbleClose: { width: 28, height: 28, borderRadius: 14, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  playheadMirror: { opacity: 0.45 },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: '#fff' },
  hint: { color: C.dim, fontSize: 10, padding: 6, textAlign: 'center' },
});

/**
 * The pad's sound inside a note, in real time: from the pad's Start at the song tempo (and its
 * tune, unless TIME LOCK), cut off where the note ends; empty after the sound ends.
 */
const NoteWave = React.memo(function NoteWave({ track, pad, ticks, width, height, bpm, color }: { track: Track; pad: number; ticks: number; width: number; height: number; bpm: number; color: string }) {
  const ps = track.pads[pad];
  const cacheVersion = useEngineCacheVersion();
  const d = useMemo(() => {
    if (!ps?.label || width < 6 || height < 6) return '';
    const inf = Daw.getSampleInfo(track.slot, pad);
    if (!inf.frames) return '';
    const sr = inf.sampleRate || 48000;
    const start = Math.min(ps.start, inf.frames - 1);
    const end = ps.end < 0 || ps.end > inf.frames ? inf.frames : ps.end;
    const rate = ps.timeLock ? 1 : Math.pow(2, ps.pitch / 12);
    const framesPerTick = ((sr * 60) / (bpm * PPQ)) * rate;
    const noteFrames = ticks * framesPerTick;
    const shown = Math.min(noteFrames, end - start);
    const cols = Math.max(1, Math.round((shown / noteFrames) * width));
    const p = Daw.getPeaks(track.slot, pad, start, start + shown, cols);
    if (p.length < 2) return '';
    const mid = height / 2;
    const amp = height / 2 - 2;
    let out = '';
    for (let x = 0; x < cols && x * 2 + 1 < p.length; x++) {
      const top = mid - p[x * 2 + 1] * amp;
      const bottom = Math.max(top + 1, mid - p[x * 2] * amp);
      out += `M${x + 0.5} ${top.toFixed(1)}V${bottom.toFixed(1)}`;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track.slot, pad, ps?.label, ps?.start, ps?.end, ps?.pitch, ps?.timeLock, ps?.version, ticks, Math.round(width), height, bpm, cacheVersion]);
  if (!d) return null;
  return (
    <Svg pointerEvents="none" width={width} height={height} style={StyleSheet.absoluteFill}>
      <Path d={d} stroke={color} strokeOpacity={0.9} strokeWidth={1} />
    </Svg>
  );
});
