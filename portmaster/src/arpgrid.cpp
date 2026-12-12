// Custom arpeggio: draw which held note plays on each step (row 1 = the lowest held note,
// several rows = notes together, an empty step rests), as in the phone app's ARP page.
#include <algorithm>

#include "app.h"
#include "gfx.h"
#include "mouse.h"

static void toggle(App &a, int col, int row) {
  const int ti = a.track;
  a.edit([&](Project &q) {
    auto &g = q.tracks[ti].keys.arpGrid;
    g.resize(16, 0);
    g[col] ^= 1 << row;
  }, "");
  if (Track *t = a.cur()) a.audio.arpSettings(*t);
}

void drawArpEdit(App &a, int x, int y, int w, int h) {
  gfx::rect(x, y, w, h, C::bg);
  mouse::zone(x, y, w, h, [](int) {});
  Track *t = a.cur();
  if (!t || hasPads(t->type)) {
    a.arpEdit = false;
    return;
  }
  const Keys &k = t->keys;
  const int len = std::clamp(k.arpLen, 1, 16);
  a.arpCol = std::clamp(a.arpCol, 0, len - 1);
  a.arpRow = std::clamp(a.arpRow, 0, 3);
  gfx::icon("dots-grid", x + 30, y + 24, 22, C::accent);
  gfx::text(x + 50, y + 24, "Custom arpeggio · " + t->name, 18, C::text, TLeft, true, w / 2);
  gfx::text(x + w - 20, y + 24, std::to_string(len) + " steps · " + ARP_RATES[std::clamp(k.arpRate, 0, 4)], 15, C::dim, TRight, true);
  const Color tc = hex(trackColor(a.track));
  const int lw = 92, gx = x + 16 + lw, gy = y + 52, gw = w - 32 - lw, gh = std::min(h - 110, 4 * 70);
  const int cw = gw / len, rh = gh / 4;
  // A step lights while the arp plays it (the transport's beat grid, for a guide).
  static const char *ROW[4] = {"Note 1", "Note 2", "Note 3", "Note 4"};
  static const char *SUB[4] = {"lowest", "", "", "highest"};
  for (int r = 0; r < 4; r++) {
    const int ry = gy + (3 - r) * rh;  // note 1 at the bottom, like a piano roll
    gfx::text(x + 20, ry + rh / 2 - (SUB[r][0] ? 7 : 0), ROW[r], 15, r == a.arpRow ? C::text : C::dim, TLeft, true);
    if (SUB[r][0]) gfx::text(x + 20, ry + rh / 2 + 11, SUB[r], 11, C::dim, TLeft);
    for (int c = 0; c < len; c++) {
      const int cx = gx + c * cw;
      const bool on = (k.arpGrid.size() > (size_t)c) && ((k.arpGrid[c] >> r) & 1);
      const Color base = c / 4 % 2 ? C::panel : mix(C::panel, C::raised, 0.6f);
      gfx::round(cx + 3, ry + 3, cw - 6, rh - 6, 8, on ? tc : base);
      if (c == a.arpCol && r == a.arpRow) gfx::roundFrame(cx + 1, ry + 1, cw - 2, rh - 2, 9, C::accent, 3);
      const int cc = c, rr = r;
      mouse::zone(cx, ry, cw, rh, [&a, cc, rr](int) { a.arpCol = cc, a.arpRow = rr; toggle(a, cc, rr); });
    }
  }
  for (int c = 0; c < len; c++) {
    const bool rest = k.arpGrid.size() <= (size_t)c || k.arpGrid[c] == 0;
    gfx::text(gx + c * cw + cw / 2, gy + gh + 16, rest ? "rest" : std::to_string(c + 1), 12, c == a.arpCol ? C::text : C::dim, TCenter, !rest);
  }
  gfx::text(x + 20, gy + gh + 46, "Hold notes (buttons or keys): each step plays the lit ones; an empty step rests.", 14, C::dim, TLeft, false, w - 40);
}

void inputArpEdit(App &a, Btn b) {
  Track *t = a.cur();
  if (!t) return void(a.arpEdit = false);
  const int len = std::clamp(t->keys.arpLen, 1, 16);
  switch (b) {
    case Left: a.arpCol = (a.arpCol + len - 1) % len; break;
    case Right: a.arpCol = (a.arpCol + 1) % len; break;
    case Up: a.arpRow = std::min(3, a.arpRow + 1); break;
    case Down: a.arpRow = std::max(0, a.arpRow - 1); break;
    case A: toggle(a, a.arpCol, a.arpRow); break;
    case X: {
      const int ti = a.track, c = a.arpCol;
      a.edit([&](Project &q) { auto &g = q.tracks[ti].keys.arpGrid; g.resize(16, 0); g[c] = 0; });
      if (Track *t2 = a.cur()) a.audio.arpSettings(*t2);
      break;
    }
    case B: a.arpEdit = false; break;
    default: break;
  }
}
