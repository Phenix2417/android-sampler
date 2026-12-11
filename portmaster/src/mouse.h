#pragma once
// Mouse (a Bluetooth / USB mouse on the CubeXX): a cursor, click, scroll and drag.
// Pages register clickable zones while they draw; clicks go to the topmost zone under the cursor.
#include <functional>
#include <SDL.h>

namespace mouse {
extern int x, y;  // the cursor, in layout pixels

// Called while drawing. down(button): 1 left, 2 middle, 3 right; up: when that button is let go;
// wheel(dy): scroll up +1 / down -1 over the zone.
void zone(int x, int y, int w, int h, std::function<void(int)> down, std::function<void()> up = {},
          std::function<void(int)> wheel = {});
bool over(int x, int y, int w, int h);  // the cursor is over this (for hover highlights)
bool active();                          // a mouse is in use (the cursor shows)
void begin();                           // start of a frame's drawing
void draw();                            // the cursor, last

// An event; returns the button to press for clicks and scrolls that hit no zone (BTN_COUNT
// when none): right click = back, middle = menu, wheel = up / down.
int event(const SDL_Event &e);
void hide();  // gamepad used: hide the cursor
}  // namespace mouse
