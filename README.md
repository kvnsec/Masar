# MASAR — Accessible Mobility Prototype

[![CI](https://github.com/OWNER/MASAR/actions/workflows/ci.yml/badge.svg)](https://github.com/OWNER/MASAR/actions/workflows/ci.yml)
<!-- Replace OWNER with your GitHub username or organisation. -->
![License: MIT](https://img.shields.io/badge/license-MIT-176b63)
![Prototype](https://img.shields.io/badge/status-supervised%20prototype-d7a75b)

**MASAR (مسار)** means “path” or “route” in Arabic. The project also uses the creative acronym **Mobility Access, Smart Assistance & Routing**.

MASAR is a school-scale assistive mobility prototype. It combines a bilingual passenger website with an ESP32 Bluetooth bridge and an Arduino Uno motor controller.

![Route preview and obstacle detour in Demo mode](docs/screenshots/route-preview.gif)

> **Important:** This is a supervised classroom prototype, not a real passenger vehicle, certified mobility aid, or autonomous public-transport system. **Never carry a person with it.** The map is an illustrative six-stop test course — replace its labels and measurements with the actual course before testing. Read [SAFETY.md](SAFETY.md) before connecting motor power.

## Screenshots

| Demo mode: route preview | Demo mode: obstacle and reroute |
|---|---|
| ![Demo route preview](docs/screenshots/01-demo-route-preview.png) | ![Demo obstacle reroute](docs/screenshots/02-demo-obstacle-reroute.png) |

| Arabic (right-to-left) | Phone layout |
|---|---|
| ![Arabic RTL interface](docs/screenshots/03-arabic-rtl.png) | ![Phone layout](docs/screenshots/04-mobile.png) |

| Real mode: position unknown (send locked) | Real mode: obstacle, reroute |
|---|---|
| ![Position unknown](docs/screenshots/05-real-position-unknown.png) | ![Real obstacle reroute](docs/screenshots/06-real-obstacle-reroute.png) |

The real-mode screenshots are produced by the end-to-end test against a *mock* Bluetooth controller (`tests/e2e/ble-mock.js`), so they can be regenerated without hardware: `npm run screenshots`.

## What is included

- A responsive English/Arabic (RTL) passenger interface.
- Destination selection by typed text (Arabic digits and diacritics supported), voice input (where supported), or visual destination cards.
- Accessibility modes: spoken status for blind/low-vision users, alert banner + screen flash + vibration for deaf/hard-of-hearing users, step warnings and confirmation for wheelchair users, and speech-free operation for non-speaking users.
- A six-stop route map using Dijkstra's shortest-path algorithm on the configured test graph.
- Separate **Demo mode** (default; never sends movement commands) and **Real hardware mode** (explicit confirmation; locked until the controller answers and knows its position).
- Obstacle response in the Uno firmware: confirm the obstacle with a second reading, block the graph edge, check the rear sensor before and during reversing, then recalculate a route.
- Bluetooth Low Energy connection from a supported browser to the ESP32, or USB serial straight to the Uno for bench testing.
- Layered stop protection: browser heartbeat (from a Web Worker), Uno and ESP32 watchdogs, `ESTOP` that bypasses queues, BLE-disconnect stop, position tracking that refuses to route after an interrupted move, and an optional vehicle PIN.
- Live front/rear ultrasonic readings, controller messages, a connection log with export, and short manual motor-test pulses.
- UAE emergency call shortcuts for Police (999), Ambulance (998), and Fire / Civil Defence (997). These open the device phone dialler only after confirmation; they do not call automatically or send location.
- Automated tests: planner, i18n coverage, **Uno/JS parity**, an **18-scenario Uno firmware simulation**, an ESP32 compile check and a Chromium end-to-end suite — plus GitHub Actions CI.

## My role

**Team Leader & Lead Software Developer**

- Led a three-member team and coordinated development tasks.
- Designed and developed the web interface that connects passenger destination requests to the vehicle.
- Added three destination methods: voice input where supported, typed text, and visual stop selection.
- Added English and Arabic interface options.
- Worked with the team on connecting the website, ESP32 Bluetooth link, Arduino controller, and motor hardware.
- Contributed to software integration, troubleshooting, and testing.

## Hardware and technologies

- Arduino Uno and ESP32 (BLE-to-UART communication bridge)
- L298N motor driver and four DC motors (see [driver advice](docs/HARDWARE_WIRING.md#is-an-l298n-the-right-driver))
- Two HC-SR04 ultrasonic sensors
- HTML, CSS, JavaScript (no framework, no build step), Arduino C++, Bluetooth Low Energy, UART, embedded systems

## Hardware architecture

![Wiring diagram](docs/wiring-diagram.svg)

```text
Passenger website (Chrome / Edge, HTTPS or localhost)
            │
            │ Bluetooth Low Energy — Nordic UART Service
            ▼
       ESP32 bridge
            │
            │ UART2, 9600 baud (GPIO17 TX / GPIO16 RX)
            ▼
       Arduino Uno
       ├── L298N motor driver ── four DC motors
       ├── Front HC-SR04
       └── Rear HC-SR04
```

The **ESP32 does not drive the motors**. The Uno is the one and only motor controller. The ESP32 forwards commands and responses between the website and Uno.

See [Hardware wiring](docs/HARDWARE_WIRING.md), [Setup and test procedure](docs/SETUP_AND_TESTING.md), [Calibration](docs/CALIBRATION.md) and [Features and limitations](docs/FEATURES_AND_LIMITATIONS.md) before connecting power.

## Repository layout

```text
MASAR/
├── index.html · styles.css       # the site
├── app.js                        # UI + Bluetooth/USB link
├── core.js                       # route graph, Dijkstra planner, stop-name matching
├── i18n.js                       # English + Arabic text
├── heartbeat-worker.js           # keeps the safety heartbeat alive in background tabs
├── assets/                       # logo and destination pictograms
├── firmware/
│   ├── MASAR_Uno/MASAR_Uno.ino                  # motor + sensor controller
│   └── MASAR_ESP32_Bridge/MASAR_ESP32_Bridge.ino  # BLE <-> UART bridge
├── docs/                         # wiring, setup, calibration, protocol, features, screenshots
├── tests/                        # unit, parity, firmware simulation, end-to-end
├── tools/make-demo-gif.cjs
├── SAFETY.md · CONTRIBUTING.md · CHANGELOG.md · LICENSE
└── .github/workflows/ci.yml
```

## Run the website

The website is static; it does not need Node.js, a database, an API key, or a Wi-Fi password.

1. Open a terminal in the repository folder and run:

   ```bash
   python3 -m http.server 8000     # or: npm start
   ```

2. Open `http://localhost:8000` in Chrome or Edge.
3. Stay in **Demo mode** to explore with no hardware: pick a stop, **Preview route**, **Simulate obstacle**.
4. For hardware, switch to **Real hardware**, then **Connect ESP32** (Bluetooth) or **Connect Uno USB**.

Bluetooth and Web Serial require a secure browser context. `localhost` is treated as secure for local development. For an online demo, publish the repository with GitHub Pages (HTTPS): **Settings → Pages → Deploy from a branch → main → / (root)**. A `.nojekyll` file is included.

### Browser support

- **Bluetooth:** Chrome or Edge with Web Bluetooth support. On phones, Android Chrome is the practical option; iOS Safari does not support the Web Bluetooth flow used here.
- **USB serial:** Chrome or Edge on a desktop computer with Web Serial support.
- **Voice input:** depends on the browser, operating system, microphone permission, and selected language. Text and visual destination cards remain available when voice is unsupported.

## Firmware upload order

1. Open `firmware/MASAR_Uno/MASAR_Uno.ino` in the Arduino IDE, select **Arduino Uno** and its port, upload.
2. Open `firmware/MASAR_ESP32_Bridge/MASAR_ESP32_Bridge.ino`, optionally set `MASAR_PIN`, select **ESP32 Dev Module** (ESP32 Arduino core 2.0.x) and its port, upload.
3. Wire the ESP32 UART to the Uno exactly as shown in the wiring guide.
4. Power both boards (motor supply still off), connect the website to **Masar-Car**.
5. The page starts its heartbeat, sends `PING` and gets `PONG`. After power-up the Uno reports `LOST`: place the stopped vehicle at Bay 1 and press **Set logical start to Bay 1**.

For direct USB bench testing, connect the Uno's USB cable to the computer and select **Connect Uno USB**. Opening the port resets the Uno, so the page waits about two seconds before pinging. Do not try to use the ESP32 USB serial port as the Uno's direct control port; the ESP32 USB serial output is for diagnostics.

## Command protocol

One line per command, ending in a newline. Highlights (the full table, every reply and error is in [docs/PROTOCOL.md](docs/PROTOCOL.md)):

| Command | Purpose |
|---|---|
| `HEARTBEAT` | Browser keep-alive every 250 ms; the controller stops after 1.1 s without one |
| `PING` | Check the controller; expects `PONG` |
| `GOTO 1` … `GOTO 6` | Move toward one of the six configured bays (refused while position is unknown or busy) |
| `ESTOP` / `STOP` | Stop the motors and cancel the route |
| `JOG F/B/L/R/S` | Short manual motor-test pulse (≤ 650 ms) or stop |
| `STATUS` | Request position (`POSE …` or `LOST`) and sensor readings |
| `RESET` | Declare that the stopped vehicle is at Bay 1 |
| `CLEAR` | Forget blocked route segments |
| `AUTH <pin>` | ESP32 PIN handshake (only when a PIN is configured) |

`RESET` changes the controller's logical map position. It does **not** physically move the vehicle. The vehicle must be physically placed at Bay 1 before using this command.

## Tests

```bash
npm test             # syntax check + planner, i18n, Uno/JS parity, Uno firmware simulation, ESP32 compile check
npm install && npx playwright install chromium
npm run test:e2e     # real page in Chromium against a mock Bluetooth controller
```

`npm test` needs Node 18+ and `g++` (the firmware tests compile the real `.ino` code on your computer; they are skipped with a notice if `g++` is missing). The tests do not replace testing on real hardware. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Known limitations

- The route planner finds the lowest-cost route on the configured 5×3 grid (100 cost units per horizontal edge and 80 per vertical edge). These are graph costs, not real-world metres or GPS directions.
- The obstacle response is a basic demonstration using front/rear ultrasonic sensors. It is not a certified person-detection or collision-prevention system and may miss objects.
- Movement is timed and open-loop: no wheel encoders or localisation, so the controller cannot know its exact physical position. After any interrupted move it declares its position unknown and asks to be re-homed.
- Emergency buttons are UAE `tel:` shortcuts only. They cannot detect an emergency, place calls automatically, or provide dispatchers with a location.
- The route map, six stop names, ramp labels, distance scale, and calibration constants are placeholders until measured on the actual course.
- The ESP32 and Uno sketches have been compiled and simulated on a PC (stubs), **not** run on hardware by the automated tests; compile them with your own board packages and test supervised, wheels raised, first.
- Confirm that the combined stall current of the motors is within the driver board's actual rating. Four motors on one small L298N can exceed what it can safely provide.

More detail: [Features and limitations](docs/FEATURES_AND_LIMITATIONS.md).

## License

MIT — see [LICENSE](LICENSE).
