'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const P = require('./pure');
const store = require('./store');
const { isWsl } = require('./cookies');
const { AnyssoError } = require('./contract');

const CDP_POLL_MS = 300;
const POWERSHELL_TIMEOUT_MS = 5000;
const ORPHAN_WAIT_MS = 5000;
const VISIBLE_WAIT_MS = 30000;
const VISIBLE_MIN_TRIES = 3;
const portWaitMs = () => Number(process.env.ANYSSO_PORT_WAIT_MS) || 15000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const playwright = () => require('./runtime').playwright();

const cmd = (...a) => cp.spawnSync('cmd.exe', ['/c', ...a], { cwd: '/mnt/c', encoding: 'utf8' });
const winVar = (name) => { try { return cmd('echo', `%${name}%`).stdout.trim() || null; } catch (_) { return null; } };

function which(bin) {
  for (const d of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const f = path.join(d, bin);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch (_) { }
  }
  return null;
}

/** Lists the installed browsers that can open the login window. */
function listCandidates() {
  const wsl = isWsl();
  return P.browserCandidates({
    platform: process.platform, wsl, env: process.env, home: os.homedir(), anyssoHome: store.HOME(), which,
    exists: (p) => { try { return fs.existsSync(p); } catch (_) { return false; } },
    realpath: (p) => { try { return fs.realpathSync(p); } catch (_) { return p; } },
    winLocalAppData: wsl ? winVar('LOCALAPPDATA') : null,
  });
}

function wslMirroredNow() {
  const r = cp.spawnSync('wslinfo', ['--networking-mode'], { encoding: 'utf8', timeout: POWERSHELL_TIMEOUT_MS });
  const up = winVar('USERPROFILE');
  const conf = up ? cmd('type', up + '\\.wslconfig') : null;
  return P.wslMirrored({ wslinfo: r.status === 0 ? r.stdout : null, wslconfig: conf && conf.status === 0 ? conf.stdout : null });
}

const lockFile = () => path.join(store.HOME(), 'locks', 'window.lock');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Takes the login-window lock. */
function acquireLock(host) {
  const f = lockFile();
  fs.mkdirSync(path.dirname(f), { recursive: true, mode: 0o700 });
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(f, JSON.stringify({ pid: process.pid, host, startedAt: new Date().toISOString() }), { flag: 'wx', mode: 0o600 });
      return { release: () => fs.rmSync(f, { force: true }) };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let held = null;
      try { held = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { }
      if (held && alive(held.pid)) return { busy: { pid: held.pid, host: held.host } };
      fs.rmSync(f, { force: true });
    }
  }
  return { busy: { pid: null, host: null } };
}

const screenFile = () => path.join(store.HOME(), 'screen.json');
const validArea = (a) => !!a && [a.x, a.y, a.width, a.height].every(Number.isFinite) && a.width > 0 && a.height > 0;

function cachedScreen() {
  try { const a = JSON.parse(fs.readFileSync(screenFile(), 'utf8')); return validArea(a) ? a : null; } catch (_) { return null; }
}

function rememberScreen(a) {
  try {
    const prev = cachedScreen();
    if (prev && ['x', 'y', 'width', 'height'].every((k) => prev[k] === a[k])) return;
    fs.mkdirSync(store.HOME(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(screenFile(), JSON.stringify(a), { mode: 0o600 });
  } catch (_) {
    return;
  }
}

/** Computes the login popup geometry, centered on the screen the browser reported last time. */
function popupBox(size) {
  const wa = cachedScreen();
  return wa ? P.centerBox(wa, size.width, size.height) : { width: size.width, height: size.height, left: null, top: null };
}

const portFile = (c) => (c.windows ? c.profile + '\\DevToolsActivePort' : path.join(c.profile, 'DevToolsActivePort'));

function readPort(c) {
  let text = '';
  if (c.windows) { const r = cmd('type', portFile(c)); text = r.status === 0 ? r.stdout : ''; }
  else { try { text = fs.readFileSync(portFile(c), 'utf8'); } catch (_) { } }
  return /^\d+/.test(text) ? text.split(/\r?\n/)[0].trim() : '';
}

function removePortFile(c) {
  if (c.windows) cmd('del', '/q', portFile(c));
  else fs.rmSync(portFile(c), { force: true });
}

async function answers(port) {
  try { return (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) })).ok; } catch (_) { return false; }
}

