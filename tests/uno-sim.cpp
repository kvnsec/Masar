// Host simulation of firmware/MASAR_Uno/MASAR_Uno.ino.
// Build: g++ -std=c++17 -Itests/arduino-stubs tests/uno-sim.cpp -o uno-sim
// Run:   ./uno-sim list | ./uno-sim <scenario>      (exit code 0 = pass)
#include "arduino-stubs/Arduino.h"
#include "../firmware/MASAR_Uno/MASAR_Uno.ino"
#include <functional>
#include <map>

static std::function<void()> onTick;
static bool failed = false;

static void tick(unsigned ms = 5) { g_ms += ms; if (onTick) onTick(); loop(); }
// Run for `total` ms, sending a browser HEARTBEAT every 250 ms unless hb is false.
static void run(unsigned total, bool hb = true) {
  static unsigned long lastHb = 0;
  unsigned long end = g_ms + total;
  while (g_ms < end) {
    if (hb && g_ms - lastHb >= 250) { Serial.feed("HEARTBEAT\n"); lastHb = g_ms; }
    tick();
  }
}
static void send(const char* s, bool bridge = false) {
  (bridge ? bridgeLink : Serial).feed(std::string(s) + "\n");
  tick();
}
static bool saw(const std::string& p, bool bridge = false) {
  for (auto& l : (bridge ? bridgeLink : Serial).out) if (l.rfind(p, 0) == 0) return true;
  return false;
}
static size_t mark() { return Serial.out.size(); }
static bool sawSince(size_t from, const std::string& p) {
  for (size_t i = from; i < Serial.out.size(); i++) if (Serial.out[i].rfind(p, 0) == 0) return true;
  return false;
}
static int count(const std::string& p) {
  int n = 0; for (auto& l : Serial.out) if (l.rfind(p, 0) == 0) n++; return n;
}
static bool moving() { return g_ena > 0 || g_enb > 0; }
static void check(bool ok, const char* what) {
  if (!ok) { printf("  FAIL: %s\n", what); failed = true; }
}
static void dump() { for (auto& l : Serial.out) printf("    usb> %s\n", l.c_str()); }

static void boot() { setup(); }
static void homeAt1() { run(300); send("RESET"); }

static std::map<std::string, std::function<void()>> S;

