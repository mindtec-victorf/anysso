'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-hard-'));
process.env.ANYSSO_HOME = path.join(root, 'home');
const store = require('../skills/login/scripts/lib/store');
const H = require('../skills/login/scripts/lib/http');
const { startApps } = require('./fixtures/apps');
const CLI = path.join(__dirname, '../skills/login/scripts/anysso.js');

let havePw = true;
try { require('../skills/login/scripts/lib/runtime').playwright(); } catch (_) { havePw = false; }

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
let apps, odd, oddUrl, other;
test.before(async () => {
  apps = await startApps({ latencyMs: 0 });
  other = await listen(http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>elsewhere</p>'); }));
  odd = await listen(http.createServer((req, res) => {
    if (req.url.startsWith('/offsite')) { res.writeHead(302, { location: `http://127.0.0.1:${other.address().port}/landing` }); return res.end(); }
    if (req.url.startsWith('/drip')) { res.writeHead(200); const t = setInterval(() => res.write('x'), 200); res.on('close', () => clearInterval(t)); return; }
    if (req.url.startsWith('/big')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('x'.repeat(2 * 1024 * 1024) + '<span id="me">a</span>'); }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>ok</p>');
  }));
  oddUrl = `http://localhost:${odd.address().port}`;
});
test.after(() => { apps.close(); odd.close(); other.close(); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); });

function cli(args, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ANYSSO_HOME: process.env.ANYSSO_HOME, ...env } });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}
const last = (s) => JSON.parse(s.trim().split('\n').pop());
let n = 0;
function cfg(base, extra = {}, top = {}) {
  const file = path.join(root, `c${++n}.json`);
  fs.writeFileSync(file, JSON.stringify({ ...top, sites: [{ match: new URL(base).host, login: { route: '/auth/test-login?user={user}' }, users: { alice: '1001', bob: '1002' }, ...extra }] }));
  return file;
}
const fresh = () => { process.env.ANYSSO_HOME = fs.mkdtempSync(path.join(root, 'home-')); };

test('session names are distinct and never dot segments', () => {
  assert.notEqual(store.safe('team/1'), store.safe('team_1'));
  assert.doesNotMatch(store.safe('..'), /^\.+$/);
  assert.doesNotMatch(store.safe('.'), /^\.+$/);
});

test('a saved session with a broken meta file is ignored', () => {
  fresh();
  store.saveSession('h:1', 'a', { state: { cookies: [], origins: [] }, sessionStorage: {}, meta: { host: 'h:1' } });
  fs.writeFileSync(path.join(store.sessionDir('h:1', 'a'), 'meta.json'), 'null');
  assert.equal(store.loadSession('h:1', 'a'), null);
});

