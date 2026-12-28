'use strict';
// Search in and export of one conversation ("Search and export" in docs/design/claude-chat.md), from its transcript. Run in a worker thread
// (lib/chat-transcript-worker.js), so a very long transcript never holds the server.
const { readConversation, notThePersons } = require('./claude-transcript');
const { redactLine } = require('./attention-run-log');

const MAX_QUERY = 200;
const BEFORE = 40;
const AFTER = 120;
const MAX_FIELD = 20000;

const textOf = content => (typeof content === 'string' ? content : (Array.isArray(content) ? content : []).filter(block => block && block.type === 'text').map(block => block.text).join('\n'));
const blocksOf = message => (typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : Array.isArray(message.content) ? message.content : []);

// Every searchable piece, oldest first.
function* pieces(messages) {
  // A sub-agent's piece names the message of the conversation it hangs from, and a result the name of its call.
  const calls = new Map();
  for (const entry of messages) for (const block of blocksOf(entry.message)) if (block.type === 'tool_use') calls.set(block.id, { name: block.name, uuid: entry.uuid, parent: entry.parent_tool_use_id });
  const anchorOf = entry => {
    let message = entry.uuid;
    for (let parent = entry.parent_tool_use_id; parent && calls.has(parent); parent = calls.get(parent).parent) message = calls.get(parent).uuid;
    return message;
  };
  for (const entry of messages) {
    let index = 0;
    const not = notThePersons(entry); // a background task's notice and the like is not found as something the person said
    for (const block of blocksOf(entry.message)) {
      const at = { uuid: entry.uuid, anchor: anchorOf(entry), id: `${entry.uuid}#${index++}`, parent_tool_use_id: entry.parent_tool_use_id, timestamp: entry.timestamp };
      if (block.type === 'text' && not) continue;
      if (block.type === 'text') yield { ...at, kind: entry.type, text: String(block.text || '') };
      else if (block.type === 'tool_use') yield { ...at, kind: 'tool_use', tool_name: block.name, tool_use_id: block.id, summary: summaryOf(block.input), text: `${block.name} ${JSON.stringify(block.input || {})}` };
      else if (block.type === 'tool_result') yield { ...at, kind: 'tool_result', tool_name: calls.get(block.tool_use_id)?.name, tool_use_id: block.tool_use_id, text: textOf(block.content) };
    }
  }
}

// Newest first; plain text, the case ignored. `before` is the `id` of the last match of the page before. -> { matches: [{ id, uuid, kind, tool_name?,
// snippet, ranges: [[start, end]], parent_tool_use_id, timestamp }], next }
// `kind`: 'you' | 'claude' | 'tools' (calls and their output), else all. A call whose summary (its command or path) matches shows that.
const KINDS = { you: ['user'], claude: ['assistant'], tools: ['tool_use', 'tool_result'] };
function search(file, { q, limit = 30, before = null, kind = null, cut = null } = {}) {
  const needle = new RegExp(String(q).slice(0, MAX_QUERY).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
  const size = Math.min(100, Math.max(1, Math.floor(Number(limit)) || 30));
  const all = [...pieces(readConversation(file, cut))].reverse().filter(piece => !KINDS[kind] || KINDS[kind].includes(piece.kind));
  let from = 0;
  if (before) {
    from = all.findIndex(piece => piece.id === before) + 1;
    if (!from) return { matches: [], next: null };
  }
  const matches = [];
  for (let i = from; i < all.length; i += 1) {
    const { text: full, summary, ...piece } = all[i];
    needle.lastIndex = 0;
    const text = summary && needle.test(summary) ? summary : full;
    needle.lastIndex = 0;
    const first = needle.exec(text);
    if (!first) continue;
    if (matches.length === size) return { matches, next: matches[size - 1].id };
    const start = Math.max(0, first.index - BEFORE);
    const snippet = text.slice(start, first.index + first[0].length + AFTER).replace(/[\r\n\t]/g, ' ');
    const ranges = [];
    needle.lastIndex = 0;
    for (let hit = needle.exec(snippet); hit && ranges.length < 5; hit = needle.exec(snippet)) ranges.push([hit.index, hit.index + hit[0].length]);
    matches.push({ ...piece, snippet, ranges });
  }
  return { matches, next: null };
}

// ---- export ----
const redact = text => String(text).split('\n').map(redactLine).join('\n');
const redactDeep = value => (typeof value === 'string' ? redact(value)
  : Array.isArray(value) ? value.map(redactDeep)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, key === 'data' && typeof item === 'string' && value.type === 'base64' ? '' : redactDeep(item)])) : value);

