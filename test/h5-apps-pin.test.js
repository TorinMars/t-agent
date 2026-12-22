// Pin, unpin and the tiles of All apps (scripts/h5-shell/all-apps-model.mjs, apps-actions.mjs, command-index.mjs): "Built in step 5" in docs/design/apps-built-steps-1-5.md.
// The real page is scripts/test-h5-apps-browser.cjs. The fake server below keeps the rules of services/apps-enabled.js: the pins are one list in the order of their pin
// time, at most three count, a full list refuses a pin unless `replace` names the pin to drop.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = name => import(pathToFileURL(path.join(ROOT, 'scripts', 'h5-shell', name)).href);

const IDS = ['maps', 'protos', 'learn', 'mail', 'browser'];
const PINNABLE = new Set(['maps', 'protos', 'learn', 'mail']);

// An in-memory engine: the apps' on state and the pins as a time list, with the answers of routes/apps.js.
function fakeServer({ pins = [], off = [] } = {}) {
  const state = { pins: [...pins], off: new Set(off), clock: 1000, calls: [] };
  const view = () => ({
    platform: 'web',
    apps: IDS.map(id => ({ id, title: id.toUpperCase(), summary: `${id} summary`, icon: 'globe', kind: 'app', on: !state.off.has(id), can_disable: true, pinnable: PINNABLE.has(id), pinned: state.pins.includes(id) })),
    pins: { order: [...state.pins], bar: state.pins[0] || null, rail: state.pins.slice(0, 3), max_bar: 1, max_rail: 3 },
  });
  const fail = (status, code, extra = {}) => Object.assign(new Error(code), { status, data: { error: code, ...extra } });
  async function api(method, url, body) {
    state.calls.push({ method, url, body });
    state.clock += 1;
    if (method === 'GET') return view();
    const id = decodeURIComponent(url.split('/').pop());
    if (typeof body.on === 'boolean') { if (body.on) state.off.delete(id); else state.off.add(id); return { changed: true, ...view() }; }
    if (!PINNABLE.has(id)) throw fail(400, 'APP_NOT_PINNABLE');
    if (!body.pinned) { state.pins = state.pins.filter(other => other !== id); return { changed: true, ...view() }; }
    if (state.off.has(id)) throw fail(409, 'APP_OFF');
    if (state.pins.includes(id)) return { changed: false, ...view() };
    if (state.pins.length >= 3) {
      if (!body.replace || !state.pins.includes(body.replace)) throw fail(409, 'APP_PINS_FULL', { pins: view().pins });
      state.pins = state.pins.filter(other => other !== body.replace);
    }
    state.pins.push(id);
    return { changed: true, ...view() };
  }
  return { state, api, view };
}
function harness(options, { wide = false } = {}) {
  const server = fakeServer(options);
  const notices = [];
  const seen = { data: null, learn: [] };
  return { server, notices, seen };
}
async function actionsFor(options, { wide = false } = {}) {
  const { createAppActions } = await load('apps-actions.mjs');
  const { server, notices, seen } = harness(options);
  let layout = wide;
  const actions = createAppActions({
    api: server.api, notify: (text, kind, extra) => { notices.push({ text, kind, ...extra }); return notices.length; },
    wide: () => layout, onData: answer => { seen.data = answer; }, setLearn: on => seen.learn.push(on),
  });
  return { actions, server, notices, seen, setWide: value => { layout = value; }, row: id => ({ id, title: id.toUpperCase() }), data: () => server.view() };
}

test('android-apps.mjs: the page knows the Android app by its listener, and the platform query follows it', async () => {
  const { inAndroidApp, appsQuery, appsUrl } = await load('android-apps.mjs');
  const app = { tagentApp: { postMessage() {} } };
  assert.equal(inAndroidApp({}), false);
  assert.equal(inAndroidApp(app), true);
  assert.equal(inAndroidApp({ webkit: { messageHandlers: { tagentApp: { postMessage() {} } } } }), false, 'the iPhone app is not the Android app');
  assert.equal(appsQuery({}), '');
  assert.equal(appsQuery(app), '?platform=web,android');
  assert.equal(appsUrl('/api/apps/vpn', app), '/api/apps/vpn?platform=web,android');
  assert.equal(appsUrl(undefined, {}), '/api/apps');
});

