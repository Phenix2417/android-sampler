// Sample editor on the Pads page: the phone app's sampler screen.
//   [S start] [E end] [level] [tune] | [zoom] [chop into…]
//   A01 name                                   SLICE n  value
//   waveform (slices shaded, the selected one highlighted, S / E flags)
//   [-]  ||||  START 0 ms  ||||  [+]
//   [audition] | [split] [join] [to pad] [erase] [more…]
// and, above the pads: [load] [chop] [note on] [choke] [clear].
// One page, one cursor: the D-pad moves over every button row and the pads, A presses the
// button or plays the pad (held = held), on the adjuster row left / right change the value.
// Touch / mouse press everything directly.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>

#include <SDL.h>

#include "app.h"
#include "gfx.h"
#include "mouse.h"

namespace {
void cursorTo(App &a, int pad);
void padMenu(App &a, int pad);
struct SBtn {
  std::string icon, label;
  bool on = false, off = false;
  bool green = false;  // lit green (the selected parameter) instead of the accent colour
  char badge = 0;      // a little S / E flag next to the icon (start / end, like the phone app)
  std::function<void()> press;
};

enum { ROW_TOOLS, ROW_ADJ, ROW_SLICE, ROW_PADS, ROW_GRID };  // ROW_GRID.. : the pad rows, top first
const char *PARAM_NAMES[4] = {"START", "END", "LEVEL", "TUNE"};

// The pad row's actions come from the Sound page's own button bar (soundRows), so they behave
// exactly the same (LOAD browser, CHOP = chop here, NOTE ON, CHOKE, CLEAR, FIND, KIT, REVERSE).
std::vector<RowBtn> barButtons(App &a) {
  for (const Row &r : soundRows(a))
    if (r.kind == 4 && !r.btns.empty() && r.btns[0].label == "LOAD") return r.btns;
  return {};
}
const RowBtn *findBtn(const std::vector<RowBtn> &bar, const char *label) {
  for (const RowBtn &b : bar)
    if (b.label == label) return &b;
  return nullptr;
}

bool hasSample(App &a) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return false;
  return a.audio.sampleInfo(t->slot, a.pad()).frames > 0;
}

// - / + on the selected parameter. big: the left stick (10 steps).
void adjust(App &a, int dir, bool big) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type) || t->pads[a.pad()].label.empty()) return;
  const int ti = a.track, pad = a.pad();
  const int steps = big ? 10 : 1;
  switch (a.smpParam) {
    case 0:
    case 1: {
      if (!hasSample(a)) return a.say("Built-in kit sound: no start / end");
      for (int i = 0; i < steps; i++) chopNudge(a, dir, a.smpParam == 1);
      break;
    }
    case 2:
      a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.gain = std::clamp(x.gain + dir * 0.01f * steps, 0.0f, 2.0f); }, "gain" + std::to_string(pad));
      break;
    case 3:
      a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.pitch = std::clamp(x.pitch + dir * (big ? 12.0f : 1.0f), -36.0f, 36.0f); }, "tune" + std::to_string(pad));
      break;
  }
}

std::string valueText(App &a) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return "";
  const Pad &d = t->pads[a.pad()];
  char b[48];
  if (a.smpParam <= 1) {
    const SampleInfo info = a.audio.sampleInfo(t->slot, a.pad());
    if (info.frames <= 0) return "—";
    const double f = a.smpParam == 0 ? d.start : (d.end < 0 ? (double)info.frames : d.end);
    std::snprintf(b, sizeof b, "%.0f ms", f * 1000.0 / info.sampleRate);
  } else if (a.smpParam == 2) std::snprintf(b, sizeof b, "%.0f%%", d.gain * 100);
  else std::snprintf(b, sizeof b, std::fabs(d.pitch - std::round(d.pitch)) > 0.01f ? "%+.1f st" : "%+.0f st", d.pitch);
  return b;
}

// Chop the selected pad's sample right here: the slices land on the pads below (no separate page).
bool canChop(App &a) {
  Track *t = a.cur();
  return hasSample(a) && !t->pads[a.pad()].file.empty();  // built-in kit sounds have no file to slice
}
void chopMenu(App &a) {
  if (!canChop(a)) return a.say(hasSample(a) ? "Built-in kit sound: LOAD a sample file to chop" : "LOAD a sample first");
  auto thr = [&a](int pct) {
    return [&a, pct] { a.chopThresh = pct; chopInto(a, 1); };
  };
  a.openMenu("Chop " + padName(a.pad()) + " into…",
             {{"4 equal slices", [&a] { chopInto(a, 2); }, "view-grid-outline"},
              {"8 equal slices", [&a] { chopInto(a, 3); }, "view-grid-outline"},
              {"16 equal slices", [&a] { chopInto(a, 4); }, "view-grid-outline"},
              {"Slices at the hits: every hit", thr(80), "pulse"},
              {"Slices at the hits: normal", thr(50), "pulse"},
              {"Slices at the hits: only loud hits", thr(20), "pulse"}});
}

std::vector<SBtn> toolRow(App &a) {
  std::vector<SBtn> r;
  const bool has = hasSample(a);
  static const char *IC[4] = {"arrow-right", "arrow-left", "volume-high", "arrow-up-down"};
  static const char *LB[4] = {"START", "END", "LEVEL", "TUNE"};
  for (int i = 0; i < 4; i++) {
    SBtn b{IC[i], LB[i], a.smpStrip && a.smpParam == i, i <= 1 && !has, true, (char)(i == 0 ? 'S' : i == 1 ? 'E' : i == 3 ? 'N' : 0)};
    b.press = [&a, i] { a.smpParam = i; };
    r.push_back(b);
  }
  SBtn zoom{"arrow-expand-horizontal", a.chopZoom ? "SLICE" : "WHOLE", a.chopZoom, !has};
  zoom.press = [&a] { a.chopZoom = !a.chopZoom; };
  r.push_back(zoom);
  SBtn into{"crop", "CHOP INTO", false, !canChop(a)};
  into.press = [&a] {
    chopMenu(a);
  };
  r.push_back(into);
  return r;
}

