// Piano roll: the selected track's notes in the current pattern. Drum tracks show their 16 pads.
#include <algorithm>
#include <cmath>

#include "app.h"
#include "mouse.h"
#include "midi.h"

static bool isBlack(int p) { int k = p % 12; return k == 1 || k == 3 || k == 6 || k == 8 || k == 10; }

static Note *noteAt(std::vector<Note> &v, int pitch, double t0, double t1) {
  for (auto &n : v)
    if (n.pitch == pitch && n.tick < t1 && n.tick + n.length > t0) return &n;
  return nullptr;
}

void drawRoll(App &a, int x, int y, int w, int h) {
  Track *t = a.cur();
  Pattern *pat = a.pat();
  if (!t || !pat) return;
  const bool pads = hasPads(t->type);
  const double g = GRIDS[a.gridIdx];
  const int cols = std::clamp(a.rCols, 4, 64);
  const int cells = std::max(1, (int)std::ceil(partLength(*pat, t->id) / g));
  a.rStep = std::clamp(a.rStep, 0, cells - 1);
  // Scrolling like a web page: the view stays where it was scrolled to (knob 3), and moves only
  // as far as needed to show the cursor when the cursor itself moves.
  static int lastStep = -1, lastRow = -1, lastCols = -1, lastRowH = -1;
  const bool stepMoved = a.rStep != lastStep || cols != lastCols;
  if (stepMoved) {
    if (a.rStep < a.rScrollX) a.rScrollX = a.rStep;
    if (a.rStep >= a.rScrollX + cols) a.rScrollX = a.rStep - cols + 1;
  }
  a.rScrollX = std::clamp(a.rScrollX, 0, std::max(0, cells - cols));
  const int headH = 44, keyW = pads ? 112 : 70, rowH = std::clamp(a.rRowH, 14, 48);
  const int rows = (h - headH) / rowH;
  const bool rowMoved = a.rRow != lastRow || rowH != lastRowH;
  // Rows hidden under the MPK panel (shown while BANK - / + is held) don't count as on screen.
  const int cover = std::max(0, y + h - midiPanelTop());
  const int seen = std::max(1, rows - (cover + rowH - 1) / rowH);
  // The view follows the cursor up and down (pads too, when big rows don't fit all 16).
  const int lo = pads ? PAD_BASE : 0, hi = pads ? PAD_BASE + 15 : 127;
  a.rRow = std::clamp(a.rRow, lo, hi);
  if (rowMoved) {
    if (a.rRow > a.rTop) a.rTop = a.rRow;
    if (a.rRow < a.rTop - seen + 1) a.rTop = a.rRow + seen - 1;
  }
  a.rTop = std::clamp(a.rTop, std::min(hi, lo + rows - 1), hi);
  lastStep = a.rStep, lastRow = a.rRow, lastCols = cols, lastRowH = rowH;
  const int gx = x + keyW, cw = (w - keyW - 8) / cols, gw = cw * cols;
  const double t0 = a.rScrollX * g;

  // Header
  const Color tc = hex(trackColor(a.track));
  gfx::round(x + 12, y + 14, 10, 16, 3, tc);
  gfx::text(x + 30, y + headH / 2, t->name, 17, C::text, TLeft, true, 200);
  char info[96];
  std::snprintf(info, sizeof info, "%s · grid %s · %s", (pads ? padName(a.rRow - PAD_BASE) : noteName(a.rRow)).c_str(), GRID_NAMES[a.gridIdx],
                formatPosition(a.rStep * g).c_str());
  gfx::text(x + w - 14, y + headH / 2, info, 15, C::dim, TRight);

  const int gy = y + headH;
  gfx::clip(x, gy, w, h - headH);
  const Pattern *playing = nullptr;
  double off = 0;
  // The playhead shows when stopped too (knob 1 moves it), so you see where play starts.
  const bool head = patternAt(a.p, a.audio.position(), playing, off) && playing && playing->id == pat->id;
  for (int r = 0; r < rows; r++) {
    const int pitch = a.rTop - r;
    if (pitch < 0 || (pads && pitch < PAD_BASE)) break;
    const int ry = gy + r * rowH;
    {  // Mouse: a key / pad plays it and picks the row; a cell moves the cursor (click it again: A).
      Track *tp = t;
      mouse::zone(x, ry, keyW - 2, rowH, [&a, tp, pitch](int) { a.rRow = pitch; a.audio.preview(*tp, pitch, 0.75f); });
      mouse::zone(gx, ry, gw, rowH, [&a, pitch, gx, cw, cells](int) {
        const int c = std::clamp(a.rScrollX + (mouse::x - gx) / std::max(1, cw), 0, cells - 1);
        const bool same = a.rRow == pitch && a.rStep == c;
        a.rRow = pitch, a.rStep = c;
        if (same && a.virtualButton) a.virtualButton(A, true), a.virtualButton(A, false);
      });
    }
    const bool lit = a.audio.lit(t->slot, pitch);
    // Key / pad name
    if (pads) {
      const Pad &d = t->pads[pitch - PAD_BASE];
      const Color pc = hex(padColor(pitch - PAD_BASE));  // same colour as on the Pads page
      gfx::rect(x, ry, keyW - 2, rowH - 1, lit ? mix(C::raised, pc, 0.5f) : pitch == a.rRow ? C::raised : C::panel);
      if (!d.label.empty()) gfx::rect(x, ry + 3, 3, rowH - 7, pc);
      gfx::text(x + 8, ry + rowH / 2, padName(pitch - PAD_BASE), 12, C::dim);
      gfx::text(x + 42, ry + rowH / 2, d.label.empty() ? "—" : d.label, 13, d.label.empty() ? C::line : C::text, TLeft, false, keyW - 48);
    } else {
      const bool black = isBlack(pitch);
      Color kc = black ? C::keyBlack : C::keyWhite;
      if (lit) kc = C::accent;
      gfx::rect(x, ry, keyW - 2, rowH - 1, kc);
      if (pitch % 12 == 0 || pitch == a.rRow) gfx::text(x + keyW - 8, ry + rowH / 2, noteName(pitch), 12, black || lit ? C::white : C::black, TRight, true);
    }
    // Lane
    Color lane = pads ? (r % 2 ? C::panel : mix(C::panel, C::bg, 0.5f)) : isBlack(pitch) ? mix(C::panel, C::bg, 0.6f) : C::panel;
    if (pitch == a.rRow) lane = mix(lane, C::head, 0.06f);
    gfx::rect(gx, ry, gw, rowH - 1, lane);
  }
  // Beat lines
  for (int c = 0; c <= cols; c++) {
    const double tk = t0 + c * g;
    const bool bar = std::fmod(tk, BAR) == 0, beat = std::fmod(tk, PPQ) == 0;
    gfx::rect(gx + c * cw, gy, bar ? 2 : 1, rows * rowH, bar ? C::dim : beat ? C::line : alpha(C::line, 110));
  }
  // Notes
  auto it = pat->notes.find(t->id);
  if (it != pat->notes.end())
    for (auto &n : it->second) {
      const int r = a.rTop - n.pitch;
      if (r < 0 || r >= rows) continue;
      const double nx0 = (n.tick - t0) / g * cw, nx1 = (n.tick + n.length - t0) / g * cw;
      if (nx1 <= 0 || nx0 >= gw) continue;
      const int px = gx + (int)std::max(0.0, nx0), pw = (int)std::min<double>(gw, nx1) - (int)std::max(0.0, nx0);
      Color nc = pads ? hex(padColor(n.pitch - PAD_BASE)) : hex("#7ed36b");
      nc = mix(mix(C::panel, nc, 0.45f + 0.55f * n.vel), nc, 0.2f);
      gfx::round(px + 1, gy + r * rowH + 2, std::max(4, pw - 2), rowH - 5, 4, nc);
    }
  // Playhead
  if (head) {
    const double px = (off - t0) / g * cw;
    if (px >= 0 && px < gw) gfx::rect(gx + (int)px, gy, 2, rows * rowH, C::head);
  }
  // Cursor
  const int cr = a.rTop - a.rRow;
  if (cr >= 0 && cr < rows && a.rStep >= a.rScrollX && a.rStep < a.rScrollX + cols) gfx::roundFrame(gx + (a.rStep - a.rScrollX) * cw, gy + cr * rowH, cw, rowH - 1, 4, C::accent, 2);
  gfx::noClip();
}

