#pragma once

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// A person owns up to two lamps. Both use the same sender letter.
namespace Signals {
constexpr unsigned people = 5;
inline bool owner(char id) { return id >= 'A' && id < 'A' + people; }
inline bool synced(uint32_t seconds) { return seconds >= 1000000000UL; }

// A migrating sender publishes the same color/cycle on the shared topic
// first, then as a raw legacy command. Ignore only its matching second copy.
struct LegacyCopy {
  uint32_t stamp = 0, checksum = 0;
  bool pending = false;

  bool duplicate(bool shared, const char *body, uint32_t tick) {
    if (!shared && (!pending || tick - stamp > 1200)) return false;
    uint32_t value = 2166136261UL;
    while (*body) value = (value ^ uint8_t(*body++)) * 16777619UL;
    if (shared) {
      stamp = tick;
      checksum = value;
      pending = true;
      return false;
    }
    if (checksum != value) return false;
    pending = false;
    return true;
  }
};

inline bool hex(const char *p, unsigned count) {
  while (count--) {
    char c = *p++;
    if (!(c >= '0' && c <= '9') && !(c >= 'A' && c <= 'F') && !(c >= 'a' && c <= 'f')) return false;
  }
  return true;
}

// Validate the entire signal before changing a running cycle or acknowledging it.
inline bool valid(const char *p) {
  if (strncmp(p, "CC:", 3)) {
    if (*p == '#') ++p;
    return hex(p, 6) && !p[6];
  }
  p += 3;
  for (unsigned entry = 0; entry < 50; ++entry) {
    if (!hex(p, 6)) return false;
    p += 6;
    for (int field = 0; field < 2; ++field) {
      if (*p++ != ',') return false;
      const char *start = p;
      int value = 0;
      while (*p >= '0' && *p <= '9') {
        if (p - start >= 3) return false;
        value = value * 10 + (*p++ - '0');
      }
      if (start == p || value > 600 || (!field && !value)) return false;
    }
    if (!*p) return true;
    if (*p++ != ';') return false;
  }
  return false;
}

// Live payload: sender:8-hex-id:color-or-cycle. Never interpret controls here.
inline bool accepts(const char *p, char me) {
  return owner(p[0]) && p[0] != me && p[1] == ':' && hex(p + 2, 8) &&
         p[10] == ':' && valid(p + 11);
}

// Called only after valid(). Decode straight into the existing animation
// buffer, avoiding temporary String copies for every step of a long cycle.
template<class Step, size_t N>
unsigned decodeCycle(const char *p, Step (&steps)[N]) {
  unsigned count = 0;
  char *end;
  p += 3;
  while (*p && count < N) {
    Step &step = steps[count++];
    const unsigned long rgb = strtoul(p, &end, 16);
    step.r = rgb >> 16;
    step.g = (rgb >> 8) & 255;
    step.b = rgb & 255;
    step.holdMs = strtoul(end + 1, &end, 10) * 100UL;
    step.transMs = strtoul(end + 1, &end, 10) * 100UL;
    if (!*end) break;
    p = end + 1;
  }
  return count;
}

// Bound the work for a burst of simultaneous signals. Colors render at
// once. Receipts drain independently, keeping the newest if saturated.
struct ReceiptQueue {
  struct Item {
    char sender, token[9];
    uint32_t seconds;
  };
  static constexpr unsigned capacity = 12;
  Item items[capacity];
  uint8_t head = 0, count = 0;
  uint32_t last = uint32_t(-130);

  void push(char sender, const char *token, uint32_t seconds) {
    if (count == capacity) pop();
    Item &item = items[(head + count++) % capacity];
    item.sender = sender;
    memcpy(item.token, token, 8);
    item.token[8] = 0;
    item.seconds = seconds;
  }

  const Item *next(uint32_t tick) {
    if (!count || tick - last < 130) return nullptr;
    last = tick;
    return &items[head];
  }

  void pop() {
    head = (head + 1) % capacity;
    --count;
  }
};

// Each physical lamp owns one retained snapshot. Restore it on reconnect
// without a flash write, and merge by sender if a live tap raced the replay.
struct History {
  uint32_t seconds[people] = {};

  bool merge(const char *p) {
    if (!owner(*p) || p[1] != ':' || !hex(p + 2, 8) || p[10] != ':') return false;
    p += 11;
    uint32_t incoming[people];
    for (unsigned i = 0; i < people; ++i) {
      const char *start = p;
      uint64_t value = 0;
      while (*p >= '0' && *p <= '9') {
        if (p - start >= 10) return false;
        value = value * 10 + (*p++ - '0');
      }
      if (p == start || value > UINT32_MAX || *p++ != (i + 1 == people ? '\0' : ':')) return false;
      incoming[i] = value;
    }
    for (unsigned i = 0; i < people; ++i)
      if (synced(incoming[i]) && incoming[i] > seconds[i]) seconds[i] = incoming[i];
    return true;
  }

  void record(char from, const char *token, uint32_t now, char (&out)[66]) {
    if (synced(now) && now > seconds[from - 'A']) seconds[from - 'A'] = now;
    snprintf(out, sizeof(out), "%c:%.8s:%lu:%lu:%lu:%lu:%lu", from, token,
             (unsigned long)seconds[0], (unsigned long)seconds[1], (unsigned long)seconds[2],
             (unsigned long)seconds[3], (unsigned long)seconds[4]);
  }
};
}
