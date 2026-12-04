import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { gamepads, IS_EXPO_GO } from '../../modules/daw-engine';
import { themed } from '../theme';
import { C } from '../ui';
import {
  clearGamepad, GAMEPAD_ACTIONS, gamepadLastPress, gamepadLearning, gamepadMap, gamepadSheetOpen,
  learnGamepad, resetGamepad, setGamepadSheet, useGamepadState,
} from './gamepad';

const FACE: Record<string, string> = { A: '#3fb950', B: '#f85149', X: '#4c8dff', Y: '#e3b341' };
const DPAD: Record<string, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = {
  Up: 'arrow-up-bold', Down: 'arrow-down-bold', Left: 'arrow-left-bold', Right: 'arrow-right-bold',
};

/** A controller button drawn like it looks: coloured face buttons, a D-pad, shoulder pills. */
export function PadButton({ name, lit }: { name: string; lit?: boolean }) {
  if (name.startsWith('RS ') && DPAD[name.slice(3)])
    return (
      <View style={[styles.pill, styles.dpad, lit && { backgroundColor: C.accent, borderColor: C.accent }]}>
        <Text style={[styles.btnText, lit && { color: '#fff' }]}>RS</Text>
        <MaterialCommunityIcons name={DPAD[name.slice(3)]} size={15} color={lit ? '#fff' : C.text} />
      </View>
    );
  if (DPAD[name])
    return (
      <View style={[styles.pill, styles.dpad, lit && { backgroundColor: C.accent, borderColor: C.accent }]}>
        <MaterialCommunityIcons name="gamepad" size={14} color={lit ? '#fff' : C.dim} />
        <MaterialCommunityIcons name={DPAD[name]} size={15} color={lit ? '#fff' : C.text} />
      </View>
    );
  const face = FACE[name];
  return (
    <View style={[face ? styles.face : styles.pill, face && { borderColor: face }, lit && { backgroundColor: C.accent, borderColor: C.accent }]}>
      <Text style={[styles.btnText, face && { color: face }, lit && { color: '#fff' }]}>{name}</Text>
    </View>
  );
}

