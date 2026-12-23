// The registry of destinations and apps (lib/apps-registry.mjs, scripts/h5-shell/apps-screens.jsx): "The registry" and "Migration" (step 1) in
// docs/design/apps-and-navigation.md. It scans sources the way test/local-storage-keys.test.js does; the page's rail and bottom bar are built from it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SHELL = path.join(ROOT, 'scripts', 'h5-shell');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const registry = () => import('../lib/apps-registry.mjs');
const navModel = () => import('../scripts/h5-shell/nav-model.mjs');

// The names Icons.jsx draws: its PATHS, the PATHS added below it, its DRAWN, and the DRAWN added by mail-icons.mjs.
function iconNames() {
  const source = read('scripts/h5-shell/Icons.jsx');
  const names = new Set();
  const block = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
  for (const [open, close] of [['export const PATHS = {', '\n};'], ['export const DRAWN = {', '\n};']]) {
    for (const match of block(open, close).matchAll(/^ {2}([A-Za-z0-9]+):/gm)) names.add(match[1]);
  }
  for (const match of source.matchAll(/^PATHS\.([A-Za-z0-9]+) =/gm)) names.add(match[1]);
  for (const match of read('scripts/h5-shell/mail-icons.mjs').matchAll(/^ {2}([A-Za-z0-9]+):/gm)) names.add(match[1]);
  return names;
}
// The keys of the Chinese dictionaries (public/js/i18n-zh-*.js).
function dictionary() {
  const keys = new Set();
  const sandbox = { I18n: { add: map => Object.keys(map).forEach(key => keys.add(key)) } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of ['i18n-zh-ui.js', 'i18n-zh-server.js', 'i18n-zh-extra.js']) vm.runInContext(read(`public/js/${file}`), sandbox);
  return keys;
}

// The lists of step 6 ("Navigation (layout C)" in docs/design/apps-and-navigation.md): the core items, always shown, and the items of the apps while they are pinned. The ids of the
// pinned apps are the ones they have always had (v2.251.0: `#h5-nav-maps`, `#h5-bnav-learn`, ...).
const CORE_RAIL = [
  { view: 'sessions', id: 'h5-nav-sessions', icon: 'terminalKeyboard', label: 'Sessions' },
  { view: 'attention', id: 'h5-nav-attention', icon: 'attention', label: 'Attention', toggle: true },
];
const PINNED_RAIL = {
  maps: { view: 'maps', id: 'h5-nav-maps', icon: 'mindmap', label: 'Mind maps', pinned: true },
  protos: { view: 'protos', id: 'h5-nav-protos', icon: 'prototypes', label: 'Prototypes', pinned: true },
  learn: { view: 'learn', id: 'h5-nav-learn', icon: 'learn', label: 'Learn', pinned: true },
  mail: { view: 'mail', id: 'h5-nav-mail', icon: 'mail', label: 'Mail', pinned: true },
};
const CORE_PHONE = [
  { view: 'sessions', id: 'h5-bnav-sessions', icon: 'terminalKeyboard', label: 'Sessions', toggle: false },
  { view: 'attention', id: 'h5-attention', icon: 'attention', label: 'Attention', toggle: false },
];
const SETTINGS_PHONE = { view: 'settings', id: 'h5-bnav-settings', icon: 'setting', label: 'Settings', toggle: false };
const PINNED_PHONE = {
  maps: { view: 'maps', id: 'h5-bnav-maps', icon: 'mindmap', label: 'Mind maps', pinned: true, toggle: false },
  protos: { view: 'protos', id: 'h5-bnav-protos', icon: 'prototypes', label: 'Prototypes', pinned: true, toggle: false },
  learn: { view: 'learn', id: 'h5-bnav-learn', icon: 'learn', label: 'Learn', pinned: true, toggle: false },
  mail: { view: 'mail', id: 'h5-bnav-mail', icon: 'mail', label: 'Mail', pinned: true, toggle: false },
};

test('every entry is complete, and ids, aliases and DOM ids are unique', async () => {
  const { REGISTRY, CORE, APPS, validateEntry } = await registry();
  assert.deepEqual(REGISTRY.flatMap(validateEntry), []);
  assert.deepEqual([...CORE, ...APPS].map(entry => entry.id).sort(), REGISTRY.map(entry => entry.id).sort(), 'core and apps are the registry');
  assert.deepEqual(CORE.map(entry => entry.id), ['sessions', 'attention', 'settings'], 'the core of today');
  assert.deepEqual(APPS.map(entry => entry.id), ['maps', 'protos', 'learn', 'mail', 'browser', 'usage-time', 'memories', 'engine-proxy', 'mesh', 'clipboard', 'editor', 'music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb', 'bluetooth-battery']);
  const names = [...REGISTRY.map(entry => entry.id), ...REGISTRY.flatMap(entry => entry.aliases.ids)];
  assert.equal(new Set(names).size, names.length, 'an id or an older id names one entry');
  const settingsIds = REGISTRY.flatMap(entry => entry.aliases.settings);
  assert.equal(new Set(settingsIds).size, settingsIds.length, 'an id of openSettings names one entry');
  const links = REGISTRY.flatMap(entry => entry.aliases.links);
  assert.equal(new Set(links).size, links.length, 'a query parameter opens one entry');
  const domIds = REGISTRY.flatMap(entry => (entry.nav ? [entry.nav.rail && entry.nav.railId, entry.nav.bar && entry.nav.barId] : [])).filter(Boolean);
  assert.equal(new Set(domIds).size, domIds.length, 'DOM ids are unique');
  assert.ok(Object.isFrozen(REGISTRY) && Object.isFrozen(REGISTRY[0].nav) && Object.isFrozen(REGISTRY[0].aliases.links), 'the data is frozen');
  for (const entry of REGISTRY) assert.equal(entry.kind === 'core', !entry.canDisable, `${entry.id}: only a core entry cannot be turned off`);
});

