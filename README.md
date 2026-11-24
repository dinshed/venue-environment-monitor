# Data Centre NOC environmental monitoring prototype

Single-zone prototype using the existing Arduino Uno, ESP8266 NodeMCU, DHT22, PIR and MQ-135 setup. The private dashboard presents temperature, relative humidity, calculated dew point, PIR motion samples for NOC review, and the MQ-135 raw response as an experimental trend. The NodeMCU firmware writes to private ThingSpeak channel 3594306. The server-side ThingSpeak read proxy is deployed on the Render-hosted dashboard, and the channel Read API Key is configured in Render. Live readings still need verification from an authenticated dashboard session. Packet Tracer is a separate network simulation.

The dashboard now applies a **provisional project profile**: 18-27 C, dew point -9 to +15 C, and a 50% relative-humidity cap. Confirm the applicable ASHRAE A1-A4 guidance and the DHT22 location before using the profile operationally. The MQ-135 has no actionable threshold and does not provide a calibrated concentration, gas identity, or AQI. Motion indicates movement only; it does not confirm unauthorized access or identify a person.

The one-hour temperature and humidity forecast is an experimental live pilot. It refreshes forecasts every minute for a target 60 minutes later, using a recent 15-minute linear trend when enough fresh samples exist and the persistence baseline otherwise. It records later outcomes and compares the trend estimate against persistence. A single night cannot establish dependable operational performance; forecasts do not trigger LED alerts. See [ONE_HOUR_FORECAST_PLAN.md](ONE_HOUR_FORECAST_PLAN.md) for the collection and evaluation limits.

The existing NodeMCU LEDs are assigned to centrally computed states: steady green means readings are fresh and within the provisional profile; steady amber means a warning or stale readings; blinking amber means an unreviewed PIR event, missing required inputs, or no cloud data; steady red means a provisional temperature/dew-point/humidity limit has been crossed. Red remains latched until fresh measurements return safely inside the profile. The MQ-135 raw response cannot trigger red. Render computes the state from ThingSpeak readings and NOC motion-review state; the NodeMCU polls the actuator command every five seconds over HTTPS. If no valid command arrives for 20 seconds, it blinks amber; a previously received red remains latched until a fresh non-red command arrives.

Before enabling the command path, set one random ACTUATOR_API_KEY value in the Render service environment and in the ignored local firmware/VenueMonitor/secrets.h. Keep it out of GitHub. The endpoint is unavailable until this shared key is configured. Then upload the updated NodeMCU sketch. The project keeps the existing D5/D6/D7 LED pin mapping and wiring.

## Current hardware path

Uno MQ-135  laptop USB bridge  NodeMCU. NodeMCU combines MQ raw readings with its DHT22/PIR readings and uploads over HTTPS every 15 seconds. Keep the laptop bridge running. PIR requires 60 seconds to settle; unknown readings are sent as null, never zero. MQ data older than 10 seconds is marked missing. This is not a calibrated CO2 or safety monitoring system.

## Local run

Install Node.js 24. In PowerShell from this folder:

```powershell
$env:DEVICE_API_KEY = 'choose-a-long-random-device-key'
$env:DASHBOARD_PASSWORD = 'choose-a-different-long-dashboard-password'
npm start
```

Open http://localhost:3000. Run `npm test` for API integration checks. No npm dependencies are required. Current implementation stores direct-to-Render measurements in SQLite with server receipt time and retains up to 100,000 samples. In the target architecture, ThingSpeak is the telemetry source and SQLite retains only custom state or a documented cache/mirror. Dashboard charts and CSV show the latest 300 samples. Restarting the server signs viewers out.

## Render

Push these files to the GitHub repository. Create a Render Web Service from that repository (or a Blueprint using render.yaml). Use Node 24, build command `node --version`, start command `npm start`, health path `/health`, and Free instance. Set `NODE_ENV=production`, `DEVICE_API_KEY` and `DASHBOARD_PASSWORD` to distinct, long random secrets. The Blueprint generates these secrets automatically. Retrieve their values from Render's environment settings; use only the device key in firmware.