static void rollMenu(App &a) {
  std::vector<MenuItem> items;
  for (int i = 0; i < 5; i++) items.push_back({std::string("Grid ") + GRID_NAMES[i], [&a, i] { a.gridIdx = i; }, i == a.gridIdx ? "check" : ""});
  items.push_back({"Quantize to grid", [&a] {
                     const double g = GRIDS[a.gridIdx];
                     a.edit([&](Project &q) {
                       for (auto &n : activePattern(q)->notes[q.tracks[a.track].id]) n.tick = std::round(n.tick / g) * g;
                     });
                   },
                   "format-align-left"});
  items.push_back({"Transpose +12", [&a] { a.edit([&](Project &q) { for (auto &n : activePattern(q)->notes[q.tracks[a.track].id]) n.pitch = std::min(127, n.pitch + 12); }); }, "arrow-up"});
  items.push_back({"Transpose −12", [&a] { a.edit([&](Project &q) { for (auto &n : activePattern(q)->notes[q.tracks[a.track].id]) n.pitch = std::max(0, n.pitch - 12); }); }, "arrow-down"});
  items.push_back({"Double the part (copy)", [&a] {
                     a.edit([&](Project &q) {
                       Pattern *pt = activePattern(q);
                       const std::string id = q.tracks[a.track].id;
                       const double len = partLength(*pt, id);
                       auto &v = pt->notes[id];
                       const size_t n0 = v.size();
                       for (size_t i = 0; i < n0; i++) { Note c = v[i]; c.tick += len; v.push_back(c); }
                       setPartLength(*pt, q, id, len * 2);
                     });
                   },
                   "content-copy"});
  items.push_back({"Clear notes", [&a] { a.edit([&](Project &q) { activePattern(q)->notes.erase(q.tracks[a.track].id); }); }, "eraser"});
  a.openMenu("Piano roll", items);
}

