// The pure parts of the edit mode of a prototype's viewer (PrototypeEdit.jsx; "Editing in the page" in docs/design/prototype-editing.md): the draft of the
// screens, undo and redo, the operations on it (lib/prototype-edit.js) and the merge with a version that was pushed meanwhile. No React, no DOM.
import doc from '../../lib/prototype-doc.js';
import edit from '../../lib/prototype-edit.js';
import kit from '../../lib/prototype-kit.js';

const { LIMITS, SCREEN_ID, screenIdOf, titleOf } = doc;
export const { COMPONENTS, componentOf } = kit;

export const { markSource, describeElement, cleanValue, rangeOf, eidAtOffset, POSITIONS, SELECTION_LIMIT, normalizeSelection, toggleSelection, describeSelection, styleElements, copyElements } = edit;
export const { NAME_CHARS, canWrap: canWrapAt, canUnwrap: canUnwrapAt } = edit;
export const SAVE_MESSAGE = 'Edited in the page';
export const CODE_SAVE_MESSAGE = 'Edited the code in the page';
export const PREVIEW_DELAY_MS = 300;
export const HISTORY_LIMIT = 100;
export const COALESCE_MS = 1500;

// `base`: the version the draft started from; `screens` and `css`: the draft; `coded`: the code editor was used (the message of the save says so).
export function startDraft(proto) {
  const screens = proto.screens.map(screen => ({ id: screen.id, name: screen.name, html: screen.html }));
  return { base: { version: proto.version, screens, css: proto.css || '', start: proto.start }, screens, css: proto.css || '', start: proto.start, coded: false, past: [], future: [], last: null };
}
export const htmlOf = (draft, screenId) => { const screen = draft.screens.find(item => item.id === screenId); return screen ? screen.html : ''; };
// Screens that are new, or whose name or source differ from the base, by id.
export function changedScreens(draft) {
  const base = new Map(draft.base.screens.map(screen => [screen.id, screen]));
  return draft.screens.filter(screen => { const before = base.get(screen.id); return !before || before.html !== screen.html || before.name !== screen.name; }).map(screen => screen.id);
}
export function removedScreens(draft) {
  const now = new Set(draft.screens.map(screen => screen.id));
  return draft.base.screens.filter(screen => !now.has(screen.id)).map(screen => screen.id);
}
// The order of the screens that are in both lists.
const orderOf = (screens, other) => { const ids = new Set(other.map(screen => screen.id)); return screens.filter(screen => ids.has(screen.id)).map(screen => screen.id).join(' '); };
export const orderChanged = draft => orderOf(draft.screens, draft.base.screens) !== orderOf(draft.base.screens, draft.screens);
export const startChanged = draft => (draft.start || null) !== (draft.base.start || null);
export const cssChanged = draft => draft.css !== draft.base.css;
// Whether the draft `sent` to a save holds everything the draft `now` does: nothing was edited after it.
export const coveredBy = (sent, now) => Boolean(sent && now) && sent.screens === now.screens && sent.css === now.css && sent.start === now.start;
export const isDirty = draft => Boolean(draft) && (changedScreens(draft).length > 0 || removedScreens(draft).length > 0 || orderChanged(draft) || startChanged(draft) || cssChanged(draft));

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
// `other`: after a change of the screen list, the screen that was shown on the far side of this step (undo and redo show the one the state has).
const stepOf = (draft, screen, eid, file, other, eids) => ({ screens: draft.screens, css: draft.css, start: draft.start, coded: draft.coded, screen, eid, file, ...(other ? { other } : {}), ...(eids && eids.length > 1 ? { eids } : {}) });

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
// Returns { draft, eid, changed }. Typing in one field is one undo step (`now` within COALESCE_MS of the last of the same element and property), and so are
// repeated key presses (`action.group`: within `action.within` ms of the last of that group, on the element that one left selected).
const joinsLast = (draft, key, eid, now, within) => Boolean(key && draft.last && draft.last.key === key && now - draft.last.at < within && draft.past.length && (draft.last.eid === undefined || draft.last.eid === eid));
export function applyOperation(draft, screenId, eid, action, now = Date.now()) {
  const before = htmlOf(draft, screenId);
  const run = {
    style: () => edit.setStyle(before, eid, action.property, action.value), text: () => edit.setText(before, eid, action.value),
    remove: () => edit.removeElement(before, eid), duplicate: () => edit.duplicateElement(before, eid), move: () => edit.moveElement(before, eid, action.delta),
  }[action.op];
  const result = run ? run() : { html: before, eid };
  if (result.html === before) return { draft, eid, changed: false };
  const key = action.group ? `keys:${screenId}:${action.group}` : action.op === 'style' || action.op === 'text' ? `${screenId}:${eid}:${action.op}:${action.property || ''}` : '';
  const past = joinsLast(draft, key, eid, now, action.group ? action.within : COALESCE_MS) ? draft.past : [...draft.past, stepOf(draft, screenId, eid, 'html')].slice(-HISTORY_LIMIT);
  return { draft: { ...draft, screens: withHtml(draft.screens, screenId, result.html), past, future: [], last: key ? { key, at: now, ...(action.group ? { eid: result.eid } : {}) } : null }, eid: result.eid, changed: true };
}

