// The short words of a tool call and of the chat header ("Tool lines" in docs/design/claude-chat-page.md). Pure.

export const PREVIEW_LINES = 40;
const str = value => (typeof value === 'string' ? value : '');
const firstLine = value => str(value).split('\n').find(line => line.trim()) || '';
export const relativePath = (path, cwd) => (cwd && str(path).startsWith(`${cwd}/`) ? str(path).slice(cwd.length + 1) : str(path));
const countLines = value => (str(value) ? str(value).replace(/\n$/, '').split('\n').length : 0);

export function toolLabel(name) {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name || '');
  return mcp ? `${mcp[1]}: ${mcp[2]}` : String(name || 'Tool');
}

// Removed and added lines of one replacement: the lines both sides share at the start and the end are left out (one is kept as context).
export function diffLines(before, after) {
  const a = str(before) ? str(before).replace(/\n$/, '').split('\n') : [];
  const b = str(after) ? str(after).replace(/\n$/, '').split('\n') : [];
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const lines = [];
  if (head) lines.push({ sign: ' ', text: a[head - 1] });
  for (const text of a.slice(head, a.length - tail)) lines.push({ sign: '-', text });
  for (const text of b.slice(head, b.length - tail)) lines.push({ sign: '+', text });
  if (tail) lines.push({ sign: ' ', text: a[a.length - tail] });
  return lines;
}

const edits = input => (Array.isArray(input.edits) ? input.edits : [{ old_string: input.old_string, new_string: input.new_string }]);
export function editDiff(name, input = {}) {
  if (name === 'Write') return str(input.content) ? str(input.content).replace(/\n$/, '').split('\n').map(text => ({ sign: '+', text })) : [];
  if (name === 'NotebookEdit') return diffLines('', input.new_source);
  return edits(input).flatMap(edit => diffLines(edit && edit.old_string, edit && edit.new_string));
}

// { text, path?, plus?, minus? }: what follows the tool name on its line. `path`: a file the line can open.
export function toolSummary(name, input = {}, cwd = '') {
  const file = str(input.file_path) || str(input.path) || str(input.notebook_path);
  switch (name) {
    case 'Bash': return { text: firstLine(input.command) };
    case 'Read': {
      const from = Number(input.offset) || 0;
      const count = Number(input.limit) || 0;
      const range = from || count ? `:${from || 1}-${count ? (from || 1) + count - 1 : ''}` : '';
      return { text: `${relativePath(file, cwd)}${range}`, path: file || undefined };
    }
    case 'Edit': case 'MultiEdit': case 'Write': case 'NotebookEdit': {
      const diff = editDiff(name, input);
      return { text: relativePath(file, cwd), path: file || undefined, plus: diff.filter(line => line.sign === '+').length, minus: diff.filter(line => line.sign === '-').length };
    }
    case 'Grep': return { text: [str(input.pattern), input.path ? relativePath(input.path, cwd) : str(input.glob)].filter(Boolean).join('  ') };
    case 'Glob': return { text: [str(input.pattern), input.path ? relativePath(input.path, cwd) : ''].filter(Boolean).join('  ') };
    case 'WebFetch': return { text: str(input.url) };
    case 'WebSearch': return { text: str(input.query) };
    case 'Agent': case 'Task': return { text: str(input.description) || firstLine(input.prompt) };
    case 'AskUserQuestion': return { text: firstLine(Array.isArray(input.questions) && input.questions[0] ? input.questions[0].question : '') };
    case 'TodoWrite': {
      const todos = Array.isArray(input.todos) ? input.todos : [];
      const done = todos.filter(item => item && item.status === 'completed').length;
      return { text: `${done}/${todos.length}` };
    }
    default: {
      const value = Object.values(input || {}).find(entry => (typeof entry === 'string' && entry.trim()) || typeof entry === 'number');
      return { text: firstLine(String(value === undefined ? '' : value)).slice(0, 160) };
    }
  }
}

// ── An opened call ──
export const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
export const AGENT_TOOLS = new Set(['Agent', 'Task']);
// The sub-agent's type, shown on its call's line.
// A sub-agent's result without the note Claude Code can put before it for the main Claude ("[harness: subagent output matched ...]").
export const agentReport = text => String(text || '').replace(/^\s*\[harness: subagent output matched [^\]]*\]\s*/, '');
export const agentType = (name, input) => (AGENT_TOOLS.has(name) ? str(input && input.subagent_type) : '');

