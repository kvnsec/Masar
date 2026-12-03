# Changelog

## 1.1.0

### Safety fixes
- **Heartbeat now comes from the browser.** Previously the ESP32 generated it, so a frozen web page with Bluetooth still connected never tripped the watchdog. The ESP32 now relays the browser's heartbeat and sends `ESTOP` itself if it stops for 1 s.
- **Heartbeat moved to a Web Worker** (`heartbeat-worker.js`); background tabs no longer throttle it below the Uno's 1.1 s timeout.
- **Position tracking on the Uno.** After power-up, `ESTOP`, link loss, a manual jog or a stuck reverse the Uno reports `LOST` and refuses `GOTO` (`ERR POSE`) until `RESET`. The website shows "Position unknown" and locks sending.
- `GOTO` while already moving is refused (`ERR BUSY`) instead of silently restarting the route.
- **Obstacle debounce:** two readings ~60 ms apart are required before an edge is blocked.
- **Rear sensor watched while reversing** (`OBS R`, `ERR STUCK`).
- **ESP32 command FIFO** replaces the single-slot buffer, so two quick writes cannot overwrite each other; `ESTOP` bypasses the queue.
- **Optional PIN** (`MASAR_PIN` in the ESP32 sketch) so a bystander cannot drive the vehicle from the public web page.
- The Uno sends replies only to the channel that is in use, reducing SoftwareSerial transmit time during which it cannot receive.

### Bug fixes
- `ERR LINK` no longer leaves the page half-disconnected (Disconnect still works, no duplicate connection).
- USB connection no longer reports "no PONG" on first connect: the page waits for the Uno's auto-reset and retries `PING`.
- Controller readiness now expires if no `PONG` arrives for 9 s (`lastPong` was previously recorded but never checked).
- Overlapping car animations could overwrite a newer `POSE`; pressing STOP during a preview could move the car afterwards. Animations are now cancellable.
- Arduino sketch folders renamed to match their `.ino` files so the IDE and `arduino-cli` open them directly.

### Features
- Arabic-Indic / Persian digits, diacritics and letter variants in destination search and voice input; longest-alias matching; ambiguous phrases are rejected.
- Spoken (blind mode), visual banner + screen flash + vibration (deaf mode) alerts for obstacles, reroutes and stops.
- Wheelchair preference warns about stops with steps and asks for confirmation before sending.
- **Clear blocked paths** button (`CLEAR`).
- Front/rear readings of ≥ 400 cm display as `>200`.
- Remaining hard-coded English strings moved to `i18n.js`.

### Engineering
- `core.js` (planner + resolver), `i18n.js`, `heartbeat-worker.js` split out of `app.js`.
- Tests: planner/resolver, i18n coverage, **Uno/JS planner parity (67 500 routes)**, **18-scenario Uno firmware simulation**, ESP32 compile check, Chromium end-to-end against a mock BLE controller.
- GitHub Actions CI, `package.json`, Content-Security-Policy, screenshots and a wiring diagram.

## 1.0.0
Initial release: bilingual passenger website, ESP32 BLE bridge, Arduino Uno controller, demo and real modes.