// One operation on a selection of several, one step: { op: 'style', property, value } | { op: 'styles', styles: { eid: { property: value } } } | { op: 'remove' } |
// { op: 'duplicate' } | { op: 'move', delta } | { op: 'place', target, position } | { op: 'paste', texts } (after the primary one; with no selection the end of
// the body). Returns { draft, eids, changed }; `eids` is the selection in the new source. `action.group` and `action.within` join key presses, as above.
export function applyMany(draft, screenId, eids, action, now = Date.now()) {
  const before = htmlOf(draft, screenId);
  const run = {
    style: () => ({ html: edit.styleElements(before, Object.fromEntries(eids.map(eid => [eid, { [action.property]: action.value }]))), eids }),
    styles: () => ({ html: edit.styleElements(before, action.styles), eids }),
    remove: () => edit.removeElements(before, eids), duplicate: () => edit.duplicateElements(before, eids), move: () => edit.moveElements(before, eids, action.delta),
    place: () => edit.moveAllTo(before, eids, action.target, action.position), paste: () => edit.pasteElements(before, eids[eids.length - 1] || 0, action.texts),
  }[action.op];
  const result = run ? run() : { html: before, eids };
  if (result.html === before) return { draft, eids, changed: false };
  const list = eids.join();
  const key = action.group ? `keys:${screenId}:${action.group}` : action.op === 'style' ? `${screenId}:${list}:${action.op}:${action.property}` : '';
  const joins = joinsLast(draft, key, list, now, action.group ? action.within : COALESCE_MS);
  const past = joins ? draft.past : [...draft.past, stepOf(draft, screenId, eids[eids.length - 1] || 0, 'html', undefined, eids)].slice(-HISTORY_LIMIT);
  return { draft: { ...draft, screens: withHtml(draft.screens, screenId, result.html), past, future: [], last: key ? { key, at: now, eid: result.eids.join() } : null }, eids: result.eids, changed: true };
}

// Several style properties of one element as one step (a resize, a move): { property: value }, '' removes one.
export function applyStyles(draft, screenId, eid, styles, { group = '', within = 0 } = {}, now = Date.now()) {
  const before = htmlOf(draft, screenId);
  const html = Object.entries(styles).reduce((source, [property, value]) => edit.setStyle(source, eid, property, value).html, before);
  if (html === before) return { draft, eid, changed: false };
  const key = group ? `keys:${screenId}:${group}` : '';
  const past = joinsLast(draft, key, eid, now, within) ? draft.past : [...draft.past, stepOf(draft, screenId, eid, 'html')].slice(-HISTORY_LIMIT);
  return { draft: { ...draft, screens: withHtml(draft.screens, screenId, html), past, future: [], last: key ? { key, at: now, eid } : null }, eid, changed: true };
}
// The style attribute an element would have with those properties (a preview the screen shows while a drag goes on; the draft is not touched).
export function styleText(source, eid, styles = {}) {
  const html = Object.entries(styles).reduce((text, [property, value]) => edit.setStyle(text, eid, property, value).html, source);
  const about = edit.describeElement(html, eid);
  return about ? Object.entries(about.style).map(([name, value]) => `${name}: ${value}`).join('; ') : '';
}

// The element a key moves the selection to: the first numbered child, the parent, the next or the previous sibling (round the end). 0 when there is none.
export function relativeOf(source, eid, to) {
  const node = edit.parseSource(source).byEid.get(eid);
  if (!node) return 0;
  if (to === 'child') { const child = node.children.find(item => item.eid); return child ? child.eid : 0; }
  if (to === 'parent') return node.parent && node.parent.eid ? node.parent.eid : 0;
  const siblings = node.parent ? node.parent.children.filter(item => item.eid) : [];
  if (siblings.length < 2) return 0;
  return siblings[(siblings.indexOf(node) + (to === 'previous' ? siblings.length - 1 : 1)) % siblings.length].eid;
}

