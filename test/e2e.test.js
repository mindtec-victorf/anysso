'use strict';
// End-to-end against a local fake app that redirects to /login until a session cookie exists.
// Needs Playwright + Chromium (skipped otherwise). The login-window case opens a real window and
// only runs with ANYSSO_E2E_WINDOW=1.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const CLI = path.join(__dirname, '../skills/login/scripts/anysso.js');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-e2e-'));
const env = { ...process.env, ANYSSO_HOME: home };

let havePw = true;
try { require('../skills/login/scripts/lib/runtime').playwright(); } catch (_) { havePw = false; }

const LOGIN_PAGE = `<!doctype html><title>Sign in</title><form method="post" action="/login">
<input name="u"><input type="password" name="p"><button>Sign in</button></form>
<script>if (location.search.includes('auto') && !navigator.userAgent.includes('Headless')) setTimeout(() => {
  document.cookie = 'sid=good; path=/'; location.href = '/app/home'; }, 800);</script>`;

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const BEARER = `${b64({ alg: 'HS256' })}.${b64({ sub: 'me' })}.c2ln`; // the token the app sends live

let auto = false; // the fake login page signs itself in (window test)
const server = http.createServer((req, res) => {
  const logged = /(^|;\s*)sid=good/.test(req.headers.cookie || '');
  if (req.url.startsWith('/devlogin')) { // a route that authenticates on visit (config login route)
    const user = new URL(req.url, 'http://x').searchParams.get('user') || 'good';
    res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': `sid=${user}; path=/` });
    return res.end('<p>ok</p>');
  }
  if (req.url.startsWith('/gate')) { // a handshake page: no password field, but no session either
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<!doctype html><title>Handshake</title><p>Authorizing...</p>');
  }
  if (req.url.startsWith('/guarded')) { // answers 401 without a session, with no password field
    if (!logged) { res.writeHead(401, { 'content-type': 'text/html' }); return res.end('<!doctype html><h1>Unauthorized</h1>'); }
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end('<!doctype html><h1 id="me">Welcome</h1>');
  }
  if (req.url.startsWith('/app')) {
    if (!logged) { res.writeHead(302, { location: '/login' + (auto ? '?auto' : '') }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(`<!doctype html><title>Home</title><h1 id="me">Welcome</h1>
<script>localStorage.setItem("oidc.user", JSON.stringify({access_token: "tok-123"}));
fetch('/api/me', { headers: { Authorization: 'Bearer ${BEARER}' } });</script>`);
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(LOGIN_PAGE);
});

let base;
test.before(() => new Promise((r) => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
test.after(() => { server.close(); fs.rmSync(home, { recursive: true, force: true }); });

// Async on purpose: spawnSync would block this process, which also serves the fake app.
function run(...args) { return runWith(env, ...args); }
function runWith(runEnv, ...args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: runEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('exit', (status) => resolve({ status, stdout, stderr }));
  });
}

test('invalid --window-size and --timeout exit 2 before any browser work', async () => {
  for (const bad of [['--window-size', '520'], ['--window-size', '10x10'], ['--window-size', 'wide']]) {
    const r = await run('login', base + '/app/home', ...bad);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /invalid --window-size/);
  }
  const t = await run('login', base + '/app/home', '--timeout', '0');
  assert.equal(t.status, 2, t.stderr);
  assert.match(t.stderr, /invalid --timeout/);
});

test('doctor checks Node >= 22.13 and prints the same requirement', async () => {
  // A temp HOME keeps the browser-profile scan away from the real one.
  const r = await runWith({ ...env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming') }, 'doctor');
  assert.equal(r.status, 0, r.stderr);
  const m = /^(ok  |MISS) Node (\S+) \(>= 22\.13 required\)$/m.exec(r.stdout);
  assert.ok(m, r.stdout);
  const [maj, min] = process.versions.node.split('.').map(Number);
  assert.equal(m[1].trim() === 'ok', maj > 22 || (maj === 22 && min >= 13));
  assert.equal(require('../package.json').engines.node, '>=22.13');
});

test('not logged in + --no-window fails with exit 1', { skip: !havePw }, async () => {
  const r = await run('login', base + '/app/home', '--no-window', '--no-browser');
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /not logged in/);
});

function seedSession() {
  const host = new URL(base).host;
  const dir = path.join(home, 'sessions', host.replace(/[^A-Za-z0-9._-]/g, '_'), 'default');
  fs.mkdirSync(dir, { recursive: true });
  const cookies = [{ name: 'sid', value: 'good', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }];
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ cookies, origins: [] }));
  fs.writeFileSync(path.join(dir, 'cookies.json'), JSON.stringify(cookies));
  fs.writeFileSync(path.join(dir, 'session-storage.json'), '{}');
  fs.writeFileSync(path.join(dir, 'init.js'), '');
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ host, origin: base, user: null, method: 'saved', kind: 'cookie', probe: 'browser', validatedAt: new Date().toISOString(), expiresAt: null, anonymous: null, check: null, tokens: [] }));
}

