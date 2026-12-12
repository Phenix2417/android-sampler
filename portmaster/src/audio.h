#pragma once
// Keeps the sound engine in step with the project, and plays notes live.
#include <atomic>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "model.h"

struct SampleInfo { long long frames = 0; int sampleRate = 48000; };

class Audio {
public:
  bool start();
  void shutdown();
  // Sends what changed since the last call.
  void sync(Project &p);

  // Live playing (buttons). Melodic tracks go through the track's keys (chord, arp).
  void padDown(const Track &t, int pad, float vel = 0.9f);
  void padUp(const Track &t, int pad);
  unsigned padHits(int slot, int pad) const { return slot >= 0 && slot < MAX_TRACKS && pad >= 0 && pad < 16 ? padHits_[slot][pad] : 0; }  // pressed count (playhead restarts)
  void degreeDown(const Track &t, int button, int pitch, const std::vector<int> &notes, float vel = 0.85f);
  void degreeUp(const Track &t, int button);
  void preview(const Track &t, int pitch, float vel = 0.85f);  // short note
  void allOff();
  // MIDI keyboards: a note straight to a track's slot.
  void midiDown(int slot, int pitch, float vel);
  void midiUp(int slot, int pitch);
  void tick();  // main loop: ends previews

  void play();
  void stop();
  void setPosition(double tick);
  void setMetronome(bool on);
  void click(bool accent);  // one count-in click now
  bool loadVoices(const std::string &dir);  // count-in voice: one.wav ... four.wav
  void say(int number);     // speak 1-4 now (false from loadVoices = use clicks)
  bool hasVoices = false;
  bool playing() const;
  bool recording() const;
  double position() const;
  void startRecording();
  // Recorded notes go into the pattern playing where the take started.
  void stopRecording(Project &p, bool keepPlaying = false);
  // Notes played since the last call while recording: (slot, pitch, velocity, tick, on/off).
  struct RecEvent { int slot, pitch; float vel; double tick; bool on; };
  std::vector<RecEvent> takeRecorded();

  bool sounding(int slot, int pitch) const;
  bool lit(int slot, int pitch) const;
  // MIDI keys on a track with the arpeggiator on go through it (like the buttons).
  bool arpMidiDown(const Track &t, int pitch, const std::vector<int> &notes = {});
  bool arpMidiUp(const Track &t, int pitch);
  void arpSettings(const Track &t);  // settings changed (knobs): apply to what's playing  // sounding, or held on the buttons

  SampleInfo sampleInfo(int slot, int pad) const;
  void peaks(int slot, int pad, long long start, long long end, int buckets, std::vector<float> &out) const;
  std::string lastError;

  const std::vector<std::string> &sfPresets(int slot) const;

  static bool decodeFile(const std::string &path, std::vector<float> &stereo, int &sampleRate, std::string &error);

private:
  struct SlotState {
    int type = -1;
    std::vector<float> synth;
    std::string padKey[16];
    std::string padParams[16];
    std::string sfFile;
    int sfPreset = -1;
    std::vector<std::string> sfPresets;
  };
  SlotState slots_[MAX_TRACKS];
  std::vector<double> lastSong_;
  bool started_ = false;
  unsigned padHits_[MAX_TRACKS][16] = {};
  std::set<std::pair<int, int>> held_;  // (slot, pitch) held on buttons
  struct Preview { int slot, pitch; unsigned until; };
  std::vector<Preview> previews_;

  // Arpeggiator: runs on its own thread so its timing doesn't depend on screen frames.
  struct Arp {
    int slot = -1, mode = 0, octaves = 1;
    double stepTicks = PPQ / 4.0, swing = 0, gate = 1;  // swing 0-0.5 of a step, gate 0.1-1
    bool latch = false, sync = false;
    int len = 8;            // Custom: steps
    std::vector<int> grid;  // Custom: held notes per step (bit 0 = lowest)
  };
  std::map<int, unsigned> arpSeq_;  // Played: when each button / key was pressed
  unsigned arpCount_ = 0;
  void setArp(const Track &t);             // takes the track's arp settings (arpMutex_ held)
  std::set<int> arpPressed_;               // buttons / keys physically down (latch)
  std::mutex arpMutex_;
  std::map<int, std::vector<int>> arpHeld_;  // button -> notes
  Arp arp_;
  std::thread arpThread_;
  std::atomic<bool> arpRun_{false};
  double bpm_ = 120;
  void arpLoop();
  std::map<int, std::vector<int>> chordHeld_;  // button -> pitches sounding (no arp)
  std::map<int, int> chordSlot_;
  struct Strum { int button, slot, pitch; float vel; unsigned at; };
  std::vector<Strum> strum_;  // STRUM: chord notes still to start
};

std::vector<float> kitSound(int index, int &sampleRate);
