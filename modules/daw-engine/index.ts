import { NativeModule, requireNativeModule, requireNativeView } from 'expo';

import type { DawApi, KeyboardProps, PadGridProps } from './types';

export * from './types';

declare class DawEngineModule extends NativeModule<{}> {}

export const Daw = requireNativeModule<DawEngineModule & DawApi>('DawEngine');

/** Native 4x4 pads. Touches trigger the track's sampler in native code, without JS. */
export const PadGrid = requireNativeView<PadGridProps>('DawEngine', 'PadGridView');

/** Native piano keyboard. Touches trigger the track's instrument in native code, without JS. */
export const Keyboard = requireNativeView<KeyboardProps>('DawEngine', 'KeyboardView');
