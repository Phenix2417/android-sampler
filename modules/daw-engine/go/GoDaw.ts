// Expo Go stand-in for the native engine: forwards every DawApi call to the Web Audio engine that
// runs inside a hidden WebView (see EngineHost.tsx / bridgeEntry.ts). Synchronous getters are
// answered from caches that the WebView keeps fresh; a cache miss returns an empty value, fetches in
// the background and then notifies subscribers (useEngineCacheVersion) so the UI redraws.
import { File } from 'expo-file-system';
import { readAsStringAsync } from 'expo-file-system/legacy';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { useEffect, useState } from 'react';

import type { AssetInfo, DawApi, EngineInfo, LoadResult, RecordResult, RecordSource, TransportState } from '../types';

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void };

let send: ((js: string) => void) | null = null;
let ready = false;
const queue: string[] = [];
const pending = new Map<number, Pending>();
let nextId = 1;

let sounding: Record<number, number[]> = {};
let transport: TransportState = { playing: false, recording: false, tick: 0 };
let info: EngineInfo = {
  running: false, sampleRate: 0, framesPerBurst: 128, bufferSizeFrames: 0, api: 'Web Audio',
  exclusive: false, outputLatencyMs: -1, xruns: 0, activeVoices: 0,
};

// ---- cache of synchronous reads ----
const cache = new Map<string, unknown>();
const inflight = new Set<string>();
const listeners = new Set<() => void>();
let cacheVersion = 0;
function bump() {
  cacheVersion++;
  listeners.forEach((l) => l());
}
// Invalidated entries are kept as "stale" and returned until the fresh value arrives, so the
// screen keeps showing the old waveform / sample info instead of flashing empty.
const stale = new Map<string, unknown>();
let gen = 0; // results of reads started before an invalidation go to `stale` only
function invalidate(match?: string | ((k: string) => boolean)) {
  gen++;
  const hit = (k: string) => !match || (typeof match === 'string' ? k.startsWith(match) : match(k));
  for (const k of [...cache.keys()]) {
    if (!hit(k)) continue;
    stale.set(k, cache.get(k));
    cache.delete(k);
  }
  while (stale.size > 400) stale.delete(stale.keys().next().value as string);
  inflight.clear();
  bump();
}
/** Only one pad's data changed (copy / clear). */
const invalidatePad = (slot: number, pad: number) =>
  invalidate((k) => k === `s${slot}:info:${pad}` || k.startsWith(`s${slot}:peaks:${pad}:`));

/** Re-render when cached engine data (waveform peaks, sample info) arrives. */
export function useEngineCacheVersion(): number {
  const [v, setV] = useState(cacheVersion);
  useEffect(() => {
    const l = () => setV(cacheVersion);
    listeners.add(l);
    l(); // catch a change that came between the first render and now
    return () => {
      listeners.delete(l);
    };
  }, []);
  return v;
}

// ---- transport to the WebView ----
function dispatch(js: string) {
  if (send && ready) send(js);
  else queue.push(js);
}
function call<T>(m: keyof DawApi, ...a: unknown[]): Promise<T> {
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    dispatch(`window.__daw && window.__daw(${JSON.stringify({ id, m, a })});true;`);
  });
}
const fire = (m: keyof DawApi, ...a: unknown[]) => {
  call(m, ...a).catch(() => {});
};
function cached<T>(key: string, empty: T, m: keyof DawApi, ...a: unknown[]): T {
  if (cache.has(key)) return cache.get(key) as T;
  if (!inflight.has(key)) {
    inflight.add(key);
    const g0 = gen;
    call<T>(m, ...a)
      .then((r) => {
        if (g0 !== gen) return; // invalidated meanwhile: a newer read will fetch it
        stale.delete(key);
        cache.set(key, r);
        if (cache.size > 400) cache.delete(cache.keys().next().value as string);
        bump();
      })
      .catch(() => {})
      .finally(() => {
        if (g0 === gen) inflight.delete(key);
      });
  }
  return stale.has(key) ? (stale.get(key) as T) : empty;
}

/** Called by EngineHost. */
export const goBridge = {
  attach(fn: (js: string) => void) {
    send = fn;
  },
  detach() {
    send = null;
    ready = false;
  },
  receive(raw: string) {
    let msg: { id?: number; r?: unknown; e?: string; ev?: string; d?: unknown };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.ev === 'ready') {
      ready = true;
      queue.splice(0).forEach((js) => send?.(js));
      invalidate();
      return;
    }
    if (msg.ev === 'transport') {
      transport = msg.d as TransportState;
      return;
    }
    if (msg.ev === 'sounding') {
      sounding = msg.d as Record<number, number[]>;
      return;
    }
    if (msg.ev === 'info') {
      info = msg.d as EngineInfo;
      return;
    }
    if (msg.id !== undefined) {
      const p = pending.get(msg.id);
      if (!p) return;
      pending.delete(msg.id);
      if (msg.e !== undefined) p.reject(new Error(msg.e));
      else p.resolve(msg.r);
    }
  },
};

const MIME: Record<string, string> = {
  wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac',
  ogg: 'audio/ogg', opus: 'audio/ogg', webm: 'audio/webm', aif: 'audio/aiff', aiff: 'audio/aiff',
};

function blobToDataUri(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error('FileReader failed'));
    r.readAsDataURL(blob);
  });
}

/**
 * file:// and content:// can't be fetched inside the WebView, so ship the bytes as a data URI.
 * Expo Go restricts which paths expo-file-system may read (the document picker's cache isn't one
 * of them), so try the new File API, then React Native's own fetch, then the legacy API.
 */
