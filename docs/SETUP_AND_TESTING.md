# MASAR setup and supervised test procedure

Read [SAFETY.md](../SAFETY.md) first.

## Before testing

- Put the chassis on a clear, level test area with no stairs, people, pets, or fragile objects in its path.
- Keep motor power disconnected while uploading both sketches and checking the board-to-board data link.
- Check motor polarity, wiring, common ground, and the driver's current rating.
- Fit and test the **kill switch** (see [Power protection](HARDWARE_WIRING.md#power-protection)).
- The map starts at Bay 1 facing east. After every power-up, physically place the stopped chassis at the marked Bay 1 start position before sending `RESET` (the website's **Set logical start to Bay 1**).

## Step 1 — Upload the Uno controller

1. Connect the Arduino Uno to the computer using USB.
2. Open `firmware/MASAR_Uno/MASAR_Uno.ino` in Arduino IDE (the folder name matches the sketch name, so it opens directly).
3. Select **Arduino Uno** and the matching COM/serial port.
4. Upload the sketch.
5. Open Serial Monitor at **9600 baud**. The board prints `LOG READY` then `LOST` — it does not know its position after power-up. That is correct.
6. Send `PING` followed by newline. Expect `PONG`.
7. Send `STATUS`. Expect `LOST` and a `US` line.
8. Send `RESET`. Expect `POSE 0 0 1`. Send `STATUS` again: now it reports `POSE`.

Do not connect the motor supply yet. (Serial Monitor sends no heartbeat, so `GOTO`/`JOG` return `ERR LINK` here; that is the safety behaviour working.)

## Step 2 — Upload the ESP32 bridge

1. Disconnect the Uno from the computer if needed to avoid selecting the wrong port.
2. Connect the ESP32 by USB.
3. Open `firmware/MASAR_ESP32_Bridge/MASAR_ESP32_Bridge.ino`.
4. Optional: set `MASAR_PIN` (for example `"4821"`) so only someone who knows the PIN can drive the vehicle. Leave `""` for no PIN.
5. Select **ESP32 Dev Module** (ESP32 Arduino core 2.0.x recommended) and its port.
6. Upload the sketch.
7. Open the ESP32 Serial Monitor at **115200 baud**. It should report that the bridge is ready.

## Step 3 — Connect the boards

1. Disconnect USB power before making the UART wiring.
2. Connect ESP32 GPIO17 TX2 to Uno D2.
3. Connect Uno D3 to ESP32 GPIO16 through the 1kΩ / 2kΩ divider shown in [HARDWARE_WIRING.md](HARDWARE_WIRING.md).
4. Connect ESP32 GND to Uno GND.
5. Reconnect board power. Keep motor supply disconnected for this link test.

## Step 4 — Connect the website

1. Run the website locally with `python3 -m http.server 8000` (or `npm start`), then open `http://localhost:8000` in Chrome or Edge. Alternatively, use the HTTPS GitHub Pages website.
2. Choose **Real hardware** and confirm the safety prompt.
3. Click **Connect ESP32** and choose **Masar-Car**. If you set a PIN, enter it when asked.
4. The page starts its heartbeat and sends `PING`; the log shows `PONG`. Then it requests `STATUS`; because the Uno has just powered up it answers `LOST` and the page shows **Position unknown**.
5. Place the stopped vehicle at Bay 1, open **Developer tools**, and click **Set logical start to Bay 1**. The Uno answers `POSE 0 0 1`; **Send the vehicle** unlocks.

If the PONG does not arrive, check the GPIO16/17 UART wiring, common ground, both baud-rate settings, and that the Uno sketch is running. With **Connect Uno USB** the page waits about 2 seconds for the Uno's auto-reset and retries `PING` automatically.

## Step 5 — Check the motor driver safely

1. Raise and support the chassis so all driven wheels are clear of the surface.
2. Confirm no wires or clothing can touch the wheels.
3. Connect the correctly rated motor supply through the **kill switch** and fuse.
4. Use one short manual direction pulse at a time. The firmware limits each `JOG` pulse to about 650 ms; releasing the page button also sends `JOG S`. Manual jogs make the position unknown again — use **Set logical start** after the test.
5. Check that left and right motor pairs turn in the expected direction. Disconnect motor power before swapping wires or changing connections.
6. If the direction is reversed, review the motor polarity and `LEFT_SIGN` / `RIGHT_SIGN` constants in the Uno sketch before another test.

Do not use the vehicle to carry a person.

## Step 6 — Check sensors and every stop path

- Click **Refresh status** and check the front/rear readings. A reading of `>200` means "no echo".
- Place a safe test object in front of the front sensor while the wheels remain raised. Confirm the controller reports `OBS F`, blocks the edge and reroutes. The obstacle is only accepted after two readings ~60 ms apart.
- **STOP NOW:** send a route, press STOP NOW; motors must stop at once and the page shows **Position unknown**.
- **BLE disconnect:** with wheels raised, start a route and disconnect/power off the phone's Bluetooth. The ESP32 forwards `ESTOP`; the Uno also stops after 1.1 s without a heartbeat.
- **Frozen page:** start a route, then freeze or close the browser tab. The ESP32 and the Uno must stop the motors within about a second.
- **Kill switch:** during a raised-wheel run, open the kill switch. Everything stops without relying on software.

## Calibration

The movement code is timed and open-loop. Follow [CALIBRATION.md](CALIBRATION.md) before expecting the vehicle to stop near a bay. Do not present the drawn map position as precise physical localisation.

## Website controls

- **Text:** type a stop name in English or Arabic, or enter Bay 1–6 (Arabic-Indic digits work).
- **Voice:** supported browsers can recognise spoken stop names; microphone access and language support vary.
- **Visual:** use one of the six illustrated stop cards.
- **Preview route:** animates the map only and restores the original logical position; it never sends motor commands.
- **Send the vehicle:** sends `GOTO n` only in Real mode, when the controller answers and knows its position.
- **STOP NOW:** sends `ESTOP` to the connected controller.
- **Set logical start to Bay 1:** sends `RESET`; use only after physically placing the stopped vehicle at Bay 1.
- **Clear blocked paths:** sends `CLEAR` so the controller forgets blocked edges.

## Demo mode and real hardware mode

The website opens in **Demo mode**. Select a destination and use Preview route to animate the on-screen map. Use **Simulate obstacle** to block a test edge and display the newly calculated route; use Clear demo obstacles to reset it. These actions never transmit motor commands.

Select **Real hardware** only for a supervised, unoccupied bench test. Switching from Real hardware to Demo sends `ESTOP` if a controller is connected.

The Emergency contacts panel contains UAE phone-dialler shortcuts: Police 999, Ambulance 998, and Fire / Civil Defence 997. These must not be tested as part of a school demo. MASAR does not call the services or send GPS data.

## Running the automated tests

```bash
npm test             # planner, i18n, Uno/JS parity, Uno firmware simulation, ESP32 compile check
npm run test:e2e     # Chromium against a mock Bluetooth controller
```
