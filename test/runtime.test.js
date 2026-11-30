'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync, execSync } = require('child_process');

const RUNTIME = path.join(__dirname, '../skills/login/scripts/lib/runtime.js');
let globalDir = null;
try { globalDir = path.join((process.platform === 'win32' ? execSync('npm root -g', { encoding: 'utf8' }) : execFileSync('npm', ['root', '-g'], { encoding: 'utf8' })).trim(), 'playwright'); } catch (_) { globalDir = null; }
const havePw = !!globalDir && fs.existsSync(globalDir);

function resolveIn(home, env = {}) {
  const code = `try { require(${JSON.stringify(RUNTIME)}).playwright(); console.log('ok'); } catch (e) { console.log(JSON.stringify({ exitCode: e.exitCode, message: e.message })); }`;
  const r = spawnSync(process.execPath, ['-e', code], { env: { ANYSSO_HOME: home, PATH: fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-nopath-')), ...env }, encoding: 'utf8' });
  return r.stdout.trim();
}
const runtimeFile = (home) => path.join(home, 'runtime.json');

test('a cached path is used without npm on PATH', { skip: !havePw }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-rt-'));
  fs.writeFileSync(runtimeFile(home), JSON.stringify({ playwright: globalDir }));
  assert.equal(resolveIn(home), 'ok');
});

test('a stale cached path is re-resolved and rewritten', { skip: !havePw }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-rt-'));
  fs.writeFileSync(runtimeFile(home), JSON.stringify({ playwright: '/nonexistent/playwright' }));
  assert.equal(resolveIn(home, { ANYSSO_PLAYWRIGHT_DIR: globalDir }), 'ok');
  assert.equal(JSON.parse(fs.readFileSync(runtimeFile(home), 'utf8')).playwright, globalDir);
});

test('missing Playwright is exit 3 with the install hint', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'anysso-rt-'));
  fs.writeFileSync(runtimeFile(home), JSON.stringify({ playwright: '/nonexistent/playwright' }));
  const out = JSON.parse(resolveIn(home, { ANYSSO_PLAYWRIGHT_DIR: '/nonexistent/too' }));
  assert.equal(out.exitCode, 3);
  assert.match(out.message, /--only-shell/);
});

test('npm root -g runs as one shell string on Windows, never args with shell (DEP0190 on Node 24)', () => {
  const { npmRootCall } = require(RUNTIME);
  assert.deepEqual(npmRootCall('win32'), { command: 'npm root -g' });
  assert.deepEqual(npmRootCall('linux'), { file: 'npm', args: ['root', '-g'] });
});
