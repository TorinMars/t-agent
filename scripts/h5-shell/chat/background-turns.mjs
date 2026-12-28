// A turn that a background result started, not the person ("Background results" in docs/design/claude-chat-background.md): where it begins, what its line
// says, whether it is open, and how results in a row are grouped. No DOM: test/claude-chat-background.test.js.

// The note of a task's end begins such a turn; a `turn` item does it for one that came without a note (chat-state.mjs `unprompted`).
export const isResult = item => item.kind === 'note' && item.task !== undefined && !item.parent;
export const isBoundary = item => isResult(item) || item.kind === 'turn';

// The items of the main conversation in parts: [{ marker: null, items }, { marker, items }, ...]. A background turn ends at the person's next message,
// a divider, a `!` command or the next marker.
export function split(top) {
  const parts = [{ marker: null, items: [] }];
  for (const item of top) {
    if (isBoundary(item)) parts.push({ marker: item, items: [] });
    else {
      if (parts[parts.length - 1].marker && (item.kind === 'user' || item.kind === 'divider' || item.kind === 'shell')) parts.push({ marker: null, items: [] });
      parts[parts.length - 1].items.push(item);
    }
  }
  return parts;
}

// Claude Code's sentence of a task's end -> the task's own name; the words around it are said by the line. Anything else stays as it is.
const SENTENCE = /^(?:Agent|Background command|Background task|Monitor|Dynamic workflow) "([^\n]*)" (?:finished|completed[^"]*|failed[^"]*|was stopped[^"]*|stream ended)$/;
export function resultWords(note) {
  const label = note.tone === 'error' ? 'Background task failed' : note.status === 'stopped' || note.status === 'killed' ? 'Background task stopped' : 'Background task done';
  if (!note.raw) return { label: note.text, name: '' };
  const found = SENTENCE.exec(note.text);
  return found ? { label, name: found[1] } : { label: '', name: note.text };
}

// Whether a turn waits for the person or failed, from what it really holds: a recorded question that is open, a question or plan of Claude's that
// runs, a request (`pending`), or an error that ended it. `blocks`: the decision blocks of the rows (item key -> decision).
// -> { waits: the person has to answer (the turn opens by itself), failed: its reply ended in an error }.
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode']);
export function asks(part, { blocks, pending = false }) {
  const open = part.items.some(item => blocks.get(item.key)?.state === 'open' || (item.kind === 'tool' && ASKS.has(item.name) && item.status === 'running'));
  return { waits: pending || open, failed: part.items.some(item => item.kind === 'note' && item.tone === 'error') };
}

// The results of one run (nothing of the person's between them), grouped: the newest with a reply is shown in full; one that waits for the person,
// failed, still runs or is `kept` (seen on this visit) stays a line of its own; two or more others in a row are one group line, a single one stays.
// `results`: [{ key, reply, waits, failed, running }]. -> { shown: the index of the shown one or -1, entries: [{ one: index } | { group: [index], later }] }.
// `later`: the group stands after the shown one; null when the run shows none.
export function groupResults(results, kept = new Set()) {
  let shown = results.length - 1;
  while (shown >= 0 && !results[shown].reply) shown -= 1;
  const entries = [];
  let bunch = [];
  const flush = () => {
    if (bunch.length === 1) entries.push({ one: bunch[0] });
    else if (bunch.length) entries.push({ group: bunch, later: shown < 0 ? null : bunch[0] > shown });
    bunch = [];
  };
  results.forEach((result, index) => {
    if (index === shown || result.waits || result.failed || result.running || kept.has(result.key)) {
      flush();
      entries.push({ one: index });
    } else bunch.push(index);
  });
  flush();
  return { shown, entries };
}

// `open` holds the keys the person opened and, with `x` before them, the ones they shut; `*bg` opens all (to find a row inside one).
export const isOpen = (open, key, needed) => open.has('*bg') || (!open.has(`x${key}`) && (needed || open.has(key)));
export function toggled(open, key, shown) {
  const next = new Set(open);
  next.delete(key);
  next.delete(`x${key}`);
  next.add(shown ? `x${key}` : key);
  return next;
}

// The keys that say which lines and groups are open and belong to one visit: a session that is opened again groups its results again.
export const ofVisit = key => /^(?:g:|x?n:task:|x?turn:)/.test(key);

// A group line is open when one of its results was asked for (`g:` and the result's key; the members change while results arrive).
export const groupOpen = (open, members) => open.has('*bg') || members.some(key => open.has(`g:${key}`));
export function toggledGroup(open, members, shown) {
  const next = new Set(open);
  for (const key of members) { if (shown) next.delete(`g:${key}`); else next.add(`g:${key}`); }
  return next;
}
