// Groovebox for PortMaster: the phone app's sequencer and sound engine, driven by the buttons.
#include <SDL.h>
#include <sys/stat.h>
#include <unistd.h>
#include <fcntl.h>
#ifndef __ANDROID__
#include <linux/uinput.h>
#include <sys/ioctl.h>
#endif

#include <dirent.h>
#include <ctime>

#include <algorithm>
#include <thread>
#include <atomic>
#include <csignal>
#include <cstdio>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "app.h"
#include "ble.h"
#include "second.h"
#include "leds.h"
#include "midi.h"
#include "android.h"
#include "mouse.h"

static App app;
static volatile sig_atomic_t gotSignal = 0;

static const char *PAGE_NAMES[PAGE_COUNT] = {"Tracks", "Piano roll", "Pads", "Sound", "Mixer", "Song", "Project"};
static const char *PAGE_ICONS[PAGE_COUNT] = {"view-agenda-outline", "piano", "grid", "waveform", "tune-vertical", "playlist-music", "cog"};

// ---------------------------------------------------------------------------------------------
// Drawing the frame around the pages

static void tapButton(int b) {
  if (app.virtualButton) app.virtualButton(b, true), app.virtualButton(b, false);
}

// The Sound page is part of the Pads page, like the phone app's sampler screen: one page, one
// column (sample editor, pad row, pads), one cursor for the controller; no Sound tab.
static bool soundOnPads = true;
static bool pageShown(int p) { return !(soundOnPads && p == PSound); }
static bool duo = false;  // two screens (see duoSync)
static const int DUO_TABS[] = {PTracks, PRoll, PSong, PPads, PMixer, PProject};
static int nextPage(int p, int d) {
  if (duo)
    for (int i = 0; i < 6; i++)
      if (DUO_TABS[i] == p) return DUO_TABS[(i + d + 6) % 6];
  do p = (p + d + PAGE_COUNT) % PAGE_COUNT;
  while (!pageShown(p));
  return p;
}

// TWO SCREENS (Retroid Pocket Duo), like the first Android version's two windows: the view (Tracks,
// Piano roll, Song) on the top screen; the tabs, the control surface (Pads, Mixer, Project) and the
// transport on the bottom one. a.page is the page the buttons act on (outlined); the other
// window keeps showing its own page. The Mixer uses both: strips below, the track's settings above.
static int viewPage = PTracks, controlPage = PPads;
static int duoBottomH = 600;  // the bottom screen's layout height
static bool isView(int p) { return p == PTracks || p == PRoll || p == PSong; }
static void duoSync() {
  if (!pageShown(app.page)) app.page = PPads;
  if (!isView(app.page)) controlPage = app.page;
  else {
    viewPage = app.page;
    if (controlPage == PMixer) controlPage = PPads;  // a view tab closes the mixer, as before
  }
}
// The top screen shows something of the control page: the mixer's or the sound's settings, an editor.
static bool duoTopIsControl() {
  const App &a = app;
  return controlPage == PMixer || a.chopOpen || a.arpEdit || (a.soundSheet && controlPage == PPads);
}
// The screen with the page the buttons act on (menus and the file browser open there).
static int duoActive() { return isView(app.page) || controlPage == PMixer || app.chopOpen || app.arpEdit || (app.soundSheet && controlPage == PPads) ? 0 : 1; }
// SELECT + START, or a touch: the buttons act on the other screen.
static void duoSwitch(int to) {
  app.page = to == 0 && !duoTopIsControl() ? viewPage : controlPage;
}

static void goPage(int p) {
  App &a = app;
  a.soundSheet = false;
  if (a.page == PPads && !duo) a.audio.allOff();
  a.page = pageShown(p) ? p : PPads;
  if (a.page == PRoll) a.focusRoll();
}

static void drawTop(int W, int y0 = 0) {
  App &a = app;
  // Mouse: transport (play / stop), tempo (scroll), PAT / SONG, the track (scroll: next / previous).
  mouse::zone(12, y0 + 10, 44, 36, [](int) { app.togglePlay(); });
  mouse::zone(200, y0 + 8, 90, 40, [](int) {}, {}, [](int d) {
    app.edit([d](Project &q) { q.bpm = std::clamp(std::round(q.bpm) + d, 40.0, 300.0); }, "bpm");
  });
  mouse::zone(300, y0 + 14, 62, 28, [](int) { app.edit([](Project &q) { q.songMode = !q.songMode; }); });
  auto stepTrack = [](int d) {
    const int n = (int)app.p.tracks.size();
    if (n) app.selectTrack(((app.track + d) % n + n) % n);
  };
  if (a.cur()) mouse::zone(W - 186, y0 + 12, 174, 32, [stepTrack](int) { stepTrack(1); }, {}, [stepTrack](int d) { stepTrack(-d); });
  // A soft gradient bar (lighter at the top), a hairline under it.
  gfx::roundGrad(0, y0, W, 56, 0, mix(C::bar, C::white, 0.05f), C::bar);
  gfx::rect(0, duo ? y0 : 55, W, 1, mix(C::bar, C::black, 0.4f));
  const Color pill = mix(C::bar, C::white, 0.09f);
  const bool rec = a.audio.recording(), play = a.audio.playing();
  // Armed: solid red. Recording (and the count-in): blinking red, as on the MPK's REC button.
  const bool recording = rec || a.countLeft > 0, armed = a.recArmed && !recording;
  const bool blink = (SDL_GetTicks() / 400) % 2 == 0;
  const bool red = armed || (recording && blink);
  // Transport: a lit button (green playing, red recording) with a halo.
  const Color lit = red ? C::rec : play && !recording ? C::good : Color{0, 0, 0, 0};
  if (lit.a) {
    gfx::glow(12, y0 + 10, 44, 36, 12, lit, 7);
    gfx::roundGrad(12, y0 + 10, 44, 36, 12, mix(lit, C::white, 0.18f), mix(lit, C::black, 0.12f));
  } else {
    gfx::roundGrad(12, y0 + 10, 44, 36, 12, mix(pill, C::white, 0.06f), pill);
    gfx::roundFrame(12, y0 + 10, 44, 36, 12, mix(pill, C::white, 0.08f), 1);
  }
  gfx::icon(recording || armed ? "record" : play ? "play" : "stop", 34, y0 + 28, 24, lit.a ? C::black : C::rec);
  // Position: big, in the accent colour while it runs.
  gfx::text(70, y0 + 28, formatPosition(a.audio.position()), 24, play ? C::accent : C::barText, TLeft, true);
  // Tempo and PAT / SONG: two quiet pills.
  {
    const std::string b = std::to_string((int)std::round(a.p.bpm));
    const int bw = gfx::textWidth(b, 20, true) + 46;
    gfx::round(198, y0 + 12, bw, 32, 10, pill);
    gfx::text(208, y0 + 28, b, 20, C::barText, TLeft, true);
    gfx::text(208 + gfx::textWidth(b, 20, true) + 5, y0 + 29, "BPM", 11, C::barDim, TLeft, true);
  }
  if (a.p.songMode) gfx::roundGrad(300, y0 + 14, 62, 28, 9, mix(C::accent, C::white, 0.15f), C::accent);
  else gfx::round(300, y0 + 14, 62, 28, 9, pill);
  gfx::text(331, y0 + 28, a.p.songMode ? "SONG" : "PAT", 13, a.p.songMode ? C::white : C::barDim, TCenter, true);
  if (duo) {  // touch buttons, as on the phone app's transport: record, undo, redo, metronome
    const struct { const char *icon; Color c; void (*fn)(); } bt[] = {
        {"record", red ? C::rec : mix(C::rec, C::bar, 0.25f), [] { app.toggleRecord(); }},
        {"undo", C::barText, [] { app.doUndo(); }},
        {"redo", C::barText, [] { app.doRedo(); }},
        {"metronome", a.p.metronome ? C::accent : C::barDim, [] { app.edit([](Project &q) { q.metronome = !q.metronome; }); }}};
    for (int i = 0; i < 4; i++) {
      const int bx = 376 + i * 50;
      gfx::roundGrad(bx, y0 + 10, 44, 36, 12, mix(pill, C::white, 0.06f), pill);
      gfx::icon(bt[i].icon, bx + 22, y0 + 28, 22, bt[i].c);
      auto fn = bt[i].fn;
      mouse::zone(bx, y0 + 10, 44, 36, [fn](int) { fn(); });
    }
  } else if (a.p.metronome) gfx::icon("metronome", 382, y0 + 28, 22, C::barText);
  if (!duo) {  // the pattern's name, where there is room before the track chip
    const int room = W - (a.upd.available ? 236 : 194) - 404;
    if (room >= 60) gfx::text(404, y0 + 28, a.pat() ? a.pat()->name : "", 16, C::barDim, TLeft, true, std::min(140, room));
  }
  if (a.upd.available) {
    gfx::round(W - 232, y0 + 12, 38, 32, 9, C::accentDim);
    gfx::icon("download", W - 213, y0 + 28, 20, C::accent);
  }
  if (Track *t = a.cur()) {  // the track: a chip tinted with its colour
    const Color tc = hex(trackColor(a.track));
    gfx::roundGrad(W - 186, y0 + 12, 174, 32, 10, mix(pill, tc, 0.16f), mix(pill, tc, 0.05f));
    gfx::roundFrame(W - 186, y0 + 12, 174, 32, 10, alpha(tc, 90), 1);
    gfx::round(W - 177, y0 + 22, 12, 12, 6, tc);
    gfx::text(W - 158, y0 + 28, t->name, 16, C::barText, TLeft, true, 140);
  }
}

