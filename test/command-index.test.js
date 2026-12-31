// The index of the search and command bar, Recent apps and the pull down (scripts/h5-shell/command-index.mjs, apps-recent.mjs, command-pull.mjs): "The search and command bar"
// and "Built in step 4" in docs/design/apps-built-steps-1-5.md. The real page is scripts/test-h5-command-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = name => import(pathToFileURL(path.join(ROOT, 'scripts', 'h5-shell', name)).href);
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');

const appData = (off = []) => ({
  apps: [
    { id: 'maps', on: !off.includes('maps'), pinned: true }, { id: 'protos', on: !off.includes('protos') }, { id: 'learn', on: !off.includes('learn') },
    { id: 'mail', on: !off.includes('mail') }, { id: 'browser', on: !off.includes('browser') }, { id: 'usage-time', on: !off.includes('usage-time') }, { id: 'memories', on: !off.includes('memories') },
    { id: 'engine-proxy', on: !off.includes('engine-proxy') },
    { id: 'mesh', on: !off.includes('mesh') },
    { id: 'clipboard', on: !off.includes('clipboard') },
  ],
});
const SESSION_RECENT = [
  { sourceKey: 'local', taskId: '1', terminalId: 't1', title: 'release train', agent: 'claude', lastUsed: 5000 },
  { sourceKey: 'local', taskId: '1', terminalId: 't2', title: 'docs pass', agent: 'claude', lastUsed: 4000 },
  { sourceKey: 'remote:2', taskId: '9', terminalId: 'u1', title: '', agent: 'claude', lastUsed: 3000 },
];
const TASKS = [
  { ref: 'local|1', id: 1, source: 'local', title: 'SELF-TAGENT', sessions: { rows: [{ kind: 'terminal', id: 't1', title: 'release train' }, { kind: 'terminal', id: 't3', title: 'map importer' }] } },
  { ref: 'local|2', id: 2, source: 'local', title: 'Docs site', sessions: null },
  { ref: 'remote:2|9', id: 9, source: 'remote:2', title: '\u5468\u62a5 Weekly', sessions: null },
];
const zh = text => ({ 'Mind maps': '\u601d\u7ef4\u5bfc\u56fe', Learn: '\u5b66\u4e60', 'Turned off': '\u5df2\u5173\u95ed' }[text] || text);

test('the apps of the bar are the registry\'s apps with their on state, and an older engine leaves every app on', async () => {
  const { appRows } = await load('command-index.mjs');
  const rows = appRows(appData(['learn']));
  assert.deepEqual(rows.map(app => app.id), ['maps', 'protos', 'learn', 'mail', 'news', 'browser', 'usage-time', 'memories', 'engine-proxy', 'mesh', 'clipboard', 'input', 'editor'], 'the apps, not the core entries and not the Android-only ones, in the registry order');
  assert.equal(rows.find(app => app.id === 'learn').on, false);
  assert.equal(rows.find(app => app.id === 'maps').pinned, true);
  assert.ok(appRows(null).every(app => app.on === !['engine-proxy', 'mesh', 'clipboard', 'input'].includes(app.id)), 'no answer: on, as by default (Engine proxy, Private network, Shared clipboard and Keyboard are off by default)');
  assert.ok(appRows({ apps: [{ id: 'future-app', on: true }] }).every(app => app.id !== 'future-app'), 'an app the registry does not know is not listed');
  // How an app opens: a page through its door, the others through their settings.
  const byId = Object.fromEntries(rows.map(app => [app.id, app]));
  assert.deepEqual([byId.maps.opens, byId.learn.opens, byId.protos.opens, byId.mail.opens, byId['usage-time'].opens, byId.memories.opens], ['page', 'page', 'page', 'page', 'page', 'page']);
  assert.deepEqual([byId.browser, byId.input].map(app => [app.opens, app.settingsId]), [['settings', 'app:browser'], ['settings', 'app:input']], 'Browser extension and Keyboard have no screen on the page: a tap opens their settings page');
  // Usage time and Memories open their own screen; their settings page is the App settings of their menu and of the header of the screen.
  assert.deepEqual([byId['usage-time'], byId.memories].map(app => [app.settingsId, app.settingsAt]), [[null, 'app:usage-time'], [null, 'app:memories']]);
});

