// Chop editor (MPC style, like the phone app's): one sample cut into slices that play on
// consecutive pads. Slices are kept on the pads themselves (same file, contiguous Start / End),
// so nothing extra is saved.
#include <algorithm>
#include <cmath>
#include <cstdio>

#include "app.h"
#include "gfx.h"
#include "mouse.h"

static const char *TYPE_NAMES[5] = {"Manual", "Threshold", "Regions 4", "Regions 8", "Regions 16"};

namespace {
struct Run {
  int ti = -1, src = 0, n = 0;  // track index, first pad, slices
  double frames = 0;            // the sample's length
  std::vector<double> marks;    // slice starts
  double end = 0;               // end of the last slice
};

// The run of slices the selected pad belongs to: same file (and audio version), each slice
// starting where the one before ends.
Run findRun(App &a) {
  Run r;
  Track *t = a.cur();
  if (!t || !hasPads(t->type)) return r;
  r.ti = a.track;
  const int pad = a.pad();
  const Pad &p = t->pads[pad];
  if (p.label.empty()) return r;
  const SampleInfo info = a.audio.sampleInfo(t->slot, pad);
  r.frames = (double)info.frames;
  if (r.frames <= 0) return r;
  auto endOf = [&](const Pad &x) { return x.end < 0 ? r.frames : x.end; };
  auto same = [&](const Pad &x) { return !x.label.empty() && x.file == p.file && x.version == p.version && x.file.size(); };
  int s = pad;
  while (s > 0 && same(t->pads[s - 1]) && std::abs(endOf(t->pads[s - 1]) - t->pads[s].start) < 2) s--;
  int e = pad;
  while (e < 15 && same(t->pads[e + 1]) && std::abs(endOf(t->pads[e]) - t->pads[e + 1].start) < 2) e++;
  r.src = s, r.n = e - s + 1;
  for (int k = s; k <= e; k++) r.marks.push_back(t->pads[k].start);
  r.end = endOf(t->pads[e]);
  return r;
}

// Writes slices to pads src.. (each a copy of the first pad with its own Start / End);
// pads the run used before and no longer needs are emptied.
void apply(App &a, const Run &r, std::vector<double> marks, double end, const std::string &undoKey = "") {
  std::sort(marks.begin(), marks.end());
  marks.erase(std::unique(marks.begin(), marks.end()), marks.end());
  const int n = std::min((int)marks.size(), 16 - r.src);
  marks.resize(n);
  a.edit([&](Project &q) {
    Track &t = q.tracks[r.ti];
    const Pad base = t.pads[r.src];
    std::string name = base.label;
    if (r.n > 1 || name.find(' ') != std::string::npos) {  // "Loop 3" -> "Loop"
      const size_t sp = name.find_last_of(' ');
      if (sp != std::string::npos && name.find_first_not_of("0123456789", sp + 1) == std::string::npos) name = name.substr(0, sp);
    }
    for (int k = 0; k < n; k++) {
      Pad &x = t.pads[r.src + k];
      const bool keep = k < r.n;  // a slice that was there keeps its own settings
      if (!keep) x = base, x.mono = true;  // new slices choke each other, like the phone app's
      x.file = base.file, x.version = base.version;
      x.label = n > 1 ? name + " " + std::to_string(k + 1) : name;
      x.start = marks[k];
      const double e = k + 1 < n ? marks[k + 1] : end;
      x.end = e >= r.frames - 1 ? -1 : e;
    }
    for (int k = n; k < r.n; k++) t.pads[r.src + k] = Pad();
  }, undoKey);
  a.chopSel = std::clamp(a.chopSel, 0, std::max(0, n - 1));
}

// MPC "Threshold": rises in the amplitude envelope (port of the phone app's detectTransients).
std::vector<double> transients(App &a, const Run &r, int sensitivity) {
  Track &t = a.p.tracks[r.ti];
  const int sr = a.audio.sampleInfo(t.slot, r.src).sampleRate;
  const double frames = r.frames;
  const int hop = std::max(64, (int)std::lround(sr * 0.005));
  const int buckets = (int)std::min(200000.0, std::ceil(frames / hop));
  std::vector<float> pk;
  a.audio.peaks(t.slot, r.src, 0, (long long)frames, buckets, pk);
  if (t.pads[r.src].reverse) {  // peaks come back to front: put them in the sample's order
    for (int i = 0, j = buckets - 1; i < j; i++, j--) std::swap(pk[i * 2], pk[j * 2]), std::swap(pk[i * 2 + 1], pk[j * 2 + 1]);
  }
  std::vector<float> env(buckets);
  float mx = 0;
  for (int i = 0; i < buckets; i++) env[i] = std::max(-pk[i * 2], pk[i * 2 + 1]), mx = std::max(mx, env[i]);
  std::vector<double> marks{0};
  if (mx <= 0) return marks;
  const double s = std::clamp(sensitivity, 0, 100) / 100.0;
  const double rise = 1.4 + (1 - s) * 4, floor = mx * (0.015 + (1 - s) * 0.25);
  const int minGap = std::max(1, (int)std::lround(sr * 0.06 / (frames / buckets)));
  int last = -minGap;
  for (int i = 1; i < buckets && marks.size() < 16; i++) {
    if (env[i] < floor || i - last < minGap) continue;
    double sum = 0;
    int n = 0;
    for (int j = std::max(0, i - 6); j < i; j++) sum += env[j], n++;
    if (env[i] > sum / std::max(1, n) * rise + 1e-4) {
      const double f = std::max(0.0, (i - 1) * frames / buckets);
      if (f > 0) marks.push_back(f);
      last = i;
    }
  }
  return marks;
}

void chopBy(App &a, int type) {
  Run r = findRun(a);
  if (r.n == 0) return;
  a.chopType = type;
  if (type == 0) return;
  const double s0 = r.marks[0], e0 = r.end;
  std::vector<double> m;
  if (type == 1) {
    for (double f : transients(a, r, a.chopThresh))
      if (f >= s0 && f < e0 - 64) m.push_back(f);
    if (m.empty() || m[0] > s0) m.insert(m.begin(), s0);
  } else {
    const int n = type == 2 ? 4 : type == 3 ? 8 : 16;
    for (int k = 0; k < n; k++) m.push_back(s0 + (e0 - s0) * k / n);
  }
  apply(a, r, m, e0);
  a.say(std::to_string(std::min((int)m.size(), 16 - r.src)) + " slices");
}

void playSlice(App &a, int k) {
  Run r = findRun(a);
  if (k < 0 || k >= r.n) return;
  const Track &t = a.p.tracks[r.ti];
  a.audio.padDown(t, r.src + k);
  a.audio.padUp(t, r.src + k);
}

void split(App &a) {
  Run r = findRun(a);
  if (r.n == 0) return;
  if (r.src + r.n >= 16) return a.say("No pad left for another slice");
  const int k = std::clamp(a.chopSel, 0, r.n - 1);
  const double s = r.marks[k], e = k + 1 < r.n ? r.marks[k + 1] : r.end;
  if (e - s < 256) return a.say("Slice too short to split");
  auto m = r.marks;
  m.push_back((s + e) / 2);
  a.chopType = 0;
  apply(a, r, m, r.end);
  a.say("Split slice " + std::to_string(k + 1));
}

void merge(App &a) {
  Run r = findRun(a);
  const int k = std::clamp(a.chopSel, 0, std::max(0, r.n - 1));
  if (r.n < 2 || k == 0) return a.say(r.n < 2 ? "Only one slice" : "Slice 1 has none before it");
  auto m = r.marks;
  m.erase(m.begin() + k);
  a.chopType = 0;
  a.chopSel = k - 1;
  apply(a, r, m, r.end);
  a.say("Joined slices " + std::to_string(k) + " and " + std::to_string(k + 1));
}

void extract(App &a) {
  Run r = findRun(a);
  if (r.n == 0) return;
  const int k = std::clamp(a.chopSel, 0, r.n - 1);
  Track &t = a.p.tracks[r.ti];
  int to = -1;
  for (int i = 0; i < 16 && to < 0; i++)
    if (t.pads[i].label.empty()) to = i;
  if (to < 0) return a.say("No empty pad");
  const int from = r.src + k;
  a.edit([&](Project &q) {
    Track &tr = q.tracks[r.ti];
    Pad x = tr.pads[from];
    x.version += 1000;  // its own sample now: not part of the chop
    tr.pads[to] = x;
  });
  a.say("Slice " + std::to_string(k + 1) + " copied to " + padName(to));
}

void erase(App &a) {
  Run r = findRun(a);
  if (r.n == 0) return;
  const int k = std::clamp(a.chopSel, 0, r.n - 1);
  if (r.n == 1) {
    a.edit([&](Project &q) { q.tracks[r.ti].pads[r.src] = Pad(); });
    a.chopOpen = false;
    return a.say("Sample erased");
  }
  if (k == 0) {  // cut slice 1 away: its pad empties, the others keep their pads
    a.edit([&](Project &q) { q.tracks[r.ti].pads[r.src] = Pad(); });
    a.pad() = r.src + 1;
    a.chopSel = 0;
    return a.say("Slice 1 cut away");
  }
  merge(a);
}

void reverseSlice(App &a) {
  Run r = findRun(a);
  if (r.n == 0) return;
  const int pad = r.src + std::clamp(a.chopSel, 0, r.n - 1);
  a.edit([&](Project &q) { Pad &x = q.tracks[r.ti].pads[pad]; x.reverse = !x.reverse; });
  a.say(std::string(a.p.tracks[r.ti].pads[pad].reverse ? "Reversed " : "Forward ") + padName(pad));
  playSlice(a, a.chopSel);
}

// The selected slice's start moves (slice 1: the sample's Start); the end of the last slice is
// its End. Steps are a 200th of the view.
void nudge(App &a, int dir, bool end, bool fine = false) {
  Run r = findRun(a);
  if (r.n == 0) return;
  const int k = std::clamp(a.chopSel, 0, r.n - 1);
  const double view = a.chopZoom ? std::max(1.0, (k + 1 < r.n ? r.marks[k + 1] : r.end) - r.marks[k]) : r.frames;
  const double step = (fine ? std::max(2.0, view / 4000) : std::max(16.0, view / 200)) * dir;
  auto m = r.marks;
  double e = r.end;
  if (end) {
    e = std::clamp(e + step, m.back() + 64, r.frames);
  } else {
    const double lo = k > 0 ? m[k - 1] + 64 : 0, hi = (k + 1 < r.n ? m[k + 1] : e) - 64;
    m[k] = std::clamp(m[k] + step, lo, hi);
  }
  a.chopType = 0;
  apply(a, r, m, e, "chopnudge" + std::to_string(k) + (end ? "e" : ""));
}
}  // namespace

