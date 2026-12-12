// Sample editor on the Pads page: the phone app's sampler screen.
//   [S start] [E end] [level] [tune] | [zoom] [chop into…]
//   A01 name                                   SLICE n  value
//   waveform (slices shaded, the selected one highlighted, S / E flags)
//   [-]  ||||  START 0 ms  ||||  [+]
//   [audition] | [split] [join] [to pad] [erase] [more…]
// and, above the pads: [load] [chop] [note on] [choke] [clear].
// Touch / mouse press the buttons; with the controller (R2 gives the sound part focus) the
// D-pad picks a button and A presses it; on the adjuster row left / right change the value.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <functional>

#include "app.h"
#include "gfx.h"
#include "mouse.h"

namespace {
struct SBtn {
  std::string icon, label;
  bool on = false, off = false;
  bool green = false;  // lit green (the selected parameter) instead of the accent colour
  char badge = 0;      // a little S / E flag next to the icon (start / end, like the phone app)
  std::function<void()> press;
};

enum { ROW_TOOLS, ROW_ADJ, ROW_SLICE, ROW_PADS, ROW_COUNT };
const char *PARAM_NAMES[4] = {"START", "END", "LEVEL", "TUNE"};

// The pad row's actions come from the Sound page's own button bar (soundRows), so they behave
// exactly the same (LOAD browser, EDIT = chop editor, NOTE ON, CHOKE, CLEAR, FIND, KIT, REVERSE).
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
  else std::snprintf(b, sizeof b, "%+.0f st", d.pitch);
  return b;
}

std::vector<SBtn> toolRow(App &a) {
  std::vector<SBtn> r;
  const bool has = hasSample(a);
  static const char *IC[4] = {"arrow-right", "arrow-left", "volume-high", "arrow-up-down"};
  static const char *LB[4] = {"START", "END", "LEVEL", "TUNE"};
  for (int i = 0; i < 4; i++) {
    SBtn b{IC[i], LB[i], a.smpParam == i, i <= 1 && !has, true, i == 0 ? 'S' : i == 1 ? 'E' : i == 3 ? 'N' : 0};
    b.press = [&a, i] { a.smpParam = i; };
    r.push_back(b);
  }
  SBtn zoom{"arrow-expand-horizontal", a.chopZoom ? "SLICE" : "WHOLE", a.chopZoom, !has};
  zoom.press = [&a] { a.chopZoom = !a.chopZoom; };
  r.push_back(zoom);
  SBtn into{"crop", "CHOP INTO", false, !has};
  into.press = [&a] {
    a.openMenu("Chop " + padName(a.pad()) + " into…", {{"4 equal slices", [&a] { chopInto(a, 2); }, "view-grid-outline"},
                                                       {"8 equal slices", [&a] { chopInto(a, 3); }, "view-grid-outline"},
                                                       {"16 equal slices", [&a] { chopInto(a, 4); }, "view-grid-outline"},
                                                       {"Slices at the hits (threshold)", [&a] { chopInto(a, 1); }, "pulse"}});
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
  more.press = [&a] {
    Track *t = a.cur();
    if (!t || !hasPads(t->type)) return;
    const int ti = a.track, pad = a.pad();
    const Pad &d = t->pads[pad];
    const auto bar = barButtons(a);
    std::vector<MenuItem> m;
    if (const RowBtn *b = findBtn(bar, "FIND")) m.push_back({"Find on Freesound…", b->press, "cloud-search"});
    if (const RowBtn *b = findBtn(bar, "KIT")) m.push_back({"Kit sound…", b->press, "view-grid-outline"});
    if (!d.label.empty()) {
      m.push_back({d.reverse ? "Play forward" : "Reverse", [&a, ti, pad] {
                     a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.reverse = !x.reverse; });
                     a.say(a.p.tracks[ti].pads[pad].reverse ? "Reversed" : "Forward");
                   }, "swap-horizontal"});
      m.push_back({std::string("Time lock (tune keeps length): ") + (d.timeLock ? "on" : "off"), [&a, ti, pad] {
                     a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.timeLock = !x.timeLock; });
                   }, "lock-clock"});
      m.push_back({"Slice editor (full screen)", [&a] { openChop(a); }, "content-cut"});
    }
    a.openMenu(padName(pad) + (d.label.empty() ? "" : "  " + d.label), m);
  };
  r.push_back(more);
  return r;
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
  add("NOTE ON", "gesture-tap-hold", "NOTE ON");
  add("CHOKE", "volume-variant-off", "CHOKE");
  add("CLEAR", "broom", "CLEAR");
  return r;
}

