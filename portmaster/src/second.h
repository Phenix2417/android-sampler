#pragma once
// A second screen (Retroid Pocket Duo: the 4:3 one below). Android gives Groovebox a surface on it
// (GrooveboxActivity: a Presentation); the same SDL renderer draws both screens: between
// secondBegin and secondEnd its drawing goes to the second one.
#include <vector>

struct SecondTouch { int action, id; float x, y; };  // action 0 down, 1 up, 2 move; screen pixels

bool secondBegin(int &w, int &h);  // false: no second screen (flush SDL's renderer before)
void secondEnd();                  // shows it and goes back to the main screen (flush before)
std::vector<SecondTouch> secondTouches();

#ifdef __ANDROID__
struct ANativeWindow;
void secondSetWindow(ANativeWindow *win);  // any thread; null: gone. Takes over the reference.
void secondTouch(int action, int id, float x, float y);
#endif