constexpr int TAB_H = 66;  // the page tabs' height

static void drawTabs(int W) {
  App &a = app;
  // Big, easy to read tabs: the page you're on is a filled pill in the accent colour.
  const int y = 56, h = TAB_H;
  gfx::rect(0, y, W, h, C::bg);
  gfx::rect(0, y + h - 1, W, 1, mix(C::bg, C::line, 0.7f));
  drawButton(L1, 24, y + h / 2, 30, C::dim);
  drawButton(R1, W - 24, y + h / 2, 30, C::dim);
  mouse::zone(0, y, 48, h, [](int) { goPage(nextPage(app.page, -1)); });
  mouse::zone(W - 48, y, 48, h, [](int) { goPage(nextPage(app.page, 1)); });
  int shown = 0;
  for (int i = 0; i < PAGE_COUNT; i++) shown += pageShown(i);
  const int tw = (W - 96) / shown;
  for (int i = 0, slot = 0; i < PAGE_COUNT; i++) {
    if (!pageShown(i)) continue;
    const int tx = 48 + slot++ * tw;
    const bool on = i == a.page;
    mouse::zone(tx, y, tw, h, [i](int) { goPage(i); }, {}, [](int d) { goPage(nextPage(app.page, -d)); });
    if (!on && mouse::over(tx, y, tw, h)) gfx::round(tx + 4, y + 6, tw - 8, h - 12, 14, mix(C::bg, C::line, 0.5f));
    if (on) {  // the page you're on: a glowing accent pill
      gfx::glow(tx + 4, y + 6, tw - 8, h - 12, 14, alpha(C::accent, C::isLight() ? 140 : 200), 6);
      gfx::roundGrad(tx + 4, y + 6, tw - 8, h - 12, 14, mix(C::accent, C::white, 0.16f), mix(C::accent, C::black, 0.12f));
      gfx::rect(tx + 18, y + 7, tw - 36, 1, alpha(C::white, 90));  // a glint on its top edge
    }
    gfx::icon(PAGE_ICONS[i], tx + tw / 2, y + 22, 26, on ? C::white : C::dim);
    gfx::text(tx + tw / 2, y + 47, PAGE_NAMES[i], 14, on ? C::white : C::dim, TCenter, true, tw - 4);
  }
}

static std::vector<std::pair<Btn, std::string>> hints() {
  App &a = app;
  if (!a.menu.empty()) return {{A, "Choose"}, {B, "Close"}};
  if (a.arpEdit) return {{Left, "Step"}, {Up, "Note"}, {A, "On / off"}, {X, "Clear step"}, {B, "Done"}, {Start, "Play/stop"}};
  if (a.chopOpen) return {{Left, "Slice"}, {A, "Play"}, {X, "Split"}, {Y, "Menu"}, {B, "Done"}, {Up, "Type"}, {SLeft, "Start"}, {SUp, "End"}, {R2, "Zoom"}};
  if (a.browsing) return {{A, "Open / load"}, {B, "Up a folder"}, {Start, "Close"}};
  if (a.cloud.open) {
    if (a.cloud.inResults && !a.cloud.keyMode) return {{A, "Put on pad"}, {Y, "Licence"}, {R2, "More"}, {B, "Keyboard"}, {Start, "Close"}};
    return {{A, "Type"}, {B, "Delete"}, {X, "Space"}, {Y, "Shift"}, {Start, a.cloud.keyMode ? "Save" : "Search"}, {R2, "Results"}};
  }
  if (a.held[Select])
    if (duo) return {{Start, "Other screen"}, {B, "To start"}, {X, "Rec"}, {L1, "Undo"}, {R1, "Redo"}, {Left, "Track"}, {Up, "Pattern"}, {R2, "Tempo"}, {Y, "Metronome"}, {A, "Update"}};
  if (a.held[Select])
    return {{A, "Update"}, {B, "To start"}, {X, "Rec"}, {L1, "Undo"}, {R1, "Redo"}, {Left, "Track"}, {Up, "Pattern"}, {R2, "Tempo"}, {Y, "Metronome"}, {L3, "Expand"}};
  Track *t = a.cur();
  switch (a.page) {
    case PTracks: return {{A, "Step on/off"}, {B, "Clear"}, {X, "Mute"}, {Y, "Track menu"}, {R2, t && hasPads(t->type) ? "Sound" : "Note"}, {Guide, "Menu"}};
    case PRoll: return {{A, "Note on/off"}, {B, "Delete"}, {X, "Hold: length / velocity"}, {Y, "Menu"}, {R2, "Grid"}};
    case PPads:
      if (t && hasPads(t->type)) return samplerHints(a);
      return synthHints(a);
    case PMixer:
    case PSound: return {{Left, "Change"}, {R2, "Faster"}, {A, "Choose"}, {X, "Prev track"}, {Y, "Next track"}};
    case PSong: return {{A, "Choose"}, {Left, "Change"}, {Y, "Options"}, {Start, "Play/stop"}};
    default: return {{A, "Choose"}, {Left, "Change"}, {Start, "Play/stop"}};
  }
}

// Battery level from the kernel (-1 = no battery, e.g. on a PC). Read every 15 s.
struct Battery { int level = -1; bool charging = false; };
// A charger is plugged in: any non-battery power supply (USB, Mains, AC) that is online, or a
// battery that says it is charging / full.
static bool pluggedIn() {
  const std::string dir = "/sys/class/power_supply/";
  bool on = false;
  if (DIR *d = opendir(dir.c_str())) {
    while (dirent *e = readdir(d)) {
      if (e->d_name[0] == '.') continue;
      const std::string base = dir + e->d_name;
      std::string type, online, status;
      std::getline(std::ifstream(base + "/type"), type);
      std::getline(std::ifstream(base + "/status"), status);
      if (type == "Battery") {
        if (status == "Charging" || status == "Full") on = true;
      } else if (std::ifstream(base + "/online") >> online && online == "1") on = true;
    }
    closedir(d);
  }
  return on;
}

static Battery battery() {
  static Battery b;
  static Uint32 last = 0;
  if (last && SDL_GetTicks() - last < 4000) return b;
  last = SDL_GetTicks();
  if (const char *t = std::getenv("GB_BATTERY")) {  // tests: "73" or "73+" (charging)
    b.level = std::atoi(t), b.charging = std::strchr(t, '+') != nullptr;
    return b;
  }
  // Otherwise the kernel's own figure, found as EmulationStation does: the first supply whose
  // name starts with "bat", else a fuel gauge (charge_now / charge_full), else any system "Battery".
  static std::string cap, status, current, now, full;
  static bool found = false;
  if (!found) {
    found = true;
    const std::string dir = "/sys/class/power_supply/";
    std::vector<std::string> files;
    if (DIR *d = opendir(dir.c_str())) {
      while (dirent *e = readdir(d))
        if (e->d_name[0] != '.') files.push_back(e->d_name);
      closedir(d);
    }
    auto lower = [](std::string s) { for (auto &ch : s) ch = std::tolower(ch); return s; };
    auto read = [](const std::string &p) { std::string s; std::getline(std::ifstream(p), s); return s; };
    std::string bat, fuel, charger;
    for (auto &f : files) {
      const std::string l = lower(f);
      if (bat.empty() && l.find("axp2202") != std::string::npos) bat = dir + f;  // Knulli's CubeXX patch
      if (bat.empty() && (l.rfind("bat", 0) == 0 || l.rfind("qcom-battery", 0) == 0)) bat = dir + f;
      if (fuel.empty() && l.find("fuel") != std::string::npos) fuel = dir + f;
      if (charger.empty() && l.find("charger") != std::string::npos) charger = dir + f;
    }
    if (bat.empty() && fuel.empty())
      for (auto &f : files)
        if (read(dir + f + "/type") == "Battery" && read(dir + f + "/scope") != "Device") { bat = dir + f; break; }
    if (!bat.empty()) cap = bat + "/capacity", status = bat + "/status", current = bat + "/current_avg";
    else if (!fuel.empty()) now = fuel + "/charge_now", full = fuel + "/charge_full", status = charger.empty() ? "" : charger + "/status";
    std::fprintf(stderr, "[battery] %s\n", bat.empty() ? (fuel.empty() ? "none" : fuel.c_str()) : bat.c_str());
  }
  b = Battery{};
  // Knulli's BatteryPlus (voltage-based, what its own menu shows) writes these files.
  {
    std::ifstream pf("/tmp/battery.percent");
    int v = -1;
    if (pf >> v && v >= 0) {
      std::string st;
      std::getline(std::ifstream("/tmp/battery.status"), st);
      b.level = std::clamp(v, 0, 100);
      b.charging = (!st.empty() && st != "Not charging" && st != "Discharging" && st != "Unknown") || pluggedIn();
      return b;
    }
  }
  std::string st;
  if (!status.empty()) std::getline(std::ifstream(status), st);
  if (!cap.empty()) {
    int v = -1;
    std::ifstream(cap) >> v;
    if (v >= 0) b.level = std::clamp(v, 0, 100);
  } else if (!now.empty()) {
    double n = -1, f = 0;
    std::ifstream(now) >> n;
    std::ifstream(full) >> f;
    if (n >= 0 && f > 0) b.level = std::clamp((int)std::lround(n / f * 100), 0, 100);
  }
  if (b.level < 0) {  // no kernel figure (Android, a PC): ask SDL
    int pct = -1;
    const SDL_PowerState ps = SDL_GetPowerInfo(nullptr, &pct);
    if (pct >= 0) b.level = std::clamp(pct, 0, 100), b.charging = ps == SDL_POWERSTATE_CHARGING || ps == SDL_POWERSTATE_CHARGED;
    return b;
  }
  if (b.level >= 0) {
    b.charging = (!st.empty() && st != "Not charging" && st != "Discharging" && st != "Unknown") || pluggedIn();
    long cur = 0;
    if (!current.empty() && (std::ifstream(current) >> cur) && cur > 0) b.charging = true;
  }
  return b;
}

