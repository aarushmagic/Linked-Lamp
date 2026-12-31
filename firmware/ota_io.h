#pragma once
#include <mbedtls/sha256.h>
#include <ota_roots.h>

static LampGroup::CatchUp catchUp;
static const char releaseBase[] = "https://www.linkedlamp.com/";
static const char attemptedImage[] = "/auto-update.sha256";
static bool updating;
static String requestedUpdate;

struct ReleaseImage {
  size_t size;
  char sha256[65];
};

// A primary can request a check but cannot choose the automatic download
// URL or checksum. Read them from the authenticated stable release instead.
static bool latestImage(ReleaseImage &image) {
  WiFiClientSecure client;
  client.setCACertBundle(otaRoots);
  HTTPClient http;
  http.useHTTP10(true);
  http.setTimeout(10000);
  if (!http.begin(client, String(releaseBase) + "flash/version.json") ||
      http.GET() != HTTP_CODE_OK || http.getSize() <= 0 || http.getSize() > 1536) return false;
  JsonDocument doc;
  if (deserializeJson(doc, http.getString())) return false;
  const uint64_t stable = LampGroup::stableVersion(doc["stable"] | "");
  if (!stable || stable < catchUp.target) return false;
  const JsonObjectConst board = doc["images"][HW_TYPE].as<JsonObjectConst>();
  image.size = board["size"] | 0U;
  const char *hash = board["sha256"] | "";
  const esp_partition_t *partition = esp_ota_get_next_update_partition(nullptr);
  if (!partition || image.size < 102400 || image.size > partition->size ||
      strlen(hash) != 64 || strspn(hash, "0123456789abcdef") != 64) return false;
  memcpy(image.sha256, hash, sizeof(image.sha256));
  // An image which caused a rollback must not be installed again on boot.
  if (!LittleFS.exists(attemptedImage)) return true;
  File previous = LittleFS.open(attemptedImage, "r");
  return previous && previous.readString() != image.sha256;
}

static bool verifyImage(mbedtls_sha256_context &sha, const ReleaseImage &image) {
  uint8_t digest[32];
  if (mbedtls_sha256_finish_ret(&sha, digest)) return false;
  char hex[65];
  for (unsigned i = 0; i < 32; ++i) snprintf(hex + i * 2, 3, "%02x", digest[i]);
  if (strcmp(hex, image.sha256)) return false;
  File file = LittleFS.open(attemptedImage, "w");
  if (!file || file.print(hex) != 64) return false;
  file.close();
  File saved = LittleFS.open(attemptedImage, "r");
  return saved && saved.readString() == hex;
}

// =============================================================================
// Security: Verify that the OTA endpoint is authorized and strictly HTTPS
// =============================================================================
bool isAuthorizedOTAUrl(const String& urlStr) {
  if (urlStr.length() == 0) return false;

  // 1. Strictly enforce HTTPS protocol (no cleartext HTTP permitted)
  if (!urlStr.startsWith("https://")) {
    Serial.println("OTA Security: Only secure HTTPS endpoints are permitted.");
    return false;
  }

  // 2. Reject URLs with embedded credentials (@) to prevent host confusion
  if (urlStr.indexOf('@') != -1) {
    Serial.println("OTA Security: URLs containing credentials (@) are rejected.");
    return false;
  }

  // 3. Reject path traversal sequences
  if (urlStr.indexOf("/../") != -1 || urlStr.indexOf("/..") != -1 || urlStr.indexOf('\\') != -1) {
    Serial.println("OTA Security: Path traversal or invalid slashes detected.");
    return false;
  }

  // 4. Extract host authority (everything between https:// and the next '/', ':', or '?')
  const int hostStart = 8; // length of "https://"
  int hostEnd = urlStr.length();

  for (int i = hostStart; i < (int)urlStr.length(); i++) {
    char c = urlStr.charAt(i);
    if (c == '/' || c == ':' || c == '?') {
      hostEnd = i;
      break;
    }
  }

  if (hostEnd <= hostStart) {
    Serial.println("OTA Security: Empty host in URL.");
    return false;
  }

  String host = urlStr.substring(hostStart, hostEnd);
  host.toLowerCase();
  if (host.startsWith("www.")) host.remove(0, 4);

  // If a port is explicitly specified, reject non-standard HTTPS ports
  if (hostEnd < (int)urlStr.length() && urlStr.charAt(hostEnd) == ':') {
    int portStart = hostEnd + 1;
    int portEnd = urlStr.length();
    for (int i = portStart; i < (int)urlStr.length(); i++) {
      char c = urlStr.charAt(i);
      if (c == '/' || c == '?') {
        portEnd = i;
        break;
      }
    }
    String portStr = urlStr.substring(portStart, portEnd);
    if (portStr != "443") {
      Serial.println("OTA Security: Non-standard HTTPS port (" + portStr + ") rejected.");
      return false;
    }
  }

  // 5. Official authorized host
  const String officialHost = "linkedlamp.com";

  // 6. Extract configured authorized host from config.json (if set)
  String configuredHost = ota_url;
  if (configuredHost.length() > 0) {
    int qm = configuredHost.indexOf('?');
    if (qm != -1) configuredHost = configuredHost.substring(0, qm);
    if (configuredHost.startsWith("https://")) configuredHost.remove(0, 8);
    else if (configuredHost.startsWith("http://")) configuredHost.remove(0, 7);
    int slashIdx = configuredHost.indexOf('/');
    if (slashIdx != -1) configuredHost = configuredHost.substring(0, slashIdx);
    int colonIdx = configuredHost.indexOf(':');
    if (colonIdx != -1) configuredHost = configuredHost.substring(0, colonIdx);
    configuredHost.toLowerCase();
    if (configuredHost.startsWith("www.")) configuredHost.remove(0, 4);
  }

  // 7. Check if host matches official host or configured host
  bool isAuthorized = (host == officialHost);
  if (!isAuthorized && configuredHost.length() > 0 && host == configuredHost) {
    isAuthorized = true;
  }

  if (!isAuthorized) {
    Serial.println("OTA Security: Host '" + host + "' is not an authorized OTA source.");
    return false;
  }

  return true;
}

