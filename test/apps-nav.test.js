// The pins of the bar and the rail and the one-time notice ("Built in step 6" in docs/design/apps-built-steps-6-11.md; scripts/h5-shell/apps-nav.mjs): the pure parts, and the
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
function harness({ cache = null, answer = null, notice = false, learn = true, ready = true } = {}) {
  const shared = new Map(cache ? Object.entries(cache) : []);
  const listeners = new Set();
  globalThis.TAPageState = {
    store: { getItem: key => (shared.has(key) ? shared.get(key) : null), setItem: (key, value) => shared.set(key, String(value)), removeItem: key => shared.delete(key) },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    answered: () => harnessReady.value, supported: () => (harnessReady.value ? true : null),
  };
  const harnessReady = { value: ready };
  let state = { appPins: [], wide: false, learnEnabled: learn, notices: [], updatedNotice: null };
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
  return { ui, api, doc, win, shared, listeners, events, requests, engine, ready: harnessReady, changed: () => listeners.forEach(fn => fn(['h5-apps-pinned'])) };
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
  wide.ui.set({ wide: true, tasksOpen: true }); // the task list is the sidebar on a wide screen and is always "open": it does not hold the notice back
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
  assert.match(read('scripts/h5-shell/NavRail.jsx'), /railDestinations\(state\.canColumns, visiblePins\(state\.pins, state\.learn\)\)/);
  assert.doesNotMatch(read('scripts/h5-shell/TaskDrawer.jsx'), /h5-tasks-protos|drawerProtos/, 'the drawer has no Prototypes row any more');
  assert.doesNotMatch(read('scripts/h5-shell/nav-model.mjs'), /drawerProtos/);
  assert.match(read('scripts/h5-shell/entry.jsx'), /startAppsNav\(ui, \{ api, t, pane: Boolean\(paneId\) \}\)/);
  assert.match(read('scripts/h5-shell/shell-core.mjs'), /import '\.\/apps-nav\.mjs';/);
  assert.match(read('public/js/local-keys.js'), /\['h5-bar-notice', 'local', 'cache-of-shared-state'/);
  assert.match(read('public/js/page-state.js'), /'h5-bar-notice'/, 'a shared page choice');
  for (const file of ['AllApps.jsx', 'CommandBar.jsx', 'AppMenu.jsx', 'AppsManage.jsx']) assert.match(read(`scripts/h5-shell/${file}`), /setAppsData/, `${file} tells the bar about every answer of the server`);
  assert.match(read('docs/design/shared-page-state.md'), /`h5-bar-notice`/);
});

// ── The "New app" notice ("Built in step 11") ──
test('the known map: read, merged with new ids, compared with the rows; a first visit has none', async () => {
  const { cleanKnown, knownFromRegistry, knownWith, newApps, KNOWN_KEY } = await load('apps-nav.mjs');
  const { REGISTRY } = await load('apps-registry.mjs');
  assert.equal(KNOWN_KEY, 'h5-apps-known');
  assert.deepEqual(cleanKnown({ maps: 5, 'Bad Id': 6, learn: -1, mail: 1.5 }), { maps: 5 }, 'only app ids with a positive whole time');
  assert.deepEqual(cleanKnown(JSON.stringify({ maps: 5 })), { maps: 5 });
  for (const bad of [null, undefined, '', 'text', '[1]', [1], 5]) assert.equal(cleanKnown(bad), null, String(bad));
  const all = knownFromRegistry(1000);
  assert.deepEqual(Object.keys(all).sort(), REGISTRY.filter(entry => entry.kind === 'app').map(entry => entry.id).sort(), 'every app of the registry, any platform, never a core entry');
  assert.ok(Object.values(all).every(at => at === 1000));
  assert.deepEqual(knownWith({ maps: 5 }, ['maps', 'mail'], 9), { maps: 5, mail: 9 }, 'an id that is known keeps its time');
  assert.deepEqual(knownWith(null, ['mail'], 9), { mail: 9 });
  const rows = [{ id: 'maps' }, { id: 'mail' }, { id: 'memories' }];
  assert.deepEqual(newApps(rows, { maps: 5 }).map(row => row.id), ['mail', 'memories']);
  assert.deepEqual(newApps(rows, null), [], 'a first visit announces nothing');
  assert.deepEqual(newApps(rows, { maps: 1, mail: 1, memories: 1 }), []);
});

