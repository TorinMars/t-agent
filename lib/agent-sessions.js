// Lists the Claude Code sessions that were run in a directory, so a terminal can resume one.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { backendOfModel, MODEL_NAME } = require('./agent-backends');
const { claudeHome, legacyClaudeHome, prepareClaudeHome } = require('./claude-home');

const AGENTS = {
  claude: { command: 'claude', resume: id => `claude --resume ${id}` },
};
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,80}$/;
const MAX_SESSIONS = 30;
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 512 * 1024;

const isAgent = value => Object.prototype.hasOwnProperty.call(AGENTS, value);

// Command typed into a new terminal: a fresh agent session, or the one with the given id.
function startupCommand(agent, sessionId) {
  if (!isAgent(agent)) return null;
  if (!sessionId) return AGENTS[agent].command;
  if (!SESSION_ID.test(String(sessionId))) throw Object.assign(new Error('INVALID_SESSION_ID'), { statusCode: 400 });
  return AGENTS[agent].resume(sessionId);
}

// Claude Code accepts the id of a new session up front, so the terminal knows its session from the start.
const newClaudeCommand = id => `claude --session-id ${id}`;
// A copy of the Claude session `from` under the new id `id` ("Fork" in docs/design/agent-backends.md): Claude Code reads the history of `from` and writes it to a
// transcript of its own, so `from` stays as it is. Claude Code needs both flags together with `--session-id`.
const forkClaudeCommand = (from, id) => `claude --resume ${from} --fork-session --session-id ${id}`;

