'use strict';
const P = require('./pure');
const config = require('./config');
const store = require('./store');
const { AnyssoError, success } = require('./contract');
const { judge, judgeCheck, markersOf } = require('./verdict');

const DEFAULT_TTL_S = 300;
const DEFAULT_TIMEOUT_S = 300;
const MAX_BROWSER_SESSIONS = 3;
const BUSY_POLL_MS = 1000;
const PLAIN_POLL_MS = 1000;
const PLAIN_LOGGED_POLLS = 2;
const PLAIN_SETTLED_POLLS = 8;
const PLAIN_MIN_LIFE_MS = 3000;
const WEAK_PROOFS = new Set(['anonymous_differs', 'heuristic']);

const noop = () => {};

function http() {
  return require('./http');
}

function loadSite(configFile, host, hostname) {
  let found;
  try {
    found = config.resolvePath(configFile);
  } catch (e) {
    throw new AnyssoError('usage', 'config_not_found', e.message);
  }
  if (!found) return { cfg: null, site: {}, file: null };
  const r = config.load(found.file);
  if (r.problems.length) throw new AnyssoError('usage', 'config_invalid', `invalid config ${found.file}: ${r.problems.join('; ')}`, { problems: r.problems });
  const site = P.matchSite(r.config, host, hostname) || {};
  return { cfg: r.config, site, file: found.file };
}

function routeOf(cfg, site, user, url, host, hostname) {
  if (!site.login || !site.login.route || site.login.mode === 'window') return null;
  if (site.login.route.includes('{user}') && !user) {
    throw new AnyssoError('usage', 'invalid_argument', `this login route needs a user: pass --user <alias> (one of: ${Object.keys(site.users || {}).join(', ')})`);
  }
  if (P.isDenylisted(cfg, host, hostname)) return { refused: 'route_refused_denylist', message: `${host} is on the config denylist` };
  if (!P.isPrivateHost(hostname) && !site.testOnly) return { refused: 'route_refused_public_host', message: `route login is limited to private hosts; mark the site "testOnly": true to allow ${host}` };
  const u = new URL(P.userRoute(site.login.route, site.users, user), url);
  if (u.origin !== new URL(url).origin) return { refused: 'route_off_origin', message: `the login route must stay on ${new URL(url).origin}` };
  return { url: u.href, id: user ? site.users[user] : null };
}

function resolveOnOrigin(raw, url, key) {
  if (!raw) return null;
  const r = P.resolveVerify(raw, url);
  if (!r) throw new AnyssoError('usage', 'invalid_argument', `${key} must resolve to ${new URL(url).origin}`);
  return r;
}

const pathsOf = (urls) => urls.map(P.pagePath).filter(Boolean);

/** Ensures a signed-in session for the target and returns its anysso.login/1 result. */
async function login(target, opts = {}) {
  const emit = opts.emit || noop;
  const url = target.href, host = target.host, hostname = target.hostname, origin = target.origin;
  const { cfg, site, file } = loadSite(opts.configFile, host, hostname);
  const user = opts.user ?? null;
  if (user !== null && !(site.users && Object.prototype.hasOwnProperty.call(site.users, user))) {
    const where = file ? `known in ${file}: ${Object.keys(site.users || {}).join(', ') || 'none'}` : `no site config found; pass --config, set ANYSSO_CONFIG or create ${config.homeFile()}`;
    throw new AnyssoError('usage', 'unknown_user', `unknown user "${user}" (${where})`);
  }
  const route = routeOf(cfg, site, user, url, host, hostname);
  const verifyUrl = resolveOnOrigin(opts.verify || site.verify, url, 'verify');
  const checkUrl = resolveOnOrigin(site.check, url, 'check');
  const run = {
    url, host, hostname, origin, user, site, route, verifyUrl, checkUrl, emit, opts,
    account: opts.account || user || 'default',
    markers: markersOf(site, { loggedIn: opts.loggedIn }),
    ttl: site.ttl ?? DEFAULT_TTL_S,
    probeMode: site.probe || 'auto',
    insecure: !!opts.insecure || !!site.insecure || P.isLoopback(hostname),
    sites: new Set([P.siteOf(hostname), ...(opts.sites || []).map(P.siteOf), ...(site.cookieSites || []).map(P.siteOf)]),
    timeoutS: Number(opts.timeout) || site.timeout || DEFAULT_TIMEOUT_S,
    trail: [], hints: [], reason: 'no_session', landed: null, anonymous: null, browser: null,
  };
  try {
    const hit = cached(run, usableSession(run));
    if (hit) return hit;
    return await store.withLock(host, run.account, () => ladder(run), { timeoutMs: run.timeoutS * 1000 + 60000 });
  } finally {
    if (run.browser) await run.browser.close();
  }
}

