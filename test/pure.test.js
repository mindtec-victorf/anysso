'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const P = require('../skills/login/scripts/lib/pure');

test('siteOf picks the registrable site', () => {
  assert.equal(P.siteOf('app.login.example.com'), 'example.com');
  assert.equal(P.siteOf('example.com'), 'example.com');
  assert.equal(P.siteOf('a.b.example.org'), 'example.org');
  assert.equal(P.siteOf('staging-app.acme.co.uk'), 'acme.co.uk');
  assert.equal(P.siteOf('.sso.acme.com.au'), 'acme.com.au');
  assert.equal(P.siteOf('service.gov.uk'), 'service.gov.uk');
  assert.equal(P.siteOf('app.acme.coop.py'), 'acme.coop.py');
  assert.equal(P.siteOf('hr.acme.ltd.uk'), 'acme.ltd.uk');
  assert.equal(P.siteOf('a.b.co.uk'), 'b.co.uk');
  assert.equal(P.siteOf('login.shop.example.io'), 'example.io');
  assert.equal(P.siteOf('localhost:8080'), 'localhost');
  assert.equal(P.siteOf('10.0.0.5'), '10.0.0.5');
  assert.equal(P.siteOf('intranet'), 'intranet');
});

test('matchSite matches host (with port) or hostname, first entry wins', () => {
  const config = { sites: [
    { match: 'localhost:8080', loggedIn: '#local' },
    { match: ['*.test.acme.com', 'app-*.acme.com'], loggedIn: '#wild' },
    { match: 'app.acme.com', loggedIn: '#exact' },
  ] };
  assert.equal(P.matchSite(config, 'localhost:8080', 'localhost').loggedIn, '#local');
  assert.equal(P.matchSite(config, 'x.test.acme.com', 'x.test.acme.com').loggedIn, '#wild');
  assert.equal(P.matchSite(config, 'app.acme.com', 'app.acme.com').loggedIn, '#exact');
  assert.equal(P.matchSite(config, 'other.com', 'other.com'), null);
  assert.equal(P.matchSite({}, 'x', 'x'), null);
});

test('isPrivateHost covers loopback and private ranges only', () => {
  ['localhost', 'app.localhost', 'printer.local', '127.0.0.1', '127.9.9.9', '::1', '[::1]', '10.1.2.3', '172.16.0.1', '172.31.9.9',
    '192.168.0.5', 'intranet', 'app.test'].forEach(
    (h) => assert.equal(P.isPrivateHost(h), true, h));
  ['app.acme.com', '8.8.8.8', '172.15.0.1', '172.32.0.1', '193.168.0.1', '2001:db8::1'].forEach(
    (h) => assert.equal(P.isPrivateHost(h), false, h));
});

test('isDenylisted matches globs over host and hostname', () => {
  const c = { denylist: ['*.prod.acme.com', 'app.acme.com'] };
  assert.equal(P.isDenylisted(c, 'app.acme.com', 'app.acme.com'), true);
  assert.equal(P.isDenylisted(c, 'x.prod.acme.com', 'x.prod.acme.com'), true);
  assert.equal(P.isDenylisted(c, 'staging.acme.com', 'staging.acme.com'), false);
  assert.equal(P.isDenylisted({}, 'x', 'x'), false);
});

test('userRoute substitutes {user} and validates the alias', () => {
  const users = { alice: '1001', bob: '1002' };
  assert.equal(P.userRoute('/dev/login?u={user}', users, 'alice'), '/dev/login?u=1001');
  assert.equal(P.userRoute('/dev/login', users, undefined), '/dev/login');
  assert.throws(() => P.userRoute('/x?u={user}', users, undefined), /needs a user/);
  assert.throws(() => P.userRoute('/x?u={user}', users, 'ghost'), /unknown user/);
});

test('resolveAfterLogin accepts paths and URLs on the same site only', () => {
  const t = 'https://app.acme.co.uk/deep/page';
  assert.equal(P.resolveAfterLogin('/home', t), 'https://app.acme.co.uk/home');
  assert.equal(P.resolveAfterLogin('https://portal.acme.co.uk/x', t), 'https://portal.acme.co.uk/x');
  assert.equal(P.resolveAfterLogin('https://evil.co.uk/x', t), null);
  assert.equal(P.resolveAfterLogin('https://acme.com/x', t), null);
  assert.equal(P.resolveAfterLogin('javascript:alert(1)', t), null);
});

