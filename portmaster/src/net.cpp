#include "net.h"

#include <cstdio>
#include <cstdlib>

#ifdef __ANDROID__
#include "android.h"
bool httpGet(const std::string &url, std::string &body) { return androidHttpGet(url, body); }
bool httpDownload(const std::string &url, const std::string &file) { return androidHttpDownload(url, file); }
#else
namespace {
std::string quote(const std::string &s) {
  std::string o = "'";
  for (char c : s) o += c == '\'' ? std::string("'\\''") : std::string(1, c);
  return o + "'";
}
}  // namespace

bool httpGet(const std::string &url, std::string &body) {
  body.clear();
  FILE *p = popen(("curl -sSL --max-time 25 " + quote(url) + " 2>/dev/null").c_str(), "r");
  if (!p) return false;
  char buf[8192];
  size_t n;
  while ((n = fread(buf, 1, sizeof buf, p)) > 0) body.append(buf, n);
  return pclose(p) == 0;
}

bool httpDownload(const std::string &url, const std::string &file) {
  return std::system(("curl -fsSL --max-time 300 -o " + quote(file) + " " + quote(url) + " >/dev/null 2>&1").c_str()) == 0;
}
#endif
