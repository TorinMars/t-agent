#!/usr/bin/env node
'use strict';
// The nightly full test run of origin/main, the safety net behind the targeted tests of a release ("Nightly full run" in
// docs/design/page-bundles-and-tests.md). PM2 starts it (ecosystem.nightly-test.config.js). Node built-ins only.
//
//   node scripts/nightly-test.js             run, but only inside the schedule window (04:30 to 04:40 local); else exit at once
//   node scripts/nightly-test.js --now       run now
//   node scripts/nightly-test.js --report    run nothing: send the notice that waits, or say that no run happened in the last 26 hours
//   --files a,b        a trial: run only these test files
//   --force-failure    a trial: report the run as failed, to check the notice
//
// The notice goes through `tcli notify`, which needs the credential of a T-Agent terminal (TA_HOOK_TOKEN) or of a scheduled script
// (TA_SCHEDULE_TOKEN). A PM2 process has neither and stores none: its notice waits in state.json until a `--report` run that has one.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');

const HOUR = 3600 * 1000;
const WINDOW = { hour: 4, minute: 30, minutes: 10 };
const LIMITS = { lockWaitMs: 2 * HOUR, lockPollMs: 30 * 1000, installMs: HOUR / 3, testMs: 3 * HOUR, killGraceMs: 10 * 1000, staleMs: 26 * HOUR, keepDays: 14 };
const LOCKS = ['/tmp/tagent-release.lock', '/tmp/tagent-android-build.lock']; // taken in this order ("Shared machine" in AGENTS.md)
const CHECKOUT_NAME = 'nightly-test-run'; // in <main checkout>-worktrees/, locked so that scripts/prune-worktrees.js keeps it
const BASE = 'origin/main';
const NOTICE_FILES = 8;

