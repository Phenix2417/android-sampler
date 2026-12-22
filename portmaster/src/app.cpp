#include "app.h"
#include "mouse.h"

#include <dirent.h>
#include <sys/stat.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <fstream>
#include <sstream>

const double GRIDS[5] = {PPQ, PPQ / 2.0, PPQ / 4.0, PPQ / 8.0, PPQ / 3.0};
const char *GRID_NAMES[5] = {"1/4", "1/8", "1/16", "1/32", "1/8 T"};

Track *App::cur() {
  if (p.tracks.empty()) return nullptr;
  track = std::clamp(track, 0, (int)p.tracks.size() - 1);
  return &p.tracks[track];
}
Pattern *App::pat() { return activePattern(p); }
int &App::pad() {
  static int none = 0;
  Track *t = cur();
  return t ? padSel[t->id] : none;
}

void App::edit(const std::function<void(Project &)> &fn, const std::string &key) {
  const unsigned now = SDL_GetTicks();
  const bool merge = !key.empty() && key == lastKey && now - lastEditMs < 1500;
  if (!merge) {
    undo.push_back(p);
    if (undo.size() > 100) undo.erase(undo.begin());
    redo.clear();
  }
  lastKey = key;
  lastEditMs = now;
  fn(p);
  audio.sync(p);
  if (!dirty) dirtySince = now;
  dirty = true;
}

void App::doUndo() {
  if (undo.empty()) return say("Nothing to undo");
  redo.push_back(p);
  p = undo.back();
  undo.pop_back();
  lastKey.clear();
  audio.sync(p);
  dirty = true;
  say("Undo");
}
void App::doRedo() {
  if (redo.empty()) return say("Nothing to redo");
  undo.push_back(p);
  p = redo.back();
  redo.pop_back();
  lastKey.clear();
  audio.sync(p);
  dirty = true;
  say("Redo");
}

void App::say(const std::string &s) {
  toast = s;
  toastUntil = SDL_GetTicks() + 1600;
}

void App::openMenu(const std::string &title, std::vector<MenuItem> items) {
  menuTitle = title;
  menu = std::move(items);
  menuSel = 0;
}

void App::openBrowser(const std::string &title, const std::string &dir, std::vector<std::string> ext, std::function<void(const std::string &)> pick) {
  browsing = true;
  browseTitle = title;
  browseDir = dir;
  browseExt = std::move(ext);
  browsePick = std::move(pick);
  browseSel = 0;
  mkdir(dir.c_str(), 0755);
  scanBrowser();
}

static std::string lowerExt(const std::string &n) {
  auto d = n.find_last_of('.');
  std::string e = d == std::string::npos ? "" : n.substr(d + 1);
  for (auto &c : e) c = (char)std::tolower((unsigned char)c);
  return e;
}

void App::scanBrowser() {
  browseItems.clear();
  if (browseDir != "/" ) browseItems.push_back({"..", true});
  DIR *d = opendir(browseDir.c_str());
  std::vector<std::pair<std::string, bool>> dirs, files;
  if (d) {
    while (dirent *e = readdir(d)) {
      std::string n = e->d_name;
      if (n == "." || n == ".." || n[0] == '.') continue;
      struct stat st;
      if (stat((browseDir + "/" + n).c_str(), &st) != 0) continue;
      if (S_ISDIR(st.st_mode)) dirs.push_back({n, true});
      else if (std::count(browseExt.begin(), browseExt.end(), lowerExt(n))) files.push_back({n, false});
    }
    closedir(d);
  }
  std::sort(dirs.begin(), dirs.end());
  std::sort(files.begin(), files.end());
  browseItems.insert(browseItems.end(), dirs.begin(), dirs.end());
  browseItems.insert(browseItems.end(), files.begin(), files.end());
  browseSel = std::clamp(browseSel, 0, std::max(0, (int)browseItems.size() - 1));
}

static std::string safeName(const std::string &n) {
  std::string s;
  for (char c : n) s += (std::isalnum((unsigned char)c) || c == ' ' || c == '-' || c == '_') ? c : '_';
  return s.empty() ? "Untitled" : s;
}

void App::save() {
  mkdir((root + "/projects").c_str(), 0755);
  if (projectFile.empty()) projectFile = root + "/projects/" + safeName(p.name) + ".json";
  std::ofstream f(projectFile + ".tmp");
  f << toJson(p);
  f.close();
  std::rename((projectFile + ".tmp").c_str(), projectFile.c_str());
  std::ofstream last(root + "/conf/last.txt");
  last << projectFile;
  dirty = false;
}