static void sayNote(App &a, bool vel);

void inputRoll(App &a, Btn b) {
  Track *t = a.cur();
  Pattern *pat = a.pat();
  if (!t || !pat) return;
  const bool pads = hasPads(t->type);
  const double g = GRIDS[a.gridIdx];
  const int cells = std::max(1, (int)std::ceil(partLength(*pat, t->id) / g));
  const double t0 = a.rStep * g;
  auto under = [&](Project &q) { return noteAt(activePattern(q)->notes[q.tracks[a.track].id], a.rRow, t0, t0 + g); };
  // Hold X: Left / Right change the note's length, Up / Down its velocity.
  if (a.held[X] && (b == Left || b == Right || b == Up || b == Down)) {
    if (!noteAt(pat->notes[t->id], a.rRow, t0, t0 + g)) return a.say("No note here");
    a.edit([&](Project &q) {
      Note *n = under(q);
      if (b == Left || b == Right) n->length = std::max(g, std::round(n->length / g) * g + (b == Right ? g : -g));  // whole grid steps
      else n->vel = std::clamp(n->vel + (b == Up ? 0.05f : -0.05f), 0.05f, 1.0f);
    }, b == Left || b == Right ? "len" : "vel");
    sayNote(a, b == Up || b == Down);
    return;
  }
  switch (b) {
    case Up:
      a.rRow = std::min(pads ? PAD_BASE + 15 : 127, a.rRow + 1);
      if (!a.audio.playing()) a.audio.preview(*t, a.rRow, 0.6f);
      break;
    case Down:
      a.rRow = std::max(pads ? PAD_BASE : 0, a.rRow - 1);
      if (!a.audio.playing()) a.audio.preview(*t, a.rRow, 0.6f);
      break;
    case Left: a.rStep = std::max(0, a.rStep - 1); break;  // stops at the ends (no wrapping)
    case Right: a.rStep = std::min(cells - 1, a.rStep + 1); break;
    case A: {
      bool removed = false;
      a.edit([&](Project &q) {
        auto &v = activePattern(q)->notes[q.tracks[a.track].id];
        for (auto it = v.begin(); it != v.end(); ++it)
          if (it->pitch == a.rRow && it->tick < t0 + g && it->tick + it->length > t0) {
            v.erase(it);
            removed = true;
            return;
          }
        v.push_back({t0, g, a.rRow, 0.85f});
      });
      if (!removed) a.audio.preview(*t, a.rRow);
      if (pads) a.padSel[t->id] = a.rRow - PAD_BASE;
      break;
    }
    case B:
      a.edit([&](Project &q) {
        auto &v = activePattern(q)->notes[q.tracks[a.track].id];
        v.erase(std::remove_if(v.begin(), v.end(), [&](const Note &n) { return n.pitch == a.rRow && n.tick < t0 + g && n.tick + n.length > t0; }), v.end());
      });
      break;
    case Y: rollMenu(a); break;
    case L2:
    case R2: {
      const double tick = a.rStep * GRIDS[a.gridIdx];
      a.gridIdx = std::clamp(a.gridIdx + (b == R2 ? 1 : -1), 0, 3);
      a.rStep = (int)std::floor(tick / GRIDS[a.gridIdx]);
      a.say(std::string("Grid ") + GRID_NAMES[a.gridIdx]);
      break;
    }
    default: break;
  }
}

