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

#ifndef THINGSPEAK_WRITE_API_KEY
#define THINGSPEAK_WRITE_API_KEY ""
#endif
#ifndef ACTUATOR_API_KEY
#define ACTUATOR_API_KEY ""
#endif
#ifndef ACTUATOR_COMMAND_URL
#define ACTUATOR_COMMAND_URL "https://venue-environment-monitor.onrender.com/api/device/actuator"
#endif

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
unsigned long lastActuatorPoll = 0;
unsigned long lastActuatorResponse = 0;
unsigned long lastAmberToggle = 0;
BearSSL::CertStore certStore;
bool certificatesReady = false;
String actuatorState;
bool amberOn = false;
bool redCommandLatched = false;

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

void appendFormField(String& body, const char* name, String value,
                     bool& hasField) {
  if (hasField) body += '&';
  body += name;
  body += '=';
  body += value;
  hasField = true;
}

void uploadReading(float temperature, float humidity, bool dhtValid,
                   bool pirReady, bool motion, bool mqFresh, int mqValue) {
  if (WiFi.status() != WL_CONNECTED) return;
  if (strlen(THINGSPEAK_WRITE_API_KEY) == 0) {
    Serial.println("ThingSpeak paused: add THINGSPEAK_WRITE_API_KEY to secrets.h");
    return;
  }
  if (!certificatesReady) { Serial.println("Cloud paused: certificate store unavailable"); return; }
  if (time(nullptr) < 1700000000) { Serial.println("Cloud paused: waiting for network time"); return; }
  BearSSL::WiFiClientSecure client;
  client.setCertStore(&certStore);
  HTTPClient http;
  http.setTimeout(4000);
  if (!http.begin(client, "https://api.thingspeak.com/update.json")) return;
  http.addHeader("Content-Type", "application/x-www-form-urlencoded");
  http.addHeader("THINGSPEAKAPIKEY", THINGSPEAK_WRITE_API_KEY);

  // Channel contract: field1 temperature C; field2 relative humidity %;
  // field3 experimental MQ-135 raw ADC count; field4 PIR state 0/1.
  String body;
  bool hasField = false;
  if (dhtValid) {
    appendFormField(body, "field1", String(temperature, 1), hasField);
    appendFormField(body, "field2", String(humidity, 1), hasField);
  }
  if (mqFresh) appendFormField(body, "field3", String(mqValue), hasField);
  if (pirReady) appendFormField(body, "field4", motion ? "1" : "0", hasField);
  if (!hasField) {
    Serial.println("ThingSpeak skipped: no valid sensor fields");
    http.end();
    return;
  }

  int status = http.POST(body);
  String response = status > 0 ? http.getString() : String("");
  Serial.printf("ThingSpeak HTTP status: %d", status);
  if (status == HTTP_CODE_OK && response.length() > 0) {
    Serial.print(" | response: ");
    Serial.print(response);
  }
  Serial.println();
  http.end();
}

bool readJsonState(const String& payload, String& state) {
  const int key = payload.indexOf("\"state\"");
  if (key < 0) return false;
  const int colon = payload.indexOf(':', key);
  const int start = payload.indexOf('"', colon + 1);
  const int end = start < 0 ? -1 : payload.indexOf('"', start + 1);
  if (start < 0 || end < 0) return false;
  const String candidate = payload.substring(start + 1, end);
  if (candidate != "green" && candidate != "amber" &&
      candidate != "amber_blink" && candidate != "red") return false;
  state = candidate;
  return true;
}

void pollActuatorCommand() {
  if (WiFi.status() != WL_CONNECTED || !certificatesReady ||
      strlen(ACTUATOR_API_KEY) == 0) return;

  BearSSL::WiFiClientSecure client;
  client.setCertStore(&certStore);
  HTTPClient http;
  http.setTimeout(4000);
  if (!http.begin(client, ACTUATOR_COMMAND_URL)) return;
  http.addHeader("X-Actuator-Key", ACTUATOR_API_KEY);
  const int status = http.GET();
  if (status == HTTP_CODE_OK) {
    String nextState;
    if (readJsonState(http.getString(), nextState)) {
      actuatorState = nextState;
      redCommandLatched = nextState == "red";
      lastActuatorResponse = millis();
    }
  }
  http.end();
}

void applyActuatorLeds() {
  const bool commandFresh = lastActuatorResponse != 0 &&
                            millis() - lastActuatorResponse <= 20000;
  const String state = redCommandLatched ? String("red") :
                       commandFresh ? actuatorState : String("amber_blink");
  const bool blinking = state == "amber_blink";
  if (blinking && millis() - lastAmberToggle >= 100) {
    lastAmberToggle = millis();
    amberOn = !amberOn;
  }
  digitalWrite(GREEN_LED, state == "green" ? HIGH : LOW);
  digitalWrite(AMBER_LED, (state == "amber" || (blinking && amberOn)) ? HIGH : LOW);
  digitalWrite(RED_LED, state == "red" ? HIGH : LOW);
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

    // Render centrally decides the indicator state. Amber blinks if commands
    // stop arriving, making loss of the control path visible at the device.
    applyActuatorLeds();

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

  if (millis() - lastActuatorPoll >= 5000) {
    lastActuatorPoll = millis();
    pollActuatorCommand();
  }

  applyActuatorLeds();
  delay(5);
}

