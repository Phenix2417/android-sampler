#include "audio.h"

#include <SDL.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <random>
#include <sstream>

#include "DawEngine.h"

#define DR_WAV_IMPLEMENTATION
#include "third_party/dr_wav.h"
#define DR_MP3_IMPLEMENTATION
#include "third_party/dr_mp3.h"
#define DR_FLAC_IMPLEMENTATION
#include "third_party/dr_flac.h"

// stb_vorbis is compiled into the engine (SoundFont.cpp).
extern "C" int stb_vorbis_decode_memory(const unsigned char *mem, int len, int *channels, int *sample_rate, short **output);

using daw::DawEngine;

// ---------------------------------------------------------------------------------------------
// Built-in kit: the same synthesised sounds as the phone app (DefaultKit.kt).

std::vector<float> kitSound(int index, int &sr) {
  sr = 48000;
  const double PI = 3.14159265358979;
  auto render = [&](double seconds, auto fn) {
    const int n = int(seconds * sr);
    std::vector<float> out(n * 2);
    for (int i = 0; i < n; i++) {
      float v = std::clamp((float)fn(double(i) / sr), -1.0f, 1.0f);
      out[i * 2] = out[i * 2 + 1] = v;
    }
    return out;
  };
  std::mt19937 rnd(index + 1);
  std::uniform_real_distribution<float> u(-1, 1);
  double phase = 0;
  float prev = 0;
  switch (index) {
    case 0:  // kick
      return render(0.5, [&](double t) { phase += 2 * PI * (45 + 110 * std::exp(-t * 30)) / sr; return std::sin(phase) * std::exp(-t * 7) * 0.95; });
    case 1:  // snare
      return render(0.3, [&](double t) { return std::sin(2 * PI * 190 * t) * std::exp(-t * 25) * 0.5 + u(rnd) * std::exp(-t * 14) * 0.6; });
    case 2:
    case 3: {  // hats
      const double decay = index == 2 ? 0.06 : 0.35;
      return render(decay * 3, [&](double t) { float n = u(rnd), hp = n - prev; prev = n; return hp * std::exp(-t / decay) * 0.35; });
    }
    case 4:  // clap
      return render(0.35, [&](double t) {
        double env = 0;
        for (double b : {0.0, 0.011, 0.022}) if (t >= b) env += std::exp(-(t - b) * 90) * 0.6;
        if (t > 0.03) env += std::exp(-(t - 0.03) * 12) * 0.5;
        return u(rnd) * env;
      });
    case 5:
    case 6: {  // toms
      const double f0 = index == 5 ? 110 : 180;
      return render(0.45, [&](double t) { phase += 2 * PI * f0 * (1 + 0.5 * std::exp(-t * 20)) / sr; return std::sin(phase) * std::exp(-t * 8) * 0.8; });
    }
    default:  // rim
      return render(0.08, [&](double t) { return (std::sin(2 * PI * 1700 * t) * 0.6 + std::sin(2 * PI * 820 * t) * 0.4) * std::exp(-t * 70); });
  }
}

// ---------------------------------------------------------------------------------------------
// Files: WAV, MP3, FLAC, OGG -> interleaved stereo float.

static std::string lower(std::string s) {
  for (auto &c : s) c = (char)std::tolower((unsigned char)c);
  return s;
}

