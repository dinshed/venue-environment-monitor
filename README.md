# Venue environment monitor

Activity-aware indoor monitoring with an Arduino Uno, ESP8266 NodeMCU, DHT22, PIR and MQ-135. This repository adds a private dashboard, authenticated sensor ingestion, and supervised five-minute forecasting with predictive dashboard alerts. Fictional limits: temperature >=25 C, humidity >=48%, MQ-135 raw >=156. See [PREDICTIVE_MONITORING.md](PREDICTIVE_MONITORING.md) for training, evaluation, data requirements and alert rules. Remote LED control and activity-specific limit profiles are not implemented yet.

## Current hardware path

Uno MQ-135 → laptop USB bridge → NodeMCU. NodeMCU combines MQ raw readings with its DHT22/PIR readings and uploads over HTTPS every 15 seconds. Keep the laptop bridge running. PIR requires 60 seconds to settle; unknown readings are sent as null, never zero. MQ data older than 10 seconds is marked missing. This is not a calibrated CO₂ or safety monitoring system.

## Local run

Install Node.js 24. In PowerShell from this folder:

```powershell
$env:DEVICE_API_KEY = 'choose-a-long-random-device-key'
$env:DASHBOARD_PASSWORD = 'choose-a-different-long-dashboard-password'
npm start
```

Open http://localhost:3000. Run `npm test` for API integration checks. No npm dependencies are required. Measurements use server receipt time, are stored in SQLite, and retain up to 100,000 samples. Dashboard charts and CSV show the latest 300 samples. Restarting the server signs viewers out.

## Render

Push these files to the GitHub repository. Create a Render Web Service from that repository (or a Blueprint using render.yaml). Use Node 24, build command `node --version`, start command `npm start`, health path `/health`, and Free instance. Set `NODE_ENV=production`, `DEVICE_API_KEY` and `DASHBOARD_PASSWORD` to distinct, long random secrets. The Blueprint generates these secrets automatically. Retrieve their values from Render's environment settings; use only the device key in firmware.

**Free Render storage is temporary:** readings can disappear on restarts, redeployments or service replacement. Free service sleep can delay uploads. For durable history, use a paid persistent disk with `DB_PATH=/var/data/readings.sqlite`, or migrate storage to managed Postgres. No paid resources are configured here.

## Firmware

Install ESP8266 board support and the DHT sensor library in Arduino IDE. Open `firmware/VenueMonitor/VenueMonitor.ino`. Copy `firmware/secrets.example.h` to `firmware/VenueMonitor/secrets.h` and enter local Wi-Fi details, Render hostname (without https://) and DEVICE_API_KEY. The local secrets.h on this computer has already been configured and is ignored by Git. The firmware obtains time using NTP before sending HTTPS requests and verifies the server's certificate with the ESP8266 certificate store; it never disables TLS verification.

The generated `cert_bundle.h` embeds Node's bundled Mozilla CA certificates in flash. Rebuild it with `node scripts/build-cert-bundle.mjs` using a current supported Node installation when refreshing trusted roots. On boot, the firmware copies this bundle to LittleFS when its version changes, then builds the certificate index. No separate filesystem uploader is needed. Choose **NodeMCU 1.0 (ESP-12E Module)** and **4MB (FS:1MB OTA:~1019KB)** so LittleFS has enough room. If the certificate store or network clock is unavailable, upload is paused and the serial log explains why. The original sensor/bridge sketch remains available on your computer.

The USB bridge remains in `hardware/bridge.py`. Run it locally with Python and pyserial (`pip install pyserial`). Update COM ports to match Device Manager. Do not run read_uno.py while the bridge owns the Uno serial port.

Certificate setup references: [ESP8266 certificate store example](https://github.com/esp8266/Arduino/blob/master/libraries/ESP8266WiFi/examples/BearSSL_CertStore/BearSSL_CertStore.ino) and [LittleFS upload instructions](https://arduino-esp8266.readthedocs.io/en/latest/filesystem.html).

## API

`POST /api/readings`, header `X-API-Key: <device key>`, JSON:

```json
{"deviceId":"venue-01","temperature":24.5,"humidity":60,"mqRaw":320,"motion":true}
```

Temperature range −40–80 °C, humidity 0–100%, MQ integer 0–1023, motion boolean. Each measurement may be null when unavailable. Missing fields are rejected. `GET /api/readings` requires dashboard login. `GET /health` is public and contains no readings. Dashboard uses an eight-hour HttpOnly session cookie and serves no external scripts or trackers.

