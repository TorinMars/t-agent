// Browser test of the main engine on the settings sheet (scripts/h5-shell/MainEngine.jsx, DeviceTarget.jsx CoreLock, SettingsTabs.jsx, core-fetch.mjs) in
// real Chromium, with the server mocked ("The Shared tab and the main engine" in docs/design/linked-device-settings.md):
// - phone 390, no main engine yet: the line under the tabs says to choose one, the core parts of the Shared tab are read-only (their values stay in view) and
//   the Main engine card still works: a company computer and an older engine are disabled with their reasons, choosing another engine asks first
//   (Cancel sends nothing), then PUT /api/main-engine, and the parts unlock at once.
// - another engine is the main one: the Shared tab reads and writes through /api/main-settings/..., never its own /api/... path; a page the main engine
//   answers whole (the defaults of new sessions) keeps this engine's own fields.
// - the main engine offline, not linked or older: this engine's copy, read-only, with the line for each; a write that finds the main engine offline says so
//   and locks the parts; nothing is ever written on this engine.
// - this device is the main engine: its own routes, no forwarding, its own line.
// - without a Shared tab (the sync has no peer): no card, nothing locked.
// - Chinese 390, and 1440 wide: the lines and the dialog are translated, nothing is wider than the screen, the select and the buttons are 44px targets on a phone.
// H5_SHOT_DIR=<dir> saves screenshots (390 at 3x).
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openRow, openGroup, backToList } = require('./settings-test-helper.cjs');
const { settled } = require('./browser-test-wait.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const CANDIDATES = [
  { instance_id: 't01', name: 'T01', self: true, online: true, supported: true, company_computer: false, reason: null },
  { instance_id: 'k01', name: 'K01', self: false, online: true, supported: true, company_computer: false, reason: null },
  { instance_id: 'w01', name: 'Work PC', self: false, online: true, supported: true, company_computer: true, reason: 'company_computer' },
  { instance_id: 'o01', name: 'Old Mac', self: false, online: true, supported: false, company_computer: false, reason: 'unsupported' },
];
const MAIN_K01 = { instance_id: 'k01', name: 'K01', self: false, online: true, linked: true, supported: true };
const view = main => ({ main, candidates: CANDIDATES });
const SHARED = ['translate', 'voice', 'oss', 'oss-agent-access', 'attention-summary', 'notify-rules', 'notifier-plugins', 'widget-language', 'agent-config', 'main-engine', 'task-list-devices', 'access-alerts', 'learn-enabled', 'agent-backends'];

const LINE = {
  none: 'Choose the main engine first. Shared settings are changed on it and sent to every engine.',
  k01: 'Changes are saved on K01, the main engine, and sent to every engine.',
  self: 'This device is the main engine. Changes here are sent to every engine.',
  offline: 'K01, the main engine, is offline. Shared settings can be changed when it is back.',
  unlinked: 'This device is not linked to K01, the main engine. Link it to change shared settings.',
  older: 'Update K01 to change shared settings.',
};

