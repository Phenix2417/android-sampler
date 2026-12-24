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
// Hot update: makes build N in a downloaded APK the app's code from the next start, without
// installing. N when done, 0 when it needs a normal install, -1 on errors.
int androidHotInstall(const std::string &apk, const std::string &root, int build);
void androidRestart();  // opens Groovebox again in a new process (after saving)
bool androidIsNight();
int androidWifiLevel();  // -1 not on Wi-Fi, else 0-4  // Android's dark theme is on
// Copies the app's bundled files (fonts, icons, count-in) to root/assets once per build.
void androidCopyAssets(const std::string &root, int build);

// MIDI, from Android's MIDI service: each device's ports arrive as pipes the MIDI thread reads.
struct AndroidMidiDevice { int id; std::string name; std::vector<int> fds; };
std::vector<AndroidMidiDevice> androidTakeNewMidiDevices();
void androidMidiSend(int device, const unsigned char *data, int n);  // to its DAW / control port
// Bluetooth MIDI (ble.h): search, state, the list ("addr\tname\tconnected\tsaved"), connect / forget.
void androidBleSearch();
int androidBleState();
std::vector<std::string> androidBleList();
void androidBleCall(const char *method, const std::string &addr);
#endif