test('parseWindowSize accepts WxH and rejects the rest', () => {
  assert.deepEqual(P.parseWindowSize('520x720'), { width: 520, height: 720 });
  assert.deepEqual(P.parseWindowSize(' 800X600 '), { width: 800, height: 600 });
  ['520', '520x', 'x720', '520,720', '0x0', '100x100', '-5x700', 'axb', ''].forEach((v) => assert.equal(P.parseWindowSize(v), null, v));
});

test('nodeAtLeast compares major then minor', () => {
  assert.equal(P.nodeAtLeast('22.13.0', [22, 13]), true);
  assert.equal(P.nodeAtLeast('22.12.9', [22, 13]), false);
  assert.equal(P.nodeAtLeast('23.0.0', [22, 13]), true);
  assert.equal(P.nodeAtLeast('20.19.0', [22, 13]), false);
  assert.equal(P.nodeAtLeast('22.13', [22, 13]), true);
});

test('forbiddenKeys finds secret-bearing keys at any depth', () => {
  assert.deepEqual(P.forbiddenKeys({ sites: [{ users: { a: '1' }, password: 'x' }] }), ['sites.0.password']);
  assert.deepEqual(P.forbiddenKeys({ a: { b: { token: 't' } } }), ['a.b.token']);
  assert.deepEqual(P.forbiddenKeys({ users: { alice: '1001' }, loggedIn: '#x' }), []);
});

test('centerBox centers and clamps to the work area', () => {
  assert.deepEqual(P.centerBox({ x: 0, y: 0, width: 1920, height: 1040 }, 520, 720), { width: 520, height: 720, left: 700, top: 160 });
  assert.deepEqual(P.centerBox({ x: 0, y: 0, width: 400, height: 600 }, 520, 720), { width: 400, height: 600, left: 0, top: 0 });
});

test('isLoginUrl recognises identity-provider endpoints', () => {
  assert.equal(P.isLoginUrl('https://kc.example.com/realms/x/protocol/openid-connect/auth'), true);
  assert.equal(P.isLoginUrl('https://app.example.com/authors'), false);
});

const ck = (o) => ({ name: 'n', value: 'v', domain: 'app.example.com', path: '/', expires: -1, secure: false, httpOnly: false, sameSite: 'Lax', ...o });

test('cookieMatchesUrl follows domain, path, secure and expiry rules', () => {
  const url = 'https://app.example.com/api/v1';
  assert.ok(P.cookieMatchesUrl(ck(), url));
  assert.ok(P.cookieMatchesUrl(ck({ domain: '.example.com' }), url));
  assert.ok(!P.cookieMatchesUrl(ck({ domain: 'other.example.com' }), url));
  assert.ok(P.cookieMatchesUrl(ck({ path: '/api' }), url));
  assert.ok(!P.cookieMatchesUrl(ck({ path: '/ap' }), url));
  assert.ok(!P.cookieMatchesUrl(ck({ secure: true }), 'http://app.example.com/'));
  assert.ok(P.cookieMatchesUrl(ck({ secure: true, domain: 'localhost' }), 'http://localhost:8080/'));
  assert.ok(!P.cookieMatchesUrl(ck({ expires: 1000 }), url));
});

test('cookieHeader and netscapeJar', () => {
  const cs = [ck({ name: 'a', value: '1' }), ck({ name: 'b', value: '2', domain: '.example.com', httpOnly: true, expires: 2e9 }), ck({ name: 'c', domain: 'x.org' })];
  assert.equal(P.cookieHeader(cs, 'https://app.example.com/'), 'a=1; b=2');
  const jar = P.netscapeJar(cs).split('\n');
  assert.ok(jar.includes('app.example.com\tFALSE\t/\tFALSE\t0\ta\t1'));
  assert.ok(jar.includes('#HttpOnly_.example.com\tTRUE\t/\tFALSE\t2000000000\tb\t2'));
});

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (p) => b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64(p) + '.' + 'c2lnbmF0dXJlLXNpZw';

test('bearerOf reads a JWT out of an Authorization header', () => {
  const t = jwt({ sub: 'x' });
  assert.equal(P.bearerOf('Bearer ' + t), t);
  assert.equal(P.bearerOf('bearer ' + t), t);
  assert.equal(P.bearerOf('Bearer not-a-jwt'), null);
  assert.equal(P.bearerOf('Basic abc'), null);
  assert.equal(P.bearerOf(undefined), null);
});

