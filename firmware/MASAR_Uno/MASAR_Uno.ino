/*
  Masar chassis — Arduino Uno R3   (firmware v1.1)

  Route graph must match core.js (BAYS + shortestPath) in the website:
    5 columns, 3 rows, index = row * 5 + col
    bays: (0,0)=1 (0,2)=2 (0,4)=3 (2,0)=4 (2,2)=5 (2,4)=6
    horizontal edge cost 100, vertical edge cost 80
    neighbour order east, west, south, north; ties -> lowest node index
    heading 0 east, 1 south, 2 west, 3 north
  Board: Arduino Uno. Baud: 9600.

  L298N (remove ENA and ENB jumpers):
    D5 ENA, D6 IN1, D7 IN2, D8 IN3, D9 IN4, D10 ENB
    OUT1/OUT2 both LEFT motors in parallel
    OUT3/OUT4 both RIGHT motors in parallel
    Use a motor supply that matches the motors and the driver's current rating.
    Motor supply ground, Uno GND, ESP32 GND and sensor GND must be common.
    Do not connect the L298N 5V output to a USB-powered Uno.

  HC-SR04 front: Trig D4, Echo A0. Rear: Trig A1, Echo A2. VCC 5V.
  ESP32 bridge UART: ESP32 GPIO17 TX2 -> Uno D2 (SoftwareSerial RX).
  Uno D3 (SoftwareSerial TX) -> ESP32 GPIO16 RX2 THROUGH a 1k/2k divider.
  ESP32 GND and Uno GND must be connected. Do not connect Uno 5V to ESP32 3V3.

  Tune LEFT_SIGN / RIGHT_SIGN, CM_PER_SEC, TURN_MS on the floor.
  Commands, one per line:
    PING, HEARTBEAT, GOTO 1..6, STOP, ESTOP, JOG F|B|L|R|S, RESET, CLEAR, STATUS

  Safety behaviour (v1.1):
    * HEARTBEAT must come from the BROWSER (relayed by the ESP32, or sent
      directly over USB). No fresh heartbeat -> GOTO / JOG refused, motion stops.
    * The controller tracks whether it still knows where the vehicle is
      ("pose valid"). After power-up it does NOT know: the operator must place
      the stopped vehicle at Bay 1 and send RESET. Any interrupted or manual
      movement (ESTOP, link loss, jog, stuck) makes the pose invalid again and
      the controller reports LOST. GOTO is refused (ERR POSE) until RESET.
    * An obstacle must be seen on two readings ~60 ms apart before it is acted on.
    * The rear sensor is watched while reversing.
    * Replies go to the channel that asked (USB or ESP32 bridge) so the
      SoftwareSerial link, which cannot receive while it transmits, stays quiet
      when no bridge is in use.
*/

#include <SoftwareSerial.h>

static const int ENA = 5, IN1 = 6, IN2 = 7, IN3 = 8, IN4 = 9, ENB = 10;
static const int FTRIG = 4, FECHO = A0, RTRIG = A1, RECHO = A2;
static const int LEFT_SIGN = 1;
static const int RIGHT_SIGN = 1;
static const int CRUISE = 190;
static const int TURN_PWM = 170;
static const int CM_PER_SEC = 22;
static const unsigned long TURN_MS = 650;
static const int OBS_CM = 18;
static const int FAR_CM = 400;                      // "no echo" / out of range
static const unsigned long CONFIRM_MS = 60;         // gap between the two obstacle readings
static const unsigned long HEARTBEAT_TIMEOUT_MS = 1100;
static const unsigned long BRIDGE_ACTIVE_MS = 3000; // bridge counts as present this long after its last line

SoftwareSerial bridgeLink(2, 3);
static bool controllerHeartbeatSeen = false;
static unsigned long lastControllerHeartbeat = 0;
static bool lineFromBridge = false;
static bool cmdFromBridge = false;
static unsigned long lastBridgeSeen = 0;
static bool bridgeSeenEver = false;

