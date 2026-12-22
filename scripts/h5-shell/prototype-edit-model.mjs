// The pure parts of the edit mode of a prototype's viewer (PrototypeEdit.jsx; "Editing in the page" in docs/design/prototype-editing.md): the draft of the
// screens, undo and redo, the operations on it (lib/prototype-edit.js) and the merge with a version that was pushed meanwhile. No React, no DOM.
import doc from '../../lib/prototype-doc.js';
import edit from '../../lib/prototype-edit.js';

const { LIMITS } = doc;

export const { markSource, describeElement, cleanValue, rangeOf, eidAtOffset } = edit;
export const SAVE_MESSAGE = 'Edited in the page';
export const CODE_SAVE_MESSAGE = 'Edited the code in the page';
export const PREVIEW_DELAY_MS = 300;
export const HISTORY_LIMIT = 100;
export const COALESCE_MS = 1500;

// `base`: the version the draft started from; `screens` and `css`: the draft; `coded`: the code editor was used (the message of the save says so).
export function startDraft(proto) {
  const screens = proto.screens.map(screen => ({ id: screen.id, name: screen.name, html: screen.html }));
  return { base: { version: proto.version, screens, css: proto.css || '', start: proto.start }, screens, css: proto.css || '', coded: false, past: [], future: [], last: null };
}
export const htmlOf = (draft, screenId) => { const screen = draft.screens.find(item => item.id === screenId); return screen ? screen.html : ''; };
export function changedScreens(draft) {
  const base = new Map(draft.base.screens.map(screen => [screen.id, screen.html]));
  return draft.screens.filter(screen => base.get(screen.id) !== screen.html).map(screen => screen.id);
}
export const cssChanged = draft => draft.css !== draft.base.css;
export const isDirty = draft => Boolean(draft) && (changedScreens(draft).length > 0 || cssChanged(draft));

// A textarea turns \r\n into \n. The editor shows that form, and what is typed gets the line ends the source had, so the file does not change all over.
export const toEditor = source => String(source).replace(/\r\n?/g, '\n');
export const fromEditor = (text, source) => (String(source).includes('\r\n') ? toEditor(text).replace(/\n/g, '\r\n') : toEditor(text));
// Where two texts differ, as a range of the second: the place of an undone or redone change. null when they are equal.
export function changedRange(before, after) {
  if (before === after) return null;
  const max = Math.min(before.length, after.length);
  let start = 0;
  while (start < max && before[start] === after[start]) start += 1;
  let tail = 0;
  while (tail < max - start && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return { start, end: after.length - tail };
}

const encoder = new TextEncoder();
const bytes = text => encoder.encode(text).length;
export const sizeText = size => (size < 1024 ? `${size} B` : `${Math.round(size / 102.4) / 10} KB`);
// The limits of a push (services/prototype.js), shown before a save: { size, limit } of one screen or of the css, and `over` (what is too large: screen names,
// 'css', 'total'). The total is checked without the comments the server counts too, so it never refuses what the server would take.
export function sizeOf(draft, file, screenId) {
  return file === 'css' ? { size: bytes(draft.css), limit: LIMITS.cssBytes } : { size: bytes(htmlOf(draft, screenId)), limit: LIMITS.screenHtmlBytes };
}
export function tooLarge(draft) {
  const over = draft.screens.filter(screen => bytes(screen.html) > LIMITS.screenHtmlBytes).map(screen => screen.name);
  if (bytes(draft.css) > LIMITS.cssBytes) over.push('css');
  if (bytes(JSON.stringify({ screens: draft.screens, css: draft.css })) > LIMITS.prototypeBytes) over.push('total');
  return over;
}

const withHtml = (screens, screenId, html) => screens.map(screen => (screen.id === screenId ? { ...screen, html } : screen));

// A place to go back to: the whole draft (screens and css), where it was edited (`screen` null: the shared css) and the selection.
const stepOf = (draft, screen, eid, file) => ({ screens: draft.screens, css: draft.css, coded: draft.coded, screen, eid, file });

// What was typed in the code editor, the whole text of one file: { file: 'html' | 'css', screenId, text }. It shares the history of the operations; typing
// in one file is one step (COALESCE_MS). Returns { draft, changed }.
export function applyCode(draft, { file, screenId, text, eid = 0 }, now = Date.now()) {
  const before = file === 'css' ? draft.css : htmlOf(draft, screenId);
  if (text === before) return { draft, changed: false };
  const key = file === 'css' ? 'code:css' : `code:${screenId}`;
  const joins = draft.last && draft.last.key === key && now - draft.last.at < COALESCE_MS && draft.past.length;
  const past = joins ? draft.past : [...draft.past, stepOf(draft, file === 'css' ? null : screenId, eid, file)].slice(-HISTORY_LIMIT);
  const next = file === 'css' ? { css: text } : { screens: withHtml(draft.screens, screenId, text) };
  return { draft: { ...draft, ...next, coded: true, past, future: [], last: { key, at: now } }, changed: true };
}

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
  const past = joins ? draft.past : [...draft.past, stepOf(draft, screenId, eid, 'html')].slice(-HISTORY_LIMIT);
  return { draft: { ...draft, screens: withHtml(draft.screens, screenId, result.html), past, future: [], last: key ? { key, at: now } : null }, eid: result.eid, changed: true };
}