async function closeBrowser(browser) {
  try { await (await browser.newBrowserCDPSession()).send('Browser.close'); } catch (_) { }
}

/** Closes a login window whose process died. */
async function closeOrphan(c) {
  const port = readPort(c);
  if (!port || !(await answers(port))) return;
  try { await closeBrowser(await playwright().chromium.connectOverCDP('http://127.0.0.1:' + port)); } catch (_) { }
  for (const t0 = Date.now(); Date.now() - t0 < ORPHAN_WAIT_MS && await answers(port);) await sleep(CDP_POLL_MS);
}

function launchArgs(c, url, box, netLog = null) {
  const watch = netLog ? ['--log-net-log=' + netLog, '--test-type'] : ['--remote-debugging-port=0'];
  const a = ['--app=' + url, ...watch, '--user-data-dir=' + c.profile, '--no-first-run',
    '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--window-size=' + box.width + ',' + box.height];
  if (box.left !== null) a.push('--window-position=' + box.left + ',' + box.top);
  if (process.platform === 'linux' && !c.windows) a.push('--password-store=basic');
  return a;
}

/** Stops a login browser that never became usable. */
function killBrowser(c, child) {
  if (c.windows || process.platform === 'win32') {
    const needle = ('--user-data-dir=' + c.profile).replace(/'/g, "''");
    cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${needle}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`],
    { cwd: isWsl() ? '/mnt/c' : undefined, encoding: 'utf8', timeout: POWERSHELL_TIMEOUT_MS });
    return;
  }
  if (!child || !child.pid) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {
    try { process.kill(child.pid, 'SIGKILL'); } catch (__) { }
  }
}

const live = new Map();

/** Stops every login browser this process started. */
function killAll() {
  for (const [started, c] of live) killBrowser(c, started.child);
  live.clear();
}

async function spawnAndConnect(c, url, box, started) {
  await closeOrphan(c);
  if (!c.windows) fs.mkdirSync(c.profile, { recursive: true, mode: 0o700 });
  removePortFile(c);
  let spawnErr = null;
  const child = cp.spawn(c.exe, launchArgs(c, url, box), { cwd: c.windows ? '/mnt/c' : undefined, stdio: 'ignore', detached: true });
  started.child = child;
  live.set(started, c);
  child.on('error', (e) => { spawnErr = e; });
  child.unref();
  let port = '';
  for (const t0 = Date.now(); !port && !spawnErr && Date.now() - t0 < portWaitMs();) {
    port = readPort(c);
    if (!port) await sleep(CDP_POLL_MS);
  }
  if (spawnErr) throw new Error('could not start: ' + spawnErr.message);
  if (!port) throw new Error(`debugging port did not appear in ${Math.round(portWaitMs() / 1000)}s`);
  return playwright().chromium.connectOverCDP('http://127.0.0.1:' + port);
}

/** Brings the login window to the front at the given box. */
async function bringToFront(ctx, page, box) {
  try { return await raise(ctx, page, box); } catch (_) {
    await page.bringToFront().catch(() => {});
    return { windowId: null, bounds: null };
  }
}

async function raise(ctx, page, box) {
  const cdp = await ctx.newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  const set = (bounds) => cdp.send('Browser.setWindowBounds', { windowId, bounds }).catch(() => {});
  await set({ windowState: 'minimized' });
  await set({ windowState: 'normal' });
  const area = await page.evaluate(() => ({ x: screen.availLeft, y: screen.availTop, width: screen.availWidth, height: screen.availHeight })).catch(() => null);
  if (validArea(area)) { rememberScreen(area); box = P.centerBox(area, box.width, box.height); }
  await set(box.left !== null ? { width: box.width, height: box.height, left: box.left, top: box.top } : { width: box.width, height: box.height });
  await page.bringToFront().catch(() => {});
  const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId });
  return { windowId, bounds };
}

/** Raises the login window again, where the user left it, when it may have been covered. */
async function refocus(ctx, page) {
  try {
    const cdp = await ctx.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } }).catch(() => {});
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }).catch(() => {});
  } catch (_) {
    return page.bringToFront().catch(() => {});
  }
  return page.bringToFront().catch(() => {});
}

function windowPid(title) {
  const like = P.windowTitlePattern(title);
  if (!like) return null;
  const pattern = like.replace(/'/g, "''");
  const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-Process | Where-Object { $_.MainWindowTitle -like '${pattern}' } | Select-Object -First 1 -ExpandProperty Id`],
  { cwd: isWsl() ? '/mnt/c' : undefined, encoding: 'utf8', timeout: POWERSHELL_TIMEOUT_MS });
  const pid = Number(String(r.stdout || '').trim());
  return pid > 0 ? pid : null;
}

