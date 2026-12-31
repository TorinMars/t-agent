#!/usr/bin/env node
'use strict';
// The nightly full test run of origin/main, the safety net behind the targeted tests of a release ("Nightly full run" in
// docs/design/page-bundles-and-tests.md). A T-Attention scheduled script that the person makes starts it. Node built-ins only.
//
//   node scripts/nightly-test.js             run now (`--now` is the same)
//   --files a,b        a trial: run only these test files
//   --force-failure    a trial: report the run as failed, to check the notice
//   --no-prune         do not remove the merged worktrees at the end
//
// At the end of every run `scripts/prune-worktrees.js --yes` of the main checkout runs; it never changes the result.
//
// The notice of a failed run goes through `tcli notify`, which needs the credential of a scheduled script (TA_SCHEDULE_TOKEN, with the
// `notify` permission) or of a T-Agent terminal (TA_HOOK_TOKEN).

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFile, execFileSync } = require('node:child_process');

const HOUR = 3600 * 1000;
// totalMs ends every phase, so that a schedule with "Stop after" 360 minutes still leaves time for the notice.
// stopMs: the pause between SIGTERM and SIGKILL when the run is stopped. T-Agent gives 3 s at a time limit and 0.3 s when it restarts.
const LIMITS = { totalMs: 345 * 60 * 1000, lockWaitMs: 2 * HOUR, lockPollMs: 30 * 1000, gitMs: HOUR / 6, installMs: HOUR / 3, testMs: 3 * HOUR, pruneMs: HOUR / 6, killGraceMs: 10 * 1000, stopMs: 100, keepDays: 14 };
const LOCKS = ['/tmp/tagent-release.lock', '/tmp/tagent-android-build.lock']; // taken in this order ("Shared machine" in AGENTS.md)
const CHECKOUT_NAME = 'nightly-test-run'; // in <main checkout>-worktrees/, locked so that scripts/prune-worktrees.js keeps it
const BASE = 'origin/main';
const NOTICE_FILES = 8;

