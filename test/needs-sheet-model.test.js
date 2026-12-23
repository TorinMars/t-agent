// The Needs you sheet without a browser ("The Needs you sheet" in docs/design/page-attention-needs.md): the rows and the buttons of the list, when the swipe on
// the bottom bar may start, the stops of the sheet and where a let-go ends, the shortcut and the open state, and the one-time tip.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);

const item = (id, status, extra = {}) => ({ id, key: `local:${id}`, engine: 'local', title: `Task ${id}`, status, sort_order: 0, ...extra });
const due = (id) => item(id, 'todo', { schedule: JSON.stringify({ kind: 'once', at: '2026-12-11T09:00:00Z' }), schedule_state: 'due' });

test('needsRows: questions, then reviews, then due reminders; nothing else', async () => {
  const { needsRows, workingCount } = await load('needs-model.mjs');
  const items = [item(1, 'review'), item(2, 'working'), item(3, 'waiting_user'), item(4, 'done'), item(5, 'todo'), due(6), item(7, 'review'), item(8, 'waiting_user')];
  const rows = needsRows(items);
  assert.deepEqual(rows.map(row => [row.item.id, row.kind]), [[8, 'question'], [3, 'question'], [7, 'review'], [1, 'review'], [6, 'reminder']], 'the list order of the page: the newest first inside a status');
  assert.equal(rows.length, 5);
  assert.equal(workingCount(items), 1);
  assert.deepEqual(needsRows([]), []);
  assert.deepEqual(needsRows(null), []);
  assert.equal(workingCount(null), 0);
});

test('needsRows: the number of rows is the number the Attention badge shows (needsCount), each task once, a sub-task of a task that needs you is a row too', async () => {
  const { needsRows } = await load('needs-model.mjs');
  const { needsCount } = await load('attention-model.mjs');
  const items = [item(1, 'working'), item(2, 'review', { parent_id: 1 }), item(3, 'waiting_user', { parent_id: 2 }), due(4), item(5, 'cancelled'), item(6, 'todo', { schedule: JSON.stringify({ kind: 'once', at: '2030-01-01T00:00:00Z' }), schedule_state: 'waiting' })];
  const rows = needsRows(items);
  assert.equal(rows.length, needsCount(items));
  assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
  assert.deepEqual(rows.map(row => row.item.id), [3, 2, 4]);
});

test('one count of "Needs you": a parent with two children in different states is counted task by task, only those that need the person', async () => {
  const { needsRows } = await load('needs-model.mjs');
  const { needsCount, homeGroups } = await load('attention-model.mjs');
  const items = [item(1, 'review'), item(2, 'working', { parent_id: 1 }), item(3, 'todo', { parent_id: 1 })];
  assert.equal(homeGroups(items).sections[0].nodes[0].children.length, 2, 'the children are drawn under the parent in Needs you');
  assert.equal(needsCount(items), 1);
  assert.equal(needsRows(items).length, 1);
  // A task that waits for its next time and needs the person is a row of the sheet too: it is in the badge's count.
  const later = item(4, 'review', { schedule: JSON.stringify({ kind: 'repeat', freq: 'daily', time: '09:00' }), schedule_state: 'waiting' });
  assert.equal(needsRows([...items, later]).length, needsCount([...items, later]));
});

test('needsRows: the order of the engines decides between equal rows', async () => {
  const { needsRows } = await load('needs-model.mjs');
  const items = [{ ...item(1, 'review'), engine: 'remote:2', key: 'remote:2:1' }, { ...item(2, 'review'), engine: 'local', key: 'local:2' }];
  assert.deepEqual(needsRows(items, { engines: ['local', 'remote:2'] }).map(row => row.key), ['local:2', 'remote:2:1']);
  assert.deepEqual(needsRows(items, { engines: ['remote:2', 'local'] }).map(row => row.key), ['remote:2:1', 'local:2']);
});

