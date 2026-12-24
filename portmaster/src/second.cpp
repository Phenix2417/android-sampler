#include "second.h"

#if defined(__ANDROID__) || defined(GB_DUO_TEST)
#include <EGL/egl.h>

#include <cstdio>
#include <cstdlib>
#include <mutex>
#ifdef __ANDROID__
#include <android/native_window.h>
#else
#include <GLES2/gl2.h>
struct ANativeWindow {};
#endif

namespace {
std::mutex mu;
ANativeWindow *next = nullptr;  // from Android's UI thread
bool changed = false;
std::vector<SecondTouch> touches;

// Drawing thread only.
ANativeWindow *win = nullptr;
EGLSurface surf = EGL_NO_SURFACE, mainDraw = EGL_NO_SURFACE, mainRead = EGL_NO_SURFACE;
EGLContext ctx = EGL_NO_CONTEXT;
EGLDisplay dpy = EGL_NO_DISPLAY;
bool failed = false;  // this window can't be drawn to: wait for another one

void dropSurface() {
  if (surf != EGL_NO_SURFACE) eglDestroySurface(dpy, surf);
  surf = EGL_NO_SURFACE;
}

EGLSurface make() {
  // The same configuration as the main screen's, so one context draws both.
  EGLint id = 0, n = 0;
  EGLConfig cfg = nullptr;
  if (!eglQueryContext(dpy, ctx, EGL_CONFIG_ID, &id)) return EGL_NO_SURFACE;
  const EGLint want[] = {EGL_CONFIG_ID, id, EGL_NONE};
  if (!eglChooseConfig(dpy, want, &cfg, 1, &n) || n < 1) return EGL_NO_SURFACE;
#ifdef __ANDROID__
  EGLint format = 0;
  eglGetConfigAttrib(dpy, cfg, EGL_NATIVE_VISUAL_ID, &format);
  ANativeWindow_setBuffersGeometry(win, 0, 0, format);
  return eglCreateWindowSurface(dpy, cfg, win, nullptr);
#else
  const EGLint size[] = {EGL_WIDTH, 1280, EGL_HEIGHT, 960, EGL_NONE};
  return eglCreatePbufferSurface(dpy, cfg, size);
#endif
}
}  // namespace

bool secondBegin(int &w, int &h) {
#ifdef GB_DUO_TEST
  static ANativeWindow fakeWin;
  if (std::getenv("GB_DUO_REAL")) win = &fakeWin;
#endif
  {
    std::lock_guard<std::mutex> l(mu);
    if (changed) {
      dropSurface();
#ifdef __ANDROID__
      if (win) ANativeWindow_release(win);
#endif
      win = next, next = nullptr, changed = false, failed = false;
    }
  }
  if (!win || failed) return false;
  const EGLContext c = eglGetCurrentContext();
  mainDraw = eglGetCurrentSurface(EGL_DRAW), mainRead = eglGetCurrentSurface(EGL_READ);
  if (c == EGL_NO_CONTEXT || mainDraw == EGL_NO_SURFACE) return false;
  if (c != ctx) dropSurface(), ctx = c;  // first time, or a new context after a pause
  dpy = eglGetCurrentDisplay();
  if (surf == EGL_NO_SURFACE) {
    surf = make();
    if (surf == EGL_NO_SURFACE) {
      std::fprintf(stderr, "[screen 2] no surface: %x\n", (unsigned)eglGetError());
      failed = true;
      return false;
    }
  }
  EGLint sw = 0, sh = 0;
  if (!eglMakeCurrent(dpy, surf, surf, ctx)) {
    eglMakeCurrent(dpy, mainDraw, mainRead, ctx);
    dropSurface();
    failed = true;
    return false;
  }
  eglQuerySurface(dpy, surf, EGL_WIDTH, &sw), eglQuerySurface(dpy, surf, EGL_HEIGHT, &sh);
  if (sw <= 0 || sh <= 0) {
    eglMakeCurrent(dpy, mainDraw, mainRead, ctx);
    return false;
  }
  eglSwapInterval(dpy, 0);  // the main screen paces the frames
  w = sw, h = sh;
  return true;
}

void secondEnd() {
#ifdef GB_DUO_TEST
  if (const char *f = std::getenv("GB_DUO_REAL")) {
    std::vector<unsigned char> px(1280 * 960 * 4);
    glReadPixels(0, 0, 1280, 960, GL_RGBA, GL_UNSIGNED_BYTE, px.data());
    if (FILE *o = std::fopen(f, "wb")) std::fwrite(px.data(), 1, px.size(), o), std::fclose(o);
  }
#endif
  const bool ok = eglSwapBuffers(dpy, surf);
  eglMakeCurrent(dpy, mainDraw, mainRead, ctx);
  if (!ok) dropSurface(), failed = true;  // its window is gone; a new one comes with secondSetWindow
}

std::vector<SecondTouch> secondTouches() {
  std::lock_guard<std::mutex> l(mu);
  std::vector<SecondTouch> t;
  t.swap(touches);
  return t;
}

#ifdef __ANDROID__
void secondSetWindow(ANativeWindow *w) {
  std::lock_guard<std::mutex> l(mu);
  if (next) ANativeWindow_release(next);
  next = w, changed = true;
}

void secondTouch(int action, int id, float x, float y) {
  std::lock_guard<std::mutex> l(mu);
  if (touches.size() < 256) touches.push_back({action, id, x, y});
}
#endif

#else  // CubeXX and PC: one screen
bool secondBegin(int &, int &) { return false; }
void secondEnd() {}
std::vector<SecondTouch> secondTouches() { return {}; }
#endif
