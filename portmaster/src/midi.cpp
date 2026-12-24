#include "midi.h"

#include <dirent.h>
#include <sys/ioctl.h>
#include <sound/asound.h>
#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <atomic>
#include <cerrno>
#include <cstdlib>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <map>
#include <mutex>
#include <thread>

#include "app.h"
#include "android.h"
#include "ble.h"
#include "gfx.h"
#include <set>

namespace {
std::mutex mu;
std::vector<MidiEvent> queue;
std::map<std::string, std::string> names;  // device path -> name
std::atomic<bool> running{false};
std::thread reader;
int wantPads[16] = {0};
unsigned char wantKeys[128] = {0};
bool keysChanged = false;
unsigned wantKeyRgb = 0xFFFFFF;
bool lumiTestWanted = false;

// ROLI LUMI Keys SysEx (reverse engineered: github.com/benob/LUMI-lights): F0 00 21 10 77 37
// <8 command bytes, 7 bits each, packed little-endian> <checksum> F7.
std::vector<unsigned char> lumiSysex(const std::vector<std::pair<unsigned, int>> &fields, unsigned char device = 0x37) {
  unsigned char c[8] = {0};
  int bit = 0;
  for (auto &f : fields)
    for (int i = 0; i < f.second; i++, bit++)
      if ((f.first >> i) & 1) c[bit / 7] |= (unsigned char)(1 << (bit % 7));
  int sum = 8;
  for (unsigned char b : c) sum = (sum * 3 + b) & 0xFF;
  std::vector<unsigned char> m = {0xF0, 0x00, 0x21, 0x10, 0x77, device};
  m.insert(m.end(), c, c + 8);
  m.push_back((unsigned char)(sum & 0x7F));
  m.push_back(0xF7);
  return m;
}

// Its own colour pattern gives way to a piano look: white keys white, black keys dark (single-
// colour mode, C major scale: exactly the white keys), and playing notes light in the track's
// colour (their velocity, see lumiVelocity).
std::vector<std::vector<unsigned char>> lumiLook(unsigned) {
  const unsigned r = 150, g = 150, b = 150;
  std::vector<std::vector<unsigned char>> out = {
      {0xF0, 0x00, 0x21, 0x10, 0x77, 0x00, 0x01, 0x01, 0x00, 0x5D, 0xF7}};  // hello (as ROLI's apps start)
  for (unsigned char dev : {(unsigned char)0x37, (unsigned char)0x00}) {   // the LUMI's id, and "any block"
    auto colour = [&](int id) { return lumiSysex({{0x10, 7}, {0x20u + 0x10u * id, 7}, {0x04, 5}, {b, 8}, {g, 8}, {r, 8}, {0xFF, 8}}, dev); };
    out.push_back(lumiSysex({{0x10, 7}, {0x40, 7}, {0x02, 5}, {1, 2}}, dev));  // colour mode: single colour
    out.push_back(lumiSysex({{0x10, 7}, {0x60, 7}, {0x02, 5}, {0, 9}}, dev));   // scale: major (10 60 02 00)
    out.push_back(lumiSysex({{0x10, 7}, {0x50, 7}, {0x00, 5}, {0, 9}}, dev));   // key: C (transpose 0)
    out.push_back(colour(0));                                                   // key colour
    out.push_back(colour(1));                                                   // root key colour
  }
  return out;
}
bool padsChanged = true;
int wantPlay = 0, wantRec = 0;  // MPK PLAY / REC button lights: (state << 8) | on (under mu)
double wantBpm = 120;  // the app's tempo, for MIDI clock (under mu)
std::string wantScreen[3];  // the MPK's 3 screen lines (under mu)
int wantScreenColour = 0;   // palette colour of its first line (the track's)
int screenGen = 0;          // bumped when they change

// --- Akai MPK mini IV pad lights -------------------------------------------------------------
// Protocol from Bitwig's open-source MPK mini IV extension: on the DAW port, a few SysEx messages
// (F0 47 00 5D <cmd> <len hi> <len lo> <payload> F7) take the pads over; then each pad's light
// is a note on (channel = brightness/animation 0-15, note 36-51 = pad, velocity = colour).
constexpr int MPK_PID = 0x5D;
std::vector<unsigned char> akai(int cmd, std::vector<unsigned char> payload = {}) {
  std::vector<unsigned char> m = {0xF0, 0x47, 0x00, MPK_PID, (unsigned char)cmd,
                                  (unsigned char)((payload.size() >> 7) & 0x7F), (unsigned char)(payload.size() & 0x7F)};
  m.insert(m.end(), payload.begin(), payload.end());
  m.push_back(0xF7);
  return m;
}

struct Out {
  int fd = -1;
  std::string path;
  int sent[16];
  unsigned startedAt = 0, lastQuery = 0;
  bool ready = false;
  int mode = -1;          // the MPK's own DAW / Plug-in switch: 0 DAW, 1 Plug-in, -1 not told yet
  bool askedDaw = false;
  double bpmSent = 0;      // tempo last shown on its screen
  unsigned bpmSeenAt = 0;  // when the app's tempo last changed (wait for the wheel to stop)
  double bpmSeen = 0;
  unsigned ownedAt = 0;  // when we last claimed its screen
  int screenSent = -1;   // screenGen last drawn
  int playSent = -1, recSent = -1;  // button lights last sent
};
std::map<std::string, bool> screenLost;  // device path -> the MPK took its screen back (reader thread)
std::map<std::string, int> mpkMode;  // device path -> mode reported on its input (reader thread)
std::string padNote;                  // message for the screen (under mu)

void put(int fd, const std::vector<unsigned char> &m) {
#ifdef __ANDROID__
  if (fd <= -1000) return androidMidiSend(-1000 - fd, m.data(), (int)m.size());  // via Android's MIDI
#else
  if (fd <= -1000) return bleSeqSend(-1000 - fd, m.data(), (int)m.size());  // a Bluetooth keyboard (ALSA sequencer)
#endif
  size_t off = 0;
  for (int tries = 0; off < m.size() && tries < 50; tries++) {
    const ssize_t n = write(fd, m.data() + off, m.size() - off);
    if (n > 0) off += n;
    else if (errno == EAGAIN) SDL_Delay(1);
    else break;
  }
}

// "Hello" with the tempo as text ("120.00"), as Bitwig sends it: the MPK shows it as BPM.
void sendTempo(int fd, double bpm) {
  char t[16];
  std::snprintf(t, sizeof t, "%.2f", std::clamp(bpm, 20.0, 300.0));
  const size_t n = std::strlen(t) + 1;  // with the ending 0
  std::vector<unsigned char> m = {0xF0, 0x47, 0x00, 0x03, 0x49, 0x00, (unsigned char)n};
  m.insert(m.end(), t, t + n);
  m.push_back(0xF7);
  put(fd, m);
}

void padsHello(int fd) {
  put(fd, {0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7});  // who are you
  double bpm;
  { std::lock_guard<std::mutex> l(mu); bpm = wantBpm; }
  sendTempo(fd, bpm);
  put(fd, akai(0x2A, {0x01}));  // pad mode
  put(fd, akai(0x2B));          // pads: lights are ours
  put(fd, akai(0x2D));          // ask DAW / plug-in mode
  put(fd, akai(0x3A));
  put(fd, akai(0x2E, {0x01}));  // pad notes come in on the DAW port (channel 10)
}

void padsGoodbye(int fd) {
  for (int i = 0; i < 16; i++) put(fd, {0x90, (unsigned char)(36 + i), 0});
  put(fd, {0x96, 76, 0}), put(fd, {0x96, 77, 0});  // PLAY / REC lights off
  put(fd, akai(0x2E, {0x00}));  // pads play on the normal MIDI port again
}

// Opens the "DAW" output port of an Akai MPK (named in the sound card's MIDI port list).
int openDawOut(int card, int dev) {
  const std::string ctl = "/dev/snd/controlC" + std::to_string(card);
  const int cfd = open(ctl.c_str(), O_RDWR | O_NONBLOCK);
  if (cfd < 0) return -1;
  int sub = -1, outputs = 0;
  for (int s = 0; s < 8; s++) {
    snd_rawmidi_info info{};
    info.device = dev, info.subdevice = s, info.stream = SNDRV_RAWMIDI_STREAM_OUTPUT;
    if (ioctl(cfd, SNDRV_CTL_IOCTL_RAWMIDI_INFO, &info) < 0) break;
    outputs++;
    const std::string name = (const char *)info.subname;
    std::fprintf(stderr, "[midi] card %d out %d: %s\n", card, s, name.c_str());
    if (name.find("DAW") != std::string::npos) { sub = s; break; }
  }
  // Ports without names (some kernels): the MPK mini IV's DAW port is its second one.
  if (sub < 0 && outputs >= 2) sub = 1;
  std::fprintf(stderr, "[midi] card %d: %d output port(s), pad lights on port %d\n", card, outputs, sub + 1);
  int fd = -1;
  if (sub >= 0 && ioctl(cfd, SNDRV_CTL_IOCTL_RAWMIDI_PREFER_SUBDEVICE, &sub) == 0) {
    const std::string path = "/dev/snd/midiC" + std::to_string(card) + "D" + std::to_string(dev);
    fd = open(path.c_str(), O_WRONLY | O_NONBLOCK);
    if (fd < 0) std::fprintf(stderr, "[midi] can't open %s for output: %s\n", path.c_str(), std::strerror(errno));
    int none = -1;
    ioctl(cfd, SNDRV_CTL_IOCTL_RAWMIDI_PREFER_SUBDEVICE, &none);
  }
  close(cfd);
  return fd;
}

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
  int profile = 0;  // PROFILE_*: from the device's name
  int running = 0, need = 0, have = 0;
  int data[2] = {0, 0};
  std::vector<int> sysex;
  bool inSysex = false;
};

// The controller profile for a device name: its own knob / button mapping.
int profileFor(std::string n) {
  for (auto &c : n) c = (char)std::toupper((unsigned char)c);
  if (n.find("MPK") != std::string::npos) return PROFILE_MPK;
  if (n.find("TINY") != std::string::npos || n.find("MIDIPLUS") != std::string::npos) return PROFILE_TINY;
  if (n.find("K-BOARD") != std::string::npos || n.find("KBOARD") != std::string::npos) return PROFILE_KBOARD;
  if (n.find("LUMI") != std::string::npos) return PROFILE_LUMI;
  return PROFILE_GENERIC;
}

