'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-store-'));
process.env.ANYSSO_HOME = home;
const store = require('../skills/login/scripts/lib/store');

const ORIGIN = 'http://localhost:8080';
const fixture = () => ({
  state: { cookies: [{ name: 'sid', value: 'abc', domain: 'localhost', path: '/', expires: 1900000000, httpOnly: true, secure: false, sameSite: 'Lax' }], origins: [] },
  sessionStorage: { [ORIGIN]: { profile: 'eyJyb2xlIjoiYWRtaW4ifQ==' } },
  meta: { host: 'localhost:8080', origin: ORIGIN, user: 'alice', method: 'route', kind: 'storage', probe: 'browser', validatedAt: '2026-01-01T00:00:00.000Z', expiresAt: null, anonymous: null, check: null, tokens: [] },
});

test('save writes five private files and load reads them back', () => {
  const files = store.saveSession('localhost:8080', 'alice', fixture());
  assert.deepEqual(Object.keys(files), ['state', 'cookies', 'sessionStorage', 'initScript']);
  for (const f of [...Object.values(files), path.join(path.dirname(files.state), 'meta.json')]) {
    assert.ok(fs.existsSync(f), f);
    if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600, f);
  }
  const s = store.loadSession('localhost:8080', 'alice');
  assert.deepEqual(s.state, fixture().state);
  assert.deepEqual(s.sessionStorage, fixture().sessionStorage);
  assert.equal(s.meta.user, 'alice');
  assert.deepEqual(JSON.parse(fs.readFileSync(files.cookies, 'utf8')), fixture().state.cookies);
  assert.equal(store.loadSession('localhost:8080', 'nobody'), null);
});

test('list reports the real host and remove deletes the folder', () => {
  const row = store.listSessions().find((s) => s.account === 'alice');
  assert.equal(row.host, 'localhost:8080');
  assert.equal(row.cookies, 1);
  assert.equal(store.removeSession('localhost:8080', 'alice'), 1);
  assert.equal(store.loadSession('localhost:8080', 'alice'), null);
});

test('kindOf is storage when the origin has localStorage or sessionStorage', () => {
  assert.equal(store.kindOf({ cookies: [], origins: [] }, {}, 'https://a.com'), 'cookie');
  assert.equal(store.kindOf({ cookies: [], origins: [{ origin: 'https://a.com', localStorage: [{ name: 't', value: 'x' }] }] }, {}, 'https://a.com'), 'storage');
  assert.equal(store.kindOf({ cookies: [], origins: [{ origin: 'https://a.com', localStorage: [] }] }, {}, 'https://a.com'), 'cookie');
  assert.equal(store.kindOf({ cookies: [], origins: [] }, { 'https://a.com': { p: '1' } }, 'https://a.com'), 'storage');
});

test('expiresAtOf is the soonest positive cookie expiry', () => {
  assert.equal(store.expiresAtOf([{ expires: -1 }]), null);
  assert.equal(store.expiresAtOf([{ expires: 2000000000 }, { expires: 1900000000 }, { expires: -1 }]), new Date(1900000000 * 1000).toISOString());
});

function runSeed(source, origin, storage) {
  vm.runInNewContext(source, { location: { origin }, sessionStorage: storage });
}
function fakeStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), map: m };
}

test('initScript seeds once per tab and only on its origin', () => {
  const src = store.initScriptSource({ [ORIGIN]: { profile: 'p1' } });
  const tab = fakeStorage();
  runSeed(src, ORIGIN, tab);
  assert.equal(tab.getItem('profile'), 'p1');
  tab.removeItem('profile');
  runSeed(src, ORIGIN, tab);
  assert.equal(tab.getItem('profile'), null);
  const other = fakeStorage();
  runSeed(src, 'http://idp.localhost', other);
  assert.equal(other.map.size, 0);
});

test('withLock serialises two holders of the same session', async () => {
  const order = [];
  const hold = (n) => store.withLock('localhost:8080', 'alice', async () => {
    order.push('start' + n);
    await new Promise((r) => setTimeout(r, 100));
    order.push('end' + n);
    return n;
  }, { timeoutMs: 5000 });
  const results = await Promise.all([hold(1), hold(2)]);
  assert.deepEqual(results, [1, 2]);
  assert.deepEqual(order.map((x) => x.slice(0, -1)), ['start', 'end', 'start', 'end']);
});

test('stale lock is taken over', async () => {
  const dir = path.join(home, 'locks');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${store.safe('localhost:8080')}_${store.safe('bob')}.lock`), '999999');
  const t0 = Date.now();
  assert.equal(await store.withLock('localhost:8080', 'bob', async () => 'ok', { timeoutMs: 5000 }), 'ok');
  assert.ok(Date.now() - t0 < 200);
});

test('eight processes share one lock without overlap or crash', async () => {
  const { spawn } = require('child_process');
  const inside = fs.mkdtempSync(path.join(home, 'inside-'));
  const code = `const s=require(${JSON.stringify(path.join(__dirname, '../skills/login/scripts/lib/store'))});const fs=require('fs');const d=${JSON.stringify(inside)};
(async()=>{for(let i=0;i<60;i++){await s.withLock('race:1','x',async()=>{if(fs.readdirSync(d).length)process.exit(9);fs.writeFileSync(d+'/'+process.pid,'');await new Promise(r=>setImmediate(r));fs.rmSync(d+'/'+process.pid);},{timeoutMs:60000});}})().then(()=>process.exit(0),()=>process.exit(1));`;
  const codes = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve) => {
    spawn(process.execPath, ['-e', code], { env: { ...process.env, ANYSSO_HOME: home }, stdio: 'ignore' }).on('close', resolve);
  })));
  assert.deepEqual(codes, [0, 0, 0, 0, 0, 0, 0, 0]);
});

test.after(() => fs.rmSync(home, { recursive: true, force: true }));
