import { NativeModule, requireNativeView, requireOptionalNativeModule } from 'expo';
import { createElement, type ComponentType } from 'react';

import { padPalette } from './padLights';

import { EngineHost as GoEngineHost } from './go/EngineHost';
import { GoDaw, useEngineCacheVersion as useGoCacheVersion } from './go/GoDaw';
import { GoKeyboard, GoPadGrid } from './go/views';
import type { DawApi, KeyboardProps, PadGridProps } from './types';

export * from './types';

declare class DawEngineModule extends NativeModule<{}> {}

const native = requireOptionalNativeModule<DawEngineModule & DawApi>('DawEngine');

/**
 * true inside Expo Go, where the custom native engine isn't available: the app then runs the
 * Web Audio engine in a hidden WebView (higher latency, no phone-audio capture).
 */
export const IS_EXPO_GO = !native;

export const Daw: DawApi = native ?? GoDaw;

/** Native 4x4 pads (touch → sound in native code). Plain-View fallback in Expo Go. */
const NativePadGrid = native ? requireNativeView<PadGridProps & { palette: string[] }>('DawEngine', 'PadGridView') : null;
export const PadGrid: ComponentType<PadGridProps> = NativePadGrid
  ? (p: PadGridProps) => createElement(NativePadGrid, { ...p, palette: padPalette() }) // the current theme's colours
  : GoPadGrid;

/** Native piano keyboard (touch → sound in native code). Plain-View fallback in Expo Go. */
export const Keyboard: ComponentType<KeyboardProps> = native ? requireNativeView<KeyboardProps>('DawEngine', 'KeyboardView') : GoKeyboard;

/** Mount once at the app root. Hosts the WebView engine in Expo Go; renders nothing otherwise. */
export const EngineHost: ComponentType = native ? () => null : GoEngineHost;

/** Changes when asynchronously-fetched engine data (waveform peaks) arrives — Expo Go only. */
export const useEngineCacheVersion: () => number = native ? () => 0 : useGoCacheVersion;