// Keyboards whose keys light with the notes they receive: K-Board-C; ROLI LUMI Keys (its
// default firmware lights a key for each incoming note on, coloured by velocity).
bool keyLights(int profile) { return profile == PROFILE_KBOARD || profile == PROFILE_LUMI; }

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
  std::vector<Out> outs;
  // Midiplus Tiny+: the pads flash with the pattern (note on / off on channel 10, as its pads send).
  struct TinyOut { int fd; std::string path; int sent[16]; };
  std::vector<TinyOut> tinyOuts;
  // K-Board-C: its keys light with the notes that play (note on / off, channel 1).
  struct KeyOut { int fd; std::string path; unsigned char sent[128]; bool fold = false; unsigned rgbSent = 0xFF000000; Uint32 lookAt = 0; int looks = 0; };
  // LUMI Keys only light the 24 notes they have at their octave: learnt from the keys played on
  // them (start: C3 = 48); other notes light the same note in that range.
  std::map<std::string, int> lumiBase;
  std::vector<KeyOut> keyOuts;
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
          const std::string nm = cardName(card);
          int opened = 0;
          for (int k = 0; k < count; k++) {
            const int fd = open(path.c_str(), O_RDONLY | O_NONBLOCK);
            if (fd < 0) break;
            Port p{fd, path};
            p.index = k;
            p.profile = profileFor(nm);
            ports.push_back(p);
            opened++;
          }
          if (!opened) continue;
          if (!env && keyLights(profileFor(nm))) {
            const int ofd = open(path.c_str(), O_WRONLY | O_NONBLOCK);
            if (ofd >= 0) {
              KeyOut k{ofd, path, {}, profileFor(nm) == PROFILE_LUMI};
              keyOuts.push_back(k);
              std::lock_guard<std::mutex> l(mu);
              keysChanged = true;
              std::fprintf(stderr, "[midi] K-Board key lights on %s\n", nm.c_str());
            }
          }
          if (!env && profileFor(nm) == PROFILE_TINY) {
            const int ofd = open(path.c_str(), O_WRONLY | O_NONBLOCK);
            if (ofd >= 0) {
              TinyOut t{ofd, path, {}};
              std::fill(t.sent, t.sent + 16, -1);
              tinyOuts.push_back(t);
              std::fprintf(stderr, "[midi] Tiny+ pad lights on %s\n", nm.c_str());
            }
          }
          if (!env && nm.find("MPK") != std::string::npos) {
            Out o;
            o.fd = openDawOut(card, dev);
            o.path = path;
            if (o.fd >= 0) {
              padsHello(o.fd);
              o.startedAt = SDL_GetTicks();
              outs.push_back(o);
              std::fprintf(stderr, "[midi] pad lights on %s\n", nm.c_str());
            }
          }
          std::lock_guard<std::mutex> l(mu);
          names[path] = nm;
          std::fprintf(stderr, "[midi] opened %s (%s), %d port(s)\n", path.c_str(), names[path].c_str(), opened);
        }
        closedir(d);
      }
    }
#ifndef __ANDROID__
    // Bluetooth keyboards (BlueZ's sequencer clients), each as a pipe, like Android's.
    bleSeqPoll();
    for (auto &d : bleSeqTakeNew()) {
      const std::string path = "ble:" + d.name + ":" + std::to_string(d.fd);
      Port p{d.fd, path};
      p.profile = profileFor(d.name);
      ports.push_back(p);
      if (keyLights(p.profile)) {
        KeyOut k{-1000 - d.out, path, {}, p.profile == PROFILE_LUMI};
        keyOuts.push_back(k);
      }
      std::lock_guard<std::mutex> l(mu);
      names[path] = d.name;
      keysChanged = true;
    }
#endif
#ifdef __ANDROID__
    // Android: devices come from its MIDI service, each port as a pipe (android.cpp).
    for (auto &d : androidTakeNewMidiDevices()) {
      const std::string path = "android:" + std::to_string(d.id);
      for (size_t k = 0; k < d.fds.size(); k++) {
        Port p{d.fds[k], path};
        p.index = (int)k;
        p.profile = profileFor(d.name);
        ports.push_back(p);
      }
      if (keyLights(profileFor(d.name))) {
        KeyOut k{-1000 - d.id, path, {}, profileFor(d.name) == PROFILE_LUMI};
        keyOuts.push_back(k);
        std::lock_guard<std::mutex> l(mu);
        keysChanged = true;
      }
      if (profileFor(d.name) == PROFILE_TINY) {
        TinyOut t{-1000 - d.id, path, {}};
        std::fill(t.sent, t.sent + 16, -1);
        tinyOuts.push_back(t);
      }
      if (d.name.find("MPK") != std::string::npos) {
        Out o;
        o.fd = -1000 - d.id;
        o.path = path;
        padsHello(o.fd);
        o.startedAt = SDL_GetTicks();
        outs.push_back(o);
      }
      std::lock_guard<std::mutex> l(mu);
      names[path] = d.name;
    }
#endif
    bool any = false;
    for (auto it = ports.begin(); it != ports.end();) {
      unsigned char buf[256];
      const ssize_t n = read(it->fd, buf, sizeof buf);
      const bool ended = n == 0 && (it->path.rfind("android:", 0) == 0 || it->path.rfind("ble:", 0) == 0);  // pipe closed: unplugged
      if (ended || (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK)) {
        // Unplugged.
        close(it->fd);
        const std::string path = it->path;
        it = ports.erase(it);
        if (std::none_of(ports.begin(), ports.end(), [&](const Port &p) { return p.path == path; })) {
          std::lock_guard<std::mutex> l(mu);
          names.erase(path);
          for (auto o = outs.begin(); o != outs.end();)
            if (o->path == path) close(o->fd), o = outs.erase(o);
            else ++o;
          for (auto o = tinyOuts.begin(); o != tinyOuts.end();)
            if (o->path == path) { if (o->fd >= 0) close(o->fd); o = tinyOuts.erase(o); }
            else ++o;
          for (auto o = keyOuts.begin(); o != keyOuts.end();)
            if (o->path == path) { if (o->fd >= 0) close(o->fd); o = keyOuts.erase(o); }
            else ++o;
        }
        continue;
      }
      for (ssize_t i = 0; i < n; i++) {
        const int b = buf[i];
        any = true;
        if (b >= 0xF8) continue;               // clock, active sensing...
        if (b == 0xF0) { it->inSysex = true, it->sysex.clear(), it->running = 0; continue; }
        if (b == 0xF7) {
          // Akai: F0 47 7F 5D 2D 00 01 <mode> F7 = the DAW / Plug-in switch (answer or change).
          if (it->inSysex && it->sysex.size() >= 7 && it->sysex[0] == 0x47 && it->sysex[2] == MPK_PID && it->sysex[3] == 0x2D)
            mpkMode[it->path] = it->sysex[6] ? 1 : 0;
          // F0 47 7F 5D 19 00 00 F7: its own firmware drew on the screen; claim it back.
          if (it->inSysex && it->sysex.size() >= 6 && it->sysex[0] == 0x47 && it->sysex[2] == MPK_PID && it->sysex[3] == 0x19 &&
              it->sysex[4] == 0 && it->sysex[5] == 0)
            screenLost[it->path] = true;
          // MIDI Machine Control: F0 7F <id> 06 <command> F7 (1 stop, 2 play, 3 deferred play, 6 record).
          if (it->inSysex && it->sysex.size() >= 4 && it->sysex[0] == 0x7F && it->sysex[2] == 0x06) {
            std::lock_guard<std::mutex> l(mu);
            queue.push_back({0xF0, it->sysex[3], 0, it->index, it->profile});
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
          queue.push_back({it->running, it->data[0], it->need == 2 ? it->data[1] : 0, it->index, it->profile});
          if (it->profile == PROFILE_LUMI && (it->running & 0xF0) == 0x90 && it->data[1] > 0) {
            int &base = lumiBase.emplace(it->path, 48).first->second;
            const int nt = it->data[0];
            if (nt < base) base = nt / 12 * 12;
            else if (nt >= base + 24) base = nt / 12 * 12 - 12;
          }
        }
      }
      ++it;
    }
    // Pad lights: once the controller has had a moment to switch over, send what changed.
    {
      int want[16];
      bool changed;
      double bpm;
      {
        std::lock_guard<std::mutex> l(mu);
        bpm = wantBpm;
        std::copy(wantPads, wantPads + 16, want);
        changed = padsChanged;
        padsChanged = false;
      }
      for (Out &o : outs) {
        // Lights only work in the MPK's DAW mode; in Plug-in mode its pads belong to Akai's plug-ins.
        if (SDL_GetTicks() - o.lastQuery > 2000) o.lastQuery = SDL_GetTicks(), put(o.fd, akai(0x2D));
        const int mode = mpkMode.count(o.path) ? mpkMode[o.path] : -1;
        if (mode != o.mode) {
          std::fprintf(stderr, "[midi] MPK mode %s\n", mode == 1 ? "plug-in" : "DAW");
          o.mode = mode;
          if (mode == 1) {
            put(o.fd, akai(0x2E, {0x00}));  // pads play normally
            if (!o.askedDaw) {
              o.askedDaw = true;
              put(o.fd, akai(0x2D, {0x00}));  // ask it to switch to DAW mode
            }
            std::lock_guard<std::mutex> l(mu);
            padNote = "MPK is in Plug-in mode: press its DAW button for pad lights";
          } else {
            padsHello(o.fd);
            o.ready = false, o.startedAt = SDL_GetTicks();
            std::lock_guard<std::mutex> l(mu);
            if (o.askedDaw) padNote = "MPK pad lights on";
          }
        }
        if (o.mode == 1) continue;
        // Tempo on the MPK's screen: once the app's tempo has held still for a moment.
        if (bpm != o.bpmSeen) o.bpmSeen = bpm, o.bpmSeenAt = SDL_GetTicks();
        if (o.ready && bpm != o.bpmSent && SDL_GetTicks() - o.bpmSeenAt > 150) {
          o.bpmSent = bpm;
          sendTempo(o.fd, bpm);
          std::fill(o.sent, o.sent + 16, -1);  // in case the MPK starts its DAW session over
          changed = true;
        }
        // Its screen: ours in DAW mode (as Bitwig does), claimed again every 6 s or when it takes it back.
        if (o.ready) {
          std::string lines[3];
          int gen;
          {
            std::lock_guard<std::mutex> l(mu);
            gen = screenGen;
            for (int k = 0; k < 3; k++) lines[k] = wantScreen[k];
          }
          const bool lost = screenLost[o.path];
          if (lost || SDL_GetTicks() - o.ownedAt > 5800) {
            screenLost[o.path] = false;
            o.ownedAt = SDL_GetTicks();
            put(o.fd, akai(0x1C, {0x02}));
            o.screenSent = -1;  // draw everything again, as Bitwig does on taking the screen
          }
          if (o.screenSent != gen) {
            o.screenSent = gen;
            int colour;
            { std::lock_guard<std::mutex> l(mu); colour = wantScreenColour; }
            for (int k = 0; k < 3; k++) {
              put(o.fd, akai(0x11, {(unsigned char)k, (unsigned char)(k == 0 ? colour : 0)}));  // line colour first
              std::vector<unsigned char> pl = {0x02, (unsigned char)k};  // 24 pt font, line k
              for (char c : lines[k].substr(0, 31)) pl.push_back((unsigned char)c & 0x7F);
              pl.push_back(0);
              put(o.fd, akai(0x10, pl));
            }
          }
        }
        // PLAY / REC lights (note on: channel = solid / blink, velocity = on / off).
        if (o.ready) {
          int play, rec;
          { std::lock_guard<std::mutex> l(mu); play = wantPlay, rec = wantRec; }
          if (play != o.playSent) o.playSent = play, put(o.fd, {(unsigned char)(0x90 | (play >> 8)), 76, (unsigned char)(play & 1 ? 0x7F : 0)});
          if (rec != o.recSent) o.recSent = rec, put(o.fd, {(unsigned char)(0x90 | (rec >> 8)), 77, (unsigned char)(rec & 1 ? 0x7F : 0)});
        }
        if (!o.ready) {
          if (SDL_GetTicks() - o.startedAt < 400) continue;
          o.ready = true;
          o.ownedAt = 0, o.screenSent = -1, o.playSent = o.recSent = -1;
          o.bpmSent = 0;  // padsHello already sent it; send once more now it listens
          std::fill(o.sent, o.sent + 16, -1);
        } else if (!changed) continue;
        for (int i = 0; i < 16; i++) {
          if (o.sent[i] == want[i]) continue;
          o.sent[i] = want[i];
          put(o.fd, {(unsigned char)(0x90 | ((want[i] >> 8) & 0x0F)), (unsigned char)(36 + i), (unsigned char)(want[i] & 0x7F)});
        }
      }
      // K-Board-C: a key lights while its note plays.
      if (!keyOuts.empty()) {
        unsigned char keys[128];
        bool kc;
        {
          std::lock_guard<std::mutex> l(mu);
          std::copy(wantKeys, wantKeys + 128, keys);
          kc = keysChanged, keysChanged = false;
        }
        unsigned rgb;
        {
          std::lock_guard<std::mutex> l(mu);
          rgb = wantKeyRgb;
        }
        // Sent again a few times (Bluetooth can drop it while the LUMI is still waking up), and
        // every 10 s after that (it may switch back to its own pattern).
        const Uint32 now = SDL_GetTicks();
        for (KeyOut &o : keyOuts)
          if (o.fold && (o.rgbSent != rgb || (int)(now - o.lookAt) >= (o.looks < 5 ? 1500 : 10000))) {
            if (o.rgbSent != rgb) o.looks = 0;
            o.rgbSent = rgb, o.lookAt = now, o.looks++;
            for (auto &m : lumiLook(rgb)) put(o.fd, m), SDL_Delay(5);
          }
        // Colour test: lower octave's white keys at velocities 1..127 (channel 1), upper octave's
        // white keys at velocity 64 on channels 1..7. Then back to normal after 10 s.
        static Uint32 testUntil = 0;
        bool startTest;
        {
          std::lock_guard<std::mutex> l(mu);
          startTest = lumiTestWanted, lumiTestWanted = false;
        }
        if (startTest) {
          testUntil = now + 10000;
          static const int W[7] = {0, 2, 4, 5, 7, 9, 11}, V[7] = {1, 20, 40, 60, 80, 100, 127};
          for (KeyOut &o : keyOuts) {
            if (!o.fold) continue;
            const int base = lumiBase.count(o.path) ? lumiBase[o.path] : 48;
            for (int p = 0; p < 128; p++)
              if (o.sent[p]) put(o.fd, {0x80, (unsigned char)p, 0}), o.sent[p] = 0;
            for (int i = 0; i < 7; i++) {
              put(o.fd, {0x90, (unsigned char)(base + W[i]), (unsigned char)V[i]});
              put(o.fd, {(unsigned char)(0x90 + i), (unsigned char)(base + 12 + W[i]), 64});
            }
          }
        }
        if (testUntil && (int)(now - testUntil) >= 0) {
          testUntil = 0;
          for (KeyOut &o : keyOuts) {
            if (!o.fold) continue;
            for (int c = 0; c < 8; c++)
              for (int p = 0; p < 128; p++) put(o.fd, {(unsigned char)(0x80 + c), (unsigned char)p, 0});
          }
          kc = true;
        }
        if (testUntil) kc = false;
        static std::map<std::string, int> baseSent;
        for (KeyOut &o : keyOuts)
          if (o.fold && lumiBase.count(o.path) && baseSent[o.path] != lumiBase[o.path]) kc = true;  // its octave moved
        if (testUntil) kc = false;
        if (kc)
          for (KeyOut &o : keyOuts) {
            unsigned char k2[128];
            const unsigned char *want = keys;
            if (o.fold) {
              const int base = lumiBase.count(o.path) ? lumiBase[o.path] : 48;
              baseSent[o.path] = base;
              std::fill(k2, k2 + 128, 0);
              for (int p = 0; p < 128; p++) {
                if (!keys[p]) continue;
                const int q = p >= base && p < base + 24 ? p : base + ((p - base) % 12 + 12) % 12;
                if (q >= 0 && q < 128) k2[q] = keys[p];
              }
              want = k2;
            }
            for (int p = 0; p < 128; p++) {
              if (o.sent[p] == want[p]) continue;
              o.sent[p] = want[p];
              if (want[p]) put(o.fd, {0x90, (unsigned char)p, want[p]});
              else put(o.fd, {0x80, (unsigned char)p, 0x00});
            }
          }
      }
      // Tiny+: a pad lights while its sound plays (full brightness in the MPK's terms).
      for (TinyOut &o : tinyOuts)
        for (int i = 0; i < 16; i++) {
          const int on = (want[i] >> 8) >= 6 ? 1 : 0;
          if (o.sent[i] == on) continue;
          o.sent[i] = on;
          if (on) put(o.fd, {0x99, (unsigned char)(36 + i), 0x7F});
          else put(o.fd, {0x89, (unsigned char)(36 + i), 0x00});
        }
      if (std::any_of(outs.begin(), outs.end(), [](const Out &o) { return !o.ready; })) {
        std::lock_guard<std::mutex> l(mu);
        padsChanged = true;
      }
    }
    // MIDI clock (24 per beat) on the DAW port: the MPK's arpeggiator and tempo follow the app
    // when its clock is set to External.
    {
      static Uint64 next = 0;
      const Uint64 now = SDL_GetPerformanceCounter(), freq = SDL_GetPerformanceFrequency();
      double bpm;
      { std::lock_guard<std::mutex> l(mu); bpm = wantBpm; }
      const Uint64 step = (Uint64)(freq * 60.0 / (std::clamp(bpm, 20.0, 300.0) * 24));
      if (!next || (now > next && now - next > freq / 4)) next = now;  // first time, or fell far behind
      if (now >= next) {
        for (Out &o : outs) if (o.ready && o.mode != 1) put(o.fd, {0xF8});
        next += step;
      }
    }
    if (!any) SDL_Delay(1);
  }
  for (auto &o : outs) put(o.fd, akai(0x1C, {0x00})), padsGoodbye(o.fd), close(o.fd);
  for (auto &o : keyOuts) {
    for (int p = 0; p < 128; p++)
      if (o.sent[p]) put(o.fd, {0x80, (unsigned char)p, 0x00});
    if (o.fd >= 0) close(o.fd);
  }
  for (auto &o : tinyOuts) {
    for (int i = 0; i < 16; i++) put(o.fd, {0x89, (unsigned char)(36 + i), 0x00});
    if (o.fd >= 0) close(o.fd);
  }  // screen back to its firmware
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
std::string Midi::takePadNote() {
  std::lock_guard<std::mutex> l(mu);
  std::string s;
  s.swap(padNote);
  return s;
}

