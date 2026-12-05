#include <DHT.h>
#include "campus_mqtt.h"

CampusMqtt connection("sensor", "sensor", "sensor12");
DHT dht(DHT_PIN, DHT22);

constexpr uint32_t PIR_WARMUP_MS = 60000;
uint32_t startedAt;
uint32_t lastDhtRead;
uint32_t lastPublish;
uint32_t lastPublishAttempt;
float temperature = NAN;
float humidity = NAN;
int observedMotion = -2;
uint32_t motionCycle = 0;
bool sendImmediately = false;

void setup() {
  Serial.begin(115200);
  pinMode(PIR_PIN, INPUT);
  dht.begin();
  startedAt = millis();
  lastDhtRead = startedAt;
  connection.begin();
}

void loop() {
  if (connection.poll()) sendImmediately = true;
  const uint32_t now = millis();
  if (now - lastDhtRead >= HEARTBEAT_MS) {
    lastDhtRead = now;
    temperature = dht.readTemperature();
    humidity = dht.readHumidity();
  }
  const int motion = now - startedAt < PIR_WARMUP_MS ? -1 : digitalRead(PIR_PIN) == HIGH;
  if (motion != observedMotion) {
    observedMotion = motion;
    motionCycle++;
    sendImmediately = true;
  }
  if (connection.mqtt.connected() && now - lastPublishAttempt >= 250 &&
      (sendImmediately || now - lastPublish >= HEARTBEAT_MS)) {
    lastPublishAttempt = now;
    JsonDocument data;
    data["sentAt"] = epochMs();
    data["sensorSession"] = connection.session;
    data["motionCycle"] = motionCycle;
    auto readings = data["readings"].to<JsonObject>();
    if (isfinite(temperature)) readings["temperatureC"] = temperature;
    else readings["temperatureC"] = nullptr;
    if (isfinite(humidity)) readings["humidityPercent"] = humidity;
    else readings["humidityPercent"] = nullptr;
    if (motion < 0) readings["motion"] = nullptr;
    else readings["motion"] = motion == 1;
    if (connection.publish("telemetry", data)) {
      lastPublish = now;
      sendImmediately = false;
    }
  }
  delay(20);
}
