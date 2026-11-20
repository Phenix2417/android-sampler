import { NativeModule, requireNativeModule, requireNativeView } from 'expo';
import type { ViewProps } from 'react-native';

export type EngineInfo = {
  running: boolean;
  sampleRate: number;
  framesPerBurst: number;
  bufferSizeFrames: number;
  api: 'AAudio' | 'OpenSL ES';
  exclusive: boolean;
  /** Estimated time from the audio callback to the speaker, in ms (-1 if unknown). */
  outputLatencyMs: number;
  xruns: number;
  activeVoices: number;
};

export type LoadResult = { frames: number; sampleRate: number; durationMs: number };

declare class SamplerEngineModule extends NativeModule<{}> {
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
  setPadParams(pad: number, gain: number, pitchSemitones: number, gate: boolean, mono: boolean): void;
  stopAll(): void;
}

export const Sampler = requireNativeModule<SamplerEngineModule>('SamplerEngine');

export type PadGridProps = ViewProps & {
  /** 16 labels, index = pad (0 = bottom-left). Empty string = empty pad. */
  labels: string[];
  selectedPad?: number;
  haptics?: boolean;
  onPadDown?: (event: { nativeEvent: { pad: number } }) => void;
};

/** Native 4x4 pad grid. Touches trigger audio in native code without going through JS. */
export const PadGrid = requireNativeView<PadGridProps>('SamplerEngine');
