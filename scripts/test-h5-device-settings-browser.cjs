// Browser test of a linked device's tab at the top of the settings sheet (scripts/h5-shell/DeviceTarget.jsx, SettingsTabs.jsx, settings-tabs.mjs,
// device-target.mjs) in real Chromium, with the server mocked:
// - phone 390: the tabs are Shared, This device, K01 and an older device (disabled, "Update Old Mac first"); the K01 tab makes the per-device parts
//   read and write through /api/device-settings/2/... (peer file access, working directory, the plugins on K01), the
//   pills that would only repeat "K01 only" are left out, the shared parts are not in the tab (Shared reads and saves this device's /api routes, the
//   window language too), and the parts that cannot be changed from here (link a device, Advanced, access mode, authenticator, CLI tokens, setup
//   guide, listeners) show "Open K01's own page to change this". Nothing is wider than the screen.
// - the tab is remembered in localStorage (and the device chosen in "Settings for" before the tabs is read once) and goes back to Shared when K01 is
//   no longer linked; a localStorage that throws is no error.
// - no linked device at all, and an older server (404): no tabs, every part on this device.
// - K01 in the device list but no linked device in the settings sync: the tabs are This device, K01 and Old Mac (no Shared), and K01's tab still
//   reads through /api/device-settings/2/....
// - Chinese 390: the tabs, the line under them and the note are translated.
// - "Company computer" (390): the switch of this machine and of each linked device in the device list, its line, the pill of a marked machine and the
//   note of its tab, the PUT of this machine (/api/device-tier) and of K01 (/api/device-settings/2/device-tier), a failed save putting the switch back
//   with the reason on the row, and the disabled switch of a device that is too old or offline.
// - "Public address" (Settings → Info): empty, valid, invalid and an older K01 (disabled with the reason), the saved value normalised, K01's through
//   /api/device-settings/2/public-address/settings, and the Chinese texts.
// H5_SHOT_DIR=<dir> saves 390px (3x) screenshots of the sheet with K01 chosen.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openGroup: openSettingsGroup, backToList, groupShown, openPluginPage, closePluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { unmarked } = require('./browser-test-text.cjs');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const SHARED = ['translate', 'voice', 'oss', 'oss-agent-access', 'attention-summary', 'notify-rules', 'notifier-plugins', 'widget-language', 'task-list-devices'];
const DEVICE = ['workdir', 'access', 'authenticator', 'engine-name', 'widget-enabled', 'peer-fs', 'restart'];

