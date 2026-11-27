#!/usr/bin/env node
'use strict';
// Stand-in for Chrome/Edge in tests: never writes DevToolsActivePort.
// FAKE_BROWSER_MODE=noport exits at once; hang stays alive 20 s.
if (process.env.FAKE_BROWSER_MODE === 'hang') setTimeout(() => {}, 20000);