struct Step {
  uint8_t kind;
  uint8_t a;
  uint8_t b;
};

static Step queue[48];
static uint8_t qh = 0, qt = 0, qn = 0;
static bool blocked[15][15];
static uint8_t cur = 0;
static uint8_t heading = 0;
static uint8_t pendingHeading = 0;
static uint8_t segFrom = 0, segTo = 0;
static int driveCm = 0;
static int goalBay = 0;
static int jogDir = 0;
static bool poseValid = false;  // unknown until the operator sends RESET
static char line[80];
static uint8_t llen = 0;

enum RunState : uint8_t { ST_IDLE, ST_TURN, ST_DRIVE, ST_REVERSE, ST_JOG };
static RunState st = ST_IDLE;
static unsigned long stAt = 0, stDur = 0, lastPing = 0, lastUs = 0;

static const uint8_t BAY_NODE[7] = {0, 0, 2, 4, 10, 12, 14};

static int nx(uint8_t i) { return 50 + (i % 5) * 100; }
static int ny(uint8_t i) { return 40 + (i / 5) * 80; }

static int bayOf(uint8_t i) {
  if (i == 0) return 1;
  if (i == 2) return 2;
  if (i == 4) return 3;
  if (i == 10) return 4;
  if (i == 12) return 5;
  if (i == 14) return 6;
  return 0;
}

static uint8_t headingBetween(uint8_t a, uint8_t b) {
  int dx = nx(b) - nx(a);
  int dy = ny(b) - ny(a);
  if (dx > 0) return 0;
  if (dy > 0) return 1;
  if (dx < 0) return 2;
  return 3;
}

static int edgeCm(uint8_t a, uint8_t b) {
  int dx = nx(b) - nx(a);
  int dy = ny(b) - ny(a);
  if (dx < 0) dx = -dx;
  if (dy < 0) dy = -dy;
  return dx + dy;
}

static bool bridgeActive() {
  return bridgeSeenEver && (millis() - lastBridgeSeen) < BRIDGE_ACTIVE_MS;
}

// USB always gets every line (hardware UART is buffered). The SoftwareSerial
// bridge only gets lines while an ESP32 is actually talking to us, or when it
// asked the question.
static void emit(const char* s) {
  Serial.println(s);
  if (cmdFromBridge || bridgeActive()) bridgeLink.println(s);
}

static void tank(int left, int right) {
  left *= LEFT_SIGN;
  right *= RIGHT_SIGN;
  if (left > 255) left = 255;
  if (left < -255) left = -255;
  if (right > 255) right = 255;
  if (right < -255) right = -255;
  digitalWrite(IN1, left >= 0 ? HIGH : LOW);
  digitalWrite(IN2, left > 0 ? LOW : HIGH);
  analogWrite(ENA, abs(left));
  digitalWrite(IN3, right >= 0 ? HIGH : LOW);
  digitalWrite(IN4, right > 0 ? LOW : HIGH);
  analogWrite(ENB, abs(right));
  if (left > 40 && right > 40) jogDir = 1;
  else if (left < -40 && right < -40) jogDir = -1;
  else jogDir = 0;
}

static void clearQueue() { qh = qt = qn = 0; }

static void invalidatePose() {
  if (poseValid) {
    poseValid = false;
    emit("LOST");
  }
}

// Stop everything. If a movement was in progress the vehicle may now be
// somewhere between graph nodes, so the logical position can no longer be trusted.
static void haltMotion() {
  const bool wasMoving = (st != ST_IDLE);
  tank(0, 0);
  clearQueue();
  goalBay = 0;
  st = ST_IDLE;
  if (wasMoving) invalidatePose();
}

static void enqueue(uint8_t kind, uint8_t a, uint8_t b) {
  if (qn >= 48) {
    emit("ERR QUEUE");
    return;
  }
  queue[qt] = {kind, a, b};
  qt = (uint8_t)((qt + 1) % 48);
  qn++;
}

