import { useSyncExternalStore } from 'react';

import { extNotesOf, extNotesVersion, subscribeExtNotes } from './extNotes';

/** The notes a MIDI controller holds on a slot now (re-renders when they change). */
export function useExtNotes(slot: number): number[] {
  useSyncExternalStore(subscribeExtNotes, extNotesVersion);
  return extNotesOf(slot);
}
