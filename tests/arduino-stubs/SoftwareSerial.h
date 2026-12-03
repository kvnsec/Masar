#pragma once
#include "Arduino.h"
struct SoftwareSerial : FakePort {
  SoftwareSerial(int, int) {}
};