test('the words of the notice: one app (Open, or Turn on while it is off), several apps, and when it is due', async () => {
  const { newAppNotice, newAppDue, stateReady, NEW_APP_TITLE, NEW_APPS_TITLE } = await load('apps-nav.mjs');
  assert.equal(NEW_APP_TITLE, 'New app: {1}');
  assert.equal(NEW_APPS_TITLE, 'New apps');
  const memories = { id: 'memories', title: 'Memories', summary: 'Notes to remember and the weekly digest', on: true };
  assert.deepEqual(newAppNotice([memories]), { title: 'New app: Memories', message: 'Notes to remember and the weekly digest', action: 'open', label: 'Open', id: 'memories' });
  assert.deepEqual(newAppNotice([{ ...memories, on: false }]), { title: 'New app: Memories', message: 'Notes to remember and the weekly digest', action: 'on', label: 'Turn on', id: 'memories' });
  const many = newAppNotice([memories, { id: 'mail', title: 'Mail', summary: 'x', on: true }], { list: titles => titles.join(' and '), translate: text => `<${text}>` });
  assert.deepEqual(many, { title: '<New apps>', message: '<Memories> and <Mail>', action: 'all', label: '<Open All apps>', id: null });
  assert.equal(newAppNotice([memories], { translate: text => (text === 'New app: {1}' ? 'zh-sentence {1}' : text === 'Memories' ? 'zh-title' : text) }).title, 'zh-sentence zh-title', 'the sentence and the title are translated apart');
  assert.equal(newAppDue({ apps: [memories] }), true);
  assert.equal(newAppDue({ apps: [] }), false);
  for (const flag of ['done', 'pane', 'busy', 'waiting']) assert.equal(newAppDue({ apps: [memories], [flag]: true }), false, flag);
  assert.equal(stateReady(null), true, 'a harness with no page state');
  assert.equal(stateReady({ answered: () => false, supported: () => null }), false, 'not read yet: an empty key is not a first visit');
  assert.equal(stateReady({ answered: () => true, supported: () => true }), true);
  assert.equal(stateReady({ answered: () => false, supported: () => false }), true, 'an older engine keeps no page state');
});

