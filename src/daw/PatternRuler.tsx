import { A, playheadColor, themed } from '../theme';
import React, { useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, StyleSheet, Text, View } from 'react-native';

import { Daw, PPQ } from '../../modules/daw-engine';
import { C } from '../ui';
import { useHelp } from './help';
import { activePattern, BAR, mapPattern, Pattern, patternLoop, Project, songLayout } from './model';
import { useStore, useTransportListener } from './store';

export const RULER_H = 28;

/**
 * Ruler with the pattern's selection (dimmed yellow), used by Tracks and the piano roll.
 * Drag its two ends to resize it; tapping or dragging anywhere else (inside it too) moves the
 * playhead.
 * In PAT mode the selection is what loops. scrollPx: how far the view is scrolled, in pixels.
 */
export function PatternRuler({ pattern, ppt, scrollPx }: { pattern: Pattern; ppt: number; scrollPx: number }) {
  const { project, update, beginGesture, endGesture } = useStore();
  const show = project.loopOn; // the transport's loop button shows / hides the selection
  const [w, setW] = useState(0);
  const live = useRef({ pattern, ppt, scrollPx, show });
  live.current = { pattern, ppt, scrollPx, show };
  const rg = useRef<{ mode: 'pos' | 'start' | 'end'; x: number; s: number; e: number; moved: boolean }>({ mode: 'pos', x: 0, s: 0, e: 0, moved: false });
  const unit = () => ((BAR * live.current.ppt) / 4 >= 22 ? PPQ : BAR);
  const snap = (t: number) => Math.round(t / unit()) * unit();
  // A selection reaching an edge follows the pattern when its length changes.
  const setLoop = (s: number, e: number) =>
    update((p) => mapPattern(p, live.current.pattern.id, (x) => ({ ...x, loopStart: s > 0 ? s : undefined, loopEnd: e < x.length ? e : undefined })), false);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const v = live.current;
          const x = e.nativeEvent.locationX + v.scrollPx;
          const { start, end } = patternLoop(v.pattern);
          const xs = start * v.ppt;
          const xe = end * v.ppt;
          // Only the two ends of the selection can be dragged; everywhere else (inside the
          // selection too) taps and drags move the playhead.
          let mode: 'pos' | 'start' | 'end' = 'pos';
          if (v.show && Math.abs(x - xe) < 20) mode = 'end';
          else if (v.show && Math.abs(x - xs) < 20) mode = 'start';
          rg.current = { mode, x, s: start, e: end, moved: false };
          if (mode === 'pos') Daw.setPosition(Math.max(0, Math.min(v.pattern.length, snap(x / v.ppt))));
          else beginGesture();
        },
        onPanResponderMove: (_e, g) => {
          const v = live.current;
          const r = rg.current;
          const len = v.pattern.length;
          if (Math.abs(g.dx) > 4) r.moved = true;
          if (r.mode === 'pos') {
            Daw.setPosition(Math.max(0, Math.min(len, snap((r.x + g.dx) / v.ppt))));
            return;
          }
          if (!r.moved) return;
          const d = snap(g.dx / v.ppt);
          const u = unit();
          if (r.mode === 'start') setLoop(Math.max(0, Math.min(r.e - u, r.s + d)), r.e);
          else setLoop(r.s, Math.min(len, Math.max(r.s + u, r.e + d)));
        },
        onPanResponderRelease: () => {
          const r = rg.current;
          if (r.mode === 'pos') return;
          endGesture();
          // A tap on an end (no drag) moves the playhead like anywhere else.
          if (!r.moved) Daw.setPosition(Math.max(0, Math.min(live.current.pattern.length, snap(r.x / live.current.ppt))));
        },
        onPanResponderTerminate: () => {
          if (rg.current.mode !== 'pos') endGesture();
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const { start, end } = patternLoop(pattern);
  const barPx = BAR * ppt;
  const step = barPx < 40 ? 4 : barPx < 70 ? 2 : 1;
  const first = Math.max(0, Math.floor(scrollPx / barPx));
  const count = w > 0 ? Math.ceil(w / barPx) + 2 : 0;
  const helpRef = useHelp('Ruler');
  return (
    <View ref={helpRef as never} style={styles.ruler} onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)} {...responder.panHandlers}>
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {show ? <View style={[styles.loop, { left: start * ppt - scrollPx, width: (end - start) * ppt }]} /> : null}
        <PlayheadHandle pattern={pattern} project={project} ppt={ppt} scrollPx={scrollPx} />
        {/* Scale: bar lines, beat ticks, and 16th ticks when there is room. */}
        {(() => {
          const beatPx = PPQ * ppt;
          const div = beatPx / 4 >= 7 ? PPQ / 4 : beatPx >= 7 ? PPQ : BAR;
          const t0 = Math.floor(scrollPx / ppt / div) * div;
          const t1 = (scrollPx + w) / ppt;
          const out: React.ReactNode[] = [];
          for (let t = t0; t <= t1 && out.length < 600; t += div) {
            const kind = t % BAR === 0 ? styles.tickBar : t % PPQ === 0 ? styles.tickBeat : styles.tickSub;
            out.push(<View key={t} style={[styles.tick, kind, { left: t * ppt - scrollPx }]} />);
          }
          return out;
        })()}
        {Array.from({ length: count }, (_, k) => {
          const b = first + k;
          if (b % step) return null;
          return (
            <Text key={b} selectable={false} style={[styles.barNum, { left: b * barPx - scrollPx + 4 }]}>
              {b + 1}
            </Text>
          );
        })}
      </View>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  ruler: { height: RULER_H, backgroundColor: C.panel, borderBottomWidth: 1, borderBottomColor: C.line, overflow: 'hidden' },
  // Dimmed yellow, the usual DAW selection / loop color.
  loop: { position: 'absolute', top: RULER_H / 2, height: RULER_H / 2 - 2, borderLeftWidth: 3, borderRightWidth: 3, backgroundColor: A('#ffcc0040'), borderColor: A('#d9ad00') },
  barNum: { position: 'absolute', top: 3, color: C.dim, fontSize: 11 },
  tick: { position: 'absolute', bottom: 0, width: 1 },
  handle: { position: 'absolute', top: 2, width: 14, alignItems: 'center', zIndex: 5 },
  handleHead: { width: 12, height: 12, borderTopLeftRadius: 3, borderTopRightRadius: 3 },
  handleTip: { width: 0, height: 0, borderLeftWidth: 6, borderRightWidth: 6, borderTopWidth: 7, borderLeftColor: 'transparent', borderRightColor: 'transparent' },
  tickBar: { height: RULER_H, backgroundColor: A('#ffffff40') },
  tickBeat: { height: 9, backgroundColor: A('#ffffff40') },
  tickSub: { height: 5, backgroundColor: A('#ffffff26') },
}));

