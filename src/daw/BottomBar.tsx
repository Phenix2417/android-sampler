import { A, themed } from '../theme';
// The tool bar every page shows at the bottom, in one layout: the pattern
// drop-down first, then the page's tools, then the part length (− bars +) on the right.
import React, { useMemo, useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Modal, PanResponder, Pressable, StyleSheet, Text, View, ScrollView, useWindowDimensions } from 'react-native';

import { C } from '../ui';
import { PatternPicker } from './Patterns';
import { useBottomInset, useFocusControl, useHasZoom, zoomRange } from './zoom';
import { useHelp } from './help';

export function BottomBar({ children }: { children: React.ReactNode }) {
  const onLayout = useBottomInset();
  return (
    <View style={styles.barWrap} onLayout={onLayout}>
      {/* Slides sideways when the buttons don't fit (e.g. half the screen in landscape). */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} bounces={false} contentContainerStyle={styles.bar} style={{ flexGrow: 0 }}>
        {children}
        <BarZoom />
      </ScrollView>
    </View>
  );
}

/** Pattern drop-down for the bottom bar. */
export function BarPattern() {
  return <PatternPicker short style={styles.pattern} />;
}

/** The selected track's part length: a ▾ button with the list of lengths (1 … max bars). */
export function BarLength({ bars, onChange, max = 16 }: { bars: number; onChange: (n: number) => void; max?: number }) {
  const opts = Array.from({ length: Math.min(max, 16) }, (_, i) => i + 1);
  return <BarMenu label="Part length (bars)" value={`${bars} bar${bars === 1 ? '' : 's'}`} options={opts.map(String)} current={String(bars)} onPick={(i) => onChange(opts[i])} />;
}

/**
 * Erase, with a double confirm: tapping it opens a bubble right above it ("Erase …?" with
 * Erase / Cancel); only the bubble's Erase erases. Tapping outside the bubble cancels.
 */
export function BarErase({ label, what, onConfirm, disabled }: { label: string; what: string; onConfirm: () => void; disabled?: boolean }) {
  type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
  const help = useHelp(label);
  const btn = useRef<Measurable | null>(null);
  const scrim = useRef<Measurable | null>(null);
  const [btnAt, setBtnAt] = useState<{ x: number; y: number; w: number } | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [open, setOpen] = useState(false);
  const at = btnAt && box ? { left: Math.max(8, Math.min(box.w - 248, btnAt.x - box.x)), bottom: box.h - (btnAt.y - box.y) + 8, tail: btnAt.x - box.x + btnAt.w / 2 } : null;
  return (
    <>
      <Pressable
        ref={((n: Measurable | null) => {
          btn.current = n;
          help(n);
        }) as never}
        disabled={disabled}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={() => {
          setBox(null);
          btn.current?.measureInWindow((x, y, w) => setBtnAt({ x, y, w }));
          setOpen(true);
        }}
        style={({ pressed }) => [styles.erase, (pressed || disabled) && { opacity: 0.4 }]}
      >
        <MaterialCommunityIcons name="eraser" size={20} color={A("#ff8a80")} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable
          ref={scrim as never}
          style={styles.scrim}
          onPress={() => setOpen(false)}
          onLayout={(e) => {
            const { width: w, height: h } = e.nativeEvent.layout;
            scrim.current?.measureInWindow((x, y) => setBox({ x, y, w, h }));
          }}
        >
          <View style={[styles.bubble, at ? { left: at.left, bottom: at.bottom } : { opacity: 0 }]}>
            <Text style={styles.bubbleText}>Erase {what}?</Text>
            <View style={styles.bubbleRow}>
              <Pressable onPress={() => setOpen(false)} style={({ pressed }) => [styles.bBtn, pressed && { opacity: 0.6 }]}>
                <Text style={styles.bBtnText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setOpen(false);
                  onConfirm();
                }}
                style={({ pressed }) => [styles.bBtn, styles.bBtnErase, pressed && { opacity: 0.6 }]}
                accessibilityLabel="Confirm erase"
              >
                <MaterialCommunityIcons name="eraser" size={16} color={A("#fff")} />
                <Text style={[styles.bBtnText, { color: A('#fff') }]}>Erase</Text>
              </Pressable>
            </View>
          </View>
          {at ? <View style={[styles.tail, { left: at.tail - 8, bottom: at.bottom - 8 }]} /> : null}
        </Pressable>
      </Modal>
    </>
  );
}

/**
 * Paste: when the copied notes would land on notes already there, a bubble above the button asks
 * whether to replace those notes or add on top of them.
 */