// `devices`: the answer of GET /api/device-settings/devices, or null for an older server (404).
// `peers`: the linked devices of the settings sync, or null for an older server (404).
// `tier`: { local, servers } for the "Company computer" test: this machine's flag (GET / PUT /api/device-tier; without it the route is 404, an older
// server) and the rows of /api/remote-servers. `window.failTier` makes the next saves of the flag fail.
function mockServer({ devices, scopes, brokenStorage, peers, tier }) {
  window.calls = [];
  window.localTier = tier ? tier.local : undefined;
  window.failTier = false;
  window.publicAddress = '';
  window.k01Address = '';
  window.k01Old = false;
  setInterval(() => { const accept = document.getElementById('h5-confirm-accept'); if (accept) accept.click(); }, 20); // the one confirm dialog (Confirm.jsx) is accepted at once
  window.devices = devices;
  if (brokenStorage) {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function getItem(key) { if (key.startsWith('t-agent.settings-')) throw new Error('denied'); return original.call(this, key); };
    Storage.prototype.setItem = function setItem() { throw new Error('denied'); };
  }
  const skills = home => ({ skills: ['t-attention', 'tcli'].map(name => ({ name, description: `The ${name} skill.`, claude: { installed: false, current: false, conflict: null, path: `${home}/.claude/skills/${name}/SKILL.md` } })), user: null });
  const local = {
    '/auth/me': { work_dir: null, effective_work_dir: '/home/t/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' },
    '/api/settings-sync': peers ? { supported: true, scopes, keys: [], peers } : null,
    '/api/oss/config': { enabled: false, hasAccessKeySecret: false },
    '/api/oss/agent-access': { enabled: true },
    '/api/agent-skills': skills('/home/t'),
    '/api/translate/config': { provider: 'deepseek', providers: { deepseek: { label: 'DeepSeek', hasApiKey: true, baseUrl: '', model: 'deepseek-chat' } } },
    '/api/speech/config': { keySource: 'saved', region: 'cn', regions: { cn: { label: 'China', endpoint: 'wss://cn.example/ws' } }, language: 'zh', languages: { zh: 'Chinese' }, model: 'asr-1', noiseThreshold: null, hotwords: '', vocabularyId: '', endpoint: '' },
    '/api/remote-servers': [{ id: 2, name: 'K01', base_url: 'tunnel://l1', status: 'online', remote_version: '2.119.0', can_rename: true, name_source: 'engine' }],
    '/api/service-links': { supported: true, links: [{ id: 'l1', name: 'K01', state: 'online', role: 'initiator', peer_url: 'http://10.0.0.2:14002', remote_server_id: 2 }] },
    '/api/system/version': { app_version: '2.119.0', boot_id: 'b1' },
    '/api/system/engine-name': { name: 'Home Mac', default_name: 'home-mac', custom: true },
    '/api/peer-fs/settings': { enabled: false },
    '/api/remote-tokens': [],
    '/api/attention/tokens': { tokens: [] },
    '/api/attention/settings/summary': { enabled: false, provider: 'deepseek', model: '', providers: [{ id: 'deepseek', label: 'DeepSeek', hasApiKey: true }] },
    '/api/attention/settings/guide': { dismissed: false, pageOnly: false, paired: false, tested: false, updatedAt: null },
    '/api/attention/plugins': { listeners: [{ name: 'claude', version: '1.0.0', description: 'Claude', loaded: true, error: null, enabled: true, statuses: {} }], notifiers: [] },
    '/api/attention/widget/settings': { enabled: true, language: 'auto', platform_supported: true, swiftc: true, running: true, building: false, last_error: null },
    '/api/attention/market': { plugins: [] },
    '/api/plugin-market/status': { supported: true, instance_id: 'i-home', name: 'Home Mac', plugins: [{ name: 'claude', kind: 'listener', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }, { name: 'widget', kind: 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }] },
    '/api/plugin-market/installed': { plugins: {} },
  };
  // K01, through the link.
  window.k01 = {
    '/auth/me': { work_dir: '/k01/work', effective_work_dir: '/k01/work' },
    '/auth/settings': { success: true, work_dir: '/k01/new' },
    '/peer-fs/settings': { enabled: true },
    '/agent-skills': skills('/Users/k'),
    '/attention/widget/settings': { enabled: false, language: 'auto', platform_supported: true, swiftc: true, running: false, building: false, last_error: null },
    '/plugin-market/status': { supported: true, instance_id: 'i-k01', name: 'K01', plugins: [{ name: 'claude', kind: 'listener', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }, { name: 'word-count', kind: 'listener', builtIn: false, installed: true, version: '0.3.0', origin: 'index', state: 'installed' }, { name: 'pager', kind: 'notifier', builtIn: false, installed: false, version: '', state: 'failed', code: 'GIT_FAILED', message: 'git fetch failed' }] },
  };
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const pathname = String(url).split('?')[0];
    const body = options.body ? JSON.parse(options.body) : undefined;
    window.calls.push({ method, url: pathname, body });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    // The public address (scripts/h5-shell/PublicAddress.jsx): this device's own value, and K01's through the link (older: the path is not allowed there).
    if (pathname === '/api/public-address/settings') {
      if (method === 'PUT') window.publicAddress = body.address;
      return reply({ address: window.publicAddress });
    }
    if (pathname === '/api/device-settings/2/public-address/settings') {
      if (window.k01Old) return reply({ error: 'DEVICE_SETTING_NOT_ALLOWED' }, 404);
      if (method === 'PUT') window.k01Address = body.address;
      return reply({ address: window.k01Address });
    }
    if (pathname === '/api/device-settings/devices') return window.devices ? reply(window.devices) : reply({ error: 'NOT_FOUND' }, 404);
    if (pathname === '/api/device-tier' && window.localTier !== undefined) {
      if (method === 'PUT' && window.failTier) return reply({ error: 'SAVE_FAILED', message: 'The flag could not be saved' }, 500);
      if (method === 'PUT') window.localTier = body.company_computer;
      return reply({ company_computer: window.localTier });
    }
    if (pathname === '/api/device-settings/2/device-tier' && method === 'PUT') {
      if (window.failTier) return reply({ error: 'REMOTE_OFFLINE' }, 502);
      for (const device of window.devices.devices) if (device.id === 2) device.company_computer = body.company_computer;
      return reply({ company_computer: body.company_computer });
    }
    if (pathname === '/api/remote-servers' && tier) return reply(tier.servers);
    const remote = /^\/api\/device-settings\/2(\/.*)$/.exec(pathname);
    if (remote) {
      if (method === 'PUT' && remote[1] === '/peer-fs/settings') window.k01['/peer-fs/settings'] = { enabled: body.enabled };
      const known = window.k01[remote[1]];
      return known ? reply(known) : reply({ error: 'DEVICE_SETTING_NOT_ALLOWED' }, 404);
    }
    if (pathname === '/api/settings-sync' && !local[pathname]) return reply({ error: 'NOT_FOUND' }, 404);
    const known = local[pathname];
    if (known && (method === 'GET' || method === 'PUT')) return reply(known);
    return reply({ error: 'NOT_FOUND' }, 404);
  };
}

const DEVICES = { devices: [{ id: 2, name: 'K01', online: true, supported: true }, { id: 3, name: 'Old Mac', online: true, supported: false }] };
const PEERS = [{ name: 'K01', online: true, supported: true, last_sync_at: new Date().toISOString(), last_error: null }];