// MPK knobs on the piano roll (SHIFT: the second job). Clockwise moves right / down, anticlockwise
// left / up, everywhere:
//  1 move the note left / right (up / down), 2 its length (velocity), 3 scroll a page left / right
//  (up / down an octave), 4 zoom vertically (horizontally), 5 cursor step, 6 cursor row.
void rollKnobNames(bool shift, const char *out[8]) {
  static const char *plain[8] = {"Playhead (beat)", "Move note", "Length", "Velocity", "Scroll left/right", "Zoom steps", "Step", "Row"};
  static const char *shifted[8] = {"Playhead (step)", "Note pitch", "Fine length", "Pan", "Scroll up/down", "Zoom rows", "Step", "Row"};
  for (int i = 0; i < 8; i++) out[i] = shift ? shifted[i] : plain[i];
}

// Says a note's length / velocity (on the app's screen and the MPK's).
static void sayNote(App &a, bool vel) {
  Track *t = a.cur();
  Pattern *pat = a.pat();
  if (!t || !pat) return;
  const double g = GRIDS[a.gridIdx];
  Note *n = noteAt(pat->notes[t->id], a.rRow, a.rStep * g, a.rStep * g + g);
  if (!n) return;
  char b[48];
  if (vel) std::snprintf(b, sizeof b, "Velocity %d (%d%%)", (int)std::lround(n->vel * 127), (int)std::lround(n->vel * 100));
  else std::snprintf(b, sizeof b, "Length %.3g step%s (%s)", n->length / g, n->length / g == 1 ? "" : "s", GRID_NAMES[a.gridIdx]);
  a.say(b);
}

// Clicks of an MPK knob per step, for all the piano roll knobs.
constexpr int KNOB_CLICKS = 6;  // (playhead beats: twice this)

// Turns clicks into whole steps the same way at any speed: a fast turn (one message of +6)
// gives as many steps as six slow clicks, leftover clicks carry over, and turning back starts
// afresh.
static int knobSteps(int &acc, int delta, int clicks = KNOB_CLICKS) {
  if ((acc > 0 && delta < 0) || (acc < 0 && delta > 0)) acc = 0;
  acc += delta;
  const int steps = acc / clicks;
  acc -= steps * clicks;
  return steps;
}

