// Claude sessions that run in the background ("Sessions that run in the background" in docs/design/terminals.md).
//
// `claude --bg` keeps a session alive in a daemon of Claude Code. `claude --resume <id>` on such a session is refused ("That session is running in the
// background (...). Run `claude attach <short id>` to open it"), so a terminal that is started or restored for it must type `claude attach <id>` instead.
//
// How a background session is known: Claude Code's own listing, `claude agents --json` (it prints the active sessions, interactive and background, as a
// JSON array and exits; it reads the registry of the daemon under the same CLAUDE_CONFIG_DIR, starts no daemon and needs no terminal or network). An entry
// of a background session looks like
//   { "pid": 49632, "id": "d67e118b", "cwd": "...", "kind": "background", "startedAt": 1797087200345,
//     "sessionId": "d67e118b-2e7e-4852-a454-6f2dcbf51e70", "name": "...", "status": "busy", "state": "working" }
// (`id` is the short id that `claude attach` takes; interactive entries have `kind: "interactive"` and no `id`). A session that finished or was stopped is
// not in the list without `--all`.
//
// Everything here fails open: a probe that cannot run, runs too long (1.5 s), prints something else or throws means "not known to run in the
// background", and the caller types the resume command as before. Results are cached for 3 s (also a failure), so a restore of many terminals runs
// the CLI once. Node built-ins and the Claude home helpers only.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { claudeHome, withoutClaudeEnv } = require('./claude-home');
const claudeManaged = require('./claude-managed');
const { makeFinder } = require('./find-program');
const { terminalEnvFor } = require('./terminal-user');

const PROBE_TIMEOUT_MS = 1500;
const CACHE_TTL_MS = 3000;
const CACHE_MAX = 16;
const OUTPUT_MAX = 1024 * 1024;
// A listed session whose own words say that it is over (the plain list holds active sessions only; this is a second guard).
const FINISHED = new Set(['stopped', 'exited', 'completed', 'done', 'failed', 'killed', 'finished', 'dead']);
// What `claude attach` takes: the short id of the listing (8 hex characters today). Checked, because it is typed into a shell.
const TARGET = /^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;

// The array of `claude agents --json`, or null for anything else.
function parseAgentList(text) {
  try {
    const value = JSON.parse(String(text || '').trim());
    return Array.isArray(value) ? value : null;
  } catch { return null; }
}

// The entry of the background session `sessionId` that is running, or null.
function findBackground(list, sessionId) {
  if (!Array.isArray(list) || !sessionId) return null;
  const wanted = String(sessionId).toLowerCase();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || entry.kind !== 'background') continue;
    if (String(entry.sessionId || '').toLowerCase() !== wanted) continue;
    if (FINISHED.has(String(entry.state || '').toLowerCase()) || FINISHED.has(String(entry.status || '').toLowerCase())) continue;
    return entry;
  }
  return null;
}

// What `claude attach` is given for a listed session: its short id, else the first 8 characters of the session id (what the CLI's own refusal names), else null.
function attachTarget(entry, sessionId) {
  const listed = entry && typeof entry.id === 'string' ? entry.id : '';
  if (TARGET.test(listed)) return listed;
  const short = String(sessionId || '').slice(0, 8);
  return TARGET.test(short) ? short : null;
}

// The pure decision: { mode: 'attach', target } for a background session that runs, else { mode: 'resume' }. `list` null (a probe that failed) resumes.
function decide({ sessionId, list }) {
  const entry = findBackground(list, sessionId);
  const target = entry ? attachTarget(entry, sessionId) : null;
  return target ? { mode: 'attach', target } : { mode: 'resume' };
}

// The typed command. No flag goes with it: `claude attach <id|name>` takes none (the session keeps the name, the settings and the MCP servers it was
// started with), and the shell's environment (CLAUDE_CONFIG_DIR) already names the home that the daemon is in.
function attachText(target) {
  return TARGET.test(String(target || '')) ? `claude attach ${target}` : null;
}

// Whether this Claude home has ever held background sessions: Claude Code keeps their registry in `daemon/` and `jobs/` of its config dir. Without any of
// them no session can run in the background, and the CLI is not started at all (the usual case costs nothing).
const BACKGROUND_TRACES = ['daemon', 'jobs', 'daemon.lock'];
function hasBackgroundTraces(configDir) {
  return BACKGROUND_TRACES.some(name => { try { return fs.existsSync(path.join(configDir, name)); } catch { return false; } });
}