test('rowButtons: T-Attention\'s own actions, Open session only when the session is there', async () => {
  const { rowButtons, NEEDS_LABELS } = await load('needs-model.mjs');
  assert.deepEqual(rowButtons({ kind: 'question' }), ['Handled']);
  assert.deepEqual(rowButtons({ kind: 'question' }, { session: true }), ['Handled', 'Open session']);
  assert.deepEqual(rowButtons({ kind: 'review' }, { session: true }), ['Confirm', 'Reject', 'Open session']);
  assert.deepEqual(rowButtons({ kind: 'reminder' }), ['Mark as done']);
  assert.equal(NEEDS_LABELS.Reject, 'Send back', 'the prototype\'s word for Reject');
  // The actions are the ones the panel's `act` knows (attention-actions.jsx `run`).
  const fs = require('node:fs');
  const source = fs.readFileSync(path.join(dir, 'attention-actions.jsx'), 'utf8');
  for (const name of ['Confirm', 'Reject', 'Handled', 'Mark as done']) assert.ok(source.includes(`'${name}'`), `${name} is run by attention-actions.jsx`);
});

test('the swipe on the bottom bar starts on the bar only', async () => {
  const { barSwipeMayStart, onBarArea } = await load('needs-model.mjs');
  const ok = { wide: false, narrow: true, barShown: true, onBar: true, modalOpen: false, needsOpen: false };
  assert.equal(barSwipeMayStart(ok), true);
  assert.equal(barSwipeMayStart({ ...ok, onBar: false }), false, 'the terminal and the rest of the page never start it');
  assert.equal(barSwipeMayStart({ ...ok, modalOpen: true }), false, 'a dialog, a sheet or a menu is open');
  assert.equal(barSwipeMayStart({ ...ok, needsOpen: true }), false, 'the sheet is open already');
  assert.equal(barSwipeMayStart({ ...ok, wide: true, narrow: false }), false, 'the wide layout has a side sheet instead');
  assert.equal(barSwipeMayStart({ ...ok, barShown: false }), false, 'a keyboard is up: no bar');
  assert.equal(barSwipeMayStart({}), false, 'nothing is assumed');
  // The bar's rect with a 34px strip of the system's home gesture at its bottom.
  const bar = { left: 0, right: 390, top: 754, bottom: 844 };
  assert.equal(onBarArea(bar, 34, { x: 100, y: 780 }), true);
  assert.equal(onBarArea(bar, 34, { x: 100, y: 840 }), false, 'the home-gesture strip is the system\'s');
  assert.equal(onBarArea(bar, 34, { x: 100, y: 700 }), false, 'above the bar');
  assert.equal(onBarArea(bar, 0, { x: 100, y: 843 }), true, 'no inset: all of the bar');
  assert.equal(onBarArea(null, 0, { x: 1, y: 1 }), false);
});

test('the keyboard shortcut is Cmd or Ctrl+Shift+Y', async () => {
  const { isNeedsShortcut } = await load('needs-model.mjs');
  const key = (extra = {}) => ({ key: 'Y', code: 'KeyY', shiftKey: true, metaKey: false, ctrlKey: false, altKey: false, repeat: false, ...extra });
  assert.equal(isNeedsShortcut(key({ metaKey: true }), true), true);
  assert.equal(isNeedsShortcut(key({ ctrlKey: true }), false), true);
  assert.equal(isNeedsShortcut(key({ ctrlKey: true }), true), false, 'Ctrl is the terminal\'s on a Mac');
  assert.equal(isNeedsShortcut(key({ metaKey: true }), false), false);
  assert.equal(isNeedsShortcut(key({ metaKey: true, shiftKey: false }), true), false, 'Cmd+Y alone is the browser\'s');
  assert.equal(isNeedsShortcut(key({ metaKey: true, altKey: true }), true), false);
  assert.equal(isNeedsShortcut(key({ metaKey: true, repeat: true }), true), false, 'a held key opens it once');
  assert.equal(isNeedsShortcut(key({ metaKey: true, key: 'z', code: 'KeyZ' }), true), false);
  assert.equal(isNeedsShortcut(key({ metaKey: true, key: 'н', code: 'KeyY' }), true), true, 'another layout: the key in the place of Y');
  assert.equal(isNeedsShortcut(null, true), false);
});