**Free Render storage is temporary:** readings can disappear on restarts, redeployments or service replacement. Free service sleep can delay uploads. For durable history, use a paid persistent disk with `DB_PATH=/var/data/readings.sqlite`, or migrate storage to managed Postgres. No paid resources are configured here.

## Existing firmware (current implementation)

Install ESP8266 board support and the DHT sensor library in Arduino IDE. Open `firmware/VenueMonitor/VenueMonitor.ino`. The local ignored `firmware/VenueMonitor/secrets.h` contains Wi-Fi details and the ThingSpeak Write API Key; keep these values out of source control. The firmware writes channel data to ThingSpeak over HTTPS.

The generated `cert_bundle.h` embeds Node's bundled Mozilla CA certificates in flash. Rebuild it with `node scripts/build-cert-bundle.mjs` using a current supported Node installation when refreshing trusted roots. On boot, the firmware copies this bundle to LittleFS when its version changes, then builds the certificate index. No separate filesystem uploader is needed. Choose **NodeMCU 1.0 (ESP-12E Module)** and **4MB (FS:1MB OTA:~1019KB)** so LittleFS has enough room. If the certificate store or network clock is unavailable, upload is paused and the serial log explains why. The original sensor/bridge sketch remains available on your computer.

MATLAB/Simulink runs on the Arduino Uno to read the MQ-135 from its existing A0 connection and stream labelled raw values over USB serial. The laptop bridge forwards COM5 to the NodeMCU on COM4. Use the baud-correct `hardware/bridge.py` (Uno at 9600 baud, NodeMCU at 115200 baud). Arduino IDE is used for the ESP8266 NodeMCU, which reads DHT22/PIR and publishes the combined fields to ThingSpeak. Wiring stays unchanged. Do not run `read_uno.py` while the bridge owns the Uno serial port.

Certificate setup references: [ESP8266 certificate store example](https://github.com/esp8266/Arduino/blob/master/libraries/ESP8266WiFi/examples/BearSSL_CertStore/BearSSL_CertStore.ino) and [LittleFS upload instructions](https://arduino-esp8266.readthedocs.io/en/latest/filesystem.html).

## Target cloud and visualization

Private ThingSpeak channel 3594306 is configured for temperature (C), relative humidity (%), MQ-135 raw ADC response (0-1023), and PIR motion (0/1). Keep channel write/read keys out of source control. The Render server reads ThingSpeak with a server-side read key and provides normalized data to the authenticated dashboard; do not expose the key in browser code. Configure `THINGSPEAK_READ_API_KEY` in Render to enable the proxy. Packet Tracer models the network topology separately and does not transport the live data.

## API

`POST /api/readings`, header `X-API-Key: <device key>`, JSON:

```json
{"deviceId":"venue-01","temperature":24.5,"humidity":60,"mqRaw":320,"motion":true}
```

Temperature range -40-80 C, humidity 0-100%, MQ integer 0-1023, motion boolean. Each measurement may be null when unavailable. Missing fields are rejected. The server maps the existing `venue-01` device identifier to `dc-zone-01`; this is an application mapping and does not require a firmware payload change. `GET /api/readings` requires dashboard login and returns a current environmental assessment and experimental one-hour forecasts. `GET /api/events?type=motion` lists PIR motion intervals, and authenticated `POST /api/events/{eventId}/review` marks an interval reviewed. `GET /health` is public and contains no readings. Dashboard uses an eight-hour HttpOnly session cookie and serves no external scripts or trackers.

The NodeMCU reads its centrally computed LED command from GET /api/device/actuator using the X-Actuator-Key request header. The endpoint uses the latest ThingSpeak record and unreviewed motion events to return green, amber, amber_blink, or red. Set ACTUATOR_API_KEY in Render and the matching macro in the ignored NodeMCU secrets.h before flashing the firmware.









