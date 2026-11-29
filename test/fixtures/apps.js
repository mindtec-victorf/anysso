'use strict';
const http = require('http');
const crypto = require('crypto');

const USERS = { 1001: { name: 'alice', role: 'admin' }, 1002: { name: 'bob', role: 'viewer' } };
const SIGNIN = '<!doctype html><title>Sign in</title><form><input name="u"><input type="password" name="p"><button>Sign in</button></form>';
const ERROR = '<!doctype html><title>Acme</title><h1>Something went wrong</h1><p>Please try again later.</p>';

/** Shared state of both demo apps: live sessions, request counters, latency and expiry behaviour. */
function createState({ latencyMs = 0 } = {}) {
  return { latencyMs, sessions: new Map(), tokens: new Map(), hits: {}, expiredMode: 'redirect' };
}

function count(state, key) {
  state.hits[key] = (state.hits[key] || 0) + 1;
}

function readCookie(req, name) {
  const m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(req.headers.cookie || '');
  return m ? m[1] : null;
}

function admin(state, url, res) {
  const hits = state.hits;
  if (url.pathname === '/__admin/revoke') { state.sessions.clear(); state.tokens.clear(); }
  if (url.pathname === '/__admin/expired') state.expiredMode = url.searchParams.get('mode');
  if (url.pathname === '/__admin/reset') { state.hits = {}; state.sessions.clear(); state.tokens.clear(); state.expiredMode = 'redirect'; }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ hits }));
}

function delayed(state, handler) {
  return (req, res) => setTimeout(() => handler(req, res), state.latencyMs);
}

/** Server-rendered app whose session lives in an HttpOnly cookie. */
function createCookieApp(state) {
  return http.createServer(delayed(state, (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/__admin/')) return admin(state, url, res);
    count(state, 'cookie ' + url.pathname);
    const sid = readCookie(req, 'acme_sid');
    const user = sid && state.sessions.get(sid);
    if (url.pathname === '/auth/test-login') {
      const id = url.searchParams.get('user');
      if (!USERS[id]) { res.writeHead(302, { location: '/signin' }); return res.end(); }
      const fresh = crypto.randomBytes(12).toString('hex');
      state.sessions.set(fresh, USERS[id]);
      res.writeHead(302, { location: '/app', 'set-cookie': `acme_sid=${fresh}; Path=/; HttpOnly; SameSite=Lax` });
      return res.end();
    }
    if (url.pathname.startsWith('/img/')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(); }
    if (url.pathname === '/api/me') {
      if (!user) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"unauthorized"}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(user));
    }
    if (url.pathname === '/app') {
      if (user) {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end(`<!doctype html><title>Acme</title><nav><span id="me">${user.name}</span></nav><h1>Dashboard</h1><img src="/img/logo.png">`);
      }
      if (sid && state.expiredMode === 'error') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(ERROR); }
      res.writeHead(302, { location: '/signin' });
      return res.end();
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(SIGNIN);
  }));
}

const SPA = `<!doctype html><title>Acme</title><div id="root">loading</div><script>
const root = document.getElementById('root');
const go = (p) => location.replace(p);
const api = (p, o = {}) => fetch(p, { ...o, headers: { ...(o.headers || {}), authorization: 'Bearer ' + (localStorage.getItem('token') || '') } });
(async () => {
  const path = location.pathname;
  if (path === '/auth/test-login') {
    const r = await fetch('/api/auth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: new URLSearchParams(location.search).get('user') }) });
    if (!r.ok) return go('/signin');
    localStorage.setItem('token', (await r.json()).token);
    const me = await api('/api/me');
    sessionStorage.setItem('profile', btoa(JSON.stringify(await me.json())));
    return go('/app');
  }
  if (path === '/app') {
    if (!localStorage.getItem('token')) return go('/signin');
    const me = await api('/api/me');
    if (me.status === 401) { localStorage.removeItem('token'); return go('/signin'); }
    const user = await me.json();
    const profile = sessionStorage.getItem('profile');
    const role = profile ? JSON.parse(atob(profile)).role : 'restricted';
    root.innerHTML = '<nav><span id="me">' + user.name + '</span> <span id="role">' + role + '</span></nav><h1>Dashboard</h1>';
    return;
  }
  root.innerHTML = '<form><input name="u"><input type="password" name="p"><button>Sign in</button></form>';
})();
</script>`;

/** Single-page app that keeps a bearer token in localStorage and the profile in sessionStorage. */
function createSpaApp(state) {
  return http.createServer(delayed(state, (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/__admin/')) return admin(state, url, res);
    count(state, 'spa ' + url.pathname);
    if (url.pathname === '/api/auth' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      return req.on('end', () => {
        const id = (JSON.parse(body || '{}').user) || '';
        if (!USERS[id]) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"unknown user"}'); }
        const token = crypto.randomBytes(16).toString('hex');
        state.tokens.set(token, USERS[id]);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ token }));
      });
    }
    if (url.pathname === '/api/me') {
      const user = state.tokens.get((req.headers.authorization || '').replace(/^Bearer /, ''));
      if (!user) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end('{"error":"unauthorized"}'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(user));
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(SPA);
  }));
}

/** Starts both demo apps on free local ports and returns their base URLs. */
async function startApps(options) {
  const state = createState(options);
  const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
  const cookie = await listen(createCookieApp(state));
  const spa = await listen(createSpaApp(state));
  const base = (s) => `http://localhost:${s.address().port}`;
  return { state, cookieUrl: base(cookie), spaUrl: base(spa), close: () => { cookie.close(); spa.close(); } };
}

module.exports = { startApps, USERS };
