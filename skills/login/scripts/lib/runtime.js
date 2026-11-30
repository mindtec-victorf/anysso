'use strict';
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { HOME } = require('./store');

let pw = null;

const runtimeFile = () => path.join(HOME(), 'runtime.json');

function cachedDir() {
  try { return JSON.parse(fs.readFileSync(runtimeFile(), 'utf8')).playwright || null; } catch (_) { return null; }
}

/** How to run `npm root -g`: one shell string on Windows (npm.cmd needs a shell, and Node 24 deprecates args with a shell, DEP0190), a plain exec elsewhere. */
function npmRootCall(platform) {
  return platform === 'win32' ? { command: 'npm root -g' } : { file: 'npm', args: ['root', '-g'] };
}

function globalDir() {
  try {
    const o = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
    const c = npmRootCall(process.platform);
    const root = (c.command ? cp.execSync(c.command, o) : cp.execFileSync(c.file, c.args, o)).trim();
    return root ? path.join(root, 'playwright') : null;
  } catch (_) {
    return null;
  }
}

function packageDir(candidate) {
  return path.dirname(require.resolve(path.join(candidate, 'package.json')));
}

function remember(dir) {
  try {
    fs.mkdirSync(HOME(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(runtimeFile(), JSON.stringify({ playwright: dir }), { mode: 0o600 });
  } catch (_) {
    return;
  }
}

/** Loads Playwright, resolving its location once and remembering it for the next runs. */
function playwright() {
  if (pw) return pw;
  const cached = cachedDir();
  if (cached) {
    try { pw = require(cached); return pw; } catch (_) { pw = null; }
  }
  const lazy = [() => 'playwright', () => process.env.ANYSSO_PLAYWRIGHT_DIR, globalDir];
  for (const next of lazy) {
    const candidate = next();
    if (!candidate) continue;
    try {
      pw = require(candidate);
      remember(packageDir(candidate));
      return pw;
    } catch (_) {
      pw = null;
    }
  }
  const { AnyssoError } = require('./contract');
  throw new AnyssoError('missing_dependency', 'missing_dependency', 'Playwright not found. Install it: npm i -g playwright && npx playwright install --only-shell chromium');
}

module.exports = { playwright, npmRootCall };