// Wi-Fi: -1 off / not connected, else signal 0-4 (checked every 3 s).
#ifndef __ANDROID__
static std::string firstLine(const std::string &path) {
  std::ifstream f(path);
  std::string l;
  std::getline(f, l);
  return l;
}

static int barsFromDbm(double dbm) {
  if (dbm > 0) dbm -= 256;  // some drivers print it unsigned
  return dbm >= -55 ? 4 : dbm >= -66 ? 3 : dbm >= -77 ? 2 : dbm >= -88 ? 1 : 0;
}

// Signal of one interface in dBm (0 = unknown): /proc/net/wireless when the driver fills it
// (many cfg80211 drivers don't), else iw, else wpa_cli.
static double wifiDbm(const std::string &dev) {
  std::ifstream f("/proc/net/wireless");
  std::string line;
  while (std::getline(f, line)) {
    const size_t c = line.find(':');
    if (c == std::string::npos || line.find('|') != std::string::npos) continue;
    std::string name = line.substr(0, c);
    name.erase(0, name.find_first_not_of(' '));
    if (name != dev) continue;
    std::istringstream ss(line.substr(c + 1));
    std::string status;
    double quality = 0, dbm = 0;
    if (ss >> status >> quality >> dbm && dbm != 0) return dbm;
  }
  auto run = [](const std::string &cmd, const char *key) -> double {
    double v = 0;
    if (FILE *p = popen((cmd + " 2>/dev/null").c_str(), "r")) {
      char buf[256];
      while (fgets(buf, sizeof buf, p))
        if (const char *k = std::strstr(buf, key)) v = std::atof(k + std::strlen(key));
      pclose(p);
    }
    return v;
  };
  if (const double v = run("iw dev " + dev + " link", "signal:")) return v;
  return run("wpa_cli -i " + dev + " signal_poll", "RSSI=");
}

// -1 off / not connected, else 0-4 bars. Runs on its own thread (iw / wpa_cli can be slow).
static int readWifi() {
  if (const char *path = std::getenv("GB_WIRELESS")) {  // tests: a fake /proc/net/wireless
    std::ifstream f(path);
    std::string line;
    int level = -1;
    while (std::getline(f, line)) {
      const size_t c = line.find(':');
      if (c == std::string::npos || line.find('|') != std::string::npos) continue;
      std::istringstream ss(line.substr(c + 1));
      std::string status;
      double quality = 0, dbm = 0;
      if (!(ss >> status >> quality)) continue;
      level = std::max(level, ss >> dbm && dbm != 0 ? barsFromDbm(dbm) : std::clamp((int)std::lround(quality / (quality > 70 ? 100.0 : 70.0) * 4), 0, 4));
    }
    return level;
  }
  int level = -1;
  DIR *d = opendir("/sys/class/net");
  if (!d) return -1;
  while (dirent *e = readdir(d)) {
    const std::string dev = e->d_name, base = "/sys/class/net/" + dev;
    if (dev[0] == '.') continue;
    struct stat st;
    if (stat((base + "/wireless").c_str(), &st) != 0 && stat((base + "/phy80211").c_str(), &st) != 0) continue;
    const std::string state = firstLine(base + "/operstate");
    const bool up = state == "up" || (state != "down" && state != "dormant" && firstLine(base + "/carrier") == "1");
    if (!up) continue;
    const double dbm = wifiDbm(dev);
    level = std::max(level, dbm < 0 || dbm > 0 ? barsFromDbm(dbm) : 4);  // connected, strength unknown: full
  }
  closedir(d);
  return level;
}
#endif

static int wifiLevel() {
#ifdef __ANDROID__
  static int level = -1;
  static unsigned at = 0;
  if (at && SDL_GetTicks() - at < 3000) return level;
  at = SDL_GetTicks() | 1;
  level = androidWifiLevel();
  return level;
#else
  if (const char *t = std::getenv("GB_TEST_WIFI")) return std::atoi(t);
  static std::atomic<int> level{-2};
  static bool started = false;
  if (!started) {
    started = true;
    level = readWifi();
    std::thread([] {
      for (;;) {
        SDL_Delay(3000);
        level = readWifi();
      }
    }).detach();
  }
  return level;
#endif
}

// CubeXX USB-C mode + state written by cubexx-autohost.sh ("charge power"), or "" when
// the helper isn't running. Read at most twice a second.
static std::string usbState() {
  static unsigned last = 0;
  static std::string s;
  if (last && SDL_GetTicks() - last < 500) return s;
  last = SDL_GetTicks();
  s.clear();
  std::ifstream f("/tmp/cubexx-usb-state");
  std::getline(f, s);
  return s;
}

// Clock, Wi-Fi, battery and USB, at the right of the bottom bar (like a phone's status bar).
static int drawStatus(int W, int y) {
  char clock[16];
  const std::time_t now = std::time(nullptr);
  std::strftime(clock, sizeof clock, "%I:%M %p", std::localtime(&now));
  const char *shown = clock[0] == '0' ? clock + 1 : clock;  // 5:22 PM
  int x = W - 14;
  {  // USB-C mode + state from cubexx-autohost.sh (CubeXX USB host while charging), after the battery
    // "<mode> <status>": mode charge / battery / stock, status midi / power / idle
    const std::string usb = usbState();
    const std::string mode = usb.substr(0, usb.find(' '));
    const std::string st = usb.find(' ') == std::string::npos ? "" : usb.substr(usb.find(' ') + 1);
    if (!mode.empty()) {
      // The icon shows the mode (flash = Charge + USB host, USB = Battery USB host,
      // plug = Stock); its colour the
      // state: blue = MIDI device, green = power coming in, yellow = CubeXX powering USB, grey = idle
      const Color col = st == "midi" ? hex("#60a5fa")
                      : st == "power" ? hex("#4ade80")
                      : mode == "battery" ? hex("#fbbf24")
                      : C::dim;
      gfx::icon(mode == "charge" ? "flash" : mode == "battery" ? "usb" : "power-plug", x - 11, y + 20, 22, col);
      x -= 30;
    }
  }
  const Battery b = battery();
  if (b.level >= 0) {
    const std::string pct = std::to_string(b.level) + "%";
    const Color col = b.level <= 15 && !b.charging ? C::rec : C::text;
    gfx::text(x, y + 20, pct, 15, col, TRight, true);
    x -= gfx::textWidth(pct, 15, true) + 2;
    const int step = std::clamp((b.level + 5) / 10 * 10, 10, 100);
    if (b.charging) {  // charging: a solid battery with the flash cut out of it
      gfx::icon("battery", x - 11, y + 20, 22, col);
      gfx::icon("flash", x - 11, y + 21, 14, C::panel);
    } else {
      std::string icon = "battery";
      if (step < 100) icon += "-" + std::to_string(step);
      gfx::icon(icon, x - 11, y + 20, 22, col);
    }
    x -= 30;
  }
  {  // Wi-Fi, before the battery
    const int w = wifiLevel();
    const std::string icon = w < 0 ? "wifi-strength-off-outline" : w == 0 ? "wifi-strength-outline" : "wifi-strength-" + std::to_string(w);
    gfx::icon(icon, x - 10, y + 20, 20, w < 0 ? C::dim : C::text);
    x -= 28;
  }
  gfx::text(x, y + 20, shown, 15, C::text, TRight, true);
  x -= gfx::textWidth(shown, 15, true) + 16;
  return x;
}

static void drawHints(int W, int H) {
  const int y = H - 40;
  gfx::roundGrad(0, y, W, 40, 0, C::panel, mix(C::panel, C::bg, 0.5f));
  gfx::rect(0, y, W, 1, C::isLight() ? C::line : mix(C::panel, C::white, 0.07f));
  const int right = drawStatus(W, y);
  int x = 14;
  for (auto &h : hints()) {
    const int tw = gfx::textWidth(h.second, 14);
    static const char *names[] = {"", "", "", "", "", "", "", "", "L1", "R1", "L2", "R2", "SEL", "START", "L3", "R3", "MENU", "LS ↕", "LS ↕", "LS ↔", "LS ↔"};
    const int bw = buttonWidth(h.first, 24);
    if (x + bw + tw + 20 > right) break;
    const bool dir = h.first <= Right || h.first >= SUp;  // "Change" etc.: describes, not a button to click
    if (!dir) {
      const Btn hb = h.first;
      mouse::zone(x - 4, y + 2, bw + tw + 14, 36, [hb](int) { tapButton(hb); });
      if (mouse::over(x - 4, y + 2, bw + tw + 14, 36)) gfx::round(x - 4, y + 4, bw + tw + 14, 32, 8, C::raised);
    }
    drawButton(h.first, x + bw / 2, y + 20, 24, C::text);
    gfx::text(x + bw + 6, y + 20, h.second, 14, C::dim);
    x += bw + tw + 24;
  }
}

// Quick-select buttons for the menu rows on screen, top to bottom.
static const Btn MENU_KEYS[] = {X, Y, L1, R1, L2, R2, Left, Right, L3, R3, Select, Start};
constexpr int MENU_KEY_COUNT = 12;

// The MPK pads' colours for menu rows 1-8 (lit the same on the MPK while a menu is open).
const char *PAD_ROW_COLOURS[8] = {"#14B8A6", "#EC4899", "#84CC16", "#F59E0B", "#38BDF8", "#FB7185", "#34D399", "#A78BFA"};

