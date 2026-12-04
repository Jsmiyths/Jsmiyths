#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>
#include <NimBLEDevice.h>
#include <Preferences.h>
#include <sys/time.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#include <freertos/semphr.h>
#include "secrets.h"
#include "trust.h"

const char* USER = "REPLACE_AIO_USERNAME";
const char* COMMAND = "REPLACE_AIO_USERNAME/feeds/room-command";
const char* STATUS = "REPLACE_AIO_USERNAME/feeds/room-status";
const char* TARGET = "00:00:00:00:00:00";

WiFiClientSecure tls;
PubSubClient mqtt(tls);
Preferences prefs;

NimBLEClient* ble = nullptr;
NimBLERemoteCharacteristic* control = nullptr;
SemaphoreHandle_t controlLock = nullptr;

// Existing manual command record. Preserve its layout.
struct Record {
  uint64_t expiry;
  char id[80];
  bool transmitted;
} last{};

// Routine configuration
constexpr uint32_t ROUTINE_MAGIC = 0x53524C31;
constexpr int MAX_POINTS = 8;
constexpr uint32_t FRAME_INTERVAL = 50;
constexpr uint32_t START_GRACE = 15000;

enum RoutineState : uint8_t {
  RS_EMPTY,
  RS_STORED,
  RS_RUNNING,
  RS_COMPLETED,
  RS_CANCELLED,
  RS_FAILED,
  RS_MISSED
};

struct Point {
  uint16_t seconds;
  uint8_t r, g, b, brightness;
};

struct Routine {
  uint32_t magic;
  uint64_t startAtMs;
  uint64_t requestExpiry;
  char id[80];
  char requestId[80];
  bool requestWasCancel;
  uint8_t state;
  uint8_t count;
  Point points[MAX_POINTS];
} routine{};

char inbox[512];
char routineAckId[80];

const char* routineAckResult = "failed";

bool waiting = false;
bool ackPending = false;
bool routineAckPending = false;
bool storageOK = false;
bool routineOK = false;

uint32_t nextConnect = 0;
uint32_t nextPublish = 0;
uint32_t nextHeartbeat = 0;

uint32_t routineRevision = 1;
uint32_t publishedRoutineRevision = 0;
uint32_t routineStartMono = 0;
uint32_t nextFrame = 0;

Point previousFrame{};
bool previousFrameValid = false;

// Timing

bool due(uint32_t t) {
  return (int32_t)(millis() - t) >= 0;
}

uint64_t nowMs() {
  timeval tv;
  gettimeofday(&tv, nullptr);
  return uint64_t(tv.tv_sec) * 1000 + tv.tv_usec / 1000;
}

bool clockOK() {
  return nowMs() > 1700000000000ULL;
}

bool fresh(uint64_t e) {
  uint64_t n = nowMs();
  return clockOK() && e > n && e - n <= 32000;
}

bool saveRecord() {
  return prefs.putBytes("last", &last, sizeof(last))
         == sizeof(last);
}

// Existing Bluetooth connection

bool connectLight() {
  if (ble && ble->isConnected() && control) return true;

  control = nullptr;

  if (ble && ble->isConnected()) ble->disconnect();

  auto* scan = NimBLEDevice::getScan();
  scan->clearResults();
  scan->setActiveScan(true);

  auto results = scan->getResults(5000);
  const NimBLEAdvertisedDevice* target = nullptr;

  for (int i = 0; i < results.getCount(); i++) {
    auto* d = results.getDevice(i);

    if (d->getAddress().toString() == TARGET) {
      target = d;
      break;
    }
  }

  if (!target) return false;

  if (!ble) ble = NimBLEDevice::createClient();

  if (!ble || !ble->connect(target)) return false;

  auto* service = ble->getService("fff0");

  if (service) control = service->getCharacteristic("fff3");

  return control && control->canWriteNoResponse();
}

bool writeBLE(const uint8_t* p) {
  if (!ble || !ble->isConnected() || !control) return false;

  bool ok = control->writeValue(p, 9, false);
  delay(25);

  return ok;
}


