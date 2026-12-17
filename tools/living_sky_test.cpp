// Host test. Compile with the ArduinoJson src directory on the include path.
#include "../firmware/living_sky.h"
#include <assert.h>
#include <initializer_list>
#include <stdio.h>

static unsigned rgb(LivingSky::Color c) {
  return (lround(c.r * 255) << 16) | (lround(c.g * 255) << 8) | lround(c.b * 255);
}

int main() {
  LivingSky sky;
  JsonDocument settings;
  const uint64_t noon = 1782043200000ULL; // June solstice, 2026, UTC
  assert(rgb(sky.frame(noon)) == 0);
  assert(!sky.read(settings));
  settings["skyLocation"] = "Equator";
  settings["skyLatitude"] = 0;
  settings["skyLongitude"] = 0;
  assert(sky.read(settings));
  assert(!sky.read(settings));
  assert(rgb(sky.frame(5000)) == 0);
  assert(rgb(sky.frame(noon)) == 0x2589E5);
  assert(rgb(sky.frame(noon - 43200000)) == 0x081442);
  assert(rgb(sky.frame(1773986640000ULL)) == 0xFF9963);
  assert(rgb(sky.frame(1774030260000ULL)) == 0xFF682F);
  settings["skyLongitude"] = 180;
  assert(sky.read(settings));
  assert(rgb(sky.frame(noon)) == 0x081442);
  settings["skyLongitude"] = -181;
  assert(!sky.read(settings));
  settings["skyLongitude"] = "invalid";
  assert(!sky.read(settings));
  assert(sky.longitude == 180);

  settings["skyLongitude"] = -95.556;
  settings["skyLatitude"] = 33.661;
  settings["skyLocation"] = "Paris, Texas, United States";
  assert(sky.read(settings));
  JsonDocument saved;
  sky.write(saved);
  char payload[512];
  serializeJson(saved, payload);
  JsonDocument restored;
  assert(!deserializeJson(restored, payload));
  LivingSky afterBoot;
  assert(afterBoot.read(restored));
  assert(!afterBoot.read(restored));
  assert(!strcmp(sky.location, afterBoot.location));
  assert(rgb(sky.frame(noon)) == rgb(afterBoot.frame(noon)));

  // Feed the PWA parity test samples at arbitrary times between cache updates.
  for (int lat : {-90, -70, -33, 0, 40, 70, 90}) {
    for (int lon : {-180, -74, 0, 139, 180}) {
      settings["skyLatitude"] = lat;
      settings["skyLongitude"] = lon;
      assert(sky.read(settings));
      for (uint64_t time = noon; time < noon + 86400000; time += 187000) {
        printf("%llu %d %d %06x\n", (unsigned long long)time, lat, lon, rgb(sky.frame(time)));
      }
    }
  }
}
