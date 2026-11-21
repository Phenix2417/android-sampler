import { useMemo, useRef, useState } from 'react';
import { Alert, PanResponder, Platform, Pressable, StyleSheet, Text, View } from 'react-native';

import { Daw, PPQ } from '../../modules/daw-engine';
import { C } from '../ui';
import { activePattern, BAR, Clip, framesToTicks, Note, uid } from './model';
import { getTransportNow, useStore, useTransport, useTransportListener } from './store';
import { openWebRecorder } from './WebRecorder';

export function notify(title: string, msg: string) {
  if (Platform.OS === 'web') window.alert(`${title}\n${msg}`);
  else Alert.alert(title, msg);
}

function Position() {
  const [text, setText] = useState('1.1.1');
  useTransportListener((t) => {
    const bar = Math.floor(t.tick / BAR) + 1;
    const beat = Math.floor((t.tick % BAR) / PPQ) + 1;
    const six = Math.floor((t.tick % PPQ) / (PPQ / 4)) + 1;
    const s = `${bar}.${beat}.${six}`;
    setText((p) => (p === s ? p : s));
  });
  return <Text style={styles.position}>{text}</Text>;
}

function TButton({ label, onPress, active, color, disabled }: { label: string; onPress: () => void; active?: boolean; color?: string; disabled?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} hitSlop={4} style={({ pressed }) => [styles.tbtn, active && { backgroundColor: color ?? C.accentDim }, (pressed || disabled) && { opacity: 0.4 }]}>
      <Text style={[styles.tbtnText, active && color === C.rec && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

/** compact: only back-to-start, play/stop and record (enlarged timeline mode). */
export function Transport({ compact = false }: { compact?: boolean }) {
  const { project, update, undo, redo, canUndo, canRedo, selectedTrackId, beginGesture, endGesture } = useStore();
  const t = useTransport();
  const busy = useRef(false);
  // Drag the BPM up/down to change tempo (1 BPM per 6 px).
  const bpmStart = useRef(0);
  const bpmLive = useRef({ update, beginGesture, endGesture, bpm: project.bpm });
  bpmLive.current = { update, beginGesture, endGesture, bpm: project.bpm };
  const bpmResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          bpmStart.current = bpmLive.current.bpm;
          bpmLive.current.beginGesture();
        },
        onPanResponderMove: (_e, g) => {
          const bpm = Math.max(40, Math.min(300, Math.round(bpmStart.current - g.dy / 6)));
          bpmLive.current.update((p) => (p.bpm === bpm ? p : { ...p, bpm }), false);
        },
        onPanResponderRelease: () => bpmLive.current.endGesture(),
        onPanResponderTerminate: () => bpmLive.current.endGesture(),
      }),
    [],
  );

  const togglePlay = () => {
    if (t.recording) return void stopRecording();
    if (t.playing) Daw.stop();
    else Daw.play();
  };

  const startRecording = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      let armed = project.tracks.find((tr) => tr.type === 'audio' && tr.armed);
      const sel = project.tracks.find((tr) => tr.id === selectedTrackId);
      if (!armed && sel?.type === 'audio') armed = sel;
      if (armed?.inputSource === 'browser') {
        // Recording web audio happens in the embedded browser, which has its own ● button.
        openWebRecorder(armed.id);
        return;
      }
      const source = armed ? (armed.inputSource ?? 'mic') : 'none';
      if (source === 'mic') {
        const perm = await Daw.requestMicPermission();
        if (!perm.granted) {
          notify('Microphone', 'Recording an audio track needs microphone access.');
          return;
        }
      } else if (source === 'phone') {
        const perm = await Daw.requestPhoneAudio();
        if (!perm.granted) {
          notify('Phone audio', perm.reason || 'Permission to capture phone audio was not given.');
          return;
        }
      }
      if (t.playing) Daw.stop();
      await Daw.startRecording(source);
    } catch (e) {
      notify('Recording', String(e));
    } finally {
      busy.current = false;
    }
  };

  const stopRecording = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const endTick = getTransportNow().tick;
      const r = await Daw.stopRecording();
      update((p) => {
        let tracks = p.tracks;
        // Audio take -> clip on the armed (or selected) audio track.
        if (r.audio) {
          const target = p.tracks.find((tr) => tr.type === 'audio' && tr.armed) ?? p.tracks.find((tr) => tr.id === selectedTrackId && tr.type === 'audio');
          if (target) {
            const clip: Clip = {
              id: uid('c'),
              kind: 'audio',
              start: r.audio.startTick,
              length: Math.max(PPQ / 4, framesToTicks(r.audio.frames, p.bpm, r.audio.sampleRate)),
              assetId: r.audio.assetId,
              offsetFrames: 0,
              frames: r.audio.frames,
              sampleRate: r.audio.sampleRate,
              name: 'Take',
            };
            tracks = tracks.map((tr) => (tr.id === target.id ? { ...tr, clips: [...tr.clips, clip] } : tr));
          }
        }
        // MIDI: pair note-ons/offs per slot, one new clip per track, whole bars.
        const bySlot = new Map<number, { pitch: number; vel: number; on: number; off: number }[]>();
        const open = new Map<string, { pitch: number; vel: number; on: number }>();
        const n = r.notes;
        for (let i = 0; i + 4 < n.length + 1; i += 5) {
          const [slot, pitch, vel, tick, on] = [n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4]];
          const key = `${slot}:${pitch}`;
          if (on) open.set(key, { pitch, vel, on: tick });
          else {
            const o = open.get(key);
            if (!o) continue;
            open.delete(key);
            if (!bySlot.has(slot)) bySlot.set(slot, []);
            bySlot.get(slot)!.push({ ...o, off: Math.max(tick, o.on + 30) });
          }
        }
        open.forEach((o, key) => {
          const slot = Number(key.split(':')[0]);
          if (!bySlot.has(slot)) bySlot.set(slot, []);
          bySlot.get(slot)!.push({ ...o, off: Math.max(endTick, o.on + 30) });
        });
        // MIDI goes into the current pattern (FL style), per channel.
        const pat0 = activePattern(p);
        let pat = pat0;
        let playlist = p.playlist;
        if (pat && bySlot.size) {
          const all = [...bySlot.values()].flat();
          const first = Math.min(...all.map((x) => x.on), r.startTick);
          // Song mode: relative to the block of this pattern under the take, else a new block.
          let base = 0;
          if (p.songMode) {
            const under = playlist.find((c) => c.patternId === pat!.id && first >= c.start && first < c.start + c.length);
            base = under ? under.start : Math.floor(first / BAR) * BAR;
            if (!under) {
              const lane = [...Array(64).keys()].find((l) => !playlist.some((c) => c.lane === l && c.start < base + pat!.length && c.start + c.length > base)) ?? 0;
              playlist = [...playlist, { id: uid('pl'), patternId: pat.id, start: base, length: pat.length, lane }];
            }
          }
          const q = p.quantizeRecording ? PPQ / 4 : 1;
          const snap = (x: number) => Math.round(x / q) * q;
          const notes = { ...pat.notes };
          let length = pat.length;
          bySlot.forEach((list, slot) => {
            const track = tracks.find((tr) => tr.slot === slot && tr.type !== 'audio');
            if (!track || !list.length) return;
            const add: Note[] = list.map((x) => {
              let tick = Math.max(0, snap(x.on) - base);
              if (!p.songMode) tick %= pat!.length; // pattern mode loops the pattern
              return { id: uid('n'), tick, length: Math.max(q === 1 ? 30 : q, snap(x.off - x.on)), pitch: x.pitch, vel: x.vel };
            });
            add.forEach((n) => (length = Math.max(length, Math.ceil((n.tick + 1) / BAR) * BAR)));
            notes[track.id] = [...(notes[track.id] ?? []), ...add];
          });
          if (length !== pat.length) playlist = playlist.map((c) => (c.patternId === pat!.id && c.length === pat!.length ? { ...c, length } : c));
          pat = { ...pat, notes, length };
        }
        if (pat && pat !== pat0) return { ...p, tracks, playlist, patterns: p.patterns.map((x) => (x.id === pat!.id ? pat! : x)) };
        return tracks === p.tracks ? p : { ...p, tracks };
      });
    } catch (e) {
      notify('Recording', String(e));
    } finally {
      busy.current = false;
    }
  };

  return (
    <View style={styles.bar}>
      <TButton label="⏮" onPress={() => Daw.setPosition(project.songMode && project.loopOn ? project.loopStart : 0)} />
      <TButton label={t.playing ? '■' : '▶'} onPress={togglePlay} active={t.playing && !t.recording} />
      <TButton label="●" onPress={() => (t.recording ? stopRecording() : startRecording())} active={t.recording} color={C.rec} />
      {compact ? null : (
        <>
      <Pressable
        onPress={() => {
          // Entering pattern mode starts the pattern from its top.
          if (project.songMode) Daw.setPosition(0);
          update((p) => ({ ...p, songMode: !p.songMode }));
        }}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel={project.songMode ? 'Song mode' : 'Pattern mode'}
        style={({ pressed }) => [styles.mode, pressed && { opacity: 0.5 }]}
      >
        <Text style={[styles.modeText, !project.songMode && styles.modeOn]}>PAT</Text>
        <Text style={[styles.modeText, project.songMode && styles.modeOn]}>SONG</Text>
      </Pressable>
      <Position />
      <View style={styles.bpm} {...bpmResponder.panHandlers}>
        <Text style={styles.bpmValue}>{project.bpm}</Text>
        <Text style={styles.bpmLabel}>BPM ↕</Text>
      </View>
      <TButton label="⟲" onPress={() => update((p) => ({ ...p, loopOn: !p.loopOn }))} active={project.loopOn && project.songMode} />
      <TButton label="♩" onPress={() => update((p) => ({ ...p, metronome: !p.metronome }))} active={project.metronome} />
      <View style={{ flex: 1 }} />
      <TButton label="↶" onPress={undo} disabled={!canUndo} />
      <TButton label="↷" onPress={redo} disabled={!canRedo} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 5, paddingVertical: 6, backgroundColor: C.panel, borderTopWidth: 1, borderTopColor: C.line },
  tbtn: { minWidth: 33, height: 36, borderRadius: 8, backgroundColor: C.raised, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  tbtnText: { color: C.text, fontSize: 16, fontWeight: '700' },
  position: { color: C.text, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'], minWidth: 46, textAlign: 'center' },
  bpm: { alignItems: 'center', minWidth: 46, paddingVertical: 2, borderRadius: 8, backgroundColor: '#ffffff0a' },
  bpmValue: { color: C.text, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  mode: { height: 36, borderRadius: 8, backgroundColor: C.raised, paddingHorizontal: 5, justifyContent: 'center' },
  modeText: { color: C.dim, fontSize: 9, fontWeight: '800', textAlign: 'center', lineHeight: 13 },
  modeOn: { color: C.accent },
  bpmLabel: { color: C.dim, fontSize: 9 },
});