bool sendPacket(const uint8_t* p, uint64_t expiry) {
  if (!fresh(expiry)) return false;
  bool ok = writeBLE(p);
  delay(75);
  return ok;
}


// Existing immediate lighting control

bool apply(bool on, int r, int g, int b,
           int level, uint64_t expiry) {

  if (!fresh(expiry) || !connectLight()) return false;

  uint8_t power[] = {
    0x7E, 0, 4, uint8_t(on ? 0xF0 : 0),
    0, uint8_t(on ? 1 : 0), 0xFF, 0, 0xEF
  };

  uint8_t color[] = {
    0x7E, 0, 5, 3,
    uint8_t(r), uint8_t(g), uint8_t(b), 0, 0xEF
  };

  uint8_t brightness[] = {
    0x7E, 0, 1, uint8_t(level),
    0, 0, 0, 0, 0xEF
  };

  if (!on) return sendPacket(power, expiry);

  return sendPacket(power, expiry)
      && sendPacket(color, expiry)
      && sendPacket(brightness, expiry);
}

// Routine persistence

const char* routineStateName() {
  if (!routineOK) return "storage_error";

  switch (routine.state) {
    case RS_STORED:    return "stored";
    case RS_RUNNING:   return "running";
    case RS_COMPLETED: return "completed";
    case RS_CANCELLED: return "cancelled";
    case RS_FAILED:    return "failed";
    case RS_MISSED:    return "missed";
    default:           return "empty";
  }
}

bool saveRoutine() {
  routineRevision++;

  if (prefs.putBytes("routine", &routine, sizeof(routine))
      != sizeof(routine)) {

    routineOK = false;
    routine.state = RS_FAILED;
    Serial.println("Routine storage error");
    return false;
  }

  return true;
}

bool changeRoutineState(uint8_t state) {
  routine.state = state;

  Serial.print("Routine state: ");
  Serial.println(routineStateName());

  return saveRoutine();
}

void loadRoutine() {
  routine = {};
  routine.magic = ROUTINE_MAGIC;
  routineOK = storageOK;

  if (!routineOK || !prefs.isKey("routine")) return;

  bool valid =
      prefs.getBytes("routine", &routine, sizeof(routine))
        == sizeof(routine)
      && routine.magic == ROUTINE_MAGIC
      && routine.state <= RS_MISSED
      && routine.count <= MAX_POINTS
      && memchr(routine.id, 0, sizeof(routine.id))
      && memchr(routine.requestId, 0, sizeof(routine.requestId));

  if (valid && routine.state != RS_EMPTY) {
    valid = routine.count >= 2
         && routine.points[0].seconds == 0;

    for (int i = 0; valid && i < routine.count; i++) {
      valid = routine.points[i].brightness <= 100
           && routine.points[i].seconds <= 3600
           && (i == 0 ||
               routine.points[i].seconds >
               routine.points[i - 1].seconds);
    }
  }

  if (!valid) {
    routine = {};
    routine.magic = ROUTINE_MAGIC;
    routineOK = false;
    Serial.println("Invalid stored routine; routines disabled");
    return;
  }

  // Never replay an interrupted running routine after reboot.
  if (routine.state == RS_RUNNING) {
    changeRoutineState(RS_FAILED);
  }
}

// Routine interpolation

uint8_t interpolate(uint8_t a, uint8_t b,
                    uint32_t part, uint32_t span) {

  if (!span) return b;

  return uint8_t(
    (uint32_t(a) * (span - part) +
     uint32_t(b) * part + span / 2) / span
  );
}

Point calculateFrame(uint32_t elapsed) {
  const Point& end = routine.points[routine.count - 1];

  if (elapsed >= uint32_t(end.seconds) * 1000) return end;

  for (int i = 1; i < routine.count; i++) {
    const Point& a = routine.points[i - 1];
    const Point& b = routine.points[i];

    uint32_t from = uint32_t(a.seconds) * 1000;
    uint32_t to = uint32_t(b.seconds) * 1000;

    if (elapsed <= to) {
      uint32_t part = elapsed - from;
      uint32_t span = to - from;

      Point result{};

      result.r = interpolate(a.r, b.r, part, span);
      result.g = interpolate(a.g, b.g, part, span);
      result.b = interpolate(a.b, b.b, part, span);

      result.brightness = interpolate(
        a.brightness, b.brightness, part, span
      );

      return result;
    }
  }

  return end;
}

