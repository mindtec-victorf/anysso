'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SEED_KEY = '__anysso_seeded';
const LOCK_POLL_MS = 50;
const LOCK_BEAT_MS = 2000;
const LOCK_STALE_MS = 10000;
const TRANSIENT = new Set(['ENOENT', 'EPERM', 'EBUSY', 'EACCES']);

/** Root folder of everything AnySSO keeps on disk. */
const HOME = () => process.env.ANYSSO_HOME || path.join(os.homedir(), '.anysso');

/** File-system-safe form of a host or account name. */
const safe = (s) => [...Buffer.from(String(s), 'utf8')]
  .map((b) => (/[A-Za-z0-9_-]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : '%' + b.toString(16).toUpperCase().padStart(2, '0')))
  .join('') || '%';

function ensureDir(d) {
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

function writePrivate(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Folder that holds one session's files. */
const sessionDir = (host, account = 'default') => path.join(HOME(), 'sessions', safe(host), safe(account));

function filesOf(dir) {
  return {
    state: path.join(dir, 'state.json'),
    cookies: path.join(dir, 'cookies.json'),
    sessionStorage: path.join(dir, 'session-storage.json'),
    initScript: path.join(dir, 'init.js'),
  };
}

/** Script that seeds sessionStorage once per tab, only on the origins the session holds. */
function initScriptSource(sessionStorage) {
  return `(() => {
  const data = ${JSON.stringify(sessionStorage || {})}[location.origin];
  if (!data) return;
  if (sessionStorage.getItem(${JSON.stringify(SEED_KEY)}) !== null) return;
  for (const [k, v] of Object.entries(data)) sessionStorage.setItem(k, v);
  sessionStorage.setItem(${JSON.stringify(SEED_KEY)}, '1');
})();
`;
}

/** Writes a session's state, cookies, sessionStorage, init script and metadata, returning their paths. */
function saveSession(host, account, { state, sessionStorage = {}, meta }) {
  const dir = ensureDir(sessionDir(host, account));
  const files = filesOf(dir);
  writePrivate(files.state, JSON.stringify(state, null, 2));
  writePrivate(files.cookies, JSON.stringify(state.cookies || [], null, 2));
  writePrivate(files.sessionStorage, JSON.stringify(sessionStorage, null, 2));
  writePrivate(files.initScript, initScriptSource(sessionStorage));
  writePrivate(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  return files;
}

/** Reads a saved session with its files, or null when there is none. */
function loadSession(host, account = 'default') {
  const dir = sessionDir(host, account);
  const files = filesOf(dir);
  try {
    const session = { state: readJson(files.state), sessionStorage: readJson(files.sessionStorage), meta: readJson(path.join(dir, 'meta.json')), files };
    const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    if (!isObject(session.state) || !Array.isArray(session.state.cookies) || !isObject(session.meta) || !isObject(session.sessionStorage)) return null;
    return session;
  } catch (_) {
    return null;
  }
}

/** Every saved session with its real host, account, metadata and cookie count. */
function listSessions() {
  const root = path.join(HOME(), 'sessions');
  const out = [];
  for (const h of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const hostDir = path.join(root, h);
    if (!fs.statSync(hostDir).isDirectory()) continue;
    for (const a of fs.readdirSync(hostDir)) {
      const dir = path.join(hostDir, a);
      try {
        const meta = readJson(path.join(dir, 'meta.json'));
        const files = filesOf(dir);
        out.push({ host: meta.host, account: a, meta, cookies: (readJson(files.state).cookies || []).length, files });
      } catch (_) {
        continue;
      }
    }
  }
  return out;
}

/** Deletes one account's session, or every session of the host, returning how many were removed. */
function removeSession(host, account) {
  const dirs = account ? [sessionDir(host, account)] : listSessions().filter((s) => s.host === host).map((s) => path.dirname(s.files.state));
  const existing = dirs.filter((d) => fs.existsSync(d));
  existing.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
  return existing.length;
}

/** Whether the session lives in cookies only or also in the origin's storage. */
function kindOf(state, sessionStorage, origin) {
  const local = (state.origins || []).some((o) => o.origin === origin && (o.localStorage || []).length);
  const session = sessionStorage && sessionStorage[origin] && Object.keys(sessionStorage[origin]).length;
  return local || session ? 'storage' : 'cookie';
}

/** ISO time of the soonest cookie expiry, or null when every cookie lasts for the browser session. */
function expiresAtOf(cookies) {
  const exps = (cookies || []).map((c) => c.expires).filter((e) => e > 0);
  return exps.length ? new Date(Math.min(...exps) * 1000).toISOString() : null;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

const unique = () => `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;

function tryCreate(file, token) {
  const tmp = `${file}.${unique()}.tmp`;
  fs.writeFileSync(tmp, token, { mode: 0o600 });
  try {
    fs.linkSync(tmp, file);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST' || TRANSIENT.has(e.code)) return false;
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true, maxRetries: 5, retryDelay: 20 });
  }
}

function readOrNull(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (TRANSIENT.has(e.code)) return null; throw e; }
}

function takeOverStale(file, seen) {
  const parked = `${file}.${unique()}.stale`;
  try { fs.renameSync(file, parked); } catch (e) { if (TRANSIENT.has(e.code)) return; throw e; }
  const moved = readOrNull(parked);
  if (moved !== seen) {
    try { fs.linkSync(parked, file); } catch (e) { if (e.code !== 'EEXIST' && !TRANSIENT.has(e.code)) throw e; }
  }
  fs.rmSync(parked, { force: true, maxRetries: 5, retryDelay: 20 });
}

/** Runs fn while holding the lock of one session, so only one process builds or checks it at a time. */
async function withLock(host, account, fn, { timeoutMs }) {
  const file = path.join(ensureDir(path.join(HOME(), 'locks')), `${safe(host)}_${safe(account)}.lock`);
  const token = `${process.pid}:${unique()}`;
  const t0 = Date.now();
  while (!tryCreate(file, token)) {
    const seen = readOrNull(file);
    if (seen === null) continue;
    const pid = Number(seen.split(':')[0]) || 0;
    let age = 0;
    try { age = Date.now() - fs.statSync(file).mtimeMs; } catch (_) { continue; }
    if (!pid || !alive(pid) || age > LOCK_STALE_MS) { takeOverStale(file, seen); continue; }
    if (Date.now() - t0 > timeoutMs) {
      const { AnyssoError } = require('./contract');
      throw new AnyssoError('timeout', 'timeout', `another AnySSO process held the session of ${host} for ${Math.round(timeoutMs / 1000)}s`, { pid });
    }
    await new Promise((r) => setTimeout(r, LOCK_POLL_MS));
  }
  const beat = setInterval(() => {
    try { if (readOrNull(file) === token) { const now = new Date(); fs.utimesSync(file, now, now); } } catch (_) { return; }
  }, LOCK_BEAT_MS);
  beat.unref();
  try {
    return await fn();
  } finally {
    clearInterval(beat);
    if (readOrNull(file) === token) fs.rmSync(file, { force: true, maxRetries: 5, retryDelay: 20 });
  }
}

const configFile = () => path.join(HOME(), 'config.json');
function readConfig() {
  try { return readJson(configFile()); } catch (_) { return {}; }
}
function writeConfig(cfg) {
  ensureDir(HOME());
  writePrivate(configFile(), JSON.stringify(cfg, null, 2));
}

/** Whether the user allowed reading their browsers' cookies. */
const hasConsent = () => !!readConfig().browserCookies;

/** Grants or revokes the permission to read the user's browsers' cookies. */
function setConsent(on) {
  const cfg = readConfig();
  if (on) cfg.browserCookies = { grantedAt: new Date().toISOString() }; else delete cfg.browserCookies;
  writeConfig(cfg);
}

module.exports = {
  HOME, safe, sessionDir, saveSession, loadSession, listSessions, removeSession, kindOf, expiresAtOf,
  initScriptSource, withLock, hasConsent, setConsent, SEED_KEY,
};
