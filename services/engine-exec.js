// Running commands and copying files on this engine for the main engine ("Running commands on linked engines" in docs/design/engine-exec.md).
//
// A command runs through the login shell of the terminal user (`$SHELL -lc`, or `/bin/sh -c` when no shell is known), with that user's uid and gid
// when the service drops privileges (lib/terminal-user.js, like services/peer-fs.js), in its own process group so that the time limit, Stop and a
// caller that went away end the command and everything it started (SIGTERM, then SIGKILL after 5 s). Its output goes on as it comes. A copy runs in
// scripts/engine-exec-files-child.js as the same user, writing a temporary file beside the target and renaming it.
//
// Every run and copy is kept in a small list in memory (the running ones and the last 50 finished, never any output) and written to the access log
// ("Access log" in docs/design/access-log.md) when it ends. `createRunLog` is shared by the engine that runs a command (direction `in`) and by the
// engine that relays one for a session (direction `out`).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { PassThrough } = require('node:stream');

const CAPABILITY = 'engine:exec';
const FILES_CHILD = path.join(__dirname, '..', 'scripts', 'engine-exec-files-child.js');
const CHILD_PATH = '/usr/local/bin:/usr/bin:/bin';

const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 3600;
const KILL_GRACE_MS = 5000;
const OUTPUT_CAP_BYTES = 8 * 1024 * 1024; // per stream
const STDIN_MAX_BYTES = 1024 * 1024;
const COMMAND_MAX_CHARS = 64 * 1024;
const MAX_PUT_BYTES = 512 * 1024 * 1024;
const KEEP_FINISHED = 50;
const RECORD_COMMAND_CHARS = 300;
const RECORD_TEXT_CHARS = 120;
const PING_MS = 20_000;
const EXIT_PIPES_MS = 500; // the command ended but something it started still holds its output open: do not wait for it
const ENV_ALLOWED = Object.freeze(['LANG', 'LC_ALL', 'TZ', 'CI', 'NO_COLOR', 'FORCE_COLOR', 'TERM']);

const ERRORS = {
  ENGINE_EXEC_DISABLED: [403, 'Running commands from the main engine is turned off on this engine'],
  ENGINE_EXEC_NOT_MAIN: [403, 'Only the main engine can run commands on other engines'],
  INVALID_ARGUMENT: [400, 'An argument of the request is not valid'],
  INVALID_PATH: [400, 'A path is absolute, or starts with ~/, and has no NUL character'],
  COMMAND_REQUIRED: [400, 'A command is required'],
  CWD_NOT_FOUND: [400, 'The working folder does not exist on this engine'],
  LENGTH_REQUIRED: [400, 'The size of the file is required (Content-Length, or size= in the query)'],
  TOO_LARGE: [413, 'The file is larger than this engine takes'],
  IS_DIRECTORY: [400, 'The path is a folder, not a file'],
  NOT_A_REGULAR_FILE: [400, 'The path is not a regular file'],
  NOT_A_DIRECTORY: [400, 'A part of the path is not a folder'],
  NOT_FOUND: [404, 'There is no such file or folder on this engine'],
  PERMISSION_DENIED: [403, 'The terminal user of this engine is not allowed to do this'],
  DISK_FULL: [507, 'There is no room left on this engine'],
  INCOMPLETE_UPLOAD: [400, 'The file ended before all its bytes came'],
  SIZE_MISMATCH: [400, 'More bytes came than the size announced'],
  RUN_NOT_FOUND: [404, 'There is no such run on this engine'],
  RUN_NOT_RUNNING: [409, 'The run has ended already'],
  FILE_FAILED: [500, 'The file could not be copied'],
  EXEC_FAILED: [500, 'The command could not be started'],
};

class EngineExecError extends Error {
  constructor(code, message) { super(code); this.code = code; this.statusCode = (ERRORS[code] || [500])[0]; this.detail = message || (ERRORS[code] || [])[1] || code; }
}
const failure = (code, message) => new EngineExecError(code, message);
function errorBody(error) {
  if (error instanceof EngineExecError) return { status: error.statusCode, body: { error: error.code, message: error.detail } };
  return { status: 500, body: { error: 'EXEC_FAILED', message: ERRORS.EXEC_FAILED[1] } };
}

