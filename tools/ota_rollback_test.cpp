// Host test for the first boot after OTA on both ESP32 builds.
#include <cassert>
#include <cstdint>
#include <cstdio>

constexpr uint32_t WIFI_RESTART_TIMEOUT = 300000;
constexpr int ESP_OK = 0;
enum esp_ota_img_states_t {
  ESP_OTA_IMG_UNDEFINED, ESP_OTA_IMG_VALID, ESP_OTA_IMG_PENDING_VERIFY
};
static esp_ota_img_states_t state;
static int partition, readError, writeError, confirmations, rollbacks;
static bool missingPartition;
static struct { void println(const char *) {} } Serial;

static const int *esp_ota_get_running_partition() {
  return missingPartition ? nullptr : &partition;
}
static int esp_ota_get_state_partition(const int *running, esp_ota_img_states_t *result) {
  assert(running == &partition);
  *result = state;
  return readError;
}
static int esp_ota_mark_app_valid_cancel_rollback() {
  ++confirmations;
  return writeError;
}
static int esp_ota_mark_app_invalid_rollback_and_reboot() {
  ++rollbacks;
  return -1;  // A successful rollback would reboot and never return.
}

#include "../firmware/ota_rollback.h"

static void boot(esp_ota_img_states_t image, uint32_t now = 0) {
  state = image;
  confirmations = rollbacks = 0;
  otaBoot = OtaBoot{};
  otaBoot.begin(now);
  assert(!confirmations && !rollbacks);
}

static void ordinaryBoot(esp_ota_img_states_t image) {
  boot(image);
  assert(!otaBoot.pending);
  otaBoot.statusSent = true;
  otaBoot.check(10, true);
  otaBoot.check(600000, false);
  assert(!confirmations && !rollbacks);
}

int main() {
  assert(verifyRollbackLater());
  ordinaryBoot(ESP_OTA_IMG_UNDEFINED);  // USB flash
  ordinaryBoot(ESP_OTA_IMG_VALID);
  readError = -1;
  ordinaryBoot(ESP_OTA_IMG_PENDING_VERIFY);
  readError = 0;
  missingPartition = true;
  ordinaryBoot(ESP_OTA_IMG_PENDING_VERIFY);
  missingPartition = false;

  boot(ESP_OTA_IMG_PENDING_VERIFY);
  assert(otaBoot.pending);
  otaBoot.check(500, true);  // Retained status without a successful publish
  otaBoot.statusSent = true;
  otaBoot.check(299998, false);  // No matching echo yet
  assert(!confirmations && !rollbacks);
  otaBoot.check(299999, true);
  assert(confirmations == 1 && !otaBoot.pending);
  otaBoot.check(300000, true);
  otaBoot.check(900000, false);
  assert(confirmations == 1 && !rollbacks);

  boot(ESP_OTA_IMG_PENDING_VERIFY);
  writeError = -1;
  otaBoot.statusSent = true;
  otaBoot.check(10, true);
  assert(otaBoot.pending && !otaBoot.statusSent);
  otaBoot.check(11, true);
  assert(confirmations == 1);
  writeError = 0;
  otaBoot.statusSent = true;
  otaBoot.check(15010, false);
  otaBoot.check(15011, true);
  assert(confirmations == 2 && !otaBoot.pending && !rollbacks);

  // Wi-Fi never comes up. Use elapsed time across millis() wraparound.
  const uint32_t start = UINT32_MAX - 10000;
  boot(ESP_OTA_IMG_PENDING_VERIFY, start);
  otaBoot.check(start + 299999, false);
  assert(!rollbacks);
  otaBoot.check(start + 300000, false);
  otaBoot.check(start + 900000, false);
  assert(rollbacks == 1 && otaBoot.pending && !confirmations);
  // If no previous image is usable, a late MQTT recovery still works.
  otaBoot.statusSent = true;
  otaBoot.check(start + 900001, true);
  assert(rollbacks == 1 && !otaBoot.pending && confirmations == 1);

  boot(ESP_OTA_IMG_PENDING_VERIFY);
  otaBoot.statusSent = true;
  otaBoot.check(300000, false);  // Broker accepted no matching status.
  assert(!confirmations && rollbacks == 1);
  std::puts("OTA rollback tests passed");
}
