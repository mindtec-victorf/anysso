'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-aw-'));
process.env.ANYSSO_HOME = home;
process.env.ANYSSO_PORT_WAIT_MS = '500';
process.env.FAKE_BROWSER_MODE = 'noport';
const A = require('../skills/login/scripts/lib/appwindow');
const FAKE = path.join(__dirname, 'fixtures', 'fake-browser.js');
const box = { width: 520, height: 720, left: null, top: null };
const fake = (name) => ({ name, exe: FAKE, profile: fs.mkdtempSync(path.join(home, 'p-')), windows: false, snap: false });
const recorder = () => { const seen = []; return { seen, emit: (stage, ok, data) => { seen.push({ stage, ok, ...data }); } }; };

test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('no browser installed -> needs_browser (exit 4) with the install hint', async () => {
  const r = recorder();
  await assert.rejects(A.openAppWindow('https://x.test/', { box, title: 't', emit: r.emit, candidates: [], wsl: false }), (e) => {
    assert.equal(e.stage, 'needs_browser');
    assert.equal(e.exitCode, 4);
    assert.equal(e.data.install.url, 'https://www.google.com/chrome/');
    return true;
  });
});

test('every candidate failing -> tries the next, then window_failed (exit 5) listing each reason', async () => {
  const r = recorder();
  await assert.rejects(A.openAppWindow('https://x.test/', { box, title: 't', emit: r.emit, candidates: [fake('edge'), fake('chrome')], wsl: false }), (e) => {
    assert.equal(e.stage, 'window_failed');
    assert.equal(e.exitCode, 5);
    assert.equal(e.data.tried.length, 2);
    return true;
  });
  const tried = r.seen.filter((s) => s.stage === 'browser_tried');
  assert.deepEqual(tried.map((t) => t.name), ['edge', 'chrome']);
  assert.ok(tried.every((t) => t.ok === false && /debugging port/.test(t.reason)), JSON.stringify(tried));
});

test('WSL without mirrored networking -> needs_wsl_mirrored (exit 9) with the fix', async () => {
  const c = { ...fake('edge'), windows: true };
  await assert.rejects(A.openAppWindow('https://x.test/', { box, title: 't', emit: () => {}, candidates: [c], wsl: true, mirrored: false }), (e) => {
    assert.equal(e.stage, 'needs_wsl_mirrored');
    assert.equal(e.exitCode, 9);
    assert.equal(e.data.fix.then, 'wsl --shutdown');
    return true;
  });
});

test('the window lock admits one login at a time and names the holder', () => {
  const a = A.acquireLock('a');
  assert.ok(a.release);
  assert.deepEqual(A.acquireLock('b'), { busy: { pid: process.pid, host: 'a' } });
  a.release();
  const b = A.acquireLock('b');
  assert.ok(b.release);
  b.release();
});

test('a lock left by a dead process is taken over', () => {
  fs.mkdirSync(path.join(home, 'locks'), { recursive: true });
  fs.writeFileSync(path.join(home, 'locks', 'window.lock'), JSON.stringify({ pid: 999999, host: 'old', startedAt: 'x' }));
  const l = A.acquireLock('new');
  assert.ok(l.release);
  l.release();
});

const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
const gone = async (pid) => { for (let i = 0; i < 30 && isAlive(pid); i++) await new Promise((r) => setTimeout(r, 100)); return !isAlive(pid); };

test('a browser that never gives a debugging port is killed before the next one opens', async () => {
  process.env.FAKE_BROWSER_MODE = 'hang';
  const c = fake('edge');
  try {
    await assert.rejects(A.openAppWindow('https://x.test/', { box, title: 't', emit: () => {}, candidates: [c], wsl: false }));
  } finally { process.env.FAKE_BROWSER_MODE = 'noport'; }
  const pid = Number(fs.readFileSync(path.join(c.profile, 'fake.pid'), 'utf8'));
  assert.ok(await gone(pid), 'fake browser still running: ' + pid);
});

test('bringToFront is best effort: no window bounds -> null, not a failure', async () => {
  const ctx = { newCDPSession: async () => ({ send: async () => { throw new Error('Browser.getWindowForTarget not supported'); } }) };
  const page = { bringToFront: async () => {} };
  assert.deepEqual(await A.bringToFront(ctx, page, box), { windowId: null, bounds: null });
});

test('confirmVisible stops at once when the window was closed', async () => {
  const page = { isClosed: () => true, evaluate: async () => { throw new Error('closed'); } };
  const t0 = Date.now();
  const r = await A.confirmVisible({ windows: true }, page, 't');
  assert.equal(r.visible, 'closed');
  assert.ok(Date.now() - t0 < 8000, 'took ' + (Date.now() - t0) + 'ms');
});

test('ignoreCertErrors lets the window open a self-signed https page (--insecure, loopback)', async () => {
  const { execFileSync } = require('child_process');
  const https = require('https');
  const d = fs.mkdtempSync(path.join(home, 'tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(d, 'k.pem'), '-out', path.join(d, 'c.pem'), '-days', '1', '-subj', '/CN=localhost'], { stdio: 'ignore' });
  const srv = https.createServer({ key: fs.readFileSync(path.join(d, 'k.pem')), cert: fs.readFileSync(path.join(d, 'c.pem')) }, (q, r) => r.end('<title>ok</title>'));
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const b = await require('../skills/login/scripts/lib/runtime').playwright().chromium.launch();
  try {
    const ctx = await b.newContext();
    const url = `https://127.0.0.1:${srv.address().port}/`;
    await assert.rejects((await ctx.newPage()).goto(url), /CERT|SSL/);
    await A.ignoreCertErrors(b);
    const page = await ctx.newPage();
    await page.goto(url);
    assert.equal(await page.title(), 'ok');
  } finally { await b.close(); srv.close(); }
});
