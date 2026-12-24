#include "ble.h"

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <map>
#include <mutex>
#include <thread>

#ifdef __ANDROID__
#include "android.h"

void bleStart(const std::string &) {}
void bleSearch() { androidBleSearch(); }
int bleState() { return androidBleState(); }
std::vector<BleDevice> bleList() {
  std::vector<BleDevice> out;
  for (auto &l : androidBleList()) {
    BleDevice d;
    size_t a = l.find('\t'), b = a == std::string::npos ? a : l.find('\t', a + 1), c = b == std::string::npos ? b : l.find('\t', b + 1);
    if (c == std::string::npos) continue;
    d.addr = l.substr(0, a), d.name = l.substr(a + 1, b - a - 1);
    d.connected = l[b + 1] == '1', d.saved = l[c + 1] == '1';
    out.push_back(d);
  }
  return out;
}
void bleConnect(const std::string &addr) { androidBleCall("bleConnect", addr); }
void bleForget(const std::string &addr) { androidBleCall("bleForget", addr); }

#else
#include <dlfcn.h>
#include <fcntl.h>
#include <unistd.h>

namespace {
std::mutex mu;
std::string savedFile;
std::map<std::string, std::string> found;  // addr -> name (last search)
std::map<std::string, std::string> saved;  // addr -> name
std::map<std::string, bool> connected;
std::atomic<int> state{BLE_IDLE};
std::atomic<bool> started{false};
bool fake = false;  // GB_TEST_BLE: a made-up keyboard (screenshots, tests)

std::string run(const std::string &cmd) {
  std::string out;
  if (FILE *p = popen((cmd + " 2>/dev/null").c_str(), "r")) {
    char buf[512];
    while (fgets(buf, sizeof buf, p)) out += buf;
    pclose(p);
  }
  return out;
}

bool haveCtl() { return !run("command -v bluetoothctl").empty(); }

bool okAddr(const std::string &a) {
  if (a.size() != 17) return false;
  for (size_t i = 0; i < a.size(); i++)
    if (i % 3 == 2 ? a[i] != ':' : !std::isxdigit((unsigned char)a[i])) return false;
  return true;
}

void load() {
  std::ifstream f(savedFile);
  std::string l;
  while (std::getline(f, l)) {
    const auto t = l.find('\t');
    if (t != std::string::npos && okAddr(l.substr(0, t))) saved[l.substr(0, t)] = l.substr(t + 1);
  }
}

void store() {
  std::ofstream f(savedFile);
  for (auto &s : saved) f << s.first << '\t' << s.second << '\n';
}

bool isConnected(const std::string &addr) {
  return run("bluetoothctl info " + addr).find("Connected: yes") != std::string::npos;
}

// Saved keyboards connect again by themselves: every 15 s, any that is not connected is tried.
void reconnectLoop() {
  for (;;) {
    std::map<std::string, std::string> s;
    {
      std::lock_guard<std::mutex> l(mu);
      s = saved;
    }
    for (auto &d : s) {
      bool on = fake || isConnected(d.first);
      if (!on && !fake) {
        run("bluetoothctl --timeout 8 connect " + d.first);
        on = isConnected(d.first);
      }
      std::lock_guard<std::mutex> l(mu);
      connected[d.first] = on;
    }
    std::this_thread::sleep_for(std::chrono::seconds(15));
  }
}
}  // namespace

void bleStart(const std::string &home) {
  if (started.exchange(true)) return;
  fake = std::getenv("GB_TEST_BLE") != nullptr;
  savedFile = home + "/bluetooth-midi.txt";
  {
    std::lock_guard<std::mutex> l(mu);
    load();
  }
  if (fake || haveCtl()) std::thread(reconnectLoop).detach();
}

