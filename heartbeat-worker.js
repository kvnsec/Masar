/* Heartbeat clock for the MASAR safety link.
 * Browsers throttle setInterval() in background tabs (to ~1 tick/second or
 * slower), which would starve the controller's 1.1 s watchdog. Worker timers
 * are not throttled that way, so the page asks this worker to tick every 250 ms
 * and sends HEARTBEAT to the controller on each tick.
 */
"use strict";
let timer = null;
self.onmessage = (event) => {
  if (event.data === "start") {
    clearInterval(timer);
    timer = setInterval(() => self.postMessage("tick"), 250);
  } else if (event.data === "stop") {
    clearInterval(timer);
    timer = null;
  }
};
