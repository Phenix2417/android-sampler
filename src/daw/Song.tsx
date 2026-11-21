import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useMemo, useState } from 'react';
import { LayoutChangeEvent, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Daw } from '../../modules/daw-engine';
import { C, IconButton } from '../ui';
import { activePattern, BAR, Project, songLayout, uid } from './model';
import { useStore, useTransportListener } from './store';
import { HelpPressable } from './help';
import { BarErase, BarMenu, BarPattern, BarSpacer, BottomBar } from './BottomBar';

const fmtTime = (ticks: number, bpm: number) => {
  const sec = Math.round((ticks / BAR) * 4 * (60 / bpm));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
};

/**
 * Song mode (MPC style): the song is a list of steps, each playing a pattern a number of times.
 * Press SONG in the transport to play it; PAT loops the current pattern.
 */
export function Song({ onEditPattern }: { onEditPattern: () => void }) {
  const { project, update } = useStore();
  const layout = useMemo(() => songLayout(project), [project]);
  const total = layout.reduce((n, s) => n + s.length, 0);
  const [choose, setChoose] = useState<string | null>(null); // step id whose pattern is being picked
  const [playing, setPlaying] = useState(-1); // index of the playing step
  /** The step the toolbar's repeats / move / delete buttons work on (tap a step to pick it). */
  const [selId, setSelId] = useState<string | null>(null);
  const selIdx = project.song.findIndex((x) => x.id === selId);
  const sel = selIdx >= 0 ? project.song[selIdx] : null;
  useTransportListener((t) => {
    const idx = project.songMode && t.playing ? (layout.find((s) => t.tick >= s.start && t.tick < s.start + s.length)?.index ?? -1) : -1;
    setPlaying((p) => (p === idx ? p : idx));
  });

  const setSong = (fn: (s: Project['song']) => Project['song']) => update((p) => ({ ...p, song: fn(p.song) }));
  const move = (i: number, d: number) =>
    setSong((s) => {
      const j = i + d;
      if (j < 0 || j >= s.length) return s;
      const n = [...s];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
  const startOf = (i: number) => layout.find((s) => s.index === i)?.start ?? 0;
  const jump = (i: number) => {
    const step = project.song[i];
    update((p) => ({ ...p, activePattern: step.patternId, songMode: true }));
    Daw.setPosition(startOf(i));
  };

  return (
    <View style={styles.root}>
      <SongStrip layout={layout} total={total} onJump={jump} />

      <ScrollView contentContainerStyle={{ padding: 8, gap: 6, paddingBottom: 64 }}>
        {project.song.map((step, i) => {
          const pat = project.patterns.find((x) => x.id === step.patternId);
          if (!pat) return null;
          const bars = Math.round(pat.length / BAR);
          const on = i === playing;
          return (
            <Pressable
              key={step.id}
              onPress={() => setSelId((cur) => (cur === step.id ? null : step.id))}
              accessibilityLabel={`Select step ${i + 1}`}
              style={[styles.step, { borderLeftColor: pat.color }, on && { backgroundColor: pat.color + '22', borderColor: pat.color }, selId === step.id && styles.stepSel]}
            >
              <HelpPressable help="Song step number" onPress={() => jump(i)} style={styles.num} accessibilityLabel={`Play from step ${i + 1}`}>
                {on ? <MaterialCommunityIcons name="play" size={16} color={pat.color} /> : <Text style={styles.numText}>{i + 1}</Text>}
              </HelpPressable>
              <HelpPressable help="Song step pattern" onPress={() => setChoose(step.id)} style={({ pressed }) => [styles.patName, pressed && { opacity: 0.6 }]} accessibilityLabel={`Step ${i + 1} pattern`}>
                <View style={[styles.swatch, { backgroundColor: pat.color }]} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.name} numberOfLines={1}>
                    {pat.name}
                  </Text>
                  <Text style={styles.small}>
                    {bars} bar{bars === 1 ? '' : 's'} × {step.repeats} = {bars * step.repeats}
                  </Text>
                </View>
                <MaterialCommunityIcons name="menu-down" size={18} color={C.dim} />
              </HelpPressable>
              <Text style={styles.rep}>×{step.repeats}</Text>
            </Pressable>
          );
        })}
        <HelpPressable
          help="Add step"
          onPress={() => setSong((s) => [...s, { id: uid('s'), patternId: activePattern(project)?.id ?? project.patterns[0].id, repeats: 1 }])}
          style={({ pressed }) => [styles.add, pressed && { opacity: 0.6 }]}
          accessibilityLabel="Add step"
        >
          <MaterialCommunityIcons name="plus" size={20} color={C.accent} />
          <Text style={styles.addText}>Add {activePattern(project)?.name}</Text>
        </HelpPressable>
        {project.song.length === 0 ? <Text style={styles.hint}>The song is empty. Add patterns in the order they should play.</Text> : null}
      </ScrollView>

      {/* Bottom bar, same layout as on every page: pattern drop-down · tools · length. */}
      <BottomBar>
        <BarPattern />
        <BarErase label="Clear song" what="the whole song" disabled={project.song.length === 0} onConfirm={() => setSong(() => [])} />
        <HelpPressable
            help="Song mode"
            onPress={() => {
              Daw.setPosition(0);
              update((p) => ({ ...p, songMode: !p.songMode }));
            }}
            style={({ pressed }) => [styles.modeBtn, project.songMode && styles.modeOn, pressed && { opacity: 0.6 }]}
            accessibilityLabel={project.songMode ? 'Song mode on' : 'Turn on song mode'}
          >
            <MaterialCommunityIcons name="playlist-play" size={22} color={project.songMode ? '#000' : C.text} />
          </HelpPressable>
        {/* The selected step: repeats, move up / down, remove (same order as the other pages' tools). */}
        <BarMenu
          label="Repeats"
          value={sel ? `×${sel.repeats}` : '×–'}
          options={Array.from({ length: 16 }, (_, k) => `×${k + 1}`)}
          current={sel ? `×${sel.repeats}` : undefined}
          onPick={(k) => sel && setSong((s) => s.map((x) => (x.id === sel.id ? { ...x, repeats: k + 1 } : x)))}
          disabled={!sel}
        />
        <IconButton icon="arrow-up" label="Move up" onPress={() => move(selIdx, -1)} disabled={!sel || selIdx === 0} />
        <IconButton icon="arrow-down" label="Move down" onPress={() => move(selIdx, 1)} disabled={!sel || selIdx === project.song.length - 1} />
        <IconButton
          icon="trash-can-outline"
          label="Remove step"
          onPress={() => {
            if (!sel) return;
            setSong((s) => s.filter((x) => x.id !== sel.id));
            setSelId(null);
          }}
          disabled={!sel}
        />
        <BarSpacer />
        <Text style={styles.sub}>
          {Math.round(total / BAR)} bars{'\n'}
          {fmtTime(total, project.bpm)}
        </Text>
      </BottomBar>

      <Modal visible={!!choose} transparent animationType="fade" onRequestClose={() => setChoose(null)}>
        <Pressable style={styles.scrim} onPress={() => setChoose(null)}>
          <View style={styles.menu}>
            <Text style={styles.menuTitle}>Play which pattern?</Text>
            <ScrollView style={{ maxHeight: 360 }}>
              {project.patterns.map((pat) => {
                const cur = project.song.find((s) => s.id === choose)?.patternId === pat.id;
                return (
                  <Pressable
                    key={pat.id}
                    onPress={() => {
                      setSong((s) => s.map((x) => (x.id === choose ? { ...x, patternId: pat.id } : x)));
                      setChoose(null);
                    }}
                    style={({ pressed }) => [styles.menuRow, cur && { backgroundColor: pat.color + '26' }, pressed && { backgroundColor: '#ffffff14' }]}
                  >
                    <View style={[styles.swatch, { backgroundColor: pat.color }]} />
                    <Text style={[styles.name, { flex: 1 }]}>{pat.name}</Text>
                    <Text style={styles.small}>{Math.round(pat.length / BAR)} bars</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
            <Pressable
              onPress={() => {
                const step = project.song.find((s) => s.id === choose);
                setChoose(null);
                if (step) {
                  update((p) => ({ ...p, activePattern: step.patternId }));
                  onEditPattern();
                }
              }}
              style={({ pressed }) => [styles.menuRow, pressed && { backgroundColor: '#ffffff14' }]}
            >
              <MaterialCommunityIcons name="pencil-outline" size={18} color={C.accent} />
              <Text style={styles.name}>Edit this pattern</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

/** The whole song as one strip of pattern blocks, with the playhead. Tap a block to play from it. */
function SongStrip({ layout, total, onJump }: { layout: ReturnType<typeof songLayout>; total: number; onJump: (i: number) => void }) {
  const { project } = useStore();
  const [w, setW] = useState(0);
  const [x, setX] = useState(-10);
  const ppt = total > 0 ? w / total : 0;
  useTransportListener((t) => {
    const px = project.songMode && total > 0 ? Math.min(w, t.tick * ppt) : -10;
    setX((p) => (Math.abs(p - px) < 0.5 ? p : px));
  });
  return (
    <View style={styles.strip} onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)}>
      {layout.map((s) => (
        <Pressable
          key={`${s.step.id}:${s.repeat}`}
          onPress={() => onJump(s.index)}
          style={[styles.block, { left: s.start * ppt, width: Math.max(2, s.length * ppt - 1), backgroundColor: s.pattern.color + (s.repeat ? '99' : 'dd') }]}
        >
          {s.length * ppt > 34 && s.repeat === 0 ? (
            <Text style={styles.blockText} numberOfLines={1}>
              {s.pattern.name.replace(/^Pattern\s*/, 'P')}
            </Text>
          ) : null}
        </Pressable>
      ))}
      <View pointerEvents="none" style={[styles.head, { left: x }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8, padding: 8, backgroundColor: C.panel, borderBottomWidth: 1, borderBottomColor: C.line, minHeight: 50 },
  title: { color: C.text, fontSize: 18, fontWeight: '800' },
  sub: { color: C.dim, fontSize: 11, paddingRight: 4, textAlign: 'right' },
  stepSel: { borderColor: '#fff', borderWidth: 1.5 },
  // Same size as every tool-bar button (44 × 40); lit while song mode is on.
  modeBtn: { width: 44, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: C.raised },
  modeOn: { backgroundColor: C.accent },
  modeText: { color: C.text, fontSize: 12, fontWeight: '700' },
  strip: { height: 34, marginHorizontal: 8, marginTop: 8, borderRadius: 6, backgroundColor: '#ffffff0a', overflow: 'hidden' },
  block: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center', paddingLeft: 4 },
  blockText: { color: '#000', fontSize: 11, fontWeight: '800' },
  head: { position: 'absolute', top: 0, bottom: 0, width: 2, backgroundColor: '#fff' },
  step: { flexDirection: 'row', alignItems: 'center', gap: 2, padding: 6, paddingLeft: 4, borderRadius: 10, backgroundColor: C.panel, borderWidth: 1, borderColor: C.line, borderLeftWidth: 4 },
  num: { width: 26, alignItems: 'center' },
  numText: { color: C.dim, fontSize: 13, fontWeight: '800' },
  patName: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4, paddingHorizontal: 6, borderRadius: 8, backgroundColor: C.raised, minHeight: 44 },
  swatch: { width: 14, height: 14, borderRadius: 3 },
  name: { color: C.text, fontSize: 14, fontWeight: '700' },
  small: { color: C.dim, fontSize: 11 },
  rep: { color: C.text, fontSize: 13, fontWeight: '800', minWidth: 28, textAlign: 'center' },
  smallBtn: { width: 30, height: 34, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  sep: { width: 1, height: 24, backgroundColor: C.line, marginHorizontal: 2 },
  add: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, height: 48, borderRadius: 10, borderWidth: 1.5, borderStyle: 'dashed', borderColor: '#ffffff33' },
  addText: { color: C.text, fontSize: 14, fontWeight: '700' },
  hint: { color: C.dim, fontSize: 12, textAlign: 'center', padding: 12 },
  scrim: { flex: 1, backgroundColor: '#000a', justifyContent: 'center', padding: 24 },
  menu: { backgroundColor: C.panel, borderRadius: 14, padding: 8, borderWidth: 1, borderColor: C.line },
  menuTitle: { color: C.dim, fontSize: 12, fontWeight: '700', padding: 10 },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 10 },
});