test('inside the Android app the Android-only apps are listed, open a native screen, and cannot be pinned; in a browser they are not there', async () => {
  const { appRows, searchCommands, actionOf, emptyState } = await load('command-index.mjs');
  const { menuItems, tilesOf } = await load('all-apps-model.mjs');
  const web = appRows(null);
  assert.deepEqual(web.map(app => app.id).filter(id => ['music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb', 'bluetooth-battery'].includes(id)), [], 'a browser lists none of them (hidden, not off)');
  const rows = appRows(null, { android: true });
  assert.deepEqual(rows.map(app => app.id), [...web.map(app => app.id), 'music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb', 'bluetooth-battery'], 'the page\'s own apps first, then the native ones, in the registry order');
  const native = rows.filter(app => app.opens === 'native');
  assert.deepEqual(native.map(app => app.id), ['music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb', 'bluetooth-battery']);
  for (const app of native) {
    // Remote ADB and Bluetooth battery are off until the person turns them on ("The gate for new features" in docs/design/apps-and-navigation.md); the others are on.
    const startsOn = !['remote-adb', 'bluetooth-battery'].includes(app.id);
    assert.deepEqual([app.on, app.pinnable, app.canDisable, app.settingsId, app.settingsAt], [startsOn, false, true, null, null], app.id);
    assert.deepEqual(menuItems({ ...app, on: true }).map(item => item.id), ['open', 'off'], `${app.id}: Open and Turn off, no pin and no settings page`);
    assert.deepEqual(menuItems({ ...app, on: false }).map(item => item.id), ['on']);
    assert.deepEqual(actionOf({ kind: 'app', id: app.id, off: !startsOn, opens: app.opens, settingsId: app.settingsId }), { type: 'app', id: app.id, turnOn: !startsOn, opens: 'native', settingsId: null });
  }
  // The answer of the server lists them with their own on state: an app turned off is in "Turned off" of the search and in Add apps, the native feature itself keeps working.
  const data = { apps: [{ id: 'vpn', on: false, pinnable: false, can_disable: true }, { id: 'music', on: true }] };
  const shown = appRows(data, { android: true });
  assert.equal(shown.find(app => app.id === 'vpn').on, false);
  const tiles = tilesOf(shown);
  assert.ok(tiles.off.some(app => app.id === 'vpn') && tiles.on.some(app => app.id === 'music'));
  const found = searchCommands('vpn', { apps: shown });
  const offGroup = found.groups.find(group => group.id === 'off');
  assert.deepEqual(offGroup.rows.map(row => [row.id, row.off, row.opens]), [['vpn', true, 'native']], 'the app that is off is in Turned off (the Settings words about the VPN may come before)');
  assert.ok(!found.groups.some(group => group.id === 'apps'));
  const music = searchCommands('music', { apps: shown });
  assert.equal(music.rows[0].id, 'music');
  assert.equal(music.rows[0].opens, 'native');
  assert.equal(searchCommands('floating', { apps: shown }).rows[0].id, 'floating-ball');
  assert.equal(searchCommands('skip', { apps: shown }).rows[0].id, 'skip-ads');
  assert.deepEqual(searchCommands('vpn', { apps: web }).rows.filter(row => row.kind === 'app'), [], 'a browser finds none of the apps');
  assert.ok(emptyState({ apps: shown }).all.some(row => row.id === 'skip-ads' && row.opens === 'native'));
  assert.ok(emptyState({ apps: web }).all.every(row => row.opens !== 'native'));
});

