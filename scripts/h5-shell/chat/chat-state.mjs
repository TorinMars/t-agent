// The pure state of a Claude chat view ("Reducer" in docs/design/claude-chat-page.md): it turns the snapshot, the history and the events of the
// contract into the items of the transcript, and `toRows` turns those into the rows that are drawn. No DOM, no requests: test/claude-chat-state.test.js.
import { AGENT_TOOLS, LIVE_TASKS, agentReport, changedFiles } from './chat-format.mjs';
import { RECORD_TOOL, decisionOfCall, decisionsOf, isDecisionTool } from './decision-model.mjs';
import { asks, groupOpen, groupResults, isBoundary, isOpen, isResult, split } from './background-turns.mjs';

export function createChat() {
  return {
    items: [], held: [], pictures: false, queue: [], sendNow: false, pending: [], orphans: {}, gone: [],
    state: 'none', error: null, turnStartedAt: null, info: null, sessionId: null,
    lastSeq: 0, historyNext: null, loaded: false, reset: 0, woke: false,
    todos: [], tasks: [], usage: null, // the session's to-do list, background tasks and last turn (the server's `todos`, `tasks`, `usage`)
    browserAnswers: [], // how the browser questions of this session ended (`browser_answers`): its step rows
    decisions: null, mine: {}, // the server's `decisions` (null: an engine without them) and what this page did and has no answer for yet
  };
}

const ACTIVE = new Set(['starting', 'running', 'waiting']);
export const isActive = state => ACTIVE.has(state);

const textOf = content => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(block => (block && block.type === 'text' ? String(block.text || '') : '')).filter(Boolean).join('\n');
};
const imagesOf = content => (Array.isArray(content) ? content.filter(block => block && block.type === 'image').length : 0);
// The attached files of a message that are no pictures: the page cannot put them back into its box ("Edit").
const documentsOf = content => (Array.isArray(content) ? content.filter(block => block && block.type === 'document').length : 0);
// The sizes of the pictures of a user message of history, or null from an engine that sends none (the page then says "N images").
const picturesOf = content => {
  const images = Array.isArray(content) ? content.filter(block => block && block.type === 'image') : [];
  return images.length && images.every(block => block.size !== undefined) ? images.map(block => block.size) : null;
};
const stamp = value => {
  const number = typeof value === 'number' ? value : Date.parse(value || '');
  return Number.isFinite(number) && number > 0 ? number : null;
};

// Text the transcript keeps as a "user" message that the person never typed: reminders and command wrappers. `human`: Claude Code says the person sent it.
function userText(raw, human = false) {
  let text = String(raw).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  if (!text || text.startsWith('Caveat:') || text.startsWith('<local-command') || /^<bash-std(out|err)>[\s\S]*<\/bash-std(out|err)>$/.test(text)) return { skip: true };
  if (text.startsWith('[Request interrupted')) return { note: 'Interrupted' };
  if (text.startsWith('This session is being continued from a previous conversation')) return { divider: 'Context compacted' };
  const command = /<command-name>([\s\S]*?)<\/command-name>/.exec(text);
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text);
    text = [command[1].trim(), args ? args[1].trim() : ''].filter(Boolean).join(' ');
  }
  const bash = /^<bash-input>([\s\S]*)<\/bash-input>$/.exec(text); // a `!` command of the terminal view
  if (bash) text = `! ${bash[1].trim()}`;
  // Claude Code wraps what the person pasted in tags; the paste is theirs, the tags are not.
  if (human) text = text.replace(/<\/?pasted_content(?: id="[^"<>]*")?>/g, '').trim();
  return { text };
}

// ── Background task notices ──
// When a background task ends, Claude Code writes a `user` entry that holds a <task-notification> element ("History" in docs/design/claude-chat.md).
// The conversation shows one dim note for it, never the person's message.
const NOTICE = /<task-notification>[\s\S]*?<\/task-notification>/g;
// For an entry without an origin: the message as a whole is one such element (a message that only names the tag is the person's).
const WHOLE_NOTICE = /^<task-notification>(?:(?!<\/task-notification>)[\s\S])*<\/task-notification>$/;
const tagOf = (xml, name) => { const found = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml); return found ? found[1].trim() : ''; };
const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'", '&amp;': '&' };
function noticeNote(status, summary) {
  const said = String(summary || '').replace(/&(?:lt|gt|quot|apos|amp);/g, entity => ENTITIES[entity]).replace(/\s+/g, ' ').trim();
  const failed = status === 'failed';
  const text = said || (failed ? 'Background task failed' : status === 'stopped' || status === 'killed' ? 'Background task stopped' : 'Background task finished');
  return { text, status: status || null, tone: failed ? 'error' : 'dim', raw: Boolean(said) }; // `raw`: Claude Code's own words, shown untranslated
}
// History and the live event can both tell of one end of a task: the same task within this time is one note.
const SAME_END_MS = 60000;
const sameEnd = (a, b) => a.task && a.task === b.task && (!a.at || !b.at || Math.abs(a.at - b.at) < SAME_END_MS);

function historyNotices(state, text, ctx) {
  const elements = text.match(NOTICE) || [''];
  return elements.reduce((next, xml, n) => append(next, {
    kind: 'note', key: `n:task:${ctx.uuid}:${n}`, detail: null, tag: null, task: tagOf(xml, 'task-id') || null, at: ctx.at,
    ...noticeNote(tagOf(xml, 'status'), tagOf(xml, 'summary')),
  }), state);
}

