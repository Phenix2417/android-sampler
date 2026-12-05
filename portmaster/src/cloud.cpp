// Freesound (freesound.org): search its library of Creative Commons sounds and put one on a
// pad. Uses the system curl over Wi-Fi, on a background thread. Downloads the high-quality
// OGG preview (no Freesound login needed), saved in samples/freesound with a CREDITS.txt line.
#include <sys/stat.h>

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <fstream>
#include <mutex>
#include <sstream>
#include <thread>

#include "app.h"
#include "third_party/json.hpp"

using nlohmann::json;

namespace {
// Work done off the main thread, handed back through here.
std::mutex m;
bool searchDone = false, downloadDone = false;
std::vector<CloudSound> found;
int foundCount = 0;
std::string error, downloadedFile;
CloudSound downloaded;

const char *ROWS[4] = {"1234567890", "qwertyuiop", "asdfghjkl'", "zxcvbnm-_."};
// Row 4: special keys.
enum { K_SHIFT, K_SPACE, K_DEL, K_SEARCH, K_CLOSE, K_COUNT };
const char *SPECIAL[K_COUNT] = {"Shift", "Space", "Delete", "Search", "Close"};

std::string keyPath(App &a) { return a.root + "/conf/freesound_key.txt"; }
std::string readKey(App &a) {
  std::ifstream f(keyPath(a));
  std::string k;
  std::getline(f, k);
  while (!k.empty() && (k.back() == '\r' || k.back() == ' ')) k.pop_back();
  return k;
}

std::string urlEncode(const std::string &s) {
  std::string o;
  char b[4];
  for (unsigned char c : s) {
    if (std::isalnum(c) || c == '-' || c == '_' || c == '.' || c == '~') o += (char)c;
    else std::snprintf(b, sizeof b, "%%%02X", c), o += b;
  }
  return o;
}

// Runs curl; returns its output (empty on failure).
std::string run(const std::string &args, int &status) {
  std::string cmd = "curl -sSL --max-time 25 " + args + " 2>&1";
  FILE *p = popen(cmd.c_str(), "r");
  std::string out;
  if (!p) { status = -1; return out; }
  char buf[8192];
  size_t n;
  while ((n = fread(buf, 1, sizeof buf, p)) > 0) out.append(buf, n);
  status = pclose(p);
  return out;
}
std::string quote(const std::string &s) {
  std::string o = "'";
  for (char c : s) o += c == '\'' ? std::string("'\\''") : std::string(1, c);
  return o + "'";
}

std::string shortLicence(const std::string &l) {
  if (l.find("0") != std::string::npos || l.find("zero") != std::string::npos) return "CC0";
  if (l.find("NonCommercial") != std::string::npos || l.find("-nc") != std::string::npos) return "BY-NC";
  if (l.find("Sampling") != std::string::npos) return "Sampling+";
  return "BY";
}

std::string safe(std::string s) {
  for (auto &c : s)
    if (!(std::isalnum((unsigned char)c) || c == '-' || c == '_' || c == '.')) c = '_';
  return s.substr(0, 60);
}
}  // namespace

void openCloud(App &a) {
  Cloud &c = a.cloud;
  c.open = true;
  c.trackIndex = a.track;
  c.pad = a.pad();
  c.keyMode = readKey(a).empty();
  c.inResults = !c.results.empty() && !c.keyMode;
  c.status = c.keyMode ? "" : c.status;
}