static void drawMenu(int W, int H) {
  App &a = app;
  gfx::rect(0, 0, W, H, alpha(C::black, 150));
  const int n = (int)a.menu.size();
  // At least 8 rows at a time (the MPK's 8 pads pick them): rows get shorter on small screens.
  const int mw = std::min(W - 60, 560);
  const int visible = std::min(n, std::max(8, (H - 200) / 46));
  const int rh = std::clamp((H - 130) / std::max(1, visible), 30, 46);
  const int mh = visible * rh + 70;
  const int mx = (W - mw) / 2, my = (H - mh) / 2;
  gfx::round(mx, my, mw, mh, 16, C::panel);
  // Mouse: outside closes; a row runs; the wheel moves.
  mouse::zone(0, 0, W, H, [](int) { tapButton(B); });
  mouse::zone(mx, my, mw, mh, [](int) {}, {}, [](int d) { tapButton(d > 0 ? Up : Down); });
  gfx::text(mx + 24, my + 30, a.menuTitle, 19, C::text, TLeft, true, mw - 140);
  a.menuSel = std::clamp(a.menuSel, 0, n - 1);
  // Whole pages (BANK > goes to the next): the page the selected row is on, its number top right.
  const int pages = std::max(1, (n + visible - 1) / visible);
  const int page = std::min(pages - 1, a.menuSel / std::max(1, visible));
  const int first = std::max(0, std::min(page * visible, n - visible));
  if (pages > 1) gfx::text(mx + mw - 24, my + 30, "Page " + std::to_string(page + 1) + "/" + std::to_string(pages), 14, C::dim, TRight);
  a.menuFirst = first;
  a.menuVisible = visible;
  for (int i = first; i < first + visible; i++) {
    const int ry = my + 56 + (i - first) * rh;
    const bool on = i == a.menuSel;
    mouse::zone(mx + 12, ry, mw - 24, rh - 4, [i](int) { app.menuSel = i; tapButton(A); }, {}, [](int d) { tapButton(d > 0 ? Up : Down); });
    if (!on && mouse::over(mx + 12, ry, mw - 24, rh - 4)) gfx::round(mx + 12, ry, mw - 24, rh - 4, 10, mix(C::panel, C::raised, 0.6f));
    if (on) gfx::round(mx + 12, ry, mw - 24, rh - 4, 10, C::raised), gfx::roundFrame(mx + 12, ry, mw - 24, rh - 4, 10, C::accent, 2);
    int lx = mx + 30;
    if (!a.menu[i].icon.empty()) gfx::icon(a.menu[i].icon, lx + 10, ry + rh / 2 - 2, 20, on ? C::text : C::dim), lx += 32;
    gfx::text(lx, ry + rh / 2 - 2, a.menu[i].label, 17, C::text, TLeft, false, mw - (lx - mx) - 120);
    if (i - first < MENU_KEY_COUNT) {
      const Btn k = MENU_KEYS[i - first];
      drawButton(k, mx + mw - 30 - 44 - buttonWidth(k, 24) / 2, ry + rh / 2 - 2, 24, C::text);
    }
    // ... and after it, the MPK pad that picks it: pads 1-8 the first 8 rows on screen, SHIFT + pad
    // 1-8 (or pads 9-16, bank B) the next 8.
    if (i - first < 16) {
      const int j = i - first, bw = j < 8 ? 26 : 34;
      const int px = mx + mw - 30 - bw;
      const Color pc = hex(PAD_ROW_COLOURS[j % 8]);
      gfx::round(px, ry + rh / 2 - 14, bw, 24, 6, mix(C::panel, pc, 0.55f));
      gfx::roundFrame(px, ry + rh / 2 - 14, bw, 24, 6, pc, 2);
      gfx::text(px + bw / 2, ry + rh / 2 - 2, (j < 8 ? "" : "\u21E7") + std::to_string(j % 8 + 1), 13, C::text, TCenter, true);
    }
  }
}

static void drawBrowser(int x, int y, int w, int h) {
  App &a = app;
  gfx::rect(x, y, w, h, C::bg);
  gfx::text(x + 20, y + 24, a.browseTitle, 18, C::text, TLeft, true);
  gfx::text(x + w - 20, y + 24, a.browseDir, 13, C::dim, TRight, false, w / 2);
  const int rh = 44, top = y + 50;
  const int visible = (h - 60) / rh;
  const int n = (int)a.browseItems.size();
  if (n <= 1) {
    gfx::text(x + w / 2, y + h / 2, "No files here. Copy them into this folder on the SD card:", 15, C::dim, TCenter);
    gfx::text(x + w / 2, y + h / 2 + 26, a.browseDir, 14, C::text, TCenter, true, w - 40);
  }
  const int first = std::clamp(a.browseSel - visible / 2, 0, std::max(0, n - visible));
  for (int i = first; i < n && i < first + visible; i++) {
    const int ry = top + (i - first) * rh;
    const bool on = i == a.browseSel;
    mouse::zone(x + 12, ry, w - 24, rh - 4, [i](int) {
      if (app.browseSel == i) tapButton(A);  // click the selected one: open / load
      else app.browseSel = i;
    }, {}, [](int d) { tapButton(d > 0 ? Up : Down); });
    if (!on && mouse::over(x + 12, ry, w - 24, rh - 4)) gfx::round(x + 12, ry, w - 24, rh - 4, 10, C::panel);
    if (on) gfx::round(x + 12, ry, w - 24, rh - 4, 10, C::raised), gfx::roundFrame(x + 12, ry, w - 24, rh - 4, 10, C::accent, 2);
    const auto &it = a.browseItems[i];
    gfx::icon(it.first == ".." ? "arrow-up" : it.second ? "folder" : "file-music", x + 40, ry + rh / 2 - 2, 22, it.second ? C::accent : C::text);
    gfx::text(x + 64, ry + rh / 2 - 2, it.first == ".." ? "Up a folder" : it.first, 17, C::text, TLeft, false, w - 100);
  }
}

static void drawPage(int page, int y, int W, int h) {
  App &a = app;
  switch (page) {
    case PTracks: drawTracks(a, 0, y, W, h); break;
    case PRoll: drawRoll(a, 0, y, W, h); break;
    case PPads: {
      // One page, one column, like the phone app: sample editor, pad row, the 16 pads in two
      // rows of 8. Synth tracks: settings, then keyboard + chord pads.
      Track *t = a.cur();
      if (t && hasPads(t->type)) {
        const int rowH = h >= 520 ? 50 : 42;
        const int padsH = h * 30 / 100, top = h - padsH - rowH;
        drawSampler(a, 0, y, W, top);
        drawPadRow(a, 0, y + top, W, rowH);
        drawPadGrid(a, 0, y + top + rowH, W, padsH, 8);
      } else if (a.soundSheet) {  // all the sound settings (from a button or the preset)
        drawList(a, PSound, soundRows(a), 0, y + 4, W, h - 4);
      } else {
        // SCALE / CHORD / ARP / PROG + preset, then keyboard + chord pads
        const int top = drawSynthTop(a, 0, y, W, std::min(h * 30 / 100, 112));
        a.padsCompact = true;
        drawPads(a, 0, y + top + 2, W, h - top - 2);
        a.padsCompact = false;
      }
      break;
    }
    case PSong: drawList(a, PSong, songRows(a), 0, y + 6, W, h - 6); break;
    case PMixer: {
      const int sh = 170;
      drawMixerStrips(a, 0, y + 4, W, sh);
      drawList(a, PMixer, mixerRows(a), 0, y + sh + 6, W, h - sh - 6);
      break;
    }
    case PSound: {
      const int sh = soundHeaderHeight(a);
      drawSoundHeader(a, 0, y, W, sh);
      drawList(a, PSound, soundRows(a), 0, y + sh + 4, W, h - sh - 4);
      break;
    }
    case PProject: drawList(a, PProject, projectRows(a), 0, y + 6, W, h - 6); break;
  }
}

// Notices over the page; the menu when it belongs on this screen.
static void drawOverlays(int W, int H, bool menu) {
  App &a = app;
  if (a.upd.available && !SDL_TICKS_PASSED(SDL_GetTicks(), a.upd.noticeUntil) && a.menu.empty()) {
    // Notification: a newer build is ready.
    const int nw = std::min(W - 40, 560), nx = (W - nw) / 2, ny = 64;
    gfx::round(nx, ny, nw, 64, 14, C::raised);
    gfx::roundFrame(nx, ny, nw, 64, 14, C::accent, 2);
    gfx::icon("download", nx + 34, ny + 32, 26, C::accent);
    gfx::text(nx + 60, ny + 22, "Groovebox build " + std::to_string(a.upd.available) + " is ready", 17, C::text, TLeft, true);
    gfx::text(nx + 60, ny + 44, "Press MENU, then Update. Your projects are kept.", 14, C::dim, TLeft);
  }
  if (a.sweeping) {
    const Track &t = a.p.tracks[std::clamp(a.sweepTrack, 0, (int)a.p.tracks.size() - 1)];
    const Fx &f = t.fx;
    char b[96];
    std::snprintf(b, sizeof b, "%s %s · %.0f %s · res %.0f%%", t.name.c_str(), f.filterType == 0 ? "low-pass" : "high-pass",
                  f.cutoff >= 1000 ? f.cutoff / 1000 : f.cutoff, f.cutoff >= 1000 ? "kHz" : "Hz", f.resonance * 100);
    const int tw = gfx::textWidth(b, 16, true) + 56;
    gfx::round((W - tw) / 2, 116, tw, 40, 20, alpha(C::black, 220));
    gfx::roundFrame((W - tw) / 2, 116, tw, 40, 20, C::accent, 2);
    gfx::icon("tune-vertical", (W - tw) / 2 + 24, 136, 20, C::accent);
    gfx::text((W - tw) / 2 + 42, 136, b, 16, C::text, TLeft, true);
  }
  if (menu && !a.menu.empty()) drawMenu(W, H);
  drawShiftHelp(a, W, H);
  if (!a.toast.empty() && !SDL_TICKS_PASSED(SDL_GetTicks(), a.toastUntil)) {
    const int tw = gfx::textWidth(a.toast, 17, true) + 40;
    gfx::round((W - tw) / 2, H - 100, tw, 44, 22, C::text);
    gfx::text(W / 2, H - 78, a.toast, 17, C::bg, TCenter, true);
  }
}

