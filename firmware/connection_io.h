#pragma once
#include <esp_sntp.h>

// During an upgrade the retained primary statuses select the session topic.
static bool waitingForSession;

// Both hardware variants use the same retained state, clock and brightness.
// Keep a validated snapshot through a software restart without writing flash.
static RTC_NOINIT_ATTR char rtcBreath[44];
static LampConnection breath;
static uint32_t lastBreathFrame;
static BreathClock pendingBreathClock, activeBreathClock;

static void writeBreathColor(float r, float g, float b);
static bool breathing() { return breath.mode == LampConnection::Breathe; }

static void startBreath(const LampConnection &session, const char *payload) {
  extinguishBonfire(false, "breathe_override");
  stopPomodoro(false, "breathe_override");
  breath = session;
  activeBreathClock = pendingBreathClock.matches(session.epoch, millis()) ? pendingBreathClock : BreathClock();
  pendingBreathClock = BreathClock();
  if (payload != rtcBreath) strlcpy(rtcBreath, payload, sizeof(rtcBreath));
  isLampOn = true;
  isPulsing = isTransitioning = isColorCycling = false;
  isSendFlashing = isColorPickFlashing = false;
  longPressTriggered = isCyclingColors = false;
  lastBreathFrame = 0;
}

static void stopBreath(const char *publish = nullptr) {
  if (!breathing()) return;
  breath = LampConnection();
  activeBreathClock = BreathClock();
  rtcBreath[0] = 0;
  isLampOn = false;
  setRGB(0, 0, 0);
  if (publish && !waitingForSession && mqttClient.connected()) mqttClient.publish(connectionsTopic.c_str(), publish, true);
}

static void renderBreath() {
  const uint32_t tick = millis();
  if (lastBreathFrame && tick - lastBreathFrame < 20) return;
  lastBreathFrame = tick;
  const uint64_t now = activeBreathClock.now(getEpochMs(), tick);
  if (now < 1000000000000ULL) return; // Retained start on a cold boot still needs NTP.
  if (breath.expired(now)) return stopBreath();
  if (nightModeEnabled && isNighttime()) return stopBreath("OFF:NIGHT");

  // #5BB8A6 through the same calibration and gamma as a normal signal.
  const float scale = breath.breathLevel(now) * dayMaxBrightness / (255.0f * 255.0f);
  writeBreathColor(91 * scale, 184 * scale, 166 * scale);
}

static void connectionMessage(const String &msg) {
  static uint64_t probeId = UINT64_MAX;
  static uint32_t probeTick = 0;
  const uint32_t tick = millis();
  if (msg == "BNTP") {
    // Restart the existing SNTP client asynchronously. Do not block MQTT
    // while waiting for a server, or restart again on a rapid retry.
    static uint32_t lastRequest = 0;
    if (!lastRequest || tick - lastRequest >= 15000) {
      lastRequest = tick;
      if (!esp_sntp_restart()) {
        configTzTime(userTimezone.c_str(), "pool.ntp.org", "time.nist.gov", "time.google.com");
      }
      Serial.println("Co-Breathe requested an NTP refresh.");
    }
    return;
  }
  if (msg.startsWith("BTIME:")) {
    const unsigned owner = device_id[0] - 'A';
    const unsigned lamp = owner < 2 ? owner + (isSupplementary ? 2 : 0) : 2 * owner + isSupplementary;
    const auto clock = BreathClock::parse(msg.c_str(), lamp, tick, probeId, probeTick);
    if (clock.start) pendingBreathClock = clock;
    return;
  }
  uint64_t now = getEpochMs();
  // A transient clock check never replaces the retained session. All online
  // lamps answer before start. A joining phone only needs one primary.
  if (msg.startsWith("BCLK?:")) {
    if (msg.length() != 16 || msg[14] != ':' ||
        (msg[15] != '*' && (isSupplementary || msg[15] != device_id[0]))) return;
    for (int i = 6; i < 14; ++i) if (!isxdigit(msg[i])) return;
    if (msg[15] == '*') {
      probeId = strtoul(msg.c_str() + 6, nullptr, 16);
      probeTick = tick;
    } else if (breathing()) now = activeBreathClock.now(now, tick);
    String reply = "BCLK!:" + msg.substring(6, 14) + ":" + device_id +
                   (isSupplementary ? "2:" : ":") + String(now >= 1000000000000ULL ? now : 0ULL);
    mqttClient.publish(connectionsTopic.c_str(), reply.c_str(), false);
    return;
  }
  const LampConnection session = LampConnection::parse(msg.c_str());
  if (session.mode == LampConnection::Invalid) return;
  if (session.mode == LampConnection::Breathe) {
    if (breathing() && msg == rtcBreath) now = activeBreathClock.now(now, tick);
    else if (pendingBreathClock.matches(session.epoch, tick)) now = pendingBreathClock.now(now, tick);
  }
  if (session.mode == LampConnection::Idle || session.expired(now)) {
    // A lamp may have missed an entire intervening mode while offline.
    stopBreath();
    extinguishBonfire(false, "connections_idle");
    stopPomodoro(false, "connections_idle");
  } else if (now >= 1000000000000ULL && nightModeEnabled && isNighttime()) {
    stopBreath();
    extinguishBonfire(false, "night");
    stopPomodoro(false, "night");
    mqttClient.publish(connectionsTopic.c_str(), "OFF:NIGHT", true);
  } else if (session.mode == LampConnection::Breathe) {
    if (!breathing() || msg != rtcBreath) startBreath(session, msg.c_str());
  } else {
    stopBreath();
    if (session.mode == LampConnection::Bonfire) {
      if (!isBonfireActive || lastBonfireLogEpoch != session.epoch) startBonfire(session.epoch);
    } else if (!isPomodoroActive || pomoStartEpoch != session.epoch ||
               pomoTotalMin != session.total || pomoWorkMin != session.work || pomoBreakMin != session.rest) {
      startPomodoro(session.epoch, session.total, session.work, session.rest);
    }
  }
}