function parseArgs(argv) {
  const options = { forceFailure: false, files: [], help: false, prune: true };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--now') continue; // the command of the schedule: every start runs
    else if (arg === '--force-failure') options.forceFailure = true;
    else if (arg === '--no-prune') options.prune = false;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--files' && argv[i + 1]) options.files = argv[++i].split(',').map(x => x.trim()).filter(Boolean);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

const stateDirOf = (homedir = os.homedir()) => path.join(homedir, '.local', 'state', 't-agent', 'nightly-test');

/** PATH with the tools a service or a login shell may not find: this node (and npm), ~/.local/bin (gh), Go. */
function toolPath(current = '', { homedir = os.homedir(), execPath = process.execPath } = {}) {
  const wanted = [path.dirname(execPath), path.join(homedir, '.local', 'bin'), path.join(homedir, '.local', 'go', 'bin'), ...String(current).split(path.delimiter),
    '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set(wanted.filter(Boolean))].join(path.delimiter);
}

/** The environment of the install and the tests: no T-Agent credential or address, so that no test can reach the person's T-Agent. */
function testEnv(env, options) {
  const out = {};
  for (const [name, value] of Object.entries(env)) {
    if ((name.startsWith('TA_') && !name.startsWith('TA_TEST_')) || name.startsWith('TAGENT')) continue;
    out[name] = value;
  }
  out.PATH = toolPath(env.PATH, options);
  if (!out.LANG) out.LANG = 'en_US.UTF-8';
  return out;
}

/** The failed files of the runner's summary (scripts/run-tests.js summarize). */
function failedFiles(output) {
  const at = output.lastIndexOf('\nFAILED:\n');
  if (at < 0) return [];
  return [...output.slice(at).matchAll(/^ {2}(?:FAILED|TIMED OUT) {2}(\S+)$/gm)].map(match => match[1]);
}

// ---------------------------------------------------------------- notices

function noticeText(run) {
  const commit = run.commit ? ` at ${run.commit.slice(0, 9)}` : '';
  const lines = [`${run.trial ? '[TEST, nothing is wrong] ' : ''}Nightly tests ${run.status === 'failed' ? 'failed' : 'could not run'}${commit}.`];
  if (run.reason) lines.push(run.reason);
  if (run.failed && run.failed.length) {
    lines.push(...run.failed.slice(0, NOTICE_FILES));
    if (run.failed.length > NOTICE_FILES) lines.push(`and ${run.failed.length - NOTICE_FILES} more`);
  }
  if (run.log) lines.push(`Log: ${run.log}`);
  return lines.join('\n').slice(0, 2500);
}

/** -> true when tcli says the message was sent; `say` gets its answer per channel. Without a credential nothing is run. */
function sendNotice(text, { env = process.env, run = spawnSync, say = () => {} } = {}) {
  if (!env.TA_SCHEDULE_TOKEN && !(env.TA_HOOK_URL && env.TA_HOOK_TOKEN)) return false;
  const args = [path.join(__dirname, 'tcli.js'), 'notify', '--via', 'widget,android', '--urgent', '--keep', '--title', 'Nightly tests', '-'];
  const result = run(process.execPath, args, { env, input: text, encoding: 'utf8', timeout: 120 * 1000 });
  const answer = `${result.stdout || ''}${result.stderr || ''}`.trim();
  if (answer) say(answer);
  return result.status === 0;
}

// ---------------------------------------------------------------- locks

function lockOwner(lock) {
  try { return fs.readFileSync(path.join(lock, 'owner'), 'utf8').trim().slice(0, 200); } catch { return 'unknown'; }
}

function releaseLocks(held) {
  while (held.length) {
    const lock = held.pop();
    try { fs.rmSync(lock, { recursive: true, force: true }); } catch { /* gone */ }
  }
}

/** Takes every lock (mkdir, the owner written inside), pushing each to `held`; throws after `waitMs`. A lock of another is never removed. */
async function takeLocks(locks, held, { waitMs, pollMs, owner }) {
  const until = Date.now() + waitMs;
  for (const lock of locks) {
    for (;;) {
      try {
        fs.mkdirSync(lock);
        held.push(lock);
        fs.writeFileSync(path.join(lock, 'owner'), `${owner}\n`);
        break;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (Date.now() >= until) throw new Error(`The lock ${lock} stayed held by: ${lockOwner(lock)}`);
        await new Promise(resolve => setTimeout(resolve, pollMs));
      }
    }
  }
}

// ---------------------------------------------------------------- processes

const groups = new Set();
const killGroup = (pid, signal) => { try { process.kill(-pid, signal); } catch { /* gone */ } };
const groupAlive = pid => { try { process.kill(-pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const killPid = (pid, signal) => { try { process.kill(pid, signal); } catch { /* gone */ } };

/** The processes below `root` and their process groups. Read it before signalling: a child whose parent is gone is no longer found. */
function family(root) {
  let rows = [];
  try { rows = execFileSync('ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8', timeout: 2000 }).split('\n').map(line => line.trim().split(/\s+/).map(Number)); } catch { /* no ps */ }
  const pids = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, ppid] of rows) if (pids.has(ppid) && !pids.has(pid)) { pids.add(pid); grew = true; }
  }
  const own = (rows.find(([pid]) => pid === process.pid) || [])[2];
  const pgids = new Set(rows.filter(([pid, , pgid]) => pids.has(pid) && pgid > 1 && pgid !== own).map(([, , pgid]) => pgid));
  pids.delete(root);
  return { pids: [...pids], pgids: [...pgids] };
}

const killFamily = ({ pids, pgids }, signal) => { for (const pgid of pgids) killGroup(pgid, signal); for (const pid of pids) killPid(pid, signal); };

/** Runs a command in its own process group, output into the file descriptor `fd`; the whole group ends at the limit and after the command. */
function runGroup(command, args, { cwd, env, fd, limitMs, graceMs = LIMITS.killGraceMs }) {
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', fd, fd] });
    let timedOut = false;
    let killer = null;
    let below = null;
    if (child.pid) groups.add(child.pid);
    const limit = setTimeout(() => {
      timedOut = true;
      below = family(child.pid); // the test files run in groups of their own
      killGroup(child.pid, 'SIGTERM'); // the test runner stops its own test groups on this
      killer = setTimeout(() => killGroup(child.pid, 'SIGKILL'), graceMs);
    }, limitMs);
    const done = code => {
      clearTimeout(limit);
      clearTimeout(killer);
      if (child.pid) { if (groupAlive(child.pid)) killGroup(child.pid, 'SIGKILL'); groups.delete(child.pid); }
      if (below) killFamily(below, 'SIGKILL');
      resolve({ code, timedOut });
    };
    child.on('error', error => { fs.writeSync(fd, `${error.message}\n`); done(null); });
    child.on('exit', done);
  });
}

/** Processes a test left behind: any whose command line names the dedicated checkout. */
function sweep(checkout, fd) {
  let out = '';
  try { out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 2000 }); } catch { return; }
  for (const line of out.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match || Number(match[1]) === process.pid || !match[2].includes(`${checkout}${path.sep}`)) continue;
    try { process.kill(Number(match[1]), 'SIGKILL'); fs.writeSync(fd, `killed a process left behind: ${line.trim()}\n`); } catch { /* gone */ }
  }
}

