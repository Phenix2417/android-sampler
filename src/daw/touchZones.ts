import type React from 'react';
import { useCallback, useEffect, useRef } from 'react';
import type { GestureResponderEvent, View } from 'react-native';

type Measurable = { measure(cb: (x: number, y: number, w: number, h: number, px: number, py: number) => void): void };

/**
 * Multi-touch across separate views. On Android, React Native sends every finger of a gesture to
 * the view the FIRST finger touched, so a progression pad pressed while a finger holds the
 * keyboard never sees its own touch. Touch events still bubble up to the app root, where
 * rootTouch looks each new finger up by screen position among the registered zones.
 */
type Zone = { rect: { x: number; y: number; w: number; h: number } | null; down: () => void; up: () => void };
const zones = new Set<Zone>();
const fingers = new Map<number, Zone>();

const changed = (e: GestureResponderEvent) => e.nativeEvent.changedTouches ?? [];

export const rootTouch = {
  onTouchStart(e: GestureResponderEvent) {
    for (const t of changed(e)) {
      if (fingers.has(t.identifier)) continue;
      for (const z of zones) {
        const r = z.rect;
        if (r && t.pageX >= r.x && t.pageX < r.x + r.w && t.pageY >= r.y && t.pageY < r.y + r.h) {
          fingers.set(t.identifier, z);
          z.down();
          break;
        }
      }
    }
  },
  onTouchEnd(e: GestureResponderEvent) {
    for (const t of changed(e)) {
      const z = fingers.get(t.identifier);
      if (!z) continue;
      fingers.delete(t.identifier);
      if (![...fingers.values()].includes(z)) z.up();
    }
  },
  onTouchCancel(e: GestureResponderEvent) {
    rootTouch.onTouchEnd(e);
  },
};

/** A touch zone: down when a finger lands on the view (wherever the gesture started), up when its last finger lifts. */
export function useTouchZone(down: () => void, up: () => void) {
  const ref = useRef<React.ComponentRef<typeof View> & Measurable>(null);
  const zone = useRef<Zone>({ rect: null, down, up });
  zone.current.down = down;
  zone.current.up = up;
  useEffect(() => {
    const z = zone.current;
    zones.add(z);
    return () => {
      zones.delete(z);
      for (const [id, f] of fingers) if (f === z) fingers.delete(id);
    };
  }, []);
  const onLayout = useCallback(() => {
    ref.current?.measure((_x, _y, w, h, px, py) => {
      zone.current.rect = { x: px, y: py, w, h };
    });
  }, []);
  return { ref, onLayout };
}
