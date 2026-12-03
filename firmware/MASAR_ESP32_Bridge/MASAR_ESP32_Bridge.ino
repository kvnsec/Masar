/*
  MASAR ESP32 Bluetooth-to-UART bridge   (firmware v1.1)

  Board: ESP32 Dev Module (classic ESP32 module)
  Browser -> ESP32: Bluetooth Low Energy Nordic UART Service (NUS)
  ESP32 -> Arduino Uno: UART2 at 9600 baud

  UART wiring:
    ESP32 GPIO17 TX2  -> Arduino Uno D2 (SoftwareSerial RX)
    ESP32 GPIO16 RX2  <- Arduino Uno D3 (SoftwareSerial TX) THROUGH a voltage divider
    ESP32 GND         -- Arduino Uno GND

  Use a 1k resistor from Uno D3 to the ESP32 GPIO16 input node, and a 2k
  resistor from that node to GND. This reduces the Uno's 5V TX signal to
  approximately 3.3V for the ESP32. Never connect Uno 5V directly to GPIO16.

  The ESP32 does not drive the L298N. The Arduino Uno is the only motor
  controller. The ESP32 forwards short text commands and replies.

  Safety behaviour (v1.1):
    * The HEARTBEAT that keeps the Uno's watchdog alive now comes from the
      BROWSER and is merely relayed here. (Before v1.1 the ESP32 generated it
      itself, which kept the car running if the web page froze but Bluetooth
      stayed connected.) If the browser's heartbeat stops for more than 1 s
      while connected, the bridge sends ESTOP to the Uno itself.
    * ESTOP / STOP written by the browser bypass the queue and go straight to
      the Uno.
    * A BLE disconnect sends ESTOP.
    * Commands are queued in a byte FIFO, so two quick writes no longer
      overwrite each other.
    * Optional PIN (MASAR_PIN below). When set, nothing except ESTOP reaches
      the Uno until the browser sends "AUTH <pin>". This is a light deterrent
      against a bystander opening the public web page, NOT strong security:
      the PIN is sent over unencrypted BLE. For stronger protection use BLE
      bonding with a passkey.

  Tested against the ESP32 Arduino core 2.0.x BLE library API. The core 3.x
  BLE library is source-compatible for the calls used here, but has not been
  verified on hardware.
*/

#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>
#include <string.h>

// ---- user settings ----------------------------------------------------------
static const char* MASAR_PIN = "";   // e.g. "4821". Empty string = no PIN required.
static const int UART_RX_PIN = 16;
static const int UART_TX_PIN = 17;
static const uint32_t LINK_BAUD = 9600;
// -----------------------------------------------------------------------------

static const char* DEVICE_NAME = "Masar-Car";
static const char* SERVICE_UUID = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
static const char* RX_UUID = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
static const char* TX_UUID = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";

static const uint32_t BROWSER_HEARTBEAT_TIMEOUT_MS = 1000;
static const size_t NOTIFY_CHUNK = 20;  // safe payload even if the MTU was not negotiated
static const uint8_t MAX_PIN_FAILS = 3;
static const uint32_t PIN_LOCK_MS = 10000;

HardwareSerial UnoLink(2);
static BLECharacteristic* notifyCharacteristic = nullptr;
static portMUX_TYPE bridgeMux = portMUX_INITIALIZER_UNLOCKED;

// Shared between the BLE task and loop(); guarded by bridgeMux.
static volatile bool bleConnected = false;
static volatile bool disconnectPending = false;
static volatile bool authed = false;
static volatile uint8_t pendingReply = 0;  // 0 none, 1 AUTH OK, 2 AUTH FAIL, 3 ERR AUTH, 4 ERR LOCKED
static volatile bool estopPending = false;
static volatile uint32_t lastBrowserHeartbeat = 0;
static volatile bool browserHeartbeatSeen = false;
static uint8_t pinFails = 0;
static uint32_t pinLockedUntil = 0;

static const size_t FIFO_SIZE = 256;
static uint8_t fifo[FIFO_SIZE];
static size_t fifoHead = 0, fifoTail = 0, fifoCount = 0;

static char unoLine[100];
static size_t unoLineLength = 0;
static bool heartbeatLapseHandled = false;

static bool pinRequired() { return MASAR_PIN[0] != '\0'; }

