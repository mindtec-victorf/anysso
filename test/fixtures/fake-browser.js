#!/usr/bin/env node
'use strict';
// Stand-in for Chrome/Edge in tests: never writes DevToolsActivePort. Writes its pid to
// <user-data-dir>/fake.pid. FAKE_BROWSER_MODE=noport exits at once; hang stays alive 60 s.
const fs = require('fs');
const path = require('path');
const dir = (process.argv.find((a) => a.startsWith('--user-data-dir=')) || '').slice('--user-data-dir='.length);
if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'fake.pid'), String(process.pid)); }
if (process.env.FAKE_BROWSER_MODE === 'hang') setTimeout(() => {}, 60000);
