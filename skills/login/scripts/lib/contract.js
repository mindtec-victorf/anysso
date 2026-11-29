'use strict';

const SCHEMA = Object.freeze({
  login: 'anysso.login/1', status: 'anysso.status/1', doctor: 'anysso.doctor/1', export: 'anysso.export/1',
  config: 'anysso.config/1', consent: 'anysso.consent/1', logout: 'anysso.logout/1', help: 'anysso.help/1',
});

const EXIT = Object.freeze({
  ok: 0, not_logged_in: 1, error: 1, usage: 2, missing_dependency: 3, needs_browser: 4,
  window_failed: 5, window_closed_by_user: 6, timeout: 7, verify_failed: 8, needs_wsl_mirrored: 9,
});

const REASONS = Object.freeze(new Set([
  'no_session', 'expired', 'route_landed_on_login', 'route_not_authenticated', 'route_refused_public_host',
  'route_refused_denylist', 'route_off_origin', 'unknown_user', 'config_not_found', 'config_invalid',
  'invalid_argument', 'no_consent', 'no_browser_session', 'browser_session_rejected', 'verify_failed',
  'window_closed_by_user', 'timeout', 'window_failed', 'needs_browser', 'needs_wsl_mirrored',
  'missing_dependency', 'network_error', 'no_token', 'unexpected',
]));

/** A failure of one login stage, carrying the machine reason and the exit code of that stage. */
class AnyssoError extends Error {
  constructor(stage, reason, message, data) {
    super(message);
    this.stage = stage;
    this.reason = reason;
    this.data = data || {};
    this.exitCode = EXIT[stage] ?? 1;
  }
}

/** Builds the anysso.login/1 result of a session that is ready to use. */
function success(f) {
  return {
    schema: SCHEMA.login, ok: true, stage: 'ready',
    method: f.method, kind: f.kind, probe: f.probe, host: f.host, origin: f.origin, account: f.account, user: f.user ?? null,
    validatedAt: f.validatedAt, expiresAt: f.expiresAt ?? null,
    files: { state: f.files.state, cookies: f.files.cookies, sessionStorage: f.files.sessionStorage, initScript: f.files.initScript },
    landed: f.landed ?? null, trail: f.trail || [], hints: f.hints || [], events: f.events ?? null,
  };
}

/** Builds the anysso.login/1 result of a login that did not produce a session. */
function failure(f) {
  if (!REASONS.has(f.reason)) throw new Error('unknown failure reason: ' + f.reason);
  return {
    schema: f.schema || SCHEMA.login, ok: false, stage: f.stage, reason: f.reason, message: f.message,
    host: f.host ?? null, account: f.account ?? null, user: f.user ?? null,
    landed: f.landed ?? null, trail: f.trail || [], hints: f.hints || [], events: f.events ?? null,
  };
}

module.exports = { SCHEMA, EXIT, REASONS, AnyssoError, success, failure };
