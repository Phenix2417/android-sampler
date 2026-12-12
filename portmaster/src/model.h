#pragma once
// The project: same structure as the phone app's src/daw/model.ts (tracks, patterns, song).
#include <map>
#include <string>
#include <vector>

constexpr int PPQ = 960;
constexpr int BAR = PPQ * 4;
constexpr int MAX_TRACKS = 16;
constexpr int PAD_BASE = 36;

struct Note {
  double tick = 0, length = PPQ / 4;
  int pitch = 60;
  float vel = 0.85f;
  float pan = 0;  // -1 left .. 1 right (this note only)
};

struct Fx {
  bool filterOn = false;
  int filterType = 0;  // 0 low-pass, 1 high-pass, 2 band-pass
  float cutoff = 2000, resonance = 0.2f;
  bool delayOn = false;
  float delayBeats = 0.75f, delayFeedback = 0.35f, delayMix = 0.3f;
  bool reverbOn = false;
  float reverbSize = 0.7f, reverbMix = 0.25f;
};

struct Pad {
  std::string label;  // "" = empty
  std::string file;   // sample file ("" = built-in kit sound named by label)
  float gain = 1, pitch = 0;
  bool gate = false, mono = false, timeLock = false, reverse = false;
  double start = 0, end = -1;  // frames, -1 = end
  int version = 0;             // bumped when the audio changes
};

enum class TrackType { Drum, Sampler, Synth, SoundFont };
// Drum is only read from old projects: drum tracks are sampler tracks now (with the kit on their pads).
inline bool hasPads(TrackType t) { return t == TrackType::Drum || t == TrackType::Sampler; }
inline int typeCode(TrackType t) { return t == TrackType::Synth ? 1 : t == TrackType::SoundFont ? 4 : 0; }

// Keyboard helpers for melodic tracks (the phone app's Scale / Chord / Arp pages).
struct Keys {
  int scale = 1;   // index in SCALES (0 = chromatic)
  int root = 0;    // pitch class
  int chord = 0;   // index in CHORD_TYPES: 0 off, 1-3 from the scale (triad / 7th / 9th), then fixed chords
  int strum = 0;   // ms between a chord's notes, low to high (0 = all at once)
  int prog = 0;    // chord progression on the 8 buttons (index in PROGRESSIONS, 0 = off)
  bool prog7 = false;  // progression chords with 7ths (the top row plays the other way)
  int arp = 0;     // 0 off, 1 up, 2 down, 3 up-down, 4 random
  int arpRate = 2; // index in ARP_RATES
  int arpOct = 1;     // octaves the arp climbs (1-4)
  int arpSwing = 50;  // % (50 = straight, up to 75)
  int arpGate = 100;  // note length, % of a step (10-100)
  bool arpLatch = false, arpSync = false;  // keep playing after release; start on the beat
  int arpLen = 8;                          // Custom: steps (4 / 8 / 12 / 16)
  std::vector<int> arpGrid = {1, 2, 4, 8, 4, 2, 1, 0, 1, 2, 4, 8, 4, 2, 1, 0};  // Custom: per step, which held notes (bit 0 = lowest)
  int octave = 4;  // lowest octave played by the buttons (C4 = 60)
};

struct Track {
  std::string id, name;
  int slot = 0;
  TrackType type = TrackType::Sampler;
  float volume = 0.8f, pan = 0;
  bool mute = false, solo = false;
  Fx fx;
  std::vector<float> synth;
  std::vector<Pad> pads = std::vector<Pad>(16);
  std::string sfFile;      // SoundFont tracks
  int sfPreset = 0;
  std::vector<std::string> sfPresetNames;  // filled when loaded (not saved)
  Keys keys;
};

struct Pattern {
  std::string id, name;
  double length = BAR;
  std::map<std::string, std::vector<Note>> notes;  // by track id
  std::map<std::string, double> parts;             // per-track part length (default: length)
};

struct SongStep {
  std::string patternId;
  int repeats = 1;
};

struct Project {
  std::string name = "Untitled";
  std::vector<Pattern> patterns;
  std::string activePattern;
  std::vector<SongStep> song;
  bool songMode = false;
  double bpm = 110;
  bool loopOn = true;
  double masterVolume = 0.9;
  bool metronome = false;
  bool quantizeRecording = true;
  int countIn = 1;  // bars of clicks before recording starts (0 = off)
  std::vector<Track> tracks;
};

extern const char *KIT_NAMES[8];
extern const char *RAINBOW[7];
extern const std::vector<float> SYNTH_DEFAULT;
struct SynthPreset { const char *name; std::vector<float> values; };
extern const std::vector<SynthPreset> SYNTH_PRESETS;
struct SynthParamDef { const char *label; const char *group; float min, max; bool log; int kind; };  // kind 0 number, 1 wave, 2 semis, 3 cents, 4 mix, 5 hz, 6 pct, 7 oct, 8 sec
extern const std::vector<SynthParamDef> SYNTH_PARAMS;
struct Scale { const char *name; std::vector<int> steps; };
extern const std::vector<Scale> SCALES;
// Chords: 0 off; 1-3 stacked in the scale's thirds (steps = notes); then fixed intervals.
struct ChordType { const char *name, *suffix; int steps; std::vector<int> iv; };
extern const std::vector<ChordType> CHORD_TYPES;
struct Progression { const char *name; std::vector<int> degrees; };
extern const std::vector<Progression> PROGRESSIONS;  // [0] = off
constexpr int ARP_MODES = 7;
extern const char *ARP_NAMES[ARP_MODES];
extern const char *ARP_RATES[5];
extern const double ARP_RATE_TICKS[5];

std::string uid(const char *prefix);
std::string noteName(int pitch);
std::string padName(int pad);  // A01..A16
std::string formatPosition(double tick);
std::string trackColor(int index);
std::string padColor(int pad);  // pad's colour on the Pads page, piano roll and MPK pads

Project initialProject();
Track newTrack(const Project &p, TrackType type, bool kit = false);  // slot -1 when none is free; kit: drum kit on pads 1-8
Pattern newPattern(const Project &p, const Pattern *from);

Pattern *activePattern(Project &p);
const Pattern *activePattern(const Project &p);
double partLength(const Pattern &pat, const std::string &trackId);
void setPartLength(Pattern &pat, const Project &p, const std::string &trackId, double len);
struct SongSlot { int step; int repeat; const Pattern *pattern; double start, length; };
std::vector<SongSlot> songLayout(const Project &p);
double songLength(const Project &p);
// The pattern playing at an absolute tick, and where in it.
bool patternAt(const Project &p, double tick, const Pattern *&pat, double &offset);
// Flat array for the engine (Song.h).
std::vector<double> serialize(const Project &p);

std::string toJson(const Project &p);
bool fromJson(const std::string &s, Project &p);