bool Audio::decodeFile(const std::string &path, std::vector<float> &out, int &sr, std::string &error) {
  const std::string ext = lower(path.substr(path.find_last_of('.') + 1));
  unsigned ch = 0;
  drwav_uint64 frames = 0;
  float *pcm = nullptr;
  if (ext == "wav") {
    unsigned rate = 0;
    pcm = drwav_open_file_and_read_pcm_frames_f32(path.c_str(), &ch, &rate, &frames, nullptr);
    sr = (int)rate;
  } else if (ext == "mp3") {
    drmp3_config cfg{};
    pcm = drmp3_open_file_and_read_pcm_frames_f32(path.c_str(), &cfg, &frames, nullptr);
    ch = cfg.channels, sr = (int)cfg.sampleRate;
  } else if (ext == "flac") {
    unsigned rate = 0;
    pcm = drflac_open_file_and_read_pcm_frames_f32(path.c_str(), &ch, &rate, &frames, nullptr);
    sr = (int)rate;
  } else if (ext == "ogg") {
    std::ifstream f(path, std::ios::binary);
    std::string data((std::istreambuf_iterator<char>(f)), {});
    int c = 0, rate = 0;
    short *s16 = nullptr;
    const int n = stb_vorbis_decode_memory((const unsigned char *)data.data(), (int)data.size(), &c, &rate, &s16);
    if (n <= 0 || !s16) { error = "Can't read this OGG file"; return false; }
    out.resize(size_t(n) * 2);
    for (int i = 0; i < n; i++) {
      out[i * 2] = s16[i * c] / 32768.0f;
      out[i * 2 + 1] = s16[i * c + (c > 1 ? 1 : 0)] / 32768.0f;
    }
    free(s16);
    sr = rate;
    return true;
  } else {
    error = "Use WAV, MP3, FLAC or OGG";
    return false;
  }
  if (!pcm || !frames || !ch) { error = "Can't read this file"; return false; }
  out.resize(size_t(frames) * 2);
  for (drwav_uint64 i = 0; i < frames; i++) {
    out[i * 2] = pcm[i * ch];
    out[i * 2 + 1] = pcm[i * ch + (ch > 1 ? 1 : 0)];
  }
  if (ext == "wav") drwav_free(pcm, nullptr);
  else if (ext == "mp3") drmp3_free(pcm, nullptr);
  else drflac_free(pcm, nullptr);
  return true;
}

// ---------------------------------------------------------------------------------------------

bool Audio::start() {
  started_ = DawEngine::instance().start();
  arpRun_ = true;
  arpThread_ = std::thread([this] { arpLoop(); });
  return started_;
}

void Audio::shutdown() {
  arpRun_ = false;
  if (arpThread_.joinable()) arpThread_.join();
  DawEngine::instance().shutdown();
}

static std::string padParamKey(const Pad &d) {
  char b[160];
  std::snprintf(b, sizeof b, "%g|%g|%d|%d|%g|%g|%d|%d", d.gain, d.pitch, d.gate, d.mono, d.start, d.end, d.timeLock, d.loop);
  return b;
}

void Audio::sync(Project &p) {
  auto &e = DawEngine::instance();
  bpm_ = p.bpm;
  for (auto &t : p.tracks) {
    if (t.slot < 0 || t.slot >= MAX_TRACKS) continue;
    SlotState &s = slots_[t.slot];
    const int code = typeCode(t.type);
    if (s.type != code) {
      e.setTrackInstrument(t.slot, code);
      e.collectGarbage();
      s = SlotState();
      s.type = code;
    }
    if (t.type == TrackType::Synth && s.synth != t.synth) {
      e.setSynthParams(t.slot, t.synth.data(), (int)t.synth.size());
      s.synth = t.synth;
    }
    if (hasPads(t.type)) {
      for (int i = 0; i < 16; i++) {
        Pad &d = t.pads[i];
        const std::string key = d.label + "|" + d.file + "|" + std::to_string(d.version) + (d.reverse ? "|rev" : "");
        if (s.padKey[i] != key) {
          s.padKey[i] = key;
          s.padParams[i].clear();
          std::shared_ptr<daw::SampleData> data;
          if (!d.label.empty()) {
            auto sd = std::make_shared<daw::SampleData>();
            int kit = -1;
            for (int k = 0; k < 8; k++)
              if (d.file.empty() && d.label == KIT_NAMES[k]) kit = k;
            if (kit >= 0) sd->data = kitSound(kit, sd->sampleRate);
            else if (!d.file.empty() && !decodeFile(d.file, sd->data, sd->sampleRate, lastError)) sd.reset();
            if (sd && !sd->data.empty()) {
              sd->frames = (int64_t)sd->data.size() / 2;
              if (d.reverse) {  // REVERSE: the frames back to front (stereo pairs kept together)
                auto &v = sd->data;
                for (int64_t a2 = 0, b2 = sd->frames - 1; a2 < b2; a2++, b2--) std::swap(v[a2 * 2], v[b2 * 2]), std::swap(v[a2 * 2 + 1], v[b2 * 2 + 1]);
              }
              data = sd;
            }
          }
          e.samplerLoad(t.slot, i, data);
        }
        const std::string pk = padParamKey(d);
        if (s.padParams[i] != pk) {
          s.padParams[i] = pk;
          daw::PadParams pp;
          pp.gain = d.gain, pp.pitchSemitones = d.pitch, pp.gate = d.gate, pp.mono = d.mono, pp.loop = d.loop;
          pp.startFrame = (int64_t)d.start, pp.endFrame = (int64_t)d.end;
          if (d.reverse) {  // Start / End are kept in the sample's own direction: mirror them
            auto sd = e.samplerPadData(t.slot, i);
            const int64_t n = sd ? sd->frames : 0;
            const int64_t en = d.end < 0 ? n : (int64_t)d.end;
            pp.startFrame = std::max<int64_t>(0, n - en), pp.endFrame = d.start <= 0 ? -1 : n - (int64_t)d.start;
          }
          e.samplerSetPadParams(t.slot, i, pp);
          e.samplerSetTimeLock(t.slot, i, d.timeLock);
        }
      }
    }
    if (t.type == TrackType::SoundFont) {
      if (s.sfFile != t.sfFile) {
        s.sfFile = t.sfFile;
        s.sfPresets.clear();
        s.sfPreset = -1;
        if (!t.sfFile.empty()) {
          std::vector<DawEngine::SfPresetInfo> presets;
          if (e.sfLoad(t.slot, t.sfFile.c_str(), presets, lastError))
            for (auto &x : presets) s.sfPresets.push_back(x.name);
        }
      }
      t.sfPresetNames = s.sfPresets;
      if (s.sfPreset != t.sfPreset && !s.sfPresets.empty()) {
        e.sfSetPreset(t.slot, t.sfPreset);
        s.sfPreset = t.sfPreset;
      }
    }
  }
  std::vector<double> song = serialize(p);
  if (song != lastSong_) {
    e.setSong(song.data(), song.size());
    lastSong_ = song;
  }
  e.setMetronome(p.metronome);
}

