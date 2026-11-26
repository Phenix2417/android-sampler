import type { MaterialCommunityIcons } from '@expo/vector-icons';
import type React from 'react';

import type { TrackType } from './model';

/** Each kind of track's instrument icon (track headers, track menu, mixer strips). */
export const TYPE_ICON: Record<TrackType, React.ComponentProps<typeof MaterialCommunityIcons>['name']> = {
  drum: 'grid',
  sampler: 'content-cut',
  synth: 'sine-wave',
  audio: 'microphone',
  midi: 'midi-port',
  soundfont: 'piano',
};