/** Reports whether the login window is visible on screen. */
async function confirmVisible(c, page, title) {
  if (!c.windows && process.platform !== 'win32') return { visible: 'cdp', pid: null };
  let tries = 0;
  for (const t0 = Date.now(); Date.now() - t0 < VISIBLE_WAIT_MS; tries++) {
    if (page.isClosed()) return { visible: 'closed', pid: null };
    const pid = windowPid(title);
    if (pid) return { visible: true, pid };
    const loaded = await page.evaluate(() => document.readyState !== 'loading').catch(() => false);
    if (loaded && tries >= VISIBLE_MIN_TRIES) break;
    await sleep(1000);
  }
  return { visible: 'unconfirmed', pid: null };
}

/** Opens the URL in the first installed browser that works, as a titled popup. */
async function openAppWindow(url, { box, title, emit, candidates, wsl, mirrored }) {
  const isW = wsl === undefined ? isWsl() : wsl;
  let list = candidates || listCandidates();
  if (isW && list.some((c) => c.windows) && !(mirrored === undefined ? wslMirroredNow() : mirrored)) {
    list = list.filter((c) => !c.windows);
    if (!list.length) {
      throw new AnyssoError('needs_wsl_mirrored', 'needs_wsl_mirrored', 'WSL cannot reach the Windows browser: networkingMode is not mirrored', {
        fix: { file: '%USERPROFILE%\\.wslconfig', set: '[wsl2] networkingMode=mirrored', then: 'wsl --shutdown' },
      });
    }
  }
  if (!list.length) {
    let osRelease = null;
    try { osRelease = fs.readFileSync('/etc/os-release', 'utf8'); } catch (_) { }
    throw new AnyssoError('needs_browser', 'needs_browser', 'no Chrome or Edge installed for the login window', {
      install: P.installHint({ platform: process.platform, wsl: isW, osRelease }),
    });
  }
  const { keepTitle } = require('./browser');
  const tried = [];
  for (const c of list) {
    let browser = null;
    const started = {};
    try {
      browser = await spawnAndConnect(c, url, box, started);
      emit('browser_found', true, { name: c.name, exe: c.exe });
      const ctx = browser.contexts()[0];
      for (let i = 0; i < 20 && !ctx.pages().length; i++) await sleep(CDP_POLL_MS);
      const page = ctx.pages().find((p) => /^https?:/.test(p.url())) || ctx.pages()[0];
      if (!page) throw new Error('no window');
      await ctx.addInitScript(keepTitle, title);
      for (const p of ctx.pages()) await p.evaluate(keepTitle, title).catch(() => {});
      const { windowId, bounds } = await bringToFront(ctx, page, box);
      const seen = await confirmVisible(c, page, title);
      emit('window_open', true, { name: c.name, pid: seen.pid, windowId, bounds, title: await page.title().catch(() => null), visible: seen.visible });
      const b = browser;
      return { ctx, browser: b, page, candidate: c, windowId, close: async () => { await closeBrowser(b); live.delete(started); } };
    } catch (e) {
      if (browser) await closeBrowser(browser);
      else killBrowser(c, started.child);
      live.delete(started);
      const reason = String(e.message).split('\n')[0];
      tried.push({ name: c.name, exe: c.exe, reason });
      emit('browser_tried', false, { name: c.name, exe: c.exe, reason });
    }
  }
  throw new AnyssoError('window_failed', 'window_failed', 'no browser could open the login window: ' + tried.map((t) => `${t.name} (${t.reason})`).join('; '), { tried });
}

