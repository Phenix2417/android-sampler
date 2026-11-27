import { useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, Pressable, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { useHelp } from './daw/help';
import Svg, { Circle, Path } from 'react-native-svg';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { ComponentProps } from 'react';

export { C } from './theme';
import { A, C, themed } from './theme';

/** Every button icon: one size (MaterialCommunityIcons). Inline icons next to text: ICON_INLINE. */
export const ICON_SIZE = 22;
export const ICON_INLINE = 16;

export function Button({
  label,
  onPress,
  disabled,
  active,
  grow,
  small,
  color,
  style,
  help,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  grow?: boolean;
  small?: boolean;
  color?: string;
  style?: ViewStyle;
  /** Help-mode key (defaults to the label). */
  help?: string;
}) {
  const ref = useHelp(help ?? label);
  return (
    <Pressable
      ref={ref as never}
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

/** Square icon button; `label` is read by screen readers. */
export function IconButton({
  icon,
  label,
  onPress,
  active,
  disabled,
  color,
}: {
  icon: ComponentProps<typeof MaterialCommunityIcons>['name'];
  label: string;
  onPress: () => void;
  active?: boolean;
  disabled?: boolean;
  color?: string;
}) {
  const ref = useHelp(label);
  return (
    <Pressable
      ref={ref as never}
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={label}
      pressRetentionOffset={{ top: 24, bottom: 24, left: 24, right: 24 }}
      style={({ pressed }) => [ui.iconBtn, active && ui.active, (pressed || disabled) && ui.pressed]}
    >
      <MaterialCommunityIcons name={icon} size={ICON_SIZE} color={color ?? C.text} />
    </Pressable>
  );
}

export function Stepper(props: { label: string; value: string; onMinus: () => void; onPlus: () => void; help?: string }) {
  const ref = useHelp(props.help ?? props.label);
  return (
    <View ref={ref as never} style={ui.stepper}>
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
  help?: string;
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
  /** Double-tap resets to this. */
  defaultValue?: number;
}) {
  const { label, value, min, max, log, format, color = C.accent, compact } = props;
  const helpRef = useHelp(props.help ?? label);
  const [width, setWidth] = useState(0);
  const live = useRef({ props, width });
  live.current = { props, width };
  const startNorm = useRef(0);
  const lastTap = useRef(0);
  const resetting = useRef(false);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const { props: p, width: w } = live.current;
          p.onStart?.();
          const now = Date.now();
          resetting.current = now - lastTap.current < 300 && p.defaultValue !== undefined;
          lastTap.current = now;
          if (resetting.current) {
            p.onChange(p.defaultValue!);
            return;
          }
          const n = Math.max(0, Math.min(1, e.nativeEvent.locationX / Math.max(1, w)));
          startNorm.current = n;
          emit(n);
        },
        onPanResponderMove: (_e, g) => {
          const { width: w } = live.current;
          if (resetting.current) return;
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
    <View ref={helpRef as never} style={compact ? ui.sliderCompact : ui.sliderWrap}>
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
export function Fader(props: {
  value: number;
  onChange: (v: number) => void;
  onStart?: () => void;
  onEnd?: () => void;
  color?: string;
  height?: number;
  /** Double-tap resets to this. */
  defaultValue?: number;
  help?: string;
}) {
  const { value, color = C.accent, height = 160 } = props;
  const helpRef = useHelp(props.help ?? 'Fader');
  const live = useRef(props);
  live.current = props;
  const start = useRef(0);
  const lastTap = useRef(0);
  const resetting = useRef(false);
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          const p = live.current;
          p.onStart?.();
          start.current = p.value;
          const now = Date.now();
          resetting.current = now - lastTap.current < 300 && p.defaultValue !== undefined;
          lastTap.current = now;
          if (resetting.current) p.onChange(p.defaultValue!);
        },
        onPanResponderMove: (_e, g) => {
          if (resetting.current) return;
          live.current.onChange(Math.max(0, Math.min(1, start.current - g.dy / (live.current.height ?? 160))));
        },
        onPanResponderRelease: () => live.current.onEnd?.(),
        onPanResponderTerminate: () => live.current.onEnd?.(),
      }),
    [],
  );
  return (
    <View ref={helpRef as never} style={[ui.fader, { height }]} {...responder.panHandlers}>
      <View pointerEvents="none" style={[ui.faderFill, { height: `${value * 100}%`, backgroundColor: color }]} />
      <View pointerEvents="none" style={[ui.faderCap, { bottom: `${value * 100}%` }]} />
    </View>
  );
}

