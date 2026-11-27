import { A, themed } from '../theme';
// Help mode: the ? button on the floating bar turns it on; then a tap on anything shows what it
// does (instead of using it). Elements register a ref under a help key; the overlay measures
// them on tap and explains the smallest one under the finger.
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, PressableProps, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { HELP } from './helpText';

type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };
type Rect = { x: number; y: number; w: number; h: number };

const targets = new Map<number, { key: string; node: Measurable }>();
let nextId = 1;

// ---- help mode on/off ----
let on = false;
const listeners = new Set<() => void>();
export function setHelpMode(v: boolean) {
  on = v;
  listeners.forEach((l) => l());
}
export function useHelpMode() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => on,
  );
}

/** Attach to an element's outer view: `ref={useHelp('Split')}`. Keys are listed in helpText.ts. */
export function useHelp(key: string) {
  const id = useRef(0);
  if (!id.current) id.current = nextId++;
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => () => void targets.delete(id.current), []);
  return useCallback((node: unknown) => {
    if (node && typeof (node as Measurable).measureInWindow === 'function') targets.set(id.current, { key: keyRef.current, node: node as Measurable });
    else targets.delete(id.current);
  }, []);
}

/** Wraps children in a measurable view (when the child has no ref of its own to give). */
export function HelpArea({ k, style, children }: { k: string; style?: object; children: React.ReactNode }) {
  const ref = useHelp(k);
  return (
    <View ref={ref as never} collapsable={false} style={style}>
      {children}
    </View>
  );
}

/** A Pressable with a help key. */
export function HelpPressable({ help, ...props }: PressableProps & { help: string }) {
  const ref = useHelp(help);
  return <Pressable ref={ref as never} {...props} />;
}

const measure = (n: Measurable) => new Promise<Rect | null>((res) => n.measureInWindow((x, y, w, h) => res(w > 0 && h > 0 ? { x, y, w, h } : null)));

/** Full-screen catcher shown in help mode (mount once, above everything). */
export function HelpOverlay() {
  const active = useHelpMode();
  const [shown, setShown] = useState<{ key: string; r: Rect } | null>(null);
  const { width: W0, height: H0 } = useWindowDimensions();
  // Everything is worked out in the overlay's own coordinates (the overlay sits below the status
  // bar, while measureInWindow counts from the top of the window).
  const self = useRef<Measurable | null>(null);
  const [box, setBox] = useState({ x: 0, y: 0, w: W0, h: H0 });
  const [helpBtn, setHelpBtn] = useState<Rect | null>(null);
  const W = box.w;
  const H = box.h;
  const locate = async () => {
    const me = self.current ? await measure(self.current) : null;
    const origin = me ?? { x: 0, y: 0, w: W0, h: H0 };
    setBox(origin);
    const btn = [...targets.values()].find((t) => t.key === 'Help');
    const r = btn ? await measure(btn.node) : null;
    setHelpBtn(r ? { x: r.x - origin.x, y: r.y - origin.y, w: r.w, h: r.h } : null);
    return origin;
  };
  useEffect(() => {
    if (active) void locate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, W0, H0]);
  useEffect(() => {
    if (!active) setShown(null);
  }, [active]);
  if (!active) return null;

  const tap = async (px: number, py: number) => {
    const o = await locate();
    const all = await Promise.all(
      [...targets.values()].map(async (t) => {
        const r = await measure(t.node);
        return { key: t.key, r: r ? { x: r.x - o.x, y: r.y - o.y, w: r.w, h: r.h } : null };
      }),
    );
    const hits = all.filter((t) => t.r && px >= t.r.x && px <= t.r.x + t.r.w && py >= t.r.y && py <= t.r.y + t.r.h) as { key: string; r: Rect }[];
    hits.sort((a, b) => a.r.w * a.r.h - b.r.w * b.r.h);
    const hit = hits[0];
    if (hit?.key === 'Help') return setHelpMode(false); // the settings button: leave help mode
    setShown(hit ?? null);
  };

  const info = shown ? HELP[shown.key] : null;
  // Bubble under the element, or above it when it's in the lower half.
  const below = shown ? shown.r.y + shown.r.h / 2 < H / 2 : true;
  return (
    <View
      ref={self as never}
      collapsable={false}
      style={[StyleSheet.absoluteFill, styles.catcher]}
      onStartShouldSetResponder={() => true}
      onResponderTerminationRequest={() => false}
      onResponderRelease={(e) => {
        // The tap in the overlay's own coordinates (it's the view being touched).
        const { locationX, locationY } = e.nativeEvent;
        void tap(locationX, locationY);
      }}
    >
      {/* The banner sits just left of the ? button. */}
      <View
        pointerEvents="none"
        style={[styles.banner, helpBtn ? { right: W - helpBtn.x + 8, top: helpBtn.y + helpBtn.h / 2 - 15 } : { right: 60, bottom: 80 }]}
      >
        <Text style={styles.bannerText}>HELP · tap anything · ⚙ to finish</Text>
      </View>
      {shown ? (
        <>
          <View pointerEvents="none" style={[styles.outline, { left: shown.r.x - 3, top: shown.r.y - 3, width: shown.r.w + 6, height: shown.r.h + 6 }]} />
          <View
            pointerEvents="none"
            style={[
              styles.bubble,
              below ? { top: Math.min(H - 160, shown.r.y + shown.r.h + 10) } : { bottom: Math.max(8, H - shown.r.y + 10) },
            ]}
          >
            <Text style={styles.title}>{info?.title ?? shown.key}</Text>
            <Text style={styles.text}>{info?.text ?? 'No help written for this yet.'}</Text>
          </View>
        </>
      ) : null}
    </View>
  );
}

const styles = themed(() => StyleSheet.create({
  catcher: { zIndex: 1000, elevation: 1000, backgroundColor: A('#00000040') },
  banner: { position: 'absolute', height: 30, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 15, backgroundColor: A('#ff5c33'), alignItems: 'center' },
  bannerText: { color: A('#fff'), fontSize: 12, fontWeight: '800', letterSpacing: 0.5 },
  outline: { position: 'absolute', borderWidth: 2, borderColor: A('#fff'), borderRadius: 8 },
  bubble: { position: 'absolute', left: 14, right: 14, backgroundColor: A('#28292f'), borderRadius: 10, borderWidth: 1, borderColor: A('#ffffff30'), padding: 14, gap: 6 },
  title: { color: A('#fff'), fontSize: 15, fontWeight: '800' },
  text: { color: A('#dcdce4'), fontSize: 13, lineHeight: 19 },
}));