// Live, the `summary` of a sub-agent's end can be its report, which is for Claude and not for the person: the note says Claude Code's sentence, as
// history has it. A command's or monitor's summary is that sentence already. Of a task nothing is known about, only such a sentence is taken.
const AGENT_SENTENCE = /^Agent "[^\n]*" (?:finished|is waiting on its own background work|was stopped by (?:Claude|user)|failed(?:: [^\n]*)?)$/;
const TASK_SENTENCE = /^(?:Agent|Background|Monitor|Dynamic workflow)\b[^\n]*$/;
// A command reports its end with a `summary` too when it was not sent to the background (a long command of a sub-agent does): that is the command
// itself, not a sentence, and history has no notice for it. Only a command of the conversation that was started in the background counts without one.
function foregroundCommand(message, task, call) {
  const command = /bash|shell/i.test((task && task.type) || '') || (call && call.name === 'Bash');
  if (!command || TASK_SENTENCE.test(String(message.summary || '').trim())) return false;
  return !(call && (call.input.run_in_background || (task && task.background)));
}
const AGENT_ENDS = { failed: 'failed', stopped: 'was stopped', killed: 'was stopped' };
function liveSummary(message, task, call) {
  const summary = String(message.summary || '').trim();
  const agent = (call && AGENT_TOOLS.has(call.name)) || /agent/i.test((task && task.type) || '');
  if (!agent) return call || (task && task.type) || TASK_SENTENCE.test(summary) ? summary : '';
  if (AGENT_SENTENCE.test(summary)) return summary;
  // The call's description first: a record's one follows what the sub-agent does.
  const description = String((call && call.input.description) || (task && task.description) || '').trim();
  return description ? `Agent "${description}" ${AGENT_ENDS[message.status] || 'finished'}` : '';
}

// The live stream says the end of a task as a system event. Claude Code starts a turn for it, whose first entry is the notice, only when no turn runs:
// one that ends during a turn is handed to that turn and history has no entry of its own for it, so live shows none either. The ends of what a
// sub-agent started, ambient tasks and tasks closed at a resume have no notice in the conversation.
function liveNotice(state, message, at) {
  if (isActive(state.state) || message.skip_transcript || message.reason) return state;
  const task = state.tasks.find(entry => entry.id === message.task_id);
  const use = message.tool_use_id || (task && task.tool_use_id);
  const call = state.items.find(item => item.kind === 'tool' && item.id === use);
  if (call && call.parent) return state;
  if (foregroundCommand(message, task, call)) return state;
  const item = { kind: 'note', key: `n:task:live:${message.uuid || `${message.task_id}:${at}`}`, detail: null, tag: null, task: message.task_id || null, at, spent: (state.usage && state.usage.last_turn) || null, ...noticeNote(message.status, liveSummary(message, task, call)) };
  return state.items.some(entry => entry.key === item.key || (entry.kind === 'note' && sameEnd(entry, item))) ? state : append(state, item);
}

// ── Items ──
const indexOfKey = (items, key) => { for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].key === key) return i; return -1; };
const findLastIndex = (items, test) => { for (let i = items.length - 1; i >= 0; i -= 1) if (test(items[i])) return i; return -1; };
function replaceAt(state, index, patch) {
  const items = state.items.slice();
  items[index] = { ...items[index], ...patch };
  return { ...state, items };
}
const append = (state, item) => ({ ...state, items: [...state.items, item] });
let notes = 0;
function addNote(state, text, tone = 'dim', tag = null, detail = null) {
  const last = state.items[state.items.length - 1];
  const item = { kind: 'note', key: `n:${tag || 'x'}:${notes += 1}`, text, tone, tag, detail };
  if (last && last.kind === 'note' && tag && last.tag === tag) return replaceAt(state, state.items.length - 1, { text, tone, detail });
  return append(state, item);
}

function resultOf(block, extra) {
  const text = textOf(block.content);
  const error = Boolean(block.is_error);
  const data = extra && typeof extra === 'object' ? extra : null;
  const exit = error ? /^(?:Error: )?Exit code (\d+)/.exec(text) : null;
  return {
    ...(data && data.answers && typeof data.answers === 'object' ? { answers: data.answers } : {}), // AskUserQuestion
    text: data && typeof data.stdout === 'string' && !error ? [data.stdout, data.stderr].filter(Boolean).join('\n') : text,
    error, exit: exit ? Number(exit[1]) : null, images: imagesOf(block.content),
  };
}
const applyResult = (tool, result, at) => ({ ...tool, status: result.error ? 'error' : 'done', result: AGENT_TOOLS.has(tool.name) ? { ...result, text: agentReport(result.text) } : result, endedAt: at || tool.endedAt || null });

function toolResult(state, block, extra, at) {
  const result = resultOf(block, extra);
  const index = indexOfKey(state.items, `t:${block.tool_use_id}`);
  if (index < 0) return { ...state, orphans: { ...state.orphans, [block.tool_use_id]: { result, at } } };
  return replaceAt(state, index, applyResult(state.items[index], result, at));
}

// A turn that began by itself, without the person and without a note (a monitor's line): what comes is marked as a turn of its own, so that the
// reply before it stays as it was. `woke` is set when the state goes to running and read at the first item of the turn.
function unprompted(state, parent) {
  if (!state.woke || parent) return state;
  const last = state.items[findLastIndex(state.items, item => !item.parent && (item.kind === 'user' || item.kind === 'text' || isBoundary(item)))];
  const out = { ...state, woke: false };
  return last && last.kind === 'text' ? append(out, { kind: 'turn', key: `turn:${state.items.length}:${last.key}`, spent: (state.usage && state.usage.last_turn) || null }) : out;
}

