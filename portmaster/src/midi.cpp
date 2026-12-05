#include "midi.h"

#include <dirent.h>
#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <cstdlib>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <map>
#include <mutex>
#include <thread>

#include "app.h"

namespace {
std::mutex mu;
std::vector<MidiEvent> queue;
std::map<std::string, std::string> names;  // device path -> name
std::atomic<bool> running{false};
std::thread reader;

std::string cardName(int card) {
  std::ifstream f("/proc/asound/card" + std::to_string(card) + "/id");
  std::string s;
  std::getline(f, s);
  std::ifstream lf("/proc/asound/cards");
  std::string line;
  // "/proc/asound/cards" has " N [id   ]: driver - Long Name"
  while (std::getline(lf, line)) {
    int n = -1;
    if (std::sscanf(line.c_str(), " %d", &n) == 1 && n == card) {
      const auto dash = line.find(" - ");
      if (dash != std::string::npos) return line.substr(dash + 3);
    }
  }
  return s.empty() ? "MIDI device" : s;
}

struct Port {
  int fd;
  std::string path;
  int index = 0;  // port number on the device
  int running = 0, need = 0, have = 0;
  int data[2] = {0, 0};
  std::vector<int> sysex;
  bool inSysex = false;
};

// How many input ports a raw MIDI device has (/proc/asound/cardN/midiD lists "Input 0", ...).
int inputPorts(int card, int dev) {
  std::ifstream f("/proc/asound/card" + std::to_string(card) + "/midi" + std::to_string(dev));
  std::string line;
  int n = 0;
  while (std::getline(f, line))
    if (line.find("Input ") != std::string::npos) n++;
  return std::max(1, std::min(n, 8));
}

void loop() {
  std::vector<Port> ports;
  unsigned lastScan = 0;
  while (running) {
    const unsigned now = SDL_GetTicks();
    if (now - lastScan > 2000 || lastScan == 0) {
      lastScan = now;
      // New devices (plugged in while running too).
      const char *env = std::getenv("GB_MIDI_DIR");  // tests
      const std::string dir = env ? env : "/dev/snd";
      if (DIR *d = opendir(dir.c_str())) {
        while (dirent *e = readdir(d)) {
          int card, dev;
          if (std::sscanf(e->d_name, "midiC%dD%d", &card, &dev) != 2) continue;
          const std::string path = dir + "/" + e->d_name;
          if (std::any_of(ports.begin(), ports.end(), [&](const Port &p) { return p.path == path; })) continue;
          // Each open of the device gets its next free port (USB devices often have several:
          // the MPK mini IV sends its transport buttons on its second port).
          const int count = env ? 1 : inputPorts(card, dev);
          int opened = 0;
          for (int k = 0; k < count; k++) {
            const int fd = open(path.c_str(), O_RDONLY | O_NONBLOCK);
            if (fd < 0) break;
            Port p{fd, path};
            p.index = k;
            ports.push_back(p);
            opened++;
          }
          if (!opened) continue;
          std::lock_guard<std::mutex> l(mu);
          names[path] = cardName(card);
          std::fprintf(stderr, "[midi] opened %s (%s), %d port(s)\n", path.c_str(), names[path].c_str(), opened);
        }
        closedir(d);
      }
    }
    bool any = false;
    for (auto it = ports.begin(); it != ports.end();) {
      unsigned char buf[256];
      const ssize_t n = read(it->fd, buf, sizeof buf);
      if (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK) {
        // Unplugged.
        close(it->fd);
        const std::string path = it->path;
        it = ports.erase(it);
        if (std::none_of(ports.begin(), ports.end(), [&](const Port &p) { return p.path == path; })) {
          std::lock_guard<std::mutex> l(mu);
          names.erase(path);
        }
        continue;
      }
      for (ssize_t i = 0; i < n; i++) {
        const int b = buf[i];
        any = true;
        if (b >= 0xF8) continue;               // clock, active sensing...
        if (b == 0xF0) { it->inSysex = true, it->sysex.clear(), it->running = 0; continue; }
        if (b == 0xF7) {
          // MIDI Machine Control: F0 7F <id> 06 <command> F7 (1 stop, 2 play, 3 deferred play, 6 record).
          if (it->inSysex && it->sysex.size() >= 4 && it->sysex[0] == 0x7F && it->sysex[2] == 0x06) {
            std::lock_guard<std::mutex> l(mu);
            queue.push_back({0xF0, it->sysex[3], 0, it->index});
          }
          it->inSysex = false;
          continue;
        }
        if (b > 0xF0) { it->running = 0; continue; }
        if (it->inSysex) {
          if (it->sysex.size() < 64) it->sysex.push_back(b);
          continue;
        }
        if (b & 0x80) {
          it->running = b;
          it->have = 0;
          const int hi = b & 0xF0;
          it->need = hi == 0xC0 || hi == 0xD0 ? 1 : 2;
          continue;
        }
        if (!it->running) continue;
        it->data[it->have++] = b;
        if (it->have == it->need) {
          it->have = 0;
          std::lock_guard<std::mutex> l(mu);
          queue.push_back({it->running, it->data[0], it->need == 2 ? it->data[1] : 0, it->index});
        }
      }
      ++it;
    }
    if (!any) SDL_Delay(1);
  }
  for (auto &p : ports) close(p.fd);
}
}  // namespace

