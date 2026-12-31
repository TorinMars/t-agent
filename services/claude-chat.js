'use strict';
// The host of Claude chat sessions (docs/design/claude-chat.md): one Claude Agent SDK query in streaming-input mode per live chat session, its messages
// forwarded as events with sequence numbers, the page's input, interrupts and answers passed in. The page does the presentation.
//
// What it needs of the server is the `adapter` (routes/terminal.js chatAdapter; a fake in the tests):
//   row(taskId, terminalId)          the chat row { sessionId, title, workDir, backend, archived } or null
//   prepare(taskId, terminalId)      what a process of the session starts with (may throw, e.g. a missing API key): { sessionId, resume, cwd, env,
//                                    runAs, executable, settings, mcpServers, name, permissionMode, allowDangerouslySkipPermissions, model, effort, backend }
//   release(taskId, terminalId)      the process of the session ended (the T-Attention token of the start ends)
//   renameRow(taskId, terminalId, name) -> the title saved (optional): `/rename <name>` renames the row and is not sent to Claude
//   conversationCleared(taskId, terminalId, id) (optional)  `/clear` moved the row to a new conversation
//   setSessionId(taskId, terminalId, id), saveSettings(taskId, terminalId, { model, permission_mode, effort }), modeChanged(taskId, terminalId, mode) (optional)
//   historyFile(taskId, terminalId)  the transcript file, or null
//   busyElsewhere(taskId, terminalId, sessionId)  true when a Claude terminal runs this conversation now
//   saveQueue(taskId, id, items), loadQueue(taskId, id)   the messages that wait, kept over a restart (optional)
//   seenAt(taskId, id)               until when a page last showed the session, for the snapshot (optional; lib/chat-seen.js)
//   view(taskId, id)                 { file, sessionId, cut } what the conversation is read from: a fork without a file of its own reads its source up to
//                                    the fork (optional: else historyFile, uncut)
//   cutOf(taskId, id), saveCut(taskId, id, cut)   a rewind no message followed yet: { at, removed, count, files, sent? } (optional)
//   createFork(taskId, id, { from, at, title }), forkedFrom(taskId, id)   a fork's new row, and { terminal_id, title } of where it came from (optional)
//   decisions()                      the store of services/claude-chat-decisions.js (optional): without it, or with an SDK that has no in-process tools,
//                                    Claude gets no decision tools and the snapshot has no `decisions` ("claude-chat-decisions.md")
//   saveUsage(taskId, id, usage), savedUsage(taskId, id), saveCommands(workDir, commands), commandsFor(workDir), claudeHome()   (optional)
//   changed(), input(taskId, id), turnEnded(taskId, id), ended(taskId, id)   the activity feeds and listeners of routes/terminal.js
//   attention({ sessionId, state: 'waiting' | 'working' | 'review', request })   the session's T-Attention task
const crypto = require('crypto');
const childProcess = require('child_process');
const fs = require('fs');
const { createChatActivity } = require('../lib/chat-activity');
const { createEventLog } = require('../lib/chat-event-log');
const chatDecisions = require('../lib/chat-decisions');
const { lastMessageUuid } = require('../lib/claude-transcript');
const { readAttachments, contentOf, fileView } = require('../lib/chat-attachments');
const { createUsage, createTodos, createTasks, cleanProgress } = require('../lib/chat-progress');
const { readMonitorEvents } = require('../lib/chat-monitor-events');
const { describeCommands, withPlaces } = require('../lib/chat-commands');
const { renameCommand } = require('../lib/chat-command-places');
const { runInWorker } = require('../lib/chat-transcript-worker');
const { pictureSize, pictureType } = require('../lib/picture-size');
const { MAX_QUERY } = require('../lib/chat-search');
const path = require('path');
const { redactLine } = require('../lib/attention-run-log');
const claudeSdk = require('../lib/claude-sdk');
const chatShell = require('../lib/chat-shell');
const claudeSettings = require('../lib/claude-settings-files');
const { readBranch } = require('../lib/git-branch');

const { classifyUsageError, USAGE_SIGNED_OUT } = claudeSdk;
// The first Claude Code that takes these over stdin instead of its command line.
const SETTINGS_STDIN_VERSION = '2.1.327';
const MCP_STDIN_VERSION = '2.1.326';
const olderThan = (version, than) => Boolean(version) && version.localeCompare(than, 'en', { numeric: true }) < 0;

const IDLE_MS = 15 * 60 * 1000;
const DELTA_MS = 50;
const MAX_LIVE = 8;
const MAX_ENTRIES = 100;
const MAX_QUEUE = 50;
const MAX_SHELLS = 4; // `!` commands of one session that run at once
const MAX_TEXT = 200000;
const MAX_QUEUE_BYTES = 64 * 1024 * 1024;
const LEAF_AFTER_MS = 1500;
const EXIT_KILL_MS = 6000;
const EXIT_GIVE_UP_MS = 10000;
const TASK_OUTPUT_BYTES = 64 * 1024;
const TASK_OUTPUT_MS = 4000; // the longest wait for the output of a command that runs
const MONITOR_MS = 5000; // how often the last event of a running monitor is looked for
// Colours and other terminal codes in a command's output: it is shown as plain text.
const TERMINAL_CODES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[@-Z\\-_])/g;
const SEARCH_MS = 10000;
const MAX_SUGGESTION = 2000; // characters of a suggested next message
const EXPORT_MS = 30000;
const HISTORY_MS = 20000;
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
// The models offered before Claude Code has ever answered on this engine: the aliases of "Defaults for new Claude sessions". Haiku has no effort.
const FALLBACK_MODELS = [
  { id: 'fable', name: 'Fable', efforts: [...EFFORTS] },
  { id: 'opus', name: 'Opus', efforts: [...EFFORTS] }, { id: 'sonnet', name: 'Sonnet', efforts: [...EFFORTS] }, { id: 'haiku', name: 'Haiku', efforts: [] },
];
// The SDK's ModelInfo as the page gets it: `efforts` are the levels the model supports, none for a model without effort; `description` (one line)
// and `resolved` (the full id an alias stands for) only when Claude Code gives them.
const MAX_DESCRIPTION = 120;
const modelsOf = list => (Array.isArray(list) ? list : []).filter(model => model && model.value).map(model => {
  const description = typeof model.description === 'string' ? model.description.trim().slice(0, MAX_DESCRIPTION).trim() : '';
  return {
    id: model.value, name: model.displayName || model.value,
    efforts: !model.supportsEffort ? [] : Array.isArray(model.supportedEffortLevels) && model.supportedEffortLevels.length
      ? model.supportedEffortLevels.filter(level => EFFORTS.has(level)) : [...EFFORTS],
    ...(description ? { description } : {}),
    ...(typeof model.resolvedModel === 'string' && model.resolvedModel ? { resolved: model.resolvedModel } : {}),
  };
});
// What of `models`, the list of a provider session, a chat's choice stands for (lib/agent-backends.js).
const { providerChoice } = require('../lib/agent-backends');
const PRIORITIES = new Set(['next', 'later']);

const SIGNED_OUT_MESSAGE = 'Claude is not signed in on this computer. Type /login to sign in, then send the message again.';
const START_FAILED_MESSAGE = 'Claude could not start.';
const RESTARTED_MESSAGE = 'The server restarted.';
const REQUEST_LOST_MESSAGE = 'The request was lost with the restart. The turn was stopped.';
const STDERR_LINES = 6;
const STDERR_CHARS = 4000;
const STOPPED_MESSAGE = 'Claude stopped. The next message continues the session.';
const NOTHING_TO_MOVE_MESSAGE = 'No running step can go to the background. The message stays queued.';
const BUSY_REWIND_MESSAGE = 'Claude is working. Stop it or wait before you rewind.';
const EDIT_BACKGROUND_MESSAGE = 'Background tasks are running. Stop them or wait before you edit.';
const EDIT_QUEUED_MESSAGE = 'Messages are waiting in the queue. Take them back first, then edit.';
const EDIT_SLOW_MESSAGE = 'Claude did not stop in time. Try again.';
// How long an edit waits for the stopped turn to end.
const EDIT_STOP_MS = 15000;
const BUSY_FORK_MESSAGE = 'Claude is working. Stop it or wait before you fork.';
const REWINDING_MESSAGE = 'This session is being rewound.';
const NOT_THERE_MESSAGE = 'This message is not in the conversation any more.';
const REWIND_REASONS = {
  'mid-turn': ['CHAT_REWIND_MID_TURN', 'This message was added while Claude was working. Rewind to the message that started that turn.'],
  compacted: ['CHAT_REWIND_COMPACTED', 'The context was compacted after this message, so the conversation cannot go back to it.'],
};
const REWIND_MODES = new Set(['both', 'conversation', 'files']);
const MAX_PREVIEW_FILES = 200;

// How long a call of the main thread has run before "Send now" is offered, so that the button does not flash during a row of short calls.
const SEND_NOW_AFTER_MS = 2000;
// Appended to Claude Code's system prompt for chat processes only: the chat view shows referenced files, a terminal would show the Markdown as text
// ("Files shown in the chat" in docs/design/claude-chat.md).
const CHAT_FILES_PROMPT = "This conversation is shown in T-Agent's chat view, which displays files that you reference in your answer. To show the person a picture, write a Markdown image with the file's absolute path: ![short caption](/absolute/path/to/picture.png). To hand over a video, an audio file, a PDF or any other file, write a Markdown link with its absolute path: [name](/absolute/path/to/file.mp4). Pictures appear as thumbnails that open full screen; other files open in the viewer. Use this when seeing is clearer than a description, for example a screenshot of a result, a before and after pair, or a chart. The file must exist when the person looks at it, so do not point to a file you are about to delete, and do not show files that hold secrets. A link to a file inside a sentence stays a link that opens the file; one that stands by itself, as a paragraph or a list item of its own, is shown as a file. A path that contains spaces is written in angle brackets: [name](</path with spaces/file.pdf>) and ![caption](</path with spaces/picture.png>). A web address is not loaded until the person taps it.";
const fail = (code, statusCode, detail) => Object.assign(new Error(code), { code, statusCode, ...(detail ? { detail } : {}) });

// A short piece of an error for a person: no paths, addresses or long token-like strings.
function cleanMessage(error) {
  return String((error && error.message) || error || '').split('\n')[0]
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>').replace(/(^|[\s'"(=:])~?\/[^\s'")]+/g, '$1<path>')
    .replace(/[A-Za-z0-9_\-.=+]{32,}/g, '<x>').replace(/\s+/g, ' ').trim().slice(0, 200);
}

// The input of a query: a queue the SDK reads for as long as the process lives.
function createInput() {
  const items = [];
  let wake = null;
  let ended = false;
  const poke = () => { const run = wake; wake = null; if (run) run(); };
  return {
    push(message) { if (!ended) { items.push(message); poke(); } },
    end() { ended = true; poke(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (items.length) yield items.shift();
        if (ended) return;
        await new Promise(resolve => { wake = resolve; });
      }
    },
  };
}

// The last lines a process wrote to its stderr, bounded.
function createStderrTail() {
  let text = '';
  return {
    add(data) { text = (text + String(data)).slice(-STDERR_CHARS); },
    // For an event: without the values of the environment, paths, addresses and long token-like strings.
    lines(env = {}) {
      let clean = text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
      const values = Object.values(env).filter(value => typeof value === 'string' && value.length >= 6).sort((a, b) => b.length - a.length);
      for (const value of values) clean = clean.split(value).join('<env>');
      return clean.split(/\r?\n/).map(line => cleanMessage(line)).filter(Boolean).slice(-STDERR_LINES);
    },
  };
}

// The child is started here, so its end can be waited for (a switch to a terminal must not leave two writers). A root service runs it as the terminal
// user, as the shell of a terminal does (lib/terminal-user.js).
function spawnAs(user, spawn = childProcess.spawn, onStderr = () => {}, onChild = () => {}) {
  return options => {
    const child = spawn(options.command, options.args, { cwd: options.cwd, env: options.env, ...(user ? { uid: user.uid, gid: user.gid } : {}), stdio: ['pipe', 'pipe', 'pipe'], signal: options.signal });
    // Read all the time, so a program that writes much is never held back.
    child.stderr?.on('data', onStderr);
    onChild(child);
    return child;
  };
}

// The text, the attachments and the id of a message of the page, checked. `workDir`: where a file named by its path may lie.
function readMessage(body, workDir = null) {
  const given = body && typeof body === 'object' ? body : {};
  const id = typeof given.id === 'string' && MESSAGE_ID.test(given.id) ? given.id : null;
  const text = given.text === undefined || given.text === null ? '' : given.text;
  const priority = given.priority === undefined ? 'next' : given.priority;
  if (!id || typeof text !== 'string' || !PRIORITIES.has(priority)) throw fail('CHAT_MESSAGE_INVALID', 400);
  if (text.length > MAX_TEXT) throw fail('CHAT_MESSAGE_TOO_LARGE', 413);
  const { images, files } = readAttachments(given.images, given.files, workDir);
  if (!text.trim() && !images.length && !files.length) throw fail('CHAT_MESSAGE_INVALID', 400);
  return { id, text, images, files, priority };
}
// T-Agent's own continue prompts are not the person's messages.
const internal = item => item.source === 'restart' || item.source === 'switch';
const hasAttachments = item => !internal(item) && item.images.length + (item.files?.length || 0) > 0;
const bytesOf = item => [...item.images, ...(item.files || [])].reduce((total, part) => total + part.data.length, 0);
// The pictures of the messages sent last stay in memory for the page that shows them before the transcript has them; base64 characters, all sessions.
const RECENT_PICTURES = 32 * 1024 * 1024;
const RECENT_MESSAGES = 8;
const PICTURE_MS = 15000;