test('validateEntry names what is wrong with an entry, and defineApps refuses it', async () => {
  const { REGISTRY, validateEntry, defineApps } = await registry();
  const good = JSON.parse(JSON.stringify(REGISTRY.find(entry => entry.id === 'learn')));
  assert.deepEqual(validateEntry(good), []);
  const broken = (change, pattern) => {
    const entry = JSON.parse(JSON.stringify(good));
    change(entry);
    assert.match(validateEntry(entry).join('\n'), pattern);
    assert.throws(() => defineApps([entry]), /not valid/);
  };
  broken(entry => { entry.id = 'Not Kebab'; }, /kebab-case/);
  broken(entry => { entry.title = ''; }, /title is empty/);
  broken(entry => { entry.kind = 'plugin'; }, /core or app/);
  broken(entry => { entry.page = null; }, /page is a key exactly for a lazy screen/);
  broken(entry => { entry.platforms = []; }, /platforms/);
  broken(entry => { entry.platforms = ['android']; }, /on the web/);
  broken(entry => { entry.kind = 'core'; }, /core entry is on/);
  broken(entry => { entry.nav.railId = 'x'; }, /railId/);
  broken(entry => { entry.aliases = {}; }, /aliases/);
  broken(entry => { entry.settings = null; }, /settings is/);
  const native = JSON.parse(JSON.stringify(REGISTRY.find(entry => entry.id === 'vpn')));
  native.nav = { rail: 'top', bar: false, railId: 'h5-nav-vpn' };
  assert.match(validateEntry(native).join('\n'), /on the web|has a screen of the page/, 'an Android-only app cannot be a destination of the page');
});

test('icons exist in Icons.jsx and the English text has Chinese', async () => {
  const { REGISTRY } = await registry();
  const icons = iconNames();
  const zh = dictionary();
  for (const entry of REGISTRY) {
    assert.ok(icons.has(entry.icon), `${entry.id}: icon ${entry.icon} is in Icons.jsx`);
    assert.ok(zh.has(entry.title), `${entry.id}: "${entry.title}" has Chinese text in public/js/i18n-zh-ui.js`);
    const short = entry.nav && entry.nav.short;
    if (short) assert.ok(zh.has(short) || read('public/js/i18n-zh-server.js').includes(`"${short}": `), `${entry.id}: the short label "${short}" has Chinese text`);
    assert.ok(zh.has(entry.summary), `${entry.id}: "${entry.summary}" has Chinese text in public/js/i18n-zh-ui.js`);
  }
});

// Every place that draws a registry icon with `<Icon name={...icon}>` can draw every icon of the entries it shows: an icon that only mail-icons.mjs adds to DRAWN (the Mail
// app's envelope) counts only where that file imports it (a chunk that does not load it draws an empty square: the Mail tile of the search and command bar once did).
test('every registry icon resolves to a drawn icon in each place the page draws it', async () => {
  const { REGISTRY } = await registry();
  const base = new Set();
  const source = read('scripts/h5-shell/Icons.jsx');
  const block = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
  for (const [open, close] of [['export const PATHS = {', '\n};'], ['export const DRAWN = {', '\n};']]) for (const match of block(open, close).matchAll(/^ {2}([A-Za-z0-9]+):/gm)) base.add(match[1]);
  for (const match of source.matchAll(/^PATHS\.([A-Za-z0-9]+) =/gm)) base.add(match[1]);
  const mail = new Set([...read('scripts/h5-shell/mail-icons.mjs').matchAll(/^ {2}([A-Za-z0-9]+):/gm)].map(match => match[1]));
  const places = {
    'CommandBar.jsx (the tiles and results of the search and command bar)': ['scripts/h5-shell/CommandBar.jsx', REGISTRY.filter(entry => entry.kind === 'app' && entry.platforms.includes('web'))],
    'CatalogueList.jsx (Apps and plugins)': ['scripts/h5-shell/CatalogueList.jsx', REGISTRY.filter(entry => entry.kind === 'app' && entry.platforms.includes('web'))],
    'BottomNav.jsx (the bar)': ['scripts/h5-shell/BottomNav.jsx', REGISTRY.filter(entry => entry.nav && entry.platforms.includes('web'))],
    'NavRail.jsx (the rail)': ['scripts/h5-shell/NavRail.jsx', REGISTRY.filter(entry => entry.nav && entry.platforms.includes('web'))],
  };
  for (const [place, [file, entries]] of Object.entries(places)) {
    const text = read(file);
    assert.match(text, /<Icon [^>]*name=\{[^}]*icon/, `${place} draws registry icons`);
    const known = new Set([...base, ...(/import '\.\/mail-icons\.mjs'/.test(text) ? mail : [])]);
    for (const entry of entries) assert.ok(known.has(entry.icon), `${place}: the icon "${entry.icon}" of ${entry.id} is drawn there (import './mail-icons.mjs' for the Mail icons)`);
  }
});