// `stored`: the remembered tab; `old`: the device chosen in "Settings for" before the tabs.
// Since step 8 the Shared / device tab row is not at the top of the sheet: it is inside Engines, Account and security and Connection details.
const { openGroup: openGroupOf } = require('./settings-test-helper.cjs');
async function openEngines(page) {
  await openGroupOf(page, 'engines');
  await page.locator('#h5-settings-tabs').waitFor({ state: 'visible' });
}
async function openPage(browser, { width = 390, zh = false, devices = DEVICES, peers = PEERS, stored = null, old = null, brokenStorage = false, tier = null } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: SHOTS ? 3 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  await page.evaluate(([lang, tab, id]) => {
    if (lang) localStorage.setItem('ta-lang', lang);
    if (tab) localStorage.setItem('t-agent.settings-tab', tab); else localStorage.removeItem('t-agent.settings-tab');
    if (id) localStorage.setItem('t-agent.settings-device', id); else localStorage.removeItem('t-agent.settings-device');
  }, [zh ? 'zh' : '', stored, old]);
  await page.addStyleTag({ content: read('public/css/h5.css') });
  const scopes = Object.fromEntries([...SHARED.map(id => [id, 'shared']), ...DEVICE.map(id => [id, 'device']), ['telegram', 'telegram']]);
  await page.evaluate(mockServer, { devices, scopes, brokenStorage, peers, tier });
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  return { context, page, errors };
}

const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
async function openSheet(page) {
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await page.waitForFunction(() => window.calls.some(call => call.url === '/api/device-settings/devices') && window.calls.some(call => call.url === '/api/settings-sync'));
  await settled(page);
}
// Taps a tab and waits until it is the chosen one.
async function chooseTab(page, value) {
  if (!(await page.locator('#h5-settings-tabs').isVisible().catch(() => false))) await openEngines(page); // the tab row is inside the page of a group that has per-device parts
  const tab = page.locator(`#h5-settings-tab-${value}`);
  await tab.scrollIntoViewIfNeeded();
  await tab.tap();
  await page.waitForFunction(id => document.getElementById(`h5-settings-tab-${id}`).getAttribute('aria-selected') === 'true', value);
  await settled(page);
}
const chosenTab = page => page.evaluate(() => { const tab = document.querySelector('#h5-settings-tabs [role="tab"][aria-selected="true"]'); return tab ? tab.dataset.tab : null; });
// Shows a group, or leaves it when it is shown (on a phone: back to the group list, where the device tabs are).
async function toggleGroup(page, id) {
  if (await groupShown(page, id)) await backToList(page); else await openSettingsGroup(page, id);
}
const callsTo = (page, prefix) => page.evaluate(start => window.calls.filter(call => call.url.startsWith(start)).map(call => `${call.method} ${call.url}`), prefix);
async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const sheet = document.querySelector('#h5-settings-page[data-open]') || document.querySelector('#h5-settings .h5-layer') || document.getElementById('h5-settings');
    const inner = document.documentElement.clientWidth;
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    // A tab scrolled out of the tab row is clipped by the row's own scroller, which must fit.
    const clipped = el => Boolean(el.parentElement && el.parentElement.closest('.MuiTabs-scroller'));
    const outside = [...sheet.querySelectorAll('*')].filter(visible).filter(el => !clipped(el)).filter(el => { const r = el.getBoundingClientRect(); return r.right > inner + 0.5 || r.left < -0.5; }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName);
    return { outside, scroll: document.documentElement.scrollWidth - innerWidth };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.ok(result.scroll <= 0, `${label}: no horizontal page scroll`);
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

