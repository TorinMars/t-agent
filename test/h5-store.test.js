// The page store of the phone page (scripts/h5-shell/store.mjs): `set` tells the listeners only when a value changed, `share` keeps the parts that did not.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../scripts/h5-shell/store.mjs');

test('set notifies only when some key gets another value', async () => {
  const { createStore } = await load();
  const list = { tasks: [] };
  const ui = createStore({ a: 1, list, gone: null });
  let calls = 0;
  ui.subscribe(() => { calls += 1; });
  const first = ui.get();
  ui.set({ a: 1 });
  ui.set({ list });
  ui.set({ a: 1, gone: null });
  ui.set(state => ({ a: state.a }));
  ui.set({});
  ui.set(() => null);
  ui.set(() => undefined);
  assert.equal(calls, 0, 'nothing changed: no listener is called');
  assert.equal(ui.get(), first, 'and the state keeps its identity');
  ui.set({ a: 2 });
  assert.equal(calls, 1);
  assert.notEqual(ui.get(), first);
  assert.equal(ui.get().list, list, 'the other keys keep their values');
  ui.set({ list: { tasks: [] } }); // an equal but new object is a change: the store compares one level only
  assert.equal(calls, 2);
  ui.set({ added: 'x' });
  assert.equal(calls, 3);
  ui.set({ nothing: undefined }); // a missing key set to undefined reads the same
  assert.equal(calls, 3);
  ui.set({ a: NaN });
  ui.set({ a: NaN });
  assert.equal(calls, 4, 'NaN equals NaN (Object.is)');
});

test('set still takes a function of the state and merges the patch', async () => {
  const { createStore } = await load();
  const ui = createStore({ count: 1, other: 'x' });
  ui.set(state => ({ count: state.count + 1 }));
  assert.deepEqual(ui.get(), { count: 2, other: 'x' });
  const off = ui.subscribe(() => assert.fail('unsubscribed'));
  off();
  ui.set({ count: 3 });
  assert.equal(ui.get().count, 3);
});

test('share keeps every part that did not change, and the whole when nothing did', async () => {
  const { createStore, sharePlain } = await load();
  assert.equal(createStore({}).share, sharePlain);
  const device = () => ({ key: 'local', local: true, label: 'This machine', name: '', instanceId: 'i1', offline: false });
  const row = (id, extra = {}) => ({ id, ref: `local:${id}`, title: `T${id}`, running: 0, device: device(), sessions: { label: `T${id}`, rows: [{ kind: 'terminal', id: 'a' }] }, ...extra });
  const before = { note: null, tasks: [row(1), row(2), row(3)], sortable: true };
  const same = sharePlain(before, { note: null, tasks: [row(1), row(2), row(3)], sortable: true });
  assert.equal(same, before, 'an equal list is the very same object');

  const next = sharePlain(before, { note: null, tasks: [row(1), row(2, { running: 1 }), row(3)], sortable: true });
  assert.notEqual(next, before);
  assert.notEqual(next.tasks, before.tasks);
  assert.equal(next.tasks[0], before.tasks[0], 'an unchanged row keeps its object');
  assert.equal(next.tasks[2], before.tasks[2]);
  assert.notEqual(next.tasks[1], before.tasks[1], 'the changed row is new');
  assert.equal(next.tasks[1].running, 1);
  assert.equal(next.tasks[1].device, before.tasks[1].device, 'and keeps the parts of it that did not change');
  assert.equal(next.tasks[1].sessions, before.tasks[1].sessions);

  const shorter = sharePlain(before, { note: null, tasks: [row(1), row(2)], sortable: true });
  assert.equal(shorter.tasks.length, 2);
  assert.equal(shorter.tasks[1], before.tasks[1]);
  const moved = sharePlain(before, { note: null, tasks: [row(2), row(1), row(3)], sortable: true });
  assert.deepEqual(moved.tasks.map(item => item.id), [2, 1, 3], 'a new order is a new list');

  // A key that came or went is a change, even with an undefined value.
  const swapped = sharePlain({ a: 1, b: undefined }, { a: 1, c: undefined });
  assert.deepEqual(Object.keys(swapped), ['a', 'c']);
  // Only plain data is compared deeply: a function, a node or a class instance by identity.
  const fn = () => {};
  assert.equal(sharePlain({ f: fn }, { f: fn }).f, fn);
  class Box { constructor(v) { this.v = v; } }
  const box = new Box(1);
  const other = new Box(1);
  assert.equal(sharePlain({ x: box }, { x: other }).x, other);
  assert.equal(sharePlain([1, 2], { 0: 1, 1: 2 }).length, undefined, 'an array and an object are not mixed');
  assert.equal(sharePlain(null, { a: 1 }).a, 1);
});

test('shallowEqual compares one level with Object.is', async () => {
  const { shallowEqual } = await load();
  const inner = { x: 1 };
  assert.equal(shallowEqual({ a: 1, inner }, { a: 1, inner }), true);
  assert.equal(shallowEqual({ a: 1, inner }, { a: 1, inner: { x: 1 } }), false);
  assert.equal(shallowEqual({ a: 1 }, { a: 1, b: 2 }), false);
  assert.equal(shallowEqual({ a: undefined }, { b: undefined }), false);
  assert.equal(shallowEqual(null, null), true);
  assert.equal(shallowEqual(null, {}), false);
});