std::vector<SBtn> sliceRow(App &a) {
  const bool has = hasSample(a);
  const ChopView v = chopView(a);
  std::vector<SBtn> r;
  SBtn play{"gesture-tap", "PLAY", false, !has};
  play.press = [&a] { chopPlay(a); };
  r.push_back(play);
  SBtn split{"call-split", "SPLIT", false, !has};
  split.press = [&a] { chopSplit(a); };
  r.push_back(split);
  SBtn join{"call-merge", "JOIN", false, !has || v.n < 2 || v.sel == 0};
  join.press = [&a] { chopJoin(a); };
  r.push_back(join);
  SBtn to{"export", "TO PAD", false, !has};
  to.press = [&a] { chopExtract(a); };
  r.push_back(to);
  SBtn er{"eraser", "ERASE", false, !has};
  er.press = [&a] { chopErase(a); };
  r.push_back(er);
  SBtn more{"dots-horizontal", "MORE"};
  more.press = [&a] { padMenu(a, a.pad()); };
  r.push_back(more);
  return r;
}

// Live chop on / off (the CHOP button, or X)
void liveToggle(App &a) {
  if (!a.liveChop && !canChop(a)) return a.say(hasSample(a) ? "Built-in kit sound: LOAD a sample file to chop" : "LOAD a sample first");
  a.liveChop = !a.liveChop;
  a.livePad = -1;
  if (a.liveChop) a.smpRow = ROW_GRID, cursorTo(a, a.pad());  // straight onto the pad to hit
  a.say(a.liveChop ? "Chop: A hits the pad, R2 cuts a slice on the next pad" : "Chop off");
}

std::vector<SBtn> padRow(App &a) {
  const auto bar = barButtons(a);
  std::vector<SBtn> r;
  auto add = [&](const char *label, const char *icon, const char *shown) {
    SBtn s{icon, shown};
    if (const RowBtn *b = findBtn(bar, label)) s.on = b->led, s.off = b->off, s.press = b->press;
    else s.off = true;
    r.push_back(s);
  };
  add("LOAD", "folder-music-outline", "LOAD");
  add("EDIT", "content-cut", "CHOP");
  r.back().off = !canChop(a) && !a.liveChop;
  r.back().on = a.liveChop;
  r.back().press = [&a] { liveToggle(a); };  // live chop on this page (equal / at-the-hits slices: CHOP INTO)
  add("NOTE ON", "gesture-tap-hold", "NOTE ON");
  add("CHOKE", "volume-variant-off", "CHOKE");
  add("CLEAR", "broom", "CLEAR");
  return r;
}

// One button: raised, lit when on, an outline when the D-pad has picked it.
void drawBtn(const SBtn &b, int x, int y, int w, int h, bool picked) {
  const bool lit = b.on && !b.off;
  const Color body = lit ? (b.green ? mix(C::panel, C::good, 0.35f) : C::accent) : C::raised;
  gfx::round(x, y + 3, w, h - 3, 10, lit ? mix(body, C::black, 0.35f) : mix(C::line, C::black, 0.2f));
  if (lit && !b.green) gfx::glow(x, y, w, h - 3, 10, alpha(body, 170), 5);
  gfx::card(x, y, w, h - 3, 10, body);
  if (lit && b.green) gfx::roundFrame(x, y, w, h - 3, 8, C::good, 2);
  if (picked) gfx::roundFrame(x - 3, y - 3, w + 6, h + 4, 10, cursorColor(), 3);
  const bool accentLit = lit && !b.green;
  const Color fg = b.off ? alpha(C::text, 80) : accentLit ? C::white : C::text;
  const bool label = h >= 40 && !b.label.empty();
  const int iy = label ? y + h / 2 - 9 : y + (h - 3) / 2, is = label ? 18 : 20;
  int ix = x + w / 2;
  if (b.badge == 'S' || b.badge == 'E') {  // flag + arrow: [S]-> / <-[E]
    const bool s = b.badge == 'S';
    const int fx = s ? ix - 16 : ix + 4;
    gfx::round(fx, iy - 9, 13, 13, 3, b.off ? alpha(C::text, 60) : s ? C::good : C::rec);
    gfx::text(fx + 6, iy - 3, std::string(1, b.badge), 9, C::white, TCenter, true);
    gfx::rect(s ? fx + 1 : fx + 11, iy - 9, 2, 20, b.off ? alpha(C::text, 60) : s ? C::good : C::rec);
    ix += s ? 8 : -8;
  } else if (b.badge == 'N') {  // tune: a note next to the up / down arrows
    gfx::icon("music-note", ix - 9, iy, is - 2, fg);
    ix += 9;
  }
  gfx::icon(b.icon, ix, iy, is, fg);
  if (label) gfx::text(x + w / 2, y + h / 2 + 10, b.label, 10, fg, TCenter, true, w - 4);
  if (!b.off && b.press) {
    auto fn = b.press;
    mouse::zone(x, y, w, h, [fn](int) { fn(); });
  }
}

