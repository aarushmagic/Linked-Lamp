#pragma once
#include "signals.h"
#include "ota_rollback.h"

static Signals::History tapHistory;
static Signals::ReceiptQueue receipts;
static Signals::LegacyCopy legacyCopy;
static bool historyReceived;
static uint32_t pairTime;
static String colorsTopic, timeTopic;
static bool settingsReceived;
static uint32_t subscribedAt;
static bool upgradingPair, migratedPair, joiningPair;
static uint8_t oldLamps, newLamps;

// A USB reflash may move a board to another person. Keep its calibration
// and Wi-Fi, but let the new group determine the role and lamp settings.
static bool changesOwner(const JsonDocument &doc) {
  return !device_id.equalsIgnoreCase(doc["device_id"] | "A") ||
         !mqtt_server.equalsIgnoreCase(doc["mqtt_server"] | "") ||
         mqtt_port != (doc["mqtt_port"] | 8883) || mqtt_user != (doc["mqtt_user"] | "") ||
         mqtt_delimiter != (doc["delimeter"] | "/");
}

static bool writeSerialConfig(const JsonDocument &doc) {
  File file = LittleFS.open("/config.tmp", "w");
  if (!file) return false;
  const size_t written = serializeJsonPretty(doc, file);
  file.close();
  return written == measureJsonPretty(doc) && LittleFS.rename("/config.tmp", "/config.json");
}

static String groupPrefix() {
  return mqtt_user + (mqtt_delimiter == "_" ? "/f/ll_" : "/linkedlamp/");
}

static String lampTopic(const String &lamp, const char *suffix) {
  return groupPrefix() + lamp + mqtt_delimiter + suffix;
}

static String lampId() {
  return device_id + (isSupplementary ? "2" : "");
}

static const char *migrationSuffix() {
  return upgradingPair ? ":m" : migratedPair ? ":u" : "";
}

static String onlineStatus() {
  return String("ONLINE:") + HW_TYPE + ":" + FIRMWARE_VERSION_STR + migrationSuffix();
}

static void announceOnline() {
  const String status = onlineStatus();
  selfStatusOnline = false;
  lastStatusCheck = millis();
  otaBoot.statusSent = mqttClient.publish(statusTopicPub.c_str(), status.c_str(), true);
  if (otaBoot.statusSent) Serial.println("Published " + status + " status to " + statusTopicPub);
}

static String offlineStatus() {
  return String("OFFLINE:") + FIRMWARE_VERSION_STR + migrationSuffix();
}

static void setupGroup() {
  device_id.toUpperCase();
  if (device_id.length() != 1 || !Signals::owner(device_id[0]) ||
      !mqtt_user.length() || mqtt_user.indexOf('#') >= 0 || mqtt_user.indexOf('+') >= 0 ||
      (mqtt_delimiter != "/" && mqtt_delimiter != "_")) {
    Serial.println("Invalid group configuration. Use one owner ID from A through E.");
    return;
  }
  triggerTopicSub = lampTopic(device_id, "color_trigger");
  settingsTopicSub = lampTopic(device_id, "settings");
  calibrationTopic = lampTopic(device_id, "calibration");
  statusTopicPub = lampTopic(lampId(), "status");
  timeTopic = lampTopic(lampId(), "time");
  colorsTopic = groupPrefix() + "colors";
  connectionsTopic = groupPrefix() + "connections";
}

static String otherOwner() { return device_id == "A" ? "B" : "A"; }

static bool legacyPeer() {
  const uint8_t peerMask = device_id == "A" ? 0x0a : 0x05;
  return upgradingPair && (oldLamps & ~newLamps & peerMask);
}

// Only upgraded A/B installations need a transition. A retained v2 status,
// including an offline will, supersedes the same physical lamp's old status.
// Use just one session topic at a time so old snapshots cannot restart a timer.
static void selectSession() {
  const String next = (oldLamps & ~newLamps & 3) ? String("linkedlamp/connections") : groupPrefix() + "connections";
  if (!waitingForSession && next == connectionsTopic) return;
  if (!waitingForSession) mqttClient.unsubscribe(connectionsTopic.c_str());
  connectionsTopic = next;
  waitingForSession = false;
  mqttClient.subscribe(connectionsTopic.c_str(), 1);
}

