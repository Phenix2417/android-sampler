# Groovebox

A music sequencer for Linux handhelds (built for the Anbernic RG CubeXX on Knulli). It is the
PortMaster version of the Android app in this repository and uses the same sound engine.

## Install

Copy `Groovebox.sh` and the `groovebox` folder into your ports folder
(`/userdata/roms/ports` on Knulli), or put `groovebox.zip` in `PortMaster/autoinstall` and open
PortMaster. Then start **Groovebox** from Ports.

## Your files

- Samples (WAV, MP3, FLAC, OGG): `ports/groovebox/samples` (folders are fine)
- SoundFonts (SF2, SF3): `ports/groovebox/soundfonts`
- Projects are saved automatically in `ports/groovebox/projects`

## Freesound

Sound page → **Find on Freesound…** searches freesound.org (over 700,000 Creative Commons
sounds) and puts the one you pick on the selected pad. It needs Wi-Fi and a free Freesound
API key: sign in at freesound.org, open freesound.org/apiv2/apply, create a key and type it on
the on-screen keyboard (or save it in `conf/freesound_key.txt`). Sounds are saved in
`samples/freesound`, and `samples/freesound/CREDITS.txt` lists who made each one: sounds
marked BY need that credit when you release music, BY-NC ones can't be used commercially.

## Buttons

| Button | Does |
|---|---|
| L1 / R1 | Previous / next page |
| START | Play / stop |
| SELECT + B | Stop and go back to the start |
| SELECT + X | Arm recording (then Play: count-in, then it records) |
| SELECT + L1 / R1 | Undo / redo |
| SELECT + ← / → | Previous / next track (any page) |
| SELECT + ↑ / ↓ | Previous / next pattern (any page) |
| SELECT + L2 / R2 | Tempo down / up |
| SELECT + Y | Metronome |
| SELECT + L3 | Tracks page: open the selected track to show all its bars (attached under it) / fold it |
| Left stick | Big moves (a beat, an octave, 5 rows); on Pads: velocity and track |
| Right stick | DJ filter on the selected track (springs back) |
| L3 / R3 | Record / tap tempo |
| MENU | Quick menu (save, undo, quit…) |

## MIDI keyboards

Plug a USB MIDI keyboard or pad controller (Akai MPK mini and others) into the USB-C port.
Keys play the selected track; pads on MIDI channel 10 play the selected drum track (notes 36–51 =
A01–A16); the mod wheel is the DJ filter; the 8 knobs set the mix (volume, pan, filter,
resonance, delay, reverb, master, tempo); with SHIFT held they do what the MPK's labels say:
arpeggiator division, swing, mode, octaves, latch, sync and gate, and BPM. SHIFT + Rec = quantize; a sustain pedal holds notes. Record with
SELECT + X or L3. Project page → MIDI keyboard shows what's connected and the last message.

On an Akai MPK mini IV the pads light up like an MPC: pads with a sound glow softly in the
track's colour, the selected pad brighter, and each pad flashes while its sound plays (also
during pattern playback). Empty pads stay dark. Lights need the MPK in DAW mode (press DAW).
MPK buttons: Play, Rec / Overdub, Loop (song loop), Undo (SHIFT + Undo = redo),
Tap tempo (SHIFT + Tap = metronome).
Hold TAP TEMPO + turn the wheel: tempo up / down by 1 BPM.
MPK data wheel: turn to move, click = A, hold + pad = shortcut (1 update, 2 save, 3 click,
4 count-in, 5/6 pattern, 7/8 track, 9 show bars, 10 mute, 11 solo, 12 snap, 13-16 pages).

## Stick lights

The rings around the sticks follow the music: the left ring runs with the beat (red while
recording), the right ring flashes on every hit of the selected track and shows the right-stick
filter. Turn them off or change their brightness on the Project page. Knulli's own light
settings come back when you quit.

The bar at the bottom of the screen shows what the buttons do on each page. The letters match
the CubeXX's buttons; if A/B and X/Y are the wrong way round on your device, turn on **Swap A/B
and X/Y** on the Project page.

## Credits

Inter font (SIL Open Font License), Material Design Icons (Apache 2.0), dr_libs and
stb_truetype / stb_vorbis (public domain), nlohmann/json (MIT).

Count-in voice: "Countdown 5-1" by jenni-nexus (freesound_community), trimmed.