function createClaudeChatHost({
  adapter, loadSdk = () => claudeSdk.loadSdk(), programVersion = claudeSdk.programVersion, now = Date.now, timers = { setTimeout, clearTimeout }, maxLive = () => MAX_LIVE, idleMs = IDLE_MS, deltaMs = DELTA_MS,
  logLimits = {}, spawn = childProcess.spawn, log = console, monitorMs = MONITOR_MS, taskOutputMs = TASK_OUTPUT_MS, shell = chatShell.runShell,
}) {
  const entries = new Map(); // "task:terminal" -> entry
  let disposed = false;
  const recentPictures = new Map(); // "task:terminal message" -> images, the oldest first
  let recentSize = 0;
  const sizeOfImages = images => images.reduce((total, image) => total + image.data.length, 0);
  function keepPictures(entry, item) {
    if (!item.images.length) return;
    const key = `${entry.key} ${item.id}`;
    recentPictures.set(key, item.images);
    recentSize += sizeOfImages(item.images);
    while (recentPictures.size > RECENT_MESSAGES || (recentSize > RECENT_PICTURES && recentPictures.size > 1)) {
      const [oldest, images] = recentPictures.entries().next().value;
      recentPictures.delete(oldest);
      recentSize -= sizeOfImages(images);
    }
  }

  const keyOf = (taskId, terminalId) => `${Number(taskId)}:${terminalId}`;
  const later = (ms, run) => {
    const timer = timers.setTimeout(run, ms);
    if (timer && timer.unref) timer.unref();
    return timer;
  };
  const cancelTimer = timer => { if (timer) timers.clearTimeout(timer); };

  function entryFor(taskId, terminalId) {
    const key = keyOf(taskId, terminalId);
    let entry = entries.get(key);
    if (entry) return entry;
    entry = {
      key, taskId: Number(taskId), terminalId: String(terminalId), log: createEventLog({ now, ...logLimits }), listeners: new Set(), closers: new Set(),
      gen: 0, query: null, input: null, starting: false, launch: null, heard: false, signedOut: false,
      state: 'none', error: null, opened: false, turnStartedAt: null, turnActive: false, stateEvents: false,
      stderr: createStderrTail(), pending: new Map(), queue: [], sent: new Set(), renames: new Map(), sentQueue: '[]', calls: new Map(), sendNow: false, sendNowTimer: null, moving: null, background: new Map(), info: null, costBase: 0, resumable: false,
      records: new Set(), recycleTimer: null, delta: null, deltaTimer: null, messageIds: new Map(), lastActive: now(),
      shells: new Map(), quiet: 0, usage: null, todos: null, tasks: createTasks(now), commandInfo: { terminal: [], skills: [] }, commandList: null, child: null, leaf: null, leafTimer: null,
    };
    // Messages that still waited when the server stopped.
    for (const item of adapter.loadQueue?.(entry.taskId, entry.terminalId) || []) { entry.queue.push(item); entry.sent.add(item.id); }
    entry.sentQueue = JSON.stringify(queueView(entry));
    entry.tracker = createChatActivity(() => adapter.changed(), { now });
    entries.set(key, entry);
    // A server that runs for weeks keeps the logs of the sessions used last.
    if (entries.size > MAX_ENTRIES) {
      for (const [oldKey, old] of [...entries].sort((a, b) => a[1].lastActive - b[1].lastActive)) {
        if (entries.size <= MAX_ENTRIES) break;
        if (old !== entry && !old.query && !old.starting && !old.listeners.size && !old.queue.length) entries.delete(oldKey);
      }
    }
    return entry;
  }

  // ---- events ----
  const send = (entry, text) => { for (const listener of [...entry.listeners]) { try { listener(text); } catch { entry.listeners.delete(listener); } } };
  function flushDelta(entry) {
    cancelTimer(entry.deltaTimer);
    entry.deltaTimer = null;
    const delta = entry.delta;
    entry.delta = null;
    if (delta) send(entry, entry.log.append({ type: 'delta', ...delta }));
  }
  function emit(entry, event) {
    flushDelta(entry);
    send(entry, entry.log.append(event));
  }
  function addDelta(entry, delta) {
    const current = entry.delta;
    if (current && current.message_id === delta.message_id && current.index === delta.index && current.kind === delta.kind) { current.text += delta.text; return; }
    flushDelta(entry);
    entry.delta = delta;
    entry.deltaTimer = later(deltaMs, () => flushDelta(entry));
  }

  // ---- state ----
  function computeState(entry) {
    if (entry.pending.size) return 'waiting';
    if (entry.starting) return 'starting';
    if (entry.turnActive) return 'running';
    if (entry.query) return 'idle';
    return entry.state === 'stopped' || entry.state === 'error' || entry.state === 'none' ? entry.state : 'idle';
  }
  const stateEvent = entry => ({ type: 'state', state: entry.state, ...(entry.error ? { error: entry.error } : {}), ...(entry.turnStartedAt && entry.state !== 'starting' ? { turn_started_at: entry.turnStartedAt } : {}) });
  function setState(entry, forced = null, error = null) {
    const state = forced || computeState(entry);
    const ended = state === 'error' || state === 'stopped';
    if (ended) entry.opened = false;
    const next = ended ? error : null;
    const startedAt = entry.turnActive && state !== 'starting' ? entry.turnStartedAt : null;
    if (state === entry.state && JSON.stringify(next) === JSON.stringify(entry.error) && startedAt === entry.sentStartedAt) return;
    entry.state = state;
    entry.error = next;
    entry.sentStartedAt = startedAt;
    emit(entry, stateEvent(entry));
    adapter.changed();
  }

  // ---- info ----
  function blankInfo(entry, row, launch = null) {
    return {
      session_id: (launch && launch.sessionId) || (row && row.sessionId) || null, model: (launch && launch.model) || null,
      permission_mode: (launch && launch.permissionMode) || null, effort: (launch && launch.effort) || null,
      cwd: (launch && launch.cwd) || (row && row.workDir) || null, backend: (row && row.backend) || null, claude_code_version: null,
      commands: [], models: [], tools: [], mcp_servers: [], context: null, stop_task: true, cost_usd: 0,
    };
  }
  // The working folder's branch (lib/git-branch.js), when the chat starts and after each turn; no key where there never was one. A value that went
  // is sent as null: the page merges `info` events into what it has.
  function withBranch(info) {
    const branch = readBranch(info.cwd);
    return branch || info.branch ? { ...info, branch } : info;
  }
  // The suggested next message is for the box only until the next one goes.
  function dropSuggestion(entry) {
    if (!entry.info || !entry.info.suggestion) return;
    entry.info = { ...entry.info, suggestion: null };
    emit(entry, { type: 'info', info: shownInfo(entry) });
  }
  // The person closed the suggestion line: gone on every page. `text`: the one they saw, so that a newer one is left.
  function dismissSuggestion(taskId, terminalId, input = {}) {
    rowOf(taskId, terminalId);
    const entry = known(taskId, terminalId);
    if (entry && (typeof input.text !== 'string' || (entry.info && entry.info.suggestion === input.text))) dropSuggestion(entry);
    return { ok: true };
  }
  function setInfo(entry, patch) {
    const next = { ...entry.info, ...patch };
    // Plan mode has no suggested next message: an earlier one is not left standing.
    if (next.permission_mode === 'plan' && next.suggestion) next.suggestion = null;
    if (JSON.stringify(next) === JSON.stringify(entry.info)) return;
    entry.info = next;
    emit(entry, { type: 'info', info: shownInfo(entry) });
  }
  // Whether the mode "skip all confirmations" may be chosen now: a running process was started with the permission for it or not; before a start,
  // it is the rule for the next one (the adapter's).
  const mayBypass = entry => Boolean(entry.query || entry.starting ? entry.allowBypass : adapter.bypassAllowed && adapter.bypassAllowed(entry.taskId, entry.terminalId));
  // What a page is told about the session (`info`): the host's own, plus `allow_bypass`, worked out when it is sent.
  // Without a list of this process: what the last process of this backend said here, else (Official only) the aliases.
  // A session on a provider always lists the provider's own models (the person's configured ones), never what Claude Code answers.
  const knownModels = (backend, taskId) => adapter.modelsFor?.(backend, taskId) || (backend ? [] : FALLBACK_MODELS);
  const shownInfo = entry => ({ ...entry.info, models: entry.info.models.length && !entry.info.backend ? entry.info.models : knownModels(entry.info.backend, entry.taskId), allow_bypass: mayBypass(entry), ...historyInfo(entry) });
  // The rewind that can still be undone and where a fork came from; sent as null when there is none, since a page merges `info` events.
  const historyInfo = entry => {
    if (!adapter.cutOf) return {};
    const cut = adapter.cutOf(entry.taskId, entry.terminalId);
    const from = adapter.forkedFrom?.(entry.taskId, entry.terminalId) || null;
    return { rewound: cut && !cut.sent ? { count: cut.count, files: Boolean(cut.files), message_id: cut.removed } : null, forked_from: from };
  };
  const viewOf = (taskId, terminalId) => adapter.view?.(taskId, terminalId) || { file: adapter.historyFile(taskId, terminalId), sessionId: null, cut: null };
  const commandsOf = list => (Array.isArray(list) ? list : []).filter(item => item && item.name)
    .map(item => ({ name: String(item.name), description: String(item.description || ''), argument_hint: String(item.argumentHint || '') }));
  const chosen = entry => ({ model: entry.info.model, permission_mode: entry.info.permission_mode, effort: entry.info.effort });

  // Asks the query for something that is shown when it comes; a query without the method, or one that ends meanwhile, changes nothing. A request that
  // fails while its process runs leaves what is shown as it was, and is logged once per method.
  const failedAsks = new Set();
  function ask(entry, gen, method, apply) {
    const query = entry.query;
    if (!query || typeof query[method] !== 'function') return;
    Promise.resolve().then(() => query[method]()).then(result => { if (entry.gen === gen && entry.query === query) apply(result); }, error => {
      if (entry.gen !== gen || entry.query !== query || failedAsks.has(method)) return;
      failedAsks.add(method);
      log.warn(`[claude-chat] Claude Code did not answer ${method}: ${cleanMessage(error)}`);
    });
  }

  // ---- queue and turns ----
  // A finished `!` command waits in the queue like a message, but is not one: no chip, not kept over a restart, not returned to the box.
  const isShell = item => item.source === 'shell';
  const queueView = entry => entry.queue.filter(item => !isShell(item)).map(item => ({ id: item.id, text: item.text, images: item.images.length, priority: item.priority, ...(item.files?.length ? { files: fileView(item.files) } : {}) }));
  const queueEvent = entry => ({ type: 'queue', items: queueView(entry), send_now: entry.sendNow });
  function queueChanged(entry) {
    const text = JSON.stringify(queueView(entry));
    if (text === entry.sentQueue) return refreshSendNow(entry);
    entry.sentQueue = text;
    try { adapter.saveQueue?.(entry.taskId, entry.terminalId, entry.queue.filter(item => !isShell(item))); } catch (error) { log.warn(`[claude-chat] the waiting messages could not be kept: ${cleanMessage(error)}`); }
    entry.sendNow = offersSendNow(entry);
    emit(entry, queueEvent(entry));
  }

  // "Send now" ("Messages and the queue" in docs/design/claude-chat.md): a `next` message waits and each call the main thread is inside can go to the
  // background, which Claude Code says with a foreground task of it (`movable`). One of them has run for SEND_NOW_AFTER_MS; until then a timer asks again.
  function offersSendNow(entry) {
    cancelTimer(entry.sendNowTimer);
    entry.sendNowTimer = null;
    if (!entry.query || typeof entry.query.backgroundTasks !== 'function' || !entry.turnActive || entry.pending.size) return false;
    const calls = [...entry.calls.values()];
    if (!calls.length || !calls.every(call => call.movable) || !entry.queue.some(item => item.priority === 'next')) return false;
    const wait = Math.min(...calls.map(call => call.at)) + SEND_NOW_AFTER_MS - now();
    if (wait <= 0) return true;
    entry.sendNowTimer = later(wait, () => refreshSendNow(entry));
    return false;
  }
  // The pages are told when the offer alone changes.
  function refreshSendNow(entry) {
    const offered = offersSendNow(entry);
    if (offered === entry.sendNow) return;
    entry.sendNow = offered;
    emit(entry, queueEvent(entry));
  }
  // A shell call that drives the browser, with the words Claude gave it: what a browser question of this session says it is part of.
  function browserCommand(block) {
    const input = block.input || {};
    if (block.name !== 'Bash' || !/\btcli\b[\s\S]*?\bbrowser\b/.test(String(input.command || ''))) return {};
    return { browser: { after: block.id, intent: String(input.description || '') } };
  }
  function browserCall(taskId, terminalId) {
    const entry = entries.get(`${Number(taskId)}:${terminalId}`);
    if (!entry) return null;
    return [...entry.calls.values()].reverse().find(call => call.browser)?.browser || null;
  }
  // How the browser questions of the session ended ("Browser requests" in docs/design/claude-chat.md), sent again when it changes.
  const browserAnswersOf = entry => adapter.browserAnswers?.(entry.taskId, entry.terminalId) || [];
  function browserAnswersChanged() {
    for (const entry of entries.values()) {
      if (!entry.listeners.size) continue;
      const list = browserAnswersOf(entry);
      const text = JSON.stringify(list);
      if (text === entry.sentBrowser || (!entry.sentBrowser && !list.length)) continue;
      entry.sentBrowser = text;
      emit(entry, { type: 'browser_answers', browser_answers: list });
    }
  }
  // The main thread's calls that have started and have no result yet.
  function noteCalls(entry, message) {
    noteDecisionCalls(entry, message);
    if (message.parent_tool_use_id) return;
    const content = message.message && Array.isArray(message.message.content) ? message.message.content : [];
    for (const block of content) {
      if (message.type === 'assistant' && block && block.type === 'tool_use') entry.calls.set(block.id, { at: now(), movable: false, ...browserCommand(block) });
      else if (message.type === 'user' && block && block.type === 'tool_result') entry.calls.delete(block.tool_use_id);
    }
  }

  // What the turn does, for the server to continue it after a restart: 'running', 'waiting' or null; `final` when the person ended it.
  const note = (entry, state, final = false) => adapter.turn?.(entry.taskId, entry.terminalId, state, { final });

  function beginTurn(entry) {
    entry.answered = false;
    if (entry.turnActive) return;
    entry.interrupted = false;
    entry.stopAsked = false;
    dropSuggestion(entry);
    cancelTimer(entry.recycleTimer);
    entry.turnActive = true;
    entry.turnStartedAt = now();
    entry.lastActive = now();
    entry.tracker.report('start');
    note(entry, 'running');
  }
  // The main thread has had its result and only background tasks run. The SDK says 'idle' when they have ended too, so for the queue and for what
  // the page shows the turn is over at that result ("State" in docs/design/claude-chat.md).
  const onlyBackground = entry => entry.answered && entry.background.size > 0;
  function endTurn(entry, gen) {
    if (!entry.turnActive) return;
    entry.turnActive = false;
    entry.turnStartedAt = null;
    entry.calls.clear();
    entry.lastActive = now();
    entry.tracker.report('stop');
    note(entry, null);
    adapter.turnEnded(entry.taskId, entry.terminalId);
    const read = withBranch(entry.info);
    if (read.branch !== entry.info.branch) { entry.info = read; emit(entry, { type: 'info', info: shownInfo(entry) }); }
    ask(entry, gen, 'mcpServerStatus', list => setMcpStatus(entry, list));
    ask(entry, gen, 'getContextUsage', usage => {
      if (usage && Number.isFinite(usage.totalTokens) && Number.isFinite(usage.maxTokens)) { setInfo(entry, { context: { used: usage.totalTokens, total: usage.maxTokens } }); emitUsage(entry); }
    });
    setState(entry);
    noteLeaf(entry);
    writePendingName(entry.taskId, entry.terminalId);
    cancelTimer(entry.leafTimer);
    entry.leafTimer = later(LEAF_AFTER_MS, () => { if (!entry.turnActive) { noteLeaf(entry); writePendingName(entry.taskId, entry.terminalId); } });
    flushQueue(entry, 'idle');
    refreshSendNow(entry);
    armRecycle(entry);
  }

  // The newest message of the conversation's file as this process left it: a newer one later means something else wrote to the conversation (`/resume`
  // in a terminal), and the process no longer knows what was said.
  const leafOf = entry => lastMessageUuid(adapter.historyFile(entry.taskId, entry.terminalId));
  function noteLeaf(entry) { try { entry.leaf = leafOf(entry); } catch { entry.leaf = null; } }
  const stale = entry => {
    if (!entry.leaf || busy(entry)) return false;
    const newest = leafOf(entry);
    return Boolean(newest) && newest !== entry.leaf;
  };

  // A queued message goes to Claude: now it is read and part of the conversation.
  // The first message after a rewind: from here on the rewind cannot be undone. A rewind to before the first message is a new conversation now.
  function cutSent(entry) {
    const cut = adapter.cutOf?.(entry.taskId, entry.terminalId);
    if (!cut || cut.sent) return;
    if (entry.launch?.fresh) {
      adapter.setSessionId(entry.taskId, entry.terminalId, entry.launch.sessionId);
      adapter.saveCut(entry.taskId, entry.terminalId, null);
    } else adapter.saveCut(entry.taskId, entry.terminalId, { ...cut, sent: true });
    setInfo(entry, { rewound: null });
  }

  function deliver(entry, item) {
    cutSent(entry);
    if (isShell(item)) return deliverShell(entry, item);
    const content = contentOf(item);
    keepPictures(entry, item);
    emit(entry, { type: 'user', id: item.id, text: item.text, images: item.images.length, source: item.source, ...(item.images.length ? { pictures: item.images.map(image => pictureSize(image.data)) } : {}), ...(item.files?.length ? { files: fileView(item.files) } : {}) });
    entry.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, priority: item.priority, ...(UUID.test(item.id) ? { uuid: item.id } : {}) });
  }
  // A command and its output, as two messages of the conversation. Claude answers after it when `respondToBashCommands` says so; else it only reads it
  // with the next message (`shouldQuery: false`). The first one's id is the run's, so the history names the same row.
  function deliverShell(entry, item) {
    const [input, output] = chatShell.messagesOf(item.command, item.result);
    const message = (content, extra) => ({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, priority: item.priority, ...extra });
    entry.input.push(message(input, { shouldQuery: false, ...(UUID.test(item.id) ? { uuid: item.id } : {}) }));
    entry.input.push(message(output, item.respond ? {} : { shouldQuery: false }));
    const shell = entry.shells.get(item.id);
    if (shell) entry.shells.delete(item.id);
  }
  // 'idle' (no turn runs): all 'next' messages, else the first 'later' one. 'boundary' (a tool of the main thread just finished): the 'next' ones.
  function flushQueue(entry, when) {
    if (!entry.query || !entry.queue.length || entry.pending.size) return;
    if (when === 'idle' && entry.turnActive) return;
    let items = entry.queue.filter(item => item.priority === 'next');
    if (!items.length && when === 'idle') items = [entry.queue[0]];
    if (!items.length) return;
    entry.queue = entry.queue.filter(item => !items.includes(item));
    cancelTimer(entry.recycleTimer);
    queueChanged(entry);
    const talks = item => !isShell(item) || item.respond;
    // Appended messages each get a result with no turn of their own; counted so it does not end or start one.
    if (!entry.turnActive) entry.quiet += items.filter(isShell).reduce((total, item) => total + (item.respond ? 1 : 2), 0);
    if (items.some(talks)) beginTurn(entry);
    for (const item of items) deliver(entry, item);
    setState(entry);
    if (!entry.turnActive) armRecycle(entry);
  }

  // ---- the process ----
  const runningShells = entry => [...entry.shells.values()].filter(shell => shell.run).length;
  const stopShells = entry => { for (const shell of entry.shells.values()) shell.run?.stop(); };
  const busy = entry => entry.turnActive || entry.starting || entry.pending.size > 0 || entry.background.size > 0 || entry.queue.length > 0 || runningShells(entry) > 0;
  // While a monitor runs, the transcript is read every few seconds for the time of its last event (lib/chat-monitor-events.js).
  function watchMonitors(entry) {
    if (!entry.query || !entry.tasks.monitors().length) {
      cancelTimer(entry.monitorTimer);
      entry.monitorTimer = null;
      return;
    }
    if (entry.monitorTimer) return;
    entry.monitorTimer = later(monitorMs, () => {
      entry.monitorTimer = null;
      const file = adapter.historyFile(entry.taskId, entry.terminalId);
      if (file) {
        if (entry.monitorFile !== file) { entry.monitorFile = file; entry.monitorOffset = 0; }
        const { offset, events } = readMonitorEvents(file, entry.monitorOffset);
        entry.monitorOffset = offset;
        let changed = null;
        for (const [id, at] of events) changed = entry.tasks.event(id, at) || changed;
        if (changed) emit(entry, { type: 'tasks', tasks: entry.tasks.list() });
      }
      watchMonitors(entry);
    });
  }

  function armRecycle(entry) {
    cancelTimer(entry.recycleTimer);
    entry.recycleTimer = null;
    if (!entry.query || busy(entry)) return;
    entry.recycleTimer = later(idleMs, () => {
      entry.recycleTimer = null;
      if (entry.query && !busy(entry)) closeProcess(entry, 'idle');
    });
  }

  // Ends the process of an entry. `state` is what the page sees afterwards.
  function closeProcess(entry, state, error = null, { final = false } = {}) {
    const query = entry.query;
    const had = Boolean(query) || entry.starting;
    entry.gen += 1;
    entry.query = null;
    entry.starting = false;
    cancelTimer(entry.recycleTimer);
    entry.recycleTimer = null;
    flushDelta(entry);
    for (const id of [...entry.pending.keys()]) settle(entry, id, 'cancelled', { behavior: 'deny', message: 'The request was cancelled.' });
    if (entry.input) entry.input.end();
    entry.input = null;
    cancelTimer(entry.leafTimer);
    entry.leaf = null;
    const tasks = entry.tasks.ended();
    if (tasks) emit(entry, { type: 'tasks', tasks });
    watchMonitors(entry);
    if (query) { try { query.close(); } catch { /* ended already */ } }
    const cut = entry.turnActive;
    if (cut) entry.tracker.report('end');
    entry.turnActive = false;
    entry.turnStartedAt = null;
    entry.stopAsked = false;
    entry.stateEvents = false;
    entry.quiet = 0;
    entry.background = new Map();
    entry.calls.clear();
    refreshSendNow(entry);
    entry.messageIds = new Map();
    if (entry.info) entry.costBase = entry.info.cost_usd || 0;
    if (had) adapter.release(entry.taskId, entry.terminalId);
    if (cut) note(entry, null, final);
    setState(entry, state, error);
    adapter.changed();
  }

  // Makes room for one more process: the idle one used longest ago is closed; when none is idle, CHAT_LIMIT.
  function makeRoom(entry) {
    const live = [...entries.values()].filter(other => other !== entry && (other.query || other.starting));
    let excess = live.length + 1 - Math.max(1, Math.floor(Number(maxLive()) || MAX_LIVE));
    if (excess <= 0) return;
    const idle = live.filter(other => !busy(other)).sort((a, b) => a.lastActive - b.lastActive);
    if (idle.length < excess) throw fail('CHAT_LIMIT', 429);
    for (const other of idle) {
      if (excess-- <= 0) break;
      closeProcess(other, 'idle');
    }
  }

  function startFailed(entry, error) {
    const signedOut = entry.signedOut || classifyUsageError(error) === USAGE_SIGNED_OUT;
    const detail = detailOf(entry, error);
    log.warn(`[claude-chat] the session of terminal ${entry.terminalId} of task ${entry.taskId} did not start: ${detail}`);
    closeProcess(entry, 'error', signedOut ? { code: 'CHAT_SIGNED_OUT', message: SIGNED_OUT_MESSAGE }
      : { code: 'CHAT_START_FAILED', message: START_FAILED_MESSAGE, ...(detail ? { detail } : {}) });
  }

  // ---- decisions that wait for the person (docs/design/claude-chat-decisions.md) ----
  const decisions = adapter.decisions?.() || null;
  const decisionsChanged = entry => {
    emit(entry, { type: 'decisions', decisions: decisions.list(entry.taskId, entry.terminalId) });
    adapter.changed();
  };
  // The tools of one process.
  function decisionServer(entry, gen, sdk) {
    if (!decisions) return null;
    const own = () => { if (entry.gen !== gen || !adapter.row(entry.taskId, entry.terminalId)) throw chatDecisions.refuse('This chat session is gone.'); };
    return chatDecisions.createDecisionServer(sdk, require('zod'), {
      record(input, toolUseId) {
        own();
        const { decision, existed } = decisions.record(entry.taskId, entry.terminalId, input, toolUseId);
        if (existed) return `This question is open already as decision ${decision.id}. Go on working; do not wait for the answer.`;
        decisionsChanged(entry);
        return `Recorded as decision ${decision.id}. Go on working; do not wait for the answer.`;
      },
      close(input) {
        own();
        const { decision, changed } = decisions.close(entry.taskId, entry.terminalId, input);
        if (changed) { decisionsChanged(entry); return `Decision ${decision.id} is closed.`; }
        const chosen = decision.answer && (decision.answer.option === null ? decision.answer.text : decision.options[decision.answer.option].label);
        return `Decision ${decision.id} was ${decision.state} already${chosen ? `: ${chosen}` : ''}. Nothing changed.`;
      },
      list() {
        own();
        const open = decisions.openList(entry.taskId, entry.terminalId);
        if (!open.length) return 'No open decisions.';
        return JSON.stringify(open.map(({ id, question, options, recommended, going_with: going }) => ({
          id, question, options: options.map(option => option.label), recommended: options[recommended].label, ...(going === null ? {} : { going_with: options[going].label }),
        })));
      },
    });
  }
  // The call that recorded a decision, from the stream, where Claude Code did not name it to the tool.
  function noteDecisionCalls(entry, message) {
    const content = decisions && message.message && Array.isArray(message.message.content) ? message.message.content : [];
    for (const block of content) {
      if (message.type === 'assistant' && block?.type === 'tool_use' && block.name === chatDecisions.RECORD_TOOL) entry.records.add(block.id);
      else if (message.type === 'user' && block?.type === 'tool_result' && entry.records.delete(block.tool_use_id)) {
        const id = /d_[0-9a-f]{12}/.exec(JSON.stringify(block.content || ''))?.[0];
        if (id && decisions.link(entry.taskId, entry.terminalId, id, block.tool_use_id)) decisionsChanged(entry);
      }
    }
  }
  // Messages that were waiting and will not be sent: what they answered waits for the person again.
  function answersLost(entry, items) {
    if (decisions?.unanswer(entry.taskId, entry.terminalId, items.map(item => item.id))) decisionsChanged(entry);
  }

  function optionsOf(entry, launch, gen, version, server) {
    const mcpServers = server ? { ...launch.mcpServers, [chatDecisions.SERVER]: server } : launch.mcpServers;
    return {
      cwd: launch.cwd,
      env: { ...launch.env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
      ...(launch.executable ? { pathToClaudeCodeExecutable: launch.executable } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: server ? `${CHAT_FILES_PROMPT}\n\n${chatDecisions.PROMPT}` : CHAT_FILES_PROMPT },
      // Over stdin, so that neither is on a command line that others on the machine can read; only an older program gets them as flags.
      ...(launch.settings ? { settings: launch.settings, settingsDelivery: olderThan(version, SETTINGS_STDIN_VERSION) ? 'argv' : 'initialize' } : {}),
      ...(mcpServers ? { mcpServers } : {}),
      ...(launch.mcpServers ? { mcpServersDelivery: olderThan(version, MCP_STDIN_VERSION) ? 'argv' : 'initialize' } : {}),
      // T-Agent's own tools ask no permission question in any mode.
      ...(server ? { allowedTools: chatDecisions.TOOL_NAMES } : {}),
      includePartialMessages: true,
      // The page stops background tasks one at a time (`stopTask`), so Stop of a turn ends the turn only, as Esc does in the terminal. The input is a
      // stream that stays open, so a `stop_task` can always be delivered ("Stop of a turn and background tasks" in docs/design/claude-chat.md).
      perTaskStopAffordance: true,
      // A `prompt_suggestion` after a turn; the person's own setting and env var still switch it off ("Suggested next message" in docs/design/claude-chat.md).
      promptSuggestions: true,
      forwardSubagentText: true,
      thinking: { type: 'adaptive', display: 'summarized' },
      canUseTool: (toolName, input, options) => canUseTool(entry, gen, toolName, input, options),
      // A fork's first start copies its source up to the fork into its own id; a pending rewind resumes up to the entry it goes back to.
      ...(launch.fork ? { resume: launch.fork.from, forkSession: true, sessionId: launch.sessionId, resumeSessionAt: launch.fork.at }
        : launch.resume ? { resume: launch.sessionId, ...(launch.resumeAt ? { resumeSessionAt: launch.resumeAt } : {}) } : { sessionId: launch.sessionId }),
      // The files Claude edits are kept as they were before, so a rewind can put them back ("Rewind" in docs/design/claude-chat-history.md).
      enableFileCheckpointing: true,
      ...(launch.permissionMode ? { permissionMode: launch.permissionMode } : {}),
      ...(launch.allowDangerouslySkipPermissions ? { allowDangerouslySkipPermissions: true } : {}),
      ...(launch.model ? { model: launch.model } : {}),
      ...(launch.effort ? { effort: launch.effort } : {}),
      ...(launch.name ? { extraArgs: { name: launch.name } } : {}),
      stderr: data => entry.stderr.add(data),
      spawnClaudeCodeProcess: spawnAs(launch.runAs || null, spawn, data => entry.stderr.add(data), child => { entry.child = child; }),
    };
  }

  // The cleaned cause of a failure and the last lines the program wrote.
  function detailOf(entry, error) {
    return [error ? cleanMessage(error) : '', ...entry.stderr.lines(entry.launch ? entry.launch.env : {})].filter(Boolean).join(' | ').slice(0, 800);
  }

  async function start(entry, launch, gen) {
    let query;
    entry.stderr = createStderrTail();
    const input = createInput();
    try {
      const sdk = await loadSdk();
      // Without a program of this machine the SDK starts the one it ships with, which is new enough.
      const version = launch.executable && (launch.settings || launch.mcpServers) ? await programVersion(launch.executable, launch.runAs) : '';
      if (entry.gen !== gen) return;
      query = sdk.query({ prompt: input, options: optionsOf(entry, launch, gen, version, decisionServer(entry, gen, sdk)) });
    } catch (error) {
      if (entry.gen === gen) startFailed(entry, error);
      return;
    }
    entry.query = query;
    entry.input = input;
    entry.usage.processStarted();
    consume(entry, query, gen);
    ask(entry, gen, 'supportedCommands', commands => { entry.commandList = commands; setInfo(entry, { commands: commandsOf(commands) }); keepCommands(entry); });
    ask(entry, gen, 'supportedModels', list => {
      const models = modelsOf(list);
      // Claude Code lists its own aliases on a provider too.
      if (!models.length || entry.info.backend) return;
      try { adapter.saveModels?.(entry.info.backend, models); } catch (error) { log.warn(`[claude-chat] the model list could not be kept: ${cleanMessage(error)}`); }
      setInfo(entry, { models });
    });
    flushQueue(entry, 'idle');
    if (!entry.turnActive) { entry.starting = false; setState(entry); armRecycle(entry); }
  }

  async function consume(entry, query, gen) {
    let failure = null;
    try {
      for await (const message of query) {
        if (entry.gen !== gen) return;
        try { handle(entry, gen, message); } catch (error) { log.warn(`[claude-chat] a message of Claude could not be read: ${cleanMessage(error)}`); }
        if (entry.gen !== gen) return;
        refreshSendNow(entry);
      }
    } catch (error) { failure = error || new Error('failed'); }
    if (entry.gen !== gen) return;
    if (!entry.heard) return startFailed(entry, failure || new Error('Claude ended before it answered'));
    const signedOut = entry.signedOut || (failure && classifyUsageError(failure) === USAGE_SIGNED_OUT);
    const detail = detailOf(entry, failure);
    if (failure) log.warn(`[claude-chat] the session of terminal ${entry.terminalId} of task ${entry.taskId} stopped: ${detail}`);
    closeProcess(entry, 'stopped', signedOut ? { code: 'CHAT_SIGNED_OUT', message: SIGNED_OUT_MESSAGE }
      : { code: 'CHAT_STOPPED', message: STOPPED_MESSAGE, ...(detail ? { detail } : {}) });
  }

  function signedOutNow(entry) {
    closeProcess(entry, 'error', { code: 'CHAT_SIGNED_OUT', message: SIGNED_OUT_MESSAGE });
  }

  function handleStream(entry, message) {
    if (message.parent_tool_use_id) return;
    const event = message.event || {};
    beginTurn(entry);
    setState(entry);
    if (event.type === 'message_start') { entry.messageIds.set('', event.message && event.message.id); return; }
    if (event.type !== 'content_block_delta') return;
    const messageId = entry.messageIds.get('');
    const delta = event.delta || {};
    const kind = delta.type === 'text_delta' ? 'text' : delta.type === 'thinking_delta' ? 'thinking' : delta.type === 'input_json_delta' ? 'tool_input' : null;
    const text = kind === 'text' ? delta.text : kind === 'thinking' ? delta.thinking : delta.partial_json;
    if (messageId && kind && text) addDelta(entry, { message_id: messageId, index: event.index, kind, text, parent_tool_use_id: null });
  }

  function handle(entry, gen, message) {
    if (!message || typeof message !== 'object') return;
    entry.heard = true;
    entry.lastActive = now();
    if (entry.starting) entry.starting = false;
    if (message.type === 'stream_event') return handleStream(entry, message);

    if (message.type === 'prompt_suggestion') {
      const text = typeof message.suggestion === 'string' ? message.suggestion.trim().slice(0, MAX_SUGGESTION) : '';
      // It follows the turn's result, before or after the `idle` that ends the turn. Too late once the next turn runs or a message waits for it.
      if (text && (!entry.turnActive || entry.answered) && !entry.interrupted && !entry.queue.length) setInfo(entry, { suggestion: text });
      return;
    }

    if (message.type === 'conversation_reset') {
      const id = message.new_conversation_id;
      emit(entry, { type: 'sdk', message });
      if (typeof id === 'string' && UUID.test(id)) {
        const moved = id !== entry.info.session_id;
        adapter.setSessionId(entry.taskId, entry.terminalId, id);
        if (moved) adapter.conversationCleared?.(entry.taskId, entry.terminalId, id);
        entry.info = { ...entry.info, session_id: id, context: null };
        if (entry.info.suggestion) entry.info.suggestion = null;
        entry.usage.reset();
        entry.todos.reset();
        entry.tasks.reset();
        entry.resumable = false;
        flushDelta(entry);
        send(entry, entry.log.clear({ type: 'reset', reason: 'conversation_reset', session_id: id }));
        emit(entry, { type: 'info', info: shownInfo(entry) });
        emit(entry, stateEvent(entry));
        entry.calls.clear();
        entry.sendNow = offersSendNow(entry);
        if (entry.queue.length) emit(entry, queueEvent(entry));
      }
      return;
    }

    if (message.type === 'assistant' && message.message && message.message.id && !message.parent_tool_use_id) {
      flushDelta(entry);
      entry.log.dropDeltas(message.message.id);
    }
    // Claude Code does not say in a turn's result that the person stopped it: the page is told here ("Stop of a turn" in docs/design/claude-chat.md).
    const stopped = message.type === 'result' && entry.stopAsked && Boolean(message.is_error || message.subtype !== 'success');
    if (message.type === 'result') entry.stopAsked = false;
    emit(entry, { type: 'sdk', message: stopped ? { ...message, stopped_by_person: true } : message });
    const todos = entry.todos.read(message);
    if (todos) emit(entry, { type: 'todos', todos });

    switch (message.type) {
      case 'system':
        handleSystem(entry, gen, message);
        break;
      case 'assistant':
        entry.tasks.note(message);
        entry.resumable = true;
        if (message.error === 'authentication_failed' || message.error === 'oauth_org_not_allowed') entry.signedOut = true;
        if (!message.parent_tool_use_id) beginTurn(entry);
        noteCalls(entry, message);
        setState(entry);
        break;
      case 'user': {
        const content = message.message && message.message.content;
        noteCalls(entry, message);
        if (!message.parent_tool_use_id && Array.isArray(content) && content.some(block => block && block.type === 'tool_result')) flushQueue(entry, 'boundary');
        break;
      }
      case 'auth_status':
        if (message.error) signedOutNow(entry);
        break;
      case 'result': {
        // The message after a rewind is in the transcript now: the cut is over.
        if (adapter.cutOf?.(entry.taskId, entry.terminalId)?.sent) adapter.saveCut(entry.taskId, entry.terminalId, null);
        entry.resumable = true;
        entry.answered = true;
        entry.usage.result(message);
        setInfo(entry, { cost_usd: entry.usage.view().session.cost_usd || 0 });
        emitUsage(entry);
        // The answer to an appended `!` message: no turn ended.
        if (message.num_turns === 0 && entry.quiet > 0 && !message.is_error) { entry.quiet -= 1; break; }
        const failed = message.is_error || message.subtype !== 'success';
        const text = failed ? [message.result, ...(Array.isArray(message.errors) ? message.errors : [])].filter(Boolean).join(' ') : '';
        if (entry.signedOut || (failed && text && classifyUsageError(text) === USAGE_SIGNED_OUT)) return signedOutNow(entry);
        // With session state events the turn is over at 'idle', which follows, unless background tasks hold that back until they end.
        if (!entry.stateEvents || onlyBackground(entry)) endTurn(entry, gen);
        break;
      }
      default:
        break;
    }
  }

  function handleSystem(entry, gen, message) {
    const tasks = entry.tasks.read(message);
    if (tasks) { emit(entry, { type: 'tasks', tasks }); watchMonitors(entry); }
    switch (message.subtype) {
      case 'task_started': {
        const call = message.is_backgrounded === false && entry.calls.get(message.tool_use_id);
        if (call) call.movable = true;
        break;
      }
      case 'init': {
        entry.resumable = true;
        const commands = Array.isArray(message.slash_commands) && !entry.info.commands.length
          ? message.slash_commands.map(name => ({ name: String(name), description: '', argument_hint: '' })) : entry.info.commands;
        if (typeof message.session_id === 'string' && UUID.test(message.session_id) && message.session_id !== entry.info.session_id) {
          adapter.setSessionId(entry.taskId, entry.terminalId, message.session_id);
        }
        setInfo(entry, {
          session_id: message.session_id || entry.info.session_id, model: message.model || entry.info.model,
          permission_mode: message.permissionMode || entry.info.permission_mode, effort: message.effort || entry.info.effort,
          cwd: message.cwd || entry.info.cwd, claude_code_version: message.claude_code_version || null, commands,
          tools: Array.isArray(message.tools) ? message.tools : [],
          mcp_servers: (Array.isArray(message.mcp_servers) ? message.mcp_servers : []).map(server => ({ name: server.name, status: server.status })),
        });
        entry.commandInfo = { terminal: message.terminal_slash_commands || [], skills: message.skills || [] };
        if (!entry.commandList) entry.commandList = message.slash_commands || [];
        keepCommands(entry);
        setState(entry);
        break;
      }
      case 'session_state_changed':
        entry.stateEvents = true;
        if (message.state === 'running') { if (!onlyBackground(entry) && !(entry.quiet > 0 && !entry.turnActive)) beginTurn(entry); setState(entry); } else if (message.state === 'idle') { entry.quiet = 0; endTurn(entry, gen); }
        break;
      case 'status':
        if (message.permissionMode && message.permissionMode !== entry.info.permission_mode) {
          setInfo(entry, { permission_mode: message.permissionMode });
          adapter.saveSettings(entry.taskId, entry.terminalId, chosen(entry));
          modeChanged(entry);
        }
        break;
      case 'commands_changed':
        entry.commandList = message.commands;
        setInfo(entry, { commands: commandsOf(message.commands) });
        keepCommands(entry);
        break;
      case 'background_tasks_changed':
        entry.background = new Map((Array.isArray(message.tasks) ? message.tasks : []).map(task => [task.task_id, task.task_type]));
        adapter.changed();
        armRecycle(entry);
        break;
      default:
        break;
    }
  }

  // ---- requests ----
  function settle(entry, id, outcome, result) {
    const pending = entry.pending.get(id);
    if (!pending) return;
    entry.pending.delete(id);
    if (pending.signal) pending.signal.removeEventListener('abort', pending.onAbort);
    emit(entry, { type: 'request_resolved', id, outcome });
    refreshSendNow(entry);
    pending.resolve(result);
    if (entry.pending.size) return;
    if (entry.turnActive) { entry.tracker.report('start'); note(entry, 'running'); }
    else if (entry.query) { entry.tracker.report('stop'); note(entry, null); }
    adapter.attention({ sessionId: entry.info.session_id, state: outcome === 'cancelled' ? 'review' : 'working', request: pending.request });
    // With no turn running, no tool result and no end of a turn would take what waited for the answer.
    flushQueue(entry, 'idle');
  }

  function canUseTool(entry, gen, toolName, input, options = {}) {
    if (entry.gen !== gen) return Promise.resolve({ behavior: 'deny', message: 'The session ended.' });
    if (decisions && chatDecisions.TOOL_NAMES.includes(toolName)) return Promise.resolve({ behavior: 'allow', updatedInput: input || {} });
    const kind = toolName === 'AskUserQuestion' ? 'question' : toolName === 'ExitPlanMode' ? 'plan' : 'permission';
    const request = {
      id: crypto.randomUUID(), kind, tool_name: toolName, tool_use_id: options.toolUseID || null, input: input || {},
      suggestions: options.suppressAlwaysAllowRule ? [] : (options.suggestions || []), reason: options.decisionReason || options.title || null,
      blocked_path: options.blockedPath || null, agent_id: options.agentID || null, created_at: now(),
    };
    return new Promise(resolve => {
      const pending = { request, resolve, signal: options.signal || null, onAbort: null };
      entry.pending.set(request.id, pending);
      cancelTimer(entry.recycleTimer);
      // A background sub-agent that asks after the main thread has finished starts no turn: no result of the main thread would end it.
      if (!(request.agent_id && onlyBackground(entry))) beginTurn(entry);
      emit(entry, { type: 'request', request });
      refreshSendNow(entry);
      setState(entry);
      note(entry, 'waiting');
      entry.tracker.report('attention', { kind: kind === 'question' ? 'select' : 'accept', tool: kind !== 'permission' });
      // The PreToolUse hooks of rules/claude/settings.json report a question and a plan to T-Attention themselves.
      if (kind === 'permission') adapter.attention({ sessionId: entry.info.session_id, state: 'waiting', request });
      if (pending.signal) {
        pending.onAbort = () => { settle(entry, request.id, 'cancelled', { behavior: 'deny', message: 'The request was cancelled.' }); setState(entry); };
        if (pending.signal.aborted) pending.onAbort();
        else pending.signal.addEventListener('abort', pending.onAbort, { once: true });
      }
    });
  }

  function answerOf(request, body) {
    const given = body && typeof body === 'object' ? body : {};
    const { decision, remember = 'no', message, answers, mode_after: modeAfter } = given;
    if (!['allow', 'deny'].includes(decision) || !['no', 'session', 'project'].includes(remember)
      || (message !== undefined && (typeof message !== 'string' || message.length > MAX_TEXT))
      || (modeAfter !== undefined && modeAfter !== null && !['default', 'acceptEdits'].includes(modeAfter))) throw fail('INVALID_REQUEST_ANSWER', 400);
    if (decision === 'deny') return { outcome: 'denied', result: { behavior: 'deny', message: (message && message.trim()) || 'The person declined this.' } };
    if (request.kind === 'question') {
      if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw fail('INVALID_REQUEST_ANSWER', 400);
      const clean = {};
      for (const [question, value] of Object.entries(answers)) {
        const list = Array.isArray(value) ? value : [value];
        if (!list.every(item => typeof item === 'string')) throw fail('INVALID_REQUEST_ANSWER', 400);
        clean[question] = list.join(', '); // Claude Code takes one string: several choices are separated by commas
      }
      return { outcome: 'answered', result: { behavior: 'allow', updatedInput: { ...request.input, answers: clean } } };
    }
    const updates = [];
    if (request.kind === 'plan' && modeAfter) updates.push({ type: 'setMode', mode: modeAfter, destination: 'session' });
    if (request.kind === 'permission' && remember !== 'no') {
      const destination = remember === 'project' ? 'localSettings' : 'session';
      // A change of the mode is never written into the project's files.
      for (const suggestion of request.suggestions) updates.push({ ...suggestion, destination: suggestion.type === 'setMode' ? 'session' : destination });
    }
    return { outcome: 'allowed', modeAfter: request.kind === 'plan' ? modeAfter : null, result: { behavior: 'allow', updatedInput: request.input, ...(updates.length ? { updatedPermissions: updates } : {}) } };
  }

  // ---- what the routes and routes/terminal.js call ----
  const rowOf = (taskId, terminalId) => {
    const row = adapter.row(Number(taskId), String(terminalId));
    if (!row) throw fail('CHAT_NOT_CHAT', 409);
    return row;
  };
  const known = (taskId, terminalId) => entries.get(keyOf(taskId, terminalId)) || null;

  function ensureInfo(entry, row) {
    if (!entry.info) entry.info = withBranch({ ...blankInfo(entry, row), ...(row.settings || {}) });
    if (!entry.usage) entry.usage = createUsage(adapter.savedUsage?.(entry.taskId, entry.terminalId));
    if (!entry.todos) {
      entry.todos = createTodos();
      loadTodos(entry);
    }
    return entry.info;
  }

  // The list of a conversation that already exists comes from its file, read off the main thread; an event tells when it is there.
  function loadTodos(entry) {
    const { file, cut } = viewOf(entry.taskId, entry.terminalId);
    if (!file) return;
    const todos = entry.todos;
    todos.hold();
    runInWorker('todos', file, cut ? { cut } : {}, HISTORY_MS).then(saved => {
      if (!disposed && entry.todos === todos && todos.seed(saved)) emit(entry, { type: 'todos', todos: todos.list() });
    }).catch(error => log.warn(`[claude-chat] the to-do list could not be read: ${cleanMessage(error)}`));
  }

  const usageView = entry => {
    const context = entry.info.context;
    return { context: context ? { ...context, percent: context.total > 0 ? Math.round(context.used / context.total * 100) : null } : null, ...entry.usage.view() };
  };
  function emitUsage(entry) {
    adapter.saveUsage?.(entry.taskId, entry.terminalId, entry.usage.view());
    emit(entry, { type: 'usage', usage: usageView(entry) });
  }

  const described = entry => describeCommands(entry.commandList, entry.commandInfo, { workDir: entry.info.cwd, claudeHome: adapter.claudeHome?.() });
  function keepCommands(entry) {
    try { adapter.saveCommands?.(entry.info.cwd, described(entry)); } catch (error) { log.warn(`[claude-chat] the command list could not be kept: ${cleanMessage(error)}`); }
  }
  // What this session offers; before Claude has run in it, what was last seen in its folder (no process is started for it).
  function commands(taskId, terminalId) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    if (entry.commandList && entry.commandList.length) return { commands: withPlaces(described(entry)), known: 'session' };
    const kept = adapter.commandsFor?.(entry.info.cwd || row.workDir) || { commands: [], known: 'none' };
    return { ...kept, commands: withPlaces(kept.commands) };
  }

  const transcript = (taskId, terminalId) => {
    const row = rowOf(taskId, terminalId);
    return { row, ...viewOf(Number(taskId), String(terminalId)) };
  };
  // Picture `index` of the person's message `messageId`: of one that waits or was just sent from memory, else from the transcript
  // -> { type, body }. Only the types a message may carry, by their signature.
  async function picture(taskId, terminalId, messageId, index) {
    const { file } = transcript(taskId, terminalId);
    const missing = () => fail('CHAT_PICTURE_NOT_FOUND', 404);
    if (!MESSAGE_ID.test(String(messageId)) || !/^\d{1,2}$/.test(String(index))) throw missing();
    const at = Number(index);
    const entry = known(taskId, terminalId);
    const waiting = entry?.queue.find(item => item.id === messageId && !internal(item))?.images || recentPictures.get(`${keyOf(taskId, terminalId)} ${messageId}`);
    const found = waiting ? waiting[at] : file ? await runInWorker('picture', file, { id: String(messageId), index: at }, PICTURE_MS) : null;
    if (!found) throw missing();
    const body = Buffer.from(found.data, 'base64');
    const type = pictureType(body);
    if (!type) throw missing();
    return { type, body };
  }
  async function search(taskId, terminalId, { q, limit, before = null, kind = null } = {}) {
    const { file, cut } = transcript(taskId, terminalId);
    if (typeof q !== 'string' || !q.trim() || q.length > MAX_QUERY) throw fail('CHAT_SEARCH_INVALID', 400);
    return file ? runInWorker('search', file, { q, limit, before, ...(kind ? { kind } : {}), ...(cut ? { cut } : {}) }, SEARCH_MS) : { matches: [], next: null };
  }
  async function exportAs(taskId, terminalId, { format = 'md', thinking = false } = {}) {
    const { row, file, cut } = transcript(taskId, terminalId);
    if (!['md', 'json'].includes(format)) throw fail('CHAT_EXPORT_INVALID', 400);
    const title = row.title || 'Chat session';
    const body = await runInWorker('export', file, { format, title, sessionId: row.sessionId, thinking, ...(cut ? { cut } : {}) }, EXPORT_MS);
    const name = title.replace(/[^\p{L}\p{N}._ -]+/gu, '_').replace(/^[. ]+/, '').slice(0, 80).trim() || 'conversation';
    return { body, filename: `${name}.${format}`, type: format === 'md' ? 'text/markdown; charset=utf-8' : 'application/json; charset=utf-8' };
  }

  // Stops one running sub-agent or background command (the SDK's `stop_task`); its `task_notification` then says it stopped.
  async function stopTask(taskId, terminalId, id) {
    rowOf(taskId, terminalId);
    const entry = known(taskId, terminalId);
    const task = entry?.tasks.list().find(item => item.id === id);
    if (!task) throw fail('CHAT_TASK_NOT_FOUND', 404, 'The task is not there any more');
    if (!entry.query || !['running', 'pending', 'paused'].includes(task.status)) throw fail('CHAT_TASK_NOT_RUNNING', 409, 'The task has ended already');
    if (typeof entry.query.stopTask !== 'function') throw fail('CHAT_TASK_NOT_STOPPABLE', 409, 'This task cannot be stopped');
    adapter.input(entry.taskId, entry.terminalId);
    try { await entry.query.stopTask(id); } catch (error) {
      log.warn(`[claude-chat] stop task failed: ${cleanMessage(error)}`);
      throw fail('CHAT_TASK_NOT_STOPPABLE', 409, 'This task cannot be stopped');
    }
    return { ok: true };
  }

  const plainTail = text => text.replace(TERMINAL_CODES, '').split('\n').map(redactLine).join('\n');

  // The end of what a command that still runs has written, from Claude Code itself (the SDK's `get_task_output`: its last 8 KiB, no file path needed).
  // An older program refuses it or says nothing: then there is no output, as before.
  async function runningOutput(query, id) {
    let timer;
    try {
      const answer = await Promise.race([query.getTaskOutput(id), new Promise((resolve, reject) => { timer = later(taskOutputMs, () => reject(new Error('no answer'))); })]);
      return { id, output: plainTail(String((answer && answer.output) || '')), truncated: Boolean(answer && answer.truncated) };
    } catch {
      throw fail('CHAT_TASK_NOT_FOUND', 404);
    } finally {
      cancelTimer(timer);
    }
  }

  // The last part of the output of a background task, secrets masked: of a command that runs, a promise (`runningOutput`); of an ended one, the end of
  // the file Claude Code reported for it.
  function taskOutput(taskId, terminalId, id) {
    rowOf(taskId, terminalId);
    const entry = known(taskId, terminalId);
    const task = entry && entry.tasks.list().find(item => item.id === id);
    if (task && task.status === 'running' && !/agent|workflow/i.test(task.type || '') && typeof entry.query?.getTaskOutput === 'function') return runningOutput(entry.query, id);
    const file = entry?.tasks.output(id);
    if (!file) throw fail('CHAT_TASK_NOT_FOUND', 404);
    let descriptor;
    try {
      descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
      const stat = fs.fstatSync(descriptor);
      if (!stat.isFile()) throw new Error('not a file');
      const size = Math.min(stat.size, TASK_OUTPUT_BYTES);
      const buffer = Buffer.alloc(size);
      fs.readSync(descriptor, buffer, 0, size, stat.size - size);
      return { id, output: plainTail(buffer.toString('utf8')), truncated: stat.size > size };
    } catch {
      throw fail('CHAT_TASK_NOT_FOUND', 404);
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
    }
  }

  // What a background command of this session says of its progress (routes/tcli-progress.js): kept on its task, which the SDK's own id names.
  // -> false when this server has no such chat.
  function taskProgress(taskId, terminalId, id, body) {
    const entry = known(taskId, terminalId);
    const progress = cleanProgress(body, text => redactLine(text));
    if (!entry || !progress || typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return false;
    const tasks = entry.tasks.progress(id, progress);
    if (tasks) emit(entry, { type: 'tasks', tasks });
    return true;
  }

  function snapshot(taskId, terminalId) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    flushDelta(entry);
    return {
      ui: 'chat', pictures: true, session_id: entry.info.session_id || row.sessionId, live: Boolean(entry.query || entry.starting), state: entry.state,
      ...(entry.error ? { error: entry.error } : {}), ...(entry.turnStartedAt ? { turn_started_at: entry.turnStartedAt } : {}),
      info: shownInfo(entry), pending: [...entry.pending.values()].map(item => item.request), queue: queueView(entry), send_now: entry.sendNow,
      usage: usageView(entry), todos: entry.todos.list(), tasks: entry.tasks.list(),
      ...(decisions ? { decisions: decisions.list(entry.taskId, entry.terminalId) } : {}),
      ...(adapter.browserAnswers ? { browser_answers: browserAnswersOf(entry) } : {}),
      seen_at: adapter.seenAt?.(entry.taskId, entry.terminalId) ?? null,
      ...(entry.shells.size ? { shells: [...entry.shells.values()].map(shell => shell.view) } : {}),
      first_seq: entry.log.firstSeq(), last_seq: entry.log.lastSeq(),
    };
  }

  // ---- control requests without a message ("MCP servers" in docs/design/claude-chat-commands.md) ----
  // The session's process, for a request that needs no message: started when there is none.
  async function running(taskId, terminalId) {
    const row = rowOf(taskId, terminalId);
    if (disposed) throw fail('CHAT_START_FAILED', 503);
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    if (adapter.switching?.(Number(taskId), String(terminalId))) throw fail('CHAT_SWITCHING', 409, 'This session is being switched.');
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    if (entry.query && !busy(entry) && (stale(entry) || adapter.busyElsewhere(entry.taskId, entry.terminalId, row.sessionId))) closeProcess(entry, 'idle');
    if (!entry.query && !entry.starting) begin(entry, prepareStart(entry, row));
    await entry.ready;
    if (!entry.query) throw fail('CHAT_START_FAILED', 503);
    entry.lastActive = now();
    armRecycle(entry);
    return entry;
  }
  // Never the server's configuration (it may hold secrets), only its name, state, origin and tool names.
  const shownError = error => redactLine(cleanMessage(error)).slice(0, 300);
  async function mcpCall(entry, method, ...args) {
    const query = entry.query;
    if (!query || typeof query[method] !== 'function') throw fail('CHAT_MCP_UNSUPPORTED', 501, 'This Claude Code version cannot do that here.');
    try { return await query[method](...args); } catch (error) { throw fail('CHAT_MCP_FAILED', 502, shownError(error)); }
  }
  const listedMcp = list => (Array.isArray(list) ? list : []).filter(server => server && server.name && server.name !== chatDecisions.SERVER);
  function setMcpStatus(entry, list) {
    const servers = listedMcp(list).map(server => ({ name: server.name, status: server.status }));
    if (JSON.stringify(servers) !== JSON.stringify(entry.info.mcp_servers)) setInfo(entry, { mcp_servers: servers });
  }
  async function mcpView(entry) {
    const list = await mcpCall(entry, 'mcpServerStatus');
    setMcpStatus(entry, list);
    return {
      servers: listedMcp(list).map(server => ({
        name: String(server.name), status: String(server.status || ''),
        from: entry.launch?.mcpServers?.[server.name] ? 'tagent' : String(server.scope || server.source || ''),
        transport: String(server.transport || server.config?.type || (server.config?.command ? 'stdio' : '')),
        tools: (Array.isArray(server.tools) ? server.tools : []).map(tool => String(tool.name || tool)).slice(0, 100),
        ...(server.error ? { error: shownError(server.error) } : {}),
      })),
    };
  }
  async function mcpList(taskId, terminalId) { return mcpView(await running(taskId, terminalId)); }
  // `action`: reconnect, toggle { enabled }, signin -> { url } or { done }, callback { url }.
  async function mcpDo(taskId, terminalId, name, action, body = {}) {
    if (typeof name !== 'string' || !name || name.length > 200 || name === chatDecisions.SERVER) throw fail('CHAT_MCP_INVALID', 400);
    if (action === 'toggle' && typeof body.enabled !== 'boolean') throw fail('CHAT_MCP_INVALID', 400);
    if (action === 'callback' && (typeof body.url !== 'string' || body.url.length > 4000 || !/^https?:\/\//i.test(body.url.trim()))) throw fail('CHAT_MCP_INVALID', 400, 'Paste the whole address, starting with http.');
    const entry = await running(taskId, terminalId);
    adapter.input(entry.taskId, entry.terminalId);
    if (action === 'reconnect') await mcpCall(entry, 'reconnectMcpServer', name);
    else if (action === 'toggle') await mcpCall(entry, 'toggleMcpServer', name, body.enabled);
    else if (action === 'signin') {
      const answer = await mcpCall(entry, 'mcpAuthenticate', name);
      if (answer && answer.requiresUserAction === false) return { done: true, ...(await mcpView(entry)) };
      if (!answer || !/^https?:\/\//i.test(answer.authUrl || '')) throw fail('CHAT_MCP_FAILED', 502, 'No sign-in page was offered.');
      return { url: answer.authUrl };
    } else if (action === 'callback') await mcpCall(entry, 'mcpSubmitOAuthCallbackUrl', name, body.url.trim());
    else throw fail('CHAT_MCP_INVALID', 400);
    return mcpView(entry);
  }

  // ---- the screens of commands ("Command screens" in docs/design/claude-chat-commands.md) ----
  const claudeDirOf = entry => entry.launch.env.CLAUDE_CONFIG_DIR || path.join(entry.launch.env.HOME || '', '.claude');
  const cwdOf = entry => entry.info.cwd || entry.launch.cwd;
  const screenFail = error => fail('CHAT_SCREEN_FAILED', 502, shownError(error));
  // Control requests Claude Code answers to its own screens; some are not in the SDK's types, so a version without one is told as that.
  async function control(entry, subtype) {
    const query = entry.query;
    if (!query || typeof query.request !== 'function') throw fail('CHAT_SCREEN_UNSUPPORTED', 501, 'This Claude Code version cannot show this here.');
    try { return (await query.request({ subtype })).response || {}; } catch (error) { throw screenFail(error); }
  }
  const settingOf = (entry, key) => claudeSettings.setting(claudeDirOf(entry), cwdOf(entry), key);
  const CONFIG = { autoCompactEnabled: true, alwaysThinkingEnabled: true, respondToBashCommands: true, fileCheckpointingEnabled: true, awaySummaryEnabled: false };
  const OUTPUT_STYLES = ['default', 'Proactive', 'Concise', 'Explanatory', 'Learning'];
  const SKIPPED_STATUS = /^(session[ _-]?(id|kind)|peer[ _-]?address)$/i;

  async function permissionsView(entry) {
    const state = (await control(entry, 'list_permission_rules')).state || {};
    const local = claudeSettings.read(claudeSettings.filesOf(null, cwdOf(entry)).local)?.permissions || {};
    const others = (Array.isArray(state.rules) ? state.rules : []).filter(rule => rule.source !== 'localSettings')
      .map(rule => ({ behavior: rule.behavior, source: String(rule.source || ''), rule: String(rule.rule) }));
    // "Only me" is read from the file itself: a change shows at once, before the program has read it again.
    const mine = claudeSettings.BEHAVIORS.flatMap(behavior => (Array.isArray(local[behavior]) ? local[behavior] : []).map(rule => ({ behavior, source: 'localSettings', rule: String(rule) })));
    return { rules: [...others, ...mine] };
  }
  async function hooksView(entry) {
    const listing = await control(entry, 'get_hooks_listing');
    return { hooks: (Array.isArray(listing.hooks) ? listing.hooks : []).map(hook => ({ event: String(hook.event), matcher: String(hook.matcher || ''), source: String(hook.source || ''), text: redactLine(String(hook.displayText || hook.commandText || hook.type || '')).slice(0, 500) })) };
  }
  async function memoryView(entry) {
    const dialog = await control(entry, 'get_memory_dialog');
    const folder = (dialog.folders || []).find(item => item.kind === 'auto')?.path || '';
    let notes = 0;
    try { notes = folder ? fs.readdirSync(folder).filter(name => name.endsWith('.md') && name !== 'MEMORY.md').length : 0; } catch { /* no notes yet */ }
    const chosen = settingOf(entry, 'autoMemoryEnabled');
    return {
      files: (dialog.files || []).map(file => ({ kind: String(file.kind), name: path.basename(String(file.path)), path: String(file.path), exists: Boolean(file.exists) })),
      auto: { enabled: typeof chosen === 'boolean' ? chosen : Boolean(dialog.auto_memory?.enabled), toggleable: dialog.auto_memory?.toggleable !== false },
      index: folder && fs.existsSync(path.join(folder, 'MEMORY.md')) ? path.join(folder, 'MEMORY.md') : '',
      notes,
    };
  }
  async function statusView(entry) {
    const status = await control(entry, 'get_status');
    const found = new Map((status.sections || []).flatMap(section => section.rows || []).filter(row => !SKIPPED_STATUS.test(row.key || row.label)).map(row => [row.label, String(row.value)]));
    const rows = [];
    const add = (key, value) => { if (value) rows.push({ key, value }); };
    add('version', found.get('Version'));
    let account = null;
    try { account = await entry.query.accountInfo?.(); } catch { /* the row is left out */ }
    if (account) add('account', account.subscriptionType || (account.apiKeySource && account.apiKeySource !== 'none' ? 'API key' : account.apiProvider !== 'firstParty' ? account.apiProvider : ''));
    add('model', [found.get('Model') || entry.info.model, entry.info.effort].filter(Boolean).join(' \u00b7 '));
    add('folder', cwdOf(entry));
    add('url', redactLine(found.get('Anthropic base URL') || ''));
    let servers = null;
    try { servers = listedMcp(await entry.query.mcpServerStatus?.()); } catch { /* the row is left out */ }
    if (servers && servers.length) rows.push({ key: 'mcp', value: { connected: servers.filter(s => s.status === 'connected').length, auth: servers.filter(s => s.status === 'needs-auth').length, failed: servers.filter(s => s.status === 'failed').length } });
    add('settings', found.get('Setting sources'));
    return { rows };
  }
  async function configView(entry) {
    let styles = null;
    try { styles = (await entry.query.initializationResult?.())?.available_output_styles; } catch { /* the usual ones */ }
    return {
      settings: Object.fromEntries(Object.entries(CONFIG).map(([key, usual]) => { const value = settingOf(entry, key); return [key, typeof value === 'boolean' ? value : usual]; })),
      output_style: String(settingOf(entry, 'outputStyle') || 'default'),
      output_styles: Array.isArray(styles) && styles.length ? styles.map(String) : OUTPUT_STYLES,
    };
  }
  const VIEWS = { permissions: permissionsView, hooks: hooksView, memory: memoryView, status: statusView, config: configView };
  async function screenOf(taskId, terminalId, name) {
    if (!Object.hasOwn(VIEWS, name)) throw fail('CHAT_SCREEN_INVALID', 400);
    const entry = await running(taskId, terminalId);
    return VIEWS[name](entry);
  }
  // Adds or removes a rule of "this project, only me"; the other rules are only read.
  async function permissionRule(taskId, terminalId, body = {}) {
    const { action, behavior, rule } = body;
    if (!['add', 'remove'].includes(action) || !claudeSettings.BEHAVIORS.includes(behavior) || typeof rule !== 'string' || !rule.trim() || rule.length > 1000 || /[\r\n]/.test(rule)) throw fail('CHAT_SCREEN_INVALID', 400);
    const entry = await running(taskId, terminalId);
    adapter.input(entry.taskId, entry.terminalId);
    claudeSettings.changeRule(cwdOf(entry), { action, behavior, rule: action === 'add' ? rule.trim() : rule }, entry.launch.runAs || null);
    return permissionsView(entry);
  }
  // One switch of the person's own settings (every session of theirs).
  async function configChange(taskId, terminalId, body = {}) {
    const { key, value } = body;
    const style = key === 'outputStyle';
    if (style ? typeof value !== 'string' || !/^[\w .-]{1,60}$/.test(value) : !(Object.hasOwn(CONFIG, key) || key === 'autoMemoryEnabled') || typeof value !== 'boolean') throw fail('CHAT_SCREEN_INVALID', 400);
    const entry = await running(taskId, terminalId);
    adapter.input(entry.taskId, entry.terminalId);
    claudeSettings.update(claudeSettings.filesOf(claudeDirOf(entry), null).user, data => {
      if (style && value === 'default') delete data.outputStyle; else data[key] = value;
    }, entry.launch.runAs || null);
    return configView(entry);
  }
  // Sign in to Claude: the page opens the address and brings back the code it shows. Neither is logged.
  const within = (ms, work) => new Promise((resolve, reject) => {
    const timer = later(ms, () => reject(new Error('Claude did not answer in time')));
    work.then(value => { cancelTimer(timer); resolve(value); }, error => { cancelTimer(timer); reject(error); });
  });
  async function loginEntry(taskId, terminalId) {
    const entry = await running(taskId, terminalId);
    if (entry.launch.backend) throw fail('CHAT_LOGIN_OTHER', 409, 'This session uses another provider: there is nothing to sign in to here.');
    if (typeof entry.query.claudeAuthenticate !== 'function' || typeof entry.query.claudeOAuthCallback !== 'function') throw fail('CHAT_SCREEN_UNSUPPORTED', 501, 'This Claude Code version cannot show this here.');
    return entry;
  }
  async function loginStart(taskId, terminalId) {
    const entry = await loginEntry(taskId, terminalId);
    let answer;
    try { answer = await within(30000, entry.query.claudeAuthenticate(true)); } catch (error) { throw screenFail(error); }
    if (!/^https:\/\//i.test(answer?.manualUrl || '')) throw fail('CHAT_SCREEN_FAILED', 502, 'No sign-in page was offered.');
    return { url: answer.manualUrl };
  }
  async function loginCode(taskId, terminalId, body = {}) {
    const [code, state] = String(body.code || '').trim().split('#');
    if (!code || !state || code.length + state.length > 4000) throw fail('CHAT_SCREEN_INVALID', 400, 'Paste the whole code, with the part after #.');
    const entry = await loginEntry(taskId, terminalId);
    adapter.input(entry.taskId, entry.terminalId);
    try { await within(60000, entry.query.claudeOAuthCallback(code, state)); } catch (error) { throw screenFail(error); }
    entry.signedOut = false;
    // A process that was running keeps its old credentials: the next message starts a new one.
    if (!busy(entry)) closeProcess(entry, 'idle');
    return { done: true };
  }

  // ---- `!` commands ("Shell commands" in docs/design/claude-chat-commands.md) ----
  // Starts the command at once, also while a turn runs, with the folder, environment and user of the session's process (which is started when there is
  // none). Its result waits for the conversation like a message.
  function runCommand(taskId, terminalId, body) {
    const row = rowOf(taskId, terminalId);
    if (disposed) throw fail('CHAT_START_FAILED', 503);
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    if (adapter.switching?.(Number(taskId), String(terminalId))) throw fail('CHAT_SWITCHING', 409, 'This session is being switched.');
    const { id, command } = body && typeof body === 'object' ? body : {};
    if (typeof id !== 'string' || !UUID.test(id) || typeof command !== 'string' || !command.trim() || command.length > chatShell.MAX_COMMAND) throw fail('CHAT_SHELL_INVALID', 400);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    if (entry.rewinding) throw fail('CHAT_SWITCHING', 409, REWINDING_MESSAGE);
    if (entry.sent.has(id)) return { id };
    if (runningShells(entry) >= MAX_SHELLS) throw fail('CHAT_SHELL_BUSY', 409, 'Several commands are running already. Wait for one or stop it.');
    if (entry.query && !busy(entry) && (stale(entry) || adapter.busyElsewhere(entry.taskId, entry.terminalId, row.sessionId))) closeProcess(entry, 'idle');
    if (!entry.query && !entry.starting) begin(entry, prepareStart(entry, row));
    const launch = entry.launch;
    entry.sent.add(id);
    entry.lastActive = now();
    cancelTimer(entry.recycleTimer);
    dropSuggestion(entry);
    adapter.input(entry.taskId, entry.terminalId);
    const view = { id, command, status: 'running', at: now(), cwd: launch.cwd };
    const kept = { view, run: shell({ command, cwd: launch.cwd, env: launch.env, runAs: launch.runAs || null }) };
    entry.shells.set(id, kept);
    emit(entry, { type: 'shell', shell: view });
    kept.run.done.then(result => finishCommand(entry, kept, result)).catch(error => log.warn(`[claude-chat] a shell command was lost: ${cleanMessage(error)}`));
    return { id };
  }
  function finishCommand(entry, kept, result) {
    // The row was closed or switched away meanwhile: the result goes nowhere.
    if (disposed || entries.get(entry.key) !== entry || entry.shells.get(kept.view.id) !== kept) return;
    kept.run = null;
    const { code, stdout, stderr, stopped, timedOut, truncated, durationMs } = result;
    kept.view = { ...kept.view, status: 'done', exit_code: code, stdout, stderr, stopped, timed_out: timedOut, truncated, duration_ms: durationMs };
    emit(entry, { type: 'shell', shell: kept.view });
    let respond = true;
    try { respond = claudeSettings.setting(entry.launch?.env?.CLAUDE_CONFIG_DIR, kept.view.cwd, 'respondToBashCommands') !== false; } catch { /* the default */ }
    entry.queue.push({ id: kept.view.id, source: 'shell', command: kept.view.command, result: { code, stdout, stderr, stopped, timedOut }, respond, priority: 'next', text: '', images: [], files: [], at: now() });
    try {
      if (!entry.query && !entry.starting) begin(entry, prepareStart(entry, rowOf(entry.taskId, entry.terminalId)));
      else flushQueue(entry, 'idle');
    } catch (error) { log.warn(`[claude-chat] a shell command's result waits: ${cleanMessage(error)}`); }
  }
  function stopCommand(taskId, terminalId, id) {
    rowOf(taskId, terminalId);
    const run = known(taskId, terminalId)?.shells.get(id)?.run;
    if (!run) throw fail('CHAT_SHELL_GONE', 409, 'The command has ended already');
    run.stop();
    return { ok: true };
  }

  // ---- links opened by programs ("Links opened by programs" in docs/design/open-links.md; routes/terminal.js offerLink) ----
  // The offer is sent to every page that reads this session's stream, and is not kept in the log: a page that connects later must not open an old link.
  // The first "shown" takes it (`linkResult` answers it { taken: true }); a later one gets { taken: false } and opens nothing. It is not taken when
  // every page that got it said no, or when none answered in time.
  const linkOffers = new Map(); // id -> { entry, waiting (pages that have not said no), done(shown, reason) }
  function offerLink(taskId, terminalId, url, { timeoutMs = 2000 } = {}) {
    const entry = known(taskId, terminalId);
    if (!entry || !entry.listeners.size) return Promise.resolve({ delivered: false, reason: 'no-viewer' });
    const id = `c${crypto.randomBytes(8).toString('hex')}`;
    return new Promise(resolve => {
      const offer = {
        entry,
        waiting: entry.listeners.size,
        done(shown, reason = 'not-shown') {
          if (linkOffers.get(id) !== offer) return;
          linkOffers.delete(id);
          cancelTimer(offer.timer);
          resolve(shown ? { delivered: true } : { delivered: false, reason });
        },
      };
      offer.timer = later(timeoutMs, () => offer.done(false, 'no-answer'));
      linkOffers.set(id, offer);
      flushDelta(entry);
      send(entry, JSON.stringify({ at: now(), type: 'open-link', id, url, agent: 'claude' }));
    });
  }
  // A copy by a program of the session ("Copies and links of a chat session" in docs/design/claude-chat.md): sent to the pages that read the stream, not kept in
  // the log, so a page that connects later does not offer an old copy.
  function offerCopy(taskId, terminalId, text) {
    const entry = known(taskId, terminalId);
    if (!entry || !entry.listeners.size) return { delivered: false };
    flushDelta(entry);
    send(entry, JSON.stringify({ at: now(), type: 'copy', id: crypto.randomBytes(8).toString('hex'), text: String(text), agent: 'claude' }));
    return { delivered: true };
  }
  function linkResult(taskId, terminalId, body) {
    rowOf(taskId, terminalId);
    const { id, shown } = body && typeof body === 'object' ? body : {};
    if (typeof id !== 'string' || typeof shown !== 'boolean') throw fail('INVALID_LINK_RESULT', 400);
    const offer = linkOffers.get(id);
    if (!offer || offer.entry !== known(taskId, terminalId)) return { taken: false };
    if (shown) { offer.done(true); return { taken: true }; }
    offer.waiting -= 1;
    if (offer.waiting <= 0) offer.done(false);
    return { taken: false };
  }

  // `listener(text)` gets each event as its JSON text; `close()` is called when the host ends the stream. Returns { replay: [text], lastSeq, unsubscribe }.
  function subscribe(taskId, terminalId, after, listener, close = () => {}) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    flushDelta(entry);
    const { reset, events } = entry.log.since(after);
    const replay = reset
      ? [JSON.stringify({ seq: entry.log.firstSeq() - 1, at: now(), type: 'reset', reason: reset, session_id: entry.info.session_id || row.sessionId }), ...events]
      : events;
    entry.listeners.add(listener);
    entry.closers.add(close);
    // A session a page opened stays open until it ends (`open` of `sessions()`): the page's stream comes and goes in normal use.
    if (!entry.opened && entry.state !== 'error' && entry.state !== 'stopped') {
      entry.opened = true;
      adapter.changed();
    }
    return { replay, lastSeq: entry.log.lastSeq(), unsubscribe: () => { entry.closers.delete(close); entry.listeners.delete(listener); } };
  }

  // A message for the session, from the page or from T-Agent itself (`source`). Synchronous: what can be refused is thrown here, what fails at the
  // start of the process shows as the state of the session.
  function submit(taskId, terminalId, body, source = 'page') {
    const row = rowOf(taskId, terminalId);
    if (disposed) throw fail('CHAT_START_FAILED', 503);
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    if (adapter.switching?.(Number(taskId), String(terminalId))) throw fail('CHAT_SWITCHING', 409, 'This session is being switched.');
    const message = readMessage(body, row.workDir);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    // `/rename <name>` is T-Agent's own ("Rename" in docs/design/claude-chat.md): the row is renamed, during a turn and without a process too.
    const renaming = adapter.renameRow && !message.images.length && !message.files.length ? renameCommand(message.text) : null;
    if (renaming?.name) {
      if (!entry.renames.has(message.id)) entry.renames.set(message.id, adapter.renameRow(entry.taskId, entry.terminalId, renaming.name));
      return { id: message.id, queued: false, renamed: entry.renames.get(message.id) };
    }
    if (entry.rewinding) throw fail('CHAT_SWITCHING', 409, REWINDING_MESSAGE);
    // The same id again is answered without a second send; one that still waits because no process started asks for the start again.
    const repeated = entry.sent.has(message.id);
    const waiting = entry.queue.some(item => item.id === message.id);
    if (repeated && !(waiting && !entry.query && !entry.starting)) return { id: message.id, queued: waiting };
    if (!repeated && (entry.queue.length >= MAX_QUEUE || entry.queue.reduce((total, item) => total + bytesOf(item), bytesOf(message)) > MAX_QUEUE_BYTES)) throw fail('CHAT_QUEUE_FULL', 429);
    // Something else wrote to the conversation since this process last did: it is ended, and the message starts from what the file holds now.
    if (entry.query && !busy(entry) && (stale(entry) || adapter.busyElsewhere(entry.taskId, entry.terminalId, row.sessionId))) closeProcess(entry, 'idle');
    const launch = !entry.query && !entry.starting ? prepareStart(entry, row) : null;
    entry.sent.add(message.id);
    if (entry.sent.size > 500) entry.sent.delete(entry.sent.values().next().value);
    entry.lastActive = now();
    if (!repeated) dropSuggestion(entry);
    // The continue after a restart goes before what was waiting for the turn it continues.
    if (!repeated) entry.queue[source === 'restart' ? 'unshift' : 'push']({ ...message, source, at: now() });
    adapter.input(entry.taskId, entry.terminalId);
    if (launch) begin(entry, launch);
    else if (entry.query) flushQueue(entry, 'idle');
    queueChanged(entry);
    return { id: message.id, queued: entry.queue.some(item => item.id === message.id) };
  }

  function prepareStart(entry, row) {
    makeRoom(entry);
    if (adapter.busyElsewhere(entry.taskId, entry.terminalId, row.sessionId)) {
      throw fail('CHAT_START_FAILED', 409, 'This session is running in a Claude terminal. Close that terminal first.');
    }
    return adapter.prepare(entry.taskId, entry.terminalId);
  }

  // `plain`: a start for a rewind's own requests, which needs the whole conversation; else a pending rewind goes with it.
  function cutLaunch(entry, launch) {
    const cut = adapter.cutOf?.(entry.taskId, entry.terminalId);
    if (!cut || cut.sent) return launch;
    // Before the first message there is nothing to resume: a new conversation, whose id the row takes with that message.
    return cut.at ? { ...launch, resume: true, resumeAt: cut.at } : { ...launch, resume: false, fresh: true, sessionId: crypto.randomUUID() };
  }
  function begin(entry, given, { plain = false } = {}) {
    const launch = plain ? given : cutLaunch(entry, given);
    entry.gen += 1;
    entry.opened = true;
    entry.starting = true;
    entry.heard = false;
    entry.signedOut = false;
    entry.launch = launch;
    entry.child = null;
    entry.allowBypass = Boolean(launch.allowDangerouslySkipPermissions);
    if (entry.resumable && !launch.fork && !launch.fresh) entry.launch = { ...launch, resume: true };
    setInfo(entry, {
      session_id: launch.fresh ? entry.info.session_id : launch.sessionId, model: entry.info.model || launch.model || null, permission_mode: launch.permissionMode || entry.info.permission_mode,
      effort: launch.effort || entry.info.effort, cwd: launch.cwd, backend: launch.backend || null,
    });
    const read = withBranch(entry.info);
    if (read.branch !== entry.info.branch) { entry.info = read; emit(entry, { type: 'info', info: shownInfo(entry) }); }
    setState(entry);
    entry.ready = start(entry, entry.launch, entry.gen).catch(error => startFailed(entry, error));
  }

  // After a restart: the messages that still waited are sent, which starts the session. -> whether there were any.
  function resumeQueue(taskId, terminalId) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    if (!entry.queue.length || entry.query || entry.starting || row.archived) return false;
    begin(entry, prepareStart(entry, row));
    return true;
  }

  // The row is about to be a terminal: the process ends (a running turn is stopped, waiting messages are dropped) and this waits until the program
  // itself is gone. -> { sessionId, dropped, model, permission_mode, effort }
  async function handOver(taskId, terminalId) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    stopShells(entry);
    const dropped = entry.queue.filter(item => !isShell(item)).length;
    // What the switch cuts off (the new view continues it), and the waiting messages that go back to the person (T-Agent's own continue prompts do not).
    const cut = entry.turnActive || entry.pending.size > 0 || entry.queue.some(internal);
    const returned = entry.queue.filter(item => !internal(item) && item.text).map(item => item.text);
    const lost = entry.queue.filter(hasAttachments).length; // the input box of a terminal holds no attachment: the person is told
    answersLost(entry, entry.queue);
    entry.queue = [];
    queueChanged(entry);
    if (entry.query) await interrupt(taskId, terminalId);
    const child = entry.child;
    closeProcess(entry, 'stopped', null, { final: true });
    if (child && child.exitCode === null && child.signalCode === null) await new Promise((resolve, reject) => {
      const kill = later(EXIT_KILL_MS, () => child.kill('SIGKILL'));
      const give = later(EXIT_GIVE_UP_MS, () => reject(fail('CHAT_SWITCH_FAILED', 500, 'Claude did not end. Try again.')));
      child.once('exit', () => { cancelTimer(kill); cancelTimer(give); resolve(); });
    });
    note(entry, null, true);
    entry.tracker.report('end');
    emit(entry, { type: 'switched', ui: 'terminal' });
    const out = { sessionId: entry.info.session_id || row.sessionId, dropped, returned, lost, cut, ...chosen(entry) };
    for (const close of [...entry.closers]) { try { close(); } catch { /* gone */ } }
    entries.delete(entry.key);
    adapter.changed();
    return out;
  }

  function takeBack(taskId, terminalId, messageId) {
    rowOf(taskId, terminalId);
    const entry = known(taskId, terminalId);
    const at = entry ? entry.queue.findIndex(item => item.id === messageId) : -1;
    if (at < 0) throw fail('MESSAGE_NOT_QUEUED', 409);
    answersLost(entry, entry.queue.splice(at, 1));
    entry.sent.delete(messageId);
    queueChanged(entry);
    armRecycle(entry);
    return { ok: true };
  }

  // Moves what the main thread waits for to the background (Ctrl+B in the terminal) and hands the waiting `next` messages over as a tool boundary does.
  // Nothing is handed over unless every call went.
  async function moveCalls(entry, item) {
    const { query, gen } = entry;
    const ids = [...entry.calls.keys()];
    let moved = true;
    for (const id of ids) {
      try { moved = await query.backgroundTasks(id) === true; } catch (error) {
        moved = false;
        log.warn(`[claude-chat] a call could not be moved to the background: ${cleanMessage(error)}`);
      }
      if (!moved || entry.gen !== gen) break;
    }
    if (entry.gen !== gen || !moved) {
      // The call ended by itself meanwhile and took the message along.
      if (entry.gen === gen && !entry.queue.includes(item)) return { ok: true };
      throw nothingToMove();
    }
    for (const id of ids) entry.calls.delete(id);
    flushQueue(entry, 'boundary');
    refreshSendNow(entry);
    return { ok: true };
  }
  const nothingToMove = () => fail('CHAT_NOTHING_TO_MOVE', 409, NOTHING_TO_MOVE_MESSAGE);
  async function sendNow(taskId, terminalId, messageId) {
    rowOf(taskId, terminalId);
    const entry = known(taskId, terminalId);
    const item = entry && entry.queue.find(one => one.id === messageId);
    if (!item) throw fail('MESSAGE_NOT_QUEUED', 409);
    if (entry.moving) return entry.moving;
    if (item.priority !== 'next' || !offersSendNow(entry)) { refreshSendNow(entry); throw nothingToMove(); }
    adapter.input(entry.taskId, entry.terminalId);
    entry.moving = moveCalls(entry, item).finally(() => { entry.moving = null; });
    return entry.moving;
  }

  // The person answers a decision: the message and the state change are one step (both synchronous), so a refused message leaves it open and of two
  // answers the first wins.
  function decisionOf(taskId, terminalId, decisionId) {
    rowOf(taskId, terminalId);
    const decision = decisions?.get(taskId, terminalId, decisionId);
    if (!decision) throw fail('DECISION_NOT_FOUND', 404, 'The decision is not there any more');
    return decision;
  }
  const notOpen = decision => Object.assign(fail('DECISION_NOT_OPEN', 409, 'This decision was settled already'), { extra: { decision } });
  function answerDecision(taskId, terminalId, decisionId, body) {
    const decision = decisionOf(taskId, terminalId, decisionId);
    const { id, option = null, text = null, message, priority } = body && typeof body === 'object' ? body : {};
    const invalid = () => fail('INVALID_DECISION_ANSWER', 400);
    if (typeof id !== 'string' || !MESSAGE_ID.test(id) || (option === null) === (text === null)) throw invalid();
    if (option !== null && !(Number.isInteger(option) && decision.options[option])) throw invalid();
    if (text !== null && (typeof text !== 'string' || !text.trim() || text.length > chatDecisions.LIMITS.answer)) throw invalid();
    const entry = entryFor(taskId, terminalId);
    // The same message again (a retry) is answered without a second send.
    if (decision.state === 'answered' && decisions.answeredWith(taskId, terminalId, decisionId) === id) {
      return { id, queued: entry.queue.some(item => item.id === id), decision };
    }
    if (decision.state !== 'open') throw notOpen(decision);
    // An id that carried another message would be taken as a repeat and send nothing.
    if (entry.sent.has(id)) throw invalid();
    const given = { label: option === null ? null : decision.options[option].label, text: text === null ? null : text.trim() };
    if (message !== undefined && !chatDecisions.checkAnswerMessage(message, decision.question, given)) throw invalid();
    const sent = submit(taskId, terminalId, { id, text: message === undefined ? chatDecisions.englishAnswer(decision.question, given) : message, ...(priority === undefined ? {} : { priority }) }, 'page');
    const answered = decisions.answer(taskId, terminalId, decisionId, { option, text: given.text, messageId: id });
    decisionsChanged(entry);
    return { ...sent, decision: answered };
  }
  function dropDecision(taskId, terminalId, decisionId) {
    const decision = decisionOf(taskId, terminalId, decisionId);
    if (decision.state === 'dropped') return { decision };
    if (decision.state !== 'open') throw notOpen(decision);
    const dropped = decisions.drop(taskId, terminalId, decisionId);
    decisionsChanged(entryFor(taskId, terminalId));
    return { decision: dropped };
  }
  function reopenDecision(taskId, terminalId, decisionId) {
    const decision = decisionOf(taskId, terminalId, decisionId);
    if (decision.state === 'open') return { decision };
    if (decision.state !== 'dropped') throw Object.assign(fail('DECISION_NOT_DROPPED', 409, 'Only a dropped decision can be brought back'), { extra: { decision } });
    const reopened = decisions.reopen(taskId, terminalId, decisionId);
    decisionsChanged(entryFor(taskId, terminalId));
    return { decision: reopened };
  }

  async function interrupt(taskId, terminalId) {
    rowOf(taskId, terminalId);
    const entry = known(taskId, terminalId);
    if (!entry || (!entry.query && !entry.starting)) return { ok: true };
    adapter.input(entry.taskId, entry.terminalId);
    // Stopped before the process took the message: the start is given up.
    if (!entry.query) { closeProcess(entry, 'stopped'); return { ok: true }; }
    for (const id of [...entry.pending.keys()]) settle(entry, id, 'cancelled', { behavior: 'deny', message: 'The person stopped the turn.', interrupt: true });
    setState(entry);
    // Nothing is suggested from a reply that was cut off.
    if (entry.turnActive) { entry.interrupted = true; entry.stopAsked = true; }
    entry.calls.clear();
    refreshSendNow(entry);
    const { query, gen } = entry;
    try { await query.interrupt(); } catch (error) {
      if (entry.gen === gen) log.warn(`[claude-chat] interrupt failed: ${cleanMessage(error)}`);
    }
    return { ok: true };
  }

  function answer(taskId, terminalId, requestId, body) {
    rowOf(taskId, terminalId);
    const entry = known(taskId, terminalId);
    const pending = entry && entry.pending.get(requestId);
    if (!pending) throw fail('REQUEST_GONE', 409);
    const { outcome, result, modeAfter } = answerOf(pending.request, body);
    // Only what the person does counts as their input.
    adapter.input(entry.taskId, entry.terminalId);
    settle(entry, requestId, outcome, result);
    if (modeAfter) {
      setInfo(entry, { permission_mode: modeAfter });
      adapter.saveSettings(entry.taskId, entry.terminalId, chosen(entry));
      modeChanged(entry);
    }
    setState(entry);
    return { ok: true };
  }

  async function settings(taskId, terminalId, body) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    const given = body && typeof body === 'object' ? body : {};
    const { model, permission_mode: mode, effort } = given;
    const valid = (value, check) => value === undefined || value === null || (typeof value === 'string' && check(value));
    if (!valid(model, value => /^[A-Za-z0-9._:/[\]-]{1,100}$/.test(value)) || !valid(mode, value => PERMISSION_MODES.has(value)) || !valid(effort, value => EFFORTS.has(value))) {
      throw fail('INVALID_CHAT_SETTINGS', 400);
    }
    if (mode === 'bypassPermissions' && !mayBypass(entry)) {
      throw fail('CHAT_MODE_NOT_ALLOWED', 409, 'Skipping all confirmations is only available when it is the default for new Claude sessions.');
    }
    const patch = {};
    const query = entry.query;
    // On a provider only its own models and levels count; `effort: null` is the provider's default, and a model that lacks the level gets its own.
    let wanted = { model, effort };
    if (entry.info.backend && (model || effort || effort === null)) {
      const list = knownModels(entry.info.backend, entry.taskId);
      if (list.length) {
        const next = providerChoice(list, { model: model || entry.info.model, effort: effort === undefined ? entry.info.effort : effort });
        wanted = { model: model ? next.model : undefined, effort: effort !== undefined || next.effort !== entry.info.effort ? next.effort : undefined };
      }
    }
    try {
      if (wanted.model) { if (query) await query.setModel(wanted.model); patch.model = wanted.model; }
      if (mode) { if (query) await query.setPermissionMode(mode); patch.permission_mode = mode; }
      // `effort: null` goes back to the model's own default.
      if (wanted.effort || wanted.effort === null) { if (query && typeof query.applyFlagSettings === 'function') await query.applyFlagSettings({ effortLevel: wanted.effort }); patch.effort = wanted.effort; }
    } catch (error) {
      log.warn(`[claude-chat] a setting could not be changed: ${cleanMessage(error)}`);
      throw fail('CHAT_SETTINGS_FAILED', 502);
    }
    if (Object.keys(patch).length) {
      // Chosen while the process is being started, before there is a query to tell: it starts with the choice.
      if (entry.starting && !entry.query && entry.launch) {
        Object.assign(entry.launch, patch.model ? { model: patch.model } : {}, patch.permission_mode ? { permissionMode: patch.permission_mode } : {}, 'effort' in patch ? { effort: patch.effort } : {});
      }
      setInfo(entry, patch);
      adapter.saveSettings(entry.taskId, entry.terminalId, chosen(entry));
      if (patch.permission_mode) modeChanged(entry);
    }
    return { info: shownInfo(entry) };
  }

  // The permission mode a service of this server chooses for a session of its own (the T-Attention steward), not a route of the page. A mode that needs
  // another allowance than the running process was started with ends the process: the next message starts one with it and the conversation goes on.
  async function choosePermission(taskId, terminalId, mode) {
    const row = rowOf(taskId, terminalId);
    if (!PERMISSION_MODES.has(mode)) throw fail('INVALID_CHAT_SETTINGS', 400);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    const restart = Boolean(entry.query || entry.starting) && (mode === 'bypassPermissions') !== Boolean(entry.allowBypass);
    const occupied = entry.starting || entry.turnActive || entry.pending.size > 0 || entry.queue.length > 0;
    if (restart && !occupied) closeProcess(entry, 'idle');
    else if (restart && mode === 'bypassPermissions') throw fail('CHAT_BUSY', 409, 'This session is working. Try again when it has finished.');
    else if (entry.query) {
      try { await entry.query.setPermissionMode(mode); } catch (error) {
        log.warn(`[claude-chat] the permission mode could not be changed: ${cleanMessage(error)}`);
        throw fail('CHAT_SETTINGS_FAILED', 502);
      }
    } else if (entry.starting && entry.launch) entry.launch.permissionMode = mode;
    adapter.saveSettings(entry.taskId, entry.terminalId, { ...chosen(entry), permission_mode: mode });
    setInfo(entry, { permission_mode: mode });
  }
  // The person or Claude Code changed the mode inside the conversation.
  function modeChanged(entry) {
    try { adapter.modeChanged?.(entry.taskId, entry.terminalId, entry.info.permission_mode); }
    catch (error) { log.warn(`[claude-chat] a mode change was not followed: ${cleanMessage(error)}`); }
  }

  async function history(taskId, terminalId, { before = null, limit, fill = false, around = null } = {}) {
    rowOf(taskId, terminalId);
    const { file, cut } = viewOf(Number(taskId), String(terminalId));
    return file ? runInWorker('history', file, { before, limit, fill, ...(cut ? { cut } : {}), ...(around ? { around } : {}) }, HISTORY_MS) : { messages: [], next: null };
  }

  // ---- rewind and fork ("Rewind" in docs/design/claude-chat-history.md) ----
  const working = entry => busy(entry) || Boolean(entry.moving);
  function rewindTarget(taskId, terminalId) {
    const row = rowOf(taskId, terminalId);
    if (disposed) throw fail('CHAT_START_FAILED', 503);
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    if (adapter.switching?.(Number(taskId), String(terminalId))) throw fail('CHAT_SWITCHING', 409, 'This session is being switched.');
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    if (entry.rewinding) throw fail('CHAT_SWITCHING', 409, REWINDING_MESSAGE);
    if (working(entry)) throw fail('CHAT_SESSION_BUSY', 409, BUSY_REWIND_MESSAGE);
    return { row, entry };
  }
  async function pointOf(entry, id) {
    if (typeof id !== 'string' || !MESSAGE_ID.test(id)) throw fail('CHAT_REWIND_INVALID', 400);
    const { file, cut } = viewOf(entry.taskId, entry.terminalId);
    const point = file ? await runInWorker('point', file, { id, ...(cut ? { cut } : {}) }, HISTORY_MS) : null;
    if (!point) throw fail('CHAT_REWIND_NOT_FOUND', 404, NOT_THERE_MESSAGE);
    return point;
  }
  // Runs `use(query)` on a process that holds the whole conversation: the session's, or one started for this. A process started while a rewind is
  // pending is ended after it, so that the next message starts one that goes back.
  async function withWholeProcess(entry, row, use) {
    const pending = () => { const cut = adapter.cutOf?.(entry.taskId, entry.terminalId); return Boolean(cut && !cut.sent); };
    if (entry.query && !working(entry) && (pending() || stale(entry) || adapter.busyElsewhere(entry.taskId, entry.terminalId, row.sessionId))) closeProcess(entry, 'idle');
    if (!entry.query && !entry.starting) begin(entry, prepareStart(entry, row), { plain: true });
    await entry.ready;
    if (!entry.query) throw fail('CHAT_START_FAILED', 503);
    try { return await use(entry.query); } finally {
      entry.lastActive = now();
      if (pending()) closeProcess(entry, 'idle');
      else armRecycle(entry);
    }
  }
  // What a rewind of the files to before this message would do, or did. `none`: there is no file history for it.
  async function rewindOfFiles(entry, row, id, dryRun) {
    const no = detail => ({ canRewind: false, detail });
    // A fork that has no file of its own yet has no file history either.
    if (!adapter.historyFile(entry.taskId, entry.terminalId)) return no(null);
    return withWholeProcess(entry, row, async query => {
      if (typeof query.rewindFiles !== 'function') return no(null);
      // Claude Code names the files in the preview only: the answer of a real rewind has no list, so the preview is read just before it.
      try {
        const preview = await query.rewindFiles(id, { dryRun: true });
        if (dryRun || !preview.canRewind) return preview;
        const done = await query.rewindFiles(id, {});
        return done.canRewind ? { ...preview, ...done } : done;
      } catch (error) { return no(redactLine(cleanMessage(error)).slice(0, 300)); }
    });
  }
  async function rewindPreview(taskId, terminalId, body) {
    const { row, entry } = rewindTarget(taskId, terminalId);
    const id = body && body.message_id;
    entry.rewinding = true;
    try {
      const point = await pointOf(entry, id);
      const files = await rewindOfFiles(entry, row, id, true);
      const list = files.canRewind && Array.isArray(files.filesChanged) ? files.filesChanged.map(String) : [];
      return {
        message_id: id, count: point.count,
        conversation: point.reason ? { ok: false, reason: point.reason, message: REWIND_REASONS[point.reason][1] } : { ok: true },
        files: files.canRewind ? { ok: true, list: list.slice(0, MAX_PREVIEW_FILES), total: list.length, insertions: files.insertions || 0, deletions: files.deletions || 0 } : { ok: false, list: [], total: 0 },
      };
    } finally { entry.rewinding = false; }
  }
  // The conversation as the pages read it has changed: they read it again.
  function conversationChanged(entry, reason) {
    entry.todos = createTodos();
    loadTodos(entry);
    entry.tasks.reset();
    entry.info = { ...entry.info, context: null, suggestion: null };
    flushDelta(entry);
    send(entry, entry.log.clear({ type: 'reset', reason, session_id: entry.info.session_id }));
    emit(entry, { type: 'info', info: shownInfo(entry) });
    emit(entry, stateEvent(entry));
    adapter.changed();
  }
  async function rewind(taskId, terminalId, body) {
    const { row, entry } = rewindTarget(taskId, terminalId);
    const { message_id: id, mode } = body && typeof body === 'object' ? body : {};
    if (!REWIND_MODES.has(mode) || !adapter.saveCut) throw fail('CHAT_REWIND_INVALID', 400);
    entry.rewinding = true;
    try {
      const point = await pointOf(entry, id);
      if (mode !== 'files' && point.reason) throw fail(REWIND_REASONS[point.reason][0], 409, REWIND_REASONS[point.reason][1]);
      let changed = 0;
      // The files first: a conversation that stays is better than one that went back with files that did not.
      if (mode !== 'conversation') {
        const files = await rewindOfFiles(entry, row, id, false);
        if (!files.canRewind) throw fail('CHAT_REWIND_NO_FILES', 409, files.detail || 'There is no file history for this message.');
        changed = Array.isArray(files.filesChanged) ? files.filesChanged.length : 0;
      }
      adapter.input(entry.taskId, entry.terminalId);
      if (mode === 'files') return { ok: true, mode, files: changed };
      cutBefore(entry, id, point, mode === 'both');
      return { ok: true, mode, files: changed, count: point.count };
    } finally { entry.rewinding = false; }
  }
  // Cuts the conversation before the message: the process ends and the next message goes back. `files`: the files went back too.
  function cutBefore(entry, id, point, files) {
    const before = adapter.cutOf(entry.taskId, entry.terminalId);
    const earlier = before && !before.sent ? before : null;
    closeProcess(entry, 'idle');
    entry.resumable = false;
    adapter.saveCut(entry.taskId, entry.terminalId, { at: point.at, removed: id, count: point.count + (earlier ? earlier.count : 0), files: files || Boolean(earlier?.files) });
    conversationChanged(entry, 'rewind');
  }
  // "Edit" of a sent message ("Edit" in docs/design/claude-chat-history.md): stops a running turn, then cuts the conversation before the message
  // (files stay). Whatever would refuse the cut is asked before the stop, so that Claude is not stopped for nothing.
  async function editMessage(taskId, terminalId, body) {
    const row = rowOf(taskId, terminalId);
    if (disposed) throw fail('CHAT_START_FAILED', 503);
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    if (adapter.switching?.(Number(taskId), String(terminalId))) throw fail('CHAT_SWITCHING', 409, 'This session is being switched.');
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    if (entry.rewinding) throw fail('CHAT_SWITCHING', 409, REWINDING_MESSAGE);
    const id = body && body.message_id;
    if (!adapter.saveCut) throw fail('CHAT_REWIND_INVALID', 400);
    const refuseIfOther = () => {
      if (entry.background.size > 0 || runningShells(entry) > 0 || entry.moving) throw fail('CHAT_SESSION_BUSY', 409, EDIT_BACKGROUND_MESSAGE);
      if (entry.queue.length) throw fail('CHAT_SESSION_BUSY', 409, EDIT_QUEUED_MESSAGE);
    };
    const pointToCut = async () => {
      const point = await pointOf(entry, id);
      if (point.reason) throw fail(REWIND_REASONS[point.reason][0], 409, REWIND_REASONS[point.reason][1]);
      return point;
    };
    const running = () => entry.turnActive || entry.starting || entry.pending.size > 0;
    entry.rewinding = true;
    try {
      refuseIfOther();
      let point = await pointToCut();
      const stopped = Boolean(running());
      if (stopped) {
        await interrupt(taskId, terminalId);
        for (const until = Date.now() + EDIT_STOP_MS; running();) {
          if (Date.now() > until) throw fail('CHAT_SESSION_BUSY', 409, EDIT_SLOW_MESSAGE);
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        // What came while it stopped (a message of another device, a task that went on) still counts, and the file has grown.
        refuseIfOther();
        point = await pointToCut();
      }
      adapter.input(entry.taskId, entry.terminalId);
      cutBefore(entry, id, point, false);
      return { ok: true, count: point.count, stopped };
    } finally { entry.rewinding = false; }
  }
  // Brings the messages of the pending rewind back. Files that went back stay as they are.
  function undoRewind(taskId, terminalId) {
    const { entry } = rewindTarget(taskId, terminalId);
    const cut = adapter.cutOf?.(entry.taskId, entry.terminalId);
    if (!cut || cut.sent) throw fail('CHAT_REWIND_NOTHING', 409, 'There is no rewind to undo any more.');
    closeProcess(entry, 'idle');
    adapter.saveCut(entry.taskId, entry.terminalId, null);
    conversationChanged(entry, 'rewind-undo');
    return { ok: true };
  }
  // A new session of the task with the conversation up to before the message (without one: all of it). It starts with the first message sent to it.
  async function fork(taskId, terminalId, body) {
    const row = rowOf(taskId, terminalId);
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    if (!adapter.createFork) throw fail('CHAT_FORK_UNSUPPORTED', 501, 'This engine cannot fork a chat.');
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    const id = body && body.message_id !== undefined && body.message_id !== null ? body.message_id : null;
    if (!id && (entry.turnActive || entry.pending.size)) throw fail('CHAT_SESSION_BUSY', 409, BUSY_FORK_MESSAGE);
    const view = viewOf(entry.taskId, entry.terminalId);
    let at = null;
    if (id) {
      const point = await pointOf(entry, id);
      if (point.reason) throw fail(REWIND_REASONS[point.reason][0], 409, REWIND_REASONS[point.reason][1]);
      at = point.at;
    } else if (view.file) at = await runInWorker('leaf', view.file, view.cut ? { cut: view.cut } : {}, HISTORY_MS);
    return adapter.createFork(entry.taskId, entry.terminalId, { from: at ? view.sessionId || row.sessionId : null, at, title: `${row.title || 'Chat session'} (fork)` });
  }

  // The row was closed or restarted: the process ends, the log stays.
  function stop(taskId, terminalId) {
    const entry = known(taskId, terminalId);
    if (!entry) return false;
    const had = Boolean(entry.query || entry.starting);
    stopShells(entry);
    entry.shells = new Map();
    answersLost(entry, entry.queue);
    entry.queue = [];
    queueChanged(entry);
    if (had) closeProcess(entry, 'stopped', null, { final: true });
    note(entry, null, true);
    entry.tracker.report('end');
    // Without a process (ended for being idle) no state changes: closing ends the session all the same.
    if (entry.opened) {
      entry.opened = false;
      adapter.changed();
    }
    return had;
  }

  // The row is deleted.
  function forget(taskId, terminalId) {
    pendingNames.delete(`${Number(taskId)}:${terminalId}`);
    const entry = known(taskId, terminalId);
    if (!entry) return;
    stop(taskId, terminalId);
    for (const close of [...entry.closers]) { try { close(); } catch { /* gone */ } }
    entries.delete(entry.key);
    adapter.changed();
  }

  function closeTask(taskId) {
    for (const entry of [...entries.values()]) if (entry.taskId === Number(taskId)) forget(entry.taskId, entry.terminalId);
  }

  // The turn of this session was cut off by a restart of the server: the page is told until the session runs again.
  function interrupted(taskId, terminalId, { waiting = false } = {}) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    if (entry.query || entry.starting) return;
    // A request that waited is gone with the process: the page says so, and the session's T-Attention task no longer waits for the person.
    if (!waiting) return setState(entry, 'stopped', { code: 'CHAT_RESTARTED', message: RESTARTED_MESSAGE });
    setState(entry, 'stopped', { code: 'CHAT_REQUEST_LOST', message: REQUEST_LOST_MESSAGE });
    adapter.attention({ sessionId: entry.info.session_id || row.sessionId, state: 'review', request: null });
  }

  // Ends the idle process of one session now (the real check's "as if it had been idle"). -> whether one was ended.
  function recycle(taskId, terminalId) {
    const entry = known(taskId, terminalId);
    if (!entry || !entry.query || busy(entry)) return false;
    closeProcess(entry, 'idle');
    return true;
  }

  // Whether a chat process is working on this conversation (a turn, a request, background work or unread messages): nothing else may write to it then.
  const holds = sessionId => [...entries.values()].some(entry => (entry.query || entry.starting) && busy(entry) && entry.info && entry.info.session_id === sessionId);

  // The person renamed the row: the conversation gets the name too, written the way the SDK writes it, into the transcript of this session's own
  // Claude home (the SDK's own place is that of the server process). A conversation without a file yet (a name given right after `/clear`) keeps the
  // name here until the file exists. -> whether it was written now.
  const pendingNames = new Map(); // `task:terminal` -> { sessionId, title }
  async function rename(taskId, terminalId, title) {
    const row = rowOf(taskId, terminalId);
    const key = `${Number(taskId)}:${terminalId}`;
    pendingNames.delete(key); // a newer name replaces the one that waits
    const file = adapter.historyFile(Number(taskId), String(terminalId));
    if (!file) {
      pendingNames.set(key, { sessionId: row.sessionId, title });
      return false;
    }
    return writeName(row.sessionId, file, title);
  }
  async function writeName(sessionId, file, title) {
    const sdk = await loadSdk();
    if (typeof sdk.renameSession !== 'function') return false;
    await sdk.renameSession(sessionId, title, {
      sessionStore: {
        append: async (key, rows) => { fs.appendFileSync(file, rows.map(item => `${JSON.stringify(item)}\n`).join('')); },
        load: async () => null,
      },
    });
    return true;
  }
  // The waiting name is written once the conversation has its file; it is dropped when the row is gone or moved to another conversation.
  function writePendingName(taskId, terminalId) {
    const key = `${Number(taskId)}:${terminalId}`;
    const waiting = pendingNames.get(key);
    if (!waiting) return;
    if (adapter.row(Number(taskId), String(terminalId))?.sessionId !== waiting.sessionId) { pendingNames.delete(key); return; }
    const file = adapter.historyFile(Number(taskId), String(terminalId));
    if (!file) return;
    pendingNames.delete(key);
    writeName(waiting.sessionId, file, waiting.title).catch(error => log.warn(`[claude-chat] the name was not written to the conversation: ${cleanMessage(error)}`));
  }

  // A Claude terminal is about to continue this conversation: an idle chat process of it ends first.
  function releaseSession(sessionId) {
    for (const entry of entries.values()) {
      if (entry.query && !busy(entry) && entry.info && entry.info.session_id === sessionId) closeProcess(entry, 'idle');
    }
  }

  function dispose() {
    disposed = true;
    for (const entry of [...entries.values()]) {
      stopShells(entry);
      entry.queue = [];
      if (entry.query || entry.starting) closeProcess(entry, 'stopped');
      cancelTimer(entry.recycleTimer);
      cancelTimer(entry.deltaTimer);
      cancelTimer(entry.leafTimer);
      cancelTimer(entry.sendNowTimer);
      for (const close of [...entry.closers]) { try { close(); } catch { /* gone */ } }
      entry.listeners.clear();
    }
    entries.clear();
  }

  // The types of the background tasks, counted.
  const backgroundCounts = types => ({
    subagents: types.filter(type => /agent|workflow/i.test(type || '')).length,
    shells: types.filter(type => /bash|shell/i.test(type || '')).length,
    background: types.length,
  });

  // What the activity feeds of routes/terminal.js read, one item per session this server has seen.
  function sessions() {
    return [...entries.values()].map(entry => {
      const background = [...entry.background.values()];
      return {
        taskId: entry.taskId, terminalId: entry.terminalId, activity: entry.tracker, live: Boolean(entry.query || entry.starting),
        // A page opened the session or its process started, and it has not ended since: it is shown as open, also while no process runs (one
        // ended for being idle included). Kept in memory only: after a restart of the server it is open again from the next page or start.
        open: entry.opened && entry.state !== 'error' && entry.state !== 'stopped',
        turn: entry.turnActive || entry.starting || entry.pending.size > 0 || (Boolean(entry.query) && entry.queue.length > 0),
        waiting: entry.pending.size > 0,
        ...backgroundCounts(background),
      };
    });
  }

  return {
    dismissSuggestion, rewindPreview, rewind, editMessage, undoRewind, fork, answerDecision, dropDecision, reopenDecision, snapshot, subscribe, offerLink, offerCopy, linkResult, runCommand, stopCommand, mcpList, mcpDo, screenOf, permissionRule, configChange, loginStart, loginCode, commands, search, picture, exportAs, taskOutput, taskProgress, stopTask, resumeQueue, handOver, submit, takeBack, sendNow, interrupt, answer, settings, history, choosePermission, stop, forget, closeTask, releaseSession, dispose, sessions, interrupted, recycle, holds, rename, browserCall, browserAnswersChanged,
    get: (taskId, terminalId) => {
      const entry = known(taskId, terminalId);
      const background = entry ? [...entry.background.values()] : [];
      return entry ? {
        activity: entry.tracker, live: Boolean(entry.query || entry.starting), state: entry.state, busy: busy(entry),
        ...backgroundCounts(background),
        turn: entry.turnActive || entry.starting || entry.pending.size > 0, sessionId: entry.info && entry.info.session_id,
        waiting: entry.pending.size > 0, queued: entry.queue.length, returnable: entry.queue.filter(item => !internal(item)).length, attached: entry.queue.filter(hasAttachments).length,
      } : null;
    },
  };
}

