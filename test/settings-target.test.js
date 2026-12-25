// Which group page and part of the Settings home `ui.actions.openSettings(id)` opens (scripts/h5-shell/settings-target.mjs, settings-groups.mjs), including every id from before the
// home had four sections and before the sheet was sorted into Shared and device groups. The real page is scripts/test-h5-settings-layout-browser.cjs and
// scripts/test-h5-settings-home-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = file => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', file)).href);

test('the home has four sections, and every group page of it opens at its top', async () => {
  const { settingsTarget, SETTINGS_GROUPS, GROUPS, SECTIONS } = await load('settings-target.mjs');
  assert.deepEqual(SECTIONS.map(section => section.title), ['General', 'Account and engines', 'Apps', 'Advanced']);
  assert.deepEqual(SETTINGS_GROUPS, [
    'new-sessions', 'translation', 'sound-vibration', 't-attention',
    'engines', 'keys-storage', 'account-security', 'phone-mac-apps',
    'plugins',
    'connection-details', 'environment', 'usage-recording', 'agent-changes', 'version-updates',
  ]);
  for (const group of GROUPS) {
    const target = settingsTarget(group.id);
    assert.deepEqual(target, group.type === 'page' ? { group: group.id, section: '', page: group.page } : { group: group.id, section: '' }, group.id);
  }
  // Every row names its section, in the order of the sections.
  assert.deepEqual([...new Set(GROUPS.map(group => group.section))], SECTIONS.map(section => section.id));
});

test('the old group ids open the group and part that took their place', async () => {
  const { settingsTarget } = await load('settings-target.mjs');
  const cases = {
    // the groups before the tabs held the parts of both tabs: each id goes to the group that holds most of it
    'tasks-files': ['engines', 'device-info'], 'voice-translate': ['translation', ''], keyboard: ['sound-vibration', ''], devices: ['engines', ''], attention: ['t-attention', ''], account: ['account-security', ''],
    // parts keep their ids, in their new group
    workdir: ['engines', 'workdir'], oss: ['keys-storage', 'oss'], cos: ['keys-storage', 'cos'], bailian: ['keys-storage', 'bailian'],
    voice: ['translation', 'voice'], translate: ['translation', 'translate'],
    engines: ['engines', ''], 'service-links': ['engines', 'link'], remote: ['connection-details', 'remote'],
    access: ['account-security', 'access'], 'access-alerts': ['account-security', 'access-alerts'], 'cli-tokens': ['account-security', 'cli-tokens'],
    'attention-skill': ['new-sessions', 'agent-skills'], 'claude-backends': ['keys-storage', 'deepseek'], 'agent-backends': ['keys-storage', 'deepseek'], 'agent-config': ['new-sessions', 'agent-config'],
    // the removed rules and skills sync opens the shared rules that replaced it
    'rule-sync': ['new-sessions', 'shared-rules'], 'shared-rules': ['new-sessions', 'shared-rules'],
    'plugin-market': ['plugins', 'plugin-market'], 'plugin-management': ['plugins', ''],
    // the groups of the home before the four sections
    'main-engine': ['engines', 'main-engine'], 'tencent-cloud': ['keys-storage', 'cos'], 'alibaba-cloud': ['keys-storage', 'oss'], security: ['account-security', 'access-alerts'], claude: ['new-sessions', ''],
    'usage-data': ['usage-recording', ''], info: ['engines', 'device-info'], connection: ['engines', ''], apps: ['phone-mac-apps', ''],
    deepseek: ['keys-storage', 'deepseek'], glm: ['keys-storage', 'glm'],
    // the app parts left Info for Apps, and Apps for Phone and Mac apps; their ids and deep links stay
    'mac-app': ['phone-mac-apps', 'mac-app'], 'iphone-app': ['phone-mac-apps', 'iphone-app'], 'android-app': ['phone-mac-apps', 'android-app'],
    // the cards of the skip rules and the VPN subscription moved into the Android app: an old link lands on the Android app part, which says so
    'skip-rules': ['phone-mac-apps', 'android-app'], vpn: ['phone-mac-apps', 'android-app'],
    'key-haptics': ['sound-vibration', 'key-haptics'], reminders: ['sound-vibration', 'reminders'], 'mouse-handle': ['sound-vibration', 'mouse-handle'], 'task-list-devices': ['engines', 'task-list-devices'],
    'device-plugins': ['engines', 'device-plugins'], 'public-address': ['connection-details', 'public-address'], environment: ['environment', ''], connect: ['connection-details', 'connect'],
    'usage-record': ['usage-recording', 'usage-record'], 'usage-top': ['usage-recording', 'usage-top'], 'usage-time-record': ['usage-recording', 'usage-time-record'],
  };
  for (const [id, [group, section]] of Object.entries(cases)) {
    const target = settingsTarget(id);
    assert.deepEqual([target.group, target.section], [group, section], id);
  }
  // `attention` opens T-Attention's page in General, `devices` the Engines page at its top.
  assert.deepEqual(settingsTarget('attention'), { group: 't-attention', section: '', page: 'feature:attention' });
});

