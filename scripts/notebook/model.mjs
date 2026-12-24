// What the notebook view says about its cells and its shell, the shell highlighting of the code editor and the .ipynb of Download. Pure (no
// DOM): the texts are English and whole sentences; the view translates them (I18n.t, with the templates in public/js/i18n-zh-extra.js).
import { stripSgr } from './sgr.mjs';

// The position of a code cell among the code cells, from 1 ("cell 3"); 0 when it is not one.
export function codeNumber(cells, id) {
  let n = 0;
  for (const cell of cells) {
    if (cell.type !== 'code') continue;
    n += 1;
    if (cell.id === id) return n;
  }
  return 0;
}

// The shell's state, as the header and the footer row say it: { text, tone } with tone 'running' | 'waiting' | 'starting' | 'idle' | 'stopped'.
// "zsh · running cell 3", "zsh · waiting for input", "zsh · starting", "zsh · idle", "shell stopped".
export function kernelStatus(kernel, cells) {
  const shell = (kernel && kernel.shell) || 'shell';
  const state = kernel ? kernel.state : 'stopped';
  if (!kernel || state === 'stopped') return { text: 'shell stopped', tone: 'stopped' };
  if (state === 'starting') return { text: `${shell} · starting`, tone: 'starting' };
  if (state === 'busy') {
    if (kernel.waiting_input) return { text: `${shell} · waiting for input`, tone: 'waiting' };
    const n = kernel.running ? codeNumber(cells, kernel.running) : 0;
    return { text: n ? `${shell} · running cell ${n}` : `${shell} · running`, tone: 'running' };
  }
  return { text: `${shell} · idle`, tone: 'idle' };
}

// The second line of a notebook's row in the task list: "Notebook · Running cell 3" / "Notebook · Idle" / "Notebook · Shell stopped".
export function rowLine(kernel, cells) {
  if (!kernel || kernel.state === 'stopped') return 'Notebook · Shell stopped';
  if (kernel.state === 'busy') {
    const n = kernel.running ? codeNumber(cells, kernel.running) : 0;
    return n ? `Notebook · Running cell ${n}` : 'Notebook · Running';
  }
  return kernel.state === 'starting' ? 'Notebook · Starting' : 'Notebook · Idle';
}

