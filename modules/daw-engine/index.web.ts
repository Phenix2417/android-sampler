// Metro prefers index.web.ts over index.ts for web builds (same extension), so this file
// swaps in the Web Audio stand-in engine. The implementation lives in web/WebEngine.tsx.
export * from './web/WebEngine';