// Send a routine frame directly over Bluetooth.
// No Wi-Fi or MQTT connection is required.

bool applyFrame(const Point& p) {
  bool connected = ble && ble->isConnected() && control;

  if (!connectLight()) {
    previousFrameValid = false;
    return false;
  }

  bool force = !previousFrameValid || !connected;

  bool sameColor =
      p.r == previousFrame.r &&
      p.g == previousFrame.g &&
      p.b == previousFrame.b;

  bool sameBrightness =
      p.brightness == previousFrame.brightness;

  uint8_t power[] = {
    0x7E, 0, 4, 0xF0, 0, 1, 0xFF, 0, 0xEF
  };

  uint8_t color[] = {
    0x7E, 0, 5, 3, p.r, p.g, p.b, 0, 0xEF
  };

  uint8_t brightness[] = {
    0x7E, 0, 1, p.brightness, 0, 0, 0, 0, 0xEF
  };

  // Set brightness first to reduce the risk of a bright flash.
  bool ok = true;

  if (force || !sameBrightness) {
    ok = writeBLE(brightness);
  }

  if (ok && (force || !sameColor)) {
    ok = writeBLE(color);
  }

  if (ok && force) {
    ok = writeBLE(power);
  }

  previousFrameValid = ok;

  if (ok) previousFrame = p;

  return ok;
}

// Local routine execution

void routineTick() {
  if (!routineOK) return;

  if (routine.state == RS_STORED) {
    if (!clockOK()) return;

    uint64_t now = nowMs();

    if (now < routine.startAtMs) return;

    uint64_t late = now - routine.startAtMs;

    if (late > START_GRACE) {
      changeRoutineState(RS_MISSED);
      return;
    }

    // Persist running state before physical actuation.
    if (!changeRoutineState(RS_RUNNING)) return;

    routineStartMono = millis() - uint32_t(late);
    nextFrame = millis();
    previousFrameValid = false;
  }

  if (routine.state != RS_RUNNING || !due(nextFrame)) return;

  uint32_t elapsed = millis() - routineStartMono;

  uint32_t duration =
      uint32_t(routine.points[routine.count - 1].seconds)
      * 1000;

  if (elapsed > duration + START_GRACE) {
    changeRoutineState(RS_FAILED);
    return;
  }

  Point frame = calculateFrame(elapsed);
  bool ok = applyFrame(frame);

  if (ok && elapsed >= duration) {
    changeRoutineState(RS_COMPLETED);
  }

  nextFrame = millis() + FRAME_INTERVAL;
}

// Independent FreeRTOS routine worker

void routineWorker(void* parameter) {
  for (;;) {
    if (xSemaphoreTake(controlLock, portMAX_DELAY) == pdTRUE) {
      routineTick();
      xSemaphoreGive(controlLock);
    }

    vTaskDelay(pdMS_TO_TICKS(100));
  }
}

void manualOverride() {
  if (!routineOK) return;

  bool alreadyStarted =
      routine.state == RS_STORED &&
      clockOK() &&
      nowMs() >= routine.startAtMs;

  if (routine.state == RS_RUNNING || alreadyStarted) {
    changeRoutineState(RS_CANCELLED);
    previousFrameValid = false;
    Serial.println("Routine interrupted by manual control");
  }
}

// Command validation

bool channel(JsonVariantConst v, int max) {
  return v.is<int>() &&
         v.as<int>() >= 0 &&
         v.as<int>() <= max;
}

void acknowledgeRoutine(const char* id, const char* result) {
  strlcpy(routineAckId, id, sizeof(routineAckId));
  routineAckResult = result;
  routineAckPending = true;
}

// Accept new routine configuration

