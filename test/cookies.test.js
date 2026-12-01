'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

process.emitWarning = () => {};
const { DatabaseSync } = require('node:sqlite');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-test-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.env.APPDATA = path.join(home, 'AppData', 'Roaming');
const cookies = require('../skills/login/scripts/lib/cookies');
const P = require('../skills/login/scripts/lib/pure');

test.after(() => fs.rmSync(home, { recursive: true, force: true }));

function firefoxProfile() {
  const dirs = { win32: path.join(process.env.APPDATA, 'Mozilla/Firefox/Profiles/abc.default'), darwin: path.join(home, 'Library/Application Support/Firefox/Profiles/abc.default') };
  const dir = dirs[process.platform] || path.join(home, '.mozilla/firefox/abc.default');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'cookies.sqlite'));
  db.exec('CREATE TABLE moz_cookies (host TEXT, path TEXT, name TEXT, value TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER)');
  const ins = db.prepare('INSERT INTO moz_cookies VALUES (?,?,?,?,?,?,?,?)');
  ins.run('.example.com', '/', 'sid', 'ff-secret', 1_900_000_000_000, 1, 1, 1);
  ins.run('ads.other.com', '/', 'track', 'x', 0, 0, 0, 0);
  db.close();
}

function chromiumProfile() {
  if (process.platform !== 'linux') return;
  const dir = path.join(home, '.config/chromium/Default/Network');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'Cookies'));
  db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER)');
  const c = crypto.createCipheriv('aes-128-cbc', P.chromiumKey('peanuts', 1), Buffer.alloc(16, 0x20));
  const plain = Buffer.concat([crypto.createHash('sha256').update('app.example.com').digest(), Buffer.from('cr-secret')]);
  const enc = Buffer.concat([Buffer.from('v10'), c.update(plain), c.final()]);
  db.prepare('INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?)').run('app.example.com', 'session', '', enc, '/', 0, 1, 1, 2);
  db.close();
}

test('reads Firefox and Chromium (Linux v10) sessions for the requested sites only', () => {
  firefoxProfile();
  chromiumProfile();
  const mine = cookies.readSessions(['example.com']).filter((s) => s.profile.startsWith(home));
  const ff = mine.find((s) => s.browser === 'Firefox');
  assert.ok(ff, 'firefox profile found');
  assert.deepEqual(ff.cookies.map((c) => [c.name, c.value, c.expires, c.sameSite]), [['sid', 'ff-secret', 1_900_000_000, 'Lax']]);
  if (process.platform === 'linux') {
    const cr = mine.find((s) => s.browser === 'Chromium');
    assert.ok(cr, 'chromium profile found');
    assert.deepEqual(cr.cookies.map((c) => [c.name, c.value, c.expires, c.sameSite]), [['session', 'cr-secret', -1, 'Strict']]);
  }
  assert.equal(cookies.readSessions(['nothing.test']).filter((s) => s.profile.startsWith(home)).length, 0);
});

function chromiumDb(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER)');
  for (const r of rows) db.prepare('INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?)').run(r.host, r.name, '', r.enc, '/', r.expires || 0n, 1, 1, 1);
  db.close();
}

test('readProfile reads the cookies of one login-window profile (Linux v10)', { skip: process.platform !== 'linux' }, () => {
  const dir = fs.mkdtempSync(path.join(home, 'prof-'));
  const c = crypto.createCipheriv('aes-128-cbc', P.chromiumKey('peanuts', 1), Buffer.alloc(16, 0x20));
  const enc = Buffer.concat([Buffer.from('v10'), c.update(Buffer.from('lin-secret')), c.final()]);
  chromiumDb(path.join(dir, 'Default/Network/Cookies'), [{ host: 'app.example.com', name: 'sid', enc, expires: 13440637169612866n }, { host: 'other.org', name: 'x', enc }]);
  assert.deepEqual(cookies.readProfile(dir, 'chromium', ['example.com']).map((k) => [k.domain, k.name, k.value, Math.floor(k.expires)]), [['app.example.com', 'sid', 'lin-secret', 1796163569]]);
});

test('readProfile unwraps the Windows key with DPAPI and reads AES-256-GCM cookies', { skip: process.platform !== 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(home, 'prof-'));
  const key = crypto.randomBytes(32);
  const ps = "Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String([Console]::In.ReadToEnd()), $null, 'CurrentUser'))";
  const wrapped = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { input: key.toString('base64'), encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(dir, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: Buffer.concat([Buffer.from('DPAPI'), Buffer.from(wrapped, 'base64')]).toString('base64') } }));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(Buffer.concat([crypto.createHash('sha256').update('app.example.com').digest(), Buffer.from('win-secret')])), c.final()]);
  chromiumDb(path.join(dir, 'Default/Network/Cookies'), [{ host: 'app.example.com', name: 'sid', enc: Buffer.concat([Buffer.from('v10'), iv, body, c.getAuthTag()]), expires: 13440637169612866n }]);
  assert.deepEqual(cookies.readProfile(dir, 'edge', ['example.com']).map((k) => [k.name, k.value, Math.floor(k.expires)]), [['sid', 'win-secret', 1796163569]]);
});

test('readProfile returns nothing for a profile without a cookie database', () => {
  assert.deepEqual(cookies.readProfile(fs.mkdtempSync(path.join(home, 'prof-')), 'edge', ['example.com']), []);
});