function browserOf(run) {
  if (!run.browser) {
    const { BrowserSession } = require('./browser');
    run.browser = new BrowserSession({ insecure: run.insecure });
  }
  return run.browser;
}

function fallbackReason(run, reason) {
  if (run.reason === 'no_session' || run.reason === 'expired') run.reason = reason;
}

function hint(run, text) {
  if (text && !run.hints.includes(text)) run.hints.push(text);
}

function learnHosts(run, urls) {
  for (const u of urls) {
    try { run.sites.add(P.siteOf(new URL(u).hostname)); } catch (_) { continue; }
  }
}

async function anonymous(run) {
  if (!run.anonymous) {
    let a;
    try { a = await http().anonymousOf(run.url, { insecure: run.insecure }); } catch (_) { a = { url: run.url, status: 0 }; }
    run.anonymous = { url: cleanUrl(a.url), status: a.status };
  }
  return run.anonymous;
}

async function httpPage(run, cookies, anon) {
  const jar = new (http().CookieJar)(cookies);
  const r = await http().request(run.url, { jar, insecure: run.insecure });
  learnHosts(run, r.trail);
  const e = http().evidenceOf(r, run.host, run.markers);
  e.anonymous = anon;
  return { verdict: judge(e, 'http'), jar, response: r };
}

async function checkState(run, check, session) {
  const headers = check.auth === 'bearer' && check.header ? { authorization: check.header } : {};
  const jar = check.auth === 'cookie' || !check.header ? new (http().CookieJar)(session.state.cookies) : null;
  try {
    const withCreds = await http().request(check.url, { jar, headers, insecure: run.insecure, maxRedirects: 0 });
    if (withCreds.status < 200 || withCreds.status >= 300) return 'invalid';
    const without = await http().request(check.url, { insecure: run.insecure, maxRedirects: 0 });
    return judgeCheck({ withStatus: withCreds.status, withoutStatus: without.status }) ? 'valid' : 'unknown';
  } catch (_) {
    return 'unknown';
  }
}

function fromBrowser(p, extra = {}) {
  return {
    state: p.state, sessionStorage: p.sessionStorage || {}, tokens: p.tokens || [], check: p.check || null,
    probe: 'browser', landed: p.landed, trail: p.trail || [], proof: p.verdict ? p.verdict.proof : 'heuristic', ...extra,
  };
}

async function browserPage(run, opts) {
  const p = await browserOf(run).probe(run.url, { markers: run.markers, ...opts });
  learnHosts(run, [...p.hosts].map((h) => 'https://' + h));
  p.trail.forEach((t) => P.pushTrail(run.trail, t));
  return p;
}

