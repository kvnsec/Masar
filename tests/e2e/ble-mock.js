/* Fake Web Bluetooth device that speaks the MASAR/Uno text protocol.
 * Injected by tests/e2e.test.cjs (page.addInitScript) so the REAL app.js BLE code path can be exercised
 * without hardware. Control it from tests through window.__mock.
 */
(() => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const mock = window.__mock = {
    pin: "", authed: true, silent: false, heartbeats: 0, sent: [], poseValid: false, cur: 0, heading: 0,
    moving: false, token: 0, blocked: new Set(), obstacleEdges: new Set(), segmentMs: 350, chunk: 7,
    emit(line) { out.push(line); pump(); },
    failLink() { mock.token += 1; mock.moving = false; emit("ERR LINK"); lose(); },
  };
  const out = []; let pumping = false;
  const tx = { value: null, listeners: [], addEventListener(type, fn) { if (type === "characteristicvaluechanged") this.listeners.push(fn); }, startNotifications: async () => tx };
  async function pump() {
    if (pumping) return; pumping = true;
    while (out.length) {
      const bytes = new TextEncoder().encode(out.shift() + "\n");
      for (let i = 0; i < bytes.length; i += mock.chunk) { // deliver in small pieces like a real MTU-limited link
        tx.value = new DataView(bytes.slice(i, i + mock.chunk).buffer);
        for (const fn of tx.listeners) fn({ target: tx });
      }
      await sleep(1);
    }
    pumping = false;
  }
  const emit = (line) => mock.emit(line);
  const lose = () => { if (mock.poseValid) { mock.poseValid = false; emit("LOST"); } };
  const bayNode = [0, 0, 2, 4, 10, 12, 14];
  const bayOf = (n) => (bayNode.indexOf(n, 1) > 0 ? bayNode.indexOf(n, 1) : n === 0 ? 1 : 0);
  const key = (a, b) => (a < b ? `${a}-${b}` : `${b}-${a}`);

  async function runRoute(bay) {
    const token = ++mock.token; mock.moving = true;
    const { shortestPath, NODES } = window.MasarCore;
    for (;;) {
      const path = shortestPath(mock.cur, bayNode[bay], (a, b) => mock.blocked.has(key(a, b)));
      if (!path) { emit("ERR NOROUTE"); mock.moving = false; return; }
      if (path.length === 1) { emit(`ARRIVED ${bay}`); mock.moving = false; return; }
      let replan = false;
      for (let i = 0; i < path.length - 1 && !replan; i += 1) {
        const a = path[i], b = path[i + 1];
        emit(`SEG ${a} ${b}`); await sleep(mock.segmentMs);
        if (token !== mock.token) return;
        if (mock.obstacleEdges.has(key(a, b))) {
          mock.obstacleEdges.delete(key(a, b)); mock.blocked.add(key(a, b));
          emit("US 12 400"); emit("OBS F 12"); emit(`BLOCK ${a} ${b}`); emit("LOG REROUTE");
          await sleep(mock.segmentMs); replan = true; break;
        }
        mock.cur = b; mock.heading = NODES[b].x > NODES[a].x ? 0 : NODES[b].y > NODES[a].y ? 1 : NODES[b].x < NODES[a].x ? 2 : 3;
        emit(`POSE ${mock.cur} ${mock.heading} ${bayOf(mock.cur)}`);
      }
      if (!replan) { emit(`ARRIVED ${bay}`); mock.moving = false; return; }
    }
  }

  function handle(raw) {
    for (const line of raw.split("\n").map((s) => s.trim()).filter(Boolean)) {
      mock.sent.push(line);
      const [cmd, arg] = line.split(/\s+/);
      if (cmd === "ESTOP" || cmd === "STOP") { const was = mock.moving; mock.token += 1; mock.moving = false; emit("STOP"); if (was) lose(); continue; }
      if (cmd === "AUTH") { if (arg === mock.pin) { mock.authed = true; emit("AUTH OK"); } else emit("AUTH FAIL"); continue; }
      if (cmd === "HEARTBEAT") { if (mock.authed) mock.heartbeats += 1; continue; }
      if (!mock.authed) { emit("ERR AUTH"); continue; }
      if (mock.silent) continue;
      if (cmd === "PING") emit("PONG");
      else if (cmd === "STATUS") { emit(mock.poseValid ? `POSE ${mock.cur} ${mock.heading} ${bayOf(mock.cur)}` : "LOST"); emit("US 142 400"); }
      else if (cmd === "RESET") { mock.token += 1; mock.moving = false; mock.cur = 0; mock.heading = 0; mock.poseValid = true; mock.blocked.clear(); emit("POSE 0 0 1"); emit("LOG RESET"); }
      else if (cmd === "CLEAR") { mock.blocked.clear(); emit("LOG CLEARED"); }
      else if (cmd === "GOTO") {
        if (mock.moving) emit("ERR BUSY");
        else if (!mock.poseValid) { emit("ERR POSE"); emit("LOST"); }
        else { emit(`ACK GOTO ${arg}`); runRoute(Number(arg)); }
      } else if (cmd === "JOG") { if (arg !== "S") lose(); emit("STOP"); }
    }
  }

  const rx = { writeValueWithoutResponse: async (d) => handle(new TextDecoder().decode(d)), writeValue: async (d) => handle(new TextDecoder().decode(d)) };
  const service = { getCharacteristic: async (uuid) => (uuid.startsWith("6e400003") ? tx : rx) };
  const device = {
    name: "Masar-Car", _l: [],
    addEventListener(type, fn) { if (type === "gattserverdisconnected") this._l.push(fn); },
    removeEventListener() {},
    gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => service }), disconnect() { device.gatt.connected = false; } },
  };
  mock.dropConnection = () => { for (const fn of device._l) fn({ target: device }); };
  mock.configure = (opts) => { Object.assign(mock, opts); mock.authed = !mock.pin; };
  Object.defineProperty(navigator, "bluetooth", { value: { requestDevice: async () => device }, configurable: true });
})();
