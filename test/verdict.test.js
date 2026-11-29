'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { judge, judgeCheck, markersOf } = require('../skills/login/scripts/lib/verdict');

const T = 'app.acme.com';
const base = { targetHost: T, status: 200, hasPassword: false, loggedIn: null, loggedOut: null, anonymous: null };
const cases = [
  ['other host', { url: 'https://idp.acme.com/x' }, 'http', 'elsewhere'],
  ['about:blank', { url: 'about:blank' }, 'browser', 'elsewhere'],
  ['401 on another host', { url: 'https://idp.acme.com/', status: 401 }, 'http', 'elsewhere'],
  ['401 on target', { url: `https://${T}/app`, status: 401 }, 'http', 'login'],
  ['403 on target', { url: `https://${T}/app`, status: 403 }, 'browser', 'login'],
  ['password field', { url: `https://${T}/app`, hasPassword: true }, 'http', 'login'],
  ['login path', { url: `https://${T}/signin` }, 'http', 'login'],
  ['identity provider path', { url: `https://${T}/realms/x/protocol/openid-connect/auth` }, 'browser', 'login'],
  ['loggedOut marker', { url: `https://${T}/app`, loggedOut: true }, 'http', 'login'],
  ['loggedIn marker missing', { url: `https://${T}/app`, loggedIn: false }, 'browser', 'login'],
  ['loggedIn marker found', { url: `https://${T}/app`, loggedIn: true }, 'http', 'logged'],
  ['differs from anonymous', { url: `https://${T}/app`, anonymous: { url: `https://${T}/signin`, status: 200 } }, 'http', 'logged'],
  ['anonymous got 401', { url: `https://${T}/app`, anonymous: { url: `https://${T}/app`, status: 401 } }, 'http', 'logged'],
  ['same as anonymous (SPA shell)', { url: `https://${T}/app`, anonymous: { url: `https://${T}/app`, status: 200 } }, 'http', 'inconclusive'],
  ['no proof over HTTP', { url: `https://${T}/app` }, 'http', 'inconclusive'],
  ['no proof in browser', { url: `https://${T}/app` }, 'browser', 'logged'],
  ['5xx in browser', { url: `https://${T}/app`, status: 500 }, 'browser', 'inconclusive'],
  ['declared marker unreadable over HTTP', { url: `https://${T}/app`, markerDeclared: true, anonymous: { url: `https://${T}/signin`, status: 200 } }, 'http', 'inconclusive'],
  ['non-2xx without signals over HTTP', { url: `https://${T}/app`, status: 500, anonymous: { url: `https://${T}/signin`, status: 200 } }, 'http', 'inconclusive'],
];
for (const [name, e, mode, want] of cases) {
  test(`judge: ${name}`, () => assert.equal(judge({ ...base, ...e }, mode).state, want));
}

test('judge names the proof', () => {
  assert.equal(judge({ ...base, url: `https://${T}/app`, loggedIn: true }, 'http').proof, 'marker');
  assert.equal(judge({ ...base, url: `https://${T}/app`, anonymous: { url: `https://${T}/signin`, status: 200 } }, 'http').proof, 'anonymous_differs');
  assert.equal(judge({ ...base, url: `https://${T}/app` }, 'browser').proof, 'heuristic');
  assert.equal(judge({ ...base, url: `https://${T}/signin` }, 'http').proof, null);
});

test('judgeCheck needs 2xx with credentials and 401/403/redirect without', () => {
  assert.equal(judgeCheck({ withStatus: 200, withoutStatus: 401 }), true);
  assert.equal(judgeCheck({ withStatus: 204, withoutStatus: 403 }), true);
  assert.equal(judgeCheck({ withStatus: 200, withoutStatus: 302 }), true);
  assert.equal(judgeCheck({ withStatus: 200, withoutStatus: 200 }), false);
  assert.equal(judgeCheck({ withStatus: 401, withoutStatus: 401 }), false);
});

test('markersOf reads selector, text and loggedOut from the site and the flag', () => {
  assert.deepEqual(markersOf({}, {}), { selector: null, loggedInText: null, loggedOutText: null, loggedOutSelector: null });
  assert.equal(markersOf({ loggedIn: '#me' }, {}).selector, '#me');
  assert.equal(markersOf({ loggedIn: '#me' }, { loggedIn: '.user' }).selector, '.user');
  const m = markersOf({ loggedIn: { text: 'Sign out' }, loggedOut: { selector: '#login', text: 'Session expired' } }, {});
  assert.ok(m.loggedInText.test('<a>Sign out</a>'));
  assert.equal(m.loggedOutSelector, '#login');
  assert.ok(m.loggedOutText.test('Your Session expired'));
});