/** Opens the URL as a popup of the first local browser, started without any debugging switch, and returns the window handle; null when no local browser is listed. */
async function openPlainWindow(url, { box, candidates }) {
  const c = (candidates || listCandidates()).find((x) => !x.windows);
  if (!c) return null;
  killBrowser(c, null);
  fs.mkdirSync(c.profile, { recursive: true, mode: 0o700 });
  const log = { file: path.join(c.profile, 'anysso-netlog.json'), offset: 0, rest: '', ids: null };
  fs.rmSync(log.file, { force: true });
  const started = { startedAt: Date.now() };
  let exited = false;
  const child = cp.spawn(c.exe, launchArgs(c, url, box, log.file), { stdio: 'ignore', detached: process.platform !== 'win32' });
  child.on('exit', () => { exited = true; });
  child.on('error', () => { exited = true; });
  started.child = child;
  live.set(started, c);
  return { candidate: c, child, log, startedAt: started.startedAt, exited: () => exited, started };
}

/** The main-frame URLs the plain window's browser requested since the previous call, oldest first, read from its net log. */
function pageUrls(w) {
  const r = w.log;
  let chunk;
  try {
    const fd = fs.openSync(r.file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      chunk = Buffer.alloc(Math.max(0, size - r.offset));
      fs.readSync(fd, chunk, 0, chunk.length, r.offset);
    } finally { fs.closeSync(fd); }
  } catch (_) { return []; }
  r.offset += chunk.length;
  const lines = (r.rest + chunk.toString('latin1')).split('\n');
  r.rest = lines.pop();
  if (!r.ids) {
    const head = lines.findIndex((l) => l.startsWith('{"constants"'));
    if (head < 0) return [];
    r.ids = P.netLogIds(lines[head]);
    if (!r.ids) return [];
    lines.splice(0, head + 1);
  }
  return P.netLogPages(lines, r.ids);
}

/** Asks the plain window's browser to quit as a user close does, letting it save its profile, kills it when it has not exited within five seconds, and deletes its net log. */
async function closePlainWindow(w) {
  if (!w.exited()) {
    if (process.platform === 'win32') cp.spawnSync('taskkill', ['/PID', String(w.child.pid)], { stdio: 'ignore', timeout: POWERSHELL_TIMEOUT_MS });
    else { try { process.kill(w.child.pid, 'SIGTERM'); } catch (_) { } }
    for (const t0 = Date.now(); !w.exited() && Date.now() - t0 < ORPHAN_WAIT_MS;) await sleep(CDP_POLL_MS);
    if (!w.exited()) killBrowser(w.candidate, w.child);
  }
  live.delete(w.started);
  fs.rmSync(w.log.file, { force: true });
}

module.exports = { openPlainWindow, pageUrls, closePlainWindow, listCandidates, acquireLock, popupBox, openAppWindow, wslMirroredNow, winVar, cmd, bringToFront, confirmVisible, killAll, refocus };
