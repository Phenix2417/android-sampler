import type { SamplerApi } from '../modules/sampler-engine';

export type Slice = { start: number; end: number };

/** Marker list (slice start frames, first is 0) -> slices covering the whole sample. */
export function slicesFromMarkers(markers: number[], frames: number): Slice[] {
  const sorted = [...new Set(markers.map((m) => Math.round(m)))].filter((m) => m >= 0 && m < frames).sort((a, b) => a - b);
  if (sorted[0] !== 0) sorted.unshift(0);
  return sorted.map((start, i) => ({ start, end: i + 1 < sorted.length ? sorted[i + 1] : frames }));
}

/** MPC "Regions": n equal slices. */
export function equalMarkers(frames: number, n: number): number[] {
  return Array.from({ length: n }, (_, i) => Math.round((frames * i) / n));
}

/**
 * MPC "Threshold" style transient detection on the amplitude envelope.
 * sensitivity 0-100: higher finds more (quieter / less sudden) hits.
 */
export function detectTransients(
  engine: SamplerApi,
  pad: number,
  frames: number,
  sampleRate: number,
  sensitivity: number,
): number[] {
  const hop = Math.max(64, Math.round(sampleRate * 0.005)); // ~5 ms resolution
  const buckets = Math.min(200_000, Math.ceil(frames / hop));
  const peaks = engine.getPeaks(pad, 0, frames, buckets);
  const env = new Float32Array(buckets);
  let max = 0;
  for (let i = 0; i < buckets; i++) {
    env[i] = Math.max(-peaks[i * 2], peaks[i * 2 + 1]);
    max = Math.max(max, env[i]);
  }
  if (max === 0) return [0];

  const s = Math.max(0, Math.min(100, sensitivity)) / 100;
  const riseRatio = 1.4 + (1 - s) * 4; // how much louder than just before
  const floor = max * (0.015 + (1 - s) * 0.25); // ignore hits quieter than this
  const minGap = Math.round((sampleRate * 0.06) / (frames / buckets)); // 60 ms between hits
  const lookBack = 6;

  const markers = [0];
  let last = -minGap;
  for (let i = 1; i < buckets; i++) {
    if (env[i] < floor || i - last < minGap) continue;
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - lookBack); j < i; j++) {
      sum += env[j];
      n++;
    }
    const before = sum / Math.max(1, n);
    if (env[i] > before * riseRatio + 1e-4) {
      // Start the slice just before the rise so the attack isn't clipped.
      const frame = Math.max(0, Math.round(((i - 1) * frames) / buckets));
      if (frame > 0) markers.push(frame);
      last = i;
    }
  }
  return markers;
}