/** Settings → Game controller: what each button does. Tap an action, then press a button. */
export function GamepadSheet() {
  useGamepadState();
  const open = gamepadSheetOpen();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    const r = () => setNames(gamepads());
    r();
    const t = setInterval(r, 1500);
    return () => clearInterval(t);
  }, [open]);
  if (!open) return null;
  const map = gamepadMap();
  const learning = gamepadLearning();
  const last = gamepadLastPress();
  const close = () => setGamepadSheet(false);
  return (
    <Pressable style={styles.scrim} onPress={close}>
      <Pressable style={styles.sheet} onPress={() => {}}>
        <View style={styles.head}>
          <MaterialCommunityIcons name="gamepad-variant" size={20} color={C.accent} />
          <Text style={styles.title}>Game controller</Text>
          <Pressable onPress={close} hitSlop={8} accessibilityLabel="Close">
            <MaterialCommunityIcons name="close" size={22} color={C.dim} />
          </Pressable>
        </View>
        <View style={styles.status}>
          <MaterialCommunityIcons name={names.length ? 'check-circle' : 'bluetooth-off'} size={16} color={names.length ? C.accent : C.dim} />
          <Text style={styles.statusText} numberOfLines={1}>
            {IS_EXPO_GO ? 'Controllers work in the installed app (APK), not in Expo Go.' : names.length ? names.join(', ') : 'No controller. Pair it in Android Bluetooth settings (on phone-clip pads, use Android mode), or plug it in.'}
          </Text>
          {last ? <PadButton name={last} lit /> : null}
        </View>
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 6 }}>
          {GAMEPAD_ACTIONS.map((a) => {
            const b = map[a.id];
            const wait = learning === a.id;
            return (
              <Pressable
                key={a.id}
                onPress={() => learnGamepad(wait ? null : a.id)}
                onLongPress={() => clearGamepad(a.id)}
                accessibilityLabel={`${a.label}: ${b ?? 'not set'}. Tap, then press a button`}
                style={({ pressed }) => [styles.row, wait && styles.rowWait, pressed && { opacity: 0.6 }]}
              >
                <MaterialCommunityIcons name={a.icon} size={20} color={C.dim} />
                <Text style={styles.name} numberOfLines={1}>{a.label}</Text>
                {wait ? (
                  <Text style={styles.wait}>Press a button…</Text>
                ) : b ? (
                  a.id === 'tabs' ? (
                    <View style={styles.combo}>
                      <PadButton name={b} />
                      <Text style={styles.plus}>+</Text>
                      <View style={[styles.pill, styles.dpad]}>
                        <Text style={styles.btnText}>RS</Text>
                        <MaterialCommunityIcons name="arrow-all" size={14} color={C.text} />
                      </View>
                    </View>
                  ) : (
                    <PadButton name={b} />
                  )
                ) : (
                  <Text style={styles.none}>—</Text>
                )}
              </Pressable>
            );
          })}
          <Text style={styles.section}>Left stick (in the highlighted panel)</Text>
          <View style={styles.fixed}>
            <MaterialCommunityIcons name="format-list-bulleted" size={20} color={C.dim} />
            <Text style={styles.name}>View: track · Pads: pad · Mixer: track</Text>
            <View style={[styles.pill, styles.dpad]}>
              <Text style={styles.btnText}>LS</Text>
              <MaterialCommunityIcons name="arrow-up-down-bold" size={15} color={C.text} />
            </View>
          </View>
          <View style={styles.fixed}>
            <MaterialCommunityIcons name="ray-vertex" size={20} color={C.dim} />
            <Text style={styles.name}>View: playhead · Pads: pad · Mixer: volume</Text>
            <View style={[styles.pill, styles.dpad]}>
              <Text style={styles.btnText}>LS</Text>
              <MaterialCommunityIcons name="arrow-left-right-bold" size={15} color={C.text} />
            </View>
          </View>
        </ScrollView>
        <View style={styles.foot}>
          <Text style={styles.note}>Tap an action, then press a button. Hold to clear.</Text>
          <Pressable onPress={resetGamepad} style={({ pressed }) => [styles.reset, pressed && { opacity: 0.6 }]} accessibilityLabel="Reset to default buttons">
            <MaterialCommunityIcons name="restore" size={16} color={C.text} />
            <Text style={styles.resetText}>Reset</Text>
          </Pressable>
        </View>
      </Pressable>
    </Pressable>
  );
}

const styles = themed(() => StyleSheet.create({
  scrim: { position: "absolute", left: 0, right: 0, top: 0, bottom: 0, backgroundColor: '#0008', justifyContent: 'center', padding: 20, zIndex: 50, elevation: 50 },
  sheet: { backgroundColor: C.panel, borderRadius: 14, padding: 14, gap: 10, maxHeight: '86%', width: '100%', maxWidth: 460, alignSelf: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, color: C.text, fontSize: 16, fontWeight: '800' },
  status: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28 },
  statusText: { flex: 1, color: C.dim, fontSize: 12, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, height: 46, borderRadius: 10, backgroundColor: C.raised, borderWidth: 1, borderColor: 'transparent' },
  rowWait: { borderColor: C.accent },
  name: { flex: 1, color: C.text, fontSize: 14, fontWeight: '600' },
  wait: { color: C.accent, fontSize: 13, fontWeight: '700' },
  none: { color: C.dim, fontSize: 16, width: 28, textAlign: 'center' },
  face: { width: 28, height: 28, borderRadius: 14, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  pill: { minWidth: 34, height: 24, paddingHorizontal: 7, borderRadius: 8, borderWidth: 1.5, borderColor: C.dim, alignItems: 'center', justifyContent: 'center' },
  section: { color: C.dim, fontSize: 12, fontWeight: '700', marginTop: 6 },
  fixed: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, height: 40 },
  dpad: { flexDirection: 'row', gap: 2 },
  combo: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  plus: { color: C.dim, fontSize: 13, fontWeight: '800' },
  btnText: { color: C.text, fontSize: 12, fontWeight: '800' },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  note: { flex: 1, color: C.dim, fontSize: 12, lineHeight: 17 },
  reset: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 32, borderRadius: 8, backgroundColor: C.raised },
  resetText: { color: C.text, fontSize: 13, fontWeight: '700' },
}));
