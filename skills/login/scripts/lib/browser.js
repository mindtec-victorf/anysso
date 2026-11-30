'use strict';
const P = require('./pure');
const { playwright } = require('./runtime');
const { judge, judgeCheck } = require('./verdict');
const { request } = require('./http');
const { initScriptSource, SEED_KEY } = require('./store');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const POLL_MS = 1000;
const NAV_TIMEOUT_MS = 30000;
const PROBE_BUDGET_MS = 12000;
const QUIET_MS = 300;
const SETTLE_TICK_MS = 50;
const QUIET_CAP_MS = 5000;
const LOGGED_POLLS = 2;
const STUCK_POLLS = 3;
const MAX_REOPENS = 2;
const REFOCUS_MS = 10000;
const BLOCKED = new Set(['image', 'font', 'media']);
const NO_MARKERS = { selector: null, loggedInText: null, loggedOutText: null, loggedOutSelector: null };

const docStatus = new WeakMap();

/** Records the HTTP status of each page's latest main document. */
function trackStatus(page) {
  page.on('response', (r) => {
    try { if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) docStatus.set(page, r.status()); } catch (_) { return; }
  });
}

/** Observes one page and judges whether it shows a signed-in session. */
async function snapshot(page, targetHost, markers = NO_MARKERS) {
  const url = page.url();
  let hasPassword = false, loggedIn = null, loggedOut = null;
  try {
    hasPassword = await page.evaluate(() => [...document.querySelectorAll('input[type=password]')].some((e) => e.getClientRects().length > 0));
    const html = markers.loggedInText || markers.loggedOutText ? await page.content() : '';
    if (markers.loggedInText) loggedIn = markers.loggedInText.test(html);
    else if (markers.selector) loggedIn = (await page.$(markers.selector)) !== null;
    if (markers.loggedOutText) loggedOut = markers.loggedOutText.test(html);
    else if (markers.loggedOutSelector) loggedOut = (await page.$(markers.loggedOutSelector)) !== null;
  } catch (_) {
    hasPassword = false;
  }
  const verdict = judge({ url, targetHost, status: docStatus.get(page) || 200, hasPassword, loggedIn, loggedOut, anonymous: null }, 'browser');
  return { url, state: verdict.state, verdict };
}

/** Collects the hosts and the trail a context's pages navigate through. */
function trackHosts(ctx, hosts, trail) {
  const watch = (page) => page.on('framenavigated', (f) => {
    if (f !== page.mainFrame()) return;
    try { const h = new URL(f.url()).hostname; if (h) hosts.add(h); } catch (_) { return; }
    if (trail) P.addTrail(trail, f.url());
  });
  ctx.pages().forEach(watch);
  ctx.on('page', watch);
}

/** Collects the bearer tokens the application sends, newest last. */
function trackTokens(ctx, tokens) {
  ctx.on('request', (req) => {
    let t = null;
    try { t = P.bearerOf(req.headers().authorization); } catch (_) { return; }
    if (t && tokens[tokens.length - 1] !== t) { const i = tokens.indexOf(t); if (i >= 0) tokens.splice(i, 1); tokens.push(t); }
  });
}

/** Keeps the latest authenticated JSON GET the application makes on the target's site. */
function trackChecks(ctx, targetSite) {
  const seen = { last: null };
  ctx.on('response', async (res) => {
    try {
      const req = res.request();
      if (!['fetch', 'xhr'].includes(req.resourceType()) || req.method() !== 'GET') return;
      if (res.status() < 200 || res.status() >= 300 || !/json/i.test(res.headers()['content-type'] || '')) return;
      const u = new URL(req.url());
      if (P.siteOf(u.hostname) !== targetSite) return;
      const h = await req.allHeaders();
      const bearer = /^Bearer\s+\S+$/i.test(h.authorization || '');
      const auth = bearer ? 'bearer' : h.cookie ? 'cookie' : null;
      if (auth) seen.last = { url: u.href, auth, header: bearer ? h.authorization : null, status: res.status() };
    } catch (_) {
      return;
    }
  });
  return seen;
}

/** Confirms that a candidate endpoint refuses a request without credentials. */
async function confirmCheck(candidate, insecure) {
  if (!candidate) return null;
  try {
    const anon = await request(candidate.url, { insecure, maxRedirects: 0 });
    return judgeCheck({ withStatus: candidate.status, withoutStatus: anon.status }) ? { url: candidate.url, auth: candidate.auth, header: candidate.header } : null;
  } catch (_) {
    return null;
  }
}

/** Reads the sessionStorage of the context's pages that sit on the given site. */
async function captureSessionStorage(ctx, targetSite) {
  const out = {};
  for (const page of ctx.pages()) {
    let u;
    try { u = new URL(page.url()); } catch (_) { continue; }
    if (!/^https?:$/.test(u.protocol) || P.siteOf(u.hostname) !== targetSite) continue;
    try {
      const entries = await page.evaluate((skip) => Object.entries(sessionStorage).filter(([k]) => k !== skip), SEED_KEY);
      if (entries.length) out[u.origin] = Object.fromEntries(entries);
    } catch (_) {
      continue;
    }
  }
  return out;
}

function fulfilledHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) out[k] = Array.isArray(v) ? v.join('\n') : String(v);
  return out;
}

/** Serves the target host's HTTPS requests through a client that accepts its certificate, leaving every other host strict. */
async function scopeInsecure(ctx, targetHost) {
  await ctx.route((u) => u.protocol === 'https:' && u.host === targetHost, async (route) => {
    const req = route.request();
    try {
      const headers = Object.fromEntries(Object.entries(await req.allHeaders()).filter(([k]) => !k.startsWith(':')));
      headers['accept-encoding'] = 'identity';
      const r = await request(req.url(), { insecure: true, method: req.method(), headers, body: req.postDataBuffer(), maxRedirects: 0, raw: true });
      await route.fulfill({ status: r.status, headers: fulfilledHeaders(r.headers), body: r.raw });
    } catch (_) {
      await route.abort('failed').catch(() => null);
    }
  });
}

function inflightCounter(ctx) {
  const c = { n: 0, last: Date.now() };
  const up = () => { c.n++; c.last = Date.now(); };
  const down = () => { c.n = Math.max(0, c.n - 1); c.last = Date.now(); };
  ctx.on('request', up);
  ctx.on('requestfinished', down);
  ctx.on('requestfailed', down);
  return c;
}

/** Waits for the page to load and then for its network and URL to stay still. */
async function settle(page, inflight, deadline) {
  await page.waitForLoadState('load', { timeout: Math.max(1, deadline - Date.now()) }).catch(() => null);
  const cap = Math.min(deadline, Date.now() + QUIET_CAP_MS);
  let url = page.url();
  let since = Date.now();
  while (Date.now() < cap) {
    await sleep(SETTLE_TICK_MS);
    if (page.url() !== url || inflight.n > 0) { url = page.url(); since = Math.max(Date.now(), inflight.last); continue; }
    if (Date.now() - Math.max(since, inflight.last) >= QUIET_MS) return;
  }
}

function samePage(a, b) {
  try { const x = new URL(a), y = new URL(b); return x.origin === y.origin && x.pathname === y.pathname; } catch (_) { return false; }
}

/** One headless Chromium shared by every check of a login run. */
class BrowserSession {
  constructor({ insecure }) {
    this.insecure = !!insecure;
    this.browser = null;
  }

  /** Opens the target in a fresh context with the given session and reports what it proves. */
  async probe(url, { state, cookies, sessionStorage, markers = NO_MARKERS, visitFirst, learn = false } = {}) {
    if (!this.browser) this.browser = await playwright().chromium.launch();
    const targetHost = new URL(url).host;
    const targetSite = P.siteOf(new URL(url).hostname);
    const ss = state ? { cookies: state.cookies || [], origins: state.origins || [] } : undefined;
    const ctx = await this.browser.newContext({ storageState: ss });
    try {
      if (this.insecure) await scopeInsecure(ctx, targetHost);
      await ctx.route('**/*', (route) => (BLOCKED.has(route.request().resourceType()) ? route.abort() : route.fallback()));
      if (cookies && cookies.length) await ctx.addCookies(cookies);
      if (sessionStorage && Object.keys(sessionStorage).length) await ctx.addInitScript({ content: initScriptSource(sessionStorage) });
      const hosts = new Set(), tokens = [], trail = [];
      trackHosts(ctx, hosts, trail);
      trackTokens(ctx, tokens);
      const checks = learn ? trackChecks(ctx, targetSite) : null;
      const inflight = inflightCounter(ctx);
      const page = await ctx.newPage();
      trackStatus(page);
      const deadline = Date.now() + PROBE_BUDGET_MS;
      if (visitFirst) {
        await page.goto(visitFirst, { waitUntil: 'commit', timeout: NAV_TIMEOUT_MS }).catch(() => null);
        await settle(page, inflight, deadline);
      }
      if (!visitFirst || !samePage(page.url(), url)) {
        await page.goto(url, { waitUntil: 'commit', timeout: NAV_TIMEOUT_MS }).catch(() => null);
        await settle(page, inflight, deadline);
      }
      const snap = await snapshot(page, targetHost, markers);
      const logged = snap.state === 'logged';
      return {
        verdict: snap.verdict,
        landed: P.pagePath(page.url()),
        trail, hosts, tokens,
        state: await ctx.storageState(),
        sessionStorage: logged ? await captureSessionStorage(ctx, targetSite) : {},
        check: logged && checks ? await confirmCheck(checks.last, this.insecure) : null,
      };
    } finally {
      await ctx.close().catch(() => null);
    }
  }

  /** Closes the shared Chromium. */
  async close() {
    if (this.browser) await this.browser.close().catch(() => null);
    this.browser = null;
  }
}

function keepTitle(t) {
  const set = () => { if (!document.title.startsWith(t)) document.title = t + (document.title ? ' \u2014 ' + document.title : ''); };
  set();
  new MutationObserver(set).observe(document, { subtree: true, childList: true, characterData: true });
}

function waitEnter() {
  if (!process.stdin.isTTY) return new Promise(() => {});
  return new Promise((resolve) => {
    const rl = require('readline').createInterface({ input: process.stdin });
    rl.once('line', () => { rl.close(); resolve('enter'); });
  });
}

