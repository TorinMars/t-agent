// Scheduled scripts that run as background processes ("Run a script" in docs/design/attention-schedules.md). A script run is a child process of this
// server with no terminal: its own process group (so the time limit and the end of the server reach every process it started), no standard input
// (/dev/null: a `read` gets end of file at once), and its standard output and error piped into the output log in order of arrival. This module is the
// process part only: routes/terminal.js decides the shell, the folder, the environment and the user (the same as a terminal gets, without its terminal
// credentials) and the script files.
//
//   const runs = createBackgroundRuns();
//   const { run_id } = runs.start({ command, args, cwd, env, uid?, gid?, timeoutMs, onEnd, onGone });
//
// onEnd({ outcome: 'exit' | 'timeout' | 'ended', exit, signal, duration_ms, run_id, log }) is called once: 'exit' with the exit status of the process,
// 'timeout' when the time limit came first (SIGTERM to the process group, SIGKILL `killGraceMs` later), 'ended' when a signal ended the process (`signal`
// names it). `log` is { log, truncated, bytes } from lib/attention-run-log.js (cleaned of control characters, secrets masked, at most 256 KB).
// onGone() is called once when the process is gone for good (after the grace period of a timeout), so the script file can be removed then.
// liveLog(run_id) is the log so far of a run that is still open; killAll() ends every open run (the exit handler of the server: SIGTERM to each process
// group, then SIGKILL for what is still there after `graceMs`; synchronous).
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');
const { createRunLog } = require('../lib/attention-run-log');

const KILL_GRACE_MS = 3000;
const CLOSE_WAIT_MS = 500;

function createBackgroundRuns({ spawn = childProcess.spawn, killGraceMs = KILL_GRACE_MS, closeWaitMs = CLOSE_WAIT_MS, now = () => Date.now() } = {}) {
  const open = new Map(); // run id -> { child, output, finished, gone }

  const signalGroup = (child, name) => {
    if (!child.pid) return false;
    try { process.kill(-child.pid, name); return true; } catch { /* the group is gone */ }
    try { child.kill(name); return true; } catch { return false; }
  };

  function start({ command, args = [], cwd, env, uid, gid, timeoutMs = 30 * 60 * 1000, onEnd = () => {}, onGone = () => {} } = {}) {
    const runId = `run_${crypto.randomBytes(8).toString('hex')}`;
    const options = { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] };
    if (Number.isInteger(uid)) options.uid = uid;
    if (Number.isInteger(gid)) options.gid = gid;
    let child;
    try { child = spawn(command, args, options); } catch (error) { onGone(); throw error; }
    child.on('error', () => { /* a start that failed has no pid: reported below */ });
    if (!child.pid) {
      onGone();
      throw Object.assign(new Error('The script could not start'), { statusCode: 500 });
    }
    const started = now();
    const output = createRunLog();
    const run = { child, output, finished: false, gone: false };
    open.set(runId, run);
    let limit = null;
    let killTimer = null;
    let closeTimer = null;

    const gone = () => {
      if (run.gone) return;
      run.gone = true;
      clearTimeout(killTimer);
      open.delete(runId);
      try { onGone(); } catch { /* best effort */ }
    };
    const finish = (outcome, exit = null, signal = null) => {
      if (run.finished) return;
      run.finished = true;
      clearTimeout(limit);
      clearTimeout(closeTimer);
      let log = null;
      try { log = output.finish(); } catch { log = null; }
      try { onEnd({ outcome, exit, signal, duration_ms: now() - started, run_id: runId, log }); } catch (error) { console.warn(`[script] a script run could not be recorded: ${error.message}`); }
    };
    // The output of both streams goes into one log in the order the chunks arrive; a multi-byte character cut between two chunks is kept whole.
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder('utf8');
      stream.on('data', chunk => { if (!run.finished) { try { output.push(decoder.write(chunk)); } catch { /* the log is best effort */ } } });
      stream.on('end', () => { if (!run.finished) { try { output.push(decoder.end()); } catch { /* best effort */ } } });
      stream.on('error', () => { /* a closed pipe */ });
    }
    child.on('exit', (code, signal) => {
      // The process is gone, and so is its group unless a child of it still runs; the rest of the output is read before the run ends.
      const end = () => (Number.isInteger(code) ? finish('exit', code) : finish('ended', null, signal || 'unknown'));
      run.exited = true;
      if (run.finished) { gone(); return; }
      closeTimer = setTimeout(() => { try { child.stdout.destroy(); child.stderr.destroy(); } catch { /* closed */ } end(); gone(); }, closeWaitMs);
      child.on('close', () => { if (!run.gone) { end(); gone(); } });
    });
    limit = setTimeout(() => {
      signalGroup(child, 'SIGTERM');
      killTimer = setTimeout(() => { signalGroup(child, 'SIGKILL'); gone(); }, killGraceMs);
      killTimer.unref?.();
      finish('timeout');
    }, Math.max(1, timeoutMs));
    limit.unref?.();
    return { run_id: runId };
  }

  // The log so far of an open run (null when the run is not open here).
  function liveLog(runId) {
    const run = open.get(String(runId));
    if (!run || run.finished) return null;
    return run.output.peek();
  }

  // Ends every open run with the server: synchronous, never throws.
  function killAll({ graceMs = 300 } = {}) {
    const runs = [...open.values()];
    for (const run of runs) { try { signalGroup(run.child, 'SIGTERM'); } catch { /* gone */ } }
    const deadline = Date.now() + graceMs;
    const alive = run => { try { process.kill(-run.child.pid, 0); return true; } catch { return false; } };
    while (runs.some(alive) && Date.now() < deadline) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); } catch { break; } }
    for (const run of runs) { if (alive(run)) { try { signalGroup(run.child, 'SIGKILL'); } catch { /* gone */ } } }
  }

  return { start, liveLog, killAll, size: () => open.size, has: runId => open.has(String(runId)) };
}

let shared = null;
const getBackgroundRuns = () => { if (!shared) shared = createBackgroundRuns(); return shared; };

module.exports = { createBackgroundRuns, getBackgroundRuns, KILL_GRACE_MS };
