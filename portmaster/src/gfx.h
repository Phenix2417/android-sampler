#pragma once
// Drawing: rectangles, rounded rectangles, text and icons (Material Design Icons, like the phone app).
#include <SDL.h>

#include <string>

struct Color { Uint8 r, g, b, a = 255; };
Color hex(const std::string &h, Uint8 a = 255);
Color mix(Color a, Color b, float t);
Color alpha(Color c, Uint8 a);

namespace C {
extern Color bg, panel, raised, line, text, dim, accent, accentDim, rec, good, white, black, keyWhite, keyBlack;
extern Color head;  // the playhead / markers: white on dark, near-black on light
extern Color bar, barText, barDim;  // the top bar (an LCD in the Hardware look)
int styleId();
void setLight(bool light);  // light or dark theme
bool isLight();
}

enum Align { TLeft, TCenter, TRight };

namespace gfx {
bool init(SDL_Renderer *r, const std::string &assets);
void quit();
SDL_Renderer *renderer();
void rect(int x, int y, int w, int h, Color c);
void frame(int x, int y, int w, int h, Color c, int t = 1);
void round(int x, int y, int w, int h, int r, Color c);
void roundFrame(int x, int y, int w, int h, int r, Color c, int t = 2);
void roundGrad(int x, int y, int w, int h, int r, Color top, Color bottom);
void glow(int x, int y, int w, int h, int r, Color c, int spread = 6);
void shadow(int x, int y, int w, int h, int r, int depth = 4);
// A surface: lit from above (lighter top), a hairline catch-light on its top edge.
void card(int x, int y, int w, int h, int r, Color c);
void line(int x1, int y1, int x2, int y2, Color c);
// Draws text; returns its width. size in px; bold uses Inter Bold.
int text(int x, int y, const std::string &s, int size, Color c, Align a = TLeft, bool bold = false, int maxW = 0);
int textWidth(const std::string &s, int size, bool bold = false);
void icon(const std::string &name, int cx, int cy, int size, Color c);
void setPixelScale(float screenPixelsPerLayoutPixel);  // sharp text on big screens
void clip(int x, int y, int w, int h);
void noClip();
}  // namespace gfx
