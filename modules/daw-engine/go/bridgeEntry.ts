// Runs inside the hidden WebView in Expo Go: the full Web Audio engine (web/WebDaw.ts) driven by
// messages from React Native. Bundled into engineHtml.ts by scripts/build_go_engine.mjs.
import { Daw } from '../web/WebDaw';

type Msg = { id: number; m: keyof typeof Daw; a: unknown[] };
type RNWindow = Window & { ReactNativeWebView?: { postMessage: (s: string) => void }; __daw?: (msg: Msg) => void };
const w = window as RNWindow;
const post = (o: unknown) => w.ReactNativeWebView?.postMessage(JSON.stringify(o));

// Large files arrive in base64 chunks (one big data URI would run React Native out of memory);
// they're joined here into a Blob URL that the engine can fetch.
const uploads = new Map<number, Uint8Array[]>();
const upload: Record<string, (...a: never[]) => unknown> = {
  __upChunk(id: number, b64: string) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parts = uploads.get(id) ?? [];
    parts.push(bytes);
    uploads.set(id, parts);
  },
  __upEnd(id: number, mime: string) {
    const parts = uploads.get(id) ?? [];
    uploads.delete(id);
    return URL.createObjectURL(new Blob(parts as BlobPart[], { type: mime })) + '#upload';
  },
};

w.__daw = async (msg: Msg) => {
  try {
    const fn = (upload[msg.m as string] ?? Daw[msg.m]) as unknown as (...a: unknown[]) => unknown;
    const r = await fn.apply(Daw, msg.a);
    post({ id: msg.id, r: r === undefined ? null : r });
  } catch (e) {
    post({ id: msg.id, e: String(e) });
  }
};

// Push transport state (~30 fps while playing) and engine info (1 s) so the RN side can answer
// its synchronous getters from a cache.
let last = '';
setInterval(() => {
  const t = Daw.getTransport();
  const s = `${t.playing}|${t.recording}|${Math.round(t.tick)}`;
  if (s !== last) {
    last = s;
    post({ ev: 'transport', d: t });
  }
}, 33);
setInterval(() => post({ ev: 'info', d: Daw.getInfo() }), 1000);
// Sequenced notes sounding now, per slot (pad and key lights), when they change.
let lastSounding = '';
setInterval(() => {
  const all: Record<number, number[]> = {};
  for (let s = 0; s < 16; s++) {
    const n = Daw.soundingNotes?.(s) ?? [];
    if (n.length) all[s] = n;
  }
  const k = JSON.stringify(all);
  if (k !== lastSounding) {
    lastSounding = k;
    post({ ev: 'sounding', d: all });
  }
}, 33);
post({ ev: 'ready' });
