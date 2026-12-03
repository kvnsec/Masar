'use strict';
// Every key used by index.html or app.js must exist in BOTH languages; both languages must have identical key sets.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const TEXT = require('../i18n.js');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(root, 'app.js'), 'utf8');

const en = new Set(Object.keys(TEXT.en));
const ar = new Set(Object.keys(TEXT.ar));
assert.deepEqual([...en].filter((k) => !ar.has(k)), [], 'keys missing in Arabic');
assert.deepEqual([...ar].filter((k) => !en.has(k)), [], 'keys missing in English');

const htmlKeys = [...html.matchAll(/data-i18n(?:-aria)?="([^"]+)"/g)].map((m) => m[1]);
const appKeys = [...app.matchAll(/\bt\("([A-Za-z0-9_]+)"\)/g)].map((m) => m[1]);
for (const key of new Set([...htmlKeys, ...appKeys])) assert.ok(en.has(key), `missing translation key: ${key}`);
for (const [lang, table] of Object.entries(TEXT)) {
  for (const [key, value] of Object.entries(table)) assert.ok(typeof value === 'string' && value.trim(), `${lang}.${key} is empty`);
}
console.log(`i18n tests passed (${en.size} keys, ${new Set(htmlKeys).size + new Set(appKeys).size} used).`);
