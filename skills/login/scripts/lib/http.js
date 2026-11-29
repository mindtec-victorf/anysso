'use strict';
const http = require('http');
const { cookieMatchesUrl } = require('./pure');

const MAX_BODY = 1024 * 1024;
const TIMEOUT_MS = 30000;
const DEADLINE_MS = 30000;

function parseSetCookie(line, url) {
  const [pair, ...attrs] = line.split(';');
  const eq = pair.indexOf('=');
  if (eq < 1) return null;
  const u = new URL(url);
  const c = { name: pair.slice(0, eq).trim(), value: pair.slice(eq + 1).trim(), domain: u.hostname, path: null, expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' };
  for (const a of attrs) {
    const i = a.indexOf('=');
    const k = (i < 0 ? a : a.slice(0, i)).trim().toLowerCase();
    const v = i < 0 ? '' : a.slice(i + 1).trim();
    if (k === 'domain' && v) {
      const d = v.replace(/^\./, '').toLowerCase();
      if (u.hostname !== d && !u.hostname.endsWith('.' + d)) return null;
      c.domain = '.' + d;
    } else if (k === 'path' && v.startsWith('/')) c.path = v;
    else if (k === 'max-age' && /^-?\d+$/.test(v)) c.expires = Number(v) <= 0 ? 0 : Math.floor(Date.now() / 1000) + Number(v);
    else if (k === 'expires' && c.expires === -1 && !Number.isNaN(Date.parse(v))) c.expires = Math.floor(Date.parse(v) / 1000);
    else if (k === 'httponly') c.httpOnly = true;
    else if (k === 'secure') c.secure = true;
    else if (k === 'samesite' && /^(strict|lax|none)$/i.test(v)) c.sameSite = v[0].toUpperCase() + v.slice(1).toLowerCase();
  }
  if (!c.path) c.path = u.pathname.lastIndexOf('/') > 0 ? u.pathname.slice(0, u.pathname.lastIndexOf('/')) : '/';
  return c;
}

/** Holds the cookies of one session and answers which of them a URL receives. */
class CookieJar {
  constructor(cookies = []) {
    this.cookies = new Map();
    for (const c of cookies) this.cookies.set(`${c.name}|${c.domain}|${c.path}`, { ...c });
  }

  /** Records the Set-Cookie headers of a response from the given URL. */
  store(setCookie, url) {
    for (const line of setCookie || []) {
      const c = parseSetCookie(line, url);
      if (!c) continue;
      const key = `${c.name}|${c.domain}|${c.path}`;
      if (c.expires !== -1 && c.expires <= Date.now() / 1000) this.cookies.delete(key);
      else this.cookies.set(key, c);
    }
  }

  /** Cookie header value a request to the URL carries. */
  header(url) {
    return [...this.cookies.values()].filter((c) => cookieMatchesUrl(c, url))
      .sort((a, b) => b.path.length - a.path.length).map((c) => `${c.name}=${c.value}`).join('; ');
  }

  /** Every live cookie in Playwright's cookie format. */
  list() {
    const now = Date.now() / 1000;
    return [...this.cookies.values()].filter((c) => c.expires === -1 || c.expires > now)
      .map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expires, httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite }));
  }
}