static void draw(int W, int H) {
  App &a = app;
  if (!pageShown(a.page)) a.page = PPads;  // something asked for the Sound page
  gfx::rect(0, 0, W, H, C::bg);
  drawTop(W);
  drawTabs(W);
  const int y = 56 + TAB_H, h = H - y - 40;
  drawPage(a.page, y, W, h);
  if (a.chopOpen) drawChop(a, 0, y, W, h);
  if (a.arpEdit) drawArpEdit(a, 0, y, W, h);
  if (a.browsing) mouse::zone(0, y, W, h, [](int) {}), drawBrowser(0, y, W, h);
  if (a.cloud.open) drawCloud(a, 0, y, W, h);
  drawHints(W, H);
  drawOverlays(W, H, true);
  mouse::draw();
}

// The window the buttons act on, outlined.
static void duoFocus(int x, int y, int w, int h) { gfx::roundFrame(x + 2, y + 2, w - 4, h - 4, 10, C::accent, 3); }

// What opens over a page (menu, files, Freesound), on the screen in use; the other one only closes it.
static void duoOverlays(int scr, int W, int H, int y, int h) {
  App &a = app;
  if (scr == duoActive()) {
    if (a.browsing) mouse::zone(0, y, W, h, [](int) {}), drawBrowser(0, y, W, h);
    if (a.cloud.open) drawCloud(a, 0, y, W, h);
  } else if (!a.menu.empty()) {
    gfx::rect(0, 0, W, H, alpha(C::black, 110));
    mouse::zone(0, 0, W, H, [](int) { tapButton(B); });
  }
}

static void drawDuoTop(int W, int H) {
  App &a = app;
  duoSync();
  gfx::rect(0, 0, W, H, C::bg);
  const int h = H - 40;
  if (a.chopOpen) drawChop(a, 0, 0, W, h);
  else if (a.arpEdit) drawArpEdit(a, 0, 0, W, h);
  else if (controlPage == PMixer) drawList(a, PMixer, mixerRows(a), 0, 6, W, h - 6);
  else if (a.soundSheet && controlPage == PPads) drawList(a, PSound, soundRows(a), 0, 6, W, h - 6);
  else drawPage(viewPage, 0, W, h);
  if (duoActive() == 0) duoFocus(0, 0, W, h);
  duoOverlays(0, W, H, 0, h);
  drawHints(W, H);
  drawOverlays(W, H, duoActive() == 0);
  mouse::draw();
}

static void drawDuoBottom(int W, int H) {
  App &a = app;
  duoBottomH = H;
  duoSync();
  gfx::rect(0, 0, W, H, C::bg);
  const int th = 62, n = 6, tw = (W - 12) / n;
  gfx::rect(0, 0, W, th, C::panel);
  for (int i = 0; i < n; i++) {
    const int p = DUO_TABS[i], tx = 6 + i * tw;
    const bool act = p == a.page, open = p == controlPage || (p == viewPage && controlPage != PMixer);
    mouse::zone(tx, 0, tw, th, [p](int) { goPage(p); });
    if (act) {
      gfx::glow(tx + 4, 5, tw - 8, th - 10, 14, alpha(C::accent, C::isLight() ? 140 : 200), 6);
      gfx::roundGrad(tx + 4, 5, tw - 8, th - 10, 14, mix(C::accent, C::white, 0.16f), mix(C::accent, C::black, 0.12f));
    } else if (open) gfx::roundFrame(tx + 4, 5, tw - 8, th - 10, 14, C::accent, 2);
    const Color c = act ? C::white : open ? C::accent : C::dim;
    gfx::icon(PAGE_ICONS[p], tx + tw / 2, 21, 25, c);
    gfx::text(tx + tw / 2, 45, PAGE_NAMES[p], 14, c, TCenter, true, tw - 6);
    if (i == 3) gfx::rect(tx - 1, 12, 2, th - 24, C::line);  // views | controls
  }
  const int y = th + 2, h = H - y - 56;
  Track *t = a.cur();
  if (controlPage == PMixer) drawMixerStrips(a, 0, y + 4, W, h - 8);
  else if (controlPage == PPads && t && hasPads(t->type)) {  // sample editor, buttons, 4 x 4 pads
    const int rowH = 42, padsH = h * 54 / 100, top = h - padsH - rowH;
    drawSampler(a, 0, y, W, top);
    drawPadRow(a, 0, y + top, W, rowH);
    drawPadGrid(a, 0, y + top + rowH, W, padsH, 4);
  } else {
    const bool sheet = a.soundSheet;
    a.soundSheet = false;  // it is on the top screen
    drawPage(controlPage, y, W, h);
    a.soundSheet = sheet;
  }
  if (duoActive() == 1) duoFocus(0, y, W, h);
  duoOverlays(1, W, H, y, h);
  drawTop(W, H - 56);
  if (duoActive() == 1 && !a.menu.empty()) drawMenu(W, H);
  mouse::draw();
}

// ---------------------------------------------------------------------------------------------
// Input

// The left stick in menus, lists and the keyboard: same as the D-pad.
static Btn asDpad(Btn b) { return b == SUp ? Up : b == SDown ? Down : b == SLeft ? Left : b == SRight ? Right : b; }

// Left stick: bigger moves than the D-pad.
static void fast(App &a, Btn b);

static void press(Btn b) {
  App &a = app;
  if (b == Guide) {
    if (!a.menu.empty()) a.menu.clear();
    else a.quickMenu();
    return;
  }
  const bool stick = b >= SUp;  // left stick (not the D-pad)
  if (!a.menu.empty() || a.browsing || a.cloud.open) b = asDpad(b);
  if (!a.menu.empty()) {
    const int n = (int)a.menu.size();
    if (b == Up) a.menuSel = (a.menuSel + n - 1) % n;
    else if (b == Down) a.menuSel = (a.menuSel + 1) % n;
    else if (b == A) {
      auto fn = a.menu[a.menuSel].fn;
      a.menu.clear();
      if (fn) fn();
    } else if (b == B) a.menu.clear();
    else {
      // Quick select: the button shown on a row picks it straight away.
      for (int k = 0; k < MENU_KEY_COUNT; k++) {
        const int i = a.menuFirst + k;
        if (MENU_KEYS[k] == b && i < n && !stick) {
          auto fn = a.menu[i].fn;
          a.menu.clear();
          if (fn) fn();
          break;
        }
      }
    }
    return;
  }
  if (a.cloud.open) {
    inputCloud(a, b);
    return;
  }
  if (a.arpEdit && !a.held[Select] && b != Start && b != Guide && b != L1 && b != R1) {
    inputArpEdit(a, b);
    return;
  }
  if (a.chopOpen && !a.browsing && !a.held[Select] && b != Start && b != Guide && b != L1 && b != R1) {
    inputChop(a, b);
    return;
  }
  if (a.browsing) {
    const int n = (int)a.browseItems.size();
    if (b == Up && n) a.browseSel = (a.browseSel + n - 1) % n;
    else if (b == Down && n) a.browseSel = (a.browseSel + 1) % n;
    else if (b == L2) a.browseSel = std::max(0, a.browseSel - 8);
    else if (b == R2) a.browseSel = std::min(std::max(0, n - 1), a.browseSel + 8);
    else if (b == B || (b == A && n && a.browseItems[a.browseSel].first == "..")) {
      if (b == B && a.browseItems.empty()) { a.browsing = false; return; }
      const auto s = a.browseDir.find_last_of('/');
      if (s == std::string::npos || s == 0) { a.browsing = false; return; }
      a.browseDir = a.browseDir.substr(0, s);
      a.browseSel = 0;
      a.scanBrowser();
    } else if (b == A && n) {
      const auto it = a.browseItems[a.browseSel];
      if (it.second) {
        a.browseDir += "/" + it.first;
        a.browseSel = 0;
        a.scanBrowser();
      } else {
        a.browsing = false;
        a.browsePick(a.browseDir + "/" + it.first);
      }
    } else if (b == Start) a.browsing = false;
    else if (b == X && n && !a.browseItems[a.browseSel].second) {
      // Hear a sample before loading it.
      std::vector<float> pcm;
      int sr;
      std::string err;
      (void)pcm, (void)sr, (void)err;
    }
    return;
  }
  if (a.held[Select] && b != Select) {
    switch (b) {
      case B: a.audio.stop(); a.audio.setPosition(0); break;
      case X: a.toggleRecord(); break;
      case L1: a.doUndo(); break;
      case R1: a.doRedo(); break;
      case Left: case Right: {
        // Any page: previous / next track (wraps around), named on screen.
        const int n = (int)a.p.tracks.size();
        if (!n) break;
        a.selectTrack(((a.track + (b == Right ? 1 : -1)) % n + n) % n);
        a.say("Track " + std::to_string(a.track + 1) + ": " + a.p.tracks[a.track].name);
        break;
      }
      case L2: a.edit([](Project &q) { q.bpm = std::max(40.0, std::round(q.bpm) - 1); }, "bpm"); break;
      case R2: a.edit([](Project &q) { q.bpm = std::min(300.0, std::round(q.bpm) + 1); }, "bpm"); break;
      case Up:
      case Down: {
        // Any page: previous / next pattern.
        const int n = (int)a.p.patterns.size();
        int i = 0;
        for (int k = 0; k < n; k++)
          if (a.p.patterns[k].id == a.p.activePattern) i = k;
        i = (i + (b == Down ? 1 : n - 1)) % n;
        a.edit([&](Project &q) { q.activePattern = q.patterns[i].id; });
        a.say("Editing " + a.pat()->name);
        break;
      }
      case Y: a.edit([](Project &q) { q.metronome = !q.metronome; }); a.say(a.p.metronome ? "Metronome on" : "Metronome off"); break;
      case A: checkUpdate(a, false); break;
      case Start: if (duo) duoSwitch(1 - duoActive()); break;
      case L3:  // expand / collapse the selected track: all its bars, one row each
        a.page = PTracks;
        a.toggleExpand();
        break;
      default: break;
    }
    return;
  }
  if (b == Start) return a.togglePlay();
  if (b == L3) return a.toggleRecord();
  if (b == R3) return a.tapTempo();
  if (b >= SUp && b <= SRight) return fast(a, b);
  if (b >= RSLeft && b <= RSDown) {
    if (a.page == PPads && a.cur() && hasPads(a.cur()->type)) fastSampler(a, b);
    return;
  }
  if (b == L1 || b == R1) {
    goPage(nextPage(a.page, b == R1 ? 1 : -1));
    return;
  }
  if (a.page == PPads && soundOnPads) {
    Track *t = a.cur();
    if (t && hasPads(t->type)) return inputSampler(a, b, true);
    return inputSynthPage(a, b, true);
  }
  if ((a.page == PMixer || a.page == PSound) && (b == X || b == Y)) return a.selectTrack(a.track + (b == Y ? 1 : -1));
  switch (a.page) {
    case PTracks: inputTracks(a, b); break;
    case PRoll: inputRoll(a, b); break;
    case PPads: inputPads(a, b, true); break;
    case PSong: inputList(a, PSong, songRows(a), b); break;
    case PMixer: inputList(a, PMixer, mixerRows(a), b); break;
    case PSound: inputList(a, PSound, soundRows(a), b); break;
    case PProject: inputList(a, PProject, projectRows(a), b); break;
  }
}

