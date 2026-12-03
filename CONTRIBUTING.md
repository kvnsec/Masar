# Contributing to MASAR

Thanks for helping. This is a school-scale project, so small, well-tested changes are best.

## Setup

```bash
git clone <your fork>
cd MASAR
npm install          # only needed for the end-to-end tests (Playwright)
npm test             # syntax check + planner, i18n, firmware simulation tests
npm run test:e2e     # Chromium + mock Bluetooth controller (needs: npx playwright install chromium)
npm start            # serves the site at http://localhost:8000
```

Node 18+ and `g++` are needed for `npm test` (the firmware tests compile the real `.ino` code on your PC; they are skipped with a message if `g++` is missing).

## Ground rules

- **Keep the JavaScript and Uno planners identical.** `core.js` and `dijkstra()` in `firmware/MASAR_Uno/MASAR_Uno.ino` must give the same path; `tests/uno-parity.test.cjs` enforces it. Change both or neither.
- **Every user-visible string goes in `i18n.js` in both languages.** `tests/i18n.test.cjs` fails on a missing key.
- **Safety behaviour needs a test.** If you change what the Uno does when a heartbeat is missing, an obstacle appears or the position is lost, add or update a scenario in `tests/uno-sim.cpp`.
- **Update the protocol doc** ([docs/PROTOCOL.md](docs/PROTOCOL.md)) when you add or change a command or reply.
- **No new runtime dependencies** — the site is static and should keep working from GitHub Pages.
- Never weaken a safety warning or enable real-hardware movement by default.

## Pull requests

1. Branch from `main`, keep the change focused.
2. Run `npm test` (and `npm run test:e2e` if you touched the web UI).
3. If the UI changed, run `npm run screenshots` and commit the updated images.
4. Describe how you tested on real hardware, or say plainly that you did not.