bool App::load(const std::string &file) {
  std::ifstream f(file);
  if (!f) return false;
  std::stringstream ss;
  ss << f.rdbuf();
  Project np;
  if (!fromJson(ss.str(), np)) return false;
  audio.allOff();
  audio.stop();
  p = np;
  projectFile = file;
  undo.clear(), redo.clear();
  track = 0;
  audio.sync(p);
  dirty = false;
  return true;
}

std::vector<std::string> App::projectFiles() {
  std::vector<std::string> out;
  DIR *d = opendir((root + "/projects").c_str());
  if (!d) return out;
  while (dirent *e = readdir(d)) {
    std::string n = e->d_name;
    if (n.size() > 5 && n.substr(n.size() - 5) == ".json") out.push_back(root + "/projects/" + n);
  }
  closedir(d);
  std::sort(out.begin(), out.end());
  return out;
}

void App::togglePlay() {
  if (countLeft > 0) {  // stop during the count-in: cancel it (stays armed)
    countLeft = 0;
    say("Count-in cancelled");
    return;
  }
  if (audio.recording()) {
    audio.allOff();
    pollRecording(true);
    edit([&](Project &q) { audio.stopRecording(q); }, "recording");
    say("Recorded");
  } else if (audio.playing()) {
    audio.stop();
  } else if (recArmed) {
    // Armed: count in (one or two bars of clicks), then record from here.
    if (p.countIn <= 0) {
      audio.startRecording();
      say("Recording");
    } else {
      countLeft = 4 * p.countIn + 1;  // the clicks, then the start
      nextClickMs = SDL_GetTicks();
    }
  } else {
    audio.play();
  }
}

// Record arm stays on until REC is pressed again (stopping keeps it armed, like the MPK's light).
void App::toggleRecord() {
  if (audio.recording()) {  // REC while recording: the recording ends and disarms; playback goes on
    pollRecording(true);
    edit([&](Project &q) { audio.stopRecording(q, true); }, "recording");
    recArmed = false;
    return say("Record off (still playing)");
  }
  if (countLeft > 0) {  // REC during the count-in: cancel and disarm
    countLeft = 0, recArmed = false;
    return say("Record off");
  }
  if (audio.playing()) {  // already playing: arm and punch in now
    recArmed = true;
    audio.startRecording();
    return say("Recording: play the pads or keys");
  }
  recArmed = !recArmed;
  say(recArmed ? "Record armed: press Play to start" : "Record off");
}

// Real-time recording. Each played note goes into the pattern under the playhead as soon as the
// playhead reaches its (snapped) step, so it shows at once and plays from the next loop, without
// sounding twice now. Its length follows when the key / pad is let go. One undo step per take.
void App::pollRecording(bool finish) {
  if (!audio.recording() && !finish) { recNotes.clear(); return; }
  const double now = audio.position();
  const double q = p.quantizeRecording ? PPQ / 4.0 : 1;
  for (auto &e : audio.takeRecorded()) {
    if (e.on) {
      const Pattern *at = nullptr;
      double off = 0;
      if (!patternAt(p, e.tick, at, off) || !at) continue;
      const Track *tr = nullptr;
      for (auto &t : p.tracks)
        if (t.slot == e.slot) tr = &t;
      if (!tr) continue;
      RecNote r{e.slot, e.pitch, e.vel, e.tick, e.tick - off + std::round(off / q) * q};
      r.track = tr->id, r.pattern = at->id;
      r.tick = std::fmod(std::max(0.0, std::round(off / q) * q), partLength(*at, tr->id));
      recNotes.push_back(r);
    } else {
      for (auto &r : recNotes)
        if (r.slot == e.slot && r.pitch == e.pitch && r.off < 0) { r.off = e.tick; break; }
    }
  }
  if (recNotes.empty()) return;
  bool changed = false;
  Project next = p;
  for (auto &r : recNotes) {
    // Place it once the playhead is at its step (or the loop wrapped), or at the end of the take.
    if (!r.placed && (finish || now >= r.place || now < r.on)) {
      for (auto &pt : next.patterns)
        if (pt.id == r.pattern) pt.notes[r.track].push_back({r.tick, q == 1 ? 30.0 : q, r.pitch, r.vel}), r.placed = true, changed = true;
    }
    // Let go (or the take ended): set its length.
    if (r.placed && (r.off >= 0 || finish)) {
      double len = (r.off >= 0 ? r.off : now) - r.on;
      if (len < 0)  // let go after the loop wrapped
        for (auto &pt : next.patterns)
          if (pt.id == r.pattern) len += partLength(pt, r.track);
      len = std::max(q == 1 ? 30.0 : q, std::round(len / q) * q);
      for (auto &pt : next.patterns)
        if (pt.id == r.pattern)
          for (auto &n : pt.notes[r.track])
            if (n.pitch == r.pitch && std::fabs(n.tick - r.tick) < 0.5) n.length = len;
      r.off = -2;  // done
      changed = true;
    }
  }
  recNotes.erase(std::remove_if(recNotes.begin(), recNotes.end(), [](const RecNote &r) { return r.placed && r.off == -2; }), recNotes.end());
  if (finish) recNotes.clear();
  if (changed) edit([&](Project &q2) { q2 = next; }, "recording");
}

