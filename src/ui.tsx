import { useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, Pressable, StyleSheet, Text, View, ViewStyle } from 'react-native';

export const C = {
  bg: '#121214',
  panel: '#1a1a1e',
  raised: '#2a2a30',
  line: '#2c2c33',
  text: '#ffffff',
  dim: '#8a8a93',
  accent: '#ff5c33',
  accentDim: '#5a3326',
  rec: '#ff3b30',
};

export function Button({
  label,
  onPress,
  disabled,
  active,
  grow,
  small,
  color,
  style,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  grow?: boolean;
  small?: boolean;
  color?: string;
  style?: ViewStyle;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      // A finger that slides a little while tapping still counts as a tap.
      pressRetentionOffset={{ top: 24, bottom: 24, left: 24, right: 24 }}
      style={({ pressed }) => [
        ui.button,
        small && ui.small,
        active && ui.active,
        color ? { backgroundColor: color } : null,
        grow && ui.grow,
        (pressed || disabled) && ui.pressed,
        style,
      ]}
    >
      <Text style={[ui.buttonText, small && ui.smallText]} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export function Stepper(props: { label: string; value: string; onMinus: () => void; onPlus: () => void }) {
  return (
    <View style={ui.stepper}>
      <Text style={ui.stepLabel}>{props.label}</Text>
      <Pressable onPress={props.onMinus} style={({ pressed }) => [ui.stepButton, pressed && ui.pressed]}>
        <Text style={ui.buttonText}>−</Text>
      </Pressable>
      <Text style={ui.stepValue}>{props.value}</Text>
      <Pressable onPress={props.onPlus} style={({ pressed }) => [ui.stepButton, pressed && ui.pressed]}>
        <Text style={ui.buttonText}>+</Text>
      </Pressable>
    </View>
  );
}

const toNorm = (v: number, min: number, max: number, log?: boolean) =>
  log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
const fromNorm = (n: number, min: number, max: number, log?: boolean) =>
  log ? min * Math.pow(max / min, n) : min + n * (max - min);

/** Horizontal slider. Drag anywhere on it; onChange fires continuously, onEnd once. */
export function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  log?: boolean;
  step?: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  onStart?: () => void;
  onEnd?: () => void;
  color?: string;
  compact?: boolean;
}) {
  const { label, value, min, max, log, format, color = C.accent, compact } = props;
  const [width, setWidth] = useState(0);
  const live = useRef({ props, width });
  live.current = { props, width };
  const startNorm = useRef(0);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const { props: p, width: w } = live.current;
          p.onStart?.();
          const n = Math.max(0, Math.min(1, e.nativeEvent.locationX / Math.max(1, w)));
          startNorm.current = n;
          emit(n);
        },
        onPanResponderMove: (_e, g) => {
          const { width: w } = live.current;
          emit(Math.max(0, Math.min(1, startNorm.current + g.dx / Math.max(1, w))));
        },
        onPanResponderRelease: () => live.current.props.onEnd?.(),
        onPanResponderTerminate: () => live.current.props.onEnd?.(),
      }),
    [],
  );
  function emit(n: number) {
    const p = live.current.props;
    let v = fromNorm(n, p.min, p.max, p.log);
    if (p.step) v = Math.round(v / p.step) * p.step;
    p.onChange(v);
  }

  const n = Math.max(0, Math.min(1, toNorm(value, min, max, log)));
  return (
    <View style={compact ? ui.sliderCompact : ui.sliderWrap}>
      <View style={ui.sliderHead}>
        <Text style={ui.sliderLabel}>{label}</Text>
        <Text style={ui.sliderValue}>{format(value)}</Text>
      </View>
      <View style={ui.sliderTrack} onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)} {...responder.panHandlers}>
        <View pointerEvents="none" style={[ui.sliderFill, { width: `${n * 100}%`, backgroundColor: color }]} />
      </View>
    </View>
  );
}

/** Vertical mixer fader, 0..1. */
export function Fader(props: { value: number; onChange: (v: number) => void; onStart?: () => void; onEnd?: () => void; color?: string; height?: number }) {
  const { value, color = C.accent, height = 160 } = props;
  const live = useRef(props);
  live.current = props;
  const start = useRef(0);
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          live.current.onStart?.();
          start.current = live.current.value;
        },
        onPanResponderMove: (_e, g) => {
          live.current.onChange(Math.max(0, Math.min(1, start.current - g.dy / (live.current.height ?? 160))));
        },
        onPanResponderRelease: () => live.current.onEnd?.(),
        onPanResponderTerminate: () => live.current.onEnd?.(),
      }),
    [],
  );
  return (
    <View style={[ui.fader, { height }]} {...responder.panHandlers}>
      <View pointerEvents="none" style={[ui.faderFill, { height: `${value * 100}%`, backgroundColor: color }]} />
      <View pointerEvents="none" style={[ui.faderCap, { bottom: `${value * 100}%` }]} />
    </View>
  );
}

export const ui = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  button: { backgroundColor: C.raised, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, alignItems: 'center', justifyContent: 'center', minHeight: 40 },
  small: { paddingVertical: 6, paddingHorizontal: 10, minHeight: 32 },
  grow: { flexGrow: 1 },
  active: { backgroundColor: C.accentDim },
  pressed: { opacity: 0.5 },
  buttonText: { color: C.text, fontSize: 14, fontWeight: '600' },
  smallText: { fontSize: 12 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepLabel: { color: C.dim, minWidth: 48 },
  stepButton: { backgroundColor: C.raised, width: 40, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  stepValue: { color: C.text, minWidth: 64, textAlign: 'center', fontVariant: ['tabular-nums'] },
  dim: { color: C.dim },
  section: { color: C.dim, fontSize: 12, fontWeight: '700', marginTop: 6 },
  sliderWrap: { gap: 4, minWidth: 140, flexGrow: 1, flexBasis: 140 },
  sliderCompact: { gap: 4, alignSelf: 'stretch' },
  sliderHead: { flexDirection: 'row', justifyContent: 'space-between' },
  sliderLabel: { color: C.dim, fontSize: 12 },
  sliderValue: { color: C.text, fontSize: 12, fontVariant: ['tabular-nums'] },
  sliderTrack: { height: 28, borderRadius: 6, backgroundColor: C.raised, overflow: 'hidden' },
  sliderFill: { position: 'absolute', left: 0, top: 0, bottom: 0, opacity: 0.85 },
  fader: { width: 36, borderRadius: 8, backgroundColor: C.raised, overflow: 'hidden', alignSelf: 'center' },
  faderFill: { position: 'absolute', left: 0, right: 0, bottom: 0, opacity: 0.7 },
  faderCap: { position: 'absolute', left: 0, right: 0, height: 4, backgroundColor: '#fff', marginBottom: -2 },
});
