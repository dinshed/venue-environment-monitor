# Data Centre NOC environmental monitoring prototype

Single-zone prototype using the existing Arduino Uno, ESP8266 NodeMCU, DHT22, PIR and MQ-135 setup. The public dashboard presents temperature, relative humidity, calculated dew point, PIR motion samples, and MQ-135 raw response. Engineers can review environmental alerts and motion events. The NodeMCU writes to private ThingSpeak channel 3594306; the Render server reads it through a server-side proxy. Dashboard readings do not require a login. Packet Tracer is a separate network simulation.

Environmental actuator limits are provisional: temperature 18-27 C, relative humidity <=50%, and MQ-135 raw response >600 ADC counts. The MQ-135 threshold is an experimental raw-count trigger, not a calibrated gas concentration. High temperature recommends checking cooling/turning on AC; high humidity recommends running the dehumidifier; high MQ response recommends ventilation and source inspection. Dew point remains informational and PIR does not control the LED. Confirm project limits and sensor location before operational use.

The one-hour temperature and humidity forecast is an experimental live pilot. It refreshes forecasts every minute for a target 60 minutes later, using a recent 15-minute linear trend when enough fresh samples exist and the persistence baseline otherwise. It records later outcomes and compares the trend estimate against persistence. A single night cannot establish dependable operational performance; forecasts do not trigger LED alerts. See [ONE_HOUR_FORECAST_PLAN.md](ONE_HOUR_FORECAST_PLAN.md) for the collection and evaluation limits.

The existing NodeMCU LEDs use these central states: green when fresh temperature, humidity and MQ-135 values are within limits; steady amber for near-limit or stale data; blinking amber for missing environmental input or no data; red when any of the three environmental thresholds is crossed. Acknowledging an alert does not cancel a current breach. As soon as a fresh reading shows all three parameters back within limits, the server sends the recomputed green or warning state and the LED leaves red. Motion review has no effect on the actuator. Blinking amber toggles every 100 ms (100 ms on, 100 ms off; 200 ms per cycle). The NodeMCU polls the protected command endpoint every five seconds over HTTPS; if no valid command arrives for 20 seconds it falls back to blinking amber.

Before enabling the command path, set one random ACTUATOR_API_KEY value in the Render service environment and in the ignored local firmware/VenueMonitor/secrets.h. Keep it out of GitHub. The endpoint is unavailable until this shared key is configured. Then upload the updated NodeMCU sketch. The project keeps the existing D5/D6/D7 LED pin mapping and wiring.

## Current hardware path

Uno MQ-135  laptop USB bridge  NodeMCU. NodeMCU combines MQ raw readings with its DHT22/PIR readings and uploads over HTTPS every 15 seconds. Keep the laptop bridge running. PIR requires 60 seconds to settle; unknown readings are sent as null, never zero. MQ data older than 10 seconds is marked missing. This is not a calibrated CO2 or safety monitoring system.

## Local run

Install Node.js 24. In PowerShell from this folder:

```powershell
$env:DEVICE_API_KEY = 'choose-a-long-random-device-key'
npm start
```

Open http://localhost:3000. Run `npm test` for API integration checks. No npm dependencies are required. Current implementation stores direct-to-Render measurements in SQLite with server receipt time and retains up to 100,000 samples. In the target architecture, ThingSpeak is the telemetry source and SQLite retains only custom state or a documented cache/mirror. Dashboard charts and CSV show the latest 300 samples.

## Render

Push these files to the GitHub repository. Create a Render Web Service from that repository (or a Blueprint using render.yaml). Use Node 24, build command `node --version`, start command `npm start`, health path `/health`, and Free instance. Set `NODE_ENV=production` and keep `DEVICE_API_KEY` and `ACTUATOR_API_KEY` as Render secrets. The dashboard and its read-only data endpoints are public; device and actuator endpoints remain key-protected. Motion intervals are visible but cannot be marked reviewed from the public dashboard.

**Free Render storage is temporary:** readings can disappear on restarts, redeployments or service replacement. Free service sleep can delay uploads. For durable history, use a paid persistent disk with `DB_PATH=/var/data/readings.sqlite`, or migrate storage to managed Postgres. No paid resources are configured here.

