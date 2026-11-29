'use strict';
const fs = require('fs');
const path = require('path');
const { safe } = require('./store');

/** Path of the events file of one login run, per host and account. */
const runFile = (home, host, account) => path.join(home, 'runs', `${safe(host)}_${safe(account)}.ndjson`);

/** Creates the NDJSON emitter of one login run, timing each event against the previous one. */
function createEvents({ file, stdout, version }) {
  if (file) { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(file, '', { mode: 0o600 }); }
  let last = process.hrtime.bigint();
  const emit = (stage, ok, data) => {
    const now = process.hrtime.bigint();
    const e = { ts: new Date().toISOString(), stage, ok, durationMs: Number(now - last) / 1e6, ...(stage === 'run' ? { version } : {}), ...(data || {}) };
    last = now;
    const line = JSON.stringify(e) + '\n';
    if (file) fs.appendFileSync(file, line);
    if (stdout) process.stdout.write(line);
    return e;
  };
  return { emit, file };
}

module.exports = { createEvents, runFile };