// One finished block of an assistant message. A block that was built from deltas is replaced by the final one (same key, so its row stays).
function assistantBlock(state, message, block, ctx, n) {
  const messageId = message.id || ctx.uuid || '';
  if (block.type === 'text' || block.type === 'thinking') {
    const kind = block.type === 'text' ? 'text' : 'thinking';
    const text = String((kind === 'text' ? block.text : block.thinking) || '');
    const streaming = state.items.findIndex(item => item.streaming && item.messageId === messageId && item.kind === kind);
    if (streaming >= 0) return replaceAt(state, streaming, { text: text || state.items[streaming].text, streaming: false, doneAt: ctx.at, uuid: ctx.uuid, time: ctx.at });
    if (kind === 'text' && !text.trim()) return state;
    if (state.items.some(item => item.kind === kind && item.messageId === messageId && item.text === text)) return state;
    return append(unprompted(state, ctx.parent), { kind, key: `a:${ctx.uuid || messageId}:${n}:${kind}`, messageId, text, streaming: false, parent: ctx.parent, at: ctx.startedAt || null, doneAt: ctx.startedAt ? ctx.at : null, uuid: ctx.uuid, time: ctx.at });
  }
  if (block.type === 'tool_use' || block.type === 'server_tool_use' || block.type === 'mcp_tool_use') {
    const key = `t:${block.id}`;
    const index = indexOfKey(state.items, key);
    if (index >= 0) return replaceAt(state, index, { input: block.input || {} });
    let tool = { kind: 'tool', key, id: block.id, name: String(block.name || 'Tool'), input: block.input || {}, parent: ctx.parent, status: 'running', result: null, startedAt: ctx.at, endedAt: null, messageId };
    const orphan = state.orphans[block.id];
    let next = state;
    if (orphan) {
      tool = applyResult(tool, orphan.result, orphan.at);
      const orphans = { ...state.orphans };
      delete orphans[block.id];
      next = { ...state, orphans };
    }
    return append(unprompted(next, ctx.parent), tool);
  }
  return state;
}

function assistant(state, message, ctx) {
  if (!message || !Array.isArray(message.content)) return state;
  let next = state;
  message.content.forEach((block, n) => { if (block) next = assistantBlock(next, message, block, ctx, n); });
  if (message.stop_reason === 'refusal') next = addNote(next, 'Claude declined to answer this request', 'error', 'refusal');
  return next;
}

// A `user` message of the SDK or of the transcript: tool results, or (from the history only) what the person wrote.
function userMessage(state, message, ctx, extra, fromHistory, origin = null) {
  const content = message && message.content;
  const results = Array.isArray(content) ? content.filter(block => block && block.type === 'tool_result') : [];
  if (results.length) return results.reduce((next, block) => toolResult(next, block, results.length === 1 ? extra : null, ctx.at), state);
  if (!fromHistory || ctx.parent) return state;
  const said = textOf(content);
  const bare = said.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
  const shell = (!origin || origin === 'human') && shellHistory(state, bare, ctx);
  if (shell) return shell;
  if (origin === 'task-notification' || (!origin && WHOLE_NOTICE.test(bare))) return historyNotices(state, bare, ctx);
  const read = userText(said, origin === 'human');
  const images = imagesOf(content);
  // Any other origin than the person: only what Claude Code's own text stands for is shown.
  if (origin && origin !== 'human' && !read.note && !read.divider) return state;
  if (read.skip && !images) return state;
  if (read.note) return addNote(state, read.note, 'dim', 'interrupted'); // one note with the turn's own result
  if (read.divider) return append(state, { kind: 'divider', key: `d:${ctx.uuid}`, text: read.divider });
  return append(state, { kind: 'user', key: `u:${ctx.uuid}`, id: ctx.uuid, text: read.text || '', images, ...(documentsOf(content) ? { documents: documentsOf(content) } : {}), ...(picturesOf(content) ? { pictures: picturesOf(content) } : {}), at: ctx.at, fromHistory: true });
}

function delta(state, event) {
  if (event.kind !== 'text' && event.kind !== 'thinking') return state; // tool input: the finished call draws the line
  const key = `d:${event.message_id}:${event.index}`;
  const index = indexOfKey(state.items, key);
  if (index >= 0) {
    const item = state.items[index];
    return item.streaming ? replaceAt(state, index, { text: item.text + String(event.text || '') }) : state;
  }
  // A block that is already final (history read after the delta was made) is not built a second time.
  if (state.items.some(item => item.messageId === event.message_id && item.kind === event.kind && !item.streaming && item.text.startsWith(String(event.text || '')) && event.text)) return state;
  return append(unprompted(state, event.parent_tool_use_id), { kind: event.kind, key, messageId: event.message_id, text: String(event.text || ''), streaming: true, parent: event.parent_tool_use_id || null, at: event.at || null, doneAt: null });
}

// ── `!` commands ──
// The person's command and what it answered, as the server sends it live (`shell`) or as the transcript keeps it (two `user` messages).
const SHELL_IN = /^<bash-input>([\s\S]*)<\/bash-input>$/;
const SHELL_OUT = /^<bash-stdout>([\s\S]*?)<\/bash-stdout>\s*(?:<bash-stderr>([\s\S]*?)<\/bash-stderr>)?$/;
const unsafe = text => String(text || '').replace(/<\\\/(bash-(?:stdout|stderr|input))>/g, '</$1>');
function shellItem(run) {
  return {
    kind: 'shell', key: `sh:${run.id}`, id: run.id, command: String(run.command || ''), status: run.status === 'running' ? 'running' : 'done', at: run.at || null,
    stdout: run.stdout || '', stderr: run.stderr || '', exitCode: run.exit_code || 0, stopped: Boolean(run.stopped), timedOut: Boolean(run.timed_out),
    truncated: Boolean(run.truncated), durationMs: run.duration_ms ?? null,
  };
}
function shellEvent(state, run) {
  if (!run || !run.id) return state;
  const item = shellItem(run);
  const index = indexOfKey(state.items, item.key);
  return index >= 0 ? replaceAt(state, index, { ...item, at: state.items[index].at || item.at }) : append(state, item);
}
// A history entry that is one of the two messages of a command; null when it is neither.
function shellHistory(state, said, ctx) {
  const input = SHELL_IN.exec(said);
  if (input) return append(state, { ...shellItem({ id: ctx.uuid, command: unsafe(input[1]).trim(), at: ctx.at, status: 'done' }), waits: true });
  const output = SHELL_OUT.exec(said);
  if (!output) return null;
  const index = findLastIndex(state.items, item => item.kind === 'shell' && item.waits);
  if (index < 0) return state;
  const stderr = unsafe(output[2]).split('\n');
  const end = /^Exit code (\d+)$|^Command (was stopped|timed out)$/.exec(stderr[stderr.length - 1] || '');
  if (end) stderr.pop();
  return replaceAt(state, index, {
    waits: false, stdout: unsafe(output[1]), stderr: stderr.join('\n'), exitCode: end && end[1] ? Number(end[1]) : end ? 1 : 0,
    stopped: Boolean(end && end[2] === 'was stopped'), timedOut: Boolean(end && end[2] === 'timed out'),
  });
}

