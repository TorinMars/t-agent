// The model behind the tabs at the top of the settings sheet (scripts/h5-shell/settings-tabs.mjs): which part is in which tab, which group has anything
// in a tab, the tab a part opened from code needs, the tab entries, the remembered choice and when a scope pill says nothing new. The real sheet is
// scripts/test-h5-settings-tabs-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', file)).href);
const DEVICES = [
  { id: 7, name: 'K01', online: true, supported: true },
  { id: 9, name: 'Old Mac', online: true, supported: false },
  { id: 11, name: 'Away', online: false, supported: null },
  { id: 12, name: 'Sleeping', online: false, supported: true },
];

test('every part is in a group of the Settings home; the groups with the tab row hold both kinds, the others one', async () => {
  const { PARTS, groupHasTabs, groupScopes, partShown, groupHolds } = await load('settings-tabs.mjs');
  const { GROUPS, groupInfo } = await load('settings-target.mjs');
  const { REGISTRY } = await import(pathToFileURL(path.join(__dirname, '..', 'lib', 'apps-registry.mjs')).href);
  for (const [id, [group, scope]] of Object.entries(PARTS)) {
    const info = groupInfo(group);
    assert.ok(info, `${id}: its group ${group} is a page of the home`);
    assert.ok(['shared', 'device', 'telegram', 'all'].includes(scope), `${id}: ${scope}`);
    // A page without the tab row says which kind it holds: its parts are of that kind (or `all`, drawn whatever the tab).
    if (!info.tabs && group !== 'plugins') assert.ok(scope === 'all' || (info.kind === 'shared' ? ['shared', 'telegram'] : ['device']).includes(scope), `${id} (${scope}) in ${group}, a ${info.kind} page`);
  }
  for (const group of GROUPS.filter(item => item.type === 'group')) assert.ok(Object.values(PARTS).some(([of]) => of === group.id), `${group.id} has a part`);
  // The groups that draw the tab row are those that have parts of both kinds: Engines, Account and security, Plugins and market, Connection details.
  assert.deepEqual(GROUPS.filter(group => group.tabs).map(group => group.id), ['engines', 'account-security', 'plugins', 'connection-details']);
  for (const group of GROUPS.filter(item => item.tabs)) assert.equal(groupHasTabs(group.id), true, group.id);
  assert.equal(groupHasTabs('keys-storage'), false);
  assert.equal(groupHasTabs('app:learn'), false);
  assert.deepEqual([...groupScopes('engines')].sort(), ['device', 'shared']);
  // Every app's parts are in its own page `app:<id>`.
  for (const entry of REGISTRY.filter(item => item.kind === 'app')) for (const part of [...entry.settings.parts, ...entry.settings.device]) assert.equal(PARTS[part][0], `app:${entry.id}`, part);
  const inTab = (group, scope) => Object.keys(PARTS).filter(id => PARTS[id][0] === group && partShown(id, scope));
  assert.deepEqual(inTab('engines', 'shared'), ['main-engine', 'settings-sync']);
  assert.deepEqual(inTab('engines', 'device'), ['engine-name', 'link', 'peer-fs', 'engine-exec', 'sign-in', 'device-info', 'task-list-devices', 'workdir', 'claude-code', 'claude-chat-limit']);
  assert.deepEqual(inTab('account-security', 'shared'), ['access-alerts', 'linked-answers']);
  assert.deepEqual(inTab('plugins', 'shared'), ['plugin-market', 'telegram', 'widget-language', 'widget-enabled', 'listeners']);
  assert.deepEqual(inTab('plugins', 'device'), ['device-plugins']);
  assert.equal(Object.keys(PARTS).filter(id => partShown(id, null)).length, Object.keys(PARTS).length, 'without tabs every part is drawn');
  assert.equal(partShown('something-new', 'shared'), true, 'an unknown part is never lost');
  // A tab with nothing of a group says so: the group has no part of that kind.
  assert.equal(groupHolds('engines', 'shared'), true);
  assert.equal(groupHolds('account-security', 'shared'), true);
  assert.equal(groupHolds('connection-details', 'shared'), false);
  assert.equal(groupHolds('connection-details', 'device'), true);
  assert.equal(groupHolds('connection-details', null), true);
});