test('a native app opens through ui.actions.openNativeApp, after the page that is open goes away, and is noted as opened', async () => {
  const { openApp } = await load('app-open.mjs');
  const calls = [];
  const ui = { get: () => ({ settingsOpen: true, attention: { open: false } }), actions: {
    closeSettings: () => calls.push('closeSettings'), openNativeApp: id => calls.push(`native:${id}`), openSettings: id => calls.push(`settings:${id}`), openMindmaps: () => calls.push('maps'),
  } };
  openApp(ui, { id: 'vpn', opens: 'native', settingsId: null });
  openApp(ui, { id: 'maps', opens: 'page', settingsId: null });
  assert.deepEqual(calls, ['closeSettings', 'native:vpn', 'closeSettings', 'maps']);
  const { openApp: again } = await load('app-open.mjs');
  const quiet = { get: () => ({}), actions: {} };
  assert.doesNotThrow(() => again(quiet, { id: 'music', opens: 'native', settingsId: null }), 'a page without the door does nothing and does not fail');
});

test('the app actions add the platform query to every request, so the answers keep listing the Android-only apps', async () => {
  const { createAppActions } = await load('apps-actions.mjs');
  const { stepRequest } = await load('all-apps-model.mjs');
  assert.equal(stepRequest({ id: 'maps', pinned: true }).path, '/api/apps/maps');
  assert.equal(stepRequest({ id: 'maps', pinned: true }, '?platform=web,android').path, '/api/apps/maps?platform=web,android');
  const paths = [];
  const actions = createAppActions({ query: '?platform=web,android', api: async (method, path) => { paths.push(`${method} ${path}`); return { apps: [], pins: { order: [] } }; }, notify: () => 1 });
  await actions.turnOn({ id: 'vpn', title: 'VPN' });
  await actions.turnOff({ id: 'music', title: 'T-Music' });
  assert.deepEqual(paths, ['PUT /api/apps/vpn?platform=web,android', 'PUT /api/apps/music?platform=web,android']);
});

test('the tiles are the apps that are on in the grid and the ones that are off for Add apps; core entries are never tiles', async () => {
  const { appRows } = await load('command-index.mjs');
  const { tilesOf } = await load('all-apps-model.mjs');
  const rows = appRows({ apps: [{ id: 'maps', on: true, pinned: true, pinnable: true, can_disable: true }, { id: 'mail', on: false }, { id: 'sessions', on: true }, { id: 'settings', on: true }] });
  const tiles = tilesOf(rows);
  assert.ok(tiles.on.every(app => app.id !== 'sessions' && app.id !== 'settings'), 'sessions and settings are core: not tiles');
  assert.deepEqual(tiles.off.map(app => app.id), ['mail', 'engine-proxy', 'mesh', 'clipboard'], 'an app with no answer is on or off as the registry says (Engine proxy and Private network are off by default)');
  assert.ok(tiles.on.find(app => app.id === 'maps').pinned);
  assert.equal(tiles.on.length + tiles.off.length, rows.length);
  assert.equal(tilesOf(null).on.length, 0);
  const { PINNED_HINT } = await load('all-apps-model.mjs');
  assert.equal(PINNED_HINT, 'Pinned: 1 on the phone bar, 3 on the rail');
});

test('an app row carries what its menu needs: pinnable, can be turned off, and its settings', async () => {
  const { appRows } = await load('command-index.mjs');
  const by = Object.fromEntries(appRows(null).map(app => [app.id, app]));
  assert.equal(by.maps.pinnable, true);
  assert.equal(by.browser.pinnable, false, 'an app with no screen cannot be pinned');
  assert.equal(by.learn.canDisable, true);
  assert.equal(by.learn.settingsAt, 'app:learn');
  assert.equal(by.maps.settingsAt, null, 'the mind maps have no settings of their own');
  assert.equal(by.browser.settingsAt, by.browser.settingsId, 'an app with no page opens its settings');
  // The server's answer narrows what the registry allows.
  const narrowed = Object.fromEntries(appRows({ apps: [{ id: 'maps', on: true, pinnable: false, can_disable: false }] }).map(app => [app.id, app]));
  assert.equal(narrowed.maps.pinnable, false);
  assert.equal(narrowed.maps.canDisable, false);
});