void storeRoutine(JsonDocument& d,
                  const char* id,
                  uint64_t expiry) {

  if (!routineOK || routine.state == RS_RUNNING) {
    acknowledgeRoutine(id, "failed");
    return;
  }

  if (!d["startAtMs"].is<uint64_t>()) {
    acknowledgeRoutine(id, "failed");
    return;
  }

  uint64_t start = d["startAtMs"].as<uint64_t>();
  uint64_t now = nowMs();

  // Accept schedules between 3 seconds and 48 hours ahead.
  if (start < now + 3000 ||
      start > now + 172800000ULL) {

    acknowledgeRoutine(id, "failed");
    return;
  }

  JsonArrayConst points = d["points"].as<JsonArrayConst>();

  if (points.size() < 2 || points.size() > MAX_POINTS) {
    acknowledgeRoutine(id, "failed");
    return;
  }

  Routine next{};

  next.magic = ROUTINE_MAGIC;
  next.startAtMs = start;
  next.requestExpiry = expiry;
  next.state = RS_STORED;
  next.count = points.size();

  strlcpy(next.id, id, sizeof(next.id));
  strlcpy(next.requestId, id, sizeof(next.requestId));

  int i = 0;

  for (JsonVariantConst v : points) {
    JsonArrayConst p = v.as<JsonArrayConst>();

    if (p.size() != 5 ||
        !channel(p[0], 3600) ||
        !channel(p[1], 255) ||
        !channel(p[2], 255) ||
        !channel(p[3], 255) ||
        !channel(p[4], 100)) {

      acknowledgeRoutine(id, "failed");
      return;
    }

    uint16_t seconds = p[0].as<uint16_t>();

    if ((i == 0 && seconds != 0) ||
        (i > 0 && seconds <= next.points[i-1].seconds)) {

      acknowledgeRoutine(id, "failed");
      return;
    }

    next.points[i++] = {
      seconds,
      p[1].as<uint8_t>(),
      p[2].as<uint8_t>(),
      p[3].as<uint8_t>(),
      p[4].as<uint8_t>()
    };
  }

  routine = next;

  bool ok = saveRoutine();

  acknowledgeRoutine(id, ok ? "stored" : "failed");

  if (ok) Serial.println("Routine stored");
}

void cancelRoutine(JsonDocument& d,
                   const char* id,
                   uint64_t expiry) {

  const char* target = d["routineId"] | "";

  if (!routineOK ||
      strcmp(target, routine.id) ||
      (routine.state != RS_STORED &&
       routine.state != RS_RUNNING &&
       routine.state != RS_CANCELLED)) {

    acknowledgeRoutine(id, "failed");
    return;
  }

  strlcpy(routine.requestId, id, sizeof(routine.requestId));

  routine.requestExpiry = expiry;
  routine.requestWasCancel = true;

  bool ok = changeRoutineState(RS_CANCELLED);

  acknowledgeRoutine(id, ok ? "cancelled" : "failed");
}

// MQTT command receiver

void receive(char* topic, uint8_t* payload, unsigned int len) {
  if (strcmp(topic, COMMAND) ||
      len == 0 ||
      len >= sizeof(inbox) ||
      waiting ||
      ackPending ||
      routineAckPending) return;

  memcpy(inbox, payload, len);
  inbox[len] = 0;
  waiting = true;
}

