// Pads: play the selected track live. Drum / sampler tracks: 16 pads, 8 at a time on the
// D-pad and face buttons (L2 / R2 switch between the lower and upper 8). Melodic tracks: the
// same 8 buttons play scale degrees (or chords), L2 / R2 change the octave.
#include <algorithm>
#include <cmath>

#include "app.h"
#include "mouse.h"

// Button -> cell in the 2 x 4 block of the bank (row 0 = lower row).
static bool cellOf(Btn b, int &row, int &col) {
  switch (b) {
    case Left: row = 0, col = 0; return true;
    case Down: row = 0, col = 1; return true;
    case Up: row = 1, col = 0; return true;
    case Right: row = 1, col = 1; return true;
    case Y: row = 0, col = 2; return true;  // Y / B below, X / A above (as on the CubeXX's face)
    case B: row = 0, col = 3; return true;
    case X: row = 1, col = 2; return true;
    case A: row = 1, col = 3; return true;
    default: return false;
  }
}
static Btn buttonOf(int row, int col) {
  static const Btn m[2][4] = {{Left, Down, Y, B}, {Up, Right, X, A}};
  return m[row][col];
}

static bool isBlack(int p) { int k = p % 12; return k == 1 || k == 3 || k == 6 || k == 8 || k == 10; }

