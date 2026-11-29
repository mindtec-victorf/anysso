'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-login-'));
process.env.ANYSSO_HOME = path.join(root, 'home-0');
const { startApps } = require('./fixtures/apps');
const { playwright } = require('../skills/login/scripts/lib/runtime');
const { login } = require('../skills/login/scripts/lib/login');

let havePw = true;
try { playwright(); } catch (_) { havePw = false; }
let apps, n = 0;
test.before(async () => { apps = await startApps({ latencyMs: 0 }); });
test.after(() => { apps.close(); fs.rmSync(root, { recursive: true, force: true }); });

const admin = (base, p) => fetch(base + '/__admin/' + p).then((r) => r.json());
function freshHome() { process.env.ANYSSO_HOME = path.join(root, 'home-' + ++n); }
function cfgFor(base, extra = {}) {
  const file = path.join(root, `cfg-${++n}.json`);
  fs.writeFileSync(file, JSON.stringify({ sites: [{ match: new URL(base).host, login: { route: '/auth/test-login?user={user}' }, users: { admin: '1001', viewer: '1002', ghost: '9999' }, ...extra }] }));
  return file;
}
const at = (base, p = '/app') => new URL(base + p);
async function countLaunches(fn) {
  const chromium = playwright().chromium;
  const launch = chromium.launch;
  let launches = 0;
  chromium.launch = (...a) => { launches++; return launch.apply(chromium, a); };
  try { await fn(); } finally { chromium.launch = launch; }
  return launches;
}
const cookieUser = async (base, r) => {
  const cookies = JSON.parse(fs.readFileSync(r.files.cookies, 'utf8'));
  const res = await fetch(base + '/api/me', { headers: { cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; ') } });
  return res.status === 200 ? (await res.json()).name : null;
};

test('cookie route login happens over HTTP without a browser', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  const cfg = cfgFor(apps.cookieUrl);
  let r;
  const launches = await countLaunches(async () => { r = await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true }); });
  assert.equal(launches, 0);
  assert.equal(r.ok, true);
  assert.equal(r.method, 'route');
  assert.equal(r.probe, 'http');
  assert.equal(r.kind, 'cookie');
  assert.equal(r.account, 'admin');
  assert.equal(r.user, 'admin');
  assert.equal(await cookieUser(apps.cookieUrl, r), 'alice');
});

test('second call within ttl is cached', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  const cfg = cfgFor(apps.cookieUrl);
  await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  const r = await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  assert.equal(r.method, 'cached');
});

test('ttl 0 revalidates over HTTP', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  const cfg = cfgFor(apps.cookieUrl, { ttl: 0 });
  await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  const r = await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  assert.equal(r.method, 'saved');
  assert.equal(r.probe, 'http');
  assert.equal((await admin(apps.cookieUrl, 'reset')).hits['cookie /auth/test-login'], 1);
});

test('user isolation', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  const cfg = cfgFor(apps.cookieUrl);
  const a = await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  const v = await login(at(apps.cookieUrl), { user: 'viewer', configFile: cfg, noWindow: true });
  assert.notEqual(a.files.state, v.files.state);
  assert.equal(v.user, 'viewer');
  assert.equal(v.method, 'route');
  assert.equal(await cookieUser(apps.cookieUrl, v), 'bob');
  const again = await login(at(apps.cookieUrl), { user: 'admin', account: 'viewer', configFile: cfg, noWindow: true });
  assert.notEqual(again.method, 'cached');
  assert.equal(await cookieUser(apps.cookieUrl, again), 'alice');
});

test('revoked session falls back to the route', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  const cfg = cfgFor(apps.cookieUrl, { ttl: 0 });
  await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  await admin(apps.cookieUrl, 'revoke');
  const r = await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  assert.equal(r.method, 'route');
  assert.equal(await cookieUser(apps.cookieUrl, r), 'alice');
});

test('marker catches error page', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  const cfg = cfgFor(apps.cookieUrl, { ttl: 0, loggedIn: '#me' });
  await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  await admin(apps.cookieUrl, 'revoke');
  await admin(apps.cookieUrl, 'expired?mode=error');
  const r = await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
  assert.equal(r.method, 'route');
  assert.equal(await cookieUser(apps.cookieUrl, r), 'alice');
  await admin(apps.cookieUrl, 'reset');
});

for (const [name, extra] of [['complex selector', { loggedIn: 'nav #me' }], ['configured check', { check: '/api/me' }]]) {
  test(`${name} catches an error page on the same URL`, { skip: !havePw }, async () => {
    freshHome(); await admin(apps.cookieUrl, 'reset');
    const cfg = cfgFor(apps.cookieUrl, { ttl: 0, ...extra });
    await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
    await admin(apps.cookieUrl, 'revoke');
    await admin(apps.cookieUrl, 'expired?mode=error');
    const r = await login(at(apps.cookieUrl), { user: 'admin', configFile: cfg, noWindow: true });
    assert.equal(r.method, 'route');
    assert.equal(await cookieUser(apps.cookieUrl, r), 'alice');
    await admin(apps.cookieUrl, 'reset');
  });
}

