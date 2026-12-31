// Host checks for the same wire parser used by both ESP32 variants.
#include "../firmware/signals.h"
#include "../firmware/connections.h"
#include <cassert>
#include <string>
#include <cstdio>

int main() {
  const std::string body = ":deadbeef:#12Af00";
  for (char from = 'A'; from <= 'E'; ++from) {
    for (char to = 'A'; to <= 'E'; ++to) {
      assert(Signals::accepts((from + body).c_str(), to) == (from != to));
    }
  }
  for (const auto bad : {"", "A", "A:", "F:deadbeef:#000000", "A:deadbee:#000000", "A:0000000X:112233",
       "A:deadbeef:OFF:B", "A:deadbeef:OTA:https://example.org", "A:deadbeef:CC:", "A:deadbeef:CC:FF1122,0,10",
       "A:deadbeef:CC:FF1122,10,601", "A:deadbeef:CC:123456,1,1;", "A:deadbeef:#12345678"}) {
    assert(!Signals::accepts(bad, 'B'));
  }
  std::string cycle = "A:cafebabe:CC:ffee88,600,600";
  for (unsigned i = 1; i < 50; ++i) cycle += ";abcdef,600,600";
  assert(Signals::accepts(cycle.c_str(), 'E'));
  assert(cycle.size() + 256 < 2048);
  assert(!Signals::accepts((cycle + ";001122,1,0").c_str(), 'E'));
  struct Step { uint8_t r, g, b; unsigned long holdMs, transMs; } steps[50];
  assert(Signals::decodeCycle(cycle.c_str() + 11, steps) == 50);
  assert(steps[0].r == 255 && steps[0].b == 136 && steps[49].g == 205);
  assert(steps[49].holdMs == 60000 && steps[49].transMs == 60000);
  assert(Signals::decodeCycle("CC:ff0000,1,0;001122,12,32", steps) == 2);
  assert(steps[0].holdMs == 100 && steps[0].transMs == 0 && steps[1].transMs == 3200);

  Signals::ReceiptQueue queue;
  static_assert(sizeof(queue) <= 208, "Receipt queue must stay fixed-size");
  for (int i = 0; i < 10000; ++i) queue.push('D', "abc01234", i);
  assert(queue.count == 12);
  const uint32_t tick = UINT32_MAX - 200;
  for (unsigned i = 0; i < 12; ++i) {
    const auto *item = queue.next(tick + 130 * i);
    assert(item && item->seconds == 9988 + i && !strcmp(item->token, "abc01234"));
    queue.pop();
    assert(!queue.next(tick + 130 * i + 129));
  }
  assert(!queue.next(tick + 2000));

  Signals::History h, restored;
  char report[66];
  h.record('B', "00000000", 15, report);
  assert(!strcmp(report, "B:00000000:0:0:0:0:0"));
  assert(restored.merge("C:12345678:0:15:1800000000:0:0"));
  assert(restored.seconds[1] == 0 && restored.seconds[2] == 1800000000);
  assert(!restored.merge("B:ffffffff:0:bad:0:0:0"));
  restored = Signals::History{};
  Signals::LegacyCopy copy;
  assert(!copy.duplicate(true, "#ff0000", 100));
  assert(!copy.duplicate(false, "#abcdef", 125));
  assert(copy.duplicate(false, "#ff0000", 150));
  assert(!copy.duplicate(false, "#ff0000", 199));
  assert(!copy.duplicate(true, cycle.c_str(), UINT32_MAX - 40));
  assert(copy.duplicate(false, cycle.c_str(), 120));
  assert(!copy.duplicate(true, "#abcdef", 1000));
  assert(!copy.duplicate(false, "#abcdef", 2500));
  h.record('D', "01234567", 1800000000, report);
  assert(!strcmp(report, "D:01234567:0:0:0:1800000000:0"));
  restored.merge(report);
  h.record('B', "ffffffff", 1800000000, report);
  restored.merge(report);
  restored.merge("B:ffffffff:0:1:0:0:0");
  restored.merge("B:ffffffff:2:3:7:0:4294967296");
  assert(restored.seconds[1] == 1800000000 && restored.seconds[2] == 0 && restored.seconds[3] == 1800000000);
  for (char id = 'A'; id <= 'E'; ++id) h.record(id, "12345678", UINT32_MAX, report);
  assert(strlen(report) == 65);
  restored.merge(report);
  for (auto seconds : restored.seconds) assert(seconds == UINT32_MAX);

  const std::string clock = "BTIME:1800000000000:1800000003000:1800000000000:42:0:10:20:30:40:50:60:70:80:90";
  for (int slot = 0; slot < 10; ++slot) {
    const auto result = BreathClock::parse(clock.c_str(), slot, 100);
    assert(result.received == 1800000000000ULL + 10 * slot);
  }
  assert(!BreathClock::parse(clock.c_str(), 10, 100).start);
  assert(!BreathClock::parse((clock + ":0").c_str(), 8, 100).start);
  assert(!BreathClock::parse(clock.substr(0, clock.size() - 3).c_str(), 0, 100).start);
  puts("Signal routing, cycles, receipt history and ten clock positions passed.");
}
