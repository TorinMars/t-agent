#!/usr/bin/env node
'use strict';
// The one test runner of the project: `npm test`, `npm run test:quick` and `npm run test:changed` all run this file.
// "Test runner" in docs/design/page-bundles-and-tests.md explains the options, the manifest (scripts/test-manifest.js), the cache and the selection
// (scripts/test-select.js). Node built-ins only.
//
//   node scripts/run-tests.js [options] [file ...]
//     file ...            run exactly these files (unit tests, or browser scripts scripts/test-*-browser.cjs), whatever their cache state
//     --unit / --browser  only the unit tests / only the browser scripts
//     --changed           only the tests the change can affect (see --base, --dry-run)
//     --base <ref>        the base of --changed (default origin/main)
//     --changed-files a,b use this list instead of git (what-if; implies --changed)
//     --changed-list <f>  read the changed files from the file <f>, one repository path per line, instead of git (replay; implies --changed)
//     --no-loads          do not use or refresh the load records (every build output is shell-wide, as before the records existed)
//     --dry-run           print what would run and why; run nothing
//     --all               ignore the input-hash skip of the expensive tests
//     --quiet             one line per passed file
//     --timeout <s>       one time limit for every file
//     --jobs <n>          workers for the unit tests      (TA_TEST_JOBS;         default min(CPUs, 8), min(CPUs, 6) on macOS; 40% of the CPUs when both kinds run at once)
//     --browser-jobs <n>  workers for the browser scripts (TA_TEST_BROWSER_JOBS; default 4; 60% of the CPUs when both kinds run at once)
//     --shard <i>/<n>     run only shard i of n (1 <= i <= n): the files of the run are cut into n parts of about the same weight (scripts/test-weights.json), the same
//                         way on every machine; every file is in exactly one shard, except the `ownJob` files of the manifest, which are in none (the Test workflow of
//                         GitHub runs one job per shard, and one for those files)
//     --sequential        run the unit tests first and the browser scripts after them, as before the two kinds ran at the same time (TA_TEST_SEQUENTIAL=1)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const select = require('./test-select');
const { createAgentHomes, TEST_PASTEBOARD } = require('../test-support/agent-homes');

const DEFAULT_ROOT = path.resolve(__dirname, '..');
const SECURITY_SCAN_NOTE = "on macOS a freshly written executable may be waiting for the system's security scan (XprotectService / syspolicyd)";

// ---------------------------------------------------------------- options

function parseArgs(argv, env = process.env) {
  const opts = {
    files: [], unit: false, browser: false, changed: false, base: 'origin/main', dryRun: false, all: false, quiet: false,
    changedFiles: null, noLoads: false, sequential: false, shard: null, timeout: null, jobs: null, browserJobs: null, root: null, cacheDir: null, help: false,
  };
  const number = (name, value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} needs a positive number, got "${value}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline = null;
    const eq = arg.startsWith('--') ? arg.indexOf('=') : -1;
    if (eq > 0) { inline = arg.slice(eq + 1); arg = arg.slice(0, eq); }
    const value = () => {
      if (inline !== null) return inline;
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      return argv[++i];
    };
    if (arg === '--unit') opts.unit = true;
    else if (arg === '--browser') opts.browser = true;
    else if (arg === '--changed') opts.changed = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--all') opts.all = true;
    else if (arg === '--sequential') opts.sequential = true;
    else if (arg === '--shard') {
      const text = value();
      const m = /^(\d+)\/(\d+)$/.exec(text);
      if (!m || Number(m[1]) < 1 || Number(m[2]) < 1 || Number(m[1]) > Number(m[2])) throw new Error(`--shard needs <i>/<n> with 1 <= i <= n, got "${text}"`);
      opts.shard = { index: Number(m[1]), count: Number(m[2]) };
    }
    else if (arg === '--quiet') opts.quiet = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--base') opts.base = value();
    else if (arg === '--changed-files') { opts.changedFiles = value().split(',').map(x => x.trim()).filter(Boolean); opts.changed = true; }
    else if (arg === '--changed-list') {
      const file = value();
      let text;
      try { text = fs.readFileSync(path.resolve(file), 'utf8'); } catch (err) { throw new Error(`--changed-list: cannot read ${file}: ${err.code || err.message}`); }
      opts.changedFiles = text.split('\n').map(x => x.trim()).filter(Boolean);
      opts.changed = true;
    } else if (arg === '--no-loads') opts.noLoads = true;
    else if (arg === '--timeout') opts.timeout = number(arg, value());
    else if (arg === '--jobs') opts.jobs = Math.floor(number(arg, value()));
    else if (arg === '--browser-jobs') opts.browserJobs = Math.floor(number(arg, value()));
    else if (arg === '--root') opts.root = path.resolve(value());
    else if (arg === '--cache-dir') opts.cacheDir = path.resolve(value());
    else if (arg.startsWith('-')) throw new Error(`unknown option ${arg}`);
    else opts.files.push(arg);
  }
  if (env.TA_TEST_SEQUENTIAL && !/^(0|false|no)$/i.test(env.TA_TEST_SEQUENTIAL)) opts.sequential = true;
  if (opts.jobs === null && env.TA_TEST_JOBS) opts.jobs = Math.floor(number('TA_TEST_JOBS', env.TA_TEST_JOBS));
  if (opts.browserJobs === null && env.TA_TEST_BROWSER_JOBS) opts.browserJobs = Math.floor(number('TA_TEST_BROWSER_JOBS', env.TA_TEST_BROWSER_JOBS));
  return opts;
}

// The default worker counts. One kind at a time (a run of one kind, or --sequential): unit min(CPUs, 8) (6 on macOS), browser 4. With `overlap`
// (unit tests and browser scripts at the same time) the CPUs are shared: 40% for the unit tests, 60% for the browser scripts (a browser script waits
// for its page most of the time, 4 browser workers use about 15% of the 12 CPUs of the build machine), so that the total is the number of CPUs.
function defaultJobs({ cpus = os.cpus().length, platform = process.platform, overlap = false } = {}) {
  if (overlap) return { unit: Math.max(2, Math.round(cpus * 0.4)), browser: Math.max(2, Math.round(cpus * 0.6)) };
  return { unit: Math.max(1, Math.min(cpus, platform === 'darwin' ? 6 : 8)), browser: 4 };
}

