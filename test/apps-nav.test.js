// The pins of the bar and the rail and the one-time notice ("Built in step 6" in docs/design/apps-and-navigation.md; scripts/h5-shell/apps-nav.mjs): the pure parts, and the
// part that follows the shared page state and the server's list, run against a made-up store, page state and engine.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

const dir = path.join(__dirname, '..', 'scripts', 'h5-shell');
const load = name => import(pathToFileURL(path.join(dir, name)).href);
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('pinsFromMap: the pins in the order of their time, unpins and unknown apps left out', async () => {
  const { pinsFromMap } = await load('apps-nav.mjs');
  assert.deepEqual(pinsFromMap({ maps: 30, learn: 10, protos: 20 }), ['learn', 'protos', 'maps']);
  assert.deepEqual(pinsFromMap(JSON.stringify({ maps: 30, learn: -40 })), ['maps'], 'a negative time is an unpin; a JSON text is read');
  assert.deepEqual(pinsFromMap({ maps: 5, mail: 5 }), ['mail', 'maps'], 'a tie goes by id');
  assert.deepEqual(pinsFromMap({ nope: 5, settings: 6, music: 7, browser: 8, 'Bad Id': 9, maps: 1 }), ['maps'], 'only apps that can be pinned and have a screen of the page');
  for (const bad of [null, undefined, '', 'text', '[1]', [1, 2], 5]) assert.deepEqual(pinsFromMap(bad), [], String(bad));
});

test('pinsFromAnswer, visiblePins and sameList', async () => {
  const { pinsFromAnswer, visiblePins, sameList } = await load('apps-nav.mjs');
  assert.deepEqual(pinsFromAnswer({ pins: { order: ['learn', 'nope', 'maps', 5] } }), ['learn', 'maps']);
  assert.equal(pinsFromAnswer({ apps: [] }), null, 'an older engine has no pins: the page state\'s stay');
  assert.equal(pinsFromAnswer(null), null);
  assert.deepEqual(visiblePins(['learn', 'maps'], false), ['maps'], 'English learning off: Learn goes at once');
  assert.deepEqual(visiblePins(['learn', 'maps'], true), ['learn', 'maps']);
  assert.deepEqual(visiblePins(undefined), []);
  assert.ok(sameList(['a', 'b'], ['a', 'b']) && !sameList(['a', 'b'], ['b', 'a']) && !sameList(['a'], ['a', 'b']) && !sameList(null, []));
});

test('the notice: its words, which apps left, and when it is due', async () => {
  const { noticeMessage, goneApps, noticeDue, NOTICE_TITLE, NOTICE_ACTION } = await load('apps-nav.mjs');
  const join = titles => titles.join(' and ');
  assert.equal(NOTICE_TITLE, 'The bar has changed');
  assert.equal(NOTICE_ACTION, 'Open All apps');
  assert.equal(noticeMessage({ pinned: ['Mind maps'], gone: ['Learn', 'Prototypes'], list: join }), 'Mind maps is on the bar. Learn and Prototypes are in search and All apps.');
  assert.equal(noticeMessage({ pinned: ['Learn'], gone: ['Mind maps'], list: join }), 'Learn is on the bar. Mind maps is in search and All apps.');
  assert.equal(noticeMessage({ wide: true, pinned: ['Mind maps', 'Learn'], gone: ['Prototypes'], list: join }), 'Mind maps and Learn are on the rail. Prototypes is in search and All apps.');
  assert.equal(noticeMessage({ pinned: [], gone: ['Mind maps', 'Learn', 'Prototypes'], list: join }), 'Mind maps and Learn and Prototypes are in search and All apps.', 'nothing is pinned');
  assert.equal(noticeMessage({ pinned: ['Mind maps'], gone: [] }), 'Mind maps is on the bar.', 'everything else is off');
  assert.equal(noticeMessage({ pinned: [], gone: [] }), 'Everything else is in search and All apps.');
  assert.equal(noticeMessage({ pinned: ['Learn'], gone: ['Mind maps'], translate: text => `<${text}>`, list: join }), '<{1} is on the bar.>'.replace('{1}', 'Learn') + ' ' + '<{1} is in search and All apps.>'.replace('{1}', 'Mind maps'), 'each sentence is translated whole');
  assert.deepEqual(goneApps(['maps']), ['learn', 'protos']);
  assert.deepEqual(goneApps([], id => id !== 'learn'), ['maps', 'protos'], 'an app that is off is not named');
  assert.deepEqual(goneApps(['maps', 'learn', 'protos']), []);
  assert.equal(noticeDue({ seeded: 'migrated' }), true);
  assert.equal(noticeDue({ seeded: 'fresh' }), false, 'a fresh install had no old bar');
  assert.equal(noticeDue({ seeded: null }), false, 'not decided yet');
  assert.equal(noticeDue({ seeded: 'migrated', seen: true }), false);
  assert.equal(noticeDue({ seeded: 'migrated', pane: true }), false);
  assert.equal(noticeDue({ seeded: 'migrated', busy: true }), false);
});

