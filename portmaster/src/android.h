#pragma once
// The Android app's links to Java (GrooveboxActivity): MIDI devices, web downloads, installing
// updates. Only built for Android.
#ifdef __ANDROID__
#include <string>
#include <vector>

bool androidHttpGet(const std::string &url, std::string &body);
bool androidHttpDownload(const std::string &url, const std::string &file);
// Installs a downloaded APK of Groovebox over itself: 0 started (silently where Android allows
// it), -1 failed.
int androidInstallApk(const std::string &apk);
bool androidIsNight();
int androidWifiLevel();  // -1 not on Wi-Fi, else 0-4  // Android's dark theme is on
// Copies the app's bundled files (fonts, icons, count-in) to root/assets once per build.
void androidCopyAssets(const std::string &root, int build);

// MIDI, from Android's MIDI service: each device's ports arrive as pipes the MIDI thread reads.
struct AndroidMidiDevice { int id; std::string name; std::vector<int> fds; };
std::vector<AndroidMidiDevice> androidTakeNewMidiDevices();
void androidMidiSend(int device, const unsigned char *data, int n);  // to its DAW / control port
#endif
