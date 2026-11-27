import { A, themed } from '../theme';
import React, { useMemo, useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Dimensions, LayoutChangeEvent, PanResponder, Pressable, StyleSheet, Text, View } from 'react-native';

import { PPQ } from '../../modules/daw-engine';
import { C } from '../ui';
import { BarMenu } from './BottomBar';
import { useHelp } from './help';
import { BAR, Note } from './model';

/**
 * The note-property lane under the piano roll (like FL Studio's event lane): one stem per note,
 * for the attribute picked on the left. Drag across it to draw values onto the notes.
 */
type Attr = {
  short: string;
  name: string;
  /** Centre line instead of a floor (pan, pitch, Mod X, shift). */
  bipolar: boolean;
  get: (n: Note, step: number) => number; // 0..1
  set: (v: number, n: Note, step: number) => Partial<Note>;
  show: (n: Note, step: number) => string;
  /** Default value (double-tap a handle). */
  reset: (n: Note, step: number) => Partial<Note>;
};

const pct = (v: number) => `${Math.round(v * 100)}%`;
const gridOf = (n: Note, step: number) => Math.round(n.tick / step) * step;
const maxShift = (step: number) => Math.max(1, Math.floor(step / 2) - 1);

export const NOTE_ATTRS: Attr[] = [
  { short: 'Vel', name: 'Velocity', bipolar: false, get: (n) => n.vel, set: (v) => ({ vel: Math.max(0.01, v) }), show: (n) => `${Math.round(n.vel * 127)}`, reset: () => ({ vel: 0.8 }) },
  { short: 'Rel', name: 'Release', bipolar: false, get: (n) => n.rel ?? 0.5, set: (v) => ({ rel: v }), show: (n) => pct(n.rel ?? 0.5), reset: () => ({ rel: 0.5 }) },
  {
    short: 'Pan', name: 'Pan', bipolar: true,
    get: (n) => ((n.pan ?? 0) + 1) / 2,
    set: (v) => ({ pan: v * 2 - 1 }),
    show: (n) => { const p = n.pan ?? 0; return Math.abs(p) < 0.02 ? 'C' : p < 0 ? `L${Math.round(-p * 100)}` : `R${Math.round(p * 100)}`; },
    reset: () => ({ pan: 0 }),
  },
  {
    short: 'Pitch', name: 'Fine pitch', bipolar: true,
    get: (n) => ((n.cents ?? 0) + 50) / 100,
    set: (v) => ({ cents: Math.round(v * 100 - 50) }),
    show: (n) => { const c = Math.round(n.cents ?? 0); return `${c > 0 ? '+' : ''}${c} ct`; },
    reset: () => ({ cents: 0 }),
  },
  {
    short: 'ModX', name: 'Mod X · Cutoff', bipolar: true,
    get: (n) => n.modx ?? 0.5,
    set: (v) => ({ modx: v }),
    show: (n) => { const m = n.modx ?? 0.5; return Math.abs(m - 0.5) < 0.01 ? 'Open' : m < 0.5 ? `LP ${pct((0.5 - m) * 2)}` : `HP ${pct((m - 0.5) * 2)}`; },
    reset: () => ({ modx: 0.5 }),
  },
  { short: 'ModY', name: 'Mod Y · Reso', bipolar: false, get: (n) => n.mody ?? 0, set: (v) => ({ mody: v }), show: (n) => pct(n.mody ?? 0), reset: () => ({ mody: 0 }) },
  {
    short: 'Shift', name: 'Shift', bipolar: true,
    get: (n, step) => 0.5 + (n.tick - gridOf(n, step)) / (2 * maxShift(step)),
    set: (v, n, step) => ({ tick: Math.max(0, gridOf(n, step) + Math.round((v - 0.5) * 2 * maxShift(step))) }),
    show: (n, step) => { const d = n.tick - gridOf(n, step); return d === 0 ? 'On grid' : `${d > 0 ? '+' : ''}${Math.round((d / PPQ) * 1000) / 10}% beat`; },
    reset: (n, step) => ({ tick: gridOf(n, step) }),
  },
];

/** Open / closed is remembered while the app runs (across tracks and patterns). */
let laneOpen = false;
/** Full screen starts with the lane closed (just its thin bar). */
let laneOpenFull = false;

/** Lets the piano roll drive the lane: slide anywhere to change the selected note's property. */
export type NoteLaneApi = { grab: (id: string, pageY: number) => boolean; move: (pageX: number, pageY: number) => void; release: () => void };

const PAD = 10; // space above / below the stems
const HIT = 18; // px either side of a stem that a finger catches it

