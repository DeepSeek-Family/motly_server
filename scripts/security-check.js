#!/usr/bin/env node
/*
 * Pre-deploy security check.
 *
 * Runs automatically before `npm run build` and `npm start` (prebuild/prestart)
 * and fails the deploy if the repo shows signs of the code-injection attack
 * this project was hit with (hidden payload after whitespace padding, an
 * `init` loader wired into npm scripts, remote code fetched and eval'd,
 * `.env` removed from .gitignore).
 *
 * Run manually: npm run security:check
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const problems = [];
const report = (file, msg) => problems.push(`${path.relative(ROOT, file) || file}: ${msg}`);

// Exact npm scripts this project is allowed to have. Any change here must be
// a deliberate, reviewed edit of this list.
const ALLOWED_SCRIPTS = {
  dev: 'ts-node-dev --respawn --transpile-only src/server.ts',
  start: 'node dist/server.js',
  format: 'prettier . --write',
  build: 'tsc',
  test: 'echo "Error: no test specified" && exit 1',
  'security:check': 'node scripts/security-check.js',
  prebuild: 'node scripts/security-check.js',
  prestart: 'node scripts/security-check.js',
};

const CODE_PATTERNS = [
  // code, then a long run of spaces/tabs pushing more code off-screen
  [/\S[ \t]{60,}\S/, 'code hidden after long whitespace padding'],
  [/\beval\s*\(/, 'eval()'],
  [/\(0\s*,\s*eval\)/, 'indirect eval'],
  [/new\s+Function\s*\(/, 'new Function()'],
  [/\batob\s*\(/, 'atob() (base64-decoded strings)'],
  [/createRequire\s*\(/, 'createRequire() (dynamic require loader)'],
  [/ethplorer|publicnode|eth_getTransactionByHash|catbox\.moe|pastebin\.com|raw\.githubusercontent/i, 'known payload host / blockchain loader'],
  [/aHR0cHM6Ly|aHR0cDovL/, 'base64-encoded URL'],
  [/_0x[0-9a-f]{4,}/i, 'obfuscated identifiers'],
];

const SCAN_EXT = new Set(['.ts', '.js', '.mjs', '.cjs', '.json', '.html']);
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'uploads', 'logs', 'winston', 'docs']);
const SKIP_FILES = new Set(['package-lock.json', 'yarn.lock', 'security-check.js']);

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full);
    } else if (SCAN_EXT.has(path.extname(entry.name)) && !SKIP_FILES.has(entry.name)) {
      scanFile(full);
    }
  }
}

function scanFile(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, i) => {
    if (line.length > 1000 && !file.endsWith('.html')) report(file, `line ${i + 1} is ${line.length} chars long`);
    for (const [re, label] of CODE_PATTERNS) {
      if (re.test(line)) report(file, `line ${i + 1}: ${label}`);
    }
  });
}

// 1. Loader files the attack drops in the repo root.
for (const name of ['init', 'init.js', 'init.cjs', 'init.mjs', '.tmp']) {
  if (fs.existsSync(path.join(ROOT, name))) report(path.join(ROOT, name), 'unexpected loader file');
}

// 2. npm scripts must match the allow-list exactly; no install hooks.
const pkgPath = path.join(ROOT, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
for (const [name, cmd] of Object.entries(pkg.scripts || {})) {
  if (ALLOWED_SCRIPTS[name] !== cmd) report(pkgPath, `script "${name}" is not allowed: ${cmd}`);
}

// 3. .env must stay out of git.
const gi = fs.existsSync(path.join(ROOT, '.gitignore'))
  ? fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8').split(/\r?\n/).map(s => s.trim())
  : [];
if (!gi.includes('.env')) report(path.join(ROOT, '.gitignore'), '".env" is missing');

// 4. Source scan.
walk(ROOT);

if (problems.length) {
  console.error('\n[security-check] FAILED - possible injected code:\n');
  for (const p of problems) console.error('  - ' + p);
  console.error('\nDo NOT deploy. Inspect these files (git log -p <file>) before continuing.\n');
  process.exit(1);
}
console.log('[security-check] OK');
