// List pages: Song, Mixer, Sound (instrument), Project.
#include <algorithm>
#include <cctype>
#include <fstream>
#include <sstream>
#include <cstdlib>
#include <unistd.h>
#include <cmath>
#include <cstdio>

#include "app.h"
#include "mouse.h"
#include "ble.h"
#include "midi.h"

static std::string fmt(const char *f, double v) {
  char b[64];
  std::snprintf(b, sizeof b, f, v);
  return b;
}
static std::string pct(double v) { return fmt("%.0f%%", v * 100); }
static std::string baseName(const std::string &path) {
  auto s = path.find_last_of('/');
  return s == std::string::npos ? path : path.substr(s + 1);
}
static float stepLog(float v, float lo, float hi, int d) {
  const float k = std::log(hi / lo) / 100;
  return std::clamp(v * std::exp(k * d), lo, hi);
}
static float stepLin(float v, float lo, float hi, int d, float step) { return std::clamp(v + d * step, lo, hi); }

// ---------------------------------------------------------------------------------------------
// Song: which patterns play, in what order.

std::vector<Row> songRows(App &a) {
  std::vector<Row> rows;
  Project &p = a.p;
  rows.push_back({"Playback", "", 2});
  Row mode{"Plays", p.songMode ? "The song" : "Current pattern"};
  mode.icon = "playlist-music";
  mode.adjust = [&a](int) {
    a.audio.setPosition(0);
    a.edit([](Project &q) { q.songMode = !q.songMode; });
  };
  mode.press = [m = mode.adjust] { m(1); };
  rows.push_back(mode);
  Row loop{"Loop the song", p.loopOn ? "On" : "Off", 3};
  loop.icon = "repeat";
  loop.adjust = [&a](int) { a.edit([](Project &q) { q.loopOn = !q.loopOn; }); };
  rows.push_back(loop);

  rows.push_back({"Patterns  (A: edit · Y: options)", "", 2});
  for (int i = 0; i < (int)p.patterns.size(); i++) {
    const Pattern &pt = p.patterns[i];
    Row r{pt.name, std::to_string(int(pt.length / BAR)) + (pt.length > BAR ? " bars" : " bar")};
    r.icon = pt.id == p.activePattern ? "pencil" : "checkbox-blank-outline";
    r.swatch = hex(RAINBOW[(i * 3 + 1) % 7]);
    const std::string id = pt.id;
    r.adjust = [&a, id](int d) {
      a.edit([&](Project &q) {
        for (auto &x : q.patterns)
          if (x.id == id) {
            x.length = std::clamp(x.length + (d > 0 ? BAR : -BAR), (double)BAR, 64.0 * BAR);
            x.parts.clear();
          }
      }, "patlen" + id);
    };
    r.press = [&a, id] {
      a.audio.setPosition(0);
      a.edit([&](Project &q) { q.activePattern = id; });
      a.say("Editing " + a.pat()->name);
    };
    r.more = [&a, id, i] {
      a.openMenu(a.p.patterns[i].name,
                 {{"Duplicate", [&a, id] {
                     a.edit([&](Project &q) {
                       for (size_t k = 0; k < q.patterns.size(); k++)
                         if (q.patterns[k].id == id) {
                           Pattern np = newPattern(q, &q.patterns[k]);
                           q.patterns.insert(q.patterns.begin() + k + 1, np);
                           q.activePattern = np.id;
                           break;
                         }
                     });
                   }, "content-copy"},
                  {"Add to the song", [&a, id] { a.edit([&](Project &q) { q.song.push_back({id, 1}); }); }, "playlist-plus"},
                  {"Delete", [&a, id] {
                     if (a.p.patterns.size() <= 1) return a.say("Keep at least one pattern");
                     a.edit([&](Project &q) {
                       q.patterns.erase(std::remove_if(q.patterns.begin(), q.patterns.end(), [&](const Pattern &x) { return x.id == id; }), q.patterns.end());
                       q.song.erase(std::remove_if(q.song.begin(), q.song.end(), [&](const SongStep &s) { return s.patternId == id; }), q.song.end());
                       if (q.activePattern == id) q.activePattern = q.patterns[0].id;
                     });
                   }, "delete"}});
    };
    rows.push_back(r);
  }
  Row np{"New empty pattern", "", 1};
  np.icon = "plus";
  np.press = [&a] {
    a.edit([](Project &q) {
      Pattern x = newPattern(q, nullptr);
      q.patterns.push_back(x);
      q.activePattern = x.id;
    });
    a.say("Editing " + a.pat()->name);
  };
  rows.push_back(np);

  rows.push_back({"Song order  (←/→ repeats · Y: options)", "", 2});
  for (int i = 0; i < (int)p.song.size(); i++) {
    std::string name = "?";
    int pi = 0;
    for (int k = 0; k < (int)p.patterns.size(); k++)
      if (p.patterns[k].id == p.song[i].patternId) name = p.patterns[k].name, pi = k;
    Row r{std::to_string(i + 1) + ".  " + name, "× " + std::to_string(p.song[i].repeats)};
    r.swatch = hex(RAINBOW[(pi * 3 + 1) % 7]);
    r.adjust = [&a, i](int d) { a.edit([&](Project &q) { q.song[i].repeats = std::clamp(q.song[i].repeats + (d > 0 ? 1 : -1), 1, 64); }, "rep" + std::to_string(i)); };
    r.press = [&a, i] {
      // Jump there.
      double t = 0;
      for (auto &s : songLayout(a.p))
        if (s.step == i) { t = s.start; break; }
      a.edit([&](Project &q) { q.activePattern = q.song[i].patternId; });
      if (a.p.songMode) a.audio.setPosition(t);
    };
    r.more = [&a, i] {
      std::vector<MenuItem> items;
      for (auto &pt : a.p.patterns) {
        const std::string pid = pt.id;
        items.push_back({"Play " + pt.name + " here", [&a, i, pid] { a.edit([&](Project &q) { q.song[i].patternId = pid; }); }, "swap-horizontal"});
      }
      items.push_back({"Move up", [&a, i] { if (i > 0) a.edit([&](Project &q) { std::swap(q.song[i], q.song[i - 1]); }); }, "arrow-up"});
      items.push_back({"Move down", [&a, i] { if (i + 1 < (int)a.p.song.size()) a.edit([&](Project &q) { std::swap(q.song[i], q.song[i + 1]); }); }, "arrow-down"});
      items.push_back({"Remove from the song", [&a, i] { a.edit([&](Project &q) { q.song.erase(q.song.begin() + i); }); }, "delete"});
      a.openMenu("Song step " + std::to_string(i + 1), items);
    };
    rows.push_back(r);
  }
  Row add{"Add " + (a.pat() ? a.pat()->name : std::string("pattern")) + " to the song", "", 1};
  add.icon = "playlist-plus";
  add.press = [&a] { a.edit([&](Project &q) { q.song.push_back({q.activePattern, 1}); }); };
  rows.push_back(add);
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Mixer: strips for every track, the selected track's controls below.

void drawMixerStrips(App &a, int x, int y, int w, int h) {
  const int n = (int)a.p.tracks.size() + 1;
  const int sw = std::min(84, (w - 20) / std::max(1, n));
  for (int i = 0; i < n; i++) {
    const bool master = i == n - 1;
    const int sx = x + 10 + i * sw;
    const bool sel = !master && i == a.track;
    gfx::shadow(sx + 3, y + 6, sw - 6, h - 12, 12, 3);
    gfx::card(sx + 3, y + 6, sw - 6, h - 12, 12, sel ? C::raised : C::panel);
    const float vol = master ? (float)a.p.masterVolume : a.p.tracks[i].volume;
    const Color c = master ? C::text : hex(trackColor(i));
    const int fh = h - 64;
    gfx::round(sx + sw / 2 - 5, y + 16, 10, fh, 5, C::bg);
    const int vh = int(fh * vol);
    {  // the level: a lit bar, brighter at its top
      const Color lc = master ? C::dim : (a.p.tracks[i].mute ? C::line : c);
      gfx::roundGrad(sx + sw / 2 - 5, y + 16 + fh - vh, 10, vh, 5, mix(lc, C::white, 0.25f), lc);
    }
    gfx::text(sx + sw / 2, y + h - 34, master ? "Master" : a.p.tracks[i].name, 12, sel ? C::text : C::dim, TCenter, true, sw - 8);
    if (!master) {
      const auto &t = a.p.tracks[i];
      gfx::text(sx + sw / 2, y + h - 17, t.mute ? "M" : t.solo ? "S" : fmt("%.0f dB", vol > 0 ? 20 * std::log10(vol) : -60), 11, t.mute ? C::rec : t.solo ? C::good : C::dim, TCenter);
    }
    if (sel) gfx::roundFrame(sx + 3, y + 6, sw - 6, h - 12, 8, C::accent, 2);
    // Touch: a strip picks its track; its fader follows the finger.
    auto toFinger = [&a, i, master, y, fh] {
      const float v = std::clamp(float(y + 16 + fh - mouse::y) / fh, 0.0f, 1.0f);
      a.edit([&](Project &q) {
        if (master) q.masterVolume = v;
        else if (i < (int)q.tracks.size()) q.tracks[i].volume = v;
      }, "fader" + std::to_string(i));
    };
    mouse::zone(sx, y, sw, h, [&a, i, master](int) { if (!master) a.selectTrack(i); });
    mouse::onDrag(toFinger);
  }
}

std::vector<Row> mixerRows(App &a) {
  std::vector<Row> rows;
  Track *t = a.cur();
  if (!t) return rows;
  const int ti = a.track;
  auto set = [&a, ti](const std::string &key, std::function<void(Track &)> fn) {
    return [&a, ti, key, fn](int d) { (void)d; a.edit([&](Project &q) { fn(q.tracks[ti]); }, key); };
  };
  rows.push_back({t->name + "  (X / Y: track)", "", 2});
  Row vol{"Volume", fmt("%.0f dB", t->volume > 0 ? 20 * std::log10(t->volume) : -60)};
  vol.meter = t->volume;
  vol.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].volume; v = std::clamp(v + d * 0.01f, 0.0f, 1.0f); }, "vol"); };
  rows.push_back(vol);
  Row pan{"Pan", std::abs(t->pan) < 0.01f ? "Centre" : fmt(t->pan < 0 ? "L %.0f" : "R %.0f", std::abs(t->pan) * 100)};
  pan.meter = (t->pan + 1) / 2;
  pan.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].pan; v = std::clamp(v + d * 0.02f, -1.0f, 1.0f); }, "pan"); };
  rows.push_back(pan);
  Row mute{"Mute", t->mute ? "On" : "Off", 3};
  mute.adjust = [&a, ti](int) { a.edit([&](Project &q) { q.tracks[ti].mute = !q.tracks[ti].mute; }); };
  rows.push_back(mute);
  Row solo{"Solo", t->solo ? "On" : "Off", 3};
  solo.adjust = [&a, ti](int) { a.edit([&](Project &q) { q.tracks[ti].solo = !q.tracks[ti].solo; }); };
  rows.push_back(solo);

  const Fx &f = t->fx;
  rows.push_back({"Filter", "", 2});
  Row fo{"Filter", f.filterOn ? "On" : "Off", 3};
  fo.adjust = [&a, ti](int) { a.edit([&](Project &q) { q.tracks[ti].fx.filterOn = !q.tracks[ti].fx.filterOn; }); };
  rows.push_back(fo);
  static const char *FT[3] = {"Low-pass", "High-pass", "Band-pass"};
  Row ft{"Type", FT[std::clamp(f.filterType, 0, 2)]};
  ft.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].fx.filterType; v = (v + (d > 0 ? 1 : 2)) % 3; }); };
  rows.push_back(ft);
  Row fc{"Cutoff", f.cutoff >= 1000 ? fmt("%.1f kHz", f.cutoff / 1000) : fmt("%.0f Hz", f.cutoff)};
  fc.meter = std::log(f.cutoff / 40) / std::log(18000.0f / 40);
  fc.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].fx.cutoff; v = stepLog(v, 40, 18000, d); }, "cut"); };
  rows.push_back(fc);
  Row fr{"Resonance", pct(f.resonance)};
  fr.meter = f.resonance;
  fr.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].fx.resonance; v = stepLin(v, 0, 1, d, 0.01f); }, "res"); };
  rows.push_back(fr);

  rows.push_back({"Delay", "", 2});
  Row dn{"Delay", f.delayOn ? "On" : "Off", 3};
  dn.adjust = [&a, ti](int) { a.edit([&](Project &q) { q.tracks[ti].fx.delayOn = !q.tracks[ti].fx.delayOn; }); };
  rows.push_back(dn);
  static const float BEATS[] = {0.25f, 0.5f, 0.75f, 1, 1.5f, 2};
  static const char *BEAT_NAMES[] = {"1/16", "1/8", "3/16 (dotted 1/8)", "1/4", "3/8", "1/2"};
  int bi = 0;
  for (int i = 0; i < 6; i++)
    if (std::abs(BEATS[i] - f.delayBeats) < 0.01f) bi = i;
  Row dt{"Time", BEAT_NAMES[bi]};
  dt.adjust = [&a, ti, bi](int d) { a.edit([&](Project &q) { q.tracks[ti].fx.delayBeats = BEATS[std::clamp(bi + (d > 0 ? 1 : -1), 0, 5)]; }); };
  rows.push_back(dt);
  Row df{"Feedback", pct(f.delayFeedback)};
  df.meter = f.delayFeedback / 0.95f;
  df.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].fx.delayFeedback; v = stepLin(v, 0, 0.95f, d, 0.01f); }, "dfb"); };
  rows.push_back(df);
  Row dm{"Mix", pct(f.delayMix)};
  dm.meter = f.delayMix;
  dm.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].fx.delayMix; v = stepLin(v, 0, 1, d, 0.01f); }, "dmix"); };
  rows.push_back(dm);

  rows.push_back({"Reverb", "", 2});
  Row rn{"Reverb", f.reverbOn ? "On" : "Off", 3};
  rn.adjust = [&a, ti](int) { a.edit([&](Project &q) { q.tracks[ti].fx.reverbOn = !q.tracks[ti].fx.reverbOn; }); };
  rows.push_back(rn);
  Row rs{"Size", pct(f.reverbSize)};
  rs.meter = f.reverbSize;
  rs.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].fx.reverbSize; v = stepLin(v, 0, 1, d, 0.01f); }, "rsz"); };
  rows.push_back(rs);
  Row rm{"Mix", pct(f.reverbMix)};
  rm.meter = f.reverbMix;
  rm.adjust = [&a, ti](int d) { a.edit([&](Project &q) { auto &v = q.tracks[ti].fx.reverbMix; v = stepLin(v, 0, 1, d, 0.01f); }, "rmix"); };
  rows.push_back(rm);

  rows.push_back({"Master", "", 2});
  Row mv{"Master volume", fmt("%.0f dB", a.p.masterVolume > 0 ? 20 * std::log10(a.p.masterVolume) : -60)};
  mv.meter = (float)a.p.masterVolume;
  mv.adjust = [&a](int d) { a.edit([&](Project &q) { q.masterVolume = std::clamp(q.masterVolume + d * 0.01, 0.0, 1.0); }, "mvol"); };
  rows.push_back(mv);
  (void)set;
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Sound: the selected track's instrument.

