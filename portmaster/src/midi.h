#pragma once
// USB MIDI keyboards and pad controllers (Akai MPK mini and the like), read from the kernel's
// raw MIDI devices (/dev/snd/midiC*D*): no extra libraries needed on the handheld.
#include <string>
#include <vector>

struct App;

// port: which of the device's MIDI ports (0 = keys/pads/knobs; 1+ = e.g. the MPK mini IV's
// DAW / software-control port, where its transport buttons are). status 0xF0 = MMC (d1 = command).
struct MidiEvent { int status, d1, d2, port; };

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