test('opening a part from code moves to the tab that holds it, only in a page that has the tab row', async () => {
  const { tabForTarget, PARTS } = await load('settings-tabs.mjs');
  const { settingsTarget } = await load('settings-target.mjs');
  for (const id of Object.keys(PARTS)) {
    const target = settingsTarget(id);
    assert.ok(target.section === '' || Object.hasOwn(PARTS, target.section), `${id} has a part or opens a group`);
    assert.ok(tabForTarget(target, 'local'), id);
  }
  const at = (id, current) => tabForTarget(settingsTarget(id), current);
  assert.equal(at('workdir', 'shared'), 'local');
  assert.equal(at('workdir', '7'), 'local', 'a per-device part opens on this device, whichever device was shown');
  assert.equal(at('main-engine', 'local'), 'shared');
  assert.equal(at('service-links', 'shared'), 'local');
  assert.equal(at('access-alerts', '7'), 'shared');
  assert.equal(at('access-devices', 'shared'), 'local', 'the access log is this device\'s own');
  assert.equal(at('device-plugins', 'shared'), 'local', 'Plugins on this device is in the device tab');
  assert.equal(at('plugin-market', '7'), 'shared');
  assert.equal(at('devices', '7'), '7', 'the Engines group stays on the chosen device');
  assert.equal(at('devices', 'shared'), 'shared', 'and on Shared');
  assert.equal(at('account', 'shared'), 'shared', 'Account and security holds a shared part');
  assert.equal(at('connection-details', 'shared'), 'local', 'Connection details has only per-device parts');
  assert.equal(at('remote', 'shared'), 'local');
  // A page without the tab row (and the page of an app) never moves the tab: it has none to move.
  for (const id of ['oss', 'translate', 'voice-translate', 'attention', 'browser-ext', 'learn-settings', 'plugin:word-count', 'telegram', 'listeners', 'usage-record', 'environment', 'version-info', 'mac-app', 'apps-manage']) {
    for (const current of ['shared', 'local', '7']) assert.equal(at(id, current), current, `${id} from ${current}`);
  }
  assert.equal(at('workdir', null), null, 'without tabs nothing moves');
  assert.equal(tabForTarget(null, 'local'), 'local');
});

test('the remembered tab is kept while it means something, else Shared; a device that went away is forgotten', async () => {
  const { resolveTab } = await load('settings-tabs.mjs');
  assert.deepEqual(resolveTab(null, DEVICES), { tab: 'shared', forget: false }, 'Shared by default');
  assert.deepEqual(resolveTab('shared', DEVICES), { tab: 'shared', forget: false });
  assert.deepEqual(resolveTab('local', DEVICES), { tab: 'local', forget: false });
  assert.deepEqual(resolveTab('7', DEVICES), { tab: '7', forget: false });
  assert.deepEqual(resolveTab('12', DEVICES), { tab: '12', forget: false }, 'offline but with the feature: can be chosen');
  assert.deepEqual(resolveTab('9', DEVICES), { tab: 'shared', forget: false }, 'too old now: Shared, remembered for later');
  assert.deepEqual(resolveTab('11', DEVICES), { tab: 'shared', forget: false });
  assert.deepEqual(resolveTab('8', DEVICES), { tab: 'shared', forget: true }, 'no longer linked');
  for (const junk of ['', '7abc', '-7', '0', 'x']) assert.equal(resolveTab(junk, DEVICES).tab, 'shared', junk);
});

test('the tab entries: Shared, then every device by name (this one with "This device" under it), with the reason when one cannot be chosen', async () => {
  const { tabEntries, deviceOfTab, tabHint } = await load('settings-tabs.mjs');
  const entries = tabEntries(DEVICES, { localName: 'T01' });
  assert.deepEqual(entries.map(entry => [entry.value, entry.label, entry.note, entry.disabled]), [
    ['shared', 'Shared', '', false], ['11', 'Away', 'Offline', true], ['7', 'K01', '', false],
    ['9', 'Old Mac', 'Update Old Mac first', true], ['12', 'Sleeping', 'Offline', false], ['local', 'T01', 'This device', false],
  ]);
  assert.equal(entries[3].title, 'Old Mac is too old to be changed from here. Update Old Mac first.');
  assert.equal(entries[4].title, 'Sleeping is offline. Its settings can be read and saved again once it is back online.');
  // The page of K01 (T01 is a linked device there) shows the same row of devices: the one order does not depend on which engine serves the page.
  const fromK01 = tabEntries([{ id: 3, name: 'T01', online: true, supported: true }, ...DEVICES.slice(1)], { localName: 'K01' });
  assert.deepEqual(fromK01.map(entry => entry.label), entries.map(entry => entry.label));
  assert.deepEqual(tabEntries([], {}).map(entry => [entry.label, entry.note]), [['Shared', ''], ['This device', '']], 'an older server has no name');
  const marked = tabEntries([{ ...DEVICES[0], company_computer: true }, { ...DEVICES[3], company_computer: true }], { localName: 'T01' });
  assert.deepEqual(marked.map(entry => [entry.label, entry.note, entry.company]), [['Shared', '', undefined], ['K01', 'Company computer', true], ['Sleeping', 'Offline', false], ['T01', 'This device', undefined]],
    'a company computer says so under its name, unless another reason is said there');
  const shout = text => text.toUpperCase();
  assert.equal(tabEntries([], { t: shout })[0].label, 'SHARED', 'the words go through `t`');
  assert.equal(deviceOfTab('7', DEVICES).name, 'K01');
  assert.equal(deviceOfTab('9', DEVICES), null);
  assert.equal(deviceOfTab('shared', DEVICES), null);
  assert.equal(tabHint('shared', DEVICES), 'Changes here are copied to every linked device');
  assert.equal(tabHint('local', DEVICES), 'Only this device uses these settings');
  assert.equal(tabHint('7', DEVICES), 'These settings are read and saved on K01');
  assert.equal(tabHint('12', DEVICES), 'Sleeping is offline. Its settings can be read and saved again once it is back online.');
  assert.equal(tabHint(null, DEVICES), '');
});

