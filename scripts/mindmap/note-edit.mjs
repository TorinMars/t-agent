// The edits of one block of a note ("Markdown notes" in docs/design/mind-maps.md): the toolbar buttons and keys of the note's text box, as pure functions of the
// box's state `{ value, start, end }` (its text and selection, line breaks `\n`) that return the new state, or null when the key keeps its usual meaning.
// Also the toggle of a task box in the source and the check of a Mermaid source.

export const COUNTER_FROM = 0.9; // the counter appears above this share of the note's limit
export const MERMAID_LIMIT = 8000; // characters of one diagram's source

const LIST_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(\[[ xX]\][ \t]+)?/;
const QUOTE_RE = /^ {0,3}(?:>[ \t]?)+/;

// The whole lines the selection touches: { from, to, lines }. A selection that ends right after a line break does not take the next line.
function lineRange({ value, start, end }) {
  const from = value.lastIndexOf('\n', start - 1) + 1;
  const last = end > start && value[end - 1] === '\n' ? end - 1 : end;
  let to = value.indexOf('\n', last);
  if (to < 0) to = value.length;
  return { from, to, lines: value.slice(from, to).split('\n') };
}

// Puts `lines` in place of the covered ones. A caret keeps its distance from the end of its line; a selection covers the new lines.
function withLines(state, range, lines) {
  const text = lines.join('\n');
  const value = state.value.slice(0, range.from) + text + state.value.slice(range.to);
  if (state.start === state.end && lines.length === 1) {
    const at = range.from + Math.max(0, Math.min(text.length, text.length - (range.to - state.start)));
    return { value, start: at, end: at };
  }
  return { value, start: range.from, end: range.from + text.length };
}

// Whether the caret is inside a fenced code block of this text (there, keys such as Enter keep their plain meaning).
export function inFence(value, at) {
  let fence = '';
  for (const line of value.slice(0, value.lastIndexOf('\n', at - 1) + 1).split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (!mark) continue;
    if (!fence) fence = mark[1];
    else if (mark[1][0] === fence[0] && mark[1].length >= fence.length && !line.slice(mark[0].length).trim()) fence = '';
  }
  return Boolean(fence);
}

const runBefore = (text, at, ch) => { let n = 0; while (at - n - 1 >= 0 && text[at - n - 1] === ch) n += 1; return n; };
const runAfter = (text, at, ch) => { let n = 0; while (text[at + n] === ch) n += 1; return n; };
// Whether a run of `count` marker characters on each side means that `marker` is on: one `*` is italic, two bold, three both.
const applied = (marker, count) => (marker === '*' ? count === 1 || count >= 3 : marker === '**' ? count >= 2 : count >= marker.length);

function unwrapped(marker, text) {
  const ch = marker[0];
  const count = Math.min(runAfter(text, 0, ch), runBefore(text, text.length, ch));
  return text.length >= marker.length * 2 && applied(marker, count) ? text.slice(marker.length, text.length - marker.length) : null;
}

