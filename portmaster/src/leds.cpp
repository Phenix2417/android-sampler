#include "leds.h"

#include <dirent.h>
#include <fcntl.h>
#include <signal.h>
#include <termios.h>
#include <unistd.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <fstream>

#include "app.h"

static int rgb(Color c) { return (c.r << 16) | (c.g << 8) | c.b; }
static int scale(int c, float k) {
  k = std::clamp(k, 0.0f, 1.0f);
  return (int(((c >> 16) & 255) * k) << 16) | (int(((c >> 8) & 255) * k) << 8) | int((c & 255) * k);
}
static int add(int a, int b) {
  auto ch = [&](int s) { return std::min(255, ((a >> s) & 255) + ((b >> s) & 255)) << s; };
  return ch(16) | ch(8) | ch(0);
}

bool Leds::open() {
  const char *dev = std::getenv("GB_LED_DEV");  // tests write to a file
  const std::string path = dev ? dev : "/dev/ttyS5";
  if (!dev) {
    // Only on boards with the rings, like Knulli checks.
    if (access("/sys/class/power_supply/axp2202-battery/mcu_pwr", W_OK) != 0) return false;
    std::ofstream("/sys/class/power_supply/axp2202-battery/mcu_pwr") << "1";
    // Pause everything else that drives the lights: two programs writing at once mix their
    // frames up (random colours). By name (Knulli's RGB daemon and scripts), and any process
    // that has the serial port open, whatever it is called.
    auto pause = [&](int pid) {
      if (pid <= 1 || pid == getpid() || std::count(paused_.begin(), paused_.end(), pid)) return;
      if (::kill(pid, SIGSTOP) == 0) paused_.push_back(pid);
    };
    if (FILE *p = popen("pgrep -f 'rgb-led|rgbled|rgb_led|led_daemon|led-daemon' 2>/dev/null", "r")) {
      int pid;
      while (std::fscanf(p, "%d", &pid) == 1) pause(pid);
      pclose(p);
    }
    if (DIR *proc = opendir("/proc")) {
      while (dirent *e = readdir(proc)) {
        const int pid = std::atoi(e->d_name);
        if (pid <= 0) continue;
        const std::string fdDir = std::string("/proc/") + e->d_name + "/fd";
        if (DIR *fds = opendir(fdDir.c_str())) {
          while (dirent *f = readdir(fds)) {
            char target[256];
            const ssize_t n = readlink((fdDir + "/" + f->d_name).c_str(), target, sizeof target - 1);
            if (n > 0 && std::string(target, n) == path) { pause(pid); break; }
          }
          closedir(fds);
        }
      }
      closedir(proc);
    }
    for (int pid : paused_) std::fprintf(stderr, "[leds] paused process %d\n", pid);
    // Let a frame that was being sent finish before ours start.
    SDL_Delay(150);
  }
  fd_ = ::open(path.c_str(), O_RDWR | O_NOCTTY | (dev ? O_CREAT | O_TRUNC : 0), 0644);
  if (fd_ < 0) return false;
  termios t{};
  if (tcgetattr(fd_, &t) == 0) {
    cfmakeraw(&t);  // 8 data bits, no parity
    t.c_cflag &= ~(CSTOPB | CRTSCTS);
    t.c_cflag |= CLOCAL | CREAD;
    cfsetispeed(&t, B115200);
    cfsetospeed(&t, B115200);
    tcsetattr(fd_, TCSANOW, &t);
    tcflush(fd_, TCIOFLUSH);
  }
  return true;
}

void Leds::send(int brightness, const int right[8], const int left[8]) {
  std::string f;
  f += char(1);
  f += char(std::clamp(brightness, 0, 255));
  for (int i = 0; i < 8; i++) f += char(right[i] >> 16), f += char(right[i] >> 8), f += char(right[i]);
  for (int i = 0; i < 8; i++) f += char(left[i] >> 16), f += char(left[i] >> 8), f += char(left[i]);
  unsigned sum = 0;
  for (unsigned char c : f) sum += c;
  f += char(sum & 0xFF);
  const unsigned now = SDL_GetTicks();
  // Only when something changed, and at most 12 times a second with a quiet gap between
  // frames: the lights' controller finds the start of a frame by the pause before it.
  if (f == last_ || now - lastSend_ < 80) return;
  last_ = f;
  lastSend_ = now;
  size_t done = 0;
  while (done < f.size()) {
    const ssize_t n = ::write(fd_, f.data() + done, f.size() - done);
    if (n <= 0) break;
    done += (size_t)n;
  }
  tcdrain(fd_);
}

