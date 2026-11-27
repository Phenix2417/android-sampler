import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { Daw, MidiInput } from '../../modules/daw-engine';
import { themed } from '../theme';
import { C } from '../ui';

const KIND_ICON: Record<string, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = { usb: 'usb', bluetooth: 'bluetooth', virtual: 'application', other: 'midi-port' };

/** MIDI controllers: which keyboards / pads play the app (USB, Bluetooth, other apps). */
export function MidiInSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [inputs, setInputs] = useState<MidiInput[]>([]);
  const [found, setFound] = useState<{ address: string; name: string }[] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const refresh = () => setInputs(Daw.midiInputs?.() ?? []);
  useEffect(() => {
    if (!open) return;
    refresh();
    const t = setInterval(refresh, 1500); // plugged in / out while open
    return () => clearInterval(t);
  }, [open]);
  const scan = async () => {
    if (!Daw.scanBluetoothMidi) return;
    setScanning(true);
    setNote(null);
    try {
      const r = await Daw.scanBluetoothMidi();
      setFound(r);
      if (!r.length) setNote('No Bluetooth MIDI devices found. Turn the device on (some need a button held to pair) and search again.');
    } catch (e) {
      setNote(String((e as Error)?.message ?? e));
    }
    setScanning(false);
  };
  const connect = async (address: string) => {
    if (!Daw.connectBluetoothMidi) return;
    setConnecting(address);
    const ok = await Daw.connectBluetoothMidi(address).catch(() => false);
    setConnecting(null);
    if (ok) {
      setFound((f) => f?.filter((d) => d.address !== address) ?? null);
      refresh();
    } else setNote('Could not connect. Make sure it is on and not connected to another phone.');
  };
  const supported = !!Daw.midiInputs;
  const row = (d: MidiInput) => (
    <View key={d.name} style={styles.row}>
      <MaterialCommunityIcons name={KIND_ICON[d.kind] ?? 'midi-port'} size={20} color={d.enabled ? C.accent : C.dim} />
      <Text style={styles.name} numberOfLines={1}>{d.kind === 'virtual' ? `${d.name} (on-screen keyboards…)` : d.name}</Text>
      <Switch
        value={d.enabled}
        onValueChange={(on) => {
          Daw.setMidiInputEnabled?.(d.name, on);
          refresh();
        }}
        trackColor={{ true: C.accent, false: C.raised }}
        accessibilityLabel={`Use ${d.name}`}
      />
    </View>
  );
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.scrim} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <View style={styles.head}>
            <MaterialCommunityIcons name="piano" size={20} color={C.accent} />
            <Text style={styles.title}>MIDI controllers</Text>
            <Pressable onPress={onClose} hitSlop={8} accessibilityLabel="Close">
              <MaterialCommunityIcons name="close" size={22} color={C.dim} />
            </Pressable>
          </View>
          <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 6 }}>
            {!supported ? (
              <Text style={styles.note}>MIDI controllers work in the installed app (APK) and in Chrome / Edge on a computer, not in Expo Go.</Text>
            ) : !inputs.some((d) => d.kind !== 'virtual') ? (
              <>
              <Text style={styles.note}>{Daw.scanBluetoothMidi ? 'No controller connected. Plug in a USB MIDI keyboard (with an OTG adapter if needed), or search for a Bluetooth one below.' : 'No controller connected. Plug in a USB MIDI keyboard; the browser may ask to allow MIDI.'}</Text>
              {inputs.map(row)}
              </>
            ) : (
              inputs.map(row)
            )}
            {Daw.scanBluetoothMidi ? (
              <>
                <View style={styles.btHead}>
                  <Text style={styles.label}>Bluetooth</Text>
                  <Pressable onPress={scan} disabled={scanning} style={({ pressed }) => [styles.scan, (pressed || scanning) && { opacity: 0.6 }]} accessibilityLabel="Search for Bluetooth MIDI">
                    {scanning ? <ActivityIndicator size="small" color={C.text} /> : <MaterialCommunityIcons name="bluetooth-connect" size={16} color={C.text} />}
                    <Text style={styles.scanText}>{scanning ? 'Searching…' : 'Search'}</Text>
                  </Pressable>
                </View>
                {(found ?? []).map((d) => (
                  <Pressable key={d.address} onPress={() => connect(d.address)} style={({ pressed }) => [styles.row, pressed && { opacity: 0.6 }]} accessibilityLabel={`Connect ${d.name}`}>
                    <MaterialCommunityIcons name="bluetooth" size={20} color={C.dim} />
                    <Text style={styles.name} numberOfLines={1}>{d.name}</Text>
                    {connecting === d.address ? <ActivityIndicator size="small" color={C.accent} /> : <Text style={styles.connect}>Connect</Text>}
                  </Pressable>
                ))}
              </>
            ) : null}
            {note ? <Text style={styles.note}>{note}</Text> : null}
            <Text style={styles.note}>Controllers play the selected track (drums: notes 36-51 are the pads), and are recorded while recording.</Text>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = themed(() => StyleSheet.create({
  scrim: { flex: 1, backgroundColor: '#0008', justifyContent: 'center', padding: 20 },
  sheet: { backgroundColor: C.panel, borderRadius: 14, padding: 14, gap: 10, maxHeight: '80%' },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flex: 1, color: C.text, fontSize: 16, fontWeight: '800' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, height: 48, borderRadius: 10, backgroundColor: C.raised },
  name: { flex: 1, color: C.text, fontSize: 14, fontWeight: '600' },
  btHead: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  label: { flex: 1, color: C.dim, fontSize: 12, fontWeight: '700' },
  scan: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, height: 32, borderRadius: 8, backgroundColor: C.raised },
  scanText: { color: C.text, fontSize: 13, fontWeight: '700' },
  connect: { color: C.accent, fontSize: 13, fontWeight: '700' },
  note: { color: C.dim, fontSize: 12, lineHeight: 17 },
}));
