'use strict';
// The conversation of a Claude session as the chat view reads it, from the transcript file (<Claude home>/projects/<folder>/<id>.jsonl), with no running
// process. The Agent SDK's getSessionMessages() is not used: it reads the Claude home named by the environment of the calling process, and the server's
// environment is not the home of T-Agent's sessions ("History" in docs/design/claude-chat.md).
const fs = require('fs');
const path = require('path');
const { pictureSize } = require('./picture-size');

const MAX_FILE = 256 * 1024 * 1024;
const MAX_TOOL_RESULT = 200 * 1024;
const CACHE_SIZE = 3;
const cache = new Map(); // file -> { key, messages }

// The entries of whole lines of a transcript. A line that is being written, and lines that are no entry, are left out.
function* entriesOf(text) {
  let from = 0;
  while (from < text.length) {
    let end = text.indexOf('\n', from);
    if (end < 0) end = text.length;
    const line = text.slice(from, end);
    from = end + 1;
    if (!line.startsWith('{')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry && typeof entry.uuid === 'string') yield entry;
  }
}
// The person's message that was handed to Claude while a turn ran: Claude Code writes it as an `attachment` of type queued_command and never as a
// `user` entry. As a message of the conversation, under the id it was sent with (`source_uuid`, the page's own id; the entry's uuid without one), at
// the time it was handed over; null for everything else: a background task's notice (commandMode), a message of another agent (isMeta, origin), a
// sub-agent's. The rule for whose words these are is the one of a `user` entry (notThePersons).
function queuedMessage(entry) {
  const queued = entry.type === 'attachment' ? entry.attachment : null;
  if (!queued || queued.type !== 'queued_command' || (queued.commandMode && queued.commandMode !== 'prompt')) return null;
  if (queued.isMeta || entry.isMeta || entry.isSidechain || (typeof queued.prompt !== 'string' && !Array.isArray(queued.prompt))) return null;
  const message = {
    uuid: (typeof queued.source_uuid === 'string' && queued.source_uuid) || entry.uuid, type: 'user', message: { role: 'user', content: queued.prompt },
    parent_tool_use_id: null, timestamp: entry.timestamp || queued.timestamp || null, ...(typeof queued.origin?.kind === 'string' ? { origin: queued.origin.kind } : {}),
  };
  return notThePersons(message) ? null : message;
}
// The newest message of a conversation is the last of these in the file.
const canBeLeaf = (entry, sidechain) => (Boolean(entry.isSidechain) === sidechain && (entry.type === 'user' || entry.type === 'assistant' || entry.type === 'system'))
  || (!sidechain && Boolean(queuedMessage(entry)));

// An entry of the chain as a message of the conversation, or null for what is not shown.
function messageOf(entry, sidechain) {
  if (entry.type === 'attachment') return sidechain ? null : queuedMessage(entry);
  if ((entry.type !== 'user' && entry.type !== 'assistant') || entry.isMeta || Boolean(entry.isSidechain) !== sidechain || entry.isCompactSummary || !entry.message) return null;
  const out = { uuid: entry.uuid, type: entry.type, message: entry.message, parent_tool_use_id: null, timestamp: entry.timestamp || null };
  // Who Claude Code says a `user` entry is from: 'human', 'task-notification', ... ("History" in docs/design/claude-chat.md).
  if (entry.type === 'user' && typeof entry.origin?.kind === 'string') out.origin = entry.origin.kind;
  if (entry.toolUseResult !== undefined && entry.toolUseResult !== null) {
    try { if (JSON.stringify(entry.toolUseResult).length <= MAX_TOOL_RESULT) out.tool_use_result = entry.toolUseResult; } catch { /* left out */ }
  }
  return out;
}

// ---- a rewind that no message followed yet, and a fork that has no file of its own ----
// `cut` = { at, removed? }: the conversation ends at the entry `at` (null: nothing is left). `removed` is the first message a rewind took away: once the
// chain no longer passes through it, a new message has been written after `at` and the cut is over. Without `removed` the cut always holds (a fork).
const holds = (entry, id) => entry.uuid === id || queuedMessage(entry)?.uuid === id;
function applyCut(chain, cut) {
  if (!cut || (cut.removed && !chain.some(entry => holds(entry, cut.removed)))) return chain;
  if (!cut.at) return [];
  const end = chain.findIndex(entry => entry.uuid === cut.at);
  return end < 0 ? chain : chain.slice(0, end + 1);
}

