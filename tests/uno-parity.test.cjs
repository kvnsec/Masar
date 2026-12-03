'use strict';
// Compiles the REAL dijkstra() out of MASAR_Uno.ino and checks it returns exactly the same path as core.js
// for every start/end pair under 300 random sets of blocked edges.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { hasGpp, tmpDir, compile } = require('./helpers.cjs');
const { shortestPath, edgeKey, NODES } = require('../core.js');

if (!hasGpp()) { console.log('SKIP uno-parity: g++ not found.'); process.exit(0); }

const ino = fs.readFileSync(path.join(__dirname, '..', 'firmware', 'MASAR_Uno', 'MASAR_Uno.ino'), 'utf8');
const start = ino.indexOf('static int dijkstra(');
const end = ino.indexOf('\n}\n', start);
assert.ok(start >= 0 && end > start, 'dijkstra() not found in the Uno sketch');
const fn = ino.slice(start, end + 3);

const dir = tmpDir('parity');
fs.writeFileSync(path.join(dir, 'parity.cpp'), `
#include <cstdint>
#include <cstdio>
static bool blocked[15][15];
${fn}
int main() {
  int a, b, nBlocked;
  while (scanf("%d", &nBlocked) == 1) {
    for (int i = 0; i < 15; i++) for (int j = 0; j < 15; j++) blocked[i][j] = false;
    for (int i = 0; i < nBlocked; i++) { scanf("%d %d", &a, &b); blocked[a][b] = blocked[b][a] = true; }
    for (int s = 0; s < 15; s++) for (int d = 0; d < 15; d++) {
      uint8_t out[16];
      int n = dijkstra((uint8_t)s, (uint8_t)d, out, 16);
      if (n == 0) { printf("null\\n"); continue; }
      for (int i = 0; i < n; i++) printf(i ? ",%d" : "%d", out[i]);
      printf("\\n");
    }
  }
}`);
compile([path.join(dir, 'parity.cpp')], path.join(dir, 'parity'));

const edges = [];
for (const n of NODES) { if (n.col < 4) edges.push([n.index, n.index + 1]); if (n.row < 2) edges.push([n.index, n.index + 5]); }
let seed = 12345;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const cases = [];
for (let i = 0; i < 300; i += 1) {
  const p = i === 0 ? 0 : rand() * 0.5;
  cases.push(edges.filter(() => rand() < p));
}
const input = cases.map((set) => `${set.length} ${set.map((e) => e.join(' ')).join(' ')}`).join('\n') + '\n';
const run = spawnSync(path.join(dir, 'parity'), { input, encoding: 'utf8' });
assert.equal(run.status, 0);
const lines = run.stdout.trim().split('\n');
assert.equal(lines.length, cases.length * 225);

let k = 0, compared = 0;
for (const set of cases) {
  const keys = new Set(set.map(([a, b]) => edgeKey(a, b)));
  for (let s = 0; s < 15; s += 1) for (let d = 0; d < 15; d += 1) {
    const js = shortestPath(s, d, (a, b) => keys.has(edgeKey(a, b)));
    assert.equal(lines[k], js ? js.join(',') : 'null', `mismatch for ${s}->${d} with blocked [${set.map((e) => e.join('-'))}]`);
    k += 1; compared += 1;
  }
}
console.log(`Uno/JS planner parity passed (${compared} routes compared).`);
