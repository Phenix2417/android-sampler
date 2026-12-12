// Tracks: every track's part of the current pattern as a step grid (1/16 notes).
#include <algorithm>
#include <cmath>

#include "app.h"
#include "mouse.h"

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

void drawTracks(App &a, int x, int y, int w, int h) {
  Pattern *pat = a.pat();
  if (!pat) return;

  const double step = BAR / 16.0;
  const int nameW = 196, headH = 44, rowH = 58;
  const int steps = (int)std::ceil(pat->length / step);
  a.tStep = std::clamp(a.tStep, 0, steps - 1);
  const int visible = 16;

  const Pattern *playing = nullptr;
  double off = 0;
  const bool showHead = a.audio.playing() && patternAt(a.p, a.audio.position(), playing, off) && playing && playing->id == pat->id;
  const int playStep = showHead ? int(off / step) : -1;
  // While playing, the grid follows the playhead to each new bar (the cursor keeps its place in
  // the bar); in between you can still move to another bar.
  // Once you move the cursor yourself, the grid follows the cursor instead (until play starts again).
  {
    static int lastBar = -1, lastSet = -1;
    static bool follow = true, wasPlaying = false;
    if (showHead && !wasPlaying) follow = true, lastSet = -1;
    wasPlaying = showHead;
    if (lastSet >= 0 && a.tStep != lastSet) follow = false;  // moved by hand
    const int bar = playStep >= 0 ? playStep / visible : -1;
    if (follow && bar >= 0 && bar != lastBar) a.tStep = std::min(bar * visible + a.tStep % visible, steps - 1);
    lastBar = bar;
    lastSet = showHead ? a.tStep : -1;
  }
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

  // Display rows: one per track, and for an expanded track (SELECT + L3) one more per extra bar
  // of its part, attached under it. The cursor's row is the selected track's (its bar, when expanded).
  struct DRow { int track, bar; int hgt; };  // bar -1 = the track's normal row
  std::vector<DRow> rows;
  int curRow = 0;
  for (int r = 0; r < (int)a.p.tracks.size(); r++) {
    const Track &t = a.p.tracks[r];
    if (a.expanded(t.id)) {
      const int bars = std::max(1, (int)std::ceil(partLength(*pat, t.id) / BAR));
      for (int b = 0; b < bars; b++) {
        if (r == a.track && b == a.tStep / 16) curRow = (int)rows.size();
        rows.push_back({r, b, b == 0 ? rowH : 44});
      }
    } else {
      if (r == a.track) curRow = (int)rows.size();
      rows.push_back({r, -1, rowH});
    }
  }
  const int avail = h - headH - 64;
  // First row shown: keep the cursor's row on screen.
  int first = 0, used = 0;
  for (int i = curRow; i >= 0; i--) {
    if (used + rows[i].hgt > avail) break;
    used += rows[i].hgt, first = i;
  }
  if (curRow < (int)rows.size()) {
    int tot = 0;
    for (int i = first; i < (int)rows.size(); i++) tot += rows[i].hgt;
    while (first > 0 && tot + rows[first - 1].hgt <= avail) tot += rows[--first].hgt;
  }
  int ry = y + headH;
  for (int k = first; k < (int)rows.size(); k++) {
    const DRow &dr = rows[k];
    if (ry + dr.hgt > y + headH + avail) break;
    Track &t = a.p.tracks[dr.track];
    const int rh = dr.hgt, r = dr.track;
    const bool sel = r == a.track;
    const bool exp = dr.bar >= 0;
    const Color tc = hex(trackColor(r));
    const double part = partLength(*pat, t.id);
    if (dr.bar <= 0) {
      gfx::round(x + 8, ry + 3, nameW - 4, rh - 6, 8, sel ? C::raised : C::panel);
      gfx::round(x + 8, ry + 3, 6, rh - 6, 3, tc);
      gfx::icon(typeIcon(t.type), x + 32, ry + rh / 2, 20, sel ? C::text : C::dim);
      gfx::text(x + 48, ry + rh / 2 - 8, t.name, 16, t.mute ? C::dim : C::text, TLeft, true, nameW - 60);
      std::string tags = t.mute ? "MUTE" : t.solo ? "SOLO" : "";
      if (part < pat->length) tags += (tags.empty() ? "" : " · ") + std::to_string(int(part / BAR)) + " bar part";
      if (exp) tags = "Bar 1" + (tags.empty() ? "" : " · " + tags);
      gfx::text(x + 48, ry + rh / 2 + 11, tags.empty() ? stepLabel(a, t) : tags, 12, t.mute ? C::rec : t.solo ? C::good : C::dim, TLeft, false, nameW - 60);
    } else {
      // Extra bar, attached under the track: a thin colour strip continues down.
      gfx::round(x + 8, ry - 3, 6, rh + 3, 3, tc);
      gfx::text(x + 48, ry + rh / 2, "Bar " + std::to_string(dr.bar + 1), 14, sel && dr.bar == a.tStep / 16 ? C::text : C::dim, TLeft, true);
    }
    // Steps: the bar this row shows (expanded) or the cursor's bar.
    const int base = exp ? dr.bar * 16 : a.tScroll;
    {  // Mouse: the name selects the track; a step moves the cursor there (click it again: A).
      auto tap = [&a](int b) { if (a.virtualButton) a.virtualButton(b, true), a.virtualButton(b, false); };
      mouse::zone(x + 8, ry + 3, nameW - 4, rh - 6, [&a, r](int) { a.selectTrack(r); });
      mouse::zone(gx, ry, visible * cw, rh, [&a, r, base, gx, cw, steps, tap](int) {
        const int s = std::clamp(base + (mouse::x - gx) / std::max(1, cw), 0, steps - 1);
        const bool same = a.track == r && a.tStep == s;
        if (a.track != r) a.selectTrack(r);
        a.tStep = s;
        if (same) tap(A);
      });
    }
    const int partSteps = (int)std::ceil(part / step);
    const auto it = pat->notes.find(t.id);
    const int mine = stepPitch(a, t);
    if (!hasPads(t.type)) {
      // Synth tracks: a clip with its notes (as in FL Studio's playlist), not steps.
      const int end = std::min(visible, partSteps - base);
      if (end > 0) {
        const int cx0 = gx + 2, cxw = end * cw - 4;
        gfx::round(cx0, ry + 5, cxw, rh - 10, 6, mix(C::panel, tc, 0.22f));
        gfx::round(cx0, ry + 5, cxw, 4, 2, mix(C::panel, tc, 0.6f));  // clip top edge
        for (int b = 4; b < end; b += 4) gfx::rect(gx + b * cw, ry + 11, 1, rh - 18, alpha(C::bg, 110));  // beats
        if (it != pat->notes.end() && !it->second.empty()) {
          int lo = 127, hi = 0;
          for (auto &n : it->second) lo = std::min(lo, n.pitch), hi = std::max(hi, n.pitch);
          lo -= 2, hi += 2;
          const int top = ry + 12, span = rh - 20;
          const int nh = std::clamp(span / std::max(1, hi - lo + 1), 5, 8);
          for (auto &n : it->second) {
            const double st = n.tick / step - base;
            if (st >= end || st + n.length / step <= 0) continue;
            const int nx = gx + int(std::max(0.0, st) * cw) + 2;
            const int nw = std::max(4, int(std::min<double>(end, st + n.length / step) * cw) - (nx - gx) - 2);
            const int ny = top + int((hi - n.pitch) / double(hi - lo) * (span - nh));
            gfx::round(nx, ny, nw, nh, 2, mix(tc, C::white, 0.25f));
          }
        }
        // Playhead line through the clip.
        if (showHead) {
          const double pos = (exp ? std::fmod(off, part) : off) / step - base;
          if (pos >= 0 && pos < end) gfx::rect(gx + int(pos * cw) - 1, ry + 5, 2, rh - 10, alpha(C::head, 220));
        }
      }
      if (sel && a.tStep >= base && a.tStep < base + visible)  // cursor: the step A adds a note at
        gfx::roundFrame(gx + (a.tStep - base) * cw, ry + 3, cw, rh - 6, 6, C::accent, 3);
      ry += rh;
      continue;
    }
    for (int i = 0; i < visible; i++) {
      const int s = base + i;
      if (!exp && s >= steps) break;
      const int cx = gx + i * cw;
      bool any = false, own = false;
      float vel = 0;
      std::vector<int> others;  // other sounds in this step (pad tracks: their pad numbers)
      if (it != pat->notes.end())
        for (auto &n : it->second)
          if (n.tick >= s * step && n.tick < (s + 1) * step) {
            any = true;
            if (n.pitch == mine) own = true, vel = std::max(vel, n.vel);
            else if (std::find(others.begin(), others.end(), n.pitch) == others.end()) others.push_back(n.pitch);
          }
      Color bc = s >= partSteps ? C::bg : (i / 4) % 2 ? C::panel : mix(C::panel, C::raised, 0.5f);
      if (exp ? (showHead && int(std::fmod(off, part) / step) == s) : s == playStep) bc = mix(bc, C::head, 0.18f);
      gfx::round(cx + 2, ry + 5, cw - 4, rh - 10, 5, bc);
      if (any) {
        // Drum / sampler tracks: each sound in its pad's colour (as on the Pads page).
        const bool pads = hasPads(t.type);
        auto colourOf = [&](int pitch) { return pads ? hex(padColor(pitch - PAD_BASE)) : tc; };
        if (own) {
          const int hh = int((rh - 14) * (0.45f + 0.55f * vel));
          gfx::round(cx + 4, ry + rh - 7 - hh, cw - 8, hh, 4, colourOf(mine));
        } else if (!others.empty()) {
          const int n = std::min<int>(others.size(), 4), sw = (cw - 8) / n, hh = (rh - 14) / 3;
          for (int k = 0; k < n; k++)
            gfx::round(cx + 4 + k * sw, ry + rh - 7 - hh, sw - (k < n - 1 ? 1 : 0), hh, 3, mix(colourOf(others[k]), C::panel, 0.55f));  // other sounds: dimmed
        }
      }
      if (sel && s == a.tStep && (!exp || dr.bar == a.tStep / 16)) gfx::roundFrame(cx, ry + 3, cw, rh - 6, 6, C::accent, 3);
    }
    ry += rh;
  }
  // Playhead: a white marker on the measure scale (synth clips draw their own line).
  if (showHead) {
    const double pos = off / step - a.tScroll;
    if (pos >= 0 && pos < visible) {
      const int px = gx + int(pos * cw);
      const int ty = y + headH - 20;
      for (int k = 0; k < 8; k++) gfx::rect(px - 7 + k, ty + k, 15 - 2 * k, 1, C::head);  // ▼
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
  auto add = [&](TrackType type, const char *label, const char *icon, bool kit = false) {
    items.push_back({label, [&a, type, kit] {
                       if (a.p.tracks.size() >= (size_t)MAX_TRACKS) return a.say("16 tracks at most");
                       a.edit([&](Project &q) {
                         Track nt = newTrack(q, type, kit);
                         q.tracks.push_back(nt);
                       });
                       a.selectTrack((int)a.p.tracks.size() - 1);
                     },
                     icon});
  };
  add(TrackType::Sampler, "Add sampler track (drum kit)", "grid", true);
  add(TrackType::Sampler, "Add sampler track (empty)", "waveform");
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
  if (t) {
    const bool e = a.expanded(t->id);
    items.insert(items.begin(), {e ? "Fold to one row (SELECT + L3)" : "Show all bars (SELECT + L3)", [&a] { a.toggleExpand(); }, e ? "arrow-collapse-vertical" : "arrow-expand-vertical"});
  }
  a.openMenu(t ? t->name : "Tracks", items);
}

void inputTracks(App &a, Btn b) {
  Pattern *pat = a.pat();
  Track *t = a.cur();
  if (!pat || !t) return trackMenu(a);
  const double step = BAR / 16.0;
  const int steps = (int)std::ceil(pat->length / step);
  auto barsOf = [&](int ti) { return std::max(1, (int)std::ceil(partLength(*pat, a.p.tracks[ti].id) / BAR)); };
  switch (b) {
    case Up: {  // the row above: the previous bar of an expanded track, else the track above
      const int col = a.tStep % 16;
      if (a.expanded(t->id) && a.tStep / 16 > 0) { a.tStep -= 16; break; }
      if (a.track == 0) break;
      a.selectTrack(a.track - 1);
      const Track &u = a.p.tracks[a.track];
      if (a.expanded(u.id)) a.tStep = (barsOf(a.track) - 1) * 16 + col;
      break;
    }
    case Down: {
      const int col = a.tStep % 16;
      if (a.expanded(t->id) && a.tStep / 16 < barsOf(a.track) - 1) { a.tStep += 16; break; }
      if (a.track + 1 >= (int)a.p.tracks.size()) break;
      a.selectTrack(a.track + 1);
      if (a.expanded(a.p.tracks[a.track].id)) a.tStep = col;
      break;
    }
    case Left: a.tStep = std::max(0, a.tStep - 1); break;  // stops at the ends (no wrapping)
    case Right: a.tStep = std::min(steps - 1, a.tStep + 1); break;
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

void App::toggleExpand() {
  Track *t = cur();
  if (!t) return;
  if (tExpanded.erase(t->id)) say(t->name + ": one row");
  else tExpanded.insert(t->id), say(t->name + ": all bars");
}