async function revalidate(run, saved) {
  const kind = saved.meta.kind;
  const check = run.checkUrl ? { url: run.checkUrl, auth: saved.meta.check && saved.meta.check.header ? 'bearer' : 'cookie', header: saved.meta.check && saved.meta.check.header } : saved.meta.check;
  const viaHttp = run.probeMode !== 'browser';
  if (viaHttp && check) {
    const state = await checkState(run, check, saved);
    if (state === 'valid') return { ...saved, tokens: saved.meta.tokens || [], check: saved.meta.check, probe: 'http', landed: saved.meta.landed || null, trail: [], proof: 'check', anonymous: saved.meta.anonymous };
    if (state === 'invalid') return null;
  }
  if (viaHttp && kind === 'cookie' && saved.meta.probe !== 'browser') {
    const anon = saved.meta.anonymous || await anonymous(run);
    const h = await httpPage(run, saved.state.cookies, anon);
    if (h.verdict.state === 'logged') {
      return { state: { cookies: h.jar.list(), origins: saved.state.origins || [] }, sessionStorage: saved.sessionStorage, tokens: saved.meta.tokens || [], check: saved.meta.check, probe: 'http', landed: P.pagePath(h.response.url), trail: pathsOf(h.response.trail), proof: h.verdict.proof, anonymous: anon };
    }
    if (h.verdict.state !== 'inconclusive') return null;
  }
  const p = await browserPage(run, { state: saved.state, sessionStorage: saved.sessionStorage, learn: !saved.meta.check });
  if (p.verdict.state !== 'logged') return null;
  return fromBrowser(p, { check: p.check || saved.meta.check, tokens: [...(saved.meta.tokens || []), ...p.tokens], anonymous: saved.meta.anonymous });
}

function routeHint(run, landed) {
  const who = run.user ? `user "${run.user}" (id ${run.route.id})` : 'the configured user';
  if (landed && P.isLoginUrl('https://' + landed)) return `the login route for ${who} ended on ${landed}: does that test user exist in this environment?`;
  return `the login route for ${who} ran, but ${landed || 'the target'} shows no sign-in proof: check that the URL is a page that requires sign-in and that the loggedIn marker exists on it`;
}

function cleanUrl(url) {
  try { const u = new URL(url); return u.origin + u.pathname; } catch (_) { return null; }
}

async function routeLogin(run) {
  if (run.probeMode !== 'browser') {
    const jar = new (http().CookieJar)();
    const first = await http().request(run.route.url, { jar, insecure: run.insecure, stayOn: run.origin });
    pathsOf(first.trail).forEach((t) => P.pushTrail(run.trail, t));
    if (first.offOrigin) {
      let away = null;
      try { away = new URL(first.headers.location, first.url).host; } catch (_) { away = 'another host'; }
      run.reason = 'route_off_origin';
      hint(run, `the login route redirects to ${away}; a login route must sign in on ${run.origin}`);
      run.emit('strategy', false, { name: 'route', reason: 'route_off_origin' });
      return null;
    }
    if (first.setCookie) {
      const anon = await anonymous(run);
      const h = await httpPage(run, jar.list(), anon);
      pathsOf(h.response.trail).forEach((t) => P.pushTrail(run.trail, t));
      if (h.verdict.state === 'logged') {
        return { state: { cookies: h.jar.list(), origins: [] }, sessionStorage: {}, tokens: [], check: null, probe: 'http', landed: P.pagePath(h.response.url), trail: run.trail, proof: h.verdict.proof, anonymous: anon };
      }
      if (h.verdict.state === 'login') return routeFailed(run, P.pagePath(h.response.url));
    } else if (first.trail.length > 1 && judge(http().evidenceOf(first, run.host, run.markers), 'http').state === 'login') {
      return routeFailed(run, P.pagePath(first.url));
    }
  }
  const p = await browserPage(run, { visitFirst: run.route.url, learn: true });
  if (p.verdict.state === 'logged') return fromBrowser(p, { anonymous: run.anonymous });
  return routeFailed(run, p.landed, p.verdict.state === 'login' ? 'route_landed_on_login' : 'route_not_authenticated');
}

function routeFailed(run, landed, reason = 'route_landed_on_login') {
  run.reason = reason;
  run.landed = landed;
  hint(run, routeHint(run, landed));
  run.emit('strategy', false, { name: 'route', reason, landed });
  return null;
}