test('a lock whose holder stopped refreshing it is taken over', async () => {
  fresh();
  const dir = path.join(process.env.ANYSSO_HOME, 'locks');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${store.safe('h:1')}_${store.safe('a')}.lock`);
  fs.writeFileSync(file, `1:${'x'.repeat(8)}`);
  const old = new Date(Date.now() - 120000);
  fs.utimesSync(file, old, old);
  const t0 = Date.now();
  assert.equal(await store.withLock('h:1', 'a', async () => 'ok', { timeoutMs: 5000 }), 'ok');
  assert.ok(Date.now() - t0 < 1000);
});

test('a request stops at a redirect that leaves the given origin', async () => {
  const r = await H.request(oddUrl + '/offsite', { stayOn: new URL(oddUrl).origin });
  assert.equal(r.status, 302);
  assert.equal(r.offOrigin, true);
});

test('a response that never ends fails within the deadline', async () => {
  const t0 = Date.now();
  await assert.rejects(H.request(oddUrl + '/drip', { deadlineMs: 1000 }), (e) => e.reason === 'network_error');
  assert.ok(Date.now() - t0 < 3000);
});

test('a truncated page never says the marker is absent', async () => {
  const r = await H.request(oddUrl + '/big', {});
  assert.equal(r.truncated, true);
  const e = H.evidenceOf(r, new URL(oddUrl).host, { selector: null, loggedInText: /id="me"/, loggedOutText: null, loggedOutSelector: null });
  assert.equal(e.loggedIn, null);
});

test('an unreachable server is a network_error with the host', async () => {
  fresh();
  const dead = 'http://127.0.0.1:9';
  const r = await cli(['login', dead + '/app', '--config', cfg(dead), '--user', 'alice', '--json', '--no-window']);
  const j = last(r.stdout);
  assert.equal(j.reason, 'network_error');
  assert.equal(j.host, '127.0.0.1:9');
});

test('the anonymous probe keeps no credentials or query on disk', { skip: !havePw }, async () => {
  fresh(); await fetch(apps.cookieUrl + '/__admin/reset');
  const u = new URL(apps.cookieUrl + '/app?token=SECRETQ#frag');
  u.username = 'alice'; u.password = 'PASS123';
  const r = await cli(['login', u.href, '--config', cfg(apps.cookieUrl), '--user', 'alice', '--json', '--no-window']);
  assert.equal(r.code, 0, r.stdout);
  const meta = fs.readFileSync(path.join(path.dirname(last(r.stdout).files.state), 'meta.json'), 'utf8');
  assert.doesNotMatch(meta, /PASS123|SECRETQ|frag/);
});

test('an invalid URL is not echoed with its credentials', async () => {
  const r = await cli(['login', 'http://alice:PASS123@[bad/', '--json']);
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.stdout, /PASS123/);
});

test('a login route that redirects off the target origin is refused', { skip: !havePw }, async () => {
  fresh();
  const file = path.join(root, `c${++n}.json`);
  fs.writeFileSync(file, JSON.stringify({ sites: [{ match: new URL(oddUrl).host, login: { route: '/offsite' } }] }));
  const r = await cli(['login', oddUrl + '/app', '--config', file, '--json', '--no-window', '--no-browser']);
  assert.equal(last(r.stdout).reason, 'route_off_origin');
});

test('a trailing dot does not escape the denylist', async () => {
  fresh();
  const file = cfg(apps.cookieUrl, { testOnly: true }, { denylist: ['localhost'] });
  const port = new URL(apps.cookieUrl).port;
  const r = await cli(['login', `http://localhost.:${port}/app`, '--config', file, '--user', 'alice', '--json', '--no-window', '--no-browser']);
  assert.notEqual(last(r.stdout).ok, true);
});