// ── SDK messages ──
// A line of Claude Code's own about how a turn ended, for its developers: it is never shown.
const INTERNAL_LINE = /^\s*\[ede_diagnostic\]/;
const reasonOf = text => String(text || '').split('\n').find(line => line.trim() && !INTERNAL_LINE.test(line)) || '';
function resultMessage(state, message) {
  const failed = message.subtype !== 'success' || message.is_error;
  if (!failed) return state;
  const errors = (Array.isArray(message.errors) ? message.errors : []).map(reasonOf).filter(Boolean);
  const reason = message.subtype === 'error_max_turns' ? 'The turn reached its limit of steps'
    : message.subtype === 'error_max_budget_usd' ? 'The turn reached its spending limit' : 'The turn ended with an error';
  const detail = errors[0] || (typeof message.result === 'string' ? reasonOf(message.result) : '');
  // `stopped_by_person`: the server's mark; the words are for a stop it did not ask for itself.
  if (message.stopped_by_person || /interrupt|abort/i.test(detail)) return addNote(state, 'Interrupted', 'dim', 'interrupted');
  return addNote(state, reason, 'error', 'result', detail.slice(0, 300) || null);
}

function sdk(state, message, at) {
  if (!message || typeof message !== 'object') return state;
  const ctx = { at, parent: message.parent_tool_use_id || null, uuid: message.uuid };
  if (message.type === 'assistant') return assistant(state, message.message, ctx);
  if (message.type === 'user') return userMessage(state, message.message, ctx, message.tool_use_result, false);
  if (message.type === 'result') return resultMessage(state, message);
  if (message.type === 'rate_limit_event') {
    const status = message.rate_limit_info && message.rate_limit_info.status;
    if (status === 'rejected') return addNote(state, 'Usage limit reached', 'error', 'rate');
    // Said by the status line, not by a line of the conversation; an answer that is allowed again takes it back.
    if (status === 'allowed_warning') return { ...state, limit: { utilization: Number(message.rate_limit_info.utilization) || null } };
    return status === 'allowed' && state.limit ? { ...state, limit: null } : state;
  }
  if (message.type === 'auth_status') return message.error ? addNote(state, 'Sign-in problem', 'error', 'auth', String(message.error).slice(0, 300)) : state;
  if (message.type !== 'system') return state; // unknown types are ignored
  if (message.subtype === 'task_notification') return liveNotice(state, message, at);
  if (message.subtype === 'compact_boundary') return append(state, { kind: 'divider', key: `d:${message.uuid || (notes += 1)}`, text: 'Context compacted' });
  if (message.subtype === 'api_retry') return addNote(state, 'Retrying the API request', 'dim', 'retry', `${message.attempt}/${message.max_retries}`);
  if (message.subtype === 'model_refusal_fallback') return addNote(state, 'Claude declined; answering with another model', 'dim', 'refusal', message.fallback_model || null);
  if (message.subtype === 'model_refusal_no_fallback') return addNote(state, 'Claude declined to answer this request', 'error', 'refusal', message.api_refusal_explanation || null);
  return state;
}

// ── The queue ──
// The server holds a message until it hands it to Claude: the `user` event says that. Until then it is a queued row at the end.
function userEvent(state, event) {
  if (state.gone.includes(event.id)) return state;
  const at = event.at || null;
  const item = { kind: 'user', key: `u:${event.id}`, id: event.id, text: String(event.text || ''), images: Number(event.images) || 0, source: event.source || 'page', at, pending: false };
  if (Array.isArray(event.pictures)) item.pictures = event.pictures;
  if (event.files?.length) item.documents = event.files.length;
  const next = { ...state, held: state.held.filter(entry => entry.id !== event.id), queue: state.queue.filter(entry => entry.id !== event.id) };
  const index = indexOfKey(next.items, item.key);
  if (index >= 0) return replaceAt(next, index, { pending: false });
  // The same message as the transcript already gave (its own uuid there).
  if (next.items.some(entry => entry.kind === 'user' && entry.fromHistory && entry.text === item.text && entry.at && at && Math.abs(entry.at - at) < 30000)) return next;
  return append(next, item);
}

const heldItem = entry => ({ kind: 'user', key: `u:${entry.id}`, id: entry.id, text: String(entry.text || ''), images: Number(entry.images) || 0, pending: false });
function queueEvent(state, event) {
  const queue = Array.isArray(event.items) ? event.items : [];
  const queued = new Set(queue.map(entry => entry.id));
  const before = new Set(state.queue.map(entry => entry.id));
  // One that left the queue was handed over (its `user` event adds it) or taken back.
  const held = state.held.filter(item => queued.has(item.id) || !before.has(item.id));
  const known = new Set([...held, ...state.items].map(item => item.id));
  // A message that another device sent and that waits.
  return { ...state, queue, sendNow: Boolean(event.send_now), held: [...held, ...queue.filter(entry => !known.has(entry.id) && !state.gone.includes(entry.id)).map(heldItem)] };
}

// The calls whose sub-calls go on after the turn: the sub-agents that work in the background, and the sub-agents they started.
function behind(tasks, items) {
  const ids = new Set(tasks.filter(task => task.background && LIVE_TASKS.has(task.status) && task.tool_use_id).map(task => task.tool_use_id));
  if (ids.size) for (const item of items) if (item.kind === 'tool' && ids.has(item.parent)) ids.add(item.id);
  return ids;
}
// A call that still looks as if it ran, though neither the turn nor a background sub-agent can end it any more.
function cut(items, tasks) {
  const goOn = behind(tasks, items);
  return item => item.kind === 'tool' && item.status === 'running' && !goOn.has(item.parent);
}

