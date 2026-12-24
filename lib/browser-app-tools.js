'use strict';
// The build tools of a T-Agent Browser source folder (its node_modules: Electron, the packager and what the UI needs), shared by
// services/browser-app-autobuild.js and scripts/browser-app.js. "Automatic rebuild after an update" in docs/design/browser-app-updates.md.
// Nothing runs at load.
const nodeFs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');

const readJson = (fs, file) => {
  try { const value = JSON.parse(fs.readFileSync(file, 'utf8')); return value && typeof value === 'object' ? value : null; } catch { return null; }
};

// Whether <dir>/node_modules holds what <dir>/package-lock.json names (npm records what it installed in node_modules/.package-lock.json).
function toolsReady(dir, { fs = nodeFs } = {}) {
  const lock = readJson(fs, path.join(dir, 'package-lock.json'));
  const have = readJson(fs, path.join(dir, 'node_modules', '.package-lock.json'));
  if (!lock || !lock.packages || !have || !have.packages) return false;
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!name.startsWith('node_modules/')) continue;
    const found = have.packages[name];
    if (!found) { if (entry.optional || entry.devOptional || entry.peer) continue; return false; }
    if (found.version !== entry.version) return false;
  }
  return fs.existsSync(path.join(dir, 'node_modules', 'electron', 'package.json'))
    && fs.existsSync(path.join(dir, 'node_modules', '@electron', 'packager', 'dist', 'index.js'));
}

// What a lock file says about the packages: its parsed value without the app's own version, which every release writes into it (the top-level
// `version` and that of `packages[""]`). Null when it cannot be read as JSON.
function lockedPackages(fs, dir) {
  const lock = readJson(fs, path.join(dir, 'package-lock.json'));
  if (!lock) return null;
  const { version, ...rest } = lock;
  if (rest.packages?.['']) {
    const { version: own, ...root } = rest.packages[''];
    rest.packages = { ...rest.packages, '': root };
  }
  return rest;
}

// Another source folder below `sourcesDir` whose tools can be copied into `dir`: its package-lock.json names the same packages (equal but for the
// app's own version) and its tools are whole. Only real folders are looked at (no link, no temporary name).
function reusableTools(sourcesDir, dir, { fs = nodeFs } = {}) {
  const wanted = lockedPackages(fs, dir);
  if (!wanted) return null;
  let names = [];
  try { names = fs.readdirSync(sourcesDir); } catch { return null; }
  for (const name of names.sort().reverse()) {
    const other = path.join(sourcesDir, name);
    if (name.startsWith('.') || other === dir) continue;
    try { if (!fs.lstatSync(other).isDirectory() || !fs.lstatSync(path.join(other, 'node_modules')).isDirectory()) continue; } catch { continue; }
    const lock = lockedPackages(fs, other);
    if (lock && isDeepStrictEqual(lock, wanted) && toolsReady(other, { fs })) return other;
  }
  return null;
}

// The copy of a node_modules folder: on macOS a clone where the disk can (APFS), elsewhere a plain copy. Links stay links.
const copyCommand = (from, to, platform = process.platform) => ['/bin/cp', platform === 'darwin' ? '-Rc' : '-R', from, to];

const NPM_CI = Object.freeze(['ci', '--include=dev', '--no-audit', '--no-fund']);

// The npm that belongs to the running node, else the one of PATH.
function npmFor(execPath, { fs = nodeFs } = {}) {
  const beside = path.join(path.dirname(execPath), 'npm');
  return fs.existsSync(beside) ? beside : 'npm';
}

module.exports = { toolsReady, reusableTools, copyCommand, npmFor, NPM_CI };
