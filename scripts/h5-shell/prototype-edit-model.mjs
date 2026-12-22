// The pure parts of the edit mode of a prototype's viewer (PrototypeEdit.jsx; "Editing in the page" in docs/design/prototype-editing.md): the draft of the
// screens, undo and redo, the operations on it (lib/prototype-edit.js) and the merge with a version that was pushed meanwhile. No React, no DOM.
import edit from '../../lib/prototype-edit.js';

export const { markSource, describeElement, cleanValue } = edit;
export const SAVE_MESSAGE = 'Edited in the page';
export const HISTORY_LIMIT = 100;
export const COALESCE_MS = 1500;

// `base`: the version the draft started from; `screens`: the draft.
export function startDraft(proto) {
  const screens = proto.screens.map(screen => ({ id: screen.id, name: screen.name, html: screen.html }));
  return { base: { version: proto.version, screens, css: proto.css, start: proto.start }, screens, past: [], future: [], last: null };
}
export const htmlOf = (draft, screenId) => { const screen = draft.screens.find(item => item.id === screenId); return screen ? screen.html : ''; };
export function changedScreens(draft) {
  const base = new Map(draft.base.screens.map(screen => [screen.id, screen.html]));
  return draft.screens.filter(screen => base.get(screen.id) !== screen.html).map(screen => screen.id);
}
export const isDirty = draft => Boolean(draft) && changedScreens(draft).length > 0;

const withHtml = (screens, screenId, html) => screens.map(screen => (screen.id === screenId ? { ...screen, html } : screen));

// One operation on one screen: { op: 'style', property, value } | { op: 'text', value } | { op: 'remove' } | { op: 'duplicate' } | { op: 'move', delta }.
// Returns { draft, eid, changed }. Typing in one field is one undo step (`now` within COALESCE_MS of the last of the same element and property).
export function applyOperation(draft, screenId, eid, action, now = Date.now()) {
  const before = htmlOf(draft, screenId);
  const run = {
    style: () => edit.setStyle(before, eid, action.property, action.value), text: () => edit.setText(before, eid, action.value),
    remove: () => edit.removeElement(before, eid), duplicate: () => edit.duplicateElement(before, eid), move: () => edit.moveElement(before, eid, action.delta),
  }[action.op];
  const result = run ? run() : { html: before, eid };
  if (result.html === before) return { draft, eid, changed: false };
  const key = action.op === 'style' || action.op === 'text' ? `${screenId}:${eid}:${action.op}:${action.property || ''}` : '';
  const joins = key && draft.last && draft.last.key === key && now - draft.last.at < COALESCE_MS && draft.past.length;
  const past = joins ? draft.past : [...draft.past, { screens: draft.screens, screen: screenId, eid }].slice(-HISTORY_LIMIT);
  return { draft: { ...draft, screens: withHtml(draft.screens, screenId, result.html), past, future: [], last: key ? { key, at: now } : null }, eid: result.eid, changed: true };
}

// Undo and redo: the screens of the step, and where the selection was. Returns { draft, screen, eid } or null when there is nothing.
export function stepHistory(draft, direction, screenId, eid) {
  const from = direction === 'undo' ? draft.past : draft.future;
  if (!from.length) return null;
  const step = from[from.length - 1];
  const current = { screens: draft.screens, screen: step.screen, eid: step.screen === screenId ? eid : step.eid };
  const rest = from.slice(0, -1);
  const next = direction === 'undo' ? { past: rest, future: [...draft.future, current] } : { past: [...draft.past, current], future: rest };
  return { draft: { ...draft, ...next, screens: step.screens, last: null }, screen: step.screen, eid: step.eid };
}

// The body of the save: every screen (a push replaces them all), the css of the base and the version it started from.
export function saveBody(draft) {
  return { screens: draft.screens, css: draft.base.css, start: draft.base.start || undefined, message: SAVE_MESSAGE, baseVersion: draft.base.version };
}
// A new version was pushed while the person edited. The edits can be put on it when every edited screen is still there and unchanged in it: then
// { conflicts: [], draft } (the newer screens with the edited ones in their place, the newer css); else { conflicts: [names], draft: null }.
export function rebase(draft, latest) {
  const base = new Map(draft.base.screens.map(screen => [screen.id, screen]));
  const newer = new Map(latest.screens.map(screen => [screen.id, screen]));
  const changed = changedScreens(draft);
  const conflicts = changed.filter(id => !newer.has(id) || newer.get(id).html !== base.get(id).html).map(id => base.get(id).name);
  if (conflicts.length) return { conflicts, draft: null };
  const fresh = startDraft(latest);
  const screens = fresh.screens.map(screen => (changed.includes(screen.id) ? { ...screen, html: htmlOf(draft, screen.id) } : screen));
  return { conflicts: [], draft: { ...fresh, screens } };
}
