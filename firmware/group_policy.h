#pragma once
#include <stdint.h>
#include <string.h>

namespace LampGroup {
// Status carries the physical lamp's version. Settings are shared between
// two boards and must never command an update or start a version contest.
inline bool repairSettings(bool secondary, bool feeds, const char *reported,
                           const char *running, bool betaMismatch, bool missingName) {
  if (secondary || (feeds && strncmp(reported, "1.", 2) == 0)) return false;
  return missingName || betaMismatch || strcmp(reported, running) != 0;
}

// Encode stable major.minor.patch in numeric order. Reject beta labels,
// missing fields and overflow rather than treating them as stable.
inline uint64_t stableVersion(const char *s, bool status = false) {
  uint64_t v = 0;
  if (!s) return 0;
  for (int i = 0; i < 3; ++i) {
    if (*s < '0' || *s > '9' || (*s == '0' && s[1] >= '0' && s[1] <= '9')) return 0;
    unsigned part = 0;
    while (*s >= '0' && *s <= '9') {
      part = part * 10 + (*s++ - '0');
      if (part > 65535) return 0;
    }
    v = (v << 16) | part;
    if (i < 2 && *s++ != '.') return 0;
  }
  if (*s && !(status && (!strcmp(s, ":u") || !strcmp(s, ":m")))) return 0;
  return v;
}

struct CatchUp {
  uint64_t target = 0;
  uint32_t since = 0;
  uint8_t attempts = 0;
  bool eligible = false;

  void observe(const char *message, uint64_t running, uint32_t now) {
    const char *version = nullptr;
    if (!strncmp(message, "ONLINE:pcb:", 11)) version = message + 11;
    else if (!strncmp(message, "ONLINE:neopixel:", 16)) version = message + 16;
    else if (!strncmp(message, "OFFLINE:", 8)) version = message + 8;
    const uint64_t primary = stableVersion(version, true);
    eligible = running && primary > running;
    if (eligible && primary != target) {
      target = primary;
      since = now;
      attempts = 0;
    }
  }

  // Replays and reconnects must not reset retry counters. Give retained
  // session state and the clock time to settle before the first download.
  bool begin(uint32_t now, bool idle) {
    static const uint32_t delays[] = {45000, 900000, 21600000};
    if (!eligible || !idle || attempts >= 3 || now - since < delays[attempts]) return false;
    since = now;
    ++attempts;
    return true;
  }
};
}
