#include "gfx.h"

#include <cmath>
#include <fstream>
#include <list>
#include <map>
#include <unordered_map>
#include <vector>

#include "third_party/json.hpp"
#define STB_TRUETYPE_IMPLEMENTATION
#include "third_party/stb_truetype.h"

Color hex(const std::string &h, Uint8 a) {
  unsigned v = 0;
  if (h.size() >= 7) v = (unsigned)std::stoul(h.substr(1, 6), nullptr, 16);
  return {Uint8(v >> 16), Uint8(v >> 8), Uint8(v), a};
}
Color mix(Color a, Color b, float t) {
  auto m = [&](Uint8 x, Uint8 y) { return Uint8(x + (y - x) * t); };
  return {m(a.r, b.r), m(a.g, b.g), m(a.b, b.b), m(a.a, b.a)};
}
Color alpha(Color c, Uint8 a) { return {c.r, c.g, c.b, a}; }

namespace C {
Color bg = hex("#0d0e12"), panel = hex("#17191f"), raised = hex("#23262e"), line = hex("#2f323b"), text = hex("#f4f5f8"),
      dim = hex("#8a8f9c"), accent = hex("#ff6a3d"), accentDim = hex("#4a2418"), rec = hex("#ff3b30"), good = hex("#4cd964"),
      white = hex("#ffffff"), black = hex("#000000"), keyWhite = hex("#e9e9ee"), keyBlack = hex("#1e1e23");
Color head = hex("#ffffff");
Color bar = hex("#17191f"), barText = hex("#f4f5f8"), barDim = hex("#8a8f9c");
static bool light = false;
static int style = -1;  // a signature look (GB_STYLE), instead of following dark / light
bool isLight() { return light; }
int styleId() { return style; }
static void applyStyle(int s) {
  style = s;
  switch (s) {
    case 1:  // MIDNIGHT: deep indigo, electric magenta accent, cyan for "good"
      light = false;
      bg = hex("#0f1024"), panel = hex("#181a38"), raised = hex("#242752"), line = hex("#323670"), text = hex("#eef0ff");
      dim = hex("#8d92c4"), accent = hex("#ff3d9a"), accentDim = hex("#4a1638"), good = hex("#35e0d0"), rec = hex("#ff4d5e");
      keyWhite = hex("#e6e8ff"), keyBlack = hex("#14152c"), head = hex("#ffffff");
      bar = hex("#0b0c1c"), barText = hex("#eef0ff"), barDim = hex("#7d83bd");
      break;
    case 2:  // HARDWARE: warm grey device body, ink text, signal orange, a black LCD bar
      light = true;
      bg = hex("#d8d4cc"), panel = hex("#e9e5dd"), raised = hex("#f6f3ec"), line = hex("#bfb9ae"), text = hex("#1b1a18");
      dim = hex("#6f6a61"), accent = hex("#ff5a1f"), accentDim = hex("#f6c9b3"), good = hex("#1f9d6b"), rec = hex("#e8321e");
      keyWhite = hex("#fbfaf6"), keyBlack = hex("#26241f"), head = hex("#1b1a18");
      bar = hex("#1a1916"), barText = hex("#ffb347"), barDim = hex("#8a7a5c");
      break;
    case 3:  // ANALOG: espresso wood, cream text, brass accent
      light = false;
      bg = hex("#17110d"), panel = hex("#241b15"), raised = hex("#32261d"), line = hex("#46362a"), text = hex("#f4e7d2");
      dim = hex("#a8937a"), accent = hex("#e8a33d"), accentDim = hex("#4a3215"), good = hex("#9cc26b"), rec = hex("#e0533d");
      keyWhite = hex("#f4e7d2"), keyBlack = hex("#1d1510"), head = hex("#f4e7d2");
      bar = hex("#100b08"), barText = hex("#f4e7d2"), barDim = hex("#a8937a");
      break;
  }
}
void setLight(bool on) {
  if (style < 0) {
    // The Hardware look is Groovebox's own (GB_STYLE=0 brings back dark / light, 1 / 3 others).
    const char *s = std::getenv("GB_STYLE");
    applyStyle(s ? std::atoi(s) : 2);
    if (style > 0) return;
    style = 0;
  }
  if (style > 0) return;  // a signature look stays as it is
  if (on == light) return;
  light = on;
  bar = on ? hex("#ffffff") : hex("#17191f"), barText = on ? hex("#14161b") : hex("#f4f5f8"), barDim = on ? hex("#6b7180") : hex("#8a8f9c");
  if (on) {
    bg = hex("#eef0f4"), panel = hex("#ffffff"), raised = hex("#e6e9ef"), line = hex("#d5d9e1"), text = hex("#14161b");
    dim = hex("#6b7180"), accentDim = hex("#ffe0d5"), keyWhite = hex("#ffffff"), keyBlack = hex("#2a2a31"), head = hex("#16161a");
  } else {
    bg = hex("#0d0e12"), panel = hex("#17191f"), raised = hex("#23262e"), line = hex("#2f323b"), text = hex("#f4f5f8");
    dim = hex("#8a8f9c"), accentDim = hex("#4a2418"), keyWhite = hex("#e9e9ee"), keyBlack = hex("#1e1e23"), head = hex("#ffffff");
  }
}
}

