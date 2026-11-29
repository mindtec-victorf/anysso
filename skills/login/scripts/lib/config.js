'use strict';
const fs = require('fs');
const path = require('path');
const P = require('./pure');

function homeFile() {
  const home = process.env.ANYSSO_HOME || path.join(require('os').homedir(), '.anysso');
  return path.join(home, 'sites.json');
}

/** Finds the config file to use and where it came from. */
function resolvePath(configFlag, cwd = process.cwd()) {
  if (configFlag) {
    if (fs.existsSync(configFlag)) return { file: configFlag, origin: 'flag' };
    const e = new Error('config file not found: ' + configFlag); e.exitCode = 2; throw e;
  }
  for (const [file, origin] of [[path.join(cwd, '.anysso.json'), 'project'], [homeFile(), 'ANYSSO_HOME']]) {
    if (fs.existsSync(file)) return { file, origin };
  }
  return null;
}

/** Parses and validates a config file. */
function load(file) {
  let config;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return { config: null, problems: ['cannot parse JSON: ' + e.message] }; }
  return validate(config);
}

/** Validates a parsed config object. */
function validate(config) {
  const problems = [];
  if (!config || typeof config !== 'object') return { config: null, problems: ['top level must be a JSON object'] };

  const secrets = P.forbiddenKeys(config);
  if (secrets.length) problems.push('secret-bearing keys are not allowed in a config file (use a test user id, never a password): ' + secrets.join(', '));

  if (config.denylist && !Array.isArray(config.denylist)) problems.push('"denylist" must be an array of host patterns');
  const sites = config.sites;
  if (sites !== undefined && !Array.isArray(sites)) problems.push('"sites" must be an array');
  for (const [i, s] of (Array.isArray(sites) ? sites : []).entries()) {
    const at = `sites[${i}]`;
    if (!s || typeof s !== 'object') { problems.push(`${at} must be an object`); continue; }
    if (!s.match || (Array.isArray(s.match) ? s.match.some((m) => typeof m !== 'string') : typeof s.match !== 'string')) problems.push(`${at}.match must be a host pattern (string) or an array of them`);
    if (s.login !== undefined) {
      if (typeof s.login !== 'object') problems.push(`${at}.login must be an object`);
      else {
        if (s.login.route !== undefined && typeof s.login.route !== 'string') problems.push(`${at}.login.route must be a string`);
        if (s.login.start !== undefined && (typeof s.login.start !== 'string' || !s.login.start)) problems.push(`${at}.login.start must be a non-empty string (a path or an absolute URL)`);
        if (s.login.mode !== undefined && !['route', 'window'].includes(s.login.mode)) problems.push(`${at}.login.mode must be "route" or "window"`);
        if (typeof s.login.route === 'string' && s.login.route.includes('{user}') && (!s.users || !Object.keys(s.users).length)) problems.push(`${at}.login.route uses {user} but ${at}.users is empty`);
      }
    }
    if (s.users !== undefined && (typeof s.users !== 'object' || Array.isArray(s.users))) problems.push(`${at}.users must be an object of alias -> test-user-id`);
    for (const [a, id] of Object.entries(s.users || {})) if (typeof id !== 'string' && typeof id !== 'number') problems.push(`${at}.users.${a} must be a string or number id`);
    if (s.cookieSites !== undefined && !Array.isArray(s.cookieSites)) problems.push(`${at}.cookieSites must be an array`);
    const site = JSON.stringify(s.match);
    if (s.afterLogin !== undefined && (typeof s.afterLogin !== 'string' || !s.afterLogin)) problems.push(`${at}.afterLogin must be a non-empty string (a path or an absolute URL) — site ${site}`);
    if (s.timeout !== undefined && !(typeof s.timeout === 'number' && Number.isFinite(s.timeout) && s.timeout > 0)) problems.push(`${at}.timeout must be a positive number of seconds — site ${site}`);
    for (const key of ['verify', 'check']) {
      if (s[key] === undefined) continue;
      if (typeof s[key] !== 'string' || !s[key]) { problems.push(`${at}.${key} must be a non-empty string (a path or a URL on the target) — site ${site}`); continue; }
      let u = null;
      try { u = new URL(s[key], 'http://relative.invalid'); } catch (_) { problems.push(`${at}.${key} is not a valid path or URL — site ${site}`); }
      const pats = Array.isArray(s.match) ? s.match : [s.match];
      if (u && u.host !== 'relative.invalid' && !pats.some((p) => typeof p === 'string' && P.hostGlob(p, u.host, u.hostname))) problems.push(`${at}.${key} must resolve to the target origin (${u.host} is not matched by ${at}.match) — site ${site}`);
    }
    for (const key of ['loggedIn', 'loggedOut']) {
      const m = s[key];
      if (m === undefined || (typeof m === 'string' && m)) continue;
      const okObject = m && typeof m === 'object' && !Array.isArray(m) && Object.keys(m).length && Object.keys(m).every((k) => ['selector', 'text'].includes(k) && typeof m[k] === 'string' && m[k]);
      if (!okObject) problems.push(`${at}.${key} must be a CSS selector or an object with "selector" and/or "text" — site ${site}`);
    }
    if (s.probe !== undefined && !['auto', 'http', 'browser'].includes(s.probe)) problems.push(`${at}.probe must be "auto", "http" or "browser" — site ${site}`);
    if (s.ttl !== undefined && !(typeof s.ttl === 'number' && Number.isFinite(s.ttl) && s.ttl >= 0)) problems.push(`${at}.ttl must be a number of seconds >= 0 — site ${site}`);
    if (s.insecure !== undefined && typeof s.insecure !== 'boolean') problems.push(`${at}.insecure must be true or false — site ${site}`);
  }
  return { config: problems.length ? null : config, problems };
}

/** Adds or replaces a site entry in a config object. */
function mergeSite(existing, site) {
  const key = JSON.stringify(site.match);
  const sites = [...((existing && existing.sites) || [])];
  const i = sites.findIndex((s) => JSON.stringify(s.match) === key);
  if (i >= 0) sites[i] = site; else sites.push(site);
  return { ...(existing || {}), sites };
}

/** Writes a JSON config file atomically. */
function writeFile(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Resolves the login route of a matched site. */
function resolveLogin(config, site, user, targetUrl, host, hostname) {
  if (!site || !site.login || !site.login.route || site.login.mode === 'window') return { mode: 'window' };
  if (P.isDenylisted(config, host, hostname)) return { mode: 'window', blocked: 'host is on the config denylist' };
  if (!P.isPrivateHost(hostname) && !site.testOnly) return { mode: 'window', blocked: 'route login is limited to local/private hosts (mark the site "testOnly": true to allow it elsewhere)' };
  const route = P.userRoute(site.login.route, site.users, user);
  const u = new URL(route, targetUrl);
  if (u.origin !== new URL(targetUrl).origin) return { mode: 'window', blocked: 'login route must stay on the target origin (' + new URL(targetUrl).origin + ')' };
  return { url: u.href, mode: 'route' };
}

/** Returns the site entry with the keys its config origin is allowed to set. */
function trustedSite(site, origin, env = process.env) {
  if (origin !== 'project' || env.ANYSSO_TRUST_PROJECT_CONFIG === '1') return { site, dropped: [] };
  const dropped = ['insecure', 'testOnly'].filter((k) => site[k]);
  if (!dropped.length) return { site, dropped };
  const copy = { ...site };
  for (const k of dropped) delete copy[k];
  return { site: copy, dropped };
}

module.exports = { homeFile, resolvePath, load, validate, mergeSite, writeFile, resolveLogin, trustedSite };