export function NoteLane(props: {
  notes: Note[];
  length: number;
  ppt: number;
  scrollX: number;
  step: number;
  keysWidth: number;
  /** Full-screen view: its own open / closed state, closed to begin with. */
  full?: boolean;
  colorOf: (n: Note) => string;
  /** Selected notes: highlighted; dragging one of them changes all of them together. */
  selectedIds: string[];
  onEdit: (patches: Record<string, Partial<Note>>) => void;
  onBegin: () => void;
  onEnd: () => void;
  apiRef?: React.MutableRefObject<NoteLaneApi | null>;
  /** A tap (no slide) in the lane: deselects the note. */
  onTap?: () => void;
}) {
  const { notes, ppt, scrollX, step, length } = props;
  const [attrIdx, setAttrIdx] = useState(0);
  const [open, setOpenState] = useState(props.full ? laneOpenFull : laneOpen);
  const setOpen = (v: boolean) => {
    if (props.full) laneOpenFull = v;
    else laneOpen = v;
    setOpenState(v);
  };
  const toggleHelp = useHelp('Note lane open');
  const attr = NOTE_ATTRS[attrIdx];
  const [h, setH] = useState(0);
  const [readout, setReadout] = useState<string | null>(null);
  const [grabbed, setGrabbed] = useState<string | null>(null);
  const help = useHelp('Note lane');

  const live = useRef(props);
  live.current = props;
  const liveAttr = useRef(attr);
  liveAttr.current = attr;
  const liveH = useRef(h);
  liveH.current = h;
  // The handle grabbed when the finger went down: it alone follows the finger until release,
  // even when the finger leaves the lane. The value moves with the finger (no jump on touch).
  // Outside the lane the finger moves the value more slowly (fine adjust), at one steady speed, and stays fine until release.
  const drag = useRef<{ id: string | null; v: number; lastY: number; fine: boolean; stem?: boolean; v0?: number; group?: Record<string, number> }>({ id: null, v: 0, lastY: 0, fine: false });
  /** The other selected notes' starting values, when the grabbed note is part of a multi-selection. */
  const groupOf = (id: string) => {
    const p = live.current;
    if (p.selectedIds.length < 2 || !p.selectedIds.includes(id)) return undefined;
    const out: Record<string, number> = {};
    for (const n of p.notes) if (n.id !== id && p.selectedIds.includes(n.id) && n.tick < p.length) out[n.id] = liveAttr.current.get(n, p.step);
    return out;
  };
  const lastTap = useRef({ id: '', at: 0 });
  const box = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const area = useRef<{ measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null>(null);
  // While dragging, values are drawn from a local draft at once (smooth), and written to the
  // project (and so the engine) a few times a second, plus once on release.
  const draft = useRef<Record<string, Partial<Note>>>({});
  const pending = useRef<Record<string, Partial<Note>>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [, redraw] = useState(0);
  const raf = useRef<number | null>(null);
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const p = pending.current;
    pending.current = {};
    if (Object.keys(p).length) live.current.onEdit(p);
  };

  /** Finger at (x, y) in the window: moves the grabbed value by the vertical change since last time. */
  const moveTo = (x: number, y: number) => {
    const d = drag.current;
    const step = y - d.lastY;
    d.lastY = y;
    const b = box.current;
    // Once the finger has left the lane, fine speed stays on everywhere until release.
    if (b && (y < b.y || y > b.y + b.h || x < b.x || x > b.x + b.w)) d.fine = true;
    const inner = Math.max(1, liveH.current - PAD * 2);
    // Outside the lane: one steady, finer speed - the element's whole range spans the
    // screen's full height, top to bottom.
    const scale = d.fine ? Math.min(1, inner / Math.max(inner, Dimensions.get('window').height)) : 1;
    d.v = Math.max(0, Math.min(1, d.v - (step * scale) / inner));
    paint();
  };
  const paint = () => {
    const p = live.current;
    const a = liveAttr.current;
    const d = drag.current;
    if (!d.id) return;
    const n0 = p.notes.find((q) => q.id === d.id);
    if (!n0) return;
    let v = d.v;
    if (a.bipolar && Math.abs(v - 0.5) < 0.012) v = 0.5;
    const n = { ...n0, ...draft.current[d.id] };
    const patch = a.set(v, n, p.step);
    draft.current[d.id] = { ...draft.current[d.id], ...patch };
    pending.current[d.id] = { ...pending.current[d.id], ...patch };
    // The rest of a multi-selection moves by the same amount.
    if (d.group) {
      const delta = d.v - (d.v0 ?? d.v);
      for (const id in d.group) {
        const m0 = p.notes.find((q) => q.id === id);
        if (!m0) continue;
        let w = Math.max(0, Math.min(1, d.group[id] + delta));
        if (a.bipolar && Math.abs(w - 0.5) < 0.012) w = 0.5;
        const pt = a.set(w, { ...m0, ...draft.current[id] }, p.step);
        draft.current[id] = { ...draft.current[id], ...pt };
        pending.current[id] = { ...pending.current[id], ...pt };
      }
    }
    if (!timer.current) timer.current = setTimeout(flush, 70);
    setReadout(`${a.name}: ${a.show({ ...n, ...patch }, p.step)}`);
    if (raf.current === null) {
      raf.current = requestAnimationFrame(() => {
        raf.current = null;
        redraw((k) => k + 1);
      });
    }
  };

  const end = () => {
    setGrabbed(null);
    if (!drag.current.id) return;
    drag.current.id = null;
    flush();
    draft.current = {};
    setReadout(null);
    live.current.onEnd();
  };

  /** Grab a note's handle at the steady fine speed (whole range = screen height). */
  const grabAt = (id: string, pageY: number) => {
    const p = live.current;
    const n = p.notes.find((q) => q.id === id);
    if (!n || n.tick >= p.length) return false;
    const v0 = liveAttr.current.get(n, p.step);
    drag.current = { id, v: v0, v0, lastY: pageY, fine: true, group: groupOf(id) };
    draft.current = {};
    p.onBegin();
    setGrabbed(id);
    setReadout(`${liveAttr.current.name}: ${liveAttr.current.show(n, p.step)}`);
    return true;
  };
  if (props.apiRef) props.apiRef.current = { grab: grabAt, move: (x, y) => drag.current.id && moveTo(x, y), release: () => end() };

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const p = live.current;
          const a = liveAttr.current;
          const x = e.nativeEvent.locationX;
          const y = e.nativeEvent.locationY;
          const inner = Math.max(1, liveH.current - PAD * 2);
          // Grab the nearest stem; where notes share a time (drums), the handle nearest the finger.
          let best: { id: string; dx: number; dy: number; v: number } | null = null;
          for (const n of p.notes) {
            if (n.tick >= p.length) continue;
            const dx = Math.abs((n.tick - p.scrollX) * p.ppt - x);
            if (dx > HIT) continue;
            const v = a.get(n, p.step);
            const dy = Math.abs(PAD + (1 - v) * inner - y);
            if (!best || dx < best.dx - 2 || (Math.abs(dx - best.dx) <= 2 && dy < best.dy)) best = { id: n.id, dx, dy, v };
          }
          box.current = null;
          area.current?.measureInWindow((bx, by, bw, bh) => (box.current = { x: bx, y: by, w: bw, h: bh }));
          // Away from any handle with a note selected: slide to change the selected note.
          if (!best) {
            drag.current = { id: null, v: 0, lastY: 0, fine: false };
            if (p.selectedIds.length) grabAt(p.selectedIds[0], e.nativeEvent.pageY);
            return;
          }
          drag.current = { id: best.id, v: best.v, v0: best.v, lastY: e.nativeEvent.pageY, fine: false, stem: true, group: groupOf(best.id) };
          draft.current = {};
          p.onBegin();
          setGrabbed(best.id);
          paint();
        },
        onPanResponderMove: (_e, g) => moveTo(g.moveX, g.moveY),
        onPanResponderRelease: (_e, g) => {
          const stem = drag.current.stem ? drag.current.id : null;
          end();
          if (Math.abs(g.dx) >= 5 || Math.abs(g.dy) >= 5) return;
          if (!stem) {
            live.current.onTap?.();
            return;
          }
          // Double-tap a handle: back to its default value.
          const now = Date.now();
          if (lastTap.current.id === stem && now - lastTap.current.at < 300) {
            lastTap.current = { id: '', at: 0 };
            const p = live.current;
            const n = p.notes.find((q) => q.id === stem);
            if (n) {
              p.onBegin();
              p.onEdit({ [stem]: liveAttr.current.reset(n, p.step) });
              p.onEnd();
            }
          } else lastTap.current = { id: stem, at: now };
        },
        onPanResponderTerminate: () => end(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const inner = Math.max(1, h - PAD * 2);
  const yOf = (v: number) => PAD + (1 - v) * inner;
  const base = attr.bipolar ? yOf(0.5) : h - PAD;
  const beats: number[] = [];
  if (ppt > 0) for (let t = Math.floor(scrollX / PPQ) * PPQ; (t - scrollX) * ppt < 2000; t += PPQ) beats.push(t);
  // Selected note last, so its stem is on top.
  // Grabbed, then selected note drawn last, so its stem is on top.
  const top = (n: Note) => (n.id === grabbed ? 2 : props.selectedIds.includes(n.id) ? 1 : 0);
  const shown = notes
    .map((n) => (draft.current[n.id] ? { ...n, ...draft.current[n.id] } : n))
    .filter((n) => n.tick < length).sort((a, b) => (top(a) - top(b) || a.vel - b.vel));

  if (!open) {
    return (
      <Pressable ref={toggleHelp as never} style={styles.closed} onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel="Open note lane">
        <View style={[styles.closedLeft, { width: props.keysWidth }]}>
          <View style={styles.arrowSmall}>
            <MaterialCommunityIcons name="chevron-up" size={20} color={C.text} />
          </View>
        </View>
        <Text style={styles.closedText}>{readout ?? attr.name}</Text>
      </Pressable>
    );
  }
  return (
    <View style={styles.lane}>
      <View style={[styles.left, { width: props.keysWidth }]}>
        <BarMenu label="Note property" value={attr.short} current={attr.name} options={NOTE_ATTRS.map((a) => a.name)} onPick={setAttrIdx} list />
        <View style={{ flex: 1 }} />
        <Pressable ref={toggleHelp as never} onPress={() => setOpen(false)} hitSlop={4} accessibilityRole="button" accessibilityLabel="Close note lane" style={({ pressed }) => [styles.arrow, pressed && { opacity: 0.6 }]}>
          <MaterialCommunityIcons name="chevron-down" size={20} color={C.text} />
        </Pressable>
      </View>
      <View
        ref={((n: never) => {
          area.current = n;
          (help as (n: never) => void)(n);
        }) as never}
        style={styles.area} onLayout={(e: LayoutChangeEvent) => setH(e.nativeEvent.layout.height)} {...responder.panHandlers}>
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {beats.map((t) => (
            <View key={t} style={[styles.vline, { left: (t - scrollX) * ppt }, t % BAR === 0 && styles.vbar]} />
          ))}
          {attr.bipolar ? <View style={[styles.mid, { top: base }]} /> : null}
          <View style={[styles.outside, { left: (length - scrollX) * ppt }]} />
          {h > 0 &&
            shown.map((n) => {
              const x = (n.tick - scrollX) * ppt;
              if (x < -10 || x > 3000) return null;
              const y = yOf(attr.get(n, step));
              const col = props.colorOf(n);
              const sel = props.selectedIds.includes(n.id) || n.id === grabbed;
              return (
                <React.Fragment key={n.id}>
                  <View style={[styles.stem, { left: x + 2, top: Math.min(y, base), height: Math.max(1, Math.abs(base - y)), backgroundColor: col }]} />
                  <View style={[styles.head, { left: x - 2, top: y - 5, backgroundColor: col }, sel && styles.headSel]} />
                </React.Fragment>
              );
            })}
          {readout ? <Text style={styles.readout}>{readout}</Text> : null}
        </View>
      </View>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  lane: { height: 130, flexDirection: 'row', backgroundColor: A('#16161a'), borderTopWidth: 1, borderTopColor: C.line },
  left: { alignItems: 'center', paddingVertical: 8, borderRightWidth: 1, borderRightColor: C.line },
  arrow: { width: 44, height: 32, borderRadius: 8, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  closed: { height: 22, flexDirection: 'row', alignItems: 'center', backgroundColor: A('#16161a'), borderTopWidth: 1, borderTopColor: C.line },
  arrowSmall: { width: 40, height: 18, borderRadius: 6, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  closedLeft: { alignItems: 'center' },
  closedText: { color: C.dim, fontSize: 11, fontWeight: '700', marginLeft: 8 },
  area: { flex: 1, overflow: 'hidden' },
  vline: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: A('#ffffff12') },
  vbar: { backgroundColor: A('#ffffff33') },
  mid: { position: 'absolute', left: 0, right: 0, height: 1, backgroundColor: A('#ffffff30') },
  outside: { position: 'absolute', top: 0, bottom: 0, right: -10000, backgroundColor: A('#00000088') },
  stem: { position: 'absolute', width: 3, borderRadius: 1.5 },
  head: { position: 'absolute', width: 11, height: 11, borderRadius: 6, borderWidth: 1, borderColor: A('#ffffff80') },
  headSel: { borderColor: A('#fff'), borderWidth: 2 },
  readout: { position: 'absolute', top: 4, left: 8, color: C.text, fontSize: 12, fontWeight: '800', backgroundColor: A('#000a'), paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, overflow: 'hidden' },
}));
