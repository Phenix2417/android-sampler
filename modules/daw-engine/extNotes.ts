// Notes held from outside the screen (MIDI controllers in the web preview), per slot, so pads and
// keys light up for them (the APK does the same natively: ExtNotes.kt).
const held = new Map<number, Map<number, number>>();
const subs = new Set<() => void>();
let version = 0;
const changed = () => {
  version++;
  subs.forEach((f) => f());
};
export const extNoteOn = (slot: number, note: number) => {
  const m = held.get(slot) ?? new Map<number, number>();
  m.set(note, (m.get(note) ?? 0) + 1);
  held.set(slot, m);
  changed();
};
export const extNoteOff = (slot: number, note: number) => {
  const m = held.get(slot);
  const c = m?.get(note) ?? 0;
  if (!m || c === 0) return;
  if (c === 1) m.delete(note);
  else m.set(note, c - 1);
  changed();
};
export const subscribeExtNotes = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};
export const extNotesVersion = () => version;
export const extNotesOf = (slot: number) => [...(held.get(slot)?.keys() ?? [])];

/** The keyboard on screen for each slot: controllers play through it (Scale, Chord, Arp). */
export type KeyTarget = { down: (note: number, vel: number) => void; up: (note: number) => void };
export const keyboards = new Map<number, KeyTarget>();
