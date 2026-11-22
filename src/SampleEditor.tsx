import { A, themed } from './theme';
import { useEffect, useMemo, useState } from 'react';
import { Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { Daw, useEngineCacheVersion } from '../modules/daw-engine';
import { detectTransients, equalMarkers, Slice, slicesFromMarkers } from './chop';
import { Button, Stepper, ui } from './ui';
import { Marker, Waveform } from './Waveform';

export type EditablePad = { label: string; start: number; end: number };

type Props = {
  visible: boolean;
  slot: number;
  pad: number;
  padState: EditablePad;
  /** Changes whenever the pad's audio changes. */
  version: number;
  chopMarkers: number[];
  /** Sampler tracks can chop; drum tracks only trim. */
  canChop?: boolean;
  onChopMarkersChange: (markers: number[]) => void;
  onTrim: (start: number, end: number) => void;
  onAssign: (slices: Slice[], firstPad: number) => void;
  onClose: () => void;
};

const MIN_SLICE = 64; // frames

export function SampleEditor(props: Props) {
  const { visible, slot, pad, padState, version, chopMarkers, onChopMarkersChange, onTrim, onAssign, onClose, canChop = true } = props;

  const cacheVersion = useEngineCacheVersion();
  const info = useMemo(() => (visible ? Daw.getSampleInfo(slot, pad) : { frames: 0, sampleRate: 0 }), [visible, slot, pad, version, cacheVersion]);
  const { frames, sampleRate } = info;

  const [mode0, setMode] = useState<'chop' | 'trim'>('chop');
  const mode = canChop ? mode0 : 'trim';
  const [view, setView] = useState<[number, number]>([0, 1]);
  const [cursor, setCursor] = useState<number | undefined>(undefined);
  const [selected, setSelected] = useState(0);
  const [sensitivity, setSensitivity] = useState(50);
  const [firstPad, setFirstPad] = useState(0);

  useEffect(() => {
    if (!visible) return;
    setView([0, Math.max(1, frames)]);
    setCursor(undefined);
    setSelected(0);
  }, [visible, pad, version, frames]);

  const slices = useMemo(() => slicesFromMarkers(chopMarkers, frames), [chopMarkers, frames]);
  const sel = Math.min(selected, Math.max(0, slices.length - 1));
  const trimStart = Math.max(0, Math.min(padState.start, frames));
  const trimEnd = padState.end < 0 || padState.end > frames ? frames : padState.end;

  const ms = (f: number) => (sampleRate > 0 ? (f / sampleRate) * 1000 : 0);
  const fmt = (f: number) => {
    const t = ms(f);
    return t >= 1000 ? `${(t / 1000).toFixed(2)} s` : `${Math.round(t)} ms`;
  };

  // ---- view (zoom / scroll) ----
  const span = view[1] - view[0];
  const minSpan = Math.max(64, Math.round(sampleRate * 0.01));
  const setViewClamped = (start: number, newSpan: number) => {
    const s = Math.max(minSpan, Math.min(frames, newSpan));
    const st = Math.max(0, Math.min(frames - s, start));
    setView([Math.round(st), Math.round(st + s)]);
  };
  const zoom = (factor: number) => {
    const center = cursor !== undefined && cursor >= view[0] && cursor <= view[1] ? cursor : view[0] + span / 2;
    const ratio = (center - view[0]) / span;
    const newSpan = span * factor;
    setViewClamped(center - ratio * newSpan, newSpan);
  };

  // ---- markers ----
  const markers: Marker[] =
    mode === 'trim'
      ? [
          { frame: trimStart, color: A('#4cd964'), draggable: true, label: 'Start' },
          { frame: trimEnd, color: A('#ff5c33'), draggable: true, label: 'End' },
        ]
      : slices.map((s, i) => ({
          frame: s.start,
          color: i === sel ? A('#ffb199') : A('#ff5c33'),
          draggable: i > 0,
          label: String(i + 1),
        }));

  const onMarkerMove = (index: number, frame: number) => {
    if (mode === 'trim') {
      if (index === 0) onTrim(Math.max(0, Math.min(frame, trimEnd - MIN_SLICE)), padState.end);
      else {
        const end = Math.max(trimStart + MIN_SLICE, Math.min(frame, frames));
        onTrim(trimStart, end >= frames ? -1 : end);
      }
      return;
    }
    if (index <= 0) return;
    const prev = slices[index - 1].start + MIN_SLICE;
    const next = (index + 1 < slices.length ? slices[index + 1].start : frames) - MIN_SLICE;
    const starts = slices.map((s) => s.start);
    starts[index] = Math.max(prev, Math.min(next, frame));
    onChopMarkersChange(starts);
  };

  const onTap = (frame: number) => {
    const f = Math.max(0, Math.min(frames - 1, frame));
    setCursor(f);
    if (mode === 'trim') {
      Daw.previewRegion(slot, pad, f, trimEnd);
      return;
    }
    const i = Math.max(0, slices.findIndex((s) => f >= s.start && f < s.end));
    setSelected(i);
    Daw.previewRegion(slot, pad, slices[i].start, slices[i].end);
  };

  // ---- chop actions ----
  const setMarkers = (m: number[]) => {
    onChopMarkersChange(m);
    setSelected(0);
  };
  // In Expo Go peaks arrive asynchronously: if they aren't cached yet, retry when they land.
  const [pendingDetect, setPendingDetect] = useState<number | null>(null);
  const detect = (sens = sensitivity) => {
    let empty = false;
    const markers = detectTransients(
      (a, b, n) => {
        const p = Daw.getPeaks(slot, pad, a, b, n);
        empty = p.length === 0;
        return p;
      },
      frames,
      sampleRate,
      sens,
    );
    if (empty) setPendingDetect(sens);
    else {
      setPendingDetect(null);
      setMarkers(markers);
    }
  };
  useEffect(() => {
    if (pendingDetect !== null) detect(pendingDetect);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheVersion]);
  const splitAtCursor = () => {
    if (cursor === undefined) return;
    if (slices.some((s) => Math.abs(s.start - cursor) < MIN_SLICE)) return;
    const next = [...slices.map((s) => s.start), cursor].sort((a, b) => a - b);
    onChopMarkersChange(next);
    setSelected(next.indexOf(cursor));
  };
  const deleteMarker = () => {
    if (sel <= 0) return;
    onChopMarkersChange(slices.filter((_, i) => i !== sel).map((s) => s.start));
    setSelected(sel - 1);
  };

  const assignCount = Math.min(slices.length, 16 - firstPad);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} presentationStyle="fullScreen">
      <SafeAreaProvider>
        <SafeAreaView style={styles.root}>
          <View style={styles.header}>
            <Text style={styles.title} numberOfLines={1}>
              Pad {pad + 1} <Text style={ui.dim}>{padState.label}</Text>
            </Text>
            <Button label="Done" onPress={onClose} />
          </View>

          {frames === 0 ? (
            <Text style={[ui.dim, styles.empty]}>This pad is empty. Load a sample first.</Text>
          ) : (
            <ScrollView contentContainerStyle={styles.body} scrollEnabled>
              <View style={[ui.row, !canChop && { display: 'none' }]}>
                <Button label="Chop" active={mode === 'chop'} onPress={() => setMode('chop')} grow />
                <Button label="Trim" active={mode === 'trim'} onPress={() => setMode('trim')} grow />
              </View>

              <Waveform
                slot={slot}
                pad={pad}
                version={version}
                frames={frames}
                viewStart={view[0]}
                viewEnd={view[1]}
                markers={markers}
                keep={mode === 'trim' ? [trimStart, trimEnd] : undefined}
                highlight={mode === 'chop' && slices[sel] ? [slices[sel].start, slices[sel].end] : undefined}
                cursor={cursor}
                onTap={onTap}
                onMarkerMove={onMarkerMove}
                onScroll={(start) => setViewClamped(start, span)}
              />

              <View style={ui.row}>
                <Button label="Zoom −" onPress={() => zoom(2)} />
                <Button label="Zoom +" onPress={() => zoom(0.5)} />
                <Button label="Fit" onPress={() => setView([0, frames])} />
                <Text style={[ui.dim, styles.small]}>
                  {fmt(view[0])} – {fmt(view[1])}
                </Text>
              </View>
              <Text style={[ui.dim, styles.small]}>
                Tap the waveform to play from there · drag a marker’s handle to move it · drag elsewhere to scroll when zoomed
              </Text>

              {mode === 'trim' ? (
                <>
                  <Text style={styles.info}>
                    Start {fmt(trimStart)} · End {fmt(trimEnd)} · Length {fmt(trimEnd - trimStart)}
                  </Text>
                  <View style={ui.row}>
                    <Button label="▶ Play" onPress={() => Daw.previewRegion(slot, pad, trimStart, trimEnd)} grow />
                    <Button label="Reset" onPress={() => onTrim(0, -1)} grow />
                  </View>
                </>
              ) : (
                <>
                  <Text style={styles.info}>
                    Slice {sel + 1} of {slices.length} · {fmt(slices[sel]?.end - slices[sel]?.start || 0)}
                  </Text>
                  <View style={ui.row}>
                    <Button label="▶ Slice" onPress={() => slices[sel] && Daw.previewRegion(slot, pad, slices[sel].start, slices[sel].end)} />
                    <Button label="Split at cursor" onPress={splitAtCursor} disabled={cursor === undefined} />
                    <Button label="Delete marker" onPress={deleteMarker} disabled={sel === 0} />
                  </View>

                  <Text style={styles.section}>Auto chop</Text>
                  <View style={ui.row}>
                    <Button label="Threshold" onPress={() => detect()} />
                    <Stepper
                      label="Sens."
                      value={`${sensitivity}`}
                      onMinus={() => {
                        const s = Math.max(0, sensitivity - 10);
                        setSensitivity(s);
                        detect(s);
                      }}
                      onPlus={() => {
                        const s = Math.min(100, sensitivity + 10);
                        setSensitivity(s);
                        detect(s);
                      }}
                    />
                  </View>
                  <View style={ui.row}>
                    <Text style={[ui.dim, styles.regionsLabel]}>Regions</Text>
                    {[2, 4, 8, 16].map((n) => (
                      <Button key={n} label={String(n)} onPress={() => setMarkers(equalMarkers(frames, n))} grow />
                    ))}
                    <Button label="Clear" onPress={() => setMarkers([0])} grow />
                  </View>

                  <Text style={styles.section}>Slices to pads</Text>
                  <Stepper
                    label="From pad"
                    value={`${firstPad + 1}`}
                    onMinus={() => setFirstPad(Math.max(0, firstPad - 1))}
                    onPlus={() => setFirstPad(Math.min(15, firstPad + 1))}
                  />
                  <Button
                    label={
                      assignCount > 1
                        ? `Assign ${assignCount} slices → pads ${firstPad + 1}–${firstPad + assignCount}`
                        : `Assign slice → pad ${firstPad + 1}`
                    }
                    onPress={() => onAssign(slices.slice(0, assignCount), firstPad)}
                    active
                  />
                  {slices.length > assignCount ? (
                    <Text style={[ui.dim, styles.small]}>
                      {slices.length - assignCount} slice(s) won’t fit and will be left out.
                    </Text>
                  ) : null}
                </>
              )}
            </ScrollView>
          )}
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = themed(() => StyleSheet.create({
  root: { flex: 1, backgroundColor: A('#121214'), paddingHorizontal: 12 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8, gap: 12 },
  title: { color: 'white', fontSize: 18, fontWeight: '700', flexShrink: 1 },
  body: { gap: 10, paddingBottom: 32 },
  empty: { marginTop: 40, textAlign: 'center' },
  info: { color: 'white', fontSize: 14, fontVariant: ['tabular-nums'] },
  small: { fontSize: 12 },
  section: { color: A('#8a8a93'), fontSize: 12, fontWeight: '700', marginTop: 8 },
  regionsLabel: { minWidth: 56 },
}));