// For the sample editor on the Pads page (sampler.cpp): the selected pad's slice run, and the
// slice tools acting on the selected pad's slice.
ChopView chopView(App &a) {
  Run r = findRun(a);
  ChopView v;
  v.src = r.src, v.n = r.n, v.frames = r.frames, v.marks = r.marks, v.end = r.end;
  v.sel = r.n ? std::clamp(a.pad() - r.src, 0, r.n - 1) : 0;
  return v;
}
static void selectFromPad(App &a) {
  Run r = findRun(a);
  if (r.n) a.chopSel = std::clamp(a.pad() - r.src, 0, r.n - 1);
}
static void padFromSel(App &a) {
  Run r = findRun(a);
  if (r.n) a.pad() = r.src + std::clamp(a.chopSel, 0, r.n - 1);
}
void chopSplit(App &a) { selectFromPad(a); split(a); padFromSel(a); }
void chopJoin(App &a) {
  selectFromPad(a);
  const Run r = findRun(a);
  merge(a);
  if (r.n) a.pad() = r.src + std::clamp(a.chopSel, 0, r.n - 1);  // the joined slice (its old pad may be empty now)
}
void chopExtract(App &a) { selectFromPad(a); extract(a); }
void chopErase(App &a) { selectFromPad(a); erase(a); padFromSel(a); }
void chopPlay(App &a) { selectFromPad(a); playSlice(a, a.chopSel); }
void chopNudge(App &a, int dir, bool end, bool fine) { selectFromPad(a); nudge(a, dir, end, fine); }
void chopInto(App &a, int type) { chopBy(a, type); }