// Undo and redo: the draft of the step, and where the selection was. Returns { draft, screen, eid, file } or null when there is nothing. A step of the shared
// css stays on the shown screen.
export function stepHistory(draft, direction, screenId, eid) {
  const from = direction === 'undo' ? draft.past : draft.future;
  if (!from.length) return null;
  const step = from[from.length - 1];
  const screen = step.screen || screenId;
  const current = stepOf(draft, step.screen, screen === screenId ? eid : step.eid, step.file);
  const rest = from.slice(0, -1);
  const next = direction === 'undo' ? { past: rest, future: [...draft.future, current] } : { past: [...draft.past, current], future: rest };
  return { draft: { ...draft, ...next, screens: step.screens, css: step.css, coded: step.coded || draft.coded, last: null }, screen, eid: step.screen ? step.eid : eid, file: step.file };
}

// The body of the save: every screen (a push replaces them all), the css and the version the draft started from.
export function saveBody(draft) {
  return { screens: draft.screens, css: draft.css, start: draft.base.start || undefined, message: draft.coded ? CODE_SAVE_MESSAGE : SAVE_MESSAGE, baseVersion: draft.base.version };
}
// A new version was pushed while the person edited. The edits can be put on it when every edited screen is still there and unchanged in it, and the css is
// unchanged in it if the person edited it: then { conflicts: [], cssConflict: false, draft } (the newer screens and css with the edited ones in their
// place); else { conflicts: [screen names], cssConflict, draft: null }.
export function rebase(draft, latest) {
  const base = new Map(draft.base.screens.map(screen => [screen.id, screen]));
  const newer = new Map(latest.screens.map(screen => [screen.id, screen]));
  const changed = changedScreens(draft);
  const conflicts = changed.filter(id => !newer.has(id) || newer.get(id).html !== base.get(id).html).map(id => base.get(id).name);
  const cssConflict = cssChanged(draft) && (latest.css || '') !== draft.base.css && (latest.css || '') !== draft.css;
  if (conflicts.length || cssConflict) return { conflicts, cssConflict, draft: null };
  const fresh = startDraft(latest);
  const screens = fresh.screens.map(screen => (changed.includes(screen.id) ? { ...screen, html: htmlOf(draft, screen.id) } : screen));
  return { conflicts: [], cssConflict: false, draft: { ...fresh, screens, css: cssChanged(draft) ? draft.css : fresh.css, coded: draft.coded } };
}