function loadWarning({ load = os.loadavg()[0], cpus = os.cpus().length } = {}) {
  if (load > cpus * 2) return `WARNING: the 1-minute load average is ${load.toFixed(1)} on ${cpus} CPUs (more than twice the CPU count): the results will be unreliable and files may time out.`;
  if (load > cpus) return `WARNING: the 1-minute load average is ${load.toFixed(1)}, above the ${cpus} CPUs: the machine is busy and the run will be slower.`;
  return null;
}

// ---------------------------------------------------------------- cache (timings and passing hashes)

function cacheDirFor(root, opts) {
  return opts.cacheDir || process.env.TA_TEST_CACHE_DIR || path.join(root, 'node_modules', '.cache', 't-agent-tests');
}

function readJson(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return data && typeof data === 'object' && data.files && typeof data.files === 'object' ? data : { version: 1, files: {} };
  } catch { return { version: 1, files: {} }; }
}

function writeJson(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
    fs.renameSync(tmp, file);
    return true;
  } catch { return false; }
}

function loadCache(dir) {
  return { dir, timingsFile: path.join(dir, 'timings.json'), passedFile: path.join(dir, 'passed.json'), loadsFile: path.join(dir, 'loads.json'),
    timings: readJson(path.join(dir, 'timings.json')), passed: readJson(path.join(dir, 'passed.json')), loads: readJson(path.join(dir, 'loads.json')) };
}

// ---------------------------------------------------------------- the guard of the person's own agent folders

// The skills installed for the person's agents (`<home>/.claude/skills/*/SKILL.md`, the managed Claude home's skills
// `<home>/.config/t-agent/claude/skills/*/SKILL.md`, `<home>/.codex/skills/*/SKILL.md`) as { file: "<mtime>:<size>" }.
// A test must never write there: on 2026-12-02 test servers were found to have replaced the person's installed skills for a day and a half without
// anyone noticing (services/agent-skills.js autoUpdate, fixed since). The runner looks before and after a run and fails the run when one changed.
function agentFolders(home) {
  const seen = {};
  for (const folder of [path.join('.claude', 'skills'), path.join('.config', 't-agent', 'claude', 'skills'), path.join('.codex', 'skills')]) {
    const root = path.join(home, folder);
    let names = [];
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const name of names) {
      const file = path.join(root, name, 'SKILL.md');
      try { const stat = fs.statSync(file); seen[file] = `${stat.mtimeMs}:${stat.size}`; } catch { /* not a skill folder */ }
    }
  }
  return seen;
}
// The files that differ between two looks (changed, added or removed), sorted.
function changedAgentFiles(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(file => before[file] !== after[file]).sort();
}

// ---------------------------------------------------------------- load records (which bundle sources a browser script loaded)

// The in-memory build of the page bundles of `root` (scripts/build-page-bundles.js): { metafile, files: Map(repository path -> Buffer) }.
function buildBundles(root) {
  const script = path.join(root, 'scripts', 'build-page-bundles.js');
  if (!fs.existsSync(script)) throw new Error('scripts/build-page-bundles.js does not exist');
  return require(script).buildInMemory();
}

// The repository paths of the sources of the current bundles: the inputs of every output, without the dependencies (a dependency change is a full run
// through package-lock.json).
function bundleSources(metafile) {
  const sources = new Set();
  for (const output of Object.values(metafile.outputs || {})) for (const input of Object.keys(output.inputs || {})) if (!isDependency(input)) sources.add(input);
  return sources;
}
const isDependency = rel => rel.startsWith('node_modules/') || rel.includes('/node_modules/');

// The load record of one script from the URL pathnames it requested: the sorted sources of every bundle output it loaded, or null when a loaded
// bundle path is not an output of the current build, or the file on disk is not that output (the bundles on disk are stale): then nothing is known.
function recordFromLoads(root, paths, bundles, bundle) {
  const sources = new Set();
  for (const urlPath of paths) {
    const rel = path.posix.join(bundle.urlRoot, urlPath);
    if (!select.matchesAny(rel, bundle.outputs)) continue;
    const output = bundles.metafile.outputs[rel];
    if (!output) return null;
    const built = bundles.files && bundles.files.get(rel);
    if (built) {
      let disk = null;
      try { disk = fs.readFileSync(path.join(root, rel)); } catch { /* reported as stale below */ }
      if (!disk || !disk.equals(built)) return null;
    }
    for (const input of Object.keys(output.inputs || {})) if (!isDependency(input)) sources.add(input);
  }
  return [...sources].sort();
}

function readLoadsFile(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data || !Array.isArray(data.paths) || !(data.contexts > 0)) return null;
    return data.paths.filter(p => typeof p === 'string');
  } catch { return null; }
}

// The files in the order they should start: slowest known first; files with no timing count as the median of the known ones.
function orderFiles(files, timings) {
  const known = files.map(f => timings.files[f] && Number(timings.files[f].seconds)).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  const median = known.length ? known[Math.floor(known.length / 2)] : 0;
  const estimate = f => (timings.files[f] && Number.isFinite(Number(timings.files[f].seconds)) ? Number(timings.files[f].seconds) : median);
  return files.slice().sort((a, b) => estimate(b) - estimate(a) || (a < b ? -1 : a > b ? 1 : 0));
}

// ---------------------------------------------------------------- input hash of the expensive tests

const toolchainCache = new Map();
function toolchainIdentity(command, cwd) {
  if (!command || !command.length) return 'none';
  const key = command.join('\0');
  if (!toolchainCache.has(key)) {
    const result = spawnSync(command[0], command.slice(1), { encoding: 'utf8', timeout: 15000, cwd });
    toolchainCache.set(key, result.error || result.status !== 0 ? 'absent' : `${result.stdout || ''}${result.stderr || ''}`.trim().slice(0, 300));
  }
  return toolchainCache.get(key);
}

function hashInputs(root, entry, files) {
  const hash = crypto.createHash('sha256');
  hash.update(`toolchain:${toolchainIdentity(entry.toolchain, root)}\0`);
  for (const name of entry.env || []) hash.update(`env:${name}=${process.env[name] || ''}\0`);
  const inputs = files.filter(f => f === entry.file || select.matchesAny(f, entry.inputs)).sort();
  for (const rel of inputs) {
    let content;
    try { content = fs.readFileSync(path.join(root, rel)); } catch { continue; }
    hash.update(`${rel}\0${crypto.createHash('sha256').update(content).digest('hex')}\0`);
  }
  return hash.digest('hex');
}

