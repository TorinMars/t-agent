// Deleting with Undo on the page ("Deleting and undo" in docs/design/deleting-and-undo.md): one helper for every recoverable deletion. The deletion
// runs at once on the engine that keeps the record (its `…/undoable-delete` route, which deletes it and keeps the exact record for the window), the
// lists change through what they already listen to, and a feedback capsule says what happened ("Chat deleted") with Undo, which calls the record's
// `…/undo-delete` route. Nothing waits in the page: leaving the page or closing the app loses only the capsule, the deletion has already happened.
//
// An engine that cannot keep the record (an older version, a company computer that hands its data over, a task with sub-tasks, a service link, an
// owner that is offline) answers 409 DELETE_UNDO_UNSUPPORTED, or does not know the route (404, 405, 501), and deletes nothing: the page then asks the
// question it asked before and sends the plain delete, so an Undo that cannot work is never shown.
//
// Several deletions while a capsule shows are one group: the capsule says how many ("2 deleted") and Undo puts every one of them back, newest first.
// The group ends with its capsule (`live(id)` asks the notices whether it is still on screen, held by the pointer, a finger or the focus).
//
// Pure apart from the functions it is given (test/undoable-delete.test.js): createUndoableDeletes({ notify, live, confirm, report, translate }).

// How long the capsule offers Undo: the time of a capsule with an action (DURATIONS.feedbackAction in notices-model.mjs). One constant for every
// Undo of the page (a deletion, a closed column, a deleted session, a note). The engine keeps the record much longer (5 minutes), so an Undo of a
// capsule that was held is still in time.
export const UNDO_MS = 8000;
export const UNSUPPORTED = 'DELETE_UNDO_UNSUPPORTED';

const codeOf = error => (error && error.data && typeof error.data.error === 'string' ? error.data.error : '');

// Whether the answer of an undoable route means "ask, then delete for good": the engine said so, or it does not know the route (an older version).
export function askInstead(error) {
  if (!error) return false;
  if (codeOf(error) === UNSUPPORTED) return true;
  if (error.status === 405 || error.status === 501) return true;
  // An older engine's router answers an unknown path with its own 404 (no code, an HTML page, NOT_FOUND, or the home's PERSONAL_HOME_NOT_ALLOWED).
  // Only the answers that say the record itself is gone are not a reason to ask: they are said as an error.
  return error.status === 404 && !GONE.has(codeOf(error));
}
const GONE = new Set(['MEMORY_NOT_FOUND', 'REMOTE_NOT_FOUND', 'Chat not found', 'DELETE_NOT_UNDOABLE']);

// Whether an engine of the page's list deletes `kind` with Undo: true for this machine's own engine, the capability `delete:undo:<kind>` of a linked
// one, null while its capabilities are not known (the page tries, and a refusal brings the question).
export function undoOn(sources, engine, kind) {
  if (engine === 'local') return true;
  const source = (Array.isArray(sources) ? sources : []).find(entry => entry && entry.key === engine);
  if (!source || !Array.isArray(source.capabilities)) return null;
  return source.capabilities.includes(`delete:undo:${kind}`);
}

// The text of a group's capsule: one deletion says its own sentence, several say how many.
export const groupText = entries => (entries.length === 1 ? entries[0].text : `${entries.length} deleted`);

export function createUndoableDeletes({ notify, live = () => false, confirm = async () => false, report = () => {}, translate = text => text } = {}) {
  let group = null; // { id, entries: [{ text, restore, done }] }

  function show() {
    const current = group;
    const shown = current.entries.filter(entry => !entry.done);
    current.id = notify(shown.length === 1 ? shown[0].text : translate(groupText(shown)), 'info', { ms: UNDO_MS, action: { label: 'Undo', run: () => { void undoGroup(current); } } });
  }

  async function undoGroup(target) {
    if (group === target) group = null;
    for (const entry of [...target.entries].reverse()) {
      if (entry.done) continue;
      entry.done = true;
      try { await entry.restore(); } catch (error) { report(entry, error); }
    }
  }

  // `text`: the capsule's sentence; `remove()`: the undoable request (resolves with the engine's answer, which carries `undo`); `restore()`: the
  // Undo request and what puts the record back on the page; `gone(answer)`: the page update after the delete. `fallback`: when the engine cannot
  // keep the record, either { open() } (the part's own dialog, which asks and sends the plain delete itself) or { question, remove(), done } (the
  // question through `confirm`, then the plain delete and the success capsule `done`); without it the refusal is thrown.
  // -> { undoable: true, removed: true } | { undoable: false, removed } (removed false when the question was answered No or the dialog opened).
  async function run({ text, remove, restore, gone = () => {}, fallback = null }) {
    let answer;
    try { answer = await remove(); } catch (error) {
      if (!fallback || !askInstead(error)) throw error;
      if (typeof fallback.open === 'function') { fallback.open(error); return { undoable: false, removed: false, asked: true }; }
      if (!await confirm(fallback.question)) return { undoable: false, removed: false };
      const plain = await fallback.remove();
      gone(plain);
      if (fallback.done) notify(fallback.done, 'success');
      return { undoable: false, removed: true };
    }
    gone(answer);
    if (!answer || !answer.undo) return { undoable: false, removed: true };
    const entry = { text, restore, done: false };
    if (group && live(group.id) && group.entries.some(item => !item.done)) group.entries.push(entry);
    else group = { id: 0, entries: [entry] };
    show();
    return { undoable: true, removed: true };
  }

  return { run, get group() { return group; } };
}
