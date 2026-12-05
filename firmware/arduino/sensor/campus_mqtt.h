#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <PubSubClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <sys/time.h>
#ifdef PLATFORMIO
#include <secrets.h>
#else
#include "secrets.h"
#endif

constexpr uint32_t HEARTBEAT_MS = 10000;
constexpr uint64_t CLOCK_READY_MS = 1700000000000ULL;

inline uint64_t epochMs() {
  timeval now{};
  gettimeofday(&now, nullptr);
  return uint64_t(now.tv_sec) * 1000 + now.tv_usec / 1000;
}

class CampusMqtt {
  WiFiClientSecure tls;

 public:
  CampusMqtt(const char* role, const char* user, const char* password)
    : mqtt(tls), role(role), user(user), password(password) {}

  void begin() {
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    configTime(0, 0, "pool.ntp.org", "time.google.com");
    tls.setCACert(MQTT_CA);
    tls.setHandshakeTimeout(5);
    mqtt.setServer(MQTT_HOST, MQTT_PORT);
    mqtt.setBufferSize(768);
    mqtt.setSocketTimeout(3);
    mqtt.setKeepAlive(15);
  }

  // Returns true on a new MQTT session so the caller can publish fresh state.
  bool poll() {
    if (mqtt.connected()) {
      mqtt.loop();
      return false;
    }
    if (WiFi.status() != WL_CONNECTED || epochMs() < CLOCK_READY_MS) return false;
    const uint32_t now = millis();
    if (attempted && now - lastAttempt < 5000) return false;
    attempted = true;
    lastAttempt = now;
    char id[48];
    snprintf(id, sizeof(id), "campus-%s-%llx", role, static_cast<unsigned long long>(ESP.getEfuseMac()));
    if (!mqtt.connect(id, user, password)) {
      Serial.printf("MQTT connection failed (state %d)\n", mqtt.state());
      return false;
    }
    snprintf(session, sizeof(session), "%08lx%08lx", static_cast<unsigned long>(esp_random()),
      static_cast<unsigned long>(esp_random()));
    return true;
  }

  String topic(const char* kind) const {
    return String("smart-campus/v1/rooms/") + ROOM_ID + "/" + kind;
  }

  bool publish(const char* kind, const JsonDocument& document) {
    char payload[512];
    const size_t bytes = measureJson(document);
    if (bytes >= sizeof(payload)) return false;
    serializeJson(document, payload, sizeof(payload));
    return mqtt.publish(topic(kind).c_str(), payload, false);
  }

  PubSubClient mqtt;
  char session[17]{};

 private:
  const char* role;
  const char* user;
  const char* password;
  uint32_t lastAttempt = 0;
  bool attempted = false;
};
