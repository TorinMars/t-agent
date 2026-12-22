// The pure rules of the Editor app (docs/design/file-editor.md): paths and names, the `name:line` of quick open, the indentation of a file, what the
// stat of the open files says changed, and the smallest change that turns one text into another. No DOM, no requests.

export const baseName = path => String(path || '').split('/').pop() || '';
export const parentOf = path => { const text = String(path || ''); const cut = text.lastIndexOf('/'); return cut < 0 ? '' : text.slice(0, cut); };
export const joinPath = (folder, name) => (folder ? `${folder}/${name}` : name);
// `path` is `folder` itself or lies inside it.
export const isInside = (path, folder) => path === folder || (folder !== '' && path.startsWith(`${folder}/`));
// The path after `from` (a file or a folder) became `to`, or the path itself when it is not inside.
export const movedPath = (path, from, to) => (path === from ? to : isInside(path, from) ? `${to}${path.slice(from.length)}` : path);

// Why a new name in the tree is not accepted, or '' when it is fine. `siblings`: the names already in the folder.
export function nameProblem(name, siblings = []) {
  const text = String(name);
  if (!text.trim()) return 'Enter a name';
  if (text.includes('/')) return 'A name cannot contain /';
  if (text.includes('\\')) return 'A name cannot contain \\';
  if (text === '.' || text === '..') return 'This name is not allowed';
  if (siblings.includes(text)) return 'This name is already taken';
  return '';
}

// Quick open's field: `src/app.js:42` is the query `src/app.js` at line 42 (`:42:7` also names a column).
export function parseQuery(text) {
  const match = /^(.*?)(?::(\d{1,7}))?(?::(\d{1,7}))?:?$/.exec(String(text || '').trim()) || ['', String(text || '')];
  const line = match[2] ? Number(match[2]) : null;
  return { query: match[1], line: line || null, column: match[3] && line ? Number(match[3]) || null : null };
}

// The fuzzy match of quick open's fall-back (an engine without `files:names`): the characters of the query in order; the file name counts before the
// folders, shorter paths first. Null when the path does not match.
export function fuzzyScore(path, query) {
  const needle = String(query).toLowerCase().replace(/\s+/g, '');
  if (!needle) return 0;
  const within = text => { let at = 0; for (const char of needle) { at = text.indexOf(char, at); if (at < 0) return false; at += 1; } return true; };
  const lower = path.toLowerCase();
  const name = baseName(lower);
  if (name.startsWith(needle)) return 100000 - path.length;
  if (name.includes(needle)) return 80000 - path.length;
  if (within(name)) return 60000 - path.length;
  return within(lower) ? 40000 - path.length : null;
}
export function fuzzyFilter(paths, query, limit = 50) {
  return paths.map(path => ({ path, score: fuzzyScore(path, query) })).filter(item => item.score !== null)
    .sort((a, b) => b.score - a.score || a.path.length - b.path.length).slice(0, limit).map(item => item.path);
}

// The indentation a file uses: { tabs, width }. Tabs when more indented lines start with a tab than with spaces; else the most frequent step between the
// indentation of one line and the deeper next one (2 to 8). `fallback` for a file that says nothing.
export function detectIndent(text, fallback = { tabs: false, width: 2 }) {
  const lines = String(text).split('\n', 3000);
  let tabs = 0;
  let spaces = 0;
  const steps = new Map();
  let previous = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line[0] === '\t') { tabs += 1; previous = 0; continue; }
    const width = line.length - line.trimStart().length;
    // A line that goes on a block comment (` * text`) says nothing about the step.
    if (/^\s+\*/.test(line)) continue;
    if (width) spaces += 1;
    const step = width - previous;
    if (step >= 2 && step <= 8) steps.set(step, (steps.get(step) || 0) + 1);
    previous = width;
  }
  if (tabs > spaces) return { tabs: true, width: 4 };
  const best = [...steps.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  if (best) return { tabs: false, width: best[0] };
  return { ...fallback };
}

// What the stat answers say about the open files. `docs`: [{ path, revision, dirty, disk }], `disk` being what was last found ('changed' | 'deleted' | null)
// and `seen` the revision it was found at; `files`: the answer of `POST <files>/stat`. -> [{ path, action: 'reload' | 'changed' | 'deleted' | 'clear' }].
export function diffStat(docs, files) {
  const by = new Map((files || []).map(item => [item.path, item]));
  const out = [];
  for (const doc of docs) {
    const found = by.get(doc.path);
    if (!found) continue;
    if (!found.exists || found.type !== 'file') { if (doc.disk !== 'deleted') out.push({ path: doc.path, action: 'deleted' }); continue; }
    // No revision: the file is no longer a text the editor reads (too large, binary).
    if (found.revision === doc.revision) { if (doc.disk) out.push({ path: doc.path, action: 'clear' }); continue; }
    if (doc.disk === 'changed' && doc.seen === found.revision) continue; // already shown, and the person keeps theirs
    out.push({ path: doc.path, action: doc.dirty ? 'changed' : 'reload', revision: found.revision });
  }
  return out;
}

// The one replaced range that turns `before` into `after` (common start and end kept), so a reload keeps the selection and the scroll where it can.
export function textChange(before, after) {
  if (before === after) return null;
  let start = 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let end = 0;
  while (end < limit - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end += 1;
  return { from: start, to: before.length - end, insert: after.slice(start, after.length - end) };
}