test('findToken: a live-captured bearer beats storage, freshest wins', () => {
  const older = jwt({ sub: 'old' });
  const newer = jwt({ sub: 'new' });
  const state = { tokens: [older, newer], cookies: [],
    origins: [{ origin: 'https://app.example.com', localStorage: [{ name: 'k', value: JSON.stringify({ access_token: jwt({ sub: 'ls' }) }) }] }] };
  assert.equal(P.findToken(state, 'https://app.example.com/x'), newer);
  assert.equal(P.findToken({ tokens: ['garbage'], cookies: [], origins: state.origins }, 'https://app.example.com/x'),
    P.findToken({ cookies: [], origins: state.origins }, 'https://app.example.com/x'));
});

test('findToken prefers access_token in JSON, then raw JWTs, scoped to the origin', () => {
  const access = jwt({ sub: 'a' });
  const id = jwt({ sub: 'i' });
  const state = {
    cookies: [ck({ name: 't', value: jwt({ sub: 'cookie' }) })],
    origins: [
      { origin: 'https://other.com', localStorage: [{ name: 'x', value: jwt({ sub: 'other' }) }] },
      { origin: 'https://app.example.com', localStorage: [
        { name: 'raw', value: id },
        { name: 'oidc.user:https://idp:client', value: JSON.stringify({ id_token: id, access_token: access }) },
      ] },
    ],
  };
  assert.equal(P.findToken(state, 'https://app.example.com/x'), access);
  assert.equal(P.findToken({ cookies: state.cookies, origins: [] }, 'https://app.example.com/'), state.cookies[0].value);
  assert.equal(P.findToken({ cookies: [], origins: [] }, 'https://app.example.com/'), null);
  assert.equal(P.isJwt('not.a.jwt'), false);
});

test('filterState keeps only related sites', () => {
  const st = { cookies: [ck(), ck({ domain: '.idp.net' }), ck({ domain: 'ads.com' })],
    origins: [{ origin: 'https://app.example.com', localStorage: [] }, { origin: 'https://ads.com', localStorage: [] }] };
  const f = P.filterState(st, ['example.com', 'idp.net']);
  assert.deepEqual(f.cookies.map((c) => c.domain), ['app.example.com', '.idp.net']);
  assert.deepEqual(f.origins.map((o) => o.origin), ['https://app.example.com']);
});

test('chromiumDecrypt round-trips v10/v11 and strips the host hash (DB v24+)', () => {
  const key = P.chromiumKey('peanuts', 1);
  const enc = (plain, prefix = 'v10') => {
    const c = crypto.createCipheriv('aes-128-cbc', key, Buffer.alloc(16, 0x20));
    return Buffer.concat([Buffer.from(prefix), c.update(plain), c.final()]);
  };
  assert.equal(P.chromiumDecrypt(enc(Buffer.from('secret')), key, '.example.com'), 'secret');
  const hashed = Buffer.concat([crypto.createHash('sha256').update('.example.com').digest(), Buffer.from('secret2')]);
  assert.equal(P.chromiumDecrypt(enc(hashed, 'v11'), key, '.example.com'), 'secret2');
  assert.equal(P.chromiumDecrypt(Buffer.from('v20xxxxxxxxxxxxxxxxxxx'), key, 'h'), null);
  assert.equal(P.chromiumDecrypt(enc(Buffer.from('x')), P.chromiumKey('wrong', 1), 'h'), null);
});

test('expiry conversions', () => {
  assert.equal(P.chromiumExpiry(0), -1);
  assert.equal(Math.round(P.chromiumExpiry(13_000_000_000_000_000)), 13_000_000_000 - 11644473600);
  assert.equal(P.firefoxExpiry(1_900_000_000), 1_900_000_000);
  assert.equal(P.firefoxExpiry(1_900_000_000_000), 1_900_000_000);
  assert.equal(P.firefoxExpiry(0), -1);
});

test('afterLogin {origin} is the target origin, still same-site only', () => {
  assert.equal(P.resolveAfterLogin('https://portal.acme.co.uk/open?app={origin}/auth', 'https://crm.acme.co.uk/home'),
    'https://portal.acme.co.uk/open?app=https://crm.acme.co.uk/auth');
  assert.equal(P.resolveAfterLogin('https://evil.example/x?{origin}', 'https://crm.acme.co.uk/home'), null);
});

