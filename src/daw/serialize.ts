import type { Project } from './model';
import { activePattern, audioClips, channelClips, patternLoop, songLength, TYPE_CODE } from './model';

/**
 * Flattens the project into the number array both engines parse (Song.h / WebDaw.ts):
 *
 *   [3, bpm, loopOn, loopStart, loopEnd, masterVolume, numTracks,
 *    per track: slot, type, volume, pan, mute, solo,
 *               filterOn, filterType, cutoff, resonance,
 *               delayOn, delayBeats, delayFeedback, delayMix,
 *               reverbOn, reverbSize, reverbMix,
 *               numClips,
 *      per clip: start, length, kind,
 *        kind 0 (midi):  numNotes, per note: tick (in clip), length, pitch, velocity 0..1, pan -1..1, cents,
 *                        release 0..1, modX 0..1, modY 0..1   (version 3)
 *        kind 1 (audio): assetId, offsetFrames ]
 */
export function serialize(p: Project): number[] {
  // Pattern mode loops the current pattern; song mode plays the patterns in order (looping the
  // whole song when loop is on).
  const pat = activePattern(p);
  const sel = pat ? patternLoop(pat) : { start: 0, end: 1 };
  // Pattern mode always loops: the selection when loop is on, otherwise the whole pattern.
  const loop = p.songMode ? [p.loopOn ? 1 : 0, 0, Math.max(1, songLength(p))] : p.loopOn ? [1, sel.start, sel.end] : [1, 0, pat?.length ?? 1];
  const out: number[] = [3, p.bpm, loop[0], loop[1], loop[2], p.masterVolume, p.tracks.length];
  for (const t of p.tracks) {
    const f = t.fx;
    out.push(
      t.slot, TYPE_CODE[t.type], t.volume, t.pan, t.mute ? 1 : 0, t.solo ? 1 : 0,
      f.filterOn ? 1 : 0, f.filterType, f.cutoff, f.resonance,
      f.delayOn ? 1 : 0, f.delayBeats, f.delayFeedback, f.delayMix,
      f.reverbOn ? 1 : 0, f.reverbSize, f.reverbMix,
    );
    const clips = t.type === 'audio' ? audioClips(p, t) : channelClips(p, t);
    out.push(clips.length);
    for (const c of clips) {
      out.push(c.start, c.length);
      if (c.kind === 'midi') {
        out.push(0, c.notes.length);
        for (const n of c.notes) out.push(n.tick, n.length, n.pitch, n.vel, n.pan ?? 0, n.cents ?? 0, n.rel ?? 0.5, n.modx ?? 0.5, n.mody ?? 0);
      } else {
        out.push(1, c.assetId, c.offsetFrames);
      }
    }
  }
  return out;
}