function once(url, { method, headers, body, rejectUnauthorized, cap, deadlineMs }) {
  const u = new URL(url);
  const lib = u.protocol === 'https:' ? require('https') : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { method, headers, rejectUnauthorized, timeout: TIMEOUT_MS }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (d) => {
        if (size >= cap) return;
        chunks.push(d.subarray(0, cap - size));
        size += Math.min(d.length, cap - size);
        if (size >= cap) { res.destroy(); finish(); }
      });
      let done = false;
      const finish = () => { if (!done) { done = true; clearTimeout(deadline); const raw = Buffer.concat(chunks); resolve({ status: res.statusCode, headers: res.headers, raw, body: raw.toString('utf8'), truncated: size >= cap }); } };
      res.on('end', finish);
      res.on('close', finish);
      res.on('error', (e) => { if (!done) reject(e); });
    });
    const deadline = setTimeout(() => req.destroy(new Error(`no complete answer within ${Math.round(deadlineMs / 1000)}s`)), deadlineMs);
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('close', () => clearTimeout(deadline));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** Performs a request that follows redirects by hand, keeping cookies in the jar at every hop. */
async function request(url, { jar = null, insecure = false, method = 'GET', headers = {}, body = null, maxRedirects = 10, raw = false, stayOn = null, deadlineMs = DEADLINE_MS } = {}) {
  const firstHost = new URL(url).host;
  const trail = [];
  let setCookie = false;
  let current = url;
  for (let hop = 0; ; hop++) {
    trail.push(current);
    const h = { 'user-agent': 'anysso', accept: 'text/html,application/json;q=0.9,*/*;q=0.8', ...headers };
    const cookie = jar && jar.header(current);
    if (cookie) h.cookie = cookie;
    let r;
    try {
      r = await once(current, { method, headers: h, body, rejectUnauthorized: !(insecure && new URL(current).host === firstHost), cap: raw ? Infinity : MAX_BODY, deadlineMs });
    } catch (e) {
      const { AnyssoError } = require('./contract');
      throw new AnyssoError('error', 'network_error', `cannot reach ${new URL(current).host}: ${e.message || e.code || 'connection failed'}`);
    }
    const sc = r.headers['set-cookie'];
    if (sc && sc.length) { setCookie = true; if (jar) jar.store(sc, current); }
    if (r.status >= 300 && r.status < 400 && r.headers.location && hop < maxRedirects) {
      const next = new URL(r.headers.location, current);
      if (stayOn && next.origin !== stayOn) return { status: r.status, url: current, body: r.body, raw: r.raw, headers: r.headers, trail, setCookie, truncated: r.truncated, offOrigin: true };
      current = next.href;
      if (r.status === 303 || ((r.status === 301 || r.status === 302) && method !== 'GET' && method !== 'HEAD')) { method = 'GET'; body = null; }
      continue;
    }
    return { status: r.status, url: current, body: r.body, raw: r.raw, headers: r.headers, trail, setCookie, truncated: r.truncated, offOrigin: false };
  }
}

function selectorIn(selector, body) {
  const m = /^([#.])([A-Za-z_][\w-]*)$/.exec(selector || '');
  if (!m) return null;
  const name = m[2].replace(/[-]/g, '\\-');
  return m[1] === '#'
    ? new RegExp(`\\bid\\s*=\\s*["']?${name}(["'\\s>]|$)`).test(body)
    : new RegExp(`\\bclass\\s*=\\s*["'][^"']*(^|\\s|["'])${name}(\\s|["'])`).test(body);
}

function markerIn(text, selector, body, truncated) {
  const found = text ? text.test(body) : selectorIn(selector, body);
  if (found) return true;
  return text && !truncated ? false : null;
}

/** Turns an HTTP response into the evidence the login verdict reads. */
function evidenceOf(response, targetHost, markers) {
  const body = response.body || '';
  return {
    url: response.url, targetHost, status: response.status,
    hasPassword: /<input\b[^>]*\btype\s*=\s*["']?password/i.test(body),
    loggedIn: markerIn(markers.loggedInText, markers.selector, body, response.truncated),
    loggedOut: markerIn(markers.loggedOutText, markers.loggedOutSelector, body, response.truncated),
    anonymous: null,
    markerDeclared: !!(markers.selector || markers.loggedInText),
  };
}

/** Where a visitor without any session lands when opening the URL. */
async function anonymousOf(url, { insecure = false } = {}) {
  const r = await request(url, { insecure });
  return { url: r.url, status: r.status };
}

module.exports = { CookieJar, request, evidenceOf, anonymousOf };
