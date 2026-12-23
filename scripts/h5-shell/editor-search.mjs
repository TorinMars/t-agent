// Search and replace over the whole folder ("Search and replace" in docs/design/file-editor.md). No React and no DOM, so a Node test can drive it; the view
// is EditorSearch.jsx. The matching here is the server's (services/file-search.js: line by line, the same flags and word boundaries), so a replace changes
// exactly what the search showed.
const DEBOUNCE_MS = 300;
const LIMIT = 2000;

const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function compilePattern({ q, regex, matchCase, word }) {
  const source = regex ? q : escapeRegex(q);
  const flags = matchCase ? 'g' : 'gi';
  const whole = (body, unicode) => {
    if (!word) return body;
    const letter = unicode ? '[\\p{L}\\p{N}_]' : '[A-Za-z0-9_]';
    return `(?<!${letter})(?:${body})(?!${letter})`;
  };
  try { return new RegExp(whole(source, true), `${flags}u`); } catch { return new RegExp(whole(source, false), flags); }
}

// The replacement of one match: with a regular expression `$1`, `$<name>`, `$&` and `$$` mean what they mean in JavaScript; a plain search takes it as is.
export function expandReplacement(replacement, match, regex) {
  if (!regex) return replacement;
  return replacement.replace(/\$(\$|&|\d{1,2}|<([^>]*)>)/g, (whole, token, name) => {
    if (token === '$') return '$';
    if (token === '&') return match[0];
    if (name !== undefined) return match.groups ? match.groups[name] ?? '' : whole;
    let number = Number(token);
    let rest = '';
    if (number >= match.length && token.length === 2) { number = Number(token[0]); rest = token[1]; }
    return number > 0 && number < match.length ? `${match[number] ?? ''}${rest}` : whole;
  });
}

// -> { content, count }. Empty matches are left alone, as the search leaves them out.
export function replaceText(content, query, replacement) {
  const pattern = compilePattern(query);
  let count = 0;
  const lines = content.split('\n').map(line => {
    let out = '';
    let from = 0;
    pattern.lastIndex = 0;
    for (let found = pattern.exec(line); found; found = pattern.exec(line)) {
      if (!found[0].length) {
        pattern.lastIndex += line.codePointAt(pattern.lastIndex) > 0xffff ? 2 : 1;
        if (pattern.lastIndex > line.length) break;
        continue;
      }
      out += line.slice(from, found.index) + expandReplacement(replacement, found, query.regex);
      from = found.index + found[0].length;
      count += 1;
    }
    return from || out ? out + line.slice(from) : line;
  });
  return { content: lines.join('\n'), count };
}

// What a match shows of its line: the text before, the matched part and after it (`text` may be a cut of a long line).
export function matchParts(match) {
  const start = Math.max(0, match.column - 1 - (match.text_offset || 0));
  const lead = match.text.slice(0, start).replace(/^\s+/, '');
  return {
    before: lead.length > 40 ? `…${lead.slice(-40)}` : lead,
    hit: match.text.slice(start, start + match.length),
    after: match.text.slice(start + match.length),
  };
}
// What `match` becomes, for the preview.
export function previewReplacement(match, query, replacement) {
  const pattern = compilePattern(query);
  pattern.lastIndex = Math.max(0, match.column - 1 - (match.text_offset || 0));
  const found = pattern.exec(match.text);
  return found ? expandReplacement(replacement, found, query.regex) : replacement;
}

export function groupMatches(matches) {
  const groups = new Map();
  for (const match of matches) {
    if (!groups.has(match.path)) groups.set(match.path, []);
    groups.get(match.path).push(match);
  }
  return [...groups].map(([path, list]) => ({ path, matches: list }));
}

