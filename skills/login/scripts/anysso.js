#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { parseArgs } = require('util');
const P = require('./lib/pure');
const store = require('./lib/store');
const config = require('./lib/config');
const { SCHEMA, AnyssoError, failure } = require('./lib/contract');

const VERSION = require('../../../package.json').version;
const MIN_NODE = [22, 13];
const DEFAULT_WINDOW_SIZE = '520x720';

const HELP = `anysso ${VERSION} — sign in once, reuse the session anywhere

Usage:
  anysso login <url> [options]     ensure a signed-in session; prints the path of state.json
  anysso export <url> [--format f] print the session as: header | netscape | cookies | state | token | session-storage | init-script
  anysso status                    list saved sessions (no secret values)
  anysso logout <url|host>         delete saved sessions for a host (--all: every host)
  anysso consent [--revoke]        allow (or revoke) reading your browsers' cookies
  anysso doctor                    check Node, Playwright, browsers and the login window
  anysso config check              validate the resolved config file
  anysso config add --site '<json>' [--file <path>] [--yes]
                                   add or replace a site entry (default file: $ANYSSO_HOME/sites.json)

Login options:
  --user <alias>         test user of the config's "users" (also the account, unless --account is given)
  --account <name>       keep several identities per host (default: the user alias, or "default")
  --config <file.json>   site config; default ./.anysso.json, then $ANYSSO_HOME/sites.json
  --fresh                ignore the saved session
  --no-browser           do not read your browsers' cookies
  --no-window            never open the login window
  --site <domain>        extra cookie site, e.g. the identity provider (repeatable)
  --logged-in <css>      element only signed-in users see
  --verify <path|url>    page that must open signed in before the session is accepted
  --timeout <seconds>    how long the login window waits (default 300)
  --window-size <WxH>    login window size (default 520x720)
  --title <text>         what the login window is for, shown in its title
  --insecure             accept invalid TLS certificates of the target host (automatic on loopback)

Output:
  --json                 one anysso.login/1 JSON line on stdout, success or failure; stderr stays empty
  --events               also one JSON line per step before the result
  --verbose              human-readable progress on stderr

Exit codes: 0 ready · 1 not signed in · 2 usage · 3 missing dependency · 4 no browser for the window ·
5 window failed · 6 window closed · 7 timeout · 8 verify rejected · 9 WSL needs networkingMode=mirrored
`;

function parse(argv) {
  try {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true, strict: true,
      options: {
        account: { type: 'string' }, fresh: { type: 'boolean' }, 'no-browser': { type: 'boolean' }, 'no-window': { type: 'boolean' },
        site: { type: 'string', multiple: true }, 'logged-in': { type: 'string' }, timeout: { type: 'string' }, 'window-size': { type: 'string' },
        title: { type: 'string' }, insecure: { type: 'boolean' }, config: { type: 'string' }, user: { type: 'string' }, verify: { type: 'string' },
        file: { type: 'string' }, yes: { type: 'boolean' }, json: { type: 'boolean' }, events: { type: 'boolean' }, verbose: { type: 'boolean' },
        format: { type: 'string' }, all: { type: 'boolean' }, revoke: { type: 'boolean' }, 'forget-window': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
      },
    });
    return { cmd: positionals[0], arg: positionals[1], o: values };
  } catch (e) {
    throw usage(e.message);
  }
}

function usage(message) {
  return new AnyssoError('usage', 'invalid_argument', message);
}

function targetOf(raw) {
  if (!raw) throw usage('missing <url>');
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : 'https://' + raw); } catch (_) { throw usage('invalid URL: ' + raw); }
  if (!/^https?:$/.test(u.protocol)) throw usage('only http(s) URLs are supported');
  return u;
}

function windowSizeOf(raw) {
  const size = P.parseWindowSize(raw || DEFAULT_WINDOW_SIZE);
  if (!size) throw usage(`invalid --window-size: ${raw} (expected WxH, each side >= 200)`);
  return size;
}

function timeoutOf(raw) {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!(n > 0)) throw usage(`invalid --timeout: ${raw} (expected a positive number of seconds)`);
  return n;
}

function out(line) {
  process.stdout.write(line + '\n');
}

function logger(o) {
  return o.verbose ? (m) => process.stderr.write('anysso: ' + m + '\n') : () => {};
}

async function login(u, o) {
  const size = windowSizeOf(o['window-size']);
  const timeout = timeoutOf(o.timeout);
  const account = o.account || o.user || 'default';
  const { createEvents, runFile } = require('./lib/events');
  const log = logger(o);
  const ev = createEvents({ file: runFile(store.HOME(), u.host, account), stdout: !!o.events, version: VERSION });
  const emit = (stage, ok, data) => {
    const e = ev.emit(stage, ok, data);
    log(`${stage}${ok ? '' : ' (failed)'} ${JSON.stringify(data || {})}`);
    return e;
  };
  emit('run', true, { host: u.host, account, events: ev.file });
  const { login: run } = require('./lib/login');
  try {
    const r = await run(u, {
      account: o.account, user: o.user, fresh: o.fresh, noBrowser: o['no-browser'], noWindow: o['no-window'], sites: o.site,
      loggedIn: o['logged-in'], timeout, windowSize: size, title: o.title, insecure: o.insecure, configFile: o.config, verify: o.verify,
      emit, eventsFile: ev.file,
    });
    out(o.json ? JSON.stringify(r) : r.files.state);
    return 0;
  } catch (e) {
    if (e instanceof AnyssoError) {
      e.result = { host: u.host, account, user: o.user ?? null, events: ev.file };
      emit(e.stage, false, { reason: e.reason, message: e.message });
    }
    throw e;
  }
}