static void pairStatus(const String &topic, const String &msg) {
  if (!upgradingPair || !topic.endsWith("status")) return;
  const bool slash = mqtt_delimiter == "/";
  const bool legacy = slash ? !topic.startsWith(groupPrefix()) :
      !msg.startsWith("OFFLINE:") && msg.lastIndexOf(':') == msg.indexOf(':');
  if (msg.length() && !msg.startsWith("ONLINE") && !msg.startsWith("OFFLINE")) return;
  for (unsigned i = 0; i < 4; ++i) {
    const String id = String(char('A' + i % 2)) + (i >= 2 ? "2" : "");
    if (topic != (legacy && slash ? "linkedlamp/" + id + "/status" : lampTopic(id, "status"))) continue;
    uint8_t &mask = legacy ? oldLamps : newLamps;
    if (!slash) {
      oldLamps &= ~(1 << i);
      newLamps &= ~(1 << i);
    }
    if (msg.length() && !(legacy && i >= 2 && msg.startsWith("OFFLINE"))) mask |= 1 << i;
    else mask &= ~(1 << i);
    break;
  }
  if (!slash || waitingForSession) return;
  // All group members must follow the primary lamps' session namespace.
  // An unplugged or outdated second lamp cannot speak for its owner.
  selectSession();
}

static void subscribePhysicalStatus() {
  mqttClient.subscribe(statusTopicPub.c_str());
  if (isSupplementary) mqttClient.subscribe(lampTopic(device_id, "status").c_str());
}

static void subscribeGroup() {
  settingsReceived = false;
  historyReceived = false;
  legacyCopy.pending = false;
  subscribedAt = millis();
  oldLamps = newLamps = 0;
  catchUp.eligible = false;
  waitingForSession = upgradingPair && mqtt_delimiter == "/";
  connectionsTopic = groupPrefix() + "connections";
  mqttClient.subscribe(timeTopic.c_str());
  mqttClient.subscribe(colorsTopic.c_str());
  mqttClient.subscribe(triggerTopicSub.c_str());
  mqttClient.subscribe(calibrationTopic.c_str());
  mqttClient.subscribe(settingsTopicSub.c_str());
  if (!waitingForSession) mqttClient.subscribe(connectionsTopic.c_str(), 1);
  if (!upgradingPair) {
    subscribePhysicalStatus();
  } else if (mqtt_delimiter == "/") {
    mqttClient.subscribe(lampTopic("+", "status").c_str());
    mqttClient.subscribe("linkedlamp/+/status");
    mqttClient.subscribe(("linkedlamp/" + device_id + "/color_trigger").c_str());
    mqttClient.subscribe(("linkedlamp/" + device_id + "/settings").c_str());
  } else {
    for (const char *id : {"A", "B", "A2", "B2"}) mqttClient.subscribe(lampTopic(id, "status").c_str());
  }
}

static void checkGroup() {
  // Recover a lost retained echo well before the pending boot times out.
  if (otaBoot.pending && (!otaBoot.statusSent || !selfStatusOnline) &&
      millis() - lastStatusCheck >= 15000) announceOnline();

  // Start the blocking download outside the PubSubClient callback. This
  // releases the callback stack before the HTTPS handshake and flash write.
  if (requestedUpdate.length()) {
    String url = requestedUpdate;
    requestedUpdate = "";
    performOTA(url);
    return;
  }
  // Merge the retained history before any tap or imported settings overwrite
  // it. A brand-new lamp with no snapshot can still confirm within a second.
  const uint32_t tick = millis();
  if (waitingForSession && tick - subscribedAt >= 1500) selectSession();
  if (!historyReceived && tick - subscribedAt < 1000) return;
  if (pairTime) {
    const char sender = device_id == "A" ? 'B' : 'A';
    if (pairTime > tapHistory.seconds[sender - 'A']) {
      char payload[66];
      tapHistory.record(sender, "00000000", pairTime, payload);
      if (!receipts.count) mqttClient.publish(timeTopic.c_str(), payload, true);
    }
    pairTime = 0;
  }
  if (const auto *item = receipts.next(tick)) {
    char payload[66];
    tapHistory.record(item->sender, item->token, item->seconds, payload);
    if (mqttClient.publish(timeTopic.c_str(), payload, true)) receipts.pop();
  }

  // Give retained settings priority over defaults, particularly for a new
  // secondary and for edits made while the lamp was disconnected.
  if (millis() - subscribedAt < 3000) return;
  if (!settingsReceived && (!isSupplementary || millis() - subscribedAt >= 6000)) {
    settingsReceived = true;
    publishSettingsViaMQTT();
  }
  if (upgradingPair && (newLamps & 3) == 3 && !(oldLamps & ~newLamps)) {
    upgradingPair = false;
    saveState();
    if (mqtt_delimiter == "/") {
      mqttClient.unsubscribe("linkedlamp/+/status");
      mqttClient.unsubscribe(("linkedlamp/" + device_id + "/color_trigger").c_str());
      mqttClient.unsubscribe(("linkedlamp/" + device_id + "/settings").c_str());
      mqttClient.unsubscribe(lampTopic("+", "status").c_str());
      subscribePhysicalStatus();
    } else {
      for (const char *id : {"A", "B", "A2", "B2"})
        if (lampId() != id && device_id != id) mqttClient.unsubscribe(lampTopic(id, "status").c_str());
      if (!isSupplementary) publishSettingsViaMQTT();
    }
    mqttClient.publish(statusTopicPub.c_str(), onlineStatus().c_str(), true);
  }
  // An older partner must not block an owner's two current-generation
  // lamps from staying in sync with each other.
  if (isSupplementary && !otaBoot.pending && tick - subscribedAt >= 45000) checkSecondaryUpdate(tick);
}