export function BarPaste({ disabled, conflicts, onPaste }: { disabled?: boolean; conflicts: () => boolean; onPaste: (mode: 'replace' | 'add') => void }) {
  type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
  const help = useHelp('Paste');
  const btn = useRef<Measurable | null>(null);
  const scrim = useRef<Measurable | null>(null);
  const [btnAt, setBtnAt] = useState<{ x: number; y: number; w: number } | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [open, setOpen] = useState(false);
  const at = btnAt && box ? { left: Math.max(8, Math.min(box.w - 248, btnAt.x - box.x - 100)), bottom: box.h - (btnAt.y - box.y) + 8, tail: btnAt.x - box.x + btnAt.w / 2 } : null;
  const pick = (mode: 'replace' | 'add') => {
    setOpen(false);
    onPaste(mode);
  };
  return (
    <>
      <Pressable
        ref={((n: Measurable | null) => {
          btn.current = n;
          help(n);
        }) as never}
        disabled={disabled}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel="Paste"
        onPress={() => {
          if (!conflicts()) {
            onPaste('add');
            return;
          }
          setBox(null);
          btn.current?.measureInWindow((x, y, w) => setBtnAt({ x, y, w }));
          setOpen(true);
        }}
        style={({ pressed }) => [styles.erase, (pressed || disabled) && { opacity: 0.4 }]}
      >
        <MaterialCommunityIcons name="content-paste" size={20} color={C.text} />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable
          ref={scrim as never}
          style={styles.scrim}
          onPress={() => setOpen(false)}
          onLayout={(e) => {
            const { width: w, height: h } = e.nativeEvent.layout;
            scrim.current?.measureInWindow((x, y) => setBox({ x, y, w, h }));
          }}
        >
          <View style={[styles.bubble, at ? { left: at.left, bottom: at.bottom } : { opacity: 0 }]}>
            <Text style={styles.bubbleText}>Notes are already there.</Text>
            <View style={styles.bubbleRow}>
              <Pressable onPress={() => pick('replace')} accessibilityLabel="Paste replace" style={({ pressed }) => [styles.bBtn, styles.bBtnErase, pressed && { opacity: 0.6 }]}>
                <Text style={[styles.bBtnText, { color: A('#fff') }]}>Replace</Text>
              </Pressable>
              <Pressable onPress={() => pick('add')} accessibilityLabel="Paste add" style={({ pressed }) => [styles.bBtn, pressed && { opacity: 0.6 }]}>
                <Text style={styles.bBtnText}>Add</Text>
              </Pressable>
            </View>
          </View>
          {at ? <View style={[styles.tail, { left: at.tail - 8, bottom: at.bottom - 8 }]} /> : null}
        </Pressable>
      </Modal>
    </>
  );
}

/** Small ▾ in a button's bottom-right corner: tapping it opens a list of choices. */
export const MenuArrow = ({ color = C.dim }: { color?: string }) => (
  <MaterialCommunityIcons name="menu-down" size={14} color={color} style={styles.arrow} pointerEvents="none" />
);

/**
 * A button with several choices: shows the current one (and ▾); a tap opens the list in a
 * bubble right above it.
 */