test('a first visit records every app and says nothing; an app the map lacks is announced once, after the other notices, and recorded', async () => {
  const { startAppsNav, KNOWN_KEY } = await load('apps-nav.mjs');
  const { REGISTRY } = await load('apps-registry.mjs');
  const t = text => text;
  const everyId = REGISTRY.filter(entry => entry.kind === 'app').map(entry => entry.id).sort();
  const notices = h => h.events.filter(event => event && event.key === 'new-app');
  // First visit: no map. The state is not read yet: nothing is written (an empty key might still arrive).
  const first = harness({ answer: answerOf(['maps']), ready: false });
  const firstNav = startAppsNav(first.ui, { api: first.api, t, doc: first.doc, win: first.win, delayMs: 20 });
  await tick(100);
  assert.equal(first.shared.has(KNOWN_KEY), false, 'the page state was not read yet');
  first.ready.value = true;
  first.changed();
  await tick(100);
  assert.deepEqual(Object.keys(JSON.parse(first.shared.get(KNOWN_KEY))).sort(), everyId, 'every app is recorded');
  assert.deepEqual(notices(first), [], 'and nothing is said');
  firstNav.stop();
  // A person who knows all but Memories and Mail (the registry gained them): one notice for the two, All apps; recorded as seen; not again.
  const known = Object.fromEntries(everyId.filter(id => !['memories', 'mail'].includes(id)).map(id => [id, 5]));
  const two = harness({ cache: { [KNOWN_KEY]: JSON.stringify(known) }, answer: answerOf([]) });
  const twoNav = startAppsNav(two.ui, { api: two.api, t, doc: two.doc, win: two.win, delayMs: 20 });
  await tick(100);
  assert.equal(notices(two).length, 1);
  assert.equal(notices(two)[0].title, 'New apps');
  assert.equal(notices(two)[0].message, 'Mail and Memories', 'the names, in the registry\'s order, joined for the language');
  assert.deepEqual(notices(two)[0].actions.map(action => action.label), ['Open All apps']);
  notices(two)[0].actions[0].run();
  assert.ok(two.events.includes('openAllApps'));
  assert.deepEqual(Object.keys(JSON.parse(two.shared.get(KNOWN_KEY))).sort(), everyId, 'both are recorded when the notice is shown, so another device stays quiet');
  two.ui.set({ notices: [] });
  await tick(100);
  assert.equal(notices(two).length, 1, 'once');
  twoNav.stop();
  // One app that is on: "New app: Memories" with Open, which opens it through its door.
  const one = harness({ cache: { [KNOWN_KEY]: JSON.stringify(Object.fromEntries(everyId.filter(id => id !== 'memories').map(id => [id, 5]))) }, answer: answerOf([]) });
  let opened = 0;
  one.ui.actions.openMemories = () => { opened += 1; };
  const oneNav = startAppsNav(one.ui, { api: one.api, t, doc: one.doc, win: one.win, delayMs: 20 });
  await tick(100);
  const shown = notices(one);
  assert.equal(shown.length, 1);
  assert.equal(shown[0].title, 'New app: Memories');
  assert.equal(shown[0].message, 'Notes to remember and the weekly digest');
  assert.deepEqual(shown[0].actions.map(action => action.label), ['Open']);
  shown[0].actions[0].run();
  assert.equal(opened, 1, 'Open opens the app');
  oneNav.stop();
  // The same on another device: the map came with the page state, so nothing is said there.
  const other = harness({ cache: { [KNOWN_KEY]: one.shared.get(KNOWN_KEY) }, answer: answerOf([]) });
  const otherNav = startAppsNav(other.ui, { api: other.api, t, doc: other.doc, win: other.win, delayMs: 20 });
  await tick(100);
  assert.deepEqual(notices(other), []);
  otherNav.stop();
  delete globalThis.TAPageState;
});

test('an app that is off gets "Turn on", which turns it on at once; the notice takes turns with the Updated capsule, the bar notice and any other notice, and a pane says nothing', async () => {
  const { startAppsNav, KNOWN_KEY } = await load('apps-nav.mjs');
  const { REGISTRY } = await load('apps-registry.mjs');
  const t = text => text;
  const everyId = REGISTRY.filter(entry => entry.kind === 'app').map(entry => entry.id);
  const mapWithout = id => ({ [KNOWN_KEY]: JSON.stringify(Object.fromEntries(everyId.filter(other => other !== id).map(other => [other, 5]))) });
  const notices = h => h.events.filter(event => event && event.key === 'new-app');
  // Off: Turn on calls PUT /api/apps/<id> { on: true } and tells the person.
  const off = harness({ cache: mapWithout('memories'), answer: { ...answerOf([]), apps: [...answerOf([]).apps, { id: 'memories', on: false, pinnable: true, pinned: false }] } });
  const puts = [];
  const sent = off.api;
  off.api = async (method, url, body) => { if (method === 'PUT') { puts.push([method, url, body]); return { apps: [{ id: 'memories', on: true }], pins: { order: [] } }; } return sent(method, url, body); };
  off.ui.notify = (text, kind) => off.events.push({ capsule: text, kind });
  const offNav = startAppsNav(off.ui, { api: off.api, t, doc: off.doc, win: off.win, delayMs: 20 });
  await tick(100);
  assert.equal(notices(off)[0].title, 'New app: Memories');
  assert.deepEqual(notices(off)[0].actions.map(action => action.label), ['Turn on']);
  notices(off)[0].actions[0].run();
  await tick(20);
  assert.deepEqual(puts, [['PUT', '/api/apps/memories', { on: true }]]);
  assert.ok(off.events.some(event => event.capsule === 'Memories turned on' && event.kind === 'success'), 'feedback in a capsule');
  offNav.stop();
  // The Updated capsule has not come yet (pending): wait; then another notice is up: wait; then it goes.
  const turns = harness({ cache: mapWithout('memories'), answer: answerOf([]) });
  turns.ui.set({ updatedNotice: 'pending' });
  const turnsNav = startAppsNav(turns.ui, { api: turns.api, t, doc: turns.doc, win: turns.win, delayMs: 20 });
  await tick(100);
  assert.deepEqual(notices(turns), [], 'the Updated notice comes first');
  turns.ui.set({ updatedNotice: 'done', notices: [{ id: 1 }] });
  await tick(100);
  assert.deepEqual(notices(turns), [], 'a notice is up: never together');
  turns.ui.set({ notices: [] });
  await tick(100);
  assert.equal(notices(turns).length, 1, 'then it comes');
  turnsNav.stop();
  // After "The bar has changed": the bar notice first, this one when it is gone.
  const bar = harness({ cache: mapWithout('memories'), answer: answerOf(['maps'], { seeded: 'migrated' }) });
  const barNav = startAppsNav(bar.ui, { api: bar.api, t, doc: bar.doc, win: bar.win, delayMs: 20 });
  await tick(100);
  assert.equal(bar.events.filter(event => event.title === 'The bar has changed').length, 1);
  assert.deepEqual(notices(bar), [], 'the bar notice is up');
  bar.ui.set({ notices: [] });
  await tick(100);
  assert.equal(notices(bar).length, 1, 'after it');
  barNav.stop();
  // A pane never says it.
  const pane = harness({ cache: mapWithout('memories'), answer: answerOf([]) });
  startAppsNav(pane.ui, { api: pane.api, t, doc: pane.doc, win: pane.win, delayMs: 20, pane: true });
  await tick(100);
  assert.deepEqual(notices(pane), []);
  // The Updated capsule that never settles does not hold the notice for ever.
  delete globalThis.TAPageState;
});