/**
 * Rotary knob. Drag up/down to turn (about 160 px for the full range), double-tap to reset.
 * bipolar: the arc grows from the centre (pan, tune) instead of from the minimum.
 */
export function Knob(props: {
  label: string;
  help?: string;
  value: number;
  min: number;
  max: number;
  defaultValue?: number;
  step?: number;
  bipolar?: boolean;
  /** Logarithmic travel (for frequencies, times). */
  log?: boolean;
  /** Called when the knob is touched (e.g. to make it the touch strip's target). */
  onTouch?: () => void;
  /** Highlights the label (the knob the touch strip controls). */
  focused?: boolean;
  size?: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  onStart?: () => void;
  onEnd?: () => void;
  color?: string;
}) {
  const { label, value, min, max, bipolar, log, size = 58, format, color = C.accent } = props;
  const helpRef = useHelp(props.help ?? `Knob ${label}`);
  const live = useRef(props);
  live.current = props;
  const start = useRef(0);
  const lastTap = useRef(0);
  const resetting = useRef(false);
  // Value bubble shown above the knob while it's being turned.
  const [active, setActive] = useState(false);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setActive(true);
  };
  const hideSoon = (ms: number) => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setActive(false), ms);
  };
  const ctl = useRef({ show, hideSoon });
  ctl.current = { show, hideSoon };

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          const p = live.current;
          start.current = toNorm(p.value, p.min, p.max, p.log);
          p.onTouch?.();
          p.onStart?.();
          ctl.current.show();
          const now = Date.now();
          // Double-tap: back to the default, and the rest of this touch can't turn the knob.
          resetting.current = now - lastTap.current < 300 && p.defaultValue !== undefined;
          lastTap.current = now;
          if (resetting.current) p.onChange(p.defaultValue!);
        },
        onPanResponderMove: (_e, g) => {
          const p = live.current;
          // Ignore finger jitter so a tap never nudges the value.
          if (resetting.current || Math.abs(g.dy) + Math.abs(g.dx) < 4) return;
          const n = Math.max(0, Math.min(1, start.current - (g.dy - g.dx * 0.25) / 160));
          let v = fromNorm(n, p.min, p.max, p.log);
          if (p.step) v = Math.round(v / p.step) * p.step;
          p.onChange(v);
        },
        onPanResponderRelease: () => {
          live.current.onEnd?.();
          ctl.current.hideSoon(450);
        },
        onPanResponderTerminate: () => {
          live.current.onEnd?.();
          ctl.current.hideSoon(0);
        },
      }),
    [],
  );

  // 270° sweep from -135° (min) to +135° (max), 0° = straight up.
  const n = Math.max(0, Math.min(1, toNorm(value, min, max, log)));
  const r = size / 2 - 5;
  const c = size / 2;
  const pt = (deg: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return `${(c + r * Math.cos(a)).toFixed(2)} ${(c + r * Math.sin(a)).toFixed(2)}`;
  };
  const arc = (from: number, to: number) => {
    if (Math.abs(to - from) < 0.5) return '';
    const [a, b] = from < to ? [from, to] : [to, from];
    return `M${pt(a)} A${r} ${r} 0 ${b - a > 180 ? 1 : 0} 1 ${pt(b)}`;
  };
  const angle = -135 + n * 270;
  const origin = bipolar ? 0 : -135;
  const ia = ((angle - 90) * Math.PI) / 180;

  return (
    <View ref={helpRef as never} style={[ui.knobWrap, active && ui.knobWrapActive]}>
      {active ? (
        <View pointerEvents="none" style={[ui.knobBubble, { bottom: size + 34 }]}>
          <Text style={ui.knobBubbleLabel}>{label}</Text>
          <Text style={[ui.knobBubbleValue, { color }]}>{format(value)}</Text>
          <View style={ui.knobBubbleTail} />
        </View>
      ) : null}
      <View style={{ width: size, height: size }} {...responder.panHandlers}>
        <View pointerEvents="none">
          <Svg width={size} height={size}>
            <Path d={arc(-135, 135)} stroke={A("#3a3a42")} strokeWidth={5} strokeLinecap="round" fill="none" />
            <Path d={arc(origin, angle)} stroke={color} strokeWidth={5} strokeLinecap="round" fill="none" />
            <Circle cx={c} cy={c} r={r - 8} fill={A("#2e2e35")} />
            <Path d={`M${c + (r - 16) * Math.cos(ia)} ${c + (r - 16) * Math.sin(ia)} L${c + (r - 9) * Math.cos(ia)} ${c + (r - 9) * Math.sin(ia)}`} stroke={A("#fff")} strokeWidth={3} strokeLinecap="round" />
          </Svg>
        </View>
      </View>
      <Text style={ui.knobValue} numberOfLines={1}>
        {format(value)}
      </Text>
      <Text style={[ui.knobLabel, props.focused && { color, fontWeight: '800' }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export const ui = themed(() => StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  button: { backgroundColor: C.raised, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, alignItems: 'center', justifyContent: 'center', minHeight: 40 },
  small: { paddingVertical: 6, paddingHorizontal: 10, minHeight: 32 },
  grow: { flexGrow: 1 },
  iconBtn: { width: 44, height: 40, borderRadius: 8, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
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
  knobWrap: { alignItems: 'center', minWidth: 64 },
  knobWrapActive: { zIndex: 10, elevation: 10 },
  knobBubble: { position: 'absolute', minWidth: 96, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 12, backgroundColor: A('#2c2c33'), borderWidth: 1, borderColor: A('#ffffff30'), alignItems: 'center', shadowColor: A('#000'), shadowOpacity: 0.5, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 12 },
  knobBubbleLabel: { color: C.dim, fontSize: 11, fontWeight: '600' },
  knobBubbleValue: { fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  knobBubbleTail: { position: 'absolute', bottom: -6, width: 12, height: 12, backgroundColor: A('#2c2c33'), borderRightWidth: 1, borderBottomWidth: 1, borderColor: A('#ffffff30'), transform: [{ rotate: '45deg' }] },
  knobValue: { color: C.text, fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'], marginTop: 2 },
  knobLabel: { color: C.dim, fontSize: 11 },
  sliderHead: { flexDirection: 'row', justifyContent: 'space-between' },
  sliderLabel: { color: C.dim, fontSize: 12 },
  sliderValue: { color: C.text, fontSize: 12, fontVariant: ['tabular-nums'] },
  sliderTrack: { height: 28, borderRadius: 6, backgroundColor: C.raised, overflow: 'hidden' },
  sliderFill: { position: 'absolute', left: 0, top: 0, bottom: 0, opacity: 0.85 },
  fader: { width: 36, borderRadius: 8, backgroundColor: C.raised, overflow: 'hidden', alignSelf: 'center' },
  faderFill: { position: 'absolute', left: 0, right: 0, bottom: 0, opacity: 0.7 },
  faderCap: { position: 'absolute', left: 0, right: 0, height: 4, backgroundColor: A('#fff'), marginBottom: -2 },
}));
