# Connect the NodeMCU to the live dashboard

The local sketch is `firmware/VenueMonitor/VenueMonitor.ino`. Its adjacent secrets.h is configured for the existing hotspot and the live service. Never upload secrets.h to GitHub or share screenshots of that tab.

1. Stop bridge.py (Ctrl+C in its terminal) and close any Serial Monitor using COM4 before uploading.
2. In Arduino IDE, use File → Open and select the prepared VenueMonitor.ino in this project folder, not the older sketch under Research.
3. Under Tools, select NodeMCU 1.0 (ESP-12E Module), port COM4, and flash size 4MB (FS:1MB OTA:~1019KB).
4. Click Verify, then Upload. This firmware has not yet been compiled successfully or flashed by the assistant: the command-line compiler could not run in this session, and opening Arduino IDE timed out.
5. After upload, turn on the same 2.4 GHz hotspot used by the original sketch. Open Serial Monitor at 115200 baud to check the boot messages. Look for the HTTPS trust-store count, Wi-Fi connected, and Cloud upload status: 201. The network clock must synchronise before HTTPS uploads begin.
6. Close Serial Monitor before restarting hardware/bridge.py, because both need COM4. The bridge uses COM5 for the Uno and COM4 for NodeMCU, and prints NodeMCU output in its terminal. It must remain running for MQ-135 readings to reach the NodeMCU. Other readings can upload without MQ data.
7. Open https://venue-environment-monitor.onrender.com. Expect updates about every 15 seconds and allow 60 seconds for the PIR to settle. A sleeping Render free service can take longer to wake; uploads will retry at the next interval. Missing MQ/DHT/PIR data is shown as unavailable rather than zero.

HTTP status 401 means the firmware device key does not match Render's DEVICE_API_KEY. A negative upload status means a network, TLS or timeout failure. Check the serial log, hotspot and network time first. Do not disable certificate verification to work around a connection failure.

After successful hardware testing, commit the firmware, generated certificate header and documentation changes. Keep secrets.h ignored.