function parseArgs(argv) {
  const options = { now: false, report: false, forceFailure: false, files: [], help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--now') options.now = true;
    else if (arg === '--report') options.report = true;
    else if (arg === '--force-failure') options.forceFailure = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--files' && argv[i + 1]) options.files = argv[++i].split(',').map(x => x.trim()).filter(Boolean);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

const stateDirOf = (homedir = os.homedir()) => path.join(homedir, '.local', 'state', 't-agent', 'nightly-test');

/** Whether `date` is in the window in which the schedule starts a run (local time). */
function inWindow(date) {
  const minutes = date.getHours() * 60 + date.getMinutes();
  const start = WINDOW.hour * 60 + WINDOW.minute;
  return minutes >= start && minutes < start + WINDOW.minutes;
}

/** PATH with the tools a PM2 process or a login shell may not find: this node (and npm), ~/.local/bin (gh), Go. */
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

function readState(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')) || {}; } catch { return {}; }
}

function writeState(dir, state) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(state, null, 1)}\n`, { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
}

const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** What `--report` has to say: { text, mark(state) } or null. */
function reportOf(state, { now = Date.now(), alive = pidAlive } = {}) {
  if (state.notice && !state.notice.sent) return { text: state.notice.text, mark: s => { s.notice.sent = true; } };
  const running = state.running;
  if (running && alive(running.pid)) return null;
  const last = state.lastRun ? Date.parse(state.lastRun.at) : 0;
  if (!running && now - last < LIMITS.staleMs) return null;
  if (state.toldMissing && now - Date.parse(state.toldMissing) < 20 * HOUR) return null;
  const reason = running ? `The run started ${running.at} ended without a result.`
    : last ? `No run since ${state.lastRun.at}: check "pm2 list" for tagent-nightly-test.` : 'No run is recorded: check "pm2 list" for tagent-nightly-test.';
  return { text: noticeText({ status: 'error', reason }), mark: s => { s.toldMissing = new Date(now).toISOString(); } };
}

function report(dir, { env = process.env, send = sendNotice, say = console.log } = {}) {
  const state = readState(dir);
  const found = reportOf(state);
  if (!found) { say('Nothing to report.'); return 0; }
  if (!send(found.text, { env, say })) { say(`The notice could not be sent (no T-Agent credential, or tcli failed):\n${found.text}`); return 1; }
  found.mark(state);
  writeState(dir, state);
  say('Notice sent.');
  return 0;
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

/** Runs a command in its own process group, output into the file descriptor `fd`; the whole group ends at the limit and after the command. */
function runGroup(command, args, { cwd, env, fd, limitMs, graceMs = LIMITS.killGraceMs }) {
  return new Promise(resolve => {
    const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', fd, fd] });
    let timedOut = false;
    let killer = null;
    if (child.pid) groups.add(child.pid);
    const limit = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid, 'SIGTERM'); // the test runner stops its own test groups on this
      killer = setTimeout(() => killGroup(child.pid, 'SIGKILL'), graceMs);
    }, limitMs);
    const done = code => {
      clearTimeout(limit);
      clearTimeout(killer);
      if (child.pid) { if (groupAlive(child.pid)) killGroup(child.pid, 'SIGKILL'); groups.delete(child.pid); }
      resolve({ code, timedOut });
    };
    child.on('error', error => { fs.writeSync(fd, `${error.message}\n`); done(null); });
    child.on('exit', done);
  });
}

/** Processes a test left behind: any whose command line names the dedicated checkout. */
function sweep(checkout, fd) {
  let out = '';
  try { out = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }); } catch { return; }
  for (const line of out.split('\n')) {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match || Number(match[1]) === process.pid || !match[2].includes(`${checkout}${path.sep}`)) continue;
    try { process.kill(Number(match[1]), 'SIGKILL'); fs.writeSync(fd, `killed a process left behind: ${line.trim()}\n`); } catch { /* gone */ }
  }
}

// ---------------------------------------------------------------- the checkout

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10 * 60 * 1000 }).trim();

/** Fetches, and puts the dedicated detached worktree on origin/main. -> { checkout, commit } */
function prepareCheckout({ from = __dirname } = {}) {
  const main = git(from, ['worktree', 'list', '--porcelain']).split('\n')[0].slice('worktree '.length);
  const checkout = path.join(`${main}-worktrees`, CHECKOUT_NAME);
  git(main, ['fetch', '-q', 'origin']);
  if (!fs.existsSync(path.join(checkout, '.git'))) {
    git(main, ['worktree', 'add', '-q', '--detach', checkout, BASE]);
  }
  try { git(main, ['worktree', 'lock', '--reason', 'used by scripts/nightly-test.js', checkout]); } catch { /* locked already */ }
  git(checkout, ['reset', '-q', '--hard', BASE]);
  git(checkout, ['clean', '-qfd']);
  return { checkout, commit: git(checkout, ['rev-parse', 'HEAD']) };
}

/** `npm ci` when the lock file or the Node version changed since the last install here. */
async function installDependencies(checkout, { env, fd }) {
  const { repairSpawnHelperPermissions, verifyNodePty } = require('../lib/node-pty-runtime');
  const stamp = path.join(checkout, 'node_modules', '.nightly-install');
  const wanted = crypto.createHash('sha256').update(process.version).update(fs.readFileSync(path.join(checkout, 'package-lock.json'))).digest('hex');
  let installed = null;
  try { installed = fs.readFileSync(stamp, 'utf8'); } catch { /* not installed yet */ }
  if (installed === wanted) { repairSpawnHelperPermissions(checkout); return; }
  const result = await runGroup('npm', ['ci', '--no-audit', '--no-fund'], { cwd: checkout, env, fd, limitMs: LIMITS.installMs });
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

async function runNightly(options, { dir = stateDirOf(), env = process.env, say = console.log } = {}) {
  const trial = options.forceFailure || options.files.length > 0;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  pruneLogs(dir);
  const started = new Date();
  const log = path.join(dir, logName(started));
  const fd = fs.openSync(log, 'a', 0o600);
  const note = line => { say(line); fs.writeSync(fd, `${line}\n`); };
  // A trial is not a run: it neither counts for `--report` nor leaves a notice.
  if (!trial) writeState(dir, { ...readState(dir), running: { at: started.toISOString(), pid: process.pid } });

  const held = [];
  const stop = signal => {
    for (const pid of groups) killGroup(pid, 'SIGTERM');
    setTimeout(() => { for (const pid of groups) killGroup(pid, 'SIGKILL'); releaseLocks(held); process.exit(signal === 'SIGINT' ? 130 : 143); }, 3000);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.once(signal, stop);
  const atExit = () => releaseLocks(held);
  process.once('exit', atExit);

  const run = { at: started.toISOString(), status: 'error', commit: null, failed: [], reason: null, log, trial };
  const childEnv = testEnv(env);
  try {
    await takeLocks(LOCKS, held, { waitMs: LIMITS.lockWaitMs, pollMs: LIMITS.lockPollMs, owner: `nightly-test.js pid ${process.pid} since ${run.at}` });
    const { checkout, commit } = prepareCheckout();
    run.commit = commit;
    note(`Testing ${commit} in ${checkout}`);
    await installDependencies(checkout, { env: childEnv, fd });
    // --all: also the expensive tests whose inputs did not change since they last passed.
    const args = options.files.length ? ['scripts/run-tests.js', '--jobs', '2', '--browser-jobs', '1', ...options.files] : ['test', '--', '--all', '--quiet'];
    const from = fs.fstatSync(fd).size;
    const result = await runGroup(options.files.length ? process.execPath : 'npm', args, { cwd: checkout, env: childEnv, fd, limitMs: LIMITS.testMs });
    sweep(checkout, fd);
    run.failed = failedFiles(fs.readFileSync(log).subarray(from).toString('utf8'));
    if (result.timedOut) run.reason = `Stopped at the time limit of ${LIMITS.testMs / HOUR} hours.`;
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

  const notice = run.status === 'passed' ? null : { text: noticeText(run), sent: false };
  if (notice) {
    notice.sent = sendNotice(notice.text, { env, say: note });
    note(notice.sent ? 'Notice sent.' : `The notice was not sent (no T-Agent credential here, or tcli failed)${trial ? '.' : '; it waits for a --report run.'}`);
  }
  // A green run clears an older notice that was never sent: origin/main passes again.
  if (!trial) writeState(dir, { lastRun: run, notice });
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
  if (options.report) return report(stateDirOf());
  // PM2 also starts a process when it is registered and when its saved list is restored: only the schedule's time may run.
  if (!options.now && !inWindow(new Date())) {
    console.log(`Not started by the schedule (the window is 04:30 to 04:40, it is ${new Date().toTimeString().slice(0, 5)}); use --now to run.`);
    return 0;
  }
  return runNightly(options);
}

module.exports = { parseArgs, inWindow, toolPath, testEnv, failedFiles, noticeText, sendNotice, reportOf, report, readState, writeState, takeLocks, releaseLocks, runGroup, pruneLogs };

if (require.main === module) {
  main().then(code => { process.exitCode = code; }, error => { console.error(error.stack || error.message); process.exitCode = 1; });
}