// ---------------------------------------------------------------- processes

const activeGroups = new Set();
let interrupted = false;

function snapshotProcesses(rootPid) {
  const result = spawnSync('ps', ['-axo', 'pid=,ppid=,pgid=,stat=,etime=,command='], { encoding: 'utf8', timeout: 10000 });
  if (result.error || result.status !== 0) return [];
  const all = [];
  for (const line of result.stdout.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    if (m) all.push({ pid: +m[1], ppid: +m[2], pgid: +m[3], state: m[4], elapsed: m[5], command: m[6].slice(0, 200) });
  }
  const family = new Set([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of all) if (!family.has(p.pid) && (family.has(p.ppid) || p.pgid === rootPid)) { family.add(p.pid); grew = true; }
  }
  return all.filter(p => family.has(p.pid) && p.pid !== process.pid);
}

function groupAlive(pid) {
  try { process.kill(-pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
}

function killGroup(pid, signal) {
  try { process.kill(-pid, signal); } catch { /* already gone */ }
}

function killAllActive(signal) {
  for (const pid of activeGroups) killGroup(pid, signal);
}

function describeProcesses(list) {
  return list.map(p => `  pid ${p.pid}  state ${p.state}  elapsed ${p.elapsed}  ${p.command}`).join('\n');
}

// ---------------------------------------------------------------- one file

const BROWSER_PRELOAD = path.join(__dirname, 'test-browser-preload.cjs');
// Loaded into every test process: it ends the process group once this runner is gone ("Runner gone" in docs/design/page-bundles-and-tests.md).
const WATCHDOG = path.join(__dirname, 'test-watchdog.cjs');
const COUNT_KEYS = ['tests', 'pass', 'fail', 'skipped', 'cancelled', 'todo'];
const ANSI = /\u001b\[[0-9;]*m/g;
function parseCounts(rawOutput) {
  const output = rawOutput.replace(ANSI, '');
  const counts = { tests: 0, pass: 0, fail: 0, skipped: 0, cancelled: 0, todo: 0 };
  for (const key of COUNT_KEYS) {
    const matches = [...output.matchAll(new RegExp(`^(?:ℹ|#)\\s+${key}\\s+(\\d+)\\s*$`, 'gm'))];
    if (matches.length) counts[key] = Number(matches[matches.length - 1][1]);
  }
  return counts;
}

// Starts `node --test <file>` in its own process group. Resolves (never rejects) with
//   { file, status: 'passed'|'failed'|'timeout', code, seconds, output, counts, leftovers: [process], timedOutAfter }
function runFile({ root, file, timeoutSec, graceMs = 3000, drainMs = 1500, env = process.env, preload = null, homesRoot = os.tmpdir() }) {
  return new Promise(resolve => {
    const started = Date.now();
    // The output is read by this runner and by people in logs: no colours, whatever the terminal asked for.
    // A test never runs on the agent homes of the person who runs it: every file gets empty ones of its own, removed when it ends
    // (test-support/agent-homes.js). Tests that need particular ones name them.
    const homesDir = fs.mkdtempSync(path.join(homesRoot, 'ta-test-homes-'));
    const childEnv = { ...env, ...createAgentHomes(homesDir), NO_COLOR: '1' };
    const removeHomes = () => fs.rmSync(homesDir, { recursive: true, force: true });
    delete childEnv.FORCE_COLOR;
    delete childEnv.NODE_TEST_CONTEXT;   // set when this runner itself runs inside `node --test` (its own test): the child must be a top-level run
    childEnv.TA_TEST_RUNNER_PID = String(process.pid); // read by the watchdog (scripts/test-watchdog.cjs)
    childEnv.TA_CLIPBOARD_PASTEBOARD = TEST_PASTEBOARD; // a Mac clipboard helper started under a test never watches or writes the person's pasteboard
    if (childEnv.TA_AUTO_PROXY === undefined) childEnv.TA_AUTO_PROXY = '0'; // a server started by a test never looks for the local proxy app of this computer (lib/local-proxy.js)
    // `preload` (browser scripts only) goes in as `--require`, not NODE_OPTIONS: NODE_OPTIONS would reach every process the script starts.
    const nodeArgs = ['--test', '--test-reporter=spec', '--require', WATCHDOG, ...(preload ? ['--require', preload] : []), file];
    const child = spawn(process.execPath, nodeArgs, { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv });
    const pid = child.pid;
    if (!pid) {
      removeHomes();
      resolve({ file, status: 'failed', code: null, seconds: 0, output: 'could not start the test process\n', counts: parseCounts(''), leftovers: [] });
      return;
    }
    activeGroups.add(pid);
    let output = '';
    let timedOut = false;
    let exited = false;
    let done = false;
    let exitCode = null;
    let leftovers = [];
    const timers = new Set();
    const later = (fn, ms) => { const t = setTimeout(fn, ms); timers.add(t); return t; };
    const every = (fn, ms) => { const t = setInterval(fn, ms); timers.add(t); return t; };
    child.stdout.on('data', d => { output += d; });
    child.stderr.on('data', d => { output += d; });
    child.on('error', err => { output += `\n${err.message}\n`; });

    const finish = () => {
      if (done) return;
      done = true;
      for (const t of timers) { clearTimeout(t); clearInterval(t); }
      child.stdout.destroy(); child.stderr.destroy();
      if (!timedOut && groupAlive(pid)) {
        leftovers = snapshotProcesses(pid).filter(p => !p.state.startsWith('Z') && p.pid !== pid);
        killGroup(pid, 'SIGKILL');
      }
      activeGroups.delete(pid);
      removeHomes();
      const status = timedOut ? 'timeout' : exitCode === 0 ? 'passed' : 'failed';
      resolve({ file, status, code: exitCode, seconds: (Date.now() - started) / 1000, output, counts: parseCounts(output), leftovers, timedOutAfter: timeoutSec });
    };

    child.on('exit', code => {
      exited = true;
      exitCode = code;
      if (!timedOut) later(finish, drainMs);   // a grandchild may still hold the pipes: do not wait for 'close' for ever
    });
    child.on('close', () => { if (!timedOut) finish(); });

    later(() => {
      if (done) return;
      timedOut = true;
      leftovers = snapshotProcesses(pid).filter(p => !p.state.startsWith('Z'));
      killGroup(pid, 'SIGTERM');
      const watch = every(() => { if (exited && !groupAlive(pid)) { clearInterval(watch); later(finish, 50); } }, 100);
      later(() => {
        killGroup(pid, 'SIGKILL');
        for (const p of leftovers) if (p.pgid !== pid) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone */ } }
        later(finish, 300);
      }, graceMs);
    }, timeoutSec * 1000);
  });
}

// ---------------------------------------------------------------- pool

// Runs `runOne(file)` for every file, `jobs` at a time, in the given order. At most `maxFresh` files of `fresh` run at the same time.
function runPool(files, jobs, runOne, { fresh = new Set(), maxFresh = 2 } = {}) {
  return new Promise(resolve => {
    const queue = files.slice();
    const results = [];
    let running = 0;
    let freshRunning = 0;
    let resolved = false;
    const pump = () => {
      while (running < jobs) {
        const index = queue.findIndex(f => !fresh.has(f) || freshRunning < maxFresh);
        if (index < 0) break;
        const [file] = queue.splice(index, 1);
        const isFresh = fresh.has(file);
        running++;
        if (isFresh) freshRunning++;
        Promise.resolve().then(() => runOne(file)).then(
          r => results.push(r),
          err => results.push({ file, status: 'failed', code: null, seconds: 0, output: `runner error: ${err && err.stack || err}\n`, counts: parseCounts(''), leftovers: [] }),
        ).then(() => { running--; if (isFresh) freshRunning--; pump(); });
      }
      if (!queue.length && running === 0 && !resolved) { resolved = true; resolve(results); }
    };
    pump();
  });
}

// Runs unit tests and browser scripts at the same time ("Workers" in "Test runner" of docs/design/page-bundles-and-tests.md).
//   items       [{ file, kind: 'unit' | 'browser' }] in the order they should start (the slowest first); each kind takes the first of its own items
//   jobs        { unit, browser }: the workers of each kind. When the unit tests are all started, the browser scripts may also use the unit workers
//               that are idle, so at most jobs.unit + jobs.browser files run at once and a late browser script is not held back by an empty unit pool
//   exclusive   files (the expensive ones: Swift, Gradle, installers) that never run together with a browser script. While one of them runs or has not
//               started yet, no browser script starts, and it starts only when no browser script is running
//   fresh       as in runPool: at most maxFresh of them at the same time
function runPools(items, jobs, runOne, { fresh = new Set(), maxFresh = 2, exclusive = new Set() } = {}) {
  return new Promise(resolve => {
    const queue = items.slice();
    const results = [];
    const running = { unit: 0, browser: 0 };
    let freshRunning = 0;
    let exclusiveRunning = 0;
    let resolved = false;
    const queued = kind => queue.filter(i => i.kind === kind).length;
    const limit = kind => (kind === 'browser' && !queued('unit') ? jobs.browser + Math.max(0, jobs.unit - running.unit) : jobs[kind]);
    const startable = item => {
      if (running[item.kind] >= limit(item.kind)) return false;
      if (fresh.has(item.file) && freshRunning >= maxFresh) return false;
      if (item.kind === 'browser') return exclusiveRunning === 0 && !queue.some(i => exclusive.has(i.file));
      if (exclusive.has(item.file)) return running.browser === 0;
      return true;
    };
    const pump = () => {
      for (;;) {
        const index = queue.findIndex(startable);
        if (index < 0) break;
        const [item] = queue.splice(index, 1);
        const { file, kind } = item;
        const isFresh = fresh.has(file);
        const isExclusive = exclusive.has(file);
        running[kind]++;
        if (isFresh) freshRunning++;
        if (isExclusive) exclusiveRunning++;
        Promise.resolve().then(() => runOne(file)).then(
          r => results.push(r),
          err => results.push({ file, status: 'failed', code: null, seconds: 0, output: `runner error: ${err && err.stack || err}\n`, counts: parseCounts(''), leftovers: [] }),
        ).then(() => { running[kind]--; if (isFresh) freshRunning--; if (isExclusive) exclusiveRunning--; pump(); });
      }
      if (!queue.length && !running.unit && !running.browser && !resolved) { resolved = true; resolve(results); }
    };
    pump();
  });
}

// ---------------------------------------------------------------- plan

function normalizeArg(root, arg) {
  const abs = path.resolve(process.cwd(), arg);
  let rel = path.relative(root, abs);
  if (rel.startsWith('..') || !fs.existsSync(abs)) {
    const alt = path.resolve(root, arg);
    if (fs.existsSync(alt)) rel = path.relative(root, alt);
    else throw new Error(`no such test file: ${arg}`);
  }
  return rel.split(path.sep).join('/');
}

// What to run: { unit: [{file, reasons}], browser: [...], skipped: [{file, at}], notes: [], full }
function buildPlan(opts, { root, manifest, cache, files, bundles = null, bundleError = null }) {
  const all = select.testFiles(files);
  const expensive = new Map(manifest.expensive.map(e => [e.file, e]));
  const plan = { unit: [], browser: [], skipped: [], notes: [], full: { unit: null, browser: null }, changed: null };
  const wantUnit = opts.files.length ? true : !opts.browser || opts.unit;
  const wantBrowser = opts.files.length ? true : !opts.unit || opts.browser;
  const entries = { unit: new Map(), browser: new Map() };
  const put = (kind, file, reason) => { if (!entries[kind].has(file)) entries[kind].set(file, []); entries[kind].get(file).push(reason); };

  if (opts.files.length) {
    for (const arg of opts.files) {
      const file = normalizeArg(root, arg);
      put(select.isBrowserScript(file) ? 'browser' : 'unit', file, 'named on the command line');
    }
  } else if (opts.changed) {
    const changed = opts.changedFiles || select.changedFiles(root, opts.base);
    plan.changed = changed;
    const cache2 = new Map();
    const readText = rel => { if (!cache2.has(rel)) { try { cache2.set(rel, fs.readFileSync(path.join(root, rel), 'utf8')); } catch { cache2.set(rel, ''); } } return cache2.get(rel); };
    const loads = bundles ? { sources: bundleSources(bundles.metafile), records: cache.loads.files } : null;
    const selection = select.selectChanged({ files, changed, manifest, readText, loads });
    if (manifest.bundle) {
      if (loads) plan.notes.push(`load records are used: the build outputs select no browser script; ${selection.loadStats.withRecord} browser scripts have a record, ${selection.loadStats.withoutRecord} have none (they are selected when a bundle source changes)`);
      else plan.notes.push(`conservative mode: ${opts.noLoads ? '--no-loads was given' : bundleError ? `the bundles could not be built (${bundleError})` : 'no bundle build'}; every build output selects every browser script`);
    }
    plan.notes.push(...selection.notes);
    plan.full = selection.full;
    for (const kind of ['unit', 'browser']) for (const [file, reasons] of selection[kind]) for (const r of reasons) put(kind, file, r);
  } else {
    for (const file of all.unit) put('unit', file, 'all unit tests');
    for (const file of all.browser) put('browser', file, 'all browser scripts');
  }

  // Expensive tests follow the hash of their inputs, except when named on the command line or with --all.
  const subject = e => !opts.files.length && !opts.all && expensive.has(e);
  const hashes = new Map();
  const hashOf = file => { if (!hashes.has(file)) hashes.set(file, hashInputs(root, expensive.get(file), files)); return hashes.get(file); };
  const unchangedSince = file => {
    const record = cache.passed.files[file];
    return record && record.hash === hashOf(file) ? record.at : null;
  };
  if (opts.changed && !opts.files.length && !opts.all && wantUnit) {
    for (const file of expensive.keys()) {
      const input = (plan.changed || []).find(c => select.matchesAny(c, expensive.get(file).inputs));
      if (files.includes(file) && input && !entries.unit.has(file)) put('unit', file, `its input ${input} changed`);
    }
    for (const file of expensive.keys()) {
      if (files.includes(file) && !entries.unit.has(file) && !unchangedSince(file)) put('unit', file, 'its inputs differ from the last passing run (or it never passed here)');
    }
  }
  for (const kind of ['unit', 'browser']) {
    if ((kind === 'unit' && !wantUnit) || (kind === 'browser' && !wantBrowser)) continue;
    for (const [file, reasons] of [...entries[kind]].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (subject(file)) {
        const at = unchangedSince(file);
        if (at) { plan.skipped.push({ file, at }); continue; }
      }
      plan[kind].push({ file, reasons });
    }
  }
  plan.hashOf = hashOf;
  plan.expensive = expensive;
  return plan;
}

// ---------------------------------------------------------------- shards

// The committed weights (scripts/test-weights.json, written by scripts/test-weights.js): { default: { unit, browser }, files: { path: seconds } }.
function loadWeights(root) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'test-weights.json'), 'utf8'));
    return { default: { unit: 0.5, browser: 15, ...(data.default || {}) }, files: data.files && typeof data.files === 'object' ? data.files : {} };
  } catch { return { default: { unit: 0.5, browser: 15 }, files: {} }; }
}

