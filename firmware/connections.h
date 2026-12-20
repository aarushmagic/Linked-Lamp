#pragma once

#include <stdint.h>
#include <string.h>
#include <math.h>

// One retained snapshot per pair. Timestamps are Unix milliseconds, including
// for logs added less than a second apart. See docs/my/script.js.
struct LampConnection {
  enum Mode { Invalid, Idle, Bonfire, Pomodoro, Breathe } mode = Invalid;
  uint64_t epoch = 0;
  uint16_t total = 0, work = 0, rest = 0;
  uint16_t rounds = 0;
  uint8_t seconds[4] = {}; // Inhale, full hold, exhale, empty hold.

  static LampConnection parse(const char* text) {
    LampConnection value;
    if (!strcmp(text, "OFF") || !strcmp(text, "OFF:NIGHT")) {
      value.mode = Idle;
      return value;
    }
    const bool fire = !strncmp(text, "BONFIRE:", 8);
    const bool breathe = !strncmp(text, "BREATHE:", 8);
    if (!fire && !breathe && strncmp(text, "POMO:", 5)) return value;
    text += fire || breathe ? 8 : 5;
    uint64_t fields[6] = {};
    const int count = fire ? 1 : breathe ? 6 : 4;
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
    value.epoch = fields[0];
    if (breathe) {
      value.rounds = fields[1];
      for (int i = 0; i < 4; ++i) {
        if (fields[i+2] > 15 || (i % 2 == 0 && fields[i+2] < 2)) return value;
        value.seconds[i] = fields[i+2];
      }
      if (!value.rounds || value.rounds * value.cycleMs() > 1800000UL) return value;
      value.mode = Breathe;
      return value;
    }
    if (!fire && (!fields[1] || fields[1] > 480 || !fields[2] || fields[2] > 240 || fields[3] > 120)) return value;
    value.mode = fire ? Bonfire : Pomodoro;
    value.total = fields[1];
    value.work = fields[2];
    value.rest = fields[3];
    return value;
  }

  bool expired(uint64_t now) const {
    if (mode == Breathe) {
      // The normal lead-in is three seconds. Reject far-future snapshots
      // once NTP is ready so an invalid start can't block ordinary signals.
      return now >= epoch + rounds * cycleMs() || (now >= 1000000000000ULL && epoch > now + 15000);
    }
    // Allow the final five seconds of the completion animation on reconnect.
    return now >= epoch + (mode == Bonfire ? 3600000ULL : total * 60000ULL + 5000ULL);
  }

  uint32_t cycleMs() const {
    return (seconds[0] + seconds[1] + seconds[2] + seconds[3]) * 1000UL;
  }

  // Absolute time keeps a late join or a skipped frame on the same breath.
  // Match the cosine curve in docs/my/breathe.js, including zero-length holds.
  float breathLevel(uint64_t now) const {
    if (now <= epoch) return 0.4f;
    uint32_t position = (now - epoch) % cycleMs();
    for (int i = 0; i < 4; ++i) {
      const uint32_t duration = seconds[i] * 1000UL;
      if (position < duration) {
        if (i == 1) return 1.0f;
        if (i == 3) return 0.4f;
        return 0.7f + (i == 0 ? -0.3f : 0.3f) * cosf(3.14159265f * position / duration);
      }
      position -= duration;
    }
    return 0.4f;
  }
};
