#include "model.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <set>

#include "third_party/json.hpp"

using nlohmann::json;

const char *KIT_NAMES[8] = {"Kick", "Snare", "Hat", "Open Hat", "Clap", "Low Tom", "Hi Tom", "Rim"};
const char *RAINBOW[7] = {"#ff3b30", "#34c759", "#af52de", "#ffcc00", "#2f8cff", "#ff9500", "#5856d6"};

const std::vector<float> SYNTH_DEFAULT = {0, 1, 0, 7, 0.5f, 1800, 0.3f, 3, 0.005f, 0.3f, 0.2f, 0.3f, 0.005f, 0.2f, 0.7f, 0.25f, 0.6f, 0};
const std::vector<SynthPreset> SYNTH_PRESETS = {
    {"Init", SYNTH_DEFAULT},
    {"Bass", {0, 1, -12, 4, 0.4f, 260, 0.35f, 3.2f, 0.002f, 0.18f, 0.1f, 0.1f, 0.002f, 0.3f, 0.8f, 0.08f, 0.8f, 0}},
    {"Lead", {0, 0, 0, 12, 0.5f, 1400, 0.45f, 2.5f, 0.01f, 0.4f, 0.4f, 0.3f, 0.01f, 0.2f, 0.8f, 0.2f, 0.55f, 0}},
    {"Pad", {0, 0, 7, 9, 0.5f, 900, 0.2f, 1.5f, 0.8f, 1.5f, 0.6f, 1.5f, 0.9f, 1.0f, 0.8f, 1.6f, 0.45f, 0}},
    {"Pluck", {1, 0, 12, 5, 0.3f, 500, 0.4f, 4.5f, 0.001f, 0.22f, 0, 0.2f, 0.001f, 0.35f, 0, 0.3f, 0.6f, 0}},
    {"Keys", {2, 3, 12, 0, 0.35f, 3000, 0.1f, 1, 0.003f, 0.6f, 0.3f, 0.4f, 0.003f, 1.2f, 0.3f, 0.5f, 0.6f, 0}},
};
const std::vector<SynthParamDef> SYNTH_PARAMS = {
    {"Osc 1", "Oscillators", 0, 3, false, 1},         {"Osc 2", "Oscillators", 0, 3, false, 1},
    {"Osc 2 pitch", "Oscillators", -24, 24, false, 2}, {"Detune", "Oscillators", -50, 50, false, 3},
    {"Osc mix", "Oscillators", 0, 1, false, 4},       {"Cutoff", "Filter", 40, 16000, true, 5},
    {"Resonance", "Filter", 0, 1, false, 6},          {"Env amount", "Filter", 0, 6, false, 7},
    {"Attack", "Filter envelope", 0.001f, 4, true, 8}, {"Decay", "Filter envelope", 0.01f, 4, true, 8},
    {"Sustain", "Filter envelope", 0, 1, false, 6},   {"Release", "Filter envelope", 0.01f, 6, true, 8},
    {"Attack", "Amp envelope", 0.001f, 4, true, 8},    {"Decay", "Amp envelope", 0.01f, 4, true, 8},
    {"Sustain", "Amp envelope", 0, 1, false, 6},      {"Release", "Amp envelope", 0.01f, 6, true, 8},
    {"Volume", "Output", 0, 1, false, 6},             {"Glide", "Output", 0, 1, false, 6},
};
const std::vector<Scale> SCALES = {
    {"Chromatic", {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}},
    {"Major", {0, 2, 4, 5, 7, 9, 11}},
    {"Minor", {0, 2, 3, 5, 7, 8, 10}},
    {"Dorian", {0, 2, 3, 5, 7, 9, 10}},
    {"Mixolydian", {0, 2, 4, 5, 7, 9, 10}},
    {"Harmonic minor", {0, 2, 3, 5, 7, 8, 11}},
    {"Major pentatonic", {0, 2, 4, 7, 9}},
    {"Minor pentatonic", {0, 3, 5, 7, 10}},
    {"Blues", {0, 3, 5, 6, 7, 10}},
};
const std::vector<ChordType> CHORD_TYPES = {
    {"Off (single notes)", "", 0, {}},
    {"Triads (from the scale)", "", 3, {}},
    {"7th chords (from the scale)", "", 4, {}},
    {"9th chords (from the scale)", "", 5, {}},
    {"Major", "", 0, {0, 4, 7}},
    {"Minor", "m", 0, {0, 3, 7}},
    {"Diminished", "°", 0, {0, 3, 6}},
    {"Augmented", "+", 0, {0, 4, 8}},
    {"Sus2", "sus2", 0, {0, 2, 7}},
    {"Sus4", "sus4", 0, {0, 5, 7}},
    {"Power (5)", "5", 0, {0, 7}},
    {"6", "6", 0, {0, 4, 7, 9}},
    {"m6", "m6", 0, {0, 3, 7, 9}},
    {"7", "7", 0, {0, 4, 7, 10}},
    {"Maj7", "maj7", 0, {0, 4, 7, 11}},
    {"m7", "m7", 0, {0, 3, 7, 10}},
    {"mMaj7", "mM7", 0, {0, 3, 7, 11}},
    {"dim7", "°7", 0, {0, 3, 6, 9}},
    {"m7b5", "ø7", 0, {0, 3, 6, 10}},
    {"7sus4", "7sus4", 0, {0, 5, 7, 10}},
    {"add9", "add9", 0, {0, 4, 7, 14}},
    {"madd9", "madd9", 0, {0, 3, 7, 14}},
    {"9", "9", 0, {0, 4, 7, 10, 14}},
    {"Maj9", "maj9", 0, {0, 4, 7, 11, 14}},
    {"m9", "m9", 0, {0, 3, 7, 10, 14}},
    {"11", "11", 0, {0, 4, 7, 10, 14, 17}},
    {"13", "13", 0, {0, 4, 7, 10, 14, 21}},
    {"Octave", "", 0, {0, 12}},
};
const std::vector<Progression> PROGRESSIONS = {
    {"Off", {}},
    {"I – V – vi – IV", {0, 4, 5, 3}},
    {"I – vi – IV – V", {0, 5, 3, 4}},
    {"vi – IV – I – V", {5, 3, 0, 4}},
    {"ii – V – I", {1, 4, 0}},
    {"I – IV – V", {0, 3, 4}},
    {"I – vi – iii – vii°", {0, 5, 2, 6}},
    {"I – vii° – vi – V", {0, 6, 5, 4}},
    {"I – IV – vii° – iii", {0, 3, 6, 2}},
};
const char *ARP_NAMES[ARP_MODES] = {"Off", "Up", "Down", "Up-down", "Random", "Played", "Custom"};
const char *ARP_RATES[5] = {"1/4", "1/8", "1/16", "1/32", "1/8 T"};
const double ARP_RATE_TICKS[5] = {PPQ, PPQ / 2.0, PPQ / 4.0, PPQ / 8.0, PPQ / 3.0};