test('trail keeps host+pathname only, collapses consecutive duplicates and caps at 30', () => {
  const t = [];
  for (const u of ['https://a.test/x?token=SECRET#frag', 'https://a.test/x?other=1', 'https://b.test:8443/y', 'about:blank', 'https://a.test/x']) P.addTrail(t, u);
  assert.deepEqual(t, ['a.test/x', 'b.test:8443/y', 'a.test/x']);
  assert.equal(P.pagePath('https://a.test/p?q=1#h'), 'a.test/p');
  assert.equal(P.pagePath('not a url'), null);
  const big = [];
  for (let i = 0; i < 40; i++) P.addTrail(big, 'https://a.test/p' + i);
  assert.equal(big.length, 30);
  assert.equal(big[29], 'a.test/p39');
  assert.equal(big[0], 'a.test/p10');
});

test('resolveVerify stays on the target origin', () => {
  assert.equal(P.resolveVerify('/me', 'https://app.test/x?y=1'), 'https://app.test/me');
  assert.equal(P.resolveVerify('https://app.test/me', 'https://app.test/'), 'https://app.test/me');
  assert.equal(P.resolveVerify('https://other.test/me', 'https://app.test/'), null);
  assert.equal(P.resolveVerify('//other.test/me', 'https://app.test/'), null);
});

test('hint decisions: own login form needs no login.start; handshake needs a target-host handshake path', () => {
  assert.match(P.hintOwnLoginForm({ state: 'login', host: 'app.test', hasStart: false }), /^app\.test shows its own login form; .*login\.start.*Adapting to a new system/);
  assert.equal(P.hintOwnLoginForm({ state: 'login', host: 'app.test', hasStart: true }), null);
  assert.equal(P.hintOwnLoginForm({ state: 'elsewhere', host: 'app.test', hasStart: false }), null);
  assert.match(P.hintHandshake({ trail: ['idp.test/login', 'app.test/auth'], host: 'app.test' }), /did not authorize/);
  assert.match(P.hintHandshake({ trail: ['app.test/gate/callback', 'idp.test/x'], host: 'app.test' }), /did not authorize/);
  assert.equal(P.hintHandshake({ trail: ['app.test/auth', 'app.test/err'], host: 'app.test' }), null);
  assert.equal(P.hintHandshake({ trail: ['app.test/author'], host: 'app.test' }), null);
});

const has = (...paths) => (p) => paths.includes(p);
const noWhich = () => null;
const ident = (p) => p;

test('browserCandidates on WSL: host Edge then Chrome, Windows profiles', () => {
  const c = P.browserCandidates({
    platform: 'linux', wsl: true, env: {}, home: '/home/u', anyssoHome: '/home/u/.anysso', which: noWhich, realpath: ident,
    winLocalAppData: 'C:\\Users\\u\\AppData\\Local',
    exists: has('/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/mnt/c/Users/u/AppData/Local/Google/Chrome/Application/chrome.exe'),
  });
  assert.deepEqual(c.map((x) => x.name), ['edge', 'chrome']);
  assert.equal(c[0].profile, 'C:\\Users\\u\\AppData\\Local\\anysso');
  assert.equal(c[1].profile, 'C:\\Users\\u\\AppData\\Local\\anysso-chrome');
  assert.ok(c.every((x) => x.windows === true && x.snap === false));
});

