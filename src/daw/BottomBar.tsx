// The tool bar every page shows at the bottom, in one layout: the pattern
// drop-down first, then the page's tools, then the part length (− bars +) on the right.
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { C, IconButton } from '../ui';
import { PatternPicker } from './Patterns';
import { useBottomInset } from './zoom';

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

export const BarSpacer = () => <View style={{ flex: 1 }} />;

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 6, backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: C.line, minHeight: 52 },
  // Always first on the bar and the same size on every page.
  pattern: { width: 132, flexShrink: 0 },
  len: { color: C.text, fontSize: 12, fontWeight: '700', minWidth: 42, textAlign: 'center' },
});