test('an id marker does not block a JavaScript login route', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.spaUrl, 'reset');
  const r = await login(at(apps.spaUrl), { user: 'admin', configFile: cfgFor(apps.spaUrl, { loggedIn: '#role' }), noWindow: true });
  assert.equal(r.kind, 'storage');
  assert.equal(r.method, 'route');
});

test('a test user never falls back to the browser session', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  const events = [];
  await login(at(apps.cookieUrl), { user: 'ghost', configFile: cfgFor(apps.cookieUrl), noWindow: true, emit: (stage, ok, data) => events.push({ stage, ...data }) }).catch(() => null);
  assert.equal(events.filter((e) => e.name === 'browser_cookies').length, 0);
});

test('a login proven only by the anonymous difference suggests loggedIn', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  const r = await login(at(apps.cookieUrl), { user: 'admin', configFile: cfgFor(apps.cookieUrl), noWindow: true });
  assert.ok(r.hints.some((h) => /loggedIn/.test(h) && /config add/.test(h)), JSON.stringify(r.hints));
});

test('SPA login is kind storage with init script and learned check', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.spaUrl, 'reset');
  const r = await login(at(apps.spaUrl), { user: 'admin', configFile: cfgFor(apps.spaUrl), noWindow: true });
  assert.equal(r.kind, 'storage');
  assert.equal(r.probe, 'browser');
  assert.ok(fs.readFileSync(r.files.initScript, 'utf8').includes('profile'));
  const meta = JSON.parse(fs.readFileSync(path.join(path.dirname(r.files.state), 'meta.json'), 'utf8'));
  assert.ok(meta.check.url.endsWith('/api/me'));
});

test('SPA revalidation uses the learned check without a browser', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.spaUrl, 'reset');
  const cfg = cfgFor(apps.spaUrl, { ttl: 0 });
  await login(at(apps.spaUrl), { user: 'admin', configFile: cfg, noWindow: true });
  let r;
  const launches = await countLaunches(async () => { r = await login(at(apps.spaUrl), { user: 'admin', configFile: cfg, noWindow: true }); });
  assert.equal(launches, 0);
  assert.equal(r.method, 'saved');
  assert.equal(r.probe, 'http');
  assert.equal(r.kind, 'storage');
});

test('SPA with a revoked token logs in again', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.spaUrl, 'reset');
  const cfg = cfgFor(apps.spaUrl, { ttl: 0 });
  await login(at(apps.spaUrl), { user: 'admin', configFile: cfg, noWindow: true });
  await admin(apps.spaUrl, 'revoke');
  const r = await login(at(apps.spaUrl), { user: 'admin', configFile: cfg, noWindow: true });
  assert.equal(r.method, 'route');
});

test('unknown user fails before any network', async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  await assert.rejects(login(at(apps.cookieUrl), { user: 'zzz', configFile: cfgFor(apps.cookieUrl), noWindow: true }), (e) => e.reason === 'unknown_user' && e.exitCode === 2);
  assert.deepEqual((await admin(apps.cookieUrl, 'reset')).hits, {});
});

test('route to a missing user reports route_landed_on_login without a browser', { skip: !havePw }, async () => {
  freshHome(); await admin(apps.cookieUrl, 'reset');
  let err;
  const launches = await countLaunches(async () => {
    err = await login(at(apps.cookieUrl), { user: 'ghost', configFile: cfgFor(apps.cookieUrl), noWindow: true }).catch((e) => e);
  });
  assert.equal(launches, 0);
  assert.equal(err.reason, 'route_landed_on_login');
  assert.equal(err.exitCode, 1);
  assert.equal(err.data.landed, new URL(apps.cookieUrl).host + '/signin');
  assert.match(err.data.hints[0], /9999/);
});

test('a missing config file is a usage failure', async () => {
  await assert.rejects(login(at(apps.cookieUrl), { configFile: path.join(root, 'nope.json'), noWindow: true }), (e) => e.reason === 'config_not_found' && e.exitCode === 2);
});

test('no session, no route and no window is no_session', { skip: !havePw }, async () => {
  freshHome();
  const file = path.join(root, 'noroute.json');
  fs.writeFileSync(file, JSON.stringify({ sites: [{ match: new URL(apps.cookieUrl).host }] }));
  await assert.rejects(login(at(apps.cookieUrl), { configFile: file, noWindow: true, noBrowser: true }), (e) => e.reason === 'no_session' && e.exitCode === 1);
});
