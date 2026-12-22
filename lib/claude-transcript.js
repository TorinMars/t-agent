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

// The messages of the sub-agents the given ones started, from the files Claude Code keeps beside the transcript
// (<id>/subagents/agent-<agent>.jsonl), each with the tool call it belongs to as `parent_tool_use_id` and placed before that call's result.
const MAX_AGENT_MESSAGES = 200;
function withSubagents(file, messages) {
  const out = [];
  for (const entry of messages) {
    const agent = entry.tool_use_result && entry.tool_use_result.agentId;
    const result = typeof agent === 'string' && /^[\w-]{1,100}$/.test(agent) && Array.isArray(entry.message.content) && entry.message.content.find(block => block && block.type === 'tool_result');
    if (result) {
      const own = readMessages(path.join(file.replace(/\.jsonl$/, ''), 'subagents', `agent-${agent}.jsonl`), { sidechain: true });
      for (const message of own.slice(-MAX_AGENT_MESSAGES)) out.push({ ...message, parent_tool_use_id: result.tool_use_id });
    }
    out.push(entry);
  }
  return out;
}

// The whole conversation, sub-agents included.
const readConversation = file => (file ? withSubagents(file, readMessages(file)) : []);

// One page: the newest without `before`, else what comes before the message with that uuid. `next` is the cursor of the older page, or null.
function historyPage(file, { before = null, limit = 100 } = {}) {
  const all = readMessages(file);
  const size = Math.min(500, Math.max(1, Math.floor(Number(limit)) || 100));
  let end = all.length;
  if (before) {
    end = all.findIndex(message => message.uuid === before);
    if (end < 0) return { messages: [], next: null };
  }
  const start = Math.max(0, end - size);
  const messages = all.slice(start, end);
  return { messages: file ? withSubagents(file, messages) : messages, next: start > 0 ? messages[0].uuid : null };
}

module.exports = { historyPage, readMessages, readConversation, parse };
