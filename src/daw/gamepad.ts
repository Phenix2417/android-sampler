// Game controller mapping: which button does what. Kept on the phone (a small JSON file) / in the
// browser's storage. Presses are turned into actions here; the screens that own an action
// (transport, keyboard) subscribe with onGamepadAction.
import { documentDirectory, readAsStringAsync, writeAsStringAsync } from 'expo-file-system/legacy';
import { useEffect, useReducer } from 'react';
import { Platform } from 'react-native';
import type { MaterialCommunityIcons } from '@expo/vector-icons';

import { onGamepad } from '../../modules/daw-engine';

type Icon = React.ComponentProps<typeof MaterialCommunityIcons>['name'];
export const GAMEPAD_ACTIONS: { id: string; label: string; icon: Icon }[] = [
  { id: 'playStop', label: 'Play / Stop', icon: 'play-pause' },
  { id: 'stop', label: 'Stop (back to start)', icon: 'stop' },
  { id: 'record', label: 'Record', icon: 'record' },
  { id: 'loop', label: 'Loop', icon: 'repeat' },
  { id: 'undo', label: 'Undo', icon: 'undo' },
  { id: 'redo', label: 'Redo', icon: 'redo' },
  { id: 'mode', label: 'Pattern / Song', icon: 'swap-horizontal' },
  { id: 'prevTrack', label: 'Previous track', icon: 'arrow-up-bold-box-outline' },
  { id: 'nextTrack', label: 'Next track', icon: 'arrow-down-bold-box-outline' },
  { id: 'octDown', label: 'Keyboard octave down', icon: 'chevron-double-left' },
  { id: 'octUp', label: 'Keyboard octave up', icon: 'chevron-double-right' },
  { id: 'focus', label: 'Switch panel (view / pads)', icon: 'select-compare' },
  { id: 'playPad', label: 'Play selected pad', icon: 'gesture-tap' },
  // Held: the right stick switches tabs (left / right: top views, up / down: pads / mixer).
  { id: 'tabs', label: 'Switch tabs (hold)', icon: 'tab' },
];
export const DEFAULT_MAP: Record<string, string> = {
  playStop: 'A', stop: 'B', record: 'X', loop: 'Y', undo: 'L1', redo: 'R1', mode: 'Select', tabs: 'L2', focus: 'R2', playPad: 'R3',
  prevTrack: 'Up', nextTrack: 'Down', octDown: 'Left', octUp: 'Right',
};

let map: Record<string, string> = { ...DEFAULT_MAP };
let learning: string | null = null; // action waiting for a press
let lastPress: string | null = null; // shown briefly in the sheet
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());

const FILE = documentDirectory ? `${documentDirectory}gamepad.json` : null;
const save = () => {
  const s = JSON.stringify(map);
  if (Platform.OS === 'web') { try { localStorage.setItem('gamepad', s); } catch {} }
  else if (FILE) writeAsStringAsync(FILE, s).catch(() => {});
};
(async () => {
  try {
    const s = Platform.OS === 'web' ? localStorage.getItem('gamepad') : FILE ? await readAsStringAsync(FILE) : null;
    if (s) { map = JSON.parse(s); changed(); }
  } catch {}
})();

export const gamepadMap = () => map;
export const gamepadLearning = () => learning;
export const gamepadLastPress = () => lastPress;
export function learnGamepad(action: string | null) { learning = action; changed(); }
export function clearGamepad(action: string) { const m = { ...map }; delete m[action]; map = m; save(); changed(); }
export function resetGamepad() { map = { ...DEFAULT_MAP }; learning = null; save(); changed(); }

// The sheet (shown at the app root, not in a Modal: a Modal's window wouldn't get the buttons).
let open = false;
export const gamepadSheetOpen = () => open;
export function setGamepadSheet(v: boolean) { open = v; if (!v) learning = null; changed(); }

export function useGamepadState() {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => { subs.add(force); return () => void subs.delete(force); }, []);
}

const actionSubs = new Set<(action: string) => void>();
/** Called with the action id for every mapped press. */
export function onGamepadAction(fn: (action: string) => void): () => void {
  actionSubs.add(fn);
  return () => void actionSubs.delete(fn);
}

const RS: Record<string, string> = { 'RS Left': 'tabLeft', 'RS Right': 'tabRight', 'RS Up': 'tabUp', 'RS Down': 'tabDown' };
const held = new Set<string>();
// Left stick: fixed per page (Tracks: up / down picks the track, left / right moves the playhead),
// repeating while held. Sent as 'ls:Up' ... actions.
const repeat = new Map<string, ReturnType<typeof setTimeout>>();
function stickRepeat(button: string, down: boolean) {
  clearTimeout(repeat.get(button));
  repeat.delete(button);
  if (!down) return;
  const a = `ls:${button.slice(3)}`;
  const fire = (wait: number) => {
    actionSubs.forEach((f) => f(a));
    repeat.set(button, setTimeout(() => fire(button.endsWith('Up') || button.endsWith('Down') ? 220 : 110), wait));
  };
  fire(380);
}
let flash: ReturnType<typeof setTimeout> | undefined;
// A controller has been used: show which panel it acts on.
let used = false;
export const gamepadUsed = () => used;
onGamepad((button, down) => {
  if (down) held.add(button);
  else held.delete(button);
  if (button.startsWith('LS ') && !open) {
    if (down && !used) { used = true; changed(); }
    return stickRepeat(button, down);
  }
  if (!down) {
    if (!open && !learning && map.playPad === button) actionSubs.forEach((f) => f('playPad:up'));
    return;
  }
  if (!used) { used = true; changed(); }
  lastPress = button;
  clearTimeout(flash);
  flash = setTimeout(() => { lastPress = null; changed(); }, 700);
  if (learning && !button.startsWith('LS ')) {
    // One button, one action: a button taken by another action moves here.
    const m: Record<string, string> = {};
    for (const [a, b] of Object.entries(map)) if (b !== button) m[a] = b;
    m[learning] = button;
    map = m;
    learning = null;
    save();
    changed();
    return;
  }
  changed();
  if (open) return; // the sheet is open: just show which button
  // Tabs button held + right stick: switch tabs.
  if (RS[button] && map.tabs && held.has(map.tabs)) {
    actionSubs.forEach((f) => f(RS[button]));
    return;
  }
  if (button === map.tabs) return; // only a modifier
  for (const [a, b] of Object.entries(map)) if (b === button) actionSubs.forEach((f) => f(a));
});