function finish(state) {
  const stopped = cut(state.items, state.tasks);
  if (!state.items.some(item => item.streaming || stopped(item))) return state;
  return { ...state, items: state.items.map(item => (item.streaming ? { ...item, streaming: false } : stopped(item) ? { ...item, status: 'stopped' } : item)) };
}

function setState(state, next) {
  const out = { ...state, state: next.state || 'none', error: next.error || null, turnStartedAt: stamp(next.turn_started_at) || (isActive(next.state) ? state.turnStartedAt : null) };
  if (isActive(out.state)) return !isActive(state.state) && state.loaded ? { ...out, woke: true } : out;
  return finish({ ...out, woke: false });
}

function addRequest(state, request) {
  if (!request || state.pending.some(entry => entry.id === request.id)) return state;
  return { ...state, pending: [...state.pending, request] };
}
const dropRequest = (state, id) => ({ ...state, pending: state.pending.filter(entry => entry.id !== id) });

function applyEvent(state, event) {
  switch (event.type) {
    case 'sdk': return sdk(state, event.message, event.at || null);
    case 'delta': return delta(state, event);
    case 'user': return userEvent(state, event);
    case 'request': return addRequest(state, event.request);
    case 'request_resolved': return dropRequest(state, event.id);
    case 'state': return setState(state, event);
    case 'queue': return queueEvent(state, event);
    case 'todos': return { ...state, todos: Array.isArray(event.todos) ? event.todos : [] };
    case 'tasks': {
      const out = { ...state, tasks: Array.isArray(event.tasks) ? event.tasks : [] };
      // A background sub-agent that ended after the turn takes its open calls with it.
      return isActive(out.state) ? out : finish(out);
    }
    case 'shell': return shellEvent(state, event.shell);
    case 'usage': return { ...state, usage: event.usage || null };
    case 'browser_answers': return { ...state, browserAnswers: Array.isArray(event.browser_answers) ? event.browser_answers : [] };
    case 'decisions': return { ...state, decisions: Array.isArray(event.decisions) ? event.decisions : null };
    case 'info': return { ...state, info: { ...state.info, ...event.info }, sessionId: (event.info && event.info.session_id) || state.sessionId };
    default: return state;
  }
}

// History is older than everything that is already there, so it goes in front of it. The same block or message is not shown twice.
function history(state, action) {
  let page = createChat();
  page.orphans = state.orphans;
  for (const entry of Array.isArray(action.messages) ? action.messages : []) {
    if (!entry || !entry.message) continue;
    const at = stamp(entry.timestamp);
    const ctx = { at, startedAt: null, parent: entry.parent_tool_use_id || null, uuid: entry.uuid };
    if (entry.type === 'assistant') page = assistant(page, entry.message, ctx);
    else if (entry.type === 'user') page = userMessage(page, entry.message, ctx, entry.tool_use_result, true, entry.origin || null);
  }
  // Results of the newer page that had no call yet.
  const keys = new Set(state.items.map(item => item.key));
  const users = new Set([...state.items, ...state.held].filter(item => item.kind === 'user').map(item => item.id));
  const blocks = new Set(state.items.filter(item => item.messageId && item.kind !== 'tool').map(item => `${item.messageId}|${item.kind}|${item.text}`));
  const stopped = cut([...page.items, ...state.items], state.tasks);
  const ended = state.items.filter(item => item.kind === 'note' && item.task);
  const older = page.items.filter(item => !keys.has(item.key) && !(item.kind === 'note' && ended.some(note => sameEnd(note, item))) && !(item.kind === 'user' && users.has(item.id)) && !(item.messageId && blocks.has(`${item.messageId}|${item.kind}|${item.text}`)))
    .map(item => (!isActive(state.state) && stopped(item) ? { ...item, status: 'stopped' } : item));
  const added = new Set(older.filter(item => item.kind === 'tool').map(item => item.id));
  const orphans = Object.fromEntries(Object.entries(page.orphans).filter(([id]) => !added.has(id)));
  return { ...state, items: [...older, ...state.items], orphans, historyNext: action.next || null, loaded: true };
}