void drawRow(App &a, const std::vector<SBtn> &row, int rowId, int x, int y, int w, int h, int splitAfter = -1) {
  const int n = (int)row.size(), gap = 6, sep = splitAfter >= 0 ? 10 : 0;
  const int bw = (w - gap * (n - 1) - sep) / std::max(1, n);
  int bx = x;
  for (int i = 0; i < n; i++) {
    drawBtn(row[i], bx, y, bw, h, a.smpRow == rowId && a.smpCol == i);
    bx += bw + gap;
    if (i == splitAfter) {
      gfx::rect(bx + sep / 2 - 3, y + 6, 1, h - 12, C::line);
      bx += sep;
    }
  }
}

int gridRows(App &a) { return 16 / std::max(1, a.padCols); }
int rowCount(App &a) { return ROW_GRID + gridRows(a); }
int rowSize(App &a, int row) {
  switch (row) {
    case ROW_TOOLS: return 6;
    case ROW_ADJ: return 1;
    case ROW_SLICE: return 6;
    case ROW_PADS: return (int)padRow(a).size();
    default: return a.padCols;
  }
}
// The pad under a grid cursor position: top row = highest pads (A13-A16 / A09-A16).
int padAt(App &a, int row, int col) { return (gridRows(a) - 1 - (row - ROW_GRID)) * a.padCols + col; }
int heldPad = -1;  // the pad A is holding down
bool l2Combo = false;  // L2 was used with another button (so letting go of it does nothing else)

// Live chop: where the pad that was hit is playing now (frames), -1 when it isn't.
double livePos(App &a) {
  Track *t = a.cur();
  if (!t || a.livePad < 0 || a.livePad > 15) return -1;
  const Pad &q = t->pads[a.livePad];
  const SampleInfo info = a.audio.sampleInfo(t->slot, a.livePad);
  if (info.frames <= 0 || q.reverse) return -1;
  const double qe = q.end < 0 ? (double)info.frames : q.end;
  const double rate = q.timeLock ? 1.0 : std::pow(2.0, q.pitch / 12.0);
  const double f = q.start + (SDL_GetTicks() - a.liveMs) / 1000.0 * info.sampleRate * rate;
  if (f >= qe) { a.livePad = -1; return -1; }
  return f;
}
int cursorPad(App &a) {  // the pad with the yellow outline (off the pads: the selected one)
  return a.smpRow >= ROW_GRID ? padAt(a, std::clamp(a.smpRow, 0, rowCount(a) - 1), std::clamp(a.smpCol, 0, a.padCols - 1)) : a.pad();
}
void liveStart(App &a, int pad) { a.livePad = pad, a.liveMs = SDL_GetTicks(); }
void cursorTo(App &a, int pad) {
  if (a.smpRow < ROW_GRID) return;
  a.smpRow = ROW_GRID + gridRows(a) - 1 - pad / a.padCols;
  a.smpCol = pad % a.padCols;
}
// R2 (or a tap on the blinking pad): a new slice starts where the sound is now, on the next pad,
// and plays on from there.
void liveCut(App &a) {
  Track *t = a.cur();
  const double f = livePos(a);
  if (!t || f < 0 || a.livePad != a.pad()) return a.say("Hit the pad first (A), then R2 while it plays");
  const int old = a.pad();
  if (!chopCutAt(a, f)) return a.say("Too close to the slice edge");
  const int np = a.pad();
  a.audio.padDown(*t, np, 0.85f);
  liveStart(a, np);
  if (heldPad == old) heldPad = np;
  cursorTo(a, np);
}

// Delete a pad: on a sampler track a slice joins the slice before it (slice 1: the next one).
void deletePad(App &a, int pad) {
  Track *t = a.cur();
  if (!t) return;
  if (t->pads[pad].label.empty()) return a.say(padName(pad) + " is already empty");
  a.audio.padUp(*t, pad);
  if (a.livePad == pad) a.livePad = -1;
  if (t->type == TrackType::Sampler && chopDeleteSlice(a, pad)) return cursorTo(a, a.pad());
  a.edit([&](Project &q) { Pad &x = q.tracks[a.track].pads[pad]; x = Pad(); x.version = 0; });
  a.say(padName(pad) + " deleted (undo brings it back)");
}

// Y (or MORE): everything about one pad
void padMenu(App &a, int pad) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return;
  a.pad() = pad;  // the bar's buttons act on the selected pad
  const int ti = a.track;
  const Pad &d = t->pads[pad];
  const bool has = !d.label.empty(), sampler = t->type == TrackType::Sampler;
  const auto bar = barButtons(a);
  auto onOff = [](const char *name, bool on) { return std::string(name) + ": " + (on ? "on" : "off"); };
  auto flip = [&a, ti, pad](bool Pad::*f, const char *on, const char *off) {
    return [&a, ti, pad, f, on, off] {
      a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.*f = !(x.*f); });
      a.say(a.p.tracks[ti].pads[pad].*f ? on : off);
    };
  };
  std::vector<MenuItem> m;
  if (has) m.push_back({"Play", [&a, ti, pad] { a.audio.padDown(a.p.tracks[ti], pad); a.audio.padUp(a.p.tracks[ti], pad); }, "play"});
  if (const RowBtn *b = findBtn(bar, "LOAD")) m.push_back({sampler ? "Load sample… (replaces the track's sample)" : "Load sample…", b->press, "folder-music-outline"});
  if (const RowBtn *b = findBtn(bar, "FIND")) m.push_back({"Find on Freesound…", b->press, "cloud-search"});
  if (const RowBtn *b = findBtn(bar, "KIT")) m.push_back({"Kit sound…", b->press, "view-grid-outline"});
  if (has) {
    m.push_back({onOff("Note on (plays while held)", d.gate), flip(&Pad::gate, "Note on: plays while held", "One-shot"), "gesture-tap-hold"});
    m.push_back({onOff("Loop (plays round while held)", d.loop), flip(&Pad::loop, "Loop on: plays round while held", "Loop off"), "repeat"});
    m.push_back({onOff("Choke (stops the other choke pads)", d.mono), flip(&Pad::mono, "Choke on", "Choke off"), "volume-variant-off"});
    m.push_back({onOff("Reverse", d.reverse), flip(&Pad::reverse, "Reversed", "Forward"), "swap-horizontal"});
    m.push_back({onOff("Time lock (tune keeps length)", d.timeLock), flip(&Pad::timeLock, "Time lock on", "Time lock off"), "lock-clock"});
    if (!d.file.empty()) m.push_back({"Copy to an empty pad", [&a] { chopExtract(a); }, "content-copy"});
    const bool slice = sampler && chopView(a).n > 1;
    m.push_back({slice ? "Delete (joins the slice before)" : "Delete", [&a, pad] { deletePad(a, pad); }, "delete-outline"});
  }
  a.openMenu(padName(pad) + (has ? "  " + d.label : "  (empty)"), m);
}
}  // namespace

