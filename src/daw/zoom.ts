import { useEffect, useRef, useState } from 'react';

/**
 * The floating zoom buttons live in App; the page on screen registers what zooming means for it.
 */
type Handler = (factor: number) => void;
/** The page's zoom range: 1x = fully zoomed out (min), up to max. */
export type ZoomRange = { min: number; max: number; value: number; set: (v: number) => void };
let current: Handler | null = null;
let currentRange: (() => ZoomRange) | null = null;
/** The zoom range of the page on screen (for the zoom levels bubble). */
export const zoomRange = () => currentRange?.() ?? null;
const subs = new Set<() => void>();

/** Pages with a zoomable view call this; the zoom buttons show while it is mounted. */
export function useZoomHandler(fn: Handler, range?: () => ZoomRange) {
  const ref = useRef(fn);
  ref.current = fn;
  const rref = useRef(range);
  rref.current = range;
  useEffect(() => {
    const h: Handler = (f) => ref.current(f);
    const r = () => rref.current!();
    current = h;
    currentRange = rref.current ? r : null;
    subs.forEach((s) => s());
    return () => {
      if (currentRange === r) currentRange = null;
      if (current === h) current = null;
      subs.forEach((s) => s());
    };
  }, []);
}

export const zoomBy = (f: number) => current?.(f);

export function useHasZoom() {
  const [has, setHas] = useState(current !== null);
  useEffect(() => {
    const s = () => setHas(current !== null);
    subs.add(s);
    s();
    return () => {
      subs.delete(s);
    };
  }, []);
  return has;
}

/**
 * Bottom bars and panels report their height so the floating bar sits above them instead of
 * covering them.
 */
const insets = new Map<object, number>();
const insetSubs = new Set<() => void>();
const notifyInsets = () => insetSubs.forEach((s) => s());

/** Spread the returned onLayout on a bottom bar or panel while it is on screen. */
export function useBottomInset() {
  const key = useRef({}).current;
  useEffect(
    () => () => {
      insets.delete(key);
      notifyInsets();
    },
    [key],
  );
  return (e: { nativeEvent: { layout: { height: number } } }) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (insets.get(key) === h) return;
    insets.set(key, h);
    notifyInsets();
  };
}

export function useFloatingBottom() {
  const get = () => [...insets.values()].reduce((a, b) => Math.max(a, b), 0);
  const [v, setV] = useState(get);
  useEffect(() => {
    const s = () => setV(get());
    insetSubs.add(s);
    s();
    return () => {
      insetSubs.delete(s);
    };
  }, []);
  return v;
}

/**
 * A pop-up panel that covers the floating bar (the bar hides while the panel is open, as if
 * under it). Call in the panel's component.
 */
let covers = 0;
const coverSubs = new Set<() => void>();
export function useCoverFloating() {
  useEffect(() => {
    covers++;
    coverSubs.forEach((s) => s());
    return () => {
      covers--;
      coverSubs.forEach((s) => s());
    };
  }, []);
}
export function useFloatingCovered() {
  const [v, setV] = useState(covers > 0);
  useEffect(() => {
    const s = () => setV(covers > 0);
    coverSubs.add(s);
    s();
    return () => {
      coverSubs.delete(s);
    };
  }, []);
  return v;
}

/** Full screen (Enlarge): App owns it; the zoom panel's button toggles it. */
let focusCtl: { on: boolean; toggle: () => void } = { on: false, toggle: () => {} };
const focusSubs = new Set<() => void>();
export function setFocusControl(c: { on: boolean; toggle: () => void }) {
  focusCtl = c;
  focusSubs.forEach((s) => s());
}
export function useFocusControl() {
  const [v, setV] = useState(focusCtl);
  useEffect(() => {
    const s = () => setV(focusCtl);
    focusSubs.add(s);
    s();
    return () => {
      focusSubs.delete(s);
    };
  }, []);
  return v;
}