// =============================================================================
// OTA Update (blocking by necessity — flash access)
// =============================================================================
static bool canRestartForUpdate();

static void installImage(String url, const ReleaseImage *image) {
  // Construct complete binary download path if target path is absent
  if (!url.endsWith(".bin")) {
    bool wantBeta = (url.indexOf("beta") != -1);
    int qIdx = url.indexOf('?');
    if (qIdx != -1) url = url.substring(0, qIdx);
    if (!url.endsWith("/")) url += "/";
    url += "flash/firmware";
    if (strcmp(HW_TYPE, "neopixel") == 0) url += "-neo";
    if (wantBeta) url += "-beta";
    url += ".bin";
  }

  Serial.println("Starting OTA from: " + url);

  // Validate the final URL before attempting any network connection
  if (!isAuthorizedOTAUrl(url)) {
    Serial.println("OTA Aborted: Target URL is not authorized (" + url + ")");
    return;
  }

  const int MAX_RETRIES = image ? 1 : 3;

  for (int attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    Serial.printf("\n=== OTA Attempt %d of %d ===\n", attempt, MAX_RETRIES);

    if (mqttClient.connected()) {
      String statusMsg = "OTA_START:" + String(attempt);
      mqttClient.publish(statusTopicPub.c_str(), statusMsg.c_str());
      mqttClient.loop();
      if (image && (!catchUp.eligible || !canRestartForUpdate())) return;
    }

    WiFiClientSecure secureClient;
    // Existing manually configured private OTA servers may use a local CA.
    if (image || url.startsWith(releaseBase) || url.startsWith("https://linkedlamp.com/"))
      secureClient.setCACertBundle(otaRoots);
    else secureClient.setInsecure();
    HTTPClient http;
    http.useHTTP10(true); // Override HTTP interface to force raw HTTP/1.0 streams (bypasses chunked encoding)
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS); // Manual redirect handling to enforce authorized destination validation
    http.setTimeout(15000);

    bool beginOk = http.begin(secureClient, url);

    if (!beginOk) {
      Serial.println("Error: Cannot connect to OTA URL.");
      if (attempt < MAX_RETRIES) { delay(5000); continue; }
      break;
    }

    int httpCode = http.GET();
    // Security: Handle redirects manually to verify destination is authorized
    if (httpCode == HTTP_CODE_MOVED_PERMANENTLY || httpCode == HTTP_CODE_FOUND || httpCode == 307 || httpCode == 308) {
      String newUrl = http.getLocation();
      Serial.println("Redirected to: " + newUrl);
      http.end();
      if (image || !isAuthorizedOTAUrl(newUrl)) {
        Serial.println("OTA Aborted: Redirect destination is not authorized (" + newUrl + ")");
        return;
      }
      url = newUrl;
      continue;
    }

    if (httpCode != HTTP_CODE_OK) {
      Serial.printf("HTTP error: %d\n", httpCode);
      http.end();
      if (attempt < MAX_RETRIES) { delay(5000); continue; }
      break;
    }

    int totalSize = http.getSize();
    if (image && totalSize != (int)image->size) {
      http.end();
      return;
    }
    size_t updateSize = (totalSize > 0) ? totalSize : UPDATE_SIZE_UNKNOWN;

    // Minimum size check: Valid ESP32 firmware binary is at least 100 KB
    if (totalSize > 0 && totalSize < 102400) {
      Serial.printf("OTA Aborted: Firmware file size suspiciously small (%d bytes). Minimum 100KB required.\n", totalSize);
      http.end();
      return;
    }

    if (totalSize <= 0) {
      Serial.println("Using UPDATE_SIZE_UNKNOWN for chunked transfer.");
    } else {
      Serial.printf("Firmware size: %d bytes\n", totalSize);
    }

    if (!Update.begin(updateSize)) {
      Serial.println("Error: Not enough space for OTA!");
      http.end();
      if (attempt < MAX_RETRIES) { delay(5000); continue; }
      break;
    }

    WiFiClient* stream = http.getStreamPtr();
    size_t written = 0;
    static uint8_t buff[1024];
    mbedtls_sha256_context sha;
    mbedtls_sha256_init(&sha);
    unsigned long lastDataTime = millis();
    const unsigned long INACTIVITY_TIMEOUT = 30000;
    bool downloadOk = !image || !mbedtls_sha256_starts_ret(&sha, 0);

    while (downloadOk && (http.connected() || stream->available() > 0)) {
      // Break if we already reached known size
      if (totalSize > 0 && written >= (size_t)totalSize) break;

      size_t available = stream->available();
      if (available) {
        size_t count = min(available, sizeof(buff));
        if (totalSize > 0) count = min(count, (size_t)totalSize - written);
        int bytesRead = stream->readBytes(buff, count);
        if (bytesRead <= 0 || (image && mbedtls_sha256_update_ret(&sha, buff, bytesRead))) {
          downloadOk = false;
          break;
        }

        // Security check: Verify ESP32 image magic byte (0xE9) on the very first chunk
        if (written == 0) {
          const uint8_t ESP_IMAGE_MAGIC = 0xE9;
          if (buff[0] != ESP_IMAGE_MAGIC) {
            Serial.printf("OTA Aborted: Invalid firmware header magic byte (0x%02X != 0x%02X). Not an ESP32 binary.\n",
                          buff[0], ESP_IMAGE_MAGIC);
            downloadOk = false;
            break;
          }
        }

        size_t bytesWritten = Update.write(buff, bytesRead);
        if (bytesWritten != (size_t)bytesRead) {
          downloadOk = false;
          Serial.println("\nOTA Write Failed.");
          break;
        }
        written += bytesWritten;
        lastDataTime = millis();

        if (written % 102400 < 1024) {
          Serial.printf("  OTA progress: %d bytes written...\n", written);
        }
      } else {
        if (millis() - lastDataTime > INACTIVITY_TIMEOUT) {
          Serial.println("\nOTA stalled (30s timeout).");
          downloadOk = false;
          break;
        }
        delay(1); // Yield to system scheduler to prevent watchdog resets
      }
    }

    if (totalSize > 0 && written != (size_t)totalSize) downloadOk = false;
    if (image && downloadOk) downloadOk = verifyImage(sha, *image);
    mbedtls_sha256_free(&sha);
    if (downloadOk && written > 0) {
      if (Update.end(totalSize <= 0)) {
        Serial.printf("\nOTA Success! %d bytes written. Rebooting...\n", written);
        if (mqttClient.connected()) {
          mqttClient.publish(statusTopicPub.c_str(), "OTA_SUCCESS");
          mqttClient.loop();
          delay(500);
        }
        delay(1000);
        ESP.restart();
      } else {
        if (image) LittleFS.remove(attemptedImage);
        Serial.printf("OTA verify failed. Error: %d\n", Update.getError());
      }
    } else {
      Update.abort();
      Serial.printf("OTA download failed. Written: %d bytes\n", written);
    }

    http.end();
    if (attempt < MAX_RETRIES) { delay(5000); }
  }

  Serial.println("OTA FAILED after all attempts.");
  if (mqttClient.connected()) {
    mqttClient.publish(statusTopicPub.c_str(), "OTA_FAILED");
    mqttClient.loop();
  }
}

void performOTA(String url) {
  if (updating) return;
  updating = true;
  installImage(url, nullptr);
  updating = false;
}

static bool canRestartForUpdate() {
  return mqttClient.connected() && selfStatusOnline && !isRebooting && !isLampOn &&
      !isTouching && !tapCount && !isBonfireActive && !isPomodoroActive &&
      !breathing() && !calibration.active && time(nullptr) > 1700000000;
}

static void checkSecondaryUpdate(uint32_t tick) {
  if (!catchUp.eligible || updating || FIRMWARE_IS_BETA ||
      (ota_url != "https://www.linkedlamp.com" && ota_url != releaseBase)) return;
  if (!catchUp.begin(tick, canRestartForUpdate())) return;
  ReleaseImage image;
  const uint64_t target = catchUp.target;
  updating = true;
  if (latestImage(image)) {
    mqttClient.loop();
    if (catchUp.eligible && target == catchUp.target && canRestartForUpdate()) installImage(releaseBase, &image);
  }
  updating = false;
}