// `peers`: whether the settings sync shares with a linked device (a Shared tab exists).
function mockServer({ scopes, initial, peers }) {
  window.calls = [];
  window.mainView = initial;
  window.mainFail = null; // { status, error }: what /api/main-settings answers instead of the main engine's data
  const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const data = {
    local: {
      '/api/translate/config': { provider: 'deepseek', providers: { deepseek: { label: 'DeepSeek', hasApiKey: true, baseUrl: '', model: 'local-model' } } },
      '/api/agent-config': { schema_version: 1, defaults: { claude: { model: 'sonnet' } }, overrides: { local: 1 }, status: {}, servers: [{ key: 'local', name: 'T01', local: true }] },
      '/api/oss/config': { providers: { oss: {}, cos: {} }, uploadProvider: '' },
      '/api/oss/agent-access': { enabled: true },
    },
    main: {
      '/api/main-settings/translate/config': { provider: 'deepseek', providers: { deepseek: { label: 'DeepSeek', hasApiKey: true, baseUrl: '', model: 'main-model' } } },
      '/api/main-settings/agent-config': { schema_version: 1, defaults: { claude: { model: 'opus' } }, overrides: { main: 1 }, status: {}, servers: [{ key: 'main', name: 'K01', local: true }] },
      '/api/main-settings/oss/config': { providers: { oss: {}, cos: {} }, uploadProvider: '' },
      '/api/main-settings/oss/agent-access': { enabled: false },
    },
  };
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const pathname = String(url).split('?')[0];
    window.calls.push({ method, url: pathname, body: options.body ? JSON.parse(options.body) : null });
    if (pathname === '/api/main-engine') {
      if (method === 'PUT') {
        const id = JSON.parse(options.body).instance_id;
        const found = window.mainView.candidates.find(entry => entry.instance_id === id);
        window.mainView = { ...window.mainView, main: { instance_id: id, name: found.name, self: found.self, online: found.online, linked: true, supported: found.supported } };
      }
      return reply(window.mainView);
    }
    if (pathname.startsWith('/api/main-settings/')) {
      if (window.mainFail) return reply({ error: window.mainFail.error }, window.mainFail.status);
      if (method !== 'GET') return reply({ saved: true });
      return data.main[pathname] ? reply(data.main[pathname]) : reply({ error: 'NOT_FOUND' }, 404);
    }
    if (pathname === '/api/settings-sync') {
      return reply({ supported: true, scopes, keys: [], peers: peers ? [{ name: 'K01', online: true, supported: true, last_sync_at: new Date().toISOString(), last_error: null }] : [] });
    }
    if (pathname === '/api/device-settings/devices') return reply({ devices: [{ id: 2, name: 'K01', online: true, supported: true }] });
    const known = { ...data.local, '/auth/me': { work_dir: null, effective_work_dir: '/home/t/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' }, '/api/system/version': { app_version: '2.121.0', boot_id: 'b1' } }[pathname];
    if (known && (method === 'GET' || method === 'PUT')) return reply(known);
    if (method === 'GET' && /^\/api\/(access\/|attention|remote-|service-links|shared-rules|peer-fs|agent-skills|browser|system\/)/.test(pathname)) return reply({});
    return reply({ error: 'NOT_FOUND' }, 404);
  };
}

// Since step 8 the Shared / device tab row is not at the top of the sheet: it is inside Engines, Account and security and Connection details.
const { openGroup: openGroupOf } = require('./settings-test-helper.cjs');
async function openEngines(page) {
  await openGroupOf(page, 'engines');
  await page.locator('#h5-settings-tabs').waitFor({ state: 'visible' });
}
async function openPage(browser, { width = 390, zh = false, main = null, peers = true } = {}) {
  const wide = width >= 900;
  const context = await browser.newContext({ viewport: { width, height: wide ? 900 : 800 }, hasTouch: !wide, isMobile: !wide, deviceScaleFactor: SHOTS && !wide ? 3 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  await page.evaluate(lang => { if (lang) localStorage.setItem('ta-lang', lang); }, zh ? 'zh' : '');
  await page.addStyleTag({ content: read('public/css/h5.css') });
  const scopes = Object.fromEntries(SHARED.map(id => [id, 'shared']));
  await page.evaluate(mockServer, { scopes, initial: view(main), peers });
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  await page.evaluate(() => {
    window.H5UI.set({ sources: [{ key: 'local', label: '', name: 'T01', offline: false, hidden: false, listed: true, instanceId: null, capabilities: null }], hiddenDevices: { supported: true, keys: [] } });
    window.H5UI.actions.setDeviceVisible = async () => {};
  });
  return { context, page, errors };
}

async function openSheet(page) {
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true, settingsTarget: null }));
  await openEngines(page); // the tab row is drawn inside the pages that have per-device parts (Engines is the first of them)
  await settled(page);
}
// The line under the tab row is in Engines (the page that holds the main engine card); other pages have no tab row.
const hint = async page => { await openGroup(page, 'engines'); return page.locator('#h5-settings-tab-hint').innerText(); };
const calls = page => page.evaluate(() => window.calls.filter(call => call.url !== '/api/main-engine' || call.method === 'PUT').map(call => `${call.method} ${call.url}`));
const clearCalls = page => page.evaluate(() => { window.calls.length = 0; });
const lockedCount = page => page.evaluate(() => document.querySelectorAll('.h5-main-locked').length);
const isDisabled = (page, selector) => page.evaluate(id => document.querySelector(id).matches(':disabled'), selector);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

