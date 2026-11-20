// Runs inside the hidden WebView in Expo Go: the full Web Audio engine (web/WebDaw.ts) driven by
// messages from React Native. Bundled into engineHtml.ts by scripts/build_go_engine.mjs.
import { Daw } from '../web/WebDaw';

type Msg = { id: number; m: keyof typeof Daw; a: unknown[] };
type RNWindow = Window & { ReactNativeWebView?: { postMessage: (s: string) => void }; __daw?: (msg: Msg) => void };
const w = window as RNWindow;
const post = (o: unknown) => w.ReactNativeWebView?.postMessage(JSON.stringify(o));

w.__daw = async (msg: Msg) => {
  try {
    const fn = Daw[msg.m] as unknown as (...a: unknown[]) => unknown;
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
post({ ev: 'ready' });
