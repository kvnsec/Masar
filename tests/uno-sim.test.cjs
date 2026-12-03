'use strict';
// Compiles MASAR_Uno.ino against Arduino stubs and runs every simulated scenario in tests/uno-sim.cpp.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { hasGpp, tmpDir, compile } = require('./helpers.cjs');

if (!hasGpp()) { console.log('SKIP uno-sim: g++ not found.'); process.exit(0); }
const dir = tmpDir('sim');
const exe = path.join(dir, 'uno-sim');
compile([`-I${path.join(__dirname, "arduino-stubs")}`, path.join(__dirname, 'uno-sim.cpp')], exe);
const scenarios = spawnSync(exe, ['list'], { encoding: 'utf8' }).stdout.trim().split('\n');
let failed = 0;
for (const name of scenarios) {
  const run = spawnSync(exe, [name], { encoding: 'utf8' });
  if (run.status === 0) console.log(`  ok   ${name}`);
  else { failed += 1; console.log(`  FAIL ${name}\n${run.stdout}`); }
}
if (failed) { console.error(`${failed} firmware scenario(s) failed.`); process.exit(1); }
console.log(`Uno firmware simulation passed (${scenarios.length} scenarios).`);
