// Metro prefers index.web.ts over index.ts for web builds (same extension), so this file swaps in
// the Web Audio engine directly. Implementation: web/WebDaw.ts (engine) and web/views.tsx (pads, keys).
export * from './types';
export { Daw } from './web/WebDaw';
export { Keyboard, PadGrid } from './web/views';

export const IS_EXPO_GO = false;
export const EngineHost = () => null;
import { useEffect, useState } from 'react';

// Samples load asynchronously (the starter kit, a picked file): screens that show sample data
// redraw when one arrives. WebDaw calls globalThis.__dawBump.
let version = 0;
const listeners = new Set<() => void>();
(globalThis as { __dawBump?: () => void }).__dawBump = () => {
  version++;
  listeners.forEach((l) => l());
};
export function useEngineCacheVersion(): number {
  const [v, setV] = useState(version);
  useEffect(() => {
    const l = () => setV(version);
    listeners.add(l);
    l();
    return () => {
      listeners.delete(l);
    };
  }, []);
  return v;
}
export { onGamepad, gamepads } from './web/gamepad';
