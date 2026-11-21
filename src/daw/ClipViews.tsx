import React, { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

import { Daw, useEngineCacheVersion } from '../../modules/daw-engine';
import { AudioClip, EMPTY_PAD_COLOR, MidiClip, ticksToFrames } from './model';

const LANE_H = 60;

export function MidiPreview({ clip, width, color, drum, padColors, top = 8, h: hh }: { clip: MidiClip; width: number; color: string; drum: boolean; padColors?: (string | undefined)[]; top?: number; h?: number }) {
  if (!clip.notes.length) return null;
  const lo = drum ? 36 : Math.min(...clip.notes.map((n) => n.pitch));
  const hi = drum ? 51 : Math.max(...clip.notes.map((n) => n.pitch));
  const range = Math.max(1, hi - lo);
  const h = hh ?? LANE_H - 18;
  return (
    <>
      {clip.notes.slice(0, 300).map((n) => (
        <View
          key={n.id}
          style={{
            position: 'absolute',
            left: (n.tick / clip.length) * width,
            width: Math.max(2, (n.length / clip.length) * width - 1),
            top: top + (1 - (n.pitch - lo) / range) * (h - 4),
            height: 2,
            backgroundColor: drum ? (padColors?.[n.pitch - 36] ?? EMPTY_PAD_COLOR) : color,
            borderRadius: 1,
          }}
        />
      ))}
    </>
  );
}

export function AudioPreview({ clip, width, bpm, color }: { clip: AudioClip; width: number; bpm: number; color: string }) {
  const h = LANE_H - 14;
  const cols = Math.max(1, Math.min(2000, Math.round(width / 2)));
  const cacheVersion = useEngineCacheVersion();
  const d = useMemo(() => {
    const frames = ticksToFrames(clip.length, bpm, clip.sampleRate);
    const p = Daw.getAssetPeaks(clip.assetId, clip.offsetFrames, clip.offsetFrames + frames, cols);
    let path = '';
    for (let i = 0; i * 2 + 1 < p.length; i++) {
      const x = i * 2;
      path += `M${x} ${(h / 2 - p[i * 2 + 1] * h * 0.5).toFixed(1)}V${(h / 2 - p[i * 2] * h * 0.5 + 0.5).toFixed(1)}`;
    }
    return path;
  }, [clip.assetId, clip.offsetFrames, clip.length, clip.sampleRate, bpm, cols, h, cacheVersion]);
  return (
    <View style={{ position: 'absolute', top: 6, left: 0 }}>
      <Svg width={Math.max(1, width)} height={h}>
        <Path d={d} stroke={color} strokeWidth={1.5} />
      </Svg>
    </View>
  );
}