static void fast(App &a, Btn b) {
  switch (a.page) {
    case PTracks: {
      Pattern *pt = a.pat();
      if (!pt) return;
      const int steps = std::max(1, (int)std::ceil(pt->length / (BAR / 16.0)));
      if (b == SLeft || b == SRight) a.tStep = std::clamp((a.tStep / 4 + (b == SRight ? 1 : -1)) * 4, 0, steps - 1);  // stops at the ends
      else a.selectTrack(a.track + (b == SDown ? 1 : -1));
      return;
    }
    case PRoll: {
      Track *t = a.cur();
      if (!t) return;
      if (b == SLeft || b == SRight) {
        const int perBeat = std::max(1, (int)std::round(PPQ / GRIDS[a.gridIdx]));
        a.rStep = std::max(0, (a.rStep / perBeat + (b == SRight ? 1 : -1)) * perBeat);
      } else {
        const bool pads = hasPads(t->type);
        const int d = (pads ? 4 : 12) * (b == SUp ? 1 : -1);
        a.rRow = std::clamp(a.rRow + d, pads ? PAD_BASE : 0, pads ? PAD_BASE + 15 : 127);
        if (!a.audio.playing()) a.audio.preview(*t, a.rRow, 0.6f);
      }
      return;
    }
    case PPads:
      if (a.cur() && hasPads(a.cur()->type)) return fastSampler(a, b);
      {  // synth tracks: the settings list, same big moves as the list pages
        const std::vector<Row> rows = soundRows(a);
        if (b == SLeft || b == SRight) inputList(a, PSound, rows, b == SRight ? R2 : L2);
        else
          for (int i = 0; i < 5; i++) inputList(a, PSound, rows, b == SUp ? Up : Down);
        return;
      }
    default: {
      const int pageId = a.page;
      const std::vector<Row> rows = pageId == PSong ? songRows(a) : pageId == PMixer ? mixerRows(a) : pageId == PSound ? soundRows(a) : projectRows(a);
      if (b == SLeft || b == SRight) inputList(a, pageId, rows, b == SRight ? R2 : L2);
      else
        for (int i = 0; i < 5; i++) inputList(a, pageId, rows, b == SUp ? Up : Down);
    }
  }
}

static void release(Btn b) {
  App &a = app;
  if (a.page == PPads && a.menu.empty() && !a.browsing && !a.cloud.open && !(a.held[Select] && b != Select)) {
    Track *t = a.cur();
    if (t && hasPads(t->type)) inputSampler(a, b, false);
    else inputSynthPage(a, b, false);
  }
}

// Held buttons repeat (moving through steps and lists), except on the Pads page.
static unsigned downAt[BTN_COUNT], lastRepeat[BTN_COUNT];
static void setButton(Btn b, bool down) {
  App &a = app;
  // The CubeXX's labelled A / B / X / Y do what the hints say; "Swap" reverses that for other
  // devices.
  if (!a.swapAB) {
    if (b == A) b = B;
    else if (b == B) b = A;
    else if (b == X) b = Y;
    else if (b == Y) b = X;
  }
  if (a.held[b] == down) return;
  a.held[b] = down;
  if (down) {
    downAt[b] = lastRepeat[b] = SDL_GetTicks();
    press(b);
  } else release(b);
}
static void repeatButtons() {
  App &a = app;
  const unsigned now = SDL_GetTicks();
  for (Btn b : {Up, Down, Left, Right, L2, R2, SUp, SDown, SLeft, SRight, RSLeft, RSRight, RSUp, RSDown}) {
    if (!a.held[b] || now - downAt[b] < 320) continue;
    if (now - lastRepeat[b] >= 55) {
      lastRepeat[b] = now;
      press(b);
    }
  }
}

static Btn fromController(int button) {
  switch (button) {
    case SDL_CONTROLLER_BUTTON_A: return A;
    case SDL_CONTROLLER_BUTTON_B: return B;
    case SDL_CONTROLLER_BUTTON_X: return X;
    case SDL_CONTROLLER_BUTTON_Y: return Y;
    case SDL_CONTROLLER_BUTTON_LEFTSHOULDER: return L1;
    case SDL_CONTROLLER_BUTTON_RIGHTSHOULDER: return R1;
    case SDL_CONTROLLER_BUTTON_BACK: return Select;
    case SDL_CONTROLLER_BUTTON_START: return Start;
    case SDL_CONTROLLER_BUTTON_GUIDE: return Guide;
    case SDL_CONTROLLER_BUTTON_LEFTSTICK: return L3;
    case SDL_CONTROLLER_BUTTON_RIGHTSTICK: return R3;
    case SDL_CONTROLLER_BUTTON_DPAD_UP: return Up;
    case SDL_CONTROLLER_BUTTON_DPAD_DOWN: return Down;
    case SDL_CONTROLLER_BUTTON_DPAD_LEFT: return Left;
    case SDL_CONTROLLER_BUTTON_DPAD_RIGHT: return Right;
    default: return BTN_COUNT;
  }
}
static Btn fromKey(SDL_Keycode k) {
  switch (k) {
    case SDLK_UP: return Up;
    case SDLK_DOWN: return Down;
    case SDLK_LEFT: return Left;
    case SDLK_RIGHT: return Right;
    case SDLK_AC_BACK: return B;  // Android's Back
    case SDLK_x: return A;
    case SDLK_z: return B;
    case SDLK_a: return X;
    case SDLK_s: return Y;
    case SDLK_q: return L1;
    case SDLK_w: return R1;
    case SDLK_1: return L2;
    case SDLK_2: return R2;
    case SDLK_RETURN: return Start;
    case SDLK_RSHIFT:
    case SDLK_BACKSPACE: return Select;
    case SDLK_ESCAPE: return Guide;
    default: return BTN_COUNT;
  }
}

// Analog stick as a D-pad, analog triggers as L2 / R2.
static bool axisDir[10];
static float rsx = 0, rsy = 0;
static void axis(int which, int value) {
  auto set = [](int i, Btn b, bool on) {
    if (axisDir[i] == on) return;
    axisDir[i] = on;
    setButton(b, on);
  };
  if (which == SDL_CONTROLLER_AXIS_LEFTX) set(0, SLeft, value < -20000), set(1, SRight, value > 20000);
  else if (which == SDL_CONTROLLER_AXIS_LEFTY) set(2, SUp, value < -20000), set(3, SDown, value > 20000);
  else if (which == SDL_CONTROLLER_AXIS_RIGHTX || which == SDL_CONTROLLER_AXIS_RIGHTY) {
    (which == SDL_CONTROLLER_AXIS_RIGHTX ? rsx : rsy) = std::clamp(value / 32767.0f, -1.0f, 1.0f);
    // Pads page, drum / sampler track: right stick left / right moves the END, up / down the TUNE (no filter sweep)
    const Track *t = app.cur();
    const bool endStick = app.page == PPads && t && hasPads(t->type) && app.menu.empty() && !app.browsing && !app.cloud.open;
    if (endStick) {
      app.sweep(0, 0);
      if (which == SDL_CONTROLLER_AXIS_RIGHTX) set(6, RSLeft, value < -20000), set(7, RSRight, value > 20000);
      else set(8, RSUp, value < -20000), set(9, RSDown, value > 20000);
    } else {
      if (axisDir[6]) set(6, RSLeft, false);
      if (axisDir[7]) set(7, RSRight, false);
      if (axisDir[8]) set(8, RSUp, false);
      if (axisDir[9]) set(9, RSDown, false);
      if (app.menu.empty() && !app.browsing && !app.cloud.open) app.sweep(rsx, rsy);
    }
  }
  else if (which == SDL_CONTROLLER_AXIS_TRIGGERLEFT) set(4, L2, value > 16000);
  else if (which == SDL_CONTROLLER_AXIS_TRIGGERRIGHT) set(5, R2, value > 16000);
}