// Bold `**`, italic `*`, strikethrough `~~`, inline code '`': wraps the selection, or takes the marks off when they are there.
export function toggleWrap(state, marker) {
  const { value } = state;
  let { start, end } = state;
  const size = marker.length;
  const outer = Math.min(runBefore(value, start, marker[0]), runAfter(value, end, marker[0]));
  if (start === end) {
    if (applied(marker, outer)) return { value: value.slice(0, start - size) + value.slice(end + size), start: start - size, end: start - size };
    return { value: value.slice(0, start) + marker + marker + value.slice(end), start: start + size, end: start + size };
  }
  while (start < end && /\s/.test(value[start])) start += 1;
  while (end > start && /\s/.test(value[end - 1])) end -= 1;
  if (start === end) return state;
  const picked = value.slice(start, end);
  if (applied(marker, Math.min(runBefore(value, start, marker[0]), runAfter(value, end, marker[0])))) {
    return { value: value.slice(0, start - size) + picked + value.slice(end + size), start: start - size, end: end - size };
  }
  // Several lines: each is wrapped on its own (a mark does not reach over list items or paragraphs), after its list or quote sign.
  const lines = picked.split('\n');
  const parts = lines.map(line => {
    const prefix = (LIST_RE.exec(line) || QUOTE_RE.exec(line) || /^#{1,6}[ \t]+/.exec(line) || /^[ \t]*/.exec(line))[0];
    const body = line.slice(prefix.length).replace(/\s+$/, '');
    return { prefix, body, rest: line.slice(prefix.length + body.length) };
  });
  const used = parts.filter(part => part.body);
  if (!used.length) return state;
  const off = used.every(part => unwrapped(marker, part.body) !== null);
  const text = parts.map(part => {
    if (!part.body) return part.prefix + part.rest;
    if (off) return part.prefix + unwrapped(marker, part.body) + part.rest;
    let wrap = marker;
    if (marker === '`' && part.body.includes('`')) wrap = '``';
    const pad = wrap === '``' && (part.body.startsWith('`') || part.body.endsWith('`')) ? ' ' : '';
    return `${part.prefix}${wrap}${pad}${part.body}${pad}${wrap}${part.rest}`;
  }).join('\n');
  const result = value.slice(0, start) + text + value.slice(end);
  if (lines.length === 1 && !off && !parts[0].prefix) {
    const at = start + (text.indexOf(parts[0].body));
    return { value: result, start: at, end: at + parts[0].body.length };
  }
  return { value: result, start, end: start + text.length };
}

const URL_ONLY = /^(?:https?:\/\/|mailto:)[^\s<>]+$/i;
const LINK_RE = /\[([^\][]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:[ \t]+"[^"]*")?\)/g;
const linkAddress = url => url.replace(/\(/g, '%28').replace(/\)/g, '%29');

// Link: `[text](url)` with the caret in the address (or in the text when there is none). On a link, takes the link off and keeps its text.
export function toggleLink(state) {
  const { value, start, end } = state;
  for (const match of value.matchAll(LINK_RE)) {
    const to = match.index + match[0].length;
    if (start >= match.index && end <= to && (start !== end || (start > match.index && start < to))) {
      return { value: value.slice(0, match.index) + match[1] + value.slice(to), start: match.index, end: match.index + match[1].length };
    }
  }
  const picked = value.slice(start, end);
  if (URL_ONLY.test(picked)) {
    const value2 = `${value.slice(0, start)}[](${linkAddress(picked)})${value.slice(end)}`;
    return { value: value2, start: start + 1, end: start + 1 };
  }
  const result = `${value.slice(0, start)}[${picked}]()${value.slice(end)}`;
  const at = picked ? start + picked.length + 3 : start + 1;
  return { value: result, start: at, end: at };
}

// A web or mail address pasted over selected text makes the link; null otherwise (the paste goes on as usual).
export function pasteLink(state, clipboard) {
  const { value, start, end } = state;
  const url = String(clipboard || '').trim();
  const picked = value.slice(start, end);
  if (start === end || !URL_ONLY.test(url) || URL_ONLY.test(picked.trim()) || picked.includes('\n') || /[\][]/.test(picked) || inFence(value, start)) return null;
  const link = `[${picked}](${linkAddress(url)})`;
  return { value: value.slice(0, start) + link + value.slice(end), start: start + link.length, end: start + link.length };
}

// Heading level 0 (plain text) to 3 of the covered lines.
export function setHeading(state, level) {
  const range = lineRange(state);
  const bare = line => line.replace(/^ {0,3}#{1,6}(?:[ \t]+|$)/, '');
  const mark = level ? `${'#'.repeat(level)} ` : '';
  const lines = range.lines.map(line => (line.trim() || range.lines.length === 1 ? mark + bare(line) : line));
  return withLines(state, range, lines);
}

const KINDS = {
  bullet: { has: line => /^[ \t]*[-*+][ \t]+(?!\[[ xX]\][ \t])/.test(line), mark: () => '- ' },
  number: { has: line => /^[ \t]*\d{1,9}[.)][ \t]+(?!\[[ xX]\][ \t])/.test(line), mark: n => `${n}. ` },
  task: { has: line => /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\](?:[ \t]|$)/.test(line), mark: () => '- [ ] ' },
  quote: { has: line => QUOTE_RE.test(line), mark: () => '> ' },
};
// Bulleted, numbered, task list or quote on the covered lines: on, or off when every line already has it. One list kind replaces another.
export function togglePrefix(state, kind) {
  const range = lineRange(state);
  const { has, mark } = KINDS[kind];
  const single = range.lines.length === 1;
  const used = range.lines.filter(line => line.trim() || single);
  const off = used.length > 0 && used.every(has);
  let n = 0;
  const lines = range.lines.map(line => {
    if (!line.trim() && !single) return line;
    if (kind === 'quote') return off ? line.replace(/^ {0,3}>[ \t]?/, '') : has(line) ? line : `> ${line}`;
    const found = LIST_RE.exec(line);
    const indent = found ? found[1] : /^[ \t]*/.exec(line)[0];
    const body = found ? line.slice(found[0].length) : line.slice(indent.length);
    if (off) return indent + body;
    n += 1;
    return indent + mark(n) + body;
  });
  return withLines(state, range, lines);
}

// Puts `block` as a block of its own at the caret (a blank line before and after what is around it). Returns the new value and where the block starts.
function insertBlock(value, start, end, block) {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = !before ? '' : before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const tail = !after ? '' : after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  return { value: before + lead + block + tail + after, at: before.length + lead.length };
}

// A fenced code block around the covered lines, or the fences taken off.
export function toggleCodeBlock(state) {
  const range = lineRange(state);
  const { lines } = range;
  const open = /^ {0,3}(`{3,}|~{3,})/;
  const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
  if (lines.length > 1 && open.test(lines[0]) && close.test(lines.at(-1))) return withLines(state, range, lines.slice(1, -1).length ? lines.slice(1, -1) : ['']);
  const all = state.value.split('\n');
  const first = state.value.slice(0, range.from).split('\n').length - 1;
  if (first > 0 && open.test(all[first - 1]) && close.test(all[first + lines.length] || '')) {
    const from = range.from - all[first - 1].length - 1;
    const to = range.to + all[first + lines.length].length + 1;
    const text = lines.join('\n');
    return { value: state.value.slice(0, from) + text + state.value.slice(to), start: from, end: from + text.length };
  }
  if (lines.length === 1 && !lines[0].trim()) {
    const made = insertBlock(state.value, range.from, range.to, '```\n\n```');
    return { value: made.value, start: made.at + 4, end: made.at + 4 };
  }
  const body = lines.join('\n');
  const fence = /^ {0,3}```/m.test(body) ? '````' : '```';
  const made = insertBlock(state.value, range.from, range.to, `${fence}\n${body}\n${fence}`);
  const at = made.at + fence.length + 1;
  return { value: made.value, start: at, end: at + body.length };
}

// A table of two columns (a header row and one row), after the current line; the first header is selected.
export function insertTable(state, heads = ['Column 1', 'Column 2']) {
  const range = lineRange(state);
  const at = range.lines.every(line => !line.trim()) ? range.from : range.to;
  const made = insertBlock(state.value, at, range.lines.every(line => !line.trim()) ? range.to : at, `| ${heads[0]} | ${heads[1]} |\n| --- | --- |\n|  |  |`);
  return { value: made.value, start: made.at + 2, end: made.at + 2 + heads[0].length };
}

// A horizontal rule after the current line, the caret after it.
export function insertRule(state) {
  const range = lineRange(state);
  const empty = range.lines.every(line => !line.trim());
  const made = insertBlock(state.value, empty ? range.from : range.to, range.to, '---');
  let value = made.value;
  let at = made.at + 3;
  if (at === value.length) value += '\n\n';
  at += 2;
  return { value, start: Math.min(at, value.length), end: Math.min(at, value.length) };
}

// Enter at the very end of a text that already ends with an empty line leaves the block: the text without its trailing blank lines, to be written before a new
// block starts below. Null: Enter stays in the box (also inside an open code fence, and in a box with nothing written).
export function leaveBlock(state) {
  const { value, start, end } = state;
  if (start !== end || end !== value.length || !/\n[ \t]*$/.test(value) || !value.trim() || inFence(value, start)) return null;
  return value.replace(/(\n[ \t]*)+$/, '');
}

// Enter: a list or a quote goes on (numbers counted on, a new task box unticked); on an empty item it ends. Null: an ordinary line break.
export function continueLine(state) {
  const { value, start, end } = state;
  if (start !== end || inFence(value, start)) return null;
  const from = value.lastIndexOf('\n', start - 1) + 1;
  let to = value.indexOf('\n', start);
  if (to < 0) to = value.length;
  const line = value.slice(from, to);
  const quote = (QUOTE_RE.exec(line) || [''])[0];
  const list = LIST_RE.exec(line.slice(quote.length));
  if (!quote && !list) return null;
  const prefix = quote + (list ? list[0] : '');
  const column = start - from;
  if (column < prefix.length) return null;
  if (!line.slice(prefix.length).trim()) {
    if (list && list[1]) return indentLines(state, true); // a nested item goes one level out first
    // The sign goes; a blank line keeps what is typed next out of the list or quote above.
    const head = value.slice(0, from);
    const gap = !head || /(^|\n)[ \t]*\n$/.test(head) ? '' : '\n';
    return { value: head + gap + value.slice(to), start: from + gap.length, end: from + gap.length };
  }
  let next = quote;
  if (list) {
    const number = /^(\d+)([.)])$/.exec(list[2]);
    next += list[1] + (number ? `${Number(number[1]) + 1}${number[2]}` : list[2]) + list[3] + (list[4] ? '[ ] ' : '');
  }
  const insert = `\n${next}`;
  return { value: value.slice(0, start) + insert + value.slice(start), start: start + insert.length, end: start + insert.length };
}

// Tab and Shift+Tab: indent and outdent list items (by the width of the item's sign) or the selected lines (by two spaces). Outside a list Tab inserts two
// spaces; Shift+Tab there is null, so it moves the focus back.
export function indentLines(state, outdent) {
  const range = lineRange(state);
  const listed = range.lines.some(line => LIST_RE.test(line));
  if (!listed && range.lines.length === 1) {
    if (outdent) return null;
    return { value: `${state.value.slice(0, state.start)}  ${state.value.slice(state.end)}`, start: state.start + 2, end: state.start + 2 };
  }
  const width = line => { const found = LIST_RE.exec(line); return found ? found[2].length + 1 : 2; };
  const lines = range.lines.map(line => {
    if (!outdent) return line.trim() || range.lines.length === 1 ? ' '.repeat(width(line)) + line : line;
    if (line.startsWith('\t')) return line.slice(1);
    const spaces = /^ */.exec(line)[0].length;
    return line.slice(Math.min(spaces, width(line)));
  });
  return withLines(state, range, lines);
}

// The source with the `index`th task box (in the order they are drawn) ticked or unticked: exactly one character changes. `states(source)` gives the boxes as
// the renderer draws them (true: ticked), so a `[ ]` inside code, or one that is not a task, never counts. Null when there is no such box.
const MARKER = /^((?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+\[)([ xX])(?=\](?:[ \t]|\r|$))/gm;
export function toggleTask(source, index, states) {
  const now = states(source);
  if (!(index >= 0 && index < now.length)) return null;
  const found = [...source.matchAll(MARKER)];
  for (let i = index; i < found.length; i += 1) {
    const at = found[i].index + found[i][1].length;
    const next = source.slice(0, at) + (found[i][2] === ' ' ? 'x' : ' ') + source.slice(at + 1);
    const then = states(next);
    if (then.length === now.length && then.every((value, k) => value === (k === index ? !now[k] : now[k]))) return next;
  }
  return null;
}

// Why a Mermaid source is not drawn, or null. A diagram may not name anything outside itself (a picture, a stylesheet address), nor bring its own settings.
export function mermaidProblem(source) {
  const text = String(source);
  if (text.length > MERMAID_LIMIT) return 'This diagram is too large to draw';
  const external = /<\s*(img|image|iframe|script|link|object|embed|video|audio|source|style|use)\b/i.test(text)
    || /@\{[^}]*\bimg\b/i.test(text) || /!\[[^\]]*\]\(/.test(text) || /url\s*\(|@import/i.test(text)
    || /(#|&#?)(x0*3c|0*60|lt)\b;?\s*(img|image)/i.test(text)
    || text.split('\n').some(line => /^\s*(style|classDef|linkStyle)\b/.test(line) && line.includes('\\'))
    || /^\s*---\s*\n[\s\S]*?\bconfig\s*:[\s\S]*?\n\s*---/.test(text);
  return external ? 'This diagram asks for something outside the note, so it is not drawn' : null;
}

// The source as it is given to Mermaid: its own `%%{ }%%` settings are left out, and labels are SVG text (no HTML inside the drawing).
export function mermaidSource(source) {
  const body = String(source).replace(/%%\{[\s\S]*?\}%%/g, '');
  const settings = '%%{init: {"htmlLabels": false, "flowchart": {"htmlLabels": false}}}%%\n';
  const front = /^\s*---\n[\s\S]*?\n---[ \t]*\n/.exec(body);
  return front ? front[0] + settings + body.slice(front[0].length) : settings + body;
}