async function browserCookies(run) {
  if (!store.hasConsent()) {
    fallbackReason(run, 'no_consent');
    run.emit('strategy', false, { name: 'browser_cookies', reason: 'no_consent' });
    return null;
  }
  const cookies = require('./cookies');
  const sources = cookies.readSessions([...run.sites], { log: noop });
  if (!sources.length) {
    fallbackReason(run, 'no_browser_session');
    run.emit('strategy', false, { name: 'browser_cookies', reason: 'no_browser_session' });
    return null;
  }
  for (const src of sources.slice(0, MAX_BROWSER_SESSIONS)) {
    if (run.probeMode !== 'browser') {
      const anon = await anonymous(run);
      const h = await httpPage(run, src.cookies, anon);
      if (h.verdict.state === 'logged') {
        return { state: { cookies: h.jar.list(), origins: [] }, sessionStorage: {}, tokens: [], check: null, probe: 'http', landed: P.pagePath(h.response.url), trail: pathsOf(h.response.trail), proof: h.verdict.proof, anonymous: anon };
      }
      if (h.verdict.state !== 'inconclusive') { run.emit('strategy', false, { name: 'browser_cookies', reason: 'browser_session_rejected', browser: src.browser }); continue; }
    }
    const p = await browserPage(run, { cookies: src.cookies, learn: true });
    if (p.verdict.state === 'logged') return fromBrowser(p, { anonymous: run.anonymous });
    run.emit('strategy', false, { name: 'browser_cookies', reason: 'browser_session_rejected', browser: src.browser });
  }
  fallbackReason(run, 'browser_session_rejected');
  return null;
}

/** Signs in through a browser window with no debugging switch, then reads its cookies and proves them headless; null when the controlled window must take over. */
async function plainWindow(run, timeoutMs) {
  const A = require('./appwindow');
  const cookies = require('./cookies');
  if (run.insecure || run.site.afterLogin || !cookies.sqliteAvailable()) return null;
  const startUrl = (run.site.login && run.site.login.start && P.resolveAfterLogin(run.site.login.start, run.url)) || run.url;
  const w = await A.openPlainWindow(startUrl, { box: A.popupBox(run.opts.windowSize) });
  if (!w) return null;
  const targetSite = P.siteOf(new URL(run.url).hostname);
  let landed = null, seen = null, count = 0;
  const pages = [];
  try {
    run.emit('window_open', true, { name: w.candidate.name, mode: 'plain' });
    run.emit('waiting_login', true, { url: P.pagePath(startUrl) });
    for (const t0 = Date.now(); !landed && !w.exited();) {
      if (Date.now() - t0 > timeoutMs) throw new AnyssoError('timeout', 'timeout', `login not detected within ${Math.round(timeoutMs / 1000)}s`);
      const urls = A.pageUrls(w);
      urls.forEach((u) => { P.addTrail(run.trail, u); pages.push(u); });
      const page = pages[pages.length - 1] || null;
      count = page && page === seen && !urls.length ? count + 1 : 1;
      seen = page;
      const back = P.plainLanded(pages, targetSite);
      if ((back && count >= PLAIN_LOGGED_POLLS) || (page && P.onTargetPage(page, targetSite) && count >= PLAIN_SETTLED_POLLS)) landed = page;
      else await new Promise((r) => setTimeout(r, PLAIN_POLL_MS));
    }
  } finally {
    await A.closePlainWindow(w);
  }
  if (!landed && Date.now() - w.startedAt < PLAIN_MIN_LIFE_MS) return null;
  const found = cookies.readProfile(w.candidate.profile, w.candidate.name, [...run.sites]);
  const p = found.length ? await browserOf(run).probe(run.url, { state: { cookies: found, origins: [] }, markers: run.markers, learn: true }) : null;
  if (p && p.verdict.state === 'logged') {
    run.emit('logged_in', true, { url: P.pagePath(landed || run.url), by: landed ? 'net_log' : 'window_closed' });
    return { state: p.state, sessionStorage: p.sessionStorage, tokens: p.tokens, check: p.check, probe: 'browser', landed: p.landed, trail: run.trail, proof: 'heuristic', anonymous: run.anonymous };
  }
  if (!landed) throw new AnyssoError('window_closed_by_user', 'window_closed_by_user', 'login window closed before login finished');
  run.emit('strategy', false, { name: 'plain_window', reason: 'not_signed_in_after_close' });
  return null;
}

