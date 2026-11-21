import React, { useMemo, useRef, useState } from 'react';
import { LayoutChangeEvent, PanResponder, StyleSheet, View } from 'react-native';
import Svg, { Line, Path, Rect, Text as SvgText } from 'react-native-svg';

import { Daw, useEngineCacheVersion } from '../modules/daw-engine';

export type Marker = { frame: number; color: string; draggable: boolean; label?: string };

type Props = {
  slot: number;
  pad: number;
  /** Bump to refetch peaks after the pad's audio changes. */
  version: number;
  frames: number;
  viewStart: number;
  viewEnd: number;
  height?: number;
  markers: Marker[];
  /** Dim everything outside [start, end) (trim mode). */
  keep?: [number, number];
  /** Highlight [start, end) (selected slice). */
  highlight?: [number, number];
  cursor?: number;
  /**
   * Slide anywhere: the nearest draggable marker moves by how far the finger slides (relative,
   * like a trackpad), instead of only grabbing a marker under the finger.
   */
  grabNearest?: boolean;
  /** Sliding on the waveform does nothing (taps still work). */
  noDrag?: boolean;
  /** Sliding anywhere scrolls the view (markers are never grabbed); taps still work. */
  panOnly?: boolean;
  onTap?: (frame: number) => void;
  onMarkerMove?: (index: number, frame: number) => void;
  onScroll?: (newViewStart: number) => void;
};

const HANDLE_SLOP = 22; // px either side of a marker that grabs it