static std::string synthValue(const SynthParamDef &d, float v) {
  static const char *W[4] = {"Saw", "Square", "Triangle", "Sine"};
  switch (d.kind) {
    case 1: return W[std::clamp((int)v, 0, 3)];
    case 2: return fmt("%+.0f st", v);
    case 3: return fmt("%+.0f ct", v);
    case 4: return fmt("%.0f", (1 - v) * 100) + "/" + fmt("%.0f", v * 100);
    case 5: return v >= 1000 ? fmt("%.1f kHz", v / 1000) : fmt("%.0f Hz", v);
    case 6: return pct(v);
    case 7: return fmt("%.1f oct", v);
    case 8: return v < 1 ? fmt("%.0f ms", v * 1000) : fmt("%.2f s", v);
    default: return fmt("%.2f", v);
  }
}

int soundHeaderHeight(App &a) {
  Track *t = a.cur();
  return t && hasPads(t->type) ? 120 : 0;
}

void drawSoundHeader(App &a, int x, int y, int w, int h) {
  Track *t = a.cur();
  if (!t || !hasPads(t->type) || h <= 0) return;
  const int pad = a.pad();
  const Pad &d = t->pads[pad];
  gfx::round(x + 12, y + 8, w - 24, h - 16, 10, C::panel);
  const SampleInfo info = a.audio.sampleInfo(t->slot, pad);
  if (info.frames <= 0) {
    gfx::text(x + w / 2, y + h / 2, padName(pad) + " is empty: load a sample below", 16, C::dim, TCenter);
    return;
  }
  const int bx = x + 24, bw = w - 48, by = y + 18, bh = h - 36;
  std::vector<float> pk;
  a.audio.peaks(t->slot, pad, 0, info.frames, bw / 2, pk);
  const double end = d.end < 0 ? info.frames : d.end;
  const Color c = hex(RAINBOW[pad % 7]);
  for (int i = 0; i < bw / 2; i++) {
    const double f = double(i) / (bw / 2) * info.frames;
    const bool in = f >= d.start && f <= end;
    const int y0 = by + bh / 2 - int(pk[i * 2 + 1] * bh / 2), y1 = by + bh / 2 - int(pk[i * 2] * bh / 2);
    gfx::rect(bx + i * 2, y0, 2, std::max(1, y1 - y0), in ? c : C::line);
  }
  const int sx = bx + int(d.start / info.frames * bw), ex = bx + int(end / info.frames * bw);
  gfx::rect(sx, by, 2, bh, C::head);
  gfx::rect(ex - 2, by, 2, bh, C::head);
  gfx::text(x + w - 24, y + 22, fmt("%.2f s", (end - d.start) / info.sampleRate), 12, C::dim, TRight);
}