// A page state of this browser, the store of the page, a clock for the timers and an engine that answers GET /api/apps.
function harness({ cache = null, answer = null, notice = false, learn = true } = {}) {
  const shared = new Map(cache ? Object.entries(cache) : []);
  const listeners = new Set();
  globalThis.TAPageState = {
    store: { getItem: key => (shared.has(key) ? shared.get(key) : null), setItem: (key, value) => shared.set(key, String(value)), removeItem: key => shared.delete(key) },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  let state = { appPins: [], wide: false, learnEnabled: learn, notices: [] };
  const subscribers = new Set();
  const events = [];
  const ui = {
    get: () => state,
    set(patch) { const next = typeof patch === 'function' ? patch(state) : patch; if (!next) return; state = { ...state, ...next }; for (const fn of [...subscribers]) fn(); },
    subscribe: fn => { subscribers.add(fn); return () => subscribers.delete(fn); },
    actions: { openAllApps: () => events.push('openAllApps') },
    notifyEvent: event => { events.push(event); ui.set({ notices: [...state.notices, event] }); },
  };
  const requests = [];
  const engine = { answer };
  const api = async (method, url) => { requests.push([method, url]); if (!engine.answer) throw new Error('older engine'); return engine.answer; };
  const doc = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {}, querySelector: () => null };
  const win = { addEventListener() {}, removeEventListener() {} };
  return { ui, api, doc, win, shared, listeners, events, requests, engine, changed: () => listeners.forEach(fn => fn(['h5-apps-pinned'])) };
}
const answerOf = (order, extra = {}) => ({ apps: ['maps', 'protos', 'learn', 'mail'].map(id => ({ id, on: true, pinnable: true, pinned: order.includes(id) })), pins: { order, bar: order[0] || null, rail: order.slice(0, 3) }, seeded: 'fresh', ...extra });
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

test('the pins are in the store before the first answer, the server\'s list replaces them, and a pin from All apps shows at once', async () => {
  const { startAppsNav } = await load('apps-nav.mjs');
  const h = harness({ cache: { 'h5-apps-pinned': JSON.stringify({ learn: 10, maps: 20 }) }, answer: answerOf(['learn']) });
  const nav = startAppsNav(h.ui, { api: h.api, doc: h.doc, win: h.win });
  assert.deepEqual(h.ui.get().appPins, ['learn', 'maps'], 'from the page state\'s cache, before any request answers');
  await tick(5);
  assert.deepEqual(h.requests[0], ['GET', '/api/apps']);
  assert.deepEqual(h.ui.get().appPins, ['learn'], 'the server\'s list: an app that is off is not in it');
  // All apps (or the search bar, or Manage apps) got an answer of a pin: the bar follows at once, with no new read.
  const before = h.requests.length;
  h.ui.actions.setAppsData(answerOf(['protos', 'learn']));
  assert.deepEqual(h.ui.get().appPins, ['protos', 'learn']);
  h.ui.actions.setAppsData(answerOf([]));
  assert.deepEqual(h.ui.get().appPins, [], 'an unpin takes it from the bar');
  assert.equal(h.requests.length, before);
  const same = h.ui.get().appPins;
  h.ui.actions.setAppsData(answerOf([]));
  assert.equal(h.ui.get().appPins, same, 'the same list keeps its identity: nothing is drawn again');
  nav.stop();
});

test('another device pins: the page state\'s key changes, the page reads the server\'s list and the bar follows; an older engine keeps the page state\'s pins', async () => {
  const { startAppsNav } = await load('apps-nav.mjs');
  const h = harness({ answer: null });
  const nav = startAppsNav(h.ui, { api: h.api, doc: h.doc, win: h.win });
  await tick(5);
  assert.deepEqual(h.ui.get().appPins, [], 'an older engine has no list, and nothing is pinned in the page state');
  h.shared.set('h5-apps-pinned', JSON.stringify({ maps: 5 }));
  h.changed();
  assert.deepEqual(h.ui.get().appPins, ['maps'], 'no answer of the server ever came: the cache is the truth');
  await tick(450);
  assert.ok(h.requests.length >= 2, 'a change of the key asks the server again');
  h.engine.answer = answerOf(['maps', 'mail']);
  h.shared.set('h5-apps-pinned', JSON.stringify({ maps: 5, mail: 6 }));
  h.changed();
  await tick(450);
  assert.deepEqual(h.ui.get().appPins, ['maps', 'mail']);
  nav.stop();
});

test('a pane has no pins and no notice', async () => {
  const { startAppsNav } = await load('apps-nav.mjs');
  const h = harness({ cache: { 'h5-apps-pinned': JSON.stringify({ maps: 5 }) }, answer: answerOf(['maps']) });
  startAppsNav(h.ui, { api: h.api, doc: h.doc, win: h.win, pane: true });
  await tick(5);
  assert.deepEqual(h.ui.get().appPins, []);
  assert.deepEqual(h.requests, []);
});

