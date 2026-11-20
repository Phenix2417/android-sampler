import { Pressable, StyleSheet, Text, View } from 'react-native';

export function Button({
  label,
  onPress,
  disabled,
  active,
  grow,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  active?: boolean;
  grow?: boolean;
}) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [ui.button, active && ui.active, grow && ui.grow, (pressed || disabled) && ui.pressed]}
    >
      <Text style={ui.buttonText}>{label}</Text>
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

export const ui = StyleSheet.create({
  row: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'center' },
  button: { backgroundColor: '#2a2a30', paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, alignItems: 'center' },
  grow: { flexGrow: 1 },
  active: { backgroundColor: '#5a3326' },
  pressed: { opacity: 0.5 },
  buttonText: { color: 'white', fontSize: 14, fontWeight: '600' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  stepLabel: { color: '#8a8a93', minWidth: 48 },
  stepButton: { backgroundColor: '#2a2a30', width: 40, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  stepValue: { color: 'white', minWidth: 64, textAlign: 'center', fontVariant: ['tabular-nums'] },
  dim: { color: '#8a8a93' },
});
