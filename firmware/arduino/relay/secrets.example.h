#pragma once

// Copy to secrets.h. Set only the MQTT credentials needed for each board when flashing it.
constexpr char WIFI_SSID[] = "";
constexpr char WIFI_PASSWORD[] = "";
constexpr char MQTT_HOST[] = "your-deployment.emqxsl.com";
constexpr uint16_t MQTT_PORT = 8883;
constexpr char SENSOR_MQTT_USER[] = "";
constexpr char SENSOR_MQTT_PASSWORD[] = "";
constexpr char RELAY_MQTT_USER[] = "";
constexpr char RELAY_MQTT_PASSWORD[] = "";
constexpr char ROOM_ID[] = "00000000-0000-0000-0000-000000000000";
constexpr char MQTT_CA[] = R"PEM(
Paste the broker CA certificate PEM here, including its BEGIN and END lines.
)PEM";

constexpr uint8_t DHT_PIN = 27;
constexpr uint8_t PIR_PIN = 26;
constexpr uint8_t RELAY_PINS[] = {16, 17, 18, 19};
constexpr bool RELAY_ACTIVE_LOW = true;