void App::tickCountIn() {
  if (countLeft <= 0) return;
  if (!SDL_TICKS_PASSED(SDL_GetTicks(), nextClickMs)) return;
  if (countLeft == 1) {
    // The beat after the last click: recording starts on it.
    countLeft = 0;  // stays armed: only REC disarms
    audio.startRecording();
    say("Recording");
    return;
  }
  const int clicks = 4 * std::max(1, p.countIn);
  const int beat = clicks - (countLeft - 1);  // 0-based click number
  // Spoken "four, three, two, one" (falls back to clicks without the voice files).
  if (audio.hasVoices) audio.say(4 - beat % 4);
  else audio.click(beat % 4 == 0);
  say("Count-in  " + std::to_string(4 - beat % 4));
  countLeft--;
  nextClickMs += (unsigned)std::lround(60000.0 / std::max(20.0, p.bpm));
}

void App::selectTrack(int i) {
  if (p.tracks.empty()) return;
  audio.allOff();
  track = std::clamp(i, 0, (int)p.tracks.size() - 1);
  tRow = track;
  focusRoll();
}

// Piano roll cursor on the track's notes (its lowest note), or its selected pad / octave.
void App::focusRoll() {
  Track *t = cur();
  Pattern *pt = pat();
  if (!t || !pt) return;
  if (hasPads(t->type)) {
    rRow = PAD_BASE + std::clamp(padSel[t->id], 0, 15);
    return;
  }
  int lo = 128, hi = -1;
  for (auto &n : pt->notes[t->id]) lo = std::min(lo, n.pitch), hi = std::max(hi, n.pitch);
  rRow = lo <= 127 ? lo : 12 * (t->keys.octave + 1) + t->keys.root;
  rTop = std::min(127, (hi >= 0 ? std::max(hi + 2, rRow + 8) : rRow + 12));
}

// ---------------------------------------------------------------------------------------------
// Melodic tracks: 8 buttons -> scale degrees (with chords)