test('the tip is due once, on a phone, when something needs the person', async () => {
  const { needsTipDue } = await load('needs-model.mjs');
  const base = { seen: false, count: 3, narrow: true, touch: true };
  assert.equal(needsTipDue(base), true);
  assert.equal(needsTipDue({ ...base, seen: true }), false, 'shown before');
  assert.equal(needsTipDue({ ...base, count: 0 }), false, 'nothing to swipe for');
  assert.equal(needsTipDue({ ...base, narrow: false }), false, 'a computer has the shortcut and the badge');
  assert.equal(needsTipDue({ ...base, touch: false }), false);
  assert.equal(needsTipDue(), false);
});

test('releaseStops: a stop or closed, by the position and the speed', async () => {
  const { releaseStops, risenOffset, closeDistance, SHEET_DRAG } = await load('sheet-drag.mjs');
  const size = 800; // the full sheet
  const half = 330; // T of the half stop: the sheet sits 330px lower there
  const stops = [0, half];
  assert.equal(releaseStops({ offset: 0, stops, size }), 0, 'at the full stop');
  assert.equal(releaseStops({ offset: half, stops, size }), 1, 'at the half stop');
  assert.equal(releaseStops({ offset: 100, stops, size }), 0, 'slowly, nearer full');
  assert.equal(releaseStops({ offset: 200, stops, size }), 1, 'slowly, nearer half');
  assert.equal(releaseStops({ offset: half + 40, stops, size }), 1, 'a short pull down from half: back to half');
  assert.equal(releaseStops({ offset: half + closeDistance(size - half) + 1, stops, size }), 'close', 'pulled down by the close distance: closed');
  assert.equal(releaseStops({ offset: half - 60, stops, size }), 1, 'a short pull up from half, slowly: half again');
  assert.equal(releaseStops({ offset: 120, stops, size, velocity: -(SHEET_DRAG.flick + 0.1) }), 0, 'a flick up goes to full');
  assert.equal(releaseStops({ offset: half - 40, stops, size, velocity: -(SHEET_DRAG.flick + 0.1) }), 0, 'a flick up from half goes to full');
  assert.equal(releaseStops({ offset: 100, stops, size, velocity: SHEET_DRAG.flick + 0.1 }), 1, 'a flick down from full stops at half');
  assert.equal(releaseStops({ offset: half + 60, stops, size, velocity: SHEET_DRAG.flick + 0.1 }), 'close', 'a flick down from half closes');
  assert.equal(releaseStops({ offset: half + 2, stops, size, velocity: SHEET_DRAG.flick + 0.1 }), 1, 'a flick that moved the sheet less than a little is a touch');
  assert.equal(releaseStops({ offset: size - 40, stops, size, velocity: -(SHEET_DRAG.flick + 0.1) }), 1, 'a flick up from closed (the swipe on the bar) opens it at half, not full');
  assert.equal(releaseStops({ offset: size - 300, stops, size }), 'close', 'a slow, short pull up from the bar does not open it');
  assert.equal(releaseStops({ offset: size - 460, stops, size }), 1, 'a slow pull up to a good part of the half height opens it');
  assert.equal(releaseStops({ offset: 100, stops: [half, 0], size }), 0, 'the order of the stops does not matter');
  // The finger on the bar: the sheet rises with it, never past full, never below closed.
  assert.equal(risenOffset(size, 0), size);
  assert.equal(risenOffset(size, 250), 550);
  assert.equal(risenOffset(size, 5000), 0);
  assert.equal(risenOffset(size, -30), size);
});

test('the registry of sheets that a finger on the bar drives', async () => {
  const { registerSheetControl, sheetControl } = await load('sheet-drag.mjs');
  assert.equal(sheetControl('h5-x'), null);
  const control = { size: () => 1 };
  const off = registerSheetControl('h5-x', control);
  assert.equal(sheetControl('h5-x'), control);
  const other = { size: () => 2 };
  registerSheetControl('h5-x', other);
  off(); // an old sheet going away does not take the new one's place
  assert.equal(sheetControl('h5-x'), other);
  assert.equal(registerSheetControl('', control)(), undefined, 'a sheet with no id registers nothing');
});

