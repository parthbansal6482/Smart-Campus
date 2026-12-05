#include "campus_mqtt.h"

CampusMqtt connection("relay", RELAY_MQTT_USER, RELAY_MQTT_PASSWORD);
constexpr size_t CHANNELS = sizeof(RELAY_PINS) / sizeof(RELAY_PINS[0]);
static_assert(CHANNELS >= 1 && CHANNELS <= 8, "Configure one to eight relay channels");
bool outputs[CHANNELS]{};
String lastCommandId;
uint64_t lastExpiry = 0;
uint32_t lastPublish;
uint32_t lastPublishAttempt;
bool stateDirty = true;

void setOutput(size_t index, bool on) {
  digitalWrite(RELAY_PINS[index], on != RELAY_ACTIVE_LOW ? HIGH : LOW);
  outputs[index] = on;
}

void sendState() {
  JsonDocument state;
  state["sentAt"] = epochMs();
  state["controllerSession"] = connection.session;
  if (lastCommandId.length()) state["commandId"] = lastCommandId;
  else state["commandId"] = nullptr;
  auto values = state["outputs"].to<JsonArray>();
  for (bool on : outputs) values.add(on);
  if (connection.publish("state", state)) {
    lastPublish = millis();
    stateDirty = false;
  }
}

void onCommand(char* topic, byte* payload, unsigned int length) {
  if (connection.topic("command") != topic) return;
  JsonDocument command;
  if (deserializeJson(command, payload, length)) return;
  const char* id = command["id"] | "";
  const char* session = command["controllerSession"] | "";
  const uint64_t expires = command["expiresAt"] | uint64_t(0);
  const uint64_t now = epochMs();
  if (strlen(id) != 36 || strcmp(session, connection.session) != 0 || now < CLOCK_READY_MS ||
      expires <= now || expires - now > 15000 || !command["offAll"].is<bool>()) return;
  if (lastCommandId == id) {
    stateDirty = true;
    return;
  }
  if (expires <= lastExpiry) return;
  if (command["offAll"].as<bool>()) {
    for (size_t i = 0; i < CHANNELS; i++) setOutput(i, false);
  } else {
    const size_t channel = command["channel"] | 0;
    if (channel < 1 || channel > CHANNELS || !command["on"].is<bool>()) return;
    setOutput(channel - 1, command["on"].as<bool>());
  }
  lastCommandId = id;
  lastExpiry = expires;
  stateDirty = true;
}

void setup() {
  Serial.begin(115200);
  for (size_t i = 0; i < CHANNELS; i++) {
    digitalWrite(RELAY_PINS[i], RELAY_ACTIVE_LOW ? HIGH : LOW);
    pinMode(RELAY_PINS[i], OUTPUT);
    setOutput(i, false);
  }
  connection.begin();
  connection.mqtt.setCallback(onCommand);
}

void loop() {
  if (connection.poll()) {
    lastCommandId = "";
    lastExpiry = 0;
    if (!connection.mqtt.subscribe(connection.topic("command").c_str(), 1)) connection.mqtt.disconnect();
    stateDirty = true;
  }
  const uint32_t now = millis();
  if (connection.mqtt.connected() && now - lastPublishAttempt >= 250 &&
      (stateDirty || now - lastPublish >= HEARTBEAT_MS)) {
    lastPublishAttempt = now;
    sendState();
  }
  delay(20);
}
