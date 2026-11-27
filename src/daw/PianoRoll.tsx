import { A, isDark, playheadColor, themed } from '../theme';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { LayoutChangeEvent, PanResponder, StyleSheet, Text, View } from 'react-native';

import { Daw, PAD_BASE_NOTE, PPQ, useEngineCacheVersion } from '../../modules/daw-engine';
import { useSoundingNotes } from '../../modules/daw-engine/useExtNotes';

const always = () => true;
import Svg, { Path } from 'react-native-svg';
import { C } from '../ui';
import { activePattern, hasPads, partLength, Pattern, setPartLength, trimPart, SYNTH_NOTE_COLOR, BAR, padColor, isInstrument, MidiClip, Note, noteName, Project, Track, uid } from './model';
import { getTransportNow, useStore, useTransportListener } from './store';
import { useHelp } from './help';
import { PatternRuler, RULER_H } from './PatternRuler';
import { useZoomHandler } from './zoom';
import { BarErase, BarMenu, BarLength, BarPaste, BarPattern, BarSpacer, BottomBar } from './BottomBar';
import { IconButton } from '../ui';
import { NoteLane, NoteLaneApi } from './NoteLane';

const KEYS_W = 64;
/** Copied notes (ticks from the first one), shared by every track and pattern until the next copy. */
let clipboard: Note[] | null = null;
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

  /** Selected notes: one from a tap, several from a long-press box on empty space. */
  const [sel, setSel] = useState<string[]>([]);
  const selRef = useRef<string[]>([]);
  const setSelectedNote = (id: string | null) => setSel(id ? [id] : []);
  const selKey = sel.join(',');
  /** Long-press on empty space then drag: the selection box, in pattern coordinates (ticks / rows). */
  const [box, setBox] = useState<{ t0: number; r0: number; t1: number; r1: number } | null>(null);
  const lastTap = useRef({ id: '', at: 0 });
  const [hasClip, setHasClip] = useState(!!clipboard);
  /** Copy the selected notes (kept for Paste, across tracks and patterns). */
  const copySel = () => {
    const ns = live.current.clip.notes.filter((x) => selRef.current.includes(x.id));
    if (!ns.length) return;
    const minT = Math.min(...ns.map((x) => x.tick));
    clipboard = ns.map((x) => ({ ...x, tick: x.tick - minT }));
    setHasClip(true);
  };
  const deleteSel = () => {
    const ids = selRef.current;
    if (!ids.length) return;
    setClip((c) => ({ ...c, notes: c.notes.filter((x) => !ids.includes(x.id)) }));
    setSel([]);
  };
  /** Paste: the copied notes at the playhead (on the grid), selected afterwards. */
  const pasteAt = () => {
    const v = live.current;
    const rel = getTransportNow().tick - v.clip.start;
    const at = rel >= 0 && rel < v.clip.length ? Math.floor(rel / v.step) * v.step : 0;
    return (clipboard ?? []).map((n) => ({ ...n, id: uid('n'), tick: at + n.tick })).filter((n) => n.tick < 64 * BAR);
  };
  /** Existing notes the paste would land on: any note sharing a column (overlapping in time) with a pasted note, in any row. */
  const hitBy = (copies: Note[], notes: Note[]) => notes.filter((x) => copies.some((n) => n.tick < x.tick + x.length && x.tick < n.tick + n.length));
  const pasteConflicts = () => hitBy(pasteAt(), live.current.clip.notes).length > 0;
  const paste = (mode: 'replace' | 'add' = 'add') => {
    const copies = pasteAt();
    if (!copies.length) return;
    const end = Math.max(...copies.map((n) => n.tick + 1));
    setClip((c) => {
      const gone = mode === 'replace' ? new Set(hitBy(copies, c.notes).map((x) => x.id)) : new Set<string>();
      return { ...c, length: end > c.length ? Math.min(64 * BAR, Math.ceil(end / BAR) * BAR) : c.length, notes: [...c.notes.filter((x) => !gone.has(x.id)), ...copies] };
    });
    setSel(copies.map((n) => n.id));
  };
  const laneApi = useRef<NoteLaneApi | null>(null);
  /** A note is being dragged: the bubble hides until it is let go. */
  const [moving, setMovingState] = useState<false | 'move' | 'len'>(false);
  /** Which drag is on: its handle stays, the other one hides. */
  const setMoving = (v: boolean | 'move' | 'len') => {
    setMovingState(v === true ? 'move' : v);
    // A drag closes the bubble for good (it doesn't come back on release).
    if (v) setBubbleOpen(false);
  };
  /** The bubble and move handle wait out the double-tap window, so a double-tap delete never flashes them. */
  const [bubbleFor, setBubbleFor] = useState<string>('');
  const bubbleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Selecting a note shows its move handle; tapping the selected note shows its bubble. */
  const [bubbleOpen, setBubbleOpen] = useState(false);
  const toggleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Long press on a note: select it and open its bubble at once (without playing it). */
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const cancelPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };
  useEffect(() => {
    if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    if (!selKey) {
      setBubbleFor('');
      setBubbleOpen(false);
      return;
    }
    bubbleTimer.current = setTimeout(() => setBubbleFor(selKey), 300);
    return () => {
      if (bubbleTimer.current) clearTimeout(bubbleTimer.current);
    };
  }, [selKey]);
  selRef.current = sel;
  /** Moves the given notes by whole grid steps / rows from where they started (kept inside the part). */
  const moveGroup = (orig: Record<string, { tick: number; row: number }>, dt: number, dr: number) => {
    const v = live.current;
    const os = Object.values(orig);
    if (!os.length) return;
    const minT = Math.min(...os.map((o) => o.tick));
    const maxT = Math.max(...os.map((o) => o.tick));
    const minR = Math.min(...os.map((o) => o.row));
    const maxR = Math.max(...os.map((o) => o.row));
    const t = Math.max(-minT, Math.min(v.clip.length - v.step - maxT, dt));
    const r = Math.max(-minR, Math.min(v.rows.length - 1 - maxR, dr));
    setClip((c) => ({ ...c, notes: c.notes.map((x) => (orig[x.id] ? { ...x, tick: orig[x.id].tick + t, pitch: v.rows[orig[x.id].row + r] } : x)) }), false);
    return r;
  };
  /** Moved notes go to the end of the list, so they are drawn (and tapped) on top. */
  const raise = (ids: string[]) =>
    setClip((c) => {
      const up = c.notes.filter((x) => ids.includes(x.id));
      return up.length ? { ...c, notes: [...c.notes.filter((x) => !ids.includes(x.id)), ...up] } : c;
    }, false);
  const origOf = (ids: string[]) => {
    const v = live.current;
    const o: Record<string, { tick: number; row: number }> = {};
    for (const n of v.clip.notes) if (ids.includes(n.id)) o[n.id] = { tick: n.tick, row: v.rows.indexOf(n.pitch) };
    return o;
  };

  const preview = (pitch: number, vel = live.current.velocity, pan = 0, cents = 0) => {
    Daw.previewNote(live.current.track.slot, pitch, vel, pan, cents);
    setTimeout(() => Daw.noteOff(live.current.track.slot, pitch), 220);
  };

  type G = { mode: 'scroll' | 'move' | 'resize' | 'attr' | 'box' | 'none'; group?: Record<string, { tick: number; row: number }>; id?: string; x: number; y: number; moved: boolean; t0: number; len0: number; p0: number; sx: number; sy: number; tick: number; pitch: number; dx: number; dy: number; edge: number };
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
    if (st.group) {
      // Dragging a note of a multi-selection moves the whole selection.
      moveGroup(st.group, snap(st.t0 + shift) - st.t0, Math.floor((st.y + st.dy + v.scroll.y) / v.rowH) - Math.floor((st.y + st.sy) / v.rowH));
      return;
    }
    const tick = Math.max(0, Math.min(64 * BAR - v.step, v.clip.length + GHOST - v.step, snap(st.t0 + shift)));
    const rowIdx = Math.max(0, Math.min(v.rows.length - 1, Math.floor((st.y + st.dy + v.scroll.y) / v.rowH)));
    const pitch = v.rows[rowIdx];
    setClip((c) => ({ ...c, length: fit(tick + 1, c.length), notes: c.notes.map((n) => (n.id === st.id ? { ...n, tick, pitch } : n)) }), false);
  };

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        // Never steal a touch from a child (the note bubble buttons, the move handle) when the finger
        // jitters: the grid only takes touches that start on it.
        onMoveShouldSetPanResponder: () => false,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const v = live.current;
          const x = e.nativeEvent.locationX;
          const y = e.nativeEvent.locationY;
          const tick = v.scroll.x + x / v.ppt;
          const row = Math.floor((y + v.scroll.y) / v.rowH);
          const pitch = v.rows[row] ?? -1;
          // Notes past the part's end are kept but hidden, so they can't be touched either.
          // Stacked notes: the one drawn on top (the last in the list) is the one you touch.
          let note: Note | undefined;
          for (let i = v.clip.notes.length - 1; i >= 0 && !note; i--) {
            const n = v.clip.notes[i];
            if (n.tick < v.clip.length && n.pitch === pitch && tick >= n.tick && tick <= n.tick + n.length) note = n;
          }
          g.current = { mode: 'scroll', x, y, moved: false, t0: 0, len0: 0, p0: pitch, sx: v.scroll.x, sy: v.scroll.y, tick, pitch, dx: 0, dy: 0, edge: 0 };
          longPressed.current = false;
          cancelPress();
          if (!note) {
            // Long-press empty space: start a selection box from here.
            pressTimer.current = setTimeout(() => {
              pressTimer.current = null;
              if (g.current.moved) return;
              g.current.mode = 'box';
              const r = Math.floor((y + v.scroll.y) / v.rowH);
              setBox({ t0: tick, r0: r, t1: tick, r1: r });
            }, 450);
          }
          if (note) {
            const id = note.id;
            pressTimer.current = setTimeout(() => {
              pressTimer.current = null;
              if (g.current.moved || g.current.id !== id) return;
              longPressed.current = true;
              setSelectedNote(id);
              setBubbleFor(id);
              setBubbleOpen(true); // silent: a long press doesn't play the note
            }, 450);
          }
          if (note) {
            const edge = (note.tick + note.length - tick) * v.ppt < 12;
            const inGroup = !edge && selRef.current.length > 1 && selRef.current.includes(note.id);
            g.current = { ...g.current, mode: edge ? 'resize' : 'move', id: note.id, t0: note.tick, len0: note.length, p0: note.pitch, group: inGroup ? origOf(selRef.current) : undefined };
            beginGesture();
          }
        },
        onPanResponderMove: (_e, s) => {
          const v = live.current;
          const st = g.current;
          if (st.mode === 'box') {
            st.moved = true;
            const t1 = v.scroll.x + (st.x + s.dx) / v.ppt;
            const r1 = Math.floor((st.y + s.dy + v.scroll.y) / v.rowH);
            setBox((b) => (b ? { ...b, t1, r1 } : b));
            return;
          }
          if (st.mode === 'attr') {
            if (!st.moved && (Math.abs(s.dx) > 4 || Math.abs(s.dy) > 4)) st.moved = true;
            if (st.moved) laneApi.current?.move(s.moveX, s.moveY);
            return;
          }
          if (!st.moved && (Math.abs(s.dx) > 4 || Math.abs(s.dy) > 4)) {
            st.moved = true;
            cancelPress();
            // Scrolling keeps the selection; dragging another note drops it.
            if (selRef.current.length && st.id && !selRef.current.includes(st.id)) setSelectedNote(null);
            if (st.mode === 'move' || st.mode === 'resize') setMoving(st.mode === 'resize' ? 'len' : 'move');
            if (st.mode === 'move' && st.id) raise(st.group ? Object.keys(st.group) : [st.id]);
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
          setMoving(false);
          cancelPress();
          const v = live.current;
          const st = g.current;
          if (st.mode === 'box') {
            // Select every note the box touches, and show the bubble for them.
            setBox((b) => {
              if (b) {
                const ta = Math.min(b.t0, b.t1), tb = Math.max(b.t0, b.t1);
                const ra = Math.min(b.r0, b.r1), rb = Math.max(b.r0, b.r1);
                const ids = v.clip.notes
                  .filter((n) => {
                    const r = v.rows.indexOf(n.pitch);
                    return n.tick < v.clip.length && r >= ra && r <= rb && n.tick < tb && n.tick + n.length > ta;
                  })
                  .map((n) => n.id);
                setSel(ids);
                if (ids.length) {
                  setBubbleFor(ids.join(','));
                  setBubbleOpen(true);
                }
              }
              return null;
            });
            return;
          }
          if (st.mode === 'attr') {
            laneApi.current?.release();
            if (st.moved) return;
          }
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
          if (st.id && longPressed.current) {
            longPressed.current = false;
            return;
          }
          if (st.id) {
            // Double-tap a note: delete it. Single tap: select it (its lane handle lights up) and play it.
            const now = Date.now();
            if (lastTap.current.id === st.id && now - lastTap.current.at < 300) {
              const id = st.id;
              lastTap.current = { id: '', at: 0 };
              if (toggleTimer.current) clearTimeout(toggleTimer.current);
              setClip((c) => ({ ...c, notes: c.notes.filter((x) => x.id !== id) }));
              setSelectedNote(null);
              return;
            }
            lastTap.current = { id: st.id, at: now };
            const n = v.clip.notes.find((x) => x.id === st.id);
            if (!(selRef.current.length === 1 && selRef.current[0] === st.id)) setBubbleOpen(false);
            setSelectedNote(st.id);
            if (n) preview(n.pitch, n.vel, n.pan ?? 0, n.cents ?? 0);
            return;
          }
          if (selRef.current.length) {
            // With a note selected, a tap elsewhere only deselects it (no new note).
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
          setMoving(false);
          cancelPress();
          if (g.current.mode === 'attr') laneApi.current?.release();
          if (g.current.mode === 'box') setBox(null);
          if (g.current.mode === 'move' || g.current.mode === 'resize') endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // The move handle after the selected note: drags it in time (by grid steps) and pitch (by rows).
  const mv = useRef<{ id: string; orig: Record<string, { tick: number; row: number }>; dt: number; dr: number }>({ id: '', orig: {}, dt: 0, dr: 0 });
  const moveHelp = useHelp('Note move');
  const moveResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          const orig = origOf(selRef.current);
          if (!Object.keys(orig).length) return;
          mv.current = { id: 'group', orig, dt: 0, dr: 0 };
          setMoving('move');
          beginGesture();
          raise(Object.keys(orig));
        },
        onPanResponderMove: (_e, gs) => {
          const v = live.current;
          const m = mv.current;
          if (!m.id) return;
          const dt = Math.round(gs.dx / v.ppt / v.step) * v.step;
          const dr = Math.round(gs.dy / v.rowH);
          if (dt === m.dt && dr === m.dr) return;
          const rowMoved = dr !== m.dr;
          m.dt = dt;
          m.dr = dr;
          const r = moveGroup(m.orig, dt, dr);
          // One note: play it at its new pitch.
          const ids = Object.keys(m.orig);
          if (rowMoved && ids.length === 1 && r !== undefined) {
            const n = v.clip.notes.find((x) => x.id === ids[0]);
            if (n) preview(v.rows[m.orig[ids[0]].row + r], n.vel, n.pan ?? 0, n.cents ?? 0);
          }
        },
        onPanResponderRelease: () => {
          if (!mv.current.id) return;
          mv.current.id = '';
          setMoving(false);
          trimNow();
          endGesture();
        },
        onPanResponderTerminate: () => {
          if (!mv.current.id) return;
          mv.current.id = '';
          setMoving(false);
          endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // The length handle under the selected note's end: drags its length by grid steps.
  const ln = useRef<{ id: string; len0: Record<string, number> }>({ id: '', len0: {} });
  const lenHelp = useHelp('Note length');
  const lenResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          const len0: Record<string, number> = {};
          for (const n of live.current.clip.notes) if (selRef.current.includes(n.id)) len0[n.id] = n.length;
          if (!Object.keys(len0).length) return;
          ln.current = { id: 'group', len0 };
          setMoving('len');
          beginGesture();
        },
        onPanResponderMove: (_e, gs) => {
          const v = live.current;
          const l = ln.current;
          if (!l.id) return;
          const d = Math.round(gs.dx / v.ppt / v.step) * v.step;
          setClip((c) => ({ ...c, notes: c.notes.map((x) => (l.len0[x.id] !== undefined ? { ...x, length: Math.max(v.step, Math.min(c.length - x.tick, l.len0[x.id] + d)) } : x)) }), false);
        },
        onPanResponderRelease: () => {
          if (!ln.current.id) return;
          ln.current.id = '';
          setMoving(false);
          endGesture();
        },
        onPanResponderTerminate: () => {
          if (!ln.current.id) return;
          ln.current.id = '';
          setMoving(false);
          endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const quantize = () => setClip((c) => ({ ...c, notes: c.notes.map((n) => ({ ...n, tick: Math.min(c.length - step, Math.round(n.tick / step) * step), length: Math.max(step, Math.round(n.length / step) * step) })) }));
  const setLength = (bars: number) => setClip((c) => ({ ...c, length: bars * BAR }));
  // Zooming out stops once the whole pattern fits on screen.
  const minPpt = (len = live.current.clip.length, w = live.current.size.w) => (w > 0 ? Math.min(0.8, w / len) : 0.02);
  const pptNow = useRef(ppt);
  pptNow.current = ppt;
  useZoomHandler(
    (f) => setPpt((p) => Math.max(minPpt(), Math.min(0.8, p * f))),
    () => ({ min: minPpt(), max: 0.8, value: pptNow.current, set: (v) => setPpt(Math.max(minPpt(), Math.min(0.8, v))) }),
  );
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

  // Stacked notes (same row, overlapping in time): each stretch where 2+ notes overlap, with
  // how many notes are stacked there (the most at any point).
  const overlaps = useMemo(() => {
    const out: { row: number; from: number; to: number; count: number }[] = [];
    const byPitch = new Map<number, Note[]>();
    for (const n of clip.notes) if (n.tick < clip.length) byPitch.set(n.pitch, [...(byPitch.get(n.pitch) ?? []), n]);
    for (const [pitch, ns] of byPitch) {
      const row = rows.indexOf(pitch);
      if (row < 0 || ns.length < 2) continue;
      const ev: [number, number][] = [];
      for (const n of ns) ev.push([n.tick, 1], [Math.min(n.tick + n.length, clip.length), -1]);
      ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let depth = 0;
      let cur: { row: number; from: number; to: number; count: number } | null = null;
      for (const [t, d] of ev) {
        depth += d;
        if (depth >= 2) {
          if (!cur) cur = { row, from: t, to: t, count: depth };
          cur.count = Math.max(cur.count, depth);
        } else if (cur) {
          cur.to = t;
          out.push(cur);
          cur = null;
        }
      }
    }
    return out;
  }, [clip.notes, clip.length, rows]);
  const firstRow = Math.max(0, Math.floor(scroll.y / rowH));
  const lastRow = Math.min(rows.length - 1, Math.ceil((scroll.y + size.h) / rowH));
  const stepsVisible = size.w > 0 ? Math.ceil(size.w / (step * ppt)) + 1 : 0;
  const firstStep = Math.floor(scroll.x / step);
  const label = (pitch: number) => (drum ? track.pads[pitch - PAD_BASE_NOTE]?.label || `Pad ${pitch - PAD_BASE_NOTE + 1}` : noteName(pitch));

  const gridHelp = useHelp('Note grid');
  const keysHelp = useHelp('Note rows');
  const sounding = useSoundingNotes(track.slot, Daw.soundingNotes, always);
  const [tapped, setTapped] = useState<number | null>(null);
  return (
    <View style={styles.root}>
      {focus ? null : (
        <>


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
            const on = sounding.includes(pitch) || tapped === pitch; // lights like the keyboard: playback, keys, pads, controllers
            const i = firstRow + k;
            const black = !drum && [1, 3, 6, 8, 10].includes(pitch % 12);
            return (
              <View
                key={pitch}
                onStartShouldSetResponder={() => true}
                onResponderGrant={() => {
                  setSelectedNote(null);
                  preview(pitch);
                  setTapped(pitch); // lit while the finger is on it
                }}
                onResponderRelease={() => setTapped(null)}
                onResponderTerminate={() => setTapped(null)}
                style={[styles.key, { top: i * rowH - scroll.y, height: rowH }, black && styles.keyBlack, on && { backgroundColor: C.accent }, drum && track.pads[pitch - PAD_BASE_NOTE]?.color ? { borderLeftWidth: 5, borderLeftColor: track.pads[pitch - PAD_BASE_NOTE].color } : null]}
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
                      sel.includes(n.id) && styles.noteSel,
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
                    sel.includes(n.id) && styles.noteSel,
                  ]}
                />
              );
            })}
            {/* Stacked notes: dots in the top-left corner of the overlap, one per note stacked there. */}
            {overlaps.map((o, k) => (
              <View key={`ov${k}`} style={[styles.stackDots, { left: (o.from - scroll.x) * ppt + 3, top: o.row * rowH - scroll.y + 4 }]}>
                {Array.from({ length: Math.min(6, o.count) }, (_, i) => (
                  <View key={i} style={styles.stackDot} />
                ))}
              </View>
            ))}
            <ClipPlayhead clipStart={clip.start} clipLength={clip.length} ppt={ppt} scrollX={scroll.x} mirrorOn={!hideGhost} />
          </View>
          <MiniMap
            notes={clip.notes}
            length={clip.length}
            rows={rows}
            rowH={rowH}
            ppt={ppt}
            scroll={scroll}
            view={size}
            colorOf={(p) => (drum ? padColor(track, p) : SYNTH_NOTE_COLOR)}
            onJump={(x, y) =>
              setScroll({
                x: Math.max(0, Math.min(maxScrollX(), x - size.w / ppt / 2)),
                y: Math.max(0, Math.min(Math.max(0, rows.length * rowH - size.h), y - size.h / 2)),
              })
            }
          />
          {box ? (
            <View
              pointerEvents="none"
              style={[
                styles.selBox,
                {
                  left: (Math.min(box.t0, box.t1) - scroll.x) * ppt,
                  top: Math.min(box.r0, box.r1) * rowH - scroll.y,
                  width: Math.abs(box.t1 - box.t0) * ppt,
                  height: (Math.abs(box.r1 - box.r0) + 1) * rowH,
                },
              ]}
            />
          ) : null}
          {(() => {
            // Selected notes: a bubble of actions above them, a move handle after them and a
            // length handle under the end of the last one.
            const ns = clip.notes.filter((x) => sel.includes(x.id) && x.tick < clip.length && rows.includes(x.pitch));
            if (!ns.length || bubbleFor !== selKey) return null;
            const ids = ns.map((x) => x.id);
            const rowsOf = ns.map((x) => rows.indexOf(x.pitch));
            const minT = Math.min(...ns.map((x) => x.tick));
            const last = ns.reduce((a, x) => (x.tick + x.length > a.tick + a.length ? x : a), ns[0]);
            const left = (minT - scroll.x) * ppt;
            const right = (last.tick + last.length - scroll.x) * ppt - 1;
            const top = Math.min(...rowsOf) * rowH - scroll.y;
            const bottom = (Math.max(...rowsOf) + 1) * rowH - scroll.y;
            const lastBottom = (rows.indexOf(last.pitch) + 1) * rowH - scroll.y;
            const color = drum ? padColor(track, last.pitch) : SYNTH_NOTE_COLOR;
            return (
              <>
                {moving === 'len' ? null : (
                  <View
                    ref={moveHelp as never}
                    accessibilityLabel="Move note"
                    {...moveResponder.panHandlers}
                    style={[styles.moveHandle, { left: right + 12, top: (top + bottom) / 2 - 15, backgroundColor: color }]}
                  >
                    <MaterialCommunityIcons name="cursor-move" size={18} color={A("#111")} />
                  </View>
                )}
                {/* Length handle: hangs under the end of the last note. */}
                {moving === 'move' ? null : (
                  <>
                    <View pointerEvents="none" style={[styles.lenStem, { left: right, top: lastBottom - 1, height: bottom - lastBottom + 14 }]} />
                    <View
                      ref={lenHelp as never}
                      accessibilityLabel="Note length"
                      {...lenResponder.panHandlers}
                      style={[styles.lenHandle, { left: right - 14, top: bottom + 12, backgroundColor: color }]}
                    >
                      <MaterialCommunityIcons name="arrow-left-right" size={18} color={A("#111")} />
                    </View>
                  </>
                )}
              </>
            );
          })()}
        </View>
      </View>
      {/* FL-style lane: velocity, release, pan, pitch, Mod X/Y, shift per note. */}
      <NoteLane
        key={focus ? 'full' : 'normal'}
        full={focus}
        notes={clip.notes}
        length={clip.length}
        ppt={ppt}
        scrollX={scroll.x}
        step={step}
        keysWidth={KEYS_W}
        colorOf={(x) => (drum ? padColor(track, x.pitch) : SYNTH_NOTE_COLOR)}
        selectedIds={sel}
        onEdit={(patches) => setClip((c) => ({ ...c, notes: c.notes.map((x) => (patches[x.id] ? { ...x, ...patches[x.id] } : x)) }), false)}
        onBegin={beginGesture}
        onEnd={endGesture}
        apiRef={laneApi}
        onTap={() => setSelectedNote(null)}
      />
      {/* The tool bar stays in full screen (its zoom panel turns full screen off). */}
      {
        <BottomBar>
          <BarPattern />
          <BarErase label="Clear this track's notes" what={`${track.name}'s notes`} onConfirm={() => setClip((c) => ({ ...c, notes: [] }))} />
          {/* Selection: copy / paste (at the playhead) / delete. */}
          <IconButton icon="content-copy" label="Copy" onPress={copySel} disabled={!sel.length} />
          <BarPaste disabled={!hasClip} conflicts={pasteConflicts} onPaste={paste} />
          <IconButton icon="trash-can-outline" label="Delete notes" onPress={deleteSel} disabled={!sel.length} />
          <BarSpacer />
          {/* Grid: a tap opens the choices (1/4 … 1/32) and Quantize above the button. */}
          <BarMenu label="Grid" value={GRIDS[grid].label} options={GRIDS.map((g) => g.label)} onPick={setGrid} action={{ label: 'Quantize', icon: 'format-align-justify', onPress: quantize }} />
          <BarLength bars={Math.round(clip.length / BAR)} onChange={(n) => setLength(Math.max(1, Math.min(64, n)))} max={64} />
        </BottomBar>
      }
    </View>
  );
}