// The options of a search that its line does not show, in words: { words, arg } (a label of the dictionaries with `{1}`), or { raw } for one with no words.
const GREP_MODES = { content: 'Lines that match', files_with_matches: 'Only file names', count: 'Match counts' };
const OPTION_WORDS = {
  '-A': '{1} lines after', '-B': '{1} lines before', '-C': '{1} lines around', context: '{1} lines around', head_limit: 'At most {1} results',
  offset: 'Skips {1} results', type: 'File type: {1}', glob: 'Files: {1}', allowed_domains: 'Only from: {1}', blocked_domains: 'Not from: {1}',
};
const ON_WORDS = { '-i': 'Ignores case', multiline: 'Matches across lines' };
const ON_LINE = { Grep: ['pattern', 'path'], Glob: ['pattern', 'path'], WebFetch: ['url', 'prompt'], WebSearch: ['query'] };
function options(name, input) {
  const words = [];
  for (const [key, value] of Object.entries(input)) {
    if (ON_LINE[name].includes(key) || (name === 'Grep' && key === 'glob' && !input.path)) continue;
    if (value === undefined || value === null || value === '' || value === false || (Array.isArray(value) && !value.length)) continue;
    if (key === '-n' || key === '-o') continue; // only how the output is printed, which is there to see
    if (key === 'output_mode' && GREP_MODES[value]) words.push({ words: GREP_MODES[value] });
    else if (ON_WORDS[key] && value === true) words.push({ words: ON_WORDS[key] });
    else if (OPTION_WORDS[key]) words.push({ words: OPTION_WORDS[key], arg: Array.isArray(value) ? value.join(', ') : String(value) });
    else words.push({ raw: `${key}: ${typeof value === 'object' ? JSON.stringify(value) : value}` });
  }
  return words;
}
const TODO_MARKS = { completed: ['\u2713', 'Done'], in_progress: ['\u25b8', 'In progress'], pending: ['\u25cb', 'To do'] };

// The answer to each question: from the structured result, else from the words Claude Code gives Claude ("question"="answer").
function answersOf(questions, result) {
  if (!result || result.error) return questions.map(() => '');
  return questions.map(question => {
    const known = result.answers && result.answers[question];
    if (known !== undefined && known !== null) return Array.isArray(known) ? known.join(', ') : String(known);
    const at = result.text.indexOf(`"${question}"="`);
    if (at < 0) return '';
    const from = at + question.length + 4;
    const end = result.text.indexOf('"', from);
    return end < 0 ? '' : result.text.slice(from, end);
  });
}

// What an opened call shows, in order: parts of the kinds `diff`, `code` (text), `prompt` (text, clamped), `plan` (Markdown), `options`, `todos`,
// `answers` and `output` (text, error). Input as raw JSON only for a tool this page does not know. A sub-agent's result is not here: it follows
// the sub-agent's steps (chat-state.mjs `toRows`).
export function toolDetail(name, input = {}, result = null) {
  const parts = [];
  const output = () => { if (result && result.text) parts.push({ kind: 'output', text: result.text, error: result.error }); };
  const failure = () => { if (result && result.error) output(); };
  if (EDIT_TOOLS.has(name)) {
    parts.push({ kind: 'diff', lines: editDiff(name, input) });
    failure();
  } else if (name === 'Bash') {
    if (str(input.command)) parts.push({ kind: 'code', text: input.command });
    output();
  } else if (name === 'Read') output();
  else if (ON_LINE[name]) {
    if (str(input.prompt)) parts.push({ kind: 'prompt', text: input.prompt });
    const items = options(name, input);
    if (items.length) parts.push({ kind: 'options', items });
    output();
  } else if (AGENT_TOOLS.has(name)) {
    if (str(input.prompt)) parts.push({ kind: 'prompt', text: input.prompt });
  } else if (name === 'TodoWrite') {
    const todos = (Array.isArray(input.todos) ? input.todos : []).filter(Boolean).map(todo => {
      const [mark, label] = TODO_MARKS[todo.status] || TODO_MARKS.pending;
      return { mark, label, status: todo.status || 'pending', text: str(todo.content) };
    });
    parts.push({ kind: 'todos', todos });
    failure();
  } else if (name === 'AskUserQuestion') {
    const questions = (Array.isArray(input.questions) ? input.questions : []).map(entry => str(entry && entry.question)).filter(Boolean);
    const answers = answersOf(questions, result);
    parts.push({ kind: 'answers', items: questions.map((question, i) => ({ question, answer: answers[i] })) });
    // A refusal, or a result in words this page cannot read, is shown as it is.
    if (result && (result.error || answers.every(answer => !answer))) output();
  } else if (name === 'ExitPlanMode') {
    if (str(input.plan)) parts.push({ kind: 'plan', text: input.plan });
    if (result && result.error) output();
    else if (result && firstLine(result.text)) parts.push({ kind: 'output', text: firstLine(result.text), error: false });
  } else {
    if (Object.keys(input).length) parts.push({ kind: 'code', text: JSON.stringify(input, null, 2) });
    output();
  }
  return parts;
}