test('every app that opens through its settings has a Settings id the page knows', async () => {
  const { appRows } = await load('command-index.mjs');
  const { settingsTarget } = await load('settings-target.mjs');
  for (const app of appRows(null).filter(item => item.opens === 'settings')) assert.ok(settingsTarget(app.settingsId), `${app.id}: ${app.settingsId}`);
});

test('a typed text finds apps by title and one line, best first; apps that are off come last, marked', async () => {
  const { appRows, searchCommands, actionOf } = await load('command-index.mjs');
  const apps = appRows(appData(['usage-time']));
  const found = searchCommands('learn', { apps });
  assert.equal(found.groups[0].id, 'apps');
  assert.equal(found.rows[0].id, 'learn', 'the title match comes first');
  // "map" matches Mind maps; a word of the registry's one line finds an app too ("review" is in the Prototypes line).
  assert.equal(searchCommands('map', { apps }).rows[0].id, 'maps');
  assert.ok(searchCommands('review', { apps }).rows.some(item => item.id === 'protos'));
  // Off apps: their own group at the very end, each marked, and Enter turns the app on.
  const all = searchCommands('time', { apps, sessions: [{ key: 'a', ref: 'local|1', kind: 'terminal', id: 't1', title: 'time travel', taskTitle: 'x', lastUsed: 1, agent: null }] });
  const groupIds = all.groups.map(group => group.id);
  assert.equal(groupIds.at(-1), 'off', 'the off group is last');
  assert.ok(groupIds.indexOf('sessions') < groupIds.indexOf('off'));
  const off = all.groups.at(-1).rows[0];
  assert.equal(off.id, 'usage-time');
  assert.equal(off.off, true);
  assert.deepEqual(actionOf(off), { type: 'app', id: 'usage-time', turnOn: true, opens: 'page', settingsId: null });
  assert.equal(actionOf(found.rows[0]).turnOn, false, 'an app that is on is only opened');
  // On apps before off apps even when the off app fits better.
  const both = searchCommands('l', { apps: appRows(appData(['learn'])) });
  const order = both.rows.map(item => item.id);
  assert.ok(order.indexOf('learn') > order.indexOf('maps'), 'learn (off) after maps (on)');
});

test('the translated title matches too, and so does the English one', async () => {
  const { appRows, searchCommands } = await load('command-index.mjs');
  const apps = appRows(null);
  assert.equal(searchCommands('\u601d\u7ef4', { apps, t: zh }).rows[0].id, 'maps');
  assert.equal(searchCommands('mind', { apps, t: zh }).rows[0].id, 'maps', 'the English word still finds it in the Chinese interface');
  assert.equal(searchCommands('\u601d\u7ef4', { apps, t: zh }).rows[0].title, '\u601d\u7ef4\u5bfc\u56fe');
});

test('sessions and tasks are found by their titles only, without duplicates, with Chinese and mixed titles', async () => {
  const { appRows, searchCommands, sessionEntries } = await load('command-index.mjs');
  const sessions = sessionEntries({ recent: SESSION_RECENT, tasks: TASKS });
  assert.deepEqual(sessions.map(entry => entry.title).sort(), ['docs pass', 'map importer', 'release train'], 'one row per session; a session with no title is not named; the same session of the recent list and of the task list once');
  assert.equal(sessions.find(entry => entry.title === 'release train').taskTitle, 'SELF-TAGENT');
  const apps = appRows(null);
  const release = searchCommands('release', { apps, sessions, tasks: TASKS });
  assert.deepEqual(release.groups.map(group => group.id).filter(id => id !== 'settings'), ['sessions']);
  assert.deepEqual(release.rows[0].ref, 'local|1');
  // A task by its title, also in Chinese; a session never matches by its task's title.
  const task = searchCommands('\u5468\u62a5', { apps, sessions, tasks: TASKS });
  assert.deepEqual(task.groups.map(group => group.id).filter(id => id !== 'settings'), ['tasks']);
  assert.equal(task.rows[0].ref, 'remote:2|9');
  assert.equal(searchCommands('self-tagent', { apps, sessions, tasks: TASKS }).groups.map(group => group.id).includes('sessions'), false, 'the task title does not make its sessions match');
  assert.deepEqual(searchCommands('weekly', { apps, sessions, tasks: TASKS }).rows.filter(item => item.kind === 'task' || item.kind === 'session').map(item => item.kind), ['task'], 'mixed titles match their English part');
  // Every token must be found; the best session (by use) leads a tie.
  assert.equal(searchCommands('map importer', { apps, sessions, tasks: TASKS }).rows.filter(item => item.kind === 'session').length, 1);
  assert.equal(searchCommands('zzzz', { apps, sessions, tasks: TASKS }).rows.length, 0);
});

