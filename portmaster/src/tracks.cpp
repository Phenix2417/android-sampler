// Tracks: every track's part of the current pattern as a step grid (1/16 notes).
#include <algorithm>
#include <cmath>

#include "app.h"

static const char *typeIcon(TrackType t) {
  switch (t) {
    case TrackType::Drum: return "grid";
    case TrackType::Sampler: return "waveform";
    case TrackType::Synth: return "sine-wave";
    default: return "music-box-multiple";
  }
}

// The note the A button adds on a track: the selected pad, or the track's step note.
static int stepPitch(App &a, const Track &t) {
  int &v = a.padSel[t.id];
  if (hasPads(t.type)) return PAD_BASE + std::clamp(v, 0, 15);
  if (v < 16) v = 12 * (t.keys.octave + 1) + t.keys.root;  // first use: the root note
  return std::clamp(v, 0, 127);
}

static std::string stepLabel(App &a, const Track &t) {
  const int pitch = stepPitch(a, t);
  if (hasPads(t.type)) {
    const Pad &d = t.pads[pitch - PAD_BASE];
    return padName(pitch - PAD_BASE) + (d.label.empty() ? "  (empty)" : "  " + d.label);
  }
  return noteName(pitch);
}

// Expanded (SELECT + R3): only the selected track, every bar of its part as a row of 16 steps,
// bar 1 on top and each next bar below it.
static void drawExpanded(App &a, Pattern *pat, Track &t, int x, int y, int w, int h) {
  const double step = BAR / 16.0;
  const int nameW = 110, headH = 44;
  const double part = partLength(*pat, t.id);
  const int bars = std::max(1, (int)std::ceil(part / BAR));
  const int steps = bars * 16;
  a.tStep = std::clamp(a.tStep, 0, steps - 1);
  const int curBar = a.tStep / 16;
  const int maxRows = std::max(1, (h - headH - 64) / 44);
  const int rowH = std::clamp((h - headH - 64) / std::min(bars, maxRows), 34, 58);
  const int rows = std::min(bars, (h - headH - 64) / rowH);
  const int first = std::clamp(curBar - rows / 2, 0, std::max(0, bars - rows));
  const int gx = x + nameW + 8, gw = w - nameW - 20, cw = gw / 16;
  const Color tc = hex(trackColor(a.track));

  gfx::round(x + 16, y + headH / 2 - 8, 6, 16, 3, tc);
  gfx::text(x + 30, y + headH / 2, t.name + " · " + pat->name, 18, C::text, TLeft, true, w / 2);
  char info[64];
  std::snprintf(info, sizeof info, "%d bar%s · bar %d", bars, bars > 1 ? "s" : "", curBar + 1);
  gfx::text(x + w - 16, y + headH / 2, info, 15, C::dim, TRight);
  for (int i = 0; i < 16; i++)
    gfx::text(gx + i * cw + cw / 2, y + headH - 8, i % 4 == 0 ? std::to_string(i / 4 + 1) : "·", 12, i % 4 == 0 ? C::dim : C::line, TCenter);

  const Pattern *playing = nullptr;
  double off = 0;
  const bool showHead = a.audio.playing() && patternAt(a.p, a.audio.position(), playing, off) && playing && playing->id == pat->id;
  const int playStep = showHead ? int(std::fmod(off, part) / step) : -1;
  const auto it = pat->notes.find(t.id);
  int mine = PAD_BASE;
  {
    int &v = a.padSel[t.id];
    mine = hasPads(t.type) ? PAD_BASE + std::clamp(v, 0, 15) : std::clamp(v < 16 ? 12 * (t.keys.octave + 1) + t.keys.root : v, 0, 127);
  }
  for (int r = first; r < bars && r - first < rows; r++) {
    const int ry = y + headH + (r - first) * rowH;
    gfx::round(x + 8, ry + 3, nameW - 4, rowH - 6, 8, r == curBar ? C::raised : C::panel);
    gfx::text(x + 22, ry + rowH / 2, "Bar " + std::to_string(r + 1), 16, r == curBar ? C::text : C::dim, TLeft, true);
    for (int i = 0; i < 16; i++) {
      const int s = r * 16 + i;
      const int cx = gx + i * cw;
      bool any = false, own = false;
      float vel = 0;
      if (it != pat->notes.end())
        for (auto &n : it->second)
          if (n.tick >= s * step && n.tick < (s + 1) * step) {
            any = true;
            if (n.pitch == mine) own = true, vel = std::max(vel, n.vel);
          }
      Color base = (i / 4) % 2 ? C::panel : mix(C::panel, C::raised, 0.5f);
      if (s == playStep) base = mix(base, C::white, 0.18f);
      gfx::round(cx + 2, ry + 5, cw - 4, rowH - 10, 5, base);
      if (any) {
        const Color nc = own ? tc : mix(tc, C::panel, 0.6f);
        const int hh = own ? int((rowH - 14) * (0.45f + 0.55f * vel)) : (rowH - 14) / 3;
        gfx::round(cx + 4, ry + rowH - 7 - hh, cw - 8, hh, 4, nc);
      }
      if (s == a.tStep) gfx::roundFrame(cx, ry + 3, cw, rowH - 6, 6, C::accent, 3);
    }
  }
}

