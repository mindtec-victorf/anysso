#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const dir = (process.argv.find((a) => a.startsWith('--user-data-dir=')) || '').slice('--user-data-dir='.length);
if (dir) { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'fake.pid'), String(process.pid)); }
if (process.env.FAKE_BROWSER_MODE === 'hang') setTimeout(() => {}, 60000);
