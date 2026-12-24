#!/usr/bin/env node
// Copy the files that the server and the T-Agent Browser app must agree on into lib/browser-app-contract/ (lib/browser-app-contract/README.md).
// They belong to the t-browser repository (main/<name>); the copies here are byte-identical and are never edited by hand.
//
//   node scripts/sync-browser-app-contract.js [--from <dir>]          write the copies
//   node scripts/sync-browser-app-contract.js --check [--from <dir>]  exit non-zero and name each copy that differs or is missing
//
// <dir> (or T_BROWSER_DIR) is a t-browser checkout or an unpacked t-browser release archive. Without one the source is apps/browser/main/,
// while that folder exists.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FILES = ['bookmarks.js', 'tab-model.js', 'search-engines.js', 'diag-scrub.js'];
const USAGE = 'usage: node scripts/sync-browser-app-contract.js [--check] [--from <t-browser folder>]';

function parseArgs(args) {
  const options = { check: false, from: null };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--check') options.check = true;
    else if (args[i] === '--from' && args[i + 1]) options.from = args[++i];
    else return null;
  }
  return options;
}

// Returns the exit code: 0 done or in sync, 1 a copy is stale (with `check`), 2 there is no usable source.
function run({ check = false, from = null, env = process.env, root = ROOT, log = console.log, error = console.error } = {}) {
  const given = from || env.T_BROWSER_DIR || null;
  const source = given ? path.resolve(given, 'main') : path.join(root, 'apps', 'browser', 'main');
  if (!fs.existsSync(source)) {
    error(given ? `no main/ folder in ${path.resolve(given)}` : 'apps/browser is gone: name a t-browser folder with --from <dir> or T_BROWSER_DIR');
    return 2;
  }
  const missing = FILES.filter(name => !fs.existsSync(path.join(source, name)));
  if (missing.length) {
    error(`missing in ${source}: ${missing.join(', ')}`);
    return 2;
  }
  log(`source: ${source}`);
  const target = path.join(root, 'lib', 'browser-app-contract');
  let stale = 0;
  for (const name of FILES) {
    const want = fs.readFileSync(path.join(source, name));
    const file = path.join(target, name);
    const have = fs.existsSync(file) ? fs.readFileSync(file) : null;
    if (have && have.equals(want)) continue;
    stale += 1;
    if (check) error(`${have ? 'differs' : 'missing'}: lib/browser-app-contract/${name}`);
    else {
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(file, want);
      log(`wrote lib/browser-app-contract/${name}`);
    }
  }
  if (!stale) log('contract copies are in sync');
  return check && stale ? 1 : 0;
}

if (require.main === module) {
  const options = parseArgs(process.argv.slice(2));
  if (!options) console.error(USAGE);
  process.exitCode = options ? run(options) : 2;
}

module.exports = { run, parseArgs, FILES };
