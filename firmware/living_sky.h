#pragma once

#include <ArduinoJson.h>
#include <math.h>
#include <stdint.h>
#include <string.h>

// Both lamps use the same clear-sky model. The normal ambient renderer applies
// the user's brightness, gamma and hardware-specific output after this step.
struct LivingSky {
  struct Color {
    float r, g, b;

    static Color rgb(uint32_t hex) {
      return { (hex >> 16) / 255.f, ((hex >> 8) & 255) / 255.f, (hex & 255) / 255.f };
    }

    Color mix(Color other, float amount) const {
      return { r + (other.r - r) * amount, g + (other.g - g) * amount, b + (other.b - b) * amount };
    }
  };

  char location[161] = {};
  double latitude = 0, longitude = 0;
  uint64_t startMs = 0;
  Color from = {}, to = {};

  // Ignore partial settings from older clients. (0, 0) is a valid location.
  bool read(const JsonDocument& doc) {
    const char* name = doc["skyLocation"];
    if (!name || !*name || strlen(name) >= sizeof(location) ||
        !doc["skyLatitude"].is<double>() || !doc["skyLongitude"].is<double>()) return false;
    const double lat = doc["skyLatitude"], lon = doc["skyLongitude"];
    if (!isfinite(lat) || !isfinite(lon) || fabs(lat) > 90 || fabs(lon) > 180) return false;
    if (latitude == lat && longitude == lon && !strcmp(location, name)) return false;
    strcpy(location, name);
    latitude = lat;
    longitude = lon;
    startMs = 0;
    return true;
  }

  void write(JsonDocument& doc) const {
    if (!*location) return;
    doc["skyLocation"] = location;
    doc["skyLatitude"] = latitude;
    doc["skyLongitude"] = longitude;
  }

  // Solar coordinates from https://aa.usno.navy.mil/faq/sun_approx
  // UTC seconds and east-positive longitude avoid civil time and DST entirely.
  Color sample(double seconds) const {
    constexpr double rad = 0.017453292519943295;
    const double days = seconds / 86400.0 - 10957.5; // since J2000 noon
    const double anomaly = (357.529 + 0.98560028 * days) * rad;
    const double mean = (280.459 + 0.98564736 * days) * rad;
    const double ecliptic = mean + (1.915 * sin(anomaly) + 0.020 * sin(2 * anomaly)) * rad;
    const double tilt = (23.439 - 0.00000036 * days) * rad;
    const double ascension = atan2(cos(tilt) * sin(ecliptic), cos(ecliptic));
    const double declination = asin(sin(tilt) * sin(ecliptic));
    const double hour = (fmod(seconds, 86400.0) / 240 - 180 + longitude) * rad + mean - ascension;
    const double lat = latitude * rad;
    const double altitude = sin(lat) * sin(declination) + cos(lat) * cos(declination) * cos(hour);
    const double degrees = asin(fmax(-1., fmin(1., altitude))) / rad;

    // Blend through solar noon/midnight so polar twilight never changes abruptly.
    const float evening = fmax(0., fmin(1., 0.5 + 3 * sin(hour)));
    return palette(degrees, evening);
  }

  // Keep the preview in docs/my/living-sky.js in sync. The pale pink and
  // periwinkle stops keep the transition between orange and blue luminous.
  static Color palette(float elevation, float evening) {
    static const struct Stop { float degrees; uint32_t morning, evening; } stops[] = {
      { -18,    0x081442, 0x081442 },
      { -15,    0x112465, 0x152968 },
      { -12,    0x293E89, 0x263D91 },
      {  -8,    0x6558AA, 0x7548A7 },
      {  -5,    0xB77EB4, 0xC45391 },
      {  -3,    0xF3949D, 0xF35455 },
      {  -0.83f,0xFF9962, 0xFF692E },
      {   3,    0xFFC38C, 0xFFA451 },
      {   5,    0xFFC6B8, 0xFFB261 },
      {   7,    0xC2CFF9, 0xFFBAAA },
      {   9,    0x9DD5F5, 0xB5BFF9 },
      {  12,    0x89CCF6, 0x8AC8F4 },
      {  18,    0x70BFF5, 0x70BFF5 },
      {  30,    0x48AAEF, 0x48AAEF },
      {  50,    0x2589E5, 0x2589E5 }
    };
    Color previous = Color::rgb(stops[0].morning);
    if (elevation <= stops[0].degrees) return previous;
    for (size_t i = 1; i < sizeof(stops) / sizeof(stops[0]); ++i) {
      const Stop& s = stops[i];
      const Color current = Color::rgb(s.morning).mix(Color::rgb(s.evening), evening);
      if (elevation <= s.degrees) {
        const float low = stops[i - 1].degrees;
        return previous.mix(current, (elevation - low) / (s.degrees - low));
      }
      previous = current;
    }
    return previous;
  }

  Color frame(uint64_t nowMs) {
    if (!*location || nowMs < 1000000000000ULL) return {}; // Await NTP on cold boot.
    constexpr uint64_t interval = 30000;
    const uint64_t start = nowMs - nowMs % interval;
    if (start != startMs) {
      from = start == startMs + interval ? to : sample(start / 1000.0);
      to = sample((start + interval) / 1000.0);
      startMs = start;
    }
    return from.mix(to, float(nowMs - startMs) / interval);
  }
};