static void sendTap() {
  char id[9];
  snprintf(id, sizeof(id), "%08lx", (unsigned long)esp_random());
  String signal = device_id + ":" + id + ":" + defaultColor;
  mqttClient.publish(colorsTopic.c_str(), signal.c_str());
  if (legacyPeer()) {
    const String topic = mqtt_delimiter == "/" ? "linkedlamp/" + otherOwner() + "/color_trigger"
                                                : lampTopic(otherOwner(), "color_trigger");
    mqttClient.publish(topic.c_str(), defaultColor.c_str());
  }
}

static void acknowledgeTap(char sender, const char *token) {
  const time_t now = time(nullptr);
  receipts.push(sender, token, now >= 1000000000 ? now : 0);
}

// Old pairs kept the last tap in retained settings. It always came from
// the opposite owner. Never replay an older timestamp over a live receipt.
static void importPairTime(const JsonDocument &doc) {
  const uint32_t last = doc["lastTapTimestamp"] | 0UL;
  if (Signals::synced(last) && last > pairTime) pairTime = last;
}

static void parseColorCycle(const String &payload) {
  cycleEntryCount = Signals::decodeCycle(payload.c_str(), cycleEntries);
  // Load schedule brightness thresholds
  bool isNight = nightModeEnabled && isNighttime();
  if (isNight) {
    currentMaxBrightness = nightMaxBrightness;
    lampDurationMs = (unsigned long)nightLampOnTimeMinutes * 60000UL;
    if (nightMaxBrightness == 0) {
      Serial.println("Nighttime mode: lamp kept OFF (brightness=0).");
      return;
    }
  } else {
    currentMaxBrightness = dayMaxBrightness;
    lampDurationMs = (unsigned long)lampOnTimeMinutes * 60000UL;
  }

  // Apply cycling execution parameters
  cycleCurrentIndex = 0;
  cyclePhase = CYCLE_HOLD;
  cycleStepStartMs = millis();
  isColorCycling = true;
  isTransitioning = false;

  // Set first color
  currentR = cycleEntries[0].r;
  currentG = cycleEntries[0].g;
  currentB = cycleEntries[0].b;

  isLampOn = true;
  lampOnStartTime = millis();
  isPulsing = true;
  pulseStartTime = millis();

  // Flush initial cycle target to hardware
  float initCycleFactor = (float)currentMaxBrightness / 255.0f;
  setRGBFloat(((float)currentR / 255.0f) * initCycleFactor,
              ((float)currentG / 255.0f) * initCycleFactor,
              ((float)currentB / 255.0f) * initCycleFactor);

  Serial.println("Color Cycle started!");
}

