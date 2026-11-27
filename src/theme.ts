import { useEffect, useState } from 'react';
import { Appearance } from 'react-native';

/**
 * Dark / light theme, following the phone's system setting (Settings > Display > Dark theme).
 *
 * The dark look is the design; the light one is derived from it: neutral greys are flipped in
 * brightness and see-through whites become see-through blacks, while colours (accent, pad and
 * track colours, record red) stay as they are. `C` is one shared object whose values switch with
 * the theme, and style sheets made with `themed()` are rebuilt for the theme in use.
 */

export type Scheme = 'dark' | 'light';

const DARK = {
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

let scheme: Scheme = Appearance.getColorScheme() === 'light' ? 'light' : 'dark';

/** The neutral greys of the light theme: flipped brightness, a touch warmer than pure grey. */
function flipNeutral(v: number) {
  // Dark greys (0x12..0x40) map to light greys (0xf4..0xd0), keeping their order.
  const out = 255 - v;
  return Math.round(Math.max(0, Math.min(255, out * 0.97 + 6)));
}

const hex2 = (n: number) => n.toString(16).padStart(2, '0');

/**
 * A colour for the theme in use. In light: neutral greys flip, white-with-alpha becomes
 * black-with-alpha, opaque pure white stays white (it sits on colours). Everything else stays.
 */
export function A(color: string): string {
  if (scheme === 'dark' || !color.startsWith('#')) return color;
  let h = color.slice(1);
  if (h.length === 3 || h.length === 4) h = h.split('').map((c) => c + c).join('');
  if (h.length !== 6 && h.length !== 8) return color;
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const a = h.length === 8 ? h.slice(6) : '';
  const neutral = Math.max(r, g, b) - Math.min(r, g, b) <= 14;
  if (!neutral) return color;
  // See-through white (a highlight or a hairline) -> see-through black.
  if (r > 0xf0 && a) return `#000000${a}`;
  // Opaque white is text or marks on colour: keep it.
  if (r > 0xf0) return color;
  // See-through black (scrims, shadows): keep.
  if (r < 0x10 && a) return color;
  const f = (v: number) => hex2(flipNeutral(v));
  return `#${f(r)}${f(g)}${f(b)}${a}`;
}

function palette(s: Scheme) {
  if (s === 'dark') return { ...DARK };
  return {
    ...DARK,
    bg: '#f2f2f5',
    panel: '#e8e8ec',
    raised: '#d9d9df',
    line: '#c9c9d1',
    text: '#141418',
    dim: '#6b6b74',
    accentDim: '#f6c9b9',
  };
}

/** The shared colours. The object stays the same; its values follow the theme. */
export const C = palette(scheme);

export const isDark = () => scheme === 'dark';
/** The playhead line and its handle: white on dark, black on light. */
export const playheadColor = () => (isDark() ? '#ffffff' : '#000000');
export const currentScheme = () => scheme;

const sheets: { fn: () => unknown; cache: Partial<Record<Scheme, unknown>> }[] = [];

/**
 * A style sheet per theme: `const styles = themed(() => StyleSheet.create({ ... }))`. Values read
 * from `C` (and `A()`) inside are those of the theme in use when a style is looked up.
 */
export function themed<T extends object>(fn: () => T): T {
  const entry = { fn: fn as () => unknown, cache: {} as Partial<Record<Scheme, unknown>> };
  entry.cache[scheme] = fn();
  sheets.push(entry);
  return new Proxy({} as T, {
    get(_t, key) {
      let sheet = entry.cache[scheme] as T | undefined;
      if (!sheet) {
        sheet = fn();
        entry.cache[scheme] = sheet;
      }
      return (sheet as Record<string | symbol, unknown>)[key];
    },
  });
}

const listeners = new Set<(s: Scheme) => void>();

function apply(next: Scheme) {
  if (next === scheme) return;
  scheme = next;
  Object.assign(C, palette(next));
  listeners.forEach((l) => l(next));
}

Appearance.addChangeListener(({ colorScheme }) => apply(colorScheme === 'light' ? 'light' : 'dark'));

/** The theme in use; a component using it redraws when the phone switches dark / light. */
export function useScheme(): Scheme {
  const [s, setS] = useState(scheme);
  useEffect(() => {
    const l = (n: Scheme) => setS(n);
    listeners.add(l);
    setS(scheme);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return s;
}