void drawTracks(App &a, int x, int y, int w, int h) {
  Pattern *pat = a.pat();
  if (!pat) return;
  if (a.tExpand && a.cur()) {
    drawExpanded(a, pat, *a.cur(), x, y, w, h);
    if (Track *t = a.cur()) {
      const int fy = y + h - 40;
      gfx::text(x + 16, fy, hasPads(t->type) ? "Step sound" : "Step note", 15, C::dim);
      gfx::text(x + 120, fy, stepLabel(a, *t), 17, C::text, TLeft, true);
      gfx::text(x + w - 16, fy, formatPosition(a.tStep * (BAR / 16.0)), 15, C::dim, TRight);
    }
    return;
  }
  const double step = BAR / 16.0;
  const int nameW = 196, headH = 44, rowH = 58;
  const int steps = (int)std::ceil(pat->length / step);
  a.tStep = std::clamp(a.tStep, 0, steps - 1);
  const int visible = 16;
  a.tScroll = (a.tStep / visible) * visible;
  const int gx = x + nameW + 8, gw = w - nameW - 20;
  const int cw = gw / visible;

  // Header: pattern, bars, playhead position in this pattern.
  gfx::text(x + 16, y + headH / 2, pat->name, 18, C::text, TLeft, true);
  char info[64];
  std::snprintf(info, sizeof info, "%d bar%s · bar %d", int(pat->length / BAR), pat->length > BAR ? "s" : "", a.tScroll / 16 + 1);
  gfx::text(x + w - 16, y + headH / 2, info, 15, C::dim, TRight);
  for (int i = 0; i < visible; i++) {
    const int s = a.tScroll + i;
    if (s >= steps) break;
    gfx::text(gx + i * cw + cw / 2, y + headH - 8, i % 4 == 0 ? std::to_string(s / 4 % 4 + 1) : "·", 12, i % 4 == 0 ? C::dim : C::line, TCenter);
  }

  const Pattern *playing = nullptr;
  double off = 0;
  const bool showHead = a.audio.playing() && patternAt(a.p, a.audio.position(), playing, off) && playing && playing->id == pat->id;
  const int playStep = showHead ? int(off / step) : -1;

  const int maxRows = (h - headH - 64) / rowH;
  int first = std::clamp(a.tRow - maxRows + 1, 0, std::max(0, (int)a.p.tracks.size() - maxRows));
  first = std::min(first, a.tRow);
  for (int r = first; r < (int)a.p.tracks.size() && r - first < maxRows; r++) {
    Track &t = a.p.tracks[r];
    const int ry = y + headH + (r - first) * rowH;
    const bool sel = r == a.track;
    const Color tc = hex(trackColor(r));
    gfx::round(x + 8, ry + 3, nameW - 4, rowH - 6, 8, sel ? C::raised : C::panel);
    gfx::round(x + 8, ry + 3, 6, rowH - 6, 3, tc);
    gfx::icon(typeIcon(t.type), x + 32, ry + rowH / 2, 20, sel ? C::text : C::dim);
    gfx::text(x + 48, ry + rowH / 2 - 8, t.name, 16, t.mute ? C::dim : C::text, TLeft, true, nameW - 60);
    std::string tags = t.mute ? "MUTE" : t.solo ? "SOLO" : "";
    const double part = partLength(*pat, t.id);
    if (part < pat->length) tags += (tags.empty() ? "" : " · ") + std::to_string(int(part / BAR)) + " bar part";
    gfx::text(x + 48, ry + rowH / 2 + 11, tags.empty() ? stepLabel(a, t) : tags, 12, t.mute ? C::rec : t.solo ? C::good : C::dim, TLeft, false, nameW - 60);
    // Steps
    const int partSteps = (int)std::ceil(part / step);
    const auto it = pat->notes.find(t.id);
    const int mine = stepPitch(a, t);
    for (int i = 0; i < visible; i++) {
      const int s = a.tScroll + i;
      if (s >= steps) break;
      const int cx = gx + i * cw;
      bool any = false, own = false;
      float vel = 0;
      if (it != pat->notes.end())
        for (auto &n : it->second)
          if (n.tick >= s * step && n.tick < (s + 1) * step) {
            any = true;
            if (n.pitch == mine) own = true, vel = std::max(vel, n.vel);
          }
      Color base = s >= partSteps ? C::bg : (i / 4) % 2 ? C::panel : mix(C::panel, C::raised, 0.5f);
      if (s == playStep) base = mix(base, C::white, 0.18f);
      gfx::round(cx + 2, ry + 6, cw - 4, rowH - 12, 5, base);
      if (any) {
        Color nc = own ? tc : mix(tc, C::panel, 0.6f);
        const int hh = own ? int((rowH - 16) * (0.45f + 0.55f * vel)) : (rowH - 16) / 3;
        gfx::round(cx + 4, ry + rowH - 8 - hh, cw - 8, hh, 4, nc);
      }
      if (sel && s == a.tStep) gfx::roundFrame(cx, ry + 4, cw, rowH - 8, 6, C::accent, 3);
    }
  }
  // Footer: what A adds on the selected track.
  if (Track *t = a.cur()) {
    const int fy = y + h - 40;
    gfx::text(x + 16, fy, hasPads(t->type) ? "Step sound" : "Step note", 15, C::dim);
    gfx::text(x + 120, fy, stepLabel(a, *t), 17, C::text, TLeft, true);
    gfx::text(x + w - 16, fy, formatPosition(a.tStep * step), 15, C::dim, TRight);
  }
}