test('the menu: Open, Pin to bar or rail, Unpin, the settings and Turn off; fewer items where an item makes no sense', async () => {
  const { appRows } = await load('command-index.mjs');
  const { menuItems } = await load('all-apps-model.mjs');
  const by = Object.fromEntries(appRows(null).map(app => [app.id, app]));
  const ids = (app, options) => menuItems(app, options).map(item => item.id);
  assert.deepEqual(ids(by.learn), ['open', 'pin', 'settings', 'off']);
  assert.equal(menuItems(by.learn).find(item => item.id === 'pin').label, 'Pin to bar', 'the phone');
  assert.equal(menuItems(by.learn, { wide: true }).find(item => item.id === 'pin').label, 'Pin to rail', 'the wide layout');
  assert.deepEqual(ids({ ...by.learn, pinned: true }), ['open', 'unpin', 'settings', 'off']);
  assert.deepEqual(ids(by.maps), ['open', 'pin', 'off'], 'no settings of its own');
  assert.deepEqual(ids(by.browser), ['open', 'off'], 'cannot be pinned, and Open already opens its settings');
  assert.deepEqual(ids({ ...by.maps, canDisable: false }), ['open', 'pin']);
  assert.deepEqual(ids({ ...by.learn, on: false }), ['on', 'settings'], 'an app that is off is turned on');
});

test('pinning for a place: room, a full rail, the phone bar with one place, and a pin that moves to the front', async () => {
  const { planPin, planUnpin, reorderSteps } = await load('all-apps-model.mjs');
  // Wide: the first three are visible.
  assert.deepEqual(planPin([], 'maps', true), { steps: [{ id: 'maps', pinned: true }], target: ['maps'], dropped: null, already: false });
  assert.deepEqual(planPin(['maps', 'learn'], 'mail', true).steps, [{ id: 'mail', pinned: true }]);
  const full = planPin(['maps', 'learn', 'protos'], 'mail', true);
  assert.deepEqual(full.steps, [{ id: 'mail', pinned: true, replace: 'maps' }], 'the oldest pin gives its place, in one call');
  assert.equal(full.dropped, 'maps');
  assert.deepEqual(full.target, ['learn', 'protos', 'mail']);
  assert.equal(planPin(['maps'], 'maps', true).already, true);
  // Phone: the bar shows the first pin, so the new app must come first.
  assert.deepEqual(planPin([], 'maps', false).steps, [{ id: 'maps', pinned: true }]);
  const swap = planPin(['learn'], 'maps', false);
  assert.deepEqual(swap.steps, [{ id: 'learn', pinned: false }, { id: 'maps', pinned: true }], 'the bar\'s app is replaced');
  assert.equal(swap.dropped, 'learn');
  const behind = planPin(['learn', 'protos'], 'maps', false);
  assert.deepEqual(behind.target, ['maps', 'protos'], 'the rail keeps the rest after the new app');
  assert.deepEqual(behind.steps, [{ id: 'learn', pinned: false }, { id: 'protos', pinned: false }, { id: 'maps', pinned: true }, { id: 'protos', pinned: true }]);
  const move = planPin(['learn', 'maps'], 'maps', false);
  assert.deepEqual(move.target, ['maps', 'learn'], 'a pinned app moves to the front and nothing is dropped');
  assert.equal(move.dropped, null);
  assert.equal(planPin(['maps', 'learn'], 'maps', false).already, true, 'already on the bar');
  // Unpin and the steps between two lists.
  assert.deepEqual(planUnpin(['maps', 'learn'], 'maps'), { steps: [{ id: 'maps', pinned: false }], target: ['learn'] });
  assert.deepEqual(planUnpin(['maps'], 'mail').steps, []);
  assert.deepEqual(reorderSteps(['a', 'b'], ['a', 'b']), []);
  assert.deepEqual(reorderSteps(['a', 'b'], ['a']), [{ id: 'b', pinned: false }]);
  assert.deepEqual(reorderSteps(['a'], ['a', 'b']), [{ id: 'b', pinned: true }]);
});

