'use strict';
// The conversation of a Claude session as the chat view reads it, from the transcript file (<Claude home>/projects/<folder>/<id>.jsonl), with no running
// process. The Agent SDK's getSessionMessages() is not used: it reads the Claude home named by the environment of the calling process, and the server's
// environment is not the home of T-Agent's sessions ("History" in docs/design/claude-chat.md).
const fs = require('fs');
const path = require('path');

const MAX_FILE = 256 * 1024 * 1024;
const MAX_TOOL_RESULT = 200 * 1024;
const CACHE_SIZE = 3;
const cache = new Map(); // file -> { key, messages }

// `sidechain`: the file of a sub-agent, where every entry is one.
function parse(text, { sidechain = false } = {}) {
  const byUuid = new Map();
  let leaf = null;
  let from = 0;
  while (from < text.length) {
    let end = text.indexOf('\n', from);
    if (end < 0) end = text.length;
    const line = text.slice(from, end);
    from = end + 1;
    if (!line.startsWith('{')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; } // a line that is being written
    if (!entry || typeof entry.uuid !== 'string') continue;
    byUuid.set(entry.uuid, entry);
    if (Boolean(entry.isSidechain) === sidechain && (entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system')) leaf = entry;
  }
  // The chain that ends at the newest message: what a rewind left behind is not part of it. A compaction starts a new chain that names the old one
  // (logicalParentUuid), and the view keeps showing what came before it.
  const chain = [];
  const seen = new Set();
  for (let entry = leaf; entry && !seen.has(entry.uuid);) {
    seen.add(entry.uuid);
    chain.push(entry);
    const parent = entry.parentUuid || entry.logicalParentUuid;
    entry = parent ? byUuid.get(parent) : null;
  }
  chain.reverse();
  const messages = [];
  for (const entry of chain) {
    if ((entry.type !== 'user' && entry.type !== 'assistant') || entry.isMeta || Boolean(entry.isSidechain) !== sidechain || entry.isCompactSummary || !entry.message) continue;
    const out = { uuid: entry.uuid, type: entry.type, message: entry.message, parent_tool_use_id: null, timestamp: entry.timestamp || null };
    // Who Claude Code says a `user` entry is from: 'human', 'task-notification', ... ("History" in docs/design/claude-chat.md).
    if (entry.type === 'user' && typeof entry.origin?.kind === 'string') out.origin = entry.origin.kind;
    if (entry.toolUseResult !== undefined && entry.toolUseResult !== null) {
      try { if (JSON.stringify(entry.toolUseResult).length <= MAX_TOOL_RESULT) out.tool_use_result = entry.toolUseResult; } catch { /* left out */ }
    }
    messages.push(out);
  }
  return messages;
}

function readMessages(file, options) {
  if (!file) return [];
  let stat;
  try { stat = fs.statSync(file); } catch { return []; }
  const key = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  const had = cache.get(file);
  if (had && had.key === key) return had.messages;
  if (stat.size > MAX_FILE) return [];
  let messages;
  try { messages = parse(fs.readFileSync(file, 'utf8'), options); } catch { return []; }
  cache.delete(file);
  cache.set(file, { key, messages });
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
  return messages;
}

// Whether the text of a `user` message is not something the person said: Claude Code gave it another origin, or, without one, it is as a whole the
// notice of a background task. The page has the same rule (scripts/h5-shell/chat/chat-state.mjs).
const WHOLE_NOTICE = /^<task-notification>(?:(?!<\/task-notification>)[\s\S])*<\/task-notification>$/;
function notThePersons(message) {
  if (message.type !== 'user') return false;
  if (message.origin) return message.origin !== 'human';
  const { content } = message.message;
  const text = typeof content === 'string' ? content : (Array.isArray(content) ? content : []).filter(block => block && block.type === 'text').map(block => block.text).join('\n');
  return WHOLE_NOTICE.test(text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim());
}

// The messages of the sub-agents the given ones started, from the files Claude Code keeps beside the transcript
// (<id>/subagents/agent-<agent>.jsonl), each with the tool call it belongs to as `parent_tool_use_id`.
const MAX_AGENT_MESSAGES = 200;
const blocks = entry => (Array.isArray(entry.message.content) ? entry.message.content.filter(Boolean) : []);
const timeOf = entry => (entry.timestamp ? Date.parse(entry.timestamp) : NaN);

// -> for each index of `messages`, what of the sub-agents comes after that message: by time, and never before the call. A sub-agent that runs in the
// background answers its call at once and writes afterwards, so its messages can come long after that result.
function subagentsAfter(file, messages) {
  const after = new Map();
  const calls = new Map();
  messages.forEach((entry, index) => {
    for (const block of blocks(entry)) if (block.type === 'tool_use') calls.set(block.id, index);
    const agent = entry.tool_use_result && entry.tool_use_result.agentId;
    const result = typeof agent === 'string' && /^[\w-]{1,100}$/.test(agent) && blocks(entry).find(block => block.type === 'tool_result');
    if (!result) return;
    const own = readMessages(path.join(file.replace(/\.jsonl$/, ''), 'subagents', `agent-${agent}.jsonl`), { sidechain: true });
    const call = calls.has(result.tool_use_id) ? calls.get(result.tool_use_id) : Math.max(0, index - 1);
    let at = call;
    for (const message of own.slice(-MAX_AGENT_MESSAGES)) {
      const time = timeOf(message);
      if (Number.isNaN(time)) at = Math.max(at, index - 1, call);
      else while (at + 1 < messages.length && timeOf(messages[at + 1]) <= time) at += 1;
      if (!after.has(at)) after.set(at, []);
      after.get(at).push({ ...message, parent_tool_use_id: result.tool_use_id });
    }
  });
  for (const list of after.values()) list.sort((a, b) => (timeOf(a) - timeOf(b)) || 0);
  return after;
}
function merged(messages, after, start, end) {
  const out = [];
  for (let i = start; i < end; i += 1) out.push(messages[i], ...(after.get(i) || []));
  return out;
}

// The whole conversation, sub-agents included.
function readConversation(file) {
  if (!file) return [];
  const messages = readMessages(file);
  return merged(messages, subagentsAfter(file, messages), 0, messages.length);
}

// One page: the newest without `before`, else what comes before the message with that uuid. `limit` counts messages of the main thread; the
// sub-agents' come with the ones they follow. `next` is the cursor of the older page (a message of the main thread), or null. Reads whole files:
// the server calls it in a worker thread (lib/chat-transcript-worker.js).
function historyPage(file, { before = null, limit = 100 } = {}) {
  const all = readMessages(file);
  const size = Math.min(500, Math.max(1, Math.floor(Number(limit)) || 100));
  let end = all.length;
  if (before) {
    end = all.findIndex(message => message.uuid === before);
    if (end < 0) return { messages: [], next: null };
  }
  const start = Math.max(0, end - size);
  return { messages: file ? merged(all, subagentsAfter(file, all), start, end) : [], next: start > 0 ? all[start].uuid : null };
}

// The uuid of the newest message of the main thread, from the end of the file only, so that it is cheap for any size. Lines that are not such a message
// are skipped: a title or summary line has no uuid or another type, so what Claude Code appends after a turn does not count. null when there is none in
// the last TAIL_MAX bytes (a single line larger than that).
const TAIL_FIRST = 64 * 1024;
const TAIL_MAX = 8 * 1024 * 1024;
function lastMessageUuid(file) {
  if (!file) return null;
  let descriptor;
  try {
    descriptor = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(descriptor);
    for (let window = TAIL_FIRST; ; window = Math.min(TAIL_MAX, window * 4)) {
      const length = Math.min(window, size);
      const buffer = Buffer.alloc(length);
      fs.readSync(descriptor, buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').split('\n');
      if (length < size) lines.shift(); // cut in the middle
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (!lines[i].startsWith('{')) continue;
        let entry;
        try { entry = JSON.parse(lines[i]); } catch { continue; }
        if (entry && typeof entry.uuid === 'string' && (entry.type === 'user' || entry.type === 'assistant') && entry.message
          && !entry.isSidechain && !entry.isMeta && !entry.isCompactSummary) return entry.uuid;
      }
      if (length >= size || window >= TAIL_MAX) return null;
    }
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

module.exports = { historyPage, readMessages, readConversation, lastMessageUuid, parse, notThePersons };