async function testChooseK01(browser) {
  const { context, page, errors } = await openPage(browser);
  await openSheet(page);
  await openEngines(page); // the tab row is drawn inside the pages that have per-device parts (Engines is the first of them)
  const tabs = await page.locator('#h5-settings-tabs [role="tab"]').evaluateAll(nodes => nodes.map(node => [node.dataset.tab, node.innerText.replace(/\s+/g, ' ').trim(), node.disabled || node.getAttribute('aria-disabled') === 'true']));
  assert.deepEqual(tabs, [['shared', 'Shared', false], ['2', 'K01', false], ['3', 'Old Mac Update Old Mac first', true], ['local', 'This device', false]], 'the devices by name, this one among them');
  assert.equal(await chosenTab(page), 'shared', 'Shared by default');
  await chooseTab(page, '2');
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'These settings are read and saved on K01');
  assert.equal(await page.evaluate(() => localStorage.getItem('t-agent.settings-tab')), '2');
  assert.equal(await page.locator('#h5-set-translation').isVisible(), false, 'Translation is a page of shared settings: not shown in the page of Engines');

  // Info (Engines): the working directory is K01's; the upload settings are in another page.
  await openSettingsGroup(page, 'info');
  await page.waitForFunction(() => document.getElementById('h5-workdir').value === '/k01/work');
  assert.equal(await page.locator('#h5-sec-workdir .h5-scope').count(), 0, 'no pill repeats "K01 only"');
  assert.equal(await page.locator('#h5-set-engines #h5-sec-oss').count(), 0, 'the upload settings are in Keys and storage, not in Engines');
  await page.locator('#h5-workdir').fill('/k01/new');
  await page.locator('#h5-workdir-save').tap();
  await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT' && call.url === '/api/device-settings/2/auth/settings'));
  assert.equal((await callsTo(page, '/auth/settings')).length, 0, 'not saved on this device');
  await assertFits(page, 'Info on K01');
  // "Plugins on this device": K01's plugins of the market and their state, read through the link; a row opens the plugin's page in Shared.
  // It is on the Engines page (the group `info` opens), below the device's information.
  await page.locator('#h5-device-plugins-line').waitFor();
  assert.equal(await page.locator('#h5-device-plugins-line').innerText(), '1 plugin installed · 1 failed to install');
  assert.deepEqual(await page.locator('#h5-device-plugins .h5-device-plugin').evaluateAll(rows => rows.map(row => [row.dataset.name, row.dataset.state])), [['word-count', 'installed'], ['pager', 'failed']]);
  assert.ok((await callsTo(page, '/api/device-settings/2/plugin-market/status')).length > 0);
  await shot(page, 'device-settings-info');
  assert.equal(await page.locator('#h5-set-agent-skills, #h5-set-plugin-management').count(), 0, 'no group of plugins in a device tab');
  await toggleGroup(page, 'info');

  // Devices: peer file access is K01's; linking and Advanced are changed on K01's own page; device names stay this device's.
  await toggleGroup(page, 'connection');
  await page.waitForFunction(() => document.getElementById('h5-peer-fs-enabled') && document.getElementById('h5-peer-fs-enabled').checked === true);
  assert.equal(await page.locator('#h5-sec-peer-fs .h5-scope').count(), 0);
  assert.equal(await page.locator('#h5-sec-rule-sync').count(), 0, 'the removed rules sync is gone');
  assert.equal(await page.locator('#h5-set-engines .h5-scope[data-setting="engine-name"] .h5-scope-label').innerText(), 'Device names: This device only', 'a pill that says something else stays');
  assert.equal(await page.locator('#h5-sec-settings-sync').count(), 0, 'the sync status is in Shared');
  assert.equal(await page.locator('#h5-link-remote').innerText(), 'Open K01’s own page to change this');
  assert.equal(await page.locator('#h5-link-generate').count(), 0);
  await page.locator('#h5-peer-fs-enabled').tap();
  await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT' && call.url === '/api/device-settings/2/peer-fs/settings' && call.body.enabled === false));
  await page.waitForFunction(() => document.getElementById('h5-peer-fs-enabled').checked === false);
  assert.deepEqual((await callsTo(page, '/api/peer-fs/settings')), [], 'this device\'s switch is never read or written');
  await toggleGroup(page, 'connection');
  await openSettingsGroup(page, 'connection-details'); // Advanced is in Connection details since step 8
  await page.locator('#h5-devices-advanced-toggle').tap();
  await page.locator('#h5-devices-advanced-remote').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-engine-connect-open').count(), 0);
  await assertFits(page, 'Devices on K01');
  await shot(page, 'device-settings-devices');
  await toggleGroup(page, 'connection');

  // The plugins and their pages are in Shared (Plugin market); K01's tab has nothing of them but the line in Info.
  assert.equal(await page.locator('#h5-attention-widget-language, #h5-attention-widget-enabled, #h5-guide-settings-remote').count(), 0);

  // Account and security: notes only.
  await toggleGroup(page, 'account-security');
  assert.equal(await page.locator('#h5-attention-tokens-remote').innerText(), 'Open K01’s own page to change this');
  assert.equal(await page.locator('#h5-attention-token-create').count(), 0);
  assert.equal(await page.locator('#h5-access-remote').innerText(), 'Open K01’s own page to change this');
  assert.equal(await page.locator('#h5-authenticator-remote').innerText(), 'Open K01’s own page to change this');
  assert.equal(await page.locator('#h5-access-switch').count(), 0);
  await assertFits(page, 'Account on K01');
  await toggleGroup(page, 'account-security');

  // Shared: this device's /api routes, the window language included.
  await chooseTab(page, 'shared');
  await toggleGroup(page, 'alibaba-cloud');
  await page.waitForFunction(() => document.getElementById('h5-oss-agent-enabled'));
  assert.ok((await callsTo(page, '/api/oss/config')).length > 0, 'shared parts read this device');
  await toggleGroup(page, 'alibaba-cloud');
  // The Desktop window's page: the shared language and the switch of this device (the engine that serves the page), both saved here.
  await openPluginPage(page, 'widget');
  await page.locator('#h5-attention-widget-language').waitFor();
  await page.locator('#h5-attention-widget-language').selectOption('zh');
  await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT' && call.url === '/api/attention/widget/settings' && call.body.language === 'zh'));
  assert.equal((await page.evaluate(() => window.calls.filter(call => call.method === 'PUT' && call.url.startsWith('/api/device-settings/') && call.body && call.body.language))).length, 0, 'the shared language is saved here');
  await page.locator('#h5-attention-widget-enabled').waitFor();
  assert.equal(await page.isChecked('#h5-attention-widget-enabled'), true, 'this device\'s switch, not K01\'s');
  await closePluginPage(page);
  await toggleGroup(page, 'plugins');

  // This device: the parts read this device again.
  await chooseTab(page, 'local');
  await toggleGroup(page, 'connection');
  await page.waitForFunction(() => window.calls.some(call => call.url === '/api/peer-fs/settings'));
  assert.equal(await page.locator('#h5-sec-peer-fs .h5-scope').count(), 0, 'no pill repeats "This device only"');
  assert.equal(await page.locator('#h5-link-generate').count(), 1);
  assert.equal(await page.evaluate(() => localStorage.getItem('t-agent.settings-tab')), 'local');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testRemembered(browser) {
  // Remembered: K01's tab is chosen again on the next visit.
  let opened = await openPage(browser, { stored: '2' });
  await openSheet(opened.page);
  await openEngines(opened.page);
  await opened.page.waitForFunction(() => document.querySelector('#h5-settings-tab-2[aria-selected="true"]'));
  await opened.context.close();
  // The device chosen in "Settings for" before the tabs is K01's tab.
  opened = await openPage(browser, { old: '2' });
  await openSheet(opened.page);
  await openEngines(opened.page);
  await opened.page.waitForFunction(() => document.querySelector('#h5-settings-tab-2[aria-selected="true"]'));
  await opened.context.close();
  // K01 is no longer linked: back to Shared, and the choice is forgotten.
  opened = await openPage(browser, { stored: '2', devices: { devices: [{ id: 5, name: 'K05', online: true, supported: true }] } });
  await openSheet(opened.page);
  await openEngines(opened.page);
  assert.equal(await chosenTab(opened.page), 'shared');
  assert.equal(await opened.page.evaluate(() => localStorage.getItem('t-agent.settings-tab')), null);
  assert.deepEqual(opened.errors, []);
  await opened.context.close();
  // A storage that throws: the tabs still work, nothing is remembered.
  opened = await openPage(browser, { brokenStorage: true });
  await openSheet(opened.page);
  await openEngines(opened.page);
  await chooseTab(opened.page, '2');
  await opened.page.locator('#h5-settings-tab-hint').waitFor();
  assert.deepEqual(opened.errors, []);
  await opened.context.close();
}

