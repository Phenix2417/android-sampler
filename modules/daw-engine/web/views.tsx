import { isDark } from '../../../src/theme';
// Browser versions of the native PadGridView and KeyboardView. Audio is triggered first in the
// pointer handler, then the UI updates.
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import type { KeyboardProps, PadGridProps } from '../types';
import { Arp, type ArpMode } from '../arp';
import { inScale, keyNotes, PAD_BASE_NOTE, shownKey } from '../types';
import { Daw } from './WebDaw';
import { useExtNotes, useSoundingNotes } from '../useExtNotes';

const isPlaying = () => Daw.getTransport().playing;
import { keyboards } from '../extNotes';
import { LIGHT_NEXT, LIGHT_OFF, padFill, padNoteName, parseBadge, padInk } from '../padLights';
import { FontAwesome5, MaterialCommunityIcons } from '@expo/vector-icons';

const NUM_PADS = 16;
// MPC order: row 1 (bottom) = pads 1-4, row 4 (top) = pads 13-16.
const ORDER = [12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3];

export function PadGrid({ slot, labels, selectedPad = -1, onPadDown, onPadUp, lightColors, lightModes, muted, badges, style }: PadGridProps) {
  // MIDI controllers and playback light the pads they play.
  const ext = [...useExtNotes(slot), ...useSoundingNotes(slot, Daw.soundingNotes, isPlaying)];
  const pointers = useRef(new Map<number, number>());
  const [pressed, setPressed] = useState<number[]>(() => Array(NUM_PADS).fill(0));
  const bump = (pad: number, d: number) =>
    setPressed((prev) => {
      const next = [...prev];
      next[pad] = Math.max(0, next[pad] + d);
      return next;
    });
  const up = (id: number) => {
    const pad = pointers.current.get(id);
    if (pad === undefined) return;
    pointers.current.delete(id);
    if (![...pointers.current.values()].includes(pad)) {
      if (!muted) Daw.noteOff(slot, PAD_BASE_NOTE + pad);
      onPadUp?.({ nativeEvent: { pad } });
    }
    bump(pad, -1);
  };

  return (
    <View style={style}>
      <div
        style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, padding: 8, width: '100%', height: '100%', boxSizing: 'border-box', touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {ORDER.map((pad) => {
          const label = labels[pad] ?? '';
          const mode = lightModes?.[pad] ?? 0;
          return (
            <div
              key={pad}
              onPointerDown={(e) => {
                e.preventDefault();
                if (!muted) Daw.noteOn(slot, PAD_BASE_NOTE + pad, 1); // audio first
                pointers.current.set(e.pointerId, pad);
                bump(pad, 1);
                onPadDown?.({ nativeEvent: { pad } });
              }}
              onPointerUp={(e) => up(e.pointerId)}
              onPointerCancel={(e) => up(e.pointerId)}
              onPointerLeave={(e) => up(e.pointerId)}
              style={{
                background: padFill(pressed[pad] > 0 || ext.includes(PAD_BASE_NOTE + pad), label, lightColors?.[pad], mode),
                borderRadius: 10,
                outline: pad === selectedPad || mode === LIGHT_NEXT ? `2.5px solid ${isDark() ? 'white' : '#141418'}` : 'none',
                outlineOffset: -2.5,
                position: 'relative',
                cursor: 'pointer',
                fontFamily: 'system-ui, sans-serif',
                color: padInk(padFill(pressed[pad] > 0 || ext.includes(PAD_BASE_NOTE + pad), label, lightColors?.[pad], mode)),
              }}
            >
              {/* Pad number, then the MIDI note it answers (controllers, keyboards). */}
              <span style={{ position: 'absolute', top: 6, left: 8, fontSize: 10, opacity: mode === LIGHT_OFF ? 0.2 : 0.55, whiteSpace: 'pre' }}>{`A${String(pad + 1).padStart(2, '0')}  ${padNoteName(pad)}`}</span>
              {(() => {
                const bd = label ? parseBadge(badges?.[pad]) : null;
                return bd ? (
                  <span style={{ position: 'absolute', top: 4, right: 4, display: 'flex', alignItems: 'center', gap: 2, padding: '1px 4px', borderRadius: 5, background: 'rgba(0,0,0,0.42)', fontSize: 10, fontWeight: 800, pointerEvents: 'none' }}>
                    {bd.icon === 'drum' ? <FontAwesome5 name="drum" size={10} color="#fff" /> : <MaterialCommunityIcons name={bd.icon} size={12} color="#fff" />}
                    {bd.num ? bd.num : null}
                  </span>
                ) : null;
              })()}
              {mode === LIGHT_NEXT ? (
                <span style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 800 }}>NEXT</span>
              ) : null}
              {label ? (
                <span style={{ position: 'absolute', bottom: 8, left: 8, right: 6, fontSize: 12, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {label}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </View>
  );
}

const WHITE_STEPS = [0, 2, 4, 5, 7, 9, 11];
const HAS_BLACK = [true, true, false, true, true, true, false];

export function Keyboard({ slot, baseNote, octaves = 2, style, scale, chord, chordSteps, strum = 0, arp = 0, arpStep, arpOctaves, arpPattern, rows = 1, lit: litFromProps, marks, hold, onNotes }: KeyboardProps) {
  const ref = useRef<HTMLDivElement>(null);
  // Each finger: the key it is on and the notes that key plays (a chord plays several).
  const pointers = useRef(new Map<number, { key: number; notes: number[]; played: number[]; timers: ReturnType<typeof setTimeout>[]; arp?: boolean }>());
  // Arpeggiator: held keys feed it; it plays their notes one at a time.
  const slotRef = useRef(slot);
  slotRef.current = slot;
  const arpRef = useRef<Arp | null>(null);
  if (!arpRef.current) arpRef.current = new Arp((n, v) => Daw.noteOn(slotRef.current, n, v), (n) => Daw.noteOff(slotRef.current, n));
  const arpEng = arpRef.current;
  // The arpeggiator's note sounding now: lit brightly (held keys are lit pale while it runs).
  const [arpNote, setArpNote] = useState(-1);
  arpEng.onSound = setArpNote;
  // Key colours are fixed (white and black keys in both themes).
  // Notes past the keys shown (chords, the arpeggiator's octaves) light the same-name key in the top row.
  // Controller keys and the sequencer's notes light up too.
  const ext = [...useExtNotes(slot), ...useSoundingNotes(slot, Daw.soundingNotes, isPlaying)];
  const keyColor = (n: number, base: string) => {
    const lit = new Map<number, string>();
    for (const k in held) if (held[k] > 0) lit.set(shownKey(+k, baseNote, octaves, rows), arp ? '#ffb199' : '#ff5c33');
    if (arpNote >= 0) lit.set(shownKey(arpNote, baseNote, octaves, rows), '#ff5c33');
    litFromProps?.forEach((k) => lit.set(shownKey(k, baseNote, octaves, rows), '#ff5c33'));
    ext.forEach((k) => lit.set(shownKey(k, baseNote, octaves, rows), '#ff5c33')); // a MIDI controller's keys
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
  const local = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  };
  const setCount = (note: number, d: number) => setHeld((prev) => ({ ...prev, [note]: Math.max(0, (prev[note] ?? 0) + d) }));
  // notes: given from outside (a progression pad) instead of the key's own notes.
  const press = (id: number, key: number, vel: number, given?: number[]) => {
    const notes = given ?? keyNotes(key, scale, chord, chordSteps) ?? [];
    const f = { key, notes, played: [] as number[], timers: [] as ReturnType<typeof setTimeout>[], arp: arpEng.on };
    pointers.current.set(id, f);
    if (id !== -1) reportNotes();
    if (f.arp) {
      arpEng.add(notes, vel);
      notes.forEach((n) => setCount(n, 1));
      return;
    }
    // Strum: each note of the chord a little after the one below it.
    const play = (n: number) => {
      Daw.noteOn(slot, n, vel);
      f.played.push(n);
      setCount(n, 1);
    };
    notes.forEach((n, i) => (i === 0 || !strum ? play(n) : f.timers.push(setTimeout(() => play(n), i * strum))));
  };
  const release = (id: number) => {
    const r = pointers.current.get(id);
    if (!r) return;
    pointers.current.delete(id);
    if (id !== -1) reportNotes();
    if (r.arp) {
      arpEng.remove(r.notes);
      r.notes.forEach((n) => setCount(n, -1));
      return;
    }
    r.timers.forEach(clearTimeout);
    const still = new Set([...pointers.current.values()].flatMap((q) => q.played));
    r.played.forEach((n) => {
      if (!still.has(n)) Daw.noteOff(slot, n);
      setCount(n, -1);
    });
  };
  // The fingers' notes (not a progression pad's), reported each time they change.
  const reportNotes = () => {
    if (!onNotes) return;
    const notes = [...new Set([...pointers.current.entries()].filter(([id]) => ((id) => id !== -1)(id)).flatMap(([, f]) => f.notes))].sort((a, b) => a - b);
    onNotes({ nativeEvent: { notes } });
  };
  // MIDI controllers play through this keyboard (id 100000 + note), so Scale, Chord and Arp apply.
  const live = useRef({ press, release });
  live.current = { press, release };
  useEffect(() => {
    const t = { down: (n: number, v: number) => (live.current.release(100000 + n), live.current.press(100000 + n, n, v)), up: (n: number) => live.current.release(100000 + n) };
    keyboards.set(slot, t);
    return () => {
      if (keyboards.get(slot) === t) keyboards.delete(slot);
    };
  }, [slot]);
  // A progression pad held: its notes play like a key (strum, arpeggiator) and light.
  const holdKey = (hold ?? []).join(',');
  useEffect(() => {
    release(-1);
    if (hold && hold.length) press(-1, hold[0], 0.85, hold);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdKey]);

  // Velocity: lower on the key = louder (within its row).
  const vel = (y: number, h: number) => 0.45 + 0.55 * (((y / (h / rows)) % 1) || 0);
  const ww = 100 / whiteCount;
  return (
    <View style={style}>
      <div
        ref={ref}
        style={{ position: 'relative', width: '100%', height: '100%', touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          e.preventDefault();
          (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
          const p = local(e);
          press(e.pointerId, noteAt(p.x, p.y, p.w, p.h), vel(p.y, p.h));
        }}
        onPointerMove={(e) => {
          const cur = pointers.current.get(e.pointerId);
          if (cur === undefined) return;
          const p = local(e);
          const n = noteAt(p.x, p.y, p.w, p.h);
          if (n !== cur.key) {
            release(e.pointerId);
            press(e.pointerId, n, vel(p.y, p.h));
          }
        }}
        onPointerUp={(e) => release(e.pointerId)}
        onPointerCancel={(e) => release(e.pointerId)}
        onPointerLeave={(e) => release(e.pointerId)}
      >
        {Array.from({ length: rows }, (_, fromTop) => {
          const off = (rows - 1 - fromTop) * octaves * 12;
          return (
            <div key={`r${fromTop}`} style={{ position: 'absolute', left: 0, right: 0, top: `calc(${(fromTop * 100) / rows}% + ${fromTop ? 2 : 0}px)`, height: `calc(${100 / rows}% - ${rows > 1 ? 2 : 0}px)`, pointerEvents: 'none' }}>
          {Array.from({ length: whiteCount }, (_, i) => {
            const n = whiteNote(i) + off;
            return (
              <div key={`w${i}`} style={{ position: 'absolute', left: `${i * ww}%`, width: `calc(${ww}% - 2px)`, top: 0, bottom: 0, marginLeft: 1, borderRadius: 4, background: (fromTop > 0 && i === whiteCount - 1 ? dupColor : keyColor)(n, inScale(n, scale) ? '#e8e8ec' : '#8e8e96') }}>
                {marks?.[n % 12] ? <span style={{ position: 'absolute', bottom: '22%', width: '100%', textAlign: 'center', fontSize: 12, fontWeight: 700, color: '#6b6b73', whiteSpace: 'nowrap', overflow: 'hidden', letterSpacing: -0.3, fontFamily: 'system-ui, sans-serif' }}>{marks[n % 12]}</span> : null}
                {(n - baseNote) % 12 === 0 ? (
                  <span style={{ position: 'absolute', bottom: 6, width: '100%', textAlign: 'center', fontSize: 10, color: '#6e6e78', fontFamily: 'system-ui, sans-serif' }}>
                    C{Math.floor(n / 12) - 1}
                  </span>
                ) : null}
              </div>
            );
          })}
          {Array.from({ length: whiteCount - 1 }, (_, i) => {
            if (!HAS_BLACK[i % 7]) return null;
            const n = whiteNote(i) + 1 + off;
            return (
              <div key={`b${i}`} style={{ position: 'absolute', left: `${(i + 1) * ww - ww * 0.31}%`, width: `${ww * 0.62}%`, top: 0, height: '60%', borderRadius: 4, background: keyColor(n, inScale(n, scale) ? '#1e1e22' : '#55555c'), pointerEvents: 'none' }}>
                {marks?.[n % 12] ? <span style={{ position: 'absolute', bottom: 6, width: '100%', textAlign: 'center', fontSize: 11, fontWeight: 700, color: '#c8c8d0', whiteSpace: 'nowrap', fontFamily: 'system-ui, sans-serif' }}>{marks[n % 12]}</span> : null}
              </div>
            );
          })}
            </div>
          );
        })}
      </div>
    </View>
  );
}