namespace gfx {
namespace {
SDL_Renderer *R = nullptr;
std::string dir;
// Fonts are rasterised with stb_truetype (no SDL_ttf / FreeType needed on the device).
struct Font {
  std::vector<unsigned char> data;
  stbtt_fontinfo info{};
  bool ok = false;
};
Font regular, bold, icons;
struct Sized { Font *f; float scale; int ascent, height; };
bool loadFont(Font &f, const std::string &path) {
  std::ifstream in(path, std::ios::binary);
  f.data.assign(std::istreambuf_iterator<char>(in), {});
  f.ok = !f.data.empty() && stbtt_InitFont(&f.info, f.data.data(), stbtt_GetFontOffsetForIndex(f.data.data(), 0));
  return f.ok;
}
Sized sized(Font &f, int px) {
  Sized s{&f, stbtt_ScaleForMappingEmToPixels(&f.info, (float)px), 0, 0};
  int a, d, g;
  stbtt_GetFontVMetrics(&f.info, &a, &d, &g);
  s.ascent = (int)std::ceil(a * s.scale);
  s.height = s.ascent + (int)std::ceil(-d * s.scale);
  return s;
}
std::vector<int> codepoints(const std::string &u) {
  std::vector<int> out;
  for (size_t i = 0; i < u.size();) {
    unsigned char c = u[i];
    int cp, n;
    if (c < 0x80) cp = c, n = 1;
    else if ((c >> 5) == 6) cp = c & 0x1F, n = 2;
    else if ((c >> 4) == 14) cp = c & 0x0F, n = 3;
    else cp = c & 0x07, n = 4;
    for (int k = 1; k < n && i + k < u.size(); k++) cp = (cp << 6) | (u[i + k] & 0x3F);
    out.push_back(cp);
    i += n;
  }
  return out;
}
int measure(const Sized &s, const std::vector<int> &cps) {
  float x = 0;
  for (size_t i = 0; i < cps.size(); i++) {
    int adv, lsb;
    stbtt_GetCodepointHMetrics(&s.f->info, cps[i], &adv, &lsb);
    x += adv * s.scale;
    if (i + 1 < cps.size()) x += stbtt_GetCodepointKernAdvance(&s.f->info, cps[i], cps[i + 1]) * s.scale;
  }
  return (int)std::ceil(x);
}
SDL_Surface *render(const Sized &s, const std::vector<int> &cps) {
  const int w = std::max(1, measure(s, cps) + 2), h = std::max(1, s.height);
  std::vector<unsigned char> cov(size_t(w) * h, 0);
  float x = 0;
  for (size_t i = 0; i < cps.size(); i++) {
    int adv, lsb, x0, y0, x1, y1;
    stbtt_GetCodepointHMetrics(&s.f->info, cps[i], &adv, &lsb);
    const float fx = x - std::floor(x);
    stbtt_GetCodepointBitmapBoxSubpixel(&s.f->info, cps[i], s.scale, s.scale, fx, 0, &x0, &y0, &x1, &y1);
    const int gw = x1 - x0, gh = y1 - y0;
    if (gw > 0 && gh > 0) {
      std::vector<unsigned char> g(size_t(gw) * gh);
      stbtt_MakeCodepointBitmapSubpixel(&s.f->info, g.data(), gw, gh, gw, s.scale, s.scale, fx, 0, cps[i]);
      const int ox = (int)std::floor(x) + x0, oy = s.ascent + y0;
      for (int yy = 0; yy < gh; yy++)
        for (int xx = 0; xx < gw; xx++) {
          const int px = ox + xx, py = oy + yy;
          if (px < 0 || py < 0 || px >= w || py >= h) continue;
          unsigned char &d = cov[size_t(py) * w + px];
          d = (unsigned char)std::min(255, d + g[size_t(yy) * gw + xx]);
        }
    }
    x += adv * s.scale;
    if (i + 1 < cps.size()) x += stbtt_GetCodepointKernAdvance(&s.f->info, cps[i], cps[i + 1]) * s.scale;
  }
  SDL_Surface *surf = SDL_CreateRGBSurfaceWithFormat(0, w, h, 32, SDL_PIXELFORMAT_ARGB8888);
  if (!surf) return nullptr;
  for (int yy = 0; yy < h; yy++) {
    Uint32 *row = (Uint32 *)((Uint8 *)surf->pixels + yy * surf->pitch);
    for (int xx = 0; xx < w; xx++) row[xx] = (Uint32(cov[size_t(yy) * w + xx]) << 24) | 0x00FFFFFF;
  }
  return surf;
}
std::unordered_map<std::string, int> glyphs;

struct Tex { SDL_Texture *t; float w, h; };  // w, h in layout pixels
// Screen pixels per layout pixel: text is drawn at the screen's real resolution (sharp on phones).
float pixelScale = 1;
// Text textures are cached: re-rendering text every frame is slow on handheld GPUs.
std::list<std::pair<std::string, Tex>> lru;
std::unordered_map<std::string, std::list<std::pair<std::string, Tex>>::iterator> cache;

Tex get(const std::string &key, Font &font, int px, const std::string &utf8) {
  auto it = cache.find(key);
  if (it != cache.end()) {
    lru.splice(lru.begin(), lru, it->second);
    return it->second->second;
  }
  Tex t{nullptr, 0, 0};
  if (font.ok && !utf8.empty()) {
    SDL_Surface *s = render(sized(font, (int)std::lround(px * pixelScale)), codepoints(utf8));
    if (s) {
      t.t = SDL_CreateTextureFromSurface(R, s);
      t.w = s->w / pixelScale, t.h = s->h / pixelScale;
      SDL_FreeSurface(s);
    }
  }
  lru.emplace_front(key, t);
  cache[key] = lru.begin();
  if (lru.size() > 700) {
    auto &last = lru.back();
    if (last.second.t) SDL_DestroyTexture(last.second.t);
    cache.erase(last.first);
    lru.pop_back();
  }
  return t;
}

std::string utf8(int cp) {
  std::string s;
  if (cp < 0x80) s += char(cp);
  else if (cp < 0x800) s += char(0xC0 | (cp >> 6)), s += char(0x80 | (cp & 0x3F));
  else if (cp < 0x10000) s += char(0xE0 | (cp >> 12)), s += char(0x80 | ((cp >> 6) & 0x3F)), s += char(0x80 | (cp & 0x3F));
  else s += char(0xF0 | (cp >> 18)), s += char(0x80 | ((cp >> 12) & 0x3F)), s += char(0x80 | ((cp >> 6) & 0x3F)), s += char(0x80 | (cp & 0x3F));
  return s;
}
void color(Color c) { SDL_SetRenderDrawColor(R, c.r, c.g, c.b, c.a); }
}  // namespace

bool init(SDL_Renderer *r, const std::string &assets) {
  R = r;
  dir = assets;
  loadFont(regular, dir + "/inter_semibold.ttf");
  loadFont(bold, dir + "/inter_bold.ttf");
  loadFont(icons, dir + "/MaterialCommunityIcons.ttf");
  SDL_SetRenderDrawBlendMode(R, SDL_BLENDMODE_BLEND);
  std::ifstream f(dir + "/MaterialCommunityIcons.json");
  if (f) {
    auto j = nlohmann::json::parse(f, nullptr, false);
    if (j.is_object())
      for (auto &kv : j.items()) glyphs[kv.key()] = kv.value().get<int>();
  }
  return regular.ok && bold.ok;
}

void quit() {
  for (auto &e : lru)
    if (e.second.t) SDL_DestroyTexture(e.second.t);
  lru.clear(), cache.clear();
}

SDL_Renderer *renderer() { return R; }

void rect(int x, int y, int w, int h, Color c) {
  if (w <= 0 || h <= 0) return;
  color(c);
  SDL_Rect r{x, y, w, h};
  SDL_RenderFillRect(R, &r);
}
void frame(int x, int y, int w, int h, Color c, int t) {
  rect(x, y, w, t, c), rect(x, y + h - t, w, t, c), rect(x, y + t, t, h - 2 * t, c), rect(x + w - t, y + t, t, h - 2 * t, c);
}
void line(int x1, int y1, int x2, int y2, Color c) {
  color(c);
  SDL_RenderDrawLine(R, x1, y1, x2, y2);
}

// Rounded rectangle as a triangle fan (corners as quarter circles).
void round(int x, int y, int w, int h, int r, Color c) {
  if (w <= 0 || h <= 0) return;
  r = std::max(0, std::min({r, w / 2, h / 2}));
  if (r < 2) return rect(x, y, w, h, c);
  std::vector<SDL_FPoint> pts;
  const int seg = r > 10 ? 6 : 4;
  const float cx[4] = {float(x + w - r), float(x + r), float(x + r), float(x + w - r)};
  const float cy[4] = {float(y + r), float(y + r), float(y + h - r), float(y + h - r)};
  for (int q = 0; q < 4; q++)
    for (int i = 0; i <= seg; i++) {
      const float a = (q * 90 + 90.0f * i / seg) * 3.14159265f / 180;
      pts.push_back({cx[q] + r * std::cos(a), cy[q] - r * std::sin(a)});
    }
  std::vector<SDL_Vertex> v;
  const SDL_Color sc{c.r, c.g, c.b, c.a};
  const SDL_FPoint mid{x + w / 2.0f, y + h / 2.0f};
  for (size_t i = 0; i < pts.size(); i++) {
    const SDL_FPoint a = pts[i], b = pts[(i + 1) % pts.size()];
    v.push_back({mid, sc, {0, 0}}), v.push_back({a, sc, {0, 0}}), v.push_back({b, sc, {0, 0}});
  }
  SDL_RenderGeometry(R, nullptr, v.data(), (int)v.size(), nullptr, 0);
}
// A rounded rect shaded top to bottom (vertex colours by height).
void roundGrad(int x, int y, int w, int h, int r, Color top, Color bottom) {
  if (w <= 0 || h <= 0) return;
  r = std::max(0, std::min({r, w / 2, h / 2}));
  std::vector<SDL_FPoint> pts;
  const int seg = r > 10 ? 6 : 4;
  if (r < 2) {
    pts = {{float(x + w), float(y)}, {float(x), float(y)}, {float(x), float(y + h)}, {float(x + w), float(y + h)}};
  } else {
    const float cx[4] = {float(x + w - r), float(x + r), float(x + r), float(x + w - r)};
    const float cy[4] = {float(y + r), float(y + r), float(y + h - r), float(y + h - r)};
    for (int q = 0; q < 4; q++)
      for (int i = 0; i <= seg; i++) {
        const float a = (q * 90 + 90.0f * i / seg) * 3.14159265f / 180;
        pts.push_back({cx[q] + r * std::cos(a), cy[q] - r * std::sin(a)});
      }
  }
  auto col = [&](float py) {
    const Color c = mix(top, bottom, std::clamp((py - y) / float(h), 0.0f, 1.0f));
    return SDL_Color{c.r, c.g, c.b, c.a};
  };
  std::vector<SDL_Vertex> v;
  const SDL_FPoint mid{x + w / 2.0f, y + h / 2.0f};
  for (size_t i = 0; i < pts.size(); i++) {
    const SDL_FPoint a = pts[i], b = pts[(i + 1) % pts.size()];
    v.push_back({mid, col(mid.y), {0, 0}}), v.push_back({a, col(a.y), {0, 0}}), v.push_back({b, col(b.y), {0, 0}});
  }
  SDL_RenderGeometry(R, nullptr, v.data(), (int)v.size(), nullptr, 0);
}
// A soft halo around a rounded rect: rings fading out (glows, focus).
void glow(int x, int y, int w, int h, int r, Color c, int spread) {
  for (int i = spread; i >= 1; i--) {
    const float t = 1.0f - float(i) / (spread + 1);
    roundFrame(x - i, y - i, w + 2 * i, h + 2 * i, r + i, alpha(c, Uint8(c.a * t * t * 0.55f)), 1);
  }
}
// A drop shadow under a card (darker on dark, lighter touch on the light theme).
void shadow(int x, int y, int w, int h, int r, int depth) {
  const Uint8 base = C::isLight() ? 14 : 60;
  for (int i = depth; i >= 1; i--) round(x - i / 2, y + i, w + i, h, r + i / 2, Color{0, 0, 0, Uint8(base / (i + 1))});
}
void card(int x, int y, int w, int h, int r, Color c) {
  const bool lt = C::isLight();
  roundGrad(x, y, w, h, r, mix(c, C::white, lt ? 0.10f : 0.07f), mix(c, C::black, lt ? 0.04f : 0.10f));
  if (w > 2 * r + 4 && h > 6) rect(x + r, y, w - 2 * r, 1, alpha(C::white, lt ? 160 : 26));
}
void roundFrame(int x, int y, int w, int h, int r, Color c, int t) {
  // Outline: an outer rounded rect with the inside redrawn is not possible without the
  // background, so draw 4 bands plus corner arcs as thin rounded strokes.
  r = std::max(0, std::min({r, w / 2, h / 2}));
  rect(x + r, y, w - 2 * r, t, c), rect(x + r, y + h - t, w - 2 * r, t, c);
  rect(x, y + r, t, h - 2 * r, c), rect(x + w - t, y + r, t, h - 2 * r, c);
  color(c);
  const float cx[4] = {float(x + w - r), float(x + r), float(x + r), float(x + w - r)};
  const float cy[4] = {float(y + r), float(y + r), float(y + h - r), float(y + h - r)};
  for (int q = 0; q < 4; q++)
    for (int k = 0; k < t; k++)
      for (int i = 0; i <= 12; i++) {
        const float a0 = (q * 90 + 90.0f * i / 12) * 3.14159265f / 180, a1 = (q * 90 + 90.0f * (i + 1) / 12) * 3.14159265f / 180;
        const float rr = r - k - 0.5f;
        if (i < 12) SDL_RenderDrawLineF(R, cx[q] + rr * std::cos(a0), cy[q] - rr * std::sin(a0), cx[q] + rr * std::cos(a1), cy[q] - rr * std::sin(a1));
      }
}

int textWidth(const std::string &s, int size, bool bold) {
  Font &f = bold ? gfx::bold : regular;
  if (!f.ok) return 0;
  return measure(sized(f, size), codepoints(s));
}

int text(int x, int y, const std::string &s0, int size, Color c, Align a, bool bold, int maxW) {
  std::string s = s0;
  if (maxW > 0 && textWidth(s, size, bold) > maxW) {
    while (!s.empty() && textWidth(s + "…", size, bold) > maxW) {
      do s.pop_back(); while (!s.empty() && (s.back() & 0xC0) == 0x80);
      if (!s.empty() && (unsigned char)s.back() >= 0xC0) s.pop_back();
    }
    s += "…";
  }
  Tex t = get("t" + std::to_string(size) + (bold ? "b" : "") + s, bold ? gfx::bold : regular, size, s);
  if (!t.t) return 0;
  const float dx = a == TCenter ? x - t.w / 2 : a == TRight ? x - t.w : x;
  SDL_SetTextureColorMod(t.t, c.r, c.g, c.b);
  SDL_SetTextureAlphaMod(t.t, c.a);
  SDL_FRect dst{dx, y - t.h / 2, t.w, t.h};  // y = vertical centre
  SDL_RenderCopyF(R, t.t, nullptr, &dst);
  return (int)std::ceil(t.w);
}

void icon(const std::string &name, int cx, int cy, int size, Color c) {
  auto it = glyphs.find(name);
  if (it == glyphs.end()) return;
  Tex t = get("i" + std::to_string(size) + name, icons, size, utf8(it->second));
  if (!t.t) return;
  SDL_SetTextureColorMod(t.t, c.r, c.g, c.b);
  SDL_SetTextureAlphaMod(t.t, c.a);
  SDL_FRect dst{cx - t.w / 2, cy - t.h / 2, t.w, t.h};
  SDL_RenderCopyF(R, t.t, nullptr, &dst);
}

void setPixelScale(float s) {
  if (s <= 0 || std::fabs(s - pixelScale) < 0.01f) return;
  pixelScale = s;
  quit();  // re-render text at the new size
}

void clip(int x, int y, int w, int h) {
  SDL_Rect r{x, y, w, h};
  SDL_RenderSetClipRect(R, &r);
}
void noClip() { SDL_RenderSetClipRect(R, nullptr); }
}  // namespace gfx
