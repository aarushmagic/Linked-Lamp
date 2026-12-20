// Build with a C++11 host compiler. The vectors match tools/breathe.test.cjs.
#include "../firmware/connections.h"
#include <assert.h>
#include <stdio.h>

int main() {
  const uint64_t start = 1800000000000ULL;
  const auto box = LampConnection::parse("BREATHE:1800000000000:3:4:4:4:4");
  assert(box.mode == LampConnection::Breathe && box.cycleMs() == 16000);
  assert(box.breathLevel(start - 3000) == 0.4f);
  assert(!box.expired(3000) && !box.expired(start - 3000));
  assert(box.expired(start - 16000));
  for (unsigned ms = 0; ms < 48000; ++ms) {
    const float level = box.breathLevel(start + ms);
    const float prev = box.breathLevel(start + ms - 1);
    const unsigned phase = (ms / 4000) % 4;
    if (phase == 0) assert(level + 1e-6f >= prev);
    if (phase == 1) assert(level == 1);
    if (phase == 2) assert(level - 1e-6f <= prev);
    if (phase == 3) assert(level == 0.4f);
    assert(level >= 0.39999f && level <= 1.00001f && !box.expired(start + ms));
  }
  assert(box.expired(start + 48000));

  const auto custom = LampConnection::parse("BREATHE:1800000000000:8:3:1:7:2");
  assert(custom.mode == LampConnection::Breathe && custom.cycleMs() == 13000);
  const auto late = start + 7 * custom.cycleMs();
  assert(fabsf(custom.breathLevel(late + 1500) - .7f) < 1e-6f);
  assert(custom.breathLevel(late + 3200) == 1);
  assert(fabsf(custom.breathLevel(late + 7500) - .7f) < 1e-6f);
  assert(custom.breathLevel(late + 11000) == .4f);

  const auto relaxed = LampConnection::parse("BREATHE:1800000000000:180:4:0:6:0");
  assert(relaxed.mode == LampConnection::Breathe && relaxed.cycleMs() == 10000);
  assert(relaxed.breathLevel(start + 4000) == 1);
  assert(fabsf(relaxed.breathLevel(start + 10000) - .4f) < 1e-6f);
  assert(relaxed.expired(start + 1800000));

  const char *invalid[] = {
    "BREATHE:1800000000000:0:4:4:4:4", "BREATHE:1800000000000:1:1:0:4:0",
    "BREATHE:1800000000000:1:4:0:0:0", "BREATHE:1800000000000:1:4:16:4:0",
    "BREATHE:1800000000000:181:4:0:6:0", "BREATHE:1800000000000:1:4:4:4",
    "BREATHE:1800000000000:1:4:4:4:4:", "BREATHE:1800000000000:1:3:-1:6:1",
    "BREATHE:0:3:4:0:4:0", "BCLK?:12345678:*"
  };
  for (auto msg : invalid) assert(LampConnection::parse(msg).mode == LampConnection::Invalid);
  assert(LampConnection::parse("BONFIRE:1800000000000").mode == LampConnection::Bonfire);
  assert(LampConnection::parse("POMO:1800000000000:60:25:5").mode == LampConnection::Pomodoro);
  assert(LampConnection::parse("OFF:NIGHT").mode == LampConnection::Idle);
  puts("Co-Breathe firmware timing and parser checks passed.");
}
