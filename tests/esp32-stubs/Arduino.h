// Syntax-check stubs for the ESP32 bridge sketch (not a simulator).
#pragma once
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
typedef int portMUX_TYPE;
#define portMUX_INITIALIZER_UNLOCKED 0
#define portENTER_CRITICAL(x) (void)(x)
#define portEXIT_CRITICAL(x) (void)(x)
#define SERIAL_8N1 0
static unsigned long millis() { return 0; }
static void delay(unsigned long) {}
struct HardwareSerial { HardwareSerial(int) {} void begin(unsigned long, int, int, int) {} void begin(unsigned long) {}
  void print(const char*) {} void println(const char*) {} void write(const uint8_t*, size_t) {} int available() { return 0; } int read() { return 0; } };
static HardwareSerial Serial(0);