test('a saved session is validated and reused; export works', { skip: !havePw }, async () => {
  seedSession();
  const r = await run('login', base + '/app/home', '--no-window', '--no-browser', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).source, 'saved session');
  assert.equal((await run('export', base + '/app/home')).stdout.trim(), 'sid=good');
  // The bearer the app sent live is captured and wins over the localStorage token.
  assert.equal((await run('export', base + '/app/home', '--format', 'token')).stdout.trim(), BEARER);
  assert.match((await run('status')).stdout, /1 cookies/);
  assert.equal((await run('logout', base)).status, 0);
  assert.equal((await run('export', base + '/app/home')).status, 1);
});

test('a config login route authenticates headless, no window', { skip: !havePw }, async () => {
  const cfgFile = path.join(home, 'cfg.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ sites: [
    { match: '127.0.0.1', login: { route: '/devlogin?user={user}' }, users: { alice: 'good' }, loggedIn: '#me' },
  ] }));
  // The dev route sets sid=<user>; our fake server accepts sid=good, so user "alice" -> "good" logs in.
  const r = await run('login', base + '/app/home', '--no-window', '--no-browser', '--fresh', '--config', cfgFile, '--user', 'alice', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).source, 'config login route');
  assert.equal((await run('export', base + '/app/home')).stdout.trim(), 'sid=good');
  await run('logout', base);
});

test('login window: detects the login and saves the session', { skip: !havePw || !process.env.ANYSSO_E2E_WINDOW }, async () => {
  // The fake login page signs itself in after 0.8s (?auto), standing in for the human.
  auto = true;
  const p = spawn(process.execPath, [CLI, 'login', base + '/app/home', '--no-browser', '--fresh', '--timeout', '60', '--events', '--json'],
    { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((r) => p.on('exit', r));
  assert.equal(code, 0, err);
  const ls = out.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(ls.pop().source, 'login window');
  const stages = ls.map((e) => e.stage).filter((s) => ['browser_found', 'window_open', 'waiting_login', 'logged_in', 'saved'].includes(s));
  assert.deepEqual(stages, ['browser_found', 'window_open', 'waiting_login', 'logged_in', 'saved']);
  assert.ok([true, 'unconfirmed', 'cdp'].includes(ls.find((e) => e.stage === 'window_open').visible), out);
  assert.equal((await run('export', base + '/app/home')).stdout.trim(), 'sid=good');
});

test('verify rejects a handshake page that looks logged in; without it the session is (wrongly) accepted', { skip: !havePw }, async () => {
  const gate = base + '/gate/callback?code=SECRET';
  const loose = await run('login', gate, '--no-window', '--no-browser', '--fresh', '--json');
  assert.equal(loose.status, 0, loose.stderr);
  const j = JSON.parse(loose.stdout);
  assert.equal(j.strategy, 'no login needed');
  assert.equal(j.landed, new URL(base).host + '/gate/callback');
  assert.ok(j.trail.length && j.trail.every((t) => !t.includes('?') && !t.includes('SECRET')), loose.stdout);
  assert.match(loose.stderr, /trail: /);
  await run('logout', base);

  const strict = await run('login', gate, '--no-window', '--no-browser', '--fresh', '--verify', '/app/home');
  assert.equal(strict.status, 1, strict.stderr);
  assert.match(strict.stderr, /verify failed: \/app\/home landed on 127\.0\.0\.1:\d+\/login/);
  assert.match(strict.stderr, /hint: .*did not authorize/);
  assert.equal((await run('export', base)).status, 1); // nothing was saved

  const off = await run('login', gate, '--no-window', '--no-browser', '--fresh', '--verify', 'https://elsewhere.example/me');
  assert.equal(off.status, 2, off.stderr);
});

test('verify passes for a real session and honours the config key', { skip: !havePw }, async () => {
  const cfgFile = path.join(home, 'verify.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ sites: [
    { match: '127.0.0.1', login: { route: '/devlogin?user={user}' }, users: { alice: 'good' }, verify: '/app/home' },
  ] }));
  const r = await run('login', base + '/app/home', '--no-window', '--no-browser', '--fresh', '--config', cfgFile, '--user', 'alice', '--json');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).strategy, 'config login route');
  await run('logout', base);
});

test('a 401 page without a password field is "sign in first", not "no login needed"', { skip: !havePw }, async () => {
  await run('logout', base);
  const r = await run('login', base + '/guarded', '--no-window', '--json');
  assert.equal(r.status, 1, r.stderr);
  assert.doesNotMatch(r.stderr, /no login needed/);
});

