// Game controllers in the browser (Gamepad API, "standard" layout): polled each frame, button
// changes reported as names (A, B, X, Y, L1 ... Up, Down).
const NAMES = ['A', 'B', 'X', 'Y', 'L1', 'R1', 'L2', 'R2', 'Select', 'Start', 'L3', 'R3', 'Up', 'Down', 'Left', 'Right', 'Home'];
type Fn = (button: string, down: boolean) => void;
const subs = new Set<Fn>();
const held = new Set<string>();
let raf = 0;

function pads(): Gamepad[] {
  const nav = globalThis.navigator as Navigator | undefined;
  return nav?.getGamepads ? (Array.from(nav.getGamepads()).filter(Boolean) as Gamepad[]) : [];
}
function poll() {
  const now = new Set<string>();
  for (const g of pads()) {
    g.buttons.forEach((b, i) => { if (b.pressed || b.value > 0.5) now.add(NAMES[i] ?? `Btn ${i}`); });
    const [x = 0, y = 0] = g.axes ?? [];
    if (x < -0.7) now.add('LS Left'); if (x > 0.7) now.add('LS Right');
    if (y < -0.7) now.add('LS Up'); if (y > 0.7) now.add('LS Down');
    const rx = g.axes?.[2] ?? 0, ry = g.axes?.[3] ?? 0;
    if (rx < -0.7) now.add('RS Left'); if (rx > 0.7) now.add('RS Right');
    if (ry < -0.7) now.add('RS Up'); if (ry > 0.7) now.add('RS Down');
  }
  for (const n of now) if (!held.has(n)) { held.add(n); subs.forEach((f) => f(n, true)); }
  for (const n of [...held]) if (!now.has(n)) { held.delete(n); subs.forEach((f) => f(n, false)); }
  raf = requestAnimationFrame(poll);
}
export function onGamepad(fn: Fn): () => void {
  subs.add(fn);
  if (!raf && typeof requestAnimationFrame === 'function') raf = requestAnimationFrame(poll);
  return () => {
    subs.delete(fn);
    if (!subs.size && raf) { cancelAnimationFrame(raf); raf = 0; }
  };
}
export const gamepads = (): string[] => pads().map((g) => g.id.replace(/\s*\(.*$/, '') || 'Controller');