static Btn byName(const std::string &s) {
  static const char *n[] = {"up", "down", "left", "right", "a", "b", "x", "y", "l1", "r1", "l2", "r2", "select", "start", "l3", "r3", "menu", "lsup", "lsdown", "lsleft", "lsright", "rsleft", "rsright", "rsup", "rsdown"};
  for (int i = 0; i < BTN_COUNT; i++)
    if (s == n[i]) return (Btn)i;
  return BTN_COUNT;
}

static std::string readFile(const std::string &f) {
  std::ifstream in(f);
  std::stringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

// Knulli's battery saver dims the screen and mutes the sound when no input device has been used
// for a while; MIDI comes in through /dev/snd, so the MPK's keys and knobs didn't count.
// Newer Knulli (idlewatcher) reads the input devices themselves: a virtual keyboard of ours taps
// F24 (a key nothing uses). Older Knulli (battery-saver.sh) watches reads in /dev/input: a file of
// ours there is read. Both on MIDI (wakes it up) and every 20 s while playing or recording.
void keepAwake(unsigned midiAt, bool busy) {
#ifndef __ANDROID__
  static int ui = -2, file = -2;
  static unsigned lastMidi = 0, lastPoke = 0;
  const unsigned now = SDL_GetTicks();
  const bool midi = midiAt != lastMidi;
  lastMidi = midiAt;
  if (!(midi && now - lastPoke > 800) && !(busy && now - lastPoke > 20000)) return;
  lastPoke = now;
  if (ui == -2) {
    ui = open("/dev/uinput", O_WRONLY | O_NONBLOCK | O_CLOEXEC);
    if (ui >= 0) {
      ioctl(ui, UI_SET_EVBIT, EV_KEY);
      ioctl(ui, UI_SET_KEYBIT, KEY_F24);
      uinput_setup us{};
      us.id.bustype = BUS_VIRTUAL, us.id.vendor = 0x1234, us.id.product = 0x5678;
      std::snprintf(us.name, sizeof us.name, "Groovebox MIDI activity");
      if (ioctl(ui, UI_DEV_SETUP, &us) < 0 || ioctl(ui, UI_DEV_CREATE) < 0) close(ui), ui = -1;
      else std::atexit([] { ioctl(ui, UI_DEV_DESTROY); close(ui); });
    }
    std::fprintf(stderr, "[awake] virtual keyboard %s\n", ui >= 0 ? "ready" : std::strerror(errno));
  }
  if (ui >= 0) {
    auto emit = [](int type, int code, int value) {
      input_event ev{};
      ev.type = type, ev.code = code, ev.value = value;
      if (write(ui, &ev, sizeof ev) != (ssize_t)sizeof ev) {}
    };
    emit(EV_KEY, KEY_F24, 1), emit(EV_SYN, SYN_REPORT, 0);
    emit(EV_KEY, KEY_F24, 0), emit(EV_SYN, SYN_REPORT, 0);
  }
  if (file == -2) {
    file = open("/dev/input/groovebox-midi", O_RDWR | O_CREAT | O_CLOEXEC, 0644);
    if (file >= 0) {
      if (write(file, "1\n", 2) != 2) {}
      std::atexit([] { unlink("/dev/input/groovebox-midi"); });
    }
  }
  char c;
  if (file >= 0 && pread(file, &c, 1, 0) != 1) {}
#else
  (void)midiAt, (void)busy;
#endif
}

int main(int argc, char **argv) {
  std::signal(SIGTERM, [](int) { gotSignal = 1; });
  std::signal(SIGINT, [](int) { gotSignal = 1; });
  const char *home = std::getenv("GROOVEBOX_HOME");
  char cwd[1024] = ".";
  if (!home && getcwd(cwd, sizeof cwd)) home = cwd;
  app.root = home ? home : ".";
  bleStart(app.root);
#ifdef __ANDROID__
  // Android: the app's own folder (Android/data/org.groovebox.app/files), reachable over USB.
  SDL_SetHint(SDL_HINT_ANDROID_TRAP_BACK_BUTTON, "1");
  if (const char *ext = SDL_AndroidGetExternalStoragePath()) app.root = ext;
  else if (const char *in = SDL_AndroidGetInternalStoragePath()) app.root = in;
  androidCopyAssets(app.root, buildNumber());
#endif
  for (auto d : {"/projects", "/samples", "/soundfonts", "/conf"}) mkdir((app.root + d).c_str(), 0755);

  if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_AUDIO | SDL_INIT_GAMECONTROLLER) != 0) {
    std::fprintf(stderr, "SDL_Init: %s\n", SDL_GetError());
    return 1;
  }
  int W = 720, H = 720;
  Uint32 flags = SDL_WINDOW_SHOWN;
  const char *ww = std::getenv("GB_W"), *wh = std::getenv("GB_H");
  if (ww && wh) W = std::atoi(ww), H = std::atoi(wh);
  else flags |= SDL_WINDOW_FULLSCREEN_DESKTOP;
  SDL_Window *win = SDL_CreateWindow("Groovebox", SDL_WINDOWPOS_CENTERED, SDL_WINDOWPOS_CENTERED, W, H, flags);
  if (!win) {
    std::fprintf(stderr, "window: %s\n", SDL_GetError());
    return 1;
  }
  SDL_Renderer *ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_ACCELERATED | SDL_RENDERER_PRESENTVSYNC);
  if (!ren) ren = SDL_CreateRenderer(win, -1, SDL_RENDERER_SOFTWARE);
  int ow, oh;
  SDL_GetRendererOutputSize(ren, &ow, &oh);
  // Laid out for a height of 720 (the CubeXX); wider screens get more width. A smaller layout
  // height = bigger everything (Project page: Screen size). Default: Medium (600).
  int uiH = 600;
  if (const int s = std::atoi(readFile(app.root + "/conf/ui_height.txt").c_str()); s >= 400 && s <= 900) uiH = s;
  if (const char *e = std::getenv("GB_UI_H")) uiH = std::atoi(e);
  H = app.uiH = uiH;
  W = std::max(H, ow * H / std::max(1, oh));
  SDL_RenderSetLogicalSize(ren, W, H);
  gfx::setPixelScale((float)oh / H);
  SDL_ShowCursor(SDL_DISABLE);
  if (!gfx::init(ren, app.root + "/assets")) {
    std::fprintf(stderr, "fonts missing in %s/assets\n", app.root.c_str());
    return 1;
  }
  for (int i = 0; i < SDL_NumJoysticks(); i++)
    if (SDL_IsGameController(i)) SDL_GameControllerOpen(i);

  {
    app.swapAB = readFile(app.root + "/conf/swap_buttons").rfind("1", 0) == 0;  // off unless turned on
  }
  {
    std::stringstream ls(readFile(app.root + "/conf/lights.txt"));
    int on = 1;
    float br = 0.7f;
    if (ls >> on >> br) app.ledsOn = on != 0, app.ledBright = std::clamp(br, 0.05f, 1.0f);
  }
  if (!std::getenv("GB_SCRIPT")) checkUpdate(app, true);  // quietly, at start
  static Midi midi;
  midi.start();
  app.midiDevices = [] { return midi.devices(); };
  app.midiLast = [] { return midi.lastMessage; };
  // MIDI controls mean the app's own A / B / X / Y (what the hints say), so undo the CubeXX's
  // physical button swap that setButton applies.
  // The Sound list shown on the Pads page: taps on it work the list, not the pads.
  app.listTap = [](int pageId, int b) {
    if (pageId != PSound || app.page != PPads) return false;
    inputList(app, PSound, soundRows(app), (Btn)b);
    return true;
  };
  app.virtualButton = [](int b, bool down) {
    Btn v = (Btn)b;
    if (!app.swapAB) v = v == A ? B : v == B ? A : v == X ? Y : v == Y ? X : v;
    setButton(v, down);
  };
  Leds leds;
  app.ledsFound = leds.open();
  std::string last = readFile(app.root + "/conf/last.txt");
  while (!last.empty() && (last.back() == '\n' || last.back() == '\r')) last.pop_back();
  app.audio.start();
  app.audio.loadVoices(app.root + "/assets/countin");  // spoken count-in
  if (last.empty() || !app.load(last)) {
    app.p = initialProject();
    app.audio.sync(app.p);
    app.save();
  }

  // Test hooks: GB_SCRIPT="r1,r1,a" presses buttons (one every 6 frames, "~" pauses), then
  // GB_SHOT saves the screen as a BMP and quits.
  std::vector<std::string> script;
  if (const char *s = std::getenv("GB_SCRIPT")) {
    std::stringstream ss(s);
    std::string tok;
    while (std::getline(ss, tok, ',')) script.push_back(tok);
  }
  const char *shot = std::getenv("GB_SHOT");
  if (const char *c = std::getenv("GB_TEST_ARP")) {  // tests: the custom arp editor on track c
    app.page = PSound;
    app.selectTrack(std::atoi(c));
    app.arpEdit = true;
  }
  if (const char *c = std::getenv("GB_TEST_CHOP")) {  // tests: the chop editor on pad c (0-15)
    app.page = PSound;
    app.audio.sync(app.p);
    app.pad() = std::atoi(c);
    openChop(app);
  }
  size_t scriptPos = 0;
  int frame = 0;

  float secondScale = 1;  // second screen: its pixels per layout pixel
  mouse::touched = [](int scr) {  // a touch moves the buttons to that screen (not on the tabs / transport)
    if (!duo || !app.menu.empty() || app.browsing || app.cloud.open) return;
    if (scr == 1 && (mouse::y < 64 || mouse::y >= duoBottomH - 56)) return;
    if (scr == 0 || !duoTopIsControl()) duoSwitch(scr);
  };
  bool wasSwap = app.swapAB;
  while (!app.quit && !gotSignal) {
    if (app.uiH != H) {  // Screen size changed (Project page)
      SDL_GetRendererOutputSize(ren, &ow, &oh);
      H = app.uiH;
      W = std::max(H, ow * H / std::max(1, oh));
      if (!duo) SDL_RenderSetLogicalSize(ren, W, H);
      gfx::setPixelScale((float)oh / H);
    }
    if (duo) SDL_GetRendererOutputSize(ren, &ow, &oh), mouse::scale = (float)oh / H;
    for (const SecondTouch &t : secondTouches())
      if (duo) mouse::finger(t.action, t.id, int(t.x / secondScale), int(t.y / secondScale));
    SDL_Event e;
    while (SDL_PollEvent(&e)) {
      switch (e.type) {
        case SDL_QUIT: app.quit = true; break;
        case SDL_CONTROLLERDEVICEADDED: SDL_GameControllerOpen(e.cdevice.which); break;
        case SDL_CONTROLLERBUTTONDOWN:
        case SDL_CONTROLLERBUTTONUP: {
          Btn b = fromController(e.cbutton.button);
          mouse::hide();
          if (b != BTN_COUNT) setButton(b, e.type == SDL_CONTROLLERBUTTONDOWN);
          break;
        }
        case SDL_CONTROLLERAXISMOTION: axis(e.caxis.axis, e.caxis.value); break;
        case SDL_MOUSEMOTION:
        case SDL_MOUSEBUTTONDOWN:
        case SDL_MOUSEBUTTONUP:
        case SDL_MOUSEWHEEL: {
          const int b = mouse::event(e);
          if (b != BTN_COUNT) tapButton(b);
          break;
        }
        case SDL_KEYDOWN:
        case SDL_KEYUP: {
          if (e.key.repeat) break;
          Btn b = fromKey(e.key.keysym.sym);
          if (b != BTN_COUNT) setButton(b, e.type == SDL_KEYDOWN);
          break;
        }
      }
    }
    if (!script.empty() && frame % 6 == 5) {
      if (scriptPos < script.size()) {
        std::string tok = script[scriptPos++];
        if (tok == "sweep") app.sweep(-0.75f, -0.6f);
        if (tok == "unsweep") app.sweep(0, 0);
        if (tok == "check") checkUpdate(app, true);
        if (int f, tx, ty; std::sscanf(tok.c_str(), "touch%d:%d:%d", &f, &tx, &ty) == 3) mouse::finger(f, 0, tx, ty);  // second screen
        bool hold = false, rel = false;
        if (!tok.empty() && tok[0] == '+') hold = true, tok = tok.substr(1);
        if (!tok.empty() && tok[0] == '-') rel = true, tok = tok.substr(1);
        Btn b = byName(tok);
        if (b != BTN_COUNT) {
          if (!rel) setButton(b, true);
          if (!hold) setButton(b, false);
        }
      } else if (shot) {
        const char *d = std::getenv("GB_DUO");  // tests: "top" or "bottom", the Duo's screens
        if (d) duo = true;
        if (!d && !duo) draw(W, H);
        else if (!d) drawDuoTop(W, H);
        else if (std::string(d) == "top") drawDuoTop(W, H);
        else drawDuoBottom(W, H);
        SDL_Surface *s = SDL_CreateRGBSurfaceWithFormat(0, ow, oh, 32, SDL_PIXELFORMAT_ARGB8888);
        SDL_RenderReadPixels(ren, nullptr, SDL_PIXELFORMAT_ARGB8888, s->pixels, s->pitch);
        SDL_SaveBMP(s, shot);
        SDL_FreeSurface(s);
        break;
      }
    }
    repeatButtons();
    {  // once, shortly after start: a new CubeXX USB patch in this package? (not in tests)
      static bool asked = false;
      if (!asked && (script.empty() || std::getenv("GB_TEST_CUBEXX")) && SDL_GetTicks() > 2500 && app.menu.empty() && !app.browsing) {
        asked = true;
        cubexxPatchPrompt(app);
      }
    }
    pollCloud(app);
    pollUpdate(app);
    blePoll(app);
    // Theme (checked once a second): Android's dark-theme setting; on the CubeXX the time of day and
    // the battery. GB_THEME=light / dark to test.
    {
      static unsigned lastTheme = 0;
      if (SDL_GetTicks() - lastTheme > 1000 || !lastTheme) {
        lastTheme = SDL_GetTicks() | 1;
#ifdef __ANDROID__
        C::setLight(!androidIsNight());
#else
        // The CubeXX has no light sensor: light by day (7:00-19:00, its clock), dark at night,
        // and dark when the battery is at 20% or less and not charging.
        const std::time_t now = std::time(nullptr);
        const std::tm *lt = std::localtime(&now);
        const Battery b = battery();
        const bool low = b.level >= 0 && b.level <= 20 && !b.charging;
        bool light = lt && lt->tm_hour >= 7 && lt->tm_hour < 19 && !low;
        if (const char *t = std::getenv("GB_THEME")) light = std::string(t) == "light";
        C::setLight(light);
#endif
      }
    }
    handleMidi(app, midi);
    updatePadLights(app, midi);
    keepAwake(midiActivity, app.audio.playing() || app.audio.recording());
    if (std::string n = midi.takePadNote(); !n.empty()) app.say(n);
    // Checks again every 2 minutes while Groovebox is open (a new build shows up soon after it is published).
    if (!std::getenv("GB_SCRIPT") && !app.upd.busy && SDL_GetTicks() - app.upd.lastCheck > 2u * 60 * 1000) checkUpdate(app, true);
    app.tickCountIn();
    app.pollRecording();
    app.audio.tick();
    {
      // The second screen first (Retroid Pocket Duo), then the main one, which paces the frames.
      int bw = 0, bh = 0;
      SDL_RenderFlush(ren);
      const bool two = secondBegin(bw, bh);
      if (two != duo) {
        duo = two;
        // Two screens: each one's scale is set by hand, and touches come in screen pixels.
        SDL_RenderSetLogicalSize(ren, duo ? 0 : W, duo ? 0 : H);
        if (!duo) SDL_RenderSetScale(ren, 1, 1), SDL_RenderSetLogicalSize(ren, W, H), mouse::scale = 1;
      }
      if (duo) {
        SDL_GetRendererOutputSize(ren, &ow, &oh);
        const int lh = std::max(H, 600);  // the pads page needs this much height
        secondScale = (float)bh / lh;
        // SDL measures from the main screen's top; OpenGL from the bottom, where both start.
        const SDL_Rect all{0, oh - bh, bw, bh};
        SDL_RenderSetScale(ren, 1, 1);
        SDL_RenderSetViewport(ren, &all);
        SDL_RenderSetScale(ren, secondScale, secondScale);
        mouse::setScreen(1);
        drawDuoBottom(std::max(lh, bw * lh / bh), lh);
        SDL_RenderFlush(ren);
        secondEnd();
        SDL_RenderSetScale(ren, 1, 1);
        SDL_RenderSetViewport(ren, nullptr);
        SDL_RenderSetScale(ren, (float)oh / H, (float)oh / H);
        mouse::setScreen(0);
        drawDuoTop(W, H);
      } else draw(W, H);
    }
    SDL_RenderPresent(ren);
    if (!script.empty()) SDL_Delay(16);  // tests: real time passes like at 60 fps
    frame++;
    leds.update(app);
    {
      static bool lastOn = app.ledsOn;
      static float lastBr = app.ledBright;
      if (lastOn != app.ledsOn || lastBr != app.ledBright) {
        lastOn = app.ledsOn, lastBr = app.ledBright;
        std::ofstream(app.root + "/conf/lights.txt") << (app.ledsOn ? 1 : 0) << " " << app.ledBright;
      }
    }
    if (app.swapAB != wasSwap) {
      wasSwap = app.swapAB;
      std::ofstream(app.root + "/conf/swap_buttons") << (app.swapAB ? "1" : "0");
    }
    // Saved 2 s after the last change.
    if (app.dirty && SDL_GetTicks() - app.lastEditMs > 2000) app.save();
  }
  if (app.audio.recording()) app.edit([](Project &q) { app.audio.stopRecording(q); });
  if (app.dirty || !app.projectFile.empty()) app.save();
#ifdef __ANDROID__
  if (app.restart) androidRestart();  // a hot update: open again in a fresh process (saved above)
  app.restart = false;
#endif
  midi.stop();
  leds.close();
  app.audio.shutdown();
  gfx::quit();
  SDL_DestroyRenderer(ren);
  SDL_DestroyWindow(win);
  SDL_Quit();
  if (app.restart) {
    // The updated program, same arguments, same process (PortMaster keeps waiting for it).
    execv(argv[0], argv);
  }
  return 0;
}