const std::vector<std::string> &Audio::sfPresets(int slot) const { return slots_[std::clamp(slot, 0, MAX_TRACKS - 1)].sfPresets; }

// ---------------------------------------------------------------------------------------------
// Live playing

void Audio::padDown(const Track &t, int pad, float vel) {
  DawEngine::instance().noteOn(t.slot, PAD_BASE + pad, vel);
  held_.insert({t.slot, PAD_BASE + pad});
  if (t.slot >= 0 && t.slot < MAX_TRACKS && pad >= 0 && pad < 16) padHits_[t.slot][pad]++;
}
void Audio::padUp(const Track &t, int pad) {
  DawEngine::instance().noteOff(t.slot, PAD_BASE + pad);
  held_.erase({t.slot, PAD_BASE + pad});
}

void Audio::setArp(const Track &t) {
  const bool wasLatch = arp_.latch;
  arp_.slot = t.slot;
  arp_.mode = t.keys.arp;
  arp_.stepTicks = ARP_RATE_TICKS[std::clamp(t.keys.arpRate, 0, 4)];
  arp_.octaves = std::clamp(t.keys.arpOct, 1, 4);
  arp_.swing = std::clamp(t.keys.arpSwing - 50, 0, 25) / 50.0;
  arp_.gate = std::clamp(t.keys.arpGate, 10, 100) / 100.0;
  arp_.latch = t.keys.arpLatch;
  arp_.sync = t.keys.arpSync;
  arp_.len = std::clamp(t.keys.arpLen, 1, 16);
  arp_.grid = t.keys.arpGrid;
  if (wasLatch && !arp_.latch)  // latch off: let go of notes no longer held
    for (auto it = arpHeld_.begin(); it != arpHeld_.end();) it = arpPressed_.count(it->first) ? std::next(it) : arpHeld_.erase(it);
  if (!arp_.mode) arpHeld_.clear(), arpPressed_.clear();
}

void Audio::arpSettings(const Track &t) {
  std::lock_guard<std::mutex> l(arpMutex_);
  if (arp_.slot == t.slot || arpHeld_.empty()) setArp(t);
}

bool Audio::arpMidiDown(const Track &t, int pitch, const std::vector<int> &notes) {
  if (!t.keys.arp) return false;
  std::lock_guard<std::mutex> l(arpMutex_);
  setArp(t);
  const int key = 100000 + pitch;
  if (arp_.latch && arpPressed_.empty()) arpHeld_.clear();  // a new chord replaces the latched one
  if (!arpHeld_.count(key)) arpSeq_[key] = ++arpCount_;
  arpHeld_[key] = notes.empty() ? std::vector<int>{pitch} : notes;
  arpPressed_.insert(key);
  return true;
}