void Leds::update(App &a) {
  if (fd_ < 0) return;
  int right[8], left[8];
  if (!a.ledsOn) {
    std::fill(right, right + 8, 0), std::fill(left, left + 8, 0);
    return send(0, right, left);
  }
  if (a.ledTest) {
    // Light test: red, green, blue, white, then one LED at a time (right ring, then left).
    const unsigned step = (SDL_GetTicks() - a.ledTestStart) / 700;
    const int cols[4] = {0xff0000, 0x00ff00, 0x0000ff, 0xffffff};
    std::fill(right, right + 8, 0), std::fill(left, left + 8, 0);
    if (step < 4) std::fill(right, right + 8, cols[step]), std::fill(left, left + 8, cols[step]);
    else if (step < 20) (step - 4 < 8 ? right[step - 4] : left[step - 12]) = 0xffffff;
    else a.ledTest = false;
    return send(int(a.ledBright * 255), right, left);
  }
  const Track *t = a.cur();
  const int tc = t ? rgb(hex(trackColor(a.track))) : 0x808080;
  const bool playing = a.audio.playing(), recording = a.audio.recording();
  const double tick = a.audio.position();

  // Right ring: the selected track. Dim in its colour; flashes on every hit (pad colour on
  // drum tracks); with the right stick held, shows the filter sweep.
  bool lit = false;
  int hitColor = tc;
  if (t)
    for (int p = 0; p < 128 && !lit; p++)
      if (a.audio.lit(t->slot, p)) {
        lit = true;
        if (hasPads(t->type) && p >= PAD_BASE && p < PAD_BASE + 16) hitColor = rgb(hex(RAINBOW[(p - PAD_BASE) % 7]));
      }
  if (lit && !wasLit_) flash_ = 1, flashColor_ = hitColor;
  if (lit) flash_ = std::max(flash_, 0.7f);
  wasLit_ = lit;
  flash_ = flash_ > 0.15f ? flash_ * 0.7f : 0;
  for (int i = 0; i < 8; i++) right[i] = add(scale(tc, 0.12f), scale(flashColor_, flash_));
  if (a.sweeping) {
    const float x = a.sweepX;
    const int n = (int)std::round(std::abs(x) * 8);
    const int c = x < 0 ? 0x2f8cff : 0xff9500;  // low-pass blue, high-pass orange
    for (int i = 0; i < 8; i++) right[i] = i < n ? c : scale(c, 0.08f);
  }

  // Left ring: the beat. One LED per 1/8 note runs round the ring while playing; the whole
  // ring flashes at the start of each bar. Red while recording. Stopped: slow breathing.
  const int beatColor = recording ? 0xff2020 : 0xffffff;
  if (playing) {
    const int bar = int(tick / BAR);
    if (bar != lastBar_) barFlash_ = 1, lastBar_ = bar;
    const double eighth = std::fmod(tick, (double)BAR) / (PPQ / 2.0);
    const int head = int(eighth) % 8;
    const float frac = float(eighth - std::floor(eighth));
    for (int i = 0; i < 8; i++) {
      const int back = (head - i + 8) % 8;  // 0 = the current 1/8
      (void)frac;
      float k = back == 0 ? 1.0f : back == 1 ? 0.25f : 0.0f;
      left[i] = add(scale(recording ? 0x400000 : tc, 0.15f), scale(i % 2 == 0 && back == 0 ? beatColor : (recording ? 0xff2020 : tc), k));
      left[i] = add(left[i], scale(beatColor, barFlash_ * 0.6f));
    }
    barFlash_ = barFlash_ > 0.2f ? barFlash_ * 0.5f : 0;
  } else {
    lastBar_ = -1;
    const float k = 0.12f;
    for (int i = 0; i < 8; i++) left[i] = scale(recording ? 0xff2020 : tc, k);
  }
  send(int(a.ledBright * 255), right, left);
}

void Leds::close() {
  if (fd_ >= 0) {
    // Lights off, then hand them back to Knulli.
    int z[8] = {};
    last_.clear();
    lastSend_ = 0;
    send(0, z, z);
    ::close(fd_);
    fd_ = -1;
  }
  for (int pid : paused_) ::kill(pid, SIGCONT);
  if (!paused_.empty()) {
    // The daemon only writes when something changes: restart it so it sets its colours again.
    if (std::system("/usr/bin/knulli-rgb-led-daemon restart >/dev/null 2>&1 &") != 0) {}
  }
  paused_.clear();
}
