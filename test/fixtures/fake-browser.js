#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const dir = (process.argv.find((a) => a.startsWith('--user-data-dir=')) || '').slice('--user-data-dir='.length);
if (dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'fake.pid'), String(process.pid));
  fs.writeFileSync(path.join(dir, 'fake.args'), JSON.stringify(process.argv.slice(2)));
}
if (process.env.FAKE_BROWSER_MODE === 'hang') setTimeout(() => {}, 60000);
if (process.env.FAKE_BROWSER_MODE === 'session') {
  const urls = (process.env.FAKE_SESSION_URLS || '').split(' ').filter(Boolean);
  const log = (process.argv.find((a) => a.startsWith('--log-net-log=')) || '').slice('--log-net-log='.length);
  const head = '{"constants":{"logEventTypes":{"URL_REQUEST_START_JOB":7},"loadFlag":{"MAIN_FRAME_DEPRECATED":256}},\n"events": [\n';
  const ev = (url) => JSON.stringify({ params: { load_flags: 256, method: 'GET', url }, type: 7 }) + ',\n';
  if (log) fs.writeFileSync(log, head + urls.map(ev).join(''));
  process.on('SIGTERM', () => { fs.writeFileSync(path.join(dir, 'fake.closed'), 'graceful'); process.exit(0); });
  setTimeout(() => {}, 60000);
}