void Midi::setTransport(bool playing, bool recording, bool armed) {
  constexpr int SOLID = 6, DIM = 0, BLINK = 14;  // Bitwig's MPK states: 100%, 10%, blink every 1/4
  std::lock_guard<std::mutex> l(mu);
  wantPlay = playing ? (SOLID << 8 | 1) : (DIM << 8 | 1);
  wantRec = recording ? (BLINK << 8 | 1) : armed ? (SOLID << 8 | 1) : (DIM << 8 | 1);
}

void Midi::setTempo(double bpm) {
  std::lock_guard<std::mutex> l(mu);
  wantBpm = bpm;
}

void Midi::setScreen(const std::string &a, const std::string &b, const std::string &c, int colour) {
  std::lock_guard<std::mutex> l(mu);
  if (wantScreen[0] == a && wantScreen[1] == b && wantScreen[2] == c && wantScreenColour == colour) return;
  wantScreen[0] = a, wantScreen[1] = b, wantScreen[2] = c, wantScreenColour = colour;
  screenGen++;
}

void midiLumiTest() {
  std::lock_guard<std::mutex> l(mu);
  lumiTestWanted = true;
}

void Midi::setKeyColour(unsigned rgb) {
  std::lock_guard<std::mutex> l(mu);
  wantKeyRgb = rgb;
}

void Midi::setKeys(const unsigned char (&on)[128]) {
  std::lock_guard<std::mutex> l(mu);
  if (std::equal(on, on + 128, wantKeys)) return;
  std::copy(on, on + 128, wantKeys);
  keysChanged = true;
}

