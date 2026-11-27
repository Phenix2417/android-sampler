import { A, C, themed } from '../../../src/theme';
// Expo Go versions of the native PadGridView and KeyboardView, built from plain Views with raw
// multi-touch events (each finger tracked by its touch identifier).
import { useEffect, useRef, useState } from 'react';
import { GestureResponderEvent, LayoutChangeEvent, StyleSheet, Text, View } from 'react-native';

import type { KeyboardProps, PadGridProps } from '../types';
import { Arp, type ArpMode } from '../arp';
import { LIGHT_NEXT, LIGHT_OFF, padFill, padInk, padNoteName, parseBadge } from '../padLights';
import { FontAwesome5, MaterialCommunityIcons } from '@expo/vector-icons';
import { inScale, keyNotes, PAD_BASE_NOTE, shownKey } from '../types';
import { GoDaw } from './GoDaw';
import { useSoundingNotes } from '../useExtNotes';

const isPlaying = () => GoDaw.getTransport().playing;

type Touch = { identifier: number | string; locationX: number; locationY: number };

// Children are pointerEvents="none", so locationX/Y are relative to the container itself, which
// stays correct inside scroll views.
function useLocalTouches() {
  const size = useRef({ w: 1, h: 1 });
  const onLayout = (e: LayoutChangeEvent) => {
    size.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height };
  };
  const local = (t: Touch) => ({ x: t.locationX, y: t.locationY, w: size.current.w, h: size.current.h });
  return { onLayout, local };
}

const changed = (e: GestureResponderEvent) => (e.nativeEvent.changedTouches ?? []) as unknown as Touch[];

// MPC order: pad 1 bottom-left.
const ORDER = [12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3];

