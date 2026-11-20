// Metro prefers index.web.ts over index.ts for web builds (same extension), so this file swaps in
// the Web Audio engine directly. Implementation: web/WebDaw.ts (engine) and web/views.tsx (pads, keys).
export * from './types';
export { Daw } from './web/WebDaw';
export { Keyboard, PadGrid } from './web/views';

export const IS_EXPO_GO = false;
export const EngineHost = () => null;
export const useEngineCacheVersion = () => 0;
