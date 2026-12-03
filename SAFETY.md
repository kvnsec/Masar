# MASAR safety notes

MASAR is a **supervised classroom prototype**. It is not a certified mobility aid, not a passenger vehicle and not an autonomous transport system. Read this page before powering the motors.

## Hard rules

1. **No passenger, ever.** The chassis has no validated seat or platform, no braking system and no certification. Real-hardware tests are unoccupied.
2. **An adult supervises every real-hardware test** and stands within reach of the kill switch.
3. **Fit a physical kill switch** in the motor-battery positive lead, with a fuse sized for the driver. Software stops (STOP NOW, the heartbeat watchdog, BLE-disconnect stop) are extra layers, not a replacement. See [Hardware wiring](docs/HARDWARE_WIRING.md#power-protection).
4. **Wheels raised for first tests.** Check motor direction, the stop path and the sensors with the chassis supported off the floor.
5. **Clear, level, controlled area** — no stairs, people, pets or fragile objects on or near the course.
6. **Do not test the emergency numbers** (999 / 998 / 997) from the website.

## What the software does to keep a test safe

| Protection | Where | What it covers |
|---|---|---|
| Demo mode is the default | website | Real-hardware mode must be chosen and confirmed. Demo mode never sends movement commands. |
| Controller must answer `PING` and report its position | website + Uno | The *Send the vehicle* button stays locked until the Uno has replied `PONG` **and** knows where it is. |
| Browser heartbeat (every 250 ms) | website → ESP32 → Uno | The Uno stops after 1.1 s without a heartbeat. The heartbeat comes from the browser page, so a frozen tab or a sleeping phone stops the vehicle even if Bluetooth stays connected. The ESP32 also sends `ESTOP` itself after 1 s without one. |
| Heartbeat runs in a Web Worker | website | Background-tab throttling can no longer starve the watchdog. |
| `ESTOP` bypasses every queue | ESP32 | A stop is written straight to the Uno, ahead of any queued command. |
| BLE disconnect → `ESTOP` | ESP32 | Walking out of Bluetooth range stops the vehicle. |
| Position tracking | Uno | After power-up, an interrupted move, a manual jog or a "stuck" event the Uno reports `LOST` and refuses `GOTO` until the operator puts the stopped vehicle at Bay 1 and sends `RESET`. |
| Obstacle confirmation | Uno | An obstacle must be seen on two readings ~60 ms apart before a route is blocked, so one noisy echo does not strand the vehicle. |
| Rear check | Uno | The rear sensor is read before and while reversing away from an obstacle. |
| Optional PIN | ESP32 | A bystander who opens the public web page cannot drive a PIN-protected vehicle. |

## What it does **not** do

- Detect people. Two ultrasonic sensors (front, rear) can miss soft, thin, angled or very close objects.
- Know its true position. Movement is timed, open-loop; there are no wheel encoders.
- Protect against an electrical fault, a stuck driver transistor or a dead Uno. Only the kill switch does that.
- Provide strong wireless security. The PIN is sent in clear over BLE; it is a deterrent, not authentication.

## Reporting a safety problem

Open an issue labelled `safety` and describe exactly what the vehicle did. If it behaved unsafely, stop testing until the cause is understood.