static void startSearch(App &a) {
  Cloud &c = a.cloud;
  const std::string key = readKey(a);
  if (key.empty()) { c.keyMode = true; return; }
  if (c.query.empty()) { c.status = "Type something to search for"; return; }
  if (c.busy) return;
  c.busy = true;
  c.status = "Searching…";
  std::string filter = "duration:[0 TO 30]";
  if (c.licence == 1) filter += " license:\"Creative Commons 0\"";
  if (c.licence == 2) filter += " -license:\"Attribution NonCommercial\"";
  const std::string url = "https://freesound.org/apiv2/search/?query=" + urlEncode(c.query) + "&filter=" + urlEncode(filter) +
                          "&fields=id,name,username,license,duration,previews&page_size=40&page=" + std::to_string(c.page) + "&token=" + urlEncode(key);
  std::thread([url] {
    int st = 0;
    std::string out = run(quote(url), st);
    std::vector<CloudSound> list;
    std::string err;
    int count = 0;
    json j = json::parse(out, nullptr, false);
    if (j.is_object() && j.contains("results")) {
      count = j.value("count", 0);
      for (auto &r : j["results"]) {
        CloudSound s;
        s.id = r.value("id", 0L);
        s.name = r.value("name", "");
        s.user = r.value("username", "");
        s.license = shortLicence(r.value("license", ""));
        s.duration = r.value("duration", 0.0);
        if (r.contains("previews")) s.preview = r["previews"].value("preview-hq-ogg", r["previews"].value("preview-hq-mp3", ""));
        list.push_back(s);
      }
    } else if (j.is_object() && j.contains("detail")) {
      err = "Freesound: " + j["detail"].get<std::string>();
    } else {
      err = out.empty() ? "No connection: is Wi-Fi on?" : "No connection (" + out.substr(0, 60) + ")";
    }
    std::lock_guard<std::mutex> l(m);
    found = list, foundCount = count, error = err, searchDone = true;
  }).detach();
}

static void download(App &a, const CloudSound &s) {
  Cloud &c = a.cloud;
  if (c.busy || s.preview.empty()) return;
  c.busy = true;
  c.status = "Getting " + s.name + "…";
  const std::string dir = a.root + "/samples/freesound";
  mkdir((a.root + "/samples").c_str(), 0755);
  mkdir(dir.c_str(), 0755);
  std::string base = s.name;
  const auto dot = base.find_last_of('.');
  if (dot != std::string::npos && base.size() - dot <= 5) base = base.substr(0, dot);
  const std::string ext = s.preview.find(".mp3") != std::string::npos ? ".mp3" : ".ogg";
  const std::string file = dir + "/" + std::to_string(s.id) + "_" + safe(base) + ext;
  std::thread([s, file, dir] {
    int st = 0;
    std::string out;
    struct stat info;
    if (stat(file.c_str(), &info) != 0 || info.st_size == 0) out = run("-o " + quote(file) + " " + quote(s.preview), st);
    std::lock_guard<std::mutex> l(m);
    if (st != 0 || stat(file.c_str(), &info) != 0 || info.st_size == 0) {
      error = "Download failed" + (out.empty() ? std::string() : ": " + out.substr(0, 60));
    } else {
      // Credit the creator (needed for BY licences).
      std::ofstream credits(dir + "/CREDITS.txt", std::ios::app);
      credits << s.name << " by " << s.user << " (" << s.license << ") https://freesound.org/s/" << s.id << "/\n";
      downloadedFile = file;
      downloaded = s;
    }
    downloadDone = true;
  }).detach();
}

void pollCloud(App &a) {
  Cloud &c = a.cloud;
  std::lock_guard<std::mutex> l(m);
  if (searchDone) {
    searchDone = false;
    c.busy = false;
    if (!error.empty()) {
      c.status = error;
      // A wrong key: type it again.
      if (error.find("token") != std::string::npos) c.keyMode = true, c.keyText.clear(), c.inResults = false;
    } else {
      c.results = found;
      c.count = foundCount;
      c.sel = 0;
      c.status = c.results.empty() ? "Nothing found" : std::to_string(foundCount) + " sounds";
      if (!c.results.empty()) c.inResults = true;
    }
    error.clear();
  }
  if (downloadDone) {
    downloadDone = false;
    c.busy = false;
    if (!error.empty()) {
      c.status = error;
      error.clear();
      return;
    }
    const int ti = std::clamp(c.trackIndex, 0, (int)a.p.tracks.size() - 1);
    if (a.p.tracks.empty() || !hasPads(a.p.tracks[ti].type)) return;
    const int pad = c.pad;
    const std::string file = downloadedFile;
    std::string label = downloaded.name;
    const auto dot = label.find_last_of('.');
    if (dot != std::string::npos && label.size() - dot <= 5) label = label.substr(0, dot);
    a.edit([&](Project &q) {
      Pad &x = q.tracks[ti].pads[pad];
      x.label = label.substr(0, 40);
      x.file = file;
      x.start = 0, x.end = -1, x.gate = false;
      x.version++;
    });
    a.audio.padDown(a.p.tracks[ti], pad);
    a.audio.padUp(a.p.tracks[ti], pad);
    c.status = "On " + padName(pad) + ": " + label + " (" + downloaded.license + ")";
  }
}