test('what is searched is names and titles: no terminal output, no note text and no mind map text is ever handed over or indexed', async () => {
  const index = read('scripts/h5-shell/command-index.mjs');
  const bar = read('scripts/h5-shell/CommandBar.jsx');
  // The index reads only the lists it is given; none of the sources that hold content is named by it or by the bar.
  for (const source of [index, bar]) {
    assert.doesNotMatch(source, /terminalOutput|scrollback|buffer\b|snapshot|\.notes?\b|memories\/|\/api\/memories|mindmapBase|\/api\/mindmaps|mail-model|\/api\/mail/i, 'no content source');
  }
  const { appRows, searchCommands, sessionEntries } = await load('command-index.mjs');
  // A session or task that carries content fields is indexed by its title alone.
  const tasks = [{ ref: 'local|1', title: 'Plain title', note: 'secret note text', output: 'terminal output text', sessions: { rows: [{ kind: 'terminal', id: 'a', title: 'Session title', output: 'terminal output text' }] } }];
  const recent = [{ sourceKey: 'local', taskId: '1', terminalId: 'a', title: 'Session title', lastUsed: 1, buffer: 'terminal output text' }];
  const sessions = sessionEntries({ recent, tasks });
  for (const query of ['secret', 'terminal output', 'note text']) assert.equal(searchCommands(query, { apps: appRows(null), sessions, tasks }).rows.filter(item => item.kind !== 'setting').length, 0, query);
});

test('settings words come through the settings search, with the part to open', async () => {
  const { searchCommands, appRows, actionOf } = await load('command-index.mjs');
  const found = searchCommands('passkey', { apps: appRows(null) });
  const row = found.rows.find(item => item.kind === 'setting');
  assert.ok(row, 'a setting row');
  assert.equal(row.section, 'passkeys');
  assert.deepEqual(actionOf(row), { type: 'setting', section: 'passkeys' });
  assert.ok(found.rows.filter(item => item.kind === 'setting').length <= 6, 'at most six');
});

test('the empty state: the apps opened last, then every app that is on', async () => {
  const { appRows, emptyState } = await load('command-index.mjs');
  const apps = appRows(appData(['mail']));
  const none = emptyState({ apps, recent: {} });
  assert.deepEqual(none.recent, [], 'nothing opened yet: no Recent apps (the grid holds them all)');
  assert.deepEqual(none.all.map(item => item.id), ['maps', 'protos', 'learn', 'news', 'browser', 'usage-time', 'memories', 'engine-proxy', 'mesh', 'clipboard', 'editor'], 'only the apps that are on, in the registry order');
  const used = emptyState({ apps, recent: { learn: 9000, maps: 5000, mail: 99999, 'no-such-app': 1 } });
  assert.deepEqual(used.recent.map(item => item.id), ['learn', 'maps'], 'newest first; an app that is off or unknown is not listed');
  assert.deepEqual(used.rows.map(item => item.id), ['learn', 'maps', ...used.all.map(item => item.id), 'all-apps', ...used.suggestions.map(item => item.id)], 'the keyboard walks Recent, then All and its tile, then the suggestion');
  const many = emptyState({ apps: appRows(null), recent: { maps: 1, protos: 2, learn: 3, mail: 4, browser: 5, 'usage-time': 6 } });
  assert.equal(many.recent.length, 4, 'at most four');
  assert.deepEqual(many.recent.map(item => item.id), ['usage-time', 'browser', 'mail', 'learn']);
});

