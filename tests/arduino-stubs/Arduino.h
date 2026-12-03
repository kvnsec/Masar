// Minimal Arduino API stubs so MASAR_Uno.ino can be compiled and simulated on a PC.
// Test-only: never copy this into the Arduino IDE.
#pragma once
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <string>
#include <vector>

#define HIGH 1
#define LOW 0
#define INPUT 0
#define OUTPUT 1
#define A0 14
#define A1 15
#define A2 16

struct FakePort {
  std::deque<char> rx;
  std::vector<std::string> out;
  void begin(long) {}
  int available() { return (int)rx.size(); }
  int read() { if (rx.empty()) return -1; char c = rx.front(); rx.pop_front(); return (unsigned char)c; }
  void println(const char* s) { out.emplace_back(s); }
  void feed(const std::string& s) { for (char c : s) rx.push_back(c); }
};
static FakePort Serial;

// ---- simulated world ----
static unsigned long g_ms = 1000;
static int g_front = 400, g_rear = 400;   // cm; 400 = no echo
static int g_frontOnce = -1;              // one-shot front reading (noise injection)
static int g_ena = 0, g_enb = 0;
static unsigned long millis() { return g_ms; }
static void delay(unsigned long ms) { g_ms += ms; }
static void delayMicroseconds(unsigned int) {}
static void pinMode(int, int) {}
static void digitalWrite(int, int) {}
static void analogWrite(int pin, int v) { if (pin == 5) g_ena = v; if (pin == 10) g_enb = v; }
static unsigned long pulseIn(int pin, int, unsigned long) {
  int cm = 400;
  if (pin == A0) { if (g_frontOnce > 0) { cm = g_frontOnce; g_frontOnce = -1; } else cm = g_front; }
  else if (pin == A2) cm = g_rear;
  return cm >= 400 ? 0UL : (unsigned long)cm * 58UL;
}