function cleaned(messages, thinking) {
  return messages.map(entry => {
    const content = typeof entry.message.content === 'string' ? entry.message.content
      : blocksOf(entry.message).filter(block => thinking || (block.type !== 'thinking' && block.type !== 'redacted_thinking')).map(block => (block.type === 'thinking' ? { type: 'thinking', thinking: block.thinking } : block));
    return { uuid: entry.uuid, type: entry.type, ...(entry.origin ? { origin: entry.origin } : {}), message: { role: entry.message.role, content: redactDeep(content) }, parent_tool_use_id: entry.parent_tool_use_id, timestamp: entry.timestamp };
  }).filter(entry => entry.message.content.length);
}

const fence = (text, language = '') => {
  const body = String(text).slice(0, MAX_FIELD);
  let marks = '```';
  while (body.includes(marks)) marks += '`';
  return `${marks}${language}\n${body}\n${marks}`;
};
const summaryOf = input => {
  const value = input && (input.command || input.file_path || input.pattern || input.url || input.description || input.query);
  return String(value || JSON.stringify(input || {})).split('\n')[0].slice(0, 120);
};

function markdown(title, messages) {
  const results = new Map();
  for (const entry of messages) for (const block of blocksOf(entry.message)) if (block.type === 'tool_result') results.set(block.tool_use_id, block);
  const out = [`# ${title}`];
  let speaker = '';
  const say = who => { if (who !== speaker) { speaker = who; out.push(`## ${who}`); } };
  for (const entry of messages) {
    if (entry.parent_tool_use_id) continue; // a sub-agent's work is inside its call
    const not = notThePersons(entry);
    for (const block of blocksOf(entry.message)) {
      if (block.type === 'text' && not) continue;
      if (block.type === 'text' && block.text) { say(entry.type === 'user' ? 'You' : 'Claude'); out.push(block.text); }
      else if (block.type === 'thinking' && block.thinking) { say('Claude'); out.push(`<details><summary>Thinking</summary>\n\n${block.thinking}\n\n</details>`); }
      else if (block.type === 'image') { say('You'); out.push('(an image)'); }
      else if (block.type === 'document') { say('You'); out.push(`(a document${block.title ? `: ${block.title}` : ''})`); }
      else if (block.type === 'tool_use') {
        say('Claude');
        const result = results.get(block.id);
        out.push(`- \`${block.name}\` ${summaryOf(block.input).replace(/[<>]/g, ' ')}${result && result.is_error ? ' (failed)' : ''}\n\n<details><summary>Details</summary>\n\n${fence(JSON.stringify(block.input || {}, null, 2), 'json')}${result ? `\n\n${fence(textOf(result.content))}` : ''}\n\n</details>`);
      }
    }
  }
  return `${out.join('\n\n')}\n`;
}

// -> the text of the download.
function exportConversation(file, { format, title, sessionId, thinking = false, now = Date.now(), cut = null } = {}) {
  const messages = cleaned(readConversation(file, cut), thinking);
  if (format === 'json') return `${JSON.stringify({ session_id: sessionId, title, exported_at: new Date(now).toISOString(), messages }, null, 2)}\n`;
  return markdown(title, messages);
}

module.exports = { search, exportConversation, MAX_QUERY };