std::string uid(const char *prefix) {
  static unsigned counter = 0;
  auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
  char b[48];
  std::snprintf(b, sizeof b, "%s%llx%x", prefix, (unsigned long long)ms, counter++);
  return b;
}

static const char *NAMES[12] = {"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};
std::string noteName(int p) { return std::string(NAMES[((p % 12) + 12) % 12]) + std::to_string(p / 12 - 1); }
std::string padName(int pad) {
  char b[8];
  std::snprintf(b, sizeof b, "A%02d", pad + 1);
  return b;
}
std::string formatPosition(double tick) {
  const long t = (long)std::max(0.0, tick);
  char b[32];
  std::snprintf(b, sizeof b, "%ld.%ld.%ld", t / BAR + 1, (t % BAR) / PPQ + 1, (t % PPQ) / (PPQ / 4) + 1);
  return b;
}
std::string trackColor(int i) { return RAINBOW[i % 7]; }
std::string padColor(int pad) { return RAINBOW[((pad % 7) + 7) % 7]; }

static int freeSlot(const Project &p) {
  std::set<int> used;
  for (auto &t : p.tracks) used.insert(t.slot);
  for (int s = 0; s < MAX_TRACKS; s++)
    if (!used.count(s)) return s;
  return -1;
}

Track newTrack(const Project &p, TrackType type) {
  Track t;
  t.id = uid("t");
  t.slot = freeSlot(p);
  t.type = type;
  t.synth = SYNTH_DEFAULT;
  const char *base = type == TrackType::Drum ? "Drums" : type == TrackType::Sampler ? "Sampler" : type == TrackType::Synth ? "Synth" : "SoundFont";
  int n = 1;
  for (auto &x : p.tracks)
    if (x.type == type) n++;
  t.name = std::string(base) + " " + std::to_string(n);
  if (type == TrackType::Drum)
    for (int i = 0; i < 8; i++) t.pads[i].label = KIT_NAMES[i], t.pads[i].version = 1;
  return t;
}

Pattern newPattern(const Project &p, const Pattern *from) {
  Pattern x;
  x.id = uid("p");
  std::set<std::string> used;
  for (auto &q : p.patterns) used.insert(q.name);
  int n = (int)p.patterns.size() + 1;
  while (used.count("Pattern " + std::to_string(n))) n++;
  x.name = "Pattern " + std::to_string(n);
  if (from) {
    x.length = from->length;
    x.notes = from->notes;
    x.parts = from->parts;
  }
  return x;
}

Project initialProject() {
  Project p;
  p.name = "First beat";
  Track drums = newTrack(p, TrackType::Drum);
  p.tracks.push_back(drums);
  Track bass = newTrack(p, TrackType::Synth);
  bass.name = "Bass";
  bass.synth = SYNTH_PRESETS[1].values;
  bass.keys.octave = 2;
  p.tracks.push_back(bass);
  Pattern pat;
  pat.id = "p1";
  pat.name = "Pattern 1";
  pat.length = BAR * 2;
  const double step = BAR / 16.0;
  for (int bar = 0; bar < 2; bar++) {
    for (int s : {0, 4, 8, 12}) pat.notes[drums.id].push_back({bar * BAR + s * step, step, 36, 0.95f});
    for (int s : {4, 12}) pat.notes[drums.id].push_back({bar * BAR + s * step, step, 37, 0.95f});
    for (int s = 0; s < 16; s += 2) pat.notes[drums.id].push_back({bar * BAR + s * step, step, 38, 0.6f});
  }
  const int line[8] = {36, 36, 48, 36, 39, 36, 43, 41};
  for (int i = 0; i < 8; i++) pat.notes[bass.id].push_back({i * BAR * 0.25, BAR * 0.2, line[i], 0.85f});
  p.patterns.push_back(pat);
  p.activePattern = "p1";
  p.song.push_back({"p1", 1});
  return p;
}

Pattern *activePattern(Project &p) {
  for (auto &x : p.patterns)
    if (x.id == p.activePattern) return &x;
  return p.patterns.empty() ? nullptr : &p.patterns[0];
}
const Pattern *activePattern(const Project &p) { return activePattern(const_cast<Project &>(p)); }

double partLength(const Pattern &pat, const std::string &id) {
  auto it = pat.parts.find(id);
  return it == pat.parts.end() ? pat.length : it->second;
}

void setPartLength(Pattern &pat, const Project &p, const std::string &trackId, double len) {
  std::map<std::string, double> parts;
  for (auto &t : p.tracks) parts[t.id] = partLength(pat, t.id);
  parts[trackId] = std::clamp(len, (double)BAR, 64.0 * BAR);
  double length = BAR;
  for (auto &kv : parts) length = std::max(length, kv.second);
  pat.parts = parts;
  pat.length = length;
}

std::vector<SongSlot> songLayout(const Project &p) {
  std::vector<SongSlot> out;
  double t = 0;
  for (int i = 0; i < (int)p.song.size(); i++) {
    const Pattern *pat = nullptr;
    for (auto &x : p.patterns)
      if (x.id == p.song[i].patternId) pat = &x;
    if (!pat) continue;
    for (int r = 0; r < p.song[i].repeats; r++) {
      out.push_back({i, r, pat, t, pat->length});
      t += pat->length;
    }
  }
  return out;
}
double songLength(const Project &p) {
  double n = 0;
  for (auto &s : songLayout(p)) n += s.length;
  return n;
}

bool patternAt(const Project &p, double tick, const Pattern *&pat, double &offset) {
  if (!p.songMode) {
    pat = activePattern(p);
    if (!pat) return false;
    offset = std::fmod(std::max(0.0, tick), pat->length);
    return true;
  }
  for (auto &s : songLayout(p))
    if (tick >= s.start && tick < s.start + s.length) {
      pat = s.pattern;
      offset = tick - s.start;
      return true;
    }
  pat = activePattern(p);
  offset = 0;
  return pat != nullptr;
}

std::vector<double> serialize(const Project &p) {
  const Pattern *pat = activePattern(p);
  struct Place { const Pattern *pattern; double start, length; };
  std::vector<Place> places;
  double loopOn = 1, loopStart = 0, loopEnd = pat ? pat->length : BAR;
  if (p.songMode) {
    for (auto &s : songLayout(p)) places.push_back({s.pattern, s.start, s.length});
    loopOn = p.loopOn ? 1 : 0;
    loopEnd = std::max(1.0, songLength(p));
  } else if (pat) {
    places.push_back({pat, 0, pat->length});
  }
  std::vector<double> out = {3, p.bpm, loopOn, loopStart, loopEnd, p.masterVolume, (double)p.tracks.size()};
  for (auto &t : p.tracks) {
    const Fx &f = t.fx;
    double v[] = {(double)t.slot, (double)typeCode(t.type), t.volume, t.pan, t.mute ? 1.0 : 0.0, t.solo ? 1.0 : 0.0,
                  f.filterOn ? 1.0 : 0.0, (double)f.filterType, f.cutoff, f.resonance,
                  f.delayOn ? 1.0 : 0.0, f.delayBeats, f.delayFeedback, f.delayMix,
                  f.reverbOn ? 1.0 : 0.0, f.reverbSize, f.reverbMix};
    out.insert(out.end(), std::begin(v), std::end(v));
    const size_t countAt = out.size();
    out.push_back(0);
    int clips = 0;
    for (auto &pl : places) {
      auto it = pl.pattern->notes.find(t.id);
      if (it == pl.pattern->notes.end() || it->second.empty()) continue;
      const double len = std::min(partLength(*pl.pattern, t.id), pl.length);
      std::vector<const Note *> in;
      for (auto &n : it->second)
        if (n.tick < len) in.push_back(&n);
      if (in.empty()) continue;
      out.insert(out.end(), {pl.start, len, 0, (double)in.size()});
      for (auto *n : in) out.insert(out.end(), {n->tick, n->length, (double)n->pitch, n->vel, n->pan, 0, 0.5, 0.5, 0});
      clips++;
    }
    out[countAt] = clips;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Saving

static json fxJson(const Fx &f) {
  return {{"filterOn", f.filterOn}, {"filterType", f.filterType}, {"cutoff", f.cutoff}, {"resonance", f.resonance},
          {"delayOn", f.delayOn}, {"delayBeats", f.delayBeats}, {"delayFeedback", f.delayFeedback}, {"delayMix", f.delayMix},
          {"reverbOn", f.reverbOn}, {"reverbSize", f.reverbSize}, {"reverbMix", f.reverbMix}};
}
template <typename T>
static void get(const json &j, const char *k, T &v) {
  auto it = j.find(k);
  if (it != j.end() && !it->is_null()) v = it->get<T>();
}
static const char *TYPE_NAMES[4] = {"drum", "sampler", "synth", "soundfont"};

std::string toJson(const Project &p) {
  json j;
  j["format"] = "groovebox-1";
  j["name"] = p.name;
  j["bpm"] = p.bpm;
  j["songMode"] = p.songMode;
  j["loopOn"] = p.loopOn;
  j["masterVolume"] = p.masterVolume;
  j["metronome"] = p.metronome;
  j["quantizeRecording"] = p.quantizeRecording;
  j["countIn"] = p.countIn;
  j["activePattern"] = p.activePattern;
  for (auto &t : p.tracks) {
    json pads = json::array();
    for (auto &d : t.pads)
      pads.push_back({{"label", d.label}, {"file", d.file}, {"gain", d.gain}, {"pitch", d.pitch}, {"gate", d.gate}, {"mono", d.mono},
                      {"timeLock", d.timeLock}, {"reverse", d.reverse}, {"loop", d.loop}, {"start", d.start}, {"end", d.end}});
    j["tracks"].push_back({{"id", t.id}, {"name", t.name}, {"slot", t.slot}, {"type", TYPE_NAMES[(int)t.type]}, {"volume", t.volume},
                           {"pan", t.pan}, {"mute", t.mute}, {"solo", t.solo}, {"fx", fxJson(t.fx)}, {"synth", t.synth}, {"pads", pads},
                           {"sfFile", t.sfFile}, {"sfPreset", t.sfPreset},
                           {"keys", {{"scale", t.keys.scale}, {"root", t.keys.root}, {"chord", t.keys.chord}, {"arp", t.keys.arp},
                                     {"arpRate", t.keys.arpRate}, {"octave", t.keys.octave}, {"arpOct", t.keys.arpOct},
                                     {"arpSwing", t.keys.arpSwing}, {"arpGate", t.keys.arpGate}, {"arpLatch", t.keys.arpLatch},
                                     {"arpSync", t.keys.arpSync}, {"strum", t.keys.strum}, {"prog", t.keys.prog}, {"prog7", t.keys.prog7},
                                     {"arpLen", t.keys.arpLen}, {"arpGrid", t.keys.arpGrid}}}});
  }
  for (auto &pat : p.patterns) {
    json notes = json::object();
    for (auto &kv : pat.notes) {
      json a = json::array();
      for (auto &n : kv.second) {
        json x = {n.tick, n.length, n.pitch, n.vel};
        if (n.pan != 0) x.push_back(n.pan);  // only when panned (older files stay the same)
        a.push_back(x);
      }
      notes[kv.first] = a;
    }
    j["patterns"].push_back({{"id", pat.id}, {"name", pat.name}, {"length", pat.length}, {"notes", notes}, {"parts", pat.parts}});
  }
  for (auto &s : p.song) j["song"].push_back({{"patternId", s.patternId}, {"repeats", s.repeats}});
  return j.dump(1);
}

bool fromJson(const std::string &s, Project &out) {
  try {
    json j = json::parse(s);
    Project p;
    p.tracks.clear();
    get(j, "name", p.name);
    get(j, "bpm", p.bpm);
    get(j, "songMode", p.songMode);
    get(j, "loopOn", p.loopOn);
    get(j, "masterVolume", p.masterVolume);
    get(j, "metronome", p.metronome);
    get(j, "quantizeRecording", p.quantizeRecording);
    get(j, "countIn", p.countIn);
    get(j, "activePattern", p.activePattern);
    for (auto &jt : j.value("tracks", json::array())) {
      Track t;
      get(jt, "id", t.id);
      get(jt, "name", t.name);
      get(jt, "slot", t.slot);
      std::string type = jt.value("type", "drum");
      for (int i = 0; i < 4; i++)
        if (type == TYPE_NAMES[i]) t.type = (TrackType)i;
      get(jt, "volume", t.volume);
      get(jt, "pan", t.pan);
      get(jt, "mute", t.mute);
      get(jt, "solo", t.solo);
      if (jt.contains("fx")) {
        auto &f = jt["fx"];
        get(f, "filterOn", t.fx.filterOn), get(f, "filterType", t.fx.filterType), get(f, "cutoff", t.fx.cutoff), get(f, "resonance", t.fx.resonance);
        get(f, "delayOn", t.fx.delayOn), get(f, "delayBeats", t.fx.delayBeats), get(f, "delayFeedback", t.fx.delayFeedback), get(f, "delayMix", t.fx.delayMix);
        get(f, "reverbOn", t.fx.reverbOn), get(f, "reverbSize", t.fx.reverbSize), get(f, "reverbMix", t.fx.reverbMix);
      }
      get(jt, "synth", t.synth);
      if (t.synth.size() != SYNTH_DEFAULT.size()) t.synth = SYNTH_DEFAULT;
      int i = 0;
      for (auto &jp : jt.value("pads", json::array())) {
        if (i >= 16) break;
        Pad &d = t.pads[i++];
        get(jp, "label", d.label), get(jp, "file", d.file), get(jp, "gain", d.gain), get(jp, "pitch", d.pitch), get(jp, "gate", d.gate);
        get(jp, "mono", d.mono), get(jp, "timeLock", d.timeLock), get(jp, "reverse", d.reverse), get(jp, "loop", d.loop), get(jp, "start", d.start), get(jp, "end", d.end);
        if (!d.label.empty()) d.version = 1;
      }
      if (t.type == TrackType::Sampler) {  // saved while drum tracks were sampler tracks: kit sounds or
        std::string first;                 // several samples mean it is a drum track
        bool drum = false;
        for (const Pad &d : t.pads) {
          if (d.label.empty()) continue;
          if (d.file.empty() || (!first.empty() && d.file != first)) drum = true;
          if (first.empty()) first = d.file;
        }
        if (drum) t.type = TrackType::Drum;
      }
      get(jt, "sfFile", t.sfFile);
      get(jt, "sfPreset", t.sfPreset);
      if (jt.contains("keys")) {
        auto &k = jt["keys"];
        get(k, "scale", t.keys.scale), get(k, "root", t.keys.root), get(k, "chord", t.keys.chord), get(k, "arp", t.keys.arp);
        get(k, "arpRate", t.keys.arpRate), get(k, "octave", t.keys.octave);
        get(k, "arpOct", t.keys.arpOct), get(k, "arpSwing", t.keys.arpSwing), get(k, "arpGate", t.keys.arpGate);
        get(k, "arpLatch", t.keys.arpLatch), get(k, "arpSync", t.keys.arpSync);
        get(k, "strum", t.keys.strum), get(k, "prog", t.keys.prog), get(k, "prog7", t.keys.prog7);
        get(k, "arpLen", t.keys.arpLen), get(k, "arpGrid", t.keys.arpGrid);
        t.keys.arpGrid.resize(16, 0);
        t.keys.arp = std::clamp(t.keys.arp, 0, ARP_MODES - 1);
        t.keys.chord = std::clamp(t.keys.chord, 0, (int)CHORD_TYPES.size() - 1);
        t.keys.prog = std::clamp(t.keys.prog, 0, (int)PROGRESSIONS.size() - 1);
      }
      p.tracks.push_back(t);
    }
    for (auto &jp : j.value("patterns", json::array())) {
      Pattern pat;
      get(jp, "id", pat.id), get(jp, "name", pat.name), get(jp, "length", pat.length), get(jp, "parts", pat.parts);
      if (jp.contains("notes"))
        for (auto &kv : jp["notes"].items())
          for (auto &n : kv.value())
            pat.notes[kv.key()].push_back({n[0].get<double>(), n[1].get<double>(), n[2].get<int>(), n[3].get<float>(), n.size() > 4 ? n[4].get<float>() : 0.0f});
      p.patterns.push_back(pat);
    }
    for (auto &js : j.value("song", json::array())) p.song.push_back({js.value("patternId", ""), js.value("repeats", 1)});
    if (p.patterns.empty()) return false;
    out = p;
    return true;
  } catch (...) {
    return false;
  }
}
