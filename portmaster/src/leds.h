#pragma once
// The RGB rings around the sticks (Anbernic H700 devices such as the RG CubeXX).
// Same serial protocol as Knulli's knulli-rgb-led: /dev/ttyS5 at 115200, one frame of
// [mode 1][brightness 0-255][8 right-ring RGB][8 left-ring RGB][checksum = byte sum & 0xFF].
// Knulli's own LED daemon is paused while Groovebox runs and resumed on exit.
#include <string>
#include <vector>

struct App;

class Leds {
public:
  bool open();  // false when the device has no rings (nothing happens then)
  void update(App &a);
  void close();
  bool available() const { return fd_ >= 0; }

private:
  int fd_ = -1;
  std::vector<int> paused_;
  std::string last_;
  unsigned lastSend_ = 0;
  float flash_ = 0;      // right ring: hits on the selected track
  int flashColor_ = 0xffffff;
  int lastBar_ = -1;
  float barFlash_ = 0;   // left ring: start of a bar
  bool wasLit_ = false;
  void send(int brightness, const int right[8], const int left[8]);
};