/** Ends everything this run started and gives the locks back, at once and synchronously: the process is being stopped. */
function stopRun(held, { stopMs = LIMITS.stopMs } = {}) {
  releaseLocks(held); // first: a SIGKILL may follow soon
  const below = family(process.pid);
  for (const pid of groups) killGroup(pid, 'SIGTERM'); // the test runner stops its own test groups on this
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, stopMs);
  for (const pid of groups) killGroup(pid, 'SIGKILL');
  killFamily(below, 'SIGKILL');
}

// ---------------------------------------------------------------- the checkout

const git = (cwd, args, limitMs = LIMITS.gitMs) => new Promise((resolve, reject) => {
  execFile('git', args, { cwd, encoding: 'utf8', timeout: Math.max(1, Math.round(limitMs)), env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
    (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr })) : resolve(stdout.trim())));
});

/** Fetches, and puts the dedicated detached worktree on origin/main. -> { checkout, commit } */
async function prepareCheckout({ from = __dirname, left = () => LIMITS.gitMs } = {}) {
  const run = (cwd, args) => git(cwd, args, Math.min(LIMITS.gitMs, left()));
  const main = await mainCheckout(from, Math.min(LIMITS.gitMs, left()));
  const checkout = path.join(`${main}-worktrees`, CHECKOUT_NAME);
  await run(main, ['fetch', '-q', 'origin']);
  if (!fs.existsSync(path.join(checkout, '.git'))) {
    await run(main, ['worktree', 'add', '-q', '--detach', checkout, BASE]);
  }
  try { await run(main, ['worktree', 'lock', '--reason', 'used by scripts/nightly-test.js', checkout]); } catch { /* locked already */ }
  await run(checkout, ['reset', '-q', '--hard', BASE]);
  await run(checkout, ['clean', '-qfd']);
  return { checkout, commit: await run(checkout, ['rev-parse', 'HEAD']) };
}

/** The main checkout, the first of the worktrees git lists. */
const mainCheckout = async (from, limitMs) => (await git(from, ['worktree', 'list', '--porcelain'], limitMs)).split('\n')[0].slice('worktree '.length);

/** Removes the merged worktrees with the main checkout's scripts/prune-worktrees.js and notes its summary line. Never throws. */
async function pruneWorktrees({ from = __dirname, findMain = mainCheckout, env = process.env, limitMs = LIMITS.pruneMs, say = () => {} } = {}) {
  const until = Date.now() + limitMs;
  try {
    const main = await findMain(from, limitMs);
    const output = await new Promise((resolve, reject) => {
      execFile(process.execPath, [path.join(main, 'scripts', 'prune-worktrees.js'), '--yes'],
        { cwd: main, env, encoding: 'utf8', timeout: Math.max(1, Math.round(until - Date.now())), killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 },
        (error, stdout, stderr) => (error ? reject(Object.assign(error, { stderr })) : resolve(stdout)));
    });
    say(`Pruning: ${output.split('\n').find(line => line.startsWith('Worktrees:')) || 'no summary line'}`);
  } catch (error) {
    say(`Pruning did not work: ${error.killed ? 'it did not end in time' : String(error.stderr || error.message).trim().slice(0, 300)}`);
  }
}

/** `npm ci` when the lock file or the Node version changed since the last install here. */
async function installDependencies(checkout, { env, fd, limitMs = LIMITS.installMs }) {
  const { repairSpawnHelperPermissions, verifyNodePty } = require('../lib/node-pty-runtime');
  const stamp = path.join(checkout, 'node_modules', '.nightly-install');
  const wanted = crypto.createHash('sha256').update(process.version).update(fs.readFileSync(path.join(checkout, 'package-lock.json'))).digest('hex');
  let installed = null;
  try { installed = fs.readFileSync(stamp, 'utf8'); } catch { /* not installed yet */ }
  if (installed === wanted) { repairSpawnHelperPermissions(checkout); return; }
  const result = await runGroup('npm', ['ci', '--no-audit', '--no-fund'], { cwd: checkout, env, fd, limitMs });
  if (result.code !== 0) throw new Error(result.timedOut ? 'npm ci did not end in time' : `npm ci failed (exit ${result.code})`);
  // As the server does at start: a fresh install leaves node-pty's spawn-helper without its executable bit, and no terminal test could run.
  await verifyNodePty(checkout);
  fs.writeFileSync(stamp, wanted);
}

function pruneLogs(dir, { now = Date.now(), keepDays = LIMITS.keepDays } = {}) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names.filter(n => n.endsWith('.log'))) {
    const file = path.join(dir, name);
    try { if (now - fs.statSync(file).mtimeMs > keepDays * 24 * HOUR) fs.rmSync(file); } catch { /* gone */ }
  }
}

