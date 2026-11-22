// Pad light look shared by the web and Expo Go pad grids (the native PadGridView mirrors it).
// Modes: 0 normal, 1 off, 2 dim (pad color at low brightness), 3 bright, 4 next (outlined, "NEXT").
export const LIGHT_NORMAL = 0, LIGHT_OFF = 1, LIGHT_DIM = 2, LIGHT_BRIGHT = 3, LIGHT_NEXT = 4;

function dim(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (v: number, base: number) => Math.round(base + (v - base) * 0.35);
  const r = mix((n >> 16) & 255, 32), g = mix((n >> 8) & 255, 32), b = mix(n & 255, 36);
  return `rgb(${r},${g},${b})`;
}

export function padFill(pressed: boolean, label: string, color: string | undefined, mode: number) {
  const c = color && /^#[0-9a-f]{6}$/i.test(color) ? color : '';
  if (pressed) return c || '#ff5c33';
  if (mode === LIGHT_BRIGHT && c) return c;
  if (mode === LIGHT_DIM && c) return dim(c);
  if (mode === LIGHT_OFF) return '#202024'; // empty pad: same dark grey as the drum view
  if (mode === LIGHT_NEXT) return '#2b2b31';
  return label ? '#3a3a40' : '#202024';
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