function sessionFor(u, o) {
  const s = store.loadSession(u.host, o.account || o.user || 'default');
  if (!s) throw new AnyssoError('not_logged_in', 'no_session', `no saved session for ${u.host}; run: anysso login ${u.href}`);
  return s;
}

function exportSession(u, o) {
  const s = sessionFor(u, o);
  const f = o.format || 'header';
  const formats = {
    header: () => P.cookieHeader(s.state.cookies, u.href),
    netscape: () => P.netscapeJar(s.state.cookies).trimEnd(),
    cookies: () => JSON.stringify(s.state.cookies.filter((c) => P.cookieMatchesUrl(c, u.href)), null, 2),
    state: () => s.files.state,
    token: () => P.findToken({ ...s.state, tokens: s.meta.tokens || [] }, u.href),
    'session-storage': () => JSON.stringify(s.sessionStorage, null, 2),
    'init-script': () => fs.readFileSync(s.files.initScript, 'utf8').trimEnd(),
  };
  if (!formats[f]) throw usage(`unknown --format: ${f} (${Object.keys(formats).join(' | ')})`);
  const value = formats[f]();
  if (!value) throw new AnyssoError('not_logged_in', 'no_session', `no bearer token in the session for ${u.origin}; use --format header`);
  out(o.json ? JSON.stringify({ schema: SCHEMA.export, ok: true, format: f, value }) : value);
  return 0;
}

function status(o) {
  const sessions = store.listSessions().map((s) => ({
    host: s.host, account: s.account, user: s.meta.user, kind: s.meta.kind, method: s.meta.method,
    validatedAt: s.meta.validatedAt, expiresAt: s.meta.expiresAt, cookies: s.cookies, files: s.files,
  }));
  if (o.json) { out(JSON.stringify({ schema: SCHEMA.status, sessions })); return 0; }
  const now = Date.now();
  for (const s of sessions) {
    const exp = s.expiresAt === null ? 'session cookies' : Date.parse(s.expiresAt) < now ? 'EXPIRED' : 'until ' + s.expiresAt.slice(0, 16).replace('T', ' ');
    out(`${s.host}\t${s.account}\t${s.kind}\t${s.cookies} cookies\tvalidated ${s.validatedAt.slice(0, 16).replace('T', ' ')}\t${exp}`);
  }
  return 0;
}

function logout(arg, o) {
  if (o['forget-window']) {
    const home = store.HOME();
    for (const d of (fs.existsSync(home) ? fs.readdirSync(home) : []).filter((n) => /^profile/.test(n))) fs.rmSync(path.join(home, d), { recursive: true, force: true });
    if (require('./lib/cookies').isWsl()) {
      const W = require('./lib/appwindow');
      const lad = W.winVar('LOCALAPPDATA');
      if (lad) for (const s of ['', '-chrome', '-custom']) W.cmd('rmdir', '/s', '/q', lad + '\\anysso' + s);
    }
  }
  if (o.all) { fs.rmSync(path.join(store.HOME(), 'sessions'), { recursive: true, force: true }); return 0; }
  if (!arg) { if (o['forget-window']) return 0; throw usage('missing <url|host> (or --all)'); }
  const n = store.removeSession(targetOf(arg).host, o.account);
  logger(o)(n ? `removed ${n} session(s)` : 'no session for that host');
  return 0;
}

function consent(o) {
  store.setConsent(!o.revoke);
  return 0;
}