export function reduce(state, action) {
  switch (action.type) {
    case 'snapshot': {
      const snap = action.snapshot || {};
      const tasks = Array.isArray(snap.tasks) ? snap.tasks : [];
      let next = setState({ ...state, tasks }, snap.state && typeof snap.state === 'object' ? snap.state : { state: snap.state, error: snap.error, turn_started_at: snap.turn_started_at });
      next = { ...next, pictures: Boolean(snap.pictures), info: snap.info || next.info, sessionId: snap.session_id || next.sessionId, lastSeq: Number(snap.last_seq) || 0, pending: Array.isArray(snap.pending) ? snap.pending : [], todos: Array.isArray(snap.todos) ? snap.todos : [], usage: snap.usage || null, decisions: Array.isArray(snap.decisions) ? snap.decisions : null, browserAnswers: Array.isArray(snap.browser_answers) ? snap.browser_answers : [], woke: false };
      const queue = Array.isArray(snap.queue) ? snap.queue : [];
      return (Array.isArray(snap.shells) ? snap.shells : []).reduce(shellEvent, { ...next, queue, sendNow: Boolean(snap.send_now), held: queue.map(heldItem) });
    }
    case 'history': return history(state, action);
    case 'event': {
      const event = action.event;
      if (!event || typeof event !== 'object') return state;
      if (event.type === 'reset') return { ...createChat(), reset: state.reset + 1 };
      const seq = Number(event.seq) || 0;
      if (seq && seq <= state.lastSeq) return state; // already applied
      const next = applyEvent(state, event);
      return seq ? { ...next, lastSeq: seq } : next;
    }
    case 'terminalOnly': return append(state, { kind: 'terminal-only', key: `to:${state.items.length}:${action.at}`, command: action.command, at: action.at });
    case 'send': {
      const item = { kind: 'user', key: `u:${action.id}`, id: action.id, text: action.text, images: action.images || 0, source: 'page', at: action.at || null, pending: true };
      if (action.pictures) item.pictures = action.pictures;
      if (state.items.some(entry => entry.key === item.key) || state.held.some(entry => entry.id === item.id)) return state;
      return { ...state, held: [...state.held, item], sends: (state.sends || 0) + 1 }; // `sends`: the list goes to its end for each
    }
    case 'sent': {
      const index = state.held.findIndex(item => item.id === action.id);
      if (index < 0) return state;
      const held = state.held.slice();
      held[index] = { ...held[index], pending: false };
      return { ...state, held };
    }
    case 'sendFailed': return { ...state, items: state.items.filter(item => !(item.kind === 'user' && item.id === action.id && item.pending)), held: state.held.filter(item => item.id !== action.id) };
    case 'takenBack': return { ...state, gone: [...state.gone, action.id], held: state.held.filter(item => item.id !== action.id), queue: state.queue.filter(item => item.id !== action.id) };
    case 'resolved': return dropRequest(state, action.id);
    // What this page does to a decision, shown at once; `patch` null takes it back.
    case 'decisionMine': {
      const mine = { ...state.mine };
      if (action.patch) mine[action.id] = action.patch; else delete mine[action.id];
      return { ...state, mine };
    }
    // One decision as the server just answered it (`decision` null: it is not there any more).
    case 'decisionGot': {
      const mine = { ...state.mine };
      delete mine[action.id];
      const list = state.decisions && (action.decision ? state.decisions.map(entry => (entry.id === action.id ? action.decision : entry)) : state.decisions.filter(entry => entry.id !== action.id));
      return { ...state, mine, decisions: list };
    }
    default: return state;
  }
}

// ── Rows ──
// Two or more steps in a row (thoughts and calls) fold into one line; while the turn goes on they are listed as they are.
export const FOLD_MIN = 2;
// The calls of the to-do list: drawn as the one card of their turn, not as tool lines.
export const TODO_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList']);
const step = item => item.kind === 'thinking' || (item.kind === 'tool' && !AGENT_TOOLS.has(item.name) && item.name !== RECORD_TOOL && !TODO_TOOLS.has(item.name) && item.name !== 'AskUserQuestion' && item.name !== 'ExitPlanMode');

// The result of a sub-agent's call gets its own row after the steps, unless the last step already says it (the result holds that text). An error is
// always shown, and so is the result when the steps are not there (an earlier page of the history, a sub-agent in the background).
function agentResultDue(item, steps) {
  if (!AGENT_TOOLS.has(item.name) || !item.result || !item.result.text) return false;
  const last = steps && steps[steps.length - 1];
  return item.result.error || !(last && last.kind === 'text' && last.text.trim() && item.result.text.includes(last.text.trim()));
}

const lastTodoWrite = items => { for (let i = items.length - 1; i >= 0; i -= 1) if (items[i].name === 'TodoWrite' && Array.isArray(items[i].input.todos)) return items[i].input.todos; return null; };

// One card per turn that has to-do calls, at the place of the first of them (so it does not move while the turn goes on): the list the turn ended
// with; the newest card shows the session's list. A turn whose list cannot be known (only TaskCreate / TaskUpdate in an earlier turn) keeps its lines.
function todoCards(top, todos) {
  const turns = [[]];
  for (const item of top) {
    if (item.kind === 'user' || isBoundary(item)) turns.push([]);
    if (item.kind === 'tool' && TODO_TOOLS.has(item.name)) turns[turns.length - 1].push(item);
  }
  const used = turns.filter(calls => calls.length);
  const cards = new Map();
  const hidden = new Set();
  used.forEach((calls, index) => {
    const list = (index === used.length - 1 && todos.length ? todos : lastTodoWrite(calls) || []).filter(Boolean);
    if (!list.length) return;
    cards.set(calls[0].key, JSON.stringify(list.map(todo => [todo.status, todo.content])));
    for (const call of calls) hidden.add(call.key);
  });
  return { cards, hidden };
}

const countSteps = steps => (steps ? steps.filter(step => step.kind === 'tool').length : 0);

// What each finished turn changed, under its last answer, as JSON so that the row stays the same object to draw while nothing of it changes. The
// calls of its sub-agents belong to the turn too.
function changes(rows, state, live) {
  const turns = new Map(); // the key of the turn's message (or '') -> its calls
  const turnOf = new Map();
  let turn = '';
  for (const item of state.items) {
    if ((item.kind === 'user' && !item.parent) || isBoundary(item)) turn = item.key;
    if (item.kind !== 'tool') continue;
    const own = item.parent ? turnOf.get(item.parent) ?? turn : turn;
    turnOf.set(item.id, own);
    if (!turns.has(own)) turns.set(own, []);
    turns.get(own).push(item);
  }
  let shown = '';
  let at = null;
  const close = last => {
    const list = at && !(last && live) && turns.has(shown) ? changedFiles(turns.get(shown)) : null;
    if (list) at.changes = JSON.stringify(list);
    at = null;
  };
  for (const row of rows) {
    if (row.type === 'user' || row.type === 'bg' || row.type === 'bg-group' || row.type === 'turn') { close(false); shown = row.item.key; } else if (row.type === 'text' && !row.depth) at = row;
  }
  close(true);
}