const oneLine = (value, max) => String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cut = (value, max) => {
  const text = String(value == null ? '' : value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

// ── The list of runs and its record ──
// entry: { kind: 'exec' | 'put' | 'get', direction: 'in' | 'out', engine (the other engine's name), by, command | path, cwd }.
// `audit(finishedEntry)` is called once when it ends (the access log).
function createRunLog({ now = Date.now, audit = () => {}, keep = KEEP_FINISHED } = {}) {
  const running = new Map();
  let finished = [];
  let counter = 0;

  function view(run) {
    return {
      id: run.id, kind: run.kind, direction: run.direction, engine: run.engine, by: run.by,
      command: run.command, cwd: run.cwd, path: run.path,
      status: run.status, started_at: new Date(run.startedAt).toISOString(),
      ended_at: run.endedAt ? new Date(run.endedAt).toISOString() : null,
      ms: run.ms, code: run.code, signal: run.signal,
      stdout_bytes: run.stdoutBytes, stderr_bytes: run.stderrBytes, bytes: run.bytes, truncated: run.truncated,
      error: run.error || null,
    };
  }

  return {
    begin(entry, abort = null) {
      counter += 1;
      const run = {
        id: `${now().toString(36)}${counter.toString(36)}${crypto.randomBytes(2).toString('hex')}`,
        kind: entry.kind, direction: entry.direction || 'in', engine: oneLine(entry.engine, RECORD_TEXT_CHARS) || null, by: oneLine(entry.by, RECORD_TEXT_CHARS) || null,
        command: entry.command === undefined ? null : cut(oneLine(entry.command, RECORD_COMMAND_CHARS * 2), RECORD_COMMAND_CHARS),
        cwd: entry.cwd === undefined ? null : oneLine(entry.cwd, 300), path: entry.path === undefined ? null : oneLine(entry.path, 400),
        status: 'running', startedAt: now(), endedAt: null, ms: null, code: null, signal: null, stdoutBytes: 0, stderrBytes: 0, bytes: 0, truncated: false, error: null, abort,
      };
      running.set(run.id, run);
      return {
        id: run.id,
        setAbort(fn) { run.abort = fn; },
        // Counts while it runs, for the list.
        add(patch) { Object.assign(run, patch); },
        finish(result) {
          if (!running.has(run.id)) return view(run);
          running.delete(run.id);
          Object.assign(run, result, { endedAt: now(), abort: null });
          run.ms = result.ms !== undefined ? result.ms : run.endedAt - run.startedAt;
          finished.unshift(run);
          if (finished.length > keep) finished = finished.slice(0, keep);
          try { audit(view(run)); } catch { /* the record must not break the run */ }
          return view(run);
        },
      };
    },
    list() { return [...running.values()].sort((a, b) => b.startedAt - a.startedAt).concat(finished).map(view); },
    runningCount: () => running.size,
    get(id) { const run = running.get(id) || finished.find(entry => entry.id === id); return run ? view(run) : null; },
    // Stop: ends a running one (its `abort('stopped')`). The run's own finish writes the record.
    stop(id) {
      const run = running.get(id);
      if (!run) throw failure(finished.some(entry => entry.id === id) ? 'RUN_NOT_RUNNING' : 'RUN_NOT_FOUND');
      if (typeof run.abort === 'function') run.abort('stopped');
      return view(run);
    },
  };
}

// One line of English for the access log.
function describe(entry) {
  const seconds = entry.ms === null || entry.ms === undefined ? '' : `${(entry.ms / 1000).toFixed(entry.ms < 10_000 ? 1 : 0)} s`;
  const where = entry.direction === 'out' ? `On ${entry.engine || 'a linked engine'}` : `From ${entry.engine || 'a linked engine'}`;
  const by = entry.by ? `, by ${entry.by}` : '';
  const outcome = entry.error ? `failed (${entry.error})`
    : entry.status === 'timeout' ? 'time limit' : entry.status === 'stopped' ? 'stopped'
      : entry.status === 'cancelled' ? 'caller went away' : entry.signal ? `signal ${entry.signal}` : entry.code === null || entry.code === undefined ? entry.status : `exit ${entry.code}`;
  if (entry.kind === 'exec') {
    return `${where}${by}: ${entry.command || ''} (in ${entry.cwd || '~'}) · ${outcome}${seconds ? `, ${seconds}` : ''}, out ${entry.stdout_bytes} B, err ${entry.stderr_bytes} B${entry.truncated ? ', output cut' : ''}`;
  }
  const verb = entry.kind === 'put' ? (entry.direction === 'out' ? 'Copy to' : 'Copy from') : (entry.direction === 'out' ? 'Copy from' : 'Copy to');
  return `${verb} ${entry.engine || 'a linked engine'}${by}: ${entry.path || ''} · ${entry.error ? outcome : 'done'}${seconds ? `, ${seconds}` : ''}, ${entry.bytes} B`;
}

function accessAudit(entry) {
  try {
    const log = require('./access-log').getAccessLog();
    if (log && typeof log.engineActivity === 'function') log.engineActivity({ kind: entry.kind === 'exec' ? 'engine_exec' : 'engine_copy', detail: describe(entry) });
  } catch { /* no access log (a test, or before it starts) */ }
}

// ── Paths, the shell and the environment ──
function isExecutable(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; }
}
const LOGIN_SHELLS = new Set(['bash', 'zsh', 'fish', 'ksh', 'mksh']);
const NO_SHELL = /(?:^|\/)(?:nologin|false|true)$/;

// The shell for a command and its arguments: `-lc` for the shells that take it, else `-c`.
function shellCommand(shell, command) {
  const name = path.basename(shell);
  return { file: shell, args: LOGIN_SHELLS.has(name) ? ['-lc', command] : ['-c', command] };
}

function defaultTerminalUser() { return require('../lib/terminal-user').resolveTerminalUser().user; }
function defaultShellFor(user) {
  const candidates = user ? [user.shell] : [process.env.SHELL, (() => { try { return os.userInfo().shell; } catch { return null; } })()];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && path.isAbsolute(candidate) && !NO_SHELL.test(candidate) && isExecutable(candidate)) return candidate;
  }
  return '/bin/sh';
}