// "Needs you" of the session's T-Attention task (external_ref `claude:<session id>`, kept by the Claude listener) for a request that no hook reports: the
// same service the listener's reports end in, on the main engine when the tasks live there. Only a task that exists is changed, and only a waiting one is
// taken back. Reports of one host run one after the other, so an answer never overtakes its request.
function createAttentionReporter({ main = () => require('./attention-main').getAttentionMain(), service = () => require('./attention').defaultService(), log = console } = {}) {
  let chain = Promise.resolve();
  async function report({ sessionId, state, request }) {
    const ref = `claude:${sessionId}`;
    const home = main();
    const through = Boolean(home && home.mode() === 'through');
    let item;
    if (through) {
      const found = await home.handle({ method: 'GET', path: `/by-ref/${encodeURIComponent(ref)}` });
      item = found && found.status === 200 && found.body && found.body.item;
    } else item = service().getByRef(ref);
    if (!item) return;
    let body;
    if (state === 'waiting') {
      if (!['working', 'waiting_user', 'review'].includes(item.status)) return;
      const text = `Claude needs your permission to use ${String(request.tool_name).slice(0, 80)}`;
      body = { status: 'waiting_user', attention_reason: text, context: { pending: { kind: 'permission', text, tool: String(request.tool_name).slice(0, 200) } }, source: 'claude' };
    } else {
      if (item.status !== 'waiting_user') return;
      body = { status: state, attention_reason: null, context: { pending: null }, source: 'claude' };
    }
    if (through) await home.handle({ method: 'PATCH', path: `/${item.id}`, body });
    else service().update(item.id, body, { actor: 'claude' });
  }
  return event => {
    if (!event.sessionId) return chain;
    chain = chain.then(() => report(event)).catch(error => log.warn(`[claude-chat] the T-Attention task of a session was not updated: ${cleanMessage(error)}`));
    return chain;
  };
}

module.exports = { createClaudeChatHost, createAttentionReporter, readMessage, modelsOf, cleanMessage, MAX_LIVE, IDLE_MS };
