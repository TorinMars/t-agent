'use strict';
// The catalogue of the Plugin market (scripts/h5-shell/plugin-catalog.mjs; "The Plugin market" in docs/design/plugin-market.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = name => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', name)).href);

const LOCAL = {
  supported: true,
  plugins: [
    { name: 'claude', kind: 'listener', builtIn: true, installed: true, version: '1.2.0', state: 'builtin' },
    { name: 'telegram', kind: 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' },
    { name: 'widget', kind: 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' },
    { name: 'word-count', kind: 'listener', builtIn: false, installed: true, version: '0.3.0', origin: 'index', state: 'installed' },
    { name: 'my-dev', kind: 'notifier', builtIn: false, installed: true, version: '0.0.1', origin: 'link', state: 'kept' },
  ],
};
const LIST = { plugins: { 'word-count': { installed: true, kind: 'listener', source: { type: 'index' }, version: '0.3.0', commit: '', at: 5, by: 'a' }, 'old-one': { installed: false, kind: 'notifier', at: 6, by: 'a' } } };
const MARKET = { plugins: [
  { name: 'word-count', kind: 'listener', description: 'Counts words', installed: true, inIndex: true, builtIn: false },
  { name: 'pager', kind: 'notifier', description: 'Pages you', installed: false, inIndex: true, builtIn: false },
  { name: 'claude', kind: 'listener', builtIn: true, installed: true, inIndex: true },
] };

test('the catalogue lists the built-in features, then the built-in plugins, then the market by title, with their state', async () => {
  const { catalogEntries, installedRows, marketRows } = await load('plugin-catalog.mjs');
  const entries = catalogEntries({ local: LOCAL, market: MARKET, list: LIST, learn: false });
  assert.deepEqual(entries.map(entry => entry.id), ['feature:browser', 'feature:attention', 'feature:mail', 'feature:learn', 'claude', 'widget', 'telegram', 'my-dev', 'old-one', 'pager', 'word-count']);
  const by = id => entries.find(entry => entry.id === id);
  assert.equal(by('claude').title, 'Claude listener');
  assert.equal(by('claude').builtIn, true);
  assert.equal(by('feature:learn').installed, false, 'English learning is installed when Learn is on');
  assert.equal(by('feature:learn').builtIn, false, 'English learning can be removed');
  assert.equal(by('word-count').shared, true);
  assert.equal(by('word-count').description, 'Counts words');
  assert.equal(by('my-dev').local, true, 'a linked folder stays on this device');
  assert.deepEqual(by('my-dev').chips.map(chip => chip.key), ['local']);
  assert.equal(by('old-one').installed, false, 'a tombstone is not installed');
  assert.equal(by('pager').installed, false);
  // The Installed tab, and the Market tab with its actions, its kind filter and its search.
  assert.deepEqual(installedRows(entries).map(entry => entry.id), ['feature:browser', 'feature:attention', 'feature:mail', 'claude', 'widget', 'telegram', 'my-dev', 'word-count']);
  const market = marketRows(entries);
  assert.equal(market.find(entry => entry.id === 'pager').action, 'install');
  assert.equal(market.find(entry => entry.id === 'feature:learn').action, 'install');
  assert.equal(market.find(entry => entry.id === 'word-count').action, 'open');
  assert.deepEqual(marketRows(entries, { kind: 'feature' }).map(entry => entry.id), ['feature:browser', 'feature:attention', 'feature:mail', 'feature:learn']);
  assert.deepEqual(marketRows(entries, { q: 'pages YOU' }).map(entry => entry.id), ['pager']);
});

test('an older server without the status route: the built-in plugins come from the overview', async () => {
  const { catalogEntries } = await load('plugin-catalog.mjs');
  const overview = { listeners: [{ name: 'claude', version: '1.0.0', description: 'Claude hooks' }], notifiers: [{ name: 'email', version: '1.0.0' }] };
  const entries = catalogEntries({ local: null, overview, market: null, list: null });
  assert.deepEqual(entries.filter(entry => !entry.feature).map(entry => [entry.id, entry.builtIn, entry.description]), [['claude', true, 'Claude hooks'], ['email', true, '']]);
});

test('every engine reports its state: installed with the version, failed with the reason and Retry, offline, older or still loading', async () => {
  const { engineRows, deviceRows, catalogEntries } = await load('plugin-catalog.mjs');
  const devices = [{ id: 'k01', name: 'K01', online: true, supported: true }, { id: 'w01', name: 'W01', online: false }, { id: 'o01', name: 'Old', online: true, supported: false }, { id: 'a01', name: 'A01', online: true }, { id: 'b01', name: 'B01', online: true }];
  const statuses = {
    local: LOCAL,
    k01: { supported: true, plugins: [{ name: 'word-count', state: 'failed', code: 'GIT_FAILED', message: 'git fetch failed' }] },
    a01: { failure: 'old' },
  };
  const engines = engineRows({ localName: 'T01', devices, statuses });
  assert.deepEqual(engines.map(engine => [engine.name, engine.failure]), [['T01', ''], ['A01', 'old'], ['B01', 'loading'], ['K01', ''], ['Old', 'old'], ['W01', 'offline']]);
  const rows = deviceRows('word-count', engines);
  assert.deepEqual(rows.map(row => [row.name, row.state, row.line, row.retry]), [
    ['T01', 'installed', 'Installed · 0.3.0', false],
    ['A01', 'old', 'A01 needs an update to install plugins from here', false],
    ['B01', 'loading', 'Checking…', false],
    ['K01', 'failed', 'git fetch failed', true],
    ['Old', 'old', 'Old needs an update to install plugins from here', false],
    ['W01', 'offline', 'Offline: not reported', false],
  ]);
  // The row of the plugin says where it failed and that some devices cannot have it.
  const entry = catalogEntries({ local: LOCAL, market: MARKET, list: LIST, engines }).find(item => item.id === 'word-count');
  assert.deepEqual(entry.chips.map(chip => chip.key), ['installed', 'failed', 'old']);
  assert.equal(entry.chips[1].label, 'Failed on K01');
});

test('a page has its sections: features without Every device, built-in ones that cannot be removed, market plugins with their parts', async () => {
  const { catalogEntries, pageSections, pageOfPart, pageTitle } = await load('plugin-catalog.mjs');
  const entries = catalogEntries({ local: LOCAL, market: MARKET, list: LIST });
  const of = id => pageSections(entries.find(entry => entry.id === id));
  assert.deepEqual(of('feature:browser'), { settings: ['browser-skill', 'browser-workflows', 'browser-sites', 'browser-app', 'browser-app-default', 'browser-app-profile'], devices: false, device: ['browser-ext'], removable: false, builtIn: true });
  assert.deepEqual(of('feature:learn').removable, true);
  assert.deepEqual(of('widget'), { settings: ['notifier-config', 'widget-language'], devices: true, device: ['widget-enabled'], removable: false, builtIn: true });
  assert.deepEqual(of('claude').device, ['listeners']);
  assert.deepEqual(of('word-count'), { settings: [], devices: true, device: ['listeners'], removable: true, builtIn: false }, 'a listener is set up on each machine');
  assert.deepEqual(of('my-dev'), { settings: ['notifier-config'], devices: false, device: [], removable: true, builtIn: false });
  assert.equal(pageSections(null), null);
  // Every moved part names its page, and the page names agree with settings-tabs.mjs.
  const { PARTS } = await load('settings-tabs.mjs');
  // The parts of the plugins are in the group Plugins and market, those of T-Attention in its page of General, those of an app in the app's page of the Settings home.
  for (const [id, [group, , page]] of Object.entries(PARTS)) {
    if (!page) continue;
    if (page.startsWith('app:')) { assert.equal(group, page, id); assert.ok(pageOfPart(id) === page || ['usage-time', 'usage-memories', 'usage-digest', 'engine-proxy', 'mesh', 'clipboard', 'editor'].includes(id), id); } else if (page === 'feature:attention') { assert.equal(group, 't-attention', id); assert.equal(pageOfPart(id), page, id); } else if (page === 'apps') assert.equal(group, 'manage-apps', id);
    else { assert.equal(group, 'plugins', id); assert.equal(pageOfPart(id), page, id); }
  }
  assert.equal(pageOfPart('learn-enabled'), 'app:learn');
  assert.equal(pageOfPart('browser-ext'), 'app:browser');
  assert.equal(pageOfPart('workdir'), '');
  assert.deepEqual(pageTitle('rules'), { text: 'Message and call rules', translate: true });
  assert.deepEqual(pageTitle('apps'), { text: 'Manage apps', translate: true }, 'Manage apps is a page of the group like the rules');
  assert.deepEqual(pageTitle('app:learn'), { text: 'Learn', translate: true }, 'the page of an app has the app\'s title');
  assert.deepEqual(pageTitle('word-count'), { text: 'word-count', translate: false });
});

test('the line of the device tab counts the plugins of the market on that device', async () => {
  const { deviceSummary } = await load('plugin-catalog.mjs');
  assert.equal(deviceSummary(null).line, 'No plugins from the market on this device');
  const summary = deviceSummary({ plugins: [...LOCAL.plugins, { name: 'x', state: 'failed', message: 'no' }, { name: 'y', state: 'pending' }, { name: 'z', state: 'absent' }] });
  assert.equal(summary.line, '1 plugin installed · 1 still installing · 1 failed to install');
  assert.deepEqual(summary.rows.map(row => row.name), ['word-count', 'my-dev', 'x', 'y']);
});

test('the entry sent to the shared list says where the plugin came from; a linked folder is never shared', async () => {
  const { listEntryFor } = await load('plugin-catalog.mjs');
  const sha = 'a'.repeat(40);
  assert.deepEqual(listEntryFor({ name: 'p', kind: 'notifier', version: '1.0.0', origin: 'index', source: { type: 'index', commit: sha } }), { installed: true, kind: 'notifier', source: { type: 'index' }, version: '1.0.0', commit: sha });
  assert.deepEqual(listEntryFor({ name: 'g', kind: 'listener', version: '2.0.0', origin: 'git', source: { type: 'git', url: 'https://example.com/g.git', ref: 'v2', path: '', commit: sha } }), { installed: true, kind: 'listener', source: { type: 'git', url: 'https://example.com/g.git', ref: 'v2', path: '' }, version: '2.0.0', commit: sha });
  assert.equal(listEntryFor({ name: 'l', kind: 'notifier', origin: 'link', dev: true, source: { type: 'link' } }), null);
  assert.equal(listEntryFor({ name: 'x', kind: 'theme', source: { type: 'index' } }), null);
  assert.equal(listEntryFor(null), null);
});
