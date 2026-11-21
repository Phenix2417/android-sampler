import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { C } from '../ui';
import { activePattern, newPattern, Project } from './model';
import { useStore } from './store';
import { useHelp } from './help';

/** Current-pattern drop-down (FL's pattern selector) with new / clone / delete. */
export function PatternPicker({ style, small = false, short = false }: { style?: object; small?: boolean; short?: boolean }) {
  const { project, update, selectClip } = useStore();
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const commitRename = () => {
    const id = renaming;
    const name = draft.trim();
    setRenaming(null);
    if (id && name) update((p) => ({ ...p, patterns: p.patterns.map((x) => (x.id === id && x.name !== name ? { ...x, name } : x)) }));
  };
  const cur = activePattern(project);

  const act = (fn: (p: Project) => Project) => {
    update(fn);
    setOpen(false);
  };
  const add = (clone: boolean) =>
    act((p) => {
      const pat = newPattern(p, clone ? activePattern(p) : undefined);
      return { ...p, patterns: [...p.patterns, pat], activePattern: pat.id };
    });
  const remove = (id: string) => {
    selectClip(null);
    act((p) => {
      const patterns = p.patterns.filter((x) => x.id !== id);
      if (!patterns.length) return p;
      return { ...p, patterns, song: p.song.filter((c) => c.patternId !== id), activePattern: p.activePattern === id ? patterns[0].id : p.activePattern };
    });
  };

  const helpRef = useHelp('Patterns');
  return (
    <>
      <Pressable
        ref={helpRef as never}
        onPress={() => setOpen(true)}
        hitSlop={4}
        accessibilityRole="button"
        accessibilityLabel="Patterns"
        style={({ pressed }) => [styles.btn, small && styles.btnSmall, style, pressed && { opacity: 0.6 }]}
      >
        {short ? (
          // Tool-bar size: P1, P2… in the pattern's color.
          <Text style={[styles.short, { color: cur?.color ?? C.accent }]}>P{Math.max(1, project.patterns.findIndex((x) => x.id === cur?.id) + 1)}</Text>
        ) : (
          <>
            <View style={[styles.dot, { backgroundColor: cur?.color ?? C.accent }]} />
            <Text style={[styles.text, small && { fontSize: 12 }]} numberOfLines={1}>
              {cur?.name ?? 'Pattern'}
            </Text>
            <MaterialCommunityIcons name="menu-down" size={18} color={cur?.color ?? C.accent} />
          </>
        )}
      </Pressable>
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable
          style={styles.scrim}
          onPress={() => {
            if (renaming) commitRename();
            setOpen(false);
          }}
        >
          <View style={styles.menu}>
            <Text style={styles.title}>Patterns</Text>
            <ScrollView style={{ maxHeight: 340 }}>
              {project.patterns.map((pat) => {
                const on = pat.id === project.activePattern;
                const uses = project.song.filter((c) => c.patternId === pat.id).reduce((n, c) => n + c.repeats, 0);
                return (
                  <Pressable
                    key={pat.id}
                    onPress={() => act((p) => ({ ...p, activePattern: pat.id }))}
                    style={({ pressed }) => [styles.row, on && { backgroundColor: pat.color + '26' }, pressed && { backgroundColor: '#ffffff14' }]}
                  >
                    <View style={[styles.swatch, { backgroundColor: pat.color }]}>{on ? <MaterialCommunityIcons name="check" size={14} color="#000" /> : null}</View>
                    {renaming === pat.id ? (
                      <TextInput
                        value={draft}
                        onChangeText={setDraft}
                        autoFocus
                        selectTextOnFocus
                        maxLength={24}
                        returnKeyType="done"
                        onSubmitEditing={commitRename}
                        onBlur={commitRename}
                        style={[styles.name, styles.input]}
                        accessibilityLabel={`New name for ${pat.name}`}
                      />
                    ) : (
                      <Text style={[styles.name, { flex: 1 }]} numberOfLines={1}>
                        {pat.name}
                      </Text>
                    )}
                    {renaming === pat.id ? null : <Text style={styles.desc}>{uses ? `×${uses} in song` : 'not in song'}</Text>}
                    <Pressable
                      onPress={() => {
                        if (renaming === pat.id) return commitRename();
                        setDraft(pat.name);
                        setRenaming(pat.id);
                      }}
                      hitSlop={8}
                      accessibilityLabel={`Rename ${pat.name}`}
                      style={{ padding: 4 }}
                    >
                      <MaterialCommunityIcons name={renaming === pat.id ? 'check' : 'pencil-outline'} size={18} color={C.text} />
                    </Pressable>
                    {project.patterns.length > 1 ? (
                      <Pressable onPress={() => remove(pat.id)} hitSlop={8} accessibilityLabel={`Delete ${pat.name}`} style={{ padding: 4 }}>
                        <MaterialCommunityIcons name="trash-can-outline" size={18} color="#ff8a80" />
                      </Pressable>
                    ) : null}
                  </Pressable>
                );
              })}
            </ScrollView>
            <View style={styles.sep} />
            <Pressable onPress={() => add(false)} style={({ pressed }) => [styles.row, pressed && { backgroundColor: '#ffffff14' }]}>
              <MaterialCommunityIcons name="plus" size={18} color={C.accent} />
              <Text style={styles.name}>New pattern</Text>
            </Pressable>
            <Pressable onPress={() => add(true)} style={({ pressed }) => [styles.row, pressed && { backgroundColor: '#ffffff14' }]}>
              <MaterialCommunityIcons name="content-duplicate" size={18} color={C.accent} />
              <Text style={styles.name}>Clone {cur?.name}</Text>
            </Pressable>
            <Text style={styles.foot}>Add patterns to the song on the Song tab.</Text>
          </View>
        </Pressable>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  btn: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 40, paddingLeft: 10, paddingRight: 4, borderRadius: 8, backgroundColor: C.raised },
  short: { fontSize: 15, fontWeight: '800' },
  btnSmall: { height: '100%', gap: 4, paddingLeft: 8, paddingRight: 0, borderRadius: 0 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  text: { color: C.text, fontSize: 13, fontWeight: '700', flexShrink: 1 },
  scrim: { flex: 1, backgroundColor: '#000a', justifyContent: 'center', padding: 24 },
  menu: { backgroundColor: C.panel, borderRadius: 14, padding: 8, borderWidth: 1, borderColor: C.line },
  title: { color: C.dim, fontSize: 12, fontWeight: '700', padding: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 12, borderRadius: 10 },
  swatch: { width: 18, height: 18, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  name: { color: C.text, fontSize: 15, fontWeight: '700' },
  desc: { color: C.dim, fontSize: 12 },
  input: { flex: 1, paddingVertical: 4, paddingHorizontal: 8, borderRadius: 6, backgroundColor: C.raised, borderWidth: 1, borderColor: C.accent },
  sep: { height: 1, backgroundColor: C.line, marginVertical: 4 },
  foot: { color: C.dim, fontSize: 11, padding: 10, textAlign: 'center' },
});
