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

test('each group belongs to one tab, and its parts agree: Shared the shared ones and Telegram, a device tab the per-device ones, both the data tables', async () => {
  const { PARTS, SHARED_GROUPS, DEVICE_GROUPS, groupTab, partShown } = await load('settings-tabs.mjs');
  const { GROUPS } = await load('settings-target.mjs');
  assert.deepEqual(GROUPS.map(group => group.id), [...SHARED_GROUPS, ...DEVICE_GROUPS], 'the group list is the shared groups, then the device groups');
  for (const group of GROUPS) assert.equal(group.tab, groupTab(group.id), group.id);
  for (const [id, [group, scope]] of Object.entries(PARTS)) {
    const tab = groupTab(group);
    assert.ok(tab, `${id}: its group ${group} is a group of the page`);
    assert.ok((tab === 'shared' ? ['shared', 'telegram', 'all'] : ['device', 'all']).includes(scope), `${id} (${scope}) is in ${group}, a ${tab} group`);
  }
  for (const group of GROUPS) assert.ok(Object.values(PARTS).some(([of]) => of === group.id), `${group.id} has a part`);
  const inTab = scope => Object.keys(PARTS).filter(id => partShown(id, scope));
  assert.deepEqual(inTab('shared'), ['main-engine', 'settings-sync', 'cos', 'oss', 'bailian', 'deepseek', 'glm', 'translate', 'voice', 'access-alerts', 'agent-config', 'shared-rules', 'agent-skills-wanted', 'agent-skills', 'plugin-market', 'apps-manage', 'browser-skill', 'browser-workflows', 'browser-sites', 'browser-ext', 'attention-guide', 'notifier-plugins', 'telegram', 'notify-rules', 'attention-summary', 'widget-language', 'widget-enabled', 'listeners', 'mail-accounts', 'learn-enabled', 'learn-settings', 'usage-record', 'usage-top', 'usage-unused', 'usage-store', 'usage-time', 'usage-time-record', 'usage-memories', 'usage-digest', 'environment']);
  assert.deepEqual(inTab('device'), ['usage-top', 'usage-unused', 'usage-store', 'usage-time', 'usage-time-record', 'usage-memories', 'usage-digest', 'device-info', 'task-list-devices', 'workdir', 'public-address', 'claude-code', 'mac-app', 'iphone-app', 'android-app', 'device-plugins', 'key-haptics', 'reminders', 'engine-name', 'link', 'peer-fs', 'engine-exec', 'sign-in', 'environment', 'advanced', 'connect', 'remote', 'access', 'authenticator', 'passkeys', 'access-devices', 'cli-tokens']);
  assert.equal(inTab(null).length, Object.keys(PARTS).length, 'without tabs every part is drawn');
  assert.equal(partShown('something-new', 'shared'), true, 'an unknown part is never lost');
});

test('a tab draws the groups of its kind; no tabs draw every group', async () => {
  const { groupShown, SHARED_GROUPS, DEVICE_GROUPS } = await load('settings-tabs.mjs');
  const { SETTINGS_GROUPS } = await load('settings-target.mjs');
  assert.deepEqual(SETTINGS_GROUPS.filter(group => groupShown(group, 'shared')), SHARED_GROUPS);
  assert.deepEqual(SETTINGS_GROUPS.filter(group => groupShown(group, 'device')), DEVICE_GROUPS);
  assert.deepEqual(SETTINGS_GROUPS.filter(group => groupShown(group, null)), SETTINGS_GROUPS);
});

test('opening a part from code moves to the tab that holds it; a group stays on the current tab when it can', async () => {
  const { tabForTarget, PARTS } = await load('settings-tabs.mjs');
  const { settingsTarget } = await load('settings-target.mjs');
  // Every part id and alias of settings-target.mjs has a tab.
  for (const id of ['workdir', 'oss', 'cos', 'bailian', 'deepseek', 'glm', 'agent-skills-wanted', 'agent-skills', 'claude-code', 'browser-ext', 'voice', 'translate', 'link', 'peer-fs', 'engine-exec', 'sign-in', 'public-address', 'agent-config', 'rule-sync', 'shared-rules', 'advanced', 'connect', 'remote', 'access', 'authenticator', 'passkeys', 'access-devices', 'access-alerts', 'cli-tokens', 'service-links', 'attention-skill', 'agent-backends', 'claude-backends']) {
    const target = settingsTarget(id);
    assert.ok(target.section === '' || Object.hasOwn(PARTS, target.section), `${id} has a part or opens a group`);
    assert.ok(tabForTarget(target, 'local'), id);
  }
  const at = (id, current) => tabForTarget(settingsTarget(id), current);
  assert.equal(at('workdir', 'shared'), 'local');
  assert.equal(at('workdir', '7'), 'local', 'a per-device part opens on this device, whichever device was shown');
  assert.equal(at('oss', 'local'), 'shared');
  assert.equal(at('translate', '7'), 'shared');
  assert.equal(at('service-links', 'shared'), 'local');
  assert.equal(at('plugins', '7'), 'shared', 'the Plugin market group is a Shared group');
  assert.equal(at('attention', '7'), 'shared', 'the old T-Attention group opens the Plugin market');
  assert.equal(at('plugin-management', 'local'), 'shared', 'the old Plugin management opens the Plugin market');
  assert.equal(at('browser-ext', '7'), 'shared', 'the browser pairing is in the Browser extension page of the Plugin market');
  assert.equal(at('plugin:word-count', 'local'), 'shared', 'a plugin page opens on the Shared tab');
  assert.equal(at('device-plugins', 'shared'), 'local', 'Plugins on this device is in the device tab');
  assert.equal(at('apps', '7'), '7', 'a device group stays on the chosen device');
  assert.equal(at('account', 'shared'), 'local', 'Account and security is a device group');
  assert.equal(at('access-devices', 'shared'), 'local', 'the access log is this device\'s own');
  assert.equal(at('access-alerts', '7'), 'shared');
  assert.equal(at('voice-translate', 'local'), 'shared', 'Translation is a Shared group');
  assert.equal(at('environment', 'shared'), 'local', 'the Environment table is in Connection, a device group');
  assert.equal(at('devices', '7'), '7');
  assert.equal(at('info', 'shared'), 'local');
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
  const { tabEntries, tabHint, tabScope, resolveTab, tabForTarget, partShown, groupShown, PARTS } = await load('settings-tabs.mjs');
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
  assert.deepEqual(SETTINGS_GROUPS.filter(group => groupShown(group, tabScope('local', off))), SETTINGS_GROUPS);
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
  assert.equal(at('translate', '7'), 'local', 'a shared part opens on this device');
  assert.equal(at('oss', 'local'), 'local');
  assert.equal(at('voice-translate', '7'), 'local', 'a group with only shared parts opens on this device');
  assert.equal(at('voice-translate', 'local'), 'local');
  assert.equal(at('attention', '7'), 'local', 'a shared group opens on this device');
  assert.equal(at('connection', '7'), '7');
  assert.equal(at('account', 'local'), 'local');
  assert.equal(at('workdir', '7'), 'local');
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
