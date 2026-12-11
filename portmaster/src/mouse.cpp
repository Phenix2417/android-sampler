#include "mouse.h"

#include <cstdio>
#include <cstdlib>
#include <vector>

#include "app.h"
#include "gfx.h"

namespace mouse {
int x = -100, y = -100;

namespace {
struct Zone {
  int x, y, w, h;
  std::function<void(int)> down;
  std::function<void()> up;
  std::function<void(int)> wheel;
};
std::vector<Zone> drawing, live;  // being drawn this frame / hit-tested (the frame on screen)
std::function<void()> pendingUp;
bool shown = false;
unsigned movedAt = 0;

const Zone *hit() {
  for (auto it = live.rbegin(); it != live.rend(); ++it)
    if (x >= it->x && x < it->x + it->w && y >= it->y && y < it->y + it->h) return &*it;
  return nullptr;
}
}  // namespace

void zone(int zx, int zy, int w, int h, std::function<void(int)> down, std::function<void()> up, std::function<void(int)> wheel) {
  drawing.push_back({zx, zy, w, h, std::move(down), std::move(up), std::move(wheel)});
}

bool active() { return shown && !SDL_TICKS_PASSED(SDL_GetTicks(), movedAt + 5000); }
bool over(int zx, int zy, int w, int h) { return active() && x >= zx && x < zx + w && y >= zy && y < zy + h; }
void hide() { shown = false; }

void begin() {
  if (const char *t = std::getenv("GB_MOUSE")) {  // tests: a cursor at "x,y"
    std::sscanf(t, "%d,%d", &x, &y);
    shown = true, movedAt = SDL_GetTicks();
  }
  live.swap(drawing);
  drawing.clear();
}

void draw() {
  begin();
  if (!active()) return;
  // An arrow: dark outline, white fill (readable on both themes).
  for (int dx = -1; dx <= 1; dx++)
    for (int dy = -1; dy <= 1; dy++)
      if (dx || dy) gfx::icon("cursor-default", x + 9 + dx * 2, y + 12 + dy * 2, 26, C::black);
  gfx::icon("cursor-default", x + 9, y + 12, 26, C::white);
}

int event(const SDL_Event &e) {
  const bool touch = (e.type == SDL_MOUSEMOTION && e.motion.which == SDL_TOUCH_MOUSEID) ||
                     ((e.type == SDL_MOUSEBUTTONDOWN || e.type == SDL_MOUSEBUTTONUP) && e.button.which == SDL_TOUCH_MOUSEID);
  switch (e.type) {
    case SDL_MOUSEMOTION:
      x = e.motion.x, y = e.motion.y;
      if (!touch) shown = true, movedAt = SDL_GetTicks();
      return BTN_COUNT;
    case SDL_MOUSEBUTTONDOWN: {
      x = e.button.x, y = e.button.y;
      if (!touch) shown = true, movedAt = SDL_GetTicks();
      const int b = e.button.button == SDL_BUTTON_LEFT ? 1 : e.button.button == SDL_BUTTON_MIDDLE ? 2 : e.button.button == SDL_BUTTON_RIGHT ? 3 : 0;
      if (b == 3) return B;
      if (b == 2) return Y;
      if (const Zone *z = hit()) {
        auto down = z->down;
        pendingUp = z->up;
        if (down) down(b);
      }
      return BTN_COUNT;
    }
    case SDL_MOUSEBUTTONUP:
      if (e.button.button == SDL_BUTTON_LEFT && pendingUp) {
        auto up = pendingUp;
        pendingUp = nullptr;
        up();
      }
      return BTN_COUNT;
    case SDL_MOUSEWHEEL: {
      shown = true, movedAt = SDL_GetTicks();
      const int dy = e.wheel.y, dx = e.wheel.x;
      if (dy) {
        if (const Zone *z = hit())
          if (z->wheel) {
            auto w = z->wheel;
            w(dy > 0 ? 1 : -1);
            return BTN_COUNT;
          }
        return dy > 0 ? Up : Down;
      }
      if (dx) return dx > 0 ? Right : Left;
      return BTN_COUNT;
    }
  }
  return BTN_COUNT;
}
}  // namespace mouse