// What was read from a session file is kept while the file stays the same, so listing sessions whose files did not change only lists the
// folders and stats the files (a Claude session file costs up to 768 KiB to read, and the page lists the terminals every 8 s).
//  - The same file: the same inode, size, modification time and change time. The inode and the change time catch a file that was written
//    again with its old times (lib/agent-session-move.js does that after a task rename).
//  - A file changed less than `racyMs` before it was read is not kept: a second write inside the same timestamp tick would not show.
//  - At most `max` files, the least recently used dropped first, but never one the listing in progress has used (a listing of more files
//    than the cache holds would otherwise push out its own entries and read every file again each time; begin() starts a listing).
function createFileCache({ max = 5000, racyMs = 2000, now = () => Date.now() } = {}) {
  const entries = new Map(); // name -> { key, value, listing }
  let listing = 0;
  const keyOf = stat => `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
  return {
    begin() { listing += 1; },
    // The value `read()` gave for this file while it was as `stat` says; reads again when the file changed. What read() throws is thrown.
    get(name, stat, read) {
      const key = keyOf(stat);
      const hit = entries.get(name);
      entries.delete(name);
      if (hit && hit.key === key) {
        hit.listing = listing;
        entries.set(name, hit); // the most recently used entry is the last one
        return hit.value;
      }
      const startedAt = now();
      const value = read();
      if (Math.max(stat.mtimeMs, stat.ctimeMs) + racyMs >= startedAt) return value;
      if (entries.size >= max) {
        const [oldest, entry] = entries.entries().next().value;
        if (entry.listing === listing) return value; // full of files this listing needs
        entries.delete(oldest);
      }
      entries.set(name, { key, value, listing });
      return value;
    },
    size: () => entries.size,
    clear() { entries.clear(); },
  };
}
const sessionFiles = createFileCache();

function readHead(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(HEAD_BYTES);
    const length = fs.readSync(fd, buffer, 0, HEAD_BYTES, 0);
    return buffer.toString('utf8', 0, length).split('\n').slice(0, -1);
  } finally { fs.closeSync(fd); }
}

// Claude Code appends its generated or user-set title as the conversation goes on, so the last one near the end of the file is current.
function readTail(file, size = fs.statSync(file).size) {
  const fd = fs.openSync(file, 'r');
  try {
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    return buffer.toString('utf8').split('\n').slice(start ? 1 : 0);
  } finally { fs.closeSync(fd); }
}

const clip = text => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 80);

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const part = content.find(item => item && typeof item.text === 'string');
  return part ? part.text : '';
}

// Injected context (environment blocks, slash-command wrappers) is not what the user typed.
const isPrompt = text => text && !/^\s*</.test(text);

function parseLines(lines) {
  const rows = [];
  for (const line of lines) { try { rows.push(JSON.parse(line)); } catch { /* a partial last line */ } }
  return rows;
}

// The folder name Claude Code gives a project under <CLAUDE_CONFIG_DIR>/projects: every character that is not a letter or a digit becomes '-'. A name longer
// than 200 characters is cut to 200 and gets '-' and a hash of the whole path (Java's String.hashCode over UTF-16 units, absolute value in base 36), as
// Claude Code 2.1 does (checked against 2.1.322).
const CLAUDE_NAME_MAX = 200;
function claudeProjectName(dir) {
  const text = String(dir);
  const name = text.replace(/[^A-Za-z0-9]/g, '-');
  if (name.length <= CLAUDE_NAME_MAX) return name;
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) hash = ((hash << 5) - hash + text.charCodeAt(index)) | 0;
  return `${name.slice(0, CLAUDE_NAME_MAX)}-${Math.abs(hash).toString(36)}`;
}

// The project folder names Claude Code may have used for `dir`: Claude resolves its working directory to the real path before it names the project, so a task
// folder written through a symbolic link (/Users/me/Data -> /Volumes/Data) has its transcripts under the name of the real path. The real path comes first
// (what Claude writes), then the path as given (older records, a folder that is gone). A folder that does not exist has no real path: only the given one.
function claudeProjectNames(dir) {
  const given = path.resolve(dir);
  let real = given;
  try { real = fs.realpathSync(given); } catch { /* a missing folder: the path as given */ }
  const names = [claudeProjectName(real)];
  if (real !== given) names.push(claudeProjectName(given));
  return [...new Set(names)];
}

// The model of an assistant row of a Claude transcript ('' for none; Claude Code's own `<synthetic>` rows name no model).
const assistantModel = row => (row && row.type === 'assistant' && row.message && typeof row.message.model === 'string' && row.message.model !== '<synthetic>' ? row.message.model : '');
const isClaudeModel = model => /^claude/i.test(model);

// The title of a Claude session file ('' when it has none yet): the head for the first prompt, the tail for the newest title. Claude Code writes the model of each
// answer into the transcript, so the tail also gives `model` (the newest one, '' for none) and `claudeModel` (the newest `claude*` one, '') and `backend`
// ('deepseek' or 'glm' when the newest model is one of theirs): a session whose terminal row was deleted still says where it ran ("Agent backends" in
// docs/design/agent-backends.md), and a resume on Official knows which model to ask for. `backend` is a hint: routes/terminal.js prefers what a terminal row
// recorded. (plugins/listeners/claude/hook.js loads this file: lib/agent-backends.js has no dependencies, so that stays true.)
function claudeInfo(file, size) {
  const rows = parseLines(readHead(file));
  const first = rows.find(row => row.type === 'user' && !row.isMeta && isPrompt(textOf(row.message && row.message.content)));
  const tail = parseLines(readTail(file, size));
  const named = tail.filter(row => (row.type === 'custom-title' && row.customTitle) || (row.type === 'ai-title' && row.aiTitle));
  const custom = named.filter(row => row.type === 'custom-title').pop();
  const generated = named.filter(row => row.type === 'ai-title').pop();
  const models = tail.map(assistantModel).filter(Boolean);
  const model = models.length ? models[models.length - 1] : '';
  const claudeModel = models.filter(isClaudeModel).pop() || '';
  const backend = backendOfModel(model);
  return {
    title: clip(custom ? custom.customTitle : generated ? generated.aiTitle : first ? textOf(first.message.content) : ''),
    model, claudeModel,
    ...(custom ? { custom: clip(custom.customTitle) } : {}), // the name the person gave the session (`/rename`, `--name`), never a generated one
    ...(backend ? { backend } : {}),
  };
}

/** The custom title of the session file `file`, '' when it has none (or cannot be read). */
function customTitleOf(file) {
  try {
    const stat = fs.statSync(file);
    return sessionFiles.get(`claude\0${file}`, stat, () => claudeInfo(file, stat.size)).custom || '';
  } catch { return ''; }
}

// The Claude sessions of one project folder in the managed Claude home ("Reading and resuming sessions" in docs/design/agent-homes.md). The legacy
// home (~/.claude) is not listed: only sessions that ran under the managed home are T-Agent's list.
function listClaude(dir, home) {
  const result = [];
  const seen = new Set();
  for (const project of claudeProjectNames(dir)) listClaudeFolder(path.join(claudeHome({ home }), 'projects', project), result, seen);
  return result;
}

function listClaudeFolder(folder, result, seen) {
  let names;
  try { names = fs.readdirSync(folder).filter(name => name.endsWith('.jsonl')); } catch { return; }
  for (const name of names) {
    const file = path.join(folder, name);
    const id = name.slice(0, -'.jsonl'.length);
    if (!SESSION_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    try {
      const stat = fs.statSync(file); // before the read: a file that grows meanwhile is read again next time
      const { title, custom, backend } = sessionFiles.get(`claude\0${file}`, stat, () => claudeInfo(file, stat.size));
      result.push({ id, title: title || id.slice(0, 8), updated_at: stat.mtimeMs, started_at: stat.birthtimeMs, ...(custom ? { custom_title: custom } : {}), ...(backend ? { backend } : {}) });
    } catch { /* unreadable session file */ }
  }
}

// Running sub-agents of a Claude session. Claude Code writes each sub-agent (Task / Agent tool) of session <id> to
// <CLAUDE_CONFIG_DIR>/projects/<dir>/<id>/subagents/agent-<x>.jsonl (with agent-<x>.meta.json beside it). A sub-agent counts as running while
// the last row of its log does not end its turn, and the log changed within SUBAGENT_STALE_MS (a sub-agent killed with its parent never
// writes the final line). A turn ends in one of two ways: the final assistant message (`stop_reason` end_turn / stop_sequence), or a tool that
// ends the turn: a background sub-agent hands its result back with the `SubagentHandback` tool, and Claude Code writes its result as a `user`
// row with `toolEndsTurn: true` and no end_turn message after it. Read only: names are checked, symbolic links
// and files that are not plain files are skipped, and only the end of each recent log is read.
// Used by the terminal counts here and, through runningSubagentsIn, by plugins/listeners/claude/hook.js, which holds back a Stop
// while sub-agents run (that is why this file may only need Node built-ins).
const SUBAGENT_STALE_MS = 15 * 60 * 1000;
const SUBAGENT_TAIL_BYTES = 64 * 1024;
const SUBAGENT_FILE = /^agent-[A-Za-z0-9_-]{1,80}\.jsonl$/;
const FINISHED_STOPS = new Set(['end_turn', 'stop_sequence']);

// A background command of a sub-agent that ended adds this row after the final message. When it wakes the sub-agent, an api-request
// row follows at once, so it is passed over and the row before it decides.
const lateNotice = row => row && row.type === 'user' && row.origin && row.origin.kind === 'task-notification';

// A row that ends the turn of a sub-agent: the final assistant message, or the result of a tool that ends the turn (`SubagentHandback`).
// An api-request row after it is not one of these, so a sub-agent that was woken again counts as running.
const endsTurn = row => !!row && (
  (row.type === 'assistant' && !!row.message && FINISHED_STOPS.has(row.message.stop_reason))
  || (row.type === 'user' && row.toolEndsTurn === true));

function logIsRunning(file, size) {
  if (!size) return false;
  const fd = fs.openSync(file, 'r');
  try {
    const start = Math.max(0, size - SUBAGENT_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    const lines = buffer.toString('utf8').split('\n').filter(line => line.trim());
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      let row;
      try { row = JSON.parse(lines[index]); } catch { continue; } // a partial line: look at the one before
      if (lateNotice(row)) continue;
      return !endsTurn(row);
    }
    return true; // no whole row in the tail (the last row is longer than the tail): a recent log that is not known to be finished
  } finally { fs.closeSync(fd); }
}

// The running sub-agents of one `subagents` folder; a folder that is missing or unreadable has none.
function runningSubagentsIn(folder, now = Date.now()) {
  let names;
  try { names = fs.readdirSync(folder); } catch { return 0; }
  let count = 0;
  for (const name of names) {
    if (!SUBAGENT_FILE.test(name)) continue;
    const file = path.join(folder, name);
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || now - stat.mtimeMs > SUBAGENT_STALE_MS) continue;
      if (logIsRunning(file, stat.size)) count += 1;
    } catch { /* unreadable log */ }
  }
  return count;
}

function runningSubagents(dir, sessionId, home = os.homedir(), now = Date.now()) {
  if (!dir || !SESSION_ID.test(String(sessionId || ''))) return 0;
  const projects = path.join(claudeHome({ home }), 'projects');
  let count = 0;
  for (const project of claudeProjectNames(dir)) {
    const folder = path.join(projects, project, String(sessionId), 'subagents');
    if (path.relative(projects, folder).startsWith('..')) continue;
    count = Math.max(count, runningSubagentsIn(folder, now));
  }
  return count;
}

// ---------- Other background work of a Claude session: commands, tasks, monitors ----------
// "Running background work" in docs/design/attention-cli-and-listener.md. A session counts as running while it has any background work: sub-agents (above),
// background commands (`shells`), other background tasks (`tasks`) and monitors. Claude Code records them in the transcript <id>.jsonl itself:
//  - A start is a `user` row whose `toolUseResult` has `backgroundTaskId` (the result of a command that runs in the background: with `stdout` / `stderr` /
//    `interrupted` beside it it is a command, else a task of another tool), or `taskId` with `persistent` and `timeoutMs` (the result of the Monitor tool).
//    The row's `timestamp` is the start.
//  - An end is a task-notification that has a `<status>` (completed, failed, stopped, killed) for that `<task-id>`. It is written in up to three forms (a
//    `queue-operation` enqueue row with `content`, an `attachment` row of type `queued_command` with `prompt`, a `user` row with `origin.kind`
//    `task-notification`), and any of them counts. A notification with an `<event>` and no `<status>` is one line of a monitor's output: it does not end it.
//    A `TaskStop` or `KillShell` tool call (an `assistant` row, `input.task_id` / `input.shell_id`), or the result of `TaskStop` (`toolUseResult` with `task_id` and `task_type`),
//    ends it too.
//  - No end row is written when the Claude process dies, so two time rules close what would never end: a monitor that is not persistent ends at its
//    `timeoutMs` (+ MONITOR_GRACE_MS); a start that is older than BACKGROUND_STALE_MS (12 h) counts no more, except when the caller knows when the Claude
//    process started (`processStartedAt`): then what started before that process is gone (a resumed session), and a persistent monitor of days still counts.
// The transcript can be tens of MB (every API request is in it), so it is read in chunks, lines that cannot matter are skipped on their bytes, and the server
// (not the hook, which is a new process each time) keeps what it read per file and reads only what was appended since.
const BACKGROUND_STALE_MS = 12 * 60 * 60 * 1000;
const MONITOR_GRACE_MS = 60 * 1000;
const PROCESS_SLACK_MS = 5 * 1000;
const BACKGROUND_CHUNK = 4 * 1024 * 1024;
const BACKGROUND_CACHE_MAX = 64;
const TASK_ID = /^[A-Za-z0-9_-]{1,80}$/;
const BACKGROUND_MARKERS = ['backgroundTaskId', '"taskId"', '"task_id"', '<task-notification>', '"TaskStop"', '"KillShell"'];
const SKIPPED_ROWS = ['{"type":"api-request', '{"type":"data-flow'].map(text => Buffer.from(text));

const newBackgroundState = () => ({ ino: 0, offset: 0, started: new Map(), ended: new Set() });

// The text of a task-notification row, '' for any other row.
function notificationText(row) {
  if (row.type === 'queue-operation' && row.operation === 'enqueue' && typeof row.content === 'string') return row.content;
  if (row.type === 'attachment' && row.attachment && row.attachment.type === 'queued_command' && typeof row.attachment.prompt === 'string') return row.attachment.prompt;
  if (row.type === 'user' && row.origin && row.origin.kind === 'task-notification' && row.message) {
    const content = row.message.content;
    return typeof content === 'string' ? content : textOf(content);
  }
  return '';
}

function endBackground(state, id) {
  if (typeof id !== 'string' || !TASK_ID.test(id)) return;
  state.started.delete(id);
  state.ended.add(id);
}

function startBackground(state, id, item) {
  if (typeof id !== 'string' || !TASK_ID.test(id) || state.ended.has(id)) return;
  state.started.set(id, item);
}

function applyBackgroundRow(state, row) {
  if (!row || typeof row !== 'object') return;
  const text = notificationText(row);
  if (text.startsWith('<task-notification>')) {
    const id = (/<task-id>([^<]*)<\/task-id>/.exec(text) || [])[1];
    const status = (/<status>([^<]*)<\/status>/.exec(text) || [])[1];
    if (id && status) endBackground(state, id.trim());
    return;
  }
  if (row.type === 'assistant' && row.message && Array.isArray(row.message.content)) {
    for (const part of row.message.content) {
      if (part && part.type === 'tool_use' && (part.name === 'TaskStop' || part.name === 'KillShell') && part.input) endBackground(state, part.input.task_id || part.input.shell_id);
    }
    return;
  }
  const result = row.type === 'user' ? row.toolUseResult : null;
  if (!result || typeof result !== 'object') return;
  const at = Date.parse(row.timestamp);
  if (typeof result.backgroundTaskId === 'string') {
    const command = 'stdout' in result || 'stderr' in result || 'interrupted' in result;
    startBackground(state, result.backgroundTaskId, { kind: command ? 'shell' : 'task', at });
  } else if (typeof result.taskId === 'string' && 'persistent' in result) {
    const timeoutMs = Number(result.timeoutMs);
    startBackground(state, result.taskId, { kind: 'monitor', at, persistent: result.persistent === true, timeoutMs: timeoutMs > 0 ? timeoutMs : 0 });
  } else if (typeof result.task_id === 'string' && 'task_type' in result) {
    endBackground(state, result.task_id); // the result of TaskStop
  }
}

function parseBackgroundLine(state, bytes) {
  if (SKIPPED_ROWS.some(prefix => bytes.length >= prefix.length && bytes.compare(prefix, 0, prefix.length, 0, prefix.length) === 0)) return false;
  if (!BACKGROUND_MARKERS.some(marker => bytes.includes(marker))) return false;
  let row;
  try { row = JSON.parse(bytes.toString('utf8')); } catch { return false; } // a partial line
  applyBackgroundRow(state, row);
  return true;
}

// Reads the rows of `file` from state.offset on into `state`; returns the state to count from (the state itself, or a copy with the unfinished last
// line applied when that line is already a whole row). A different file, or a shorter one, starts again from the beginning.
function readBackground(file, state) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) return state;
  if (state.ino !== stat.ino || stat.size < state.offset) Object.assign(state, newBackgroundState(), { ino: stat.ino });
  const fd = fs.openSync(file, 'r');
  let carry = Buffer.alloc(0);
  try {
    let position = state.offset;
    while (position < stat.size) {
      const chunk = Buffer.alloc(Math.min(BACKGROUND_CHUNK, stat.size - position));
      const read = fs.readSync(fd, chunk, 0, chunk.length, position);
      if (!read) break;
      position += read;
      const data = carry.length ? Buffer.concat([carry, chunk.subarray(0, read)]) : chunk.subarray(0, read);
      const base = position - data.length;
      let start = 0;
      for (let end = data.indexOf(10, start); end >= 0; end = data.indexOf(10, start)) {
        parseBackgroundLine(state, data.subarray(start, end));
        start = end + 1;
        state.offset = base + start;
      }
      carry = Buffer.from(data.subarray(start));
    }
  } finally { fs.closeSync(fd); }
  if (!carry.length) return state;
  const copy = { ino: state.ino, offset: state.offset, started: new Map(state.started), ended: new Set(state.ended) };
  parseBackgroundLine(copy, carry);
  return copy;
}

// The start of the Claude process that runs the caller (the hook runs inside it): the nearest ancestor of `pid` whose command is `claude`, from
// `ps -o ppid=,etime=,command=`; null when it cannot be told (no ps, no such ancestor). `exec` is for tests.
function claudeProcessStartedAt(pid = process.ppid, now = Date.now(), exec = (...args) => require('child_process').execFileSync('ps', args, { encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'] })) {
  try {
    let current = Number(pid);
    for (let depth = 0; depth < 8 && current > 1; depth += 1) {
      const line = String(exec('-o', 'ppid=,etime=,command=', '-p', String(current))).trim();
      const match = /^(\d+)\s+(?:(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+))\s+(.*)$/.exec(line);
      if (!match) return null;
      const [, parent, days, hours, minutes, seconds, command] = match;
      const [first, second = ''] = command.split(/\s+/);
      if (path.basename(first) === 'claude' || (/^node(js)?$/.test(path.basename(first)) && /claude-code/.test(second))) {
        return now - (((Number(days || 0) * 24 + Number(hours || 0)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
      }
      current = Number(parent);
    }
  } catch { /* no ps, or the process is gone */ }
  return null;
}

// What of the background work in `view` (a state of readBackground) still runs: { shells, monitors, tasks }. `processStartedAt`: a number or a function
// (called only when something needs it) for the start of the Claude process (claudeProcessStartedAt), null when unknown.
function countBackground(view, now = Date.now(), processStartedAt = null) {
  const out = { shells: 0, monitors: 0, tasks: 0 };
  let started;
  for (const item of view.started.values()) {
    const at = Number.isFinite(item.at) ? item.at : now;
    if (item.kind === 'monitor' && !item.persistent && item.timeoutMs && now > at + item.timeoutMs + MONITOR_GRACE_MS) continue;
    if (started === undefined) started = typeof processStartedAt === 'function' ? processStartedAt() : processStartedAt;
    if (Number.isFinite(started) ? at + PROCESS_SLACK_MS < started : now - at > BACKGROUND_STALE_MS) continue;
    out[item.kind === 'shell' ? 'shells' : item.kind === 'monitor' ? 'monitors' : 'tasks'] += 1;
  }
  return out;
}

// The background commands, tasks and monitors of the session transcript `file` that still run. `cache` (the server's) keeps what was read; the hook has none.
function runningBackgroundIn(file, { now = Date.now(), processStartedAt = null, cache = null } = {}) {
  const empty = { shells: 0, monitors: 0, tasks: 0 };
  try {
    let state = cache && cache.get(file);
    if (cache) { cache.delete(file); }
    state = state || newBackgroundState();
    const view = readBackground(file, state);
    if (cache) {
      cache.set(file, state);
      while (cache.size > BACKGROUND_CACHE_MAX) cache.delete(cache.keys().next().value);
    }
    return countBackground(view, now, processStartedAt);
  } catch { return empty; } // no transcript yet, or unreadable
}

const backgroundCache = new Map();

// Everything that still runs in a Claude session: { subagents, shells, monitors, tasks, total } (the sub-agents as runningSubagents counts them).
// `claudeAlive: false` (the terminal is back at the shell prompt, so the Claude process is gone and took its commands and monitors with it) leaves them out.
function runningBackground(dir, sessionId, home = os.homedir(), now = Date.now(), { claudeAlive = true } = {}) {
  const out = { subagents: 0, shells: 0, monitors: 0, tasks: 0, total: 0 };
  if (!dir || !SESSION_ID.test(String(sessionId || ''))) return out;
  out.subagents = runningSubagents(dir, sessionId, home, now);
  if (claudeAlive) {
    const projects = path.join(claudeHome({ home }), 'projects');
    for (const project of claudeProjectNames(dir)) {
      const file = path.join(projects, project, `${sessionId}.jsonl`);
      if (path.relative(projects, file).startsWith('..') || !fs.existsSync(file)) continue;
      Object.assign(out, runningBackgroundIn(file, { now, cache: backgroundCache }));
      break;
    }
  }
  out.total = out.subagents + out.shells + out.monitors + out.tasks;
  return out;
}

function listSessions(agent, dir, home = os.homedir(), limit = MAX_SESSIONS) {
  if (!isAgent(agent)) throw Object.assign(new Error('INVALID_AGENT'), { statusCode: 400 });
  if (!dir) return [];
  sessionFiles.begin();
  const rows = listClaude(dir, home);
  return rows.sort((a, b) => b.updated_at - a.updated_at).slice(0, limit);
}

// "A session from before the change is imported on resume" in docs/design/agent-homes.md: the one transcript of the same project folder and id is
// copied from the legacy home (~/.claude) into the managed home, so a resume continues it. Written beside the target and renamed (0600, in a folder
// created for it), so a reader never sees half a file; the legacy file is left where it is. The folders and the copy take the legacy file's owner:
// the CLI runs as the terminal user, while the service may run as root. Returns the managed file, or null when there is nothing to import (or the
// copy fails and no managed file exists).
function importLegacyClaudeSession(home, project, id) {
  const managed = path.resolve(claudeHome({ home }));
  if (managed === path.resolve(legacyClaudeHome({ home }))) return null;
  const source = path.join(legacyClaudeHome({ home }), 'projects', project, `${id}.jsonl`);
  let stat;
  try {
    stat = fs.lstatSync(source);
    if (!stat.isFile()) return null; // a symbolic link is not a session file
  } catch { return null; }
  const folder = path.join(managed, 'projects', project);
  const target = path.join(folder, `${id}.jsonl`);
  const temp = path.join(folder, `.${id}.${crypto.randomUUID()}.import`);
  try {
    prepareClaudeHome(folder, { user: { uid: stat.uid, gid: stat.gid } });
    fs.copyFileSync(source, temp, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temp, 0o600);
    try { fs.chownSync(temp, stat.uid, stat.gid); } catch { /* not root: the copy is ours already */ }
    fs.renameSync(temp, target);
    return target;
  } catch {
    try { fs.unlinkSync(temp); } catch { /* nothing was written */ }
    try { return fs.existsSync(target) ? target : null; } catch { return null; }
  }
}

// The file of a session of `agent` that ran in `dir`: Claude's transcript (by the project folder of `dir`); null when there is none (and for every other agent).
// `home`: the home of the user the CLI runs as. A Claude session that is only in the legacy home is imported here, so a resume continues it (importLegacyClaudeSession above).
function sessionFile(agent, dir, home = os.homedir(), id) {
  if (!SESSION_ID.test(String(id || ''))) return null;
  if (agent === 'claude') {
    if (!dir) return null;
    const projects = claudeProjectNames(dir);
    for (const project of projects) {
      const file = path.join(claudeHome({ home }), 'projects', project, `${id}.jsonl`);
      if (fs.existsSync(file)) return file;
    }
    for (const project of projects) {
      const imported = importLegacyClaudeSession(home, project, id);
      if (imported) return imported;
    }
    return null;
  }
  return null;
}

// The model flag a resume on Official needs after the session ran on a provider ("Resume on Official" in docs/design/agent-backends.md): '' (nothing) or
// ' --model <M>' for Claude (right after `--resume <id>`). Without it the CLI would send the provider's model name to Anthropic, which the transcript's own
// newest model says: the newest model of the transcript is not a `claude*` one -> `<M>` = the newest `claude*` model in the tail, else `default` (Claude
// Code's own default). `<M>` must pass MODEL_NAME, else it is not typed. `file`: the file of sessionFile() above, or null.
function officialModelFlag(agent, file) {
  if (!file) return '';
  try {
    if (agent === 'claude') {
      const info = claudeInfo(file, fs.statSync(file).size);
      if (!info.model || isClaudeModel(info.model)) return '';
      return ` --model ${info.claudeModel && MODEL_NAME.test(info.claudeModel) ? info.claudeModel : 'default'}`;
    }
  } catch { /* an unreadable file: no flag, as before */ }
  return '';
}

module.exports = { claudeProjectName, claudeProjectNames, newClaudeCommand, forkClaudeCommand, listSessions, startupCommand, isAgent, runningSubagents, runningSubagentsIn, SUBAGENT_STALE_MS, runningBackground, runningBackgroundIn, claudeProcessStartedAt, BACKGROUND_STALE_MS, MONITOR_GRACE_MS, backgroundCache, SESSION_ID, createFileCache, sessionFiles, officialModelFlag, sessionFile, claudeInfo, customTitleOf };
