#ifdef __ANDROID__
#include "android.h"
#include "second.h"

#include <SDL.h>
#include <fcntl.h>
#include <android/native_window_jni.h>
#include <jni.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cstdio>
#include <fstream>
#include <map>
#include <mutex>
#include <sstream>

namespace {
std::mutex mu;
std::vector<AndroidMidiDevice> added;
std::map<std::pair<int, int>, int> writeEnd;  // (device, port) -> pipe write end

// Calls an instance method of the running activity (from any thread).
struct Java {
  JNIEnv *env = (JNIEnv *)SDL_AndroidGetJNIEnv();
  jobject act = (jobject)SDL_AndroidGetActivity();
  jclass cls = act ? env->GetObjectClass(act) : nullptr;
  ~Java() {
    if (env->ExceptionCheck()) env->ExceptionClear();
    if (cls) env->DeleteLocalRef(cls);
    if (act) env->DeleteLocalRef(act);
  }
  jmethodID method(const char *name, const char *sig) { return cls ? env->GetMethodID(cls, name, sig) : nullptr; }
  jstring str(const std::string &s) { return env->NewStringUTF(s.c_str()); }
};

void mkdirs(const std::string &path) {
  for (size_t i = 1; i < path.size(); i++)
    if (path[i] == '/') mkdir(path.substr(0, i).c_str(), 0755);
}
}  // namespace

bool androidHttpGet(const std::string &url, std::string &body) {
  Java j;
  jmethodID m = j.method("httpGet", "(Ljava/lang/String;)[B");
  if (!m) return false;
  jstring u = j.str(url);
  auto arr = (jbyteArray)j.env->CallObjectMethod(j.act, m, u);
  j.env->DeleteLocalRef(u);
  if (!arr || j.env->ExceptionCheck()) return false;
  const jsize n = j.env->GetArrayLength(arr);
  body.resize(n);
  j.env->GetByteArrayRegion(arr, 0, n, (jbyte *)body.data());
  j.env->DeleteLocalRef(arr);
  return true;
}

bool androidHttpDownload(const std::string &url, const std::string &file) {
  Java j;
  jmethodID m = j.method("httpDownload", "(Ljava/lang/String;Ljava/lang/String;)Z");
  if (!m) return false;
  jstring u = j.str(url), f = j.str(file);
  const bool ok = j.env->CallBooleanMethod(j.act, m, u, f);
  j.env->DeleteLocalRef(u), j.env->DeleteLocalRef(f);
  return ok && !j.env->ExceptionCheck();
}

int androidInstallApk(const std::string &apk) {
  Java j;
  jmethodID m = j.method("installApk", "(Ljava/lang/String;)I");
  if (!m) return -1;
  jstring a = j.str(apk);
  const int r = j.env->CallIntMethod(j.act, m, a);
  j.env->DeleteLocalRef(a);
  return j.env->ExceptionCheck() ? -1 : r;
}

int androidHotInstall(const std::string &apk, const std::string &root, int build) {
  Java j;
  jmethodID m = j.method("hotInstall", "(Ljava/lang/String;Ljava/lang/String;I)I");
  if (!m) {  // an older APK without hot updates
    j.env->ExceptionClear();
    return 0;
  }
  jstring a = j.str(apk), r = j.str(root);
  int out = j.env->CallIntMethod(j.act, m, a, r, (jint)build);
  if (j.env->ExceptionCheck()) j.env->ExceptionClear(), out = -1;
  j.env->DeleteLocalRef(a), j.env->DeleteLocalRef(r);
  return out;
}

void androidRestart() {
  Java j;
  jmethodID m = j.method("restartApp", "()V");
  if (!m) {
    j.env->ExceptionClear();
    return;
  }
  j.env->CallVoidMethod(j.act, m);
  if (j.env->ExceptionCheck()) j.env->ExceptionClear();
}

void androidBleSearch() {
  Java j;
  if (jmethodID m = j.method("bleSearch", "()V")) j.env->CallVoidMethod(j.act, m);
}

int androidBleState() {
  Java j;
  jmethodID m = j.method("bleState", "()I");
  if (!m) return 4;
  const int r = j.env->CallIntMethod(j.act, m);
  return j.env->ExceptionCheck() ? 4 : r;
}

std::vector<std::string> androidBleList() {
  std::vector<std::string> out;
  Java j;
  jmethodID m = j.method("bleList", "()[Ljava/lang/String;");
  if (!m) return out;
  auto arr = (jobjectArray)j.env->CallObjectMethod(j.act, m);
  if (!arr || j.env->ExceptionCheck()) return out;
  for (jsize i = 0, n = j.env->GetArrayLength(arr); i < n; i++) {
    auto s = (jstring)j.env->GetObjectArrayElement(arr, i);
    if (!s) continue;
    const char *c = j.env->GetStringUTFChars(s, nullptr);
    out.push_back(c ? c : "");
    if (c) j.env->ReleaseStringUTFChars(s, c);
    j.env->DeleteLocalRef(s);
  }
  j.env->DeleteLocalRef(arr);
  return out;
}

