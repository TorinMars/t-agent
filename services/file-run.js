// Child processes of the editor's file routes ("How git and rg are run" in docs/design/file-editor-api.md): they run as the terminal user when the
// service runs as root and drops the terminal (lib/terminal-user.js), with a small environment built here (nothing of the service's own), arguments
// as an array, a time limit and an output limit.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { resolveTerminalUser, terminalEnvFor } = require('../lib/terminal-user');

const SYSTEM_DIRS = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin'];

// The dropped terminal user ({ name, uid, gid, home }) or null.
const dropUser = () => resolveTerminalUser().user;

function within(dir, file) {
  const relative = path.relative(dir, file);
  return !relative || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

// The folders a program is looked for in: absolute entries of PATH (only the system ones for a dropped user), never one inside `avoid`
// (a working directory must not be able to provide its own `git` or `rg`).
function programDirs({ env = process.env, user = null, avoid = null } = {}) {
  const own = user ? [] : String(env.PATH || '').split(path.delimiter);
  return [...new Set([...own, ...SYSTEM_DIRS])].filter(dir => path.isAbsolute(dir) && !(avoid && within(avoid, dir)));
}

function findProgram(name, options = {}) {
  for (const dir of programDirs(options)) {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* not here */ }
  }
  return null;
}

function cleanEnv(user, extra = {}) {
  const base = { PATH: programDirs({ user }).join(path.delimiter), ...extra };
  if (user) return terminalEnvFor(user, base);
  return { HOME: process.env.HOME || os.homedir(), ...base };
}

// Resolves { code, stdout, stderr, timedOut, overflow, aborted } or { error } when the program cannot start. On overflow `stdout` holds the
// first `maxBytes`. `onData` receives the output instead of `stdout` collecting it.
function run(command, args, { cwd = '/', env, user = null, timeoutMs = 10_000, maxBytes = 8 * 1024 * 1024, input, signal, onData } = {}) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawn(command, args, {
        cwd, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], ...(user ? { uid: user.uid, gid: user.gid } : {}),
      });
    } catch (error) { resolve({ error }); return; }
    const chunks = [];
    let length = 0;
    let stderr = '';
    let timedOut = false;
    let overflow = false;
    let aborted = false;
    const stop = () => child.kill('SIGKILL');
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const onAbort = () => { aborted = true; stop(); };
    if (signal) {
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    const finish = result => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    child.stdout.on('data', chunk => {
      if (overflow) return;
      const part = length + chunk.length > maxBytes ? chunk.subarray(0, maxBytes - length) : chunk;
      length += part.length;
      if (onData) onData(part);
      else chunks.push(part);
      if (part.length < chunk.length) { overflow = true; stop(); }
    });
    child.stderr.on('data', chunk => { if (stderr.length < 4096) stderr += chunk.toString('utf8'); });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
    child.on('error', error => finish({ error }));
    child.on('close', code => finish({ code, stdout: Buffer.concat(chunks), stderr, timedOut, overflow, aborted }));
  });
}

module.exports = { SYSTEM_DIRS, dropUser, programDirs, findProgram, cleanEnv, run };