// ---------------------------------------------------------------------------------------------

void drawCloud(App &a, int x, int y, int w, int h) {
  Cloud &c = a.cloud;
  gfx::rect(x, y, w, h, C::bg);
  const Track *t = a.p.tracks.empty() ? nullptr : &a.p.tracks[std::clamp(c.trackIndex, 0, (int)a.p.tracks.size() - 1)];
  gfx::icon("cloud-search", x + 30, y + 24, 24, C::accent);
  gfx::text(x + 50, y + 24, c.keyMode ? "Freesound: your API key" : "Freesound", 18, C::text, TLeft, true);
  if (t) gfx::text(x + w - 20, y + 24, "Goes on " + t->name + " · " + padName(c.pad), 14, C::dim, TRight);

  // Text field
  const std::string &txt = c.keyMode ? c.keyText : c.query;
  gfx::round(x + 16, y + 46, w - 32, 44, 10, C::panel);
  if (!c.inResults) gfx::roundFrame(x + 16, y + 46, w - 32, 44, 10, C::accent, 2);
  gfx::icon(c.keyMode ? "key" : "magnify", x + 38, y + 68, 20, C::dim);
  const bool blink = (SDL_GetTicks() / 500) % 2 && !c.inResults;
  gfx::text(x + 58, y + 68, txt.empty() && !blink ? (c.keyMode ? "Paste-free typing: 40 letters and digits" : "kick, 808, vocal chop…") : txt + (blink ? "|" : ""), 17,
            txt.empty() ? C::dim : C::text, TLeft, false, w - 100);
  gfx::text(x + w - 30, y + 68, c.status, 13, c.busy ? C::accent : C::dim, TRight, false, w / 2);

  int ky = y + 100;
  if (c.keyMode) {
    gfx::text(x + 20, ky + 10, "1. On your phone, sign in at freesound.org and open freesound.org/apiv2/apply", 13, C::dim);
    gfx::text(x + 20, ky + 30, "2. Create a key, then type it below (or copy it into ports/groovebox/conf/freesound_key.txt)", 13, C::dim);
    ky += 46;
  }
  if (!c.inResults || c.keyMode) {
    // On-screen keyboard
    const int kw = (w - 40) / 10, kh = 44;
    for (int r = 0; r < 4; r++)
      for (int k = 0; k < 10; k++) {
        const int bx = x + 20 + k * kw, by = ky + r * (kh + 6);
        const bool on = c.kr == r && c.kc == k;
        char ch = ROWS[r][k];
        if (c.shift && std::isalpha((unsigned char)ch)) ch = (char)std::toupper(ch);
        gfx::round(bx + 2, by, kw - 4, kh, 8, on ? C::accent : C::raised);
        gfx::text(bx + kw / 2, by + kh / 2, std::string(1, ch), 18, on ? C::black : C::text, TCenter, true);
      }
    const int sw = (w - 40) / K_COUNT, sy = ky + 4 * (kh + 6);
    for (int k = 0; k < K_COUNT; k++) {
      const bool on = c.kr == 4 && c.kc == k;
      const bool lit = k == K_SHIFT && c.shift;
      gfx::round(x + 22 + k * sw, sy, sw - 4, kh, 8, on ? C::accent : lit ? C::accentDim : C::raised);
      gfx::text(x + 20 + k * sw + sw / 2, sy + kh / 2, k == K_SEARCH && c.keyMode ? "Save key" : SPECIAL[k], 15, on ? C::black : C::text, TCenter, true);
    }
    ky = sy + kh + 12;
  }
  if (c.keyMode) return;

  // Results
  const int rh = 48, top = c.inResults ? y + 100 : ky;
  const int visible = std::max(1, (y + h - top - 6) / rh);
  const int n = (int)c.results.size();
  if (!n) {
    gfx::text(x + w / 2, top + 40, c.busy ? "" : "Sounds up to 30 s. A licence filter is on Y in the list.", 14, C::dim, TCenter);
    return;
  }
  c.sel = std::clamp(c.sel, 0, n - 1);
  const int first = std::clamp(c.sel - visible / 2, 0, std::max(0, n - visible));
  for (int i = first; i < n && i < first + visible; i++) {
    const CloudSound &s = c.results[i];
    const int ry = top + (i - first) * rh;
    const bool on = c.inResults && i == c.sel;
    gfx::round(x + 12, ry, w - 24, rh - 4, 10, on ? C::raised : C::panel);
    if (on) gfx::roundFrame(x + 12, ry, w - 24, rh - 4, 10, C::accent, 2);
    gfx::text(x + 28, ry + 15, s.name, 16, C::text, TLeft, true, w - 220);
    gfx::text(x + 28, ry + 33, "by " + s.user, 12, C::dim, TLeft, false, w - 220);
    char d[16];
    std::snprintf(d, sizeof d, "%.1f s", s.duration);
    gfx::text(x + w - 112, ry + rh / 2 - 2, d, 14, C::dim, TRight);
    const Color lc = s.license == "CC0" ? C::good : s.license == "BY" ? hex("#3fb8ff") : hex("#ffcc00");
    gfx::round(x + w - 98, ry + 11, 70, 22, 6, alpha(lc, 50));
    gfx::text(x + w - 63, ry + 22, s.license, 12, lc, TCenter, true);
  }
}