export function GoPadGrid({ slot, labels, selectedPad = -1, onPadDown, onPadUp, lightColors, lightModes, muted, badges, style }: PadGridProps) {
  const seq = useSoundingNotes(slot, GoDaw.soundingNotes, isPlaying); // playback lights the pads
  const t = useLocalTouches();
  const fingers = useRef(new Map<string, number>());
  const [pressed, setPressed] = useState<number[]>(() => Array(16).fill(0));
  const bump = (pad: number, d: number) => setPressed((p) => p.map((v, i) => (i === pad ? Math.max(0, v + d) : v)));

  const padAt = (x: number, y: number, w: number, h: number) => {
    if (x < 0 || y < 0 || x > w || y > h) return -1;
    const col = Math.min(3, Math.floor((x / w) * 4));
    const row = Math.min(3, Math.floor((y / h) * 4));
    return ORDER[row * 4 + col];
  };
  const up = (id: string) => {
    const pad = fingers.current.get(id);
    if (pad === undefined) return;
    fingers.current.delete(id);
    if (![...fingers.current.values()].includes(pad)) {
      if (!muted) GoDaw.noteOff(slot, PAD_BASE_NOTE + pad);
      onPadUp?.({ nativeEvent: { pad } });
    }
    bump(pad, -1);
  };

  return (
    <View
      style={style}
      onLayout={t.onLayout}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onTouchStart={(e) => {
        for (const touch of changed(e)) {
          const p = t.local(touch);
          if (p.x < 0 || p.y < 0 || p.x > p.w || p.y > p.h) continue;
          const pad = padAt(p.x, p.y, p.w, p.h);
          if (pad < 0) continue;
          if (!muted) GoDaw.noteOn(slot, PAD_BASE_NOTE + pad, 1); // audio first
          fingers.current.set(String(touch.identifier), pad);
          bump(pad, 1);
          onPadDown?.({ nativeEvent: { pad } });
        }
      }}
      onTouchEnd={(e) => changed(e).forEach((touch) => up(String(touch.identifier)))}
      onTouchCancel={(e) => changed(e).forEach((touch) => up(String(touch.identifier)))}
    >
      <View pointerEvents="none" style={styles.grid}>
        {ORDER.map((pad) => {
          const label = labels[pad] ?? '';
          const mode = lightModes?.[pad] ?? 0;
          return (
            <View key={pad} style={styles.cell}>
              <View style={[styles.pad, { backgroundColor: padFill(pressed[pad] > 0 || seq.includes(PAD_BASE_NOTE + pad), label, lightColors?.[pad], mode) }, (pad === selectedPad || mode === LIGHT_NEXT) && styles.padSel]}>
                {/* Pad number, then the MIDI note it answers (controllers, keyboards). */}
                <Text style={[styles.num, { color: padInk(padFill(pressed[pad] > 0 || seq.includes(PAD_BASE_NOTE + pad), label, lightColors?.[pad], mode), 0.55) }, mode === LIGHT_OFF && { opacity: 0.35 }]}>{`A${String(pad + 1).padStart(2, '0')}  ${padNoteName(pad)}`}</Text>
                {mode === LIGHT_NEXT ? <Text style={styles.next}>NEXT</Text> : null}
                {(() => {
                  const bd = label ? parseBadge(badges?.[pad]) : null;
                  return bd ? (
                    <View style={styles.badge}>
                      {bd.icon === 'drum' ? <FontAwesome5 name="drum" size={9} color={A("#fff")} /> : <MaterialCommunityIcons name={bd.icon} size={11} color={A("#fff")} />}
                      {bd.num ? <Text style={styles.badgeNum}>{bd.num}</Text> : null}
                    </View>
                  ) : null;
                })()}
                {label ? (
                  <Text style={[styles.label, { color: padInk(padFill(pressed[pad] > 0 || seq.includes(PAD_BASE_NOTE + pad), label, lightColors?.[pad], mode)) }]} numberOfLines={1}>
                    {label}
                  </Text>
                ) : null}
              </View>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const WHITE_STEPS = [0, 2, 4, 5, 7, 9, 11];
const HAS_BLACK = [true, true, false, true, true, true, false];

export function GoKeyboard({ slot, baseNote, octaves = 2, style, scale, chord, chordSteps, strum = 0, arp = 0, arpStep, arpOctaves, arpPattern, rows = 1, lit: litFromProps, marks, hold, onNotes }: KeyboardProps) {
  const t = useLocalTouches();
  // Each finger: the key it is on and the notes that key plays (a chord plays several).
  const fingers = useRef(new Map<string, { key: number; notes: number[]; played: number[]; timers: ReturnType<typeof setTimeout>[]; arp?: boolean }>());
  // Arpeggiator: held keys feed it; it plays their notes one at a time.
  const slotRef = useRef(slot);
  slotRef.current = slot;
  const arpRef = useRef<Arp | null>(null);
  if (!arpRef.current) arpRef.current = new Arp((n, v) => GoDaw.noteOn(slotRef.current, n, v), (n) => GoDaw.noteOff(slotRef.current, n));
  const arpEng = arpRef.current;
  // The arpeggiator's note sounding now: lit brightly (held keys are lit pale while it runs).
  const [arpNote, setArpNote] = useState(-1);
  arpEng.onSound = setArpNote;
  // Key colours are fixed (white and black keys in both themes).
  // Notes past the keys shown (chords, the arpeggiator's octaves) light the same-name key in the top row.
  const seq = useSoundingNotes(slot, GoDaw.soundingNotes, isPlaying);
  const keyColor = (n: number, base: string) => {
    const lit = new Map<number, string>();
    for (const k in held) if (held[k] > 0) lit.set(shownKey(+k, baseNote, octaves, rows), arp ? '#ffb199' : '#ff5c33');
    if (arpNote >= 0) lit.set(shownKey(arpNote, baseNote, octaves, rows), '#ff5c33');
    litFromProps?.forEach((k) => lit.set(shownKey(k, baseNote, octaves, rows), '#ff5c33'));
    seq.forEach((k) => lit.set(shownKey(k, baseNote, octaves, rows), '#ff5c33')); // playback
    return lit.get(n) ?? base;
  };
  // The closing C of a lower row is the same note as the first key of the row above:
  // that copy lights dimmed, the one above at full colour.
  const dupColor = (n: number, base: string) => {
    const c = keyColor(n, base);
    return c === base ? base : '#ffb199';
  };
  if (arpEng.mode !== arp && !arp) arpEng.stop();
  arpEng.mode = (arp ?? 0) as ArpMode;
  arpEng.stepMs = arpStep ?? 125;
  arpEng.octaves = arpOctaves ?? 1;
  arpEng.pattern = arpPattern ?? [];
  useEffect(() => () => arpEng.stop(), [arpEng]);
  const [held, setHeld] = useState<Record<number, number>>({});
  const whiteCount = octaves * 7 + 1;
  const whiteNote = (i: number) => baseNote + Math.floor(i / 7) * 12 + WHITE_STEPS[i % 7];
  // Rows: the lowest at the bottom; y picks the row, then the key in it.
  const noteAt = (x: number, y0: number, w: number, h0: number) => {
    const rh = h0 / rows;
    const fromTop = Math.max(0, Math.min(rows - 1, Math.floor(y0 / rh)));
    const off = (rows - 1 - fromTop) * octaves * 12;
    const y = y0 - fromTop * rh;
    const h = rh;
    const whiteNote = (i: number) => baseNote + off + Math.floor(i / 7) * 12 + WHITE_STEPS[i % 7];
    const ww = w / whiteCount;
    const bw = ww * 0.62;
    if (y < h * 0.6) {
      for (let i = 0; i < whiteCount - 1; i++) {
        if (!HAS_BLACK[i % 7]) continue;
        const cx = (i + 1) * ww;
        if (x >= cx - bw / 2 && x <= cx + bw / 2) return whiteNote(i) + 1;
      }
    }
    return whiteNote(Math.max(0, Math.min(whiteCount - 1, Math.floor(x / ww))));
  };
  const count = (n: number, d: number) => setHeld((p) => ({ ...p, [n]: Math.max(0, (p[n] ?? 0) + d) }));
  // notes: given from outside (a progression pad) instead of the key's own notes.
  const press = (id: string, key: number, vel: number, given?: number[]) => {
    const notes = given ?? keyNotes(key, scale, chord, chordSteps) ?? [];
    const f = { key, notes, played: [] as number[], timers: [] as ReturnType<typeof setTimeout>[], arp: arpEng.on };
    fingers.current.set(id, f);
    if (id !== 'ext') reportNotes();
    if (f.arp) {
      arpEng.add(notes, vel);
      notes.forEach((n) => count(n, 1));
      return;
    }
    // Strum: each note of the chord a little after the one below it.
    const play = (n: number) => {
      GoDaw.noteOn(slot, n, vel);
      f.played.push(n);
      count(n, 1);
    };
    notes.forEach((n, i) => (i === 0 || !strum ? play(n) : f.timers.push(setTimeout(() => play(n), i * strum))));
  };
  const release = (id: string) => {
    const r = fingers.current.get(id);
    if (!r) return;
    fingers.current.delete(id);
    if (id !== 'ext') reportNotes();
    if (r.arp) {
      arpEng.remove(r.notes);
      r.notes.forEach((n) => count(n, -1));
      return;
    }
    r.timers.forEach(clearTimeout);
    const still = new Set([...fingers.current.values()].flatMap((q) => q.played));
    r.played.forEach((n) => {
      if (!still.has(n)) GoDaw.noteOff(slot, n);
      count(n, -1);
    });
  };
  // The fingers' notes (not a progression pad's), reported each time they change.
  const reportNotes = () => {
    if (!onNotes) return;
    const notes = [...new Set([...fingers.current.entries()].filter(([id]) => ((id) => id !== 'ext')(id)).flatMap(([, f]) => f.notes))].sort((a, b) => a - b);
    onNotes({ nativeEvent: { notes } });
  };
  // A progression pad held: its notes play like a key (strum, arpeggiator) and light.
  const holdKey = (hold ?? []).join(',');
  useEffect(() => {
    release('ext');
    if (hold && hold.length) press('ext', hold[0], 0.85, hold);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdKey]);
  // Velocity: lower on the key = louder (within its row).
  const vel = (y: number, h: number) => 0.45 + 0.55 * Math.min(1, ((y / (h / rows)) % 1) || 0);
  const ww = 100 / whiteCount;

  return (
    <View
      style={style}
      onLayout={t.onLayout}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onTouchStart={(e) => {
        for (const touch of changed(e)) {
          const p = t.local(touch);
          // Android sends every finger of a gesture here; skip one that landed elsewhere (e.g. a progression pad).
          if (p.x < 0 || p.y < 0 || p.x > p.w || p.y > p.h) continue;
          press(String(touch.identifier), noteAt(p.x, p.y, p.w, p.h), vel(p.y, p.h));
        }
      }}
      onTouchMove={(e) => {
        for (const touch of changed(e)) {
          const id = String(touch.identifier);
          const cur = fingers.current.get(id);
          if (cur === undefined) continue;
          const p = t.local(touch);
          const n = noteAt(p.x, p.y, p.w, p.h);
          if (n !== cur.key) {
            release(id);
            press(id, n, vel(p.y, p.h));
          }
        }
      }}
      onTouchEnd={(e) => changed(e).forEach((touch) => release(String(touch.identifier)))}
      onTouchCancel={(e) => changed(e).forEach((touch) => release(String(touch.identifier)))}
    >
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { gap: 4 }]}>
        {Array.from({ length: rows }, (_, fromTop) => {
          const off = (rows - 1 - fromTop) * octaves * 12;
          return (
            <View key={`r${fromTop}`} style={{ flex: 1 }}>
              {Array.from({ length: whiteCount }, (_, i) => {
                const n = whiteNote(i) + off;
                return (
                  <View key={`w${i}`} style={[styles.white, { left: `${i * ww}%`, width: `${ww}%`, backgroundColor: (fromTop > 0 && i === whiteCount - 1 ? dupColor : keyColor)(n, inScale(n, scale) ? '#e8e8ec' : '#8e8e96') }]}>
                    {marks?.[n % 12] ? <Text style={styles.mark} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>{marks[n % 12]}</Text> : null}
                    {(n - baseNote) % 12 === 0 ? <Text style={styles.c}>C{Math.floor(n / 12) - 1}</Text> : null}
                  </View>
                );
              })}
              {Array.from({ length: whiteCount - 1 }, (_, i) => {
                if (!HAS_BLACK[i % 7]) return null;
                const n = whiteNote(i) + 1 + off;
                return <View key={`b${i}`} style={[styles.black, { left: `${(i + 1) * ww - ww * 0.31}%`, width: `${ww * 0.62}%`, backgroundColor: keyColor(n, inScale(n, scale) ? '#1e1e22' : '#55555c') }]}>
                  {marks?.[n % 12] ? <Text style={styles.markB} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.4}>{marks[n % 12]}</Text> : null}
                </View>;
              })}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  badge: { position: 'absolute', top: 4, right: 4, flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 4, paddingVertical: 1, borderRadius: 5, backgroundColor: A('#0000006b') },
  badgeNum: { color: '#fff', fontSize: 10, fontWeight: '800' },
  next: { position: 'absolute', alignSelf: 'center', top: '42%', color: A('#fff'), fontSize: 13, fontWeight: '800' },
  grid: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', padding: 4 },
  cell: { width: '25%', height: '25%', padding: 4 },
  pad: { flex: 1, borderRadius: 10, padding: 6, justifyContent: 'space-between' },
  padSel: { borderWidth: 2.5, borderColor: C.text },
  num: { color: A('#ffffff80'), fontSize: 10 },
  label: { color: A('#ffffffdd'), fontSize: 12, fontWeight: '700' },
  white: { position: 'absolute', top: 0, bottom: 0, borderRadius: 4, borderWidth: 1, borderColor: '#121214', alignItems: 'center', justifyContent: 'flex-end', paddingBottom: 6 },
  black: { position: 'absolute', top: 0, height: '60%', borderRadius: 4 },
  c: { color: '#6e6e78', fontSize: 10 },
  // Chord names: one line, the same height on every key, grey as the progression pads' names.
  mark: { position: 'absolute', bottom: '22%', left: 1, right: 1, textAlign: 'center', color: '#6b6b73', fontSize: 12, fontWeight: '700' },
  markB: { position: 'absolute', bottom: 6, left: 0, right: 0, textAlign: 'center', color: '#c8c8d0', fontSize: 11, fontWeight: '700' },
}));