async function loginWindow(run) {
  const { acquireLock, killAll } = require('./appwindow');
  const B = require('./browser');
  const timeoutMs = run.timeoutS * 1000;
  const t0 = Date.now();
  let lock = acquireLock(run.host);
  const onSignal = (sig) => { killAll(); if (lock.release) lock.release(); process.exit(128 + (sig === 'SIGINT' ? 2 : 15)); };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  try {
    if (lock.busy) {
      run.emit('busy', false, lock.busy);
      while ((lock = acquireLock(run.host)).busy) {
        if (Date.now() - t0 > timeoutMs) throw new AnyssoError('timeout', 'timeout', `another login window stayed open for ${Math.round(timeoutMs / 1000)}s`, { busy: lock.busy });
        await new Promise((r) => setTimeout(r, BUSY_POLL_MS));
      }
    }
    const plain = await plainWindow(run, Math.max(1000, timeoutMs - (Date.now() - t0)));
    if (plain) return plain;
    const w = await B.loginWindow(run.url, {
      selector: run.markers.selector, insecure: run.insecure, timeoutMs: Math.max(1000, timeoutMs - (Date.now() - t0)), log: noop,
      size: run.opts.windowSize, afterLogin: run.site.afterLogin, start: run.site.login && run.site.login.start, title: run.opts.title || (run.user ? `Sign in as ${run.user} to ${run.host}` : undefined), emit: run.emit,
    });
    learnHosts(run, [...w.hosts].map((h) => 'https://' + h));
    (w.trail || []).forEach((t) => P.pushTrail(run.trail, t));
    return { state: w.state, sessionStorage: w.sessionStorage || {}, tokens: w.tokens || [], check: w.check || null, probe: 'browser', landed: w.landed, trail: run.trail, proof: 'heuristic', anonymous: run.anonymous };
  } catch (e) {
    if (e.last) hint(run, P.hintOwnLoginForm({ state: e.last.state, host: run.host, hasStart: !!(run.site.login && run.site.login.start) }));
    if (e instanceof AnyssoError) Object.assign(e.data, { trail: e.trail || run.trail, hints: run.hints, landed: e.last && e.last.url ? P.pagePath(e.last.url) : null });
    throw e;
  } finally {
    if (lock.release) lock.release();
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
  }
}

async function verifies(run, candidate, kind) {
  if (!run.verifyUrl) return true;
  if (kind === 'cookie' && candidate.probe === 'http') {
    const r = await http().request(run.verifyUrl, { jar: new (http().CookieJar)(candidate.state.cookies), insecure: run.insecure });
    return judge(http().evidenceOf(r, run.host, run.markers), 'browser').state === 'logged';
  }
  const p = await browserOf(run).probe(run.verifyUrl, { state: candidate.state, sessionStorage: candidate.sessionStorage, markers: run.markers });
  return p.verdict.state === 'logged';
}