bool Audio::arpMidiUp(const Track &t, int pitch) {
  std::lock_guard<std::mutex> l(arpMutex_);
  const int key = 100000 + pitch;
  if (!arpPressed_.erase(key) && !arpHeld_.count(key)) return false;
  if (!arp_.latch) arpHeld_.erase(key);
  (void)t;
  return true;
}

void Audio::degreeDown(const Track &t, int button, int, const std::vector<int> &notes, float vel) {
  if (t.keys.arp) {
    std::lock_guard<std::mutex> l(arpMutex_);
    setArp(t);
    if (arp_.latch && arpPressed_.empty()) arpHeld_.clear();
    if (!arpHeld_.count(button)) arpSeq_[button] = ++arpCount_;
    arpHeld_[button] = notes;
    arpPressed_.insert(button);
    for (int n : notes) held_.insert({t.slot, n});
    return;
  }
  // STRUM: low to high, t.keys.strum ms apart (the first now, the rest from tick()).
  const unsigned now = SDL_GetTicks();
  for (size_t k = 0; k < notes.size(); k++) {
    const int n = notes[k];
    if (k == 0 || t.keys.strum <= 0) DawEngine::instance().noteOn(t.slot, n, vel);
    else strum_.push_back({button, t.slot, n, vel, now + (unsigned)(k * t.keys.strum)});
    held_.insert({t.slot, n});
  }
  chordHeld_[button] = notes;
  chordSlot_[button] = t.slot;
}

void Audio::degreeUp(const Track &t, int button) {
  {
    std::lock_guard<std::mutex> l(arpMutex_);
    auto it = arpHeld_.find(button);
    if (it != arpHeld_.end()) {
      for (int n : it->second) held_.erase({t.slot, n});
      arpPressed_.erase(button);
      if (!arp_.latch) arpHeld_.erase(it);
    }
  }
  strum_.erase(std::remove_if(strum_.begin(), strum_.end(), [&](const Strum &s) { return s.button == button; }), strum_.end());
  auto it = chordHeld_.find(button);
  if (it == chordHeld_.end()) return;
  const int slot = chordSlot_[button];
  for (int n : it->second) {
    // Another button may hold the same pitch.
    bool still = false;
    for (auto &kv : chordHeld_)
      if (kv.first != button && chordSlot_[kv.first] == slot && std::count(kv.second.begin(), kv.second.end(), n)) still = true;
    if (!still) {
      DawEngine::instance().noteOff(slot, n);
      held_.erase({slot, n});
    }
  }
  chordHeld_.erase(it);
}

