'use strict';
// Planner and destination-resolver tests for core.js (the same module the website loads).
const assert = require('node:assert/strict');
const { NODES, BAYS, edgeKey, pathCost, shortestPath, resolveBay, normalise } = require('../core.js');

const blockedBy = (set) => (a, b) => set.has(edgeKey(a, b));

// ---- planner ----
const bayNodes = BAYS.map((b) => b.node);
for (const from of bayNodes) {
  for (const to of bayNodes) {
    const route = shortestPath(from, to);
    assert.ok(route, `route ${from}->${to}`);
    assert.equal(route[0], from);
    assert.equal(route.at(-1), to);
    for (let i = 1; i < route.length; i += 1) {
      const a = NODES[route[i - 1]], b = NODES[route[i]];
      assert.equal(Math.abs(a.row - b.row) + Math.abs(a.col - b.col), 1, 'adjacent nodes only');
    }
  }
}
assert.equal(pathCost(shortestPath(0, 14)), 4 * 100 + 2 * 80, 'corner to corner cost');
assert.deepEqual(shortestPath(7, 7), [7]);
assert.equal(shortestPath(-1, 3), null);
assert.equal(shortestPath(0, 99), null);

// Every bay reached from Bay 1 has a detour when its first-choice route is blocked.
for (const to of bayNodes.slice(1)) {
  const base = shortestPath(0, to);
  let found = false;
  for (let i = 0; i < base.length - 1 && !found; i += 1) {
    const set = new Set([edgeKey(base[i], base[i + 1])]);
    const alt = shortestPath(0, to, blockedBy(set));
    if (alt && alt.join() !== base.join()) {
      assert.ok(pathCost(alt) >= pathCost(base));
      for (let j = 1; j < alt.length; j += 1) assert.ok(!set.has(edgeKey(alt[j - 1], alt[j])), 'detour avoids blocked edge');
      found = true;
    }
  }
  assert.ok(found, `detour exists for node ${to}`);
}

// A full cut between columns 1 and 2 isolates the far side.
const cut = new Set([1, 6, 11].map((n) => edgeKey(n, n + 1)));
assert.equal(shortestPath(0, 4, blockedBy(cut)), null);
assert.ok(shortestPath(0, 1, blockedBy(cut)));

// Blocked sets passed in are independent (no hidden shared state).
assert.deepEqual(shortestPath(0, 2, blockedBy(new Set([edgeKey(0, 1)]))).slice(0, 2), [0, 5]);
assert.deepEqual(shortestPath(0, 2), [0, 1, 2]);

// ---- resolver ----
const num = (text) => resolveBay(text)?.number ?? null;
assert.equal(num('Bay 2'), 2);
assert.equal(num('2'), 2);
assert.equal(num('stop six'), 6);
assert.equal(num('the clinic please'), 2);
assert.equal(num('Main Gate'), 1);          // longest alias wins over "gate"
assert.equal(num('south exit'), 6);
assert.equal(num('prayer room'), 5);
assert.equal(num('hospital'), 2);
assert.equal(num('bay 7'), null);
assert.equal(num(''), null);
assert.equal(num('banana'), null);
assert.equal(num('exit near the gate'), null, 'ambiguous phrases are rejected, not guessed');
// Arabic, including digits, diacritics and letter variants
assert.equal(num('العيادة'), 2);
assert.equal(num('العِيادَة'), 2, 'diacritics ignored');
assert.equal(num('موقف ٢'), 2, 'Arabic-Indic digits');
assert.equal(num('۴'), 4, 'Persian digits');
assert.equal(num('الحديقه'), 3, 'ta marbuta / ha variant');
assert.equal(num('أربعة'), 4);
assert.equal(num('اربعة'), 4);
assert.equal(num('المخرج الجنوبي'), 6);
assert.equal(num('المصلّى'), 5);
assert.equal(normalise('  Héllo،  ٣ '), 'héllo 3');

console.log('core.js tests passed.');