test('the notice comes once, after the migration only, when nothing else is open, and the other devices stay quiet through the shared key', async () => {
  const { startAppsNav, BAR_NOTICE_KEY } = await load('apps-nav.mjs');
  assert.equal(BAR_NOTICE_KEY, 'h5-bar-notice');
  const t = text => text;
  // A fresh install: the pin is seeded, the person is told nothing.
  const fresh = harness({ answer: answerOf(['maps'], { seeded: 'fresh' }) });
  const freshNav = startAppsNav(fresh.ui, { api: fresh.api, t, doc: fresh.doc, win: fresh.win, delayMs: 20 });
  await tick(120);
  assert.deepEqual(fresh.events, []);
  freshNav.stop();
  // A person who had the old bar: one banner that names the pinned app and offers All apps; it is remembered in the shared key.
  const h = harness({ answer: answerOf(['learn'], { seeded: 'migrated' }) });
  const nav = startAppsNav(h.ui, { api: h.api, t, doc: h.doc, win: h.win, delayMs: 20 });
  h.ui.set({ notices: [{ id: 1 }] }); // another notice is up (the Needs you tip, say): the banner waits
  await tick(120);
  assert.deepEqual(h.events.filter(event => event.title), [], 'it takes turns with another notice');
  h.ui.set({ notices: [] });
  await tick(120);
  const shown = h.events.filter(event => event.title);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'The bar has changed');
  assert.equal(shown[0].message, 'Learn is on the bar. Mind maps and Prototypes are in search and All apps.');
  assert.equal(shown[0].kind, 'update');
  assert.deepEqual(shown[0].actions.map(action => action.label), ['Open All apps']);
  shown[0].actions[0].run();
  assert.ok(h.events.includes('openAllApps'));
  assert.equal(h.shared.get('h5-bar-notice'), '1');
  h.ui.set({ notices: [] });
  await tick(120);
  assert.equal(h.events.filter(event => event.title).length, 1, 'once');
  nav.stop();
  // Another device showed it already: the shared key is set, nothing comes.
  const other = harness({ cache: { 'h5-bar-notice': '1' }, answer: answerOf(['maps'], { seeded: 'migrated' }) });
  const otherNav = startAppsNav(other.ui, { api: other.api, t, doc: other.doc, win: other.win, delayMs: 20 });
  await tick(120);
  assert.deepEqual(other.events, []);
  otherNav.stop();
  // A wide page names the rail's pins, and Learn that is off is not named as left.
  const wide = harness({ answer: answerOf(['maps', 'protos'], { seeded: 'migrated' }), learn: false });
  wide.ui.set({ wide: true });
  const wideNav = startAppsNav(wide.ui, { api: wide.api, t, doc: wide.doc, win: wide.win, delayMs: 20 });
  await tick(120);
  const message = wide.events.find(event => event.title);
  assert.equal(message.message, 'Mind maps and Prototypes are on the rail.', 'Learn is off: it left nothing to name');
  wideNav.stop();
  delete globalThis.TAPageState;
});

test('the sources: the bar and the rail read the pins through the shared lists, keys are declared, the drawer has no Prototypes row, the start is in the first-screen bundle', () => {
  const bar = read('scripts/h5-shell/BottomNav.jsx');
  assert.match(bar, /phoneDestinations\(visiblePins\(state\.pins, state\.learn\)\)/);
  assert.match(read('scripts/h5-shell/Columns.jsx'), /railDestinations\(state\.canColumns, visiblePins\(state\.pins, state\.learn\)\)/);
  assert.doesNotMatch(read('scripts/h5-shell/TaskDrawer.jsx'), /h5-tasks-protos|drawerProtos/, 'the drawer has no Prototypes row any more');
  assert.doesNotMatch(read('scripts/h5-shell/columns.mjs'), /drawerProtos/);
  assert.match(read('scripts/h5-shell/entry.jsx'), /startAppsNav\(ui, \{ api, t, pane: Boolean\(paneId\) \}\)/);
  assert.match(read('scripts/h5-shell/shell-core.mjs'), /import '\.\/apps-nav\.mjs';/);
  assert.match(read('public/js/local-keys.js'), /\['h5-bar-notice', 'local', 'cache-of-shared-state'/);
  assert.match(read('public/js/page-state.js'), /'h5-bar-notice'/, 'a shared page choice');
  for (const file of ['AllApps.jsx', 'CommandBar.jsx', 'AppMenu.jsx', 'AppsManage.jsx']) assert.match(read(`scripts/h5-shell/${file}`), /setAppsData/, `${file} tells the bar about every answer of the server`);
  assert.match(read('docs/design/shared-page-state.md'), /`h5-bar-notice`/);
});
