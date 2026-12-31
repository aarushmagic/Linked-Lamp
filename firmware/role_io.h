#pragma once

static bool primaryFound;

static void roleDetectCallback(char *topic, byte *payload, unsigned int length) {
  const String message((char *)payload, length);
  if (message != "ONLINE" && message != "OFFLINE" &&
      !message.startsWith("ONLINE:") && !message.startsWith("OFFLINE:")) return;
  const String source(topic);
  if (source == lampTopic(device_id, "status") ||
      (joiningPair && source == "linkedlamp/" + device_id + "/status")) primaryFound = true;
}

void detectRole() {
  // Only look outside this username when the installer identified a 1.x
  // pair. Otherwise an unrelated retained A/B on a shared server could
  // silently turn a brand-new primary into a secondary.
  joiningPair = joiningPair && (device_id == "A" || device_id == "B");
  const String primary = lampTopic(device_id, "status");
  const String legacy = "linkedlamp/" + device_id + "/status";
  primaryFound = false;
  mqttClient.setCallback(roleDetectCallback);
  if (!mqttClient.subscribe(primary.c_str()) ||
      (joiningPair && mqtt_delimiter == "/" && !mqttClient.subscribe(legacy.c_str()))) {
    mqttClient.disconnect();
    mqttClient.setCallback(mqttCallback);
    return;
  }
  const uint32_t start = millis();
  while (millis() - start < 3000 && mqttClient.loop() && !primaryFound) delay(50);
  const bool connected = mqttClient.connected();
  mqttClient.disconnect();
  mqttClient.setCallback(mqttCallback);
  if (!connected) return;
  role = primaryFound ? "secondary" : "primary";
  if (joiningPair) upgradingPair = migratedPair = true;
  saveState();
  Serial.println("Role saved: " + role);
  delay(500);
  ESP.restart();
}
