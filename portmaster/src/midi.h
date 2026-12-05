#pragma once
// USB MIDI keyboards and pad controllers (Akai MPK mini and the like), read from the kernel's
// raw MIDI devices (/dev/snd/midiC*D*): no extra libraries needed on the handheld.
#include <string>
#include <vector>

struct App;

struct MidiEvent { int status, d1, d2; };

class Midi {
public:
  void start();
  void stop();
  std::vector<MidiEvent> take();         // events since the last call (main thread)
  std::vector<std::string> devices();    // names of connected devices
  std::string lastMessage;
};

// Main loop: plays notes, moves knobs.
void handleMidi(App &a, Midi &m);