static bool dequeue(Step& s) {
  if (!qn) return false;
  s = queue[qh];
  qh = (uint8_t)((qh + 1) % 48);
  qn--;
  return true;
}

static int measure(int trig, int echo) {
  digitalWrite(trig, LOW);
  delayMicroseconds(2);
  digitalWrite(trig, HIGH);
  delayMicroseconds(10);
  digitalWrite(trig, LOW);
  unsigned long us = pulseIn(echo, HIGH, 12000UL);
  if (us == 0) return FAR_CM;
  int cm = (int)(us / 58UL);
  if (cm <= 0 || cm > FAR_CM) return FAR_CM;
  return cm;
}

static bool isClose(int cm) { return cm > 0 && cm < OBS_CM; }

// First reading was already "close". Stop, wait a moment and read again so a
// single noisy echo cannot block a route. Returns the second reading when the
// obstacle is confirmed, or 0 when it is not (caller then resumes).
static int confirmClose(int trig, int echo) {
  tank(0, 0);
  delay(CONFIRM_MS);
  int second = measure(trig, echo);
  return isClose(second) ? second : 0;
}

static int dijkstra(uint8_t src, uint8_t dst, uint8_t* out, int maxLen) {
  int dista[15], prev[15];
  uint8_t used[15];
  for (int i = 0; i < 15; i++) {
    dista[i] = 100000;
    prev[i] = -1;
    used[i] = 0;
  }
  dista[src] = 0;
  const int8_t drs[4] = {0, 0, 1, -1};
  const int8_t dcs[4] = {1, -1, 0, 0};
  for (int iter = 0; iter < 15; iter++) {
    int u = -1, best = 100000;
    for (int i = 0; i < 15; i++) {
      if (!used[i] && dista[i] < best) {
        best = dista[i];
        u = i;
      }
    }
    if (u < 0) break;
    used[u] = 1;
    if (u == (int)dst) break;
    int r = u / 5, c = u % 5;
    for (int k = 0; k < 4; k++) {
      int rr = r + drs[k], cc = c + dcs[k];
      if (rr < 0 || cc < 0 || rr >= 3 || cc >= 5) continue;
      int v = rr * 5 + cc;
      if (blocked[u][v]) continue;
      int w = drs[k] != 0 ? 80 : 100;
      if (dista[u] + w < dista[v]) {
        dista[v] = dista[u] + w;
        prev[v] = u;
      }
    }
  }
  if (dista[dst] >= 100000) return 0;
  uint8_t rev[16];
  int n = 0;
  for (int v = dst; v >= 0 && n < 16;) {
    rev[n++] = (uint8_t)v;
    if (v == (int)src) break;
    v = prev[v];
  }
  if (n == 0 || rev[n - 1] != src || n > maxLen) return 0;
  for (int i = 0; i < n; i++) out[i] = rev[n - 1 - i];
  return n;
}

static void beginTurn(int dir) {
  st = ST_TURN;
  stAt = millis();
  stDur = TURN_MS;
  if (dir > 0) {
    tank(TURN_PWM, -TURN_PWM);
    pendingHeading = (uint8_t)((heading + 1) % 4);
  } else {
    tank(-TURN_PWM, TURN_PWM);
    pendingHeading = (uint8_t)((heading + 3) % 4);
  }
}

static void beginDrive(uint8_t a, uint8_t b) {
  segFrom = a;
  segTo = b;
  driveCm = edgeCm(a, b);
  st = ST_DRIVE;
  stAt = millis();
  stDur = (unsigned long)driveCm * 1000UL / (unsigned long)CM_PER_SEC;
  if (stDur < 80) stDur = 80;
  tank(CRUISE, CRUISE);
  char m[24];
  snprintf(m, sizeof m, "SEG %u %u", a, b);
  emit(m);
}

static void pumpQueue();