// Cuts `files` into `count` shards of about the same total weight: the heaviest file first, each to the shard with the smallest total so far (a tie goes to
// the lowest number). Depends only on the list and the weights, never on this machine's timings, so every machine that is given the same list makes the
// same cut. Returns Map(file -> shard number 1..count).
function assignShards(files, count, weights) {
  const weight = file => {
    const known = weights.files[file];
    return Number.isFinite(Number(known)) ? Number(known) : select.isBrowserScript(file) ? weights.default.browser : weights.default.unit;
  };
  const totals = Array(count).fill(0);
  const shardOf = new Map();
  for (const file of files.slice().sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : a > b ? 1 : 0))) {
    const shard = totals.indexOf(Math.min(...totals));
    totals[shard] += weight(file);
    shardOf.set(file, shard + 1);
  }
  shardOf.totals = totals;
  return shardOf;
}

// Keeps in `plan` only the files of shard `shard.index` of `shard.count`. The cut is made over every file the plan names, the skipped expensive files
// too (whether one is skipped depends on this machine's cache), so that two machines cut a run the same way. The files of `alone` (`ownJob` in the
// manifest: they have a job of their own) are in no shard. Returns the text for the output.
function applyShard(plan, shard, weights, alone = new Set()) {
  for (const kind of ['unit', 'browser']) plan[kind] = plan[kind].filter(e => !alone.has(e.file));
  plan.skipped = plan.skipped.filter(s => !alone.has(s.file));
  const everything = [...plan.unit.map(e => e.file), ...plan.browser.map(e => e.file), ...plan.skipped.map(s => s.file)];
  const shardOf = assignShards(everything, shard.count, weights);
  const mine = file => shardOf.get(file) === shard.index;
  plan.unit = plan.unit.filter(e => mine(e.file));
  plan.browser = plan.browser.filter(e => mine(e.file));
  plan.skipped = plan.skipped.filter(s => mine(s.file));
  const total = shardOf.totals.reduce((a, b) => a + b, 0);
  return `shard ${shard.index}/${shard.count}: ${plan.unit.length} unit tests and ${plan.browser.length} browser scripts, weight ${Math.round(shardOf.totals[shard.index - 1])} s of ${Math.round(total)} s`;
}