// The listing through the CLI: stdout of `<binary> agents --json`, or null. Synchronous (the caller builds the command line at once) and bounded. The
// output goes to a file, not a pipe: a process the CLI leaves behind that keeps a pipe open would hold a synchronous read for good.
function runListing({ binary, env, cwd, uid, gid }, timeoutMs = PROBE_TIMEOUT_MS) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-claude-agents-'));
  const file = path.join(folder, 'out.json');
  let fd = null;
  try {
    fd = fs.openSync(file, 'w', 0o600);
    if (Number.isInteger(uid)) { try { fs.fchownSync(fd, uid, Number.isInteger(gid) ? gid : -1); } catch { /* the listing is read back by this process */ } }
    const result = spawnSync(binary, ['agents', '--json'], {
      env, cwd, timeout: timeoutMs, killSignal: 'SIGKILL', stdio: ['ignore', fd, 'ignore'], windowsHide: true,
      ...(Number.isInteger(uid) ? { uid } : {}), ...(Number.isInteger(gid) ? { gid } : {}),
    });
    if (result.error || result.status !== 0) return null;
    if (fs.fstatSync(fd).size > OUTPUT_MAX) return null;
    return fs.readFileSync(file, 'utf8');
  } finally {
    if (fd !== null) { try { fs.closeSync(fd); } catch { /* closed */ } }
    try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* a temporary folder */ }
  }
}

// A cached listing per Claude home, user and program. `run(context, timeoutMs)` returns the output text and is replaceable in tests.
function createProbe({ run = runListing, now = Date.now, ttlMs = CACHE_TTL_MS, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  const cache = new Map();
  return {
    list(context) {
      const key = `${context.configDir}\0${context.uid ?? ''}\0${context.binary}`;
      const hit = cache.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.list;
      let list = null;
      try { list = parseAgentList(run(context, timeoutMs)); } catch { list = null; }
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(key, { at: now(), list });
      return list;
    },
    clear() { cache.clear(); },
  };
}

const finder = makeFinder('claude', { envVar: 'CLAUDE_PATH', extraDirs: ['.claude/local'] });
const sharedProbe = createProbe();

// How the CLI is started for the listing: the program a terminal of this user types (T-Agent's own copy when chosen, else the one on the PATH), the
// managed Claude home, the user's home, and the user the shells run as. null when there is no program.
function probeContext({ user = null, env = process.env, home } = {}) {
  const userHome = user && user.home ? user.home : (home || os.homedir());
  const base = user ? terminalEnvFor(user, env) : { ...env, HOME: userHome };
  const configDir = claudeHome({ env, home: userHome });
  const binary = claudeManaged.preferredPath({ home: userHome, env }) || finder.executablePath(base);
  if (!binary) return null;
  return {
    binary, configDir, cwd: userHome,
    uid: user && Number.isInteger(user.uid) && process.getuid && process.getuid() === 0 ? user.uid : undefined,
    gid: user && Number.isInteger(user.gid) && process.getuid && process.getuid() === 0 ? user.gid : undefined,
    env: { ...withoutClaudeEnv(base), CLAUDE_CONFIG_DIR: configDir, DISABLE_AUTOUPDATER: '1' },
  };
}

// The decision for a session of a terminal: { mode, target? }. Never throws; { mode: 'resume' } when anything is unknown.
function decision(sessionId, { user = null, env = process.env, home, probe = sharedProbe } = {}) {
  try {
    if (!sessionId) return { mode: 'resume' };
    const context = probeContext({ user, env, home });
    return context && hasBackgroundTraces(context.configDir) ? decide({ sessionId, list: probe.list(context) }) : { mode: 'resume' };
  } catch { return { mode: 'resume' }; }
}

// The command to type for the session when it runs in the background, else null (type the resume command).
function attachCommand(sessionId, options) {
  const result = decision(sessionId, options);
  return result.mode === 'attach' ? attachText(result.target) : null;
}

// Whether the session runs in the background now (true / false; false also when unknown).
function runsInBackground(sessionId, options) {
  return decision(sessionId, options).mode === 'attach';
}

const clearCache = () => sharedProbe.clear();

module.exports = { clearCache, PROBE_TIMEOUT_MS, CACHE_TTL_MS, parseAgentList, findBackground, attachTarget, decide, attachText, runListing, createProbe, probeContext, hasBackgroundTraces, decision, attachCommand, runsInBackground };
