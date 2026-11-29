'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { CookieJar, request, evidenceOf, anonymousOf } = require('../skills/login/scripts/lib/http');

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));

let base, server;
test.before(async () => {
  server = await listen(http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/login-route') { res.writeHead(302, { location: '/app', 'set-cookie': ['sid=abc; Path=/; HttpOnly', 'gone=1; Max-Age=0; Path=/'] }); return res.end(); }
    if (url.pathname === '/app') {
      if (/sid=abc/.test(req.headers.cookie || '')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<span id="me">alice</span>'); }
      res.writeHead(302, { location: '/signin' }); return res.end();
    }
    if (url.pathname === '/big') { res.writeHead(200); return res.end('x'.repeat(3 * 1024 * 1024)); }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<form><input type="password"></form>');
  }));
  base = `http://localhost:${server.address().port}`;
});
test.after(() => server.close());

test('redirect chain stores cookies and reports the final url', async () => {
  const jar = new CookieJar();
  const r = await request(base + '/login-route', { jar });
  assert.equal(r.status, 200);
  assert.equal(new URL(r.url).pathname, '/app');
  assert.equal(r.setCookie, true);
  assert.deepEqual(r.trail.map((u) => new URL(u).pathname), ['/login-route', '/app']);
  assert.equal(jar.header(base + '/app'), 'sid=abc');
});

test('cookie path, expiry and secure flags are honoured', () => {
  const jar = new CookieJar();
  jar.store(['a=1; Path=/api', 'b=2; Max-Age=0', 'c=3; Secure', 'd=4; Domain=acme.test; Path=/'], 'http://app.acme.test/');
  assert.equal(jar.header('http://app.acme.test/'), 'd=4');
  assert.equal(jar.header('http://app.acme.test/api/x'), 'a=1; d=4');
  assert.equal(jar.header('https://app.acme.test/'), 'c=3; d=4');
  assert.equal(jar.header('http://other.acme.test/'), 'd=4');
  const listed = jar.list().find((c) => c.name === 'd');
  assert.deepEqual(listed, { name: 'd', value: '4', domain: '.acme.test', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' });
});

test('a jar starts from Playwright cookies', () => {
  const jar = new CookieJar([{ name: 'sid', value: 'abc', domain: 'localhost', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }]);
  assert.equal(jar.header('http://localhost:1/app'), 'sid=abc');
});

test('body is capped at 1 MiB', async () => {
  const r = await request(base + '/big', {});
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 1024 * 1024);
});

test('anonymousOf reports where a visitor without a session lands', async () => {
  const a = await anonymousOf(base + '/app', {});
  assert.equal(new URL(a.url).pathname, '/signin');
  assert.equal(a.status, 200);
});

test('evidenceOf finds password fields and simple markers', () => {
  const none = { selector: null, loggedInText: null, loggedOutText: null, loggedOutSelector: null };
  const page = (body) => ({ status: 200, url: 'http://localhost:1/app', body });
  const e = evidenceOf(page('<span id="me">alice</span>'), 'localhost:1', { ...none, selector: '#me' });
  assert.equal(e.loggedIn, true);
  assert.equal(e.hasPassword, false);
  assert.equal(e.targetHost, 'localhost:1');
  assert.equal(evidenceOf(page('<p>x</p>'), 'localhost:1', { ...none, selector: '#me' }).loggedIn, null);
  assert.equal(evidenceOf(page('<p>x</p>'), 'localhost:1', { ...none, selector: '#me' }).markerDeclared, true);
  assert.equal(evidenceOf(page('<p>x</p>'), 'localhost:1', { ...none, loggedInText: /Sign out/ }).loggedIn, false);
  assert.equal(evidenceOf(page('<p>x</p>'), 'localhost:1', none).markerDeclared, false);
  assert.equal(evidenceOf(page('<nav class="top user-menu">'), 'localhost:1', { ...none, selector: '.user-menu' }).loggedIn, true);
  assert.equal(evidenceOf(page('<p>x</p>'), 'localhost:1', { ...none, selector: 'nav > a' }).loggedIn, null);
  assert.equal(evidenceOf(page('<input type=password>'), 'localhost:1', none).hasPassword, true);
  assert.equal(evidenceOf(page('Session expired'), 'localhost:1', { ...none, loggedOutText: /Session expired/ }).loggedOut, true);
});

const haveOpenssl = spawnSync('openssl', ['version']).status === 0;
test('insecure is scoped to the target host', { skip: !haveOpenssl }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-tls-'));
  const key = path.join(dir, 'k.pem'), cert = path.join(dir, 'c.pem');
  spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost']);
  const tls = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  const b = await listen(https.createServer(tls, (req, res) => { res.writeHead(200); res.end('b'); }));
  const a = await listen(https.createServer(tls, (req, res) => { res.writeHead(302, { location: `https://localhost:${b.address().port}/` }); res.end(); }));
  const direct = await request(`https://localhost:${b.address().port}/`, { insecure: true });
  assert.equal(direct.status, 200);
  await assert.rejects(request(`https://localhost:${a.address().port}/`, { insecure: true }), /certificate/i);
  a.close(); b.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
