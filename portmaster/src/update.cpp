// Updates from the newest build on GitHub (the groovebox-latest release): version.txt holds
// its build number, groovebox.zip the port. Checked in the background at start; installing
// replaces the program, fonts and launch script, never projects, samples or settings.
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <string>
#include <thread>

#include "app.h"
#include "android.h"
#include "net.h"

#ifndef GB_BUILD
#define GB_BUILD 0
#endif

namespace {
#ifdef __ANDROID__
const char *BASE = "https://github.com/Phenix2417/android-sampler/releases/download/groovebox-android-latest/";
#else
const char *BASE = "https://github.com/Phenix2417/android-sampler/releases/download/groovebox-latest/";
#endif
std::string shellQuote(const std::string &s) {
  std::string o = "'";
  for (char c : s) o += c == '\'' ? std::string("'\\''") : std::string(1, c);
  return o + "'";
}
}  // namespace

int buildNumber() { return GB_BUILD; }

void checkUpdate(App &a, bool quiet) {
  if (a.upd.busy) return;
  a.upd.busy = true;
  a.upd.quiet = quiet;
  a.upd.lastCheck = SDL_GetTicks();
  a.upd.status = "Checking…";
  std::thread([&a] {
    std::string out;
    httpGet(std::string(BASE) + "version.txt", out);
    const int latest = std::atoi(out.c_str());
    std::lock_guard<std::mutex> l(a.upd.m);
    a.upd.latest = latest;
    a.upd.result = latest <= 0 ? 1 : 2;  // 1 failed, 2 got a number
  }).detach();
}

void installUpdate(App &a) {
  if (a.upd.busy) return;
  a.upd.busy = true;
  a.upd.status = "Downloading…";
  const std::string root = a.root;
#ifdef __ANDROID__
  // Android: download the new APK and install it over this one (without a prompt where Android
  // allows it: Android 12+, once Groovebox installed itself once).
  const int build = a.upd.latest;
  std::thread([&a, root, build] {
    const std::string apk = root + "/update.apk";
    int result = 4;  // failed
    if (httpDownload(std::string(BASE) + "groovebox.apk", apk)) {
      // HOT UPDATE: only the app's code and files change: it runs from the next start, no install.
      const int hot = androidHotInstall(apk, root, build);
      if (hot > 0) result = 6;
      else result = androidInstallApk(apk) == 0 ? 5 : 4;  // 5: Android installs it (closes us)
    }
    std::lock_guard<std::mutex> l(a.upd.m);
    a.upd.result = result;
  }).detach();
  return;
#endif
  std::thread([&a, root] {
    const std::string R = shellQuote(root);
    const std::string cmd =
        "set -e; T=" + R + "/.update; rm -rf \"$T\"; mkdir -p \"$T\"; cd \"$T\"; "
        "curl -fsSL --max-time 300 -o g.zip " + std::string(BASE) + "groovebox.zip; unzip -oq g.zip; "
        "cp -f groovebox/groovebox.aarch64 " + R + "/groovebox.aarch64.new; chmod +x " + R + "/groovebox.aarch64.new; "
        "mv -f " + R + "/groovebox.aarch64.new " + R + "/groovebox.aarch64; "
        "rm -rf " + R + "/assets.new " + R + "/assets.old; cp -r groovebox/assets " + R + "/assets.new; "
        "mv " + R + "/assets " + R + "/assets.old; mv " + R + "/assets.new " + R + "/assets; rm -rf " + R + "/assets.old; "
        "for f in port.json README.md gameinfo.xml screenshot.png; do cp -f groovebox/$f " + R + "/ 2>/dev/null || true; done; "
        // The CubeXX USB patch files (installed only from the Project page, so nothing changes yet).
        "if [ -d groovebox/cubexx-usb ]; then rm -rf " + R + "/cubexx-usb; cp -r groovebox/cubexx-usb " + R + "/; fi; "
        "cp -f Groovebox.sh " + R + "/../Groovebox.sh; chmod +x " + R + "/../Groovebox.sh; "
        "cd /; rm -rf \"$T\"";
    const int rc = std::system(("sh -c " + shellQuote(cmd) + " 2>&1").c_str());
    std::lock_guard<std::mutex> l(a.upd.m);
    a.upd.result = rc == 0 ? 3 : 4;  // 3 installed, 4 failed
  }).detach();
}

void pollUpdate(App &a) {
  int result;
  {
    std::lock_guard<std::mutex> l(a.upd.m);
    result = a.upd.result;
    a.upd.result = 0;
  }
  if (!result) return;
  a.upd.busy = false;
  if (result == 1) {
    a.upd.status = "Can't reach GitHub (Wi-Fi?)";
    if (!a.upd.quiet) a.say(a.upd.status);
  } else if (result == 2) {
    if (a.upd.latest > buildNumber()) {
      const int n = a.upd.latest;
      a.upd.available = n;
      a.upd.status = "Build " + std::to_string(n) + " is available";
#ifdef __ANDROID__
      // Android installs it by itself (no prompt once Groovebox has installed itself once),
      // unless something is playing or recording.
      if (a.upd.quiet && !a.audio.playing() && !a.audio.recording() && a.upd.autoTried != n) {
        a.upd.autoTried = n;
        a.say("Updating to build " + std::to_string(n) + "…");
        installUpdate(a);
        return;
      }
#endif
      if (a.upd.quiet) {
        // Background check: a notification, once per build (no interruption).
        if (a.upd.noticed != n) a.upd.noticed = n, a.upd.noticeUntil = SDL_GetTicks() + 8000;
      } else {
        a.openMenu("Update to build " + std::to_string(n) + "?", {{"Update now", [&a] { installUpdate(a); }, "download"}, {"Later", [] {}, "close"}});
      }
    } else {
      a.upd.status = "Up to date";
      if (!a.upd.quiet) a.say("Groovebox is up to date");
    }
  } else if (result == 3) {
    a.upd.available = 0;
    a.upd.status = "Installed build " + std::to_string(a.upd.latest);
    const int built = a.upd.latest;
    auto restartMenu = [&a, built] {
      a.openMenu("Build " + std::to_string(built) + " installed", {{"Restart Groovebox now", [&a] { a.restart = true; a.quit = true; }, "restart"},
                                                                  {"Later (next start)", [] {}, "close"}});
    };
    // CubeXX: the update brought a new USB patch? Ask about it first (then the restart question).
    if (cubexxPatchNew(a)) cubexxPatchAsk(a, restartMenu);
    else restartMenu();
  } else if (result == 6) {  // Android hot update: ready for the next start
    a.upd.available = 0;
    a.upd.status = "Build " + std::to_string(a.upd.latest) + " ready (restart)";
    const int built = a.upd.latest;
    if (a.upd.quiet) {
      a.say("Build " + std::to_string(built) + " downloaded: it starts next time you open Groovebox");
    } else {
      a.openMenu("Build " + std::to_string(built) + " is ready", {{"Restart Groovebox now", [&a] { a.restart = true; a.quit = true; }, "restart"},
                                                                {"Later (next start)", [] {}, "close"}});
    }
  } else if (result == 5) {
    a.upd.status = "Installing build " + std::to_string(a.upd.latest) + "…";
    a.say("Installing the update: Groovebox closes for a moment, then open it again");
  } else {
    a.upd.status = "Update failed: check Wi-Fi and try again";
    a.say(a.upd.status);
  }
}