function doctorChecks() {
  const cookies = require('./lib/cookies');
  const wsl = cookies.isWsl();
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  add('node', P.nodeAtLeast(process.versions.node, MIN_NODE), `Node ${process.versions.node} (>= ${MIN_NODE.join('.')} required)`);
  add('sqlite', cookies.sqliteAvailable(), 'node:sqlite reads browser cookie databases');
  let pw = null;
  try { pw = require('./lib/runtime').playwright(); } catch (_) { pw = null; }
  add('playwright', !!pw, pw ? 'Playwright found' : 'npm i -g playwright');
  if (pw) {
    let exe = '';
    try { exe = pw.chromium.executablePath(); } catch (_) { exe = ''; }
    add('chromium', exe && fs.existsSync(exe), exe && fs.existsSync(exe) ? exe : 'npx playwright install --only-shell chromium');
  }
  const by = {};
  cookies.listSources().forEach((s) => { by[s.browser] = (by[s.browser] || 0) + 1; });
  add('browser_profiles', Object.keys(by).length > 0, Object.entries(by).map(([b, n]) => `${b} (${n})`).join(', ') || 'none readable');
  const W = require('./lib/appwindow');
  const cands = W.listCandidates();
  if (cands.length) add('login_window', true, `${cands[0].name} (${cands[0].exe})`);
  else {
    let osRelease = null;
    try { osRelease = fs.readFileSync('/etc/os-release', 'utf8'); } catch (_) { osRelease = null; }
    const h = P.installHint({ platform: process.platform, wsl, osRelease });
    add('login_window', false, `no Chrome or Edge; install: ${h.cmd || h.url}`);
  }
  if (wsl) add('wsl_mirrored', W.wslMirroredNow(), 'WSL networkingMode=mirrored');
  add('consent', store.hasConsent(), store.hasConsent() ? 'browser cookies may be read' : 'anysso consent');
  if (process.platform === 'linux' && !wsl) add('display', process.env.DISPLAY || process.env.WAYLAND_DISPLAY, 'display for the login window');
  let configFile = null;
  try { const f = config.resolvePath(); configFile = f ? `${f.file} (${f.origin})` : null; } catch (_) { configFile = null; }
  return { checks, info: { platform: process.platform + (wsl ? ' (WSL)' : ''), home: store.HOME(), config: configFile } };
}

function doctor(o) {
  const { checks, info } = doctorChecks();
  if (o.json) { out(JSON.stringify({ schema: SCHEMA.doctor, ok: checks.every((c) => c.ok), checks, info })); return 0; }
  for (const c of checks) out(`${c.ok ? 'ok  ' : 'MISS'} ${c.name}: ${c.detail}`);
  out(`info platform: ${info.platform}`);
  out(`info state dir: ${info.home}`);
  out(`info config: ${info.config || 'none (optional)'}`);
  return 0;
}

function configAdd(o) {
  const raw = o.site || [];
  if (raw.length !== 1) throw usage('config add needs exactly one --site \'<json object>\'');
  let site;
  try { site = JSON.parse(raw[0]); } catch (e) { throw usage('--site is not valid JSON: ' + e.message); }
  if (!site || typeof site !== 'object' || Array.isArray(site)) throw usage('--site must be a JSON object (one site entry)');
  const file = o.file ? path.resolve(o.file) : config.homeFile();
  let existing = {};
  if (fs.existsSync(file)) {
    const r = config.load(file);
    if (r.problems.length) throw new AnyssoError('usage', 'config_invalid', `existing config ${file} is invalid: ${r.problems.join('; ')}`);
    existing = r.config;
  }
  const merged = config.mergeSite(existing, site);
  const { problems } = config.validate(merged);
  if (problems.length) throw new AnyssoError('usage', 'config_invalid', 'invalid site entry: ' + problems.join('; '));
  out(JSON.stringify(site, null, 2) + '\nfile: ' + file);
  if (!o.yes) { out('dry run: pass --yes to write'); return 0; }
  config.writeFile(file, merged);
  out('written');
  return 0;
}

function configCommand(arg, o) {
  if (arg === 'add') return configAdd(o);
  if (arg && arg !== 'check') throw usage(`unknown config subcommand: ${arg} (config check | config add)`);
  let found;
  try { found = config.resolvePath(o.config); } catch (e) { throw new AnyssoError('usage', 'config_not_found', e.message); }
  if (!found) { out(`no config file (looked for --config, ./.anysso.json, ${config.homeFile()})`); return 0; }
  const { problems } = config.load(found.file);
  if (!problems.length) { out(`ok   ${found.file} (${found.origin}): valid`); return 0; }
  out(`FAIL ${found.file} (${found.origin}):\n` + problems.map((p) => '  - ' + p).join('\n'));
  return 2;
}

async function main(argv) {
  const { cmd, arg, o } = parse(argv);
  if (o.version) { out(VERSION); return 0; }
  if (o.help || !cmd || cmd === 'help') { process.stdout.write(HELP); return cmd || o.help ? 0 : 2; }
  switch (cmd) {
    case 'login': return login(targetOf(arg), o);
    case 'export': return exportSession(targetOf(arg), o);
    case 'status': return status(o);
    case 'logout': return logout(arg, o);
    case 'consent': return consent(o);
    case 'doctor': return doctor(o);
    case 'config': return configCommand(arg, o);
    default: throw usage('unknown command: ' + cmd);
  }
}

function report(e, json) {
  const known = e instanceof AnyssoError;
  const stage = known ? e.stage : 'error';
  const reason = known ? e.reason : 'unexpected';
  const message = String(e.message).split('\n')[0];
  if (json) out(JSON.stringify(failure({ stage, reason, message, ...(e.result || {}), ...(known ? e.data : {}) })));
  else process.stderr.write(`anysso: ${message}\n`);
  if (!known && process.env.ANYSSO_DEBUG) process.stderr.write(e.stack + '\n');
  return known ? e.exitCode : 1;
}

const argv = process.argv.slice(2);
main(argv).then((code) => { process.exitCode = code; }, (e) => { process.exitCode = report(e, argv.includes('--json')); });