/** Shows the login window and waits until the user signs in to the target. */
async function loginWindow(url, { selector, insecure, timeoutMs, log, size, afterLogin, start, title, emit = () => {} }) {
  const { openAppWindow, popupBox, refocus } = require('./appwindow');
  const { AnyssoError } = require('./contract');
  const targetHost = new URL(url).host;
  const targetSite = P.siteOf(new URL(url).hostname);
  let reopenUrl = url;
  if (afterLogin) {
    reopenUrl = P.resolveAfterLogin(afterLogin, url);
    if (!reopenUrl) { log(`afterLogin ${afterLogin} is not on ${targetSite} — ignored`); reopenUrl = url; }
  }
  let startUrl = url;
  if (start) {
    startUrl = P.resolveAfterLogin(start, url);
    if (!startUrl) { log(`login.start ${start} is not on ${targetSite} — ignored`); startUrl = url; }
  }
  const tag = '\u{1F510} ' + (title || `Sign in to ${targetHost}`);
  const hosts = new Set();
  const tokens = [];
  const trail = [];
  let last = null;
  let win = null;
  try {
    win = await openAppWindow(startUrl, { box: popupBox(size), title: tag, emit });
    if (insecure) {
      await scopeInsecure(win.ctx, targetHost);
      await win.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => null);
    }
    let closed = false;
    win.browser.on('disconnected', () => { closed = true; });
    trackHosts(win.ctx, hosts, trail);
    trackTokens(win.ctx, tokens);
    const checks = trackChecks(win.ctx, targetSite);
    win.ctx.pages().forEach((pg) => P.addTrail(trail, pg.url()));
    win.ctx.pages().forEach(trackStatus);
    win.ctx.on('page', trackStatus);
    emit('waiting_login', true, { url: P.pagePath(win.page.url()) });
    let refocused = false;
    log(`login window open — sign in to ${targetHost}` + (process.stdin.isTTY ? ' (or press ENTER when done)' : ''));
    let enter = false;
    waitEnter().then(() => { enter = true; });
    const seen = new Map();
    let reopened = 0;
    for (const t0 = Date.now(); Date.now() - t0 < timeoutMs;) {
      if (enter) { emit('logged_in', true, { url: last ? P.pagePath(last.url) : null, polls: 0, by: 'enter' }); break; }
      const pages = closed ? [] : win.ctx.pages();
      if (!pages.length) throw new AnyssoError('window_closed_by_user', 'window_closed_by_user', 'login window closed before login finished');
      let ok = false;
      for (const page of pages) {
        const s = await snapshot(page, targetHost, { ...NO_MARKERS, selector: selector || null });
        last = s;
        P.addTrail(trail, s.url);
        const prev = seen.get(page);
        const count = prev && prev.url === s.url && prev.state === s.state ? prev.count + 1 : 1;
        seen.set(page, { ...s, count });
        if (s.state === 'logged' && count >= LOGGED_POLLS) { ok = true; emit('logged_in', true, { url: P.pagePath(s.url), polls: count }); break; }
        let u = null;
        try { u = new URL(s.url); } catch (_) { }
        if (s.state === 'elsewhere' && u && /^https?:$/.test(u.protocol) && P.siteOf(u.hostname) === targetSite &&
            !P.isLoginUrl(s.url) && count >= STUCK_POLLS && reopened < MAX_REOPENS) {
          reopened++;
          log(`landed on ${u.host} — opening ${new URL(reopenUrl).host}`);
          page.goto(reopenUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS }).catch(() => {});
          seen.delete(page);
        }
      }
      if (ok) {
        hosts.add(new URL(url).hostname);
        return { state: await win.ctx.storageState(), sessionStorage: await captureSessionStorage(win.ctx, targetSite), check: await confirmCheck(checks.last, insecure), hosts, tokens, trail, landed: P.pagePath(last ? last.url : url) };
      }
      const due = !refocused && Date.now() - t0 >= REFOCUS_MS;
      const focused = due && !win.page.isClosed() ? await win.page.evaluate(() => document.hasFocus()).catch(() => null) : null;
      if (P.shouldRefocus({ elapsedMs: Date.now() - t0, afterMs: REFOCUS_MS, refocused, focused })) {
        refocused = true;
        await refocus(win.ctx, win.page);
        emit('window_refocused', true, { afterMs: Date.now() - t0 });
      }
      await sleep(POLL_MS);
    }
    if (!enter) throw new AnyssoError('timeout', 'timeout', `login not detected within ${Math.round(timeoutMs / 1000)}s`);
    hosts.add(new URL(url).hostname);
    return { state: await win.ctx.storageState(), sessionStorage: await captureSessionStorage(win.ctx, targetSite), check: await confirmCheck(checks.last, insecure), hosts, tokens, trail, landed: P.pagePath(last ? last.url : url) };
  } catch (e) {
    e.trail = trail; e.last = last;
    throw e;
  } finally {
    if (win) await win.close();
  }
}

module.exports = { BrowserSession, loginWindow, keepTitle };
