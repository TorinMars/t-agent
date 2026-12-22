#!/usr/bin/env node
// Copy the modules shared by the Chrome extension and the T-Agent Browser app from lib/browser-shared/ (the canonical copies) into
// extensions/chrome/ ("Shared modules" in docs/design/browser-app-engine-connection.md). A Chrome extension cannot load files
// outside its own folder and is loaded unpacked from extensions/chrome/, so the copies must sit there; they are byte-identical.
//
//   node scripts/sync-browser-shared.js          write the copies
//   node scripts/sync-browser-shared.js --check  exit non-zero if a copy differs or is missing (used by test/browser-shared-sync.test.js)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SHARED = path.join(ROOT, 'lib', 'browser-shared');
const EXT = path.join(ROOT, 'extensions', 'chrome');
const FILES = ['gate.js', 'site.js', 'psl-data.js', 'redact.js', 'redact-vectors.json', 'risk.js', 'risk-words.js', 'risk-page.js', 'steps.js', 'wire.js', 'keys.js'];

const check = process.argv.includes('--check');
let stale = 0;
for (const name of FILES) {
  const want = fs.readFileSync(path.join(SHARED, name));
  const file = path.join(EXT, name);
  const have = fs.existsSync(file) ? fs.readFileSync(file) : null;
  if (have && have.equals(want)) continue;
  stale += 1;
  if (check) console.error(`out of date: extensions/chrome/${name} - run \`node scripts/sync-browser-shared.js\``);
  else { fs.writeFileSync(file, want); console.log(`wrote extensions/chrome/${name}`); }
}
if (check && stale) process.exit(1);
if (!check && !stale) console.log('extension copies already in sync');