void bleSearch() {
  if (state == BLE_SEARCHING) return;
  state = BLE_SEARCHING;
  std::thread([] {
    if (fake) {
      std::this_thread::sleep_for(std::chrono::seconds(2));
      std::lock_guard<std::mutex> l(mu);
      found = {{"48:B6:20:1A:2B:3C", "LUMI Keys Block 1KMG"}, {"C4:5E:11:02:9F:70", "WIDI Master"}};
      state = BLE_IDLE;
      return;
    }
    if (!haveCtl()) { state = BLE_NONE; return; }
    if (run("bluetoothctl show").find("Powered: yes") == std::string::npos) {
      run("bluetoothctl power on");
      if (run("bluetoothctl show").find("Powered: yes") == std::string::npos) { state = BLE_OFF; return; }
    }
    run("bluetoothctl --timeout 10 scan on");
    // What BlueZ knows now; the ones offering the BLE MIDI service are keyboards.
    std::map<std::string, std::string> f;
    const std::string devs = run("bluetoothctl devices");
    size_t at = 0;
    while ((at = devs.find("Device ", at)) != std::string::npos) {
      at += 7;
      const std::string addr = devs.substr(at, 17);
      const size_t eol = devs.find('\n', at);
      std::string name = at + 18 < devs.size() ? devs.substr(at + 18, eol == std::string::npos ? std::string::npos : eol - at - 18) : "";
      if (!okAddr(addr)) continue;
      std::string info = run("bluetoothctl info " + addr);
      std::transform(info.begin(), info.end(), info.begin(), ::tolower);
      if (info.find("03b80e5a-ede8-4b33-a751-6ce34ec4c700") != std::string::npos) f[addr] = name.empty() ? "Bluetooth MIDI" : name;
    }
    std::lock_guard<std::mutex> l(mu);
    found = f;
    state = BLE_IDLE;
  }).detach();
}

int bleState() { return state; }

std::vector<BleDevice> bleList() {
  std::lock_guard<std::mutex> l(mu);
  std::vector<BleDevice> out;
  for (auto &f : found) out.push_back({f.first, f.second, connected[f.first], saved.count(f.first) > 0});
  for (auto &s : saved)
    if (!found.count(s.first)) out.push_back({s.first, s.second, connected[s.first], true});
  return out;
}

void bleConnect(const std::string &addr) {
  if (!okAddr(addr)) return;
  std::thread([addr] {
    std::string name;
    {
      std::lock_guard<std::mutex> l(mu);
      name = found.count(addr) ? found[addr] : saved.count(addr) ? saved[addr] : "Bluetooth MIDI";
    }
    bool on = fake;
    if (!fake) {
      run("bluetoothctl --timeout 10 pair " + addr);
      run("bluetoothctl trust " + addr);
      run("bluetoothctl --timeout 10 connect " + addr);
      on = isConnected(addr);
    }
    std::lock_guard<std::mutex> l(mu);
    connected[addr] = on;
    if (on) {
      saved[addr] = name;  // connects by itself next time
      store();
    }
  }).detach();
}

void bleForget(const std::string &addr) {
  if (!okAddr(addr)) return;
  {
    std::lock_guard<std::mutex> l(mu);
    saved.erase(addr);
    connected[addr] = false;
    store();
  }
  if (!fake) std::thread([addr] { run("bluetoothctl disconnect " + addr); }).detach();
}