static void trackMenu(App &a) {
  Track *t = a.cur();
  std::vector<MenuItem> items;
  auto add = [&](TrackType type, const char *label, const char *icon) {
    items.push_back({label, [&a, type] {
                       if (a.p.tracks.size() >= (size_t)MAX_TRACKS) return a.say("16 tracks at most");
                       a.edit([&](Project &q) {
                         Track nt = newTrack(q, type);
                         q.tracks.push_back(nt);
                       });
                       a.selectTrack((int)a.p.tracks.size() - 1);
                     },
                     icon});
  };
  add(TrackType::Drum, "Add drum track (kit)", "grid");
  add(TrackType::Sampler, "Add sampler track", "waveform");
  add(TrackType::Synth, "Add synth track", "sine-wave");
  add(TrackType::SoundFont, "Add SoundFont track", "music-box-multiple");
  if (t) {
    items.push_back({t->solo ? "Unsolo" : "Solo", [&a] { a.edit([&](Project &q) { auto &x = q.tracks[a.track]; x.solo = !x.solo; }); }, "headphones"});
    items.push_back({"Part +1 bar", [&a] {
                       a.edit([&](Project &q) { auto *pt = activePattern(q); setPartLength(*pt, q, q.tracks[a.track].id, partLength(*pt, q.tracks[a.track].id) + BAR); });
                     },
                     "plus"});
    items.push_back({"Part −1 bar", [&a] {
                       a.edit([&](Project &q) { auto *pt = activePattern(q); setPartLength(*pt, q, q.tracks[a.track].id, partLength(*pt, q.tracks[a.track].id) - BAR); });
                     },
                     "minus"});
    items.push_back({"Clear this part", [&a] { a.edit([&](Project &q) { activePattern(q)->notes.erase(q.tracks[a.track].id); }); }, "eraser"});
    items.push_back({"Duplicate track", [&a] {
                       if (a.p.tracks.size() >= (size_t)MAX_TRACKS) return a.say("16 tracks at most");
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
                     },
                     "content-copy"});
    items.push_back({"Move up", [&a] {
                       if (a.track == 0) return;
                       a.edit([&](Project &q) { std::swap(q.tracks[a.track], q.tracks[a.track - 1]); });
                       a.selectTrack(a.track - 1);
                     },
                     "arrow-up"});
    items.push_back({"Move down", [&a] {
                       if (a.track + 1 >= (int)a.p.tracks.size()) return;
                       a.edit([&](Project &q) { std::swap(q.tracks[a.track], q.tracks[a.track + 1]); });
                       a.selectTrack(a.track + 1);
                     },
                     "arrow-down"});
    items.push_back({"Delete track", [&a] {
                       if (a.p.tracks.size() <= 1) return a.say("Keep at least one track");
                       a.audio.allOff();
                       a.edit([&](Project &q) {
                         const std::string id = q.tracks[a.track].id;
                         for (auto &pt : q.patterns) pt.notes.erase(id), pt.parts.erase(id);
                         q.tracks.erase(q.tracks.begin() + a.track);
                       });
                       a.selectTrack(a.track);
                     },
                     "delete"});
  }
  items.insert(items.begin(), {a.tExpand ? "Show all tracks (SELECT + R3)" : "Show all bars of this track (SELECT + R3)", [&a] { a.tExpand = !a.tExpand; }, a.tExpand ? "arrow-collapse-vertical" : "arrow-expand-vertical"});
  a.openMenu(t ? t->name : "Tracks", items);
}