int drawSampler(App &a, int x, int y, int w, int h) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return 0;
  const int pad = a.pad();
  const Pad &d = t->pads[pad];
  const int m = 10, bx = x + m, bw = w - 2 * m;
  // The - / + touch strip: on touch screens (wide, Android). The CubeXX has no touch: L2 / R2.
  a.smpStrip = w >= 1000;
  const int bh = h >= 330 ? 46 : 38, adjH = a.smpStrip ? (h >= 330 ? 38 : 32) : 0, headH = 22;
  int cy = y + 6;
  drawRow(a, toolRow(a), ROW_TOOLS, bx, cy, bw, bh, 3);
  cy += bh + 6;

  // Name + slice / value line
  const ChopView v = chopView(a);
  gfx::text(bx + 4, cy + headH / 2, padName(pad), 15, C::rec, TLeft, true);
  gfx::text(bx + 44, cy + headH / 2, d.label.empty() ? "Empty: LOAD a sample" : d.label, 15, C::text, TLeft, true, bw / 2);
  {
    std::string right = std::string(PARAM_NAMES[a.smpParam]) + "  " + valueText(a);
    if (v.n > 1) right = "SLICE " + std::to_string(v.sel + 1) + "/" + std::to_string(v.n) + "   " + right;
    gfx::text(bx + bw - 4, cy + headH / 2, right, 14, a.smpStrip ? C::good : C::accent, TRight, true);
  }
  cy += headH + 4;

  // Waveform
  const int sliceH = bh, wh = std::max(30, y + h - cy - adjH - (adjH ? 6 : 0) - sliceH - 6 - 4);
  gfx::round(bx, cy, bw, wh, 10, C::panel);
  const SampleInfo info = a.audio.sampleInfo(t->slot, pad);
  if (info.frames > 0 && v.n > 0) {
    const double s0 = v.marks[v.sel], e0 = v.sel + 1 < v.n ? v.marks[v.sel + 1] : v.end;
    const double vs = a.chopZoom ? s0 : 0, ve = a.chopZoom ? std::max(s0 + 1, e0) : (double)info.frames;
    const int wx = bx + 6, ww = bw - 12, wy = cy + 4, whh = wh - 8;
    auto X = [&](double f) { return wx + int((f - vs) / (ve - vs) * ww); };
    // selected slice shaded green, like the phone app
    const int sx = std::max(wx, X(s0)), ex = std::min(wx + ww, X(e0));
    if (ex > sx) gfx::rect(sx, wy, ex - sx, whh, mix(C::panel, C::good, 0.28f));
    // Waveform: one column per pixel, a solid shape like the phone app's
    std::vector<float> pk;
    const int nb = std::max(1, ww);
    a.audio.peaks(t->slot, pad, (long long)vs, (long long)ve, nb, pk);
    const Color waveCol = hex("#3a3a38");  // near-black waveform, a bit lighter than the black playhead
    for (int i = 0; i < nb && i * 2 + 1 < (int)pk.size(); i++) {
      const int y0 = wy + whh / 2 - int(pk[i * 2 + 1] * whh / 2), y1 = wy + whh / 2 - int(pk[i * 2] * whh / 2);
      gfx::rect(wx + i, y0, 1, std::max(1, y1 - y0), waveCol);
    }
    // slice lines + numbers, S / E flags
    for (int k = 0; k < v.n; k++) {
      const int lx = X(v.marks[k]);
      if (lx < wx || lx > wx + ww) continue;
      gfx::rect(lx, wy, k == v.sel ? 2 : 1, whh, k == v.sel ? C::good : C::line);
      if (k == v.sel || v.n <= 16) {
        gfx::round(lx, wy, 18, 18, 4, k == v.sel ? C::good : C::line);
        gfx::text(lx + 9, wy + 9, std::to_string(k + 1), 11, C::white, TCenter, true);
      }
    }
    // Playhead: a white line running through the sample while a pad of it plays (like the MPC
    // Sample). Worked out from when the pad started, its tune and direction.
    {
      struct PH { unsigned hits = 0, startMs = 0; bool on = false, wasLit = false; };
      static PH ph[MAX_TRACKS][16];
      const unsigned now = SDL_GetTicks();
      for (int k = 0; k < v.n; k++) {
        const int p = v.src + k;
        if (t->slot < 0 || t->slot >= MAX_TRACKS) break;
        PH &h = ph[t->slot][p];
        const bool lit = a.audio.lit(t->slot, PAD_BASE + p);
        const unsigned hits = a.audio.padHits(t->slot, p);
        if ((lit && !h.wasLit) || hits != h.hits) h.on = true, h.startMs = now;
        h.wasLit = lit, h.hits = hits;
        if (!h.on) continue;
        const Pad &q = t->pads[p];
        const double qs = q.start, qe = q.end < 0 ? (double)info.frames : q.end;
        const double rate = q.timeLock ? 1.0 : std::pow(2.0, q.pitch / 12.0);
        double done = (now - h.startMs) / 1000.0 * info.sampleRate * rate;
        if (q.loop && qe - qs > 1) {  // round and round while it plays
          if (!lit) { h.on = false; continue; }
          done = std::fmod(done, qe - qs);
        }
        if (done >= qe - qs || (q.gate && !lit)) { h.on = false; continue; }
        const double f = q.reverse ? qe - done : qs + done;
        const int px = X(f);
        if (px < wx || px > wx + ww) continue;
        // black, with a little triangle on top (like the phone app)
        gfx::rect(px - 1, wy, 2, whh, C::black);
        for (int r = 0; r < 7; r++) gfx::rect(px - 7 + r, wy + r, 14 - 2 * r, 1, C::black);
      }
    }
    const int lx = X(v.end);
    if (lx >= wx && lx <= wx + ww) {
      gfx::rect(lx - 2, wy, 2, whh, C::rec);
      gfx::round(lx - 18, wy, 18, 18, 4, C::rec);
      gfx::text(lx - 9, wy + 9, "E", 11, C::white, TCenter, true);
    }
    // tap: pick the slice under the finger and play it
    const ChopView vv = v;
    mouse::zone(bx, cy, bw, wh, [&a, vv, vs, ve, wx, ww](int) {
      const double f = vs + double(mouse::x - wx) / ww * (ve - vs);
      int k = 0;
      while (k + 1 < vv.n && vv.marks[k + 1] <= f) k++;
      a.pad() = vv.src + k;
      chopPlay(a);
    }, {}, [&a](int dd) { adjust(a, dd > 0 ? 1 : -1, false); });
  } else {
    gfx::text(bx + bw / 2, cy + wh / 2, d.label.empty() ? padName(pad) + " is empty: LOAD a sample (pad row)" : d.label + ": built-in kit sound", 15, C::dim, TCenter);
  }
  cy += wh + 6;

  // Adjuster: -  ||||  START 0 ms  ||||  +
  if (a.smpStrip) {
    const bool picked = a.smpRow == ROW_ADJ;
    gfx::round(bx, cy, bw, adjH, 10, C::panel);
    gfx::roundFrame(bx, cy, bw, adjH, 10, picked ? cursorColor() : C::line, picked ? 3 : 1);
    const int pw = 54;
    gfx::icon("minus", bx + pw / 2, cy + adjH / 2, 22, C::text);
    gfx::icon("plus", bx + bw - pw / 2, cy + adjH / 2, 22, C::text);
    const std::string lab = std::string(PARAM_NAMES[a.smpParam]) + "  " + valueText(a);
    const int lw = gfx::textWidth(lab, 15, true) + 30;
    for (int tx = bx + pw; tx < bx + bw - pw; tx += 14)
      if (std::abs(tx - (bx + bw / 2)) > lw / 2) gfx::rect(tx, cy + 8, 1, adjH - 16, C::line);
    gfx::text(bx + bw / 2, cy + adjH / 2, lab, 15, C::text, TCenter, true);
    mouse::zone(bx, cy, pw, adjH, [&a](int) { adjust(a, -1, false); });
    mouse::zone(bx + bw - pw, cy, pw, adjH, [&a](int) { adjust(a, 1, false); });
    mouse::zone(bx + pw, cy, bw - 2 * pw, adjH, [](int) {}, {}, [&a](int dd) { adjust(a, dd > 0 ? 1 : -1, false); });
  }
  if (a.smpStrip) cy += adjH + 6;
  drawRow(a, sliceRow(a), ROW_SLICE, bx, cy, bw, sliceH, 0);
  cy += sliceH + 4;
  return cy - y;
}

