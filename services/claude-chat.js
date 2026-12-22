'use strict';
// The host of Claude chat sessions (docs/design/claude-chat.md): one Claude Agent SDK query in streaming-input mode per live chat session, its messages
// forwarded as events with sequence numbers, the page's input, interrupts and answers passed in. The page does the presentation.
//
// What it needs of the server is the `adapter` (routes/terminal.js chatAdapter; a fake in the tests):
//   row(taskId, terminalId)          the chat row { sessionId, title, workDir, backend, archived } or null
//   prepare(taskId, terminalId)      what a process of the session starts with (may throw, e.g. a missing API key): { sessionId, resume, cwd, env,
//                                    runAs, executable, settings, mcpServers, name, permissionMode, allowDangerouslySkipPermissions, model, effort, backend }
//   release(taskId, terminalId)      the process of the session ended (the T-Attention token of the start ends)
//   setSessionId(taskId, terminalId, id), saveSettings(taskId, terminalId, { model, permission_mode, effort })
//   historyFile(taskId, terminalId)  the transcript file, or null
//   busyElsewhere(taskId, terminalId, sessionId)  true when a Claude terminal runs this conversation now
//   changed(), input(taskId, id), turnEnded(taskId, id), ended(taskId, id)   the activity feeds and listeners of routes/terminal.js
//   attention({ sessionId, state: 'waiting' | 'working' | 'review', request })   the session's T-Attention task
const crypto = require('crypto');
const childProcess = require('child_process');
const fs = require('fs');
const { createChatActivity } = require('../lib/chat-activity');
const { createEventLog } = require('../lib/chat-event-log');
const { historyPage } = require('../lib/claude-transcript');
const claudeSdk = require('../lib/claude-sdk');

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
const MAX_TEXT = 200000;
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const PRIORITIES = new Set(['next', 'later']);

const SIGNED_OUT_MESSAGE = 'Claude is not signed in on this computer. Sign in from a Claude terminal, then send the message again.';
const START_FAILED_MESSAGE = 'Claude could not start.';
const RESTARTED_MESSAGE = 'The server restarted.';
const STDERR_LINES = 6;
const STDERR_CHARS = 4000;
const STOPPED_MESSAGE = 'Claude stopped. The next message continues the session.';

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

// A root service runs the child as the terminal user, as the shell of a terminal does (lib/terminal-user.js).
function spawnAs(user, spawn = childProcess.spawn, onStderr = () => {}) {
  return options => {
    const child = spawn(options.command, options.args, { cwd: options.cwd, env: options.env, uid: user.uid, gid: user.gid, stdio: ['pipe', 'pipe', 'pipe'], signal: options.signal });
    // Read all the time, so a program that writes much is never held back.
    child.stderr?.on('data', onStderr);
    return child;
  };
}

// The text, the images and the id of a message of the page, checked.
function readMessage(body) {
  const given = body && typeof body === 'object' ? body : {};
  const id = typeof given.id === 'string' && MESSAGE_ID.test(given.id) ? given.id : null;
  const text = given.text === undefined || given.text === null ? '' : given.text;
  const images = given.images === undefined || given.images === null ? [] : given.images;
  const priority = given.priority === undefined ? 'next' : given.priority;
  if (!id || typeof text !== 'string' || !Array.isArray(images) || !PRIORITIES.has(priority)) throw fail('CHAT_MESSAGE_INVALID', 400);
  if (text.length > MAX_TEXT || images.length > MAX_IMAGES) throw fail('CHAT_MESSAGE_TOO_LARGE', 413);
  const checked = images.map(image => {
    if (!image || !IMAGE_TYPES.has(image.media_type) || typeof image.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) throw fail('CHAT_MESSAGE_INVALID', 400);
    if (image.data.length / 4 * 3 > MAX_IMAGE_BYTES + 2) throw fail('CHAT_MESSAGE_TOO_LARGE', 413);
    return { media_type: image.media_type, data: image.data };
  });
  if (!text.trim() && !checked.length) throw fail('CHAT_MESSAGE_INVALID', 400);
  return { id, text, images: checked, priority };
}

