'use strict';
// Which tests a change can affect ("Test runner" in docs/design/page-bundles-and-tests.md). Conservative by design: when in doubt, run more.
// Pure functions over a list of repository files and a reader, so the runner's own test can use a fixture tree.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist']);
const EXTENSIONS = ['', '.js', '.cjs', '.mjs', '.jsx', '.json'];

// A glob with `*` (not across "/"), `**` (across "/"), `?` and `{a,b}` as a RegExp.
function globToRegExp(glob) {
  let out = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; out += '(?:.*/)?'; } else out += '.*';
      } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') { braces++; out += '(?:'; }
    else if (c === '}' && braces) { braces--; out += ')'; }
    else if (c === ',' && braces) out += '|';
    else out += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + out + '$');
}

const regexCache = new Map();
function matchesGlob(rel, glob) {
  let re = regexCache.get(glob);
  if (!re) { re = globToRegExp(glob); regexCache.set(glob, re); }
  return re.test(rel);
}
const matchesAny = (rel, globs) => (globs || []).some(glob => matchesGlob(rel, glob));

// Every file of the tree below `root` (repository paths), without node_modules, .git and dist.
function listFiles(root) {
  const out = [];
  const walk = (dir, prefix) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const rel = prefix ? prefix + '/' + entry.name : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (entry.isFile()) out.push(rel);
    }
  };
  walk(root, '');
  return out.sort();
}

const isUnitTest = rel => /^test\/[^/]+\.test\.js$/.test(rel);
const isBrowserScript = rel => /^scripts\/test-[^/]+-browser\.cjs$/.test(rel);
// A test of the Chrome extension (`manifest.extensionTests`): run by name, selected as a unit test.
const isExtensionTest = rel => /^extensions\/chrome\/test\/[^/]+\.test\.cjs$/.test(rel);
function testFiles(files) {
  return { unit: files.filter(isUnitTest).sort(), browser: files.filter(isBrowserScript).sort() };
}