/**
 * A small map of the whole part in the grid's top-right corner: every note as a dot-line, and a
 * frame for what is on screen. Tap or drag on it to jump there.
 */
function MiniMap(props: {
  notes: Note[];
  length: number;
  rows: number[];
  rowH: number;
  ppt: number;
  scroll: { x: number; y: number };
  view: { w: number; h: number };
  colorOf: (pitch: number) => string;
  onJump: (tick: number, y: number) => void;
}) {
  const W = 72; // 3/4 of the old 96
  // Only the rows that hold notes (one row of margin each side); all rows when there are none.
  const idx = props.notes.map((n) => props.rows.indexOf(n.pitch)).filter((r) => r >= 0);
  const r0 = idx.length ? Math.max(0, Math.min(...idx) - 1) : 0;
  const r1 = idx.length ? Math.min(props.rows.length - 1, Math.max(...idx) + 1) : props.rows.length - 1;
  const span = Math.max(1, r1 - r0 + 1);
  const H = Math.min(90, Math.max(36, span * 3));
  const area = useRef({ r0, span, H });
  area.current = { r0, span, H };
  const help = useHelp('Mini map');
  const live = useRef(props);
  live.current = props;
  const start = useRef({ x: 0, y: 0 });
  const jump = (lx: number, ly: number) => {
    const p = live.current;
    const a = area.current;
    p.onJump((Math.max(0, Math.min(W, lx)) / W) * p.length, (a.r0 + (Math.max(0, Math.min(a.H, ly)) / a.H) * a.span) * p.rowH);
  };
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          start.current = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
          jump(start.current.x, start.current.y);
        },
        onPanResponderMove: (_e, g) => jump(start.current.x + g.dx, start.current.y + g.dy),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const { length, rows, rowH, ppt, scroll, view } = props;
  if (!length || !rows.length || !view.w) return null;
  const fx = W / length;
  const fy = H / span;
  // The visible area, in map rows (clipped to the map).
  const vTop = (scroll.y / rowH - r0) * fy;
  const vBot = vTop + (view.h / rowH) * fy;
  return (
    <View ref={help as never} accessibilityLabel="Mini map" style={[styles.mini, { width: W, height: H }]} {...responder.panHandlers}>
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {props.notes.map((n) => {
          const r = rows.indexOf(n.pitch);
          if (r < 0 || n.tick >= length) return null;
          return (
            <View
              key={n.id}
              style={{ position: 'absolute', left: n.tick * fx, top: (r - r0) * fy, width: Math.max(2, Math.min(n.length, length - n.tick) * fx), height: Math.max(2, fy), backgroundColor: props.colorOf(n.pitch) }}
            />
          );
        })}
        <View
          style={[
            styles.miniView,
            {
              left: Math.max(0, scroll.x * fx),
              top: Math.max(0, Math.min(H - 4, vTop)),
              width: Math.min(W, (view.w / ppt) * fx),
              height: Math.max(4, Math.min(H, vBot) - Math.max(0, Math.min(H - 4, vTop))),
            },
          ]}
        />
      </View>
    </View>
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

const styles = themed(() => StyleSheet.create({
  lenStem: { position: 'absolute', width: 2, height: 14, backgroundColor: A('#fff') },
  lenHandle: { position: 'absolute', width: 30, height: 30, borderRadius: 15, borderWidth: 2, borderColor: A('#fff'), alignItems: 'center', justifyContent: 'center' },
  stackDots: { position: 'absolute', flexDirection: 'row', gap: 2 },
  stackDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: A('#fff'), shadowColor: A('#000'), shadowOpacity: 0.8, shadowRadius: 1.5, shadowOffset: { width: 0, height: 0 } },
  mini: { position: 'absolute', top: 6, right: 6, borderRadius: 6, borderWidth: 1, borderColor: A('#ffffff40'), backgroundColor: isDark() ? '#000000a8' : '#ffffffd0', overflow: 'hidden' },
  miniView: { position: 'absolute', borderWidth: 1.5, borderColor: A('#ffffffcc'), borderRadius: 2 },
  selBox: { position: 'absolute', borderWidth: 1.5, borderColor: A('#ffffffcc'), backgroundColor: A('#ffffff1f') },
  moveHandle: { position: 'absolute', width: 30, height: 30, borderRadius: 15, borderWidth: 2, borderColor: A('#fff'), alignItems: 'center', justifyContent: 'center' },
  rulerRow: { flexDirection: 'row', height: RULER_H },
  rulerCorner: { width: KEYS_W, backgroundColor: C.panel, borderBottomWidth: 1, borderBottomColor: C.line, borderRightWidth: 1, borderRightColor: C.line },
  moreBtn: { width: 40, height: 32, borderRadius: 8, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  moreScrim: { flex: 1, backgroundColor: A('#0006') },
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
  // Piano keys at the left edge: white keys are white in both themes.
  key: { position: 'absolute', left: 0, right: 0, backgroundColor: '#ffffff', borderBottomWidth: 1, borderBottomColor: '#c4c4cc', justifyContent: 'center', paddingLeft: 4 },
  keyBlack: { backgroundColor: '#222226', right: 18 },
  keyText: { fontSize: 10, color: '#333', fontWeight: '700' },
  grid: { flex: 1, overflow: 'hidden' },
  row: { position: 'absolute', left: 0, right: 0, borderBottomWidth: 1, borderBottomColor: A('#ffffff0a') },
  // Black-key rows: a light shade (lighter in the light theme).
  rowBlack: { backgroundColor: isDark() ? '#00000033' : '#0000000d' },
  vline: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: A('#ffffff0a') },
  vbeat: { backgroundColor: A('#ffffff1a') },
  vbar: { backgroundColor: A('#ffffff40') },
  ghost: { borderWidth: 0, opacity: 0.3 },
  beyond: { position: 'absolute', top: 0, bottom: 0, right: -10000, backgroundColor: C.bg },
  outside: { position: 'absolute', top: 0, bottom: 0, right: -10000, backgroundColor: A('#00000088') },
  note: { position: 'absolute', borderRadius: 3, borderWidth: 1, borderColor: A('#ffffff55'), overflow: 'hidden' },
  noteSel: { borderColor: A('#fff'), borderWidth: 2, opacity: 1 },
  panel: { backgroundColor: A('#24242a'), borderTopWidth: 1, borderTopColor: A('#ffffff26'), paddingHorizontal: 10, paddingTop: 8, paddingBottom: 8, gap: 8 },
  panelHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  panelKnobs: { flexDirection: 'row', justifyContent: 'space-around', paddingVertical: 2 },
  panelRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  bubbleDot: { width: 10, height: 10, borderRadius: 5 },
  bubbleTitle: { color: C.text, fontSize: 14, fontWeight: '700', flex: 1 },
  bubbleSub: { color: C.dim, fontSize: 11 },
  bubbleClose: { width: 28, height: 28, borderRadius: 14, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  playheadMirror: { opacity: 0.45 },
  playhead: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: playheadColor() },
  hint: { color: C.dim, fontSize: 10, padding: 6, textAlign: 'center' },
}));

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