test('the parts of the apps open the page of the app; the parts of T-Attention and the plugins their pages', async () => {
  const { settingsTarget } = await load('settings-target.mjs');
  const apps = {
    'browser-skill': 'app:browser', 'browser-workflows': 'app:browser', 'browser-sites': 'app:browser', 'browser-ext': 'app:browser', 'browser-app': 'app:browser', 'browser-app-default': 'app:browser', 'browser-app-profile': 'app:browser',
    'learn-enabled': 'app:learn', 'learn-settings': 'app:learn', 'mail-accounts': 'app:mail', 'usage-time': 'app:usage-time', 'usage-memories': 'app:memories', 'usage-digest': 'app:memories',
  };
  for (const [id, page] of Object.entries(apps)) assert.deepEqual(settingsTarget(id), { group: page, section: id, page }, id);
  for (const id of ['attention-guide', 'notifier-plugins', 'notify-rules', 'attention-summary']) assert.deepEqual(settingsTarget(id), { group: 't-attention', section: id, page: 'feature:attention' }, id);
  const plugins = { telegram: 'telegram', 'widget-language': 'widget', 'widget-enabled': 'widget', listeners: 'claude' };
  for (const [id, page] of Object.entries(plugins)) assert.deepEqual(settingsTarget(id), { group: 'plugins', section: id, page }, id);
  // "Manage apps" (its group, its part and its page) opens "Apps and plugins" on the apps; "Add or manage" opens it on what can be added.
  for (const id of ['apps-manage', 'manage-apps', 'plugin:apps']) assert.deepEqual(settingsTarget(id), { group: 'plugins', section: 'apps-manage' }, id);
  assert.deepEqual(settingsTarget('apps-available'), { group: 'plugins', section: 'apps-available' });
  assert.deepEqual(settingsTarget('plugins'), { group: 'plugins', section: '' });
  assert.deepEqual(settingsTarget('plugin-market'), { group: 'plugins', section: 'plugin-market' });
  // `apps` was the group of the phone and Mac apps before it was the page id of "Manage apps"; the older meaning stays.
  assert.deepEqual(settingsTarget('apps'), { group: 'phone-mac-apps', section: '' });
  assert.deepEqual(settingsTarget('plugin:word-count'), { group: 'plugins', section: '', page: 'word-count' }, 'a plugin of the market by its name');
  // The older ids of an app (its registry aliases) and the id of its page open the page of the app.
  for (const id of ['plugin:feature:learn', 'feature:learn', 'app:learn']) assert.deepEqual(settingsTarget(id), { group: 'app:learn', section: '', page: 'app:learn' }, id);
  for (const id of ['plugin:feature:browser', 'feature:browser']) assert.deepEqual(settingsTarget(id), { group: 'app:browser', section: '', page: 'app:browser' }, id);
  for (const id of ['plugin:feature:mail', 'feature:mail']) assert.deepEqual(settingsTarget(id), { group: 'app:mail', section: '', page: 'app:mail' }, id);
  for (const id of ['plugin:feature:attention', 'feature:attention']) assert.deepEqual(settingsTarget(id), { group: 't-attention', section: '', page: 'feature:attention' }, id);
  assert.deepEqual(settingsTarget('app:maps'), { group: 'app:maps', section: '', page: 'app:maps' }, 'an app without settings has a page too');
  assert.equal(settingsTarget('app:nothing'), null);
  assert.equal(settingsTarget('app:sessions'), null, 'a core entry is no app page');
  assert.equal(settingsTarget('plugin:Bad Name'), null);
});

test('the parts of Connection details that sit in Advanced are known, and unknown ids open nothing', async () => {
  const { settingsTarget, ADVANCED_SECTIONS } = await load('settings-target.mjs');
  assert.deepEqual([...ADVANCED_SECTIONS].sort(), ['advanced', 'connect', 'remote']);
  for (const id of ['connect', 'advanced', 'link', 'peer-fs', 'authenticator']) assert.ok(settingsTarget(id), id);
  assert.deepEqual(settingsTarget('agent-skills'), { group: 'new-sessions', section: 'agent-skills' });
  assert.deepEqual(settingsTarget('browser-ext'), { group: 'app:browser', section: 'browser-ext', page: 'app:browser' });
  for (const id of ['', 'nothing', 'toString', '__proto__', null, undefined, 3, {}]) assert.equal(settingsTarget(id), null, String(id));
});