// A change of the layers panel on one screen, one undo step: { op: 'name', eids, value } | { op: 'hide', eids, on } | { op: 'lock', eids, on } |
// { op: 'group', eids } | { op: 'stack', eids } | { op: 'ungroup', eids } | { op: 'drop', eids, target, position }. `selected`: the selection, which the marks
// keep. Returns { draft, eids (the selection afterwards), changed }.
export const STACK_STYLE = 'display: flex; flex-direction: column; gap: 8px';
export function applyLayer(draft, screenId, selected, action) {
  const before = htmlOf(draft, screenId);
  const [first] = action.eids;
  const one = result => ({ html: result.html, eids: [result.eid].filter(Boolean) });
  // A mark does not change the numbers of the elements.
  const marked = (name, value) => ({ html: action.eids.reduce((html, eid) => edit.setMark(html, eid, name, value).html, before), eids: selected });
  const run = {
    name: () => marked('data-name', action.value), hide: () => marked('hidden', action.on), lock: () => marked('data-locked', action.on),
    group: () => one(edit.wrapElements(before, action.eids)), stack: () => one(edit.wrapElements(before, action.eids, { name: 'Stack', style: STACK_STYLE })),
    ungroup: () => one(edit.unwrapElement(before, first)),
    drop: () => (action.eids.length > 1 ? edit.moveAllTo(before, action.eids, action.target, action.position) : one(edit.moveTo(before, first, action.target, action.position))),
  }[action.op];
  const result = run ? run() : { html: before, eids: selected };
  if (result.html === before) return { draft, eids: selected, changed: false };
  const past = [...draft.past, stepOf(draft, screenId, selected[selected.length - 1] || 0, 'html', undefined, selected)].slice(-HISTORY_LIMIT);
  return { draft: { ...draft, screens: withHtml(draft.screens, screenId, result.html), past, future: [], last: null }, eids: result.eids, changed: true };
}

// What Select all takes: the siblings of the primary element (itself among them); the body's children with nothing or the body selected.
export function allBeside(source, eid) {
  const tree = edit.parseSource(source);
  const node = eid ? tree.byEid.get(eid) : null;
  const body = tree.elements.find(item => item.tag === 'body');
  const holder = node && node.tag !== 'body' ? node.parent : body || tree.root;
  const locked = item => item.attrs.some(attr => attr.name === 'data-locked');
  for (let up = holder; up && up.attrs; up = up.parent) if (locked(up)) return []; // locked elements are not selected on the canvas
  return holder.children.filter(item => item.eid && item.tag !== 'body' && !locked(item)).map(item => item.eid);
}

const POSITION_STYLES = ['position', 'left', 'top'];
const place = value => String(Math.round(Math.min(10000, Math.max(-2000, Number(value) || 0))));
// Free position: the element lies in its container at `left` and `top`.
function positioned(html, eid, x, y) {
  let out = edit.setStyle(html, eid, 'position', 'absolute').html;
  out = edit.setStyle(out, eid, 'left', `${place(x)}px`).html;
  return edit.setStyle(out, eid, 'top', `${place(y)}px`).html;
}

// The design canvas: a component of the library (`kind`) or an element that is there (`eid`) goes to `target` / `position` (lib/prototype-edit.js POSITIONS;
// target 0 is the end of the body). `free`: { x, y, anchor }: inside the target at that place; `anchor` when the target is not positioned yet. A component
// brings the CSS kit into the shared css. One undo step. Returns { draft, eid, changed }.
export function applyPlacement(draft, screenId, { kind = '', eid = 0, target = 0, position = 'inside', free = null }) {
  const component = kind ? kit.componentOf(kind) : null;
  if (!draft.screens.some(screen => screen.id === screenId) || (kind && !component) || (!kind && !eid)) return { draft, eid, changed: false };
  let html = htmlOf(draft, screenId);
  const before = html;
  // A style does not change the numbers of the elements.
  if (free && free.anchor && target) html = edit.setStyle(html, target, 'position', 'relative').html;
  const where = free ? 'inside' : position;
  const result = component ? edit.insertElement(html, target, where, component.html) : edit.moveTo(html, eid, target, where);
  const moved = result.html !== html;
  // A move that changes no byte can still move a freely placed element inside its container.
  if (!moved && (component || !free)) return { draft, eid, changed: false };
  let next = result.html;
  const id = result.eid;
  if (free) next = positioned(next, id, free.x, free.y);
  else if (!component && edit.describeElement(next, id).style.position === 'absolute') for (const name of POSITION_STYLES) next = edit.setStyle(next, id, name, '').html;
  if (next === before) return { draft, eid, changed: false };
  const css = component ? kit.addKit(draft.css) : draft.css;
  const past = [...draft.past, stepOf(draft, screenId, eid, 'html')].slice(-HISTORY_LIMIT);
  return { draft: { ...draft, screens: withHtml(draft.screens, screenId, next), css, past, future: [], last: null }, eid: id, changed: true };
}

