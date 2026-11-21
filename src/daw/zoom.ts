import { useEffect, useRef, useState } from 'react';

/**
 * The floating zoom buttons live in App; the page on screen registers what zooming means for it.
 */
type Handler = (factor: number) => void;
let current: Handler | null = null;
const subs = new Set<() => void>();

/** Pages with a zoomable view call this; the zoom buttons show while it is mounted. */
export function useZoomHandler(fn: Handler) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const h: Handler = (f) => ref.current(f);
    current = h;
    subs.forEach((s) => s());
    return () => {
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