test('the keys: arrows wrap, Home and End jump, other keys do not move', async () => {
  const { moveRow } = await load('command-index.mjs');
  assert.equal(moveRow(0, 'ArrowDown', 3), 1);
  assert.equal(moveRow(2, 'ArrowDown', 3), 0);
  assert.equal(moveRow(0, 'ArrowUp', 3), 2);
  assert.equal(moveRow(1, 'ArrowRight', 3), 2);
  assert.equal(moveRow(1, 'ArrowLeft', 3), 0);
  assert.equal(moveRow(1, 'Home', 3), 0);
  assert.equal(moveRow(1, 'End', 3), 2);
  assert.equal(moveRow(1, 'a', 3), null);
  assert.equal(moveRow(5, 'ArrowDown', 0), 0);
});

test('Recent apps are a flat map of times: clean, newest first, only growing', async () => {
  const { cleanRecent, noted, recentIds } = await load('apps-recent.mjs');
  assert.deepEqual(cleanRecent('not json'), {});
  assert.deepEqual(cleanRecent([1, 2]), {});
  assert.deepEqual(cleanRecent({ maps: 5, 'Bad Id': 6, learn: -4, mail: 0, protos: 1.5, 'usage-time': 7 }), { 'usage-time': 7, maps: 5 }, 'only well-formed ids with a positive whole time');
  assert.deepEqual(cleanRecent(JSON.stringify({ maps: 5 })), { maps: 5 }, 'the stored text too');
  assert.deepEqual(noted({ maps: 5 }, 'learn', 9), { learn: 9, maps: 5 });
  const same = { maps: 50 };
  assert.equal(noted(same, 'maps', 10), same, 'an older clock moves nothing back');
  assert.equal(noted(same, 'Bad Id', 99), same);
  assert.deepEqual(recentIds({ a: 1, maps: 3, learn: 2 }, ['maps', 'learn'], 1), ['maps']);
});

