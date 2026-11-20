#include <DHT.h>
#include <ESP8266WiFi.h>
#include <ESP8266HTTPClient.h>
#include <WiFiClientSecureBearSSL.h>
#include <CertStoreBearSSL.h>
#include <LittleFS.h>
#include <time.h>
#include <stdlib.h>
#include <string.h>

#include "secrets.h"
#include "cert_bundle.h"

#define DHT_PIN D2
#define DHT_TYPE DHT22

const uint8_t PIR_PIN = D1;
const uint8_t GREEN_LED = D5;
const uint8_t AMBER_LED = D6;
const uint8_t RED_LED = D7;

DHT dht(DHT_PIN, DHT_TYPE);

unsigned long lastReading = 0;
unsigned long lastMqReceived = 0;
unsigned long lastWifiReport = 0;
unsigned long lastUpload = 0;
BearSSL::CertStore certStore;
bool certificatesReady = false;

bool prepareCertificates() {
  if (!LittleFS.begin()) return false;
  File versionFile = LittleFS.open("/certs.version", "r");
  String installedVersion = versionFile ? versionFile.readString() : String("");
  versionFile.close();
  if (installedVersion != CERT_BUNDLE_VERSION || !LittleFS.exists("/certs.ar")) {
    File archive = LittleFS.open("/certs.ar", "w");
    if (!archive) return false;
    uint8_t chunk[512];
    for (size_t offset = 0; offset < sizeof(CERT_BUNDLE); offset += sizeof(chunk)) {
      size_t count = sizeof(CERT_BUNDLE) - offset;
      if (count > sizeof(chunk)) count = sizeof(chunk);
      memcpy_P(chunk, CERT_BUNDLE + offset, count);
      if (archive.write(chunk, count) != count) { archive.close(); return false; }
      yield();
    }
    archive.close();
    versionFile = LittleFS.open("/certs.version", "w");
    if (!versionFile) return false;
    bool saved = versionFile.print(CERT_BUNDLE_VERSION) == strlen(CERT_BUNDLE_VERSION);
    versionFile.close();
    if (!saved) return false;
  }
  int count = certStore.initCertStore(LittleFS, "/certs.idx", "/certs.ar");
  Serial.printf("HTTPS trust store: %d CA certificates\n", count);
  return count > 0;
}

void uploadReading(float temperature, float humidity, bool dhtValid,
                   bool pirReady, bool motion, bool mqFresh, int mqValue) {
  if (WiFi.status() != WL_CONNECTED) return;
  if (!certificatesReady) { Serial.println("Cloud paused: certificate store unavailable"); return; }
  if (time(nullptr) < 1700000000) { Serial.println("Cloud paused: waiting for network time"); return; }
  BearSSL::WiFiClientSecure client;
  client.setCertStore(&certStore);
  HTTPClient http;
  http.setTimeout(4000);
  String url = String("https://") + API_HOST + "/api/readings";
  if (!http.begin(client, url)) return;
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", DEVICE_API_KEY);
  String json = "{\"deviceId\":\"venue-01\",\"temperature\":";
  json += dhtValid ? String(temperature, 1) : String("null");
  json += ",\"humidity\":";
  json += dhtValid ? String(humidity, 1) : String("null");
  json += ",\"mqRaw\":";
  json += mqFresh ? String(mqValue) : String("null");
  json += ",\"motion\":";
  json += pirReady ? (motion ? "true" : "false") : "null";
  json += "}";
  int status = http.POST(json);
  Serial.printf("Cloud upload status: %d\n", status);
  http.end();
}

bool motionDetected = false;
bool mqReceived = false;
int mqRaw = 0;

char inputLine[32];
size_t inputLength = 0;
bool overflow = false;

void readLaptop() {
  while (Serial.available()) {
    char c = Serial.read();

    if (c == '\r') continue;

    if (c == '\n') {
      inputLine[inputLength] = '\0';

      if (!overflow && strncmp(inputLine, "MQ:", 3) == 0) {
        char* end;
        long value = strtol(inputLine + 3, &end, 10);

        if (end != inputLine + 3 && *end == '\0' &&
            value >= 0 && value <= 1023) {
          mqRaw = (int)value;
          lastMqReceived = millis();
          mqReceived = true;
        }
      }

      inputLength = 0;
      overflow = false;
    } else if (inputLength < sizeof(inputLine) - 1) {
      inputLine[inputLength++] = c;
    } else {
      overflow = true;
    }
  }
}

void setup() {
  Serial.begin(115200);

  pinMode(PIR_PIN, INPUT);
  pinMode(GREEN_LED, OUTPUT);
  pinMode(AMBER_LED, OUTPUT);
  pinMode(RED_LED, OUTPUT);

  digitalWrite(GREEN_LED, LOW);
  digitalWrite(AMBER_LED, LOW);
  digitalWrite(RED_LED, LOW);

  dht.begin();

  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
  certificatesReady = prepareCertificates();
  if (!certificatesReady) Serial.println("Cloud disabled: certificate store could not be prepared; check LittleFS allocation");

  Serial.println("READY: sensors, USB bridge and Wi-Fi");
}

void loop() {
  readLaptop();

  if (digitalRead(PIR_PIN) == HIGH) {
    motionDetected = true;
  }

  if (millis() - lastWifiReport >= 10000) {
    lastWifiReport = millis();

    if (WiFi.status() == WL_CONNECTED) {
      Serial.print("Wi-Fi connected | IP: ");
      Serial.println(WiFi.localIP());
    } else {
      Serial.println("Wi-Fi connecting...");
    }
  }

  if (millis() - lastReading >= 2500) {
    lastReading = millis();

    float humidity = dht.readHumidity();
    float temperature = dht.readTemperature();

    bool dhtValid = !isnan(humidity) && !isnan(temperature);
    bool pirReady = millis() >= 60000;
    bool mqFresh = mqReceived &&
                   (millis() - lastMqReceived < 10000);

    // Test indicators; cloud alert control will be added later.
    digitalWrite(GREEN_LED,
                 pirReady && motionDetected ? HIGH : LOW);
    digitalWrite(AMBER_LED, dhtValid && mqFresh ? LOW : HIGH);
    digitalWrite(RED_LED, LOW);

    if (dhtValid) {
      Serial.print("Temperature: ");
      Serial.print(temperature, 1);
      Serial.print(" C | Humidity: ");
      Serial.print(humidity, 1);
      Serial.print(" %");
    } else {
      Serial.print("DHT22 reading failed");
    }

    Serial.print(" | Motion: ");
    if (!pirReady) {
      Serial.print("settling");
    } else {
      Serial.print(motionDetected ? "YES" : "NO");
    }

    Serial.print(" | MQ-135 raw: ");
    if (mqFresh) {
      Serial.println(mqRaw);
    } else {
      Serial.println("waiting/stale");
    }

    // Keep accumulated motion until the upload interval, even between DHT samples.
    if (millis() - lastUpload >= 15000) {
      lastUpload = millis();
      uploadReading(temperature, humidity, dhtValid, pirReady, motionDetected, mqFresh, mqRaw);
      motionDetected = false;
    }
  }

  delay(5);
}
