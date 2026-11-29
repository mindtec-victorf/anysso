'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function jsFiles(dirs) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); } else if (p.endsWith('.js')) out.push(p);
    }
  };
  dirs.map((d) => path.join(ROOT, d)).filter((d) => fs.existsSync(d)).forEach(walk);
  return out;
}

function commentsOf(src) {
  const found = [];
  let i = src.startsWith('#!') ? src.indexOf('\n') : 0;
  const lineAt = (k) => src.slice(0, k).split('\n').length;
  const regexAllowed = () => {
    let k = i - 1;
    while (k >= 0 && /\s/.test(src[k])) k--;
    return k < 0 || /[=(,:;!&|?{}[\]+\-*%<>~^]/.test(src[k]) || /\b(return|typeof|case|in|of)$/.test(src.slice(Math.max(0, k - 6), k + 1));
  };
  const skipString = (q) => {
    i++;
    while (i < src.length && src[i] !== q) i += src[i] === '\\' ? 2 : 1;
    i++;
  };
  const skipTemplate = () => {
    i++;
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { i += 2; continue; }
      if (src[i] === '$' && src[i + 1] === '{') { i += 2; code('}'); i++; continue; }
      i++;
    }
    i++;
  };
  const code = (until) => {
    let depth = 0;
    while (i < src.length) {
      const c = src[i];
      if (until && c === '{') depth++;
      if (until && c === '}') { if (depth === 0) return; depth--; }
      if (c === '"' || c === "'") { skipString(c); continue; }
      if (c === '`') { skipTemplate(); continue; }
      if (c === '/' && src[i + 1] === '/') { found.push(lineAt(i)); while (i < src.length && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') {
        if (!(src[i + 2] === '*' && src[i + 3] !== '/')) found.push(lineAt(i));
        i = src.indexOf('*/', i + 2) + 2;
        continue;
      }
      if (c === '/' && regexAllowed()) {
        i++;
        let cls = false;
        while (i < src.length && src[i] !== '\n' && (cls || src[i] !== '/')) {
          if (src[i] === '\\') { i += 2; continue; }
          if (src[i] === '[') cls = true; else if (src[i] === ']') cls = false;
          i++;
        }
        i++;
        continue;
      }
      i++;
    }
  };
  code(null);
  return found;
}

test('code carries no comment other than function documentation', () => {
  const offenders = jsFiles(['skills', 'test', 'docs/media/make'])
    .map((f) => [path.relative(ROOT, f), commentsOf(fs.readFileSync(f, 'utf8'))])
    .filter(([, lines]) => lines.length)
    .map(([f, lines]) => `${f}:${lines.join(',')}`);
  assert.deepEqual(offenders, []);
});

test('the repository names no company or client', () => {
  let hits = '';
  try { hits = execFileSync('git', ['grep', '-niE', 'mindtec|sicoob', '--', '.'], { cwd: ROOT, encoding: 'utf8' }); } catch (_) { hits = ''; }
  const lines = hits.split('\n').filter(Boolean).filter((l) => !/github\.com\/[\w-]+\/anysso|[\w-]+\/anysso@anysso|marketplace add [\w-]+\/anysso/.test(l));
  assert.deepEqual(lines, []);
});
