#pragma once
// USB MIDI keyboards and pad controllers (Akai MPK mini and the like), read from the kernel's
// raw MIDI devices (/dev/snd/midiC*D*): no extra libraries needed on the handheld.
#include <string>
#include <vector>

struct App;

// port: which of the device's MIDI ports (0 = keys/pads/knobs; 1+ = e.g. the MPK mini IV's
// DAW / software-control port, where its transport buttons are). status 0xF0 = MMC (d1 = command).
// profile: which controller it came from (its own mapping): 0 any keyboard, 1 Akai MPK mini IV,
// 2 Midiplus Tiny+.
enum { PROFILE_GENERIC = 0, PROFILE_MPK = 1, PROFILE_TINY = 2, PROFILE_KBOARD = 3, PROFILE_LUMI = 4 };
struct MidiEvent { int status, d1, d2, port; int profile = PROFILE_GENERIC; };

class Midi {
public:
  void start();
  void stop();
  std::vector<MidiEvent> take();         // events since the last call (main thread)
  std::vector<std::string> devices();    // names of connected devices
  std::string lastMessage;
  // Pad lights on controllers that take them (Akai MPK mini IV): 16 pads (notes 36-51),
  // each (brightness << 8) | palette colour, 0 = off. Sent from the reader thread on change.
  void setPads(const int (&state)[16]);
  void setKeyColour(unsigned rgb);  // LUMI Keys: the track colour (its unlit keys glow dimly in it)
  void setKeys(const unsigned char (&vel)[128]);  // K-Board-C: each note's light (velocity, 0 = off)
  void setTempo(double bpm);   // sent as MIDI clock
  void setTransport(bool playing, bool recording, bool armed);  // MPK PLAY / REC lights (REC blinks)
  void setScreen(const std::string &l1, const std::string &l2, const std::string &l3, int colour);  // the MPK's screen
  std::string takePadNote();  // e.g. "switch the MPK to DAW mode", once
};

// Main loop: works out what the controller's pads should show (MPC style).
void updatePadLights(App &a, Midi &m);

// Main loop: plays notes, moves knobs.
void handleMidi(App &a, Midi &m);
extern unsigned midiActivity;  // SDL_GetTicks() of the last MIDI message (keys, knobs, pads)

// MPK SHIFT held: the pads are shortcuts; draw what they do (main loop, over everything).
bool midiShift();
void drawShiftHelp(const App &a, int W, int H);
int midiPanelTop();  // top edge of the MPK panel on screen (a large number when none is shown)  // also SHIFT held: the knobs' labelled functions

void midiLumiTest();  // LUMI Keys: light test keys with different velocities and channels for 10 s
