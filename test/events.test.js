'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEvents, runFile } = require('../skills/login/scripts/lib/events');

test('createEvents writes one JSON line per event and starts the file empty', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-ev-'));
  const file = path.join(dir, 'runs', 'h.ndjson');
  const ev = createEvents({ file, stdout: false, version: '1.0.0' });
  const out = ev.emit('window_open', true, { pid: 1 });
  assert.equal(out.stage, 'window_open');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].ok, true);
  assert.equal(lines[0].pid, 1);
  assert.ok(!Number.isNaN(Date.parse(lines[0].ts)) && lines[0].ts.endsWith('Z'));
  createEvents({ file, stdout: false, version: '1.0.0' });
  assert.equal(fs.readFileSync(file, 'utf8'), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('events carry durationMs and the run event carries version', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-ev-'));
  const file = path.join(dir, 'runs', 'h.ndjson');
  const ev = createEvents({ file, stdout: false, version: '1.0.0' });
  ev.emit('run', true, { host: 'h' });
  ev.emit('strategy', false, { name: 'saved' });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(lines[0].version, '1.0.0');
  assert.equal(lines[1].version, undefined);
  assert.equal(typeof lines[1].durationMs, 'number');
  assert.ok(lines[1].durationMs >= 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runFile names the events file after host and account', () => {
  assert.equal(runFile('/h', 'a.b:8080', 'x y'), path.join('/h', 'runs', 'a%2Eb%3A8080_x%20y.ndjson'));
});