// Call with bridgeMux held.
static void fifoPushLocked(const uint8_t* data, size_t length) {
  if (length > FIFO_SIZE - fifoCount) {
    // Not enough room: drop this write rather than forward half a command.
    return;
  }
  for (size_t i = 0; i < length; i++) {
    fifo[fifoTail] = data[i];
    fifoTail = (fifoTail + 1) % FIFO_SIZE;
  }
  fifoCount += length;
}

static size_t fifoPop(uint8_t* out, size_t maxLength) {
  size_t n = 0;
  portENTER_CRITICAL(&bridgeMux);
  while (n < maxLength && fifoCount > 0) {
    out[n++] = fifo[fifoHead];
    fifoHead = (fifoHead + 1) % FIFO_SIZE;
    fifoCount--;
  }
  portEXIT_CRITICAL(&bridgeMux);
  return n;
}

static void fifoClear() {
  portENTER_CRITICAL(&bridgeMux);
  fifoHead = fifoTail = fifoCount = 0;
  portEXIT_CRITICAL(&bridgeMux);
}

static void notifyText(const char* text) {
  if (!notifyCharacteristic || !bleConnected || !text || !*text) return;
  char packet[104];
  size_t length = strnlen(text, sizeof(packet) - 2);
  memcpy(packet, text, length);
  packet[length++] = '\n';
  for (size_t offset = 0; offset < length; offset += NOTIFY_CHUNK) {
    const size_t n = (length - offset < NOTIFY_CHUNK) ? (length - offset) : NOTIFY_CHUNK;
    notifyCharacteristic->setValue((uint8_t*)(packet + offset), n);
    notifyCharacteristic->notify();
    delay(3);  // give the BLE stack room between chunks
  }
}

class MasarServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* server) override {
    (void)server;
    portENTER_CRITICAL(&bridgeMux);
    bleConnected = true;
    authed = !pinRequired();
    browserHeartbeatSeen = false;
    pendingReply = 0;
    portEXIT_CRITICAL(&bridgeMux);
  }

  void onDisconnect(BLEServer* server) override {
    portENTER_CRITICAL(&bridgeMux);
    bleConnected = false;
    authed = false;
    disconnectPending = true;
    browserHeartbeatSeen = false;
    portEXIT_CRITICAL(&bridgeMux);
    server->startAdvertising();
  }
};

class MasarWriteCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* characteristic) override {
    auto value = characteristic->getValue();  // std::string (core 2.x) or String (core 3.x)
    const size_t length = value.length();
    if (length == 0 || length >= 80) return;  // ignore empty or oversized writes
    char text[80];
    memcpy(text, value.c_str(), length);
    text[length] = '\0';

    // 1) Emergency stop always wins and is never queued or PIN-gated.
    if (strstr(text, "ESTOP") != nullptr || strncmp(text, "STOP", 4) == 0) {
      portENTER_CRITICAL(&bridgeMux);
      estopPending = true;
      portEXIT_CRITICAL(&bridgeMux);
      UnoLink.print("ESTOP\n");
      return;
    }

    // 2) PIN handshake.
    if (strncmp(text, "AUTH", 4) == 0) {
      const char* given = text + 4;
      while (*given == ' ') given++;
      char pin[24];
      size_t p = 0;
      while (given[p] && given[p] != '\n' && given[p] != '\r' && p < sizeof(pin) - 1) { pin[p] = given[p]; p++; }
      pin[p] = '\0';
      const uint32_t now = millis();
      portENTER_CRITICAL(&bridgeMux);
      if (!pinRequired()) {
        authed = true;
        pendingReply = 1;
      } else if (pinLockedUntil != 0 && (int32_t)(now - pinLockedUntil) < 0) {
        pendingReply = 4;
      } else if (strcmp(pin, MASAR_PIN) == 0) {
        authed = true;
        pinFails = 0;
        pendingReply = 1;
      } else {
        authed = false;
        if (++pinFails >= MAX_PIN_FAILS) {
          pinFails = 0;
          pinLockedUntil = now + PIN_LOCK_MS;
        }
        pendingReply = 2;
      }
      portEXIT_CRITICAL(&bridgeMux);
      return;
    }

    const bool isHeartbeat = strncmp(text, "HEARTBEAT", 9) == 0;

    portENTER_CRITICAL(&bridgeMux);
    if (!authed) {
      if (!isHeartbeat) pendingReply = 3;  // "ERR AUTH"
      portEXIT_CRITICAL(&bridgeMux);
      return;
    }
    if (isHeartbeat) {
      lastBrowserHeartbeat = millis();
      browserHeartbeatSeen = true;
    }
    uint8_t buffer[81];
    memcpy(buffer, text, length);
    size_t outLength = length;
    if (buffer[outLength - 1] != '\n') buffer[outLength++] = '\n';
    fifoPushLocked(buffer, outLength);
    portEXIT_CRITICAL(&bridgeMux);
  }
};