// No linked device, or an older server: no tabs, and the per-device parts are this device's even with K01 remembered.
async function testHidden(browser, { peers, devices }, label) {
  const { context, page, errors } = await openPage(browser, { peers, devices, stored: '2' });
  await openSheet(page);
  assert.equal(await page.locator('#h5-settings-tabs').count(), 0, `${label}: no tabs`);
  await toggleGroup(page, 'connection');
  await page.waitForFunction(() => window.calls.some(call => call.url === '/api/peer-fs/settings'));
  assert.equal((await callsTo(page, '/api/device-settings/2/')).length, 0, `${label}: nothing goes to K01`);
  assert.deepEqual(errors, []);
  await context.close();
}

// K01 is linked but the settings sync shares with nobody: the tabs are drawn without Shared, and K01's tab is still read through the link.
async function testWithoutSyncPeers(browser) {
  const { context, page, errors } = await openPage(browser, { peers: [], stored: '2' });
  await openSheet(page);
  await openEngines(page); // the tab row is drawn inside the pages that have per-device parts (Engines is the first of them)
  const tabs = await page.locator('#h5-settings-tabs [role="tab"]').evaluateAll(nodes => nodes.map(node => [node.dataset.tab, node.disabled || node.getAttribute('aria-disabled') === 'true']));
  assert.deepEqual(tabs, [['2', false], ['3', true], ['local', false]], 'the devices by name ("This device" of an older server after K01 and Old Mac)');
  assert.equal(await chosenTab(page), '2', 'the remembered K01 tab');
  await toggleGroup(page, 'connection');
  await page.waitForFunction(() => window.calls.some(call => call.url === '/api/device-settings/2/peer-fs/settings'));
  assert.equal((await callsTo(page, '/api/peer-fs/settings')).length, 0, 'nothing is read on this device for K01');
  await chooseTab(page, 'local');
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'Changes here are saved on this device');
  assert.deepEqual(errors, []);
  await context.close();
}