void drawPads(App &a, int x, int y, int w, int h) {
  Track *t = a.cur();
  if (!t) return;
  const Color tc = hex(trackColor(a.track));
  if (hasPads(t->type)) {
    // Compact (under the sound part on the CubeXX): no title line, smaller gaps.
    const int head = a.padsCompact ? 6 : 56, gap = a.padsCompact ? 6 : 10;
    const int pw = (w - 40 - gap * 3) / 4, ph = (h - head - (a.padsCompact ? 8 : 14) - gap * 3) / 4;
    if (!a.padsCompact) {
      gfx::text(x + 20, y + 26, t->name, 18, C::text, TLeft, true, 300);
      static const char *V[3] = {"soft", "medium", "hard"};
      gfx::text(x + w - 20, y + 26, std::string(a.padBank ? "A09–A16 (L2: lower)" : "A01–A08 (R2: upper)") + " · " + V[a.velIdx], 15, C::dim, TRight);
    }
    for (int pad = 0; pad < 16; pad++) {
      const int row = pad / 4, col = pad % 4;
      const int px = x + 20 + col * (pw + gap), py = y + head + (3 - row) * (ph + gap);
      const Pad &d = t->pads[pad];
      const bool lit = a.audio.lit(t->slot, PAD_BASE + pad);
      const bool inBank = row / 2 == a.padBank;
      const Color pc = d.label.empty() ? C::panel : hex(padColor(pad));
      // Light theme: the pad colour itself, strong (not a pale tint); dark theme: a deep tint.
      Color fill = d.label.empty() ? C::panel : C::isLight() ? mix(C::white, pc, 0.8f) : mix(C::raised, pc, 0.28f);
      if (lit) fill = d.label.empty() ? C::raised : pc;
      if (!inBank) fill = mix(fill, C::bg, 0.45f);
      if (lit && !d.label.empty()) gfx::glow(px, py, pw, ph, 12, alpha(pc, 200), 7);
      gfx::card(px, py, pw, ph, 12, fill);
      // Mouse: press a pad to play it (its bank comes up).
      mouse::zone(px, py, pw, ph, [&a, row, col](int) { a.padBank = row / 2; inputPads(a, buttonOf(row % 2, col), true); },
                  [&a, row, col] { inputPads(a, buttonOf(row % 2, col), false); });
      if (mouse::over(px, py, pw, ph) && pad != a.pad()) gfx::roundFrame(px, py, pw, ph, 12, C::dim, 2);
      if (pad == a.pad()) gfx::roundFrame(px, py, pw, ph, 12, C::head, 3);
      if (a.padsCompact && ph < 64) {  // short pads: name and label on one line
        gfx::text(px + 10, py + ph / 2, padName(pad), 12, lit ? C::black : C::dim, TLeft, true);
        gfx::text(px + 46, py + ph / 2, d.label.empty() ? "" : d.label, 15, lit ? C::black : C::text, TLeft, true, pw - 46 - (inBank ? 40 : 8));
        if (inBank) drawButton(buttonOf(row % 2, col), px + pw - 20, py + ph / 2, 24, lit ? C::black : C::text);
      } else {
        gfx::text(px + 12, py + 18, padName(pad), 13, lit ? C::black : C::dim, TLeft, true);
        gfx::text(px + 12, py + ph - 20, d.label.empty() ? "Empty" : d.label, 16, lit ? C::black : d.label.empty() ? C::line : C::text, TLeft, true, pw - 20);
        if (inBank) drawButton(buttonOf(row % 2, col), px + pw - 24, py + 24, 28, lit ? C::black : C::text);
      }
    }
    return;
  }
  // Melodic: keyboard (2 octaves from the track's octave) and the 8 degree buttons.
  const Keys &k = t->keys;
  char info[128];
  std::snprintf(info, sizeof info, "%s %s · %s%s · oct %d", noteName(k.root).substr(0, noteName(k.root).size() - 2).c_str(),
                SCALES[k.scale].name, (k.prog > 0 ? std::string(PROGRESSIONS[k.prog].name) : k.chord == 0 ? std::string("notes") : k.chord == 1 ? std::string("triads") : k.chord == 2 ? std::string("7th chords") : k.chord == 3 ? std::string("9th chords") : std::string(CHORD_TYPES[k.chord].name) + " chords").c_str(), k.arp ? (std::string(" · arp ") + ARP_NAMES[k.arp]).c_str() : "", k.octave);
  if (!a.padsCompact) {
    gfx::text(x + 20, y + 26, t->name, 18, C::text, TLeft, true, 220);
    gfx::text(x + w - 20, y + 26, info, 15, C::dim, TRight);
  }
  const int base = 12 * (k.octave + 1);
  const int kx = x + 20, ky = a.padsCompact ? y + 6 : y + 52, kw = w - 40, kh = a.padsCompact ? std::min(150, h * 45 / 100) : 150;
  const int whites = 15;
  const int ww = kw / whites;
  // White keys
  int wi = 0;
  for (int p = base; p <= base + 24; p++) {
    if (isBlack(p)) continue;
    const bool lit = a.audio.lit(t->slot, p);
    const bool inScale = std::count(SCALES[k.scale].steps.begin(), SCALES[k.scale].steps.end(), ((p - k.root) % 12 + 12) % 12);
    {
      const Track *tp = t;
      mouse::zone(kx + wi * ww + 1, ky, ww - 2, kh, [&a, tp, p](int) { a.audio.preview(*tp, p, 0.75f); });
    }
    gfx::round(kx + wi * ww + 1, ky, ww - 2, kh, 4, lit ? C::accent : inScale ? C::keyWhite : mix(C::keyWhite, C::dim, 0.55f));
    if (p % 12 == 0) gfx::text(kx + wi * ww + ww / 2, ky + kh - 14, noteName(p), 11, C::black, TCenter, true);
    wi++;
  }
  wi = 0;
  for (int p = base; p <= base + 24; p++) {
    if (isBlack(p)) {
      const bool lit = a.audio.lit(t->slot, p);
      const Track *tp = t;
      mouse::zone(kx + wi * ww - ww / 3, ky, ww * 2 / 3, kh * 6 / 10, [&a, tp, p](int) { a.audio.preview(*tp, p, 0.75f); });
      gfx::round(kx + wi * ww - ww / 3, ky, ww * 2 / 3, kh * 6 / 10, 3, lit ? C::accent : C::keyBlack);
    } else wi++;
  }
  // Degree buttons
  const int gap = a.padsCompact ? 6 : 10, bw = (w - 40 - gap * 3) / 4;
  const int bh = a.padsCompact ? (h - (ky - y) - kh - 10 - 8 - gap) / 2 : (h - kh - 90 - gap) / 2;
  for (int d = 0; d < 8; d++) {
    const int row = d / 4, col = d % 4;
    const int bx = x + 20 + col * (bw + gap), by = ky + kh + (a.padsCompact ? 10 : 20) + (1 - row) * (bh + gap);
    auto notes = degreeNotes(*t, d);
    bool lit = a.held[buttonOf(row, col)] || a.degreeLit[d];
    mouse::zone(bx, by, bw, bh, [&a, row, col](int) { inputPads(a, buttonOf(row, col), true); },
                [&a, row, col] { inputPads(a, buttonOf(row, col), false); });
    if (lit) gfx::glow(bx, by, bw, bh, 12, alpha(tc, 200), 7);
    gfx::card(bx, by, bw, bh, 12, lit ? tc : mix(C::raised, tc, 0.18f));
    if (mouse::over(bx, by, bw, bh) && !lit) gfx::roundFrame(bx, by, bw, bh, 12, tc, 2);
    static const char *roman[8] = {"I", "II", "III", "IV", "V", "VI", "VII", "I"};
    const std::string rn = degreeRoman(*t, d);
    gfx::text(bx + 14, by + 20, !rn.empty() ? rn : k.chord ? roman[d] : std::to_string(d + 1), 14, lit ? C::black : C::dim, TLeft, true);
    gfx::text(bx + bw / 2, by + bh / 2 + 6, degreeLabel(*t, d), 26, lit ? C::black : C::text, TCenter, true);
    if (a.padsCompact) {
      if (d == a.degreeCursor) gfx::roundFrame(bx - 3, by - 3, bw + 6, bh + 6, 14, cursorColor(), 3);
    } else drawButton(buttonOf(row, col), bx + bw - 22, by + 22, 22, lit ? C::black : C::text);
  }
}

void inputPads(App &a, Btn b, bool down) {
  Track *t = a.cur();
  if (!t) return;
  if (b == L2 || b == R2) {
    if (!down) return;
    if (hasPads(t->type)) a.padBank = b == R2 ? 1 : 0;
    else a.edit([&](Project &q) { auto &k = q.tracks[a.track].keys; k.octave = std::clamp(k.octave + (b == R2 ? 1 : -1), 0, 8); }, "oct");
    return;
  }
  int row, col;
  if (!cellOf(b, row, col)) return;
  static const float VEL[3] = {0.45f, 0.75f, 1.0f};
  const float vel = VEL[std::clamp(a.velIdx, 0, 2)];
  if (hasPads(t->type)) {
    const int pad = (a.padBank * 2 + row) * 4 + col;
    if (down) {
      a.audio.padDown(*t, pad, vel);
      a.pad() = pad;
    } else a.audio.padUp(*t, pad);
    return;
  }
  const int degree = row * 4 + col;
  if (down) a.audio.degreeDown(*t, (int)b, 0, degreeNotes(*t, degree), vel);
  else a.audio.degreeUp(*t, (int)b);
}