const escapeTitle = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cleanName = name => String(name || '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.screenNameChars);
// A screen's <title> follows its name when it said the old name.
const retitled = (html, from, to) => (titleOf(html) === from ? html.replace(/(<title\b[^>]*>)[\s\S]*?(<\/title>)/i, (all, open, close) => `${open}${escapeTitle(to)}${close}`) : html);
export function newScreenId(screens, name) {
  const taken = new Set(screens.map(screen => screen.id));
  const slug = screenIdOf(name);
  const base = SCREEN_ID.test(slug) ? slug : 'screen';
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) { const id = `${base.slice(0, 36)}-${n}`; if (!taken.has(id)) return id; }
}
const blankScreen = name => `<!doctype html>\n<title>${escapeTitle(name)}</title>\n<body>\n</body>\n`;

// The screen list: { op: 'add', name } | { op: 'copy', from, name } | { op: 'rename', id, name } | { op: 'delete', id } | { op: 'shift', id, delta } |
// { op: 'start', id }. `shown`: the screen on the page. One undo step. Returns { draft, screen (the one to show), changed }.
export function applyScreen(draft, action, shown) {
  const { screens } = draft;
  const same = { draft, screen: shown, changed: false };
  const index = screens.findIndex(screen => screen.id === (action.op === 'copy' ? action.from : action.id));
  if (action.op !== 'add' && index < 0) return same;
  let list = screens;
  let start = draft.start;
  let screen = shown;
  const name = cleanName(action.name);
  if (action.op === 'add' || action.op === 'copy') {
    if (!name || screens.length >= LIMITS.screens) return same;
    const id = newScreenId(screens, name);
    const html = action.op === 'add' ? blankScreen(name) : retitled(screens[index].html, screens[index].name, name);
    const at = action.op === 'add' ? screens.length : index + 1;
    list = [...screens.slice(0, at), { id, name, html }, ...screens.slice(at)];
    screen = id;
  } else if (action.op === 'rename') {
    const before = screens[index];
    if (!name || name === before.name) return same;
    list = screens.map(item => (item.id === before.id ? { id: item.id, name, html: retitled(item.html, before.name, name) } : item));
  } else if (action.op === 'delete') {
    if (screens.length < 2) return same;
    list = screens.filter(item => item.id !== action.id);
    if (start === action.id) start = list[0].id;
    if (shown === action.id) screen = list[Math.min(index, list.length - 1)].id;
  } else if (action.op === 'shift') {
    const to = index + (action.delta < 0 ? -1 : 1);
    if (to < 0 || to >= screens.length) return same;
    list = screens.slice();
    [list[index], list[to]] = [list[to], list[index]];
  } else if (action.op === 'start') {
    if (start === action.id) return same;
    start = action.id;
  } else return same;
  const past = [...draft.past, stepOf(draft, shown, 0, 'html', screen)].slice(-HISTORY_LIMIT);
  return { draft: { ...draft, screens: list, start, past, future: [], last: null }, screen, changed: true };
}

// Undo and redo: the draft of the step, and where the selection was. Returns { draft, screen, eid, file } or null when there is nothing. A step of the shared
// css stays on the shown screen.
export function stepHistory(draft, direction, screenId, eid, eids = null) {
  const from = direction === 'undo' ? draft.past : draft.future;
  if (!from.length) return null;
  const step = from[from.length - 1];
  const wanted = step.screen || screenId;
  const screen = step.screens.some(item => item.id === wanted) || !step.screens.length ? wanted : step.screens[0].id;
  const current = step.other ? stepOf(draft, step.other, eid, step.file, step.screen)
    : stepOf(draft, step.screen, screen === screenId ? eid : step.eid, step.file, undefined, screen === screenId ? eids : step.eids);
  const rest = from.slice(0, -1);
  const next = direction === 'undo' ? { past: rest, future: [...draft.future, current] } : { past: [...draft.past, current], future: rest };
  return { draft: { ...draft, ...next, screens: step.screens, css: step.css, start: step.start, coded: step.coded || draft.coded, last: null }, screen, eid: step.screen ? step.eid : eid, eids: step.screen ? step.eids || (step.eid ? [step.eid] : []) : eids || (eid ? [eid] : []), file: step.file };
}