void processLocked(JsonDocument& d) {
  const char* id = d["id"] | "";
  const char* type = d["type"] | "";

  if (!*id ||
      strlen(id) >= sizeof(last.id) ||
      !d["expiresAtMs"].is<uint64_t>()) return;

  uint64_t expiry = d["expiresAtMs"].as<uint64_t>();

  if (!fresh(expiry)) {
    Serial.println("Expired command ignored");
    return;
  }

  if (!strcmp(id, last.id)) {
    ackPending = true;
    return;
  }

  if (*routine.requestId && !strcmp(id, routine.requestId)) {
    acknowledgeRoutine(
      id, !routineOK ? "failed" :
      routine.requestWasCancel ? "cancelled" : "stored"
    );

    return;
  }

  if (expiry <= last.expiry ||
      expiry <= routine.requestExpiry ||
      !storageOK) return;

  if (!strcmp(type, "routine")) {
    storeRoutine(d, id, expiry);
    return;
  }

  if (!strcmp(type, "cancelRoutine")) {
    cancelRoutine(d, id, expiry);
    return;
  }

  if (!d["power"].is<bool>() ||
      !channel(d["r"], 255) ||
      !channel(d["g"], 255) ||
      !channel(d["b"], 255) ||
      !channel(d["brightness"], 100)) return;

  manualOverride();

  last.expiry = expiry;
  strlcpy(last.id, id, sizeof(last.id));
  last.transmitted = false;

  if (!saveRecord()) {
    storageOK = false;
    Serial.println("Storage error; control disabled");
    return;
  }

  last.transmitted = apply(
    d["power"].as<bool>(),
    d["r"].as<int>(),
    d["g"].as<int>(),
    d["b"].as<int>(),
    d["brightness"].as<int>(),
    expiry
  );

  if (!saveRecord()) {
    storageOK = false;
    last.transmitted = false;
  }

  ackPending = true;

  Serial.println(
    last.transmitted ? "BLE transmitted" : "BLE failed or expired"
  );
}

void process() {
  waiting = false;

  JsonDocument d;

  if (deserializeJson(d, inbox)) {
    Serial.println("Invalid JSON ignored");
    return;
  }

  if (xSemaphoreTake(controlLock, portMAX_DELAY) == pdTRUE) {
    processLocked(d);
    xSemaphoreGive(controlLock);
  }
}

// MQTT status and acknowledgment

void publishStatus() {
  if (!due(nextPublish)) return;

  JsonDocument d;

  xSemaphoreTake(controlLock, portMAX_DELAY);

  uint32_t revision = routineRevision;

  if (!ackPending &&
      !routineAckPending &&
      revision == publishedRoutineRevision &&
      !due(nextHeartbeat)) {

    xSemaphoreGive(controlLock);
    return;
  }

  bool sentManual = ackPending;
  bool sentRoutine = !sentManual && routineAckPending;

  d["timestampMs"] = nowMs();

  if (sentManual) {
    d["id"] = last.id;
    d["result"] = last.transmitted ? "transmitted" : "failed";
  } else if (sentRoutine) {
    d["id"] = routineAckId;
    d["result"] = routineAckResult;
  } else {
    d["result"] = "heartbeat";
  }

  d["routineId"] = routine.id;
  d["routineState"] = routineStateName();
  d["routineStartAtMs"] = routine.startAtMs;

  if (*routine.requestId) {
    d["routineRequestId"] = routine.requestId;
    d["routineRequestResult"] =
        !routineOK ? "failed" :
        routine.requestWasCancel ? "cancelled" : "stored";
  }

  xSemaphoreGive(controlLock);

  char out[640];

  if (measureJson(d) >= sizeof(out)) return;

  serializeJson(d, out, sizeof(out));

  nextPublish = millis() + 2500;

  if (mqtt.publish(STATUS, out)) {
    if (sentManual) ackPending = false;
    if (sentRoutine) routineAckPending = false;

    publishedRoutineRevision = revision;
    nextHeartbeat = millis() + 30000;

    Serial.println("Status submitted");
  }
}

// Local Serial Monitor testing