// "0.3s", "12s", "2m 5s", "1h 2m": short, as a shell's right prompt writes it.
export function durationText(ms) {
  const value = Math.max(0, Number(ms) || 0);
  if (value < 10000) return `${(Math.round(value / 100) / 10).toFixed(1)}s`;
  const seconds = Math.round(value / 1000);
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}
// The time running so far: "0:38", "12:05", "1:02:03".
export function elapsedText(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const two = value => String(value).padStart(2, '0');
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
// "14:20" (local time), '' without a time.
export function clockText(at) {
  const date = new Date(Number(at));
  if (!(Number(at) > 0) || !Number.isFinite(date.getTime())) return '';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

// The program a cell started, for "htop draws a full screen": the first word of its first command line (comments and assignments skipped).
export function programOf(source) {
  for (const raw of String(source || '').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const words = line.split(/\s+/).filter(word => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) && !['sudo', 'exec', 'command', 'env', 'time', 'nohup'].includes(word));
    if (!words.length) continue;
    const word = words[0].replace(/^["']|["';|&]+$/g, '');
    const name = word.split('/').pop();
    if (name && /^[\w.+-]+$/.test(name)) return name.slice(0, 40);
  }
  return '';
}

// What stands at the right of a command's first line: { tone, parts, spin, title }. The view translates each part and joins them with " · ".
// tone (also the colour of the prompt mark): 'ok' | 'failed' | 'stopped' | 'running' | 'queued' | 'none'. `title`: the tooltip, "Run 3 · 14:20".
export function resultOf(cell, { now = Date.now() } = {}) {
  if (!cell || cell.type !== 'code') return { tone: 'none', parts: [], title: [] };
  const took = Number.isFinite(cell.duration_ms) ? durationText(cell.duration_ms) : '';
  const title = [Number.isInteger(cell.count) ? `Run ${cell.count}` : '', clockText(cell.ended_at)].filter(Boolean);
  const answer = (tone, ...parts) => ({ tone, parts: parts.filter(Boolean), title });
  const ok = () => answer('ok', took ? `✓ ${took}` : '✓');
  const failed = () => answer('failed', cell.exit === null ? 'failed' : `exit ${cell.exit}`, took);
  switch (cell.state) {
    case 'running': return { tone: 'running', parts: [elapsedText(now - (cell.started_at || now))], title, spin: true };
    case 'queued': return answer('queued', 'queued');
    case 'done': return ok();
    case 'failed': return failed();
    case 'stopped':
    case 'fullscreen': return answer('stopped', 'stopped', took);
    case 'interrupted': return answer('stopped', 'not finished', took);
    default:
      // A cell that waited in the queue and was cancelled keeps the result of its run before.
      if (!Number.isInteger(cell.count) || !Number.isInteger(cell.exit)) return answer('none');
      return cell.exit === 0 ? ok() : failed();
  }
}

// The cell of the prompt row: the last of the cells shown when it is a code cell that never ran; else null (the row is empty).
export function draftOf(cells) {
  const last = cells[cells.length - 1];
  if (!last || last.type !== 'code') return null;
  return last.count === null && last.state === 'idle' && !(last.lines && last.lines.length) ? last : null;
}

// Whether the shell would ask for more after this text, so Enter adds a line instead of running: an open quote, a here-document without its end
// line, a trailing backslash, pipe, && or ||, or a for / while / until / if / case / { / ( that is not closed. When in doubt the answer is false:
// Enter runs and the shell says what is wrong (Cmd/Ctrl+Enter always runs).
const OPENERS = { if: 'fi', for: 'done', while: 'done', until: 'done', select: 'done', case: 'esac', '{': '}' };
const CLOSERS = new Set(['fi', 'done', 'esac', '}']);
const BEFORE_COMMAND = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '{', '!', 'time']);
export function isUnfinished(source) {
  const text = String(source == null ? '' : source);
  const stack = []; // the closers still expected
  const heredocs = []; // { end, tabs } waiting for their bodies at the next line end
  let command = true; // the next word stands where a command does
  let last = ''; // the last token that is not a line end
  let word = '';
  let quoted = false; // the word has a quoted or escaped part, so it is no keyword
  let doubt = false;
  let i = 0;
  const endWord = () => {
    if (!word && !quoted) return;
    const value = quoted ? '' : word;
    const top = stack[stack.length - 1];
    if (command) {
      if (Object.hasOwn(OPENERS, value)) stack.push(OPENERS[value]);
      else if (CLOSERS.has(value)) { if (top === value) stack.pop(); else doubt = true; }
    } else if (value === 'esac' && top === 'esac') stack.pop();
    command = command && BEFORE_COMMAND.has(value);
    last = 'word';
    word = '';
    quoted = false;
  };
  // The index after the quote that starts at `from`, or -1 when it is not closed.
  const closeQuote = (from, escapes) => {
    for (let j = from + 1; j < text.length; j++) {
      if (escapes && text[j] === '\\') j += 1;
      else if (text[j] === text[from]) return j + 1;
    }
    return -1;
  };
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '\\') {
      if (i + 1 >= text.length) return true;
      if (next === '\n') { if (i + 2 >= text.length) return true; i += 2; continue; }
      word += next;
      quoted = true;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = closeQuote(i, ch !== "'" || word.endsWith('$'));
      if (end < 0) return true;
      quoted = true;
      i = end;
      continue;
    }
    // ${…} and $((…)) hold signs that mean something else there.
    if (ch === '$' && (next === '{' || (next === '(' && text[i + 2] === '('))) {
      const mark = next === '{' ? '}' : '))';
      const end = text.indexOf(mark, i + 2);
      if (end < 0) return false;
      quoted = true;
      i = end + mark.length;
      continue;
    }
    if (ch === '(' && next === '(' && !word) {
      const end = text.indexOf('))', i + 2);
      if (end < 0) return false;
      i = end + 2;
      command = false;
      last = 'word';
      continue;
    }
    if (ch === '#' && !word && !quoted) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (ch === '<' && next === '<') {
      endWord();
      if (text[i + 2] === '<') { i += 3; continue; } // a here-string
      const found = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()'"]+))/.exec(text.slice(i));
      if (!found) return false;
      heredocs.push({ end: found[2] ?? found[3] ?? found[4], tabs: found[1] === '-' });
      i += found[0].length;
      command = false;
      last = 'word';
      continue;
    }
    if (ch === ' ' || ch === '\t') { endWord(); i += 1; continue; }
    if (ch === '\n') {
      endWord();
      command = true;
      i += 1;
      while (heredocs.length) {
        const doc = heredocs.shift();
        let found = false;
        while (i < text.length && !found) {
          const end = text.indexOf('\n', i);
          const line = text.slice(i, end < 0 ? text.length : end);
          found = (doc.tabs ? line.replace(/^\t+/, '') : line) === doc.end;
          i = end < 0 ? text.length : end + 1;
        }
        if (!found) return true;
      }
      continue;
    }
    if (ch === ';' || ch === '&' || ch === '|') {
      if (ch === '&' && (text[i - 1] === '>' || text[i - 1] === '<' || next === '>')) { word += ch; i += 1; continue; } // 2>&1, &>file
      endWord();
      const two = ch + (next || '');
      const op = ['&&', '||', '|&', ';;', ';&'].includes(two) ? two : ch;
      i += op.length;
      last = op;
      command = true;
      continue;
    }
    if (ch === '(' || ch === ')') {
      endWord();
      if (stack[stack.length - 1] !== 'esac') { // the patterns of a case end in a ")" of their own
        if (ch === '(') stack.push(')');
        else if (stack[stack.length - 1] === ')') stack.pop();
        else return false;
      }
      command = true;
      last = ch;
      i += 1;
      continue;
    }
    word += ch;
    i += 1;
  }
  endWord();
  if (doubt) return false;
  return heredocs.length > 0 || stack.length > 0 || ['|', '||', '&&', '|&'].includes(last);
}