test('an expired cookie session is not served from the cache', { skip: !havePw }, async () => {
  fresh(); await fetch(apps.cookieUrl + '/__admin/reset');
  const file = cfg(apps.cookieUrl);
  const first = last((await cli(['login', apps.cookieUrl + '/app', '--config', file, '--user', 'alice', '--json', '--no-window'])).stdout);
  const metaFile = path.join(path.dirname(first.files.state), 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  meta.expiresAt = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  const again = last((await cli(['login', apps.cookieUrl + '/app', '--config', file, '--user', 'alice', '--json', '--no-window'])).stdout);
  assert.notEqual(again.method, 'cached');
});

test('--verify is applied to a cached session and fails with stage verify_failed', { skip: !havePw }, async () => {
  fresh(); await fetch(apps.cookieUrl + '/__admin/reset');
  const file = cfg(apps.cookieUrl);
  await cli(['login', apps.cookieUrl + '/app', '--config', file, '--user', 'alice', '--json', '--no-window']);
  const r = await cli(['login', apps.cookieUrl + '/app', '--config', file, '--user', 'alice', '--verify', '/signin', '--json', '--no-window', '--no-browser']);
  const j = last(r.stdout);
  assert.equal(r.code, 8);
  assert.equal(j.stage, 'verify_failed');
  assert.equal(j.reason, 'verify_failed');
  assert.ok(j.hints.length > 0);
});

test('one not_logged_in event per failed run', async () => {
  fresh();
  const dead = 'http://127.0.0.1:9';
  const r = await cli(['login', dead + '/app', '--json', '--events', '--no-window', '--no-browser']);
  const lines = r.stdout.trim().split('\n').map(JSON.parse);
  assert.ok(lines.filter((l) => l.stage === 'not_logged_in' && l.ts).length <= 1);
});

test('every command honours --json with one line and an empty stderr', async () => {
  fresh();
  const file = path.join(root, `site-${++n}.json`);
  const cases = [
    ['config', 'check', '--config', cfg(apps.cookieUrl)],
    ['config', 'add', '--site', '{"match":"localhost:9"}', '--file', file, '--yes'],
    ['consent', '--revoke'],
    ['logout', apps.cookieUrl, '--user', 'alice'],
    [],
  ];
  for (const args of cases) {
    const r = await cli([...args, '--json']);
    assert.equal(r.stdout.trim().split('\n').length, 1, `${args.join(' ')}: ${r.stdout}`);
    assert.ok(last(r.stdout).schema, args.join(' '));
    assert.equal(r.stderr, '', args.join(' '));
  }
});

test('a config that is not an object is invalid', async () => {
  const file = path.join(root, 'arr.json');
  fs.writeFileSync(file, '[1,2]');
  const r = await cli(['config', 'check', '--config', file]);
  assert.equal(r.code, 2);
});

test('export validates the format first and fails with the export schema', async () => {
  fresh();
  const bad = last((await cli(['export', 'http://localhost:9/app', '--format', 'xyz', '--json'])).stdout);
  assert.equal(bad.reason, 'invalid_argument');
  const none = last((await cli(['export', 'http://localhost:9/app', '--json'])).stdout);
  assert.equal(none.schema, 'anysso.export/1');
  assert.equal(none.reason, 'no_session');
});

test('logout with --user removes only that user', { skip: !havePw }, async () => {
  fresh(); await fetch(apps.cookieUrl + '/__admin/reset');
  const file = cfg(apps.cookieUrl);
  await cli(['login', apps.cookieUrl + '/app', '--config', file, '--user', 'alice', '--json', '--no-window']);
  await cli(['login', apps.cookieUrl + '/app', '--config', file, '--user', 'bob', '--json', '--no-window']);
  await cli(['logout', apps.cookieUrl, '--user', 'alice']);
  const sessions = last((await cli(['status', '--json'])).stdout).sessions.map((s) => s.account);
  assert.deepEqual(sessions, ['bob']);
});

test('export token returns the bearer a single-page app sends', { skip: !havePw }, async () => {
  fresh(); await fetch(apps.spaUrl + '/__admin/reset');
  await cli(['login', apps.spaUrl + '/app', '--config', cfg(apps.spaUrl), '--user', 'alice', '--json', '--no-window']);
  const r = await cli(['export', apps.spaUrl + '/app', '--user', 'alice', '--format', 'token']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout.trim(), /^[0-9a-f]{32}$/);
});

test('a missing site config is named in the unknown-user message', async () => {
  fresh();
  const r = await cli(['login', 'http://localhost:9/app', '--user', 'alice', '--json', '--no-window'], { HOME: root });
  assert.match(last(r.stdout).message, /no site config/);
});

test('a project file in the working directory is never read', async () => {
  fresh();
  const proj = fs.mkdtempSync(path.join(root, 'repo-'));
  fs.writeFileSync(path.join(proj, '.anysso.json'), JSON.stringify({ sites: [{ match: 'localhost:9', users: { alice: '1' } }] }));
  const r = await new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, 'config', 'check', '--json'], { cwd: proj, env: { ...process.env, HOME: root } });
    let stdout = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.on('close', (code) => resolve({ code, stdout }));
  });
  assert.equal(last(r.stdout).file, null);
  assert.deepEqual(fs.readdirSync(proj), ['.anysso.json']);
});