async function openTranslate(page) {
  await openGroup(page, 'translation');
  await page.waitForFunction(() => document.getElementById('h5-tr-model') && document.getElementById('h5-tr-model').value !== '');
}
const modelOf = page => page.locator('#h5-tr-model').inputValue();

async function assertFits(page, label, touch) {
  const result = await page.evaluate(() => {
    const sheet = document.querySelector('#h5-settings-page[data-open]') || document.querySelector('#h5-settings .h5-layer') || document.getElementById('h5-settings');
    const inner = document.documentElement.clientWidth;
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const outside = [...sheet.querySelectorAll('*')].filter(visible).filter(el => !el.closest('.MuiTabs-scroller')).filter(el => { const r = el.getBoundingClientRect(); return r.right > inner + 0.5 || r.left < -0.5; }).map(el => el.id || String(el.className).slice(0, 40));
    const small = [...sheet.querySelectorAll('#h5-main-engine-select')].filter(visible)
      .map(el => ({ id: el.id || el.className, height: el.getBoundingClientRect().height })).filter(item => item.height < 43.5);
    return { outside, small, scroll: document.documentElement.scrollWidth - innerWidth };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.ok(result.scroll <= 0, `${label}: no horizontal page scroll`);
  if (touch) assert.deepEqual(result.small, [], `${label}: the select is a 44px touch target`);
}

async function testNoMain(browser) {
  const { context, page, errors } = await openPage(browser, { main: null });
  await openSheet(page);
  assert.equal(await page.locator('#h5-settings-tabs [role="tab"][aria-selected="true"]').getAttribute('data-tab'), 'shared');
  assert.equal(await hint(page), LINE.none);
  assert.equal(await page.getAttribute('#h5-settings-tab-hint', 'data-main'), 'no-main');
  // The core parts are read-only; their values stay in view.
  await openTranslate(page);
  assert.equal(await modelOf(page), 'local-model', 'with no main engine the values are this engine’s own');
  assert.ok(await lockedCount(page) >= 1, 'the Translation part is locked');
  assert.equal(await isDisabled(page, '#h5-tr-model'), true);
  assert.equal(await isDisabled(page, '#h5-tr-provider'), true);
  assert.equal(await isDisabled(page, '#h5-tr-clear'), true);
  assert.deepEqual((await calls(page)).filter(call => call.startsWith('GET /api/main-settings')), [], 'nothing is asked of a main engine that does not exist');
  await shot(page, 'main-engine-none-locked-390');
  // The card works.
  await openGroup(page, 'main-engine');
  await page.locator('#h5-sec-main-engine').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-main-engine-none').innerText(), 'No main engine chosen yet');
  assert.notEqual(await page.getAttribute('#h5-main-engine-select', 'aria-disabled'), 'true', 'the select works');
  assert.equal(await page.evaluate(() => Boolean(document.getElementById('h5-sec-main-engine').closest('.h5-main-locked'))), false, 'the card is not locked');
  assert.equal(await page.evaluate(() => Boolean(document.getElementById('h5-sec-settings-sync').closest('.h5-main-locked'))), false, 'the sync status is not core and stays usable');
  await assertFits(page, '390 card', true);
  await shot(page, 'main-engine-card-390');
  await page.locator('#h5-main-engine-select').tap();
  await page.locator('.h5-main-engine-option').first().waitFor({ state: 'visible' });
  const options = await page.locator('.h5-main-engine-option').evaluateAll(nodes => nodes.map(node => [node.dataset.value, node.innerText.replace(/\s+/g, ' ').trim(), node.getAttribute('aria-disabled') === 'true']));
  assert.deepEqual(options, [
    ['t01', 'T01 · This device', false], ['k01', 'K01', false],
    ['w01', 'Work PC Company computers can’t be the main engine', true], ['o01', 'Old Mac Update Old Mac first', true],
  ]);
  await shot(page, 'main-engine-options-390');
  // Cancel sends nothing.
  await page.locator('.h5-main-engine-option[data-value="k01"]').tap();
  await page.locator('#h5-confirm-title').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-confirm-title').innerText(), 'Make K01 the main engine?');
  assert.equal(await page.locator('#h5-confirm-body').innerText(), 'Shared settings are then changed on K01 and sent to every engine. The copy on K01 becomes the one every engine uses.');
  assert.equal(await page.locator('#h5-confirm-cancel').innerText(), 'Cancel');
  assert.equal(await page.locator('#h5-confirm-accept').innerText(), 'Make main engine');
  await shot(page, 'main-engine-confirm-390');
  await page.locator('#h5-confirm-cancel').tap();
  await page.locator('#h5-confirm-title').waitFor({ state: 'hidden' });
  await settled(page);
  assert.deepEqual((await calls(page)).filter(call => call.startsWith('PUT')), [], 'Cancel changes nothing');
  assert.equal(await page.locator('#h5-main-engine-none').count(), 1);
  // Make it the main engine.
  await page.locator('#h5-main-engine-select').tap();
  await page.locator('.h5-main-engine-option[data-value="k01"]').tap();
  await page.locator('#h5-confirm-accept').tap();
  await page.waitForFunction(() => document.querySelector('.h5-main-engine-name') && document.querySelector('.h5-main-engine-name').textContent === 'K01');
  assert.deepEqual((await calls(page)).filter(call => call.startsWith('PUT')), ['PUT /api/main-engine']);
  assert.deepEqual(await page.evaluate(() => window.calls.find(call => call.method === 'PUT').body), { instance_id: 'k01' });
  assert.equal(await page.locator('#h5-main-engine-current .h5-main-engine-state').innerText(), 'Online');
  assert.equal(await lockedCount(page), 0, 'the parts unlock at once');
  assert.equal(await page.locator('#h5-main-engine-feedback').innerText(), 'Saved');
  assert.equal(await hint(page), LINE.k01);
  assert.equal(await page.getAttribute('#h5-settings-tab-hint', 'data-main'), 'ok');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testThroughMain(browser) {
  const { context, page, errors } = await openPage(browser, { main: MAIN_K01 });
  await openSheet(page);
  assert.equal(await hint(page), LINE.k01);
  await clearCalls(page);
  await openTranslate(page);
  assert.equal(await modelOf(page), 'main-model', 'the values are the main engine’s');
  assert.equal(await lockedCount(page), 0);
  let seen = await calls(page);
  assert.ok(seen.includes('GET /api/main-settings/translate/config'));
  assert.ok(!seen.includes('GET /api/translate/config'), 'the read does not go to this engine');
  await openRow(page, 'translate');
  await page.fill('#h5-tr-model', 'new-model');
  await clearCalls(page);
  await page.locator('#h5-tr-save').tap();
  await page.waitForFunction(() => document.getElementById('h5-tr-feedback').textContent === 'Translation settings saved');
  seen = await calls(page);
  assert.ok(seen.includes('PUT /api/main-settings/translate/config'), 'the write goes to the main engine');
  assert.ok(!seen.includes('PUT /api/translate/config'), 'and never to this engine');
  assert.equal(await page.evaluate(() => window.calls.find(call => call.method === 'PUT' && call.url === '/api/main-settings/translate/config').body.model), 'new-model');
  // The defaults of new sessions: the main engine's page, with this engine's own fields kept.
  await clearCalls(page);
  await openGroup(page, 'claude');
  await page.waitForFunction(() => document.getElementById('h5-session-defaults-model'));
  seen = await calls(page);
  assert.ok(seen.includes('GET /api/main-settings/agent-config') && seen.includes('GET /api/agent-config'), `both pages are read: ${seen}`);
  // The upload settings and the tcli switch (Alibaba Cloud): the main engine's page.
  await clearCalls(page);
  await openGroup(page, 'alibaba-cloud');
  await page.waitForFunction(() => document.getElementById('h5-oss-agent-enabled'));
  seen = await calls(page);
  assert.ok(seen.includes('GET /api/main-settings/oss/config') && seen.includes('GET /api/main-settings/oss/agent-access'));
  assert.ok(!seen.includes('GET /api/oss/config'));
  await page.waitForFunction(() => document.getElementById('h5-oss-agent-enabled') && !document.getElementById('h5-oss-agent-enabled').disabled);
  assert.equal(await page.evaluate(() => document.getElementById('h5-oss-agent-enabled').checked), false, 'the tcli switch is the main engine’s');
  await clearCalls(page);
  await page.evaluate(() => document.getElementById('h5-oss-agent-enabled').click());
  await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT'));
  assert.deepEqual((await calls(page)).filter(call => call.startsWith('PUT')), ['PUT /api/main-settings/oss/agent-access']);
  assert.deepEqual(errors, []);
  await context.close();
}

async function testNotReachable(browser) {
  const cases = [
    ['offline', { ...MAIN_K01, online: false }, LINE.offline, 'offline'],
    ['not linked', { ...MAIN_K01, online: false, linked: false }, LINE.unlinked, 'not-linked'],
    ['older', { ...MAIN_K01, supported: false }, LINE.older, 'unsupported'],
  ];
  for (const [name, main, line, reason] of cases) {
    const { context, page, errors } = await openPage(browser, { main });
    await openSheet(page);
    assert.equal(await hint(page), line, name);
    assert.equal(await page.getAttribute('#h5-settings-tab-hint', 'data-main'), reason);
    await clearCalls(page);
    await openTranslate(page);
    assert.equal(await modelOf(page), 'local-model', `${name}: this engine’s copy`);
    assert.ok(await lockedCount(page) >= 1, `${name}: read-only`);
    assert.equal(await isDisabled(page, '#h5-tr-model'), true);
    assert.deepEqual((await calls(page)).filter(call => call.includes('main-settings')), [], `${name}: the main engine is not asked`);
    if (name === 'offline') await shot(page, 'main-engine-offline-390');
    // A row that opens a form still opens while locked: its form is what cannot be changed.
    await openGroup(page, 'alibaba-cloud');
    await openRow(page, 'oss');
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('h5-oss-bucket').closest('.h5-main-locked'))), true, `${name}: the form is locked`);
    assert.equal(await isDisabled(page, '#h5-oss-bucket'), true, `${name}: and its fields disabled`);
    // The card still works, and shows the state of the main engine.
    await openGroup(page, 'main-engine');
    const state = await page.locator('#h5-main-engine-current .h5-main-engine-state').innerText();
    assert.equal(state, name === 'not linked' ? 'Not linked' : name === 'offline' ? 'Offline' : 'Online');
    assert.deepEqual(errors, [], name);
    await context.close();
  }
  // The view says the main engine is up, and it is not: the write says so, nothing is written here, and the parts lock.
  const { context, page, errors } = await openPage(browser, { main: MAIN_K01 });
  await openSheet(page);
  await openTranslate(page);
  await page.evaluate(() => { window.mainFail = { status: 502, error: 'REMOTE_OFFLINE' }; });
  await openRow(page, 'translate');
  await page.fill('#h5-tr-model', 'x-model');
  await clearCalls(page);
  await page.locator('#h5-tr-save').tap();
  await page.waitForFunction(expected => document.getElementById('h5-tr-feedback').textContent.includes(expected), 'is offline');
  assert.equal(await page.locator('#h5-tr-feedback').innerText(), `Failed: ${LINE.offline}`);
  assert.ok((await calls(page)).every(call => call !== 'PUT /api/translate/config'), 'never written on this engine');
  await page.waitForFunction(() => document.querySelector('.h5-main-locked'));
  assert.equal(await hint(page), LINE.offline);
  assert.equal(await page.getAttribute('#h5-settings-tab-hint', 'data-main'), 'offline');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testSelfAndNoTab(browser) {
  let { context, page, errors } = await openPage(browser, { main: { ...MAIN_K01, instance_id: 't01', name: 'T01', self: true } });
  await openSheet(page);
  assert.equal(await hint(page), LINE.self);
  await clearCalls(page);
  await openTranslate(page);
  assert.equal(await modelOf(page), 'local-model');
  assert.equal(await lockedCount(page), 0);
  await openRow(page, 'translate');
  await page.fill('#h5-tr-model', 'mine');
  await page.locator('#h5-tr-save').tap();
  await page.waitForFunction(() => document.getElementById('h5-tr-feedback').textContent === 'Translation settings saved');
  assert.ok((await calls(page)).every(call => !call.includes('main-settings')), 'this device is the main engine: its own routes');
  assert.ok((await calls(page)).includes('PUT /api/translate/config'));
  await openGroup(page, 'main-engine');
  assert.equal(await page.locator('#h5-main-engine-current .h5-main-engine-self').innerText(), 'This device');
  assert.deepEqual(errors, []);
  await context.close();
  // No Shared tab (the sync has no peer): no card, nothing locked, the old line.
  ({ context, page, errors } = await openPage(browser, { main: null, peers: false }));
  await openSheet(page);
  assert.equal(await page.locator('#h5-settings-tabs [role="tab"][data-tab="shared"]').count(), 0);
  await openTranslate(page);
  assert.equal(await lockedCount(page), 0);
  assert.equal(await isDisabled(page, '#h5-tr-model'), false);
  assert.equal(await page.locator('#h5-sec-main-engine').count(), 0, 'no card without a Shared tab (every group is mounted, so it would be in the page)');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testChinese(browser) {
  const { context, page, errors } = await openPage(browser, { zh: true, main: null });
  await openSheet(page);
  assert.equal(await hint(page), '\u8bf7\u5148\u9009\u62e9\u4e3b\u5f15\u64ce\u3002\u5171\u4eab\u8bbe\u7f6e\u5728\u5b83\u4e0a\u9762\u4fee\u6539\uff0c\u518d\u53d1\u9001\u7ed9\u6bcf\u4e2a\u5f15\u64ce\u3002');
  await openGroup(page, 'main-engine');
  assert.equal(await page.locator('#h5-sec-main-engine-title').innerText(), '\u4e3b\u5f15\u64ce');
  assert.equal(await page.locator('#h5-main-engine-none').innerText(), '\u8fd8\u6ca1\u6709\u9009\u62e9\u4e3b\u5f15\u64ce');
  await page.locator('#h5-main-engine-select').tap();
  await page.locator('.h5-main-engine-option').first().waitFor({ state: 'visible' });
  const notes = await page.locator('.h5-main-engine-note').allInnerTexts();
  assert.deepEqual(notes, ['\u516c\u53f8\u7535\u8111\u4e0d\u80fd\u505a\u4e3b\u5f15\u64ce', '\u8bf7\u5148\u5347\u7ea7 Old Mac']);
  await page.locator('.h5-main-engine-option[data-value="k01"]').tap();
  await page.locator('#h5-confirm-title').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-confirm-title').innerText(), '\u8981\u628a K01 \u8bbe\u4e3a\u4e3b\u5f15\u64ce\u5417\uff1f');
  assert.equal(await page.locator('#h5-confirm-body').innerText(), '\u4e4b\u540e\u5171\u4eab\u8bbe\u7f6e\u4f1a\u5728 K01 \u4e0a\u4fee\u6539\uff0c\u5e76\u53d1\u9001\u7ed9\u6bcf\u4e2a\u5f15\u64ce\u3002K01 \u4e0a\u7684\u8fd9\u4e00\u4efd\u4f1a\u6210\u4e3a\u6240\u6709\u5f15\u64ce\u4f7f\u7528\u7684\u8bbe\u7f6e\u3002');
  assert.equal(await page.locator('#h5-confirm-accept').innerText(), '\u8bbe\u4e3a\u4e3b\u5f15\u64ce');
  await page.locator('#h5-confirm-accept').tap();
  await page.waitForFunction(() => document.querySelector('.h5-main-engine-name') && document.querySelector('.h5-main-engine-name').textContent === 'K01');
  assert.equal(await hint(page), '\u4fee\u6539\u4f1a\u4fdd\u5b58\u5728\u4e3b\u5f15\u64ce K01 \u4e0a\uff0c\u5e76\u53d1\u9001\u7ed9\u6bcf\u4e2a\u5f15\u64ce\u3002');
  await assertFits(page, '390 zh', true);
  assert.deepEqual(errors, []);
  await context.close();
  // The failure lines, translated.
  for (const [main, line] of [
    [{ ...MAIN_K01, online: false }, '\u4e3b\u5f15\u64ce K01 \u5df2\u79bb\u7ebf\u3002\u7b49\u5b83\u56de\u6765\u540e\u624d\u80fd\u4fee\u6539\u5171\u4eab\u8bbe\u7f6e\u3002'],
    [{ ...MAIN_K01, online: false, linked: false }, '\u672c\u673a\u6ca1\u6709\u94fe\u63a5\u5230\u4e3b\u5f15\u64ce K01\u3002\u94fe\u63a5\u540e\u624d\u80fd\u4fee\u6539\u5171\u4eab\u8bbe\u7f6e\u3002'],
    [{ ...MAIN_K01, supported: false }, '\u8bf7\u5148\u5347\u7ea7 K01\uff0c\u624d\u80fd\u4fee\u6539\u5171\u4eab\u8bbe\u7f6e\u3002'],
  ]) {
    const next = await openPage(browser, { zh: true, main });
    await openSheet(next.page);
    assert.equal(await hint(next.page), line);
    assert.deepEqual(next.errors, []);
    await next.context.close();
  }
}

async function testWide(browser) {
  const { context, page, errors } = await openPage(browser, { width: 1440, main: null });
  await openSheet(page);
  assert.equal(await hint(page), LINE.none);
  await openGroup(page, 'main-engine');
  await page.locator('#h5-sec-main-engine').waitFor({ state: 'visible' });
  await assertFits(page, '1440 card', false);
  await shot(page, 'main-engine-card-1440');
  await page.locator('#h5-main-engine-select').click();
  await page.locator('.h5-main-engine-option[data-value="k01"]').click();
  await page.locator('#h5-confirm-accept').click();
  await page.waitForFunction(() => document.querySelector('.h5-main-engine-name') && document.querySelector('.h5-main-engine-name').textContent === 'K01');
  assert.equal(await hint(page), LINE.k01);
  await openTranslate(page);
  assert.equal(await lockedCount(page), 0);
  assert.equal(await modelOf(page), 'main-model');
  await assertFits(page, '1440', false);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testNoMain(browser);
    await testThroughMain(browser);
    await testNotReachable(browser);
    await testSelfAndNoTab(browser);
    await testChinese(browser);
    await testWide(browser);
    console.log('h5 settings main engine browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