void openChop(App &a) {
  Run r = findRun(a);
  if (r.n == 0) return a.say("Load a sample on this pad first");
  a.chopOpen = true;
  a.chopSel = a.pad() - r.src;
  a.chopZoom = false;
}

void drawChop(App &a, int x, int y, int w, int h) {
  gfx::rect(x, y, w, h, C::bg);
  mouse::zone(x, y, w, h, [](int) {});
  Run r = findRun(a);
  if (r.n == 0) {
    a.chopOpen = false;
    return;
  }
  Track &t = a.p.tracks[r.ti];
  const int sel = a.chopSel = std::clamp(a.chopSel, 0, r.n - 1);
  const SampleInfo info = a.audio.sampleInfo(t.slot, r.src);
  const Pad &sp = t.pads[r.src + sel];
  std::string name = t.pads[r.src].label;
  if (r.n > 1) {  // "break 1" -> "break"
    const size_t sp = name.find_last_of(' ');
    if (sp != std::string::npos && name.find_first_not_of("0123456789", sp + 1) == std::string::npos) name = name.substr(0, sp);
  }
  // Header: name, chop type, slices
  gfx::icon("content-cut", x + 30, y + 24, 22, C::accent);
  gfx::text(x + 50, y + 24, "Chop · " + name, 18, C::text, TLeft, true, w / 2 - 40);
  char hb[96];
  if (a.chopType == 1) std::snprintf(hb, sizeof hb, "Threshold %d%%  ·  %d slices", a.chopThresh, r.n);
  else std::snprintf(hb, sizeof hb, "%s  ·  %d slice%s", TYPE_NAMES[a.chopType], r.n, r.n == 1 ? "" : "s");
  gfx::text(x + w - 20, y + 24, hb, 15, C::dim, TRight, true);

  // Waveform: the whole sample, or the selected slice (zoom), slices in their pad colours.
  const int wx = x + 16, ww = w - 32, wy = y + 48, wh = std::max(120, h - 210);
  gfx::round(wx, wy, ww, wh, 10, C::panel);
  const double s0 = r.marks[sel], e0 = sel + 1 < r.n ? r.marks[sel + 1] : r.end;
  double v0 = 0, v1 = r.frames;
  if (a.chopZoom) {
    const double pad = (e0 - s0) * 0.08;
    v0 = std::max(0.0, s0 - pad), v1 = std::min(r.frames, e0 + pad);
  }
  const int cols = ww / 2;
  std::vector<float> pk;
  const bool rev0 = t.pads[r.src].reverse;
  // The src pad's audio (back to front when it's reversed: read the mirrored range and flip).
  if (rev0) a.audio.peaks(t.slot, r.src, (long long)(r.frames - v1), (long long)(r.frames - v0), cols, pk);
  else a.audio.peaks(t.slot, r.src, (long long)v0, (long long)v1, cols, pk);
  if (rev0)
    for (int i = 0, j = cols - 1; i < j; i++, j--) std::swap(pk[i * 2], pk[j * 2]), std::swap(pk[i * 2 + 1], pk[j * 2 + 1]);
  auto px = [&](double f) { return wx + int((f - v0) / std::max(1.0, v1 - v0) * ww); };
  const int mid = wy + wh / 2, amp = wh / 2 - 10;
  for (int i = 0; i < cols; i++) {
    const double f = v0 + (v1 - v0) * (i + 0.5) / cols;
    int k = -1;
    for (int j = 0; j < r.n; j++)
      if (f >= r.marks[j] && f < (j + 1 < r.n ? r.marks[j + 1] : r.end)) k = j;
    Color c = k < 0 ? C::line : hex(padColor(r.src + k));
    if (k >= 0 && k != sel) c = mix(C::panel, c, 0.55f);
    const int y0 = mid - int(pk[i * 2 + 1] * amp), y1 = mid - int(pk[i * 2] * amp);
    gfx::rect(wx + i * 2, y0, 2, std::max(1, y1 - y0), c);
  }
  // Selected slice: a frame; markers with their numbers; the End.
  {
    const int sx = std::max(wx, px(s0)), ex = std::min(wx + ww, px(e0));
    gfx::rect(sx, wy + 2, std::max(2, ex - sx), 3, hex(padColor(r.src + sel)));
  }
  for (int k = 0; k < r.n; k++) {
    const int mx = px(r.marks[k]);
    if (mx < wx || mx > wx + ww) continue;
    gfx::rect(mx, wy + 6, 2, wh - 12, k == sel ? C::head : alpha(C::head, 120));
    const std::string num = std::to_string(k + 1);
    const int bw = gfx::textWidth(num, 12, true) + 10;
    gfx::round(mx, wy + 8, bw, 18, 5, k == sel ? hex(padColor(r.src + k)) : C::raised);
    gfx::text(mx + bw / 2, wy + 17, num, 12, k == sel ? C::black : C::text, TCenter, true);
    // Mouse: click a slice to select and play it
    const int nx = k + 1 < r.n ? px(r.marks[k + 1]) : px(r.end);
    const int kk = k;
    mouse::zone(std::max(wx, mx), wy, std::max(2, std::min(wx + ww, nx) - std::max(wx, mx)), wh, [&a, kk](int) { a.chopSel = kk; playSlice(a, kk); });
  }
  {
    const int ex = px(r.end);
    if (ex >= wx && ex <= wx + ww) gfx::rect(ex - 2, wy + 6, 2, wh - 12, C::rec);
  }
  if (a.chopZoom) gfx::text(wx + ww - 10, wy + wh - 14, "Zoom: slice " + std::to_string(sel + 1), 12, C::dim, TRight);
  if (sp.reverse) {
    gfx::round(wx + 10, wy + wh - 30, 96, 22, 6, C::accentDim);
    gfx::text(wx + 58, wy + wh - 19, "REVERSED", 12, C::accent, TCenter, true);
  }

  // Slice info
  const int sr = std::max(1, info.sampleRate);
  char ib[128];
  std::snprintf(ib, sizeof ib, "Slice %d on %s  ·  %.3f s → %.3f s  ·  %.2f s", sel + 1, padName(r.src + sel).c_str(), s0 / sr, e0 / sr, (e0 - s0) / sr);
  gfx::text(x + 20, wy + wh + 22, ib, 15, C::text, TLeft, true);

  // The pads the slices play on (2 rows of 8, like the Pads page's bottom half first).
  const int py = wy + wh + 44, gap = 6, pw = (w - 32 - gap * 7) / 8, ph = std::max(28, (y + h - py - 10 - gap) / 2);
  for (int i = 0; i < 16; i++) {
    const int row = i / 8, col = i % 8;
    const int bx = x + 16 + col * (pw + gap), by = py + row * (ph + gap);
    const int k = i - r.src;
    const bool in = k >= 0 && k < r.n;
    const Color pc = hex(padColor(i));
    gfx::round(bx, by, pw, ph, 8, in ? (k == sel ? pc : mix(C::panel, pc, 0.45f)) : C::panel);
    gfx::text(bx + 8, by + 13, padName(i), 11, in && k == sel ? C::black : C::dim, TLeft, true);
    if (in) gfx::text(bx + pw / 2, by + ph / 2 + 6, std::to_string(k + 1), 16, k == sel ? C::black : C::text, TCenter, true);
    if (in) mouse::zone(bx, by, pw, ph, [&a, k](int) { a.chopSel = k; playSlice(a, k); });
  }
}