export function Waveform(props: Props) {
  const { slot, pad, version, frames, viewStart, viewEnd, height = 200, markers, keep, highlight, cursor } = props;
  const [width, setWidth] = useState(0);
  const cacheVersion = useEngineCacheVersion();

  const span = Math.max(1, viewEnd - viewStart);
  const toX = (f: number) => ((f - viewStart) / span) * width;

  const path = useMemo(() => {
    if (width <= 0 || frames <= 0) return '';
    const cols = Math.round(width);
    const p = Daw.getPeaks(slot, pad, viewStart, viewEnd, cols);
    const mid = height / 2;
    const amp = height / 2 - 6;
    let d = '';
    for (let x = 0; x < cols && x * 2 + 1 < p.length; x++) {
      const top = mid - p[x * 2 + 1] * amp;
      const bottom = Math.max(top + 1, mid - p[x * 2] * amp);
      d += `M${x + 0.5} ${top.toFixed(1)}V${bottom.toFixed(1)}`;
    }
    return d;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slot, pad, version, frames, viewStart, viewEnd, width, height, cacheVersion]);

  // PanResponder is created once; read the latest props through a ref.
  const live = useRef({ props, width, span });
  live.current = { props, width, span };

  const gesture = useRef<{ marker: number; markerFrame: number; startX: number; startView: number; moved: boolean }>({
    marker: -1,
    markerFrame: 0,
    startX: 0,
    startView: 0,
    moved: false,
  });

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (e) => {
          const { props: p, width: w, span: s } = live.current;
          const x = e.nativeEvent.locationX;
          let best = -1;
          let bestDist = p.grabNearest ? Infinity : HANDLE_SLOP;
          p.markers.forEach((m, i) => {
            if (!m.draggable || p.panOnly) return;
            const d = Math.abs(((m.frame - p.viewStart) / s) * w - x);
            if (d <= bestDist) {
              best = i;
              bestDist = d;
            }
          });
          gesture.current = { marker: best, markerFrame: best >= 0 ? p.markers[best].frame : 0, startX: x, startView: p.viewStart, moved: false };
        },
        onPanResponderMove: (_e, g) => {
          const { props: p, width: w, span: s } = live.current;
          if (Math.abs(g.dx) > 4) gesture.current.moved = true;
          if (w <= 0 || p.noDrag) return;
          const framesPerPx = s / w;
          if (gesture.current.marker >= 0) {
            if (p.grabNearest && !gesture.current.moved) return; // a tap must not nudge it
            const frame = p.grabNearest
              ? gesture.current.markerFrame + g.dx * framesPerPx
              : p.viewStart + (gesture.current.startX + g.dx) * framesPerPx;
            p.onMarkerMove?.(gesture.current.marker, Math.round(frame));
          } else if (gesture.current.moved) {
            p.onScroll?.(gesture.current.startView - g.dx * framesPerPx);
          }
        },
        onPanResponderRelease: () => {
          const { props: p, width: w, span: s } = live.current;
          // A touch that didn't move is a tap, even if it landed on a marker.
          if (!gesture.current.moved && w > 0) {
            p.onTap?.(Math.round(p.viewStart + (gesture.current.startX / w) * s));
          }
        },
      }),
    [],
  );

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);

  return (
    <View style={[styles.box, { height }]} onLayout={onLayout} {...responder.panHandlers}>
      {width > 0 ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width={width} height={height}>
            <Rect x={0} y={0} width={width} height={height} fill="#17171b" />
            {highlight ? (
              <Rect
                x={Math.max(0, toX(highlight[0]))}
                y={0}
                width={Math.max(1, Math.min(width, toX(highlight[1])) - Math.max(0, toX(highlight[0])))}
                height={height}
                fill="#ff5c33"
                opacity={0.16}
              />
            ) : null}
            <Line x1={0} x2={width} y1={height / 2} y2={height / 2} stroke="#2c2c33" strokeWidth={1} />
            <Path d={path} stroke="#c9c9d1" strokeWidth={1} />
            {keep ? (
              <>
                <Rect x={0} y={0} width={Math.max(0, toX(keep[0]))} height={height} fill="#000" opacity={0.6} />
                <Rect x={Math.min(width, toX(keep[1]))} y={0} width={Math.max(0, width - toX(keep[1]))} height={height} fill="#000" opacity={0.6} />
              </>
            ) : null}
            {markers.map((m, i) => {
              if (m.frame < viewStart - span * 0.05 || m.frame > viewEnd + span * 0.05) return null;
              const x = toX(m.frame);
              return (
                <React.Fragment key={i}>
                  <Line x1={x} x2={x} y1={0} y2={height} stroke={m.color} strokeWidth={2} />
                  {/* Head with the marker's letter inside; kept inside the view at the edges. */}
                  {m.draggable ? <Rect x={Math.max(0, Math.min(width - 16, x - 8))} y={0} width={16} height={16} rx={3} fill={m.color} /> : null}
                  {m.label ? (
                    <SvgText
                      x={m.draggable ? Math.max(0, Math.min(width - 16, x - 8)) + 8 : x + 4}
                      y={12}
                      textAnchor={m.draggable ? 'middle' : 'start'}
                      fill={m.draggable ? '#000' : m.color}
                      fontSize={11}
                      fontWeight="bold"
                    >
                      {m.label}
                    </SvgText>
                  ) : null}
                </React.Fragment>
              );
            })}
            {cursor !== undefined && cursor >= viewStart && cursor <= viewEnd
              ? (() => {
                  // Playhead: solid white line with a small head, drawn over the markers so it
                  // still shows when it rests on S or E; the head drops below a marker head there.
                  const x = toX(cursor);
                  const under = markers.some((m) => m.draggable && Math.abs(toX(m.frame) - x) < 14);
                  const hx = Math.max(6, Math.min(width - 6, x));
                  const hy = under ? 17 : 0;
                  return (
                    <>
                      <Line x1={x} x2={x} y1={under ? 16 : 0} y2={height} stroke="#ffffff" strokeWidth={2} />
                      <Path d={`M${hx - 6} ${hy}H${hx + 6}L${hx} ${hy + 7}Z`} fill="#ffffff" />
                    </>
                  );
                })()
              : null}
          </Svg>
        </View>
      ) : null}
    </View>
  );
}


const styles = StyleSheet.create({
  box: { width: '100%', borderRadius: 8, overflow: 'hidden', backgroundColor: '#17171b' },
});
