// Which group and part of the settings sheet `ui.actions.openSettings(id)` opens (scripts/h5-shell/settings-target.mjs), including the group ids from
// before the sheet was sorted into Shared and device groups. The real sheet is scripts/test-h5-settings-layout-browser.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'h5-shell', 'settings-target.mjs')).href);

test('the new group ids open their group at the top', async () => {
  const { settingsTarget, SETTINGS_GROUPS, groupsOfScope } = await load();
  assert.deepEqual(SETTINGS_GROUPS, ['main-engine', 'tencent-cloud', 'alibaba-cloud', 'deepseek', 'glm', 'translation', 'security', 'claude', 'plugins', 'usage-data', 'info', 'apps', 'sound-vibration', 'connection', 'account-security']);
  for (const group of SETTINGS_GROUPS) assert.deepEqual(settingsTarget(group), { group, section: '' });
  // A tab draws the groups of its kind; without a Shared tab (null) this device's tab draws the device groups, then the shared ones.
  assert.deepEqual(groupsOfScope('shared').map(group => group.id), SETTINGS_GROUPS.slice(0, 10));
  assert.deepEqual(groupsOfScope('device').map(group => group.id), SETTINGS_GROUPS.slice(10));
  assert.deepEqual(groupsOfScope(null).map(group => group.id), [...SETTINGS_GROUPS.slice(10), ...SETTINGS_GROUPS.slice(0, 10)]);
});

test('the old group ids open the group and part that took their place', async () => {
  const { settingsTarget } = await load();
  const cases = {
    // the groups before the tabs held the parts of both tabs: each id goes to the group that holds most of it
    'tasks-files': ['info', ''], 'voice-translate': ['translation', ''], keyboard: ['sound-vibration', ''], devices: ['connection', ''], attention: ['plugins', ''], account: ['account-security', ''],
    // parts keep their ids, in their new group
    workdir: ['info', 'workdir'], oss: ['alibaba-cloud', 'oss'], cos: ['tencent-cloud', 'cos'], bailian: ['alibaba-cloud', 'bailian'],
    voice: ['translation', 'voice'], translate: ['translation', 'translate'],
    engines: ['connection', ''], 'service-links': ['connection', 'link'], remote: ['connection', 'remote'],
    access: ['account-security', 'access'], 'access-alerts': ['security', 'access-alerts'], 'cli-tokens': ['account-security', 'cli-tokens'],
    'attention-skill': ['claude', 'agent-skills'], 'claude-backends': ['deepseek', ''], 'agent-backends': ['deepseek', ''], 'agent-config': ['claude', 'agent-config'],
    // the removed rules and skills sync opens the shared rules that replaced it
    'rule-sync': ['claude', 'shared-rules'], 'shared-rules': ['claude', 'shared-rules'],
    'plugin-market': ['plugins', 'plugin-market'], 'plugin-management': ['plugins', ''],
    // the app parts left Info for Apps ("The Apps group" in docs/design/linked-device-settings.md); their ids and deep links stay
    'mac-app': ['apps', 'mac-app'], 'iphone-app': ['apps', 'iphone-app'], 'android-app': ['apps', 'android-app'],
    // the cards of the skip rules and the VPN subscription moved into the Android app: an old link lands on the Android app part, which says so
    'skip-rules': ['apps', 'android-app'], vpn: ['apps', 'android-app'],
    'key-haptics': ['sound-vibration', 'key-haptics'], reminders: ['sound-vibration', 'reminders'], 'task-list-devices': ['info', 'task-list-devices'],
    'device-plugins': ['info', 'device-plugins'],
  };
  for (const [id, [group, section]] of Object.entries(cases)) assert.deepEqual(settingsTarget(id), { group, section }, id);
  // The parts that moved into the page of a plugin of the Plugin market open that page ("The Plugin market" in docs/design/plugin-market.md).
  const pages = {
    'browser-skill': 'feature:browser', 'browser-workflows': 'feature:browser', 'browser-sites': 'feature:browser', 'browser-ext': 'feature:browser',
    'attention-guide': 'feature:attention', 'notifier-plugins': 'feature:attention', 'notify-rules': 'feature:attention', 'attention-summary': 'feature:attention',
    telegram: 'telegram', 'widget-language': 'widget', 'widget-enabled': 'widget', listeners: 'claude', 'learn-enabled': 'feature:learn', 'learn-settings': 'feature:learn',
  };
  for (const [id, page] of Object.entries(pages)) assert.deepEqual(settingsTarget(id), { group: 'plugins', section: id, page }, id);
  assert.deepEqual(settingsTarget('plugin:word-count'), { group: 'plugins', section: '', page: 'word-count' }, 'a plugin of the market by its name');
  assert.deepEqual(settingsTarget('plugin:feature:learn'), { group: 'plugins', section: '', page: 'feature:learn' });
  assert.equal(settingsTarget('plugin:Bad Name'), null);
});

test('the parts of Connection that sit in Advanced are known, and unknown ids open nothing', async () => {
  const { settingsTarget, ADVANCED_SECTIONS } = await load();
  assert.deepEqual([...ADVANCED_SECTIONS].sort(), ['advanced', 'connect', 'remote']);
  for (const id of ['connect', 'advanced', 'link', 'peer-fs', 'authenticator']) assert.ok(settingsTarget(id), id);
  assert.deepEqual(settingsTarget('agent-skills'), { group: 'claude', section: 'agent-skills' });
  assert.deepEqual(settingsTarget('browser-ext'), { group: 'plugins', section: 'browser-ext', page: 'feature:browser' });
  for (const id of ['', 'nothing', 'toString', '__proto__', null, undefined, 3, {}]) assert.equal(settingsTarget(id), null, String(id));
});

test('the group list of the Settings page has a title, a description and a phone summary for every group, translated', async () => {
  const { GROUPS, SETTINGS_GROUPS, groupInfo } = await load();
  assert.deepEqual(GROUPS.map(group => group.id), SETTINGS_GROUPS);
  assert.deepEqual(GROUPS.map(group => group.title), ['Main engine', 'Tencent Cloud', 'Alibaba Cloud', 'DeepSeek', 'GLM', 'Translation', 'Security', 'Claude', 'Plugin market', 'Usage data', 'Info', 'Apps', 'Sound and vibration', 'Connection', 'Account and security']);
  assert.deepEqual(GROUPS.map(group => group.tab), [...Array(10).fill('shared'), ...Array(5).fill('device')]);
  const fs = require('node:fs');
  const zh = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'i18n-zh-ui.js'), 'utf8');
  for (const group of GROUPS) {
    for (const key of ['title', 'description', 'summary']) {
      assert.equal(typeof group[key], 'string');
      assert.ok(group[key].length > 0 && group[key].length <= 100, `${group.id}.${key} is one short line`);
      assert.ok(zh.includes(`${JSON.stringify(group[key])}:`), `${group.id}.${key} has a Chinese entry`);
    }
    assert.equal(groupInfo(group.id), group);
  }
  assert.equal(groupInfo('nope'), null);
});