test('browserCandidates on Windows: Chrome from LOCALAPPDATA when Edge is missing', () => {
  const env = { ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\L' };
  const c = P.browserCandidates({ platform: 'win32', wsl: false, env, home: 'C:\\Users\\u', anyssoHome: 'C:\\Users\\u\\.anysso',
    which: noWhich, realpath: ident, exists: has('C:\\L\\Google\\Chrome\\Application\\chrome.exe') });
  assert.deepEqual(c, [{ name: 'chrome', exe: 'C:\\L\\Google\\Chrome\\Application\\chrome.exe', profile: 'C:\\Users\\u\\.anysso\\profile-chrome', windows: false, snap: false }]);
});

test('browserCandidates on macOS: Chrome before Edge, both Applications folders', () => {
  const c = P.browserCandidates({ platform: 'darwin', wsl: false, env: {}, home: '/Users/u', anyssoHome: '/Users/u/.anysso', which: noWhich, realpath: ident,
    exists: has('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Users/u/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') });
  assert.deepEqual(c.map((x) => [x.name, x.profile]), [['chrome', '/Users/u/.anysso/profile-chrome'], ['edge', '/Users/u/.anysso/profile-edge']]);
});

test('browserCandidates on Linux: snap Chromium goes last with a non-hidden profile', () => {
  const bins = { 'chromium-browser': '/usr/bin/chromium-browser', 'google-chrome': '/usr/bin/google-chrome' };
  const c = P.browserCandidates({ platform: 'linux', wsl: false, env: {}, home: '/home/u', anyssoHome: '/home/u/.anysso',
    which: (n) => bins[n] || null, realpath: (p) => (p === '/usr/bin/chromium-browser' ? '/snap/bin/chromium' : p), exists: () => true });
  assert.deepEqual(c.map((x) => x.name), ['chrome', 'chromium']);
  assert.equal(c[1].snap, true);
  assert.equal(c[1].profile, '/home/u/snap/chromium/common/anysso');
});

test('browserCandidates: ANYSSO_BROWSER comes first; on WSL a /mnt path is a Windows browser', () => {
  const base = { platform: 'linux', home: '/home/u', anyssoHome: '/home/u/.anysso', which: noWhich, realpath: ident, winLocalAppData: 'C:\\Users\\u\\AppData\\Local' };
  const a = P.browserCandidates({ ...base, wsl: false, env: { ANYSSO_BROWSER: '/x/b' }, exists: has('/x/b') });
  assert.deepEqual(a[0], { name: 'custom', exe: '/x/b', profile: '/home/u/.anysso/profile-custom', windows: false, snap: false });
  const w = P.browserCandidates({ ...base, wsl: true, env: { ANYSSO_BROWSER: '/mnt/c/b.exe' }, exists: has('/mnt/c/b.exe') });
  assert.equal(w[0].windows, true);
  assert.equal(w[0].profile, 'C:\\Users\\u\\AppData\\Local\\anysso-custom');
  assert.deepEqual(P.browserCandidates({ ...base, wsl: false, env: {}, exists: () => false }), []);
});

test('installHint gives the install command per OS and always the Chrome link', () => {
  const url = 'https://www.google.com/chrome/';
  assert.deepEqual(P.installHint({ platform: 'win32', wsl: false, osRelease: null }), { cmd: 'winget install Google.Chrome', url });
  assert.equal(P.installHint({ platform: 'linux', wsl: true, osRelease: 'ID=ubuntu' }).cmd, 'winget install Google.Chrome');
  assert.equal(P.installHint({ platform: 'darwin', wsl: false, osRelease: null }).cmd, 'brew install --cask google-chrome');
  assert.match(P.installHint({ platform: 'linux', wsl: false, osRelease: 'ID=pop\nID_LIKE="ubuntu debian"' }).cmd, /google-chrome-stable_current_amd64\.deb && sudo apt install -y/);
  assert.equal(P.installHint({ platform: 'linux', wsl: false, osRelease: 'ID=fedora' }).cmd, 'sudo dnf install -y chromium');
  assert.equal(P.installHint({ platform: 'linux', wsl: false, osRelease: 'ID=arch' }).cmd, 'sudo pacman -S --noconfirm chromium');
  assert.deepEqual(P.installHint({ platform: 'linux', wsl: false, osRelease: 'ID=alpine' }), { cmd: null, url });
});

test('wslMirrored reads wslinfo first, then .wslconfig', () => {
  assert.equal(P.wslMirrored({ wslinfo: 'mirrored\n', wslconfig: null }), true);
  assert.equal(P.wslMirrored({ wslinfo: null, wslconfig: '[wsl2]\nnetworkingMode = Mirrored\n' }), true);
  assert.equal(P.wslMirrored({ wslinfo: null, wslconfig: '[wsl2]\nnetworkingMode=nat' }), false);
  assert.equal(P.wslMirrored({ wslinfo: null, wslconfig: '[other]\nnetworkingMode=mirrored' }), false);
  assert.equal(P.wslMirrored({ wslinfo: null, wslconfig: null }), false);
});

test('windowTitlePattern drops the emoji and escapes PowerShell -like wildcards', () => {
  assert.equal(P.windowTitlePattern('\u{1F510} Open [CRM] *now*'), '*Open `[CRM`] `*now`**');
});

test('windowTitlePattern turns an emoji inside the title into a wildcard and gives up on an emoji-only title', () => {
  assert.equal(P.windowTitlePattern('Login \u{1F510} CRM'), '*Login*CRM*');
  assert.equal(P.windowTitlePattern('\u{1F469}‍\u{1F4BB} Dev'), '*Dev*');
  assert.equal(P.windowTitlePattern('\u{1F510}️'), null);
});

test('shouldRefocus: once, after the delay, only when the window lost the focus', () => {
  const base = { afterMs: 10000, refocused: false, focused: false };
  assert.equal(P.shouldRefocus({ ...base, elapsedMs: 9999 }), false);
  assert.equal(P.shouldRefocus({ ...base, elapsedMs: 10000 }), true);
  assert.equal(P.shouldRefocus({ ...base, elapsedMs: 20000, refocused: true }), false);
  assert.equal(P.shouldRefocus({ ...base, elapsedMs: 20000, focused: true }), false);
  assert.equal(P.shouldRefocus({ ...base, elapsedMs: 20000, focused: null }), false);
});

test('chromiumDecrypt reads the Windows v10 format: AES-256-GCM with a 32-byte key', () => {
  const key = crypto.randomBytes(32);
  const enc = (plain) => {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(plain), c.final()]);
    return Buffer.concat([Buffer.from('v10'), iv, body, c.getAuthTag()]);
  };
  const hashed = Buffer.concat([crypto.createHash('sha256').update('.example.com').digest(), Buffer.from('win-secret')]);
  assert.equal(P.chromiumDecrypt(enc(hashed), key, '.example.com'), 'win-secret');
  assert.equal(P.chromiumDecrypt(enc(Buffer.from('plain')), key, '.example.com'), 'plain');
  assert.equal(P.chromiumDecrypt(enc(Buffer.from('x')), crypto.randomBytes(32), 'h'), null);
});