void Audio::arpLoop() {
  std::vector<int> on;  // notes the arp has sounding (Custom can play several at once)
  int lastSlot = -1, index = 0;
  bool aligned = false;
  std::mt19937 rnd(7);
  Uint64 next = SDL_GetPerformanceCounter(), offAt = 0;
  const double freq = (double)SDL_GetPerformanceFrequency();
  auto allOff = [&] {
    for (int n : on) DawEngine::instance().noteOff(lastSlot, n);
    on.clear();
  };
  while (arpRun_) {
    std::vector<int> held;
    Arp s;
    {
      std::lock_guard<std::mutex> l(arpMutex_);
      s = arp_;
      // PLAYED: in the order they were pressed; the others: low to high.
      std::vector<std::pair<unsigned, const std::vector<int> *>> keys;
      for (auto &kv : arpHeld_) keys.push_back({arpSeq_.count(kv.first) ? arpSeq_[kv.first] : 0, &kv.second});
      if (s.mode == 5) std::sort(keys.begin(), keys.end(), [](auto &x, auto &y) { return x.first < y.first; });
      for (auto &k : keys) held.insert(held.end(), k.second->begin(), k.second->end());
    }
    if (s.mode == 5) {  // drop repeats, keep the order
      std::vector<int> u;
      for (int n : held)
        if (std::find(u.begin(), u.end(), n) == u.end()) u.push_back(n);
      held = u;
    } else {
      std::sort(held.begin(), held.end());
      held.erase(std::unique(held.begin(), held.end()), held.end());
    }
    // OCT: the held notes, then again an octave up, ... (1-4 octaves). Custom: rows = held notes.
    std::vector<int> notes;
    const int octs = s.mode == 6 ? 1 : s.octaves;
    for (int o = 0; o < octs; o++)
      for (int n : held)
        if (n + 12 * o <= 127) notes.push_back(n + 12 * o);
    const Uint64 now = SDL_GetPerformanceCounter();
    const double tick = 60.0 / std::max(20.0, bpm_) / PPQ;  // seconds per tick
    if (!on.empty() && offAt && now >= offAt) allOff();  // GATE
    if (notes.empty()) {
      allOff();
      index = 0, aligned = false;
      next = now;
    } else if (now >= next) {
      if (index == 0 && !aligned && s.sync && DawEngine::instance().transport().playing) {
        // SYNC: the first note waits for the next step of the beat grid.
        const double pos = DawEngine::instance().transport().tick;
        const double wait = (std::ceil(pos / s.stepTicks) * s.stepTicks - pos) * tick;
        aligned = true;
        if (wait > 0.002) {
          next = now + (Uint64)(wait * freq);
          SDL_Delay(1);
          continue;
        }
      }
      allOff();
      const int n = (int)notes.size();
      std::vector<int> play;
      if (s.mode == 6) {  // CUSTOM: the step's rows (row 1 = the lowest held note); empty = rest
        const int step = index % std::max(1, s.len);
        const int mask = step < (int)s.grid.size() ? s.grid[step] : 0;
        for (int r = 0; r < 4; r++)
          if ((mask >> r) & 1 && r < n) play.push_back(notes[r]);
      } else {
        int pick;
        if (s.mode == 1 || s.mode == 5) pick = index % n;
        else if (s.mode == 2) pick = n - 1 - index % n;
        else if (s.mode == 3) {
          const int cycle = std::max(1, 2 * n - 2);
          const int k = index % cycle;
          pick = n == 1 ? 0 : k < n ? k : cycle - k;
        } else pick = (int)(rnd() % n);
        play.push_back(notes[pick]);
      }
      // SWING: even steps longer, odd steps shorter.
      const double len = s.stepTicks * (index % 2 == 0 ? 1 + s.swing : 1 - s.swing) * tick;
      index++;
      lastSlot = s.slot;
      for (int p : play) DawEngine::instance().noteOn(s.slot, p, 0.85f), on.push_back(p);
      next = now + (Uint64)(len * freq);
      offAt = s.gate < 0.999 ? now + (Uint64)(len * s.gate * freq) : 0;
    }
    SDL_Delay(1);
  }
}

void Audio::midiDown(int slot, int pitch, float vel) {
  DawEngine::instance().noteOn(slot, pitch, vel);
  held_.insert({slot, pitch});
}
void Audio::midiUp(int slot, int pitch) {
  DawEngine::instance().noteOff(slot, pitch);
  held_.erase({slot, pitch});
}

void Audio::preview(const Track &t, int pitch, float vel) {
  DawEngine::instance().noteOn(t.slot, pitch, vel);
  previews_.push_back({t.slot, pitch, SDL_GetTicks() + 220});
}

void Audio::tick() {
  const unsigned now = SDL_GetTicks();
  for (auto it = strum_.begin(); it != strum_.end();) {
    if ((int)(now - it->at) >= 0) {
      DawEngine::instance().noteOn(it->slot, it->pitch, it->vel);
      it = strum_.erase(it);
    } else ++it;
  }
  for (auto it = previews_.begin(); it != previews_.end();) {
    if ((int)(now - it->until) >= 0) {
      if (!held_.count({it->slot, it->pitch})) DawEngine::instance().noteOff(it->slot, it->pitch);
      it = previews_.erase(it);
    } else ++it;
  }
}

void Audio::allOff() {
  DawEngine::instance().allNotesOff();
  held_.clear();
  chordHeld_.clear();
  strum_.clear();
  std::lock_guard<std::mutex> l(arpMutex_);
  arpHeld_.clear();
  arpPressed_.clear();
}

// ---------------------------------------------------------------------------------------------
// Transport

