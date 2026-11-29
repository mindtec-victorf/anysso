'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.ANYSSO_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-browser-'));
const { startApps } = require('./fixtures/apps');
const { playwright } = require('../skills/login/scripts/lib/runtime');
const { BrowserSession } = require('../skills/login/scripts/lib/browser');

let havePw = true;
try { playwright(); } catch (_) { havePw = false; }
const none = { selector: null, loggedInText: null, loggedOutText: null, loggedOutSelector: null };
let apps;
test.before(async () => { apps = await startApps({ latencyMs: 0 }); });
test.after(() => apps.close());
const reset = (url) => fetch(url + '/__admin/reset').then((r) => r.json());

test('one Chromium serves several probes', { skip: !havePw }, async () => {
  const chromium = playwright().chromium;
  const launch = chromium.launch;
  let launches = 0;
  chromium.launch = (...a) => { launches++; return launch.apply(chromium, a); };
  try {
    const s = new BrowserSession({ insecure: true });
    await s.probe(apps.cookieUrl + '/app', { markers: none });
    await s.probe(apps.cookieUrl + '/app', { markers: none });
    await s.close();
  } finally {
    chromium.launch = launch;
  }
  assert.equal(launches, 1);
});

test('SPA route login yields localStorage, sessionStorage and a learned check', { skip: !havePw }, async () => {
  await reset(apps.spaUrl);
  const s = new BrowserSession({ insecure: true });
  const p = await s.probe(apps.spaUrl + '/app', { visitFirst: apps.spaUrl + '/auth/test-login?user=1001', markers: none, learn: true });
  await s.close();
  assert.equal(p.verdict.state, 'logged');
  const origin = new URL(apps.spaUrl).origin;
  assert.ok(p.sessionStorage[origin].profile);
  assert.equal(p.sessionStorage[origin].__anysso_seeded, undefined);
  assert.ok(p.state.origins.find((o) => o.origin === origin).localStorage.some((e) => e.name === 'token'));
  assert.equal(new URL(p.check.url).pathname, '/api/me');
  assert.equal(p.check.auth, 'bearer');
  assert.match(p.check.header, /^Bearer \S+$/);
  assert.equal(p.landed, new URL(apps.spaUrl).host + '/app');
});

test('a seeded sessionStorage reaches the SPA', { skip: !havePw }, async () => {
  await reset(apps.spaUrl);
  const s = new BrowserSession({ insecure: true });
  const first = await s.probe(apps.spaUrl + '/app', { visitFirst: apps.spaUrl + '/auth/test-login?user=1001', markers: none, learn: true });
  const again = await s.probe(apps.spaUrl + '/app', { state: first.state, sessionStorage: first.sessionStorage, markers: { ...none, selector: '#role' } });
  await s.close();
  assert.equal(again.verdict.state, 'logged');
  assert.ok(again.sessionStorage[new URL(apps.spaUrl).origin].profile);
});

test('images, fonts and media are not downloaded', { skip: !havePw }, async () => {
  await reset(apps.cookieUrl);
  const s = new BrowserSession({ insecure: true });
  await s.probe(apps.cookieUrl + '/app', { visitFirst: apps.cookieUrl + '/auth/test-login?user=1001', markers: none });
  await s.close();
  const hits = (await reset(apps.cookieUrl)).hits;
  assert.equal(hits['cookie /img/logo.png'] || 0, 0);
});

test('a probe of a signed-in server page finishes in under 1.5 s', { skip: !havePw }, async () => {
  await reset(apps.cookieUrl);
  const s = new BrowserSession({ insecure: true });
  const first = await s.probe(apps.cookieUrl + '/app', { visitFirst: apps.cookieUrl + '/auth/test-login?user=1001', markers: none });
  const t0 = Date.now();
  const p = await s.probe(apps.cookieUrl + '/app', { state: first.state, markers: { ...none, selector: '#me' } });
  const elapsed = Date.now() - t0;
  await s.close();
  assert.equal(p.verdict.state, 'logged');
  assert.ok(elapsed < 1500, `${elapsed} ms`);
});

test('a probe without a session lands on the sign-in page', { skip: !havePw }, async () => {
  const s = new BrowserSession({ insecure: true });
  const p = await s.probe(apps.cookieUrl + '/app', { markers: none });
  await s.close();
  assert.equal(p.verdict.state, 'login');
  assert.equal(p.landed, new URL(apps.cookieUrl).host + '/signin');
});

const { spawnSync } = require('child_process');
const https = require('https');
const haveOpenssl = spawnSync('openssl', ['version']).status === 0;
test('insecure applies to the target host only in the browser', { skip: !havePw || !haveOpenssl }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-tls-'));
  const key = path.join(dir, 'k.pem'), cert = path.join(dir, 'c.pem');
  spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost']);
  const tls = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv)));
  const idp = await listen(https.createServer(tls, (req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<span id="me">idp</span>'); }));
  const app = await listen(https.createServer(tls, (req, res) => {
    if (req.url === '/go') { res.writeHead(302, { location: `https://localhost:${idp.address().port}/` }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('<span id="me">app</span>');
  }));
  const idpPort = idp.address().port;
  const s = new BrowserSession({ insecure: true });
  const own = await s.probe(`https://localhost:${app.address().port}/app`, { markers: { ...none, selector: '#me' } });
  const away = await s.probe(`https://localhost:${app.address().port}/go`, { markers: { ...none, selector: '#me' } });
  await s.close();
  app.close(); idp.close();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(own.verdict.state, 'logged');
  assert.notEqual(away.landed, `localhost:${idpPort}/`);
  assert.notEqual(away.verdict.state, 'logged');
});
