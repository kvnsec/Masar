/* MASAR passenger interface and hardware link (v1.1).
 * Supported links: Web Bluetooth -> ESP32 bridge, or Web Serial -> Arduino Uno directly.
 * Route planning + destination matching live in core.js; text lives in i18n.js.
 * This is a supervised school prototype, not a certified transport controller.
 */
(() => {
  "use strict";

  const { NODES, BAYS, edgeKey, pathCost, shortestPath: plan, resolveBay } = window.MasarCore;
  const TEXT = window.MASAR_TEXT;

  const SERVICE_UUID = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
  const RX_UUID = "6e400002-b5a3-f393-e0a9-e50e24dcca9e"; // Browser writes commands here.
  const TX_UUID = "6e400003-b5a3-f393-e0a9-e50e24dcca9e"; // ESP32 notifies responses here.
  const BAUD_RATE = 9600;
  const HEARTBEAT_MS = 250;        // browser -> controller keep-alive (controller stops after 1.1 s without one)
  const UNO_BOOT_MS = 2000;        // opening the Uno's USB port resets it; wait for the bootloader
  const PING_ATTEMPTS = 4;
  const PING_GAP_MS = 1200;
  const LIVENESS_MS = 2500;        // periodic PING while connected
  const LIVENESS_TIMEOUT_MS = 9000; // no PONG for this long -> controller considered lost

  const t = (key) => TEXT[state.lang][key] ?? TEXT.en[key] ?? key;
  const label = (bay) => bay.name[state.lang];
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const coords = (index) => NODES[index] || NODES[0];
  const bayByNumber = (n) => BAYS.find((bay) => bay.number === n);

  const state = {
    lang: "en", mode: "demo", access: null, note: null, destination: null, currentNode: 0, heading: 0,
    connected: null, connecting: false, controllerReady: false, controllerFailed: false,
    hwPoseKnown: null, // null = not asked yet, true = controller knows its position, false = LOST
    bleDevice: null, bleRx: null, bleTx: null, serialPort: null, serialReader: null, serialWriter: null,
    inMotion: false, previewing: false, blocked: new Set(), demoBlocked: new Set(), log: [], lineBuffer: "",
    previewTimer: null, previewOrigin: null, lastPong: 0, manualTimer: null,
    hbWorker: null, hbTimer: null, livenessTimer: null, session: 0,
    writeChain: Promise.resolve(), writePending: 0, authAsked: false, animId: 0,
  };

  const isEdgeBlocked = (a, b) => (state.mode === "demo" ? state.demoBlocked : state.blocked).has(edgeKey(a, b));
  const shortestPath = (from, to) => plan(from, to, isEdgeBlocked);
  const selectedBay = () => (state.destination ? bayByNumber(state.destination) : null);
  const currentPath = () => {
    const bay = selectedBay();
    return bay ? shortestPath(state.currentNode, bay.node) || [] : [];
  };
  const hardwareReady = () => state.controllerReady && state.hwPoseKnown === true;

  function routeSummary(path) {
    if (!path || path.length < 2) return t("noDestination");
    const count = path.length - 1;
    return state.lang === "ar"
      ? `${count} مقاطع · ${pathCost(path)} ${t("routeCostUnit")}`
      : `${count} segments · ${pathCost(path)} ${t("routeCostUnit")}`;
  }

  const fmtCm = (value) => (!Number.isFinite(value) ? "—" : value >= 400 ? ">200" : String(value));

  /* ---------- log ---------- */

  function addLog(direction, text) {
    const now = new Date().toLocaleTimeString([], { hour12: false });
    state.log.unshift({ time: now, direction, text: String(text) });
    state.log = state.log.slice(0, 150);
    const list = $("log-list");
    list.replaceChildren();
    if (!state.log.length) {
      const empty = document.createElement("li");
      empty.className = "log-empty";
      empty.textContent = t("logEmpty");
      list.append(empty);
      return;
    }
    for (const entry of state.log) {
      const item = document.createElement("li");
      const time = document.createElement("span"); time.className = "log-time"; time.textContent = entry.time;
      const dir = document.createElement("span"); dir.className = "log-dir"; dir.textContent = entry.direction;
      const msg = document.createElement("span"); msg.textContent = entry.text;
      item.append(time, dir, msg); list.append(item);
    }
  }

  /* ---------- status, alerts, hints ---------- */

  function speak(message) {
    if (state.access === "deaf" || !("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = state.lang === "ar" ? "ar-SA" : "en-US";
    window.speechSynthesis.speak(utterance);
  }

  function vibrate(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* Not supported. */ }
  }

  /** Visual + spoken + haptic alert, depending on the passenger's accessibility choice. */
  function announce(title, message, mood) {
    const banner = $("alert-banner");
    if (mood === "danger") {
      $("alert-text").textContent = title === message ? title : `${title} — ${message}`;
      banner.hidden = false;
      if (state.access === "deaf") {
        document.body.classList.remove("flash");
        void document.body.offsetWidth; // restart the CSS animation
        document.body.classList.add("flash");
        vibrate([200, 100, 200, 100, 200]);
      }
    } else if (mood === "ready" || mood === "moving") {
      banner.hidden = true;
    }
    if (state.access === "blind" && (mood === "danger" || mood === "warn" || mood === "done")) {
      speak(title === message ? title : `${title}. ${message}`);
    }
    if (state.access === "deaf" && mood === "done") vibrate(150);
  }

  function setRideMessage(title, message, mood = "ready") {
    $("ride-heading").textContent = title;
    $("ride-message").textContent = message;
    const icon = document.querySelector(".ride-state-icon");
    if (icon) icon.textContent = mood === "danger" || mood === "warn" ? "!" : mood === "done" ? "✓" : mood === "moving" ? "↗" : "•";
    $("stop-car").disabled = !state.inMotion && !state.previewing;
    announce(title, message, mood);
  }

  function refreshHint() {
    const el = $("action-hint");
    const bay = selectedBay();
    if (!bay) { el.textContent = t("selectFirst"); return; }
    const path = shortestPath(state.currentNode, bay.node);
    let text;
    if (!path) text = t("routeUnavailable");
    else if (path.length === 1) text = t("alreadyThere");
    else if (state.mode === "real" && state.connected) {
      if (!state.controllerReady) text = state.controllerFailed ? t("noPong") : t("pinging");
      else if (state.hwPoseKnown === false) text = t("needHome");
      else if (state.hwPoseKnown === null) text = t("pinging");
      else text = t("readyToSend");
    } else text = t("notConnectedHint");
    if (state.access === "wheelchair" && !bay.ramp) text = `${text} ${t("stepWarning")}`;
    el.textContent = text;
  }

  function setConnection(kind, title, detail, mood = "offline") {
    const strip = $("connection-strip");
    strip.classList.toggle("connected", mood === "online");
    strip.classList.toggle("error", mood === "error");
    $("connection-dot").className = `status-dot ${mood}`;
    $("connection-title").textContent = title;
    $("connection-detail").textContent = detail;
    $("connect-ble").disabled = Boolean(kind) || state.connecting;
    $("connect-usb").disabled = Boolean(kind) || state.connecting;
    $("disconnect").disabled = !kind;
    state.connected = kind;
    if (!kind) { state.controllerReady = false; state.controllerFailed = false; state.hwPoseKnown = null; }
    $("controller-value").textContent = kind === "ble" ? "ESP32 → Uno" : kind === "usb" ? "Arduino Uno USB" : "—";
    updateRouteButtons();
  }

  function updateRouteButtons() {
    const path = state.destination ? shortestPath(state.currentNode, selectedBay().node) : null;
    const canRoute = Boolean(path && path.length > 1);
    $("send-ride").disabled = state.mode !== "real" || !canRoute || state.inMotion || state.previewing || !hardwareReady();
    $("preview-ride").disabled = state.mode !== "demo" || !canRoute || state.inMotion || state.previewing;
    updateModeUI();
    updatePositionLabel();
  }

  function updatePositionLabel() {
    const bay = BAYS.find((item) => item.node === state.currentNode);
    const unknown = state.mode === "real" && state.connected && state.hwPoseKnown === false;
    $("position-value").textContent = unknown ? t("positionUnknownShort") : bay ? `${t("bay")} ${bay.number}` : t("betweenStops");
    $("position-value").classList.toggle("warn", unknown);
  }

  /* ---------- rendering ---------- */

  function restorePreviewPosition() {
    clearTimeout(state.previewTimer);
    state.animId += 1; // cancel any car animation still in flight so it cannot move the car afterwards
    if (state.previewOrigin) {
      state.currentNode = state.previewOrigin.node;
      state.heading = state.previewOrigin.heading;
    }
    state.previewOrigin = null;
    state.previewing = false;
    renderMap(currentPath());
    updateRouteButtons();
  }

  function setDestination(number) {
    const bay = bayByNumber(number);
    if (!bay || state.inMotion) return;
    state.destination = bay.number;
    const path = shortestPath(state.currentNode, bay.node);
    renderDestinations();
    renderMap(path || []);
    $("selected-name").textContent = label(bay);
    $("selected-number").textContent = String(bay.number);
    $("route-badge").textContent = routeSummary(path || []);
    updateRouteButtons();
    refreshHint();
    addLog("SYS", `Destination selected: Bay ${bay.number} (${bay.name.en})`);
    if (state.access === "blind") speak(`${state.lang === "ar" ? "الوجهة " : "Destination "}${label(bay)}`);
  }

  function renderDestinations() {
    const grid = $("destination-grid");
    grid.replaceChildren();
    const ordered = state.access === "wheelchair" ? [...BAYS].sort((a, b) => Number(b.ramp) - Number(a.ramp)) : BAYS;
    for (const bay of ordered) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "destination-card";
      if (state.access === "wheelchair" && !bay.ramp) button.classList.add("no-ramp");
      button.setAttribute("aria-pressed", String(state.destination === bay.number));
      button.disabled = state.inMotion;
      button.setAttribute("aria-label", `${t("bay")} ${bay.number}: ${label(bay)}${bay.ramp ? `, ${t("ramp")}` : `, ${t("steps")}`}`);
      const image = document.createElement("img");
      image.src = `assets/destinations/${bay.icon}`;
      image.alt = "";
      image.width = 42; image.height = 42;
      const copy = document.createElement("span");
      const name = document.createElement("strong"); name.className = "bay-name"; name.textContent = label(bay);
      const number = document.createElement("small"); number.className = "bay-number"; number.textContent = `${t("bay")} ${bay.number}`;
      copy.append(name, number);
      const access = document.createElement("span"); access.className = "bay-access"; access.textContent = bay.ramp ? t("ramp") : t("steps");
      button.append(image, copy, access);
      button.addEventListener("click", () => setDestination(bay.number));
      grid.append(button);
    }
  }

  function renderMap(path = []) {
    const svg = $("route-map");
    const lines = [];
    for (const node of NODES) {
      if (node.col < 4) lines.push([node.index, node.index + 1]);
      if (node.row < 2) lines.push([node.index, node.index + 5]);
    }
    const lineMarkup = lines.map(([a, b]) => {
      const p1 = NODES[a], p2 = NODES[b];
      const blocked = isEdgeBlocked(a, b);
      return `<line x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}" stroke="${blocked ? "#bd7777" : "#d7e3dd"}" stroke-width="${blocked ? 3 : 5}" stroke-linecap="round" ${blocked ? 'stroke-dasharray="7 7"' : ""}/>`;
    }).join("");
    const route = path.length > 1 ? `<polyline points="${path.map((n) => `${NODES[n].x},${NODES[n].y}`).join(" ")}" fill="none" stroke="#176b63" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" opacity=".9"/>` : "";
    const nodes = NODES.map((node) => `<circle cx="${node.x}" cy="${node.y}" r="5" fill="#b5c4bd"/>`).join("");
    const bays = BAYS.map((bay) => {
      const p = NODES[bay.node]; const chosen = state.destination === bay.number;
      const fill = chosen ? "#d7a75b" : bay.number === 1 ? "#15343c" : "#ffffff";
      const stroke = chosen ? "#b88639" : "#cad9d1";
      const text = bay.number === 1 && !chosen ? "#ffffff" : "#18333a";
      return `<g><circle cx="${p.x}" cy="${p.y}" r="19" fill="${fill}" stroke="${stroke}" stroke-width="2"/><text x="${p.x}" y="${p.y + 5}" text-anchor="middle" font-size="13" font-weight="800" fill="${text}">${bay.number}</text></g>`;
    }).join("");
    const car = NODES[state.currentNode];
    const unknown = state.mode === "real" && state.connected && state.hwPoseKnown === false;
    const carMarkup = `<g id="map-car" transform="translate(${car.x} ${car.y}) rotate(${state.heading * 90})" opacity="${unknown ? 0.45 : 1}"><rect x="-17" y="-10" width="34" height="20" rx="6" fill="${unknown ? "#8a6d3b" : "#176b63"}" stroke="#ffffff" stroke-width="2"/><rect x="-7" y="-7" width="13" height="7" rx="2" fill="#d8eee5"/><circle cx="-10" cy="10" r="3" fill="#18333a"/><circle cx="10" cy="10" r="3" fill="#18333a"/></g>`;
    svg.innerHTML = `<defs><pattern id="map-dots" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#dce7e2"/></pattern></defs><rect x="0" y="0" width="560" height="300" rx="14" fill="#f7faf8"/><rect x="15" y="15" width="530" height="270" rx="14" fill="url(#map-dots)"/>${lineMarkup}${route}${nodes}${bays}${carMarkup}`;
    updatePositionLabel();
  }

  function updateLanguage() {
    document.documentElement.lang = state.lang;
    document.documentElement.dir = state.lang === "ar" ? "rtl" : "ltr";
    document.querySelectorAll("[data-i18n]").forEach((element) => {
      const key = element.getAttribute("data-i18n");
      if (TEXT[state.lang][key]) element.textContent = TEXT[state.lang][key];
    });
    document.querySelectorAll("[data-i18n-aria]").forEach((element) => {
      const key = element.getAttribute("data-i18n-aria");
      if (TEXT[state.lang][key]) element.setAttribute("aria-label", TEXT[state.lang][key]);
    });
    if (state.connected) {
      $("connection-title").textContent = state.connected === "ble" ? t("connectedBle") : t("connectedUsb");
      $("connection-detail").textContent = state.controllerReady ? t("controllerReady") : state.controllerFailed ? t("noPong") : t("pinging");
    } else if (state.connecting) {
      $("connection-title").textContent = t("connecting");
      $("connection-detail").textContent = t("connecting");
    } else {
      $("connection-title").textContent = t("offline");
      $("connection-detail").textContent = t("connectHint");
    }
    $("destination-input").placeholder = t("textPlaceholder");
    document.querySelectorAll(".lang-btn").forEach((button) => {
      const active = button.dataset.lang === state.lang;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    renderDestinations();
    const bay = selectedBay();
    const path = currentPath();
    renderMap(path);
    $("selected-name").textContent = bay ? label(bay) : t("noneSelected");
    $("selected-number").textContent = bay ? String(bay.number) : "—";
    $("route-badge").textContent = routeSummary(path);
    refreshHint();
    updateRouteButtons();
    if (state.note) {
      const noteKey = { ramp: "needRamp", wait: "pleaseWait", ready: "ready" }[state.note];
      $("note-result").textContent = `${t("noteSaved")} ${t(noteKey)}`;
    }
  }

  function updateModeUI() {
    const demo = state.mode === "demo";
    $("mode-demo").classList.toggle("active", demo);
    $("mode-real").classList.toggle("active", !demo);
    $("mode-demo").setAttribute("aria-pressed", String(demo));
    $("mode-real").setAttribute("aria-pressed", String(!demo));
    $("mode-description").textContent = t(demo ? "demoModeDescription" : "realModeDescription");
    $("mode-status").textContent = t(demo ? "demoModeActive" : "realModeActive");
    $("simulate-obstacle").disabled = !demo || state.inMotion || state.previewing || !state.destination;
    $("clear-demo-obstacles").disabled = !demo || state.demoBlocked.size === 0 || state.inMotion || state.previewing;
    $("clear-blocked").disabled = demo || !state.controllerReady || state.inMotion;
    $("reset-pose").disabled = !state.controllerReady || state.inMotion;
    document.querySelectorAll("[data-jog]").forEach((button) => {
      button.disabled = demo || !state.controllerReady || state.inMotion;
    });
  }

  async function changeMode(nextMode) {
    if (nextMode === state.mode || !["demo", "real"].includes(nextMode)) return;
    if (nextMode === "real") {
      if (!window.confirm(t("realModeConfirm"))) return;
      if (state.previewing) restorePreviewPosition();
      state.demoBlocked.clear();
    } else {
      if (state.mode === "real" && state.inMotion && !state.connected) {
        window.alert(t("disconnectedDuringRide"));
        return;
      }
      if (state.mode === "real" && state.connected) {
        if (!window.confirm(t("demoModeConfirm"))) return;
        try { await sendLine("ESTOP"); } catch (error) {
          addLog("SYS", `Mode switch stop command failed: ${error?.message || error}`);
          window.alert(t("commandFailed"));
          return;
        }
      }
      state.inMotion = false;
      if (state.previewing) restorePreviewPosition();
    }
    state.mode = nextMode;
    setRideMessage(t("readyTitle"), nextMode === "demo" ? t("readyMessage") : state.controllerReady ? t("readyToSend") : t("realModeNeedHardware"));
    const path = currentPath();
    renderMap(path);
    $("route-badge").textContent = routeSummary(path);
    updateRouteButtons();
    addLog("SYS", `Operation mode changed to ${nextMode.toUpperCase()}`);
    if (nextMode === "real" && !state.controllerReady) $("action-hint").textContent = t("realModeNeedHardware");
    else refreshHint();
  }

  function simulateObstacle() {
    if (state.mode !== "demo" || !state.destination || state.inMotion || state.previewing) return;
    const target = selectedBay().node;
    const original = shortestPath(state.currentNode, target);
    if (!original || original.length < 2) return;
    let edge = null, alternative = null;
    for (let i = 0; i < original.length - 1; i += 1) {
      const key = edgeKey(original[i], original[i + 1]);
      state.demoBlocked.add(key);
      const candidate = shortestPath(state.currentNode, target);
      if (candidate && candidate.length > 1 && candidate.join(",") !== original.join(",")) { edge = [original[i], original[i + 1]]; alternative = candidate; break; }
      state.demoBlocked.delete(key);
    }
    if (!edge) {
      setRideMessage(t("controllerError"), t("obstacleNoAlternate"), "danger");
      addLog("DEMO", "Obstacle test: no alternate route exists.");
      updateModeUI();
      return;
    }
    renderMap(alternative);
    $("route-badge").textContent = routeSummary(alternative);
    setRideMessage(t("obstacle"), `${t("obstacleInjected")} (${edge[0]}–${edge[1]})`, "danger");
    $("action-hint").textContent = t("obstacleInjected");
    addLog("DEMO", `Obstacle placed on edge ${edge[0]}-${edge[1]}; route recalculated to ${alternative.join(" → ")}.`);
    updateRouteButtons();
  }

  function clearDemoObstacles() {
    if (state.mode !== "demo" || state.inMotion || state.previewing) return;
    state.demoBlocked.clear();
    const path = currentPath();
    renderMap(path);
    $("route-badge").textContent = routeSummary(path);
    setRideMessage(t("readyTitle"), t("readyMessage"));
    addLog("DEMO", "Demo obstacles cleared.");
    updateRouteButtons();
  }

  function setAccess(mode) {
    state.access = state.access === mode ? null : mode;
    document.querySelectorAll("[data-access]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.access === state.access));
    });
    if (state.access === "blind") speak(state.lang === "ar" ? "تم تفعيل الإرشاد الصوتي." : "Spoken guidance is enabled.");
    if (state.access === "deaf" && window.speechSynthesis) window.speechSynthesis.cancel();
    renderDestinations();
    refreshHint();
    addLog("SYS", `Accessibility mode: ${state.access || "off"}`);
  }

  /* ---------- incoming controller messages ---------- */

  function parseIncoming(text) {
    state.lineBuffer += text;
    if (state.lineBuffer.length > 2048) state.lineBuffer = state.lineBuffer.slice(-512);
    let newline = state.lineBuffer.indexOf("\n");
    while (newline >= 0) {
      const line = state.lineBuffer.slice(0, newline).replace(/\r/g, "").trim();
      state.lineBuffer = state.lineBuffer.slice(newline + 1);
      if (line) handleMessage(line);
      newline = state.lineBuffer.indexOf("\n");
    }
  }

  function interrupted(title, message) {
    state.inMotion = false;
    setRideMessage(title, message, "danger");
    $("action-hint").textContent = message;
    renderDestinations();
    updateRouteButtons();
  }

  function handleMessage(line) {
    addLog("IN", line);
    const parts = line.trim().split(/\s+/);
    const command = parts[0];
    switch (command) {
      case "PONG": {
        const wasReady = state.controllerReady;
        state.lastPong = Date.now();
        state.controllerReady = true;
        state.controllerFailed = false;
        setConnection(state.connected, state.connected === "ble" ? t("connectedBle") : t("connectedUsb"), t("controllerReady"), "online");
        $("connection-detail").textContent = state.connected === "ble" ? "MASAR-CAR · BLE → UART → Uno" : "Arduino Uno · 9600 baud";
        if (!wasReady) void sendLine("STATUS", { log: false }).catch(() => {}); // learn whether the controller knows its position
        refreshHint();
        updateRouteButtons();
        return;
      }
      case "ACK":
        $("action-hint").textContent = t("sent");
        return;
      case "SEG": {
        const from = Number(parts[1]), to = Number(parts[2]);
        if (Number.isInteger(from) && Number.isInteger(to) && NODES[from] && NODES[to]) animateSegment(from, to);
        return;
      }
      case "POSE": {
        const node = Number(parts[1]), heading = Number(parts[2]);
        if (Number.isInteger(node) && NODES[node]) state.currentNode = node;
        if (Number.isInteger(heading) && heading >= 0 && heading <= 3) state.heading = heading;
        state.hwPoseKnown = true;
        state.animId += 1; // the controller's report is authoritative; drop any animation still running
        renderMap(currentPath());
        refreshHint();
        updateRouteButtons();
        return;
      }
      case "LOST":
        state.hwPoseKnown = false;
        renderMap(currentPath());
        refreshHint();
        updateRouteButtons();
        return;
      case "US": {
        const front = Number(parts[1]), rear = Number(parts[2]);
        $("front-reading").textContent = fmtCm(front);
        $("rear-reading").textContent = fmtCm(rear);
        return;
      }
      case "OBS":
        setRideMessage(t("obstacle"), line, "danger");
        return;
      case "BLOCK": {
        const a = Number(parts[1]), b = Number(parts[2]);
        if (NODES[a] && NODES[b]) state.blocked.add(edgeKey(a, b));
        renderMap(currentPath());
        return;
      }
      case "ARRIVED": {
        state.inMotion = false;
        const bay = bayByNumber(Number(parts[1]));
        setRideMessage(t("arrived"), bay ? label(bay) : `Bay ${parts[1]}`, "done");
        $("action-hint").textContent = t("completed");
        renderDestinations();
        updateRouteButtons();
        return;
      }
      case "STOP":
        state.inMotion = false;
        state.previewing = false;
        setRideMessage(t("stopped"), t("stopped"), "danger");
        renderDestinations();
        updateRouteButtons();
        return;
      case "ERR":
        handleError(parts[1]);
        return;
      case "AUTH":
        if (parts[1] === "OK") {
          addLog("SYS", t("authOk"));
          state.authAsked = false;
          void sendLine("PING").catch(() => {});
        } else {
          $("action-hint").textContent = t("authFailed");
          setRideMessage(t("controllerError"), t("authFailed"), "danger");
        }
        return;
      case "LOG":
        if (parts[1] === "REROUTE") setRideMessage(t("obstacle"), t("rerouting"), "warn"); // keeps the alert banner visible
        if (parts[1] === "CLEARED") { state.blocked.clear(); renderMap(currentPath()); refreshHint(); }
        return;
      default:
    }
  }

  function handleError(code) {
    switch (code) {
      case "LINK": interrupted(t("controllerError"), t("heartbeatLost")); break;   // link itself stays open; heartbeats resume on their own
      case "NOROUTE": interrupted(t("controllerError"), t("routeUnavailable")); break;
      case "STUCK": interrupted(t("controllerError"), t("errStuck")); break;
      case "POSE": interrupted(t("controllerError"), t("errPose")); state.hwPoseKnown = false; renderMap(currentPath()); break;
      case "BUSY": $("action-hint").textContent = t("errBusy"); break;
      case "AUTH":
      case "LOCKED":
        if (code === "LOCKED") { $("action-hint").textContent = t("authFailed"); break; }
        if (!state.authAsked) {
          state.authAsked = true;
          const pin = window.prompt(t("authPrompt"));
          if (pin !== null && pin.trim()) void sendLine(`AUTH ${pin.trim()}`, { log: false }).catch(() => {});
        }
        break;
      default: interrupted(t("controllerError"), t("errObstacle"));
    }
  }

  function animateSegment(fromIndex, toIndex) {
    const from = coords(fromIndex), to = coords(toIndex);
    const started = performance.now();
    const duration = 700;
    const heading = to.x > from.x ? 0 : to.y > from.y ? 1 : to.x < from.x ? 2 : 3;
    const id = ++state.animId; // a newer animation, or an authoritative POSE, cancels this one
    const step = (now) => {
      if (id !== state.animId) return;
      const p = Math.min(1, (now - started) / duration);
      const x = from.x + (to.x - from.x) * p;
      const y = from.y + (to.y - from.y) * p;
      const car = $("route-map").querySelector("#map-car");
      if (car) car.setAttribute("transform", `translate(${x} ${y}) rotate(${heading * 90})`);
      if (p < 1) requestAnimationFrame(step);
      else {
        state.currentNode = toIndex;
        state.heading = heading;
        renderMap(currentPath());
      }
    };
    requestAnimationFrame(step);
  }

  /* ---------- link layer ---------- */

  async function rawWrite(data) {
    if (state.connected === "usb" && state.serialWriter) { await state.serialWriter.write(data); return; }
    if (state.connected === "ble" && state.bleRx) {
      try {
        if (state.bleRx.writeValueWithoutResponse) await state.bleRx.writeValueWithoutResponse(data);
        else await state.bleRx.writeValue(data);
      } catch (error) {
        if (state.bleRx.writeValue) await state.bleRx.writeValue(data);
        else throw error;
      }
      return;
    }
    throw new Error("connection-not-ready");
  }

  /** Writes are serialised so overlapping GATT operations cannot fail. `droppable` writes (heartbeat, ping) are skipped when the link is busy. */
  function sendLine(line, { log = true, droppable = false } = {}) {
    if (!state.connected) return Promise.reject(new Error("not-connected"));
    if (droppable && state.writePending > 0) return Promise.resolve();
    if (log) addLog("OUT", line);
    const data = new TextEncoder().encode(`${line}\n`);
    state.writePending += 1;
    const result = state.writeChain.catch(() => {}).then(() => rawWrite(data)).finally(() => { state.writePending -= 1; });
    state.writeChain = result;
    return result;
  }

  function startHeartbeat() {
    stopHeartbeat();
    const beat = () => { if (state.connected) void sendLine("HEARTBEAT", { log: false, droppable: true }).catch(() => {}); };
    const fallback = () => { if (!state.hbTimer) state.hbTimer = window.setInterval(beat, HEARTBEAT_MS); };
    try {
      // A Worker keeps ticking in background tabs, where setInterval is throttled to ~1 Hz or slower.
      const worker = new Worker("heartbeat-worker.js");
      worker.onmessage = beat;
      worker.onerror = () => { worker.terminate(); if (state.hbWorker === worker) state.hbWorker = null; fallback(); };
      worker.postMessage("start");
      state.hbWorker = worker;
    } catch { fallback(); }
    beat();
  }

  function stopHeartbeat() {
    if (state.hbWorker) { try { state.hbWorker.postMessage("stop"); state.hbWorker.terminate(); } catch { /* Already gone. */ } }
    state.hbWorker = null;
    clearInterval(state.hbTimer);
    state.hbTimer = null;
  }

  function startLiveness() {
    stopLiveness();
    state.livenessTimer = window.setInterval(() => {
      if (!state.connected) return;
      void sendLine("PING", { log: false, droppable: true }).catch(() => {});
      if (state.controllerReady && Date.now() - state.lastPong > LIVENESS_TIMEOUT_MS) {
        state.controllerReady = false;
        state.controllerFailed = true;
        addLog("SYS", "Controller stopped answering PING; movement locked.");
        void sendLine("ESTOP", { log: false }).catch(() => {});
        if (state.inMotion) interrupted(t("controllerError"), t("controllerLost"));
        else { $("action-hint").textContent = t("controllerLost"); updateRouteButtons(); }
        $("connection-detail").textContent = t("controllerLost");
        $("connection-strip").classList.remove("connected");
        $("connection-strip").classList.add("error");
      }
    }, LIVENESS_MS);
  }

  function stopLiveness() {
    clearInterval(state.livenessTimer);
    state.livenessTimer = null;
  }

  /** Runs after either kind of link opens: heartbeat, optional Uno restart wait, PING retries. */
  async function establishController(kind, session) {
    state.lastPong = 0;
    startHeartbeat();
    if (kind === "usb") {
      // Opening the Uno's serial port toggles DTR and resets the board; it ignores input while the bootloader runs.
      $("connection-detail").textContent = t("usbWaiting");
      await sleep(UNO_BOOT_MS);
    }
    for (let attempt = 1; attempt <= PING_ATTEMPTS; attempt += 1) {
      if (session !== state.session || !state.connected) return;
      try { await sendLine("PING", { log: attempt === 1 }); } catch { return; }
      await sleep(PING_GAP_MS);
      if (state.controllerReady) break;
    }
    if (session !== state.session || !state.connected) return;
    if (!state.controllerReady && !state.authAsked) {
      state.controllerFailed = true;
      setConnection(kind, kind === "ble" ? t("connectedBle") : t("connectedUsb"), t("noPong"), "error");
      refreshHint();
    }
    startLiveness();
  }

  async function connectBle() {
    if (!navigator.bluetooth?.requestDevice) { setConnection(null, t("offline"), t("noBluetooth"), "error"); return; }
    try {
      state.connecting = true; state.authAsked = false;
      setConnection(null, t("connecting"), t("connecting"), "offline");
      const device = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: "Masar" }], optionalServices: [SERVICE_UUID] });
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(SERVICE_UUID);
      const tx = await service.getCharacteristic(TX_UUID);
      const rx = await service.getCharacteristic(RX_UUID);
      await tx.startNotifications();
      tx.addEventListener("characteristicvaluechanged", (event) => {
        const view = event.target.value;
        parseIncoming(new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)));
      });
      device.addEventListener("gattserverdisconnected", onUnexpectedDisconnect);
      state.bleDevice = device; state.bleTx = tx; state.bleRx = rx;
      state.connecting = false;
      const session = ++state.session;
      setConnection("ble", t("connectedBle"), t("pinging"), "online");
      void establishController("ble", session);
    } catch (error) {
      state.connecting = false;
      const cancelled = error?.name === "NotFoundError" || error?.name === "AbortError";
      setConnection(null, t("offline"), cancelled ? t("connectionFailed") : `${t("connectionFailed")} ${error?.message || ""}`, "error");
      addLog("SYS", `BLE connection failed: ${error?.message || error}`);
    }
  }

  async function connectUsb() {
    if (!navigator.serial?.requestPort) { setConnection(null, t("offline"), t("noSerial"), "error"); return; }
    try {
      state.connecting = true; state.authAsked = false;
      setConnection(null, t("connecting"), t("connecting"), "offline");
      const port = await navigator.serial.requestPort();
      await port.open({ baudRate: BAUD_RATE });
      if (!port.readable || !port.writable) throw new Error("Serial streams unavailable");
      state.serialPort = port;
      state.serialWriter = port.writable.getWriter();
      state.serialReader = port.readable.getReader();
      state.connecting = false;
      const session = ++state.session;
      setConnection("usb", t("connectedUsb"), t("pinging"), "online");
      void readSerialLoop();
      void establishController("usb", session);
    } catch (error) {
      state.connecting = false;
      const cancelled = error?.name === "NotFoundError" || error?.name === "AbortError";
      setConnection(null, t("offline"), cancelled ? t("connectionFailed") : `${t("connectionFailed")} ${error?.message || ""}`, "error");
      addLog("SYS", `USB connection failed: ${error?.message || error}`);
    }
  }

  async function readSerialLoop() {
    const reader = state.serialReader;
    if (!reader) return;
    const decoder = new TextDecoder();
    try {
      while (state.connected === "usb") {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) parseIncoming(decoder.decode(value, { stream: true }));
      }
    } catch (error) {
      if (state.connected === "usb") addLog("SYS", `Serial read error: ${error?.message || error}`);
    }
    if (state.connected === "usb") onUnexpectedDisconnect();
  }

  function clearLinkState() {
    state.session += 1;
    stopHeartbeat();
    stopLiveness();
    state.bleDevice = null; state.bleRx = null; state.bleTx = null;
    state.serialPort = null; state.serialReader = null; state.serialWriter = null;
    state.writeChain = Promise.resolve(); state.writePending = 0; state.lineBuffer = "";
  }

  function onUnexpectedDisconnect() {
    const wasMoving = state.inMotion;
    if (state.previewing) restorePreviewPosition();
    state.connected = null;
    state.inMotion = false;
    clearLinkState();
    const message = wasMoving ? t("disconnectedDuringRide") : t("connectionFailed");
    setConnection(null, t("offline"), message, "error");
    setRideMessage(t("stopped"), message, "danger");
    refreshHint();
    addLog("SYS", "Connection lost");
  }

  async function disconnect() {
    const kind = state.connected;
    try { if (kind) await sendLine("ESTOP"); } catch { /* Best effort only. */ }
    const { bleDevice, serialReader, serialWriter, serialPort } = state;
    state.connected = null;
    clearLinkState();
    if (kind === "ble") {
      try { bleDevice?.removeEventListener("gattserverdisconnected", onUnexpectedDisconnect); bleDevice?.gatt?.disconnect(); } catch { /* Ignore cleanup errors. */ }
    }
    if (kind === "usb") {
      try { await serialReader?.cancel(); } catch { /* Reader may already be closed. */ }
      try { serialReader?.releaseLock(); } catch { /* Ignore. */ }
      try { await serialWriter?.close(); } catch { /* Ignore. */ }
      try { serialWriter?.releaseLock(); } catch { /* Ignore. */ }
      try { await serialPort?.close(); } catch { /* Ignore. */ }
    }
    state.inMotion = false;
    setConnection(null, t("offline"), t("connectHint"), "offline");
    setRideMessage(t("readyTitle"), t("readyMessage"));
    refreshHint();
    addLog("SYS", "Disconnected by user");
  }

  /* ---------- actions ---------- */

  async function sendRide() {
    if (state.mode !== "real" || !state.destination || state.previewing) return;
    if (!hardwareReady()) { refreshHint(); return; }
    const bay = selectedBay();
    if (state.access === "wheelchair" && !bay.ramp && !window.confirm(t("stepConfirm"))) return;
    try {
      await sendLine(`GOTO ${state.destination}`);
      state.inMotion = true;
      renderDestinations();
      updateRouteButtons();
      setRideMessage(t("routeRequestSent"), t("sent"), "moving");
      $("send-ride").disabled = true;
      $("preview-ride").disabled = true;
      $("stop-car").disabled = false;
      $("action-hint").textContent = t("sent");
    } catch (error) {
      $("action-hint").textContent = t("commandFailed");
      addLog("SYS", `Command failed: ${error?.message || error}`);
    }
  }

  function previewRide() {
    if (state.mode !== "demo" || !state.destination || state.inMotion) return;
    const path = shortestPath(state.currentNode, selectedBay().node);
    if (!path || path.length < 2) return;
    clearTimeout(state.previewTimer);
    state.previewOrigin = { node: state.currentNode, heading: state.heading };
    state.previewing = true;
    updateRouteButtons();
    setRideMessage(t("previewRunning"), t("previewRunning"), "moving");
    $("stop-car").disabled = false;
    $("send-ride").disabled = true;
    $("preview-ride").disabled = true;
    let i = 1;
    const step = () => {
      if (!state.previewing) return;
      const previous = path[i - 1], next = path[i];
      if (next === undefined) {
        restorePreviewPosition();
        setRideMessage(t("previewDone"), t("previewDone"), "done");
        return;
      }
      animateSegment(previous, next);
      state.previewTimer = setTimeout(() => { state.currentNode = next; i += 1; renderMap(path); step(); }, 850);
    };
    step();
  }

  async function stopCar() {
    clearTimeout(state.previewTimer);
    if (state.previewing) {
      restorePreviewPosition();
      state.inMotion = false;
      setRideMessage(t("stopped"), t("previewDone"), "danger");
      return;
    }
    if (!state.connected) { setRideMessage(t("stopped"), t("notConnectedHint"), "danger"); return; }
    try { await sendLine("ESTOP"); } catch { $("action-hint").textContent = t("commandFailed"); }
    state.inMotion = false;
    setRideMessage(t("stopped"), t("stopped"), "danger");
    renderDestinations();
    updateRouteButtons();
  }

  async function markStart() {
    if (!state.controllerReady) { refreshHint(); return; }
    if (!window.confirm(t("setStartConfirm"))) return;
    try {
      await sendLine("RESET");
      state.currentNode = 0; state.heading = 0; state.blocked.clear(); state.hwPoseKnown = true;
      renderMap(currentPath()); refreshHint(); updateRouteButtons();
      addLog("SYS", "Logical start reset to Bay 1. Physical placement was confirmed by operator.");
    } catch { $("action-hint").textContent = t("commandFailed"); }
  }

  async function clearBlocked() {
    if (!state.controllerReady) { refreshHint(); return; }
    try {
      await sendLine("CLEAR");
      state.blocked.clear();
      renderMap(currentPath());
      $("action-hint").textContent = t("blockedCleared");
    } catch { $("action-hint").textContent = t("commandFailed"); }
  }

  function voiceInput() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) { $("voice-status").textContent = t("voiceNotSupported"); return; }
    try {
      const recognition = new Recognition();
      recognition.lang = state.lang === "ar" ? "ar-AE" : "en-US";
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      $("voice-input").classList.add("listening");
      $("voice-status").textContent = t("listening");
      recognition.onresult = (event) => {
        const spoken = event.results?.[0]?.[0]?.transcript || "";
        addLog("VOICE", spoken);
        const bay = resolveBay(spoken);
        if (bay) setDestination(bay.number); else $("voice-status").textContent = t("voiceNotRecognised");
      };
      recognition.onerror = (event) => {
        $("voice-status").textContent = event.error === "not-allowed" ? t("voiceDenied") : t("voiceNotRecognised");
      };
      recognition.onend = () => {
        $("voice-input").classList.remove("listening");
        if ($("voice-status").textContent === t("listening")) $("voice-status").textContent = t("voiceOptional");
      };
      recognition.start();
    } catch { $("voice-status").textContent = t("voiceNotSupported"); }
  }

  function handleTextSearch() {
    const bay = resolveBay($("destination-input").value);
    if (!bay) { $("action-hint").textContent = t("destinationUnknown"); return; }
    setDestination(bay.number);
  }

  function bindManualControls() {
    const stopJog = () => {
      clearTimeout(state.manualTimer);
      document.querySelectorAll(".jog-button.active").forEach((button) => button.classList.remove("active"));
      if (state.mode === "real" && state.connected) void sendLine("JOG S").catch(() => {});
    };
    document.querySelectorAll("[data-jog]").forEach((button) => {
      const dir = button.dataset.jog;
      if (dir === "S") { button.addEventListener("click", stopJog); return; }
      button.addEventListener("pointerdown", async (event) => {
        event.preventDefault();
        if (state.mode !== "real") { $("action-hint").textContent = t("realModeNeedHardware"); return; }
        if (!state.controllerReady) { refreshHint(); return; }
        button.classList.add("active");
        try { await sendLine(`JOG ${dir}`); } catch { stopJog(); }
        state.manualTimer = setTimeout(stopJog, 650);
      });
      ["pointerup", "pointerleave", "pointercancel", "lostpointercapture"].forEach((name) => button.addEventListener(name, stopJog));
    });
    window.addEventListener("blur", stopJog);
  }

  function bindEvents() {
    document.querySelectorAll(".lang-btn").forEach((button) => button.addEventListener("click", () => { state.lang = button.dataset.lang; updateLanguage(); }));
    document.querySelectorAll("[data-access]").forEach((button) => button.addEventListener("click", () => setAccess(button.dataset.access)));
    document.querySelectorAll("[data-note]").forEach((button) => button.addEventListener("click", () => {
      state.note = state.note === button.dataset.note ? null : button.dataset.note;
      document.querySelectorAll("[data-note]").forEach((item) => item.setAttribute("aria-pressed", String(item.dataset.note === state.note)));
      const noteKey = { ramp: "needRamp", wait: "pleaseWait", ready: "ready" }[state.note];
      $("note-result").textContent = state.note ? `${t("noteSaved")} ${t(noteKey)}` : t("noteNone");
    }));
    $("mode-demo").addEventListener("click", () => { void changeMode("demo"); });
    $("mode-real").addEventListener("click", () => { void changeMode("real"); });
    $("simulate-obstacle").addEventListener("click", simulateObstacle);
    $("clear-demo-obstacles").addEventListener("click", clearDemoObstacles);
    $("alert-close").addEventListener("click", () => { $("alert-banner").hidden = true; });
    document.querySelectorAll("[data-emergency-call]").forEach((link) => link.addEventListener("click", (event) => {
      const number = link.dataset.emergencyCall;
      if (!window.confirm(`${t("confirmEmergencyCall")} ${number}?`)) { event.preventDefault(); return; }
      addLog("SOS", `User requested phone dialler for UAE emergency number ${number}. No call is placed by MASAR.`);
    }));
    $("connect-ble").addEventListener("click", connectBle);
    $("connect-usb").addEventListener("click", connectUsb);
    $("disconnect").addEventListener("click", disconnect);
    $("text-search").addEventListener("click", handleTextSearch);
    $("destination-input").addEventListener("keydown", (event) => { if (event.key === "Enter") handleTextSearch(); });
    $("voice-input").addEventListener("click", voiceInput);
    $("send-ride").addEventListener("click", sendRide);
    $("preview-ride").addEventListener("click", previewRide);
    $("stop-car").addEventListener("click", stopCar);
    $("new-ride").addEventListener("click", () => {
      if (state.inMotion) return;
      state.destination = null;
      $("destination-input").value = "";
      $("selected-name").textContent = t("noneSelected");
      $("selected-number").textContent = "—";
      $("route-badge").textContent = t("noDestination");
      setRideMessage(t("readyTitle"), t("readyMessage"));
      renderDestinations(); renderMap([]); updateRouteButtons(); refreshHint();
    });
    $("status-request").addEventListener("click", async () => {
      if (!state.controllerReady) { refreshHint(); return; }
      try { await sendLine("STATUS"); $("action-hint").textContent = t("statusRefreshSent"); } catch { $("action-hint").textContent = t("commandFailed"); }
    });
    $("reset-pose").addEventListener("click", markStart);
    $("clear-blocked").addEventListener("click", clearBlocked);
    $("export-log").addEventListener("click", () => {
      const text = [...state.log].reverse().map((entry) => `${entry.time} ${entry.direction} ${entry.text}`).join("\n");
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = "masar-connection-log.txt"; anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    $("clear-log").addEventListener("click", () => { state.log = []; addLog("SYS", "Log cleared"); });
    bindManualControls();
    window.addEventListener("beforeunload", () => {
      // Best effort: the controller's watchdog covers the case where this cannot be delivered.
      try { if (state.connected === "ble" && state.bleRx) state.bleRx.writeValueWithoutResponse(new TextEncoder().encode("ESTOP\n")); } catch { /* Page is closing. */ }
    });
  }

  function init() {
    renderDestinations();
    renderMap([]);
    bindEvents();
    setConnection(null, t("offline"), t("connectHint"), "offline");
    updateRouteButtons();
    addLog("SYS", "MASAR interface ready. Physical controller has not been checked yet.");
    if (!window.isSecureContext) {
      $("connection-detail").textContent = state.lang === "ar" ? "يتطلب اتصال البلوتوث HTTPS أو localhost." : "Open this site on HTTPS or localhost to use Bluetooth and USB permissions.";
    }
  }

  init();
})();
