'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SCHEMA, EXIT, REASONS, AnyssoError, success, failure } = require('../skills/login/scripts/lib/contract');

const fields = {
  method: 'route', kind: 'cookie', probe: 'http', host: 'app.acme.com', origin: 'https://app.acme.com',
  account: 'alice', user: 'alice', validatedAt: '2026-01-01T00:00:00.000Z', expiresAt: null,
  files: { state: 's', cookies: 'c', sessionStorage: 'ss', initScript: 'i' }, landed: '/app', trail: [], hints: [], events: 'e',
};

test('schemas are versioned per command', () => {
  assert.deepEqual({ ...SCHEMA }, {
    login: 'anysso.login/1', status: 'anysso.status/1', doctor: 'anysso.doctor/1', export: 'anysso.export/1',
    config: 'anysso.config/1', consent: 'anysso.consent/1', logout: 'anysso.logout/1', help: 'anysso.help/1',
  });
});

test('success carries schema, stage ready and every contract field', () => {
  const r = success(fields);
  assert.equal(r.schema, 'anysso.login/1');
  assert.equal(r.ok, true);
  assert.equal(r.stage, 'ready');
  assert.deepEqual(Object.keys(r.files), ['state', 'cookies', 'sessionStorage', 'initScript']);
  for (const k of Object.keys(fields)) assert.ok(k in r, k);
});

test('failure requires a known reason', () => {
  assert.throws(() => failure({ stage: 'error', reason: 'made_up', message: 'm' }));
  const r = failure({ stage: 'usage', reason: 'unknown_user', message: 'm', host: 'h' });
  assert.equal(r.ok, false);
  assert.equal(r.schema, 'anysso.login/1');
  assert.equal(r.reason, 'unknown_user');
  assert.deepEqual(r.hints, []);
});

test('AnyssoError maps stage to exit code and keeps reason and data', () => {
  assert.equal(new AnyssoError('usage', 'invalid_argument', 'x').exitCode, 2);
  assert.equal(new AnyssoError('verify_failed', 'verify_failed', 'x').exitCode, 8);
  const e = new AnyssoError('timeout', 'timeout', 'late', { waited: 5 });
  assert.equal(e.exitCode, 7);
  assert.equal(e.reason, 'timeout');
  assert.deepEqual(e.data, { waited: 5 });
  assert.equal(new AnyssoError('nope', 'unexpected', 'y').exitCode, 1);
});

test('EXIT and REASONS are frozen', () => {
  assert.equal(EXIT.needs_wsl_mirrored, 9);
  assert.ok(Object.isFrozen(EXIT));
  assert.ok(Object.isFrozen(REASONS));
  assert.ok(REASONS.has('route_landed_on_login'));
});
