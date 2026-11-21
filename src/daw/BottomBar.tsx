// The tool bar every page shows at the bottom, in one layout: the pattern
// drop-down first, then the page's tools, then the part length (− bars +) on the right.
import React, { useRef, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { C, IconButton } from '../ui';
import { PatternPicker } from './Patterns';
import { useBottomInset } from './zoom';
import { useHelp } from './help';

export function BottomBar({ children }: { children: React.ReactNode }) {
  const onLayout = useBottomInset();
  return (
    <View style={styles.bar} onLayout={onLayout}>
      {children}
    </View>
  );
}

/** Pattern drop-down for the bottom bar. */
export function BarPattern() {
  return <PatternPicker short style={styles.pattern} />;
}

/** − N bars + (the selected track's part length). */
export function BarLength({ bars, onChange, max = 16 }: { bars: number; onChange: (n: number) => void; max?: number }) {
  return (
    <>
      <IconButton icon="minus" label="Shorter part" onPress={() => onChange(bars - 1)} disabled={bars <= 1} />
      <Text style={styles.len}>
        {bars} bar{bars === 1 ? '' : 's'}
      </Text>
      <IconButton icon="plus" label="Longer part" onPress={() => onChange(bars + 1)} disabled={bars >= max} />
    </>
  );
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
        <MaterialCommunityIcons name="eraser" size={20} color="#ff8a80" />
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
                <MaterialCommunityIcons name="eraser" size={16} color="#fff" />
                <Text style={[styles.bBtnText, { color: '#fff' }]}>Erase</Text>
              </Pressable>
            </View>
          </View>
          {at ? <View style={[styles.tail, { left: at.tail - 8, bottom: at.bottom - 8 }]} /> : null}
        </Pressable>
      </Modal>
    </>
  );
}

/** A button that steps through a few choices on each tap (shows the current one). */
export function BarToggle({ label, value, onPress }: { label: string; value: string; onPress: () => void }) {
  const ref = useHelp(label);
  return (
    <Pressable ref={ref as never} onPress={onPress} hitSlop={4} accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} style={({ pressed }) => [styles.erase, pressed && { opacity: 0.6 }]}>
      <Text style={styles.toggleText}>{value}</Text>
    </Pressable>
  );
}

export const BarSpacer = () => <View style={{ flex: 1 }} />;

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 6, backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: C.line, minHeight: 52 },
  // Always first on the bar; as wide as the name (+ arrow), so the same on every page.
  pattern: { width: 44, height: 40, paddingLeft: 0, paddingRight: 0, justifyContent: 'center' },
  erase: { height: 40, width: 44, borderRadius: 8, backgroundColor: C.raised, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  toggleText: { color: C.text, fontSize: 12, fontWeight: '800' },
  scrim: { flex: 1, backgroundColor: '#0006' },
  bubble: { position: 'absolute', width: 240, backgroundColor: C.panel, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 12, gap: 10 },
  tail: { position: 'absolute', width: 16, height: 16, backgroundColor: C.panel, borderRightWidth: 1, borderBottomWidth: 1, borderColor: C.line, transform: [{ rotate: '45deg' }] },
  bubbleText: { color: C.text, fontSize: 14, fontWeight: '700' },
  bubbleRow: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
  bBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 36, paddingHorizontal: 14, borderRadius: 8, backgroundColor: C.raised },
  bBtnErase: { backgroundColor: '#d9342b' },
  bBtnText: { color: C.text, fontSize: 13, fontWeight: '800' },
  len: { color: C.text, fontSize: 12, fontWeight: '700', minWidth: 42, textAlign: 'center' },
});