/**
 * Handle above the playhead: white (black in the light theme), or red while recording.
 * Shows where the transport is inside this pattern (PAT mode, or a block of it in SONG mode).
 */
function PlayheadHandle({ pattern, project, ppt, scrollPx }: { pattern: Pattern; project: Project; ppt: number; scrollPx: number }) {
  const [st, setSt] = useState<{ x: number | null; color: string }>({ x: null, color: playheadColor() });
  const layout = useMemo(() => songLayout(project), [project]);
  const live = useRef({ pattern, project, ppt, scrollPx, layout });
  live.current = { pattern, project, ppt, scrollPx, layout };
  useTransportListener((t) => {
    const v = live.current;
    let rel: number | null = null;
    if (!v.project.songMode) rel = t.tick % v.pattern.length;
    else {
      const c = v.layout.find((b) => b.pattern.id === v.pattern.id && t.tick >= b.start && t.tick < b.start + b.length);
      rel = c ? t.tick - c.start : null;
    }
    const x = rel === null ? null : rel * v.ppt - v.scrollPx;
    const color = t.recording ? C.rec : playheadColor();
    setSt((p) => (p.color === color && (p.x === x || (p.x !== null && x !== null && Math.abs(p.x - x) < 0.5)) ? p : { x, color }));
  });
  if (st.x === null) return null;
  return (
    <View style={[styles.handle, { left: st.x - 7 }]}>
      <View style={[styles.handleHead, { backgroundColor: st.color }]} />
      <View style={[styles.handleTip, { borderTopColor: st.color }]} />
    </View>
  );
}

/** The current pattern's ruler stretched to the page width (for pages without a timeline). */
export function FitPatternRuler() {
  const { project } = useStore();
  const pat = activePattern(project);
  const [w, setW] = useState(0);
  return (
    <View onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}>
      {pat && w > 0 ? <PatternRuler pattern={pat} ppt={w / pat.length} scrollPx={0} /> : <View style={styles.ruler} />}
    </View>
  );
}
