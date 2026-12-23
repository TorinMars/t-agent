// Browser test of the Shared / device tab row (scripts/h5-shell/SettingsTabs.jsx, DeviceTarget.jsx, settings-tabs.mjs, Form.jsx) in real Chromium, with the server mocked. Since step 8
// of layout C the row is drawn inside the pages that hold parts of both kinds (Engines, Account and security, Connection details), not at the top of the sheet.
// Reading and saving through a linked device's tab is scripts/test-h5-device-settings-browser.cjs; the pills inside the tabs are scripts/test-h5-settings-scope-browser.cjs.
// - phone 390: the tabs are Shared, this device, K01, an older device (disabled), an offline unknown device (disabled) and an offline one with the feature (enabled, the line says so);
//   Engines draws the shared parts in Shared (main engine, settings sync) and the per-device ones in a device tab; a page with parts of one kind only says so in a tab of the other kind.
// - a page of one kind (Keys and storage, Translation and voice input) has no tab row and is the same in every tab.
// - a remembered tab of a device that cannot be chosen now falls back to Shared and stays remembered.
// - `ui.actions.openSettings(id)` moves to the tab that holds the part in a page with the row, and never moves it for a page without.
// - find a setting: a result names its page and tab; the question before a tab change that loses an edit.
// - the settings sync turned off: no Shared tab; this device's tab draws every part.
// - phone 320 and Chinese: the tab row scrolls with its buttons, nothing is wider than the screen, the texts are translated.
// H5_SHOT_DIR=<dir> saves 390px (3x) screenshots of Engines in each tab.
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

// Since step 8 the Shared / device tab row is not at the top of the sheet: it is inside Engines, Account and security and Connection details.
const { openGroup: openGroupOf } = require('./settings-test-helper.cjs');
async function openEngines(page) {
  await openGroupOf(page, 'engines');
  await page.locator('#h5-settings-tabs').waitFor({ state: 'visible' });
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
  await openEngines(page); // the tab row is drawn inside the pages that have per-device parts (Engines is the first of them)
  await settled(page);
}
async function chooseTab(page, value) {
  if (!(await page.locator('#h5-settings-tabs').isVisible().catch(() => false))) await openEngines(page); // the tab row is inside the page of a group that has per-device parts
  const tab = page.locator(`#h5-settings-tab-${value}`);
  await tab.scrollIntoViewIfNeeded();
  await tab.tap();
  await page.waitForFunction(id => document.getElementById(`h5-settings-tab-${id}`).getAttribute('aria-selected') === 'true', value);
  await settled(page);
}
const chosenTab = page => page.evaluate(() => document.querySelector('#h5-settings-tabs [role="tab"][aria-selected="true"]').dataset.tab);
const openGroup = (page, id) => openSettingsGroup(page, id);
async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const sheet = document.querySelector('#h5-settings-page[data-open]') || document.querySelector('#h5-settings .h5-layer');
    const inner = document.documentElement.clientWidth;
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).opacity !== '0'; };
    const clipped = el => Boolean(el.parentElement && el.parentElement.closest('.MuiTabs-scroller'));
    const outside = [...sheet.querySelectorAll('*')].filter(visible).filter(el => !clipped(el) && !el.closest('.MuiTouchRipple-root')).filter(el => { const r = el.getBoundingClientRect(); return r.right > inner + 0.5 || r.left < -0.5; }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName);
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

const shown = (page, selector) => page.evaluate(sel => [...document.querySelectorAll(sel)].some(el => el.getBoundingClientRect().height > 0), selector);
// The marks of Engines: the shared parts (the main engine card, the settings sync status) and the per-device ones (the working directory, the device name list).
const SHARED_MARKS = ['#h5-sec-settings-sync'];
const DEVICE_MARKS = ['#h5-sec-workdir'];
async function marksOf(page, marks) {
  const found = [];
  for (const selector of marks) if (await shown(page, `#h5-set-engines ${selector}`)) found.push(selector);
  return found;
}

