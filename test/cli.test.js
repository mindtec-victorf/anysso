'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { startApps } = require('./fixtures/apps');

const CLI = path.join(__dirname, '../skills/login/scripts/anysso.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-cli-'));
const home = path.join(root, 'home');
let havePw = true;
try { require('../skills/login/scripts/lib/runtime').playwright(); } catch (_) { havePw = false; }

function cli(args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ANYSSO_HOME: home } });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
const last = (s) => JSON.parse(s.trim().split('\n').pop());

let apps, cfg;
test.before(async () => {
  apps = await startApps({ latencyMs: 0 });
  cfg = path.join(root, 'sites.json');
  fs.writeFileSync(cfg, JSON.stringify({ sites: [
    { match: new URL(apps.cookieUrl).host, login: { route: '/auth/test-login?user={user}' }, users: { admin: '1001' } },
    { match: new URL(apps.spaUrl).host, login: { route: '/auth/test-login?user={user}' }, users: { admin: '1001' } },
  ] }));
});
test.after(() => { apps.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('usage errors print a failure line with --json and keep stderr empty', async () => {
  const r = await cli(['login', apps.cookieUrl + '/app', '--user', 'zzz', '--config', cfg, '--title', 'Run the tests', '--json']);
  assert.equal(r.code, 2);
  const j = last(r.stdout);
  assert.equal(j.schema, 'anysso.login/1');
  assert.equal(j.ok, false);
  assert.equal(j.reason, 'unknown_user');
  assert.equal(r.stderr, '');
});

test('login without --title or --no-window is an invalid_argument failure line', async () => {
  for (const extra of [[], ['--title', '  ']]) {
    const r = await cli(['login', apps.cookieUrl + '/app', '--config', cfg, '--user', 'admin', '--json', ...extra]);
    assert.equal(r.code, 2);
    const j = last(r.stdout);
    assert.equal(j.reason, 'invalid_argument');
    assert.match(j.message, /--title/);
  }
});

test('an unknown flag with --json is an invalid_argument failure line', async () => {
  const r = await cli(['login', apps.cookieUrl + '/app', '--bogus', '--json']);
  assert.equal(r.code, 2);
  assert.equal(last(r.stdout).reason, 'invalid_argument');
});

test('without --json a failure is one line on stderr', async () => {
  const r = await cli(['login', apps.cookieUrl + '/app', '--user', 'zzz', '--config', cfg, '--title', 'Run the tests']);
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim().split('\n').length, 1);
});

test('--json success is one line on stdout and nothing on stderr', { skip: !havePw }, async () => {
  const r = await cli(['login', apps.cookieUrl + '/app', '--user', 'admin', '--config', cfg, '--json', '--no-window']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(r.stdout.trim().split('\n').length, 1);
  const j = last(r.stdout);
  assert.equal(j.stage, 'ready');
  assert.ok(fs.existsSync(j.files.state));
});

test('without --json success prints the state path', { skip: !havePw }, async () => {
  const r = await cli(['login', apps.cookieUrl + '/app', '--user', 'admin', '--config', cfg, '--no-window']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.stdout.trim().endsWith('state.json'));
});

test('--verbose restores the human log on stderr', { skip: !havePw }, async () => {
  const r = await cli(['login', apps.cookieUrl + '/app', '--user', 'admin', '--config', cfg, '--json', '--verbose', '--no-window']);
  assert.equal(r.code, 0);
  assert.match(r.stderr, /anysso:/);
});

test('--events prints the run and the result', { skip: !havePw }, async () => {
  const r = await cli(['login', apps.cookieUrl + '/app', '--user', 'admin', '--config', cfg, '--json', '--events', '--no-window']);
  const lines = r.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(lines[0].stage, 'run');
  assert.equal(lines.at(-1).schema, 'anysso.login/1');
});

test('status --json lists the real host', { skip: !havePw }, async () => {
  const r = await cli(['status', '--json']);
  const j = last(r.stdout);
  assert.equal(j.schema, 'anysso.status/1');
  const row = j.sessions.find((s) => s.account === 'admin');
  assert.equal(row.host, new URL(apps.cookieUrl).host);
  assert.equal(row.kind, 'cookie');
  assert.equal(row.user, 'admin');
});

test('export --json returns the cookie header', { skip: !havePw }, async () => {
  const r = await cli(['export', apps.cookieUrl + '/app', '--user', 'admin', '--json']);
  const j = last(r.stdout);
  assert.equal(j.schema, 'anysso.export/1');
  assert.equal(j.format, 'header');
  assert.match(j.value, /acme_sid=/);
});

test('export without a session is no_session', async () => {
  const r = await cli(['export', 'http://localhost:9/app', '--json']);
  assert.equal(r.code, 1);
  assert.equal(last(r.stdout).reason, 'no_session');
});

test('export formats session-storage and init-script', { skip: !havePw }, async () => {
  await cli(['login', apps.spaUrl + '/app', '--user', 'admin', '--config', cfg, '--json', '--no-window']);
  const ss = await cli(['export', apps.spaUrl + '/app', '--user', 'admin', '--format', 'session-storage']);
  assert.ok(JSON.parse(ss.stdout)[new URL(apps.spaUrl).origin].profile);
  const init = await cli(['export', apps.spaUrl + '/app', '--user', 'admin', '--format', 'init-script']);
  assert.match(init.stdout, /__anysso_seeded/);
  const cookies = await cli(['export', apps.spaUrl + '/app', '--user', 'admin', '--format', 'cookies']);
  assert.ok(Array.isArray(JSON.parse(cookies.stdout)));
});

test('doctor --json reports named checks', async () => {
  const j = last((await cli(['doctor', '--json'])).stdout);
  assert.equal(j.schema, 'anysso.doctor/1');
  assert.ok(j.checks.some((c) => c.name === 'node'));
});