test('without the settings sync (no Shared tab) the tabs are this device and each linked device, and this device\'s tab holds every part', async () => {
  const { tabEntries, tabHint, tabScope, resolveTab, tabForTarget, partShown, groupHolds, PARTS } = await load('settings-tabs.mjs');
  const { settingsTarget, SETTINGS_GROUPS } = await load('settings-target.mjs');
  const off = { shared: false };
  // When the tabs are drawn: a linked device in the device list is enough; the sync only adds Shared. Both answers are waited for.
  const { tabsShown } = await load('settings-tabs.mjs');
  assert.deepEqual(tabsShown({ loaded: true, linked: false, devices: DEVICES }), { shown: true, shared: false }, 'sync off (or no peer) with K01 linked');
  assert.deepEqual(tabsShown({ loaded: true, linked: true, devices: DEVICES }), { shown: true, shared: true }, 'sync on: as before');
  assert.deepEqual(tabsShown({ loaded: true, linked: true, devices: [] }), { shown: true, shared: true }, 'sync peers without a device list (an older device list): Shared and this device');
  assert.deepEqual(tabsShown({ loaded: true, linked: false, devices: [] }), { shown: false, shared: false }, 'no linked device: no tabs');
  assert.deepEqual(tabsShown({ loaded: true, linked: null, devices: DEVICES }), { shown: false, shared: false }, 'the settings sync has not answered yet');
  assert.deepEqual(tabsShown({ loaded: false, linked: true, devices: [] }), { shown: false, shared: false }, 'the device list has not answered yet');
  // The entries: no Shared, K01 can be chosen, the older and unknown devices stay disabled.
  const entries = tabEntries(DEVICES, { localName: 'T01', ...off });
  assert.deepEqual(entries.map(entry => [entry.value, entry.label, entry.disabled]), [
    ['11', 'Away', true], ['7', 'K01', false], ['9', 'Old Mac', true], ['12', 'Sleeping', false], ['local', 'T01', false],
  ]);
  assert.equal(entries[4].title, 'Changes here are saved on this device');
  assert.equal(entries.some(entry => /copied/.test(entry.title)), false, 'nothing says a change is copied');
  // The line under the tabs never says a change is copied.
  assert.equal(tabHint('local', DEVICES, off), 'Changes here are saved on this device');
  assert.equal(tabHint('7', DEVICES, off), 'These settings are read and saved on K01');
  assert.equal(tabHint('shared', DEVICES, off), '');
  // This device's tab draws every part and every group; a linked device's tab only the per-device parts, as with the sync.
  assert.equal(tabScope('local', off), null);
  assert.equal(tabScope('7', off), 'device');
  assert.equal(tabScope('shared', off), 'shared');
  assert.equal(Object.keys(PARTS).every(id => partShown(id, tabScope('local', off))), true, 'nothing becomes unreachable');
  assert.deepEqual(SETTINGS_GROUPS.filter(group => groupHolds(group, tabScope('local', off))), SETTINGS_GROUPS);
  assert.equal(partShown('translate', tabScope('7', off)), false);
  assert.equal(partShown('workdir', tabScope('7', off)), true);
  // The remembered tab: Shared falls back to this device and stays remembered; the first tab is this device.
  assert.deepEqual(resolveTab(null, DEVICES, off), { tab: 'local', forget: false });
  assert.deepEqual(resolveTab('shared', DEVICES, off), { tab: 'local', forget: false }, 'kept for when the sync is back');
  assert.deepEqual(resolveTab('7', DEVICES, off), { tab: '7', forget: false }, 'K01 can be chosen without the sync');
  assert.deepEqual(resolveTab('9', DEVICES, off), { tab: 'local', forget: false });
  assert.deepEqual(resolveTab('8', DEVICES, off), { tab: 'local', forget: true });
  assert.equal(resolveTab('junk', DEVICES, off).tab, 'local');
  // Opening a part from code never picks the missing Shared tab.
  const at = (id, current) => tabForTarget(settingsTarget(id), current, off);
  assert.equal(at('main-engine', '7'), 'local', 'a shared part opens on this device');
  assert.equal(at('plugin-market', 'local'), 'local');
  assert.equal(at('access-alerts', '7'), 'local');
  assert.equal(at('account', 'local'), 'local');
  assert.equal(at('devices', '7'), '7');
  assert.equal(at('workdir', '7'), 'local');
  assert.equal(at('oss', '7'), '7', 'a page without the tab row leaves the tab');
  for (const id of [...Object.keys(PARTS), ...SETTINGS_GROUPS]) for (const current of ['local', '7']) assert.notEqual(at(id, current), 'shared', `${id} from ${current}`);
});