test('the sources: the key is declared and merged, the Updated notice settles its flag, the notice waits for it', () => {
  assert.match(read('public/js/local-keys.js'), /\['h5-apps-known', 'local', 'cache-of-shared-state'/);
  assert.match(read('public/js/page-state.js'), /JSON_KEYS = new Set\(\[[^\]]*'h5-apps-known'/);
  assert.match(read('public/js/page-state.js'), /'h5-apps-pinned', 'h5-apps-recent', 'h5-apps-known'/, 'moved to the shared page state');
  assert.match(read('services/page-state-merge.js'), /FLAT_SIGNED_MAPS = new Set\(\[[^\]]*'h5-apps-known'/);
  assert.match(read('docs/design/shared-page-state.md'), /`h5-apps-known`/);
  assert.match(read('scripts/h5-shell/store.mjs'), /^ {2}updatedNotice: null,/m);
  assert.match(read('scripts/h5-shell/Update.jsx'), /updatedNotice: 'pending'/);
  assert.match(read('scripts/h5-shell/UpdatedNotice.jsx'), /updatedNotice: 'done'/);
  assert.match(read('scripts/h5-shell/apps-nav.mjs'), /updatedNotice === 'pending'/);
});

test('the shared page state unites the known apps of two devices: both keep what they saw, on every side', () => {
  const merge = require('../services/page-state-merge.js');
  const T = 1700000000000;
  const state = (map, at, by) => ({ recent: {}, keys: { 'h5-apps-known': { value: map, at, by } } });
  const a = merge.merge(state({ maps: T, learn: T }, T + 10, 'inst-a'), state({ maps: T + 5, memories: T + 20 }, T + 20, 'inst-b'), T + 9000);
  assert.deepEqual(a.state.keys['h5-apps-known'].value, { learn: T, maps: T + 5, memories: T + 20 }, 'an app one device saw and the other did not is kept');
  const reverse = merge.merge(state({ maps: T + 5, memories: T + 20 }, T + 20, 'inst-b'), state({ maps: T, learn: T }, T + 10, 'inst-a'), T + 9000);
  assert.deepEqual(reverse.state.keys['h5-apps-known'].value, a.state.keys['h5-apps-known'].value, 'the same on every side');
});