// A document that records the listeners and nothing else.
function fakeDoc() {
  const listeners = {};
  return {
    body: {}, activeElement: null, modal: false,
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) { listeners[type] = (listeners[type] || []).filter(item => item !== fn); },
    querySelector() { return this.modal ? {} : null; },
    fire(type, event) { for (const fn of listeners[type] || []) fn(event); },
    count: type => (listeners[type] || []).length,
  };
}
function sharedStub() {
  const map = new Map();
  globalThis.TAPageState = { store: { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, String(value)), removeItem: key => map.delete(key) }, subscribe: () => () => {} };
  return map;
}
async function startedNeeds(t, { state = {}, apple = true } = {}) {
  const { createStore, initialState } = await load('store.mjs');
  const { startNeeds, NEEDS_TIP_KEY } = await load('needs-sheet-state.mjs');
  const shared = sharedStub();
  t.after(() => { delete globalThis.TAPageState; });
  const ui = createStore({ ...initialState(), input: 'touch', wide: false, ...state });
  ui.notices = [];
  ui.notify = (text, type, options) => { ui.notices.push({ text, type, options }); return ui.notices.length; };
  const doc = fakeDoc();
  const needs = startNeeds(ui, { t: text => text, apple, doc });
  t.after(() => needs.stop());
  return { ui, doc, shared, needs, NEEDS_TIP_KEY };
}

test('openNeeds, closeNeeds, toggleNeeds: one open flag; the side sheet of a wide screen makes the others make way', async t => {
  const { ui, shared, NEEDS_TIP_KEY } = await startedNeeds(t, { state: { wide: true, attention: { open: true, items: [], needs: 0 }, design: { open: true }, files: { open: true } } });
  const closed = [];
  ui.actions.closeAttention = () => { closed.push('attention'); ui.set({ attention: { ...ui.get().attention, open: false } }); };
  ui.actions.closeDesign = () => { closed.push('design'); ui.set({ design: { open: false } }); };
  ui.actions.closeFiles = () => { closed.push('files'); ui.set({ files: { open: false } }); };
  ui.actions.openNeeds();
  assert.equal(ui.get().needsOpen, true);
  assert.deepEqual(closed, ['attention', 'design', 'files'], 'a wide screen shows one side sheet at a time');
  assert.equal(shared.get(NEEDS_TIP_KEY), '1', 'a person who opened it needs no tip');
  ui.actions.toggleNeeds();
  assert.equal(ui.get().needsOpen, false);
  ui.actions.toggleNeeds();
  assert.equal(ui.get().needsOpen, true);
  // T-Attention's panel opens over the side sheet's place: this one closes.
  ui.set({ attention: { open: true, items: [], needs: 0 } });
  assert.equal(ui.get().needsOpen, false);
  // On a phone nothing else is closed.
  const phone = await startedNeeds(t, { state: { wide: false, attention: { open: true } } });
  phone.ui.actions.closeAttention = () => assert.fail('a phone keeps the page where it is');
  phone.ui.actions.openNeeds();
  assert.equal(phone.ui.get().needsOpen, true);
});