// ---------------------------------------------------------------- output

const rerunCommand = file => `node scripts/run-tests.js ${file}`;

function printResult(result, quiet, write) {
  const time = `${result.seconds.toFixed(1)} s`;
  const label = { passed: 'PASS', failed: 'FAIL', timeout: 'TIMEOUT' }[result.status];
  if (result.status === 'passed' && quiet) {
    write(`${label}  ${time.padStart(8)}  ${result.file}${result.leftovers.length ? '  (left processes behind)' : ''}\n`);
  } else {
    write(`\n===== ${label}  ${result.file}  (${time}) =====\n`);
    write(result.output.endsWith('\n') || !result.output ? result.output : result.output + '\n');
  }
  if (result.status === 'timeout') {
    write(`TIMED OUT after ${result.timedOutAfter} s: ${result.file}\n`);
    write(result.leftovers.length ? `processes still alive under it (state, elapsed, command):\n${describeProcesses(result.leftovers)}\n` : 'no process was left alive under it\n');
    if (process.platform === 'darwin') write(`note: ${SECURITY_SCAN_NOTE}\n`);
  } else if (result.leftovers.length) {
    write(`WARNING: ${result.file} finished but left processes behind (killed now):\n${describeProcesses(result.leftovers)}\n`);
  }
}