void androidBleCall(const char *method, const std::string &addr) {
  Java j;
  jmethodID m = j.method(method, "(Ljava/lang/String;)V");
  if (!m) return;
  jstring a = j.str(addr);
  j.env->CallVoidMethod(j.act, m, a);
  j.env->DeleteLocalRef(a);
}

int androidWifiLevel() {
  Java j;
  jmethodID m = j.method("wifiLevel", "()I");
  if (!m) return -1;
  const int r = j.env->CallIntMethod(j.act, m);
  if (j.env->ExceptionCheck()) {
    j.env->ExceptionClear();
    return -1;
  }
  return r;
}

bool androidIsNight() {
  Java j;
  jmethodID m = j.method("isNight", "()Z");
  if (!m) return true;
  const bool r = j.env->CallBooleanMethod(j.act, m);
  return j.env->ExceptionCheck() ? true : r;
}

void androidMidiSend(int device, const unsigned char *data, int n) {
  Java j;
  jmethodID m = j.method("midiSend", "(I[B)V");
  if (!m) return;
  jbyteArray arr = j.env->NewByteArray(n);
  j.env->SetByteArrayRegion(arr, 0, n, (const jbyte *)data);
  j.env->CallVoidMethod(j.act, m, (jint)device, arr);
  j.env->DeleteLocalRef(arr);
}

void androidCopyAssets(const std::string &root, int build) {
  const std::string dir = root + "/assets";
  std::string have;
  std::getline(std::ifstream(dir + "/.build"), have);
  if (have == std::to_string(build) && build != 0) return;
  SDL_RWops *list = SDL_RWFromFile("files.txt", "rb");  // the APK's assets
  if (!list) return;
  std::string names;
  char buf[4096];
  size_t n;
  while ((n = SDL_RWread(list, buf, 1, sizeof buf)) > 0) names.append(buf, n);
  SDL_RWclose(list);
  std::stringstream ss(names);
  std::string name;
  while (std::getline(ss, name)) {
    if (name.empty()) continue;
    SDL_RWops *in = SDL_RWFromFile(name.c_str(), "rb");
    if (!in) continue;
    const std::string out = dir + "/" + name;
    mkdirs(out);
    std::ofstream f(out, std::ios::binary);
    while ((n = SDL_RWread(in, buf, 1, sizeof buf)) > 0) f.write(buf, n);
    SDL_RWclose(in);
  }
  std::ofstream(dir + "/.build") << build;
}

std::vector<AndroidMidiDevice> androidTakeNewMidiDevices() {
  std::lock_guard<std::mutex> l(mu);
  std::vector<AndroidMidiDevice> out;
  out.swap(added);
  return out;
}

// --- called from Java (GrooveboxActivity) ---
extern "C" {
JNIEXPORT void JNICALL Java_org_groovebox_app_GrooveboxActivity_nativeMidiDevice(JNIEnv *env, jclass, jint id, jstring name, jint ports) {
  const char *s = env->GetStringUTFChars(name, nullptr);
  AndroidMidiDevice d{id, s ? s : "MIDI device", {}};
  env->ReleaseStringUTFChars(name, s);
  std::lock_guard<std::mutex> l(mu);
  for (int p = 0; p < ports; p++) {
    int fds[2];
    if (pipe(fds) != 0) break;
    fcntl(fds[0], F_SETFL, O_NONBLOCK);
    d.fds.push_back(fds[0]);
    writeEnd[{id, p}] = fds[1];
  }
  added.push_back(d);
}

JNIEXPORT void JNICALL Java_org_groovebox_app_GrooveboxActivity_nativeMidiData(JNIEnv *env, jclass, jint id, jint port, jbyteArray data, jint off, jint count) {
  int fd;
  {
    std::lock_guard<std::mutex> l(mu);
    auto it = writeEnd.find({id, port});
    if (it == writeEnd.end()) return;
    fd = it->second;
  }
  jbyte buf[512];
  while (count > 0) {
    const int n = count < 512 ? count : 512;
    env->GetByteArrayRegion(data, off, n, buf);
    if (write(fd, buf, n) < 0) break;
    off += n, count -= n;
  }
}

JNIEXPORT void JNICALL Java_org_groovebox_app_GrooveboxActivity_nativeSecondSurface(JNIEnv *env, jclass, jobject surface) {
  secondSetWindow(surface ? ANativeWindow_fromSurface(env, surface) : nullptr);
}
JNIEXPORT void JNICALL Java_org_groovebox_app_GrooveboxActivity_nativeSecondTouch(JNIEnv *, jclass, jint action, jint id, jfloat x, jfloat y) {
  secondTouch(action, id, x, y);
}
JNIEXPORT void JNICALL Java_org_groovebox_app_GrooveboxActivity_nativeMidiRemoved(JNIEnv *, jclass, jint id) {
  std::lock_guard<std::mutex> l(mu);
  for (auto it = writeEnd.begin(); it != writeEnd.end();)
    if (it->first.first == id) close(it->second), it = writeEnd.erase(it);  // the reader sees the end
    else ++it;
}
}
#endif
