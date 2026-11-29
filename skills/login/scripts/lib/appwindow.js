'use strict';
/**
 * The login window: an installed Chrome/Edge opened as an `--app` popup (no tabs, no address bar,
 * no automation flags) and driven over CDP — on every OS. On WSL the browser is the Windows host's,
 * reached over 127.0.0.1 (needs networkingMode=mirrored). Each step emits an event with its proof;
 * every failure is a StageError whose stage decides the exit code.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const P = require('./pure');
const store = require('./store');
const { isWsl } = require('./cookies');
const { AnyssoError } = require('./contract');

const CDP_POLL_MS = 300; // DevToolsActivePort polling interval
const POWERSHELL_TIMEOUT_MS = 5000; // window queries are optional; give up quickly
const ORPHAN_WAIT_MS = 5000; // an old window needs a moment to close
const VISIBLE_WAIT_MS = 30000; // same limit as a page navigation: a slow IdP sets the title late
const VISIBLE_MIN_TRIES = 3; // after the page loaded, look for the window a few more times
const portWaitMs = () => Number(process.env.ANYSSO_PORT_WAIT_MS) || 15000; // Edge needs a moment to write the port

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const playwright = () => require('./browser').playwright(); // lazy: browser.js requires this module

// Windows side from WSL. Separate args: WSL interop quotes them itself (manual quotes break cmd.exe).
const cmd = (...a) => cp.spawnSync('cmd.exe', ['/c', ...a], { cwd: '/mnt/c', encoding: 'utf8' });
const winVar = (name) => { try { return cmd('echo', `%${name}%`).stdout.trim() || null; } catch (_) { return null; } };

function which(bin) {
  for (const d of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const f = path.join(d, bin);
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch (_) { /* next */ }
  }
  return null;
}

/** Installed browsers that can open the login window on this machine, best first. */
function listCandidates() {
  const wsl = isWsl();
  return P.browserCandidates({
    platform: process.platform, wsl, env: process.env, home: os.homedir(), anyssoHome: store.HOME(), which,
    exists: (p) => { try { return fs.existsSync(p); } catch (_) { return false; } },
    realpath: (p) => { try { return fs.realpathSync(p); } catch (_) { return p; } },
    winLocalAppData: wsl ? winVar('LOCALAPPDATA') : null,
  });
}

/** WSL: is networkingMode=mirrored on (wslinfo first, then %USERPROFILE%\.wslconfig)? */
function wslMirroredNow() {
  const r = cp.spawnSync('wslinfo', ['--networking-mode'], { encoding: 'utf8', timeout: POWERSHELL_TIMEOUT_MS });
  const up = winVar('USERPROFILE');
  const conf = up ? cmd('type', up + '\\.wslconfig') : null;
  return P.wslMirrored({ wslinfo: r.status === 0 ? r.stdout : null, wslconfig: conf && conf.status === 0 ? conf.stdout : null });
}

// --- One login window at a time ---

const lockFile = () => path.join(store.HOME(), 'locks', 'window.lock');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** Take the login-window lock: { release } or, when a live login holds it, { busy: { pid, host } }. */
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
      try { held = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { /* half-written: treat as stale */ }
      if (held && alive(held.pid)) return { busy: { pid: held.pid, host: held.host } };
      fs.rmSync(f, { force: true }); // its owner died: take it over
    }
  }
  return { busy: { pid: null, host: null } };
}

// --- Window geometry ---

// The primary screen's work area (Windows/WSL via PowerShell), or null off Windows / on failure.
function workArea() {
  if (process.platform !== 'win32' && !isWsl()) return null;
  const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.Windows.Forms; $a=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; "$($a.X) $($a.Y) $($a.Width) $($a.Height)"'],
  { cwd: isWsl() ? '/mnt/c' : undefined, encoding: 'utf8', timeout: POWERSHELL_TIMEOUT_MS });
  const [x, y, width, height] = String(r.stdout || '').trim().split(/\s+/).map(Number);
  return r.status === 0 && width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** Popup geometry, centered when the work area is known; without it the size alone applies. */
function popupBox(size) {
  const wa = workArea();
  return wa ? P.centerBox(wa, size.width, size.height) : { width: size.width, height: size.height, left: null, top: null };
}

// --- Opening ---

const portFile = (c) => (c.windows ? c.profile + '\\DevToolsActivePort' : path.join(c.profile, 'DevToolsActivePort'));

function readPort(c) {
  let text = '';
  if (c.windows) { const r = cmd('type', portFile(c)); text = r.status === 0 ? r.stdout : ''; } // drvfs misses fresh files
  else { try { text = fs.readFileSync(portFile(c), 'utf8'); } catch (_) { /* not yet */ } }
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
  try { await (await browser.newBrowserCDPSession()).send('Browser.close'); } catch (_) { /* already gone */ }
}

/** A window left by a login whose process died: close it, or the new one would only hand it the URL. */
async function closeOrphan(c) {
  const port = readPort(c);
  if (!port || !(await answers(port))) return;
  try { await closeBrowser(await playwright().chromium.connectOverCDP('http://127.0.0.1:' + port)); } catch (_) { /* best effort */ }
  for (const t0 = Date.now(); Date.now() - t0 < ORPHAN_WAIT_MS && await answers(port);) await sleep(CDP_POLL_MS);
}