function summarize(results, skipped, wallSeconds) {
  const count = status => results.filter(r => r.status === status).length;
  const totals = { tests: 0, pass: 0, fail: 0 };
  for (const r of results) for (const key of Object.keys(totals)) totals[key] += r.counts[key];
  const lines = ['', '===== Summary ====='];
  lines.push(`files: ${results.length} run, ${count('passed')} passed, ${count('failed')} failed, ${skipped.length} skipped, ${count('timeout')} timed out`);
  lines.push(`tests: ${totals.tests} total, ${totals.pass} pass, ${totals.fail} fail (summed from the files that ran)`);
  lines.push(`wall time: ${wallSeconds.toFixed(1)} s`);
  const slow = results.slice().sort((a, b) => b.seconds - a.seconds).slice(0, 10);
  if (slow.length) {
    lines.push('slowest files:');
    for (const r of slow) lines.push(`  ${r.seconds.toFixed(1).padStart(7)} s  ${r.file}`);
  }
  const leaked = results.filter(r => r.status !== 'timeout' && r.leftovers.length);
  if (leaked.length) lines.push(`files that left processes behind: ${leaked.map(r => r.file).join(', ')}`);
  const bad = results.filter(r => r.status !== 'passed');
  if (bad.length) {
    lines.push('', 'FAILED:');
    for (const r of bad) lines.push(`  ${r.status === 'timeout' ? 'TIMED OUT' : 'FAILED'}  ${r.file}\n      re-run: ${rerunCommand(r.file)}`);
  }
  return { text: lines.join('\n') + '\n', totals, failed: bad.length };
}

// ---------------------------------------------------------------- progress

// In a T-Agent session a background run says how far it is (scripts/progress-report.js): the chat shows a bar, the count, the failed files and the
// time left. The time left comes from the per-file seconds (this machine's last timings, else the committed weights), not from the count of files: the
// slowest run first. `weights`: file -> seconds; `running`: file -> the time it started (ms).
function etaSeconds({ weights, finished, running, started, now, workers }) {
  let total = 0;
  let spent = 0;
  for (const [file, weight] of weights) {
    total += weight;
    if (finished.has(file)) spent += weight;
    else if (running.has(file)) spent += Math.min(weight, (now - running.get(file)) / 1000);
  }
  const left = Math.max(0, total - spent);
  const elapsed = (now - started) / 1000;
  // At the start too little has run to say how fast this machine is: the weights over the workers.
  return Math.round(elapsed < 30 || spent <= 0 ? left / Math.max(1, workers) : left * (elapsed / spent));
}

function createRunProgress({ reporter, weights, workers, now = Date.now, started = now(), every = 30_000 }) {
  const finished = new Set();
  const fails = [];
  let failed = 0;
  let running = new Map();
  const state = () => ({
    done: finished.size, total: weights.size, failed, fails: fails.slice(0, 10), label: 'Tests',
    eta_seconds: etaSeconds({ weights, finished, running, started, now: now(), workers }),
    running: [...running].filter(([, at]) => now() - at > 60000).slice(0, 5).map(([file, at]) => `${file} (${Math.round((now() - at) / 1000)} s)`),
  });
  let beat = null;
  return {
    start(files) {
      running = files;
      reporter.report(state());
      beat = setInterval(() => reporter.report(state()), every);
      if (beat.unref) beat.unref();
    },
    file(result) {
      finished.add(result.file);
      if (result.status !== 'passed') { failed += 1; fails.push(result.file); }
      reporter.report(state());
    },
    end() { clearInterval(beat); return reporter.flush(state()); },
  };
}

// ---------------------------------------------------------------- the clipboard guard

// No test may write the clipboard of the computer it runs on ("Agent homes of tests" in docs/design/page-bundles-and-tests.md). On macOS the
// runner reads the pasteboard's change count (never its content) before and after each file that deals with a clipboard or starts Electron.
// The person copies things while tests run, so one change is not proof: the file runs once more, and fails only if the count moves again.
const CLIPBOARD_FILE = /clipboard|pasteboard|pbcopy|pbpaste|_electron/i;