// ── Shell highlighting of the code editor ("Code editor" in docs/design/shell-notebook-page.md) ──
// Runs of { text, kind } that join back to the source exactly; kind: 'keyword' (shell words and builtins in a command's place), 'string',
// 'var' ($NAME, ${…}, $1, $?), 'comment' or '' (plain). Simple on purpose: a wrong colour never changes what runs.
const KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until', 'case', 'esac', 'function', 'select', 'time',
  'cd', 'export', 'echo', 'printf', 'read', 'source', 'local', 'set', 'unset', 'return', 'exit', 'alias', 'unalias', 'eval', 'exec', 'trap',
  'shift', 'test', 'pushd', 'popd', 'declare', 'typeset', 'readonly', 'let', 'wait', 'kill', 'true', 'false', 'break', 'continue', 'type', 'which',
]);
const COMMAND_START = /(^|[\n;&|(`{]|\b(?:then|do|else|elif)\s)\s*$/;
export function shellTokens(source) {
  const text = String(source || '');
  const runs = [];
  const push = (piece, kind) => {
    if (!piece) return;
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.text += piece;
    else runs.push({ text: piece, kind });
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const before = text.slice(Math.max(0, i - 40), i);
    if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      const stop = end < 0 ? text.length : end;
      push(text.slice(i, stop), 'comment');
      i = stop;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += ch === '"' && text[j] === '\\' ? 2 : 1;
      const stop = Math.min(text.length, j + 1);
      push(text.slice(i, stop), 'string');
      i = stop;
      continue;
    }
    if (ch === '$') {
      const match = /^\$(?:\{[^}\n]*\}?|[A-Za-z_][A-Za-z0-9_]*|[0-9?#@*!$-])/.exec(text.slice(i));
      if (match) { push(match[0], 'var'); i += match[0].length; continue; }
    }
    if (/[A-Za-z_]/.test(ch) && (i === 0 || /[\s;&|(`{]/.test(text[i - 1]))) {
      const word = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(text.slice(i))[0];
      const next = text[i + word.length];
      const isWord = next === undefined || /[\s;&|)`}]/.test(next);
      push(word, isWord && KEYWORDS.has(word) && COMMAND_START.test(before) ? 'keyword' : '');
      i += word.length;
      continue;
    }
    push(ch, '');
    i += 1;
  }
  return runs;
}

// ── Download .ipynb ──
// The notebook as Jupyter's format (nbformat 4.5), the way the server writes it: one stream output per code cell with the kept lines (SGR codes
// kept), the execution count and our metadata. Made from what the page shows; the file on the engine is the same notebook.
export function ipynbOf(doc) {
  const lines = text => {
    const parts = String(text).split('\n');
    return parts.map((line, index) => (index < parts.length - 1 ? `${line}\n` : line)).filter((line, index, all) => line !== '' || index < all.length - 1);
  };
  const cells = (doc && Array.isArray(doc.cells) ? doc.cells : []).map(cell => {
    if (cell.type !== 'code') return { cell_type: 'markdown', id: cell.id, metadata: {}, source: lines(cell.source) };
    const meta = {};
    if (cell.exit !== null && cell.exit !== undefined) meta.exit = cell.exit;
    if (cell.duration_ms !== null && cell.duration_ms !== undefined) meta.duration_ms = cell.duration_ms;
    if (cell.ended_at !== null && cell.ended_at !== undefined) meta.ended_at = cell.ended_at;
    if (cell.state && cell.state !== 'idle') meta.state = cell.state;
    return {
      cell_type: 'code', id: cell.id, metadata: Object.keys(meta).length ? { 't-agent': meta } : {}, source: lines(cell.source),
      execution_count: Number.isInteger(cell.count) ? cell.count : null,
      outputs: cell.lines && cell.lines.length ? [{ output_type: 'stream', name: 'stdout', text: cell.lines.map(line => `${line}\n`) }] : [],
    };
  });
  const notebook = {
    cells,
    metadata: { kernelspec: { name: 'bash', display_name: 'Bash', language: 'bash' }, language_info: { name: 'bash' } },
    nbformat: 4,
    nbformat_minor: 5,
  };
  return `${JSON.stringify(notebook, null, 2)}\n`;
}
// The file name of a notebook's path ("notebooks/release-check.ipynb" -> "release-check.ipynb").
export const fileName = (path, fallback = 'notebook.ipynb') => String(path || '').split('/').filter(Boolean).pop() || fallback;
// A cell's kept output as plain text (Download of a long output).
export const outputText = lines => `${(lines || []).map(stripSgr).join('\n')}\n`;

// ── Folding long cells ("Long cells fold" in docs/design/shell-notebook-page.md) ──
// A cell of more than FOLD_OVER screen lines (a wrapped line counts as the lines it takes on the screen) is long: it shows its first FOLD_SHOW
// lines and "Show all N lines" (N: the lines of its text). How the page shows it, never saved: the file and the cell are unchanged.
export const FOLD_OVER = 12;
export const FOLD_SHOW = 8;

// The lines of a cell's text, as the person counts them in the file (a last newline does not start a new line).
export function lineCount(source) {
  const text = String(source == null ? '' : source);
  if (!text) return 0;
  return text.replace(/\n$/, '').split('\n').length;
}

// The screen lines of a box of `height` px drawn in lines of `lineHeight` px, after its `padding` (top and bottom together); null when it is
// not laid out (a hidden view), so the last answer stays.
export function screenLines(height, lineHeight, padding = 0) {
  if (!(height > 0) || !(lineHeight > 0)) return null;
  return Math.max(0, Math.round((height - padding) / lineHeight));
}

// Whether a cell is long and whether it is folded now: `opened` (Show all, Z, or the editor has had the focus while it was long) and `focused`
// (its editor has the focus: never folded, so nothing is typed into hidden lines). `hold`: the cell becomes opened (it is long while its
// editor has the focus or was just left, so leaving the editor never folds it).
export function foldOf(lines, { opened = false, focused = false } = {}) {
  const long = Number.isFinite(lines) && lines > FOLD_OVER;
  return { long, folded: long && !opened && !focused, hold: long && focused && !opened };
}

// The text of the fold button: "Show all 42 lines" (template "Show all {1} lines" in public/js/i18n-zh-extra.js) or "Show less". N is the
// lines of the text; a few very long lines that wrap past the fold count as their screen lines, so N is never less than what is already shown.
export function foldLabel(folded, source, screen) {
  if (!folded) return 'Show less';
  const lines = lineCount(source);
  return `Show all ${lines > FOLD_SHOW ? lines : Math.max(lines, Number(screen) || 0)} lines`;
}