void drawPadRow(App &a, int x, int y, int w, int h) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return;
  drawRow(a, padRow(a), ROW_PADS, x + 10, y + 3, w - 20, h - 6);
}

void drawPadGrid(App &a, int x, int y, int w, int h, int cols) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return;
  a.padCols = cols;
  const int rows = 16 / cols, gap = 6;
  const int pw = (w - 20 - gap * (cols - 1)) / cols, ph = (h - 6 - gap * (rows - 1)) / rows;
  for (int pad = 0; pad < 16; pad++) {
    const int r = pad / cols, c = pad % cols;
    const int px = x + 10 + c * (pw + gap), py = y + 2 + (rows - 1 - r) * (ph + gap);
    const Pad &d = t->pads[pad];
    const bool lit = a.audio.lit(t->slot, PAD_BASE + pad);
    const Color pc = d.label.empty() ? C::panel : hex(padColor(pad));
    Color fill = d.label.empty() ? C::panel : C::isLight() ? mix(C::white, pc, 0.8f) : mix(C::raised, pc, 0.28f);
    if (lit) fill = d.label.empty() ? C::raised : pc;
    if (lit && !d.label.empty()) gfx::glow(px, py, pw, ph, 12, alpha(pc, 200), 7);
    gfx::card(px, py, pw, ph, 12, fill);
    if (pad == a.pad()) gfx::roundFrame(px, py, pw, ph, 10, C::text, 3);
    const bool next = a.liveChop && pad == a.pad() + 1;
    if (next) {  // live chop: the pad the next slice goes to, blinking
      if ((SDL_GetTicks() / 350) % 2 == 0) gfx::roundFrame(px, py, pw, ph, 10, C::text, 3);
    }
    const bool cursor = a.smpRow >= ROW_GRID && padAt(a, a.smpRow, a.smpCol) == pad;
    if (cursor) gfx::roundFrame(px - 3, py - 3, pw + 6, ph + 6, 12, cursorColor(), 3);
    if (ph >= 50) {
      const int fs = pw < 90 ? 13 : 15;
      gfx::text(px + 8, py + 15, padName(pad), 11, lit ? C::black : C::dim, TLeft, true);
      gfx::text(px + 8, py + ph - 16, next ? "NEXT" : d.label, fs, lit ? C::black : C::text, TLeft, true, pw - 12);
    } else {
      gfx::text(px + 8, py + ph / 2, padName(pad), 11, lit ? C::black : C::dim, TLeft, true);
      gfx::text(px + 40, py + ph / 2, next ? "NEXT" : d.label, 14, lit ? C::black : C::text, TLeft, true, pw - 46);
    }
    mouse::zone(px, py, pw, ph, [&a, t, pad](int) {
                  if (a.liveChop && pad == a.pad() + 1 && livePos(a) >= 0) return liveCut(a);
                  a.pad() = pad;
                  a.audio.padDown(*t, pad, 0.85f);
                  if (a.liveChop) liveStart(a, pad);
                },
                [&a, t, pad] { a.audio.padUp(*t, pad); });
  }
}

