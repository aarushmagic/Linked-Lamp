#pragma once

#include <stdint.h>
#include <string.h>

// One retained snapshot per pair. Timestamps are Unix milliseconds, including
// for logs added less than a second apart. See docs/my/script.js.
struct LampConnection {
  enum Mode { Invalid, Idle, Bonfire, Pomodoro } mode = Invalid;
  uint64_t epoch = 0;
  uint16_t total = 0, work = 0, rest = 0;

  static LampConnection parse(const char* text) {
    LampConnection value;
    if (!strcmp(text, "OFF") || !strcmp(text, "OFF:NIGHT")) {
      value.mode = Idle;
      return value;
    }
    const bool fire = !strncmp(text, "BONFIRE:", 8);
    if (!fire && strncmp(text, "POMO:", 5)) return value;
    text += fire ? 8 : 5;
    uint64_t fields[4] = {};
    const int count = fire ? 1 : 4;
    for (int i = 0; i < count; ++i) {
      const char* start = text;
      while (*text >= '0' && *text <= '9') {
        if (text - start >= (i == 0 ? 13 : 3)) return value;
        fields[i] = fields[i] * 10 + (*text++ - '0');
      }
      if (start == text || *text != (i == count - 1 ? '\0' : ':')) return value;
      ++text;
    }
    if (fields[0] < 1000000000000ULL) return value;
    if (!fire && (!fields[1] || fields[1] > 480 || !fields[2] || fields[2] > 240 || fields[3] > 120)) return value;
    value.mode = fire ? Bonfire : Pomodoro;
    value.epoch = fields[0];
    value.total = fields[1];
    value.work = fields[2];
    value.rest = fields[3];
    return value;
  }

  bool expired(uint64_t now) const {
    // Allow the final five seconds of the completion animation on reconnect.
    return now >= epoch + (mode == Bonfire ? 3600000ULL : total * 60000ULL + 5000ULL);
  }
};
