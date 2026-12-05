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

## Buttons

| Button | Does |
|---|---|
| L1 / R1 | Previous / next page |
| START | Play / stop |
| SELECT + B | Stop and go back to the start |
| SELECT + X | Record (play the Pads page) |
| SELECT + L1 / R1 | Undo / redo |
| SELECT + ← / → | Previous / next track |
| SELECT + ↑ / ↓ | Tempo |
| SELECT + L2 / R2 | Previous / next pattern |
| SELECT + Y | Metronome |
| MENU | Save and quit |

The bar at the bottom of the screen shows what the buttons do on each page. If A and B are
the wrong way round on your device, turn on **Swap A and B** on the Project page.

## Credits

Inter font (SIL Open Font License), Material Design Icons (Apache 2.0), dr_libs and
stb_truetype / stb_vorbis (public domain), nlohmann/json (MIT).