const SPECIFIER = /(?:require\(\s*|import\(\s*|from\s+|import\s+)(['"`])(\.{1,2}\/[^'"`\n]*)\1/g;

// The repository files a file names through relative `require(...)` / `import ... from` / `import(...)`.
function directDeps(rel, text, fileSet) {
  const deps = new Set();
  for (const match of text.matchAll(SPECIFIER)) {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(rel), match[2]));
    for (const candidate of [...EXTENSIONS.map(ext => base + ext), ...EXTENSIONS.slice(1).map(ext => base + '/index' + ext)]) {
      if (fileSet.has(candidate)) { deps.add(candidate); break; }
    }
  }
  return [...deps];
}

function makeGraph(files, readText) {
  const fileSet = new Set(files);
  const direct = new Map();
  const depsOf = rel => {
    if (!direct.has(rel)) direct.set(rel, /\.(?:[cm]?js|jsx)$/.test(rel) ? directDeps(rel, readText(rel), fileSet) : []);
    return direct.get(rel);
  };
  const closures = new Map();
  const closure = rel => {
    if (closures.has(rel)) return closures.get(rel);
    const seen = new Set([rel]);
    const stack = [rel];
    while (stack.length) for (const dep of depsOf(stack.pop())) if (!seen.has(dep)) { seen.add(dep); stack.push(dep); }
    closures.set(rel, seen);
    return seen;
  };
  return { closure };
}

const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Does the text name the file by its repository path or by its base name (not as the tail of a longer name)?
function namesFile(text, rel) {
  if (text.includes(rel)) return true;
  const base = path.posix.basename(rel);
  return new RegExp('(?:^|[^\\w.\\-])' + escapeRegExp(base) + '(?![\\w\\-])').test(text);
}

// The changed files of the working tree against the merge base with `base` (committed, staged, unstaged and untracked).
function changedFiles(root, base) {
  const git = args => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.error || '').toString().trim()}`);
    return result.stdout.split('\n').filter(Boolean);
  };
  const mergeBase = git(['merge-base', base, 'HEAD'])[0];
  const set = new Set([
    ...git(['diff', '--name-only', '--no-renames', mergeBase]),
    ...git(['diff', '--name-only', '--no-renames', '--cached']),
    ...git(['ls-files', '--others', '--exclude-standard']),
  ]);
  return [...set].sort();
}

// The selection. `changed` are repository paths (they may no longer exist). Returns
//   { unit: Map(file -> reasons), browser: Map(file -> reasons), full: { unit: reason|null, browser: reason|null }, notes: [string], loadStats }
// where a full run has put every file of that kind into the map.
//
// `loads` is `{ sources: Set(repository paths of the inputs of the current bundles), records: { browser script: { sources: [path] } } }`, or null.
// With it (and `manifest.bundle`) the bundles are derived files ("Load records" in "Test runner" in docs/design/page-bundles-and-tests.md): a build
// output selects the freshness test and no browser script, and a changed bundle source selects the browser scripts whose record lists it and those
// without a record. Without it (null) every build output is shell-wide, as it was before the records existed.
function selectChanged({ files, changed, manifest, readText, loads = null }) {
  const { unit, browser } = testFiles(files);
  const fileSet = new Set(files);
  const selection = { unit: new Map(), browser: new Map(), full: { unit: null, browser: null }, notes: [] };
  const add = (kind, file, reason) => {
    const map = selection[kind];
    if (!map.has(file)) map.set(file, []);
    if (!map.get(file).includes(reason)) map.get(file).push(reason);
  };
  const kindOf = file => (isBrowserScript(file) ? 'browser' : 'unit');
  const bundle = manifest.bundle || null;
  const recorded = bundle && loads ? new Set(Object.values(loads.records || {}).flatMap(record => (record && record.sources) || [])) : null;
  const hasRecord = script => Boolean(loads && loads.records && loads.records[script] && Array.isArray(loads.records[script].sources));
  if (bundle && loads) selection.loadStats = { withRecord: browser.filter(hasRecord).length, withoutRecord: browser.filter(script => !hasRecord(script)).length };
  const fullRun = (kind, reason) => {
    if (!selection.full[kind]) selection.full[kind] = reason;
    for (const file of kind === 'unit' ? unit : browser) add(kind, file, `full run: ${reason}`);
  };

  const sourceChanged = changed.filter(file => !isUnitTest(file) && !isBrowserScript(file) && !file.endsWith('.md'));
  let graph = null;
  const texts = new Map();
  const text = file => {
    if (!texts.has(file)) texts.set(file, readText(file));
    return texts.get(file);
  };

  for (const file of changed) {
    if ((isUnitTest(file) || isBrowserScript(file))) {
      if (fileSet.has(file)) add(kindOf(file), file, 'the test file itself changed');
      continue;
    }
    if (isExtensionTest(file)) {
      if (fileSet.has(file)) add('unit', file, 'the test file itself changed');
      continue;
    }
    const full = manifest.fullRun.find(rule => matchesAny(file, rule.globs));
    if (full) {
      for (const kind of full.kinds) fullRun(kind, `${file}: ${full.reason}`);
      continue;
    }
    const isDoc = file.endsWith('.md');
    if (!isDoc && matchesAny(file, manifest.ignore)) { selection.notes.push(`${file}: no test depends on it (ignored by the manifest)`); continue; }

    let covered = false;
    // A build output (records mode) selects no browser script; a bundle source selects them by their load records.
    const isOutput = Boolean(bundle) && matchesAny(file, bundle.outputs);
    const isBundleSource = Boolean(recorded) && !isOutput && !isDoc && (loads.sources.has(file) || recorded.has(file));
    const byRecords = Boolean(recorded) && (isOutput || isBundleSource);
    const hit = (kind, test, reason) => { if (isOutput && recorded && kind === 'browser') return; add(kind, test, reason); covered = true; };
    if (byRecords) {
      covered = true;
      if (bundle.freshTest && fileSet.has(bundle.freshTest)) add('unit', bundle.freshTest, isOutput ? `the build output ${file} changed` : `its bundle source ${file} changed`);
    }
    if (isBundleSource) {
      for (const script of browser) {
        if (!hasRecord(script)) add('browser', script, `no load record yet (${file} changed)`);
        else if (loads.records[script].sources.includes(file)) add('browser', script, `loaded ${file} in its last passing run`);
      }
    }
    if (isOutput && !recorded) {
      covered = true;
      for (const script of browser) add('browser', script, `shell-wide: ${file} (the build outputs are shell-wide without load records)`);
    }
    // Unit tests that read whole folders (`sourceScans`): selected, but the file is not covered by them.
    for (const scan of isOutput ? [] : manifest.sourceScans || []) if (fileSet.has(scan.test) && matchesAny(file, scan.sources)) add('unit', scan.test, `reads every source of the page: ${file}`);
    // Unit tests that load a whole group of files in a way no path shows (`sharedLoads`).
    for (const group of manifest.sharedLoads || []) {
      if (!matchesAny(file, group.sources)) continue;
      for (const test of unit) if (text(test).includes(group.mention)) add('unit', test, `loads the ${group.name}: ${file}`);
    }
    // Tests that name the file by its path or its base name in a string (they read it with fs or load it with vm).
    for (const test of [...unit, ...browser]) if (namesFile(text(test), file)) hit(kindOf(test), test, `names ${file}`);
    if (!isDoc) {
      graph = graph || makeGraph(files, text);
      if (fileSet.has(file)) {
        for (const test of [...unit, ...browser]) if (graph.closure(test).has(file)) hit(kindOf(test), test, `requires ${file}`);
      }
      for (const area of byRecords ? [] : manifest.areas) {
        if (!matchesAny(file, area.sources)) continue;
        covered = true;
        for (const test of browser) if (matchesAny(test, area.tests)) add('browser', test, `area ${area.name}: ${file}`);
      }
      if (!byRecords && matchesAny(file, manifest.shellWide)) {
        covered = true;
        for (const test of browser) add('browser', test, `shell-wide: ${file}`);
      }
      if (manifest.expensive.some(entry => matchesAny(file, entry.inputs))) covered = true;
    }
    if (!isDoc) {
      for (const entry of manifest.extensionTests || []) {
        if (!matchesAny(file, entry.sources)) continue;
        covered = true;
        for (const test of files) if (isExtensionTest(test) && matchesAny(test, entry.tests)) add('unit', test, `extension tests ${entry.name}: ${file}`);
      }
    }
    if (!covered && !isDoc) {
      const page = manifest.pageRoots.some(prefix => file.startsWith(prefix));
      const reason = `${file}: no test reaches it and no area covers it`;
      fullRun('unit', reason);
      if (page) fullRun('browser', reason);
    }
  }
  selection.sourceChanged = sourceChanged;
  return selection;
}

// The coverage of the area map: browser scripts that no area runs, files of the page's source folders that no area or shell-wide rule claims,
// and globs that match nothing (a dead rule).
function checkAreaCoverage({ files, manifest }) {
  const { browser } = testFiles(files);
  const sourceGlobs = [...manifest.areas.flatMap(area => area.sources), ...manifest.shellWide];
  const folders = ['scripts/h5-shell/', 'scripts/mindmap/', 'scripts/notebook/'];
  const uncoveredScripts = browser.filter(file => !manifest.areas.some(area => matchesAny(file, area.tests)));
  const uncoveredSources = files.filter(file => folders.some(prefix => file.startsWith(prefix)) && !matchesAny(file, sourceGlobs));
  const deadGlobs = [];
  for (const area of manifest.areas) {
    for (const glob of area.tests) if (!browser.some(file => matchesGlob(file, glob))) deadGlobs.push(`${area.name} tests: ${glob}`);
    for (const glob of area.sources) if (!files.some(file => matchesGlob(file, glob))) deadGlobs.push(`${area.name} sources: ${glob}`);
  }
  for (const glob of manifest.shellWide) if (!files.some(file => matchesGlob(file, glob))) deadGlobs.push(`shell-wide: ${glob}`);
  for (const scan of manifest.sourceScans || []) {
    if (!files.includes(scan.test)) deadGlobs.push(`source scan test: ${scan.test}`);
    for (const glob of scan.sources) if (!files.some(file => matchesGlob(file, glob))) deadGlobs.push(`source scan sources: ${glob}`);
  }
  for (const group of manifest.sharedLoads || []) {
    for (const glob of group.sources) if (!files.some(file => matchesGlob(file, glob))) deadGlobs.push(`${group.name} shared sources: ${glob}`);
  }
  for (const entry of manifest.extensionTests || []) {
    for (const glob of entry.tests) if (!files.some(file => isExtensionTest(file) && matchesGlob(file, glob))) deadGlobs.push(`${entry.name} extension tests: ${glob}`);
    for (const glob of entry.sources) if (!files.some(file => matchesGlob(file, glob))) deadGlobs.push(`${entry.name} extension sources: ${glob}`);
  }
  return { uncoveredScripts, uncoveredSources, deadGlobs };
}

module.exports = {
  globToRegExp, matchesGlob, matchesAny, listFiles, isUnitTest, isBrowserScript, testFiles, directDeps, makeGraph, namesFile,
  changedFiles, selectChanged, checkAreaCoverage,
};
