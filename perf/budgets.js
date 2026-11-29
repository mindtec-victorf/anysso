'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { startApps } = require('../test/fixtures/apps');

const CLI = path.join(__dirname, '../skills/login/scripts/anysso.js');
const LATENCY = 20;
const FACTOR = Number(process.env.ANYSSO_PERF_FACTOR || 1);
const budget = (ms) => ms * FACTOR;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-perf-'));
let havePw = true;
try { require('../skills/login/scripts/lib/runtime').playwright(); } catch (_) { havePw = false; }

let apps, cfg, home;
function cli(args) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const p = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ANYSSO_HOME: home } });
    let stdout = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.on('close', (code) => resolve({ code, stdout, ms: Number(process.hrtime.bigint() - t0) / 1e6 }));
  });
}
async function best(args, runs = 5) {
  let r = null;
  for (let i = 0; i < runs; i++) { const x = await cli(args); if (!r || x.ms < r.ms) r = x; }
  return r;
}
const freshHome = () => { home = fs.mkdtempSync(path.join(root, 'home-')); };
const reset = (url) => fetch(url + '/__admin/reset').then((r) => r.json());
const login = (base, extra = []) => ['login', base + '/app', '--config', cfg, '--user', 'admin', '--json', '--no-window', ...extra];

test.before(async () => {
  apps = await startApps({ latencyMs: LATENCY });
  cfg = path.join(root, 'sites.json');
  const site = (base, extra = {}) => ({ match: new URL(base).host, login: { route: '/auth/test-login?user={user}' }, users: { admin: '1001' }, ...extra });
  fs.writeFileSync(cfg, JSON.stringify({ sites: [site(apps.cookieUrl), site(apps.spaUrl)] }));
});
test.after(() => { apps.close(); fs.rmSync(root, { recursive: true, force: true }); });

test('cached login ≤ 50 ms', { skip: !havePw }, async () => {
  freshHome(); await reset(apps.cookieUrl);
  await cli(login(apps.cookieUrl));
  const r = await best(login(apps.cookieUrl));
  assert.equal(JSON.parse(r.stdout).method, 'cached');
  assert.ok(r.ms <= budget(50), `${r.ms} ms`);
});

test('HTTP revalidation ≤ 150 ms + server', { skip: !havePw }, async () => {
  freshHome(); await reset(apps.cookieUrl);
  await cli(login(apps.cookieUrl));
  const r = await best([...login(apps.cookieUrl), '--fresh']);
  assert.equal(r.code, 0);
  const j = JSON.parse(r.stdout);
  assert.equal(j.probe, 'http');
  assert.ok(r.ms <= budget(150) + 4 * LATENCY, `${r.ms} ms (${j.method})`);
});

test('HTTP route login ≤ 300 ms + server', { skip: !havePw }, async () => {
  let r = null;
  for (let i = 0; i < 3; i++) {
    freshHome(); await reset(apps.cookieUrl);
    const x = await cli(login(apps.cookieUrl));
    if (!r || x.ms < r.ms) r = x;
  }
  const j = JSON.parse(r.stdout);
  assert.equal(j.method, 'route');
  assert.equal(j.probe, 'http');
  assert.ok(r.ms <= budget(300) + 6 * LATENCY, `${r.ms} ms`);
});

test('status and export ≤ 50 ms', { skip: !havePw }, async () => {
  freshHome(); await reset(apps.cookieUrl);
  await cli(login(apps.cookieUrl));
  const s = await best(['status', '--json']);
  const e = await best(['export', apps.cookieUrl + '/app', '--user', 'admin']);
  assert.ok(s.ms <= budget(50), `status ${s.ms} ms`);
  assert.ok(e.ms <= budget(50), `export ${e.ms} ms`);
});

test('8 parallel logins of one account run the route once', { skip: !havePw }, async () => {
  freshHome(); await reset(apps.cookieUrl);
  const rs = await Promise.all(Array.from({ length: 8 }, () => cli(login(apps.cookieUrl))));
  assert.ok(rs.every((r) => r.code === 0));
  assert.equal((await reset(apps.cookieUrl)).hits['cookie /auth/test-login'], 1);
});

test('browser path stays within 1.5 s + app', { skip: !havePw }, async () => {
  freshHome(); await reset(apps.spaUrl);
  const r = await cli(login(apps.spaUrl));
  const j = JSON.parse(r.stdout);
  assert.equal(j.probe, 'browser');
  assert.equal(j.kind, 'storage');
  assert.ok(r.ms <= budget(1500) + 10 * LATENCY, `${r.ms} ms`);
});