// The foot of each finished turn (Copy, and on the person's last turn Retry and the turn's time and cost) goes under its last answer. A turn that a
// background result started has its own, so the reply before it keeps its text, its buttons and its reading help as they are; a background reply
// shown in full keeps its button row when newer results arrive.
function feet(rows, state, live) {
  const turns = [{ prompt: '', answers: [], at: -1, own: false, spent: null }];
  rows.forEach((row, index) => {
    const turn = turns[turns.length - 1];
    if (row.type === 'user') turns.push({ prompt: row.item.text, answers: [], at: -1, own: false, spent: null });
    else if (row.type === 'bg' || row.type === 'bg-group' || row.type === 'turn') turns.push({ prompt: '', answers: [], at: -1, own: true, full: Boolean(row.full), spent: row.item.spent || null });
    // A `!` command starts a turn of the person's when Claude answers it; there is nothing to send again.
    else if (row.type === 'shell') turns.push({ prompt: '', answers: [], at: -1, own: false, spent: null });
    else if (row.type === 'text' && !row.depth) { turn.answers.push(row); turn.at = index; }
  });
  const final = turns.length - 1;
  let persons = final;
  while (persons > 0 && turns[persons].own) persons -= 1;
  const usage = state.usage && state.usage.last_turn;
  turns.forEach((turn, n) => {
    if (turn.at < 0 || (live && n === final)) return;
    const at = rows[turn.at];
    at.foot = turn.answers.map(row => row.item.text).join('\n\n');
    // Every answer row of the turn knows the turn: reading help marks them all.
    const help = `${at.key}\n${at.foot}`;
    for (const row of turn.answers) row.help = help;
    if (n !== persons && n !== final && !turn.full) return;
    at.lastFoot = true;
    if (n === persons && turn.prompt) at.retry = turn.prompt;
    // What the turn took: the newest numbers for the newest turn, and for the person's turn before a background one those kept when it began.
    const took = n === final ? usage : turns[n + 1].spent;
    if (took) at.spent = [took.duration_ms || 0, (took.input_tokens || 0) + (took.output_tokens || 0), took.cost_usd || 0].join(' ');
  });
}

// The calls of the decision tools: a record_decision is the inline block at its place ("For the page" in docs/design/claude-chat-decisions.md), once
// per decision; the others, a refused call and every call on an engine without decisions draw nothing. -> the items that are drawn, and the blocks.
function decisionBlocks(state) {
  const blocks = new Map();
  if (!state.items.some(item => item.kind === 'tool' && isDecisionTool(item.name))) return { items: state.items, blocks };
  const list = decisionsOf(state);
  const seen = new Set();
  const items = state.items.filter(item => {
    if (item.kind !== 'tool' || !isDecisionTool(item.name)) return true;
    if (item.name !== RECORD_TOOL || !state.decisions || (item.result && item.result.error)) return false;
    let decision = decisionOfCall(list, item);
    if (!decision) {
      // No longer kept: what the call said, quietly. While it runs the list is not here yet.
      if (!item.result || !item.input || !item.input.question) return false;
      decision = { question: String(item.input.question), unknown: true };
    } else if (seen.has(decision.id)) return false;
    seen.add(decision.id);
    blocks.set(item.key, decision);
    return true;
  });
  return { items, blocks };
}

// A row for each browser question of the session that ended: after the call that asked, else at its time. One older than the loaded conversation waits
// for the page that holds it.
function browserRows(rows, state) {
  const timeOf = row => (row.item && (row.item.at || row.item.startedAt)) || (row.tools && row.tools[0] && row.tools[0].startedAt) || null;
  // A call inside a shut background line counts as that line's.
  const keyOf = id => (state.items.find(item => item.kind === 'tool' && item.id === id) || {}).key;
  const holds = (row, id) => (row.item && row.item.id === id) || Boolean(row.tools && row.tools.some(tool => tool.id === id)) || Boolean(row.holds && row.holds.split('\n').includes(keyOf(id)));
  for (const entry of [...(state.browserAnswers || [])].sort((a, b) => a.at - b.at)) {
    let at = entry.after ? rows.findIndex(row => holds(row, entry.after)) : -1;
    if (at < 0) {
      const first = rows.map(timeOf).find(Boolean);
      if (state.historyNext && first && entry.at < first) continue;
      at = -1;
      for (let i = 0; i < rows.length; i += 1) { const time = timeOf(rows[i]); if (time && time <= entry.at) at = i; }
      if (at < 0) at = rows.length - 1;
    }
    while (rows[at + 1] && rows[at + 1].type === 'browser') at += 1;
    const before = rows[at];
    // A row of a background turn stays one.
    const inside = before && (before.bg || before.quiet) ? { bg: before.bg, quiet: before.quiet, ...(before.full ? { full: true } : null), ...(before.grouped ? { grouped: true } : null) } : null;
    rows.splice(at + 1, 0, { type: 'browser', key: `browser:${entry.id}`, depth: 0, entry: JSON.stringify(entry), ...inside });
  }
}