test('the shared page state keeps Recent apps per app by the later time, on every device', () => {
  const merge = require('../services/page-state-merge.js');
  const T = 1700000000000;
  const state = (map, at, by) => ({ recent: {}, keys: { 'h5-apps-recent': { value: map, at, by } } });
  const a = merge.merge(state({ maps: T + 1000, learn: T + 5000 }, T + 10, 'inst-a'), state({ maps: T + 2000, mail: T + 3000 }, T + 20, 'inst-b'), T + 9000);
  assert.deepEqual(a.state.keys['h5-apps-recent'].value, { learn: T + 5000, mail: T + 3000, maps: T + 2000 }, 'two devices that opened different apps keep both; the later time wins per app');
  const reverse = merge.merge(state({ maps: T + 2000, mail: T + 3000 }, T + 20, 'inst-b'), state({ maps: T + 1000, learn: T + 5000 }, T + 10, 'inst-a'), T + 9000);
  assert.deepEqual(reverse.state.keys['h5-apps-recent'].value, a.state.keys['h5-apps-recent'].value, 'the same on every side');
  const change = merge.changeState({ keys: { 'h5-apps-recent': { maps: 10, 'Bad Id': 5 } } }, { at: 9, by: 'inst-a' });
  assert.deepEqual(change.keys['h5-apps-recent'].value, { maps: 10 });
  // The page keeps it as JSON on the server and in its own cache.
  assert.match(read('public/js/page-state.js'), /JSON_KEYS = new Set\(\[[^\]]*'h5-apps-recent'/);
  assert.match(read('public/js/local-keys.js'), /\['h5-apps-recent', 'local', 'cache-of-shared-state'/);
});

test('the pull down: the first 6px decide, only a downward pull is the bar\'s, a let-go past 80px or a quick flick opens it', async () => {
  const { PULL, claimPull, pullShown, pullArmed, releasePull } = await load('command-pull.mjs');
  assert.equal(claimPull({ dx: 2, dy: 3 }), null, 'too early');
  assert.equal(claimPull({ dx: 1, dy: 9 }), 'pull');
  assert.equal(claimPull({ dx: 12, dy: 8 }), 'native', 'sideways stays the page\'s (the drawer\'s edge swipe, a panned terminal)');
  assert.equal(claimPull({ dx: 0, dy: -9 }), 'native', 'an upward move stays the page\'s');
  assert.equal(pullShown(0), 0);
  assert.equal(pullShown(-50), 0);
  assert.ok(pullShown(40) < 40 && pullShown(40) > 0, 'the hint follows the finger a little slower');
  assert.equal(pullShown(5000), PULL.max, 'and stops at its limit');
  assert.equal(pullArmed(PULL.trigger - 1), false);
  assert.equal(pullArmed(PULL.trigger), true);
  assert.equal(releasePull({ dy: PULL.trigger + 5, velocity: 0 }), 'open');
  assert.equal(releasePull({ dy: 30, velocity: 0.1 }), 'cancel');
  assert.equal(releasePull({ dy: 30, velocity: 0.8 }), 'open', 'a flick that moved a little');
  assert.equal(releasePull({ dy: 8, velocity: 0.8 }), 'cancel', 'a flick that hardly moved is a tap');
});

test('the bar, its icon and its shortcut are wired in one place each', () => {
  const header = read('scripts/h5-shell/Header.jsx');
  assert.match(header, /id="h5-search"[^>]*named\(label\)|id="h5-search" \{\.\.\.named\(label\)\}/);
  assert.match(header, /const label = t\('Search'\)/);
  assert.match(read('public/js/h5.js'), /toggleCommandBar\(\{ how: 'key' \}\)/);
  assert.match(read('scripts/h5-shell/lazy-screens.jsx'), /\['#h5-search', CommandBarScreen\]/);
  assert.match(read('scripts/h5-shell/App.jsx'), /<CommandGestures ui=\{ui\} \/>/);
  const zhUi = read('public/js/i18n-zh-ui.js');
  for (const text of ['Recent apps', 'All apps', 'Turned off', 'Enter turns it on', 'Pull down to search', 'Release to search', 'Close search', 'Search apps, sessions, tasks and settings']) {
    assert.ok(zhUi.includes(`${JSON.stringify(text)}:`), `"${text}" has a Chinese entry`);
  }
});

test('the plugins are found by name and open their page; the old words find "Apps and plugins"', async () => {
  const { searchCommands, actionOf } = await load('command-index.mjs');
  const plugins = [{ id: 'word-count', name: 'word-count', kind: 'listener', title: 'word-count', description: 'Counts words', installed: false }, { id: 'telegram', name: 'telegram', kind: 'notifier', title: 'Telegram', description: '', installed: true }];
  const found = searchCommands('word-count', { plugins });
  const row = found.rows.find(item => item.kind === 'plugin');
  assert.deepEqual([row.title, row.subtitle], ['word-count', 'Listener \u00b7 Not installed']);
  assert.deepEqual(actionOf(row), { type: 'setting', section: 'plugin:word-count' });
  assert.deepEqual(searchCommands('telegram', { plugins }).rows.filter(item => item.title === 'Telegram').map(item => item.kind), ['plugin'], 'said once');
  for (const words of ['Apps and plugins', 'Manage apps', 'Plugin market', 'Plugins']) assert.ok(searchCommands(words, {}).rows.some(item => item.title === 'Apps and plugins'), words);
});
