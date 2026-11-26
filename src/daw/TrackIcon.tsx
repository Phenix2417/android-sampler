import { MaterialCommunityIcons } from '@expo/vector-icons';
import { Image } from 'react-native';

import type { Track } from './model';
import { TYPE_ICON } from './trackIcons';

/** A track's instrument icon; a MIDI out track sending to an app shows that app's icon. */
export function TrackIcon({ track, size, color }: { track: Pick<Track, 'type' | 'midi'>; size: number; color: string }) {
  const app = track.type === 'midi' && track.midi?.device ? track.midi.icon : undefined;
  if (app) return <Image source={{ uri: app }} style={{ width: size, height: size, borderRadius: size * 0.22 }} />;
  return <MaterialCommunityIcons name={TYPE_ICON[track.type]} size={size} color={color} />;
}