void Midi::setPads(const int (&state)[16]) {
  std::lock_guard<std::mutex> l(mu);
  if (std::equal(state, state + 16, wantPads)) return;
  std::copy(state, state + 16, wantPads);
  padsChanged = true;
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
//  - MIDI channel 10 (pads on most controllers) plays the selected drum/sampler track (or the
//    first one when a synth is selected): notes
//    36-51 = pads A01-A16;
//  - mod wheel (CC 1): the DJ filter, like the right stick;
//  - knobs (CC 70-77, Akai's default; CC 24-31 relative in the MPK's DAW mode): the mix (volume,
//    pan, filter, resonance, delay, reverb, master, tempo); with the MPK's SHIFT held, what's
//    printed under them (arpeggiator division, swing, mode, octaves, latch, sync, gate; BPM);
//  - sustain pedal (CC 64) holds notes.

// The track the controller's pads play: the selected one if it has pads, else the first that does.
static int padTrack(const App &a) {
  if (a.track >= 0 && a.track < (int)a.p.tracks.size() && hasPads(a.p.tracks[a.track].type)) return a.track;
  for (int i = 0; i < (int)a.p.tracks.size(); i++)
    if (hasPads(a.p.tracks[i].type)) return i;
  return -1;
}

static void noteTarget(App &a, int status, int note, int &trackIndex, int &pitch) {
  trackIndex = a.track, pitch = note;
  if ((status & 0x0F) == 9) trackIndex = padTrack(a);
  if (trackIndex < 0 || trackIndex >= (int)a.p.tracks.size()) { trackIndex = -1; return; }
  const Track &t = a.p.tracks[trackIndex];
  if (hasPads(t.type)) {
    // Pads: notes 36-51 (wrap other notes onto the 16 pads so any key plays something).
    pitch = PAD_BASE + (((note - PAD_BASE) % 16) + 16) % 16;
  }
}

// Knob k (0-7), as labelled on the MPK mini IV: 1 DIVISION (arp rate), 2 SWING, 3 MODE (arp off /
// up / down / up-down / random), 4 OCT (arp octaves), 5 LATCH, 6 SYNC, 7 GATE, 8 BPM. They set the
// selected track's arpeggiator, which plays the keys you hold. Absolute (v 0-1, CC 70-77) or, when
// delta != 0, relative steps (the MPK's DAW-mode knobs).
static void arpKnob(App &a, int k, float v, int delta) {
  if (!a.cur()) return;
  const int ti = a.track;
  static int acc[8] = {0};
  int step = 0;  // for list-like settings: one step per few knob clicks
  if (delta) {
    acc[k] += delta;
    if (std::abs(acc[k]) >= 3) step = acc[k] > 0 ? 1 : -1, acc[k] = 0;
    if ((k == 0 || k == 2 || k == 3 || k == 4 || k == 5) && !step) return;
  }
  std::string msg;
  a.edit([&](Project &q) {
    Keys &x = q.tracks[ti].keys;
    switch (k) {
      case 0: x.arpRate = delta ? std::clamp(x.arpRate + step, 0, 4) : std::min(4, (int)(v * 5)); msg = std::string("Arp division ") + ARP_RATES[x.arpRate]; break;
      case 1: x.arpSwing = delta ? std::clamp(x.arpSwing + delta, 50, 75) : 50 + (int)std::lround(v * 25); msg = "Arp swing " + std::to_string(x.arpSwing) + "%"; break;
      case 2: x.arp = delta ? std::clamp(x.arp + step, 0, ARP_MODES - 1) : std::min(ARP_MODES - 1, (int)(v * ARP_MODES)); msg = std::string("Arp ") + ARP_NAMES[x.arp]; break;
      case 3: x.arpOct = delta ? std::clamp(x.arpOct + step, 1, 4) : 1 + std::min(3, (int)(v * 4)); msg = "Arp octaves " + std::to_string(x.arpOct); break;
      case 4: x.arpLatch = delta ? step > 0 : v > 0.5f; msg = std::string("Arp latch ") + (x.arpLatch ? "on" : "off"); break;
      case 5: x.arpSync = delta ? step > 0 : v > 0.5f; msg = std::string("Arp sync ") + (x.arpSync ? "on" : "off"); break;
      case 6: x.arpGate = delta ? std::clamp(x.arpGate + delta * 2, 10, 100) : 10 + (int)std::lround(v * 90); msg = "Arp gate " + std::to_string(x.arpGate) + "%"; break;
      case 7: q.bpm = delta ? std::clamp(q.bpm + delta, 30.0, 300.0) : std::round(60 + v * 120); msg = "Tempo " + std::to_string((int)std::round(q.bpm)) + " BPM"; break;
    }
  }, "midicc" + std::to_string(k));
  if (k < 7) a.audio.arpSettings(a.p.tracks[ti]);
  if (k < 7 && hasPads(a.p.tracks[ti].type)) msg += " (plays on synth tracks)";
  a.say(msg);
}

// ---------------------------------------------------------------------------------------------
// MPK data wheel held + pad: shortcuts (pads 1-8 = bank A, 9-16 = bank B). Holding the wheel
// lights the pads and shows what each one does. (The MPK keeps SHIFT + pad for its own functions.)
namespace {
bool mpkShift = false;  // the MPK's SHIFT (its own SHIFT + pad functions stay on the MPK)
bool mpkFn = false;     // the data wheel held down: Groovebox's function key (wheel + pad)
bool fnUsed = false;    // a pad was used while it was held (so its release isn't a click)
bool tapHeld = false;   // TAP TEMPO held: the wheel sets the tempo
const char *BUTTON_KEYS[5] = {"ARP", "LATCH", "NOTE REPEAT", "TAP TEMPO", "BANK A/B"};
// Only TAP TEMPO gets a new job; the others keep the MPK's own (greyed out).
const char *BUTTON_NAMES[5] = {"Arpeggiator", "Latch", "Note repeat", "Track menu", "Bank A/B"};
const bool BUTTON_OURS[5] = {false, false, false, true, false};
int padBank = 0;        // the MPK's pad bank: 0 A (pads 1-8), 1 B (9-16), from BANK A/B and pad notes
int panel = 0;
int lastKnob = -1;
bool bankInMenu = false, bankTapped = false;
bool bankDown[2] = {false, false};  // BANK < / BANK > held now  // BANK < held in a menu / TAP TEMPO pressed meanwhile
std::string lastPlayed;   // the MPK screen: the pad / note played last ("A01 Kick", "C4 E4 G4")
std::vector<int> heldNotes;  // keys held now, for chords
int panelTop = 1 << 20;  // where the panel drawn last starts on screen      // knob panel: the knob turned last (highlighted; the wheel press resets it)          // on screen: 1 pad shortcuts (SHIFT + BANK <), 2 knobs (SHIFT + BANK >)
std::set<int> shiftNotes;  // pads pressed as shortcuts (their release is ignored)
// The pad panel's 4 banks of 8 (turn the wheel while BANK - is held), and the knob panel's 4 banks.
const char *BANK_NAMES[4] = {"Project", "Track", "Edit", "Go"};
const char *SHIFT_NAMES[32] = {
    "Update", "Save", "Click", "Count-in", "‹ Pattern", "Pattern ›", "‹ Track", "Track ›",
    "Show bars", "Mute", "Solo", "Snap 1/16", "Tracks", "Piano roll", "Pads", "Mixer",
    "Undo", "Redo", "Song loop", "Song / Pat", "New pattern", "Copy pattern", "Track menu", "To start",
    "Sound", "Song", "Project", "Play / stop", "Record", "Tap tempo", "Sounds online", "Duplicate track"};
const char *KNOB_BANKS[4] = {"Mix", "Arpeggiator", "Effects", "Synth"};
// Synth bank: these synth parameters (osc mix, cutoff, resonance, env amount, amp A D S R).
const int SYNTH_KNOBS[8] = {4, 5, 6, 7, 12, 13, 14, 15};
std::string synthText(int i, float v) {
  const SynthParamDef &d = SYNTH_PARAMS[i];
  char b[24];
  switch (d.kind) {
    case 4: std::snprintf(b, sizeof b, "%.0f/%.0f", (1 - v) * 100, v * 100); break;
    case 5: std::snprintf(b, sizeof b, v >= 1000 ? "%.1f kHz" : "%.0f Hz", v >= 1000 ? v / 1000 : v); break;
    case 6: std::snprintf(b, sizeof b, "%.0f%%", v * 100); break;
    case 7: std::snprintf(b, sizeof b, "%.1f oct", v); break;
    case 8: std::snprintf(b, sizeof b, v < 1 ? "%.0f ms" : "%.2f s", v < 1 ? v * 1000 : v); break;
    default: std::snprintf(b, sizeof b, "%.2f", v);
  }
  return b;
}
int padPage = 0, knobPage = 0;  // the bank each panel shows
int lastPad = -1;               // pad panel: the shortcut pressed last (highlighted)
}  // namespace

bool midiShift() { return panel == 1; }

// Shortcut colours by row, unlike the drum pads' rainbow: 1-4 app (amber), 5-8 move (cyan),
// 9-12 track (violet), 13-16 pages (green).
static std::string shortcutColor(int pad) {
  // Every shortcut pad its own colour, from a palette and order unlike the drum pads' (each bank
  // starts further along it, so the banks look different too).
  static const char *pal[8] = {"#14B8A6", "#EC4899", "#84CC16", "#F59E0B", "#38BDF8", "#FB7185", "#34D399", "#A78BFA"};
  return pal[(pad % 8 + (pad / 8) * 3) % 8];
}

static void shiftPad(App &a, int k) {
  const int n = (int)a.p.tracks.size(), np = (int)a.p.patterns.size();
  switch (k) {
    case 0:
      if (a.upd.available > buildNumber()) installUpdate(a);
      else checkUpdate(a, false);
      break;
    case 1: a.save(); a.say("Saved"); break;
    case 2:
      a.edit([](Project &q) { q.metronome = !q.metronome; });
      a.say(std::string("Metronome ") + (a.p.metronome ? "on" : "off"));
      break;
    case 3: {
      a.edit([](Project &q) { q.countIn = (std::clamp(q.countIn, 0, 2) + 1) % 3; });
      static const char *CI[3] = {"Count-in off", "Count-in 1 bar", "Count-in 2 bars"};
      a.say(CI[a.p.countIn]);
      break;
    }
    case 4: case 5: {
      if (!np) break;
      int i = 0;
      for (int j = 0; j < np; j++)
        if (a.p.patterns[j].id == a.p.activePattern) i = j;
      i = (i + (k == 5 ? 1 : np - 1)) % np;
      a.edit([&](Project &q) { q.activePattern = q.patterns[i].id; });
      a.say("Editing " + a.pat()->name);
      break;
    }
    case 6: case 7:
      if (!n) break;
      a.selectTrack(((a.track + (k == 7 ? 1 : -1)) % n + n) % n);
      a.say("Track " + std::to_string(a.track + 1) + ": " + a.p.tracks[a.track].name);
      break;
    case 8: a.page = PTracks; a.toggleExpand(); break;
    case 9: case 10:
      if (!a.cur()) break;
      a.edit([&](Project &q) {
        Track &t = q.tracks[a.track];
        if (k == 9) t.mute = !t.mute;
        else t.solo = !t.solo;
      });
      a.say(a.cur()->name + (k == 9 ? (a.cur()->mute ? " muted" : " unmuted") : (a.cur()->solo ? " solo" : " solo off")));
      break;
    case 11:
      a.edit([](Project &q) { q.quantizeRecording = !q.quantizeRecording; });
      a.say(a.p.quantizeRecording ? "Recording snaps to 1/16" : "Recording not snapped");
      break;
    case 12: a.page = PTracks; break;
    case 13: a.page = PRoll; break;
    case 14: a.page = PPads; break;
    case 15: a.page = PMixer; break;
    case 16: a.doUndo(); break;
    case 17: a.doRedo(); break;
    case 18:
      a.edit([](Project &q) { q.loopOn = !q.loopOn; });
      a.say(std::string("Song loop ") + (a.p.loopOn ? "on" : "off"));
      break;
    case 19:
      a.edit([](Project &q) { q.songMode = !q.songMode; });
      a.say(a.p.songMode ? "Song mode" : "Pattern mode");
      break;
    case 20: case 21: {
      const std::string from = a.p.activePattern;
      a.edit([&](Project &q) {
        const Pattern *src = nullptr;
        size_t at = q.patterns.size();
        for (size_t i = 0; i < q.patterns.size(); i++)
          if (q.patterns[i].id == from) src = &q.patterns[i], at = i + 1;
        Pattern x = newPattern(q, k == 21 ? src : nullptr);
        q.patterns.insert(q.patterns.begin() + std::min(at, q.patterns.size()), x);
        q.activePattern = x.id;
      });
      a.say((k == 21 ? "Copied to " : "New: ") + a.pat()->name);
      break;
    }
    case 22: a.quickMenu(); panel = 0; break;
    case 23: a.audio.setPosition(0); a.say("To the start"); break;
    case 24: a.page = PSound; break;
    case 25: a.page = PSong; break;
    case 26: a.page = PProject; break;
    case 27: a.togglePlay(); break;
    case 28: a.toggleRecord(); break;
    case 29: a.tapTempo(); break;
    case 30: openCloud(a); panel = 0; break;
    case 31:  // as the track menu's "Duplicate track"
      if (!a.cur()) break;
      if (a.p.tracks.size() >= (size_t)MAX_TRACKS) { a.say("16 tracks at most"); break; }
      a.edit([&](Project &q) {
        Track src = q.tracks[a.track];
        Track nt = newTrack(q, src.type);
        const std::string id = nt.id;
        const int slot = nt.slot;
        nt = src;
        nt.id = id, nt.slot = slot, nt.name = src.name + " copy";
        for (auto &pt : q.patterns)
          if (pt.notes.count(src.id)) pt.notes[id] = pt.notes[src.id];
        q.tracks.insert(q.tracks.begin() + a.track + 1, nt);
      });
      a.selectTrack(a.track + 1);
      a.say("Duplicated: " + a.cur()->name);
      break;
  }
}

// The panels' 4 banks, as tabs (the wheel turns through them).
static void drawBankTabs(int x, int y, int w, const char *const *names, int cur, bool padColours) {
  const int tw = w / 4;
  for (int i = 0; i < 4; i++) {
    const bool on = i == cur;
    static const char *bankCol[4] = {"#F59E0B", "#38BDF8", "#A78BFA", "#34D399"};
    const Color c = padColours ? hex(bankCol[i]) : C::accent;
    gfx::round(x + i * tw + 3, y, tw - 6, 28, 8, on ? mix(C::panel, c, 0.45f) : C::panel);
    gfx::text(x + i * tw + tw / 2, y + 14, std::to_string(i + 1) + " " + names[i], 13, on ? C::text : C::dim, TCenter, on, tw - 12);
  }
}

// SHIFT held on the MPK: what the knobs and buttons do now (as printed on the MPK), with the
// selected track's arpeggiator values, in a sheet across the bottom like the pad shortcuts.
static void drawKnobHelp(const App &a, int W, int H) {
  const Track *t = a.p.tracks.empty() ? nullptr : &a.p.tracks[std::clamp(a.track, 0, (int)a.p.tracks.size() - 1)];
  const Keys k = t ? t->keys : Keys{};
  const bool roll = a.page == PRoll && knobPage == 0;  // piano roll: SHIFT gives its knobs' second jobs
  const bool arp = mpkShift && !roll;  // SHIFT: what's printed under the knobs (the arpeggiator)
  const int bank = arp ? 1 : knobPage;
  auto pct = [](float v) { return std::to_string((int)std::round(v * 100)) + "%"; };
  std::string mixVals[8];
  if (t) {
    const int pan = (int)std::round(t->pan * 100);
    mixVals[0] = pct(t->volume);
    mixVals[1] = pan == 0 ? "C" : (pan < 0 ? "L" : "R") + std::to_string(std::abs(pan));
    mixVals[2] = t->fx.filterOn ? std::to_string((int)t->fx.cutoff) + " Hz" : "Off";
    mixVals[3] = pct(t->fx.resonance);
    mixVals[4] = t->fx.delayOn ? pct(t->fx.delayMix) : "Off";
    mixVals[5] = t->fx.reverbOn ? pct(t->fx.reverbMix) : "Off";
  }
  mixVals[6] = pct(a.p.masterVolume);
  mixVals[7] = std::to_string((int)std::round(a.p.bpm));
  static const char *mixNames[8] = {"Volume", "Pan", "Filter", "Resonance", "Delay", "Reverb", "Master", "BPM"};
  const std::string arpVals[8] = {ARP_RATES[std::clamp(k.arpRate, 0, 4)], std::to_string(k.arpSwing) + "%", ARP_NAMES[std::clamp(k.arp, 0, ARP_MODES - 1)],
                               std::to_string(k.arpOct) + (k.arpOct > 1 ? " oct" : " oct"), k.arpLatch ? "On" : "Off", k.arpSync ? "On" : "Off",
                               std::to_string(k.arpGate) + "%", std::to_string((int)std::round(a.p.bpm))};
  static const char *arpNames[8] = {"Division", "Swing", "Mode", "Oct", "Latch", "Sync", "Gate", "BPM"};
  // Effects and Synth banks.
  static const char *fxNames[8] = {"Filter type", "Cutoff", "Resonance", "Delay time", "Feedback", "Delay mix", "Reverb size", "Reverb mix"};
  std::string fxVals[8];
  if (t) {
    static const char *FT[3] = {"Low-pass", "High-pass", "Band-pass"};
    fxVals[0] = t->fx.filterOn ? FT[std::clamp(t->fx.filterType, 0, 2)] : "Off";
    fxVals[1] = std::to_string((int)t->fx.cutoff) + " Hz";
    fxVals[2] = pct(t->fx.resonance);
    char b[16];
    std::snprintf(b, sizeof b, "%g beat", t->fx.delayBeats);
    fxVals[3] = b;
    fxVals[4] = pct(t->fx.delayFeedback);
    fxVals[5] = t->fx.delayOn ? pct(t->fx.delayMix) : "Off";
    fxVals[6] = pct(t->fx.reverbSize);
    fxVals[7] = t->fx.reverbOn ? pct(t->fx.reverbMix) : "Off";
  }
  static const char *synNames[8] = {"Osc mix", "Cutoff", "Resonance", "Env amount", "Attack", "Decay", "Sustain", "Release"};
  std::string synVals[8];
  for (int i = 0; i < 8; i++) synVals[i] = "-";
  if (t && t->type == TrackType::Synth && t->synth.size() >= SYNTH_PARAMS.size())
    for (int i = 0; i < 8; i++) synVals[i] = synthText(SYNTH_KNOBS[i], t->synth[SYNTH_KNOBS[i]]);
  std::string rollVals[8];
  const char *rollNames[8];
  rollKnobNames(mpkShift, rollNames);
  if (roll) rollKnobValues(const_cast<App &>(a), mpkShift, rollVals);
  const char *const *allNames[4] = {roll ? rollNames : mixNames, arpNames, fxNames, synNames};
  const std::string *allVals[4] = {roll ? rollVals : mixVals, arpVals, fxVals, synVals};
  const char *const *names = allNames[bank];
  const std::string *vals = allVals[bank];
  const int cw = std::min(170, (W - 60) / 4), ch = std::min(78, (H - 260) / 2), head = 46, bh = 44;
  const int ph = head + ch * 2 + bh + 22;
  const int x0 = (W - cw * 4) / 2, y0 = H - ph;
  panelTop = y0;
  // Only as wide as the panel itself (no grey band across the whole screen).
  gfx::round(x0 - 14, y0, cw * 4 + 28, ph, 18, C::raised);
  gfx::rect(x0 - 14, y0 + 18, cw * 4 + 28, ph - 18, C::raised);
  gfx::text(x0 + 4, y0 + 26, "Knobs", 18, C::text, TLeft, true);  // (hold the wheel + turn a knob: reset)
  const char *tabs[4] = {a.page == PRoll ? "Piano roll" : KNOB_BANKS[0], KNOB_BANKS[1], KNOB_BANKS[2], KNOB_BANKS[3]};
  drawBankTabs(x0 + 70, y0 + 12, cw * 4 - 74, tabs, bank, false);
  for (int i = 0; i < 8; i++) {  // as on the MPK: knobs 1-4 on top, 5-8 below
    const int x = x0 + (i % 4) * cw, y = y0 + head + (i / 4) * ch;
    gfx::round(x + 4, y + 4, cw - 8, ch - 8, 10, C::panel);
    if (i == lastKnob) gfx::roundFrame(x + 4, y + 4, cw - 8, ch - 8, 10, C::accent, 3);  // turned last
    const int r = std::min(16, ch / 4);
    gfx::round(x + 14, y + ch / 2 - r, r * 2, r * 2, r, hex("#2a2a30"));
    gfx::roundFrame(x + 14, y + ch / 2 - r, r * 2, r * 2, r, hex("#9a9aa2"), 1);
    gfx::text(x + 14 + r, y + ch / 2, std::to_string(i + 1), 12, C::white, TCenter, true);  // on the dark knob
    gfx::text(x + 22 + r * 2, y + ch / 2 - 11, names[i], 13, C::dim, TLeft, true, cw - r * 2 - 30);
    gfx::text(x + 22 + r * 2, y + ch / 2 + 11, vals[i], 17, C::text, TLeft, true, cw - r * 2 - 30);
  }
  // The buttons: what they do, or with SHIFT their SHIFT functions (dim: not used by Groovebox yet).
  static const char *plain[5] = {"Undo", "Loop", "Play / stop", "Record", "Overdub"};
  static const char *shifted[5] = {"Redo", "Global", "Continue", "Quantize", "Automation"};
  static const bool usedPlain[5] = {true, true, true, true, true}, usedShift[5] = {true, false, false, true, false};
  const char *const *btn = mpkShift ? shifted : plain;
  const bool *used = mpkShift ? usedShift : usedPlain;
  const int bw = cw * 4 / 5, by = y0 + head + ch * 2 + 6;
  for (int i = 0; i < 5; i++) {
    const int x = x0 + i * bw;
    gfx::round(x + 4, by, bw - 8, bh - 8, 8, used[i] ? C::panel : mix(C::panel, C::raised, 0.6f));
    std::string label = btn[i];
    if (mpkShift && i == 3) label += a.p.quantizeRecording ? ": on" : ": off";
    if (!mpkShift && i == 1) label += a.p.loopOn ? ": on" : ": off";
    gfx::text(x + bw / 2, by + (bh - 8) / 2, label, 13, used[i] ? C::text : C::dim, TCenter, true, bw - 14);
  }
}

int midiPanelTop() { return panel ? panelTop : 1 << 20; }

void drawShiftHelp(const App &a, int W, int H) {
  if (panel == 2) return drawKnobHelp(a, W, H);
  if (panel != 1) return;
  // Like an MPC's 4 x 4 pads: 1-4 on the bottom row up to 13-16 on top (MPK bank A = 1-8,
  // bank B = 9-16), in a sheet across the bottom of the screen.
  const int cw = std::min(170, (W - 60) / 4), ch = std::min(70, (H - 200) / 4), fs = 16;
  const int bh = 36;  // the row of the MPK's 5 buttons under its pads (one line, as on the knob panel)
  const int head = 46, ph = head + ch * 2 + 8 + bh + 12;
  const int x0 = (W - cw * 4) / 2, y0 = H - ph;
  panelTop = y0;
  // Only as wide as the panel itself (no grey band across the whole screen).
  gfx::round(x0 - 14, y0, cw * 4 + 28, ph, 18, C::raised);
  gfx::rect(x0 - 14, y0 + 18, cw * 4 + 28, ph - 18, C::raised);
  gfx::text(x0 + 4, y0 + 26, "Pads", 18, C::text, TLeft, true);
  drawBankTabs(x0 + 70, y0 + 12, cw * 4 - 74, BANK_NAMES, padPage, true);
  // The MPK's 8 pads (1-4 bottom row, 5-8 top, as on the MPK) in the bank picked with the wheel.
  for (int pad = padPage * 8; pad < padPage * 8 + 8; pad++) {
    const int i = pad % 8;
    const int x = x0 + (i % 4) * cw, y = y0 + head + (1 - i / 4) * ch;
    const Color pc = mix(C::panel, hex(shortcutColor(pad)), 0.22f);
    gfx::round(x + 4, y + 4, cw - 8, ch - 8, 10, pc);
    if (pad == lastPad) gfx::roundFrame(x + 4, y + 4, cw - 8, ch - 8, 10, C::accent, 3);  // pressed last
    gfx::text(x + 14, y + 18, std::to_string(i + 1), 12, C::dim, TLeft, true);
    gfx::text(x + cw / 2, y + ch / 2 + 6, SHIFT_NAMES[pad], fs, C::text, TCenter, true, cw - 16);
  }
  // The 5 buttons under the pads, with their functions while BANK - is held.
  const int by = y0 + head + ch * 2 + 8, bw = cw * 4 / 5;
  for (int i = 0; i < 5; i++) {
    const int bx = x0 + i * bw;
    const bool ours = BUTTON_OURS[i];
    gfx::round(bx + 4, by, bw - 8, bh, 8, ours ? C::panel : mix(C::panel, C::raised, 0.6f));
    gfx::text(bx + bw / 2, by + bh / 2, BUTTON_NAMES[i], 13, ours ? C::text : C::dim, TCenter, true, bw - 14);
  }
}

// Knobs without SHIFT: the mix (1 volume, 2 pan, 3 filter, 4 resonance, 5 delay, 6 reverb,
// 7 master, 8 tempo). With SHIFT held: what's printed under them (the arpeggiator and BPM).
static void mixKnob(App &a, int k, float v, int delta) {
  if (!a.cur()) return;
  const int ti = a.track;
  const Track &cur = a.p.tracks[ti];
  float now = 0;
  switch (k) {
    case 0: now = cur.volume; break;
    case 1: now = (cur.pan + 1) / 2; break;
    case 2: now = cur.fx.filterOn ? std::log(cur.fx.cutoff / 40.0f) / std::log(18000.0f / 40.0f) : 1.0f; break;
    case 3: now = cur.fx.resonance; break;
    case 4: now = cur.fx.delayOn ? cur.fx.delayMix : 0; break;
    case 5: now = cur.fx.reverbOn ? cur.fx.reverbMix : 0; break;
    case 6: now = a.p.masterVolume; break;
    case 7: now = (a.p.bpm - 60) / 120.0f; break;
  }
  if (delta) v = std::clamp(now + delta * (k == 7 ? 1.0f / 120 : 0.01f), 0.0f, 1.0f);
  a.edit([&](Project &q) {
    Track &t = q.tracks[ti];
    switch (k) {
      case 0: t.volume = v; break;
      case 1: t.pan = v * 2 - 1; break;
      case 2: t.fx.filterOn = v < 0.98f, t.fx.filterType = 0, t.fx.cutoff = 40.0f * std::pow(18000.0f / 40.0f, v); break;
      case 3: t.fx.resonance = v; break;
      case 4: t.fx.delayOn = v > 0.02f, t.fx.delayMix = v; break;
      case 5: t.fx.reverbOn = v > 0.02f, t.fx.reverbMix = v; break;
      case 6: q.masterVolume = v; break;
      case 7: q.bpm = std::round(60 + v * 120); break;
    }
  }, "midicc" + std::to_string(k));
  static const char *what[8] = {"Volume", "Pan", "Filter", "Resonance", "Delay", "Reverb", "Master", "Tempo"};
  a.say(k == 7 ? "Tempo " + std::to_string((int)std::round(a.p.bpm)) + " BPM" : std::string(what[k]) + " " + std::to_string(int(v * 100)) + "%");
}

// Effects bank: filter type, cutoff, resonance, delay time / feedback / mix, reverb size / mix.
static void fxKnob(App &a, int k, int delta) {
  if (!a.cur() || !delta) return;
  const int ti = a.track;
  static int acc[8] = {0};
  int step = 0;
  if (k == 0 || k == 3) {  // list-like: one step per few clicks
    acc[k] += delta;
    if (std::abs(acc[k]) < 3) return;
    step = acc[k] > 0 ? 1 : -1, acc[k] = 0;
  }
  static const float BEATS[6] = {0.25f, 0.5f, 0.75f, 1, 1.5f, 2};
  std::string msg;
  a.edit([&](Project &q) {
    Fx &f = q.tracks[ti].fx;
    auto lin = [&](float &x, float lo, float hi) { x = std::clamp(x + delta * 0.01f * (hi - lo), lo, hi); };
    switch (k) {
      case 0: {  // off, low-pass, high-pass, band-pass
        int v = f.filterOn ? f.filterType + 1 : 0;
        v = std::clamp(v + step, 0, 3);
        f.filterOn = v > 0;
        if (v) f.filterType = v - 1;
        static const char *FT[4] = {"Filter off", "Low-pass", "High-pass", "Band-pass"};
        msg = FT[v];
        break;
      }
      case 1: f.filterOn = true, f.cutoff = std::clamp(f.cutoff * std::pow(2.0f, delta / 12.0f), 40.0f, 18000.0f);
        msg = "Cutoff " + std::to_string((int)f.cutoff) + " Hz"; break;
      case 2: lin(f.resonance, 0, 1); msg = "Resonance " + std::to_string((int)std::round(f.resonance * 100)) + "%"; break;
      case 3: {
        int i = 0;
        for (int j = 0; j < 6; j++) if (std::abs(BEATS[j] - f.delayBeats) < std::abs(BEATS[i] - f.delayBeats)) i = j;
        f.delayBeats = BEATS[std::clamp(i + step, 0, 5)];
        char b[24]; std::snprintf(b, sizeof b, "Delay %g beat", f.delayBeats); msg = b;
        break;
      }
      case 4: lin(f.delayFeedback, 0, 0.95f); f.delayOn = true; msg = "Feedback " + std::to_string((int)std::round(f.delayFeedback * 100)) + "%"; break;
      case 5: lin(f.delayMix, 0, 1); f.delayOn = f.delayMix > 0.02f; msg = "Delay mix " + std::to_string((int)std::round(f.delayMix * 100)) + "%"; break;
      case 6: lin(f.reverbSize, 0, 1); f.reverbOn = true; msg = "Reverb size " + std::to_string((int)std::round(f.reverbSize * 100)) + "%"; break;
      case 7: lin(f.reverbMix, 0, 1); f.reverbOn = f.reverbMix > 0.02f; msg = "Reverb mix " + std::to_string((int)std::round(f.reverbMix * 100)) + "%"; break;
    }
  }, "midifx" + std::to_string(k));
  a.say(msg);
}

// Synth bank: osc mix, cutoff, resonance, env amount, amp attack / decay / sustain / release.
static void synthKnob(App &a, int k, int delta) {
  if (!a.cur() || !delta) return;
  const int ti = a.track;
  if (a.p.tracks[ti].type != TrackType::Synth || a.p.tracks[ti].synth.size() < SYNTH_PARAMS.size()) return a.say("Synth knobs: pick a synth track");
  const int i = SYNTH_KNOBS[k];
  const SynthParamDef &d = SYNTH_PARAMS[i];
  a.edit([&](Project &q) {
    float &x = q.tracks[ti].synth[i];
    if (d.log) x = std::clamp(x * std::pow(d.max / d.min, delta / 100.0f), d.min, d.max);
    else x = std::clamp(x + delta * (d.max - d.min) / 100.0f, d.min, d.max);
  }, "syn" + std::to_string(i));
  a.say(std::string(d.label) + " " + synthText(i, a.p.tracks[ti].synth[i]));
}

static void resetKnob(App &a, int k);
bool resetHeld = false;  // knob panel open + data wheel held: turning a knob resets it

static void knob(App &a, int k, float v, int delta) {
  if (panel == 2) lastKnob = k;
  if (panel == 2 && resetHeld) return resetKnob(a, k);  // BANK > + wheel held + turn: back to default
  if (knobPage == 0 && a.page == PRoll) return rollKnob(a, k, delta, mpkShift);  // piano roll (SHIFT: second jobs)
  const int bank = mpkShift ? 1 : knobPage;  // the bank picked on the knob panel (SHIFT: arpeggiator)
  if (bank == 1) arpKnob(a, k, v, delta);
  else if (bank == 2) fxKnob(a, k, delta);
  else if (bank == 3) synthKnob(a, k, delta);
  else mixKnob(a, k, v, delta);
}

// Knob panel open + wheel press: the knob turned last goes back to its default.
static void resetKnob(App &a, int k) {
  if (!a.cur() || k < 0) return;
  const int ti = a.track;
  const int bank = mpkShift ? 1 : knobPage;
  const bool arp = bank == 1;
  if (bank == 0 && a.page == PRoll) return;  // piano roll knobs move the cursor and notes: nothing to reset
  if (bank == 2 || bank == 3) {
    if (bank == 3 && (a.p.tracks[ti].type != TrackType::Synth || a.p.tracks[ti].synth.size() < SYNTH_PARAMS.size())) return;
    a.edit([&](Project &q) {
      Track &t = q.tracks[ti];
      const Fx df;
      if (bank == 3) { t.synth[SYNTH_KNOBS[k]] = SYNTH_PRESETS[0].values[SYNTH_KNOBS[k]]; return; }
      switch (k) {
        case 0: t.fx.filterOn = df.filterOn, t.fx.filterType = df.filterType; break;
        case 1: t.fx.cutoff = df.cutoff; break;
        case 2: t.fx.resonance = df.resonance; break;
        case 3: t.fx.delayBeats = df.delayBeats; break;
        case 4: t.fx.delayFeedback = df.delayFeedback; break;
        case 5: t.fx.delayOn = df.delayOn, t.fx.delayMix = df.delayMix; break;
        case 6: t.fx.reverbSize = df.reverbSize; break;
        case 7: t.fx.reverbOn = df.reverbOn, t.fx.reverbMix = df.reverbMix; break;
      }
    }, "midireset" + std::to_string(bank * 8 + k));
    static const char *fxWhat[8] = {"Filter type", "Cutoff", "Resonance", "Delay time", "Feedback", "Delay mix", "Reverb size", "Reverb mix"};
    return a.say(std::string(bank == 3 ? SYNTH_PARAMS[SYNTH_KNOBS[k]].label : fxWhat[k]) + " reset");
  }
  static const char *mixWhat[8] = {"Volume", "Pan", "Filter", "Resonance", "Delay", "Reverb", "Master", "Tempo"};
  static const char *arpWhat[8] = {"Arp division", "Arp swing", "Arp mode", "Arp octaves", "Arp latch", "Arp sync", "Arp gate", "Tempo"};
  a.edit([&](Project &q) {
    Track &t = q.tracks[ti];
    const Track dt;
    const Project dp;
    if (k == 7) { q.bpm = dp.bpm; return; }
    if (arp) {
      const Keys dk;
      Keys &x = t.keys;
      switch (k) {
        case 0: x.arpRate = dk.arpRate; break;
        case 1: x.arpSwing = dk.arpSwing; break;
        case 2: x.arp = dk.arp; break;
        case 3: x.arpOct = dk.arpOct; break;
        case 4: x.arpLatch = dk.arpLatch; break;
        case 5: x.arpSync = dk.arpSync; break;
        case 6: x.arpGate = dk.arpGate; break;
      }
      return;
    }
    switch (k) {
      case 0: t.volume = dt.volume; break;
      case 1: t.pan = dt.pan; break;
      case 2: t.fx.filterOn = dt.fx.filterOn, t.fx.cutoff = dt.fx.cutoff; break;
      case 3: t.fx.resonance = dt.fx.resonance; break;
      case 4: t.fx.delayOn = dt.fx.delayOn, t.fx.delayMix = dt.fx.delayMix; break;
      case 5: t.fx.reverbOn = dt.fx.reverbOn, t.fx.reverbMix = dt.fx.reverbMix; break;
      case 6: q.masterVolume = dp.masterVolume; break;
    }
  }, "midireset" + std::to_string(k));
  if (arp && k < 7) a.audio.arpSettings(a.p.tracks[ti]);
  a.say(std::string(arp ? arpWhat[k] : mixWhat[k]) + " reset");
}

unsigned midiActivity = 0;

void handleMidi(App &a, Midi &m) {
  if (std::getenv("GB_TEST_SHIFT")) panel = 1;  // tests
  if (const char *k = std::getenv("GB_TEST_KNOBS")) mpkShift = std::string(k) == "arp", panel = 2;
  if (const char *pg = std::getenv("GB_TEST_BANK")) padPage = knobPage = std::atoi(pg), lastPad = padPage * 8 + 2, lastKnob = 1;
  static std::map<int, std::pair<int, int>> playing;  // (channel<<8 | note) -> (slot, pitch)
  static bool sustain = false;
  static std::vector<std::pair<int, int>> sustained;
  const std::vector<MidiEvent> events = m.take();
  if (!events.empty()) midiActivity = SDL_GetTicks();
  for (const MidiEvent &e : events) {
    const int hi = e.status & 0xF0, ch = e.status & 0x0F;
    char msg[80];
    // Transport: MIDI Machine Control from any port, or the MPK mini IV's buttons on its
    // DAW port (see below).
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
      // The MPK mini IV's buttons on its DAW port (CC numbers from Bitwig's MPK mini IV script):
      // 76 play/stop, 77 record, 78 overdub, 74 loop, 73 undo (SHIFT + undo = redo),
      // 82 tap tempo (SHIFT + tap = metronome), 17 = SHIFT held.
      std::snprintf(msg, sizeof msg, "Button CC %d = %d ch %d port %d", e.d1, e.d2, ch + 1, e.port + 1);
      m.lastMessage = msg;
      if (e.d1 == 17) {
        mpkShift = e.d2 > 0;
        continue;
      }
      // The data wheel: turn = move (up / down in menus, left / right on pages); click = A;
      // hold + pad = a shortcut.
      if (e.d1 == 12) {  // BANK A/B
        if (e.d2) padBank ^= 1;
        continue;
      }
      if (e.d1 == 13 && (panel == 2 || resetHeld)) {  // knob panel: hold the wheel, turn a knob to reset it
        resetHeld = e.d2 > 0 && panel == 2;
        fnUsed = true;  // (its release is not a click)
        continue;
      }
      if (e.d1 == 13) {
        if (e.d2 > 0) fnUsed = false;
        else {
          mpkFn = false;
          if (!fnUsed && a.virtualButton) a.virtualButton(A, true), a.virtualButton(A, false);
        }
        continue;
      }
      // Hold BANK < (-): the pad shortcuts on screen, hold BANK > (+): the knobs.
      // SHIFT + BANK < / >: the previous / next tab (Tracks, Piano roll, Pads...), like L1 / R1.
      if (e.d1 == 80 || e.d1 == 81) {
        const int want = e.d1 == 80 ? 1 : 2;
        bool modal = !a.menu.empty() || a.browsing || a.cloud.open;
        // BANK < + BANK > together: the page's own menu (what Y opens on that page).
        bankDown[e.d1 - 80] = e.d2 > 0;
        if (e.d2 && bankDown[0] && bankDown[1]) {  // ... and again to close it (toggle)
          panel = 0, bankInMenu = false;
          if (a.virtualButton) a.virtualButton(modal ? B : Y, true), a.virtualButton(modal ? B : Y, false);
          continue;
        }
        if (modal) {  // in a menu or list: BANK < closes it (B); BANK > the next page (round to the first)
          panel = 0;
          if (e.d1 == 80) {
            // Closes when let go (so BANK < + TAP TEMPO can close the track menu it opened).
            if (e.d2) bankInMenu = true, bankTapped = false;
            else if (bankTapped) bankInMenu = false;  // TAP did the toggling: letting go does nothing
            else if (bankInMenu) {
              bankInMenu = false;
              if (!bankTapped && a.virtualButton) a.virtualButton(B, true), a.virtualButton(B, false);
            }
            continue;
          }
          if (!e.d2) continue;
          auto nextPage = [](int sel, int page, int n) {
            if (n <= 0) return 0;
            const int next = (sel / page + 1) * page;
            return next >= n ? 0 : next;
          };
          if (!a.menu.empty()) a.menuSel = nextPage(a.menuSel, std::max(1, a.menuVisible), (int)a.menu.size());
          else if (a.browsing) a.browseSel = nextPage(a.browseSel, 8, (int)a.browseItems.size());
          continue;
        }
        if (e.d2 && mpkShift) {
          panel = 0;
          if (a.virtualButton) a.virtualButton(e.d1 == 80 ? L1 : R1, true), a.virtualButton(e.d1 == 80 ? L1 : R1, false);
        } else if (e.d2) {
          // Opens on the bank that goes with the page on screen.
          if (want == 1) {
            padPage = a.page == PTracks ? 1 : a.page == PRoll ? 2 : a.page == PPads || a.page == PSound || a.page == PSong ? 3 : 0;
            lastPad = -1;
          } else {
            const Track *t = a.cur();
            knobPage = a.page == PSound ? (t && t->type == TrackType::Synth ? 3 : 2) : 0;
            lastKnob = -1;
          }
          panel = want;
        }  // held: its panel, and the pads / knobs do what it shows
        else if (panel == want) panel = 0, resetHeld = false;  // let go: gone
        continue;
      }
      // BANK < held + TAP TEMPO: the quick menu on / off, every time (never the tempo).
      if (e.d1 == 82 && bankDown[0]) {
        if (e.d2) {
          bankTapped = true, panel = 0;
          if (!a.menu.empty()) {
            if (a.virtualButton) a.virtualButton(B, true), a.virtualButton(B, false);
          } else a.quickMenu();
        }
        continue;
      }
      // BANK - held: TAP TEMPO = the track menu.
      if (panel == 1 && e.d1 == 82) {
        if (e.d2) a.quickMenu(), panel = 0;  // the menu takes over: the panel goes
        continue;
      }
      if (e.d1 == 82 && e.d2 == 0) { tapHeld = false; continue; }
      if (e.d1 == 14 && e.d2 && tapHeld) {  // TAP TEMPO held + wheel: tempo up / down by 1
        const int d = e.d2 < 64 ? e.d2 : e.d2 - 128;
        a.edit([d](Project &q) { q.bpm = std::clamp(std::round(q.bpm) + d, 30.0, 300.0); }, "bpm");
        a.say("Tempo " + std::to_string((int)std::round(a.p.bpm)) + " BPM");
        continue;
      }
      if (e.d1 == 14 && panel && e.d2) {  // a panel open: the wheel picks its bank (4 each)
        const int d = e.d2 < 64 ? 1 : -1;
        int &pg = panel == 1 ? padPage : knobPage;
        pg = (pg + d + 4) % 4;
        if (panel == 1) lastPad = -1; else lastKnob = -1;
        continue;
      }
      if (e.d1 == 14) {
        if (!e.d2 || !a.virtualButton) continue;
        const bool up = e.d2 < 64;
        const bool list = !a.menu.empty() || a.browsing || a.page == PSound || a.page == PProject || a.page == PSong;
        // SHIFT + turn: up / down (on Tracks, the track).
        const Btn b = list || mpkShift ? (up ? Down : Up) : (up ? Right : Left);
        const int steps = std::min(8, up ? (int)e.d2 : 128 - (int)e.d2);
        for (int s = 0; s < steps; s++) a.virtualButton(b, true), a.virtualButton(b, false);
        if (mpkFn) fnUsed = true;
        continue;
      }
      // DAW-mode knobs 1-8: CC 24-31, relative (1-63 up, 65-127 down).
      if (e.d1 >= 24 && e.d1 <= 31) {
        if (e.d2) knob(a, e.d1 - 24, 0, e.d2 < 64 ? e.d2 : e.d2 - 128);
        continue;
      }
      if (e.d2 == 0) continue;
      switch (e.d1) {
        case 76: a.togglePlay(); break;
        case 77:  // Rec; SHIFT + Rec = QUANTIZE (snap recorded notes)
          if (mpkShift) {
            a.edit([](Project &q) { q.quantizeRecording = !q.quantizeRecording; });
            a.say(a.p.quantizeRecording ? "Quantize on: recording snaps to 1/16" : "Quantize off");
          } else a.toggleRecord();
          break;
        case 78: a.toggleRecord(); break;
        case 74:
          a.edit([](Project &q) { q.loopOn = !q.loopOn; });
          a.say(std::string("Song loop ") + (a.p.loopOn ? "on" : "off") + (a.p.songMode ? "" : " (patterns always loop)"));
          break;
        case 73: mpkShift ? a.doRedo() : a.doUndo(); break;
        case 82:
          tapHeld = true;
          if (mpkShift) {
            a.edit([](Project &q) { q.metronome = !q.metronome; });
            a.say(std::string("Metronome ") + (a.p.metronome ? "on" : "off"));
          } else a.tapTempo();
          break;
        default: break;
      }
      continue;
    }
    if (hi == 0x90 && e.d2 > 0 && ch == 9 && e.d1 >= 36 && e.d1 <= 51) padBank = e.d1 >= 44;  // a pad tells its bank
    if (hi == 0x90 && e.d2 > 0 && ch == 9 && e.d1 >= 36 && e.d1 <= 51 && !a.menu.empty()) {  // a menu open: pad n picks row n
      // Pads 1-8: rows 1-8 on screen; SHIFT + pad (or bank B, pads 9-16): rows 9-16.
      const int row = a.menuFirst + (e.d1 - 36) % 8 + (mpkShift || e.d1 >= 44 ? 8 : 0);
      if (row < (int)a.menu.size()) {
        auto fn = a.menu[row].fn;
        a.menu.clear();
        if (fn) fn();
      }
      shiftNotes.insert((ch << 8) | e.d1);  // its release isn't a note either
      continue;
    }
    if (hi == 0x90 && e.d2 > 0 && panel == 1 && ch == 9 && e.d1 >= 36 && e.d1 <= 51) {
      lastPad = padPage * 8 + (e.d1 - 36) % 8;
      shiftPad(a, lastPad);  // the shortcut panel open + pad: a shortcut, not a note
      fnUsed = true;
      shiftNotes.insert((ch << 8) | e.d1);
      continue;
    }
    if ((hi == 0x80 || (hi == 0x90 && e.d2 == 0)) && shiftNotes.erase((ch << 8) | e.d1)) continue;
    {  // Pads page, synth track: the controller's pads play the 8 chord pads (pad n = button n,
       // bank B / pads 9-16 the same 8), like the sampler's pads play its pads.
      static std::map<int, std::pair<int, int>> chordPads;  // key -> (track index, degree)
      const int key = (ch << 8) | e.d1;
      if ((hi == 0x80 || (hi == 0x90 && e.d2 == 0)) && chordPads.count(key)) {
        const auto [cti, deg] = chordPads[key];
        chordPads.erase(key);
        if (cti < (int)a.p.tracks.size()) a.audio.degreeUp(a.p.tracks[cti], 300 + deg);
        a.degreeLit[deg] = false;
        continue;
      }
      Track *ct = a.cur();
      if (hi == 0x90 && e.d2 > 0 && ch == 9 && e.d1 >= 36 && e.d1 <= 51 && a.page == PPads && ct && !hasPads(ct->type)) {
        const int deg = (e.d1 - 36) % 8;
        chordPads[key] = {a.track, deg};
        a.audio.degreeDown(*ct, 300 + deg, 0, degreeNotes(*ct, deg), std::max(0.05f, e.d2 / 127.0f));
        a.degreeLit[deg] = true;
        lastPlayed = degreeLabel(*ct, deg);
        continue;
      }
    }
    if (hi == 0x90 && e.d2 > 0) {
      int ti, pitch;
      noteTarget(a, e.status, e.d1, ti, pitch);
      if (ti < 0) continue;
      const Track &t = a.p.tracks[ti];
      const bool chord = !hasPads(t.type) && t.keys.chord > 0;
      if (!hasPads(t.type) && a.audio.arpMidiDown(t, pitch, chord ? chordNotes(t, pitch) : std::vector<int>{})) {
        playing[(ch << 8) | e.d1] = {-1 - ti, pitch};  // through the arpeggiator
      } else if (chord) {  // CHORD: the key plays the track's chord (and its strum)
        a.audio.degreeDown(t, 200000 + pitch, 0, chordNotes(t, pitch), std::max(0.05f, e.d2 / 127.0f));
        playing[(ch << 8) | e.d1] = {-100000 - ti, pitch};
      } else {
        a.audio.midiDown(t.slot, pitch, std::max(0.05f, e.d2 / 127.0f));
        playing[(ch << 8) | e.d1] = {t.slot, pitch};
      }
      if (hasPads(t.type)) a.padSel[t.id] = pitch - PAD_BASE;
      if (hasPads(t.type)) {
        const Pad &d = t.pads[std::clamp(pitch - PAD_BASE, 0, 15)];
        lastPlayed = padName(pitch - PAD_BASE) + (d.label.empty() ? "" : " " + d.label);
      } else {
        if (std::find(heldNotes.begin(), heldNotes.end(), pitch) == heldNotes.end()) heldNotes.push_back(pitch);
        std::sort(heldNotes.begin(), heldNotes.end());
        lastPlayed.clear();
        for (int n : heldNotes) lastPlayed += (lastPlayed.empty() ? "" : " ") + noteName(n);
      }
      std::snprintf(msg, sizeof msg, "Note %s vel %d ch %d", noteName(e.d1).c_str(), e.d2, ch + 1);
      m.lastMessage = msg;
    } else if (hi == 0x80 || (hi == 0x90 && e.d2 == 0)) {
      auto it = playing.find((ch << 8) | e.d1);
      if (it == playing.end()) continue;
      heldNotes.erase(std::remove(heldNotes.begin(), heldNotes.end(), it->second.second), heldNotes.end());
      if (it->second.first <= -100000) {
        const int ti = -100000 - it->second.first;
        if (ti < (int)a.p.tracks.size()) a.audio.degreeUp(a.p.tracks[ti], 200000 + it->second.second);
        playing.erase(it);
        continue;
      }
      if (it->second.first < 0) {
        const int ti = -1 - it->second.first;
        if (ti < (int)a.p.tracks.size()) a.audio.arpMidiUp(a.p.tracks[ti], it->second.second);
        playing.erase(it);
        continue;
      }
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
      } else if (e.profile == PROFILE_TINY && (e.d1 == 93 || e.d1 == 91 || e.d1 == 71 || e.d1 == 74)) {
        // Midiplus Tiny+ (its factory CCs): K1-K4 = volume, pan, filter, resonance of the track.
        const int k = e.d1 == 93 ? 0 : e.d1 == 91 ? 1 : e.d1 == 71 ? 2 : 3;
        mixKnob(a, k, v, 0);
      } else if (e.d1 >= 70 && e.d1 <= 77) {
        knob(a, e.d1 - 70, e.d2 / 127.0f, 0);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Pad lights, like an MPC: pads with a sound glow softly in the track's colour, the selected pad
// a little brighter, and a pad flashes full while its sound plays (by hand or from the pattern).
// Empty pads stay dark.
namespace {
const int PALETTE[][4] = {
    {2, 0x7F, 0x7F, 0x7F}, {3, 0xFF, 0xFF, 0xFF}, {4, 0xFF, 0x4C, 0x4C}, {5, 0xFF, 0x00, 0x00}, {8, 0xFF, 0xBD, 0x6C},
    {9, 0xFF, 0x54, 0x00}, {12, 0xFF, 0xFF, 0x4C}, {13, 0xFF, 0xFF, 0x00}, {16, 0x88, 0xFF, 0x4C}, {17, 0x54, 0xFF, 0x00},
    {20, 0x4C, 0xFF, 0x4C}, {21, 0x00, 0xFF, 0x00}, {24, 0x4C, 0xFF, 0x5E}, {25, 0x00, 0xFF, 0x19}, {28, 0x4C, 0xFF, 0x88},
    {29, 0x00, 0xFF, 0x55}, {32, 0x4C, 0xFF, 0xB7}, {33, 0x00, 0xFF, 0x99}, {36, 0x4C, 0xC3, 0xFF}, {37, 0x00, 0xA9, 0xFF},
    {40, 0x4C, 0x88, 0xFF}, {41, 0x00, 0x55, 0xFF}, {44, 0x4C, 0x4C, 0xFF}, {45, 0x00, 0x00, 0xFF}, {48, 0x87, 0x4C, 0xFF},
    {49, 0x54, 0x00, 0xFF}, {52, 0xFF, 0x4C, 0xFF}, {53, 0xFF, 0x00, 0xFF}, {56, 0xFF, 0x4C, 0x87}, {57, 0xFF, 0x00, 0x54},
    {60, 0xFF, 0x15, 0x00}, {84, 0xFF, 0x4A, 0x00}, {94, 0xD3, 0x1D, 0xFF}, {95, 0xFF, 0x00, 0x5D}, {96, 0xFF, 0x7F, 0x00},
    {98, 0x90, 0xFF, 0x00}, {109, 0xFF, 0xE1, 0x26}, {116, 0x8E, 0x66, 0xFF}};

int paletteIndex(const std::string &hexColor) {
  unsigned v = 0x808080;
  std::sscanf(hexColor.c_str() + (hexColor[0] == '#'), "%x", &v);
  int r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  // LEDs wash out pastel colours: match the fully saturated version of the hue.
  const int lo = std::min({r, g, b}), hi = std::max({r, g, b});
  if (hi - lo > 40) {
    r = (r - lo) * 255 / (hi - lo), g = (g - lo) * 255 / (hi - lo), b = (b - lo) * 255 / (hi - lo);
  }
  int best = 3, bestD = 1 << 30;
  for (const auto &p : PALETTE) {
    const int d = (p[1] - r) * (p[1] - r) + (p[2] - g) * (p[2] - g) + (p[3] - b) * (p[3] - b);
    if (d < bestD) bestD = d, best = p[0];
  }
  return best;
}
// ROLI LUMI Keys: a lit note's velocity picks its colour from this table (its default firmware's
// colourLookup). The nearest entry to the track's colour (1-126; 0 is off, 127 white).
const unsigned LUMI_COLOURS[128] = {0x000000, 0xff506f, 0xff546c, 0xff5869, 0xff5c66, 0xff6063, 0xff6460, 0xff695c, 0xff6d59, 0xff7156, 0xff7553, 0xff7950, 0xff7d4d, 0xff814a, 0xff8547, 0xff8944, 0xff8d41, 0xff923d, 0xff963a, 0xff9a37, 0xff9e34, 0xffa231, 0xffa62e, 0xffaa2e, 0xffae2d, 0xffb12d, 0xffb52c, 0xffb92c, 0xffbd2b, 0xffc12b, 0xffc42b, 0xffc82a, 0xffcc2a, 0xffd029, 0xffd429, 0xffd828, 0xffdb28, 0xffdf28, 0xffe327, 0xffe727, 0xffeb26, 0xffee26, 0xfff225, 0xfff625, 0xf7f62a, 0xf0f72e, 0xe8f733, 0xe1f837, 0xd9f83c, 0xd1f841, 0xcaf945, 0xc2f94a, 0xbaf94f, 0xb3fa53, 0xabfa58, 0xa4fb5c, 0x9cfb61, 0x94fb66, 0x8dfc6a, 0x85fc6f, 0x7dfc74, 0x76fd78, 0x6efd7d, 0x67fe81, 0x5ffe86, 0x5cfc8b, 0x59fa8f, 0x56f894, 0x53f698, 0x50f49d, 0x4df2a2, 0x4af0a6, 0x47eeab, 0x44ecb0, 0x41eab4, 0x3ee9b9, 0x3be7bd, 0x38e5c2, 0x35e3c7, 0x32e1cb, 0x2fdfd0, 0x2cddd5, 0x29dbd9, 0x26d9de, 0x23d7e2, 0x20d5e7, 0x23d0e8, 0x26cbe9, 0x29c6ea, 0x2cc1ec, 0x2fbced, 0x32b7ee, 0x35b2ef, 0x38adf0, 0x3ba8f1, 0x3ea3f2, 0x409ff4, 0x439af5, 0x4695f6, 0x4990f7, 0x4c8bf8, 0x4f86f9, 0x5281fa, 0x557cfc, 0x5877fd, 0x5b72fe, 0x5e6dff, 0x616bfe, 0x6469fd, 0x6767fc, 0x6b64fb, 0x6e62fa, 0x7160f9, 0x745ef8, 0x775cf7, 0x7a5af6, 0x7e58f5, 0x8155f3, 0x8453f2, 0x8751f1, 0x8a4ff0, 0x8d4def, 0x904bee, 0x9448ed, 0x9746ec, 0x9a44eb, 0x9d42ea, 0xffffff};

int lumiVelocity(const std::string &hexColor) {
  unsigned v = 0x808080;
  std::sscanf(hexColor.c_str() + (hexColor[0] == '#'), "%x", &v);
  int r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  const int lo = std::min({r, g, b}), hi = std::max({r, g, b});
  if (hi - lo < 30) return 127;  // grey / white tracks: white
  r = (r - lo) * 255 / (hi - lo), g = (g - lo) * 255 / (hi - lo), b = (b - lo) * 255 / (hi - lo);
  int best = 127, bestD = 1 << 30;
  for (int i = 1; i < 127; i++) {
    const int R = (LUMI_COLOURS[i] >> 16) & 255, G = (LUMI_COLOURS[i] >> 8) & 255, B = LUMI_COLOURS[i] & 255;
    const int d = (R - r) * (R - r) + (G - g) * (G - g) + (B - b) * (B - b);
    if (d < bestD) bestD = d, best = i;
  }
  return best;
}
}  // namespace

// 7-bit ASCII for the MPK's screen.
static std::string ascii(const std::string &s) {
  std::string o;
  for (unsigned char c : s) if (c >= 32 && c < 127) o += (char)c;
  return o;
}

void updatePadLights(App &a, Midi &m) {
  {  // a new page: the knobs go back to its first bank (on the piano roll: notes, zoom, scroll)
    static int lastPage = -1;
    if (a.page != lastPage) lastPage = a.page, knobPage = 0;
    static int lastTrack = -1;
    if (a.track != lastTrack) lastTrack = a.track, lastPlayed.clear();
  }
  {  // K-Board-C keys: the selected track's sounding notes (pattern, arp, chords, your playing)
    unsigned char keys[128] = {0};
    if (const Track *t = a.cur()) {
      // In the track's colour (LUMI Keys show it; the K-Board-C's colours are fixed by key).
      const unsigned char vel = (unsigned char)lumiVelocity(trackColor(a.track));
      {
        unsigned rgb = 0xFFFFFF;
        const std::string hex = trackColor(a.track);
        std::sscanf(hex.c_str() + (hex[0] == '#'), "%x", &rgb);
        m.setKeyColour(rgb);
      }
      for (int p = 0; p < 128; p++) keys[p] = a.audio.lit(t->slot, p) ? vel : 0;
    }
    m.setKeys(keys);
  }
  m.setTempo(a.p.bpm);
  m.setTransport(a.audio.playing(), a.audio.recording() || a.countLeft > 0, a.recArmed);
  {
    // Line 2: the pad / note(s) played last on the MPK (the step sound until something is played).
    std::string bpm = lastPlayed;
    if (bpm.empty() && a.cur()) {
      const Track &t = *a.cur();
      if (hasPads(t.type)) {
        const int p = a.padSel.count(t.id) ? a.padSel.at(t.id) : 0;
        bpm = padName(p) + (t.pads[std::clamp(p, 0, 15)].label.empty() ? "" : " " + t.pads[std::clamp(p, 0, 15)].label);
      }
    }
    if (bpm.empty()) bpm = " ";
    const std::string track = a.track >= 0 && a.track < (int)a.p.tracks.size() ? a.p.tracks[a.track].name : "";
    // Line 3: messages; while playing, the time position (bar.beat.step) when there's none.
    std::string msg = SDL_GetTicks() < a.toastUntil ? a.toast : "";
    if (msg.empty() && a.audio.playing()) msg = (a.audio.recording() ? "REC  " : "") + formatPosition(a.audio.position());
    const int colour = a.track >= 0 && a.track < (int)a.p.tracks.size() ? paletteIndex(trackColor(a.track)) & 0x7F : 0;
    m.setScreen(ascii(track.empty() ? "Groovebox" : track), bpm, ascii(msg.empty() ? " " : msg), colour);
  }
  int state[16] = {0};
  if (!a.menu.empty()) {  // a menu open: pads 1-8 light in the colours of its rows' pad badges
    extern const char *PAD_ROW_COLOURS[8];
    for (int i = 0; i < 16; i++) {
      const int row = a.menuFirst + i % 8 + (i >= 8 || mpkShift ? 8 : 0);  // bank A rows 1-8, bank B 9-16
      state[i] = row < (int)a.menu.size() ? (row == a.menuSel ? 6 : 3) << 8 | paletteIndex(PAD_ROW_COLOURS[i % 8]) : 0;
    }
    m.setPads(state);
    return;
  }
  if (panel == 1) {  // pad panel open: every pad is a shortcut of the bank shown, in its colour
    for (int i = 0; i < 16; i++) {
      const int sc = padPage * 8 + i % 8;
      state[i] = (sc == lastPad ? 6 : 3) << 8 | paletteIndex(shortcutColor(sc));  // pressed last: brightest
    }
    if (padPage == 0 && a.upd.available > buildNumber()) state[0] = state[8] = 6 << 8 | paletteIndex(shortcutColor(0));
    m.setPads(state);
    return;
  }
  const int ti = padTrack(a);
  if (ti >= 0) {
    const Track &t = a.p.tracks[ti];
    const int sel = a.padSel.count(t.id) ? a.padSel.at(t.id) : -1;
    constexpr int SOFT = 1, MEDIUM = 3, FULL = 6;  // brightness: 25%, 65%, 100%
    for (int i = 0; i < 16 && i < (int)t.pads.size(); i++) {
      const bool hit = a.audio.lit(t.slot, PAD_BASE + i);
      const int colour = paletteIndex(padColor(i));  // as on the Pads page
      if (hit) state[i] = FULL << 8 | colour;
      else if (!t.pads[i].label.empty() || !t.pads[i].file.empty()) state[i] = (i == sel ? MEDIUM : SOFT) << 8 | colour;
      else if (i == sel) state[i] = SOFT << 8 | 2;  // selected empty pad: faint grey
    }
  }
  if (std::getenv("GB_PADS_DEBUG")) {  // tests
    static std::string last;
    std::string s;
    for (int v : state) s += std::to_string(v >> 8) + ":" + std::to_string(v & 127) + " ";
    if (s != last) std::fprintf(stderr, "[pads] %s\n", (last = s).c_str());
  }
  m.setPads(state);
}
