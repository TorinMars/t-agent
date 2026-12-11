// Browser test of the tabs at the top of the settings sheet (scripts/h5-shell/SettingsTabs.jsx, DeviceTarget.jsx, settings-tabs.mjs) in real Chromium,
// with the server mocked. Reading and saving through a linked device's tab is scripts/test-h5-device-settings-browser.cjs; the pills inside the tabs
// are scripts/test-h5-settings-scope-browser.cjs.
// - phone 390: the tabs are Shared, this device (its engine name with "This device" under it), K01, an older device (disabled, "Update Old Mac
//   first"), a device that is offline and not known (disabled, "Offline") and one that is offline but has the feature (enabled, "Offline", and the
//   line under the tabs says so). Each tab lists exactly its groups (Shared: the shared groups; a device tab: Info, Apps, Sound and vibration, Connection, Account and security) with exactly their parts. The arrow keys move between tabs.
// - a remembered tab of a device that cannot be chosen now falls back to Shared and stays remembered.
// - `ui.actions.openSettings(id)` moves to the tab that holds the part (a per-device part: this device's tab) and opens it; a whole group stays on
//   the chosen tab when it belongs to it (a device group on a device tab, a shared group moves to Shared).
// - phone 320 and 390: the tab row scrolls with its scroll buttons, nothing is wider than the screen, every button and tab is a 44px target.
// - Chinese 320: the tabs, the notes and the line under them are translated; device names are not.
// - the settings sync turned off (GET /api/settings-sync answers `off()` of routes/settings-sync.js) while the device list has K01: no Shared tab;
//   this device's tab lists the device groups, then the shared ones (no Main engine) and draws every part, K01 can be chosen and shows its per-device parts, no pill says a change is copied, a remembered Shared tab
//   falls back to this device and stays remembered, and `openSettings` of a shared part stays on this device.
// H5_SHOT_DIR=<dir> saves 390px (3x) screenshots of the sheet in each tab.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { answerConfirm } = require('./h5-confirm-helper.cjs');
const { openGroup: openSettingsGroup, backToList, listedGroups, closePluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const SHARED = ['translate', 'voice', 'oss', 'oss-agent-access', 'agent-skills-wanted', 'attention-summary', 'notify-rules', 'notifier-plugins', 'widget-language', 'task-list-devices', 'browser-workflows', 'browser-sites', 'agent-backends'];
const DEVICE = ['workdir', 'access', 'authenticator', 'engine-name', 'widget-enabled', 'peer-fs', 'restart'];
const DEVICES = { devices: [
  { id: 2, name: 'K01', online: true, supported: true },
  { id: 3, name: 'Old Mac', online: true, supported: false },
  { id: 4, name: 'Away', online: false, supported: null },
  { id: 5, name: 'Sleeping', online: false, supported: true },
] };

// `syncOff`: GET /api/settings-sync answers as a service with SETTINGS_SYNC_ENABLED=false does (routes/settings-sync.js `off()`).
function mockServer({ scopes, devices, syncOff }) {
  window.calls = [];
  const skills = home => ({ skills: ['t-attention', 'tcli'].map(name => ({ name, description: `The ${name} skill.`, claude: { installed: false, current: false, conflict: null, path: `${home}/.claude/skills/${name}/SKILL.md` } })), user: null });
  const local = {
    '/auth/me': { work_dir: null, effective_work_dir: '/home/t/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' },
    '/api/settings-sync': syncOff
      ? { supported: false, scopes: Object.fromEntries(Object.entries(scopes).map(([id, scope]) => [id, scope === 'shared' ? 'device' : scope])), keys: [], peers: [] }
      : { supported: true, scopes, keys: [], peers: [{ name: 'K01', online: true, supported: true, last_sync_at: new Date().toISOString(), last_error: null }] },
    '/api/device-settings/devices': devices,
    '/api/oss/config': { enabled: false, hasAccessKeySecret: false },
    '/api/oss/agent-access': { enabled: true },
    '/api/agent-skills': skills('/home/t'),
    '/api/agent-skills/wanted': { configured: false, skills: {}, last: {}, applied_at: null },
    '/api/browser-ext': { protocol: 1, connected: true, browsers: [], extension_dir: '/home/t/t-agent/extensions/chrome', extension_present: true, server_url: 'http://127.0.0.1:3000' },
    '/api/translate/config': { provider: 'deepseek', providers: { deepseek: { label: 'DeepSeek', hasApiKey: true, baseUrl: '', model: 'deepseek-chat' } } },
    '/api/speech/config': { keySource: 'saved', region: 'cn', regions: { cn: { label: 'China', endpoint: 'wss://cn.example/ws' } }, language: 'zh', languages: { zh: 'Chinese' }, model: 'asr-1', noiseThreshold: null, hotwords: '', vocabularyId: '', endpoint: '' },
    '/api/remote-servers': [2, 3, 4, 5].map(id => ({ id, name: { 2: 'K01', 3: 'Old Mac', 4: 'Away', 5: 'Sleeping' }[id], base_url: `tunnel://l${id}`, status: id === 2 || id === 3 ? 'online' : 'offline', remote_version: '2.121.0', can_rename: true, name_source: 'engine' })),
    '/api/service-links': { supported: true, links: [2, 3, 4, 5].map(id => ({ id: `l${id}`, name: `D${id}`, state: 'online', role: 'initiator', peer_url: `http://10.0.0.${id}:14002`, remote_server_id: id })) },
    '/api/system/version': { app_version: '2.121.0', boot_id: 'b1' },
    '/api/system/engine-name': { name: 'T01', default_name: 't01', custom: true },
    '/api/peer-fs/settings': { enabled: false },
    '/api/shared-rules': { configured: true, content: '# Shared\n', content_revision: '1'.repeat(64), size: 9, max_bytes: 262144, path: '/home/t/.claude/shared/CLAUDE.shared.md', claude_md_path: '/home/t/.claude/CLAUDE.md', import_line: '@~/.claude/shared/CLAUDE.shared.md', import_line_present: true, last: null },
    '/api/remote-tokens': [],
    '/api/attention/tokens': { tokens: [] },
    '/api/attention/settings/summary': { enabled: false, provider: 'deepseek', model: '', providers: [{ id: 'deepseek', label: 'DeepSeek', hasApiKey: true }] },
    '/api/attention/settings/guide': { dismissed: true, pageOnly: false, paired: false, tested: false, updatedAt: null },
    '/api/attention/plugins': { listeners: [{ name: 'claude', version: '1.0.0', description: 'Claude', loaded: true, error: null, enabled: true, statuses: {} }], notifiers: [{ name: 'telegram', version: '1.0.0', description: 'Telegram', loaded: true, error: null, enabled: true, configured: true, summary: 'Logged in', statuses: {}, settings: true, test: true, customUi: 'telegram' }] },
    '/api/attention/widget/settings': { enabled: true, language: 'auto', platform_supported: true, swiftc: true, running: true, building: false, last_error: null },
    '/api/attention/market': { plugins: [] },
    '/api/plugin-market/status': { supported: true, instance_id: 'i-t01', name: 'T01', plugins: [{ name: 'claude', kind: 'listener', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }] },
    '/api/plugin-market/installed': { plugins: {} },
    // Devices and sign-ins (AccessLog.jsx): this machine's own access log, and the shared alert switch.
    '/api/access/devices': { mode: 'remote', can_sign_out: true, current_device: 'abcdef123456', alerts: { enabled: true }, ip_note: null, devices: [{ id: 'abcdef123456', name: 'Chrome on macOS', custom_name: null, first_seen: 1764000000000, last_seen: 1764000000000, last_ip: '192.168.1.5', ips_seen_count: 1, confirmed: true, revoked_at: null, current: true, sessions: 1, loopback: false }] },
    '/api/access/events': { events: [], more: false },
    '/api/access/settings': { access_alerts: true },
  };
  const k01 = {
    '/auth/me': { work_dir: '/k01/work', effective_work_dir: '/k01/work' },
    '/peer-fs/settings': { enabled: true },
    '/agent-skills': skills('/Users/k'),
    '/attention/widget/settings': { enabled: false, language: 'auto', platform_supported: true, swiftc: true, running: false, building: false, last_error: null },
  };
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const pathname = String(url).split('?')[0];
    window.calls.push({ method, url: pathname });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    const remote = /^\/api\/device-settings\/(\d+)(\/.*)$/.exec(pathname);
    if (remote) {
      if (remote[1] !== '2') return reply({ error: 'REMOTE_OFFLINE', message: 'The device is offline' }, 502);
      return k01[remote[2]] ? reply(k01[remote[2]]) : reply({ error: 'DEVICE_SETTING_NOT_ALLOWED' }, 404);
    }
    const known = local[pathname];
    if (known && (method === 'GET' || method === 'PUT')) return reply(known);
    return reply({ error: 'NOT_FOUND' }, 404);
  };
}

