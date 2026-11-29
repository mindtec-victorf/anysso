'use strict';
const { isLoginUrl } = require('./pure');

const ok2xx = (s) => s >= 200 && s < 300;
const signedOut = (s) => s === 401 || s === 403;

function hostOf(url) {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.host : null; } catch (_) { return null; }
}

/** Decides whether one page observation proves a signed-in session, a sign-in screen, another host or nothing. */
function judge(e, mode) {
  if (hostOf(e.url) !== e.targetHost) return { state: 'elsewhere', proof: null };
  if (signedOut(e.status) || isLoginUrl(e.url) || e.hasPassword || e.loggedOut === true || e.loggedIn === false) return { state: 'login', proof: null };
  if (e.loggedIn === true) return { state: 'logged', proof: 'marker' };
  if (!ok2xx(e.status) || e.markerDeclared) return { state: 'inconclusive', proof: null };
  if (e.anonymous) {
    const a = e.anonymous;
    if (signedOut(a.status) || hostOf(a.url) !== e.targetHost || isLoginUrl(a.url)) return { state: 'logged', proof: 'anonymous_differs' };
  }
  return mode === 'browser' ? { state: 'logged', proof: 'heuristic' } : { state: 'inconclusive', proof: null };
}

/** Decides whether an endpoint answers with credentials and refuses without them. */
function judgeCheck({ withStatus, withoutStatus }) {
  return ok2xx(withStatus) && (signedOut(withoutStatus) || (withoutStatus >= 300 && withoutStatus < 400));
}

function escape(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function markerParts(m) {
  if (!m) return { selector: null, text: null };
  if (typeof m === 'string') return { selector: m, text: null };
  return { selector: m.selector || null, text: m.text ? new RegExp(escape(m.text)) : null };
}

/** Collects the signed-in and signed-out markers of a site, the --logged-in flag taking precedence. */
function markersOf(site, flags) {
  const inn = markerParts(site.loggedIn);
  const out = markerParts(site.loggedOut);
  return { selector: flags.loggedIn || inn.selector, loggedInText: inn.text, loggedOutText: out.text, loggedOutSelector: out.selector };
}

module.exports = { judge, judgeCheck, markersOf };