void inputTracks(App &a, Btn b) {
  Pattern *pat = a.pat();
  Track *t = a.cur();
  if (!pat || !t) return trackMenu(a);
  const double step = BAR / 16.0;
  const int steps = a.tExpand ? std::max(1, (int)std::ceil(partLength(*pat, t->id) / BAR)) * 16 : (int)std::ceil(pat->length / step);
  switch (b) {
    case Up:  // expanded: the bar above (same step); otherwise the track above
      if (a.tExpand) a.tStep = (a.tStep + steps - 16) % steps;
      else a.selectTrack(a.track - 1);
      break;
    case Down:
      if (a.tExpand) a.tStep = (a.tStep + 16) % steps;
      else a.selectTrack(a.track + 1);
      break;
    case Left: a.tStep = (a.tStep + steps - 1) % steps; break;
    case Right: a.tStep = (a.tStep + 1) % steps; break;
    case A: {
      const int pitch = stepPitch(a, *t);
      const double t0 = a.tStep * step;
      bool removed = false;
      a.edit([&](Project &q) {
        auto &v = activePattern(q)->notes[q.tracks[a.track].id];
        for (auto it = v.begin(); it != v.end(); ++it)
          if (it->pitch == pitch && it->tick >= t0 && it->tick < t0 + step) {
            v.erase(it);
            removed = true;
            return;
          }
        v.push_back({t0, hasPads(t->type) ? step : step * 0.9, pitch, 0.9f});
      });
      if (!removed) a.audio.preview(*a.cur(), pitch);
      break;
    }
    case B: {  // clear the step (all notes)
      const double t0 = a.tStep * step;
      a.edit([&](Project &q) {
        auto &v = activePattern(q)->notes[q.tracks[a.track].id];
        v.erase(std::remove_if(v.begin(), v.end(), [&](const Note &n) { return n.tick >= t0 && n.tick < t0 + step; }), v.end());
      });
      break;
    }
    case X: a.edit([&](Project &q) { auto &x = q.tracks[a.track]; x.mute = !x.mute; }); break;
    case Y: trackMenu(a); break;
    case L2:
    case R2: {
      int &v = a.padSel[t->id];
      const int d = b == L2 ? -1 : 1;
      if (hasPads(t->type)) v = (std::clamp(v, 0, 15) + d + 16) % 16;
      else v = std::clamp(stepPitch(a, *t) + d, 0, 127);
      a.audio.preview(*t, stepPitch(a, *t));
      break;
    }
    default: break;
  }
}