// ---------------------------------------------------------------- ALSA sequencer (BlueZ MIDI)
// BlueZ shows a connected Bluetooth MIDI keyboard as a sequencer client (not a raw MIDI device),
// so libasound is opened at run time (no build dependency; nothing happens without it).
namespace {
struct SeqEv { unsigned char type, flags, tag, queue; unsigned int time[2]; unsigned char src[2], dst[2]; unsigned char data[12]; };
struct Alsa {
  void *lib = nullptr;
  void *seq = nullptr;
  void *coder = nullptr;
  int myClient = -1, myPort = -1;
  int (*open)(void **, const char *, int, int);
  int (*setName)(void *, const char *);
  int (*createSimple)(void *, const char *, unsigned, unsigned);
  int (*clientId)(void *);
  int (*connectFrom)(void *, int, int, int);
  int (*input)(void *, SeqEv **);
  int (*outputDirect)(void *, SeqEv *);
  long (*meEncode)(void *, const unsigned char *, long, SeqEv *);
  void (*meResetEnc)(void *);
  void *encoder = nullptr;
  int outPort = -1;
  int (*nonblock)(void *, int);
  int (*ciMalloc)(void **);
  int (*piMalloc)(void **);
  void (*ciSetClient)(void *, int);
  int (*ciGetClient)(const void *);
  const char *(*ciGetName)(void *);
  int (*nextClient)(void *, void *);
  void (*piSetClient)(void *, int);
  void (*piSetPort)(void *, int);
  int (*nextPort)(void *, void *);
  int (*piGetPort)(const void *);
  const char *(*piGetName)(const void *);
  unsigned (*piGetCap)(const void *);
  int (*meNew)(size_t, void **);
  long (*meDecode)(void *, unsigned char *, long, const SeqEv *);
  void (*meNoStatus)(void *, int);
  bool ok = false;
} A;
struct Src { std::string name; int wfd; int port; };
std::map<int, Src> srcs;  // sequencer client -> its pipe
std::vector<BleSeqDevice> fresh;
unsigned lastScan = 0;

template <class F> bool sym(F &f, const char *n) { return (f = (F)dlsym(A.lib, n)) != nullptr; }

bool alsaOpen() {
  static bool tried = false;
  if (tried) return A.ok;
  tried = true;
  if (fake) return false;
  A.lib = dlopen("libasound.so.2", RTLD_NOW);
  if (!A.lib) return false;
  bool s = sym(A.open, "snd_seq_open") && sym(A.setName, "snd_seq_set_client_name") && sym(A.createSimple, "snd_seq_create_simple_port") &&
           sym(A.clientId, "snd_seq_client_id") && sym(A.connectFrom, "snd_seq_connect_from") && sym(A.input, "snd_seq_event_input") &&
           sym(A.nonblock, "snd_seq_nonblock") && sym(A.ciMalloc, "snd_seq_client_info_malloc") && sym(A.piMalloc, "snd_seq_port_info_malloc") &&
           sym(A.ciSetClient, "snd_seq_client_info_set_client") && sym(A.ciGetClient, "snd_seq_client_info_get_client") &&
           sym(A.ciGetName, "snd_seq_client_info_get_name") && sym(A.nextClient, "snd_seq_query_next_client") &&
           sym(A.piSetClient, "snd_seq_port_info_set_client") && sym(A.piSetPort, "snd_seq_port_info_set_port") &&
           sym(A.nextPort, "snd_seq_query_next_port") && sym(A.piGetPort, "snd_seq_port_info_get_port") &&
           sym(A.piGetName, "snd_seq_port_info_get_name") && sym(A.piGetCap, "snd_seq_port_info_get_capability") &&
           sym(A.meNew, "snd_midi_event_new") && sym(A.meDecode, "snd_midi_event_decode") && sym(A.meNoStatus, "snd_midi_event_no_status") &&
           sym(A.outputDirect, "snd_seq_event_output_direct") && sym(A.meEncode, "snd_midi_event_encode") &&
           sym(A.meResetEnc, "snd_midi_event_reset_encode");
  if (!s || A.open(&A.seq, "default", 3 /*SND_SEQ_OPEN_DUPLEX*/, 1 /*SND_SEQ_NONBLOCK*/) < 0) return false;
  A.setName(A.seq, "Groovebox");
  A.myClient = A.clientId(A.seq);
  A.myPort = A.createSimple(A.seq, "in", (1 << 1) | (1 << 6) /*WRITE|SUBS_WRITE*/, (1 << 1) | (1 << 20) /*MIDI_GENERIC|APPLICATION*/);
  A.outPort = A.createSimple(A.seq, "out", (1 << 0) | (1 << 5) /*READ|SUBS_READ*/, (1 << 1) | (1 << 20));
  if (A.myPort < 0 || A.outPort < 0 || A.meNew(256, &A.coder) < 0 || A.meNew(256, &A.encoder) < 0) return false;
  A.meNoStatus(A.coder, 1);  // full status bytes each message (midi.cpp parses running status anyway)
  A.ok = true;
  return true;
}

// New Bluetooth clients: BlueZ names their port "<keyboard> Bluetooth".
void scan() {
  void *ci, *pi;
  if (A.ciMalloc(&ci) < 0 || A.piMalloc(&pi) < 0) return;
  std::map<int, bool> seen;
  A.ciSetClient(ci, -1);
  while (A.nextClient(A.seq, ci) >= 0) {
    const int c = A.ciGetClient(ci);
    if (c == A.myClient) continue;
    A.piSetClient(pi, c);
    A.piSetPort(pi, -1);
    while (A.nextPort(A.seq, pi) >= 0) {
      const char *pn = A.piGetName(pi);
      const unsigned cap = A.piGetCap(pi);
      if (!pn || !std::strstr(pn, "Bluetooth") || !(cap & (1 << 0) /*READ*/) || !(cap & (1 << 5) /*SUBS_READ*/)) continue;
      seen[c] = true;
      if (srcs.count(c)) continue;
      int p[2];
      if (pipe(p) < 0) continue;
      fcntl(p[0], F_SETFL, O_NONBLOCK);
      fcntl(p[1], F_SETFL, O_NONBLOCK);
      if (A.connectFrom(A.seq, A.myPort, c, A.piGetPort(pi)) < 0) { close(p[0]), close(p[1]); continue; }
      const char *cn = A.ciGetName(ci);
      srcs[c] = {cn ? cn : "Bluetooth MIDI", p[1], A.piGetPort(pi)};
      fresh.push_back({cn ? cn : "Bluetooth MIDI", p[0], (c << 8) | A.piGetPort(pi)});
      std::fprintf(stderr, "[midi] Bluetooth keyboard %s (client %d)\n", srcs[c].name.c_str(), c);
    }
  }
  for (auto it = srcs.begin(); it != srcs.end();)  // gone: closing the pipe ends it in midi.cpp
    if (!seen.count(it->first)) close(it->second.wfd), it = srcs.erase(it);
    else ++it;
  free(ci), free(pi);
}
}  // namespace