void Midi::start() {
  running = true;
  reader = std::thread(loop);
}
void Midi::stop() {
  running = false;
  if (reader.joinable()) reader.join();
}
std::vector<MidiEvent> Midi::take() {
  std::lock_guard<std::mutex> l(mu);
  std::vector<MidiEvent> out;
  out.swap(queue);
  return out;
}
std::vector<std::string> Midi::devices() {
  std::lock_guard<std::mutex> l(mu);
  std::vector<std::string> out;
  for (auto &kv : names)
    if (std::find(out.begin(), out.end(), kv.second) == out.end()) out.push_back(kv.second);
  return out;
}

// ---------------------------------------------------------------------------------------------
// What the messages do:
//  - keys play the selected track (chromatic, as played);
//  - MIDI channel 10 (pads on most controllers) plays the first drum/sampler track: notes
//    36-51 = pads A01-A16;
//  - mod wheel (CC 1): the DJ filter, like the right stick;
//  - knobs (CC 70-77, Akai's default): volume, pan, filter cutoff, resonance, delay mix,
//    reverb mix, tempo, master volume;
//  - sustain pedal (CC 64) holds notes.

static void noteTarget(App &a, int status, int note, int &trackIndex, int &pitch) {
  trackIndex = a.track, pitch = note;
  if ((status & 0x0F) == 9) {
    for (int i = 0; i < (int)a.p.tracks.size(); i++)
      if (hasPads(a.p.tracks[i].type)) { trackIndex = i; break; }
  }
  if (trackIndex < 0 || trackIndex >= (int)a.p.tracks.size()) { trackIndex = -1; return; }
  const Track &t = a.p.tracks[trackIndex];
  if (hasPads(t.type)) {
    // Pads: notes 36-51 (wrap other notes onto the 16 pads so any key plays something).
    pitch = PAD_BASE + (((note - PAD_BASE) % 16) + 16) % 16;
  }
}