static void enqueuePath(uint8_t* path, int len) {
  uint8_t h = heading;
  for (int i = 0; i < len - 1; i++) {
    uint8_t a = path[i], b = path[i + 1];
    uint8_t want = headingBetween(a, b);
    int diff = (int(want) - int(h) + 4) % 4;
    if (diff == 1) enqueue(2, a, b);
    else if (diff == 3) enqueue(1, a, b);
    else if (diff == 2) {
      enqueue(2, a, b);
      enqueue(2, a, b);
    }
    enqueue(3, a, b);
    h = want;
  }
}

static void replan(bool fresh) {
  if (!goalBay) return;
  uint8_t dest = BAY_NODE[goalBay];
  uint8_t path[16];
  int len = dijkstra(cur, dest, path, 16);
  if (len <= 0) {
    emit("ERR NOROUTE");
    goalBay = 0;
    st = ST_IDLE;
    return;
  }
  if (len == 1) {
    char m[24];
    snprintf(m, sizeof m, "ARRIVED %d", goalBay);
    emit(m);
    goalBay = 0;
    st = ST_IDLE;
    return;
  }
  if (!fresh) emit("LOG REROUTE");
  enqueuePath(path, len);
  pumpQueue();
}

static void pumpQueue() {
  Step s;
  if (!dequeue(s)) {
    tank(0, 0);
    st = ST_IDLE;
    int bay = bayOf(cur);
    if (goalBay && bay == goalBay) {
      char m[24];
      snprintf(m, sizeof m, "ARRIVED %d", goalBay);
      emit(m);
      goalBay = 0;
    }
    return;
  }
  if (s.kind == 1) beginTurn(-1);
  else if (s.kind == 2) beginTurn(1);
  else beginDrive(s.a, s.b);
}

static void finishDrive() {
  tank(0, 0);
  cur = segTo;
  heading = headingBetween(segFrom, segTo);
  char m[32];
  snprintf(m, sizeof m, "POSE %u %u %d", cur, heading, bayOf(cur));
  emit(m);
  pumpQueue();
}

static bool linkFresh() {
  return controllerHeartbeatSeen && (millis() - lastControllerHeartbeat) <= HEARTBEAT_TIMEOUT_MS;
}

static void onObstacle(int cmFront) {
  tank(0, 0);
  char m[40];
  snprintf(m, sizeof m, "OBS F %d", cmFront);
  emit(m);
  blocked[segFrom][segTo] = true;
  blocked[segTo][segFrom] = true;
  snprintf(m, sizeof m, "BLOCK %u %u", segFrom, segTo);
  emit(m);
  unsigned long gone = millis() - stAt;
  int backCm = (int)((gone * (unsigned long)CM_PER_SEC) / 1000UL);
  if (backCm > driveCm) backCm = driveCm;
  clearQueue();
  cur = segFrom;
  if (backCm > 8) {
    int rear = measure(RTRIG, RECHO);
    snprintf(m, sizeof m, "US %d %d", cmFront, rear);
    emit(m);
    if (isClose(rear)) {
      emit("ERR STUCK");
      goalBay = 0;
      st = ST_IDLE;
      invalidatePose();  // the vehicle is mid-segment and could not back out
      return;
    }
    st = ST_REVERSE;
    stAt = millis();
    stDur = (unsigned long)backCm * 1000UL / (unsigned long)CM_PER_SEC;
    if (stDur < 80) stDur = 80;
    tank(-CRUISE, -CRUISE);
    return;
  }
  st = ST_IDLE;
  replan(false);
}

static void startGoto(int bay) {
  // Never begin a route unless the active browser link is sending heartbeats.
  if (!linkFresh()) {
    emit("ERR LINK");
    return;
  }
  if (bay < 1 || bay > 6) {
    emit("ERR BADBAY");
    return;
  }
  if (st != ST_IDLE) {
    emit("ERR BUSY");
    return;
  }
  if (!poseValid) {
    emit("ERR POSE");
    emit("LOST");
    return;
  }
  clearQueue();
  goalBay = bay;
  char m[24];
  snprintf(m, sizeof m, "ACK GOTO %d", bay);
  emit(m);
  replan(true);
}