std::vector<BleSeqDevice> bleSeqTakeNew() {
  std::vector<BleSeqDevice> out;
  out.swap(fresh);
  return out;
}

void bleSeqPoll() {
  if (!alsaOpen()) return;
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  const unsigned ms = (unsigned)(ts.tv_sec * 1000 + ts.tv_nsec / 1000000);
  if (ms - lastScan > 2000 || lastScan == 0) lastScan = ms, scan();
  SeqEv *ev = nullptr;
  while (A.input(A.seq, &ev) >= 0 && ev) {
    auto it = srcs.find(ev->src[0]);
    if (it == srcs.end()) continue;
    unsigned char buf[256];
    const long n = A.meDecode(A.coder, buf, sizeof buf, ev);
    if (n > 0) (void)!write(it->second.wfd, buf, n);
  }
}
void bleSeqSend(int out, const unsigned char *data, int n) {
  if (!A.ok || !srcs.count(out >> 8)) return;
  A.meResetEnc(A.encoder);
  for (int i = 0; i < n;) {
    SeqEv ev;
    std::memset(&ev, 0, sizeof ev);
    const long used = A.meEncode(A.encoder, data + i, n - i, &ev);
    if (used <= 0) break;
    i += (int)used;
    if (ev.type == 0 || ev.type >= 130 /*NONE*/) continue;  // not a whole message yet
    ev.queue = 253;          // SND_SEQ_QUEUE_DIRECT
    ev.src[1] = (unsigned char)A.outPort;
    ev.dst[0] = (unsigned char)(out >> 8), ev.dst[1] = (unsigned char)(out & 0xFF);
    A.outputDirect(A.seq, &ev);
  }
}
#endif
