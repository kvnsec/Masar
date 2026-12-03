'use strict';
// Compile-checks the ESP32 bridge sketch against minimal BLE stubs (catches typos and type errors; it is not a simulator).
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { hasGpp, tmpDir, compile } = require('./helpers.cjs');
if (!hasGpp()) { console.log('SKIP esp32-syntax: g++ not found.'); process.exit(0); }
const dir = tmpDir('esp');
const exe = path.join(dir, 'esp32');
compile([`-I${path.join(__dirname, 'esp32-stubs')}`, path.join(__dirname, 'esp32-syntax.cpp')], exe);
if (spawnSync(exe).status !== 0) { console.error('ESP32 stub run failed'); process.exit(1); }
console.log('ESP32 bridge sketch compiles against stubs.');
