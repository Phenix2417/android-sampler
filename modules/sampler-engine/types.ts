import type { ViewProps } from 'react-native';

export type EngineInfo = {
  running: boolean;
  sampleRate: number;
  framesPerBurst: number;
  bufferSizeFrames: number;
  api: 'AAudio' | 'OpenSL ES' | 'Web Audio';
  exclusive: boolean;
  /** Estimated time from the audio callback to the speaker, in ms (-1 if unknown). */
  outputLatencyMs: number;
  xruns: number;
  activeVoices: number;
};

export type LoadResult = { frames: number; sampleRate: number; durationMs: number };

export interface SamplerApi {
  start(): Promise<EngineInfo>;
  stop(): Promise<void>;
  getInfo(): EngineInfo;
  /** Loads a synthesised starter kit onto pads 0-7 and returns the sound names. */
  loadDefaultKit(): Promise<string[]>;
  /** Decodes a file:// or content:// URI fully into memory and assigns it to a pad (0-15). */
  loadSample(pad: number, uri: string): Promise<LoadResult>;
  clearPad(pad: number): void;
  /** JS-side trigger. The on-screen <PadGrid> does NOT use this; it triggers natively. */
  trigger(pad: number, velocity: number): void;
  release(pad: number): void;
  /** endFrame -1 = to the end of the sample. */
  setPadParams(
    pad: number,
    gain: number,
    pitchSemitones: number,
    gate: boolean,
    mono: boolean,
    startFrame: number,
    endFrame: number,
  ): void;
  stopAll(): void;

  // ---- sample editing ----
  /** frames = 0 when the pad is empty. */
  getSampleInfo(pad: number): { frames: number; sampleRate: number };
  /** `buckets` (min, max) pairs of the mono mix over [startFrame, endFrame), flattened. */
  getPeaks(pad: number, startFrame: number, endFrame: number, buckets: number): number[];
  /** Plays part of a pad's sample regardless of the pad's own start/end. */
  previewRegion(pad: number, startFrame: number, endFrame: number): void;
  /** dstPad plays the same audio as srcPad, without copying it. */
  copyPad(srcPad: number, dstPad: number): void;
}

export type PadGridProps = ViewProps & {
  /** 16 labels, index = pad (0 = bottom-left). Empty string = empty pad. */
  labels: string[];
  selectedPad?: number;
  haptics?: boolean;
  onPadDown?: (event: { nativeEvent: { pad: number } }) => void;
};

