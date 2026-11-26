import { A, themed } from '../theme';
// The tool bar every page shows at the bottom, in one layout: the pattern
// drop-down first, then the page's tools, then the part length (− bars +) on the right.
import React, { useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Modal, Pressable, StyleSheet, Text, View, ScrollView, useWindowDimensions } from 'react-native';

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

/** Zoom levels: 1x = fully zoomed out, then 2x … 7x (as far as the page zooms). */
const ZOOM_STEPS = [1, 2, 3, 4, 5, 6, 7];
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
  const steps = r ? ZOOM_STEPS.filter((k) => k === 1 || r.min * k <= r.max * 1.001) : [];
  const now = r ? r.value / r.min : 1;
  // The level closest to the current zoom is lit.
  const nearest = steps.reduce((a, k) => (Math.abs(Math.log(now / k)) < Math.abs(Math.log(now / a)) ? k : a), 1);
  const pick = (v: number) => {
    r?.set(v);
    setOpen(false);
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
        <Pressable style={styles.scrim} onPress={() => setOpen(false)}>
          {at ? (
            <View style={[styles.bubble, { width: 194, right: at.right, bottom: at.bottom }]}>
              {r ? (
                <>
                  <Text style={styles.menuTitle}>Zoom</Text>
                  <View style={[styles.bubbleRow, { flexWrap: 'wrap', justifyContent: 'flex-start', gap: 6 }]}>
                    {steps.map((k) => (
                      <Pressable key={k} onPress={() => pick(r.min * k)} style={({ pressed }) => [styles.bBtn, styles.zOpt, k === nearest && styles.bBtnOn, pressed && { opacity: 0.6 }]}>
                        <Text style={styles.bBtnText}>{`${k}x`}</Text>
                      </Pressable>
                    ))}
                  </View>
                </>
              ) : null}
              <Pressable
                accessibilityLabel={focus.on ? 'Exit full screen' : 'Full screen'}
                onPress={() => {
                  setOpen(false);
                  focus.toggle();
                }}
                style={({ pressed }) => [styles.bBtn, focus.on && styles.bBtnOn, pressed && { opacity: 0.6 }]}
              >
                <MaterialCommunityIcons name={focus.on ? 'fullscreen-exit' : 'fullscreen'} size={18} color={C.text} />
                <Text style={styles.bBtnText}>{focus.on ? 'Exit full screen' : 'Full screen'}</Text>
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
  zOpt: { width: 52, paddingHorizontal: 0, justifyContent: 'center' },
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
