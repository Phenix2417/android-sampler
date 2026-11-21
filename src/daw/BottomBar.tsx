// The tool bar every page shows at the bottom, in one layout: the pattern
// drop-down first, then the page's tools, then the part length (− bars +) on the right.
import React, { useEffect, useState } from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Pressable, StyleSheet, Text, View } from 'react-native';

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
  return <PatternPicker style={styles.pattern} />;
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
 * Erase, with a double confirm: the first tap arms it (it turns red and says "Erase?"), a
 * second tap within 3 s erases. Otherwise it disarms by itself.
 */
export function BarErase({ label, onConfirm, disabled }: { label: string; onConfirm: () => void; disabled?: boolean }) {
  const [armed, setArmed] = useState(false);
  const ref = useHelp(label);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <Pressable
      ref={ref as never}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={armed ? `${label}: tap again to confirm` : label}
      onPress={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onConfirm();
      }}
      style={({ pressed }) => [styles.erase, armed && styles.eraseArmed, (pressed || disabled) && { opacity: 0.4 }]}
    >
      <MaterialCommunityIcons name="eraser" size={20} color={armed ? '#fff' : '#ff8a80'} />
      {armed ? <Text style={styles.eraseText}>Erase?</Text> : null}
    </Pressable>
  );
}

export const BarSpacer = () => <View style={{ flex: 1 }} />;

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 6, backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: C.line, minHeight: 52 },
  // Always first on the bar and the same size on every page.
  pattern: { width: 132, flexShrink: 0 },
  erase: { height: 40, minWidth: 44, paddingHorizontal: 10, borderRadius: 8, backgroundColor: C.raised, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  eraseArmed: { backgroundColor: '#d9342b' },
  eraseText: { color: '#fff', fontSize: 13, fontWeight: '800' },
  len: { color: C.text, fontSize: 12, fontWeight: '700', minWidth: 42, textAlign: 'center' },
});