void inputSampler(App &a, Btn b, bool down) {
  Track *t = a.cur();
  if (!t) return;
  if (!down) {  // let go of A: the held pad stops
    if (b == A && heldPad >= 0) a.audio.padUp(*t, heldPad), heldPad = -1;
    if (b == L2 && a.liveChop && !l2Combo) {  // live chop: undo the last cut (this slice joins the one before)
      a.livePad = -1;
      chopJoin(a);
      cursorTo(a, a.pad());
    }
    return;
  }
  if (b == L2) l2Combo = false;
  if (a.held[L2] && (b == A || b == B || b == X || b == Y)) {  // L2 + A / B / X / Y: the outlined pad
    l2Combo = true;
    const int pad = cursorPad(a);
    if (b == X) return deletePad(a, pad);  // L2 + X: delete
    if (t->pads[pad].label.empty()) return a.say(padName(pad) + " is empty");
    bool Pad::*f = b == A ? &Pad::loop : b == B ? &Pad::reverse : &Pad::mono;
    const int ti = a.track;
    a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.*f = !(x.*f); });
    const bool on = a.p.tracks[ti].pads[pad].*f;
    const char *name = b == A ? "loop" : b == B ? "reverse" : "choke";
    return a.say(padName(pad) + " " + name + (on ? " on" : " off"));
  }
  const int rc = rowCount(a);
  a.smpRow = std::clamp(a.smpRow, 0, rc - 1);
  const int n = rowSize(a, a.smpRow);
  a.smpCol = std::clamp(a.smpCol, 0, std::max(0, n - 1));
  if (a.liveChop) {
    if (b == R2) return liveCut(a);
    if (b == L2) return;  // undo the cut when L2 is let go (unless it was L2 + X)
    if (b == B) { a.liveChop = false; a.livePad = -1; return a.say("Chop off"); }
  }
  switch (b) {
    case L2:
    case R2:
      if (a.smpStrip) return adjust(a, b == R2 ? 1 : -1, false);  // touch screens: the - / + strip's parameter
      // CubeXX: L2 / R2 change nothing here: L2 is held with other buttons, START / END / LEVEL /
      // TUNE are on the sticks
      if (b == R2 && a.smpRow == ROW_TOOLS) a.say("Sticks: left / right START and END, up / down LEVEL and TUNE (hold L2: fine)");
      return;
    case Up:
    case Down: {
      const int old = a.smpRow;
      a.smpRow = std::clamp(a.smpRow + (b == Down ? 1 : -1), 0, rc - 1);
      if (a.smpRow == ROW_ADJ && !a.smpStrip) a.smpRow = std::clamp(a.smpRow + (b == Down ? 1 : -1), 0, rc - 1);
      // keep roughly the same horizontal spot between rows of different sizes
      const int on = rowSize(a, old), nn = rowSize(a, a.smpRow);
      if (on != nn) a.smpCol = std::clamp((a.smpCol * nn + nn / 2) / std::max(1, on), 0, nn - 1);
      if (!a.smpStrip && a.smpRow == ROW_TOOLS && a.smpCol <= 3) a.smpParam = a.smpCol;
      return;
    }
    case Left:
    case Right:
      if (a.smpRow == ROW_ADJ) return adjust(a, b == Right ? 1 : -1, false);
      a.smpCol = std::clamp(a.smpCol + (b == Right ? 1 : -1), 0, n - 1);
      if (!a.smpStrip && a.smpRow == ROW_TOOLS && a.smpCol <= 3) a.smpParam = a.smpCol;  // its value shows
      return;
    case A: {
      if (a.smpRow == ROW_ADJ) return chopPlay(a);
      if (a.smpRow >= ROW_GRID) {
        static const float VEL[3] = {0.45f, 0.75f, 1.0f};
        const int pad = padAt(a, a.smpRow, a.smpCol);
        a.pad() = pad;
        heldPad = pad;
        a.audio.padDown(*t, pad, VEL[std::clamp(a.velIdx, 0, 2)]);
        if (a.liveChop) liveStart(a, pad);
        return;
      }
      if (!a.smpStrip && a.smpRow == ROW_TOOLS && a.smpCol <= 3) return chopPlay(a);  // L2 / R2 change it
      const std::vector<SBtn> row = a.smpRow == ROW_TOOLS ? toolRow(a) : a.smpRow == ROW_SLICE ? sliceRow(a) : padRow(a);
      if (a.smpCol < (int)row.size() && !row[a.smpCol].off && row[a.smpCol].press) row[a.smpCol].press();
      return;
    }
    case B: return chopPlay(a);  // hear the selected pad / slice
    case X: return liveToggle(a);  // chop mode on / off
    case Y: return padMenu(a, cursorPad(a));  // everything about the outlined pad
    default: return;
  }
}

