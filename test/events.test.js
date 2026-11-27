'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EXIT, StageError, createEvents, runFile } = require('../skills/login/scripts/lib/events');

test('EXIT maps every stage to its exit code', () => {
  assert.deepEqual({ ...EXIT }, {
    ok: 0, not_logged_in: 1, error: 1, usage: 2, missing_dependency: 3, needs_browser: 4,
    window_failed: 5, window_closed_by_user: 6, timeout: 7, verify_failed: 8, needs_wsl_mirrored: 9,
  });
  assert.ok(Object.isFrozen(EXIT));
});

test('StageError carries the stage, its data and the exit code (unknown stage -> 1)', () => {
  const e = new StageError('timeout', 'x', { waited: 5 });
  assert.equal(e.exitCode, 7);
  assert.equal(e.stage, 'timeout');
  assert.deepEqual(e.data, { waited: 5 });
  assert.equal(new StageError('nope', 'y').exitCode, 1);
});

test('createEvents writes one JSON line per event and starts the file empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-ev-'));
  const file = path.join(dir, 'runs', 'h.ndjson');
  const ev = createEvents({ file, stdout: false });
  const out = ev.emit('window_open', true, { pid: 1 });
  assert.equal(out.stage, 'window_open');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].ok, true);
  assert.equal(lines[0].pid, 1);
  assert.ok(!Number.isNaN(Date.parse(lines[0].ts)) && lines[0].ts.endsWith('Z'));
  createEvents({ file, stdout: false });
  assert.equal(fs.readFileSync(file, 'utf8'), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runFile names the events file after host and account', () => {
  assert.equal(runFile('/h', 'a.b:8080', 'x y'), path.join('/h', 'runs', 'a.b_8080_x_y.ndjson'));
});
