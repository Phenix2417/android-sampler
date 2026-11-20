# Mobile DAW (Expo + native audio engine)

A mobile DAW with a linear timeline, built with Expo. Instruments are plugins; the MPC-style sampler is one of them. The sequencer, instruments, effects and recording all run in a native C++ engine (Oboe), so timing is the same as a native Android app.

## Features

- **Arrange**: tracks on a timeline with clips. Double-tap a lane for a new clip. Drag clips to move them (between tracks too), drag the right edge to resize, and tap a selected clip to edit it. Duplicate, split at the playhead, loop a clip, delete. On the ruler, tap to set the playhead or drag the loop ends.
- **Piano roll**: 1/4–1/32 grid, add/move/resize/delete notes, velocity, quantize, clip length. Drum tracks show one row per pad.
- **Mixer**: volume, pan, mute and solo per track, plus a master fader. Each track has a filter (LP/HP/BP), a tempo-synced ping-pong delay and a reverb.
- **Instruments**
  - **Sampler**: 16 pads (MIDI notes 36–51), a starter kit, sample loading, and a waveform editor with chop (threshold / regions / manual → assign to pads) and trim.
  - **Synth**: polyphonic subtractive synth with 2 band-limited oscillators, a resonant low-pass with its own envelope, an amp envelope, and presets.
  - **Audio tracks**: record from the mic (with latency compensation) or import a file.
- **Transport**: play/stop, record, loop, metronome, tempo (drag the BPM value), undo/redo.
- **Recording**: press ● and play the pads or keys. Notes go into a new clip on that track, quantized to 1/16. Armed audio tracks record the mic at the same time.

## Why it performs like native

```
finger → PadGridView / KeyboardView (Kotlin) → JNI → lock-free queue → audio thread (C++) → speaker
```

| Piece | Where it runs |
|---|---|
| Output | Oboe/AAudio: low-latency, exclusive (MMAP where supported), float, native sample rate; `LatencyTuner` grows the buffer only if it underruns |
| Sequencer | C++ audio callback, sample-accurate note events, loop wrap inside the buffer |
| Instruments / FX / mixer | C++ (`SamplerInstrument`, `SynthInstrument`, `Effects.h`), no locks or allocations on the audio thread |
| Arrangement updates | JS sends a flat number array (`src/daw/serialize.ts`); C++ parses it into an immutable `Song` snapshot that the audio thread swaps in atomically and frees on a control thread |
| Pads and keyboard | Native views, so touch → sound never goes through JS |
| Mic recording | Oboe input stream → SPSC ring → drain thread; the take is shifted by input + output latency |

React only draws the UI. It learns the playhead position by polling once per animation frame.

## Build and run

GitHub Actions builds a release APK when started by hand (**Actions → Build APK → Run workflow**) and publishes it under **Releases**. To build locally (Android Studio, SDK + NDK 27):

```bash
npm install
npx expo prebuild --platform android
npx expo run:android --variant release
```

Expo Go won't work because the app contains custom native code.

## Run in Expo Go

Expo Go can't load the custom native engine, so the app detects that and switches to **Expo Go mode**. The same Web Audio engine as the web preview runs in a hidden WebView (`modules/daw-engine/go/`), with React Native pads and keys. Everything works except phone-audio capture; latency is roughly 40–80 ms instead of native.

### Hosted on Expo (no dev server)

Every push to `main` publishes the app to Expo's servers with EAS Update (`.github/workflows/expo-go-update.yml`, about 2 minutes, no APK build). It's published with runtime version `exposdk:<SDK>` (`runtimeVersion.policy: "sdkVersion"`), the only kind Expo Go opens.

One-time setup:
1. Create a free account at expo.dev, then **Account settings → Access tokens → Create token**.
2. In GitHub: **Settings → Secrets and variables → Actions → New repository secret**, name `EXPO_TOKEN`, and paste the token.
3. Run **Actions → Publish to Expo Go → Run workflow** (or push to `main`).
4. Sign in to **Expo Go** with the same Expo account (projects are private).
5. Open the run's summary for the `exp://u.expo.dev/…` link and QR code. The "always the latest" link stays the same, so bookmark it.

The installed APK is unaffected: `updates.enabled` is `false`, so it never downloads updates.

### Dev server (optional)

`npm run go` (or `npm run go:tunnel`) and scan the QR code with Expo Go.

After changing `modules/daw-engine/web/*`, run `npm run build:go-engine` to rebuild the WebView bundle.

## Web preview

`npx expo start --web`, or `npx expo export --platform web` then `python3 scripts/build_web_preview.py dist preview.html` for a single file locked to a Pixel 10a screen (412 × 923 dp; on smaller windows the screen shrinks to the window rather than being scaled, so touch positions stay correct). On web, `modules/daw-engine/index.web.ts` swaps in a Web Audio engine with the same API (`web/WebDaw.ts`, look-ahead scheduler) and HTML pads/keys. It's for trying the UI; timing comes from the browser.

## Layout

```
modules/daw-engine/
  android/src/main/cpp/   DawEngine, Song, SamplerInstrument, SynthInstrument, Effects, jni_bridge
  android/src/main/java/  DawEngineModule (Expo module), PadGridView, KeyboardView, AudioDecoder
  web/                    WebDaw (Web Audio engine), views (pads/keys), kit
  types.ts                shared DawApi
src/daw/                  model, store (undo/redo, engine sync), Transport, Arrange, PianoRoll, Mixer, Instrument
src/                      SampleEditor, Waveform, chop, ui
```

## Limits / next steps

- Projects aren't saved yet. Closing the app loses the session.
- 4/4 only, one tempo per song, and up to 16 tracks.
- Audio clips play at their recorded speed (no time-stretch when the tempo changes).
- Sample loads aren't part of undo (pad settings are).
