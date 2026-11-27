import { A, isDark } from '../../src/theme';
// Pad light look shared by the web and Expo Go pad grids (the native PadGridView mirrors it).
// Modes: 0 normal, 1 off, 2 dim (pad color at low brightness), 3 bright, 4 next (outlined, "NEXT").
export const LIGHT_NORMAL = 0, LIGHT_OFF = 1, LIGHT_DIM = 2, LIGHT_BRIGHT = 3, LIGHT_NEXT = 4;

function dim(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (v: number, base: number) => Math.round(base + (v - base) * 0.35);
  // Dimmed toward the background: dark grey in the dark theme, light grey in the light one.
  const k = isDark() ? 0 : 1;
  const r = mix((n >> 16) & 255, k ? 228 : 32), g = mix((n >> 8) & 255, k ? 228 : 32), b = mix(n & 255, k ? 232 : 36);
  return `rgb(${r},${g},${b})`;
}

export function padFill(pressed: boolean, label: string, color: string | undefined, mode: number) {
  const c = color && /^#[0-9a-f]{6}$/i.test(color) ? color : '';
  if (pressed) return c || A('#ff5c33');
  if (mode === LIGHT_BRIGHT && c) return c;
  if (mode === LIGHT_DIM && c) return dim(c);
  if (mode === LIGHT_OFF) return A('#202024'); // empty pad: same dark grey as the drum view
  if (mode === LIGHT_NEXT) return A('#2b2b31');
  return label ? A('#3a3a40') : A('#202024');
}

/**
 * The native pad grid's colours for the current theme: empty pad, loaded pad, NEXT pad,
 * dim-light base, outline.
 */
export function padPalette(): string[] {
  return [padFill(false, '', undefined, LIGHT_NORMAL), padFill(false, 'x', undefined, LIGHT_NORMAL), padFill(false, '', undefined, LIGHT_NEXT), isDark() ? '#202024' : '#e4e4e8', isDark() ? '#ffffff' : '#141418'];
}

const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** The MIDI note a pad answers (pads are chromatic from note 36), named as in the piano roll (60 = C4). */
export const padNoteName = (pad: number) => {
  const n = 36 + pad;
  return `${NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
};

/** Text colour on a pad fill: white on colours and dark greys, near-black on light greys. */
export function padInk(fill: string, alpha = 0.86) {
  let r = 0, g = 0, b = 0;
  const m = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(fill);
  if (m) [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if (/^#[0-9a-f]{6}/i.test(fill)) {
    const n = parseInt(fill.slice(1, 7), 16);
    [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const light = (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.62;
  return light ? `rgba(20,20,24,${alpha})` : `rgba(255,255,255,${alpha})`;
}

/**
 * Pad status badge (top right): '' none, 'sample' a whole sample, 'kit' a built-in drum sound,
 * 'slice:N' slice N of a chopped sample.
 */
export function parseBadge(b: string | undefined): { icon: 'content-cut' | 'waveform' | 'drum'; num?: number } | null {
  if (!b) return null;
  if (b.startsWith('slice:')) return { icon: 'content-cut', num: Number(b.slice(6)) };
  if (b === 'kit') return { icon: 'drum' }; // FontAwesome5 drum
  if (b === 'sample') return { icon: 'waveform' };
  return null;
}
