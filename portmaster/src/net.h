#pragma once
// Web downloads: the system curl on the handheld, Android's own HTTP stack in the Android app.
#include <string>

// body: the reply, also for HTTP errors (a JSON error message, say); false when nothing came back.
bool httpGet(const std::string &url, std::string &body);
bool httpDownload(const std::string &url, const std::string &file);