// "Company computer" in the Info group of each device's tab (Engines.jsx): the switch of the device of the tab only (this machine in "This device", K01 in K01's tab), with the
// pill in the device list of Connection. Old Mac (too old) and Away (offline) have no tab to change it in; their pills are still listed. Home Mac is this machine.
async function testCompanyComputer(browser) {
  const servers = [
    { id: 2, name: 'K01', base_url: 'tunnel://l1', status: 'online', remote_version: '2.142.0', can_rename: true, name_source: 'engine' },
    { id: 3, name: 'Old Mac', base_url: 'http://10.0.0.3:14002', status: 'online', remote_version: '2.100.0' },
    { id: 4, name: 'Away', base_url: 'http://10.0.0.4:14002', status: 'offline', remote_version: '2.142.0' },
  ];
  const devices = { devices: [
    { id: 2, name: 'K01', online: true, supported: true, company_computer: false },
    { id: 3, name: 'Old Mac', online: true, supported: false, company_computer: null },
    { id: 4, name: 'Away', online: false, supported: true, company_computer: true },
  ] };
  const { context, page, errors } = await openPage(browser, { devices, stored: 'local', tier: { local: false, servers } });
  await openSheet(page);
  await openEngines(page); // the tab row is drawn inside the pages that have per-device parts (Engines is the first of them)
  // The Info group of a tab (the Connection group lists the pills of all devices).
  const infoOf = async tab => {
    await chooseTab(page, tab);
    await openSettingsGroup(page, 'info');
    await page.locator('#h5-info-company').waitFor({ state: 'attached' });
  };
  const input = page.locator('#h5-info-company');
  const caption = () => page.locator('#h5-info-company-desc').innerText();
  const infoPill = () => page.locator('.h5-info-device .h5-engine-company-pill').count();
  const listPill = async engine => { await openSettingsGroup(page, 'connection'); return page.locator(`.h5-engine-row[data-engine="${engine}"] .h5-engine-company-pill`).count(); };
  const KEEPS = 'Keeps your personal data, such as learning progress.';
  await infoOf('local');
  // The two cards that name this machine say what each is.
  assert.equal(await page.locator('#h5-sec-device-info-title').textContent(), 'This device');
  assert.equal(await input.isChecked(), false);
  assert.equal(await input.isDisabled(), false);
  assert.equal(await caption(), KEEPS);
  assert.equal(await input.getAttribute('aria-label'), 'Company computer');
  assert.equal(await page.locator('#h5-sec-device-info .h5-engine-company').count(), 1, 'one switch: the device of the tab');
  await infoOf('2');
  assert.equal(await page.locator('#h5-sec-device-info-title').textContent(), 'Device details');
  assert.equal(await input.isChecked(), false);
  assert.equal(await input.isDisabled(), false);
  assert.equal(await caption(), KEEPS);
  assert.deepEqual([await listPill('local'), await listPill('2'), await listPill('3'), await listPill('4')], [0, 0, 0, 1], 'only the marked machine has the pill');
  assert.equal(await page.locator('.h5-engine-row[data-engine="4"] .h5-engine-company-pill').innerText(), 'Company computer');
  assert.equal(await page.locator('#h5-set-engines .h5-engine-row .h5-engine-company-input').count(), 0, 'the switches are in the device card, not in the device list');

  // K01 is marked: the PUT goes through the link, the pill and the line follow, the list is read again and K01's tab says so.
  const listReads = () => page.evaluate(() => window.calls.filter(call => call.url === '/api/device-settings/devices').length);
  await infoOf('2');
  const readsBefore = await listReads();
  await page.locator('#h5-sec-device-info .h5-engine-company').tap();
  await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT' && call.url === '/api/device-settings/2/device-tier' && call.body.company_computer === true));
  await page.waitForFunction(() => document.querySelector('.h5-info-device .h5-engine-company-pill'));
  assert.equal(await input.isChecked(), true);
  assert.equal(await caption(), 'Personal data stays on Home Mac. Kept here only while no other machine can be reached.');
  await page.waitForFunction(count => window.calls.filter(call => call.url === '/api/device-settings/devices').length > count, readsBefore);
  assert.equal((await callsTo(page, '/api/device-tier')).filter(call => call.startsWith('PUT')).length, 0, 'this machine is not changed');
  await assertFits(page, 'Info with K01 marked');
  await shot(page, 'device-tier-list');
  await page.waitForFunction(() => document.querySelector('#h5-settings-tab-2 .h5-settings-tab-note[data-company="true"]'));
  assert.equal(await page.locator('#h5-settings-tab-2 .h5-settings-tab-note').innerText(), 'Company computer');
  assert.equal(await listPill('2'), 1, 'the pill in the device list');

  // A failed save puts the switch back and says why on the card.
  await page.evaluate(() => { window.failTier = true; });
  await infoOf('local');
  await page.locator('#h5-sec-device-info .h5-engine-company').tap();
  await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT' && call.url === '/api/device-tier'));
  await page.locator('#h5-sec-device-info [role="status"]').waitFor();
  assert.equal(await page.locator('#h5-sec-device-info [role="status"]').innerText(), 'The flag could not be saved');
  await page.waitForFunction(() => document.getElementById('h5-info-company').checked === false);
  assert.equal(await infoPill(), 0);
  await infoOf('2');
  await page.locator('#h5-sec-device-info .h5-engine-company').tap();
  await page.waitForFunction(() => window.calls.filter(call => call.method === 'PUT' && call.url === '/api/device-settings/2/device-tier').length === 2);
  await page.waitForFunction(() => document.getElementById('h5-info-company').checked === true);
  assert.equal(await infoPill(), 1, 'K01 stays marked');
  assert.ok(await page.locator('#h5-sec-device-info [role="status"]').innerText(), 'the reason is on K01\'s card');

  // This machine is marked too: no normal machine is known, so the line names none.
  await page.evaluate(() => { window.failTier = false; });
  await infoOf('local');
  await page.locator('#h5-sec-device-info .h5-engine-company').tap();
  await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT' && call.url === '/api/device-tier' && call.body.company_computer === true) && document.querySelector('.h5-info-device .h5-engine-company-pill'));
  assert.equal(await page.evaluate(() => window.localTier), true);
  const GENERIC = 'Personal data stays on your other machines. Kept here only while none of them can be reached.';
  assert.equal(await caption(), GENERIC);
  await infoOf('2');
  assert.equal(await caption(), GENERIC);
  assert.deepEqual(errors, []);
  await context.close();
}

