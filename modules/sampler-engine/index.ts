import { NativeModule, requireNativeModule, requireNativeView } from 'expo';

import type { PadGridProps, SamplerApi } from './types';

export * from './types';

declare class SamplerEngineModule extends NativeModule<{}> {}

export const Sampler = requireNativeModule<SamplerEngineModule & SamplerApi>('SamplerEngine');

/** Native 4x4 pad grid. Touches trigger audio in native code without going through JS. */
export const PadGrid = requireNativeView<PadGridProps>('SamplerEngine');