// The one line under a finished call, or null: { kind: 'lines' | 'files' | 'exit' | 'error', count?, text? }.
export function resultNote(tool) {
  const result = tool.result;
  if (!result) return null;
  if (result.error) return result.exit === null ? { kind: 'error', text: firstLine(result.text) } : { kind: 'exit', count: result.exit, text: firstLine(result.text.replace(/^.*Exit code \d+\s*/, '')) };
  if (tool.name === 'Bash' || tool.name === 'Read' || tool.name === 'Grep') { const count = countLines(result.text); return count > 1 ? { kind: 'lines', count } : null; }
  if (tool.name === 'Glob') { const count = countLines(result.text); return count > 1 ? { kind: 'files', count } : null; }
  return null;
}

// Every time span of the chat view: seconds under a minute, then minutes and seconds, then hours and minutes. `translate` is the page's `t`. It gets
// the text with the numbers in it: the dictionaries match a short template such as "{1}s" only against digits.
export function duration(ms, translate = text => text) {
  const say = (template, ...values) => translate(template.replace(/\{(\d)\}/g, (all, number) => String(values[Number(number) - 1])));
  if (!Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return say('{1}s', seconds);
  return seconds < 3600 ? say('{1}m {2}s', Math.floor(seconds / 60), seconds % 60) : say('{1}h {2}m', Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60));
}

// What a call did, for its line: the verb and the icon. A tool this page does not know keeps its name.
const KINDS = {
  Bash: ['Run', 'chatRun'], Read: ['Read', 'file'], Edit: ['Edit', 'edit'], MultiEdit: ['Edit', 'edit'],
  Write: ['Write', 'edit'], NotebookEdit: ['Edit', 'edit'], Grep: ['Search', 'search'], Glob: ['Find files', 'search'],
  WebFetch: ['Fetch', 'globe'], WebSearch: ['Web search', 'globe'], Agent: ['Sub-agent', 'chatAgent'], Task: ['Sub-agent', 'chatAgent'],
  TodoWrite: ['To-dos', 'chatList'], AskUserQuestion: ['Question', 'chatSession'], ExitPlanMode: ['Plan', 'chatList'],
};
export const toolKind = name => (KINDS[name] ? { verb: KINDS[name][0], icon: KINDS[name][1] } : { verb: null, icon: 'code' });
// How long the steps of a folded line took, from the first one's start to the last one's end (a thought has `at` and `doneAt`); 0 when not known.
export function stepsSpan(steps) {
  const starts = steps.map(step => step.startedAt || step.at).filter(Boolean);
  const ends = steps.map(step => step.endedAt || step.doneAt).filter(Boolean);
  return starts.length && ends.length ? Math.max(0, Math.max(...ends) - Math.min(...starts)) : 0;
}
export const tokens = count => (count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(count));
export const money = value => (value > 0 ? `$${value < 0.01 ? '<0.01' : value.toFixed(2)}`.replace('$<', '<$') : '');
// The working folder, short: under a home folder as "~/...".
export const folderLabel = path => str(path).replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~').replace(/\/+$/, '') || str(path);
export const folderName = path => folderLabel(path).split('/').pop() || folderLabel(path);
export function clip(text, lines = PREVIEW_LINES) {
  const all = str(text).replace(/\n$/, '').split('\n');
  return all.length > lines ? { text: all.slice(0, lines).join('\n'), hidden: all.length - lines } : { text: all.join('\n'), hidden: 0 };
}