test('settings, tcli groups, usage surfaces and test areas of the entries exist', async () => {
  const { REGISTRY } = await registry();
  const { PARTS } = await import('../scripts/h5-shell/settings-tabs.mjs');
  const { groupInfo } = await import('../scripts/h5-shell/settings-target.mjs');
  const { SURFACES } = await import('../scripts/h5-shell/usage-beats.mjs');
  const { FEATURES } = await import('../scripts/h5-shell/plugin-catalog.mjs');
  const manifest = require('../scripts/test-manifest.js');
  const areas = new Set(manifest.areas.map(area => area.name));
  const tcli = new Set([...read('scripts/tcli.js').matchAll(/^GROUPS\.([a-z]+) =/gm)].map(match => match[1]));
  tcli.add('oss');
  for (const entry of REGISTRY) {
    const { group, page, parts, device } = entry.settings;
    if (group) assert.ok(groupInfo(group), `${entry.id}: Settings group ${group}`);
    for (const part of [...parts, ...device]) {
      assert.ok(Object.hasOwn(PARTS, part), `${entry.id}: part ${part} is in PARTS`);
      assert.equal(PARTS[part][0], group, `${entry.id}: part ${part} is in the group ${group}`);
    }
    // The parts of an app are drawn in its own page of the Settings home (`app:<id>`), T-Attention's in its page (`feature:attention`); a core entry's parts, if any, in a group.
    if (entry.kind === 'app') {
      for (const part of [...parts, ...device]) assert.equal(PARTS[part][2], `app:${entry.id}`, `${entry.id}: part ${part} is drawn in the page of the app`);
      assert.equal(page, parts.length || device.length ? `app:${entry.id}` : null, `${entry.id}: the page of an app that has settings`);
    } else if (page) {
      const feature = FEATURES.find(item => item.id === page);
      assert.ok(feature, `${entry.id}: ${page} is a feature page`);
      assert.deepEqual([parts, device], [feature.settings.filter(part => parts.includes(part)), feature.device], `${entry.id}: its parts are the feature page's`);
      assert.ok(entry.aliases.settings.includes(page), `${entry.id}: ${page} is an alias of openSettings`);
      for (const part of [...parts, ...device]) assert.equal(PARTS[part][2], page, `${entry.id}: part ${part} is drawn in ${page}`);
    }
    if (entry.tcli) assert.ok(tcli.has(entry.tcli), `${entry.id}: tcli group ${entry.tcli}`);
    if (entry.surface) assert.ok(SURFACES.includes(entry.surface), `${entry.id}: usage surface ${entry.surface}`);
    if (entry.test) assert.ok(areas.has(entry.test), `${entry.id}: test area ${entry.test}`);
  }
});

test('the deep links and old ids of today resolve to their entries', async () => {
  const { appById, findApp, appForSettings, appForLink } = await registry();
  assert.equal(appById('maps').title, 'Mind maps');
  assert.equal(appById('mindmaps'), null, 'appById is exact');
  assert.equal(findApp('mindmaps').id, 'maps');
  assert.equal(findApp('prototypes').id, 'protos');
  assert.equal(findApp('learn').id, 'learn');
  assert.equal(findApp('nothing'), null);
  assert.equal(findApp(''), null);
  assert.equal(findApp(null), null);
  for (const [param, id] of [['learn', 'learn'], ['proto', 'protos'], ['mail', 'mail'], ['settings', 'settings'], ['openAttention', 'attention'], ['openTerminal', 'sessions']]) {
    assert.equal(appForLink(param).id, id, `?${param}= opens ${id}`);
  }
  assert.equal(appForLink('screen'), null);
  for (const [id, app] of [['feature:learn', 'learn'], ['plugin:feature:learn', 'learn'], ['feature:browser', 'browser'], ['feature:attention', 'attention'], ['feature:mail', 'mail'], ['plugin:feature:mail', 'mail']]) {
    assert.equal(appForSettings(id).id, app, `${id} opens the page of ${app}`);
  }
  assert.equal(appForSettings('claude'), null);
  assert.equal(appForSettings(undefined), null);
});