static const char *NOTE_N[12] = {"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};
static const char *ROMAN[7] = {"I", "II", "III", "IV", "V", "VI", "VII"};

// A progression's chord on a button: built from the key's scale (Major when the scale isn't a
// 7-note one), 3 notes or 4 with 7ths; its numeral (lower case for minor, ° for diminished).
static std::vector<int> progChord(const Track &t, int degree, bool sevenths, std::string *roman) {
  static const std::vector<int> MAJOR = {0, 2, 4, 5, 7, 9, 11};
  const auto &sc0 = SCALES[std::clamp(t.keys.scale, 0, (int)SCALES.size() - 1)].steps;
  const auto &sc = sc0.size() == 7 ? sc0 : MAJOR;
  const int n = 7;
  auto note = [&](int k) { return 12 * (t.keys.octave + 1) + t.keys.root + sc[(degree + k) % n] + 12 * ((degree + k) / n); };
  std::vector<int> out = {note(0), note(2), note(4)};
  if (sevenths) out.push_back(note(6));
  if (roman) {
    const int third = out[1] - out[0], fifth = out[2] - out[0];
    std::string r = ROMAN[degree % 7];
    if (fifth == 6) {
      for (auto &c : r) c = std::tolower(c);
      r += "°";
    } else if (third == 3)
      for (auto &c : r) c = std::tolower(c);
    *roman = r;
  }
  return out;
}

// What a chord type makes of one root note (MIDI keys and the buttons).
std::vector<int> chordNotes(const Track &t, int rootPitch) {
  const ChordType &ct = CHORD_TYPES[std::clamp(t.keys.chord, 0, (int)CHORD_TYPES.size() - 1)];
  std::vector<int> out = {rootPitch};
  if (ct.steps) {  // stacked in the scale's thirds, when the note is in the scale
    const auto &sc = SCALES[std::clamp(t.keys.scale, 0, (int)SCALES.size() - 1)].steps;
    const int n = (int)sc.size(), pc = ((rootPitch - t.keys.root) % 12 + 12) % 12;
    const int idx = (int)(std::find(sc.begin(), sc.end(), pc) - sc.begin());
    if (n >= 5 && idx < n) {
      out.clear();
      for (int k = 0; k < ct.steps; k++) {
        const int d = idx + 2 * k;
        out.push_back(rootPitch - sc[idx] + sc[d % n] + 12 * (d / n));
      }
    }
  } else if (!ct.iv.empty()) {
    out.clear();
    for (int i : ct.iv) out.push_back(rootPitch + i);
  }
  for (auto &x : out) x = std::clamp(x, 0, 127);
  return out;
}

std::vector<int> degreeNotes(const Track &t, int degree) {
  if (t.keys.prog > 0 && t.keys.prog < (int)PROGRESSIONS.size()) {
    // PROGRESSION: buttons 1-4 its chords, 5-8 the same chords with / without 7ths.
    const auto &pr = PROGRESSIONS[t.keys.prog].degrees;
    const int i = degree % 4;
    if (i >= (int)pr.size()) return {};
    return progChord(t, pr[i], t.keys.prog7 != (degree >= 4), nullptr);
  }
  const auto &sc = SCALES[std::clamp(t.keys.scale, 0, (int)SCALES.size() - 1)].steps;
  const int n = (int)sc.size();
  auto note = [&](int d) { return 12 * (t.keys.octave + 1) + t.keys.root + sc[((d % n) + n) % n] + 12 * (int)std::floor(double(d) / n); };
  return chordNotes(t, std::clamp(note(degree), 0, 127));
}

// A chord's name from its notes (C, Dm, B°, Cmaj7, Am9…).
std::string chordName(const std::vector<int> &ns) {
  if (ns.empty()) return "";
  if (ns.size() == 1) return noteName(ns[0]);
  std::vector<int> iv;
  for (int x : ns) iv.push_back(x - ns[0]);
  for (size_t i = 4; i < CHORD_TYPES.size(); i++)
    if (CHORD_TYPES[i].iv == iv) return std::string(NOTE_N[ns[0] % 12]) + CHORD_TYPES[i].suffix;
  // Scale chords with other spellings: name by third / fifth / seventh.
  const int a = iv.size() > 1 ? iv[1] : 0, b = iv.size() > 2 ? iv[2] : 0;
  std::string q = a == 4 && b == 7 ? "" : a == 3 && b == 7 ? "m" : a == 3 && b == 6 ? "°" : a == 4 && b == 8 ? "+" : "";
  if (iv.size() >= 4) {
    const int c = iv[3];
    if (q == "" && c == 11) q = "maj7";
    else if (q == "" && c == 10) q = "7";
    else if (q == "m" && c == 10) q = "m7";
    else if (q == "°" && c == 10) q = "ø7";
    else if (q == "°" && c == 9) q = "°7";
    else if (q == "m" && c == 11) q = "mM7";
    else q += "7";
    if (iv.size() >= 5) {  // 9th chords
      if (q == "7") q = "9";
      else if (q == "maj7") q = "maj9";
      else if (q == "m7") q = "m9";
      else q += "(9)";
    }
  }
  return std::string(NOTE_N[ns[0] % 12]) + q;
}

std::string degreeLabel(const Track &t, int degree) {
  auto ns = degreeNotes(t, degree);
  if (ns.empty()) return "";
  if (ns.size() == 1) return noteName(ns[0]);
  return chordName(ns);
}

// The progression numeral on a button ("" when no progression).
std::string degreeRoman(const Track &t, int degree) {
  if (t.keys.prog <= 0 || t.keys.prog >= (int)PROGRESSIONS.size()) return "";
  const auto &pr = PROGRESSIONS[t.keys.prog].degrees;
  const int i = degree % 4;
  if (i >= (int)pr.size()) return "";
  std::string r;
  progChord(t, pr[i], t.keys.prog7 != (degree >= 4), &r);
  return r + (t.keys.prog7 != (degree >= 4) ? "7" : "");
}

// ---------------------------------------------------------------------------------------------
// List pages

void drawList(App &a, int pageId, const std::vector<Row> &rows, int x, int y, int w, int h) {
  int &sel = a.listSel[pageId];
  int &scroll = a.listScroll[pageId];
  if (rows.empty()) return;
  sel = std::clamp(sel, 0, (int)rows.size() - 1);
  while (sel > 0 && rows[sel].kind == 2) sel--;
  const int rh = 52;
  const int visible = std::max(1, h / rh);
  if (sel < scroll + 1) scroll = std::max(0, sel - 1);
  if (sel > scroll + visible - 2) scroll = sel - visible + 2;
  scroll = std::clamp(scroll, 0, std::max(0, (int)rows.size() - visible));
  gfx::clip(x, y, w, h);
  for (int i = scroll; i < (int)rows.size() && (i - scroll) * rh < h; i++) {
    const Row &r = rows[i];
    const int ry = y + (i - scroll) * rh;
    if (r.kind == 2) {  // section header: small caps style, with an accent tick
      gfx::round(x + 20, ry + rh - 23, 3, 14, 1, C::accent);
      gfx::text(x + 30, ry + rh - 16, r.label, 14, C::dim, TLeft, true);
      continue;
    }
    const bool on = i == sel;
    if (r.kind == 4) {  // BUTTON BAR: MPC-style buttons side by side, lit when on
      const int n = std::max(1, (int)r.btns.size()), gap = 6;
      const int bw = (w - 24 - gap * (n - 1)) / n;
      int &bs = a.listBtn[pageId];
      bs = std::clamp(bs, 0, n - 1);
      for (int k = 0; k < (int)r.btns.size(); k++) {
        const RowBtn &b = r.btns[k];
        const int bx = x + 12 + k * (bw + gap), by = ry + 3, bh = rh - 6;
        const bool pick = on && k == bs;
        const Color body = b.led ? C::accent : C::raised;
        gfx::round(bx, by + 3, bw, bh - 3, 7, b.led ? mix(C::accent, C::black, 0.35f) : C::line);  // its bottom edge
        gfx::round(bx, by, bw, bh - 3, 7, body);
        if (pick) gfx::roundFrame(bx - 2, by - 2, bw + 4, bh + 2, 9, C::head, 2);
        const Color fg = b.off ? alpha(b.led ? C::white : C::text, 90) : b.led ? C::white : C::text;
        gfx::icon(b.icon, bx + bw / 2, by + 15, 19, fg);
        gfx::text(bx + bw / 2, by + 33, b.label, 11, fg, TCenter, true, bw - 6);
        const int kk = k;
        auto tap = [&a, pageId](int bt) { if (a.listTap && a.listTap(pageId, bt)) return; if (a.virtualButton) a.virtualButton(bt, true), a.virtualButton(bt, false); };
        mouse::zone(bx, by, bw, bh, [&a, pageId, i, kk, tap](int) { a.listSel[pageId] = i; a.listBtn[pageId] = kk; tap(A); });
      }
      continue;
    }
    // Mouse: a click selects the row; on the selected row it presses A (toggles flip at once).
    // Value rows: the left / right part of the value steps it down / up. The wheel moves.
    {
      auto tap = [&a, pageId](int b) { if (a.listTap && a.listTap(pageId, b)) return; if (a.virtualButton) a.virtualButton(b, true), a.virtualButton(b, false); };
      const int kind = r.kind;
      const bool adjusts = (bool)r.adjust, acts = (bool)r.press || (kind == 3 && adjusts);
      mouse::zone(x + 12, ry + 4, w - 24, rh - 8, [&a, pageId, i, kind, acts, tap](int) {
        int &s = a.listSel[pageId];
        const bool was = s == i;
        s = i;
        if (acts && (was || kind == 3)) tap(A);
      }, {}, [tap](int d) { tap(d > 0 ? Up : Down); });
      if (kind == 0 && adjusts) {
        const int vw = 200, vx0 = x + w - 24 - vw;
        mouse::zone(vx0, ry + 4, vw / 2, rh - 8, [&a, pageId, i, tap](int) { a.listSel[pageId] = i; tap(Left); }, {},
                    [&a, pageId, i, tap](int d) { a.listSel[pageId] = i; tap(d > 0 ? Right : Left); });
        mouse::zone(vx0 + vw / 2, ry + 4, vw - vw / 2, rh - 8, [&a, pageId, i, tap](int) { a.listSel[pageId] = i; tap(Right); }, {},
                    [&a, pageId, i, tap](int d) { a.listSel[pageId] = i; tap(d > 0 ? Right : Left); });
      }
    }
    const bool hover = !on && mouse::over(x + 12, ry + 4, w - 24, rh - 8);
    // A card: soft shadow, gentle top-lit shading, a hairline highlight. Selected: lifted,
    // with a glowing accent edge and an accent bar on the left.
    {
      const int cx = x + 12, cy = ry + 4, cw = w - 24, ch = rh - 8;
      const Color base = on ? C::raised : hover ? mix(C::panel, C::raised, 0.6f) : C::panel;
      gfx::shadow(cx, cy, cw, ch, 12, on ? 5 : 3);
      if (on) gfx::glow(cx, cy, cw, ch, 12, alpha(C::accent, 170), 5);
      gfx::roundGrad(cx, cy, cw, ch, 12, mix(base, C::white, C::isLight() ? 0.0f : 0.045f), base);
      gfx::roundFrame(cx, cy, cw, ch, 12, on ? alpha(C::accent, 230) : C::isLight() ? C::line : mix(base, C::white, 0.06f), on ? 2 : 1);
      if (on) gfx::round(cx + 5, cy + 10, 4, ch - 20, 2, C::accent);
    }
    int lx = x + 28;
    if (r.swatch.a) {
      gfx::round(lx, ry + 18, 16, 16, 4, r.swatch);
      lx += 26;
    }
    if (!r.icon.empty()) {
      const bool tintLabel = r.tint.a && r.kind == 1 && r.value.empty();
      gfx::icon(r.icon, lx + 10, ry + rh / 2, 22, r.off ? C::line : tintLabel ? r.tint : on ? C::text : C::dim);
      lx += 30;
    }
    const bool tintLabel = r.tint.a && r.kind == 1 && r.value.empty();
    gfx::text(lx, ry + rh / 2, r.label, 19, r.off ? C::dim : tintLabel ? r.tint : C::text, TLeft, false, w / 2 - (lx - x));
    const int vx = x + w - 30;
    if (r.kind == 3) {
      const bool v = r.value == "On" && !r.off;
      const Color tc = r.tint.a ? r.tint : C::accent;
      if (v) gfx::glow(vx - 52, ry + 15, 52, 22, 11, alpha(tc, 160), 4);
      if (v) gfx::roundGrad(vx - 52, ry + 15, 52, 22, 11, mix(tc, C::white, 0.15f), tc);
      else gfx::round(vx - 52, ry + 15, 52, 22, 11, C::line);
      gfx::shadow(v ? vx - 22 : vx - 50, ry + 17, 18, 18, 9, 2);
      gfx::round(v ? vx - 22 : vx - 50, ry + 17, 18, 18, 9, r.off ? C::panel : C::white);
    } else if (r.kind == 0) {
      if (on && !r.off) {
        gfx::icon("chevron-left", vx - 14 - gfx::textWidth(r.value, 19, true) - 16, ry + rh / 2, 22, C::accent);
        gfx::icon("chevron-right", vx - 4, ry + rh / 2, 22, C::accent);
      }
      const bool arrows = on && !r.off;
      gfx::text(arrows ? vx - 18 : vx, ry + rh / 2, r.value, 19, r.off ? C::dim : r.tint.a ? r.tint : arrows ? C::accent : C::text, TRight, true);
      if (r.meter >= 0) {
        const int mw = 120, mx = x + w / 2 - 40;
        gfx::round(mx, ry + rh / 2 - 3, mw, 6, 3, C::line);
        gfx::round(mx, ry + rh / 2 - 3, std::max(6, int(mw * std::clamp(r.meter, 0.0f, 1.0f))), 6, 3, r.off ? C::line : on ? C::accent : C::dim);
      }
    } else {
      if (!r.value.empty()) gfx::text(vx, ry + rh / 2, r.value, 17, r.tint.a && !r.off ? r.tint : C::dim, TRight, r.tint.a && !r.off, w / 2 - 40);
      else gfx::icon("chevron-right", vx - 4, ry + rh / 2, 22, on ? C::accent : C::dim);
    }
  }
  // Scroll bar
  if ((int)rows.size() > visible) {
    const int th = std::max(30, h * visible / (int)rows.size());
    const int ty = y + (h - th) * scroll / std::max(1, (int)rows.size() - visible);
    gfx::round(x + w - 6, ty, 4, th, 2, C::line);
  }
  gfx::noClip();
}

void inputList(App &a, int pageId, const std::vector<Row> &rows, Btn b) {
  int &sel = a.listSel[pageId];
  if (rows.empty()) return;
  auto move = [&](int d) {
    int s = sel;
    for (int k = 0; k < (int)rows.size(); k++) {
      s += d;
      if (s < 0 || s >= (int)rows.size()) return;
      if (rows[s].kind != 2) { sel = s; return; }
    }
  };
  const Row &r = rows[std::clamp(sel, 0, (int)rows.size() - 1)];
  if (r.kind == 4 && !r.btns.empty()) {  // button bar: ← / → pick a button, A presses it
    int &bs = a.listBtn[pageId];
    const int n = (int)r.btns.size();
    bs = std::clamp(bs, 0, n - 1);
    if (b == Left) { bs = (bs + n - 1) % n; return; }
    if (b == Right) { bs = (bs + 1) % n; return; }
    if (b == A) {
      if (!r.btns[bs].off && r.btns[bs].press) r.btns[bs].press();
      return;
    }
  }
  switch (b) {
    case Up: move(-1); break;
    case Down: move(1); break;
    case Left: if (r.adjust) r.adjust(-1); break;
    case Right: if (r.adjust) r.adjust(1); break;
    case L2: if (r.adjust) r.adjust(-10); else move(-6); break;
    case R2: if (r.adjust) r.adjust(10); else move(6); break;
    case Y: if (r.more) r.more(); break;
    case A:
      if (r.press) r.press();
      else if (r.kind == 3 && r.adjust) r.adjust(1);
      break;
    default: break;
  }
}

// Every button icon shares one style, like the CubeXX's own buttons: a dark body with a light
// grey edge and the label in bold white (A/B/X/Y, L/R for the sticks, L1, SEL...). The D-pad is
// a dark cross with the arm to press in white; sticks add small white arrows for the direction.
static void buttonBody(int x, int y, int w, int h, int r) {
  gfx::round(x - 1, y - 1, w + 2, h + 2, r + 1, hex("#9a9aa2"));
  gfx::round(x, y, w, h, r, hex("#26262c"));
}

static void whiteTri(float x, float y, int ex, int ey, float t) {
  SDL_Vertex v[3];
  v[0].position = {x + ex * t, y + ey * t};
  v[1].position = {x - ex * t * 0.4f + ey * t, y - ey * t * 0.4f + ex * t};
  v[2].position = {x - ex * t * 0.4f - ey * t, y - ey * t * 0.4f - ex * t};
  for (auto &p : v) p.color = {255, 255, 255, 255}, p.tex_coord = {0, 0};
  SDL_RenderGeometry(gfx::renderer(), nullptr, v, 3, nullptr, 0);
}

int buttonWidth(Btn b, int s) {
  static const char *names[] = {"", "", "", "", "", "", "", "", "L1", "R1", "L2", "R2", "SEL", "START", "L3", "R3", "MENU"};
  if (b <= Y) return s;
  if (b == L3 || b == R3) return s + 6;
  if (b >= SUp && b <= RSDown) return s;  // the arrows are inside the stick
  return gfx::textWidth(names[b], s / 2, true) + 12;
}

void drawButton(Btn b, int cx, int cy, int s, Color) {
  const Color white = hex("#ffffff");
  const int r = s / 2;
  switch (b) {
    case Up: case Down: case Left: case Right: {
      const int h = s / 2, a = std::max(6, s * 2 / 5);
      const Color edge = hex("#9a9aa2"), body = hex("#26262c");
      gfx::round(cx - a / 2 - 1, cy - h - 1, a + 2, h * 2 + 2, 4, edge);
      gfx::round(cx - h - 1, cy - a / 2 - 1, h * 2 + 2, a + 2, 4, edge);
      gfx::round(cx - a / 2, cy - h, a, h * 2, 3, body);
      gfx::round(cx - h, cy - a / 2, h * 2, a, 3, body);
      const int dx = b == Left ? -1 : b == Right ? 1 : 0, dy = b == Up ? -1 : b == Down ? 1 : 0;
      const int len = h - a / 2;
      if (dx) gfx::round(dx < 0 ? cx - h : cx + a / 2, cy - a / 2, len, a, 3, white);
      else gfx::round(cx - a / 2, dy < 0 ? cy - h : cy + a / 2, a, len, 3, white);
      return;
    }
    case A: case B: case X: case Y: {
      static const char *letters[] = {"A", "B", "X", "Y"};
      // One clean circle (A / B: magenta, like the CubeXX's; X / Y: dark with a grey edge), so
      // nothing shows around it like a second, offset circle.
      if (b == A || b == B) gfx::round(cx - r, cy - r, r * 2, r * 2, r, hex("#b0156a"));
      else buttonBody(cx - r, cy - r, r * 2, r * 2, r);
      gfx::text(cx, cy + 1, letters[b - A], s * 3 / 5, white, TCenter, true);
      return;
    }
    case SUp: case SDown: case SLeft: case SRight: case RSLeft: case RSRight: case RSUp: case RSDown: case L3: case R3: {
      const bool press = b == L3 || b == R3, horiz = b == SLeft || b == SRight || b == RSLeft || b == RSRight;
      const int w = buttonWidth(b, s), ccx = cx - w / 2 + (press ? 3 : 0) + r;
      buttonBody(ccx - r, cy - r, s, s, r);
      // Stick press: "L3" / "R3" in the circle; stick moves: "L" with arrows on the rim, inside
      // the circle (visible on both themes): up / down or left / right.
      if (press) gfx::text(ccx, cy + 1, b == R3 ? "R3" : "L3", s * 2 / 5, white, TCenter, true);
      else {
        gfx::text(ccx, cy + 1, b >= RSLeft && b <= RSDown ? "R" : "L", s * 2 / 5, white, TCenter, true);
        const float in = r - s * 0.16f, t = std::max(2.5f, s * 0.13f);
        if (!horiz) whiteTri(ccx, cy - in, 0, -1, t), whiteTri(ccx, cy + in, 0, 1, t);
        else whiteTri(ccx - in, cy, -1, 0, t), whiteTri(ccx + in, cy, 1, 0, t);
      }
      return;
    }
    default: {
      static const char *names[] = {"", "", "", "", "", "", "", "", "L1", "R1", "L2", "R2", "SEL", "START", "L3", "R3", "MENU"};
      const int w = buttonWidth(b, s), h = s * 4 / 5;
      buttonBody(cx - w / 2, cy - h / 2, w, h, 6);
      gfx::text(cx, cy + 1, names[b], s / 2, white, TCenter, true);
    }
  }
}


// ---------------------------------------------------------------------------------------------
// MENU, tap tempo, right-stick filter

void App::quickMenu() {
  std::vector<MenuItem> items;
  if (upd.available) items.push_back({"Update to build " + std::to_string(upd.available) + " now", [this] { installUpdate(*this); }, "download"});
  std::vector<MenuItem> rest = {{audio.playing() ? "Stop" : "Play", [this] { togglePlay(); }, audio.playing() ? "stop" : "play"},
                    {audio.recording() ? "Stop recording" : "Record", [this] { toggleRecord(); }, "record"},
                    {"Undo", [this] { doUndo(); }, "undo"},
                    {"Redo", [this] { doRedo(); }, "redo"},
                    {p.metronome ? "Metronome off" : "Metronome on", [this] { edit([](Project &q) { q.metronome = !q.metronome; }); }, "metronome"},
                    {"Save", [this] { save(); say("Saved"); }, "content-save"},
                    {"Check for updates (build " + std::to_string(buildNumber()) + ")", [this] { checkUpdate(*this, false); }, "update"},
                    {"Save and quit", [this] { quit = true; }, "exit-to-app"}};
  items.insert(items.end(), rest.begin(), rest.end());
  openMenu(p.name, items);
}

void App::tapTempo() {
  const unsigned now = SDL_GetTicks();
  if (!taps.empty() && now - taps.back() > 2000) taps.clear();
  taps.push_back(now);
  if (taps.size() > 5) taps.erase(taps.begin());
  if (taps.size() < 2) return say("Tap tempo: keep tapping");
  const double ms = double(taps.back() - taps.front()) / (taps.size() - 1);
  const double bpm = std::clamp(std::round(60000.0 / ms), 40.0, 300.0);
  edit([&](Project &q) { q.bpm = bpm; }, "bpm");
  say("Tempo " + std::to_string((int)bpm) + " BPM");
}

// Left: low-pass closing (darker), right: high-pass opening (thinner), up: more resonance.
// Played live: no undo step, and the track's own filter comes back on release.
void App::sweep(float x, float y) {
  sweepX = x, sweepY = y;
  const bool active = std::abs(x) > 0.18f || std::abs(y) > 0.18f;
  if (!active) {
    if (sweeping && sweepTrack >= 0 && sweepTrack < (int)p.tracks.size()) {
      p.tracks[sweepTrack].fx = sweepSaved;
      audio.sync(p);
    }
    sweeping = false;
    return;
  }
  if (!sweeping) {
    if (!cur()) return;
    sweeping = true;
    sweepTrack = track;
    sweepSaved = p.tracks[track].fx;
  }
  if (sweepTrack >= (int)p.tracks.size()) return;
  Fx &f = p.tracks[sweepTrack].fx;
  f = sweepSaved;
  f.filterOn = std::abs(x) > 0.05f;
  if (x <= 0) f.filterType = 0, f.cutoff = 18000.0f * std::pow(90.0f / 18000.0f, std::min(1.0f, -x));
  else f.filterType = 1, f.cutoff = 20.0f * std::pow(6000.0f / 20.0f, std::min(1.0f, x));
  f.resonance = 0.15f + 0.75f * std::clamp(-y, 0.0f, 1.0f);
  if (!f.filterOn && y < -0.18f) f.filterOn = true, f.filterType = 0, f.cutoff = 18000;
  audio.sync(p);
}