test('the words of the capsules name the place and the app that gave its place', async () => {
  const { pinText, unpinText, offText, placeOf } = await load('all-apps-model.mjs');
  assert.equal(pinText('Mind maps', placeOf(false), null), 'Pinned Mind maps to the bar');
  assert.equal(pinText('Mind maps', placeOf(true), 'Learn'), 'Pinned Mind maps to the rail, replacing Learn');
  assert.equal(unpinText('Learn'), 'Unpinned Learn');
  assert.equal(offText('Learn'), 'Learn turned off');
});

test('pin on the wide rail with room: one call and a capsule with Undo that takes the pin back', async () => {
  const { actions, server, notices, seen, row, data } = await actionsFor({ pins: ['learn'] }, { wide: true });
  await actions.pin(row('maps'), data());
  assert.deepEqual(server.state.pins, ['learn', 'maps']);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].text, 'Pinned MAPS to the rail');
  assert.equal(notices[0].action.label, 'Undo');
  assert.deepEqual(seen.data.pins.order, ['learn', 'maps'], 'the page got the new answer');
  notices[0].action.run();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(server.state.pins, ['learn'], 'Undo restores the old list');
});

test('pin onto a full rail replaces the oldest pin with replace, and Undo puts the old three back in their order', async () => {
  const { actions, server, notices, row, data } = await actionsFor({ pins: ['maps', 'protos', 'learn'] }, { wide: true });
  await actions.pin(row('mail'), data());
  assert.deepEqual(server.state.pins, ['protos', 'learn', 'mail']);
  const put = server.state.calls.filter(call => call.method === 'PUT');
  assert.deepEqual(put.map(call => call.body), [{ pinned: true, replace: 'maps' }], 'one request: the server drops the oldest');
  assert.equal(notices[0].text, 'Pinned MAIL to the rail, replacing MAPS');
  notices[0].action.run();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(server.state.pins, ['maps', 'protos', 'learn'], 'the old pin is back, in its old place');
});

test('pin on the phone replaces the bar\'s app, keeps the rest behind it, and Undo restores the bar', async () => {
  const { actions, server, notices, row, data } = await actionsFor({ pins: ['learn', 'protos'] });
  await actions.pin(row('maps'), data());
  assert.deepEqual(server.state.pins, ['maps', 'protos'], 'maps is first, so it is the bar\'s app; learn gave its place');
  assert.equal(notices[0].text, 'Pinned MAPS to the bar, replacing LEARN');
  notices[0].action.run();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(server.state.pins, ['learn', 'protos']);
});

test('unpin runs at once and Undo pins it again in its old place', async () => {
  const { actions, server, notices, row, data } = await actionsFor({ pins: ['maps', 'learn', 'protos'] }, { wide: true });
  await actions.unpin(row('maps'), data());
  assert.deepEqual(server.state.pins, ['learn', 'protos']);
  assert.equal(notices[0].text, 'Unpinned MAPS');
  notices[0].action.run();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(server.state.pins, ['maps', 'learn', 'protos'], 'back first, as before');
  // An app that is not pinned makes no request and no capsule.
  const calls = server.state.calls.length;
  assert.equal(await actions.unpin(row('mail'), server.view()), null);
  assert.equal(server.state.calls.length, calls);
});

test('another device pinned meanwhile: a refusal that names the pins is planned again once', async () => {
  const { actions, server, notices, row } = await actionsFor({ pins: ['maps', 'protos'] }, { wide: true });
  const stale = server.view(); // the page's copy: two pins
  server.state.pins.push('learn'); // another device made it three
  await actions.pin(row('mail'), stale);
  assert.deepEqual(server.state.pins, ['protos', 'learn', 'mail'], 'planned again with the three pins the server named');
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'info');
});

test('a failed pin says so, changes nothing and shows no Undo', async () => {
  const { actions, server, notices, row, data } = await actionsFor({ off: ['mail'] }, { wide: true });
  const answer = await actions.pin(row('mail'), data());
  assert.equal(answer, null);
  assert.deepEqual(server.state.pins, []);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].kind, 'error');
  assert.ok(!notices[0].action);
  assert.match(notices[0].text, /^Failed: APP_OFF/);
});

