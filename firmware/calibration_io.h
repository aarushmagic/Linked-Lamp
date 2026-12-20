#pragma once
#include "color_calibration.h"

// Separate from settings so normal saves never rewrite the profile. A failed
// replacement leaves the previous file in place, including across power loss.
struct ProfileStore {
  const char *path = "/color-v1";
  const char *temp = "/color-tmp";

  bool read(ColorProfile &profile) {
    if (!LittleFS.exists(path)) return false;
    File f = LittleFS.open(path, "r");
    return f && f.size() == sizeof(profile) &&
           f.read(reinterpret_cast<uint8_t*>(&profile), sizeof(profile)) == sizeof(profile);
  }

  bool write(const ColorProfile &profile) {
    File f = LittleFS.open(temp, "w");
    if (!f) return false;
    size_t n = f.write(reinterpret_cast<const uint8_t*>(&profile), sizeof(profile));
    f.close();
    if (n != sizeof(profile)) return false;
    File check = LittleFS.open(temp, "r");
    ColorProfile copy;
    if (!check || check.read(reinterpret_cast<uint8_t*>(&copy), sizeof(copy)) != sizeof(copy) ||
        memcmp(&profile, &copy, sizeof(copy))) return false;
    check.close();
    return LittleFS.rename(temp, path);
  }

  bool erase() { return LittleFS.remove(path); }

  void reset() {
    if (LittleFS.exists(path)) erase();
    if (LittleFS.exists(temp)) LittleFS.remove(temp);
  }
};

static String calibrationTopic;
static ProfileStore profileStore;
static ColorCalibration calibration;
void writeFactoryRGB(float r, float g, float b);

static void calibrationMessage(byte *payload, unsigned int length) {
  char result = calibration.command(reinterpret_cast<const char*>(payload), length,
                                    isSupplementary, millis(), isBonfireActive || isPomodoroActive || breathing(),
                                    profileStore);
  if (!result) return;
  char reply[12] = {'!'};
  memcpy(reply + 1, payload + 1, 9);
  reply[10] = result;
  mqttClient.publish(calibrationTopic.c_str(), reply, false);
}

// The normal signal timers continue to run behind the test color. A steady
// signal normally only writes once, so redraw it when releasing the override.
static void updateCalibration() {
  if (calibration.active) {
    calibration.tick(millis(), wifiConnected && mqttClient.connected() &&
                     !isBonfireActive && !isPomodoroActive && !breathing());
  }
  if (!calibration.redraw) return;
  calibration.redraw = false;
  // Bonfire redraws its own frame immediately. Never flash a saved signal over it.
  if (isBonfireActive || breathing()) return;
  if (calibration.active) {
    writeFactoryRGB(calibration.sample[0], calibration.sample[1], calibration.sample[2]);
  } else if (isLampOn) {
    float scale = currentMaxBrightness / (255.0f * 255.0f);
    setRGBFloat(currentR * scale, currentG * scale, currentB * scale);
  } else {
    setRGB(0, 0, 0);
  }
}