test('Cmd+Shift+Y opens and closes it, and leaves a dialog, the mind maps and other keys alone', async t => {
  const { ui, doc } = await startedNeeds(t);
  const press = (extra = {}) => {
    const event = { key: 'Y', code: 'KeyY', shiftKey: true, metaKey: true, ctrlKey: false, altKey: false, repeat: false, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
    doc.fire('keydown', event);
    return event;
  };
  const first = press();
  assert.equal(ui.get().needsOpen, true);
  assert.ok(first.prevented && first.stopped, 'the key is taken, so the terminal does not get it');
  press();
  assert.equal(ui.get().needsOpen, false, 'the same key closes it');
  doc.modal = true;
  press();
  assert.equal(ui.get().needsOpen, false, 'a dialog or a menu keeps its keys');
  doc.modal = false;
  ui.set({ app: { id: 'maps', target: null } });
  press();
  assert.equal(ui.get().needsOpen, false, 'the mind maps keep theirs');
  ui.set({ app: null });
  press({ shiftKey: false });
  press({ ctrlKey: true, metaKey: false });
  assert.equal(ui.get().needsOpen, false, 'only Cmd+Shift+Y on a Mac');
  ui.set({ needsOpen: true });
  doc.modal = true; // the sheet itself is a modal: the key still closes it
  press();
  assert.equal(ui.get().needsOpen, false);
});

test('the tip is shown once per person, after something needs them, never over a dialog', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ui, doc, shared, NEEDS_TIP_KEY } = await startedNeeds(t);
  t.mock.timers.tick(5000);
  assert.deepEqual(ui.notices, [], 'nothing needs the person: no tip');
  doc.modal = true;
  ui.set({ attention: { open: false, status: 'ready', items: [], needs: 2, live: true, focus: null } });
  t.mock.timers.tick(5000);
  assert.deepEqual(ui.notices, [], 'a dialog is open: not now');
  assert.equal(shared.get(NEEDS_TIP_KEY), undefined, 'and not marked as shown');
  doc.modal = false;
  ui.set({ browserRequests: [] }); // the next change looks again
  t.mock.timers.tick(5000);
  assert.equal(ui.notices.length, 1);
  assert.equal(ui.notices[0].text, 'Swipe up on the bar for what needs you');
  assert.equal(ui.notices[0].type, 'info');
  assert.equal(ui.notices[0].options.action.label, 'OK');
  assert.ok(ui.notices[0].options.ms >= 8000, 'long enough to read');
  assert.equal(shared.get(NEEDS_TIP_KEY), '1', 'the shared page state remembers it');
  ui.set({ attention: { ...ui.get().attention, needs: 3 } });
  t.mock.timers.tick(5000);
  assert.equal(ui.notices.length, 1, 'once');
});

test('the tip is not shown to a person who saw it on another device, or on a computer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attention = { open: false, status: 'ready', items: [], needs: 2, live: true, focus: null };
  const seen = await startedNeeds(t, { state: { attention } });
  seen.shared.set(seen.NEEDS_TIP_KEY, '1');
  seen.ui.set({ browserRequests: [] });
  t.mock.timers.tick(5000);
  assert.deepEqual(seen.ui.notices, []);
  const wide = await startedNeeds(t, { state: { attention, wide: true, input: 'pointer' } });
  t.mock.timers.tick(5000);
  assert.deepEqual(wide.ui.notices, []);
});

test('the wiring: the sheet is a lazy chunk, the bar and the rail open it, the key is declared and the Chinese text is there', () => {
  const fs = require('node:fs');
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  assert.match(read('scripts/h5-shell/lazy-screens.jsx'), /NeedsScreen = screen\(\(\) => import\('\.\/screen-needs\.jsx'\), 'NeedsSheet'/);
  assert.match(read('scripts/h5-shell/lazy-screens.jsx'), /'#h5-bnav, #h5-nav-attention', NeedsScreen/, 'a touch of the bar asks for the chunk');
  assert.match(read('scripts/h5-shell/App.jsx'), /<BarGestures ui=\{ui\} \/>/);
  assert.match(read('scripts/h5-shell/App.jsx'), /part=\{NeedsScreen\}/);
  assert.match(read('scripts/h5-shell/entry.jsx'), /startNeeds\(ui,/);
  assert.match(read('scripts/h5-shell/NavRail.jsx'), /needsClick/, 'a click on the badge of the rail opens it');
  assert.match(read('scripts/h5-shell/BottomNav.jsx'), /id="h5-bnav-needs"/, 'a button for the one who cannot swipe');
  assert.match(read('public/js/local-keys.js'), /'h5-needs-tip', 'local', 'cache-of-shared-state'/);
  assert.match(read('public/js/page-state.js'), /'h5-needs-tip'/, 'a shared page choice');
  const zh = read('public/js/i18n-zh-ui.js');
  for (const text of ['Swipe up on the bar for what needs you', 'Send back', '{1} working', 'Nothing needs you']) assert.ok(zh.includes(`"${text}":`), `${text} has a Chinese text`);
});