// A chosen tab is marked at once, but its working directory is drawn empty until that device's read answers, and MUI shows the row's scroll buttons only
// after it has measured the tabs: wait for what is read next. The assertion after the wait is the check (a value that never comes fails there, with what
// the page holds).
const WORKDIR = { local: '/home/t/tasks', 2: '/k01/work' };
async function workdirShows(page, expected) {
  await page.waitForFunction(value => document.getElementById('h5-workdir')?.value === value, expected, { timeout: 10000 }).catch(() => {});
  assert.equal(await page.locator('#h5-workdir').inputValue(), expected);
}
const scrollRow = page => page.evaluate(() => {
  const scroller = document.querySelector('#h5-settings-tabs .MuiTabs-scroller');
  const buttons = [...document.querySelectorAll('#h5-settings-tabs .MuiTabScrollButton-root')].map(el => getComputedStyle(el).opacity !== '0' && el.getBoundingClientRect().width > 0);
  return { overflow: scroller.scrollWidth > scroller.clientWidth, buttons };
});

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
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'Changes here are copied to every linked device');
  // The row is drawn once, in the shown page, under its description.
  assert.equal(await page.locator('#h5-settings-tabs').count(), 1);
  assert.equal(await page.locator('#h5-set-keys-storage .h5-group-tabs, #h5-set-translation .h5-group-tabs').count(), 0, 'a page of one kind has no row');
  // Shared: the shared parts of Engines; a device tab: the per-device ones.
  assert.deepEqual(await marksOf(page, SHARED_MARKS.concat(DEVICE_MARKS)), SHARED_MARKS, 'Shared: the main engine, not the working directory');
  await assertFits(page, '390 shared');
  await shot(page, 'settings-tabs-shared-390');
  for (const value of ['local', '2']) {
    await chooseTab(page, value);
    assert.deepEqual(await marksOf(page, SHARED_MARKS.concat(DEVICE_MARKS)), DEVICE_MARKS, `${value}: the working directory, not the main engine`);
    await workdirShows(page, WORKDIR[value]); // the layout is checked with the values in it
    await assertFits(page, `390 ${value}`);
    await shot(page, `settings-tabs-${value}-390`);
  }
  // K01: its own values, and the notes for what is changed on its own page.
  await workdirShows(page, WORKDIR[2]);
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'These settings are read and saved on K01');
  // A page with parts of one kind says so in a tab of the other kind: Connection details has device parts only.
  await chooseTab(page, 'shared');
  await openSettingsGroup(page, 'connection-details');
  assert.equal(await chosenTab(page), 'local', 'a page opens on a tab that has something of it');
  assert.equal(await page.locator('#h5-set-connection-details-empty').count(), 0);
  await chooseTab(page, 'shared');
  assert.equal(await page.locator('#h5-set-connection-details-empty').innerText(), 'These settings belong to each device. Choose a device above.');
  await chooseTab(page, 'local');
  assert.equal(await page.locator('#h5-set-connection-details-empty').count(), 0);
  // The tab stays when the page changes; the one-kind pages are drawn whichever tab is chosen (their parts are of their kind).
  await openSettingsGroup(page, 'keys-storage');
  assert.equal(await shown(page, '#h5-set-keys-storage #h5-sec-oss'), true, 'Keys and storage in a device tab: the shared settings, as they are');
  assert.equal(await page.evaluate(() => document.querySelector('#h5-set-keys-storage .h5-scope') === null), true, 'no pill repeats what the page says');
  // A disabled tab cannot be chosen; an offline device that has the feature can, and the line under the tabs says it is offline.
  await openSettingsGroup(page, 'engines');
  await chooseTab(page, '2');
  await page.locator('#h5-settings-tab-3').tap({ force: true }).catch(() => {});
  assert.equal(await chosenTab(page), '2', 'an older device cannot be chosen');
  await chooseTab(page, '5');
  assert.equal((await page.locator('#h5-settings-tab-hint').innerText()).replace(/\u2063/g, ''), 'Sleeping is offline. Its settings can be read and saved again once it is back online.');
  // The arrow keys move between the tabs, Enter chooses one.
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
  const groupOpen = id => page.waitForFunction(group => !document.getElementById(`h5-set-${group}`).hidden && document.getElementById('h5-settings-page').hasAttribute('data-open'), id);
  const tabChosen = value => page.waitForFunction(id => document.getElementById(`h5-settings-tab-${id}`).getAttribute('aria-selected') === 'true', value);
  // A per-device part from code: this device's tab, even with K01 remembered; the page opens on the part.
  await openSheet(page, { id: 'workdir', seq: 1 });
  await groupOpen('engines');
  await tabChosen('local');
  await page.waitForFunction(() => document.getElementById('h5-workdir').value === '/home/t/tasks');
  // A shared part of Engines: Shared.
  await page.evaluate(() => window.H5UI.actions.openSettings('main-engine'));
  await tabChosen('shared');
  // An old alias of a per-device part: this device's tab, with Link a device.
  await page.evaluate(() => window.H5UI.actions.openSettings('service-links'));
  await tabChosen('local');
  await page.waitForFunction(() => document.getElementById('h5-sec-link'));
  // A group stays on the chosen device's tab when it has parts for it.
  await chooseTab(page, '2');
  await page.evaluate(() => window.H5UI.actions.openSettings('devices'));
  await groupOpen('engines');
  assert.equal(await chosenTab(page), '2');
  // The pages of one kind never move the tab: Translation, Keys and storage, the app pages.
  await page.evaluate(() => window.H5UI.actions.openSettings('translate'));
  await groupOpen('translation');
  await page.evaluate(() => window.H5UI.actions.openSettings('oss'));
  await groupOpen('keys-storage');
  await openSettingsGroup(page, 'engines');
  assert.equal(await chosenTab(page), '2', 'the tab is where it was');
  await page.evaluate(() => window.H5UI.actions.openSettings('browser-ext'));
  await page.locator('.h5-plugin-page[data-page="app:browser"] #h5-sec-browser-ext').waitFor();
  await closePluginPage(page);
  // Account and security: a per-device part moves to this device's tab, the alerts to Shared.
  await page.evaluate(() => window.H5UI.actions.openSettings('account'));
  await groupOpen('account-security');
  await page.evaluate(() => window.H5UI.actions.openSettings('access-alerts'));
  await tabChosen('shared');
  await page.evaluate(() => window.H5UI.actions.openSettings('access-devices'));
  await tabChosen('local');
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
  // A result names its page; a part of a page with the row names the tab that holds it, and opens that tab even from another.
  await search.fill('passkey');
  await page.locator('#h5-settings-result-passkeys').waitFor();
  assert.equal(await page.locator('#h5-settings-result-passkeys').innerText(), 'Passkeys · Account and security · T01');
  await search.fill('bucket');
  assert.equal(await page.locator('#h5-settings-result-oss').innerText(), 'Alibaba Cloud OSS · Keys and storage');
  assert.equal(await page.locator('#h5-settings-result-cos').innerText(), 'Tencent Cloud COS · Keys and storage');
  await search.fill('passkey');
  await page.locator('#h5-settings-result-passkeys').tap();
  await page.waitForFunction(() => document.getElementById('h5-settings-tab-local').getAttribute('aria-selected') === 'true');
  await page.waitForFunction(() => { const node = document.getElementById('h5-set-account-security'); return node && !node.hidden && document.getElementById('h5-sec-passkeys').getBoundingClientRect().top < 600; });
  assert.equal(await search.inputValue(), '', 'a choice empties the field');
  // An edit that the change of tab would lose is asked about: Keep editing stays, Discard changes the tab.
  await openSettingsGroup(page, 'engines');
  await chooseTab(page, 'local');
  await workdirShows(page, WORKDIR.local); // typing before the read answers would be replaced by it
  await page.fill('#h5-workdir', '/edited/dir');
  await page.locator('#h5-settings-tab-shared').tap();
  await page.locator('#h5-confirm').waitFor({ state: 'visible' });
  const asked = await answerConfirm(page, false, { touch: true });
  assert.match(asked, /Discard changes\?/);
  assert.match(asked, /Working directory has edits that are not saved\./);
  assert.equal(await chosenTab(page), 'local', 'Keep editing stays on the tab');
  await page.locator('#h5-settings-tab-shared').tap();
  await answerConfirm(page, true, { touch: true });
  await page.waitForFunction(() => document.getElementById('h5-settings-tab-shared').getAttribute('aria-selected') === 'true');
  assert.deepEqual(errors, []);
  await context.close();
}

