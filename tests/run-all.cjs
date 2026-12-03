'use strict';
// Runs every *.test.cjs in this folder. `node tests/run-all.cjs`  (or `npm test`)
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const only = process.argv.slice(2);
const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.cjs') && !f.startsWith('e2e') && (!only.length || only.some((o) => f.includes(o)))).sort();
let failed = 0;
for (const file of files) {
  console.log(`\n▶ ${file}`);
  const run = spawnSync(process.execPath, [path.join(__dirname, file)], { stdio: 'inherit' });
  if (run.status !== 0) failed += 1;
}
if (failed) { console.error(`\n${failed} test file(s) failed.`); process.exit(1); }
console.log('\nAll tests passed.');
