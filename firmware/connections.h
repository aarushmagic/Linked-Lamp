#pragma once

#include <stdint.h>
#include <string.h>
#include <math.h>

// BTIME is sent just before the retained BREATHE command. Only a matching
// live start may use it. Never set the system (or Night Mode) clock from MQTT.
struct BreathClock {
  uint64_t start = 0, received = 0;
  uint32_t tick = 0;

  // BTIME:<sentMs>:<startMs>:<probeSentMs>:<probeId>:<A>:<B>:<A2>:<B2>
  static BreathClock parse(const char *text, unsigned lamp, uint32_t tick,
                           uint64_t probeId = UINT64_MAX, uint32_t probeTick = 0) {
    BreathClock clock;
    if (lamp >= 10 || strncmp(text, "BTIME:", 6)) return clock;
    text += 6;
    // Keep the four original positions for pairs. Groups append C,C2,D,D2,E,E2.
    uint64_t fields[14] = {};
    for (int i = 0; i < 14; ++i) {
      const char *begin = text;
      while (*text >= '0' && *text <= '9') {
        if (text - begin >= (i < 3 ? 13 : i == 3 ? 10 : 4)) return clock;
        fields[i] = fields[i] * 10 + (*text++ - '0');
      }
      if (text == begin) return clock;
      if (i >= 4 && fields[i] > 1500) return clock;
      if (i == 7 && !*text && lamp < 4) break;
      if (*text++ != (i == 13 ? '\0' : ':')) return clock;
    }
    if (fields[0] < 1000000000000ULL || fields[1] != fields[0] + 3000 ||
        fields[2] < 1000000000000ULL || fields[2] > fields[0] || fields[3] > UINT32_MAX) return clock;
    clock.start = fields[1];
    const uint64_t delayMs = fields[4 + lamp];
    clock.received = fields[0] + delayMs;
    // Time elapsed on this lamp since answering the probe includes any extra
    // delivery delay of BTIME. A missed probe falls back to the live send time.
    const uint32_t sinceProbe = tick - probeTick;
    if (fields[3] == probeId && sinceProbe < 10000 && fields[0] - fields[2] < 10000)
      clock.received = fields[2] + delayMs + sinceProbe;
    clock.tick = tick;
    return clock;
  }

  bool matches(uint64_t epoch, uint32_t at) const {
    return start && start == epoch && at - tick < 10000;
  }

  uint64_t now(uint64_t wall, uint32_t at) const {
    if (!start) return wall;
    const uint64_t phone = received + uint32_t(at - tick);
    // Keep accurate NTP clocks independent of network jitter. If NTP is
    // missing or still far off, advance from the delay-adjusted phone time.
    return (wall + 125 < phone || phone + 125 < wall) ? phone : wall;
  }
};

// One retained snapshot per group. Timestamps are Unix milliseconds, including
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