// The settings sync turned off on this service, K01 still linked: the tabs are this device, K01 and the others, without Shared; this device's tab draws every part of a page.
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
  assert.deepEqual(await marksOf(page, SHARED_MARKS.concat(DEVICE_MARKS)), DEVICE_MARKS.concat(SHARED_MARKS).sort((a, b) => SHARED_MARKS.concat(DEVICE_MARKS).indexOf(a) - SHARED_MARKS.concat(DEVICE_MARKS).indexOf(b)).filter(mark => mark !== '#h5-sec-settings-sync'), 'the device parts; the main engine has nothing to show without the sync');
  assert.equal(await page.locator('#h5-sec-settings-sync').count(), 0, 'no "Settings sync" status line');
  assert.equal(await page.locator('.h5-scope').count(), 0, 'no pill says a change is copied');
  await workdirShows(page, WORKDIR.local);
  await assertFits(page, '390 sync off local');
  // K01 can be chosen: its per-device parts, read on K01.
  await chooseTab(page, '2');
  await workdirShows(page, WORKDIR[2]);
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'These settings are read and saved on K01');
  assert.ok((await page.evaluate(() => window.calls.map(call => call.url))).includes('/api/device-settings/2/auth/me'), 'K01 is read through the link');
  await assertFits(page, '390 sync off K01');
  // A shared part opened from code stays on this device: there is no Shared tab to move to.
  await page.evaluate(() => window.H5UI.actions.openSettings('main-engine'));
  await page.waitForFunction(() => document.getElementById('h5-settings-tab-local').getAttribute('aria-selected') === 'true');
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
  await page.waitForFunction(() => {
    const [start, end] = [...document.querySelectorAll('#h5-settings-tabs .MuiTabScrollButton-root')].map(el => getComputedStyle(el).opacity !== '0' && el.getBoundingClientRect().width > 0);
    return start === false && end === true;
  }, null, { timeout: 10000 }).catch(() => {});
  const row = await scrollRow(page);
  assert.ok(row.overflow, 'the tabs overflow at 320');
  assert.deepEqual(row.buttons, [false, true], 'at the start only the end button shows');
  await page.locator('#h5-settings-tabs .MuiTabScrollButton-root').last().tap();
  await page.waitForFunction(() => document.querySelector('#h5-settings-tabs .MuiTabs-scroller').scrollLeft > 0);
  await assertFits(page, `320${zh ? ' zh' : ''} folded`);
  if (zh) {
    const names = await page.locator('#h5-settings-tabs [role="tab"]').allInnerTexts();
    assert.deepEqual(names.map(text => text.replace(/\u2063/g, '').replace(/\s+/g, ' ').trim()), ['\u5171\u4eab', 'Away \u79bb\u7ebf', 'K01', 'Old Mac \u8bf7\u5148\u5347\u7ea7 Old Mac', 'Sleeping \u79bb\u7ebf', 'T01 \u672c\u673a']);
    assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), '\u8fd9\u91cc\u7684\u4fee\u6539\u4f1a\u590d\u5236\u5230\u6240\u6709\u5173\u8054\u8bbe\u5907');
    await chooseTab(page, 'local');
    assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), '\u53ea\u6709\u672c\u673a\u4f7f\u7528\u8fd9\u4e9b\u8bbe\u7f6e');
    await chooseTab(page, '5');
    assert.equal((await page.locator('#h5-settings-tab-hint').innerText()).replace(/\u2063/g, ''), 'Sleeping \u5df2\u79bb\u7ebf\u3002\u7b49\u5b83\u91cd\u65b0\u4e0a\u7ebf\u540e\u624d\u80fd\u518d\u8bfb\u53d6\u548c\u4fdd\u5b58\u5b83\u7684\u8bbe\u7f6e\u3002');
    await chooseTab(page, '2');
    await page.waitForFunction(() => document.querySelectorAll('.h5-shown-device').length === 1);
    assert.equal(await page.locator('#h5-sec-task-list-devices-title').innerText(), '\u5728\u4efb\u52a1\u5217\u8868\u4e2d\u663e\u793a');
    assert.equal((await page.locator('.h5-shown-device[data-device="remote:2"] .h5-engine-visible-input').getAttribute('aria-label')).replace(/\u2063/g, ''), '\u5728\u4efb\u52a1\u5217\u8868\u4e2d\u663e\u793a K01');
  }
  for (const value of ['shared', 'local', '2']) {
    if (await chosenTab(page) !== value) await chooseTab(page, value);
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
