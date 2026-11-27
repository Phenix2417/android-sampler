import { useEffect, useState, useSyncExternalStore } from 'react';

import { extNotesOf, extNotesVersion, subscribeExtNotes } from './extNotes';

/** The notes a MIDI controller holds on a slot now (re-renders when they change). */
export function useExtNotes(slot: number): number[] {
  useSyncExternalStore(subscribeExtNotes, extNotesVersion);
  return extNotesOf(slot);
}

/** Notes the sequencer is playing on a slot now (polled ~30 fps while it plays). */
export function useSoundingNotes(slot: number, get: ((slot: number) => number[]) | undefined, playing: () => boolean): number[] {
  const [notes, setNotes] = useState<number[]>([]);
  useEffect(() => {
    if (!get) return;
    let last = '';
    const t = setInterval(() => {
      const n = playing() ? get(slot) : [];
      const k = n.join();
      if (k !== last) {
        last = k;
        setNotes(n);
      }
    }, 33);
    return () => clearInterval(t);
  }, [slot, get, playing]);
  return notes;
}