// `sidechain`: the file of a sub-agent, where every entry is one.
function parse(text, { sidechain = false, cut = null } = {}) {
  const byUuid = new Map();
  let leaf = null;
  for (const entry of entriesOf(text)) {
    byUuid.set(entry.uuid, entry);
    if (canBeLeaf(entry, sidechain)) leaf = entry;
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
  const kept = applyCut(chain, cut);
  // A message stands once: of two entries that hold it (a `user` entry, a hand-over) the newest.
  const messages = [];
  const ids = new Set();
  for (let i = kept.length - 1; i >= 0; i -= 1) {
    const message = messageOf(kept[i], sidechain);
    if (!message || ids.has(message.uuid)) continue;
    ids.add(message.uuid);
    messages.push(message);
  }
  return messages.reverse();
}

// ---- reading a transcript from its end ----
// The first part that is read, and the largest one: each older part is twice the one before.
const WINDOW_FIRST = 256 * 1024;
const WINDOW_MAX = 16 * 1024 * 1024;

// Each call gives the whole lines of the next older part of the file (null at its start). Lines are cut on bytes, at the newline, so a character of
// several bytes is never split; the piece of a line at the front of a part waits for the part before it.
function olderLines(descriptor, size, first) {
  let end = size;
  let window = Math.max(1, first);
  let carry = [];
  return () => {
    while (end > 0) {
      const length = Math.min(window, end);
      window = Math.max(window, Math.min(WINDOW_MAX, window * 2));
      const buffer = Buffer.alloc(length);
      for (let read = 0; read < length;) {
        const got = fs.readSync(descriptor, buffer, read, length - read, end - length + read);
        if (!got) throw new Error('the transcript became shorter');
        read += got;
      }
      end -= length;
      let from = 0;
      if (end > 0) {
        const newline = buffer.indexOf(10);
        if (newline < 0) { carry.unshift(buffer); continue; } // the middle of one long line
        from = newline + 1;
      }
      const text = Buffer.concat([buffer.subarray(from), ...carry]).toString('utf8');
      carry = from ? [Buffer.from(buffer.subarray(0, from))] : [];
      return text;
    }
    return null;
  };
}

// The entries of the chain of the newest message of the main thread, newest first, reading only as far back as the caller takes them (up to the whole
// file). The same chain as `parse` makes: of two entries with one uuid the later one counts.
function* chainFromEnd(file, window = WINDOW_FIRST, cut = null) {
  if (!cut) { yield* rawChain(file, window); return; }
  // The newest entries are held back until it is known whether the cut takes them.
  let held = [];
  let taken = !cut.removed;
  for (const entry of rawChain(file, window)) {
    if (!held) { yield entry; continue; }
    taken = taken || holds(entry, cut.removed);
    if (cut.at && entry.uuid === cut.at) {
      if (!taken) yield* held;
      held = null;
      yield entry;
    } else held.push(entry);
  }
  // `at` null: all of it is gone. An `at` that is not in the chain changes nothing.
  if (held && !(taken && !cut.at)) yield* held;
}
function* rawChain(file, window) {
  const descriptor = fs.openSync(file, 'r');
  try {
    const older = olderLines(descriptor, fs.fstatSync(descriptor).size, window);
    const byUuid = new Map();
    let leaf = null;
    const read = () => {
      const text = older();
      if (text === null) return false;
      const part = new Map();
      let last = null;
      for (const entry of entriesOf(text)) {
        part.set(entry.uuid, entry);
        if (canBeLeaf(entry, false)) last = entry;
      }
      for (const [uuid, entry] of part) if (!byUuid.has(uuid)) byUuid.set(uuid, entry);
      leaf = leaf || last;
      return true;
    };
    while (!leaf && read());
    const seen = new Set();
    for (let entry = leaf; entry && !seen.has(entry.uuid);) {
      seen.add(entry.uuid);
      yield entry;
      const parent = entry.parentUuid || entry.logicalParentUuid;
      if (!parent) break;
      while (!byUuid.has(parent) && read());
      entry = byUuid.get(parent);
    }
  } finally {
    fs.closeSync(descriptor);
  }
}

// Every line of a transcript that is a JSON object (also those without a uuid, such as `permission-mode`), in parts from the end of the file:
// { entries (in file order), bytes } per part.
function* entriesFromEnd(file, window = WINDOW_FIRST) {
  const descriptor = fs.openSync(file, 'r');
  try {
    const older = olderLines(descriptor, fs.fstatSync(descriptor).size, window);
    for (let text = older(); text !== null; text = older()) {
      const entries = [];
      for (const line of text.split('\n')) {
        if (!line.startsWith('{')) continue;
        try { entries.push(JSON.parse(line)); } catch { /* a line that is being written */ }
      }
      yield { entries, bytes: Buffer.byteLength(text) };
    }
  } finally {
    fs.closeSync(descriptor);
  }
}

function readMessages(file, options) {
  if (!file) return [];
  let stat;
  try { stat = fs.statSync(file); } catch { return []; }
  const key = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${options?.cut ? `${options.cut.at}:${options.cut.removed || ''}` : ''}`;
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

// The sub-agent a message is the answer of a call to: { id (the call), agent }, or null.
function agentOf(message) {
  const agent = message.tool_use_result && message.tool_use_result.agentId;
  if (typeof agent !== 'string' || !/^[\w-]{1,100}$/.test(agent)) return null;
  const result = blocks(message).find(block => block.type === 'tool_result');
  return result ? { id: result.tool_use_id, agent } : null;
}
const agentMessages = (file, agent) => readMessages(path.join(file.replace(/\.jsonl$/, ''), 'subagents', `agent-${agent}.jsonl`), { sidechain: true }).slice(-MAX_AGENT_MESSAGES);

// Puts the messages of one sub-agent behind the messages they follow: by time, and never before the call (index `call`). One without a time goes
// behind `floor`, the message before the call's answer.
function place(after, messages, own, { call, floor, id }) {
  let at = call;
  for (const message of own) {
    const time = timeOf(message);
    if (Number.isNaN(time)) at = Math.max(at, Math.min(floor, messages.length - 1), call);
    else while (at + 1 < messages.length && timeOf(messages[at + 1]) <= time) at += 1;
    if (!after.has(at)) after.set(at, []);
    after.get(at).push({ ...message, parent_tool_use_id: id });
  }
}
const inTimeOrder = after => {
  for (const list of after.values()) list.sort((a, b) => (timeOf(a) - timeOf(b)) || 0);
  return after;
};

// -> for each index of `messages`, what of the sub-agents comes after that message. A sub-agent that runs in the background answers its call at once
// and writes afterwards, so its messages can come long after that result.
function subagentsAfter(file, messages) {
  const after = new Map();
  const calls = new Map();
  messages.forEach((entry, index) => {
    for (const block of blocks(entry)) if (block.type === 'tool_use') calls.set(block.id, index);
    const found = agentOf(entry);
    if (!found) return;
    const call = calls.has(found.id) ? calls.get(found.id) : Math.max(0, index - 1);
    place(after, messages, agentMessages(file, found.agent), { call, floor: index - 1, id: found.id });
  });
  return inTimeOrder(after);
}
function merged(messages, after, start, end) {
  const out = [];
  for (let i = start; i < end; i += 1) out.push(messages[i], ...(after.get(i) || []));
  return out;
}

// The whole conversation, sub-agents included.
function readConversation(file, cut = null) {
  if (!file) return [];
  const messages = readMessages(file, { cut });
  return merged(messages, subagentsAfter(file, messages), 0, messages.length);
}

// ---- picture data ----
// A history page does not carry the data of pictures and documents: the page only counts them. Their blocks keep their place and media type. A value
// that needs no change is returned as it is (the cached messages of sub-agents are not touched).
const mapped = (list, change) => {
  const out = list.map(change);
  return out.some((item, i) => item !== list[i]) ? out : list;
};
const without = (object, key) => {
  const { [key]: omitted, ...rest } = object;
  return rest;
};
function blockWithoutData(block) {
  if (!block || typeof block !== 'object') return block;
  if (block.type === 'tool_result' && Array.isArray(block.content)) {
    const content = mapped(block.content, blockWithoutData);
    return content === block.content ? block : { ...block, content };
  }
  if (block.type !== 'image' && block.type !== 'document') return block;
  if (block.source?.type === 'base64' && 'data' in block.source) return { ...block, source: without(block.source, 'data') };
  return typeof block.data === 'string' && block.mimeType ? without(block, 'data') : block;
}
// `tool_use_result` has a shape of each tool's own: { type: 'base64', data }, { type: 'image', data, mimeType }, { base64, type }, { blob, mimeType }.
function deepWithoutData(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return value;
  if (Array.isArray(value)) return mapped(value, item => deepWithoutData(item, depth + 1));
  let out = value;
  for (const [key, item] of Object.entries(value)) {
    const data = typeof item === 'string' && (key === 'base64'
      || (key === 'data' && (value.type === 'base64' || value.type === 'image'))
      || (key === 'blob' && typeof value.mimeType === 'string'));
    const next = data ? undefined : deepWithoutData(item, depth + 1);
    if (next === item) continue;
    if (out === value) out = { ...value };
    if (data) delete out[key]; else out[key] = next;
  }
  return out;
}
// A picture of a `user` message keeps its size in place of its data, so that the page can keep its room ("Pictures of the person's messages" in
// docs/design/claude-chat.md). `size` is there on every picture block of a user message, null when it cannot be told.
const sized = block => (block && block.type === 'image' && block.source?.type === 'base64' && typeof block.source.data === 'string'
  ? { ...blockWithoutData(block), size: pictureSize(block.source.data) } : blockWithoutData(block));
function withoutData(message) {
  const { content } = message.message;
  const trimmed = Array.isArray(content) ? mapped(content, message.type === 'user' ? sized : blockWithoutData) : content;
  const result = message.tool_use_result === undefined ? undefined : deepWithoutData(message.tool_use_result);
  if (trimmed === content && result === message.tool_use_result) return message;
  return { ...message, ...(trimmed === content ? {} : { message: { ...message.message, content: trimmed } }), ...(result === undefined ? {} : { tool_use_result: result }) };
}

// ---- one picture of a message ----
// The data of picture `index` of the person's message `id`: the entry with that uuid, or the message that was handed over while a turn ran (an
// `attachment` entry of type queued_command, which names the page's id as `source_uuid`). Read from the end; only lines that name the id are parsed.
// -> { media_type, data } or null. The server calls it in a worker thread.
function pictureOf(file, { id, index }) {
  if (!file) return null;
  let descriptor;
  try {
    descriptor = fs.openSync(file, 'r');
    const next = olderLines(descriptor, fs.fstatSync(descriptor).size, WINDOW_FIRST);
    for (let text = next(); text !== null; text = next()) {
      if (!text.includes(id)) continue;
      const lines = text.split('\n');
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        if (!lines[i].startsWith('{') || !lines[i].includes(id)) continue;
        let entry;
        try { entry = JSON.parse(lines[i]); } catch { continue; }
        const content = contentOfPersons(entry, id);
        if (!Array.isArray(content)) continue;
        const source = content.filter(block => block && block.type === 'image')[index]?.source;
        return source?.type === 'base64' && typeof source.data === 'string' ? { media_type: source.media_type, data: source.data } : null;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}
function contentOfPersons(entry, id) {
  if (!entry || entry.isSidechain || entry.isMeta || entry.isCompactSummary) return null;
  if (entry.type === 'user' && entry.uuid === id && entry.message) return notThePersons({ type: 'user', message: entry.message, origin: entry.origin?.kind }) ? null : entry.message.content;
  const queued = queuedMessage(entry);
  return queued?.uuid === id ? queued.message.content : null;
}

// ---- a page of history ----
// With `fill` a page goes on past `limit` until it shows enough to fill a screen: this many messages with text of the conversation, or this many
// messages of the main thread, or about this much answer, whichever comes first.
const FILL_TEXTS = 12;
const FILL_MAX_MESSAGES = 400;
const FILL_MAX_BYTES = 1.5 * 1024 * 1024;

// Whether a message of the main thread shows as text: what the person said, or an answer with text.
function showsText(message) {
  const { content } = message.message;
  const list = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content.filter(Boolean) : [];
  if (message.type === 'assistant') return list.some(block => block.type === 'text' && String(block.text || '').trim());
  return !list.some(block => block.type === 'tool_result') && !notThePersons(message) && list.some(block => block.type === 'image' || (block.type === 'text' && String(block.text || '').trim()));
}

// One page: the newest without `before`, else what comes before the message with that uuid. `limit` counts messages of the main thread. The file is
// read from its end, only as far as the page needs. A page holds the messages of the sub-agents whose calls it holds, whenever they were written:
// each in its place by time, and those written after the page's newest message at its end. `next` is the cursor of the older page (a message of the
// main thread), or null. The server calls it in a worker thread (lib/chat-transcript-worker.js). `window`: the first part read, for the tests.
// `around`: the uuid of a message a search found: the page goes back from `before` until it holds that message and a few before it.
const AROUND_MARGIN = 10;
function historyPage(file, { before = null, limit = 100, fill = false, window, cut = null, around = null } = {}) {
  const none = { messages: [], next: null };
  if (!file) return none;
  const size = Math.min(500, Math.max(1, Math.floor(Number(limit)) || 100));
  const taken = []; // newest first
  const answered = new Map(); // call id -> the answer of a sub-agent call that was read and whose call was not (the answer is newer than the call)
  const agents = []; // { own, id, call (uuid), result (uuid), order (of the result, newest 0) }
  let texts = 0;
  let bytes = 0;
  let order = 0;
  let next = null;
  let skipping = Boolean(before);
  const ids = new Set(); // messages that were read: of two entries of one the newest stands, as in `parse`
  let past = -1; // messages taken since `around`
  const full = () => (around ? past >= AROUND_MARGIN : taken.length >= size && (!fill || texts >= FILL_TEXTS || taken.length >= FILL_MAX_MESSAGES || bytes >= FILL_MAX_BYTES));
  const add = (found, call) => {
    const own = agentMessages(file, found.agent).map(withoutData);
    agents.push({ ...found, own, call });
    if (fill) bytes += own.reduce((total, message) => total + Buffer.byteLength(JSON.stringify(message)), 0);
  };
  try {
    for (const entry of chainFromEnd(file, window, cut)) {
      const message = messageOf(entry, false);
      if (!message || ids.has(message.uuid)) continue;
      ids.add(message.uuid);
      const found = agentOf(message);
      if (found) answered.set(found.id, { ...found, result: message.uuid, order: order++ });
      if (skipping) {
        for (const block of blocks(message)) if (block.type === 'tool_use') answered.delete(block.id); // a newer page holds it
        if (message.uuid === before) skipping = false;
        continue;
      }
      if (full()) { next = taken[taken.length - 1].uuid; break; }
      const out = withoutData(message);
      taken.push(out);
      if (past >= 0 || message.uuid === around) past += 1;
      for (const block of blocks(message)) {
        if (block.type !== 'tool_use' || !answered.has(block.id)) continue;
        add(answered.get(block.id), message.uuid);
        answered.delete(block.id);
      }
      if (fill) {
        texts += showsText(out) ? 1 : 0;
        bytes += Buffer.byteLength(JSON.stringify(out));
      }
    }
    if (skipping) return none;
    // An answer whose call is nowhere in the conversation: the oldest page takes it, so that nothing is lost.
    if (next === null) for (const found of answered.values()) add(found, null);
  } catch {
    return none;
  }
  const page = taken.reverse();
  if (!page.length) return none;
  const index = new Map(page.map((message, i) => [message.uuid, i]));
  const after = new Map();
  for (const { own, id, call, result } of agents.sort((a, b) => b.order - a.order)) {
    const answer = index.has(result) ? index.get(result) : page.length;
    place(after, page, own, { call: index.has(call) ? index.get(call) : Math.max(0, answer - 1), floor: answer - 1, id });
  }
  return { messages: merged(page, inTimeOrder(after), 0, page.length), next };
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
        const queued = entry && typeof entry.uuid === 'string' ? queuedMessage(entry) : null;
        if (queued) return queued.uuid;
      }
      if (length >= size || window >= TAIL_MAX) return null;
    }
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

// ---- where a rewind or a fork may cut ----
// The person's message `id` in the conversation: { at (the entry before it; null when nothing of the conversation is before it), count (the person's
// messages from it on), reason: null | 'mid-turn' (it was handed to Claude while a turn ran) | 'compacted' (the context was compacted after it) }.
// null when the message is not there.
const persons = message => message && message.type === 'user' && !notThePersons(message) && showsText(message);
function rewindPoint(file, { id, cut = null } = {}) {
  if (!file) return null;
  let count = 0;
  let compacted = false;
  let found = null;
  for (const entry of chainFromEnd(file, WINDOW_FIRST, cut)) {
    if (found) {
      if (messageOf(entry, false)) return found;
      continue;
    }
    if (entry.isCompactSummary || entry.subtype === 'compact_boundary') compacted = true;
    const message = messageOf(entry, false);
    if (!message) continue;
    if (persons(message)) count += 1;
    if (message.uuid !== id || message.type !== 'user') continue;
    const at = entry.parentUuid || entry.logicalParentUuid || null;
    found = { at, count, reason: entry.type === 'attachment' ? 'mid-turn' : compacted ? 'compacted' : null };
  }
  return found ? { ...found, at: null } : null;
}
// The newest entry of the conversation: what a fork of the whole chat keeps. null when there is none.
function chainLeaf(file, { cut = null } = {}) {
  if (!file) return null;
  try {
    for (const entry of chainFromEnd(file, WINDOW_FIRST, cut)) if (messageOf(entry, false)) return entry.uuid;
  } catch { /* no file */ }
  return null;
}

module.exports = { rewindPoint, chainLeaf, entriesFromEnd, FILL_TEXTS, FILL_MAX_MESSAGES, FILL_MAX_BYTES, historyPage, readMessages, readConversation, lastMessageUuid, parse, notThePersons, pictureOf };