async function finish(run, candidate, method) {
  const state = P.filterState(candidate.state, [...run.sites]);
  const sessionStorage = Object.fromEntries(Object.entries(candidate.sessionStorage || {}).filter(([o]) => {
    try { return run.sites.has(P.siteOf(new URL(o).hostname)); } catch (_) { return false; }
  }));
  const kind = store.kindOf(state, sessionStorage, run.origin);
  if (!(await verifies(run, { ...candidate, state, sessionStorage }, kind))) {
    run.reason = 'verify_failed';
    hint(run, P.hintHandshake({ trail: candidate.trail || [], host: run.host }));
    hint(run, `${P.pagePath(run.verifyUrl)} did not open signed in with the ${method} session: check the verify page and the user`);
    run.emit('strategy', false, { name: method, reason: 'verify_failed' });
    return null;
  }
  const tokens = [...(candidate.tokens || [])].filter((t, i, all) => all.lastIndexOf(t) === i);
  const validatedAt = new Date().toISOString();
  const meta = {
    host: run.host, origin: run.origin, user: run.user, method, kind, probe: candidate.probe, validatedAt,
    expiresAt: store.expiresAtOf(state.cookies), anonymous: candidate.anonymous || run.anonymous || null,
    check: candidate.check || null, tokens, landed: candidate.landed || null, verify: run.verifyUrl,
  };
  const files = store.saveSession(run.host, run.account, { state, sessionStorage, meta });
  if (WEAK_PROOFS.has(candidate.proof) && !run.markers.selector && !run.markers.loggedInText) {
    hint(run, `prove the sign-in with a marker only signed-in users see: anysso config add --site '{"match":"${run.host}","loggedIn":"<css selector>"}' --yes`);
  }
  run.emit('strategy', true, { name: method, probe: candidate.probe });
  run.emit('saved', true, { kind, verified: !!run.verifyUrl });
  return resultOf(run, { method, kind, probe: candidate.probe, validatedAt, expiresAt: meta.expiresAt, files, landed: candidate.landed });
}

function resultOf(run, f) {
  return success({ ...f, host: run.host, origin: run.origin, account: run.account, user: run.user, trail: run.trail, hints: run.hints, events: run.opts.eventsFile || null });
}

function usableSession(run) {
  const saved = run.opts.fresh ? null : store.loadSession(run.host, run.account);
  return saved && (saved.meta.user ?? null) === run.user ? saved : null;
}

function cached(run, usable) {
  const fresh = usable && run.ttl > 0 && Date.now() - Date.parse(usable.meta.validatedAt) < run.ttl * 1000;
  const alive = usable && (!usable.meta.expiresAt || Date.parse(usable.meta.expiresAt) > Date.now());
  const verified = usable && (!run.verifyUrl || usable.meta.verify === run.verifyUrl);
  if (!(fresh && alive && verified)) return null;
  run.emit('strategy', true, { name: 'cached' });
  return resultOf(run, { method: 'cached', kind: usable.meta.kind, probe: usable.meta.probe, validatedAt: usable.meta.validatedAt, expiresAt: usable.meta.expiresAt, files: usable.files, landed: usable.meta.landed || null });
}

async function ladder(run) {
  const usable = usableSession(run);
  const hit = cached(run, usable);
  if (hit) return hit;
  if (usable) {
    const c = await revalidate(run, usable);
    if (c) { const r = await finish(run, c, 'saved'); if (r) return r; }
    else { run.reason = 'expired'; run.emit('strategy', false, { name: 'saved', reason: 'expired' }); }
  } else {
    run.emit('strategy', false, { name: 'saved', reason: 'no_session' });
  }
  if (run.route && run.route.refused) {
    run.reason = run.route.refused;
    hint(run, run.route.message);
    run.emit('strategy', false, { name: 'route', reason: run.route.refused });
  } else if (run.route) {
    const c = await routeLogin(run);
    if (c) { const r = await finish(run, c, 'route'); if (r) return r; }
  }
  if (!run.opts.noBrowser && run.user === null) {
    const c = await browserCookies(run);
    if (c) { const r = await finish(run, c, 'browser'); if (r) return r; }
  }
  if (run.opts.noWindow) {
    if (run.reason === 'verify_failed') throw new AnyssoError('verify_failed', 'verify_failed', 'signed in, but the verify page did not open signed in', { landed: run.landed, trail: run.trail, hints: run.hints });
    if (run.reason === 'no_consent') hint(run, 'ask the user to run `anysso consent` to reuse their browser session, or configure a login route');
    throw new AnyssoError('not_logged_in', run.reason, `not signed in to ${run.host} and --no-window was given`, { landed: run.landed, trail: run.trail, hints: run.hints });
  }
  const c = await loginWindow(run);
  const r = await finish(run, c, 'window');
  if (r) return r;
  throw new AnyssoError('verify_failed', 'verify_failed', 'verify rejected the session', { landed: c.landed, trail: run.trail, hints: run.hints });
}

module.exports = { login };
