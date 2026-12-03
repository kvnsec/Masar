# MASAR hardware wiring

Read the full guide before connecting the motor battery. Disconnect motor power while changing wiring. Do the first motor-direction checks with the wheels raised, the chassis supported, and the area clear.

![Wiring diagram](wiring-diagram.svg)

## 1. Board-to-board UART bridge

The ESP32 is only the Bluetooth bridge. The Arduino Uno runs the motor and sensor firmware.

| From | To | Notes |
|---|---|---|
| ESP32 GPIO17 (TX2) | Uno D2 | Direct UART signal; Uno D2 is `SoftwareSerial` RX |
| Uno D3 (SoftwareSerial TX) | ESP32 GPIO16 (RX2) | **Use a voltage divider** because Uno TX is 5V and ESP32 GPIO is 3.3V |
| ESP32 GND | Uno GND | Common ground is required |

For the divider on Uno D3 → ESP32 GPIO16:

```text
Uno D3 TX (5V) ── 1kΩ ──┬── ESP32 GPIO16 RX2
                         │
                        2kΩ
                         │
                        GND
```

This brings the Uno's 5V logic signal down to approximately 3.3V. Do not connect Uno D3 directly to an ESP32 GPIO. Do not connect the Uno 5V pin to ESP32 3V3.

The code uses ESP32 UART2 pins GPIO16 (RX) and GPIO17 (TX). If your particular ESP32 board does not expose those pins, use two available UART-capable GPIOs and change `UART_RX_PIN` / `UART_TX_PIN` in the ESP32 sketch to match.

### About SoftwareSerial

`SoftwareSerial` on the Uno cannot receive while it is transmitting, and it is sensitive to other interrupt activity. v1.1 keeps this safe by (a) sending the ESP32 only the messages it needs and (b) having the browser send a heartbeat four times per watchdog window (250 ms vs 1.1 s), so one lost heartbeat does not stop the vehicle. For a more robust build, use a board with a **spare hardware UART** (Arduino Mega 2560, Uno R4 — change the sketch to `Serial1`) or move the motor control to the ESP32-class board entirely.

## 2. Arduino Uno to L298N

Remove the ENA and ENB jumpers if your L298N board uses jumpers on those enable pins; the sketch controls motor speed through PWM.

| Arduino Uno | L298N |
|---|---|
| D5 | ENA |
| D6 | IN1 |
| D7 | IN2 |
| D8 | IN3 |
| D9 | IN4 |
| D10 | ENB |
| GND | GND |

Motor outputs:

- L298N OUT1 / OUT2: left-side motor pair.
- L298N OUT3 / OUT4: right-side motor pair.

### Is an L298N the right driver?

Probably not for four motors. The L298N is a 1980s bipolar design: it drops about 2 V per channel, runs hot, and is rated 2 A **per channel** (continuous, with a heatsink). Two small DC gear motors in parallel on one channel can exceed that at stall, and the board will overheat or fail. Check the **stall current** on the motor datasheet, add the two motors on each side, and compare with the driver's real rating.

If the sum is above about 1.5 A per channel, use a better driver rather than relying on the L298N:

| Driver | Why |
|---|---|
| **BTS7960 (IBT-2)** ×2, one per side | 43 A rated, low-loss MOSFETs, built-in current sensing pins. Uses RPWM/LPWM instead of ENx/INx, so the pin mapping and `tank()` in the sketch must change. |
| **Cytron MDD10A / MD13S** | Dual 10–13 A, simple PWM + DIR inputs. |
| **TB6612FNG** | Efficient and compact, for small motors up to about 1.2 A continuous per channel. |

Any change of driver means updating the pin table above and `tank()` in `MASAR_Uno.ino`, then repeating [calibration](CALIBRATION.md).

## 3. Ultrasonic sensors to Uno

| Sensor | HC-SR04 pin | Arduino Uno |
|---|---|---|
| Front | TRIG | D4 |
| Front | ECHO | A0 |
| Rear | TRIG | A1 |
| Rear | ECHO | A2 |
| Both | VCC | 5V |
| Both | GND | GND |

The HC-SR04 Echo pins are 5V logic and connect to the 5V Arduino Uno inputs in this design. The ESP32 is not connected to the sensor Echo pins.

## 4. Power and grounding

- Use a separate motor supply that matches the motors and can provide their required current. Check the motor specifications and the combined stall current before connecting four motors to one driver.
- Power the Uno and ESP32 using suitable regulated supplies or USB during bench setup. Do not power motors from the Uno 5V pin or ESP32 3V3 pin.
- Join the ground reference of the motor driver, Uno, ESP32, and sensors.
- Do not connect the L298N's 5V regulator output to a USB-powered Uno. L298N boards differ; check the exact board's regulator jumper and power instructions.
- Keep motor power disconnected while uploading firmware and checking the serial link.

## Power protection

These parts are not optional for a moving vehicle:

1. **Kill switch** — a switch rated for the full motor current in the battery **positive** lead, within arm's reach of the supervisor. It is the only protection that works if the Uno, the ESP32 or the website misbehaves.
2. **Fuse** — in series with the battery, rated just above the driver's expected maximum current (and below the wire's rating).
3. **Bulk capacitor** — a 470–1000 µF electrolytic across the driver's motor-supply terminals, close to the driver, to absorb motor transients.
4. **Ceramic capacitors** — 100 nF across each motor's terminals (soldered at the motor) to reduce electrical noise that can upset the ultrasonic readings and the SoftwareSerial link.
5. **Flyback protection** — most L298N boards include the eight diodes; verify yours does. Bare L298N chips and some MOSFET drivers need them added.
6. **Wire gauge** — use wire that carries the stall current without heating.
7. **Strain relief** — secure the battery and wiring so a bump cannot pull a connector loose while driving.

## 5. Important: do not use an HC-05 in this design

The ESP32 provides BLE directly to the website. The Uno communicates with the ESP32 over UART. An HC-05 module is not needed in this architecture.

## 6. Connection overview

```text
Chrome / Edge website
      │ BLE NUS
      ▼
ESP32 GPIO17 TX2 ───────────────► Uno D2 RX
ESP32 GPIO16 RX2 ◄── divider ──── Uno D3 TX
      │                           │
     GND ──────────────────────── GND
                                  │
                       ┌──────────┴──────────┐
                       ▼                     ▼
                    L298N              HC-SR04 × 2
                       │
                  Four DC motors
```