// One button: raised, lit when on, an outline when the D-pad has picked it.
void drawBtn(const SBtn &b, int x, int y, int w, int h, bool picked) {
  const bool lit = b.on && !b.off;
  const Color body = lit ? (b.green ? mix(C::panel, C::good, 0.35f) : C::accent) : C::raised;
  gfx::round(x, y + 3, w, h - 3, 8, lit ? mix(body, C::black, 0.3f) : C::line);
  gfx::round(x, y, w, h - 3, 8, body);
  if (lit && b.green) gfx::roundFrame(x, y, w, h - 3, 8, C::good, 2);
  if (picked) gfx::roundFrame(x - 2, y - 2, w + 4, h + 2, 10, C::head, 2);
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
    drawBtn(row[i], bx, y, bw, h, a.soundFocus && a.smpRow == rowId && a.smpCol == i);
    bx += bw + gap;
    if (i == splitAfter) {
      gfx::rect(bx + sep / 2 - 3, y + 6, 1, h - 12, C::line);
      bx += sep;
    }
  }
}

int rowSize(App &a, int row) {
  switch (row) {
    case ROW_TOOLS: return 6;
    case ROW_ADJ: return 1;
    case ROW_SLICE: return 6;
    default: return (int)padRow(a).size();
  }
}
}  // namespace

int drawSampler(App &a, int x, int y, int w, int h) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return 0;
  const int pad = a.pad();
  const Pad &d = t->pads[pad];
  const int m = 10, bx = x + m, bw = w - 2 * m;
  const int bh = h >= 330 ? 46 : 38, adjH = h >= 330 ? 38 : 32, headH = 22;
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
    gfx::text(bx + bw - 4, cy + headH / 2, right, 14, C::good, TRight, true);
  }
  cy += headH + 4;

  // Waveform
  const int sliceH = bh, wh = std::max(30, y + h - cy - adjH - 6 - sliceH - 6 - 4);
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
    std::vector<float> pk;
    const int nb = std::max(1, ww / 2);
    a.audio.peaks(t->slot, pad, (long long)vs, (long long)ve, nb, pk);
    for (int i = 0; i < nb && i * 2 + 1 < (int)pk.size(); i++) {
      const int y0 = wy + whh / 2 - int(pk[i * 2 + 1] * whh / 2), y1 = wy + whh / 2 - int(pk[i * 2] * whh / 2);
      gfx::rect(wx + i * 2, y0, 2, std::max(1, y1 - y0), C::text);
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
  {
    const bool picked = a.soundFocus && a.smpRow == ROW_ADJ;
    gfx::round(bx, cy, bw, adjH, 10, C::panel);
    gfx::roundFrame(bx, cy, bw, adjH, 10, picked ? C::head : C::line, picked ? 2 : 1);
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
  cy += adjH + 6;
  drawRow(a, sliceRow(a), ROW_SLICE, bx, cy, bw, sliceH, 0);
  cy += sliceH + 4;
  return cy - y;
}

void drawPadRow(App &a, int x, int y, int w, int h) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return;
  drawRow(a, padRow(a), ROW_PADS, x + 10, y + 3, w - 20, h - 6);
}

void inputSampler(App &a, Btn b) {
  a.smpRow = std::clamp(a.smpRow, 0, ROW_COUNT - 1);
  const int n = rowSize(a, a.smpRow);
  a.smpCol = std::clamp(a.smpCol, 0, std::max(0, n - 1));
  switch (b) {
    case Up:
    case Down:
      a.smpRow = (a.smpRow + (b == Down ? 1 : ROW_COUNT - 1)) % ROW_COUNT;
      a.smpCol = std::clamp(a.smpCol, 0, rowSize(a, a.smpRow) - 1);
      return;
    case Left:
    case Right:
      if (a.smpRow == ROW_ADJ) return adjust(a, b == Right ? 1 : -1, false);
      a.smpCol = (a.smpCol + (b == Right ? 1 : n - 1)) % n;
      return;
    case A: {
      if (a.smpRow == ROW_ADJ) return chopPlay(a);
      const std::vector<SBtn> row = a.smpRow == ROW_TOOLS ? toolRow(a) : a.smpRow == ROW_SLICE ? sliceRow(a) : padRow(a);
      if (a.smpCol < (int)row.size() && !row[a.smpCol].off && row[a.smpCol].press) row[a.smpCol].press();
      return;
    }
    case B: return chopPlay(a);  // B: hear the slice
    case X:
    case Y: return a.selectTrack(a.track + (b == Y ? 1 : -1));
    case L2: a.pad() = (a.pad() + 15) % 16; return;  // L2: previous pad (R2 switches focus)
    default: return;
  }
}

void fastSampler(App &a, Btn b) {
  if (b == SLeft || b == SRight) adjust(a, b == SRight ? 1 : -1, true);
  else a.pad() = (a.pad() + (b == SUp ? 4 : 12)) % 16;  // up / down a row of pads
}

std::vector<std::pair<Btn, std::string>> samplerHints(App &a) {
  if (a.smpRow == ROW_ADJ) return {{R2, "Pads"}, {Left, "- / +"}, {SLeft, "Big - / +"}, {Up, "Row"}, {A, "Play"}, {L2, "Prev pad"}};
  return {{R2, "Pads"}, {Left, "Pick"}, {Up, "Row"}, {A, "Press"}, {B, "Play"}, {L2, "Prev pad"}};
}
