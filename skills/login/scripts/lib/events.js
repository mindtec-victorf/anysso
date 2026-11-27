'use strict';
/**
 * Stage events: one JSON line per step of a login, each emitted only with its proof, plus typed
 * errors whose stage decides the exit code. An agent reports a step only after seeing its event.
 */
const fs = require('fs');
const path = require('path');
const { safe } = require('./store');

const EXIT = Object.freeze({
  ok: 0, not_logged_in: 1, error: 1, usage: 2, missing_dependency: 3, needs_browser: 4,
  window_failed: 5, window_closed_by_user: 6, timeout: 7, verify_failed: 8, needs_wsl_mirrored: 9,
});

class StageError extends Error {
  constructor(stage, message, data) {
    super(message);
    this.stage = stage;
    this.data = data || {};
    this.exitCode = EXIT[stage] ?? 1;
  }
}

/** Events file of one login run; per host+account so two logins at once never share it. */
const runFile = (home, host, account) => path.join(home, 'runs', `${safe(host)}_${safe(account)}.ndjson`);

function createEvents({ file, stdout }) {
  if (file) { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, '', { mode: 0o600 }); }
  const emit = (stage, ok, data) => {
    const e = { ts: new Date().toISOString(), stage, ok, ...(data || {}) };
    const line = JSON.stringify(e) + '\n';
    if (file) fs.appendFileSync(file, line);
    if (stdout) process.stdout.write(line);
    return e;
  };
  return { emit, file };
}

module.exports = { EXIT, StageError, createEvents, runFile };