async function openPage(browser, { width = 390, zh = false, stored = null, syncOff = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: SHOTS ? 3 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  await page.evaluate(([lang, tab]) => {
    if (lang) localStorage.setItem('ta-lang', lang);
    if (tab) localStorage.setItem('t-agent.settings-tab', tab);
  }, [zh ? 'zh' : '', stored]);
  await page.addStyleTag({ content: read('public/css/h5.css') });
  const scopes = Object.fromEntries([...SHARED.map(id => [id, 'shared']), ...DEVICE.map(id => [id, 'device']), ['telegram', 'telegram']]);
  await page.evaluate(mockServer, { scopes, devices: DEVICES, syncOff });
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  // This device's engine name comes with the sources (h5.js, not loaded here); the switches of "Show in task list" too.
  await page.evaluate(() => {
    window.H5UI.set({ sources: [{ key: 'local', label: '', name: 'T01', offline: false, hidden: false, listed: true, instanceId: null, capabilities: null }], hiddenDevices: { supported: true, keys: [] } });
    window.H5UI.actions.setDeviceVisible = async () => {};
    // The same as h5.js (not loaded here).
    let seq = 100;
    window.H5UI.actions.openSettings = group => window.H5UI.set({ settingsOpen: true, settingsTarget: typeof group === 'string' && group ? { id: group, seq: ++seq } : null });
  });
  return { context, page, errors };
}

const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
async function openSheet(page, target = null) {
  await page.evaluate(next => window.H5UI.set({ settingsOpen: true, settingsTarget: next }), target);
  await page.locator('#h5-settings-tabs').waitFor({ state: 'visible' });
  await settled(page);
}
async function chooseTab(page, value) {
  await backToList(page); // the device tabs are on the group list
  const tab = page.locator(`#h5-settings-tab-${value}`);
  await tab.scrollIntoViewIfNeeded();
  await tab.tap();
  await page.waitForFunction(id => document.getElementById(`h5-settings-tab-${id}`).getAttribute('aria-selected') === 'true', value);
  await settled(page);
}
const chosenTab = page => page.evaluate(() => document.querySelector('#h5-settings-tabs [role="tab"][aria-selected="true"]').dataset.tab);
const openGroup = (page, id) => openSettingsGroup(page, id);
// The groups of the group list (a group with nothing in the tab is left out), and the group shown now ([] on the phone's list).
const shownGroups = page => listedGroups(page);
const openGroups = page => page.evaluate(() => [...document.querySelectorAll('.h5-setting-group')].filter(group => !group.hidden && !document.getElementById('h5-settings-page').classList.contains('MuiModal-hidden')).map(group => group.id.replace('h5-set-', '')));

// The parts a group shows, by marker: the part headings (h3, in page order) of the group, and of T-Attention the plugin lists and the window controls.
const partsOf = (page, id) => page.evaluate(groupId => {
  const group = document.getElementById(`h5-set-${groupId}`);
  const seen = el => el.getBoundingClientRect().height > 0;
  const headings = [...group.querySelectorAll('h3')].filter(seen).map(el => el.textContent.trim());
  const marks = ['#h5-engine-list', '#h5-shown-devices', '#h5-settings-sync', '#h5-plugins-installed', '#h5-device-plugins-line', '#h5-device-plugins-old', '#h5-plugins-listeners', '#h5-plugins-notifiers', '#h5-plugins-rules', '#h5-plugins-tab-market',
    '#h5-attention-widget-enabled', '#h5-attention-widget-language', '#h5-guide-show', '#h5-skill-pointer', '#h5-attention-token-create', '#h5-attention-sound', '#h5-access-alerts', '#h5-phone-apps-own-page', '#h5-phone-apps-main']
    .filter(selector => { const el = group.querySelector(selector); return el && (seen(el) || el.type === 'checkbox'); });
  return { headings, marks };
}, id);

const groupsReady = {
  'main-engine': () => document.getElementById('h5-main-engine') || document.getElementById('h5-sec-main-engine'),
  'tencent-cloud': () => document.getElementById('h5-cos-save') || document.getElementById('h5-sec-cos'),
  'alibaba-cloud': () => document.getElementById('h5-oss-save') || document.getElementById('h5-sec-oss'),
  deepseek: () => document.getElementById('h5-sec-deepseek'),
  glm: () => document.getElementById('h5-sec-glm'),
  translation: () => document.getElementById('h5-tr-model') && document.getElementById('h5-tr-model').value === 'deepseek-chat',
  security: () => document.getElementById('h5-access-alerts'),
  claude: () => document.getElementById('h5-sec-agent-config') && document.getElementById('h5-shared-rules-state'),
  plugins: () => document.querySelector('#h5-plugins-installed .h5-catalog-row'),
  'usage-data': () => document.getElementById('h5-usage-enabled') || document.getElementById('h5-usage-data'),
  info: () => document.getElementById('h5-info-version') || document.getElementById('h5-workdir'),
  apps: () => document.getElementById('h5-android-app-moved') || document.getElementById('h5-sec-phone-apps'),
  'sound-vibration': () => document.getElementById('h5-sec-key-haptics'),
  connection: () => document.getElementById('h5-engine-list') ? document.getElementById('h5-peer-fs-enabled') : false,
  'account-security': () => document.getElementById('h5-access-title') || document.getElementById('h5-access-remote'),
};
async function partsOfTab(page) {
  const result = {};
  for (const id of await shownGroups(page)) {
    await openGroup(page, id);
    await page.waitForFunction(groupsReady[id], null, { timeout: 10000 }).catch(error => { throw new Error(`${id} not ready: ${error.message}`); });
    result[id] = await partsOf(page, id);
  }
  return result;
}

// The groups of each tab: the Shared tab the shared groups, a device tab (this device or a linked one) the device groups.
const SHARED_LIST = ['main-engine', 'tencent-cloud', 'alibaba-cloud', 'deepseek', 'glm', 'translation', 'security', 'claude', 'plugins', 'usage-data'];
const DEVICE_LIST = ['info', 'apps', 'sound-vibration', 'connection', 'account-security'];
const SHARED_GROUPS_OF = { shared: SHARED_LIST, local: DEVICE_LIST, 2: DEVICE_LIST };
const EXPECTED = {
  shared: {
    'main-engine': { headings: ['Settings sync'], marks: ['#h5-settings-sync'] },
    'tencent-cloud': { headings: ['Tencent Cloud COS'], marks: [] },
    'alibaba-cloud': { headings: ['Alibaba Cloud OSS', 'Bailian'], marks: [] },
    deepseek: { headings: ['DeepSeek'], marks: [] },
    glm: { headings: ['GLM'], marks: [] },
    translation: { headings: ['Translation', 'Voice input'], marks: [] },
    // "Alert me about new devices" is shared (settings sync group access-alerts); the access log itself is this device's.
    security: { headings: [], marks: ['#h5-access-alerts'] },
    // The skills of every device, and how they stand on the engine that serves the page.
    claude: { headings: ['Defaults for new sessions', 'Shared rules', 'Skills on every device', 'Agent skills'], marks: [] },
    // The two tabs of the Plugin market; the settings of each plugin are in its page (scripts/test-h5-plugin-market-browser.cjs).
    plugins: { headings: [], marks: ['#h5-plugins-installed', '#h5-plugins-tab-market'] },
    // The switch is shared; the data is one set for the linked machines, so its cards are in every tab.
    'usage-data': { headings: ['Most used \u00b7 last 30 days', 'Not used in 30 days', 'Data'], marks: [] },
  },
  local: {
    info: { headings: ['Show in task list', 'Working directory', 'Public address', 'Claude Code', 'Plugins on this device'], marks: ['#h5-shown-devices', '#h5-device-plugins-line'] },
    // "iPhone app" pairs the app with this device (IphoneApp.jsx): this device's tab only, and only while this engine serves the phone apps (no main
    // engine is marked here, or it is this one).
    apps: { headings: ['iPhone app', 'Android app'], marks: [] },
    // Vibration on key taps and the reminder sound are kept in this browser: drawn in every device tab as this device's own.
    'sound-vibration': { headings: ['Vibration on key taps', 'Reminders on this device'], marks: ['#h5-attention-sound'] },
    connection: { headings: ['Link a device', 'Environment', 'Advanced'], marks: ['#h5-engine-list'] },
    'account-security': { headings: ['Access mode', 'Authenticator', 'Passkeys', 'Devices and sign-ins', 'CLI tokens'], marks: ['#h5-attention-token-create'] },
  },
};
EXPECTED['2'] = {
  ...EXPECTED.local,
  // K01 answers 404 for its plugins: an engine too old to install plugins from here.
  info: { headings: ['Show in task list', 'Working directory', 'Public address', 'Claude Code', 'Plugins on this device'], marks: ['#h5-shown-devices', '#h5-device-plugins-old'] },
  // A linked device's tab: the phone apps are set up on that device's own page (no main engine is marked).
  apps: { headings: [], marks: ['#h5-phone-apps-own-page'] },
  'account-security': { headings: ['Access mode', 'Authenticator', 'Passkeys', 'Devices and sign-ins', 'CLI tokens'], marks: [] },
};

// Nothing in the sheet is wider than the screen (a tab scrolled out of the tab row is clipped by its scroller), and every visible button, tab and
// group header is at least 44px high.
async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const sheet = document.querySelector('#h5-settings-page:not(.MuiModal-hidden) .MuiDialog-paper') || document.querySelector('#h5-settings .MuiDialog-paper');
    const inner = document.documentElement.clientWidth;
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0'; };
    const clipped = el => Boolean(el.parentElement && el.parentElement.closest('.MuiTabs-scroller'));
    const outside = [...sheet.querySelectorAll('*')].filter(visible).filter(el => !clipped(el)).filter(el => { const r = el.getBoundingClientRect(); return r.right > inner + 0.5 || r.left < -0.5; }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName);
    const small = [...sheet.querySelectorAll('button, [role="button"], [role="tab"], .MuiAccordionSummary-root, .MuiTabScrollButton-root')].filter(visible).filter(el => !el.closest('.MuiSwitch-root, .MuiCheckbox-root, .MuiRadio-root'))
      .map(el => ({ id: el.id || el.textContent.trim().slice(0, 40) || String(el.className).slice(0, 40), height: el.getBoundingClientRect().height, width: el.getBoundingClientRect().width }))
      .filter(item => item.height < 43.5 || item.width < 43.5);
    return { outside, small, scroll: document.documentElement.scrollWidth - innerWidth };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.ok(result.scroll <= 0, `${label}: no horizontal page scroll`);
  assert.deepEqual(result.small, [], `${label}: every button and tab is a 44px touch target`);
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

async function testTabs(browser) {
  const { context, page, errors } = await openPage(browser);
  await openSheet(page);
  const tabs = await page.locator('#h5-settings-tabs [role="tab"]').evaluateAll(nodes => nodes.map(node => [node.dataset.tab, node.innerText.replace(/\s+/g, ' ').trim(), node.getAttribute('aria-disabled') === 'true' || node.disabled]));
  assert.deepEqual(tabs, [
    ['shared', 'Shared', false], ['4', 'Away Offline', true], ['2', 'K01', false],
    ['3', 'Old Mac Update Old Mac first', true], ['5', 'Sleeping Offline', false], ['local', 'T01 This device', false],
  ], 'Shared, then every device by name, this one among them');
  assert.equal(await page.locator('#h5-settings-tabs [role="tablist"]').getAttribute('aria-label'), 'Settings for');
  assert.equal(await page.getAttribute('#h5-settings-tab-3', 'title'), 'Old Mac is too old to be changed from here. Update Old Mac first.');
  assert.equal(await chosenTab(page), 'shared');
  // The tab row sits under the title, above the groups and Language; Language and Log out are in every tab.
  const order = await page.evaluate(() => {
    const top = selector => document.querySelector(selector).getBoundingClientRect().top;
    return [top('#h5-settings-title'), top('#h5-settings-tabs'), top('#h5-settings .h5-setting-row')];
  });
  assert.ok(order[0] < order[1] && order[1] < order[2], `title, tabs, Language: ${order}`);

  for (const value of ['shared', 'local', '2']) {
    if (await chosenTab(page) !== value) await chooseTab(page, value);
    assert.deepEqual(await shownGroups(page), SHARED_GROUPS_OF[value], `${value}: the groups of the tab`);
    await backToList(page);
    assert.equal(await page.locator('#h5-lang').isVisible(), true, `${value}: Language`);
    assert.equal(await page.locator('#h5-logout').count(), 1, `${value}: Log out`);
    assert.deepEqual(await partsOfTab(page), EXPECTED[value], `${value}: exactly its parts`);
    await assertFits(page, `390 ${value}`);
    if (SHOTS) { await backToList(page); await shot(page, `settings-tabs-${value}-390`); }
  }
  // K01: its own values, and the notes for what is changed on its own page.
  assert.equal(await page.locator('#h5-workdir').inputValue(), '/k01/work');
  assert.equal(await page.locator('#h5-device-plugins-old').innerText(), 'K01 needs an update to install plugins from here');
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'These settings are read and saved on K01');

  // A disabled tab cannot be chosen; an offline device that has the feature can, and the line under the tabs says it is offline.
  await page.locator('#h5-settings-tab-3').tap({ force: true }).catch(() => {});
  assert.equal(await chosenTab(page), '2', 'an older device cannot be chosen');
  await chooseTab(page, '5');
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'Sleeping is offline. Its settings can be read and saved again once it is back online.');
  await openGroup(page, 'connection');
  await page.waitForFunction(() => /offline/i.test((document.getElementById('h5-peer-fs-feedback') || {}).textContent || '') || !document.getElementById('h5-peer-fs-enabled'));

  // The arrow keys move between the tabs, Enter chooses one (the tabs are on the group list).
  await backToList(page);
  await page.locator('#h5-settings-tab-5').focus();
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.tab), '2', 'disabled tabs are skipped');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('h5-settings-tab-2').getAttribute('aria-selected') === 'true');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testRememberedDisabled(browser) {
  const { context, page, errors } = await openPage(browser, { stored: '3' });
  await openSheet(page);
  assert.equal(await chosenTab(page), 'shared', 'a device that cannot be chosen now falls back to Shared');
  assert.equal(await page.evaluate(() => localStorage.getItem('t-agent.settings-tab')), '3', 'and stays remembered while it is linked');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testOpenSettings(browser) {
  const { context, page, errors } = await openPage(browser, { stored: '2' });
  const groupOpen = id => page.waitForFunction(group => !document.getElementById(`h5-set-${group}`).hidden && !document.getElementById('h5-settings-page').classList.contains('MuiModal-hidden'), id);
  const tabChosen = value => page.waitForFunction(id => document.getElementById(`h5-settings-tab-${id}`).getAttribute('aria-selected') === 'true', value);
  // A per-device part from code: this device's tab, even with K01 remembered; the group opens on the part.
  await openSheet(page, { id: 'workdir', seq: 1 });
  await tabChosen('local');
  await page.waitForFunction(() => (!document.getElementById('h5-set-engines').hidden && !document.getElementById('h5-settings-page').classList.contains('MuiModal-hidden')) && document.getElementById('h5-workdir').value === '/home/t/tasks');
  assert.deepEqual(await openGroups(page), ['info']);
  // A shared part: Shared.
  await page.evaluate(() => window.H5UI.actions.openSettings('translate'));
  await tabChosen('shared');
  await groupOpen('translation');
  await page.waitForFunction(() => document.getElementById('h5-sec-translate').getBoundingClientRect().top < 400);
  // An old alias of a per-device part: this device's tab, with Link a device.
  await page.evaluate(() => window.H5UI.actions.openSettings('service-links'));
  await tabChosen('local');
  await groupOpen('connection');
  await page.waitForFunction(() => document.getElementById('h5-sec-link'));
  // A device group stays on the chosen device's tab.
  await chooseTab(page, '2');
  await page.evaluate(() => window.H5UI.actions.openSettings('apps'));
  await groupOpen('apps');
  assert.equal(await chosenTab(page), '2');
  // The old Plugin management opens the Plugin market of Shared; a part of a plugin's page (the browser pairing) opens that page there.
  await page.evaluate(() => window.H5UI.actions.openSettings('plugin-management'));
  await tabChosen('shared');
  await groupOpen('plugins');
  await chooseTab(page, '2');
  await page.evaluate(() => window.H5UI.actions.openSettings('browser-ext'));
  await tabChosen('shared');
  await page.locator('.h5-plugin-page[data-page="feature:browser"] #h5-sec-browser-ext').waitFor();
  await closePluginPage(page);
  // A shared group opened from code, even an old group id (T-Attention), moves to Shared.
  await page.evaluate(() => window.H5UI.actions.openSettings('attention'));
  await tabChosen('shared');
  await groupOpen('plugins');
  // The old Account group is the device group Account and security: this device's tab; its alert switch is the Security group of Shared.
  await page.evaluate(() => window.H5UI.actions.openSettings('account'));
  await tabChosen('local');
  await groupOpen('account-security');
  await page.evaluate(() => window.H5UI.actions.openSettings('access-alerts'));
  await tabChosen('shared');
  await groupOpen('security');
  // A per-device part of Account and security moves to this device's tab.
  await page.evaluate(() => window.H5UI.actions.openSettings('access-devices'));
  await tabChosen('local');
  await groupOpen('account-security');
  await page.waitForFunction(() => document.getElementById('h5-sec-access-devices'));
  // Once placed, a request does not hold the tab: the person can move on.
  await chooseTab(page, 'shared');
  await page.waitForTimeout(300);
  assert.equal(await chosenTab(page), 'shared');
  assert.deepEqual(errors, []);
  await context.close();
}

// Find a setting across the tabs, and the question before a tab change loses an edit.
async function testSearchAndPointer(browser) {
  const { context, page, errors } = await openPage(browser, { stored: 'shared' });
  await openSheet(page);
  await backToList(page);
  const search = page.locator('#h5-settings-search');
  // A result names its group and its tab; it opens the tab that holds the part, even from another tab.
  await search.fill('passkey');
  await page.locator('#h5-settings-result-passkeys').waitFor();
  assert.equal(await page.locator('#h5-settings-result-passkeys').innerText(), 'Passkeys \u00b7 Account and security \u00b7 T01');
  await search.fill('bucket');
  assert.equal(await page.locator('#h5-settings-result-oss').innerText(), 'Alibaba Cloud OSS \u00b7 Alibaba Cloud \u00b7 Shared');
  assert.equal(await page.locator('#h5-settings-result-cos').innerText(), 'Tencent Cloud COS \u00b7 Tencent Cloud \u00b7 Shared');
  await search.fill('passkey');
  await page.locator('#h5-settings-result-passkeys').tap();
  await page.waitForFunction(() => document.getElementById('h5-settings-tab-local').getAttribute('aria-selected') === 'true');
  await page.waitForFunction(() => { const node = document.getElementById('h5-set-account-security'); return node && !node.hidden && document.getElementById('h5-sec-passkeys').getBoundingClientRect().top < 600; });
  assert.equal(await search.inputValue(), '', 'a choice empties the field');
  // A group is in one tab only: there is no line that points to the other tab.
  assert.equal(await page.locator('[id$="-other-tab"]').count(), 0);
  // An edit that the change of tab would lose is asked about: Keep editing stays, Discard changes the tab.
  await chooseTab(page, 'shared');
  await openGroup(page, 'alibaba-cloud');
  await page.locator('#h5-oss-bucket').waitFor();
  await page.fill('#h5-oss-bucket', 'edited-bucket');
  await backToList(page);
  await page.locator('#h5-settings-tab-local').tap();
  await page.locator('#h5-confirm').waitFor({ state: 'visible' });
  const asked = await answerConfirm(page, false, { touch: true });
  assert.match(asked, /Discard changes\?/);
  assert.match(asked, /Alibaba Cloud OSS has edits that are not saved\./);
  assert.equal(await chosenTab(page), 'shared', 'Keep editing stays on the tab');
  await page.locator('#h5-settings-tab-local').tap();
  await answerConfirm(page, true, { touch: true });
  await page.waitForFunction(() => document.getElementById('h5-settings-tab-local').getAttribute('aria-selected') === 'true');
  // A search result in another tab asks as well.
  await openGroup(page, 'info');
  await page.fill('#h5-workdir', '/edited/dir');
  await backToList(page);
  await search.fill('bucket');
  await page.locator('#h5-settings-result-oss').tap();
  assert.match(await answerConfirm(page, false, { touch: true }), /Working directory has edits that are not saved\./);
  assert.equal(await chosenTab(page), 'local');
  assert.deepEqual(errors, []);
  await context.close();
}

// The settings sync turned off on this service, K01 still linked: the tabs are this device, K01 and the others, without Shared; this device's tab has the device groups, then the shared ones.
const ALL_LOCAL = { ...EXPECTED.local, ...Object.fromEntries(Object.entries(EXPECTED.shared).filter(([id]) => id !== 'main-engine')) };
async function testSyncOff(browser) {
  let { context, page, errors } = await openPage(browser, { syncOff: true });
  await openSheet(page);
  const tabs = await page.locator('#h5-settings-tabs [role="tab"]').evaluateAll(nodes => nodes.map(node => [node.dataset.tab, node.innerText.replace(/\s+/g, ' ').trim(), node.getAttribute('aria-disabled') === 'true' || node.disabled]));
  assert.deepEqual(tabs, [
    ['4', 'Away Offline', true], ['2', 'K01', false], ['3', 'Old Mac Update Old Mac first', true], ['5', 'Sleeping Offline', false], ['local', 'T01 This device', false],
  ], 'no Shared tab without the sync');
  assert.equal(await chosenTab(page), 'local', 'this device\'s tab is chosen at first (it holds every part then), wherever its name places it');
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'Changes here are saved on this device');
  assert.equal(await page.getAttribute('#h5-settings-tab-local', 'title'), 'Changes here are saved on this device');
  // This device's tab draws every part (the shared ones are this device's own now); no status line of the sync and no pill.
  assert.deepEqual(await shownGroups(page), [...DEVICE_LIST, ...SHARED_LIST.filter(id => id !== 'main-engine')], 'the device groups, then the shared ones; Main engine has nothing to show');
  assert.deepEqual(await partsOfTab(page), ALL_LOCAL);
  assert.equal(await page.locator('#h5-sec-settings-sync').count(), 0, 'no "Settings sync" status line');
  assert.equal(await page.locator('.h5-scope').count(), 0, 'no pill says a change is copied');
  assert.equal(await page.locator('.h5-engine-visible-input').count() > 0, true, 'the "Show in task list" switches are on the device rows');
  await assertFits(page, '390 sync off local');
  await shot(page, 'settings-tabs-sync-off-local-390');
  // K01 can be chosen: its per-device parts, read on K01.
  await chooseTab(page, '2');
  assert.deepEqual(await shownGroups(page), DEVICE_LIST);
  assert.deepEqual(await partsOfTab(page), EXPECTED['2']);
  assert.equal(await page.locator('#h5-workdir').inputValue(), '/k01/work');
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'These settings are read and saved on K01');
  assert.ok((await page.evaluate(() => window.calls.map(call => call.url))).includes('/api/device-settings/2/auth/me'), 'K01 is read through the link');
  assert.equal(await page.locator('.h5-scope').count(), 0);
  await assertFits(page, '390 sync off K01');
  await shot(page, 'settings-tabs-sync-off-k01-390');
  // A shared part opened from code stays on this device: there is no Shared tab to move to.
  await page.evaluate(() => window.H5UI.actions.openSettings('translate'));
  await page.waitForFunction(() => document.getElementById('h5-settings-tab-local').getAttribute('aria-selected') === 'true' && (!document.getElementById('h5-set-translation').hidden && !document.getElementById('h5-settings-page').classList.contains('MuiModal-hidden')));
  assert.equal(await page.locator('#h5-settings-tab-shared').count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
  // A remembered Shared tab: this device for now, and still remembered for when the sync is back.
  ({ context, page, errors } = await openPage(browser, { syncOff: true, stored: 'shared' }));
  await openSheet(page);
  assert.equal(await chosenTab(page), 'local');
  assert.equal(await page.evaluate(() => localStorage.getItem('t-agent.settings-tab')), 'shared');
  assert.deepEqual(errors, []);
  await context.close();
  // A remembered K01 tab is chosen again without the sync.
  ({ context, page, errors } = await openPage(browser, { syncOff: true, stored: '2' }));
  await openSheet(page);
  assert.equal(await chosenTab(page), '2');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testNarrow(browser, zh) {
  const { context, page, errors } = await openPage(browser, { width: 320, zh });
  await openSheet(page);
  // Six tabs do not fit: the row scrolls, and the end button shows.
  const row = await page.evaluate(() => {
    const scroller = document.querySelector('#h5-settings-tabs .MuiTabs-scroller');
    const buttons = [...document.querySelectorAll('#h5-settings-tabs .MuiTabScrollButton-root')].map(el => getComputedStyle(el).opacity !== '0' && el.getBoundingClientRect().width > 0);
    return { overflow: scroller.scrollWidth > scroller.clientWidth, buttons };
  });
  assert.ok(row.overflow, 'the tabs overflow at 320');
  assert.deepEqual(row.buttons, [false, true], 'at the start only the end button shows');
  await page.locator('#h5-settings-tabs .MuiTabScrollButton-root').last().tap();
  await page.waitForFunction(() => document.querySelector('#h5-settings-tabs .MuiTabs-scroller').scrollLeft > 0);
  await assertFits(page, `320${zh ? ' zh' : ''} folded`);
  if (zh) {
    const tabs = await page.locator('#h5-settings-tabs [role="tab"]').allInnerTexts();
    assert.deepEqual(tabs.map(text => text.replace(/\s+/g, ' ').trim()), ['\u5171\u4eab', 'Away \u79bb\u7ebf', 'K01', 'Old Mac \u8bf7\u5148\u5347\u7ea7 Old Mac', 'Sleeping \u79bb\u7ebf', 'T01 \u672c\u673a']);
    assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), '\u8fd9\u91cc\u7684\u4fee\u6539\u4f1a\u590d\u5236\u5230\u6240\u6709\u5173\u8054\u8bbe\u5907');
    await chooseTab(page, 'local');
    assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), '\u53ea\u6709\u672c\u673a\u4f7f\u7528\u8fd9\u4e9b\u8bbe\u7f6e');
    await chooseTab(page, '5');
    assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'Sleeping \u5df2\u79bb\u7ebf\u3002\u7b49\u5b83\u91cd\u65b0\u4e0a\u7ebf\u540e\u624d\u80fd\u518d\u8bfb\u53d6\u548c\u4fdd\u5b58\u5b83\u7684\u8bbe\u7f6e\u3002');
    await chooseTab(page, '2');
    await openGroup(page, 'info');
    await page.waitForFunction(() => document.querySelectorAll('.h5-shown-device').length === 1);
    assert.equal(await page.locator('#h5-sec-task-list-devices-title').innerText(), '\u5728\u4efb\u52a1\u5217\u8868\u4e2d\u663e\u793a');
    assert.equal(await page.locator('.h5-shown-device[data-device="remote:2"] .h5-engine-visible-input').getAttribute('aria-label'), '\u5728\u4efb\u52a1\u5217\u8868\u4e2d\u663e\u793a K01');
  }
  for (const value of ['shared', 'local', '2']) {
    if (await chosenTab(page) !== value) await chooseTab(page, value);
    await partsOfTab(page);
    await assertFits(page, `320${zh ? ' zh' : ''} ${value}`);
  }
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testTabs(browser);
    await testRememberedDisabled(browser);
    await testOpenSettings(browser);
    await testSearchAndPointer(browser);
    await testSyncOff(browser);
    await testNarrow(browser, false);
    await testNarrow(browser, true);
    console.log('h5 settings tabs browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