void Audio::play() { DawEngine::instance().play(); }
void Audio::stop() { DawEngine::instance().stop(); }
void Audio::setPosition(double t) { DawEngine::instance().setPosition(t); }
void Audio::setMetronome(bool on) { DawEngine::instance().setMetronome(on); }
void Audio::click(bool accent) { DawEngine::instance().click(accent); }
bool Audio::loadVoices(const std::string &dir) {
  static const char *names[4] = {"one", "two", "three", "four"};
  for (int i = 0; i < 4; i++) {
    auto sd = std::make_shared<daw::SampleData>();
    std::string err;
    if (!decodeFile(dir + "/" + names[i] + ".wav", sd->data, sd->sampleRate, err)) return hasVoices = false;
    sd->frames = (int64_t)sd->data.size() / 2;
    float peak = 0;
    for (float x : sd->data) peak = std::max(peak, std::fabs(x));
    if (peak < 0.01f) return hasVoices = false;  // a silent file: use clicks instead
    DawEngine::instance().setVoice(i, sd);
  }
  std::fprintf(stderr, "[audio] spoken count-in loaded\n");
  return hasVoices = true;
}
void Audio::say(int number) { DawEngine::instance().voice(number - 1); }
bool Audio::playing() const { return DawEngine::instance().transport().playing; }
bool Audio::recording() const { return DawEngine::instance().transport().recording; }
double Audio::position() const { return DawEngine::instance().transport().tick; }
void Audio::startRecording() { DawEngine::instance().startRecording(DawEngine::kSourceNone); }

std::vector<Audio::RecEvent> Audio::takeRecorded() {
  std::vector<RecEvent> out;
  for (auto &n : DawEngine::instance().takeRecordedNotes()) out.push_back({n.slot, n.pitch, n.velocity, n.tick, n.on});
  return out;
}

void Audio::stopRecording(Project &p, bool keepPlaying) {
  auto &e = DawEngine::instance();
  const double endTick = e.transport().tick;
  auto res = e.stopRecording(keepPlaying);
  auto notes = e.takeRecordedNotes();
  struct Rec { int pitch; float vel; double on, off; };
  std::map<int, std::vector<Rec>> bySlot;
  std::map<std::pair<int, int>, Rec> open;
  for (auto &n : notes) {
    auto key = std::make_pair(n.slot, n.pitch);
    if (n.on) open[key] = {n.pitch, n.velocity, n.tick, 0};
    else if (open.count(key)) {
      Rec r = open[key];
      open.erase(key);
      r.off = std::max(n.tick, r.on + 30);
      bySlot[n.slot].push_back(r);
    }
  }
  for (auto &kv : open) {
    Rec r = kv.second;
    r.off = std::max(endTick, r.on + 30);
    bySlot[kv.first.first].push_back(r);
  }
  if (bySlot.empty()) return;
  double first = res.startTick;
  for (auto &kv : bySlot)
    for (auto &r : kv.second) first = std::min(first, r.on);
  const Pattern *at = nullptr;
  double offset = 0;
  if (!patternAt(p, first, at, offset)) return;
  Pattern *pat = nullptr;
  for (auto &x : p.patterns)
    if (x.id == at->id) pat = &x;
  const double base = first - offset;
  const double q = p.quantizeRecording ? PPQ / 4.0 : 1;
  auto snap = [&](double x) { return std::round(x / q) * q; };
  for (auto &kv : bySlot) {
    const Track *track = nullptr;
    for (auto &t : p.tracks)
      if (t.slot == kv.first) track = &t;
    if (!track) continue;
    for (auto &r : kv.second) {
      double tick = std::max(0.0, snap(r.on) - base);
      tick = std::fmod(tick, partLength(*pat, track->id));
      pat->notes[track->id].push_back({tick, std::max(q == 1 ? 30.0 : q, snap(r.off - r.on)), r.pitch, r.vel});
    }
  }
}

bool Audio::sounding(int slot, int pitch) const {
  uint64_t lo = 0, hi = 0;
  DawEngine::instance().sequencedNotes(slot, lo, hi);
  return pitch < 64 ? (lo >> pitch) & 1 : (hi >> (pitch - 64)) & 1;
}
bool Audio::lit(int slot, int pitch) const { return held_.count({slot, pitch}) || sounding(slot, pitch); }

SampleInfo Audio::sampleInfo(int slot, int pad) const {
  auto d = DawEngine::instance().samplerPadData(slot, pad);
  SampleInfo i;
  if (d) i.frames = d->frames, i.sampleRate = d->sampleRate;
  return i;
}

void Audio::peaks(int slot, int pad, long long start, long long end, int buckets, std::vector<float> &out) const {
  auto d = DawEngine::instance().samplerPadData(slot, pad);
  out.assign(buckets * 2, 0.0f);
  if (!d || d->frames <= 0) return;
  if (end < 0 || end > d->frames) end = d->frames;
  daw::computePeaks(*d, start, end, buckets, out.data());
}
