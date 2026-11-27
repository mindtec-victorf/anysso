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