test('the Android-only apps have icons of their own: a note for T-Music and a ball for the Floating ball (self-drawn, drawn on the 24 grid)', async () => {
  const { appById } = await registry();
  assert.deepEqual(['music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb', 'bluetooth-battery'].map(id => appById(id).icon), ['musicNote', 'shield', 'closeCircle', 'floatBall', 'desktop', 'bluetooth']);
  const icons = read('scripts/h5-shell/Icons.jsx');
  const drawn = icons.slice(icons.indexOf('export const DRAWN'));
  assert.match(drawn, /\n  musicNote: '/);
  assert.match(drawn, /\n  floatBall: '/);
  assert.match(read('docs/design/page-ui-icons.md'), /`musicNote`[\s\S]*`floatBall`/, 'both are in the mapping table of "UI icons"');
});

test('platforms: a list for a platform, and Android-only entries never reach the page navigation', async () => {
  const { REGISTRY, appsFor, navigation, navItem } = await registry();
  const android = REGISTRY.filter(entry => !entry.platforms.includes('web'));
  assert.deepEqual(android.map(entry => entry.id), ['music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb', 'bluetooth-battery']);
  assert.deepEqual(appsFor('android').map(entry => entry.id), ['mesh', 'clipboard', 'music', 'vpn', 'skip-ads', 'floating-ball', 'remote-adb', 'bluetooth-battery'], 'mesh and clipboard are page apps that also have a native screen for the phone');
  assert.ok(appsFor('web').every(entry => entry.platforms.includes('web')));
  assert.equal(appsFor('web').length + android.length, REGISTRY.length);
  assert.deepEqual(appsFor('ios'), []);
  const shown = ['rail', 'rail-bottom', 'bar'].flatMap(place => navigation(place).map(entry => entry.id));
  for (const entry of android) {
    assert.equal(entry.nav, null, `${entry.id} has no place in the navigation`);
    assert.ok(!shown.includes(entry.id), `${entry.id} is in no list of the page`);
  }
  for (const entry of REGISTRY.filter(item => item.screen === 'none')) assert.ok(!shown.includes(entry.id), `${entry.id} has no screen yet, so it is in no list`);
  assert.ok(!shown.includes('mail'), 'an app is in no fixed list: only while it is pinned (step 6)');
  assert.deepEqual(navigation('rail').map(entry => entry.id), ['sessions', 'attention'], 'the rail holds the core; the apps are pinned');
  assert.deepEqual(navigation('rail-bottom').map(entry => entry.id), ['settings']);
  assert.deepEqual(navigation('bar').map(entry => entry.id), ['sessions', 'attention', 'settings']);
  assert.deepEqual(navItem(navigation('rail')[1], 'rail'), { view: 'attention', id: 'h5-nav-attention', icon: 'attention', label: 'Attention', toggle: true });
  assert.deepEqual(navItem(navigation('bar')[1], 'bar'), { view: 'attention', id: 'h5-attention', icon: 'attention', label: 'Attention' });
});

test('pinning and turning off: only apps with a page of their own can be pinned, core can do neither', async () => {
  const { REGISTRY } = await registry();
  for (const entry of REGISTRY) {
    if (entry.kind === 'core') assert.deepEqual([entry.pinnable, entry.canDisable, entry.default], [false, false, 'on'], entry.id);
    if (entry.pinnable) assert.ok(entry.kind === 'app' && entry.screen !== 'none' && entry.screen !== 'native', `${entry.id}: a pinned app opens a screen of the page`);
  }
});

test('the rail and the phone bar: the core, the apps that are on, the pins first; the bar has the first pin and Apps', async () => {
  const { RAIL_DESTINATIONS, railDestinations, SETTINGS_DESTINATION, phoneDestinations, pinnedItems, BAR_PINS, BAR_APPS_ITEM } = await navModel();
  const { APPS, appIdsFor } = await registry();
  assert.deepEqual(RAIL_DESTINATIONS, CORE_RAIL);
  assert.equal(BAR_PINS, 1);
  // Every app with a screen of its own on the page is on the rail while it is on, by itself; nothing else is, and no code adds a destination.
  const withScreen = APPS.filter(entry => entry.platforms.includes('web') && entry.screen !== 'none').map(entry => entry.id);
  assert.deepEqual(appIdsFor('rail'), withScreen);
  assert.deepEqual(railDestinations({ on: APPS.map(entry => entry.id) }).slice(CORE_RAIL.length).map(item => item.view), withScreen);
  assert.deepEqual(railDestinations({ on: [] }), CORE_RAIL);
  assert.deepEqual(railDestinations({ on: ['maps', 'mail'], pins: ['mail'] }).slice(CORE_RAIL.length), [PINNED_RAIL.mail, { view: 'maps', id: 'h5-nav-maps', icon: 'mindmap', label: 'Mind maps' }]);
  assert.deepEqual(SETTINGS_DESTINATION, { view: 'settings', id: 'h5-bnav-settings', icon: 'setting', label: 'Settings' });
  const apps = { ...BAR_APPS_ITEM, toggle: false };
  assert.deepEqual(phoneDestinations(), [...CORE_PHONE, apps, SETTINGS_PHONE], 'nothing pinned: four items');
  assert.deepEqual(phoneDestinations(['learn']), [...CORE_PHONE, PINNED_PHONE.learn, apps, SETTINGS_PHONE], 'the pinned app sits between Attention and Apps');
  assert.deepEqual(phoneDestinations(['protos', 'maps']), [...CORE_PHONE, PINNED_PHONE.protos, apps, SETTINGS_PHONE], 'the bar has one place: the first pin');
  assert.deepEqual(phoneDestinations(['mail']), [...CORE_PHONE, PINNED_PHONE.mail, apps, SETTINGS_PHONE]);
  // Ids that are no pinnable app of the page (an unknown app of a newer engine, a core entry, an Android-only app, an app with no screen) are left out; one id counts once.
  assert.deepEqual(pinnedItems(['nope', 'settings', 'music', 'browser', 'maps', 'maps', 'learn'], 'rail').map(item => item.view), ['maps', 'learn']);
  assert.deepEqual(pinnedItems(['nope', 'music', 'maps', 'learn'], 'bar', 1).map(item => item.view), ['maps']);
  assert.deepEqual(pinnedItems(undefined, 'bar', 1), []);
  // A title that does not fit under an icon has a short label; the whole title stays the item's name.
  const network = railDestinations({ on: ['mesh'] }).at(-1);
  assert.deepEqual([network.label, network.name], ['Network', 'Private network']);
});

test('an app has an item exactly when it can be pinned, and a core entry always has one', async () => {
  const { REGISTRY, validateEntry } = await registry();
  for (const entry of REGISTRY) {
    if (entry.kind === 'app') assert.equal(Boolean(entry.nav), entry.pinnable, `${entry.id}: nav (the item it shows while pinned) and pinnable go together`);
  }
  const mail = REGISTRY.find(entry => entry.id === 'mail');
  assert.deepEqual(validateEntry({ ...mail, pinnable: false }), ['mail: an app with an item in the bar and the rail is pinnable']);
  assert.deepEqual(validateEntry({ ...mail, nav: null }), ['mail: a pinnable app has the item it shows when pinned (nav)']);
});

test('apps-screens.jsx names a lazy screen of lazy-screens.jsx for each lazy entry, and appScreen finds it', async () => {
  const { REGISTRY } = await registry();
  const source = read('scripts/h5-shell/apps-screens.jsx');
  const lazyNames = new Set([...read('scripts/h5-shell/lazy-screens.jsx').matchAll(/^export const (\w+) = screen\(/gm)].map(match => match[1]));
  const imported = [...source.matchAll(/import \{([^}]+)\} from '\.\/lazy-screens\.jsx'/g)].flatMap(match => match[1].split(',').map(name => name.trim()).filter(Boolean));
  assert.ok(imported.length > 0 && imported.every(name => lazyNames.has(name)), `every import exists in lazy-screens.jsx: ${imported}`);
  const mapped = Object.fromEntries([...source.slice(source.indexOf('export const APP_SCREENS')).split('};')[0].matchAll(/^\s+'?([\w-]+)'?: (\w+),/gm)].map(match => [match[1], match[2]]));
  const lazyEntries = REGISTRY.filter(entry => entry.screen === 'lazy');
  assert.deepEqual(Object.keys(mapped).sort(), lazyEntries.map(entry => entry.page).sort(), 'one screen for each lazy entry, none for another');
  for (const name of Object.values(mapped)) assert.ok(imported.includes(name), `${name} is imported`);
  // Run the module: its screens are replaced by markers, so the lookup itself is tested without the page.
  const esbuild = require('esbuild');
  const built = await esbuild.build({
    entryPoints: [path.join(SHELL, 'apps-screens.jsx')], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
    plugins: [{ name: 'stub-lazy-screens', setup(build) {
      build.onResolve({ filter: /lazy-screens\.jsx$/ }, () => ({ path: 'lazy-screens', namespace: 'stub' }));
      build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: [...lazyNames].map(name => `export const ${name} = { screen: ${JSON.stringify(name)} };`).join('\n'), loader: 'js' }));
    } }],
  });
  const sandbox = { module: { exports: {} } };
  sandbox.exports = sandbox.module.exports;
  vm.runInNewContext(built.outputFiles[0].text, sandbox);
  const { APP_SCREENS, appScreen } = sandbox.module.exports;
  assert.deepEqual(Object.keys(APP_SCREENS).sort(), lazyEntries.map(entry => entry.page).sort());
  assert.equal(appScreen('learn').screen, 'LearnScreen');
  assert.equal(appScreen('prototypes').screen, 'PrototypesScreen', 'an older id works');
  assert.equal(appScreen(REGISTRY.find(entry => entry.id === 'mail')).screen, 'MailScreen', 'the entry itself works');
  assert.equal(appScreen('settings').screen, 'SettingsDrawer');
  assert.equal(appScreen('attention').screen, 'AttentionPanel');
  for (const id of ['sessions', 'maps', 'browser', 'music', 'nothing']) assert.equal(appScreen(id), null, `${id} has no lazy screen`);
  assert.equal(appScreen(null), null);
});