static void doReset() {
  tank(0, 0);
  clearQueue();
  st = ST_IDLE;
  goalBay = 0;
  cur = 0;
  heading = 0;
  poseValid = true;
  memset(blocked, 0, sizeof blocked);
  emit("POSE 0 0 1");
  emit("LOG RESET");
}

static void doJog(char d) {
  if (d == 'S' || d == 's' || d == 0) {
    haltMotion();
    emit("STOP");
    return;
  }
  if (st != ST_IDLE && st != ST_JOG) {
    emit("ERR BUSY");
    return;
  }
  tank(0, 0);
  // Manual pulses require the same live link as a route command.
  if (!linkFresh()) {
    st = ST_IDLE;
    emit("ERR LINK");
    return;
  }
  const bool valid = (d == 'F' || d == 'f' || d == 'B' || d == 'b' || d == 'L' || d == 'l' || d == 'R' || d == 'r');
  if (!valid) {
    st = ST_IDLE;
    emit("ERR JOG");
    return;
  }
  clearQueue();
  goalBay = 0;
  st = ST_JOG;
  stAt = millis();
  invalidatePose();  // manual movement is not tracked on the route map
  if (d == 'F' || d == 'f') tank(CRUISE, CRUISE);
  else if (d == 'B' || d == 'b') tank(-CRUISE, -CRUISE);
  else if (d == 'L' || d == 'l') tank(-TURN_PWM, TURN_PWM);
  else tank(TURN_PWM, -TURN_PWM);
}

static void status() {
  int f = measure(FTRIG, FECHO);
  int r = measure(RTRIG, RECHO);
  char m[40];
  if (poseValid) {
    snprintf(m, sizeof m, "POSE %u %u %d", cur, heading, bayOf(cur));
    emit(m);
  } else {
    emit("LOST");
  }
  snprintf(m, sizeof m, "US %d %d", f, r);
  emit(m);
}

static void handleLine(char* s, bool fromBridge) {
  while (*s == ' ') s++;
  if (!*s) return;
  if (fromBridge) {
    bridgeSeenEver = true;
    lastBridgeSeen = millis();
  }
  cmdFromBridge = fromBridge;
  if (strncmp(s, "HEARTBEAT", 9) == 0) {
    // Accepted from either the ESP32 bridge (relaying the browser) or direct USB.
    controllerHeartbeatSeen = true;
    lastControllerHeartbeat = millis();
  } else if (strncmp(s, "PING", 4) == 0) {
    emit("PONG");
  } else if (strncmp(s, "GOTO", 4) == 0) {
    startGoto(atoi(s + 4));
  } else if (strncmp(s, "ESTOP", 5) == 0 || strncmp(s, "STOP", 4) == 0) {
    haltMotion();
    emit("STOP");
  } else if (strncmp(s, "JOG", 3) == 0) {
    char* p = s + 3;
    while (*p == ' ') p++;
    doJog(*p);
  } else if (strncmp(s, "RESET", 5) == 0) {
    doReset();
  } else if (strncmp(s, "CLEAR", 5) == 0) {
    memset(blocked, 0, sizeof blocked);
    emit("LOG CLEARED");
  } else if (strncmp(s, "STATUS", 6) == 0) {
    status();
  }
  cmdFromBridge = false;
}

static void takeChar(char c, bool fromBridge) {
  if (c == '\r') return;
  if (c == '\n') {
    line[llen] = 0;
    if (llen) handleLine(line, lineFromBridge);
    llen = 0;
    lineFromBridge = false;
    return;
  }
  if (llen == 0) lineFromBridge = fromBridge;
  if (llen < sizeof(line) - 1) line[llen++] = c;
}