const logName = date => {
  const two = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}_${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}.log`;
};

// ---------------------------------------------------------------- the run

async function runNightly(options, {
  dir = stateDirOf(), env = process.env, say = console.log, locks = LOCKS,
  prepare = prepareCheckout, install = installDependencies, runTests = runGroup, prune = pruneWorktrees,
} = {}) {
  const trial = options.forceFailure || options.files.length > 0;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  pruneLogs(dir);
  const started = new Date();
  const log = path.join(dir, logName(started));
  const fd = fs.openSync(log, 'a', 0o600);
  const note = line => { say(line); fs.writeSync(fd, `${line}\n`); };
  const deadline = Date.now() + LIMITS.totalMs;
  const left = () => Math.max(1, deadline - Date.now());
  const held = [];
  // SIGTERM is the time limit of the schedule or the end of T-Agent, SIGHUP the closing of a terminal.
  const stop = signal => {
    stopRun(held);
    try { fs.writeSync(fd, `Stopped by ${signal}.\n`); } catch { /* closed */ }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, stop);
  // A T-Agent that died leaves a broken pipe behind: it must not end the run before its clean-up.
  const ignore = () => {};
  process.stdout.on('error', ignore);
  process.stderr.on('error', ignore);
  const atExit = () => releaseLocks(held);
  process.once('exit', atExit);

  const run = { at: started.toISOString(), status: 'error', commit: null, failed: [], reason: null, log, trial };
  const childEnv = testEnv(env);
  try {
    await takeLocks(locks, held, { waitMs: Math.min(LIMITS.lockWaitMs, left()), pollMs: LIMITS.lockPollMs, owner: `nightly-test.js pid ${process.pid} since ${run.at}` });
    const { checkout, commit } = await prepare({ left });
    run.commit = commit;
    note(`Testing ${commit} in ${checkout}`);
    await install(checkout, { env: childEnv, fd, limitMs: Math.min(LIMITS.installMs, left()) });
    // --all: also the expensive tests whose inputs did not change since they last passed.
    const args = options.files.length ? ['scripts/run-tests.js', '--jobs', '2', '--browser-jobs', '1', ...options.files] : ['test', '--', '--all', '--quiet'];
    const from = fs.fstatSync(fd).size;
    const result = await runTests(options.files.length ? process.execPath : 'npm', args, { cwd: checkout, env: childEnv, fd, limitMs: Math.min(LIMITS.testMs, left()) });
    sweep(checkout, fd);
    run.failed = failedFiles(fs.readFileSync(log).subarray(from).toString('utf8'));
    if (result.timedOut) run.reason = 'The tests were stopped at their time limit.';
    else if (result.code === 0) run.status = 'passed';
    else { run.status = 'failed'; if (!run.failed.length) run.reason = `The test runner ended with exit ${result.code}.`; }
  } catch (error) {
    run.reason = String(error.stderr || error.message).trim().slice(0, 300);
  } finally {
    releaseLocks(held);
    process.removeListener('exit', atExit);
    for (const signal of signals) process.removeListener(signal, stop);
  }
  if (options.forceFailure) { run.status = 'failed'; run.reason = 'Forced failure of a trial run.'; }
  note(`Result: ${run.status}${run.reason ? ` (${run.reason})` : ''}${run.failed.length ? `, failed: ${run.failed.join(', ')}` : ''}`);

  if (run.status !== 'passed') {
    const sent = sendNotice(noticeText(run), { env, say: note });
    note(sent ? 'Notice sent.' : 'The notice was not sent (no T-Agent credential here, or tcli failed).');
  }
  // Last, after the notice, so that it delays nothing and changes nothing of the result.
  if (options.prune) {
    try { await prune({ env: childEnv, limitMs: Math.min(LIMITS.pruneMs, left()), say: note }); } catch (error) { note(`Pruning did not work: ${error.message}`); }
  }
  fs.closeSync(fd);
  return run.status === 'passed' ? 0 : 1;
}

async function main(argv = process.argv.slice(2)) {
  let options;
  try { options = parseArgs(argv); } catch (error) { console.error(error.message); return 2; }
  if (options.help) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').filter(line => line.startsWith('//')).map(line => line.slice(3)).join('\n'));
    return 0;
  }
  process.env.PATH = toolPath(process.env.PATH);
  return runNightly(options);
}

module.exports = { LIMITS, parseArgs, toolPath, testEnv, failedFiles, noticeText, sendNotice, takeLocks, releaseLocks, runGroup, stopRun, pruneLogs, pruneWorktrees, runNightly };

if (require.main === module) {
  main().then(code => { process.exitCode = code; }, error => { console.error(error.stack || error.message); process.exitCode = 1; });
}