test('keepTitle survives navigation', { skip: !havePw }, async () => {
  const B = require('../skills/login/scripts/lib/browser');
  const b = await require('../skills/login/scripts/lib/runtime').playwright().chromium.launch();
  try {
    const ctx = await b.newContext();
    await ctx.addInitScript(B.keepTitle, 'TAG');
    const page = await ctx.newPage();
    await page.goto(base + '/login');
    assert.equal(await page.title(), 'TAG — Sign in');
    await page.goto(base + '/gate');
    assert.equal(await page.title(), 'TAG — Handshake');
  } finally { await b.close(); }
});

// --- stage events and exit codes ---
const lines = (out) => out.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('--events: no session + --no-window emits run, strategy, not_logged_in and exits 1', { skip: !havePw }, async () => {
  await run('logout', base);
  const r = await run('login', base + '/app/home', '--no-window', '--no-browser', '--fresh', '--events', '--json');
  assert.equal(r.status, 1, r.stderr);
  const ls = lines(r.stdout);
  const final = ls.pop();
  assert.equal(final.ok, false);
  assert.equal(final.stage, 'not_logged_in');
  const stages = ls.map((e) => e.stage);
  assert.deepEqual([stages[0], stages.at(-1)], ['run', 'not_logged_in']);
  assert.ok(ls.some((e) => e.stage === 'strategy' && e.ok === false), r.stdout);
  assert.deepEqual(lines(fs.readFileSync(final.events, 'utf8')), ls);
});

test('--events: a valid saved session emits strategy saved and saved', { skip: !havePw }, async () => {
  seedSession();
  const r = await run('login', base + '/app/home', '--no-window', '--no-browser', '--events', '--json');
  assert.equal(r.status, 0, r.stderr);
  const ls = lines(r.stdout);
  assert.equal(ls.pop().ok, true);
  assert.deepEqual(ls.map((e) => e.stage), ['run', 'strategy', 'saved']);
  assert.equal(ls[1].name, 'saved');
  await run('logout', base);
});

test('--events: a browser that never opens exits 5 with window_failed', { skip: !havePw }, async () => {
  const pwDir = path.dirname(require.resolve('playwright', { paths: [require('child_process').execSync('npm root -g').toString().trim()] }));
  const e = { ...env, PATH: path.dirname(process.execPath), ANYSSO_BROWSER: path.join(__dirname, 'fixtures', 'fake-browser.js'),
    FAKE_BROWSER_MODE: 'noport', ANYSSO_PORT_WAIT_MS: '500', ANYSSO_TEST_NOT_WSL: '1', ANYSSO_PLAYWRIGHT_DIR: pwDir };
  const r = await runWith(e, 'login', base + '/app/home', '--fresh', '--no-browser', '--timeout', '5', '--events', '--json');
  assert.equal(r.status, 5, r.stderr);
  const ls = lines(r.stdout);
  assert.equal(ls.at(-1).stage, 'window_failed');
  assert.ok(ls.some((x) => x.stage === 'browser_tried' && x.name === 'custom'), r.stdout);
});

test('doctor names the browser of the login window', async () => {
  const r = await runWith({ ...env, HOME: home, USERPROFILE: home }, 'doctor');
  assert.match(r.stdout, /^(ok  |MISS) login window: /m);
});

test('SIGTERM during the window step releases the lock and stops the browser', { skip: !havePw || process.platform === 'win32' }, async () => {
  const pwDir = path.dirname(require.resolve('playwright', { paths: [require('child_process').execSync('npm root -g').toString().trim()] }));
  const e = { ...env, PATH: path.dirname(process.execPath), ANYSSO_BROWSER: path.join(__dirname, 'fixtures', 'fake-browser.js'),
    FAKE_BROWSER_MODE: 'hang', ANYSSO_PORT_WAIT_MS: '30000', ANYSSO_TEST_NOT_WSL: '1', ANYSSO_PLAYWRIGHT_DIR: pwDir };
  const lock = path.join(home, 'locks', 'window.lock');
  const pidFile = path.join(home, 'profile-custom', 'fake.pid');
  fs.rmSync(pidFile, { force: true });
  const p = spawn(process.execPath, [CLI, 'login', base + '/app/home', '--fresh', '--no-browser', '--timeout', '60'], { env: e, stdio: 'ignore' });
  for (let i = 0; i < 200 && !(fs.existsSync(lock) && fs.existsSync(pidFile)); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(fs.existsSync(pidFile), 'fake browser never started');
  const fakePid = Number(fs.readFileSync(pidFile, 'utf8'));
  p.kill('SIGTERM');
  const code = await new Promise((r) => p.on('exit', (c, sig) => r(c ?? sig)));
  assert.equal(code, 143);
  assert.equal(fs.existsSync(lock), false, 'lock left behind');
  let alive = true;
  for (let i = 0; i < 30 && alive; i++) { try { process.kill(fakePid, 0); await new Promise((r) => setTimeout(r, 100)); } catch (_) { alive = false; } }
  assert.equal(alive, false, 'browser left running');
});