void setup() {
  pinMode(ENA, OUTPUT);
  pinMode(IN1, OUTPUT);
  pinMode(IN2, OUTPUT);
  pinMode(IN3, OUTPUT);
  pinMode(IN4, OUTPUT);
  pinMode(ENB, OUTPUT);
  pinMode(FTRIG, OUTPUT);
  pinMode(RTRIG, OUTPUT);
  pinMode(FECHO, INPUT);
  pinMode(RECHO, INPUT);
  tank(0, 0);
  Serial.begin(9600);
  bridgeLink.begin(9600);
  delay(200);
  emit("LOG READY");
  emit("LOST");  // after power-up the position is unknown until RESET at Bay 1
}

void loop() {
  while (Serial.available()) takeChar((char)Serial.read(), false);
  while (bridgeLink.available()) takeChar((char)bridgeLink.read(), true);
  unsigned long now = millis();

  // If the active browser link stops sending heartbeats, stop the motors.
  if (st != ST_IDLE && !linkFresh()) {
    haltMotion();
    emit("ERR LINK");
    return;
  }
  if (st == ST_DRIVE) {
    if (now - lastPing > 120) {
      lastPing = now;
      int f = measure(FTRIG, FECHO);
      if (now - lastUs > 500) {
        lastUs = now;
        int r = measure(RTRIG, RECHO);
        char m[24];
        snprintf(m, sizeof m, "US %d %d", f, r);
        emit(m);
      }
      if (isClose(f)) {
        int confirmed = confirmClose(FTRIG, FECHO);
        if (confirmed) {
          onObstacle(confirmed);
          return;
        }
        // False alarm: carry on, and do not count the pause as distance travelled.
        stAt += CONFIRM_MS + 5;
        tank(CRUISE, CRUISE);
      }
    }
    if (now - stAt >= stDur) finishDrive();
  } else if (st == ST_TURN) {
    if (now - stAt >= stDur) {
      tank(0, 0);
      heading = pendingHeading;
      char m[32];
      snprintf(m, sizeof m, "POSE %u %u %d", cur, heading, bayOf(cur));
      emit(m);
      pumpQueue();
    }
  } else if (st == ST_REVERSE) {
    if (now - lastPing > 120) {
      lastPing = now;
      int r = measure(RTRIG, RECHO);
      if (isClose(r)) {
        int confirmed = confirmClose(RTRIG, RECHO);
        if (confirmed) {
          clearQueue();
          goalBay = 0;
          st = ST_IDLE;
          char m[24];
          snprintf(m, sizeof m, "OBS R %d", confirmed);
          emit(m);
          emit("ERR STUCK");
          invalidatePose();
          return;
        }
        stAt += CONFIRM_MS + 5;
        tank(-CRUISE, -CRUISE);
      }
    }
    if (now - stAt >= stDur) {
      tank(0, 0);
      st = ST_IDLE;
      replan(false);
    }
  } else if (st == ST_JOG) {
    // A manual jog is a short pulse; it cannot latch on indefinitely.
    if (now - stAt >= 650UL) {
      tank(0, 0);
      st = ST_IDLE;
      emit("STOP");
    } else if (jogDir != 0 && now - lastPing > 160) {
      lastPing = now;
      const bool forward = jogDir > 0;
      int d = forward ? measure(FTRIG, FECHO) : measure(RTRIG, RECHO);
      if (isClose(d)) {
        int confirmed = forward ? confirmClose(FTRIG, FECHO) : confirmClose(RTRIG, RECHO);
        if (confirmed) {
          st = ST_IDLE;
          char m[24];
          snprintf(m, sizeof m, "OBS %c %d", forward ? 'F' : 'R', confirmed);
          emit(m);
          emit("STOP");
        } else {
          stAt += CONFIRM_MS + 5;
          tank(forward ? CRUISE : -CRUISE, forward ? CRUISE : -CRUISE);
        }
      }
    }
  }
}