// The rows that are drawn: items in order, sub-agent items indented under their call, runs of finished calls folded into one row.
// `open`: a Set of the keys of opened folds, calls, thoughts and to-do cards. `kept`: the background results seen on this visit, key -> { open, full }.
export function toRows(state, open = new Set(), kept = new Map()) {
  const calls = new Set(state.items.filter(item => item.kind === 'tool').map(item => item.id));
  const children = new Map();
  const top = [];
  const { items: drawn, blocks } = decisionBlocks(state);
  for (const item of drawn) {
    // A sub-agent's item whose call is not loaded (an older history page holds it) waits for it: it is never a message of the conversation itself.
    if (item.parent && !calls.has(item.parent)) continue;
    if (item.parent) {
      if (!children.has(item.parent)) children.set(item.parent, []);
      children.get(item.parent).push(item);
    } else top.push(item);
  }
  const { cards, hidden } = todoCards(top, state.todos || []);
  const rows = [];
  const live = isActive(state.state);
  const walk = (items, depth, tail) => {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (!depth && cards.has(item.key)) rows.push({ type: 'todos', key: `todo:${item.key}`, todos: cards.get(item.key), depth, open: open.has(`todo:${item.key}`) });
      if (!depth && hidden.has(item.key)) continue;
      if (!depth && step(item)) { // the steps of a sub-agent are listed one by one
        let end = i;
        while (end < items.length && step(items[end])) end += 1;
        if (end - i >= FOLD_MIN) {
          const tools = items.slice(i, end);
          const key = `f:${tools[0].key}`;
          // The steps that go on now (the last of the conversation) are a list of their own until the turn is over or the person opens them.
          rows.push({ type: 'fold', key, tools, depth, open: open.has(key), live: tail && live && end === items.length && !open.has(key) });
          if (open.has(key)) for (const tool of tools) push(tool, depth + 1);
          i = end - 1;
          continue;
        }
      }
      push(item, depth);
    }
  };
  const push = (item, depth) => {
    const own = item.kind === 'tool' ? children.get(item.id) : null;
    const decision = blocks.get(item.key);
    if (decision) { rows.push({ type: 'decision', key: item.key, item, depth, decisionId: decision.id, decision: JSON.stringify(decision) }); return; }
    rows.push({ type: item.kind, key: item.key, item, depth, open: open.has(item.key), children: countSteps(own) });
    if (own && (item.status === 'running' || open.has(item.key))) walk(own, depth + 1, live);
    if (item.kind === 'tool' && open.has(item.key) && agentResultDue(item, own)) rows.push({ type: 'result', key: `r:${item.key}`, item, depth: depth + 1 });
  };
  // A turn that a background result started is one line until it is opened. Results in a row are grouped (`groupResults`): the newest reply is shown
  // in full under its line, the others fold into a group line.
  const parts = split(top);
  const isRun = part => Boolean(part && part.marker && part.marker.kind !== 'turn');
  const describe = (part, n) => {
    const tail = n === parts.length - 1;
    const need = asks(part, { blocks, pending: tail && state.pending.length > 0 });
    const inside = part.items.length > 0;
    return {
      part, tail, key: part.marker.key, inside, waits: need.waits, errored: need.failed, running: tail && live && inside,
      failed: need.failed || part.marker.tone === 'error', reply: part.items.some(item => item.kind === 'text' && item.text.trim()),
    };
  };
  const result = (info, shown, grouped) => {
    const { part, key } = info;
    const marker = part.marker;
    const was = kept.get(key);
    const openNow = info.inside && isOpen(open, key, info.waits || info.errored || shown || Boolean(was && was.open));
    const full = openNow && !grouped && (shown || info.waits || Boolean(was && was.full));
    const extra = { ...(full ? { full: true } : null), ...(grouped ? { grouped: true } : null) };
    const row = { type: 'bg', key, item: marker, depth: 0, inside: info.inside, open: openNow, waits: info.waits, running: info.running, reply: info.reply, ...extra };
    const from = rows.length;
    rows.push(row);
    if (!openNow) { row.holds = part.items.map(item => item.key).join('\n'); return; }
    walk(part.items, 0, info.tail);
    for (let i = from + 1; i < rows.length; i += 1) Object.assign(rows[i], { bg: key }, extra);
  };
  for (let n = 0; n < parts.length; n += 1) {
    const part = parts[n];
    if (!part.marker) { walk(part.items, 0, n === parts.length - 1); continue; }
    if (part.marker.kind === 'turn') {
      const from = rows.length;
      rows.push({ type: 'turn', key: part.marker.key, item: part.marker, depth: 0 });
      walk(part.items, 0, n === parts.length - 1);
      for (let i = from + 1; i < rows.length; i += 1) rows[i].quiet = true;
      continue;
    }
    let end = n;
    while (isRun(parts[end])) end += 1;
    const run = parts.slice(n, end).map((entry, i) => describe(entry, n + i));
    n = end - 1;
    const { shown, entries } = groupResults(run, kept);
    for (const entry of entries) {
      if (entry.one !== undefined) { result(run[entry.one], entry.one === shown, false); continue; }
      const members = entry.group.map(i => run[i]);
      const keys = members.map(member => member.key);
      const opened = groupOpen(open, keys);
      // Keyed by its newest member: older pages put results in front, and the line that the view rests on stays the same one.
      const row = { type: 'bg-group', key: `g:${keys[keys.length - 1]}`, item: members[0].part.marker, depth: 0, members: keys.join('\n'), later: entry.later, open: opened };
      rows.push(row);
      if (opened) for (const member of members) result(member, false, true);
      else row.holds = members.flatMap(member => [member.key, ...member.part.items.map(item => item.key)]).join('\n');
    }
  }
  browserRows(rows, state);
  // What waits in the server's queue is drawn above the composer (ChatView.jsx); what was just sent and is on its way is a message already.
  const queued = new Set(state.queue.map(entry => entry.id));
  for (const item of state.held) if (!queued.has(item.id)) rows.push({ type: 'user', key: item.key, item, depth: 0 });
  feet(rows, state, live);
  changes(rows, state, live);
  for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i].type === 'turn') rows.splice(i, 1);
  // The person's last message shows its actions without being pointed at on a touch screen; the last row of all has room for them under it.
  for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i].type === 'user') { rows[i].lastUser = true; if (i === rows.length - 1) rows[i].atEnd = true; break; }
  // Where a new turn starts.
  for (let i = 0; i < rows.length; i += 1) rows[i].turn = i > 0 && (rows[i].type === 'user' || rows[i - 1].type === 'user');
  return rows;
}

// What waits in the queue, for the chips above the composer.
export const queuedMessages = state => state.queue.map(entry => ({ id: entry.id, text: String(entry.text || ''), images: Number(entry.images) || 0, documents: entry.files?.length || 0 }));

// The call that runs now, for the running line.
export function currentTool(state) {
  const index = findLastIndex(state.items, item => item.kind === 'tool' && item.status === 'running' && !item.parent && !isDecisionTool(item.name));
  return index >= 0 ? state.items[index] : null;
}

// The sub-agents of the conversation with their steps, for the side panel.
export function subAgents(state) {
  return state.items.filter(item => item.kind === 'tool' && AGENT_TOOLS.has(item.name))
    .map(item => ({ item, steps: state.items.filter(step => step.kind === 'tool' && step.parent === item.id) }));
}