void inputCloud(App &a, Btn b) {
  Cloud &c = a.cloud;
  if (c.inResults && !c.keyMode) {
    const int n = (int)c.results.size();
    switch (b) {
      case Up: if (c.sel > 0) c.sel--; else c.inResults = false; break;
      case Down: if (n) c.sel = std::min(n - 1, c.sel + 1); break;
      case A: if (n) download(a, c.results[c.sel]); break;
      case B: c.inResults = false; break;
      case Y:
        c.licence = (c.licence + 1) % 3;
        a.say(c.licence == 0 ? "Any licence" : c.licence == 1 ? "CC0 only (no credit needed)" : "No non-commercial sounds");
        c.page = 1;
        startSearch(a);
        break;
      case R2: if (c.count > c.page * 40) c.page++, startSearch(a); break;
      case L2: if (c.page > 1) c.page--, startSearch(a); break;
      case Start: c.open = false; break;
      default: break;
    }
    return;
  }
  std::string &txt = c.keyMode ? c.keyText : c.query;
  auto submit = [&] {
    if (c.keyMode) {
      if (c.keyText.size() < 20) { c.status = "That key looks too short"; return; }
      mkdir((a.root + "/conf").c_str(), 0755);
      std::ofstream(keyPath(a)) << c.keyText << "\n";
      c.keyMode = false;
      c.status = "Key saved";
      c.kr = 1, c.kc = 0;
      return;
    }
    c.page = 1;
    startSearch(a);
  };
  switch (b) {
    case Up: c.kr = (c.kr + 4) % 5; if (c.kr == 4) c.kc = std::min(c.kc, K_COUNT - 1); break;
    case Down:
      if (c.kr == 4 && !c.results.empty() && !c.keyMode) { c.inResults = true; break; }
      c.kr = (c.kr + 1) % 5;
      if (c.kr == 4) c.kc = std::min(c.kc * K_COUNT / 10, K_COUNT - 1);
      break;
    case Left: c.kc = (c.kc + (c.kr == 4 ? K_COUNT : 10) - 1) % (c.kr == 4 ? K_COUNT : 10); break;
    case Right: c.kc = (c.kc + 1) % (c.kr == 4 ? K_COUNT : 10); break;
    case A:
      if (c.kr < 4) {
        char ch = ROWS[c.kr][c.kc];
        if (c.shift && std::isalpha((unsigned char)ch)) ch = (char)std::toupper(ch);
        if (txt.size() < 60) txt += ch;
      } else if (c.kc == K_SHIFT) c.shift = !c.shift;
      else if (c.kc == K_SPACE) { if (!c.keyMode) txt += ' '; }
      else if (c.kc == K_DEL) { if (!txt.empty()) txt.pop_back(); }
      else if (c.kc == K_SEARCH) submit();
      else c.open = false;
      break;
    case B: if (!txt.empty()) txt.pop_back(); break;
    case X: if (!c.keyMode) txt += ' '; break;
    case Y: c.shift = !c.shift; break;
    case Start: submit(); break;
    case R2: if (!c.results.empty() && !c.keyMode) c.inResults = true; break;
    default: break;
  }
}