// "Built in step 2" in docs/design/apps-built-steps-1-5.md: `state.app = { id, target }` is the one open app; opening one closes the one that was open.
// The actions are the ones h5.js registers (openLearn, closeLearn …), written here in the same shape on top of `openApp` / `closeApp`.
async function appStore() {
  const { createStore, initialState } = await load();
  const ui = createStore(initialState());
  const log = [];
  ui.actions.openLearn = view => ui.openApp('learn', view ? { view, seq: 1 } : null);
  ui.actions.closeLearn = () => { log.push('closeLearn'); ui.closeApp('learn'); };
  ui.actions.openPrototypes = target => ui.openApp('protos', target ? { ...target, seq: 1 } : null);
  ui.actions.closePrototypes = () => { log.push('closePrototypes'); ui.closeApp('protos'); };
  ui.actions.openMail = target => ui.openApp('mail', target ? { ...target, seq: 1 } : null);
  ui.actions.closeMail = () => { log.push('closeMail'); ui.closeApp('mail'); };
  ui.actions.openMindmaps = () => ui.openApp('maps');
  ui.actions.closeMindmaps = () => { log.push('closeMindmaps'); ui.closeApp('maps'); };
  return { ui, log };
}

test('state.app starts empty and the old open flags are gone', async () => {
  const { initialState, isApp, appTarget } = await load();
  const state = initialState();
  assert.equal(state.app, null);
  for (const key of ['learnOpen', 'protoOpen', 'mindmapOpen', 'mailOpen', 'learnTarget', 'protoTarget', 'mailTarget']) assert.equal(key in state, false, `${key} is replaced by state.app`);
  assert.equal(isApp(state, 'learn'), false);
  assert.equal(appTarget(state, 'learn'), null);
});

test('openApp shows one app with its target, and a second one closes the first through its close action', async () => {
  const { isApp, appTarget } = await load();
  const { ui, log } = await appStore();
  ui.actions.openLearn('chat');
  assert.deepEqual(ui.get().app, { id: 'learn', target: { view: 'chat', seq: 1 } });
  assert.equal(isApp(ui.get(), 'learn'), true);
  assert.deepEqual(appTarget(ui.get(), 'learn'), { view: 'chat', seq: 1 });
  assert.equal(appTarget(ui.get(), 'protos'), null, 'the target belongs to its own app');
  ui.actions.openPrototypes({ id: 'pr-abcdefghij', screen: 'cart' });
  assert.deepEqual(log, ['closeLearn'], 'Learn was closed by its own action');
  assert.equal(ui.get().app.id, 'protos');
  assert.equal(isApp(ui.get(), 'learn'), false);
  ui.actions.openMindmaps();
  assert.deepEqual(log, ['closeLearn', 'closePrototypes']);
  assert.deepEqual(ui.get().app, { id: 'maps', target: null });
  ui.actions.openMail({ id: 'ma-12345678.INBOX.1.2' });
  assert.deepEqual(log, ['closeLearn', 'closePrototypes', 'closeMindmaps']);
  assert.equal(ui.get().app.id, 'mail');
  ui.actions.openLearn();
  assert.deepEqual(log.slice(-1), ['closeMail']);
  assert.deepEqual(ui.get().app, { id: 'learn', target: null });
});

test('opening the open app again keeps it, and only a new target replaces the old one', async () => {
  const { ui, log } = await appStore();
  let calls = 0;
  ui.subscribe(() => { calls += 1; });
  ui.actions.openLearn();
  assert.equal(calls, 1);
  const first = ui.get().app;
  ui.actions.openLearn();
  assert.equal(calls, 1, 'no target: nothing changes');
  assert.equal(ui.get().app, first);
  ui.actions.openLearn('listen');
  assert.deepEqual(ui.get().app, { id: 'learn', target: { view: 'listen', seq: 1 } }, 'the Listen dock asks for a view of the open Learn');
  assert.deepEqual(log, [], 'the open app is not closed to open it again');
});

test('closeApp closes only the open app, and clearing a target keeps the app open', async () => {
  const { clearAppTarget } = await load();
  const { ui } = await appStore();
  ui.actions.openPrototypes({ id: 'pr-abcdefghij', screen: '' });
  ui.actions.closeLearn();
  assert.equal(ui.get().app.id, 'protos', 'closing another app does nothing');
  clearAppTarget(ui, 'learn');
  assert.notEqual(ui.get().app.target, null, 'a page clears only its own target');
  clearAppTarget(ui, 'protos');
  assert.deepEqual(ui.get().app, { id: 'protos', target: null });
  let calls = 0;
  ui.subscribe(() => { calls += 1; });
  clearAppTarget(ui, 'protos');
  assert.equal(calls, 0, 'nothing to clear: no change');
  ui.actions.closePrototypes();
  assert.equal(ui.get().app, null);
  ui.actions.closePrototypes();
  assert.equal(ui.get().app, null);
});
