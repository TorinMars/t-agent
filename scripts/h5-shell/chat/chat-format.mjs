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

// The one line under a finished call, or null: { kind: 'lines' | 'files' | 'exit' | 'error', count?, text? }.
export function resultNote(tool) {
  const result = tool.result;
  if (!result) return null;
  if (result.error) return result.exit === null ? { kind: 'error', text: firstLine(result.text) } : { kind: 'exit', count: result.exit, text: firstLine(result.text.replace(/^.*Exit code \d+\s*/, '')) };
  if (tool.name === 'Bash' || tool.name === 'Read' || tool.name === 'Grep') { const count = countLines(result.text); return count > 1 ? { kind: 'lines', count } : null; }
  if (tool.name === 'Glob') { const count = countLines(result.text); return count > 1 ? { kind: 'files', count } : null; }
  return null;
}

export function duration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 10000) return `${(Math.floor(ms / 100) / 10).toFixed(1)}s`;
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
export const elapsed = ms => { const seconds = Math.max(0, Math.floor(ms / 1000)); return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`; };

// "Read 4, Grep 2, Bash 1": the most used first.
export function foldSummary(tools) {
  const counts = new Map();
  for (const tool of tools) counts.set(toolLabel(tool.name), (counts.get(toolLabel(tool.name)) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name} ${count}`).join(', ');
}

export function clip(text, lines = PREVIEW_LINES) {
  const all = str(text).replace(/\n$/, '').split('\n');
  return all.length > lines ? { text: all.slice(0, lines).join('\n'), hidden: all.length - lines } : { text: all.join('\n'), hidden: 0 };
}

// ── The header ──
export const MODES = [
  ['default', 'Default'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan'], ['auto', 'Auto'], ['bypassPermissions', 'Skip permissions'],
];
export const modeLabel = mode => { const hit = MODES.find(([id]) => id === mode); return hit ? hit[1] : mode === 'dontAsk' ? 'Never ask' : String(mode || 'Default'); };
// Skip permissions is offered only when the session says it is allowed (or is in it already).
export const allowsBypass = info => Boolean(info && (info.allow_bypass === true || info.permission_mode === 'bypassPermissions' || (Array.isArray(info.permission_modes) && info.permission_modes.includes('bypassPermissions'))));
export const modesOf = info => MODES.filter(([id]) => id !== 'bypassPermissions' || allowsBypass(info));
// "claude-sonnet-5-6-20260101" -> "Sonnet 5.6", when the list of models does not name it.
export function modelLabel(info) {
  const id = str(info && info.model);
  if (!id) return '';
  const listed = info && Array.isArray(info.models) ? info.models.find(model => model && model.id === id) : null;
  if (listed && listed.name) return listed.name;
  const hit = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?/.exec(id);
  return hit ? `${hit[1][0].toUpperCase()}${hit[1].slice(1)} ${hit[2]}${hit[3] ? `.${hit[3]}` : ''}` : id;
}
export const contextPercent = info => (info && info.context && info.context.total > 0 ? Math.round((info.context.used / info.context.total) * 100) : null);