std::vector<Row> soundRows(App &a) {
  std::vector<Row> rows;
  Track *t = a.cur();
  if (!t) return rows;
  const int ti = a.track;
  rows.push_back({t->name + "  (X / Y: track)", "", 2});
  if (!hasPads(t->type)) rows.push_back({"", "", 4});  // SOUND / SCALE / CHORD / ARP / PROG (filled at the end)

  if (hasPads(t->type)) {
    const int pad = a.pad();
    const Pad &d = t->pads[pad];
    Row pr{"Pad", padName(pad) + "  " + (d.label.empty() ? "Empty" : d.label)};
    pr.swatch = d.label.empty() ? C::line : hex(RAINBOW[pad % 7]);
    pr.adjust = [&a](int dd) { a.pad() = (a.pad() + (dd > 0 ? 1 : 15)) % 16; };
    pr.press = [&a, ti] { a.audio.padDown(a.p.tracks[ti], a.pad()); a.audio.padUp(a.p.tracks[ti], a.pad()); };
    rows.push_back(pr);
    // The phone app's button row: LOAD, FIND (Freesound), EDIT (chop / trim), NOTE ON, CHOKE,
    // REVERSE, CLEAR, KIT (drums) — lit while on.
    const bool has = !d.label.empty();
    auto padFlip = [&a, ti, pad](bool Pad::*f, const char *on, const char *off) {
      return [&a, ti, pad, f, on, off] {
        a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.*f = !(x.*f); });
        a.say(a.p.tracks[ti].pads[pad].*f ? on : off);
      };
    };
    Row bar{"", "", 4};
    {
      RowBtn b{"LOAD", "folder-music-outline"};
      b.press = [&a, ti, pad] {
        a.openBrowser(a.p.tracks[ti].type == TrackType::Sampler ? std::string("Sample for ") + a.p.tracks[ti].name + " (replaces its sample)" : "Sample for " + padName(pad), a.root + "/samples", {"wav", "mp3", "flac", "ogg"}, [&a, ti, pad](const std::string &file) {
          std::vector<float> test;
          int sr;
          std::string err;
          if (!Audio::decodeFile(file, test, sr, err)) return a.say(err);
          const bool one = a.p.tracks[ti].type == TrackType::Sampler;  // a sampler track holds one sample
          const int to = one ? 0 : pad;
          a.edit([&](Project &q) {
            Track &tr = q.tracks[ti];
            if (one) {  // the new sample replaces the old one and all its slices
              int v = 0;
              for (const Pad &y : tr.pads) v = std::max(v, y.version);
              for (Pad &y : tr.pads) y = Pad();
              tr.pads[0].version = v;
            }
            Pad &x = tr.pads[to];
            std::string name = baseName(file);
            x.label = name.substr(0, name.find_last_of('.'));
            x.file = file;
            x.start = 0, x.end = -1;
            x.version++;
          });
          a.pad() = to;
          a.say("Loaded " + baseName(file) + (one ? " on " + padName(to) : ""));
        });
      };
      bar.btns.push_back(b);
    }
    {
      RowBtn b{"FIND", "cloud-search"};
      b.press = [&a] { openCloud(a); };
      bar.btns.push_back(b);
    }
    {
      RowBtn b{"EDIT", "content-cut"};
      b.off = !has || d.file.empty();
      b.press = [&a] { openChop(a); };
      bar.btns.push_back(b);
    }
    {
      RowBtn b{"NOTE ON", "gesture-tap-hold", d.gate, !has};
      b.press = padFlip(&Pad::gate, "Note on: plays while held", "One-shot");
      bar.btns.push_back(b);
    }
    {
      RowBtn b{"CHOKE", "volume-variant-off", d.mono, !has};
      b.press = padFlip(&Pad::mono, "Choke on", "Choke off");
      bar.btns.push_back(b);
    }
    {
      RowBtn b{"REVERSE", "swap-horizontal", d.reverse, !has};
      b.press = padFlip(&Pad::reverse, "Reversed", "Forward");
      bar.btns.push_back(b);
    }
    {
      RowBtn b{"CLEAR", "broom", false, !has};
      b.press = [&a, ti, pad] { a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x = Pad(); x.version = 0; }); a.say("Pad cleared"); };
      bar.btns.push_back(b);
    }
    if (t->type == TrackType::Drum) {
      RowBtn b{"KIT", "view-grid-outline"};
      b.press = [&a, ti, pad] {
        std::vector<MenuItem> items;
        for (int i = 0; i < 8; i++)
          items.push_back({KIT_NAMES[i], [&a, ti, pad, i] {
                             a.edit([&](Project &q) { Pad &x = q.tracks[ti].pads[pad]; x.label = KIT_NAMES[i], x.file.clear(), x.start = 0, x.end = -1, x.version++; });
                             a.audio.padDown(a.p.tracks[ti], pad), a.audio.padUp(a.p.tracks[ti], pad);
                           }, "view-grid-outline"});
        a.openMenu("Kit sound for " + padName(pad), items);
      };
      bar.btns.push_back(b);
    }
    rows.push_back(bar);
    if (has) {
      rows.push_back({"Pad settings", "", 2});
      auto padSet = [&a, ti, pad](const char *key, std::function<void(Pad &, int)> fn) {
        return [&a, ti, pad, key, fn](int dd) { a.edit([&](Project &q) { fn(q.tracks[ti].pads[pad], dd); }, std::string(key) + std::to_string(pad)); };
      };
      Row g{"Level", pct(d.gain)};
      g.meter = d.gain / 2;
      g.adjust = padSet("gain", [](Pad &x, int dd) { x.gain = std::clamp(x.gain + dd * 0.01f, 0.0f, 2.0f); });
      rows.push_back(g);
      Row tu{"Tune", fmt("%+.0f st", d.pitch)};
      tu.adjust = padSet("tune", [](Pad &x, int dd) { x.pitch = std::clamp(x.pitch + (dd > 0 ? 1.0f : -1.0f) * (std::abs(dd) >= 10 ? 12 : 1), -36.0f, 36.0f); });
      rows.push_back(tu);
      Row tl{"Time lock (tune keeps length)", d.timeLock ? "On" : "Off", 3};
      tl.adjust = padSet("tl", [](Pad &x, int) { x.timeLock = !x.timeLock; });
      rows.push_back(tl);
      const SampleInfo info = a.audio.sampleInfo(t->slot, pad);
      if (info.frames > 0) {
        const double frames = (double)info.frames;
        Row st{"Start", fmt("%.3f s", d.start / info.sampleRate)};
        st.adjust = [&a, ti, pad, frames](int dd) {
          a.edit([&](Project &q) {
            Pad &x = q.tracks[ti].pads[pad];
            const double end = x.end < 0 ? frames : x.end;
            x.start = std::clamp(x.start + dd * frames / 200, 0.0, end - 64);
          }, "start" + std::to_string(pad));
        };
        rows.push_back(st);
        Row en{"End", fmt("%.3f s", (d.end < 0 ? frames : d.end) / info.sampleRate)};
        en.adjust = [&a, ti, pad, frames](int dd) {
          a.edit([&](Project &q) {
            Pad &x = q.tracks[ti].pads[pad];
            double end = x.end < 0 ? frames : x.end;
            end = std::clamp(end + dd * frames / 200, x.start + 64, frames);
            x.end = end >= frames ? -1 : end;
          }, "end" + std::to_string(pad));
        };
        rows.push_back(en);
      }
    }
    return rows;
  }

  if (t->type == TrackType::Synth) {
    int preset = -1;
    for (int i = 0; i < (int)SYNTH_PRESETS.size(); i++)
      if (SYNTH_PRESETS[i].values == t->synth) preset = i;
    Row pr{"Preset", preset >= 0 ? SYNTH_PRESETS[preset].name : "Custom"};
    pr.icon = "sine-wave";
    pr.adjust = [&a, ti, preset](int d) {
      const int n = (int)SYNTH_PRESETS.size();
      const int k = ((preset < 0 ? 0 : preset) + (d > 0 ? 1 : n - 1)) % n;
      a.edit([&](Project &q) { q.tracks[ti].synth = SYNTH_PRESETS[k].values; });
      a.audio.preview(a.p.tracks[ti], 12 * (a.p.tracks[ti].keys.octave + 1), 0.8f);
    };
    rows.push_back(pr);
    const char *group = "";
    for (int i = 0; i < (int)SYNTH_PARAMS.size(); i++) {
      const SynthParamDef &d = SYNTH_PARAMS[i];
      if (std::string(group) != d.group) rows.push_back({d.group, "", 2}), group = d.group;
      const float v = t->synth[i];
      Row r{d.label, synthValue(d, v)};
      if (d.kind != 1) r.meter = d.log ? std::log(v / d.min) / std::log(d.max / d.min) : (v - d.min) / (d.max - d.min);
      r.adjust = [&a, ti, i](int dd) {
        const SynthParamDef &p = SYNTH_PARAMS[i];
        a.edit([&](Project &q) {
          float &x = q.tracks[ti].synth[i];
          if (p.kind == 1) x = float(((int)x + (dd > 0 ? 1 : 3)) % 4);
          else if (p.kind == 2 || p.kind == 3) x = std::clamp(x + (dd > 0 ? 1.0f : -1.0f) * (std::abs(dd) >= 10 ? (p.kind == 2 ? 12 : 10) : 1), p.min, p.max);
          else if (p.log) x = stepLog(x, p.min, p.max, dd);
          else x = stepLin(x, p.min, p.max, dd, (p.max - p.min) / 100);
        }, "syn" + std::to_string(i));
      };
      rows.push_back(r);
    }
  }

  if (t->type == TrackType::SoundFont) {
    Row load{"SoundFont file", t->sfFile.empty() ? "Choose…" : baseName(t->sfFile), 1};
    load.icon = "folder-open";
    load.press = [&a, ti] {
      a.openBrowser("SoundFont (.sf2 / .sf3)", a.root + "/soundfonts", {"sf2", "sf3"}, [&a, ti](const std::string &file) {
        a.edit([&](Project &q) { q.tracks[ti].sfFile = file, q.tracks[ti].sfPreset = 0; });
        if (a.p.tracks[ti].sfPresetNames.empty()) a.say(a.audio.lastError.empty() ? "No instruments in this file" : a.audio.lastError);
        else a.say(std::to_string(a.p.tracks[ti].sfPresetNames.size()) + " instruments");
      });
    };
    rows.push_back(load);
    const auto &names = t->sfPresetNames;
    if (!names.empty()) {
      Row pr{"Instrument", std::to_string(t->sfPreset + 1) + ". " + names[std::clamp(t->sfPreset, 0, (int)names.size() - 1)]};
      pr.icon = "piano";
      pr.adjust = [&a, ti](int d) {
        const int n = (int)a.p.tracks[ti].sfPresetNames.size();
        a.edit([&](Project &q) { auto &v = q.tracks[ti].sfPreset; v = ((v + d) % n + n) % n; }, "sfp");
        a.audio.preview(a.p.tracks[ti], 12 * (a.p.tracks[ti].keys.octave + 1), 0.8f);
      };
      pr.press = [&a, ti] {
        std::vector<MenuItem> items;
        const auto &nm = a.p.tracks[ti].sfPresetNames;
        for (int i = 0; i < (int)nm.size(); i++)
          items.push_back({std::to_string(i + 1) + ". " + nm[i], [&a, ti, i] { a.edit([&](Project &q) { q.tracks[ti].sfPreset = i; }); },
                           i == a.p.tracks[ti].sfPreset ? "check" : ""});
        a.openMenu("Instruments", items);
        a.menuSel = a.p.tracks[ti].sfPreset;
      };
      rows.push_back(pr);
    }
  }

  // Keys (synth and SoundFont tracks): what the 8 buttons play on the Pads page.
  const Keys &k = t->keys;
  rows.push_back({"Keys (the 8 buttons on the Pads page)", "", 2});
  auto keySet = [&a, ti](const char *key, std::function<void(Keys &, int)> fn) {
    return [&a, ti, key, fn](int d) { a.edit([&](Project &q) { fn(q.tracks[ti].keys, d); }, key); };
  };
  static const char *ROOTS[12] = {"C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"};
  Row sc{"Scale", SCALES[k.scale].name};
  sc.adjust = keySet("scale", [](Keys &x, int d) { const int n = (int)SCALES.size(); x.scale = (x.scale + (d > 0 ? 1 : n - 1)) % n; });
  rows.push_back(sc);
  Row ro{"Key", ROOTS[k.root]};
  ro.adjust = keySet("root", [](Keys &x, int d) { x.root = (x.root + (d > 0 ? 1 : 11)) % 12; });
  rows.push_back(ro);
  Row ch{"Chord", CHORD_TYPES[std::clamp(k.chord, 0, (int)CHORD_TYPES.size() - 1)].name};
  ch.icon = "music-note-plus";
  ch.adjust = keySet("chord", [](Keys &x, int d) { const int n = (int)CHORD_TYPES.size(); x.chord = (x.chord + (d > 0 ? 1 : n - 1)) % n; });
  rows.push_back(ch);
  if (k.chord > 0 || k.prog > 0) {
    Row sm{"Strum (low to high)", k.strum ? std::to_string(k.strum) + " ms" : "Off"};
    sm.icon = "gesture-swipe-right";
    sm.adjust = keySet("strum", [](Keys &x, int d) { x.strum = std::clamp(x.strum + (d > 0 ? 10 : -10) * (std::abs(d) >= 10 ? 5 : 1), 0, 300); });
    rows.push_back(sm);
  }
  Row pg{"Progression (buttons 1-4)", PROGRESSIONS[std::clamp(k.prog, 0, (int)PROGRESSIONS.size() - 1)].name};
  pg.icon = "view-column";
  pg.adjust = keySet("prog", [](Keys &x, int d) { const int n = (int)PROGRESSIONS.size(); x.prog = (x.prog + (d > 0 ? 1 : n - 1)) % n; });
  rows.push_back(pg);
  if (k.prog > 0) {
    Row p7{"Progression 7ths", k.prog7 ? "On" : "Off", 3};
    p7.adjust = keySet("prog7", [](Keys &x, int) { x.prog7 = !x.prog7; });
    rows.push_back(p7);
  }
  Row ar{"Arpeggiator", ARP_NAMES[k.arp]};
  ar.adjust = keySet("arp", [](Keys &x, int d) { x.arp = (x.arp + (d > 0 ? 1 : ARP_MODES - 1)) % ARP_MODES; });
  rows.push_back(ar);
  if (k.arp == 6) {
    Row cl{"Custom steps", std::to_string(k.arpLen)};
    cl.adjust = keySet("arpLen", [](Keys &x, int d) { x.arpLen = std::clamp(x.arpLen + (d > 0 ? 4 : -4), 4, 16); });
    rows.push_back(cl);
    Row ce{"Draw the custom pattern…", "", 1};
    ce.icon = "dots-grid";
    ce.press = [&a] { a.arpEdit = true; };
    rows.push_back(ce);
  }
  if (k.arp) {
    Row rate{"Arp rate", ARP_RATES[k.arpRate]};
    rate.adjust = keySet("arpRate", [](Keys &x, int d) { x.arpRate = (x.arpRate + (d > 0 ? 1 : 4)) % 5; });
    rows.push_back(rate);
    Row ao{"Arp octaves", std::to_string(k.arpOct)};
    ao.adjust = keySet("arpOct", [](Keys &x, int d) { x.arpOct = std::clamp(x.arpOct + (d > 0 ? 1 : -1), 1, 4); });
    rows.push_back(ao);
    Row sw{"Arp swing", std::to_string(k.arpSwing) + "%"};
    sw.adjust = keySet("arpSwing", [](Keys &x, int d) { x.arpSwing = std::clamp(x.arpSwing + (d > 0 ? 1 : -1), 50, 75); });
    rows.push_back(sw);
    Row ga{"Arp gate", std::to_string(k.arpGate) + "%"};
    ga.adjust = keySet("arpGate", [](Keys &x, int d) { x.arpGate = std::clamp(x.arpGate + (d > 0 ? 10 : -10), 10, 100); });
    rows.push_back(ga);
    Row la{"Arp latch", k.arpLatch ? "On" : "Off", 3};
    la.adjust = keySet("arpLatch", [](Keys &x, int) { x.arpLatch = !x.arpLatch; });
    rows.push_back(la);
    Row sy{"Arp sync (start on the beat)", k.arpSync ? "On" : "Off", 3};
    sy.adjust = keySet("arpSync", [](Keys &x, int) { x.arpSync = !x.arpSync; });
    rows.push_back(sy);
  }
  Row oc{"Octave", "C" + std::to_string(k.octave)};
  oc.adjust = keySet("oct", [](Keys &x, int d) { x.octave = std::clamp(x.octave + (d > 0 ? 1 : -1), 0, 8); });
  rows.push_back(oc);
  // The phone app's control-surface buttons: each jumps to its settings here, lit while on.
  if (rows.size() > 1 && rows[1].kind == 4) {
    auto find = [&](const std::string &label) {
      for (int i = 2; i < (int)rows.size(); i++)
        if (rows[i].label == label) return i;
      return 2;
    };
    struct B { const char *label, *icon, *row; bool led; };
    const B bs[4] = {{"SCALE", "stairs-up", "Scale", k.scale != 0},
                     {"CHORD", "layers-triple-outline", "Chord", k.chord > 0},
                     {"ARP", "chart-line-variant", "Arpeggiator", k.arp > 0},
                     {"PROG", "view-column", "Progression (buttons 1-4)", k.prog > 0}};
    for (auto &b : bs) {
      RowBtn rb{b.label, b.icon, b.led};
      const int to = find(b.row);
      rb.press = [&a, to] { a.listSel[PSound] = to; };
      rows[1].btns.push_back(rb);
    }
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Project: tempo, files, settings.

#ifndef __ANDROID__
namespace cubexxPatch {
static std::string readAll(const std::string &f) {
  std::ifstream in(f);
  std::stringstream ss;
  ss << in.rdbuf();
  return ss.str();
}
bool onCubeXX() {
  static int is = -1;
  if (is < 0) is = std::getenv("GB_TEST_CUBEXX") || readAll("/proc/device-tree/model").find("CubeXX") != std::string::npos;  // GB_TEST_CUBEXX: tests
  return is == 1;
}
bool available(App &a) { return access((a.root + "/cubexx-usb/install.sh").c_str(), R_OK) == 0; }
bool installed() {
  return access("/userdata/system/cubexx_hostcharge.ko", R_OK) == 0 &&
         readAll("/userdata/system/custom.sh").find("# cubexx-usb") != std::string::npos;
}
// "Installed · Charge + USB host" / "Installed · not running" / "Not installed" (checked once a second)
static unsigned statusAt = 0;
std::string status() {
  unsigned &last = statusAt;
  static std::string s;
  if (last && SDL_GetTicks() - last < 1000) return s;
  last = SDL_GetTicks() | 1;
  if (!installed()) return s = "Not installed";
  std::string mode = readAll("/tmp/cubexx-usb-mode");
  while (!mode.empty() && (mode.back() == '\n' || mode.back() == ' ')) mode.pop_back();
  s = mode == "charge" ? "Installed · Charge + USB host" : mode == "battery" ? "Installed · Battery USB host"
    : mode == "stock" ? "Installed · Stock" : "Installed · not running";
  return s;
}
// Runs install.sh / uninstall.sh from the package; returns its last line for a toast.
std::string run(App &a, const char *script) {
  const std::string cmd = "sh '" + a.root + "/cubexx-usb/" + script + "' > /tmp/cubexx-patch.log 2>&1";
  const int rc = std::system(cmd.c_str());
  std::string out = readAll("/tmp/cubexx-patch.log"), line;
  std::stringstream ss(out);
  for (std::string l; std::getline(ss, l);) if (!l.empty()) line = l;
  statusAt = 0;  // re-read the status on the next frame
  return line.empty() ? (rc == 0 ? "Done" : "Failed") : line;
}
static std::string firstLine(const std::string &f) {
  std::string s = readAll(f);
  return s.substr(0, s.find('\n'));
}
}  // namespace cubexxPatch

// Did this Groovebox package bring a CubeXX USB patch that isn't installed, or a different version?
bool cubexxPatchNew(App &a) {
  using namespace cubexxPatch;
  if (!onCubeXX() || !available(a)) return false;
  const std::string pkg = firstLine(a.root + "/cubexx-usb/VERSION");
  if (pkg.empty()) return false;
  return !(installed() && firstLine("/userdata/system/cubexx-usb.version") == pkg);
}

// Ask to install / update the patch; then() runs after either answer.
void cubexxPatchAsk(App &a, std::function<void()> then) {
  using namespace cubexxPatch;
  const bool inst = installed();
  a.openMenu(inst ? "This Groovebox has a new CubeXX USB patch" : "This Groovebox has the CubeXX USB patch",
             {{inst ? "Update the patch now" : "Install the patch now", [&a, then] { a.say(run(a, "install.sh")); if (then) then(); }, "download"},
              {"Not now (Project page can do it later)", [then] { if (then) then(); }, "close"},
              {"Lets the CubeXX charge while it hosts USB", [] {}, "information-outline"}});
}

// First start after Groovebox itself was installed or updated (its build number changed): ask
// about the patch if that build brought a new one. Never at other times. (When the update was
// installed from the app, it already asked at the end of the update; this asks once more only
// if the patch still isn't installed.)
void cubexxPatchPrompt(App &a) {
  const std::string buildFile = a.root + "/conf/last_build.txt";
  const std::string now = std::to_string(buildNumber());
  const bool appChanged = cubexxPatch::firstLine(buildFile) != now;
  std::ofstream(buildFile) << now << "\n";
  if (appChanged && cubexxPatchNew(a)) cubexxPatchAsk(a, {});
}
#else
void cubexxPatchPrompt(App &) {}
bool cubexxPatchNew(App &) { return false; }
void cubexxPatchAsk(App &, std::function<void()> then) { if (then) then(); }
#endif

std::vector<Row> projectRows(App &a) {
  std::vector<Row> rows;
  Project &p = a.p;
  rows.push_back({p.name, "", 2});
  Row bpm{"Tempo", fmt("%.0f BPM", p.bpm)};
  bpm.icon = "metronome";
  bpm.adjust = [&a](int d) { a.edit([&](Project &q) { q.bpm = std::clamp(std::round(q.bpm) + d, 40.0, 300.0); }, "bpm"); };
  rows.push_back(bpm);
  Row met{"Metronome", p.metronome ? "On" : "Off", 3};
  met.icon = "metronome-tick";
  met.adjust = [&a](int) { a.edit([](Project &q) { q.metronome = !q.metronome; }); };
  rows.push_back(met);
  Row qz{"Snap recorded notes to 1/16", p.quantizeRecording ? "On" : "Off", 3};
  qz.icon = "magnet";
  qz.adjust = [&a](int) { a.edit([](Project &q) { q.quantizeRecording = !q.quantizeRecording; }); };
  rows.push_back(qz);
  static const char *CI[3] = {"Off", "1 bar", "2 bars"};
  Row ci{"Count-in before recording", CI[std::clamp(p.countIn, 0, 2)]};
  ci.icon = "timer-outline";
  ci.adjust = [&a](int d) { a.edit([&](Project &q) { q.countIn = (std::clamp(q.countIn, 0, 2) + (d < 0 ? 2 : 1)) % 3; }); };
  ci.press = [f = ci.adjust] { f(1); };
  rows.push_back(ci);

  rows.push_back({"Files (saved automatically)", "", 2});
  Row sv{"Save now", baseName(a.projectFile.empty() ? "not saved yet" : a.projectFile), 1};
  sv.icon = "content-save";
  sv.press = [&a] { a.save(); a.say("Saved"); };
  rows.push_back(sv);
  Row op{"Open a project…", "", 1};
  op.icon = "folder-open";
  op.press = [&a] {
    std::vector<MenuItem> items;
    for (auto &f : a.projectFiles())
      items.push_back({baseName(f).substr(0, baseName(f).size() - 5), [&a, f] {
                         if (a.dirty) a.save();
                         if (a.load(f)) a.say("Opened " + a.p.name);
                         else a.say("Can't open that file");
                       },
                       f == a.projectFile ? "check" : "file-music"});
    if (items.empty()) return a.say("No saved projects yet");
    a.openMenu("Open", items);
  };
  rows.push_back(op);
  auto freshName = [&a] {
    int n = (int)a.projectFiles().size() + 1;
    for (;; n++) {
      const std::string name = "Project " + std::to_string(n);
      bool used = false;
      for (auto &f : a.projectFiles())
        if (baseName(f) == name + ".json") used = true;
      if (!used) return name;
    }
  };
  Row nw{"New project…", "", 1};
  nw.icon = "file-plus";
  nw.press = [&a, freshName] {
    a.openMenu("New project", {{"Empty (one drum track)", [&a, freshName] {
                                  if (a.dirty) a.save();
                                  Project q;
                                  q.name = freshName();
                                  q.tracks.push_back(newTrack(q, TrackType::Drum));
                                  Pattern x = newPattern(q, nullptr);
                                  q.patterns.push_back(x);
                                  q.activePattern = x.id;
                                  q.song.push_back({x.id, 1});
                                  a.audio.stop();
                                  a.p = q, a.projectFile.clear(), a.undo.clear(), a.redo.clear(), a.track = 0;
                                  a.audio.sync(a.p);
                                  a.save();
                                }, "file-outline"},
                               {"Starter beat", [&a, freshName] {
                                  if (a.dirty) a.save();
                                  Project q = initialProject();
                                  q.name = freshName();
                                  a.audio.stop();
                                  a.p = q, a.projectFile.clear(), a.undo.clear(), a.redo.clear(), a.track = 0;
                                  a.audio.sync(a.p);
                                  a.save();
                                }, "music"}});
  };
  rows.push_back(nw);
  Row cp{"Save a copy", "", 1};
  cp.icon = "content-copy";
  cp.press = [&a, freshName] {
    a.p.name = freshName();
    a.projectFile.clear();
    a.save();
    a.say("Saved as " + a.p.name);
  };
  rows.push_back(cp);
  Row del{"Delete this project…", "", 1};
  del.icon = "delete";
  del.tint = C::rec;
  del.press = [&a] {
    a.openMenu("Delete " + a.p.name + "?", {{"Keep it", [] {}, "close"},
                                            {"Delete", [&a] {
                                               if (!a.projectFile.empty()) std::remove(a.projectFile.c_str());
                                               a.projectFile.clear();
                                               a.p = initialProject();
                                               a.p.name = "Untitled";
                                               a.undo.clear(), a.redo.clear(), a.track = 0;
                                               a.audio.sync(a.p);
                                               a.dirty = false;
                                               a.say("Deleted");
                                             }, "delete"}});
  };
  rows.push_back(del);

  rows.push_back({"MIDI keyboard", "", 2});
  {
    const auto devs = a.midiDevices ? a.midiDevices() : std::vector<std::string>();
    std::string list;
    for (auto &d : devs) list += (list.empty() ? "" : ", ") + d;
    Row md{"Connected", devs.empty() ? "None (plug it into USB-C)" : list, 1};
    md.icon = "piano";
    if (!devs.empty()) md.tint = C::good;
    md.press = [&a] {
      a.openMenu("MIDI keyboard", {{"Keys play the selected track", [] {}, "piano"},
                                   {"Pads (channel 10) play the drum / sampler track", [] {}, "grid"},
                                   {"Mod wheel: DJ filter", [] {}, "tune-vertical"},
                                   {"Knobs 1-4: volume, pan, filter, resonance", [] {}, "knob"},
                                   {"Knobs 5-8: delay, reverb, master, tempo", [] {}, "knob"},
                                   {"MPK SHIFT + knobs: arpeggiator", [] {}, "knob"},
                                   {"Hold BANK <: pad shortcuts (wheel: bank)", [] {}, "grid"},
                                   {"Hold BANK >: knob banks (wheel: bank)", [] {}, "knob"},
                                   {"BANK < + TAP TEMPO: quick menu", [] {}, "menu"},
                                   {"BANK < + BANK >: this page's menu", [] {}, "menu"},
                                   {"Wheel: move, press: choose", [] {}, "rotate-right"},
                                   {"PLAY / REC: play, arm and record", [] {}, "record"},
                                   {"Sustain pedal holds notes", [] {}, "music-note"}});
    };
    rows.push_back(md);
    Row ml{"Last message", a.midiLast && !a.midiLast().empty() ? a.midiLast() : "—", 1};
    ml.icon = "music-note";
    rows.push_back(ml);
  }

  {
    // Bluetooth MIDI keyboards (LUMI Keys and the like): only when asked, then saved.
    const auto bl = bleList();
    std::string on, kept;
    for (auto &d : bl) {
      if (d.connected) on += (on.empty() ? "" : ", ") + d.name;
      else if (d.saved) kept += (kept.empty() ? "" : ", ") + d.name;
    }
    const int st = bleState();
    Row bt{"Bluetooth MIDI", st == BLE_SEARCHING ? "Searching nearby…" : !on.empty() ? on : !kept.empty() ? kept + " (connects when on)" : "Search nearby keyboards", 1};
    bt.icon = st == BLE_SEARCHING ? "magnify" : !on.empty() ? "bluetooth-connect" : "bluetooth";
    if (!on.empty()) bt.tint = C::good;
    bt.press = [&a] { bleMenu(a); };
    rows.push_back(bt);
  }

#ifndef __ANDROID__
  // RG CubeXX only: the USB patch (USB host while charging + SELECT + M mode menu), shipped in
  // cubexx-usb/ next to the app and installed only when you choose it here.
  if (cubexxPatch::onCubeXX()) {
    rows.push_back({"CubeXX USB patch", "", 2});
    const std::string st = cubexxPatch::status();
    Row cx{"USB host while charging", st, 1};
    cx.icon = "usb";
    if (st.rfind("Installed", 0) == 0) cx.tint = C::good;
    cx.press = [&a] {
      const bool have = cubexxPatch::available(a), inst = cubexxPatch::installed();
      std::vector<MenuItem> items;
      if (have)
        items.push_back({inst ? "Reinstall / update the patch" : "Install the patch", [&a] { a.say(cubexxPatch::run(a, "install.sh")); }, "download"});
      else
        items.push_back({"Not in this package (cubexx-usb folder missing)", [] {}, "alert-circle-outline"});
      if (inst) items.push_back({"Uninstall (USB back to stock)", [&a] { a.say(cubexxPatch::run(a, "uninstall.sh")); }, "delete"});
      items.push_back({"USB host (MIDI keyboard) while charging", [] {}, "information-outline"});
      items.push_back({"SELECT + M: USB mode menu", [] {}, "menu"});
      items.push_back({"Kernel module, starts at boot", [] {}, "chip"});
      a.openMenu("CubeXX USB patch", items);
    };
    rows.push_back(cx);
  }
#endif

  rows.push_back({"Updates", "", 2});
  const std::string &us = a.upd.status;
  Row up{"Check for updates", us.empty() ? "Build " + std::to_string(buildNumber()) : us == "Up to date" ? "Build " + std::to_string(buildNumber()) + " · up to date" : us, 1};
  up.icon = "update";
  if (us == "Up to date" || us.rfind("Installed", 0) == 0) up.tint = C::good;
  else if (us.find("available") != std::string::npos || us.find("…") != std::string::npos) up.tint = C::accent;
  else if (us.rfind("Can't", 0) == 0 || us.rfind("Update failed", 0) == 0) up.tint = C::rec;
  up.press = [&a] { checkUpdate(a, false); };
  rows.push_back(up);

  rows.push_back({"Display", "", 2});
  static const int SIZES[] = {720, 600, 540, 480};
  static const char *SIZE_NAMES[] = {"Small", "Medium", "Large", "Extra large"};
  int si = 0;
  for (int i = 0; i < 4; i++)
    if (a.uiH == SIZES[i]) si = i;
  Row sz{"Screen size", SIZE_NAMES[si]};
  sz.icon = "magnify-plus-outline";
  sz.adjust = [&a, si](int d) {
    a.uiH = SIZES[(si + (d < 0 ? 3 : 1)) % 4];
    std::ofstream(a.root + "/conf/ui_height.txt") << a.uiH;
  };
  sz.press = [f = sz.adjust] { f(1); };
  rows.push_back(sz);
  rows.push_back({"Controls", "", 2});
  Row sw{"Swap A/B and X/Y", a.swapAB ? "On" : "Off", 3};
  sw.icon = "swap-horizontal";
  sw.adjust = [&a](int) { a.swapAB = !a.swapAB; a.say(a.swapAB ? "A/B and X/Y swapped" : "A/B and X/Y not swapped"); };
  rows.push_back(sw);
  rows.push_back({"Stick lights", "", 2});
  const bool leds = a.ledsFound;
  auto noLeds = [&a] { a.say("No stick lights on this device"); };
  Row lo{leds ? "Lights follow the music" : "Lights (not found on this device)", leds && a.ledsOn ? "On" : "Off", 3};
  lo.icon = leds ? "led-on" : "led-off";
  lo.off = !leds;
  if (leds) lo.adjust = [&a](int) { a.ledsOn = !a.ledsOn; a.say(a.ledsOn ? "Lights on" : "Lights off"); };
  else lo.press = noLeds;
  rows.push_back(lo);
  Row lb{"Light brightness", pct(a.ledBright)};
  lb.icon = "brightness-6";
  lb.meter = a.ledBright;
  lb.off = !leds || !a.ledsOn;
  if (leds) lb.adjust = [&a](int d) { a.ledBright = std::clamp(a.ledBright + (d > 0 ? 0.05f : -0.05f) * (std::abs(d) >= 10 ? 4 : 1), 0.05f, 1.0f); };
  rows.push_back(lb);
  Row lt{"Test the lights", "", 1};
  lt.icon = "lightbulb-on-outline";
  lt.off = !leds;
  if (!leds) lt.press = noLeds;
  else lt.press = [&a] {
    a.ledTest = true;
    a.ledTestStart = SDL_GetTicks();
    a.say("Red, green, blue, white, then each light in turn");
  };
  rows.push_back(lt);
  Row help{"Buttons…", "", 1};
  help.icon = "gamepad-variant";
  help.press = [&a] {
    a.openMenu("Buttons", {{"L1 / R1: previous / next page", [] {}, ""},
                           {"Left stick: big moves (Pads: velocity, track)", [] {}, ""},
                           {"Right stick: DJ filter on the track (let go: back)", [] {}, ""},
                           {"L3 (press the left stick): record", [] {}, ""},
                           {"R3 (press the right stick): tap tempo", [] {}, ""},
                           {"START: play / stop", [] {}, ""},
                           {"SELECT + B: stop, back to the start", [] {}, ""},
                           {"SELECT + X: record", [] {}, ""},
                           {"SELECT + L1 / R1: undo / redo", [] {}, ""},
                           {"SELECT + ←/→: previous / next track", [] {}, ""},
                           {"SELECT + ↑/↓: previous / next pattern", [] {}, ""},
                           {"SELECT + L2 / R2: tempo down / up", [] {}, ""},
                           {"SELECT + Y: metronome", [] {}, ""},
                           {"SELECT + L3: show / fold all bars of the track", [] {}, ""},
                           {"SELECT + A: check for updates", [] {}, ""},
                           {"MENU: quick menu (save, undo, quit…)", [] {}, ""}});
  };
  rows.push_back(help);
  Row q{"Save and quit", "", 1};
  q.icon = "exit-to-app";
  q.press = [&a] { a.quit = true; };
  rows.push_back(q);
  return rows;
}

// ---------------------------------------------------------------- Bluetooth MIDI menus
void bleMenu(App &a) {
  std::vector<MenuItem> items;
  items.push_back({"Search nearby (10 s)", [&a] {
                     bleSearch();
                     a.bleWaiting = true;
                     a.say("Searching for Bluetooth MIDI keyboards…");
                   }, "magnify"});
  for (auto &d : bleList()) {
    if (!d.saved && !d.connected) continue;
    const std::string addr = d.addr, name = d.name;
    items.push_back({"Forget " + name + (d.connected ? " (connected)" : " (saved)"), [&a, addr, name] {
                       bleForget(addr);
                       a.say("Forgot " + name);
                     }, "link-off"});
  }
  a.openMenu("Bluetooth MIDI", items);
}

void blePoll(App &a) {
  if (!a.bleWaiting) return;
  const int st = bleState();
  if (st == BLE_SEARCHING) return;
  a.bleWaiting = false;
  if (st == BLE_OFF) { a.say("Bluetooth is off: turn it on, then search again"); return; }
  if (st == BLE_DENIED) { a.say("Groovebox needs the Nearby devices permission"); return; }
  if (st == BLE_NONE) { a.say("No Bluetooth on this device"); return; }
  std::vector<MenuItem> items;
  for (auto &d : bleList()) {
    const std::string addr = d.addr, name = d.name;
    if (d.connected) {
      items.push_back({name + ": connected", [] {}, "bluetooth-connect"});
    } else {
      items.push_back({"Connect " + name, [&a, addr, name] {
                         bleConnect(addr);
                         a.say("Connecting to " + name + "…");
                       }, "bluetooth"});
    }
  }
  if (items.empty()) items.push_back({"None found: switch the keyboard on, then search again", [] {}, "bluetooth-off"});
  items.push_back({"Search again", [&a] {
                     bleSearch();
                     a.bleWaiting = true;
                   }, "refresh"});
  a.openMenu("Nearby Bluetooth MIDI", items);
}
