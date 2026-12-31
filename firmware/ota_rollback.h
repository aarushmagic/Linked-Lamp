#pragma once

// Override the weak Arduino-ESP32 hook. Otherwise initArduino() accepts
// pending images before setup() has even started.
extern "C" bool verifyRollbackLater(void) { return true; }

struct OtaBoot {
  bool pending = false;
  bool statusSent = false;
  bool rollbackTried = false;
  uint32_t startedAt = 0;

  void begin(uint32_t now) {
    const auto *running = esp_ota_get_running_partition();
    esp_ota_img_states_t state;
    pending = running && esp_ota_get_state_partition(running, &state) == ESP_OK &&
              state == ESP_OTA_IMG_PENDING_VERIFY;
    if (!pending) return;  // Includes USB installs and ordinary restarts.
    startedAt = now;
    Serial.println("OTA awaiting confirmation from MQTT.");
  }

  // Run outside the MQTT callback, even when Wi-Fi has never connected.
  void check(uint32_t now, bool ownStatusReceived) {
    if (!pending) return;
    if (statusSent && ownStatusReceived) {
      if (esp_ota_mark_app_valid_cancel_rollback() == ESP_OK) {
        pending = false;
        Serial.println("OTA confirmed.");
        return;
      }
      // Wait for another publish and echo before retrying the flash write.
      statusSent = false;
      Serial.println("OTA confirmation failed. Will retry.");
    }
    if (!rollbackTried && now - startedAt >= WIFI_RESTART_TIMEOUT) {
      rollbackTried = true;
      Serial.println("OTA confirmation timed out. Attempting rollback.");
      // ESP-IDF reboots on success. If it can't roll back, keep trying
      // MQTT so the running image still has a chance to confirm.
      esp_ota_mark_app_invalid_rollback_and_reboot();
      Serial.println("OTA rollback unavailable. Continuing to reconnect.");
    }
  }
};

static OtaBoot otaBoot;