// -> the change count as text, or null where it cannot be read.
function pasteboardCount({ platform = process.platform, exec = execFileSync } = {}) {
  if (platform !== 'darwin') return null;
  try {
    return String(exec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount'], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] })).trim() || null;
  } catch { return null; }
}

// Runs a file through `run()`; `count` reads the change count. -> run()'s result, failed when the count moved during both of two runs.
async function guardClipboard(file, run, { count, write }) {
  const watched = async () => {
    const before = count();
    const result = await run();
    return { result, moved: before !== null && result.status === 'passed' && count() !== before };
  };
  const first = await watched();
  if (!first.moved) return first.result;
  write(`clipboard guard: the pasteboard changed while ${file} ran; running it once more\n`);
  const second = await watched();
  if (!second.moved) return second.result;
  const message = `clipboard guard: the system pasteboard changed during both runs of ${file}. A test must not write it (or something was copied twice on this computer meanwhile).\n`;
  return { ...second.result, status: 'failed', output: `${second.result.output || ''}${message}` };
}

// ---------------------------------------------------------------- main

function usage() {
  return fs.readFileSync(__filename, 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n') + '\n';
}

async function main(argv, { write = s => process.stdout.write(s), manifest = require('./test-manifest'), handleSignals = false, buildBundlesFor = buildBundles, guardHome = os.homedir(), clipboardCount = pasteboardCount } = {}) {
  let opts;
  try { opts = parseArgs(argv); } catch (err) { process.stderr.write(`${err.message}\n`); return 2; }
  if (opts.help) { write(usage()); return 0; }
  const root = opts.root || DEFAULT_ROOT;
  const cache = loadCache(cacheDirFor(root, opts));
  let plan;
  const files = select.listFiles(root);
  // The in-memory build of the bundles (once per run): the load records map what a script loaded to sources with it. Needed to select with the
  // records (--changed) and to write them (a browser script runs). Without it the run is conservative.
  let bundles = null;
  let bundleError = null;
  const browserArg = opts.files.some(arg => /-browser\.cjs$/.test(arg));
  const wantsBrowser = opts.files.length ? browserArg : !opts.unit || opts.browser;
  if (manifest.bundle && !opts.noLoads && (opts.changed || (wantsBrowser && !opts.dryRun))) {
    try { bundles = await buildBundlesFor(root); } catch (err) { bundleError = String(err && err.message || err).split('\n')[0].slice(0, 200); }
  }
  try { plan = buildPlan(opts, { root, manifest, cache, files, bundles, bundleError }); } catch (err) { process.stderr.write(`${err.message}\n`); return 2; }
  const shardLine = opts.shard ? applyShard(plan, opts.shard, loadWeights(root), new Set(manifest.ownJob || [])) : null;
  if (bundleError && !opts.changed) plan.notes.push(`the bundles could not be built (${bundleError}); no load records are written`);

  const mode = opts.files.length ? 'named files' : opts.changed ? `changed since ${opts.base}` : opts.unit ? 'unit tests' : opts.browser ? 'browser scripts' : 'all tests';
  if (opts.dryRun) {
    write(`Dry run (${mode}): nothing is run.\n`);
    if (shardLine) write(`${shardLine}\n`);
    if (plan.changed) write(`Changed files (${plan.changed.length}): ${plan.changed.join(', ') || 'none'}\n`);
    for (const kind of ['unit', 'browser']) if (plan.full[kind]) write(`FULL RUN of the ${kind} ${kind === 'unit' ? 'tests' : 'scripts'}: ${plan.full[kind]}\n`);
    for (const note of plan.notes) write(`note: ${note}\n`);
    for (const kind of ['unit', 'browser']) {
      write(`${kind === 'unit' ? 'Unit tests' : 'Browser scripts'} selected: ${plan[kind].length}\n`);
      const full = Boolean(plan.full[kind]);
      if (full) write('  (every file of this kind, see the reason above)\n');
      else for (const { file, reasons } of plan[kind]) write(`  ${file}  <- ${reasons.slice(0, 3).join('; ')}${reasons.length > 3 ? `; +${reasons.length - 3} more` : ''}\n`);
    }
    for (const s of plan.skipped) write(`  skipped: ${s.file}: inputs unchanged since it last passed (${s.at})\n`);
    return 0;
  }

  const overlap = !opts.sequential && plan.unit.length > 0 && plan.browser.length > 0;
  const defaults = defaultJobs({ overlap });
  const jobs = { unit: opts.jobs || defaults.unit, browser: opts.browserJobs || defaults.browser };
  const warning = loadWarning();
  if (warning) write(`${warning}\n`);
  for (const s of plan.skipped) write(`skipped: ${s.file}: inputs unchanged since it last passed (${s.at})\n`);
  if (opts.changed) for (const note of plan.notes.filter(n => /^(load records|conservative mode)/.test(n))) write(`note: ${note}\n`);
  if (shardLine) write(`${shardLine}\n`);
  if (!plan.unit.length && !plan.browser.length) { write(`Nothing to run (${mode}${shardLine ? `, ${shardLine.split(':')[0]}` : ''}).\n`); return 0; }

  const fresh = new Set(manifest.execsFreshFiles.files);
  const timeoutFor = file => {
    if (opts.timeout) return opts.timeout;
    if (manifest.fileTimeouts[file]) return manifest.fileTimeouts[file];
    const entry = plan.expensive.get(file);
    if (entry) return entry.timeout || manifest.timeouts.expensive;
    return select.isBrowserScript(file) ? manifest.timeouts.browser : manifest.timeouts.unit;
  };

  const agentFilesBefore = guardHome ? agentFolders(guardHome) : null;
  // The folder of this run's temporary agent homes; `exit` also covers a run that is interrupted.
  const homesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-test-run-'));
  const removeHomesRoot = () => fs.rmSync(homesRoot, { recursive: true, force: true });
  process.once('exit', removeHomesRoot);
  let loadsDir = null;
  let loadsCount = 0;
  if (bundles) { try { loadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-test-loads-')); } catch { bundles = null; } }
  const started = Date.now();
  const results = [];
  const running = new Map();
  const onSignal = signal => {
    interrupted = true;
    process.stderr.write(`\n${signal}: stopping every test process...\n`);
    killAllActive('SIGTERM');
    const deadline = Date.now() + 1500;
    const wait = setInterval(() => {
      if (activeGroups.size && Date.now() < deadline) return;
      killAllActive('SIGKILL');
      process.exit(130);
    }, 50);
    wait.unref();
    process.exitCode = 130;
  };
  if (handleSignals) {
    process.once('SIGINT', () => onSignal('SIGINT'));
    process.once('SIGTERM', () => onSignal('SIGTERM'));
    process.once('SIGHUP', () => onSignal('SIGHUP')); // the terminal or the tool that started the run went away
    process.on('exit', () => killAllActive('SIGKILL'));
  }
  const heartbeat = setInterval(() => {
    const slow = [...running].filter(([, t]) => Date.now() - t > 60000).map(([f, t]) => `${f} (${Math.round((Date.now() - t) / 1000)} s)`);
    if (slow.length) write(`still running: ${slow.join(', ')}\n`);
  }, 60000);
  heartbeat.unref();

  // Only the run a person or an agent started reports, not one a test makes (handleSignals: the command line).
  let progress = null;
  if (handleSignals) {
    const reporter = require('./progress-report').createReporter({ env: process.env });
    if (reporter.active) {
      const weights = loadWeights(root);
      const seconds = file => Number((cache.timings.files[file] || {}).seconds) || Number(weights.files[file]) || (select.isBrowserScript(file) ? weights.default.browser : weights.default.unit);
      progress = createRunProgress({ reporter, weights: new Map([...plan.unit, ...plan.browser].map(e => [e.file, seconds(e.file)])), workers: jobs.unit + jobs.browser });
      progress.start(running);
    }
  }

  const runOne = async file => {
    running.set(file, Date.now());
    const browserScript = select.isBrowserScript(file);
    const loadsFile = browserScript && bundles ? path.join(loadsDir, `${loadsCount++}.json`) : null;
    const start = () => runFile({ root, file, homesRoot, timeoutSec: timeoutFor(file), preload: browserScript ? BROWSER_PRELOAD : null,
      env: { ...process.env, TA_PROGRESS: 'off', ...(loadsFile ? { TA_TEST_LOADS_FILE: loadsFile } : {}) } });
    // With TA_TEST_SYSTEM_CLIPBOARD=1 the Electron tests write the pasteboard on purpose.
    let guarded = false;
    try { guarded = process.env.TA_TEST_SYSTEM_CLIPBOARD !== '1' && CLIPBOARD_FILE.test(fs.readFileSync(path.join(root, file), 'utf8')); } catch { /* the run reports it */ }
    const result = guarded ? await guardClipboard(file, start, { count: clipboardCount, write }) : await start();
    if (loadsFile) { result.loadedPaths = result.status === 'passed' ? readLoadsFile(loadsFile) : null; fs.rmSync(loadsFile, { force: true }); }
    running.delete(file);
    if (progress) progress.file(result);
    printResult(result, opts.quiet, write);
    return result;
  };
  const heading = { unit: 'Unit tests', browser: 'Browser scripts' };
  const lists = { unit: orderFiles(plan.unit.map(e => e.file), cache.timings), browser: orderFiles(plan.browser.map(e => e.file), cache.timings) };
  if (overlap) {
    // One queue, the slowest first, but the expensive files before everything else: they must not wait behind the browser scripts, which cannot run beside them.
    const items = [...lists.unit.map(file => ({ file, kind: 'unit' })), ...lists.browser.map(file => ({ file, kind: 'browser' }))];
    const known = items.map(i => cache.timings.files[i.file] && Number(cache.timings.files[i.file].seconds)).filter(n => Number.isFinite(n)).sort((x, y) => x - y);
    const median = known.length ? known[Math.floor(known.length / 2)] : 0;   // a file with no timing counts as the median, as in orderFiles
    const estimate = file => { const t = cache.timings.files[file]; return t && Number.isFinite(Number(t.seconds)) ? Number(t.seconds) : median; };
    const exclusive = new Set(plan.unit.map(e => e.file).filter(file => plan.expensive.has(file)));
    items.sort((a, b) => (exclusive.has(b.file) - exclusive.has(a.file)) || estimate(b.file) - estimate(a.file) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    write(`\n===== ${heading.unit}: ${lists.unit.length} files, ${jobs.unit} workers, and ${heading.browser}: ${lists.browser.length} files, ${jobs.browser} workers, at the same time =====\n`);
    results.push(...await runPools(items, jobs, runOne, { fresh, maxFresh: manifest.execsFreshFiles.maxParallel, exclusive }));
  } else {
    for (const kind of ['unit', 'browser']) {
      if (!lists[kind].length) continue;
      write(`\n===== ${heading[kind]}: ${lists[kind].length} files, ${jobs[kind]} workers =====\n`);
      results.push(...await runPool(lists[kind], jobs[kind], runOne, { fresh, maxFresh: manifest.execsFreshFiles.maxParallel }));
    }
  }
  clearInterval(heartbeat);
  removeHomesRoot();
  process.removeListener('exit', removeHomesRoot);
  if (interrupted) { if (loadsDir) fs.rmSync(loadsDir, { recursive: true, force: true }); return 130; }

  const summary = summarize(results, plan.skipped, (Date.now() - started) / 1000);
  write(summary.text);
  if (progress) await progress.end();

  // Timings of every file that ran; the hash of every expensive file that passed.
  const now = new Date().toISOString();
  for (const r of results) cache.timings.files[r.file] = { seconds: Math.round(r.seconds * 10) / 10, at: now, status: r.status };
  writeJson(cache.timingsFile, cache.timings);
  let passedChanged = false;
  for (const r of results) {
    if (r.status === 'passed' && plan.expensive.has(r.file)) { cache.passed.files[r.file] = { hash: plan.hashOf(r.file), at: now }; passedChanged = true; }
  }
  if (passedChanged) writeJson(cache.passedFile, cache.passed);

  // Load records: a script that passed gets the sources of the bundle outputs it loaded; anything else (failed, timed out, no file, stale bundles,
  // no browser context seen) keeps no record. A run without the in-memory build (--no-loads, a failed build) leaves the records alone, except
  // that a file that did not pass loses its record.
  if (manifest.bundle && !opts.noLoads) {
    let loadsChanged = false;
    for (const r of results) {
      if (!select.isBrowserScript(r.file)) continue;
      let record = null;
      if (r.status === 'passed' && bundles && r.loadedPaths) {
        const sources = recordFromLoads(root, r.loadedPaths, bundles, manifest.bundle);
        if (sources) record = { at: now, sources };
      }
      if (record) { cache.loads.files[r.file] = record; loadsChanged = true; }
      else if (cache.loads.files[r.file] && (bundles || r.status !== 'passed')) { delete cache.loads.files[r.file]; loadsChanged = true; }
    }
    if (loadsChanged) writeJson(cache.loadsFile, cache.loads);
  }
  if (loadsDir) fs.rmSync(loadsDir, { recursive: true, force: true });
  // The person's installed skills must be as they were ("the guard of the person's own agent folders" above).
  const touched = agentFilesBefore ? changedAgentFiles(agentFilesBefore, agentFolders(guardHome)) : [];
  if (touched.length) {
    write(`\nFAILED: the installed agent skills changed during this run. A test (or a server it started) wrote into the person's own folders, which no test may do:\n${touched.map(file => `  ${file}\n`).join('')}`
      + '(If T-Agent itself was updated or restarted during the run, that is the cause: run again.)\n');
    return 1;
  }
  return summary.failed ? 1 : 0;
}

if (require.main === module) {
  main(process.argv.slice(2), { handleSignals: true }).then(code => process.exit(code), err => { process.stderr.write(`${err && err.stack || err}\n`); process.exit(2); });
}

module.exports = {
  parseArgs, defaultJobs, loadWarning, loadCache, readJson, writeJson, orderFiles, hashInputs, snapshotProcesses, parseCounts, runFile, runPool,
  pasteboardCount, guardClipboard, CLIPBOARD_FILE, runPools, loadWeights, assignShards, applyShard, etaSeconds, createRunProgress, buildPlan, summarize, main, recordFromLoads, bundleSources, readLoadsFile, agentFolders, changedAgentFiles,
};