// "Public address" (PublicAddress.jsx, docs/design/public-address.md): the four states of the card, drawn in Settings → Connection details.
async function testPublicAddress(browser) {
  const { context, page, errors } = await openPage(browser, { stored: 'local' });
  await openSheet(page);
  await openSettingsGroup(page, 'connection-details');
  const input = page.locator('#h5-public-address-input');
  const save = page.locator('#h5-public-address-save');
  const helper = page.locator('#h5-public-address-helper');
  await input.waitFor();
  await page.waitForFunction(() => window.calls.some(call => call.method === 'GET' && call.url === '/api/public-address/settings'));
  assert.equal(await page.locator('#h5-sec-public-address-title').innerText(), 'Public address');
  assert.equal(await page.locator('#h5-public-address-input-label').innerText(), 'Public address (optional)');
  assert.equal(await input.getAttribute('placeholder'), 'https://t01.example.com');

  // Empty: today's behaviour. The helper says what links use now (the page's own address), Save is off.
  assert.equal(await input.inputValue(), '');
  assert.match(await helper.innerText(), /^Links open as http:\/\/app\.test\/h5\?proto=… \(this page’s own address\)\. Set an address when you reach T-Agent through a proxy\.$/);
  assert.equal(await save.isDisabled(), true);
  assert.equal(await page.locator('.h5-public-address-error').count(), 0);
  await assertFits(page, 'Public address, empty');
  await shot(page, 'public-address-empty');

  // A valid value: the helper switches as it is typed, Save turns on and sends the normalised address.
  await input.fill('https://t01.example.com/');
  assert.match(await helper.innerText(), /^Links open as https:\/\/t01\.example\.com\/h5\?proto=… in the browser, also from the Mac app\.$/);
  assert.equal(await save.isDisabled(), false);
  assert.ok((await save.evaluate(el => el.offsetHeight)) >= 44, 'a 44px Save');
  await shot(page, 'public-address-valid');
  await save.tap();
  await page.waitForFunction(() => window.publicAddress === 'https://t01.example.com');
  assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.method === 'PUT' && call.url === '/api/public-address/settings').map(call => call.body)), [{ address: 'https://t01.example.com' }]);
  await page.waitForFunction(() => document.getElementById('h5-public-address-input').value === 'https://t01.example.com');
  assert.equal(await save.isDisabled(), true, 'saved: nothing to save');

  // Invalid: red field, the reason, Save off, the helper keeps the saved address.
  await input.fill('t01.example.com/app');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.equal(await page.locator('.h5-public-address-error').innerText(), 'Use http:// or https:// and the address only: no path, no user name or password.');
  assert.match(await helper.innerText(), /^Links still open as https:\/\/t01\.example\.com\/h5\?proto=… until a valid address is saved\.$/);
  assert.equal(await save.isDisabled(), true);
  await shot(page, 'public-address-invalid');
  for (const bad of ['https://user:pw@t01.example.com', 'ftp://t01.example.com', 'https://t01.example.com?x=1']) {
    await input.fill(bad);
    assert.equal(await save.isDisabled(), true, bad);
  }
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.method === 'PUT' && call.url === '/api/public-address/settings').length), 1, 'nothing invalid is sent');

  // Clearing goes back to the page's own address.
  await input.fill('');
  assert.equal(await save.isDisabled(), false);
  assert.match(await helper.innerText(), /^Links open as http:\/\/app\.test\/h5\?proto=/);
  await save.tap();
  await page.waitForFunction(() => window.publicAddress === '');

  // K01 runs an older version: the field and Save are disabled with the reason, nothing is hidden.
  await page.evaluate(() => { window.k01Old = true; });
  await chooseTab(page, '2');
  await openSettingsGroup(page, 'connection-details');
  const older = page.locator('#h5-public-address-older');
  await older.waitFor();
  assert.equal((await older.innerText()).trim(), 'K01 runs an older version that cannot keep this setting. Update K01, then set its address here.');
  assert.equal(await input.isDisabled(), true);
  assert.equal(await save.isDisabled(), true);
  assert.equal(await page.locator('#h5-sec-public-address').isVisible(), true, 'the card stays');
  await assertFits(page, 'Public address, older K01');
  await shot(page, 'public-address-older');

  // K01 with the capability: its address is read and saved through the link.
  await page.evaluate(() => { window.k01Old = false; });
  await chooseTab(page, 'local');
  await chooseTab(page, '2');
  await openSettingsGroup(page, 'connection-details');
  await page.waitForFunction(() => { const node = document.getElementById('h5-public-address-input'); return node && !node.disabled; });
  assert.equal(await page.locator('#h5-public-address-older').count(), 0);
  assert.equal((await helper.innerText()).trim(), 'Not set: links use the address of the page they are opened from.');
  await input.fill('https://k01.example.com');
  await save.tap();
  await page.waitForFunction(() => window.k01Address === 'https://k01.example.com');
  assert.deepEqual(await page.evaluate(() => window.calls.filter(call => call.method === 'PUT' && call.url === '/api/device-settings/2/public-address/settings').map(call => call.body)), [{ address: 'https://k01.example.com' }]);
  assert.equal(await page.evaluate(() => window.publicAddress), '', 'this device’s own address is not touched');
  assert.deepEqual(errors, []);
  await context.close();

  // Chinese.
  const zh = await openPage(browser, { stored: 'local', zh: true });
  await openSheet(zh.page);
  await openSettingsGroup(zh.page, 'connection-details');
  await zh.page.locator('#h5-public-address-input').waitFor();
  assert.equal(await zh.page.locator('#h5-sec-public-address-title').innerText(), '\u516c\u5f00\u5730\u5740');
  assert.match(await zh.page.locator('#h5-public-address-helper').innerText(), /^\u94fe\u63a5\u5c06\u6253\u5f00\u4e3a http:\/\/app\.test\/h5\?proto=/);
  await zh.page.locator('#h5-public-address-input').fill('t01.example.com/app');
  assert.equal(await zh.page.locator('.h5-public-address-error').innerText(), '\u8bf7\u4f7f\u7528 http:// \u6216 https://\uff0c\u5e76\u4e14\u53ea\u5199\u5730\u5740\uff1a\u4e0d\u8981\u8def\u5f84\u3001\u7528\u6237\u540d\u6216\u5bc6\u7801\u3002');
  assert.deepEqual(zh.errors, []);
  await zh.context.close();
}