void rollKnob(App &a, int k, int delta, bool shift) {
  Track *t = a.cur();
  Pattern *pat = a.pat();
  if (!t || !pat || !delta || k > 7) return;
  if (k == 0) {  // knob 1: the playhead (white line), a beat per click (SHIFT: a grid step)
    static int accHead = 0;
    const int dd = knobSteps(accHead, delta, shift ? KNOB_CLICKS : KNOB_CLICKS * 2);  // a whole beat: half speed (6 clicks)
    if (!dd) return;
    const double unit = shift ? GRIDS[a.gridIdx] : PPQ;
    const double len = partLength(*pat, t->id);
    double pos = a.audio.position();
    pos = std::clamp((std::round(pos / unit) + dd) * unit, 0.0, std::max(0.0, len - unit));
    a.audio.setPosition(pos);
    a.say("Playhead " + formatPosition(pos));
    return;
  }
  k -= 1;  // the note knobs start at knob 2
  // Knob (and SHIFT) -> job: 1 move / pitch, 2 length / fine, 3 velocity / pan, 4 scroll x / y,
  // 5 zoom rows / steps, 6 step, 7 row.
  static const int JOB[7][2] = {{0, 1}, {2, 3}, {12, 14}, {4, 5}, {7, 6}, {8, 8}, {10, 10}};  // zoom: steps (SHIFT: rows)
  const int job = JOB[k][shift ? 1 : 0];
  static int acc[16] = {0};
  int d = delta;
  d = knobSteps(acc[job], delta);  // every knob the same: one step per KNOB_CLICKS clicks
  if (!d) return;
  const bool pads = hasPads(t->type);
  const int lo = pads ? PAD_BASE : 0, hi = pads ? PAD_BASE + 15 : 127;
  const double g = GRIDS[a.gridIdx];
  const double len = partLength(*pat, t->id);
  const int cells = std::max(1, (int)std::ceil(len / g));
  const double t0 = a.rStep * g;
  auto under = [&](Project &q) { return noteAt(activePattern(q)->notes[q.tracks[a.track].id], a.rRow, t0, t0 + g); };
  const bool has = noteAt(pat->notes[t->id], a.rRow, t0, t0 + g) != nullptr;
  auto preview = [&] { if (!a.audio.playing()) a.audio.preview(*t, a.rRow, 0.6f); };
  switch (job) {
    case 0:  // move the note left / right
      if (!has) return a.say("No note here");
      a.edit([&](Project &q) { Note *n = under(q); n->tick = std::clamp(n->tick + d * g, 0.0, len - g); }, "rollmove");
      a.rStep = std::clamp(a.rStep + d, 0, cells - 1);
      break;
    case 1: {  // up / down
      if (!has) return a.say("No note here");
      const int to = std::clamp(a.rRow - d, lo, hi);  // clockwise: down, as on the screen
      a.edit([&](Project &q) { under(q)->pitch = to; }, "rollpitch");
      a.rRow = to;
      preview();
      break;
    }
    case 2:
      if (!has) return a.say("No note here");
      a.edit([&](Project &q) { Note *n = under(q); n->length = std::max(g, std::round(n->length / g) * g + d * g); }, "len");  // whole steps of the current grid
      sayNote(a, false);
      break;
    case 3:  // SHIFT + knob 2: fine length, an eighth of a grid step per click
      if (!has) return a.say("No note here");
      a.edit([&](Project &q) { Note *n = under(q); n->length = std::max(g / 8, n->length + d * g / 8); }, "len");
      sayNote(a, false);
      break;
    case 14:  // SHIFT + knob 3: the note's pan
      if (!has) return a.say("No note here");
      a.edit([&](Project &q) { Note *n = under(q); n->pan = std::clamp(n->pan + d * 0.05f, -1.0f, 1.0f); }, "pan");  // 5% a step
      {
        const Note *n = noteAt(a.pat()->notes[t->id], a.rRow, t0, t0 + g);
        const int pv = n ? (int)std::lround(n->pan * 100) : 0;
        a.say(pv == 0 ? "Pan C" : std::string("Pan ") + (pv < 0 ? "L" : "R") + std::to_string(std::abs(pv)));
      }
      break;
    case 12:  // knob 4: velocity
      if (!has) return a.say("No note here");
      a.edit([&](Project &q) { Note *n = under(q); n->vel = std::clamp((std::round(n->vel * 127) + d * 4) / 127.0f, 1 / 127.0f, 1.0f); }, "vel");  // 4 of 127 a step
      sayNote(a, true);
      break;
    case 4: a.rScrollX += d; break;  // scroll the view one step per click (the cursor stays put)
    case 5: a.rTop -= d; break;      // turn right: scroll down one row per click
    case 6: {  // rows taller / shorter, the cursor's row staying at the same height on screen
      const int oldH = a.rRowH, y = (a.rTop - a.rRow) * oldH;
      a.rRowH = std::clamp(a.rRowH + d * 4, 14, 46);
      a.rTop = a.rRow + (int)std::lround(double(y) / a.rRowH);
      a.say("Row height " + std::to_string(a.rRowH));
      break;
    }
    case 7: {
      static const int COLS[4] = {8, 16, 32, 64};
      int i = 1;
      for (int j = 0; j < 4; j++) if (COLS[j] == a.rCols) i = j;
      const double f = double(a.rStep - a.rScrollX) / a.rCols;  // where the cursor is across the screen
      a.rCols = COLS[std::clamp(i - d, 0, 3)];  // turn right: zoom in (fewer steps across)
      a.rScrollX = a.rStep - (int)std::floor(f * a.rCols);  // ... and keep it there
      a.say(std::to_string(a.rCols) + " steps across");
      break;
    }
    case 8: case 9: a.rStep = std::clamp(a.rStep + d, 0, cells - 1); break;
    case 10: case 11: a.rRow = std::clamp(a.rRow - d, lo, hi); preview(); break;  // clockwise: down
  }
  // Every knob says what it changed, with the new value (the app's screen and the MPK's).
  const char *names[8];
  std::string vals[8];
  rollKnobNames(shift, names);
  rollKnobValues(a, shift, vals);
  a.say(std::string(names[k + 1]) + ": " + vals[k + 1]);
}