test('every id of an older Settings still resolves to a part that exists', async () => {
  const { settingsTarget, OLD_IDS, GROUPS, groupInfo } = await load('settings-target.mjs');
  const { PARTS } = await load('settings-tabs.mjs');
  assert.ok(OLD_IDS.length >= 20, 'the aliases are listed');
  // Every old group id and alias: the page it opens is a group of the home, the part (when there is one) is in that group.
  for (const id of OLD_IDS) {
    const target = settingsTarget(id);
    assert.ok(target, id);
    assert.ok(groupInfo(target.group), `${id}: ${target.group} is a page of the home`);
    if (target.section) {
      assert.ok(Object.hasOwn(PARTS, target.section), `${id}: ${target.section} is a part`);
      assert.equal(PARTS[target.section][0], target.group, `${id}: the part is in ${target.group}`);
    }
  }
  // The ids of the groups of the home before the four sections, and of every part, resolve.
  for (const id of ['main-engine', 'tencent-cloud', 'alibaba-cloud', 'deepseek', 'glm', 'translation', 'security', 'claude', 'plugins', 'usage-data', 'info', 'apps', 'sound-vibration', 'connection', 'account-security']) assert.ok(settingsTarget(id), id);
  for (const id of Object.keys(PARTS)) {
    const target = settingsTarget(id);
    assert.ok(target, id);
    assert.equal(target.section, id === 'environment' ? '' : id, id); // the part Environment is also the group of its page: the group wins
    assert.ok(groupInfo(target.group), `${id}: its group exists`);
  }
  // The ids that other code opens by name: the engines' own pages, the plugin pages and the app pages.
  for (const id of ['plugin:claude', 'plugin:telegram', 'plugin:widget', 'plugin:feature:browser', 'plugin:feature:learn', 'plugin:feature:mail', 'plugin:feature:attention']) assert.ok(settingsTarget(id), id);
  assert.ok(GROUPS.length > 0);
});

test('the group list of the Settings page has a title, a description and a phone summary for every group, translated', async () => {
  const { GROUPS, SETTINGS_GROUPS, groupInfo } = await load('settings-target.mjs');
  assert.deepEqual(GROUPS.map(group => group.id), SETTINGS_GROUPS);
  assert.deepEqual(GROUPS.map(group => group.title), ['New sessions', 'Translation and voice input', 'Touch, sound and vibration', 'T-Attention', 'Engines', 'Keys and storage', 'Account and security', 'Phone and Mac apps', 'Apps and plugins', 'Connection details', 'Environment', 'Usage recording', 'Changes by agent sessions', 'Version and updates']);
  const zh = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'i18n-zh-ui.js'), 'utf8');
  for (const group of GROUPS) {
    for (const key of ['title', 'description', 'summary']) {
      assert.equal(typeof group[key], 'string');
      assert.ok(group[key].length > 0 && group[key].length <= (key === 'description' ? 140 : 120), `${group.id}.${key} is one short line`); // a description has two lines at most
      assert.ok(zh.includes(`${JSON.stringify(group[key])}:`), `${group.id}.${key} has a Chinese entry`);
    }
    assert.equal(groupInfo(group.id), group);
    // A group that draws the tab row holds per-device parts; one that does not has a kind.
    assert.equal(typeof group.tabs, 'boolean');
    if (!group.tabs) assert.ok(['shared', 'device'].includes(group.kind), `${group.id} has a kind`);
  }
  // The page of an app takes its title and line from the registry.
  const learn = groupInfo('app:learn');
  assert.deepEqual([learn.type, learn.page, learn.title], ['page', 'app:learn', 'Learn']);
  assert.equal(groupInfo('nope'), null);
  assert.equal(groupInfo('app:sessions'), null);
});

// Step 9 of "Migration": the plugin pages of the Browser extension and Learn are aliases of their app pages, and Usage time and Memories keep their parts in their own pages.
test('feature:browser and feature:learn (the older plugin page ids) are aliases of app:browser and app:learn, in every form an old link had', async () => {
  const { settingsTarget } = await load('settings-target.mjs');
  for (const [old, page] of [['feature:browser', 'app:browser'], ['plugin:feature:browser', 'app:browser'], ['feature:learn', 'app:learn'], ['plugin:feature:learn', 'app:learn']]) {
    assert.deepEqual(settingsTarget(old), { group: page, section: '', page }, old);
    assert.deepEqual(settingsTarget(old), settingsTarget(page), `${old} opens what ${page} opens`);
  }
  for (const part of ['usage-time', 'usage-memories', 'usage-digest']) assert.ok(['app:usage-time', 'app:memories'].includes(settingsTarget(part).page), `${part} is in the page of its app`);
  assert.deepEqual(settingsTarget('usage-recording'), { group: 'usage-recording', section: '' });
});