test('a pill is left out only where it repeats the tab', async () => {
  const { labelRedundant, tabScope } = await load('settings-tabs.mjs');
  assert.equal(tabScope('shared'), 'shared');
  assert.equal(tabScope('local'), 'device');
  assert.equal(tabScope('7'), 'device');
  assert.equal(tabScope(null), null);
  assert.equal(labelRedundant({ scope: 'shared', tabScope: 'shared' }), true);
  assert.equal(labelRedundant({ scope: 'telegram', tabScope: 'shared' }), false, 'who sends Telegram is news');
  assert.equal(labelRedundant({ scope: 'device', tabScope: 'shared', follow: false }), false, 'the browser-local voice switch keeps its pill');
  assert.equal(labelRedundant({ scope: 'device', tabScope: 'device' }), true);
  assert.equal(labelRedundant({ scope: 'device', tabScope: 'device', remote: true }), true, '"K01 only" in the K01 tab');
  assert.equal(labelRedundant({ scope: 'device', tabScope: 'device', follow: false, remote: true }), false, '"This device only" in the K01 tab');
  assert.equal(labelRedundant({ scope: 'shared', tabScope: null }), false, 'without tabs every pill stays');
});

test('the choice is remembered per viewer; the old "Settings for" choice is read once; a storage that refuses is no error', async () => {
  const { readTab, writeTab, TAB_KEY } = await load('settings-tabs.mjs');
  const map = new Map();
  const storage = { getItem: key => (map.has(key) ? map.get(key) : null), setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key) };
  assert.equal(readTab(storage), null);
  map.set('t-agent.settings-device', '7');
  assert.equal(readTab(storage), '7', 'the device chosen before the tabs');
  writeTab(storage, 'local');
  assert.equal(map.get(TAB_KEY), 'local');
  assert.equal(map.has('t-agent.settings-device'), false, 'the old entry is dropped');
  assert.equal(readTab(storage), 'local');
  writeTab(storage, null);
  assert.equal(map.has(TAB_KEY), false);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.equal(readTab(broken), null);
  assert.doesNotThrow(() => writeTab(broken, '7'));
  assert.equal(readTab(null), null);
  assert.doesNotThrow(() => writeTab(null, '7'));
});

test('the Chinese texts exist for every text the tabs show', () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const root = path.join(__dirname, '..', 'public', 'js');
  const sandbox = { TALocalKeys: { get: () => 'zh', set() {} }, document: undefined };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'i18n.js'), 'utf8'), sandbox);
  for (const file of ['i18n-zh-server.js', 'i18n-zh-extra.js', 'i18n-zh-ui.js']) vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox);
  const { I18n } = sandbox;
  for (const text of ['Shared', 'This device', 'Settings for', 'Offline', 'Update K01 first', 'Changes here are copied to every linked device', 'Only this device uses these settings',
    'These settings are read and saved on K01', 'K01 is offline. Its settings can be read and saved again once it is back online.',
    'K01 is too old to be changed from here. Update K01 first.', 'Changes here are saved on this device', 'Show K01 in task list', 'Which devices the task list shows. One choice for all linked devices.']) {
    assert.notEqual(I18n.t(text), text, `no translation for: ${text}`);
    assert.ok(I18n.t(text).includes('K01') || !text.includes('K01'), `the name stays: ${text}`);
  }
  assert.equal(I18n.t('Shared'), '\u5171\u4eab');
  assert.equal(I18n.t('This device'), '\u672c\u673a');
});
