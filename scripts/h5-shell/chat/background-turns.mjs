// A turn that a background result started, not the person ("Background results" in docs/design/claude-chat-page.md): where it begins, what its line
// says and whether it is open. No DOM: test/claude-chat-background.test.js.

// The note of a task's end begins such a turn; a `turn` item does it for one that came without a note (chat-state.mjs `unprompted`).
export const isResult = item => item.kind === 'note' && item.task !== undefined && !item.parent;
export const isBoundary = item => isResult(item) || item.kind === 'turn';

// The items of the main conversation in parts: [{ marker: null, items }, { marker, items }, ...]. A background turn ends at the person's next message,
// a divider or the next marker.
export function split(top) {
  const parts = [{ marker: null, items: [] }];
  for (const item of top) {
    if (isBoundary(item)) parts.push({ marker: item, items: [] });
    else {
      if (parts[parts.length - 1].marker && (item.kind === 'user' || item.kind === 'divider')) parts.push({ marker: null, items: [] });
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

// Whether a turn asks the person, from what it really holds: a recorded question, a question or plan of Claude's, a request (`asked`), or an error
// that ended it. `blocks`: the decision blocks of the rows (item key -> decision). -> { open: it opens by itself, waits: the person has to answer }.
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode']);
export function asks(part, { blocks, pending = false }) {
  const decisions = part.items.map(item => blocks.get(item.key)).filter(Boolean);
  const questions = part.items.filter(item => item.kind === 'tool' && ASKS.has(item.name));
  const failed = part.items.some(item => item.kind === 'note' && item.tone === 'error');
  return {
    open: pending || Boolean(part.marker.asked) || decisions.length > 0 || questions.length > 0 || failed,
    waits: pending || decisions.some(decision => decision.state === 'open') || questions.some(item => item.status === 'running'),
  };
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