test('this file of the design document lists the same ids as the registry', async () => {
  const { REGISTRY } = await registry();
  const doc = read('docs/design/apps-built-steps-1-5.md');
  const section = doc.slice(doc.indexOf('### Built in step 1'), doc.indexOf('### Built in step 2'));
  assert.ok(section.length > 100, 'the step 1 section is there');
  for (const entry of REGISTRY) assert.ok(section.includes(`\`${entry.id}\``), `${entry.id} is in the table of the registry's entries`);
});

// Step 2 of "Migration": one open app. The store holds `app = { id, target }`; no app has a flag of its own again.
test('the store has no open flag for an app: only state.app and the flags of the core screens', () => {
  const source = read('scripts/h5-shell/store.mjs');
  const initial = source.slice(source.indexOf('export const initialState'));
  const flags = [...initial.matchAll(/^ {2}([a-zA-Z]+Open):/gm)].map(match => match[1]).sort();
  // needsOpen is the Needs you sheet: a core sheet of the page (NeedsSheet.jsx), not an app.
  assert.deepEqual(flags, ['needsOpen', 'newTaskOpen', 'settingsOpen', 'tasksOpen'], 'a new app adds no `<name>Open` flag (learnOpen, protoOpen, mindmapOpen and mailOpen are state.app)');
  assert.match(initial, /^ {2}app: null,/m);
  assert.doesNotMatch(initial, /^ {2}(learn|proto|mail)Target:/m, 'the target of an app is state.app.target');
  const h5 = read('public/js/h5.js');
  assert.doesNotMatch(h5, /\b(learnOpen|protoOpen|mindmapOpen|mailOpen|learnTarget|protoTarget|mailTarget)\b/, 'h5.js opens and closes apps through ui.openApp / ui.closeApp');
});