const NETLOG_HEAD = '{"constants":{"logEventTypes":{"URL_REQUEST_START_JOB":7,"OTHER":3},"loadFlag":{"MAIN_FRAME_DEPRECATED":256}},';
const ev = (type, url, flags) => JSON.stringify({ params: { load_flags: flags, method: 'GET', url }, phase: 1, source: { id: 1, type: 1 }, time: '1', type }) + ',';

test('netLogIds reads the request-start event type and the main-frame load flag from the net-log header', () => {
  assert.deepEqual(P.netLogIds(NETLOG_HEAD), { start: 7, main: 256 });
  assert.equal(P.netLogIds('{"constants":{'), null);
});

test('netLogPages keeps the URLs of main-frame requests, oldest first, and skips subresources and torn lines', () => {
  const lines = [ev(7, 'https://app.example.com/login', 98560), ev(7, 'https://app.example.com/app.js', 73728), ev(3, 'https://idp.example.net/x', 256),
    ev(7, 'https://idp.example.net/signin', 256), ev(7, 'wss://app.example.com/ws', 256), '{"params":{"url":"https://app.exa', ev(7, 'https://app.example.com/home', 98560)];
  assert.deepEqual(P.netLogPages(lines, { start: 7, main: 256 }), ['https://app.example.com/login', 'https://idp.example.net/signin', 'https://app.example.com/home']);
});

test('plainLanded returns the last page when it is back on the target site after a sign-in page or another site', () => {
  assert.equal(P.plainLanded(['https://app.example.com/home', 'https://idp.example.net/signin', 'https://app.example.com/home'], 'example.com'), 'https://app.example.com/home');
  assert.equal(P.plainLanded(['https://app.example.com/login', 'https://app.example.com/tasks'], 'example.com'), 'https://app.example.com/tasks');
  assert.equal(P.plainLanded(['https://app.example.com/home'], 'example.com'), null);
  assert.equal(P.plainLanded(['https://idp.example.net/signin', 'https://app.example.com/api/auth/callback/google'], 'example.com'), null);
  assert.equal(P.plainLanded(['https://app.example.com/login', 'https://other.org/home'], 'example.com'), null);
  assert.equal(P.plainLanded([], 'example.com'), null);
});

test('browserCandidates on Windows: Chrome before Edge when both are installed', () => {
  const env = { ProgramFiles: 'C:\\PF', 'ProgramFiles(x86)': 'C:\\PF86', LOCALAPPDATA: 'C:\\L' };
  const c = P.browserCandidates({ platform: 'win32', wsl: false, env, home: 'C:\\Users\\u', anyssoHome: 'C:\\Users\\u\\.anysso', which: noWhich, realpath: ident,
    exists: has('C:\\PF86\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\PF\\Google\\Chrome\\Application\\chrome.exe') });
  assert.deepEqual(c.map((x) => x.name), ['chrome', 'edge']);
});