function createClaudeChatHost({
  adapter, loadSdk = () => claudeSdk.loadSdk(), programVersion = claudeSdk.programVersion, now = Date.now, timers = { setTimeout, clearTimeout }, maxLive = () => MAX_LIVE, idleMs = IDLE_MS, deltaMs = DELTA_MS,
  logLimits = {}, spawn = childProcess.spawn, log = console,
}) {
  const entries = new Map(); // "task:terminal" -> entry
  let disposed = false;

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
      state: 'none', error: null, turnStartedAt: null, turnActive: false, stateEvents: false,
      stderr: createStderrTail(), pending: new Map(), queue: [], sent: new Set(), sentQueue: '[]', background: new Map(), info: null, costBase: 0, resumable: false,
      recycleTimer: null, delta: null, deltaTimer: null, messageIds: new Map(), lastActive: now(),
    };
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
    const next = state === 'error' || state === 'stopped' ? error : null;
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
      commands: [], models: [], tools: [], mcp_servers: [], context: null, cost_usd: 0,
    };
  }
  function setInfo(entry, patch) {
    const next = { ...entry.info, ...patch };
    if (JSON.stringify(next) === JSON.stringify(entry.info)) return;
    entry.info = next;
    emit(entry, { type: 'info', info: shownInfo(entry) });
  }
  // Whether the mode "skip all confirmations" may be chosen now: a running process was started with the permission for it or not; before a start,
  // it is the rule for the next one (the adapter's).
  const mayBypass = entry => Boolean(entry.query || entry.starting ? entry.allowBypass : adapter.bypassAllowed && adapter.bypassAllowed(entry.taskId, entry.terminalId));
  // What a page is told about the session (`info`): the host's own, plus `allow_bypass`, worked out when it is sent.
  const shownInfo = entry => ({ ...entry.info, allow_bypass: mayBypass(entry) });
  const commandsOf = list => (Array.isArray(list) ? list : []).filter(item => item && item.name)
    .map(item => ({ name: String(item.name), description: String(item.description || ''), argument_hint: String(item.argumentHint || '') }));
  const chosen = entry => ({ model: entry.info.model, permission_mode: entry.info.permission_mode, effort: entry.info.effort });

  // Asks the query for something that is shown when it comes; a query without the method, or one that ends meanwhile, changes nothing.
  function ask(entry, gen, method, apply) {
    const query = entry.query;
    if (!query || typeof query[method] !== 'function') return;
    Promise.resolve().then(() => query[method]()).then(result => { if (entry.gen === gen && entry.query === query) apply(result); }, () => {});
  }

  // ---- queue and turns ----
  const queueView = entry => entry.queue.map(item => ({ id: item.id, text: item.text, images: item.images.length, priority: item.priority }));
  function queueChanged(entry) {
    const items = queueView(entry);
    const text = JSON.stringify(items);
    if (text === entry.sentQueue) return;
    entry.sentQueue = text;
    emit(entry, { type: 'queue', items });
  }

  // What the turn does, for the server to continue it after a restart: 'running', 'waiting' or null; `final` when the person ended it.
  const note = (entry, state, final = false) => adapter.turn?.(entry.taskId, entry.terminalId, state, { final });

  function beginTurn(entry) {
    if (entry.turnActive) return;
    cancelTimer(entry.recycleTimer);
    entry.turnActive = true;
    entry.turnStartedAt = now();
    entry.lastActive = now();
    entry.tracker.report('start');
    note(entry, 'running');
  }
  function endTurn(entry, gen) {
    if (!entry.turnActive) return;
    entry.turnActive = false;
    entry.turnStartedAt = null;
    entry.lastActive = now();
    entry.tracker.report('stop');
    note(entry, null);
    adapter.turnEnded(entry.taskId, entry.terminalId);
    ask(entry, gen, 'getContextUsage', usage => {
      if (usage && Number.isFinite(usage.totalTokens) && Number.isFinite(usage.maxTokens)) setInfo(entry, { context: { used: usage.totalTokens, total: usage.maxTokens } });
    });
    setState(entry);
    flushQueue(entry, 'idle');
    armRecycle(entry);
  }

  // A queued message goes to Claude: now it is read and part of the conversation.
  function deliver(entry, item) {
    const content = item.images.length
      ? [...item.images.map(image => ({ type: 'image', source: { type: 'base64', media_type: image.media_type, data: image.data } })), ...(item.text ? [{ type: 'text', text: item.text }] : [])]
      : item.text;
    emit(entry, { type: 'user', id: item.id, text: item.text, images: item.images.length, source: item.source });
    entry.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, priority: item.priority, ...(UUID.test(item.id) ? { uuid: item.id } : {}) });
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
    beginTurn(entry);
    for (const item of items) deliver(entry, item);
    setState(entry);
  }

  // ---- the process ----
  const busy = entry => entry.turnActive || entry.starting || entry.pending.size > 0 || entry.background.size > 0 || entry.queue.length > 0;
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
    if (query) { try { query.close(); } catch { /* ended already */ } }
    const cut = entry.turnActive;
    if (cut) entry.tracker.report('end');
    entry.turnActive = false;
    entry.turnStartedAt = null;
    entry.stateEvents = false;
    entry.background = new Map();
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

  function optionsOf(entry, launch, gen, version) {
    return {
      cwd: launch.cwd,
      env: { ...launch.env, CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1' },
      ...(launch.executable ? { pathToClaudeCodeExecutable: launch.executable } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      // Over stdin, so that neither is on a command line that others on the machine can read; only an older program gets them as flags.
      ...(launch.settings ? { settings: launch.settings, settingsDelivery: olderThan(version, SETTINGS_STDIN_VERSION) ? 'argv' : 'initialize' } : {}),
      ...(launch.mcpServers ? { mcpServers: launch.mcpServers, mcpServersDelivery: olderThan(version, MCP_STDIN_VERSION) ? 'argv' : 'initialize' } : {}),
      includePartialMessages: true,
      forwardSubagentText: true,
      thinking: { type: 'adaptive', display: 'summarized' },
      canUseTool: (toolName, input, options) => canUseTool(entry, gen, toolName, input, options),
      ...(launch.resume ? { resume: launch.sessionId } : { sessionId: launch.sessionId }),
      ...(launch.permissionMode ? { permissionMode: launch.permissionMode } : {}),
      ...(launch.allowDangerouslySkipPermissions ? { allowDangerouslySkipPermissions: true } : {}),
      ...(launch.model ? { model: launch.model } : {}),
      ...(launch.effort ? { effort: launch.effort } : {}),
      ...(launch.name ? { extraArgs: { name: launch.name } } : {}),
      stderr: data => entry.stderr.add(data),
      ...(launch.runAs ? { spawnClaudeCodeProcess: spawnAs(launch.runAs, spawn, data => entry.stderr.add(data)) } : {}),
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
      query = sdk.query({ prompt: input, options: optionsOf(entry, launch, gen, version) });
    } catch (error) {
      if (entry.gen === gen) startFailed(entry, error);
      return;
    }
    entry.query = query;
    entry.input = input;
    consume(entry, query, gen);
    ask(entry, gen, 'supportedCommands', commands => setInfo(entry, { commands: commandsOf(commands) }));
    ask(entry, gen, 'supportedModels', models => setInfo(entry, {
      models: (Array.isArray(models) ? models : []).filter(model => model && model.value).map(model => ({ id: model.value, name: model.displayName || model.value })),
    }));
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

    if (message.type === 'conversation_reset') {
      const id = message.new_conversation_id;
      emit(entry, { type: 'sdk', message });
      if (typeof id === 'string' && UUID.test(id)) {
        adapter.setSessionId(entry.taskId, entry.terminalId, id);
        entry.info = { ...entry.info, session_id: id, context: null };
        entry.resumable = false;
        flushDelta(entry);
        send(entry, entry.log.clear({ type: 'reset', reason: 'conversation_reset', session_id: id }));
        emit(entry, { type: 'info', info: shownInfo(entry) });
        emit(entry, stateEvent(entry));
        if (entry.queue.length) emit(entry, { type: 'queue', items: queueView(entry) });
      }
      return;
    }

    if (message.type === 'assistant' && message.message && message.message.id && !message.parent_tool_use_id) {
      flushDelta(entry);
      entry.log.dropDeltas(message.message.id);
    }
    emit(entry, { type: 'sdk', message });

    switch (message.type) {
      case 'system':
        handleSystem(entry, gen, message);
        break;
      case 'assistant':
        entry.resumable = true;
        if (message.error === 'authentication_failed' || message.error === 'oauth_org_not_allowed') entry.signedOut = true;
        if (!message.parent_tool_use_id) beginTurn(entry);
        setState(entry);
        break;
      case 'user': {
        const content = message.message && message.message.content;
        if (!message.parent_tool_use_id && Array.isArray(content) && content.some(block => block && block.type === 'tool_result')) flushQueue(entry, 'boundary');
        break;
      }
      case 'auth_status':
        if (message.error) signedOutNow(entry);
        break;
      case 'result': {
        entry.resumable = true;
        if (Number.isFinite(message.total_cost_usd)) setInfo(entry, { cost_usd: entry.costBase + message.total_cost_usd });
        const failed = message.is_error || message.subtype !== 'success';
        const text = failed ? [message.result, ...(Array.isArray(message.errors) ? message.errors : [])].filter(Boolean).join(' ') : '';
        if (entry.signedOut || (failed && text && classifyUsageError(text) === USAGE_SIGNED_OUT)) return signedOutNow(entry);
        // With session state events the turn is over at 'idle', which follows.
        if (!entry.stateEvents) endTurn(entry, gen);
        break;
      }
      default:
        break;
    }
  }

  function handleSystem(entry, gen, message) {
    switch (message.subtype) {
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
        setState(entry);
        break;
      }
      case 'session_state_changed':
        entry.stateEvents = true;
        if (message.state === 'running') { beginTurn(entry); setState(entry); } else if (message.state === 'idle') endTurn(entry, gen);
        break;
      case 'status':
        if (message.permissionMode && message.permissionMode !== entry.info.permission_mode) {
          setInfo(entry, { permission_mode: message.permissionMode });
          adapter.saveSettings(entry.taskId, entry.terminalId, chosen(entry));
        }
        break;
      case 'commands_changed':
        setInfo(entry, { commands: commandsOf(message.commands) });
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
    pending.resolve(result);
    if (entry.pending.size) return;
    if (entry.turnActive) { entry.tracker.report('start'); note(entry, 'running'); }
    adapter.attention({ sessionId: entry.info.session_id, state: outcome === 'cancelled' ? 'review' : 'working', request: pending.request });
  }

  function canUseTool(entry, gen, toolName, input, options = {}) {
    if (entry.gen !== gen) return Promise.resolve({ behavior: 'deny', message: 'The session ended.' });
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
      beginTurn(entry);
      emit(entry, { type: 'request', request });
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
    if (!entry.info) entry.info = { ...blankInfo(entry, row), ...(row.settings || {}) };
    return entry.info;
  }

  function snapshot(taskId, terminalId) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    flushDelta(entry);
    return {
      ui: 'chat', session_id: entry.info.session_id || row.sessionId, live: Boolean(entry.query || entry.starting), state: entry.state,
      ...(entry.error ? { error: entry.error } : {}), ...(entry.turnStartedAt ? { turn_started_at: entry.turnStartedAt } : {}),
      info: shownInfo(entry), pending: [...entry.pending.values()].map(item => item.request), queue: queueView(entry),
      first_seq: entry.log.firstSeq(), last_seq: entry.log.lastSeq(),
    };
  }

  // `listener(text)` gets each event as its JSON text; `close()` is called when the host ends the stream. Returns { replay: [text], unsubscribe }.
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
    return { replay, unsubscribe: () => { entry.listeners.delete(listener); entry.closers.delete(close); } };
  }

  // A message for the session, from the page or from T-Agent itself (`source`). Synchronous: what can be refused is thrown here, what fails at the
  // start of the process shows as the state of the session.
  function submit(taskId, terminalId, body, source = 'page') {
    const row = rowOf(taskId, terminalId);
    if (disposed) throw fail('CHAT_START_FAILED', 503);
    if (row.archived) throw fail('TASK_ARCHIVED', 409);
    const message = readMessage(body);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    // The same id again is answered without a second send; one that still waits because no process started asks for the start again.
    const repeated = entry.sent.has(message.id);
    const waiting = entry.queue.some(item => item.id === message.id);
    if (repeated && !(waiting && !entry.query && !entry.starting)) return { id: message.id, queued: waiting };
    if (!repeated && entry.queue.length >= MAX_QUEUE) throw fail('CHAT_QUEUE_FULL', 429);
    let launch = null;
    if (!entry.query && !entry.starting) {
      makeRoom(entry);
      if (adapter.busyElsewhere(entry.taskId, entry.terminalId, row.sessionId)) {
        throw fail('CHAT_START_FAILED', 409, 'This session is running in a Claude terminal. Close that terminal first.');
      }
      launch = adapter.prepare(entry.taskId, entry.terminalId);
    }
    entry.sent.add(message.id);
    if (entry.sent.size > 500) entry.sent.delete(entry.sent.values().next().value);
    entry.lastActive = now();
    if (!repeated) entry.queue.push({ ...message, source });
    adapter.input(entry.taskId, entry.terminalId);
    if (launch) {
      entry.gen += 1;
      entry.starting = true;
      entry.heard = false;
      entry.signedOut = false;
      entry.launch = launch;
      entry.allowBypass = Boolean(launch.allowDangerouslySkipPermissions);
      if (entry.resumable) entry.launch = { ...launch, resume: true };
      setInfo(entry, {
        session_id: launch.sessionId, model: entry.info.model || launch.model || null, permission_mode: launch.permissionMode || entry.info.permission_mode,
        effort: launch.effort || entry.info.effort, cwd: launch.cwd, backend: launch.backend || null,
      });
      setState(entry);
      start(entry, entry.launch, entry.gen).catch(error => startFailed(entry, error));
    } else if (entry.query) {
      flushQueue(entry, 'idle');
    }
    queueChanged(entry);
    return { id: message.id, queued: entry.queue.some(item => item.id === message.id) };
  }

  function takeBack(taskId, terminalId, messageId) {
    rowOf(taskId, terminalId);
    const entry = known(taskId, terminalId);
    const at = entry ? entry.queue.findIndex(item => item.id === messageId) : -1;
    if (at < 0) throw fail('MESSAGE_NOT_QUEUED', 409);
    entry.queue.splice(at, 1);
    entry.sent.delete(messageId);
    queueChanged(entry);
    armRecycle(entry);
    return { ok: true };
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
    adapter.input(entry.taskId, entry.terminalId);
    settle(entry, requestId, outcome, result);
    if (modeAfter) {
      setInfo(entry, { permission_mode: modeAfter });
      adapter.saveSettings(entry.taskId, entry.terminalId, chosen(entry));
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
    try {
      if (model) { if (query) await query.setModel(model); patch.model = model; }
      if (mode) { if (query) await query.setPermissionMode(mode); patch.permission_mode = mode; }
      if (effort) { if (query && typeof query.applyFlagSettings === 'function') await query.applyFlagSettings({ effortLevel: effort }); patch.effort = effort; }
    } catch (error) {
      log.warn(`[claude-chat] a setting could not be changed: ${cleanMessage(error)}`);
      throw fail('CHAT_SETTINGS_FAILED', 502);
    }
    if (Object.keys(patch).length) {
      setInfo(entry, patch);
      adapter.saveSettings(entry.taskId, entry.terminalId, chosen(entry));
    }
    return { info: shownInfo(entry) };
  }

  function history(taskId, terminalId, { before = null, limit } = {}) {
    rowOf(taskId, terminalId);
    return historyPage(adapter.historyFile(Number(taskId), String(terminalId)), { before, limit });
  }

  // The row was closed or restarted: the process ends, the log stays.
  function stop(taskId, terminalId) {
    const entry = known(taskId, terminalId);
    if (!entry) return false;
    const had = Boolean(entry.query || entry.starting);
    entry.queue = [];
    queueChanged(entry);
    if (had) closeProcess(entry, 'stopped', null, { final: true });
    note(entry, null, true);
    entry.tracker.report('end');
    return had;
  }

  // The row is deleted.
  function forget(taskId, terminalId) {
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
  function interrupted(taskId, terminalId) {
    const row = rowOf(taskId, terminalId);
    const entry = entryFor(taskId, terminalId);
    ensureInfo(entry, row);
    if (!entry.query && !entry.starting) setState(entry, 'stopped', { code: 'CHAT_RESTARTED', message: RESTARTED_MESSAGE });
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
  // Claude home (the SDK's own place is that of the server process). -> whether it was written (not before the conversation has a file).
  async function rename(taskId, terminalId, title) {
    const row = rowOf(taskId, terminalId);
    const file = adapter.historyFile(Number(taskId), String(terminalId));
    if (!file) return false;
    const sdk = await loadSdk();
    if (typeof sdk.renameSession !== 'function') return false;
    await sdk.renameSession(row.sessionId, title, {
      sessionStore: {
        append: async (key, rows) => { fs.appendFileSync(file, rows.map(item => `${JSON.stringify(item)}\n`).join('')); },
        load: async () => null,
      },
    });
    return true;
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
      entry.queue = [];
      if (entry.query || entry.starting) closeProcess(entry, 'stopped');
      cancelTimer(entry.recycleTimer);
      cancelTimer(entry.deltaTimer);
      for (const close of [...entry.closers]) { try { close(); } catch { /* gone */ } }
      entry.listeners.clear();
    }
    entries.clear();
  }

  // What the activity feeds of routes/terminal.js read, one item per session this server has seen.
  function sessions() {
    return [...entries.values()].map(entry => {
      const background = [...entry.background.values()];
      return {
        taskId: entry.taskId, terminalId: entry.terminalId, activity: entry.tracker, live: Boolean(entry.query || entry.starting),
        turn: entry.turnActive || entry.starting || entry.pending.size > 0 || (Boolean(entry.query) && entry.queue.length > 0),
        waiting: entry.pending.size > 0,
        subagents: background.filter(type => /agent|workflow/i.test(type || '')).length,
        shells: background.filter(type => /bash|shell/i.test(type || '')).length,
        background: background.length,
      };
    });
  }

  return {
    snapshot, subscribe, submit, takeBack, interrupt, answer, settings, history, stop, forget, closeTask, releaseSession, dispose, sessions, interrupted, recycle, holds, rename,
    get: (taskId, terminalId) => {
      const entry = known(taskId, terminalId);
      return entry ? {
        activity: entry.tracker, live: Boolean(entry.query || entry.starting), state: entry.state, busy: busy(entry),
        turn: entry.turnActive || entry.starting || entry.pending.size > 0, sessionId: entry.info && entry.info.session_id,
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

module.exports = { createClaudeChatHost, createAttentionReporter, readMessage, cleanMessage, MAX_LIVE, IDLE_MS };