void mqttCallback(char* topic, byte* payload, unsigned int length) {
  if (calibrationTopic == topic) {
    calibrationMessage(payload, length);
    return;
  }
  String topicStr(topic);
  String msg((char*)payload, length);

  Serial.printf("MQTT [%s] %u bytes\n", topic, length);

  if (upgradingPair && mqtt_delimiter == "/" && topicStr == "linkedlamp/" + device_id + "/settings") {
    JsonDocument doc;
    if (!deserializeJson(doc, msg)) importPairTime(doc);
    mqttClient.unsubscribe(topicStr.c_str());
    return;
  }
  if (topicStr == connectionsTopic) {
    connectionMessage(msg);
    return;
  }

  if (topicStr == triggerTopicSub) {
    // Handle OTA firmware update commands
    if (msg.startsWith("OTA:")) {
      String url = msg.substring(4);
      url.trim();
      Serial.println("OTA triggered via color_trigger! URL: " + url);

      // Ensure the URL targets an authorized source over HTTPS
      if (!isAuthorizedOTAUrl(url)) {
        Serial.println("OTA Blocked: Trigger URL failed authorization check (" + url + ")");
        return;
      }

      // Preserve the previous image until this boot has been confirmed.
      if (!updating && !otaBoot.pending) requestedUpdate = url;
      return;
    }

    // A non-retained OFF command dismisses this side's active signal without
    // updating tap history or affecting Bonfire/Pomodoro sessions.
    if (msg.startsWith("OFF:")) {
      if (msg == "OFF:" + device_id) {
        dismissSignal();
      }
      return;
    }

    // A non-retained TOUCH command toggles only the
    // targeted lamp's touch sensor and saves to flash without updating tap history.
    if (msg.startsWith("TOUCH:")) {
      if (msg == "TOUCH:" + device_id + (isSupplementary ? "2" : "")) {
        touchEnabled = !touchEnabled;
        saveState();
        Serial.println(String("[MQTT] Touch sensor is now ") + (touchEnabled ? "ENABLED." : "DISABLED."));
      }
      return;
    }

  }

  if (topicStr == timeTopic) {
    if (tapHistory.merge(msg.c_str())) historyReceived = true;
    return;
  }
  if (topicStr.endsWith("status")) {
    pairStatus(topicStr, msg);
    if (isSupplementary && topicStr == lampTopic(device_id, "status")) {
      catchUp.observe(msg.c_str(), LampGroup::stableVersion(FIRMWARE_VERSION_STR), millis());
    }
  }

  const bool shared = topicStr == colorsTopic;
  const bool oldTap = legacyPeer() && topicStr == (mqtt_delimiter == "/" ?
                      "linkedlamp/" + device_id + "/color_trigger" : triggerTopicSub);
  if (shared || oldTap) {
    if (msg.length() != length || (shared ? !Signals::accepts(msg.c_str(), device_id[0])
                                         : !Signals::valid(msg.c_str()))) return;
    const char sender = shared ? msg[0] : otherOwner()[0];
    char token[9] = "00000000";
    if (shared) {
      memcpy(token, msg.c_str() + 2, 8);
      msg.remove(0, 11);
    }
    if (legacyPeer() && sender == otherOwner()[0] &&
        legacyCopy.duplicate(shared, msg.c_str(), millis())) return;
    if (breathing()) return;

    // If Co-Pomodoro is active: ignore incoming taps & cycles (do NOT update tap history)
    if (isPomodoroActive) {
      Serial.println("Signal ignored during active Co-Pomodoro.");
      return;
    }

    // Bonfire taps already use connections. A delayed group color must
    // never make every receiver publish a competing retained log.
    if (isBonfireActive) {
      if (oldTap) addBonfireLog(!isSupplementary);
      return;
    }

    acknowledgeTap(sender, token);
    if (msg.startsWith("CC:")) {
      parseColorCycle(msg);
      return;
    }
    isColorCycling = false; // Stop any active cycle immediately
    String hexColor = msg;
    if (hexColor.startsWith("#")) hexColor.remove(0, 1);
    long number = strtol(hexColor.c_str(), NULL, 16);
    uint8_t newR = (number >> 16) & 0xFF;
    uint8_t newG = (number >> 8)  & 0xFF;
    uint8_t newB =  number        & 0xFF;

    bool isNight = nightModeEnabled && isNighttime();

    if (isNight) {
      currentMaxBrightness = nightMaxBrightness;
      lampDurationMs = (unsigned long)nightLampOnTimeMinutes * 60000UL;

      if (nightMaxBrightness == 0) {
        Serial.println("Nighttime mode: lamp kept OFF (brightness=0).");
        return;
      }
    } else {
      currentMaxBrightness = dayMaxBrightness;
      lampDurationMs = (unsigned long)lampOnTimeMinutes * 60000UL;
    }

    if (!isLampOn) {
      if (ambientModeEnabled && !(nightModeEnabled && isNighttime())) {
        float curMaxFactor = (float)max(1, currentMaxBrightness) / 255.0f;
        currentR = (uint8_t)min(255.0f, lastAmbOutR / curMaxFactor * 255.0f + 0.5f);
        currentG = (uint8_t)min(255.0f, lastAmbOutG / curMaxFactor * 255.0f + 0.5f);
        currentB = (uint8_t)min(255.0f, lastAmbOutB / curMaxFactor * 255.0f + 0.5f);
      } else {
        currentR = 0;
        currentG = 0;
        currentB = 0;
      }
    }

    startColorTransition(newR, newG, newB);

    isLampOn = true;
    lampOnStartTime = millis();
    isPulsing = true;
    pulseStartTime = millis();
    Serial.println("Trigger received! Lamp ON with gradual transition.");

  } else if (topicStr == settingsTopicSub) {
    parseSettings(msg);

  } else if (topicStr == statusTopicPub) {
    if (msg.startsWith("ONLINE")) {
      selfStatusOnline = !otaBoot.pending || msg == onlineStatus();
    } else if (!msg.startsWith("OTA_")) {
      selfStatusOnline = false;
      String onlineMsg = onlineStatus();
      mqttClient.publish(statusTopicPub.c_str(), onlineMsg.c_str(), true);
      Serial.println("Detected stale OFFLINE status — corrected to ONLINE.");
    }
  }
}