## Existing firmware (current implementation)

Install ESP8266 board support and the DHT sensor library in Arduino IDE. Open `firmware/VenueMonitor/VenueMonitor.ino`. The local ignored `firmware/VenueMonitor/secrets.h` contains Wi-Fi details and the ThingSpeak Write API Key; keep these values out of source control. The firmware writes channel data to ThingSpeak over HTTPS.

The generated `cert_bundle.h` embeds Node's bundled Mozilla CA certificates in flash. Rebuild it with `node scripts/build-cert-bundle.mjs` using a current supported Node installation when refreshing trusted roots. On boot, the firmware copies this bundle to LittleFS when its version changes, then builds the certificate index. No separate filesystem uploader is needed. Choose **NodeMCU 1.0 (ESP-12E Module)** and **4MB (FS:1MB OTA:~1019KB)** so LittleFS has enough room. If the certificate store or network clock is unavailable, upload is paused and the serial log explains why. The original sensor/bridge sketch remains available on your computer.

MATLAB/Simulink runs on the Arduino Uno to read the MQ-135 from its existing A0 connection and stream labelled raw values over USB serial. The laptop bridge forwards COM5 to the NodeMCU on COM4. Use the baud-correct `hardware/bridge.py` (Uno at 9600 baud, NodeMCU at 115200 baud). Arduino IDE is used for the ESP8266 NodeMCU, which reads DHT22/PIR and publishes the combined fields to ThingSpeak. Wiring stays unchanged. Do not run `read_uno.py` while the bridge owns the Uno serial port.

Certificate setup references: [ESP8266 certificate store example](https://github.com/esp8266/Arduino/blob/master/libraries/ESP8266WiFi/examples/BearSSL_CertStore/BearSSL_CertStore.ino) and [LittleFS upload instructions](https://arduino-esp8266.readthedocs.io/en/latest/filesystem.html).

## Target cloud and visualization

Private ThingSpeak channel 3594306 is configured for temperature (C), relative humidity (%), MQ-135 raw ADC response (0-1023), and PIR motion (0/1). Keep channel write/read keys out of source control. The Render server reads ThingSpeak with a server-side read key and provides normalized data to the public dashboard; do not expose the key in browser code. The feed proxy requests at most 100 records because ThingSpeak caches larger JSON feed responses for up to five minutes. Configure `THINGSPEAK_READ_API_KEY` in Render to enable the proxy. Packet Tracer models the network topology separately and does not transport the live data.

## API

`POST /api/readings`, header `X-API-Key: <device key>`, JSON:

```json
{"deviceId":"venue-01","temperature":24.5,"humidity":60,"mqRaw":320,"motion":true}
```

Temperature range -40-80 C, humidity 0-100%, MQ integer 0-1023, motion boolean. Each measurement may be null when unavailable. `GET /api/readings`, `GET /api/events?type=motion`, and `GET /api/validation/export` are public. `POST /api/alerts/:id/clear` acknowledges an environmental alert and `POST /api/events/:id/review` closes a PIR review; these actions are also public, as approved for this project. Anyone with the dashboard URL can submit them. `POST /api/readings` and `GET /api/device/actuator` remain protected by their device and actuator keys. The ThingSpeak Read API Key remains server-side.

The NodeMCU reads its centrally computed LED command from GET /api/device/actuator using the X-Actuator-Key request header. The endpoint uses temperature, humidity and MQ-135 only to return green, amber, amber_blink, or red. Motion reviews do not affect the actuator. Set ACTUATOR_API_KEY in Render and the matching macro in the ignored NodeMCU secrets.h before flashing the firmware.



## Email alerts

The service queues notifications for new environmental threshold breaches, prediction-led warnings, and new PIR motion intervals. Messages are addressed to the two configured project recipients. Warning emails are deduplicated per parameter and hour; failed messages are retried from the outbox.

Configure `BREVO_API_KEY` and `ALERT_EMAIL_FROM` in Render. Brevo requires the sender address to be registered and verified by email. For this proof of concept, an owned Gmail address can be verified as a sender without DNS access, though Brevo may rewrite the displayed sender address because free-email domains cannot be authenticated. Email delivery stays disabled until both settings are present.