function createEngineExec({
  terminalUser = defaultTerminalUser,
  homeDir = () => process.env.HOME || os.homedir(),
  shellFor = defaultShellFor,
  baseEnv = () => process.env,
  runLog = createRunLog({ audit: accessAudit }),
  spawnProcess = spawn,
  killGraceMs = KILL_GRACE_MS,
  defaultTimeoutS = DEFAULT_TIMEOUT_S,
  maxTimeoutS = MAX_TIMEOUT_S,
  outputCap = OUTPUT_CAP_BYTES,
  maxPutBytes = MAX_PUT_BYTES,
  pingMs = PING_MS,
  filesChild = FILES_CHILD,
  childArgv = [],
} = {}) {
  const user = () => terminalUser();
  const home = () => { const dropped = user(); return path.resolve(dropped ? dropped.home : homeDir()); };
  const drop = () => { const dropped = user(); return dropped ? { uid: dropped.uid, gid: dropped.gid } : {}; };

  // Absolute, or `~` / `~/...` against the home folder of the terminal user.
  function resolvePath(value) {
    if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0')) throw failure('INVALID_PATH');
    if (value === '~' || value.startsWith('~/')) return path.posix.resolve(path.posix.join(home(), value.slice(1)));
    if (path.posix.isAbsolute(value)) return path.posix.resolve(value);
    throw failure('INVALID_PATH');
  }

  function envFor(extra) {
    const dropped = user();
    const source = baseEnv();
    const env = { PATH: CHILD_PATH, TERM: 'dumb' };
    for (const name of ['LANG', 'LC_ALL', 'TZ', 'TMPDIR']) if (typeof source[name] === 'string') env[name] = source[name];
    const homeFolder = home();
    let name = '';
    if (dropped) name = dropped.name;
    else { try { name = os.userInfo().username; } catch { name = source.USER || ''; } }
    env.HOME = homeFolder;
    if (name) { env.USER = name; env.LOGNAME = name; }
    const shell = shellFor(dropped);
    env.SHELL = shell;
    return { env: { ...env, ...extra }, shell };
  }

  // ── A command ──
  // Checks the request; nothing is started. Returns { run(context, emit) } or throws a failure before any answer is begun.
  function prepare(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw failure('INVALID_ARGUMENT');
    const { command } = body;
    if (typeof command !== 'string' || !command.trim()) throw failure('COMMAND_REQUIRED');
    if (command.length > COMMAND_MAX_CHARS || command.includes('\0')) throw failure('INVALID_ARGUMENT', 'The command is too long, or has a NUL character');
    let timeoutS = defaultTimeoutS;
    if (body.timeoutS !== undefined && body.timeoutS !== null) {
      if (typeof body.timeoutS !== 'number' || !Number.isFinite(body.timeoutS) || body.timeoutS <= 0) throw failure('INVALID_ARGUMENT', 'timeoutS must be a number of seconds above 0');
      timeoutS = Math.min(body.timeoutS, maxTimeoutS);
    }
    const cwd = body.cwd === undefined || body.cwd === null || body.cwd === '' ? home() : resolvePath(body.cwd);
    try { if (!fs.statSync(cwd).isDirectory()) throw new Error('not a folder'); } catch { throw failure('CWD_NOT_FOUND'); }
    let stdin = null;
    if (body.stdin !== undefined && body.stdin !== null) {
      if (typeof body.stdin !== 'string' || Buffer.byteLength(body.stdin) > STDIN_MAX_BYTES) throw failure('INVALID_ARGUMENT', 'stdin is text of at most 1 MiB');
      stdin = Buffer.from(body.stdin);
    }
    const extra = {};
    if (body.env !== undefined && body.env !== null) {
      if (typeof body.env !== 'object' || Array.isArray(body.env)) throw failure('INVALID_ARGUMENT', 'env is an object');
      for (const [name, value] of Object.entries(body.env)) {
        if (!ENV_ALLOWED.includes(name) || typeof value !== 'string' || value.length > 1000 || value.includes('\0')) {
          throw failure('INVALID_ARGUMENT', `env takes only ${ENV_ALLOWED.join(', ')} (text values)`);
        }
        extra[name] = value;
      }
    }
    const { env, shell } = envFor(extra);
    const { file, args } = shellCommand(shell, command);

    // context: { by, from, signal (an AbortSignal of the caller), drained () => Promise }; emit(event) -> false asks for a pause until `drained`.
    function run(context, emit) {
      const startedAt = Date.now();
      const record = runLog.begin({ kind: 'exec', direction: 'in', engine: context.from, by: context.by, command, cwd });
      let child;
      let state = { status: 'exited', code: null, signal: null, error: null };
      let ended = false;
      let reason = null;
      let killTimer = null;
      let limitTimer = null;
      let pingTimer = null;
      let exitTimer = null;
      const counts = { stdout: 0, stderr: 0 };
      let truncated = false;
      const sendEvent = event => { try { return emit(event); } catch { return true; } };

      const killGroup = signal => {
        if (!child || child.pid === undefined) return;
        try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* gone */ } }
      };
      const terminate = why => {
        if (ended || reason) return;
        reason = why;
        killGroup('SIGTERM');
        killTimer = setTimeout(() => killGroup('SIGKILL'), killGraceMs);
        if (killTimer.unref) killTimer.unref();
      };
      record.setAbort(terminate);

      function finish() {
        if (ended) return;
        ended = true;
        for (const timer of [killTimer, limitTimer, pingTimer, exitTimer]) if (timer) clearTimeout(timer);
        if (pingTimer) clearInterval(pingTimer);
        if (context.signal) context.signal.removeEventListener('abort', onAbort);
        const ms = Date.now() - startedAt;
        const status = state.error ? 'failed' : reason === 'timeout' ? 'timeout' : reason === 'stopped' ? 'stopped' : reason === 'caller' ? 'cancelled' : 'exited';
        const exit = {
          type: 'exit', code: state.code, signal: state.signal, ms, truncated,
          timed_out: reason === 'timeout', stopped: reason === 'stopped',
          stdout_bytes: counts.stdout, stderr_bytes: counts.stderr, ...(state.error ? { error: state.error } : {}),
        };
        record.finish({ status, code: state.code, signal: state.signal, ms, stdoutBytes: counts.stdout, stderrBytes: counts.stderr, truncated, error: state.error });
        sendEvent(exit);
        resolveDone(exit);
      }
      let resolveDone;
      const done = new Promise(resolve => { resolveDone = resolve; });
      const onAbort = () => terminate('caller');
      if (context.signal) {
        if (context.signal.aborted) onAbort(); else context.signal.addEventListener('abort', onAbort, { once: true });
      }

      try {
        child = spawnProcess(file, args, {
          cwd, env, detached: true, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'], ...drop(),
        });
      } catch (error) {
        state = { ...state, error: 'EXEC_FAILED' };
        record.add({ error: error.code || 'EXEC_FAILED' });
        queueMicrotask(finish);
        return { id: record.id, done, stop: terminate };
      }
      if (reason) { killGroup('SIGTERM'); }
      sendEvent({ type: 'started', id: record.id, pid: child.pid, shell: path.basename(shell), cwd });
      if (stdin) { child.stdin.on('error', () => {}); child.stdin.end(stdin); }

      const watch = name => {
        const stream = child[name];
        stream.on('data', chunk => {
          const room = Math.max(0, outputCap - counts[name]);
          counts[name] += chunk.length;
          const part = chunk.length <= room ? chunk : chunk.subarray(0, room);
          if (chunk.length > room) truncated = true;
          if (!part.length) return;
          const wait = sendEvent({ type: name, encoding: 'base64', data: part.toString('base64') });
          if (wait === false && context.drained) {
            child.stdout.pause(); child.stderr.pause();
            context.drained().then(() => { if (!ended) { child.stdout.resume(); child.stderr.resume(); } });
          }
          record.add({ stdoutBytes: counts.stdout, stderrBytes: counts.stderr, truncated });
        });
        stream.on('error', () => {});
      };
      watch('stdout');
      watch('stderr');

      limitTimer = setTimeout(() => terminate('timeout'), timeoutS * 1000);
      if (pingMs > 0) { pingTimer = setInterval(() => sendEvent({ type: 'ping' }), pingMs); if (pingTimer.unref) pingTimer.unref(); }
      child.on('error', error => {
        state = { ...state, error: error && error.code === 'EACCES' ? 'PERMISSION_DENIED' : 'EXEC_FAILED' };
        finish();
      });
      child.on('exit', (code, signal) => {
        state = { ...state, code: code === undefined ? null : code, signal: signal || null };
        // The command is over; what it left running in the background must not keep the answer open.
        exitTimer = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); finish(); }, EXIT_PIPES_MS);
        if (exitTimer.unref) exitTimer.unref();
      });
      child.on('close', (code, signal) => {
        if (state.code === null && state.signal === null) state = { ...state, code: code === undefined ? null : code, signal: signal || null };
        finish();
      });
      return { id: record.id, done, stop: terminate };
    }
    return { run, command, cwd, timeoutS };
  }

  // ── Files ──
  function copySize(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw failure('LENGTH_REQUIRED');
    if (value > maxPutBytes) throw failure('TOO_LARGE', `This engine takes files of at most ${Math.floor(maxPutBytes / 1024 / 1024)} MiB`);
    return value;
  }
  function parseMode(value) {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value !== 'string' || !/^[0-7]{3,4}$/.test(value)) throw failure('INVALID_ARGUMENT', 'mode is three or four octal digits, such as 644');
    return value;
  }
  const childEnv = () => ({ PATH: CHILD_PATH, HOME: home() });
  function spawnChild(args, { stdin }) {
    return spawnProcess(process.execPath, [filesChild, ...childArgv, ...args], { cwd: '/', env: childEnv(), stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'ignore'], ...drop() });
  }

  // Receives `size` bytes from `source` (a readable) into `target` as the terminal user. Resolves { path, bytes, mode }.
  function put({ path: target, mode, mkdir = false, size, by, from }, source) {
    const absolute = resolvePath(target);
    const modeText = parseMode(mode);
    const bytes = copySize(size);
    const record = runLog.begin({ kind: 'put', direction: 'in', engine: from, by, path: absolute });
    let child;
    try { child = spawnChild(['put', absolute, modeText, mkdir ? '1' : '0', String(bytes)], { stdin: true }); }
    catch { record.finish({ status: 'failed', error: 'FILE_FAILED' }); throw failure('FILE_FAILED'); }
    return new Promise((resolve, reject) => {
      let answer = '';
      let settled = false;
      let aborted = null;
      const killChild = () => { try { child.kill('SIGKILL'); } catch { /* gone */ } };
      const settle = (error, value) => {
        if (settled) return;
        settled = true;
        if (error) {
          record.finish({ status: aborted === 'stopped' ? 'stopped' : 'failed', error: error.code || 'FILE_FAILED', bytes: 0 });
          reject(error);
        } else { record.finish({ status: 'exited', code: 0, bytes: value.bytes }); resolve(value); }
      };
      record.setAbort(why => { aborted = why; try { child.stdin.destroy(); } catch { /* closed */ } setTimeout(killChild, 3000).unref(); });
      child.stdin.on('error', () => {});
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => { answer += chunk; });
      child.on('error', () => settle(failure('FILE_FAILED')));
      child.on('close', () => {
        let parsed = null;
        try { parsed = JSON.parse(answer.trim().split('\n').pop() || 'null'); } catch { parsed = null; }
        if (parsed && parsed.ok) return settle(null, { path: parsed.path, bytes: parsed.bytes, mode: parsed.mode });
        const code = parsed && typeof parsed.error === 'string' && ERRORS[parsed.error] ? parsed.error : aborted ? 'INCOMPLETE_UPLOAD' : 'FILE_FAILED';
        return settle(failure(code));
      });
      let sent = 0;
      source.on('data', chunk => { sent += chunk.length; record.add({ bytes: sent }); });
      source.on('error', () => { try { child.stdin.destroy(); } catch { /* closed */ } });
      // A caller that goes away before the last byte ends the child's input short: it removes its temporary file and answers INCOMPLETE_UPLOAD.
      source.on('close', () => { if (!source.complete && source.complete !== undefined) { aborted = aborted || 'caller'; try { child.stdin.destroy(); } catch { /* closed */ } } });
      source.pipe(child.stdin);
    });
  }

  // Opens `target` for reading as the terminal user. Resolves { size, stream, abort(why), done(result) } once the header is known.
  function get({ path: target, by, from }) {
    const absolute = resolvePath(target);
    const record = runLog.begin({ kind: 'get', direction: 'in', engine: from, by, path: absolute });
    let child;
    try { child = spawnChild(['get', absolute], { stdin: false }); }
    catch { record.finish({ status: 'failed', error: 'FILE_FAILED' }); return Promise.reject(failure('FILE_FAILED')); }
    return new Promise((resolve, reject) => {
      let settled = false;
      let pending = Buffer.alloc(0);
      let sent = 0;
      let stopped = false;
      const kill = () => { try { child.kill('SIGKILL'); } catch { /* gone */ } };
      record.setAbort(() => { stopped = true; kill(); });
      const timer = setTimeout(() => { kill(); fail(failure('FILE_FAILED')); }, 30_000);
      const fail = error => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        record.finish({ status: 'failed', error: error.code || 'FILE_FAILED' });
        reject(error);
      };
      const onData = chunk => {
        pending = Buffer.concat([pending, chunk]);
        const newline = pending.indexOf(0x0a);
        if (newline < 0) { if (pending.length > 64 * 1024) { kill(); fail(failure('FILE_FAILED')); } return; }
        child.stdout.off('data', onData);
        let header = null;
        try { header = JSON.parse(pending.subarray(0, newline).toString('utf8')); } catch { header = null; }
        if (!header || typeof header !== 'object') { kill(); fail(failure('FILE_FAILED')); return; }
        if (header.error) { kill(); fail(failure(ERRORS[header.error] ? header.error : 'FILE_FAILED')); return; }
        if (!Number.isSafeInteger(header.size) || header.size < 0) { kill(); fail(failure('FILE_FAILED')); return; }
        settled = true; clearTimeout(timer);
        const stream = new PassThrough();
        const rest = pending.subarray(newline + 1);
        const count = piece => { sent += piece.length; record.add({ bytes: sent }); };
        stream.on('data', count);
        if (rest.length) stream.write(rest);
        child.stdout.pipe(stream);
        resolve({
          size: header.size, mode: header.mode, stream,
          // The caller says how it ended: 'done' when every byte went out, anything else is a cut transfer.
          end(outcome) {
            clearTimeout(timer);
            kill();
            if (outcome === 'done' && sent === header.size) record.finish({ status: 'exited', code: 0, bytes: sent });
            else record.finish({ status: stopped ? 'stopped' : 'failed', error: stopped ? null : 'INCOMPLETE_DOWNLOAD', bytes: sent });
          },
        });
      };
      child.stdout.on('data', onData);
      child.on('error', () => fail(failure('FILE_FAILED')));
      child.on('close', () => fail(failure('FILE_FAILED')));
    });
  }

  return {
    info: () => ({ home: home(), platform: process.platform, shell: path.basename(shellFor(user())) }),
    prepare, put, get, resolvePath, runLog,
    list: () => runLog.list(),
    stop: id => runLog.stop(id),
  };
}

let shared = null;
function engineExec() {
  if (!shared) shared = createEngineExec();
  return shared;
}

module.exports = {
  CAPABILITY, ERRORS, DEFAULT_TIMEOUT_S, MAX_TIMEOUT_S, OUTPUT_CAP_BYTES, MAX_PUT_BYTES, KEEP_FINISHED, ENV_ALLOWED, STDIN_MAX_BYTES,
  EngineExecError, failure, errorBody, createRunLog, createEngineExec, engineExec, describe, shellCommand, defaultShellFor, oneLine, cut, accessAudit,
};
