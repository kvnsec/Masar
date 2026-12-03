#pragma once
#include "Arduino.h"
class BLEServer; class BLEService;
class BLEDescriptor {}; class BLE2902 : public BLEDescriptor {};
class BLECharacteristic { public:
  static const int PROPERTY_NOTIFY = 1, PROPERTY_WRITE = 2, PROPERTY_WRITE_NR = 4;
  std::string getValue() { return ""; } void setValue(uint8_t*, size_t) {} void notify() {}
  void addDescriptor(BLEDescriptor*) {} void setCallbacks(class BLECharacteristicCallbacks*) {} };
class BLECharacteristicCallbacks { public: virtual ~BLECharacteristicCallbacks() {} virtual void onWrite(BLECharacteristic*) {} };
class BLEService { public: BLECharacteristic* createCharacteristic(const char*, int) { return new BLECharacteristic(); } void start() {} };
class BLEServerCallbacks { public: virtual ~BLEServerCallbacks() {} virtual void onConnect(BLEServer*) {} virtual void onDisconnect(BLEServer*) {} };
class BLEServer { public: void setCallbacks(BLEServerCallbacks*) {} BLEService* createService(const char*) { return new BLEService(); } void startAdvertising() {} };
class BLEAdvertising { public: void addServiceUUID(const char*) {} void setScanResponse(bool) {} };
class BLEDevice { public: static void init(const char*) {} static void setMTU(int) {} static BLEServer* createServer() { return new BLEServer(); }
  static BLEAdvertising* getAdvertising() { static BLEAdvertising a; return &a; } static void startAdvertising() {} };