int main(int argc, char** argv) {
  S["boot-reports-unknown-pose"] = [] {
    boot(); check(saw("LOG READY"), "LOG READY"); check(saw("LOST"), "LOST after power-up");
    send("STATUS"); check(!saw("POSE"), "STATUS must not claim a pose before RESET");
  };
  S["ping-replies-to-asker"] = [] {
    boot(); send("PING"); check(saw("PONG"), "USB PONG"); check(!saw("PONG", true), "bridge silent when unused");
    send("PING", true); check(saw("PONG", true), "bridge PONG when bridge asked");
  };
  S["goto-refused-without-pose"] = [] {
    boot(); run(400); send("GOTO 2"); check(saw("ERR POSE"), "ERR POSE"); check(!moving(), "no motion");
  };
  S["goto-refused-without-heartbeat"] = [] {
    boot(); send("RESET"); send("GOTO 2"); check(saw("ERR LINK"), "ERR LINK"); check(!moving(), "no motion");
  };
  S["route-completes"] = [] {
    boot(); homeAt1(); send("GOTO 2"); check(saw("ACK GOTO 2"), "ACK");
    run(12000); check(saw("ARRIVED 2"), "ARRIVED 2"); check(!moving(), "motors off"); send("STATUS"); check(saw("POSE 2 0 2"), "pose updated");
  };
  S["heartbeat-loss-stops-and-invalidates"] = [] {
    boot(); homeAt1(); send("GOTO 2"); run(1500); check(moving(), "moving");
    run(1500, false); check(saw("ERR LINK"), "ERR LINK"); check(!moving(), "motors off"); check(count("LOST") >= 2, "LOST reported");
    run(300); send("GOTO 2"); check(saw("ERR POSE"), "refuses to route after interruption");
  };
  S["estop-mid-route-invalidates-pose"] = [] {
    boot(); homeAt1(); send("GOTO 2"); run(1000); send("ESTOP"); check(saw("STOP"), "STOP"); check(!moving(), "motors off");
    size_t m = mark(); send("STATUS"); check(!sawSince(m, "POSE"), "no stale pose"); check(sawSince(m, "LOST"), "STATUS says LOST"); run(300); send("RESET"); check(saw("POSE 0 0 1"), "RESET recovers");
  };
  S["estop-while-idle-keeps-pose"] = [] {
    boot(); homeAt1(); send("ESTOP"); send("STATUS"); check(saw("POSE 0 0 1"), "idle ESTOP keeps pose");
  };
  S["goto-while-busy-refused"] = [] {
    boot(); homeAt1(); send("GOTO 2"); run(500); send("GOTO 3"); check(saw("ERR BUSY"), "ERR BUSY"); check(moving(), "still on first route");
  };
  S["obstacle-reroutes"] = [] {
    boot(); homeAt1(); send("GOTO 2");
    onTick = [] { g_front = (g_ms > 2300 && g_ms < 3900) ? 10 : 400; };
    run(40000);
    check(saw("OBS F"), "OBS F"); check(saw("BLOCK 0 1"), "BLOCK 0 1"); check(saw("LOG REROUTE"), "reroute");
    check(saw("ARRIVED 2"), "arrived by alternate path"); check(!moving(), "motors off");
  };
  S["single-noisy-echo-is-ignored"] = [] {
    boot(); homeAt1(); send("GOTO 2"); run(1000);
    g_frontOnce = 8; run(3000);
    check(!saw("OBS"), "no obstacle from one bad reading"); check(!saw("BLOCK"), "edge not blocked"); check(moving(), "still driving");
  };
  S["rear-blocked-at-obstacle-is-stuck"] = [] {
    boot(); homeAt1(); send("GOTO 2");
    onTick = [] { if (g_ms > 3000) { g_front = 10; g_rear = 10; } };
    run(5000); check(saw("ERR STUCK"), "ERR STUCK"); check(!moving(), "motors off"); size_t m = mark(); send("STATUS"); check(!sawSince(m, "POSE"), "pose invalid");
  };
  S["rear-blocked-while-reversing"] = [] {
    boot(); homeAt1(); send("GOTO 2");
    onTick = [] { if (g_ms > 2300) g_front = 10; if (g_ms > 2700) g_rear = 10; };
    run(5000); check(saw("OBS R"), "OBS R while reversing"); check(saw("ERR STUCK"), "ERR STUCK"); check(!moving(), "motors off");
  };
  S["jog-pulse-is-short-and-invalidates"] = [] {
    boot(); homeAt1(); send("JOG F"); check(moving(), "moving"); check(saw("LOST"), "LOST after jog");
    run(900); check(!moving(), "pulse ended"); check(saw("STOP"), "STOP");
  };
  S["jog-needs-heartbeat"] = [] {
    boot(); send("JOG F"); check(saw("ERR LINK"), "ERR LINK"); check(!moving(), "no motion");
  };
  S["jog-stops-on-front-obstacle"] = [] {
    boot(); run(300); send("JOG F"); g_front = 9; run(400); check(saw("OBS F"), "OBS F"); check(!moving(), "stopped");
  };
  S["clear-blocked-paths"] = [] {
    boot(); send("CLEAR"); check(saw("LOG CLEARED"), "LOG CLEARED");
  };
  S["bridge-gets-events-once-active"] = [] {
    boot(); run(300); send("PING"); check(!saw("PONG", true), "no bridge traffic yet");
    bridgeLink.feed("HEARTBEAT\n"); tick(); send("STATUS"); check(saw("LOST", true), "events mirrored to active bridge");
  };

  if (argc < 2) { puts("usage: uno-sim list|<scenario>"); return 2; }
  std::string name = argv[1];
  if (name == "list") { for (auto& kv : S) puts(kv.first.c_str()); return 0; }
  if (!S.count(name)) { printf("unknown scenario %s\n", name.c_str()); return 2; }
  S[name]();
  if (failed) { dump(); printf("FAIL %s\n", name.c_str()); return 1; }
  printf("PASS %s\n", name.c_str());
  return 0;
}
