# Calibrating the chassis

The controller moves by **time**, not by wheel feedback, so the constants in `firmware/MASAR_Uno/MASAR_Uno.ino` must be measured on your floor, battery and chassis. Do this with an adult present, the course clear, and the kill switch within reach.

| Constant | Meaning | Start value |
|---|---|---|
| `LEFT_SIGN`, `RIGHT_SIGN` | `1` or `-1`, flips a motor pair's direction | `1`, `1` |
| `CRUISE` | PWM (0–255) while driving straight | `190` |
| `TURN_PWM` | PWM while turning in place | `170` |
| `CM_PER_SEC` | Measured straight-line speed at `CRUISE` | `22` |
| `TURN_MS` | Time for one 90° turn at `TURN_PWM` | `650` |
| `OBS_CM` | Obstacle threshold | `18` |

## Procedure

1. **Direction.** Wheels raised. Use the manual test (Developer tools): *Forward* must turn all wheels forward, *Left* must turn left. If a side is wrong, flip its `*_SIGN` and re-upload.
2. **Speed.** On the floor, mark a 100 cm start line and finish line. Send a forward jog repeatedly or time a `GOTO` between two bays whose real distance you know. Compute `CM_PER_SEC = distance_cm / seconds`. Repeat three times with a fresh battery and average.
3. **Turn.** Mark a heading line. Send *Left* jogs and tune `TURN_MS` (or `TURN_PWM`) until one turn is a clean 90°. Check left and right.
4. **Graph scale.** The map uses 100 cm per horizontal edge and 80 cm per vertical edge (`nx()` / `ny()` in the sketch). Either lay your course out to match, or change those functions **and** the cost constants in `core.js` (and keep the parity test passing).
5. **Obstacle distance.** Hold a flat board at 30, 20 and 15 cm from the front sensor and read `US` values in the log. Adjust `OBS_CM` so the vehicle stops with a safe margin at your drive speed.
6. **Battery.** Repeat the speed check at a low battery; if it varies a lot, raise the margin or recharge sooner.

## Record your values

| Date | Battery V | Floor | `CRUISE` | `TURN_PWM` | `CM_PER_SEC` | `TURN_MS` | `OBS_CM` | Notes |
|---|---|---|---|---|---|---|---|---|
|  |  |  |  |  |  |  |  |  |
|  |  |  |  |  |  |  |  |  |

Position drifts anyway: use `RESET` at Bay 1 before each run, and treat the map position as an estimate.