// The body of the save: every screen (a push replaces them all), the css and the version the draft started from.
export function saveBody(draft) {
  return { screens: draft.screens, css: draft.css, start: draft.start || undefined, message: draft.coded ? CODE_SAVE_MESSAGE : SAVE_MESSAGE, baseVersion: draft.base.version };
}
// The merged list: `latest`'s screens without the removed, with the changed in their place and the added after the screen they follow in the draft. When the
// person reordered, the draft's order wins and screens only the newer version has follow the one they follow there.
function mergeScreens(draft, latest) {
  const changed = new Set(changedScreens(draft));
  const removed = new Set(removedScreens(draft));
  const mine = new Map(draft.screens.map(screen => [screen.id, screen]));
  const theirs = latest.filter(screen => !removed.has(screen.id)).map(screen => (changed.has(screen.id) ? mine.get(screen.id) : screen));
  const insert = (list, screen, source) => {
    let at = 0;
    for (let i = source.findIndex(item => item.id === screen.id) - 1; i >= 0 && !at; i -= 1) at = list.findIndex(item => item.id === source[i].id) + 1;
    list.splice(at, 0, screen);
  };
  if (!orderChanged(draft)) {
    const list = theirs.slice();
    for (const screen of draft.screens) if (!list.some(item => item.id === screen.id) && changed.has(screen.id)) insert(list, screen, draft.screens);
    return list;
  }
  const byId = new Map(theirs.map(screen => [screen.id, screen]));
  const list = draft.screens.filter(screen => byId.has(screen.id) || changed.has(screen.id)).map(screen => byId.get(screen.id) || screen);
  for (const screen of theirs) if (!mine.has(screen.id)) insert(list, screen, theirs);
  return list;
}
// A new version was pushed while the person edited. The edits can be put on it when every screen the person edited, renamed or removed is unchanged in it,
// an added one's id is free, the css, the order and the start screen are unchanged in it where the person changed them: then { conflicts: [],
// cssConflict: false, draft }; else { conflicts: [screen names], cssConflict, draft: null }, with orderConflict / startConflict when those are the case.
export function rebase(draft, latest) {
  const base = new Map(draft.base.screens.map(screen => [screen.id, screen]));
  const newer = new Map(latest.screens.map(screen => [screen.id, screen]));
  const mine = new Map(draft.screens.map(screen => [screen.id, screen]));
  const equal = (a, b) => a.html === b.html && a.name === b.name;
  const conflicts = [
    ...changedScreens(draft).filter(id => (base.has(id) ? !newer.has(id) || !equal(newer.get(id), base.get(id)) : newer.has(id) && !equal(newer.get(id), mine.get(id)))),
    ...removedScreens(draft).filter(id => newer.has(id) && !equal(newer.get(id), base.get(id))),
  ].map(id => (base.get(id) || mine.get(id)).name);
  const cssConflict = cssChanged(draft) && (latest.css || '') !== draft.base.css && (latest.css || '') !== draft.css;
  const orderConflict = orderChanged(draft) && orderOf(latest.screens, draft.base.screens) !== orderOf(draft.base.screens, latest.screens);
  const startConflict = startChanged(draft) && (latest.start || null) !== (draft.base.start || null) && latest.start !== draft.start;
  if (conflicts.length || cssConflict || orderConflict || startConflict) {
    return { conflicts, cssConflict, ...(orderConflict ? { orderConflict } : {}), ...(startConflict ? { startConflict } : {}), draft: null };
  }
  const fresh = startDraft(latest);
  const screens = mergeScreens(draft, fresh.screens);
  const wanted = startChanged(draft) ? draft.start : fresh.start;
  const start = screens.some(screen => screen.id === wanted) ? wanted : screens.length ? screens[0].id : null;
  return { conflicts: [], cssConflict: false, draft: { ...fresh, screens, start, css: cssChanged(draft) ? draft.css : fresh.css, coded: draft.coded } };
}