void serialCommand(const char* command) {
  xSemaphoreTake(controlLock, portMAX_DELAY);

  if (!strcmp(command, "preview")) {

    if (!routineOK || !clockOK()) {
      Serial.println("Preview unavailable: storage or clock error");
    } else if (routine.state == RS_STORED ||
               routine.state == RS_RUNNING) {
      Serial.println("Another routine is already scheduled");
    } else {

      // Approved calibrated sunrise, compressed to 20 seconds.
      Point test[] = {
        {0,  255,   0,   0,   1},
        {5,  255,   4,   0,   7},
        {10, 255,  18,   0,  26},
        {15, 255, 184, 132,  57},
        {20, 255, 255, 222, 100}
      };

      routine.magic = ROUTINE_MAGIC;
      routine.state = RS_STORED;
      routine.startAtMs = nowMs() + 10000;
      routine.count = 5;

      snprintf(routine.id, sizeof(routine.id),
               "serial-preview-%lu", (unsigned long)millis());

      memcpy(routine.points, test, sizeof(test));

      if (saveRoutine()) {
        Serial.println("Preview stored. Starts in 10 seconds.");
      }
    }

  } else if (!strcmp(command, "cancel")) {

    if (routineOK &&
        (routine.state == RS_STORED ||
         routine.state == RS_RUNNING)) {

      changeRoutineState(RS_CANCELLED);
    }

  } else if (!strcmp(command, "status")) {

    Serial.print("Routine: ");
    Serial.println(routineStateName());

    Serial.print("Clock: ");
    Serial.println(clockOK() ? "valid" : "unavailable");

    Serial.print("Wi-Fi: ");
    Serial.println(
      WiFi.status() == WL_CONNECTED ? "connected" : "disconnected"
    );

  } else {
    Serial.println("Commands: preview, cancel, status");
  }

  xSemaphoreGive(controlLock);
}

void readSerial() {
  static char command[40];
  static size_t length = 0;

  while (Serial.available()) {
    char c = Serial.read();

    if (c == '\n') {
      command[length] = 0;

      if (length) serialCommand(command);

      length = 0;
    } else if (c != '\r') {
      if (length < sizeof(command) - 1) {
        command[length++] = c;
      }
    }
  }
}

// Setup

void setup() {
  Serial.begin(115200);
  delay(1500);

  if (!strcmp(WIFI_PASSWORD, "REPLACE_ME") ||
      !strcmp(AIO_KEY, "REPLACE_ME")) {

    Serial.println("Edit secrets.h first");
    return;
  }

  storageOK = prefs.begin("smartroom", false);

  if (storageOK && prefs.isKey("last")) {
    storageOK = prefs.getBytes("last", &last, sizeof(last))
                == sizeof(last);
  }

  if (!storageOK) {
    Serial.println("Storage initialization failed");
    return;
  }

  if (last.id[0]) ackPending = true;

  controlLock = xSemaphoreCreateMutex();

  if (!controlLock) {
    storageOK = false;
    Serial.println("Mutex initialization failed");
    return;
  }

  loadRoutine();

  NimBLEDevice::init("SmartRoom-ESP32");

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);

  configTime(0, 0, "pool.ntp.org", "time.nist.gov");

  tls.setCACert(ROOT_CA);
  tls.setHandshakeTimeout(12);

  mqtt.setServer("io.adafruit.com", 8883);
  mqtt.setCallback(receive);
  mqtt.setBufferSize(1024);
  mqtt.setKeepAlive(60);
  mqtt.setSocketTimeout(12);

  if (xTaskCreate(
        routineWorker,
        "routine",
        8192,
        nullptr,
        1,
        nullptr
      ) != pdPASS) {

    routineOK = false;
    Serial.println("Routine worker creation failed");
  }

  Serial.println("Smart Room starting");
  Serial.println("Serial commands: preview, cancel, status");
}

// Network loop — separate from local routine execution

void loop() {
  if (!storageOK) {
    delay(1000);
    return;
  }

  readSerial();

  if (WiFi.status() != WL_CONNECTED || !clockOK()) {
    waiting = false;
    delay(200);
    return;
  }

  if (!mqtt.connected()) {
    waiting = false;

    if (!due(nextConnect)) {
      delay(50);
      return;
    }

    Serial.println("Connecting to Adafruit IO with TLS...");

    if (mqtt.connect("REPLACE_MQTT_CLIENT_ID", USER, AIO_KEY)
        && mqtt.subscribe(COMMAND, 1)) {

      Serial.println("MQTT connected; subscribed to room-command");
      nextHeartbeat = millis();

    } else {

      Serial.printf(
        "MQTT connection/subscription failed: %d\n",
        mqtt.state()
      );

      mqtt.disconnect();
      tls.stop();
    }

    nextConnect = millis() + 10000 + random(0, 3000);
    return;
  }

  if (!mqtt.loop()) {
    waiting = false;
    return;
  }

  if (waiting) process();

  publishStatus();
  delay(10);
}