void inputChop(App &a, Btn b) {
  Run r = findRun(a);
  if (r.n == 0) {
    a.chopOpen = false;
    return;
  }
  switch (b) {
    case Left: case Right:
      a.chopSel = std::clamp(a.chopSel + (b == Right ? 1 : -1), 0, r.n - 1);
      playSlice(a, a.chopSel);
      break;
    case A: playSlice(a, a.chopSel); break;
    case B: a.chopOpen = false; break;
    case X: split(a); break;
    case SLeft: case SRight: nudge(a, b == SRight ? 1 : -1, false); break;  // the slice's start
    case SUp: case SDown: nudge(a, b == SUp ? 1 : -1, true); break;         // the End
    case L2: case R2: a.chopZoom = b == R2; break;
    case Up: case Down: {
      if (a.chopType == 1) {
        a.chopThresh = std::clamp(a.chopThresh + (b == Up ? 5 : -5), 0, 100);
        chopBy(a, 1);
      } else chopBy(a, (a.chopType + (b == Up ? 1 : 4)) % 5);
      break;
    }
    case Y: {
      std::vector<MenuItem> m;
      for (int i = 1; i < 5; i++) m.push_back({std::string("Chop: ") + TYPE_NAMES[i], [&a, i] { chopBy(a, i); }, i == 1 ? "waveform" : "view-grid-outline"});
      m.push_back({"Threshold " + std::to_string(a.chopThresh) + "% (↑ / ↓ on Threshold)", [&a] { chopBy(a, 1); }, "tune-vertical"});
      m.push_back({"Split slice " + std::to_string(a.chopSel + 1) + " in half", [&a] { split(a); }, "call-split"});
      m.push_back({"Merge with the slice before", [&a] { merge(a); }, "call-merge"});
      m.push_back({"Extract to an empty pad", [&a] { extract(a); }, "content-copy"});
      m.push_back({"Erase slice", [&a] { erase(a); }, "eraser"});
      m.push_back({"Reverse slice", [&a] { reverseSlice(a); }, "swap-horizontal"});
      m.push_back({a.chopZoom ? "Show the whole sample" : "Zoom to the slice", [&a] { a.chopZoom = !a.chopZoom; }, "magnify"});
      a.openMenu("Chop", m);
      break;
    }
    default: break;
  }
}

