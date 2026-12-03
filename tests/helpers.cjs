'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function hasGpp() { return spawnSync('g++', ['--version'], { stdio: 'ignore' }).status === 0; }
function tmpDir(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `masar-${name}-`)); }
function compile(args, output) {
  const result = spawnSync('g++', ['-std=c++17', '-Wall', '-Wextra', ...args, '-o', output], { encoding: 'utf8' });
  if (result.status !== 0) { process.stderr.write(result.stdout + result.stderr); throw new Error('g++ failed'); }
}
module.exports = { hasGpp, tmpDir, compile };
