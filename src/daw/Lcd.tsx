import React from 'react';
import { View } from 'react-native';
import Svg, { Polygon } from 'react-native-svg';

/**
 * Digits like an old pocket calculator's LCD: seven segments each, unlit segments faintly
 * visible, dark on a grey-green glass.
 */

// Segments on: a (top), b (top right), c (bottom right), d (bottom), e (bottom left), f (top left), g (middle).
const DIGITS: Record<string, string> = {
  '0': 'abcdef',
  '1': 'bc',
  '2': 'abdeg',
  '3': 'abcdg',
  '4': 'bcfg',
  '5': 'acdfg',
  '6': 'acdefg',
  '7': 'abc',
  '8': 'abcdefg',
  '9': 'abcdfg',
  '-': 'g',
  ' ': '',
};

export const LCD_GLASS = '#a9b597';
export const LCD_INK = '#1c2316';

function Digit({ ch, h, ink }: { ch: string; h: number; ink: string }) {
  const w = h * 0.55;
  const t = h * 0.12; // segment thickness
  const g = t * 0.18; // gap at the joints
  const on = DIGITS[ch] ?? '';
  const m = h / 2;
  // Horizontal segment centred at y, vertical segment from y0 to y1 at x.
  const hor = (y: number) => `${t / 2 + g},${y} ${t + g},${y - t / 2} ${w - t - g},${y - t / 2} ${w - t / 2 - g},${y} ${w - t - g},${y + t / 2} ${t + g},${y + t / 2}`;
  const ver = (x: number, y0: number, y1: number) => `${x},${y0 + g} ${x + t / 2},${y0 + t / 2 + g} ${x + t / 2},${y1 - t / 2 - g} ${x},${y1 - g} ${x - t / 2},${y1 - t / 2 - g} ${x - t / 2},${y0 + t / 2 + g}`;
  const segs: Record<string, string> = {
    a: hor(t / 2),
    g: hor(m),
    d: hor(h - t / 2),
    f: ver(t / 2, t / 2, m),
    b: ver(w - t / 2, t / 2, m),
    e: ver(t / 2, m, h - t / 2),
    c: ver(w - t / 2, m, h - t / 2),
  };
  // A slight italic slant, like the real thing.
  return (
    <Svg width={w + h * 0.08} height={h} viewBox={`${-h * 0.08} 0 ${w + h * 0.08} ${h}`}>
      {Object.entries(segs).map(([k, pts]) => (
        <Polygon key={k} points={pts} fill={on.includes(k) ? ink : ink + '14'} transform={`skewX(-6) translate(${h * 0.05} 0)`} />
      ))}
    </Svg>
  );
}

/** A number on calculator-style digits, right-aligned in `width` digit places. */
export function LcdNumber({ value, digits = 3, height = 22, ink = LCD_INK }: { value: number | string; digits?: number; height?: number; ink?: string }) {
  const s = String(value).padStart(digits, ' ').slice(-digits);
  return (
    <View style={{ flexDirection: 'row', gap: height * 0.12 }}>
      {s.split('').map((ch, i) => (
        <Digit key={i} ch={ch} h={height} ink={ink} />
      ))}
    </View>
  );
}