/**
 * Sends a local file to the WebView in base64 chunks and returns a blob: URL usable there.
 * Only one chunk is ever in JS memory, so long samples (tens of MB) don't run out of memory.
 */
const CHUNK = 512 * 1024;
let uploadId = 1;
async function toWebViewUrl(uri: string): Promise<string> {
  if (uri.startsWith('data:') || uri.startsWith('http')) return uri;
  const ext = (uri.split('?')[0].split('.').pop() ?? '').toLowerCase();
  const mime = MIME[ext] ?? 'application/octet-stream';
  let blob: Blob;
  try {
    blob = await (await fetch(uri)).blob();
  } catch {
    return toDataUri(uri); // older paths for anything fetch can't open
  }
  if (!blob.size) return toDataUri(uri);
  const id = uploadId++;
  for (let at = 0; at < blob.size; at += CHUNK) {
    const part = await blobToDataUri(blob.slice(at, Math.min(blob.size, at + CHUNK)));
    await call('__upChunk' as keyof DawApi, id, part.slice(part.indexOf(',') + 1));
  }
  return call<string>('__upEnd' as keyof DawApi, id, mime);
}

async function toDataUri(uri: string): Promise<string> {
  if (uri.startsWith('data:') || uri.startsWith('http')) return uri;
  const ext = (uri.split('?')[0].split('.').pop() ?? '').toLowerCase();
  const mime = MIME[ext] ?? 'application/octet-stream';
  const errors: string[] = [];
  try {
    const b64 = await new File(uri).base64();
    if (b64) return `data:${mime};base64,${b64}`;
  } catch (e) {
    errors.push(String(e));
  }
  try {
    const res = await fetch(uri);
    const dataUri = await blobToDataUri(await res.blob());
    const comma = dataUri.indexOf(',');
    if (comma > 0 && dataUri.length > comma + 1) return `data:${mime};base64,${dataUri.slice(comma + 1)}`;
  } catch (e) {
    errors.push(String(e));
  }
  try {
    return `data:${mime};base64,${await readAsStringAsync(uri, { encoding: 'base64' })}`;
  } catch (e) {
    errors.push(String(e));
  }
  throw new Error(`Could not read the file in Expo Go.\n${errors.join('\n')}`);
}

export const GoDaw: DawApi = {
  async start() {
    await call('start');
    return info;
  },
  getInfo: () => info,

  setSong: (data) => fire('setSong', data),
  setTrackInstrument(slot, type) {
    fire('setTrackInstrument', slot, type);
    invalidate(`s${slot}:`);
  },
  setSynthParams: (slot, values) => fire('setSynthParams', slot, values),

  async loadDefaultKit(slot) {
    const r = await call<string[]>('loadDefaultKit', slot);
    invalidate(`s${slot}:`);
    return r;
  },
  async loadSoundFont(slot, uri) {
    const r = await call<{ presets: { bank: number; program: number; name: string }[] }>('loadSoundFont', slot, await toWebViewUrl(uri));
    return { presets: r.presets, uri };
  },
  setSoundFontPreset: (slot, index) => fire('setSoundFontPreset', slot, index),
  async loadSample(slot, pad, uri) {
    const url = await toWebViewUrl(uri);
    const r = await call<LoadResult>('loadSample', slot, pad, url);
    invalidate(`s${slot}:`);
    return r;
  },
  clearPad(slot, pad) {
    fire('clearPad', slot, pad);
    invalidatePad(slot, pad);
  },
  copyPad(slot, src, dst) {
    fire('copyPad', slot, src, dst);
    invalidatePad(slot, dst);
  },
  setPadParams: (...a) => fire('setPadParams', ...a),
  setPadTimeLock: (...a) => fire('setPadTimeLock', ...a),
  previewRegion: (...a) => fire('previewRegion', ...a),
  getSampleInfo: (slot, pad) => cached(`s${slot}:info:${pad}`, { frames: 0, sampleRate: 0 }, 'getSampleInfo', slot, pad),
  getPeaks: (slot, pad, start, end, buckets) =>
    cached(`s${slot}:peaks:${pad}:${Math.round(start)}:${Math.round(end)}:${buckets}`, [] as number[], 'getPeaks', slot, pad, start, end, buckets),

  noteOn: (...a) => fire('noteOn', ...a),
  noteOff: (...a) => fire('noteOff', ...a),
  previewNote: (...a) => fire('previewNote', ...a),
  allNotesOff: () => fire('allNotesOff'),

  soundingNotes: (slot) => sounding[slot] ?? [],
  play: () => fire('play'),
  stop: () => fire('stop'),
  setPosition: (tick) => fire('setPosition', tick),
  setMetronome: (on) => fire('setMetronome', on),
  getTransport: () => transport,

  async requestMicPermission() {
    const p = await requestRecordingPermissionsAsync();
    if (!p.granted) return { granted: false };
    return call<{ granted: boolean }>('requestMicPermission');
  },
  async requestPhoneAudio() {
    return { granted: false, reason: 'Recording phone audio needs the installed app (APK); Expo Go can only record the microphone.' };
  },
  startRecording: (source: RecordSource) => call<void>('startRecording', source === 'phone' ? 'mic' : source),
  async stopRecording() {
    const r = await call<RecordResult>('stopRecording');
    invalidate('a');
    return r;
  },

  async importAudio(uri) {
    const r = await call<AssetInfo>('importAudio', await toWebViewUrl(uri));
    invalidate('a');
    return r;
  },
  getAssetPeaks: (id, start, end, buckets) =>
    cached(`a${id}:${Math.round(start)}:${Math.round(end)}:${buckets}`, [] as number[], 'getAssetPeaks', id, start, end, buckets),
};