bool chopCutAt(App &a, double f) {
  Run r = findRun(a);
  if (r.n == 0) return false;
  const int k = std::clamp(a.pad() - r.src, 0, r.n - 1);
  const double s = r.marks[k], e = k + 1 < r.n ? r.marks[k + 1] : r.end;
  if (f - s < 256 || e - f < 256) return false;
  if (r.src + r.n >= 16) { a.say("No pad left for another slice"); return false; }
  auto m = r.marks;
  m.push_back(f);
  a.chopType = 0;
  static unsigned cuts = 0;
  const std::string key = "livecut" + std::to_string(++cuts);  // one undo step per cut
  apply(a, r, m, r.end, key);
  a.edit([&](Project &q) {  // the two halves choke each other, so the cut sounds seamless
    Track &t = q.tracks[r.ti];
    t.pads[r.src + k].mono = t.pads[r.src + k + 1].mono = true;
  }, key);
  a.pad() = r.src + k + 1;
  return true;
}

bool chopDeleteSlice(App &a, int pad) {
  const int keep = a.pad();
  a.pad() = pad;
  Run r = findRun(a);
  if (r.n < 2) { a.pad() = keep; return false; }  // not one of several slices: the caller clears the pad
  const int k = pad - r.src;
  auto m = r.marks;
  m.erase(m.begin() + (k > 0 ? k : 1));  // joins the slice before it; slice 1 joins the next one
  a.chopType = 0;
  apply(a, r, m, r.end);
  a.pad() = r.src + std::max(0, k - 1);
  a.chopSel = a.pad() - r.src;
  a.say(padName(pad) + (k > 0 ? " joined to " + padName(pad - 1) : " joined to " + padName(pad + 1)));
  return true;
}