/** list: options as a column of full-width rows (for longer names). */
export function BarMenu({ label, value, options, onPick, current = value, list = false, disabled }: { label: string; value: string; options: string[]; onPick: (i: number) => void; current?: string; list?: boolean; disabled?: boolean }) {
  type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
  const help = useHelp(label);
  const btn = useRef<Measurable | null>(null);
  const scrim = useRef<Measurable | null>(null);
  const [btnAt, setBtnAt] = useState<{ x: number; y: number } | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [open, setOpen] = useState(false);
  const bw = list ? 200 : Math.min(26 + 4 * 62, 26 + options.length * 62);
  const at = btnAt && box ? { left: Math.max(8, Math.min(box.w - bw - 8, btnAt.x - box.x)), bottom: box.h - (btnAt.y - box.y) + 8 } : null;
  return (
    <>
      <Pressable
        ref={((n: Measurable | null) => {
          btn.current = n;
          help(n);
        }) as never}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value}`}
        onPress={() => {
          setBox(null);
          btn.current?.measureInWindow((x, y) => setBtnAt({ x, y }));
          setOpen(true);
        }}
        disabled={disabled}
        style={({ pressed }) => [styles.erase, pressed && { opacity: 0.6 }, disabled && { opacity: 0.4 }]}
      >
        <Text style={styles.toggleText}>{value}</Text>
        <MenuArrow />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable
          ref={scrim as never}
          style={styles.scrim}
          onPress={() => setOpen(false)}
          onLayout={(e) => {
            const { width: w, height: h } = e.nativeEvent.layout;
            scrim.current?.measureInWindow((x, y) => setBox({ x, y, w, h }));
          }}
        >
          <View style={[styles.bubble, { width: bw }, at ? { left: at.left, bottom: at.bottom } : { opacity: 0 }]}>
            <Text style={styles.menuTitle}>{label}</Text>
            <View style={list ? { gap: 4 } : [styles.bubbleRow, { flexWrap: 'wrap', justifyContent: 'flex-start' }]}>
              {options.map((o, i) => (
                <Pressable
                  key={o}
                  onPress={() => {
                    setOpen(false);
                    onPick(i);
                  }}
                  style={({ pressed }) => [styles.bBtn, !list && styles.bOpt, o === current && styles.bBtnOn, pressed && { opacity: 0.6 }]}
                >
                  <Text style={styles.bBtnText}>{o}</Text>
                </Pressable>
              ))}
            </View>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

export const BarSpacer = () => <View style={{ flex: 1 }} />;

/**
 * Horizontal fader (like a mixer's, on its side): a groove with a mark at every 1x, and a cap to
 * drag. Snaps to 0.5x; double-tap for 1x.
 */
/** When the last fader drag ended: the click that ends a drag doesn't close the panel. */
let faderReleasedAt = 0;
function ZoomFader({ value, max, onChange }: { value: number; max: number; onChange: (v: number) => void }) {
  const [w, setW] = useState(0);
  const live = useRef({ value, max, onChange, w });
  live.current = { value, max, onChange, w };
  const start = useRef(0);
  const lastTap = useRef(0);
  const CAP = 22;
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const p = live.current;
          const now = Date.now();
          if (now - lastTap.current < 300) {
            lastTap.current = 0;
            p.onChange(1);
            start.current = -1;
            return;
          }
          lastTap.current = now;
          // Touching the groove jumps the cap there; then it follows the finger.
          const span = Math.max(1, p.w - CAP);
          const x = e.nativeEvent.locationX - CAP / 2;
          const v = 1 + Math.max(0, Math.min(1, x / span)) * (p.max - 1);
          start.current = v;
          const snapped = Math.round(v * 2) / 2;
          if (snapped !== p.value) p.onChange(snapped);
        },
        onPanResponderRelease: () => {
          faderReleasedAt = Date.now();
        },
        onPanResponderTerminate: () => {
          faderReleasedAt = Date.now();
        },
        onPanResponderMove: (_e, g) => {
          const p = live.current;
          if (start.current < 0) return;
          const span = Math.max(1, p.w - CAP);
          const v = Math.max(1, Math.min(p.max, start.current + (g.dx / span) * (p.max - 1)));
          const snapped = Math.round(v * 2) / 2;
          if (snapped !== p.value) p.onChange(snapped);
        },
      }),
    [],
  );
  const span = Math.max(0, w - CAP);
  const pos = max > 1 ? ((value - 1) / (max - 1)) * span : 0;
  const marks = Array.from({ length: Math.floor(max) }, (_, i) => i + 1);
  return (
    <View style={styles.fader} onLayout={(e) => setW(e.nativeEvent.layout.width)} {...responder.panHandlers}>
      {/* marks at 1x, 2x, … with their numbers */}
      {w > 0
        ? marks.map((m) => {
            const x = CAP / 2 + (max > 1 ? ((m - 1) / (max - 1)) * span : 0);
            return (
              <View key={m} pointerEvents="none" style={[styles.faderMark, { left: x - 8 }]}>
                <View style={styles.faderTick} />
                <Text style={styles.faderNum}>{m}</Text>
              </View>
            );
          })
        : null}
      <View pointerEvents="none" style={styles.faderGroove} />
      <View pointerEvents="none" style={[styles.faderCap, { left: pos }]}>
        <View style={styles.faderCapLine} />
      </View>
    </View>
  );
}

/** Zoom: 1x = fully zoomed out, up to 8x (or as far as the page zooms), in 0.5 steps. */
const ZOOM_MAX = 8;
/**
 * Last on every tool bar: a tap opens the zoom levels (pages that zoom) and Full screen in a
 * bubble right above it.
 */
function BarZoom() {
  type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
  const help = useHelp('Zoom');
  const hasZoom = useHasZoom();
  const focus = useFocusControl();
  const btn = useRef<Measurable | null>(null);
  const [at, setAt] = useState<{ right: number; bottom: number } | null>(null);
  const [open, setOpen] = useState(false);
  const { width: winW, height: winH } = useWindowDimensions();
  const r = hasZoom ? zoomRange() : null;
  const maxK = r ? Math.max(1, Math.min(ZOOM_MAX, Math.floor((r.max / r.min) * 2 + 0.001) / 2)) : 1;
  // The current zoom, to the nearest 0.5x.
  const nearest = r ? Math.max(1, Math.min(maxK, Math.round((r.value / r.min) * 2) / 2)) : 1;
  return (
    <>
      <Pressable
        ref={((n: Measurable | null) => {
          btn.current = n;
          help(n);
        }) as never}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel="Zoom"
        onPress={() => {
          btn.current?.measureInWindow((x, y, w) => setAt({ right: Math.max(8, winW - (x + w)), bottom: winH - y + 8 }));
          setOpen(true);
        }}
        style={({ pressed }) => [styles.erase, (pressed || open) && { opacity: 0.6 }]}
      >
        {/* Shows the current zoom level (pages without zoom: the full screen icon). */}
        {r ? <Text style={styles.toggleText}>{`${nearest}x`}</Text> : <MaterialCommunityIcons name={focus.on ? 'fullscreen-exit' : 'fullscreen'} size={20} color={C.text} />}
        <MenuArrow />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={{ flex: 1 }} onPress={() => Date.now() - faderReleasedAt > 400 && setOpen(false)}>
          {at ? (
            // One row, floating (no panel behind it): the zoom slider, then the Full screen button right after it.
            <View onStartShouldSetResponder={() => true} style={[styles.zoomRow, { width: r ? 320 : 64, right: at.right, bottom: at.bottom }]}>
              {r ? (
                <ZoomFader value={nearest} max={maxK} onChange={(v) => r.set(r.min * v)} />
              ) : null}
              <Pressable
                accessibilityLabel={focus.on ? 'Exit full screen' : 'Full screen'}
                onPress={() => {
                  setOpen(false);
                  focus.toggle();
                }}
                style={({ pressed }) => [styles.zoomFull, focus.on && { backgroundColor: A('#ff5a3680') }, pressed && { opacity: 0.6 }]}
              >
                <MaterialCommunityIcons name={focus.on ? 'fullscreen-exit' : 'fullscreen'} size={22} color={C.text} />
              </Pressable>
            </View>
          ) : null}
        </Pressable>
      </Modal>
    </>
  );
}

/**
 * Edit: one button for the part's edit tools. A tap opens them in a bubble right above it:
 * Quantize and Clear (asks once more before erasing).
 */
export function BarEdit({ onQuantize, clearWhat, onClear }: { onQuantize: () => void; clearWhat: string; onClear: () => void }) {
  type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
  const help = useHelp('Edit');
  const btn = useRef<Measurable | null>(null);
  const scrim = useRef<Measurable | null>(null);
  const [btnAt, setBtnAt] = useState<{ x: number; y: number; w: number } | null>(null);
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const bw = 260;
  const at = btnAt && box ? { left: Math.max(8, Math.min(box.w - bw - 8, btnAt.x - box.x - 12)), bottom: box.h - (btnAt.y - box.y) + 8, tail: btnAt.x - box.x + btnAt.w / 2 } : null;
  const close = () => {
    setOpen(false);
    setConfirm(false);
  };
  return (
    <>
      <Pressable
        ref={((n: Measurable | null) => {
          btn.current = n;
          help(n);
        }) as never}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel="Edit"
        onPress={() => {
          setBox(null);
          btn.current?.measureInWindow((x, y, w) => setBtnAt({ x, y, w }));
          setOpen(true);
        }}
        style={({ pressed }) => [styles.erase, pressed && { opacity: 0.6 }]}
      >
        <MaterialCommunityIcons name="tune-variant" size={20} color={C.text} />
        <MenuArrow />
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={close}>
        <Pressable
          ref={scrim as never}
          style={styles.scrim}
          onPress={close}
          onLayout={(e) => {
            const { width: w, height: h } = e.nativeEvent.layout;
            scrim.current?.measureInWindow((x, y) => setBox({ x, y, w, h }));
          }}
        >
          <View style={[styles.bubble, { width: bw }, at ? { left: at.left, bottom: at.bottom } : { opacity: 0 }]}>
            <View style={[styles.bubbleRow, { justifyContent: 'flex-start' }]}>
              <Pressable
                accessibilityLabel="Quantize"
                onPress={() => {
                  close();
                  onQuantize();
                }}
                style={({ pressed }) => [styles.bBtn, { flex: 1 }, pressed && { opacity: 0.6 }]}
              >
                <MaterialCommunityIcons name="format-align-justify" size={16} color={C.text} />
                <Text style={styles.bBtnText}>Quantize</Text>
              </Pressable>
              <Pressable
                accessibilityLabel={confirm ? 'Confirm erase' : 'Clear notes'}
                onPress={() => {
                  if (!confirm) return setConfirm(true);
                  close();
                  onClear();
                }}
                style={({ pressed }) => [styles.bBtn, { flex: 1 }, confirm && styles.bBtnErase, pressed && { opacity: 0.6 }]}
              >
                <MaterialCommunityIcons name="eraser" size={16} color={confirm ? A('#fff') : A('#ff8a80')} />
                <Text style={[styles.bBtnText, confirm && { color: A('#fff') }]}>{confirm ? 'Erase?' : 'Clear'}</Text>
              </Pressable>
            </View>
            {confirm ? <Text style={styles.menuTitle}>Tap Erase? again to erase {clearWhat}.</Text> : null}
          </View>
          {at ? <View style={[styles.tail, { left: at.tail - 8, bottom: at.bottom - 8 }]} /> : null}
        </Pressable>
      </Modal>
    </>
  );
}

const styles = themed(() => StyleSheet.create({
  barWrap: { backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: C.line },
  bar: { flexGrow: 1, flexDirection: 'row', alignItems: 'center', gap: 4, padding: 6, minHeight: 52 },
  // Always first on the bar; as wide as the name (+ arrow), so the same on every page.
  pattern: { width: 44, height: 40, paddingLeft: 0, paddingRight: 0, justifyContent: 'center' },
  erase: { height: 40, width: 44, borderRadius: 8, backgroundColor: C.raised, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  arrow: { position: 'absolute', right: 0, bottom: -1 },
  menuTitle: { color: C.dim, fontSize: 12, fontWeight: '700' },
  bOpt: { width: 54, paddingHorizontal: 0, justifyContent: 'center' },
  zoomRow: { position: 'absolute', flexDirection: 'row', alignItems: 'center', gap: 10, padding: 8 },
  fader: { flex: 1, height: 48, justifyContent: 'center' },
  faderGroove: { position: 'absolute', left: 11, right: 11, top: 15, height: 6, borderRadius: 3, backgroundColor: A('#111'), borderWidth: 1, borderColor: A('#ffffff33') },
  faderMark: { position: 'absolute', top: 26, width: 16, alignItems: 'center' },
  faderTick: { width: 1, height: 5, backgroundColor: C.dim },
  faderNum: { color: C.dim, fontSize: 9, fontWeight: '700' },
  faderCap: { position: 'absolute', top: 2, width: 22, height: 32, borderRadius: 4, backgroundColor: A('#3a3b4299'), borderWidth: 1, borderColor: A('#ffffff40'), borderBottomWidth: 3, borderBottomColor: A('#1a1b1f'), alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOpacity: 0.4, shadowRadius: 3, shadowOffset: { width: 0, height: 2 }, elevation: 4 },
  faderCapLine: { width: 2, height: 18, borderRadius: 1, backgroundColor: C.accent },
  // See-through, like the old floating bar.
  zoomFull: { width: 44, height: 44, alignSelf: 'flex-end', borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: A('#2a2a3166'), borderWidth: 1, borderColor: A('#ffffff26') },
  bBtnOn: { backgroundColor: C.accentDim },
  toggleText: { color: C.text, fontSize: 11, fontWeight: '800' },
  scrim: { flex: 1, backgroundColor: A('#0006') },
  bubble: { position: 'absolute', width: 240, backgroundColor: C.panel, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 12, gap: 10 },
  tail: { position: 'absolute', width: 16, height: 16, backgroundColor: C.panel, borderRightWidth: 1, borderBottomWidth: 1, borderColor: C.line, transform: [{ rotate: '45deg' }] },
  bubbleText: { color: C.text, fontSize: 14, fontWeight: '700' },
  bubbleRow: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
  bBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 14, borderRadius: 8, backgroundColor: C.raised },
  bBtnErase: { backgroundColor: A('#d9342b') },
  bBtnText: { color: C.text, fontSize: 13, fontWeight: '800' },
  len: { color: C.text, fontSize: 12, fontWeight: '700', minWidth: 42, textAlign: 'center' },
}));