test('every app that opens over the page is found by its id through appScreen, and the wrappers use openApp', async () => {
  const { appById } = await registry();
  const app = read('scripts/h5-shell/App.jsx');
  const ids = [...app.matchAll(/\{ id: '([a-z-]+)', keys: \[/g)].map(match => match[1]);
  assert.deepEqual(ids, ['learn', 'protos', 'mail', 'usage-time', 'memories', 'engine-proxy', 'mesh', 'clipboard', 'editor']);
  for (const id of ids) assert.equal(appById(id).screen, 'lazy', `${id} has a lazy screen`);
  const h5 = read('public/js/h5.js');
  for (const [action, id] of [['openLearn', 'learn'], ['openPrototypes', 'protos'], ['openMail', 'mail'], ['openUsageTime', 'usage-time'], ['openMemories', 'memories'], ['openEngineProxy', 'engine-proxy'], ['openMesh', 'mesh'], ['openClipboard', 'clipboard'], ['openEditor', 'editor']]) {
    const body = h5.slice(h5.indexOf(`ui.actions.${action} =`), h5.indexOf('};', h5.indexOf(`ui.actions.${action} =`)));
    assert.ok(body.includes(`openApp('${id}'`), `${action} opens the app '${id}'`);
  }
  assert.ok(h5.includes("openApp('maps')"), 'the mind maps open the app maps');
});

// Step 9 of "Migration": Usage time and Memories are apps with a screen, Browser extension is the one app that is its settings page only, and the usage surfaces come from the registry.
test('Usage time and Memories have a screen of their own and a surface; Browser extension is the one settings-only app', async () => {
  const { REGISTRY, appById } = await registry();
  assert.deepEqual(REGISTRY.filter(entry => entry.screen === 'none').map(entry => entry.id), ['browser'], 'only Browser extension has no screen');
  for (const [id, page, surface] of [['usage-time', 'usage-time', 'usage-time'], ['memories', 'memories', 'memories']]) {
    const entry = appById(id);
    assert.deepEqual([entry.screen, entry.page, entry.surface, entry.pinnable, entry.canDisable, entry.nav], ['lazy', page, surface, true, true, { rail: 'top', bar: true, railId: `h5-nav-${id}`, barId: `h5-bnav-${id}`, ...(entry.nav.short ? { short: entry.nav.short } : {}) }], `${id}: pinnable, so an item of the bar and the rail like Mail's`);
    assert.equal(entry.settings.page, `app:${id}`, `${id}: its header's settings action opens its page`);
  }
  assert.deepEqual(appById('browser').settings.parts, ['browser-skill', 'browser-workflows', 'browser-sites', 'browser-app', 'browser-app-default', 'browser-app-profile'], 'one Browser entry for both backends: the app adds three parts, no new group');
  assert.deepEqual(appById('browser').settings.device, ['browser-ext']);
  assert.deepEqual([appById('browser').screen, appById('browser').pinnable, appById('browser').settings.page], ['none', false, 'app:browser']);
  const { findApp } = await registry();
  assert.equal(findApp('browser').id, 'browser');
  // Every door of an app with a page is named once in command-index.mjs and in the store's close actions.
  const { APP_DOORS, APP_CLOSERS } = await import('../scripts/h5-shell/command-index.mjs');
  const { APP_CLOSE_ACTIONS } = await import('../scripts/h5-shell/store.mjs');
  const withScreen = REGISTRY.filter(entry => entry.kind === 'app' && entry.platforms.includes('web') && entry.screen !== 'none').map(entry => entry.id).sort();
  assert.deepEqual(Object.keys(APP_DOORS).sort(), withScreen, 'a door for each app with a screen of the page');
  assert.deepEqual(Object.keys(APP_CLOSERS).sort(), withScreen);
  assert.deepEqual(Object.keys(APP_CLOSE_ACTIONS).sort(), withScreen);
});

// "The gate for new features" answered for Engine proxy (docs/design/apps-and-navigation.md): an app, no pinned place by code, its settings on its own page, off until turned on.
test('Engine proxy: an app of the page, off by default, pinnable by the person, its one part in its own page, no tcli group', async () => {
  const { appById, REGISTRY } = await registry();
  const entry = appById('engine-proxy');
  assert.deepEqual([entry.kind, entry.screen, entry.page, entry.platforms, entry.default, entry.pinnable, entry.canDisable], ['app', 'lazy', 'engine-proxy', ['web'], 'off', true, true]);
  assert.deepEqual([entry.tcli, entry.surface, entry.test], [null, null, 'engine-proxy'], 'no tcli group; no page-time surface; its own test area');
  assert.deepEqual(entry.settings, { group: 'app:engine-proxy', page: 'app:engine-proxy', parts: ['engine-proxy'], device: [] });
  assert.equal(REGISTRY.filter(item => item.platforms.includes('web') && !['engine-proxy', 'mesh', 'clipboard'].includes(item.id)).every(item => item.default === 'on'), true, 'the other apps of the page stay on by default');
  const { RAIL_DESTINATIONS, phoneDestinations } = await navModel();
  assert.equal(RAIL_DESTINATIONS.some(item => item.view === 'engine-proxy'), false, 'the rail gains no destination by code');
  assert.equal(phoneDestinations([]).some(item => item.view === 'engine-proxy'), false, 'nor the bar');
  const { PARTS } = await import('../scripts/h5-shell/settings-tabs.mjs');
  assert.deepEqual(PARTS['engine-proxy'], ['app:engine-proxy', 'all', 'app:engine-proxy']);
  assert.match(read('docs/design/apps-and-navigation.md'), /### Engine proxy/, 'the answers are in the design document');
});

test('the usage surfaces come from the registry, in the page and on the server, with no list of their own', async () => {
  const { REGISTRY, SURFACES } = await registry();
  const beats = await import('../scripts/h5-shell/usage-beats.mjs');
  const server = require('../services/usage-time.js');
  const expected = [...new Set(REGISTRY.map(entry => entry.surface).filter(Boolean)), 'other'];
  assert.deepEqual([...SURFACES], expected);
  assert.deepEqual([...beats.SURFACES], expected, 'the page counts every surface of the registry');
  assert.deepEqual([...server.SURFACES], expected, 'the server accepts every surface of the registry');
  // Stored data keeps its names: the surfaces of before are all still there.
  for (const name of ['sessions', 'learn', 'mindmaps', 'attention', 'settings', 'other']) assert.ok(expected.includes(name), name);
  // No file keeps a list of its own.
  for (const file of ['scripts/h5-shell/usage-beats.mjs', 'services/usage-time.js']) {
    assert.doesNotMatch(read(file), /\[\s*'sessions',\s*'learn'|'mindmaps',\s*'attention'/, `${file} holds no list of surfaces`);
  }
  // Each app that has a surface and a screen of the page is the surface of that screen while it is open; a new app needs only its `surface`.
  for (const entry of REGISTRY.filter(item => item.kind === 'app' && item.surface && item.platforms.includes('web') && item.screen === 'lazy')) {
    assert.equal(beats.surfaceOf({ app: { id: entry.id, target: null } }), entry.surface, `${entry.id}: the open app is counted as its surface`);
  }
});

// Step 11, "The gate for new features" (docs/design/apps-and-navigation.md, and the rule in AGENTS.md): a feature does not add itself to the page outside the registry.
test('the gate: no app has a Settings group, a place on the bar or a screen outside the registry', async () => {
  const { REGISTRY } = await registry();
  const { RAIL_DESTINATIONS, phoneDestinations } = await navModel();
  const apps = REGISTRY.filter(entry => entry.kind === 'app');
  const coreIds = REGISTRY.filter(entry => entry.kind === 'core').map(entry => entry.id);
  // Question 2: no pinned place by code. The fixed lists hold the core only; the apps come from the person's pins.
  assert.deepEqual(RAIL_DESTINATIONS.map(item => item.view).sort(), coreIds.filter(id => id !== 'settings').sort());
  // The one item that is no entry is the bar's Apps button (the owner's decision, 2026-12-22); the rail draws the same button apart from its destinations.
  assert.deepEqual(phoneDestinations([]).map(item => item.view).sort(), ['apps', 'attention', 'sessions', 'settings']);
  for (const entry of apps) assert.equal(entry.default === 'on' || entry.default === 'off', true, `${entry.id} says whether it is on or off by default`);
  // Question 3: the settings of an app are its own page (`app:<id>`), never a Settings group of the home.
  const { GROUPS } = await import('../scripts/h5-shell/settings-groups.mjs');
  const groupIds = new Set(GROUPS.map(group => group.id));
  for (const entry of apps) {
    assert.equal(groupIds.has(entry.id), false, `${entry.id} has no group of its own in the Settings home`);
    if (entry.settings.parts.length || entry.settings.device.length) assert.equal(entry.settings.page, `app:${entry.id}`, `${entry.id}: its settings are its own page`);
  }
  // Question 1: a screen file of the page (`screen-*.jsx`) is an app's, or one of the page's own sheets and dialogs named here: a new one is classified on purpose.
  const appChunks = new Set(REGISTRY.filter(entry => entry.screen === 'lazy').map(entry => entry.page));
  const lazy = read('scripts/h5-shell/lazy-screens.jsx');
  const appFiles = new Set([...lazy.matchAll(/^export const (\w+) = screen\(\(\) => import\('\.\/(screen-[\w-]+\.jsx)'\)/gm)]
    .filter(match => ['LearnScreen', 'PrototypesScreen', 'MailScreen', 'UsageTimeScreen', 'MemoriesScreen', 'EngineProxyScreen', 'MeshScreen', 'ClipboardScreen', 'AttentionPanel', 'SettingsDrawer', 'EditorScreen'].includes(match[1])).map(match => match[2]));
  assert.ok(appChunks.size >= 8 && appFiles.size === 11, `the screen files of the registry's lazy entries are found: ${[...appFiles]}`);
  const OF_THE_PAGE = ['screen-all-apps.jsx', 'screen-command.jsx', 'screen-design.jsx', 'screen-dialogs.jsx', 'screen-files.jsx', 'screen-learn-listen.jsx', 'screen-mouse-ball.jsx',
    'screen-name-ask.jsx', 'screen-needs.jsx', 'screen-recent.jsx', 'screen-restart.jsx', 'screen-skew.jsx', 'screen-start-command.jsx', 'screen-switcher.jsx', 'screen-task-dialog.jsx', 'screen-update.jsx', 'screen-updated.jsx',
    'screen-view-switch.jsx', 'screen-workflow-run.jsx'];
  const files = fs.readdirSync(SHELL).filter(name => /^screen-.*\.jsx$/.test(name));
  const unnamed = files.filter(name => !appFiles.has(name) && !OF_THE_PAGE.includes(name));
  assert.deepEqual(unnamed, [], 'a new screen file is an entry of the registry (a lazy `page`) or, with the user\'s decision, one of the page\'s own sheets and dialogs listed here');
  assert.deepEqual(OF_THE_PAGE.filter(name => !files.includes(name)), [], 'the list names no file that is gone');
  assert.match(read('AGENTS.md'), /The gate for new features/, 'the rule is in AGENTS.md');
  assert.match(read('docs/design/apps-and-navigation.md'), /## The gate for new features/);
});

test('the layers: Settings, Mind maps, Prototypes and Learn have `presentation: layer`, nothing else does, and a layer is no new kind of destination', async () => {
  const { REGISTRY, LAYERS, isLayer, presentationOf, validateEntry } = await registry();
  assert.deepEqual(REGISTRY.filter(entry => entry.presentation === 'layer').map(entry => entry.id).sort(), ['editor', 'learn', 'maps', 'protos', 'settings']);
  assert.deepEqual(LAYERS.map(entry => entry.id).sort(), ['editor', 'learn', 'maps', 'protos', 'settings']);
  assert.equal(isLayer('settings'), true);
  assert.equal(isLayer('mail'), false);
  assert.equal(presentationOf(REGISTRY.find(entry => entry.id === 'attention')), 'page', 'Attention stays a page');
  assert.equal(presentationOf(REGISTRY.find(entry => entry.id === 'sessions')), 'page');
  // A layer has a screen of the page, and the field is checked.
  const sample = REGISTRY.find(entry => entry.id === 'learn');
  assert.deepEqual(validateEntry({ ...sample, presentation: 'sheet' }).filter(text => /presentation/.test(text)).length, 1);
  assert.deepEqual(validateEntry({ ...sample, screen: 'none', page: null, nav: null, pinnable: false }).filter(text => /layer has a screen/.test(text)).length, 1);
  // The pins and the Settings groups did not change: the layer is a way an app is shown.
  const { phoneDestinations } = await navModel();
  assert.deepEqual(phoneDestinations([]).map(item => item.view), ['sessions', 'attention', 'apps', 'settings']);
});

// The label under an icon and the title of an app's panel are one name (the registry's): the label is the title or a word of it, and in Chinese the same
// words, so a panel is never called by another word than the item that opened it. (T-Attention is a product name: its item says "Attention", a core entry.)
test('the rail label and the panel title of each app come from the same registry name', async () => {
  const { REGISTRY } = await registry();
  const sandbox = { TALocalKeys: { get: () => 'zh', set() {} } };
  sandbox.window = sandbox;
  const vm = require('node:vm');
  vm.createContext(sandbox);
  for (const file of ['i18n.js', 'i18n-zh-ui.js', 'i18n-zh-server.js', 'i18n-zh-extra.js']) vm.runInContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'js', file), 'utf8'), sandbox);
  const zh = new Proxy({}, { get: (all, text) => { const found = sandbox.I18n.t(text); return found === text ? '' : found; } });
  // "Network" is also the name of a group of the environment check, so its Chinese is the word inside the title's.
  const PART_ONLY = new Set(['mesh']);
  for (const entry of REGISTRY) {
    if (entry.kind !== 'app' || !entry.nav) continue;
    const label = entry.nav.short || entry.title;
    assert.ok(entry.title.toLowerCase().split(' ').includes(label.toLowerCase()) || label === entry.title, `${entry.id}: ${label} is the title ${entry.title} or a word of it`);
    assert.ok(zh[entry.title] && zh[label], `${entry.id}: both names are in the Chinese dictionaries`);
    if (PART_ONLY.has(entry.id)) assert.ok(zh[entry.title].includes(zh[label]), `${entry.id}: ${zh[label]} is part of ${zh[entry.title]}`);
    else assert.equal(zh[label], zh[entry.title], `${entry.id}: the label and the title are the same word in Chinese`);
  }
});