async function testChinese(browser) {
  const { context, page, errors } = await openPage(browser, { zh: true, stored: '2' });
  await openSheet(page);
  await openEngines(page);
  await page.locator('#h5-settings-tab-hint').waitFor();
  assert.equal(await page.locator('#h5-settings-tabs [role="tablist"]').getAttribute('aria-label'), '\u8bbe\u7f6e\u5bf9\u8c61');
  const tabs = await page.locator('#h5-settings-tabs [role="tab"]').allInnerTexts();
  assert.deepEqual(tabs.map(text => unmarked(text).replace(/\s+/g, ' ').trim()), ['\u5171\u4eab', 'K01', 'Old Mac \u8bf7\u5148\u5347\u7ea7 Old Mac', '\u672c\u673a'], 'by name; an older server without an engine name is placed by its label');
  assert.equal(unmarked(await page.locator('#h5-settings-tab-hint').innerText()), '\u8fd9\u4e9b\u8bbe\u7f6e\u4f1a\u8bfb\u53d6\u5e76\u4fdd\u5b58\u5230 K01');
  await openSettingsGroup(page, 'connection');
  await page.waitForFunction(() => document.getElementById('h5-link-remote'));
  assert.equal(await page.locator('#h5-link-remote').innerText(), '\u8bf7\u6253\u5f00 K01 \u81ea\u5df1\u7684\u9875\u9762\u6765\u4fee\u6539\u8fd9\u9879\u8bbe\u7f6e');
  await openSettingsGroup(page, 'info');
  assert.equal(await page.locator('#h5-info-company-desc').innerText(), '\u8bf7\u5148\u5347\u7ea7 K01', 'K01 without device:tier: "Update K01 first"');
  assert.equal(await page.locator('#h5-info-company').getAttribute('aria-label'), '\u516c\u53f8\u7535\u8111');
  await assertFits(page, 'zh Info on K01');
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testChooseK01(browser);
    await testRemembered(browser);
    await testHidden(browser, { peers: [], devices: { devices: [] } }, 'no linked device');
    await testHidden(browser, { peers: null, devices: null }, 'an older server');
    await testWithoutSyncPeers(browser);
    await testCompanyComputer(browser);
    await testPublicAddress(browser);
    await testChinese(browser);
    console.log('h5 device settings browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
