// Run with a C++11 host compiler. Exercise both boards' update decisions
// and their actual first-boot role detection against retained broker replies.
#include "../firmware/group_policy.h"
#include <cassert>
#include <cstdio>
#include <string>
#include <vector>

using namespace LampGroup;
using byte = unsigned char;
struct String : std::string {
  using std::string::string;
  String(const std::string &s) : std::string(s) {}
  bool startsWith(const char *s) const { return !compare(0, strlen(s), s); }
};
static String role, device_id, mqtt_delimiter;
static bool joiningPair, upgradingPair, migratedPair, saved, rebooted;
static unsigned tick;
static unsigned millis() { return tick; }
static void delay(unsigned ms) { tick += ms; }
static void saveState() { saved = true; }
static void mqttCallback(char *, byte *, unsigned) {}
static String lampTopic(String id, String key) {
  return (mqtt_delimiter == "/" ? "test/linkedlamp/" : "test/f/ll_") + id + mqtt_delimiter + key;
}
static struct { void restart() { rebooted = true; } } ESP;
static struct { void println(const String &) {} } Serial;
static struct {
  void (*callback)(char *, byte *, unsigned) = nullptr;
  std::vector<String> filters;
  String topic, value;
  bool online = true;
  void setCallback(decltype(callback) handler) { callback = handler; }
  bool subscribe(const char *filter) { filters.push_back(filter); return true; }
  void disconnect() { online = false; }
  bool connected() { return online; }
  bool loop() {
    for (const auto &filter : filters) {
      if (filter == topic && value.size()) callback(&topic[0], (byte *)&value[0], (unsigned)value.size());
    }
    return online;
  }
} mqttClient;
#include "../firmware/role_io.h"

static void detect(const char *id, const char *delimiter, bool migrating, const char *topic,
                   const char *value, const char *expected, bool online = true) {
  device_id = id;
  mqtt_delimiter = delimiter;
  joiningPair = migrating;
  tick = 0;
  saved = rebooted = upgradingPair = migratedPair = false;
  role.clear();
  mqttClient.filters.clear();
  mqttClient.topic = topic;
  mqttClient.value = value;
  mqttClient.online = online;
  detectRole();
  assert(role == expected && saved == online && rebooted == online);
  assert(upgradingPair == (online && migrating && id[0] <= 'B'));
  assert(migratedPair == upgradingPair);
}

int main() {
  detect("A", "/", true, "linkedlamp/A/status", "ONLINE:pcb", "secondary");
  detect("B", "/", true, "linkedlamp/B/status", "OFFLINE", "secondary");
  detect("A", "/", true, "linkedlamp/B/status", "ONLINE:pcb", "primary");
  detect("A", "/", false, "linkedlamp/A/status", "ONLINE:pcb", "primary");
  detect("C", "/", true, "linkedlamp/C/status", "ONLINE:pcb", "primary");
  detect("E", "/", false, "test/linkedlamp/E/status", "OFFLINE:2.0.0", "secondary");
  detect("A", "_", true, "test/f/ll_A_status", "ONLINE:neopixel", "secondary");
  detect("A", "_", false, "test/f/ll_A_status", "OTA_FAILED", "primary");
  detect("A", "/", false, "", "", "", false);

  // Legacy 1.0.8 secondaries answer differing versions even after migration.
  for (unsigned i = 0; i < 10000; ++i) {
    assert(!repairSettings(false, true, "1.0.8", "2.0.0", i % 2, i % 3));
    assert(!repairSettings(true, false, "2.0.1", "2.0.0", true, true));
  }
  assert(repairSettings(false, false, "2.0.0", "2.0.0", false, true));
  assert(!repairSettings(false, true, "2.0.0", "2.0.0", false, false));

  const auto current = stableVersion("2.0.9");
  assert(current > stableVersion("1.99.65535"));
  assert(current < stableVersion("2.0.10"));
  for (auto invalid : {"", "2", "2.1", "2.0.10-beta.2", "2.0.3:u", "02.1.3",
                       "2.2.2.2", "2.0.65536", "2.0.12345678901234", "3.0.-1"}) {
    assert(!stableVersion(invalid));
  }
  for (auto status : {"ONLINE:neopixel:2.0.10:u", "ONLINE:pcb:2.0.10:m", "OFFLINE:2.0.10"}) {
    CatchUp plan;
    const uint32_t start = UINT32_MAX - 100;
    plan.observe(status, current, start);
    assert(plan.eligible && plan.target == stableVersion("2.0.10"));
    assert(!plan.begin(start + 44999, true));
    assert(!plan.begin(start + 45000, false));
    assert(plan.begin(start + 45000, true));
    plan.observe(status, current, start + 45001);
    assert(!plan.begin(start + 45001, true));
    assert(plan.begin(start + 945000, true));
    assert(plan.begin(start + 22545000, true));
    assert(!plan.begin(start + 100000000, true));
    plan.observe("ONLINE:pcb:2.1.0", current, start + 100000000);
    assert(plan.begin(start + 100045000, true));
  }
  for (auto status : {"ONLINE:pcb:2.0.8", "ONLINE:pcb:2.0.9", "ONLINE:pcb:2.0.10-beta.4",
                      "ONLINE:other:2.1.0", "ONLINE:pcb", "OFFLINE", "OTA_START:1", ""}) {
    CatchUp plan;
    plan.observe(status, current, 0);
    assert(!plan.begin(50000, true));
    plan.observe("ONLINE:pcb:2.1.0", stableVersion("2.0.9-beta.1"), 0);
    assert(!plan.begin(50000, true));
  }
  puts("Group roles, settings loop prevention, stable updates, retry ceilings and rollover passed.");
}