// Synth / SoundFont tracks, one page like the sampler: cursor row 0 the SCALE / CHORD / ARP /
// PROG buttons, row 1 the preset (left / right change it, A: all sound settings), rows 2-3 the
// chord pads (A plays, held = held). The buttons and A on the preset open the settings sheet.
namespace {
const Row *presetRow(const std::vector<Row> &rows) {
  for (const Row &r : rows)
    if (r.label == "Preset" || r.label == "Instrument" || r.label == "SoundFont file") return &r;
  return nullptr;
}
const Row *barRow(const std::vector<Row> &rows) {
  for (const Row &r : rows)
    if (r.kind == 4 && !r.btns.empty()) return &r;
  return nullptr;
}
int indexOf(const std::vector<Row> &rows, const Row *r) { return r ? int(r - rows.data()) : 0; }
void openSheet(App &a) { a.soundSheet = true; a.audio.allOff(); }
}  // namespace

int drawSynthTop(App &a, int x, int y, int w, int h) {
  const std::vector<Row> rows = soundRows(a);
  const int bx = x + 10, bw = w - 20, bh = std::min(48, h / 2 - 6);
  int cy = y + 4;
  if (const Row *bar = barRow(rows)) {
    std::vector<SBtn> row;
    for (const RowBtn &rb : bar->btns) {
      SBtn b{rb.icon, rb.label, rb.led, rb.off};
      auto fn = rb.press;
      b.press = [&a, fn] { if (fn) fn(); openSheet(a); };
      row.push_back(b);
    }
    drawRow(a, row, 0, bx, cy, bw, bh);
    cy += bh + 6;
  }
  if (const Row *pr = presetRow(rows)) {
    const bool picked = a.smpRow == 1;
    const int ph = std::min(46, y + h - cy - 4);
    gfx::round(bx, cy, bw, ph, 10, picked ? C::raised : C::panel);
    if (picked) gfx::roundFrame(bx, cy, bw, ph, 10, cursorColor(), 3);
    gfx::icon("sine-wave", bx + 22, cy + ph / 2, 22, C::dim);
    gfx::text(bx + 44, cy + ph / 2, pr->label, 18, C::text, TLeft, false, bw / 3);
    gfx::text(bx + bw - 40, cy + ph / 2, pr->value, 18, picked ? C::accent : C::text, TRight, true, bw / 2);
    gfx::icon("chevron-left", bx + bw - 54 - gfx::textWidth(pr->value, 18, true), cy + ph / 2, 22, C::dim);
    gfx::icon("chevron-right", bx + bw - 22, cy + ph / 2, 22, C::dim);
    auto adj = pr->adjust;
    const int pi = indexOf(rows, pr);
    mouse::zone(bx, cy, bw / 2, ph, [&a, pi](int) { a.listSel[PSound] = pi; openSheet(a); });
    if (adj) {
      mouse::zone(bx + bw / 2, cy, bw / 4, ph, [adj](int) { adj(-1); });
      mouse::zone(bx + bw * 3 / 4, cy, bw - bw * 3 / 4, ph, [adj](int) { adj(1); });
    }
    cy += ph + 4;
  }
  return cy - y;
}

void inputSynthPage(App &a, Btn b, bool down) {
  Track *t = a.cur();
  if (!t) return;
  static int heldDeg = -1;
  if (!down) {
    if (b == A && heldDeg >= 0) a.audio.degreeUp(*t, 200 + heldDeg), heldDeg = -1;
    return;
  }
  const std::vector<Row> rows = soundRows(a);
  if (a.soundSheet) {  // the settings sheet: the list; B closes it
    if (b == B) { a.soundSheet = false; return; }
    if (b == X || b == Y) return a.selectTrack(a.track + (b == Y ? 1 : -1));
    return inputList(a, PSound, rows, b);
  }
  if (b == L2 || b == R2) {  // octave
    a.edit([&](Project &q) { auto &k = q.tracks[a.track].keys; k.octave = std::clamp(k.octave + (b == R2 ? 1 : -1), 0, 8); }, "oct");
    return;
  }
  if (b == X || b == Y) return a.selectTrack(a.track + (b == Y ? 1 : -1));
  const Row *bar = barRow(rows);
  const int barN = bar ? (int)bar->btns.size() : 0;
  a.smpRow = std::clamp(a.smpRow, bar ? 0 : 1, 3);
  const int n = a.smpRow == 0 ? barN : a.smpRow == 1 ? 1 : 4;
  a.smpCol = std::clamp(a.smpCol, 0, std::max(0, n - 1));
  switch (b) {
    case Up: a.smpRow = std::max(bar ? 0 : 1, a.smpRow - 1); break;
    case Down: a.smpRow = std::min(3, a.smpRow + 1); break;
    case Left:
    case Right:
      if (a.smpRow == 1) {
        if (const Row *pr = presetRow(rows)) if (pr->adjust) pr->adjust(b == Right ? 1 : -1);
      } else a.smpCol = std::clamp(a.smpCol + (b == Right ? 1 : -1), 0, n - 1);
      break;
    case A:
      if (a.smpRow == 0 && bar && a.smpCol < barN) {
        if (bar->btns[a.smpCol].press) bar->btns[a.smpCol].press();
        openSheet(a);
      } else if (a.smpRow == 1) {
        a.listSel[PSound] = indexOf(rows, presetRow(rows));
        openSheet(a);
      } else if (a.smpRow >= 2) {
        static const float VEL[3] = {0.45f, 0.75f, 1.0f};
        const int d = (a.smpRow == 2 ? 4 : 0) + a.smpCol;
        heldDeg = d;
        a.audio.degreeDown(*t, 200 + d, 0, degreeNotes(*t, d), VEL[std::clamp(a.velIdx, 0, 2)]);
      }
      break;
    default: break;
  }
  a.smpCol = std::clamp(a.smpCol, 0, std::max(0, (a.smpRow == 0 ? barN : a.smpRow == 1 ? 1 : 4) - 1));
  a.degreeCursor = a.smpRow >= 2 ? (a.smpRow == 2 ? 4 : 0) + a.smpCol : -1;
}

