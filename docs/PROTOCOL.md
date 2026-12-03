# MASAR command protocol (v1.1)

One text line per message, terminated by `\n`. The website talks to the Uno either through the ESP32 (BLE Nordic UART Service → UART 9600 baud) or directly over USB serial (9600 baud).

## Commands (website → controller)

| Command | Reply(ies) | Notes |
|---|---|---|
| `HEARTBEAT` | none | Sent by the **browser every 250 ms**. The Uno stops motion and refuses `GOTO`/`JOG` if none arrives for 1.1 s. |
| `PING` | `PONG` | Liveness check. The page also pings every 2.5 s; 9 s without a `PONG` locks movement. |
| `STATUS` | `POSE …` **or** `LOST`, then `US f r` | Position and ultrasonic readings. |
| `RESET` | `POSE 0 0 1`, `LOG RESET` | Declares "the stopped vehicle is at Bay 1 facing east". Clears blocked edges. Only send after placing it there. |
| `GOTO n` (1–6) | `ACK GOTO n`, then `SEG`/`POSE`/`ARRIVED` | Refused with `ERR LINK`, `ERR BADBAY`, `ERR BUSY` or `ERR POSE`. |
| `ESTOP` / `STOP` | `STOP` (+ `LOST` if it was moving) | Always honoured immediately; bypasses the ESP32 queue. |
| `JOG F\|B\|L\|R\|S` | `STOP` when the ≤ 650 ms pulse ends | Manual test pulse. Invalidates the position (`LOST`). `S` stops. |
| `CLEAR` | `LOG CLEARED` | Forget blocked graph edges. |
| `AUTH <pin>` | `AUTH OK` / `AUTH FAIL` / `ERR LOCKED` | **ESP32 only**, and only when `MASAR_PIN` is set. Never forwarded to the Uno. |

## Replies and events (controller → website)

| Message | Meaning |
|---|---|
| `PONG` | Controller is alive. |
| `LOG READY` | The Uno just booted. |
| `POSE node heading bay` | Position (graph node 0–14, heading 0 E / 1 S / 2 W / 3 N, bay number or 0). Sent only while the position is trusted. |
| `LOST` | The controller does not know where the vehicle is. Place it at Bay 1 and send `RESET`. |
| `SEG a b` | Starting to drive from node `a` to node `b`. |
| `US front rear` | Distances in cm; 400 means "no echo" (shown as `>200`). |
| `OBS F cm` / `OBS R cm` | Obstacle confirmed in front / behind. |
| `BLOCK a b` | The edge `a-b` is now blocked. |
| `LOG REROUTE` | Calculating a new route around the blocked edge. |
| `ARRIVED n` | Reached Bay `n`. |
| `STOP` | Motion stopped. |
| `LOG RESET`, `LOG CLEARED` | Acknowledgements. |

### Errors

| Message | Meaning | Website behaviour |
|---|---|---|
| `ERR LINK` | No fresh heartbeat. Motors stopped. | Shows "Safety link dropped"; link stays open and heartbeats resume on their own. |
| `ERR POSE` | `GOTO` refused: position unknown. | Prompts to set the start position. |
| `ERR BUSY` | Already moving. | Hint only. |
| `ERR BADBAY` | Bay outside 1–6. | — |
| `ERR NOROUTE` | Every path is blocked. | Shows route-unavailable. |
| `ERR STUCK` | Could not reverse away (rear blocked). Position now unknown. | Alert; inspect the vehicle. |
| `ERR JOG`, `ERR QUEUE` | Bad jog direction / route queue overflow. | — |
| `ERR AUTH` | ESP32 PIN required. | Asks for the PIN, sends `AUTH`. |
| `ERR LOCKED` | Too many wrong PINs; locked for 10 s. | Shows "Wrong PIN". |

## Position model

The Uno keeps a *logical* position (graph node + heading) and a `poseValid` flag.

```text
power-up ──► LOST ──RESET──► valid ──ESTOP/ERR LINK/JOG/ERR STUCK while moving──► LOST
                              │
                              └── finishing a segment or turn keeps it valid
```

`RESET` does not move the vehicle. It tells the controller where the vehicle is — so only send it when that is true.

## Graph

5 columns × 3 rows, node index = `row * 5 + col`. Horizontal edge cost 100, vertical 80 (cost units, not metres). Bays: 1→node 0, 2→2, 3→4, 4→10, 5→12, 6→14. Dijkstra explores neighbours east, west, south, north and breaks ties on the lowest node index; `core.js` and the Uno sketch must stay identical (enforced by `tests/uno-parity.test.cjs`).
