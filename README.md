# Sampler (Expo + native audio engine)

A 16-pad sampler built with Expo. The audio engine and the pads run natively, so the timing-critical path is identical to a native Android app.

## Why it performs like native

```
finger → Android MotionEvent → PadGridView.onTouchEvent (Kotlin, UI thread)
       → JNI noteOn → lock-free queue → Oboe audio callback (C++, real-time thread) → speaker
```

JavaScript is **not** on that path. React only draws the settings panel. It gets an `onPadDown` event *after* the sound has already been triggered.

| Piece | Where it runs |
|---|---|
| Audio output | C++ / Oboe: AAudio, `LowLatency`, `Exclusive` (MMAP where supported), float, device-native sample rate |
| Buffer size | Starts at the smallest size; `oboe::LatencyTuner` grows it only if underruns actually happen |
| Mixing / resampling / pitch | C++, 48 voices, linear interpolation, no locks/allocations/JNI on the audio thread |
| Thread hand-off | Bounded lock-free MPMC queue (commands in, used buffers out for freeing off the audio thread) |
| Pads (draw + multitouch) | Native Kotlin view: `modules/sampler-engine/android/.../PadGridView.kt` |
| Waveform peaks | C++ reads the same immutable audio buffer the audio thread plays (no copy, no locks on the audio thread) |
| Chop slices | Pads share one refcounted buffer, freed off the audio thread when the last pad/voice lets go |
| Decoding | `MediaExtractor`/`MediaCodec`, fully preloaded to RAM (WAV, MP3, AAC, FLAC, OGG, Opus…) |
| Route changes | Headphones/Bluetooth disconnects reopen the stream automatically |
| Background | Stream stops when the app is backgrounded and restarts in the foreground |

The C++ is built with `-O3` in debug builds too, so dev builds sound like release builds. The UI still has more lag in debug; for real latency tests use a release build.

## Build and run

You need Android Studio (SDK + NDK 27) and a real device. Emulators have poor audio latency.

```bash
npm install
npx expo prebuild --platform android
npx expo run:android --variant release   # the real-performance build
# or, for development:
npx expo run:android
```

Expo Go **won't work** because the app contains custom native code. Use a dev build (`expo-dev-client` is included) or EAS Build: `eas build -p android`.

## Web preview (no APK needed)

`npx expo start --web`, or `npx expo export --platform web` for a static build. On web, `modules/sampler-engine/index.web.ts` swaps in a Web Audio stand-in (`web/WebEngine.tsx`) with the same API and an HTML pad grid. Use it to try the layout and controls. Timing comes from the browser, so it says nothing about the native app's latency.

## Using it

- Pads 1–8 load with a synthesised starter kit (kick, snare, hats, clap, toms, rim).
- Tap a pad to select it, then **Load sample** to assign any audio file.
- Per pad: level, tune (±24 semitones), one-shot / gate mode, choke on/off.
- **Edit / Chop** opens the sample editor (MPC-style):
  - Waveform with zoom and scroll. Tap to play from that point, drag a marker to move it.
  - **Chop:** auto-chop by **Threshold** (transient detection with a sensitivity setting) or into **Regions** (2/4/8/16 equal slices), or by hand with **Split at cursor** / **Delete marker**. Tap a slice to hear it.
  - **Assign slices → pads**: every slice becomes a pad. The pads share one copy of the audio, so chopping uses no extra memory.
  - **Trim:** drag start and end points for the pad.
- The status line shows the API, sharing mode, sample rate, buffer/burst size, estimated output latency and xrun count.

## JS API (`modules/sampler-engine`)

```ts
import { Sampler, PadGrid } from './modules/sampler-engine';
await Sampler.start();
await Sampler.loadSample(pad, uri);
Sampler.setPadParams(pad, gain, semitones, gate, choke);
Sampler.trigger(pad, velocity);   // JS-side trigger (e.g. MIDI); on-screen pads don't need it
```

## Limits / next steps

- Samples are capped at 60 s each and live in RAM (about 23 MB per minute of stereo audio).
- Velocity is fixed at full level (like MPC "Full Level"). Phone touchscreens don't report reliable pressure.
- A sequencer should run its clock **in C++** inside the audio callback. JS timers would add jitter.
