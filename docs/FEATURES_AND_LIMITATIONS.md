# MASAR features and what they mean

## Route planning

MASAR uses Dijkstra's shortest-path algorithm on a fixed 5-column by 3-row test graph. The cost model assigns 100 cost units to a horizontal edge and 80 to a vertical edge. The route badge reports the number of grid segments and the graph cost. These are **not metres, GPS distance, or a guaranteed shortest route through a real building**.

The JavaScript planner (`core.js`) and the Arduino Uno planner use the same graph, edge costs and tie-breaking. `tests/uno-parity.test.cjs` compiles the real Uno function and checks both return the same path for every start/end pair under hundreds of random blocked-edge sets. The six stop locations are placeholders and must be replaced with the measured layout of the actual demonstration course.

## Obstacle response

In real hardware mode, the Uno measures the front HC-SR04 about every 120 ms while driving. When it reports an object closer than `OBS_CM` (18 cm), the controller:

1. Stops the motors and takes a second reading ~60 ms later. A single noisy echo is ignored and the drive resumes.
2. If confirmed, marks the current graph edge as blocked and reports `OBS F` / `BLOCK`.
3. Checks the rear sensor before reversing toward the previous graph node, and keeps checking it while reversing.
4. Recalculates a route with Dijkstra while excluding the blocked edge (`LOG REROUTE`).
5. Stops and reports `ERR STUCK` if the rear is blocked, or `ERR NOROUTE` if no route remains. After `ERR STUCK` the position is unknown.

Blocked edges stay blocked until **Clear blocked paths** (`CLEAR`) or `RESET`.

This is a basic classroom demonstration, not dependable obstacle avoidance. There are only two ultrasonic sensors (front and rear); the prototype does not have side sensing, cameras, lidar, wheel encoders, localisation, pedestrian recognition, or certified collision protection. Open space beyond about 2 m and objects closer than about 2 cm both read as "no echo" (400), so a missing echo is *not* treated as a fault. A sensor can miss, misread, or fail to detect some objects. Never carry a person or use the prototype as an actual mobility aid.

## Position tracking

The Uno only trusts its logical position (graph node + heading) while it has completed every movement it started. After power-up, an `ESTOP`, a lost heartbeat, a manual jog or a stuck reverse it reports `LOST` and refuses `GOTO` (`ERR POSE`) until the operator physically places the stopped vehicle at Bay 1 and sends `RESET`. The website shows **Position unknown** and locks the send button.

## Demo mode and Real hardware mode

### Demo mode (default)

- Uses only the on-screen route map and simulated movement.
- **Simulate obstacle** blocks a test edge and shows the recalculated route.
- **Clear demo obstacles** resets only the simulated blocked edges.
- Never sends movement commands to the ESP32 or Uno.

### Real hardware mode

- Must be selected explicitly and confirmed in the interface.
- **Send the vehicle** stays locked until a BLE or USB link is connected, the Uno has answered `PING` with `PONG`, **and** it reports a known position.
- Manual motor-test controls are locked unless Real mode is active and the controller has responded.
- If the controller stops answering `PING` for 9 seconds the page locks movement and sends `ESTOP`.
- Switching back to Demo mode sends `ESTOP` first.
- The browser sends a heartbeat every 250 ms from a Web Worker. The Uno stops after 1.1 s without one; the ESP32 independently sends `ESTOP` after 1 s. The heartbeat watchdog is an additional fallback, not a replacement for a physical emergency stop.

Real-mode tests must be supervised by an adult, carried out with no passenger, and performed in a controlled clear area. Follow [SAFETY.md](../SAFETY.md).

## Emergency contacts (UAE)

The emergency panel provides confirmed `tel:` links for:

- Police: **999**
- Ambulance: **998**
- Fire / Civil Defence: **997**

These are the UAE numbers listed by the official UAE Government portal: <https://u.ae/en/information-and-services/justice-safety-and-the-law/handling-emergencies>.

Selecting a number asks for confirmation, then asks the device to open its phone dialler. MASAR does **not** place calls automatically, detect a medical emergency, contact dispatch, transmit GPS, or send a passenger's details. It is a shortcut to the phone dialler, not an emergency-response system. Do not test these numbers as part of a demonstration.

## Accessibility features

| Preference | What it does |
|---|---|
| Wheelchair user | Lists step-free stops first, marks stops with steps (dashed card), shows a warning when one is selected and asks for confirmation before sending. It does **not** route around steps: individual paths have not been surveyed for ramps, slopes, door widths or surface conditions. |
| Blind / low vision | Speaks destination, arrival, obstacles, reroutes, stops and errors (browser speech synthesis; English or Arabic voice depending on the device). |
| Deaf / hard of hearing | Never uses speech; shows a full-width alert banner, flashes the screen border (respects *reduce motion*) and vibrates on phones that support it. |
| Non-speaking | Destination cards and quick notes are always available; nothing requires speech. |

Other interface features: English and Arabic (RTL) interface; destination search by typing (English or Arabic, including Arabic-Indic digits and diacritics), voice, or visual cards; quick passenger notes; live front/rear sensor values (`>200` means no echo); connection and command log with export; optional vehicle PIN.

## Known limitations

- The route graph, stop names, ramp labels, distance scale and calibration constants are placeholders until measured on the actual course.
- Movement is timed and open-loop; there are no wheel encoders, so physical position drifts with battery level, floor grip, load, wheel alignment and motor differences.
- The vehicle PIN travels in clear over BLE and is a deterrent only.
- Web Bluetooth does not work on iOS Safari; use Android Chrome or a desktop Chrome/Edge.
- Language switching re-translates labels and hints, but a status message already on screen keeps the language it was shown in until the next event.
- Fare, driver assignment, passenger booking and real-world mapping services are intentionally not represented.
- Confirm that the combined stall current of the motors is within the driver board's real rating (see [Hardware wiring](HARDWARE_WIRING.md)).