function launchArgs(c, url, box) {
  const a = ['--app=' + url, '--remote-debugging-port=0', '--user-data-dir=' + c.profile, '--no-first-run',
    '--no-default-browser-check', '--window-size=' + box.width + ',' + box.height];
  if (box.left !== null) a.push('--window-position=' + box.left + ',' + box.top);
  if (process.platform === 'linux' && !c.windows) a.push('--password-store=basic'); // no keyring prompt per login
  return a;
}

/**
 * Stop a browser we started that never became usable, so it cannot leave a second login window.
 * Windows (native or from WSL): by its own --user-data-dir, since the WSL spawn pid is Linux-side.
 */
function killBrowser(c, child) {
  if (c.windows || process.platform === 'win32') {
    const needle = ('--user-data-dir=' + c.profile).replace(/'/g, "''");
    cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${needle}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`],
    { cwd: isWsl() ? '/mnt/c' : undefined, encoding: 'utf8', timeout: POWERSHELL_TIMEOUT_MS });
    return;
  }
  if (!child || !child.pid) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { // detached: its own process group
    try { process.kill(child.pid, 'SIGKILL'); } catch (__) { /* already gone */ }
  }
}

// Browsers this process started and has not closed yet: killAll() stops them when we are killed.
const live = new Map(); // started -> candidate

/** Stop every browser this process started (signal handler: no window may outlive us). */
function killAll() {
  for (const [started, c] of live) killBrowser(c, started.child);
  live.clear();
}

/** Accept the target's self-signed certificate in the window (--insecure, loopback hosts). */
async function ignoreCertErrors(browser) {
  await (await browser.newBrowserCDPSession()).send('Security.setIgnoreCertificateErrors', { ignore: true });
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

/**
 * Force the window to the front at the given box and read its bounds back. Best effort: some
 * backends (WSLg X11, some Wayland compositors) lack window bounds; then { windowId: null, bounds: null }.
 */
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
  await set({ windowState: 'minimized' }); // minimize + restore is what raises a window on Windows
  await set({ windowState: 'normal' });
  await set(box.left !== null ? { width: box.width, height: box.height, left: box.left, top: box.top } : { width: box.width, height: box.height });
  await page.bringToFront().catch(() => {});
  const { bounds } = await cdp.send('Browser.getWindowBounds', { windowId });
  return { windowId, bounds };
}

/** Windows: pid of the process whose visible top-level window carries our title, or null. */
function windowPid(title) {
  const pattern = P.windowTitlePattern(title).replace(/'/g, "''");
  const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-Process | Where-Object { $_.MainWindowTitle -like '${pattern}' } | Select-Object -First 1 -ExpandProperty Id`],
  { cwd: isWsl() ? '/mnt/c' : undefined, encoding: 'utf8', timeout: POWERSHELL_TIMEOUT_MS });
  const pid = Number(String(r.stdout || '').trim());
  return pid > 0 ? pid : null;
}

/** true when Windows shows the window, 'unconfirmed' when it never did, 'closed', or 'cdp' off Windows. */
async function confirmVisible(c, page, title) {
  if (!c.windows && process.platform !== 'win32') return { visible: 'cdp', pid: null };
  let tries = 0;
  for (const t0 = Date.now(); Date.now() - t0 < VISIBLE_WAIT_MS; tries++) {
    if (page.isClosed()) return { visible: 'closed', pid: null }; // the user closed it: no need to look
    const pid = windowPid(title);
    if (pid) return { visible: true, pid };
    const loaded = await page.evaluate(() => document.readyState !== 'loading').catch(() => false);
    if (loaded && tries >= VISIBLE_MIN_TRIES) break;
    await sleep(1000);
  }
  return { visible: 'unconfirmed', pid: null };
}

/**
 * Open `url` in the first installed browser that works, as a popup in front, titled `title`.
 * Emits browser_tried (per failure), browser_found and window_open. `candidates`, `wsl` and
 * `mirrored` are for tests; by default they come from this machine.
 */
async function openAppWindow(url, { box, title, emit, candidates, wsl, mirrored, insecure }) {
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
    try { osRelease = fs.readFileSync('/etc/os-release', 'utf8'); } catch (_) { /* not Linux */ }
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
      if (insecure) await ignoreCertErrors(browser);
      emit('browser_found', true, { name: c.name, exe: c.exe });
      const ctx = browser.contexts()[0];
      for (let i = 0; i < 20 && !ctx.pages().length; i++) await sleep(CDP_POLL_MS);
      const page = ctx.pages().find((p) => /^https?:/.test(p.url())) || ctx.pages()[0];
      if (!page) throw new Error('no window');
      if (insecure) await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {}); // it may sit on a certificate error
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

module.exports = { listCandidates, acquireLock, popupBox, openAppWindow, wslMirroredNow, winVar, cmd, bringToFront, confirmVisible, ignoreCertErrors, killAll };