test('turn off keeps the pin and has Undo; Learn\'s switch is followed at once', async () => {
  const { actions, server, notices, seen, row } = await actionsFor({ pins: ['learn'] });
  await actions.turnOff(row('learn'));
  assert.ok(server.state.off.has('learn'));
  assert.deepEqual(server.state.pins, ['learn'], 'the pin record stays, so Undo and turning it on bring it back');
  assert.deepEqual(seen.learn, [false]);
  assert.equal(notices[0].text, 'LEARN turned off');
  notices[0].action.run();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(!server.state.off.has('learn'));
  assert.deepEqual(seen.learn, [false, true]);
  await actions.turnOn(row('mail'));
  assert.ok(!server.state.off.has('mail'));
});

test('the empty state: Jump back to lists the sessions that wait or run, waiting first, never the shown one, and the suggestion has a door', async () => {
  const { appRows, emptyState, sessionEntries, actionOf, jumpBack, suggestions } = await load('command-index.mjs');
  const recent = [
    { sourceKey: 'local', taskId: '1', terminalId: 't1', title: 'release train', agent: 'claude', lastUsed: 5000 },
    { sourceKey: 'local', taskId: '1', terminalId: 't2', title: 'docs pass', agent: 'claude', lastUsed: 4000 },
    { sourceKey: 'local', taskId: '2', terminalId: 't9', title: 'old chat', agent: 'claude', lastUsed: 3000 },
    { sourceKey: 'local', taskId: '3', terminalId: 'n1', title: '', agent: 'claude', lastUsed: 2000 },
  ];
  const sessions = sessionEntries({ recent, tasks: [{ ref: 'local|1', title: 'SELF-TAGENT' }] });
  const activity = { local: { 1: { t1: 'running', t2: 'select' }, 2: { t9: 'done' }, 3: { n1: 'running' } } };
  const rows = jumpBack({ activity, sessions, shown: null });
  assert.deepEqual(rows.map(row => row.title), ['docs pass', 'old chat', 'release train'], 'waiting (a question, then finished) first, then running; a session without a title is not a row');
  assert.deepEqual(rows.map(row => row.status), ['waiting', 'waiting', 'running']);
  assert.equal(rows[0].subtitle, 'Waiting for you · SELF-TAGENT');
  assert.equal(rows[2].subtitle, 'Running · SELF-TAGENT');
  assert.deepEqual(actionOf(rows[0]), { type: 'session', ref: 'local|1', row: { kind: 'terminal', id: 't2' } });
  assert.deepEqual(jumpBack({ activity, sessions, shown: { sourceKey: 'local', taskId: '1', terminalId: 't2' } }).map(row => row.title), ['old chat', 'release train'], 'the shown session is not offered');
  assert.equal(jumpBack({ activity, sessions, limit: 1 }).length, 1);
  assert.deepEqual(jumpBack({ activity: {}, sessions }), []);
  // Suggestions: a session for the shown task, a task when none is shown.
  assert.deepEqual(suggestions({ shown: { sourceKey: 'local', taskId: '1' } }).map(item => item.id), ['new-session']);
  assert.deepEqual(suggestions({ shown: null }).map(item => item.id), ['new-task']);
  assert.deepEqual(actionOf(suggestions({})[0]), { type: 'suggestion', id: 'new-task' });
  // The whole empty state walks the apps, the All apps tile, the sessions and the suggestion, in the order they are drawn.
  const state = emptyState({ apps: appRows(null), recent: { learn: 9 }, activity, sessions, shown: null });
  assert.deepEqual(state.rows.map(row => row.kind), ['app', ...state.all.map(() => 'app'), 'all-apps', 'session', 'session', 'session', 'suggestion']);
  assert.deepEqual(actionOf(state.allTile), { type: 'all-apps' });
  assert.equal(state.allTile.key, 'all-apps');
});

test('Manage apps has the row "All apps" and the search lists the page\'s doors', async () => {
  const fs = require('node:fs');
  const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
  assert.match(read('scripts/h5-shell/AppsManage.jsx'), /id="h5-apps-manage-all"[\s\S]{0,200}openAllApps/);
  assert.match(read('scripts/h5-shell/entry.jsx'), /ui\.actions\.openAllApps = /);
  assert.match(read('scripts/h5-shell/entry.jsx'), /ui\.actions\.closeAllApps = /);
  assert.match(read('scripts/h5-shell/lazy-screens.jsx'), /AllAppsScreen = screen\(\(\) => import\('\.\/screen-all-apps\.jsx'\)/);
  assert.match(read('scripts/h5-shell/App.jsx'), /open=\{open\.allApps\}/);
});