void rollKnobValues(App &a, bool shift, std::string out[8]) {
  Track *t = a.cur();
  Pattern *pat = a.pat();
  for (int i = 0; i < 8; i++) out[i] = "";
  if (!t || !pat) return;
  const double g = GRIDS[a.gridIdx];
  const double t0 = a.rStep * g;
  const int cells = std::max(1, (int)std::ceil(partLength(*pat, t->id) / g));
  Note *n = noteAt(pat->notes[t->id], a.rRow, t0, t0 + g);
  char b[32];
  if (shift) out[0] = n ? noteName(n->pitch) : "No note";
  else out[0] = n ? formatPosition(n->tick) : "No note";
  if (n) std::snprintf(b, sizeof b, "%.3g steps", n->length / g), out[1] = b;
  else out[1] = "No note";
  {
    const int pv = n ? (int)std::lround(n->pan * 100) : 0;
    out[2] = !n ? "No note" : shift ? (pv == 0 ? std::string("C") : (pv < 0 ? "L" : "R") + std::to_string(std::abs(pv)))
                                   : std::to_string((int)std::lround(n->vel * 127)) + " (" + std::to_string((int)std::lround(n->vel * 100)) + "%)";
  }
  out[3] = shift ? (hasPads(t->type) ? padName(a.rTop - PAD_BASE) : noteName(a.rTop)) + " at top"
                 : "From step " + std::to_string(a.rScrollX + 1) + " / " + std::to_string(cells);
  out[4] = shift ? std::to_string(a.rRowH) + " px rows" : std::to_string(a.rCols) + " steps";
  out[5] = std::to_string(a.rStep + 1) + " / " + std::to_string(cells);
  out[6] = hasPads(t->type) ? padName(a.rRow - PAD_BASE) : noteName(a.rRow);
  for (int i = 7; i > 0; i--) out[i] = out[i - 1];  // knob 1 is the playhead
  out[0] = formatPosition(a.audio.position());
}