// ── The header ──
export const MODES = [
  ['default', 'Default'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan'], ['auto', 'Auto'], ['bypassPermissions', 'Skip permissions'],
];
export const modeLabel = mode => { const hit = MODES.find(([id]) => id === mode); return hit ? hit[1] : mode === 'dontAsk' ? 'Never ask' : String(mode || 'Default'); };
// The mode in the footer row, in Claude Code's own words and with its marks (code.claude.com/docs/en/permission-modes): two arrows before a mode that goes on
// by itself, a pause before one that asks. The marks are signs no phone draws as an emoji.
const MODE_LINES = {
  default: ['\u2016', 'manual mode on'], acceptEdits: ['\u25b8\u25b8', 'accept edits on'], plan: ['\u2016', 'plan mode on'], auto: ['\u25b8\u25b8', 'auto mode on'],
  bypassPermissions: ['\u25b8\u25b8', 'bypass permissions on'], dontAsk: ['\u25b8\u25b8', "don't ask on"],
};
export const modeLine = mode => MODE_LINES[mode] || ['\u2016', modeLabel(mode)];
// Skip permissions is offered only when the session says it is allowed (or is in it already).
export const allowsBypass = info => Boolean(info && info.allow_bypass === true);
export const modesOf = info => MODES.filter(([id]) => id !== 'bypassPermissions' || allowsBypass(info));
// A full id's family and version: "claude-opus-5-6-20260101" -> { family: 'opus', version: '5.6' }. A date is no part of the version; an alias or
// an id of another form gives null.
function parseModelId(id) {
  const hit = /^claude-([a-z]+)-(\d{1,2})(?!\d)(?:-(\d{1,2})(?!\d))?/.exec(str(id));
  return hit ? { family: hit[1], version: hit[3] ? `${hit[2]}.${hit[3]}` : hit[2] } : null;
}
const idLabel = id => { const full = parseModelId(id); return full ? `${full.family[0].toUpperCase()}${full.family.slice(1)} ${full.version}` : ''; };
// The shown name of an entry of the model list, with its version after the family word: "Sonnet (1M context)" -> "Sonnet 5.6 (1M context)". The
// version is that of the full id the entry stands for, else of `current` (the session's model, given for its current entry only), else the one
// the description names. A name with a version, one without the family word, "default", and an entry whose version is not known stay as they are.
export function modelName(entry, current = '') {
  const name = entry.name || entry.id;
  if (entry.id === 'default') return name;
  const family = modelFamily(entry.id);
  const reported = parseModelId(current);
  const full = parseModelId(entry.resolved) || parseModelId(entry.id) || (reported && reported.family === family ? reported : null);
  const word = full ? full.family : family;
  if (!/^[a-z]+$/.test(word)) return name;
  const version = full ? full.version : (new RegExp(`\\b${word}\\s+(\\d{1,2}(?:\\.\\d{1,2})?)\\b`, 'i').exec(str(entry.description)) || [])[1];
  return version ? name.replace(new RegExp(`\\b${word}\\b(?![\\s-]*v?\\d)`, 'i'), `$& ${version}`) : name;
}
// The name of the session's model, with its version. "default" is named by the full id it stands for, when that is known; a model the list does
// not name by its own id ("claude-sonnet-5-6-20260101" -> "Sonnet 5.6").
export function modelLabel(info) {
  const id = str(info && info.model);
  if (!id) return idLabel(modelEntry(info)?.resolved);
  if (providerList(info)) return modelEntry(info)?.name || id;
  const listed = listedModel(info && info.models, id);
  if (listed && listed.id === 'default') return idLabel(listed.resolved) || idLabel(id) || listed.name || id;
  return listed && listed.name ? modelName(listed, id) : idLabel(id) || id;
}
export const EFFORTS = [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max']];
export const effortLabel = level => { const hit = EFFORTS.find(([id]) => id === level); return hit ? hit[1] : 'Default'; };
// The family of a model: the word after an optional "claude-" ("claude-opus-5-6", "opus" and "claude-opus" are all "opus").
export const modelFamily = id => (/^(?:claude-)?([a-z]+)/i.exec(str(id)) || [])[1]?.toLowerCase() || str(id);
const undated = id => str(id).replace(/-\d{8}$/, '');
// The listed model an id names: by its id, else by the full id an alias stands for, else either of them without a date. "default" is matched by
// those only when no model of its own is.
function listedModel(list, id) {
  const models = (Array.isArray(list) ? list : []).filter(Boolean);
  const own = [...models.filter(model => model.id !== 'default'), ...models.filter(model => model.id === 'default')];
  return models.find(model => model.id === id) || own.find(model => model.resolved === id)
    || own.find(model => undated(model.id) === undated(id) || (model.resolved && undated(model.resolved) === undated(id))) || null;
}
// A provider session whose server lists the provider's own models (an older engine lists Claude's aliases there).
const providerList = info => Boolean(info && info.backend && Array.isArray(info.models) && info.models.length && info.models.every(model => model && model.provider));
const unwindowed = id => str(id).replace(/\[\d+m\]$/i, '');
// The entry of the model list the session's model is: as listedModel, else by family (the process reports "claude-opus-5-6", the list names "opus"),
// else, while none is chosen, the list's own "default".
export function modelEntry(info) {
  const models = info && Array.isArray(info.models) ? info.models : [];
  const id = str(info && info.model);
  // A provider's models are one family: only the name itself (with or without its context window) counts.
  if (providerList(info)) return models.find(model => model.id === id) || models.find(model => unwindowed(model.id) === unwindowed(id)) || null;
  if (!id) return models.find(model => model.id === 'default') || null;
  const family = modelFamily(id);
  return listedModel(models, id) || models.find(model => model.id !== 'default' && modelFamily(model.id) === family) || null;
}
// What the selector's menu lists: { main, more, current }. `main` has the first listed model of each family (fable, opus, sonnet, haiku, then the
// others as listed), after "default" if the list has one; `more` has every other model as listed. A current model of `more` is also the last of `main`.
const FAMILY_ORDER = ['fable', 'opus', 'sonnet', 'haiku'];
export function modelMenu(info) {
  const models = (info && Array.isArray(info.models) ? info.models : []).filter(model => model && model.id);
  const current = modelEntry(info);
  if (providerList(info)) return { main: models, more: [], current };
  const families = new Map();
  const more = [];
  for (const model of models) {
    if (model.id === 'default') continue;
    const family = modelFamily(model.id);
    if (families.has(family)) more.push(model);
    else families.set(family, model);
  }
  const rank = family => (FAMILY_ORDER.includes(family) ? FAMILY_ORDER.indexOf(family) : FAMILY_ORDER.length);
  const main = [...models.filter(model => model.id === 'default'), ...[...families.keys()].sort((a, b) => rank(a) - rank(b)).map(family => families.get(family))];
  const extra = current && more.find(model => model.id === current.id);
  if (extra) main.push(extra);
  return { main, more, current };
}
// The effort levels to offer: { levels, reason }. No levels: the control is off and `reason` says why.
export function effortsOf(info) {
  if (info && info.backend && !providerList(info)) return { levels: [], reason: 'This provider chooses the effort itself' };
  const entry = modelEntry(info);
  const levels = entry && Array.isArray(entry.efforts) ? entry.efforts : providerList(info) ? [] : EFFORTS.map(([id]) => id);
  return { levels, reason: levels.length ? null : 'This model has no effort levels' };
}
// The short name for a narrow row: with the version, without the remark in brackets ("Sonnet 5.6 (1M context)" -> "Sonnet 5.6").
export const shortModel = info => modelLabel(info).replace(/\s*\(.*\)$/, '');
export const contextPercent = info => (info && info.context && info.context.total > 0 ? Math.round((info.context.used / info.context.total) * 100) : null);

// ── The status row under the composer ──
// What the row shortens in `width` px, in this order: the model to its name without the remark, the branch's name to its icon, the mode to an icon.
export const statusShape = width => ({
  branch: width >= 460 ? 'name' : 'icon',
  model: width >= 520 ? 'full' : 'short',
  mode: width >= 300 ? 'name' : 'icon',
});

// When a message was sent: "14:05", with the day before it when that is not today.
export function clockTime(at, lang = 'en', now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0) return '';
  const date = new Date(at);
  const locale = lang === 'zh' ? 'zh-CN' : 'en-GB';
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  return date.toDateString() === new Date(now).toDateString() ? time : `${date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} ${time}`;
}

// ── What goes on behind the answer ──
export const LIVE_TASKS = new Set(['running', 'pending', 'paused']);
// The sub-agents and background commands of a conversation, from the calls in it and the server's task list:
// [{ key, taskId, kind: 'agent' | 'command', item, task, state: 'running' | 'done' | 'failed' | 'stopped', startedAt, endedAt }].
// A command that runs in the foreground is the running step itself, not a task. The line above the composer and the panel both read this.
export function taskList(items, tasks) {
  const calls = new Map((items || []).filter(item => item.kind === 'tool').map(item => [item.id, item]));
  const seen = new Set();
  const list = [];
  for (const task of tasks || []) {
    const item = calls.get(task.tool_use_id) || null;
    const kind = /agent|workflow/i.test(task.type || '') || (item && AGENT_TOOLS.has(item.name)) ? 'agent' : 'command';
    const state = LIVE_TASKS.has(task.status) ? 'running' : task.status === 'completed' ? 'done' : task.status === 'failed' ? 'failed' : 'stopped';
    if (item) seen.add(item.id);
    if (kind === 'command' && !task.background && (state !== 'running' || (item && item.status === 'running'))) continue;
    list.push({ key: item ? item.key : `task:${task.id}`, taskId: task.id, kind, item, task, state, startedAt: task.started_at || (item && item.startedAt) || null, endedAt: task.ended_at || null });
  }
  for (const item of items || []) {
    if (item.kind !== 'tool' || !AGENT_TOOLS.has(item.name) || seen.has(item.id)) continue;
    const state = item.status === 'running' ? 'running' : item.status === 'error' ? 'failed' : item.status === 'stopped' ? 'stopped' : 'done';
    list.push({ key: item.key, taskId: null, kind: 'agent', item, task: null, state, startedAt: item.startedAt || null, endedAt: item.endedAt || null });
  }
  return list;
}
// Works on beside the conversation: what the footer row counts, by kind (a sub-agent the turn waits for is not one).
export const inBackground = entry => entry.state === 'running' && Boolean(entry.task && entry.task.background);
// The side panel's running entries: `beside`, the background tasks it counts (the footer's number), and `turn`, what the turn itself waits for.
export function panelGroups(entries) {
  const running = entries.filter(entry => entry.state === 'running');
  return { beside: running.filter(inBackground), turn: running.filter(entry => !inBackground(entry)) };
}
// What kind of background task it is: the Monitor tool's is one by the server's word, or by its call (an engine that does not say).
export const taskKind = entry => (entry.kind === 'agent' ? 'agent' : (entry.task && entry.task.monitor) || (entry.item && entry.item.name === 'Monitor') ? 'monitor' : 'shell');
// The word of the type column, in Claude Code's words: a sub-agent's own type, "shell" or "monitor"; another kind of task keeps the SDK's name for it.
export function taskType(entry, kind = taskKind(entry)) {
  const task = entry.task || {};
  if (kind === 'monitor') return 'monitor';
  if (kind === 'agent') return task.agent_type || agentType(entry.item && entry.item.name, entry.item && entry.item.input) || (/workflow/i.test(task.type || '') ? 'workflow' : 'agent');
  return !task.type || /bash/i.test(task.type) ? 'shell' : task.type.replace(/^(local|remote)_/, '').replace(/_task$/, '');
}
// The footer's count by kind, as Claude Code writes it in a terminal ("2 shells", "1 monitor", "3 agents"; its own words, not translated): of the entries
// `inBackground`, shells, monitors, agents, then another kind under the SDK's own name (a workflow), so that the sum is the number of tasks.
export function taskCounts(entries) {
  const counts = new Map([['shell', 0], ['monitor', 0], ['agent', 0]]);
  for (const entry of entries.filter(inBackground)) {
    const kind = taskKind(entry);
    const name = kind === 'shell' ? taskType(entry, kind) : kind === 'agent' && /workflow/i.test((entry.task && entry.task.type) || '') ? 'workflow' : kind;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts].filter(([, count]) => count).map(([name, count]) => `${count} ${name}${count === 1 ? '' : 's'}`);
}
// "315.2k" as Claude Code writes a count of tokens; '' when it is not known.
export function tokenCount(tokens) {
  if (!(tokens > 0)) return '';
  if (tokens < 1000) return String(tokens);
  return tokens < 999950 ? `${(tokens / 1000).toFixed(1)}k` : `${(tokens / 1e6).toFixed(1)}M`;
}
// ── The progress of a long command ──
// A task's `progress` (`tcli progress`): { done, total, failed?, eta_seconds?, label?, fails?, running?, at }.
export const PROGRESS_STALE_MS = 3 * 60_000;
const percentOf = progress => Math.floor((Math.min(progress.done, progress.total) / progress.total) * 100);
export const taskProgress = entry => (entry.task && entry.task.progress && entry.task.progress.total > 0 ? entry.task.progress : null);
// The line under the bar, as parts: [{ key, text, bad }]. `tr(sentence, value)` translates and fills one value. A running task says its time
// left, or for how long it has not spoken; an ended one only its count and how it went.
export function progressParts(progress, { state, now, tr }) {
  const parts = [{ key: 'count', text: `${progress.done} / ${progress.total}` }];
  if (progress.failed > 0) parts.push({ key: 'failed', text: tr('{1} of them failed', progress.failed), bad: true });
  if (state === 'running') {
    const quiet = now - progress.at;
    if (quiet >= PROGRESS_STALE_MS) parts.push({ key: 'stale', text: tr('No update for {1} min', Math.floor(quiet / 60_000)) });
    else if (progress.eta_seconds !== undefined && progress.done < progress.total) {
      // Less by what has passed since it was said.
      const left = progress.eta_seconds - quiet / 1000;
      parts.push({ key: 'eta', text: left < 60 ? tr('Less than a minute left') : tr('About {1} min left', Math.ceil(left / 60)) });
    }
  } else if (progress.failed === 0 && progress.done === progress.total && state === 'done') {
    parts.push({ key: 'passed', text: tr('All passed') });
  }
  return parts;
}
// What the row under the input box says after the counts: the first background task that reports, { label, percent }, or null.
export function footerProgress(entries) {
  const entry = entries.filter(inBackground).find(taskProgress);
  if (!entry) return null;
  const progress = taskProgress(entry);
  return { label: progress.label || '', percent: percentOf(progress) };
}
// Whether a command sends its output to a file, so that there is nothing of it to show here.
export const redirectsOutput = command => /(^|[^0-9&=<>-])(1|&)?>>?\s*(?![&>\s]|\/dev\/null)\S/.test(String(command || ''));

// What the words of "what goes on now" count. `apart`: the footer rows, where the background work has its one count, so what goes on
// speaks of the turn only and counts nothing (a second count, of what the turn itself waits for, read as a second count of the same tasks).
export const turnWords = (entries, apart) => (apart ? [] : workingWords(entries.filter(entry => entry.state === 'running')));
// The words for what runs: [[sentence with {1}, count]], singular and plural apart.
export function workingWords(running) {
  const agents = running.filter(entry => entry.kind === 'agent').length;
  const commands = running.length - agents;
  return [
    agents ? [agents === 1 ? '{1} subagent working' : '{1} subagents working', agents] : null,
    commands ? [commands === 1 ? '{1} background task running' : '{1} background tasks running', commands] : null,
  ].filter(Boolean);
}

// ── The changes of a turn ──
const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
// The files the calls of one turn changed: { files: [{ path, plus, minus }], commands }, or null without an edit that worked. `commands`: the turn
// also ran commands, which can change files that no call names. Counts are of the lines of the edits, not of the file.
export function changedFiles(calls) {
  const files = new Map();
  let commands = false;
  for (const call of calls) {
    if (call.name === 'Bash') commands = true;
    if (!EDITS.has(call.name) || call.status !== 'done') continue;
    const summary = toolSummary(call.name, call.input);
    if (!summary.path) continue;
    const file = files.get(summary.path) || { path: summary.path, plus: 0, minus: 0 };
    files.set(summary.path, { path: file.path, plus: file.plus + summary.plus, minus: file.minus + summary.minus });
  }
  return files.size ? { files: [...files.values()], commands } : null;
}