static void beginBluetooth() {
  BLEDevice::init(DEVICE_NAME);
  BLEDevice::setMTU(64);

  BLEServer* server = BLEDevice::createServer();
  server->setCallbacks(new MasarServerCallbacks());

  BLEService* service = server->createService(SERVICE_UUID);
  notifyCharacteristic = service->createCharacteristic(
    TX_UUID,
    BLECharacteristic::PROPERTY_NOTIFY
  );
  notifyCharacteristic->addDescriptor(new BLE2902());

  BLECharacteristic* writeCharacteristic = service->createCharacteristic(
    RX_UUID,
    BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR
  );
  writeCharacteristic->setCallbacks(new MasarWriteCallbacks());

  service->start();
  BLEAdvertising* advertising = BLEDevice::getAdvertising();
  advertising->addServiceUUID(SERVICE_UUID);
  advertising->setScanResponse(true);
  BLEDevice::startAdvertising();
}

void setup() {
  Serial.begin(115200);  // USB diagnostics only; the website uses BLE for this board.
  UnoLink.begin(LINK_BAUD, SERIAL_8N1, UART_RX_PIN, UART_TX_PIN);
  beginBluetooth();
  delay(150);
  Serial.println(pinRequired() ? "MASAR ESP32 bridge ready (PIN required)." : "MASAR ESP32 bridge ready (no PIN).");
}

void loop() {
  bool sendStop = false;
  bool connectedNow = false;
  bool authedNow = false;
  bool seenHeartbeat = false;
  uint32_t lastHb = 0;
  uint8_t reply = 0;

  portENTER_CRITICAL(&bridgeMux);
  if (disconnectPending) {
    disconnectPending = false;
    sendStop = true;
  }
  connectedNow = bleConnected;
  authedNow = authed;
  seenHeartbeat = browserHeartbeatSeen;
  lastHb = lastBrowserHeartbeat;
  reply = pendingReply;
  pendingReply = 0;
  portEXIT_CRITICAL(&bridgeMux);

  // Disconnect stops the Uno immediately. The Uno watchdog is a second layer.
  if (sendStop) {
    fifoClear();
    UnoLink.print("ESTOP\n");
    Serial.println("BLE disconnected: ESTOP forwarded to Uno.");
    heartbeatLapseHandled = false;
  }

  if (reply == 1) notifyText("AUTH OK");
  else if (reply == 2) notifyText("AUTH FAIL");
  else if (reply == 3) notifyText("ERR AUTH");
  else if (reply == 4) notifyText("ERR LOCKED");

  // Relay queued browser commands (including the browser's heartbeat) to the Uno.
  if (connectedNow && authedNow) {
    uint8_t chunk[48];
    size_t n;
    while ((n = fifoPop(chunk, sizeof(chunk))) > 0) {
      UnoLink.write(chunk, n);
    }
  }

  // The browser, not the ESP32, proves the page is alive. If its heartbeat
  // stops while Bluetooth stays connected (frozen tab, sleeping phone), stop.
  if (connectedNow && seenHeartbeat) {
    const bool lapsed = (millis() - lastHb) > BROWSER_HEARTBEAT_TIMEOUT_MS;
    if (lapsed && !heartbeatLapseHandled) {
      heartbeatLapseHandled = true;
      UnoLink.print("ESTOP\n");
      Serial.println("Browser heartbeat lost: ESTOP forwarded to Uno.");
    } else if (!lapsed) {
      heartbeatLapseHandled = false;
    }
  }

  // Forward each complete line from the Uno to the browser's notification characteristic.
  while (UnoLink.available()) {
    const char incoming = (char)UnoLink.read();
    if (incoming == '\r') continue;
    if (incoming == '\n') {
      unoLine[unoLineLength] = '\0';
      if (unoLineLength > 0) {
        notifyText(unoLine);
        Serial.print("Uno -> BLE: ");
        Serial.println(unoLine);
      }
      unoLineLength = 0;
    } else if (unoLineLength < sizeof(unoLine) - 1) {
      unoLine[unoLineLength++] = incoming;
    } else {
      unoLineLength = 0;  // Discard an overlong line instead of forwarding corrupted text.
    }
  }

  delay(2);
}