const queryOf = state => ({ q: state.q, regex: state.regex, matchCase: state.matchCase, word: state.word, include: state.include.trim(), exclude: state.exclude.trim() });
export const sameQuery = (a, b) => Boolean(a && b) && ['q', 'regex', 'matchCase', 'word', 'include', 'exclude'].every(key => a[key] === b[key]);
export function searchUrl(base, query) {
  const params = new URLSearchParams({ q: query.q, regex: query.regex ? '1' : '0', case: query.matchCase ? '1' : '0', word: query.word ? '1' : '0', limit: String(LIMIT) });
  if (query.include) params.set('include', query.include);
  if (query.exclude) params.set('exclude', query.exclude);
  return `${base}/search?${params}`;
}

// The search of one task's folder, kept on its workspace while the page is open: the fields, the answer and which files are folded.
export function searchOf(ws) {
  ws.search ||= { q: '', replace: '', regex: false, matchCase: false, word: false, include: '', exclude: '', showReplace: false, showFilters: false, results: null, error: '', busy: false, replacing: false, collapsed: new Set(), sequence: 0, timer: null, focus: 0 };
  return ws.search;
}

export async function runSearch(ws, api) {
  const state = searchOf(ws);
  clearTimeout(state.timer);
  const query = queryOf(state);
  const sequence = state.sequence += 1;
  state.error = '';
  if (!query.q) { state.results = null; state.busy = false; ws.emit(); return; }
  state.busy = true;
  ws.emit();
  try {
    const answer = await api('GET', searchUrl(ws.base, query));
    if (sequence !== state.sequence) return;
    const same = state.results && sameQuery(state.results.query, query);
    state.results = { query, groups: groupMatches(answer.matches || []), total: (answer.matches || []).length, truncated: Boolean(answer.truncated), limitedBy: answer.limited_by };
    if (!same) state.collapsed = new Set();
  } catch (error) {
    if (sequence !== state.sequence) return;
    state.results = null;
    state.error = (error && error.message) || 'FILE_OPERATION_FAILED';
  }
  state.busy = false;
  ws.emit();
}

// Changes a field; a change of what is searched searches again after a pause.
export function setSearch(ws, api, patch) {
  const state = searchOf(ws);
  Object.assign(state, patch);
  if (['q', 'regex', 'matchCase', 'word', 'include', 'exclude'].some(key => key in patch)) {
    clearTimeout(state.timer);
    state.timer = setTimeout(() => void runSearch(ws, api), 'q' in patch || 'include' in patch || 'exclude' in patch ? DEBOUNCE_MS : 0);
  }
  ws.emit();
}

// The open files that were written are read again (in place, so their undo can take the change back).
async function refreshOpen(ws, paths) {
  for (const path of paths) if (ws.doc(path)) await ws.reload(path);
  if (paths.length) ws.touched();
}

// Reads each file, replaces and saves it against the revision that was read. -> { count, done: [{ path, before, revision }], failed: [{ path, error }] }
export async function replaceInFiles(ws, api, paths, query, replacement) {
  const done = [];
  const failed = [];
  let count = 0;
  for (const path of paths) {
    try {
      const file = await api('GET', `${ws.base}/content?path=${encodeURIComponent(path)}`);
      const next = replaceText(file.content, query, replacement);
      if (!next.count || next.content === file.content) continue;
      const saved = await api('PUT', `${ws.base}/content`, { path, content: next.content, revision: file.revision });
      done.push({ path, before: file.content, revision: saved.revision });
      count += next.count;
    } catch (error) { failed.push({ path, error: (error && error.message) || 'FILE_OPERATION_FAILED' }); }
  }
  await refreshOpen(ws, done.map(item => item.path));
  return { count, done, failed };
}

// Puts back what a replace wrote over; a file that changed since is left as it is. -> the paths that could not be put back.
export async function undoReplace(ws, api, done) {
  const failed = [];
  const written = [];
  for (const item of done) {
    try {
      await api('PUT', `${ws.base}/content`, { path: item.path, content: item.before, revision: item.revision });
      written.push(item.path);
    } catch { failed.push(item.path); }
  }
  await refreshOpen(ws, written);
  return failed;
}
