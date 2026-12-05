# ClassElcManage ESP32 setup

Each classroom uses one sensor ESP32 and one relay ESP32. The sensor publishes DHT22 temperature and humidity and PIR motion. The relay controller receives commands and reports its output states. The Smart Campus backend runs the adjustable no-motion timer.

## Configure the broker and homelab

1. Create a private EMQX Cloud Serverless deployment and download its CA certificate. Use the deployment hostname for TLS and set a zero spend limit if you want to stay within the free quota.
2. Create separate MQTT credentials for the backend, sensor, and relay controller. In the dashboard, open **ClassElcManage**, select your classroom, and copy its ID from **ESP32 setup**. If no classroom exists yet, create a building and room in **Classrooms**.
3. Set topic permissions using the table below. Replace `ROOM_ID` with the exact UUID and deny other topics for each credential. Repeat the device credentials and their permissions per room.

| Account | Publish | Subscribe |
| --- | --- | --- |
| Backend | `smart-campus/v1/rooms/+/command` | `smart-campus/v1/rooms/+/telemetry`, `smart-campus/v1/rooms/+/state` |
| Sensor | `smart-campus/v1/rooms/ROOM_ID/telemetry` | |
| Relay | `smart-campus/v1/rooms/ROOM_ID/state` | `smart-campus/v1/rooms/ROOM_ID/command` |

Use topic-filter authorization for the backend rules so they cover each room's concrete publish topic and the two wildcard subscriptions. Create the device rules with concrete room IDs.

4. On the homelab, add the backend broker values to `backend/.env`. The root `.env` continues to hold the existing Compose configuration.

```dotenv
ELECTRICAL_MQTT_URL=mqtts://YOUR_EMQX_HOST:8883
ELECTRICAL_MQTT_USERNAME=YOUR_BACKEND_MQTT_USER
ELECTRICAL_MQTT_PASSWORD=YOUR_BACKEND_MQTT_PASSWORD
ELECTRICAL_MQTT_CA_PEM="-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----"
```

Supply the full CA PEM with line breaks written as `\n`. Keep `backend/.env` and device credentials out of Git. Copy the updated checkout to the homelab and rebuild from its root.

```bash
docker compose up -d --build --wait
docker compose logs --tail 50 backend migrate
```

The existing Compose stack passes `backend/.env` into the API and applies the classroom electrical migration. Start the updated dashboard on your laptop using the same homelab API configuration as before.

## Build and flash

### Arduino IDE

1. Install the **esp32 by Espressif Systems** board package in Boards Manager. In Library Manager, install **PubSubClient** and **ArduinoJson 7** for both boards. For the sensor board, also install **DHT sensor library by Adafruit** and **Adafruit Unified Sensor**.
2. Open `arduino/sensor/sensor.ino` for the DHT22/PIR board or `arduino/relay/relay.ino` for the relay board. Keep each sketch in its own folder with its companion headers.
3. In that sketch folder, copy `secrets.example.h` to `secrets.h`. Fill in Wi-Fi, the broker hostname and CA, the classroom ID, and the MQTT credentials for that board. Set the pins and relay polarity for your hardware.
4. Select your board and USB port in Arduino IDE, then click **Upload**. Serial Monitor runs at **115200 baud**.

### PlatformIO

Install PlatformIO Core or the VS Code PlatformIO extension. From this directory, copy `include/secrets.example.h` to `include/secrets.h`. Set Wi-Fi, the EMQX hostname and CA, the room ID, and that board's MQTT username and password before flashing it. Leave the other device's credentials blank in that build.

```bash
pio run -e sensor
pio run -e relay
pio run -e sensor -t upload --upload-port COM3
pio run -e relay -t upload --upload-port COM4
```

Use the actual upload ports. The build targets default to a generic ESP32 Dev Module. Check your board pinout before changing GPIOs. The defaults are DHT22 data on GPIO27, PIR signal on GPIO26, and four relay control outputs on GPIO16, GPIO17, GPIO18, and GPIO19. Change `RELAY_PINS` to configure one to eight channels and set `RELAY_ACTIVE_LOW` to match your relay module.

Bench-test with LEDs or low-voltage loads. Confirm 3.3 V logic compatibility and, for a bare DHT22, use the required pull-up on the data line. Check each relay output during reset because GPIOs can float before firmware starts. Use qualified electrical installation for classroom mains wiring.

## Verify the classroom

1. Wait for both devices to appear online. PIR readings stay unknown during the first 60 seconds while the sensor warms up.
2. Switch to **Manual override**, label your outputs, and turn them on individually. Verify that the dashboard waits for acknowledgement and shows the reported output state and time on.
3. Temporarily set the delay to one minute and switch back to **Automatic**. Motion restarts the clear interval. After a full minute of fresh no-motion readings, every output should turn off. Motion never turns outputs back on. Restore the desired delay when finished.
4. Disconnect the sensor. After 45 seconds of silence, motion should show **Unknown** and the no-motion countdown should restart only after fresh readings resume. Disconnect the relay board to verify its controls become unavailable. The dashboard reports GPIO output states. A PIR can miss a stationary person.

Both ESP32s send a heartbeat every 10 seconds. MQTT payloads carry an epoch timestamp in milliseconds and a device session identifier. Commands expire after 10 seconds, target the current relay session and are never retained. Relay outputs initialize off on boot and hold their applied state during a Wi-Fi or broker outage. Automatic shutoff requires the backend and both classroom devices to be connected and begins a fresh countdown after a telemetry gap, reconnect, or backend restart. Elapsed relay times begin with the first observed on state after a restart or observation gap.

Additional measurements can be added as fields under `readings` in the telemetry payload. Add display units and labels in the dashboard when introducing a sensor type that admins should see.