// Left stick left / right: the START; right stick: the END. Holding L2: fine steps.
// Left stick up / down: LEVEL; right stick up / down: TUNE.
void fastSampler(App &a, Btn b) {
  const bool fine = a.held[L2];
  if (fine) l2Combo = true;
  if (b == SUp || b == SDown || b == RSUp || b == RSDown) {
    Track *t = a.cur();
    if (!t || !hasPads(t->type) || t->pads[a.pad()].label.empty()) return;
    const int ti = a.track, pad = a.pad(), dir = b == SUp || b == RSUp ? 1 : -1;
    if (b == SUp || b == SDown) {
      a.smpParam = 2;
      const float step = fine ? 0.01f : 0.05f;
      a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.gain = std::clamp(std::round((x.gain + dir * step) * 100) / 100, 0.0f, 2.0f); }, "gain" + std::to_string(pad));
    } else {
      a.smpParam = 3;
      const float step = fine ? 0.1f : 1.0f;
      a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.pitch = std::clamp(std::round((x.pitch + dir * step) * 10) / 10, -36.0f, 36.0f); }, "tune" + std::to_string(pad));
    }
    return;
  }
  const bool end = b == RSLeft || b == RSRight;
  if (!hasSample(a)) return a.say("Built-in kit sound: no start / end");
  a.smpParam = end ? 1 : 0;  // its value shows on the info line
  chopNudge(a, b == SRight || b == RSRight ? 1 : -1, end, fine);
}

std::vector<std::pair<Btn, std::string>> synthHints(App &a) {
  if (a.soundSheet) return {{Up, "Move"}, {Left, "Change"}, {A, "Choose"}, {B, "Done"}, {X, "Prev track"}, {Y, "Next track"}};
  if (a.smpRow == 1) return {{Up, "Move"}, {Left, "Preset"}, {A, "All settings"}, {L2, "Octave"}};
  if (a.smpRow >= 2) return {{Up, "Move"}, {A, "Play"}, {L2, "Octave"}, {X, "Prev track"}, {Y, "Next track"}};
  return {{Up, "Move"}, {Left, "Pick"}, {A, "Open"}, {L2, "Octave"}};
}

std::vector<std::pair<Btn, std::string>> samplerHints(App &a) {
  if (a.held[L2]) {  // holding L2: what A / B / X / Y do to the outlined pad
    Track *t = a.cur();
    const int pad = cursorPad(a);
    const Pad d = t ? t->pads[pad] : Pad();
    auto st = [](const char *n, bool on) { return std::string(n) + (on ? " (on)" : ""); };
    return {{A, st("Loop", d.loop)}, {B, st("Reverse", d.reverse)}, {Y, st("Choke", d.mono)}, {X, "Delete " + padName(pad)}, {SLeft, "Fine start"}, {RSLeft, "Fine end"}, {SUp, "Fine level"}, {RSUp, "Fine tune"}};
  }
  if (a.liveChop) return {{Up, "Move"}, {A, a.smpRow >= ROW_GRID ? "Hit pad" : "Press"}, {R2, "Cut slice"}, {L2, "Undo cut"}, {X, "Chop off"}, {Y, "Pad menu"}};
  if (!a.smpStrip && a.smpRow == ROW_ADJ) a.smpRow = ROW_SLICE;
  if (!a.smpStrip && a.smpRow == ROW_TOOLS) return {{SLeft, "Start"}, {RSLeft, "End"}, {SUp, "Level"}, {RSUp, "Tune"}, {L2, "+ stick: fine"}, {A, "Play"}};
  if (!a.smpStrip && a.smpRow < ROW_GRID) return {{Up, "Move"}, {A, "Press"}, {B, "Play"}, {X, "Chop"}, {Y, "Pad menu"}};
  if (!a.smpStrip) return {{A, "Play"}, {X, "Chop"}, {Y, "Pad menu"}, {SLeft, "Start"}, {RSLeft, "End"}};
  if (a.smpRow == ROW_ADJ) return {{Up, "Move"}, {Left, "- / +"}, {SLeft, "Big - / +"}, {A, "Play"}, {X, "Chop"}, {Y, "Pad menu"}};
  if (a.smpRow >= ROW_GRID) return {{Up, "Move"}, {A, "Play pad"}, {L2, "-"}, {R2, "+"}};
  return {{Up, "Move"}, {A, "Press"}, {B, "Play"}, {X, "Chop"}, {Y, "Pad menu"}};
}