void handleMidi(App &a, Midi &m) {
  static std::map<int, std::pair<int, int>> playing;  // (channel<<8 | note) -> (slot, pitch)
  static bool sustain = false;
  static std::vector<std::pair<int, int>> sustained;
  for (const MidiEvent &e : m.take()) {
    const int hi = e.status & 0xF0, ch = e.status & 0x0F;
    char msg[80];
    // Transport: MIDI Machine Control from any port, or the MPK mini IV's buttons on its
    // second port (CC 76 play/stop, 73 stop, 77 record; pressed = value above 0).
    if (e.status == 0xF0) {
      std::snprintf(msg, sizeof msg, "Transport (MMC %d) port %d", e.d1, e.port + 1);
      m.lastMessage = msg;
      if (e.d1 == 1) a.audio.playing() || a.audio.recording() ? a.togglePlay() : (void)0;
      else if (e.d1 == 2 || e.d1 == 3) { if (!a.audio.playing()) a.togglePlay(); }
      else if (e.d1 == 6) a.toggleRecord();
      else if (e.d1 == 5) a.audio.setPosition(0);
      continue;
    }
    if (hi == 0xB0 && e.port > 0) {
      std::snprintf(msg, sizeof msg, "Button CC %d = %d ch %d port %d", e.d1, e.d2, ch + 1, e.port + 1);
      m.lastMessage = msg;
      if (e.d2 == 0) continue;
      switch (e.d1) {
        case 76: a.togglePlay(); break;                                   // play / stop
        case 73: if (a.audio.playing() || a.audio.recording()) a.togglePlay(); a.audio.setPosition(0); break;  // stop
        case 77: a.toggleRecord(); break;                                 // record
        default: break;
      }
      continue;
    }
    if (hi == 0x90 && e.d2 > 0) {
      int ti, pitch;
      noteTarget(a, e.status, e.d1, ti, pitch);
      if (ti < 0) continue;
      const Track &t = a.p.tracks[ti];
      a.audio.midiDown(t.slot, pitch, std::max(0.05f, e.d2 / 127.0f));
      playing[(ch << 8) | e.d1] = {t.slot, pitch};
      if (hasPads(t.type)) a.padSel[t.id] = pitch - PAD_BASE;
      std::snprintf(msg, sizeof msg, "Note %s vel %d ch %d", noteName(e.d1).c_str(), e.d2, ch + 1);
      m.lastMessage = msg;
    } else if (hi == 0x80 || (hi == 0x90 && e.d2 == 0)) {
      auto it = playing.find((ch << 8) | e.d1);
      if (it == playing.end()) continue;
      if (sustain) sustained.push_back(it->second);
      else a.audio.midiUp(it->second.first, it->second.second);
      playing.erase(it);
    } else if (hi == 0xB0) {
      std::snprintf(msg, sizeof msg, "Knob CC %d = %d ch %d", e.d1, e.d2, ch + 1);
      m.lastMessage = msg;
      const float v = e.d2 / 127.0f;
      if (e.d1 == 64) {
        sustain = e.d2 >= 64;
        if (!sustain) {
          for (auto &s : sustained) a.audio.midiUp(s.first, s.second);
          sustained.clear();
        }
      } else if (e.d1 == 1) {
        // Mod wheel: 0 = off, up = low-pass closing.
        a.sweep(e.d2 < 3 ? 0.0f : -v, 0.0f);
      } else if (e.d1 >= 70 && e.d1 <= 77 && a.cur()) {
        const int k = e.d1 - 70, ti = a.track;
        a.edit([&](Project &q) {
          Track &t = q.tracks[ti];
          switch (k) {
            case 0: t.volume = v; break;
            case 1: t.pan = v * 2 - 1; break;
            case 2: t.fx.filterOn = v < 0.98f, t.fx.filterType = 0, t.fx.cutoff = 40.0f * std::pow(18000.0f / 40.0f, v); break;
            case 3: t.fx.resonance = v; break;
            case 4: t.fx.delayOn = v > 0.02f, t.fx.delayMix = v; break;
            case 5: t.fx.reverbOn = v > 0.02f, t.fx.reverbMix = v; break;
            case 6: q.bpm = std::round(60 + v * 120); break;
            case 7: q.masterVolume = v; break;
          }
        }, "midicc" + std::to_string(e.d1));
        static const char *what[8] = {"Volume", "Pan", "Filter", "Resonance", "Delay", "Reverb", "Tempo", "Master"};
        a.say(std::string(what[k]) + " " + std::to_string(int(v * 100)) + (k == 6 ? "" : "%"));
      }
    }
  }
}
