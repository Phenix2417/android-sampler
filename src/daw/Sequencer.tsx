import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Daw, MAX_TRACKS, PAD_BASE_NOTE, PPQ } from '../../modules/daw-engine';
import { C, IconButton } from '../ui';
import { activePattern, BAR, newTrack, Note, Pattern, Project, Track, TrackType, uid } from './model';
import { PatternPicker } from './Patterns';
import { useStore, useTransportListener } from './store';
import { SYNTH_DEFAULT } from './synth';

const STEP = PPQ / 4; // 1/16
const STEPS = 16; // one bar per page
const HEADER_W = 104;

/**
 * Channel rack: every track as a row, with a 16-step sequencer that writes into the current
 * pattern. Drum (sampler) tracks open into one row per pad.
 */
export function Sequencer({ onOpenPianoRoll }: { onOpenPianoRoll: (trackId: string) => void }) {
  const { project, update, selectedTrackId, selectTrack } = useStore();
  const pat = activePattern(project);
  const bars = Math.max(1, Math.round((pat?.length ?? BAR) / BAR));
  const [barIdx, setBar] = useState(0);
  const bar = Math.min(barIdx, bars - 1);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [allPads, setAllPads] = useState<Record<string, boolean>>({});
  const [addOpen, setAddOpen] = useState(false);

  const toggle = (t: Track, step: number, pitch?: number) => {
    let added: Note | null = null;
    update((p) => {
      const cur = activePattern(p);
      if (!cur) return p;
      const notes = cur.notes[t.id] ?? [];
      const t0 = bar * BAR + step * STEP;
      const inStep = (n: Note) => n.tick >= t0 && n.tick < t0 + STEP && (pitch === undefined || n.pitch === pitch);
      let next: Note[];
      if (notes.some(inStep)) next = notes.filter((n) => !inStep(n));
      else {
        const last = [...notes].sort((a, b) => b.tick - a.tick).find((n) => n.tick <= t0) ?? notes[notes.length - 1];
        added = { id: uid('n'), tick: t0, length: STEP, pitch: pitch ?? last?.pitch ?? 48, vel: pitch !== undefined ? 0.9 : 0.8 };
        next = [...notes, added];
      }
      return { ...p, patterns: p.patterns.map((x) => (x.id === cur.id ? { ...x, notes: { ...x.notes, [t.id]: next } } : x)) };
    });
    const n = added as Note | null;
    if (n) {
      Daw.previewNote(t.slot, n.pitch, n.vel, 0, 0);
      setTimeout(() => Daw.noteOff(t.slot, n.pitch), 180);
    }
  };

  const addBar = () => {
    if (bars >= 16) return;
    setBar(bars);
    update((p) => {
      const cur = activePattern(p);
      if (!cur || cur.length >= 16 * BAR) return p;
      const length = cur.length + BAR;
      return {
        ...p,
        patterns: p.patterns.map((x) => (x.id === cur.id ? { ...x, length } : x)),
        playlist: p.playlist.map((c) => (c.patternId === cur.id && c.length === cur.length ? { ...c, length } : c)),
      };
    });
  };

  const addTrack = (type: TrackType) =>
    update((p) => {
      const t = newTrack(p, type, SYNTH_DEFAULT);
      if (!t) return p;
      selectTrack(t.id);
      return { ...p, tracks: [...p.tracks, t] };
    });

  if (!pat) return null;

  return (
    <View style={styles.root}>
      <View style={styles.top}>
        <PatternPicker style={{ flexShrink: 1 }} />
        <View style={{ flex: 1 }} />
        <IconButton icon="chevron-left" label="Previous bar" onPress={() => setBar(Math.max(0, bar - 1))} disabled={bar === 0} />
        <Text style={styles.barText}>
          {bar + 1}/{bars}
        </Text>
        <IconButton icon="chevron-right" label="Next bar" onPress={() => setBar(Math.min(bars - 1, bar + 1))} disabled={bar >= bars - 1} />
        <IconButton icon="plus" label="Add a bar" onPress={addBar} />
      </View>
      <StepRuler pattern={pat} project={project} bar={bar} />
      <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
        {project.tracks.map((t) => {
          const sel = t.id === selectedTrackId;
          const notes = pat.notes[t.id] ?? [];
          if (t.type === 'audio') {
            return (
              <View key={t.id} style={[styles.row, sel && styles.rowSel]}>
                <Header track={t} selected={sel} onPress={() => selectTrack(t.id)} />
                <Text style={styles.audioNote}>Audio track · its clips are in the playlist</Text>
              </View>
            );
          }
          const drum = t.type === 'sampler';
          const open = drum && !collapsed[t.id];
          const used = t.pads.map((pd, i) => i).filter((i) => t.pads[i].label || notes.some((n) => n.pitch === PAD_BASE_NOTE + i));
          const pads = allPads[t.id] ? [...Array(16).keys()] : used.length ? used : [0, 1, 2, 3];
          return (
            <View key={t.id} style={sel && styles.rowSel}>
              <View style={styles.row}>
                <Header
                  track={t}
                  selected={sel}
                  onPress={() => selectTrack(t.id)}
                  onPiano={() => onOpenPianoRoll(t.id)}
                  onFold={drum ? () => setCollapsed((c) => ({ ...c, [t.id]: !c[t.id] })) : undefined}
                  folded={drum && !open}
                />
                <Steps
                  notes={notes}
                  bar={bar}
                  color={t.color}
                  dim={t.mute}
                  readOnly={drum}
                  onToggle={(i) => (drum ? setCollapsed((c) => ({ ...c, [t.id]: false })) : toggle(t, i))}
                  pitchLabel={!drum}
                />
              </View>
              {open
                ? pads.map((i) => (
                    <View key={i} style={styles.padRow}>
                      <Pressable
                        onPress={() => {
                          Daw.previewNote(t.slot, PAD_BASE_NOTE + i, 0.9, 0, 0);
                          setTimeout(() => Daw.noteOff(t.slot, PAD_BASE_NOTE + i), 180);
                        }}
                        style={({ pressed }) => [styles.padName, pressed && { opacity: 0.5 }]}
                      >
                        <Text style={styles.padText} numberOfLines={1}>
                          {t.pads[i].label || `A${String(i + 1).padStart(2, '0')}`}
                        </Text>
                      </Pressable>
                      <Steps notes={notes.filter((n) => n.pitch === PAD_BASE_NOTE + i)} bar={bar} color={t.color} dim={t.mute} small onToggle={(s) => toggle(t, s, PAD_BASE_NOTE + i)} />
                    </View>
                  ))
                : null}
              {open ? (
                <Pressable onPress={() => setAllPads((a) => ({ ...a, [t.id]: !a[t.id] }))} style={styles.morePads}>
                  <Text style={styles.morePadsText}>{allPads[t.id] ? 'Show used pads only' : 'Show all 16 pads'}</Text>
                </Pressable>
              ) : null}
            </View>
          );
        })}
        {project.tracks.length < MAX_TRACKS ? (
          <Pressable onPress={() => setAddOpen(true)} style={({ pressed }) => [styles.add, pressed && { opacity: 0.6 }]} accessibilityLabel="Add track">
            <Text style={styles.addPlus}>+</Text>
            <Text style={styles.addLabel}>Track</Text>
          </Pressable>
        ) : null}
      </ScrollView>
      <Modal visible={addOpen} transparent animationType="fade" onRequestClose={() => setAddOpen(false)}>
        <Pressable style={styles.scrim} onPress={() => setAddOpen(false)}>
          <View style={styles.menu}>
            {(
              [
                ['sampler', 'Drums · Sampler', 'grid'],
                ['synth', 'Synth', 'sine-wave'],
                ['audio', 'Audio', 'microphone'],
              ] as const
            ).map(([type, name, icon]) => (
              <Pressable
                key={type}
                onPress={() => {
                  addTrack(type);
                  setAddOpen(false);
                }}
                style={({ pressed }) => [styles.menuItem, pressed && { backgroundColor: '#ffffff14' }]}
              >
                <MaterialCommunityIcons name={icon} size={20} color={C.accent} />
                <Text style={styles.menuName}>{name}</Text>
              </Pressable>
            ))}
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

function Header({
  track,
  selected,
  onPress,
  onPiano,
  onFold,
  folded,
}: {
  track: Track;
  selected: boolean;
  onPress: () => void;
  onPiano?: () => void;
  onFold?: () => void;
  folded?: boolean;
}) {
  const { updateTrack } = useStore();
  return (
    <Pressable onPress={onPress} style={[styles.header, selected && styles.headerSel]}>
      <View style={[styles.colorBar, { backgroundColor: track.color }]} />
      <View style={{ flex: 1, gap: 4 }}>
        <Pressable onPress={onFold ?? onPress} style={styles.nameRow} hitSlop={4}>
          {onFold ? <MaterialCommunityIcons name={folded ? 'chevron-right' : 'chevron-down'} size={14} color={C.dim} /> : null}
          <Text style={styles.name} numberOfLines={1}>
            {track.name}
          </Text>
        </Pressable>
        <View style={styles.btns}>
          <Pressable onPress={() => updateTrack(track.id, (t) => ({ ...t, mute: !t.mute }))} style={[styles.hb, track.mute && { backgroundColor: '#3a6dff' }]}>
            <Text style={styles.hbText}>M</Text>
          </Pressable>
          <Pressable onPress={() => updateTrack(track.id, (t) => ({ ...t, solo: !t.solo }))} style={[styles.hb, track.solo && { backgroundColor: '#e0b300' }]}>
            <Text style={styles.hbText}>S</Text>
          </Pressable>
          {track.type === 'audio' ? (
            <Pressable onPress={() => updateTrack(track.id, (t) => ({ ...t, armed: !t.armed }))} style={[styles.hb, track.armed && { backgroundColor: C.rec }]}>
              <Text style={styles.hbText}>R</Text>
            </Pressable>
          ) : onPiano ? (
            <Pressable onPress={onPiano} style={styles.hb} accessibilityLabel={`Piano roll for ${track.name}`}>
              <MaterialCommunityIcons name="piano" size={13} color={C.text} />
            </Pressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

function Steps({
  notes,
  bar,
  color,
  dim,
  small,
  readOnly,
  pitchLabel,
  onToggle,
}: {
  notes: Note[];
  bar: number;
  color: string;
  dim?: boolean;
  small?: boolean;
  readOnly?: boolean;
  pitchLabel?: boolean;
  onToggle: (step: number) => void;
}) {
  const on = new Array<boolean>(STEPS).fill(false);
  const vel = new Array<number>(STEPS).fill(0);
  for (const n of notes) {
    const s = Math.floor((n.tick - bar * BAR) / STEP);
    if (s >= 0 && s < STEPS) {
      on[s] = true;
      vel[s] = Math.max(vel[s], n.vel);
    }
  }
  return (
    <View style={[styles.steps, dim && { opacity: 0.4 }]}>
      {on.map((v, i) => (
        <Pressable
          key={i}
          onPress={() => onToggle(i)}
          accessibilityLabel={`Step ${i + 1}${v ? ' on' : ''}`}
          style={[
            styles.step,
            small ? styles.stepSmall : null,
            Math.floor(i / 4) % 2 ? styles.stepAlt : null,
            readOnly && styles.stepRO,
            v && { backgroundColor: color, opacity: 0.55 + vel[i] * 0.45 },
          ]}
        />
      ))}
    </View>
  );
}

/** Step numbers with the playing step lit (pattern mode, or a block of this pattern in song mode). */
function StepRuler({ pattern, project, bar }: { pattern: Pattern; project: Project; bar: number }) {
  const [cur, setCur] = useState(-1);
  useTransportListener((t) => {
    let s = -1;
    if (t.playing) {
      let rel = -1;
      if (!project.songMode) rel = t.tick % pattern.length;
      else {
        const c = project.playlist.find((x) => x.patternId === pattern.id && t.tick >= x.start && t.tick < x.start + x.length);
        if (c) rel = t.tick - c.start;
      }
      if (rel >= 0 && Math.floor(rel / BAR) === bar) s = Math.floor((rel % BAR) / STEP);
    }
    setCur((p) => (p === s ? p : s));
  });
  return (
    <View style={styles.ruler}>
      <View style={{ width: HEADER_W }} />
      <View style={styles.steps}>
        {Array.from({ length: STEPS }, (_, i) => (
          <View key={i} style={[styles.rulerCell, i === cur && { backgroundColor: C.accent }]}>
            <Text style={[styles.rulerText, i === cur && { color: '#000' }]}>{i % 4 === 0 ? i / 4 + 1 + bar * 4 : '·'}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 4, padding: 6, paddingRight: 46, backgroundColor: C.panel, borderBottomWidth: 1, borderBottomColor: C.line },
  barText: { color: C.text, fontSize: 13, fontWeight: '700', minWidth: 30, textAlign: 'center', fontVariant: ['tabular-nums'] },
  ruler: { flexDirection: 'row', paddingVertical: 4, paddingRight: 6, borderBottomWidth: 1, borderBottomColor: C.line },
  rulerCell: { flex: 1, height: 16, borderRadius: 3, alignItems: 'center', justifyContent: 'center' },
  rulerText: { color: C.dim, fontSize: 10, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 60, paddingRight: 6, borderBottomWidth: 1, borderBottomColor: C.line },
  rowSel: { backgroundColor: '#ffffff08' },
  header: { width: HEADER_W, alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 6 },
  headerSel: { backgroundColor: '#ffffff10' },
  colorBar: { width: 4, alignSelf: 'stretch' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  name: { color: C.text, fontSize: 12, fontWeight: '700', flexShrink: 1 },
  btns: { flexDirection: 'row', gap: 4 },
  hb: { width: 22, height: 20, borderRadius: 4, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center' },
  hbText: { color: C.text, fontSize: 10, fontWeight: '800' },
  steps: { flex: 1, flexDirection: 'row', gap: 2 },
  step: { flex: 1, height: 34, borderRadius: 4, backgroundColor: '#2a2a30' },
  stepSmall: { height: 26 },
  stepAlt: { backgroundColor: '#35353d' },
  stepRO: { height: 10, borderRadius: 2 },
  padRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 2, paddingRight: 6 },
  padName: { width: HEADER_W, paddingLeft: 22, paddingRight: 6, height: 26, justifyContent: 'center' },
  padText: { color: C.dim, fontSize: 11, fontWeight: '600' },
  morePads: { paddingLeft: 22, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.line },
  morePadsText: { color: C.accent, fontSize: 11, fontWeight: '700' },
  audioNote: { color: C.dim, fontSize: 11, flex: 1 },
  add: { margin: 8, width: HEADER_W - 16, height: 44, borderRadius: 10, borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#ffffff33', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 },
  addPlus: { color: C.text, fontSize: 24, fontWeight: '300', lineHeight: 26 },
  addLabel: { color: C.dim, fontSize: 12, fontWeight: '600' },
  scrim: { flex: 1, backgroundColor: '#000a', justifyContent: 'center', padding: 24 },
  menu: { backgroundColor: C.panel, borderRadius: 14, padding: 8, borderWidth: 1, borderColor: C.line },
  menuItem: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 10 },
  menuName: { color: C.text, fontSize: 15, fontWeight: '700' },
});
