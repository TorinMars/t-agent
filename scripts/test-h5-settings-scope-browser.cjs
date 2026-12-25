// Browser test of the scope labels of the settings sheet (scripts/h5-shell/ScopeLabel.jsx, settings-sync.mjs) in real Chromium, with the server mocked
// (GET /api/settings-sync, POST /api/settings-sync/now and the routes every group reads):
// With a linked device the sheet has tabs (SettingsTabs.jsx), and inside a tab a pill that only repeats the tab's scope is left out (its details line
// stays). The device list of /api/device-settings is not mocked here (404), so the tabs are Shared and This device; a linked device's tab is
// scripts/test-h5-device-settings-browser.cjs.
// - phone 390: in each tab every group shows exactly the labels that say something new, in order: in Shared the details lines ("Waiting to reach
//   K02", "Changed on K01, 5 min ago") and Telegram's sender; in This device none. The "Settings
//   sync" status line of the Main engine group in Shared, with "Sync now"; after a shared save "Copied to linked devices", or "Will be copied when K02
//   is online" for an offline device; nothing wider than the screen.
// - phone 320: the same parts fit (the labels wrap under their headings).
// - no linked device, and an older server (404): no label, no status line and no tabs.
// - computer 1440: a details line sits on the heading line.
// - Chinese 390: the labels and the status line are translated.
// H5_SHOT_DIR=<dir> saves 390px (3x) screenshots of Alibaba Cloud, Plugin market and Main engine with the labels.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openGroup: openSettingsGroup, backToList, groupShown, listedGroups, wideLayout, openPluginPage, closePluginPage } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { unmarked } = require('./browser-test-text.cjs');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// The group rows of the Settings home (settings-groups.mjs), in order; every one is listed whatever the tab.
const HOME_GROUPS = ['new-sessions', 'translation', 'sound-vibration', 'engines', 'keys-storage', 'account-security', 'phone-mac-apps', 'plugins', 'connection-details', 'environment', 'usage-recording', 'agent-changes', 'version-updates'];
const SHARED = ['translate', 'voice', 'oss', 'oss-agent-access', 'agent-config', 'attention-summary', 'attention-guide', 'notify-rules', 'notifier-plugins', 'widget-language', 'task-list-devices'];
const DEVICE = ['workdir', 'access', 'authenticator', 'engine-name', 'widget-enabled', 'peer-fs', 'restart'];

// `sync`: 'linked' (two peers), 'alone' (supported, no peer) or 'missing' (404).
function mockServer({ sync, scopes }) {
  window.calls = [];
  setInterval(() => { const accept = document.getElementById('h5-confirm-accept'); if (accept) accept.click(); }, 20); // the one confirm dialog (Confirm.jsx) is accepted at once
  const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
  window.sync = sync === 'missing' ? null : {
    supported: true, scopes,
    keys: [
      { key: 'translate', scope: 'shared', updated_at: ago(5), updated_by_name: 'K01', synced_peers: ['K01', 'K02'], pending_peers: [] },
      { key: 'oss', scope: 'shared', updated_at: ago(1), updated_by_name: 'Home Mac', synced_peers: ['K01'], pending_peers: ['K02'] },
      { key: 'voice', scope: 'shared', updated_at: ago(30), updated_by_name: 'Home Mac', synced_peers: ['K01', 'K02'], pending_peers: [] },
    ],
    peers: sync === 'alone' ? [] : [
      { name: 'K01', online: true, supported: true, last_sync_at: ago(2), last_error: null },
      { name: 'K02', online: false, supported: true, last_sync_at: ago(90), last_error: 'REMOTE_TIMEOUT' },
    ],
  };
  // A shared save: the key changes, waits for `pending` and, for an online device, is copied after `reads` more reads of the route.
  window.afterSave = { translate: { pending: ['K01'], reads: 1 }, voice: { pending: ['K02'], reads: Infinity } };
  const saved = key => {
    const plan = window.afterSave[key];
    if (!window.sync || !plan) return;
    const entry = window.sync.keys.find(item => item.key === key);
    Object.assign(entry, { updated_at: new Date().toISOString(), updated_by_name: 'Home Mac', pending_peers: [...plan.pending] });
    window.pendingReads = { ...(window.pendingReads || {}), [key]: plan.reads };
  };
  const servers = [{ id: 2, name: 'K01', base_url: 'http://10.0.0.2:14002', status: 'online', remote_version: '2.116.0', can_rename: true, name_source: 'engine' }];
  const routes = {
    '/auth/me': { work_dir: null, effective_work_dir: '/home/t/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' },
    '/api/oss/config': { enabled: false, hasAccessKeySecret: false },
    '/api/oss/agent-access': { enabled: true },
    '/api/agent-skills': { skills: ['t-attention', 'tcli'].map(name => ({ name, description: `The ${name} skill.`, claude: { installed: true, current: true, conflict: null, path: `/home/t/.claude/skills/${name}/SKILL.md` } })), user: null },
    '/api/translate/config': { provider: 'deepseek', providers: { deepseek: { label: 'DeepSeek', hasApiKey: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' } } },
    '/api/speech/config': { keySource: 'saved', region: 'cn', regions: { cn: { label: 'China', endpoint: 'wss://cn.example/ws' } }, language: 'zh', languages: { zh: 'Chinese' }, model: 'asr-1', noiseThreshold: null, hotwords: '', vocabularyId: '', endpoint: '' },
    '/api/remote-servers': servers,
    '/api/service-links': { supported: true, links: [{ id: 'l1', name: 'K01', state: 'online', role: 'initiator', peer_url: 'http://10.0.0.2:14002', remote_server_id: 2 }] },
    '/api/system/version': { app_version: '2.116.0', boot_id: 'b1' },
    '/api/system/engine-name': { name: 'Home Mac', default_name: 'home-mac', custom: true },
    '/api/peer-fs/settings': { enabled: false },
    '/api/shared-rules': { configured: true, content: '# Shared\n', content_revision: '1'.repeat(64), size: 9, max_bytes: 262144, path: '/home/t/.claude/shared/CLAUDE.shared.md', claude_md_path: '/home/t/.claude/CLAUDE.md', import_line: '@~/.claude/shared/CLAUDE.shared.md', import_line_present: true, last: null },
    '/api/attention/tokens': { tokens: [] },
    '/api/attention/settings/summary': { enabled: false, provider: 'deepseek', model: '', providers: [{ id: 'deepseek', label: 'DeepSeek', hasApiKey: true }] },
    '/api/attention/settings/guide': { dismissed: true, pageOnly: false, paired: false, tested: false, updatedAt: null },
    '/api/attention/plugins': { listeners: [], notifiers: [{ name: 'telegram', version: '1.0.0', description: 'Telegram', loaded: true, error: null, enabled: true, configured: true, summary: 'Logged in as Account One', statuses: {}, settings: true, test: true, customUi: 'telegram' }] },
    '/api/attention/widget/settings': { enabled: true, language: 'auto', platform_supported: true, swiftc: true, running: true, building: false, last_error: null },
    '/api/attention/market': { plugins: [] },
    '/api/plugin-market/status': { supported: true, instance_id: 'i-home', name: 'Home Mac', plugins: [{ name: 'telegram', kind: 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }, { name: 'widget', kind: 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }] },
    '/api/plugin-market/installed': { plugins: {} },
    '/api/attention-notify/config': { rules: { statuses: ['review'], modes: {}, callDelayMinutes: 0, quietHours: { enabled: false, start: '22:00', end: '08:00', timeZone: '' }, rateLimit: { message: 20, call: 6 }, publicUrl: '' }, statuses: ['review'], modes: ['message', 'call', 'off'], notifiers: [{ name: 'telegram', label: 'Telegram', configFields: [], status: { loggedIn: true, step: 'done' } }], recent: [] },
  };
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    const pathname = String(url).split('?')[0];
    window.calls.push({ method, url: pathname });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    if (pathname === '/api/settings-sync') {
      if (!window.sync) return reply({ error: 'NOT_FOUND' }, 404);
      for (const [key, left] of Object.entries(window.pendingReads || {})) {
        if (left <= 0) { window.sync.keys.find(item => item.key === key).pending_peers = []; delete window.pendingReads[key]; } else window.pendingReads[key] = left - 1;
      }
      return reply(window.sync);
    }
    if (pathname === '/api/settings-sync/now' && method === 'POST') { if (!window.sync) return reply({ error: 'NOT_FOUND' }, 404); window.sync.peers[0].last_sync_at = new Date().toISOString(); return reply({ ok: true }); }
    if (method === 'PUT' && pathname === '/api/translate/config') saved('translate');
    if (method === 'PUT' && pathname === '/api/speech/config') saved('voice');
    const known = routes[pathname];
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
async function openPage(browser, { width = 390, zh = false, sync = 'linked', wide = false }) {
  const scale = SHOTS && !wide ? 3 : 1;
  const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: scale });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://app.test/');
  if (zh) await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
  await page.addStyleTag({ content: read('public/css/h5.css') });
  const scopes = Object.fromEntries([...SHARED.map(id => [id, 'shared']), ...DEVICE.map(id => [id, 'device']), ['telegram', 'telegram']]);
  await page.evaluate(mockServer, { sync, scopes });
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  // Two devices, so the "Show in task list" switches appear (h5.js owns them; mocked here).
  await page.evaluate(() => {
    window.H5UI.set({ hiddenDevices: { supported: true, keys: [] } });
    window.H5UI.actions.setDeviceVisible = async () => {};
  });
  return { context, page, errors, press: locator => (wide ? locator.click() : locator.tap()) };
}

const settled = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
// The counts of the home's row "Apps and plugins" (catalogue-read.mjs).
const HOME_PLUGIN_READS = ['/api/plugin-market/status', '/api/plugin-market/installed', '/api/attention/plugins', '/api/attention/market'];
async function openSheet(page) {
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await settled(page);
  // The sheet reads only the settings sync (for the tabs), the linked devices and the main engine (for the lock of the Shared tab) when it opens; the groups read nothing until opened.
  await page.waitForFunction(() => window.calls.some(call => call.url === '/api/settings-sync'));
  const early = await page.evaluate(home => window.calls.map(call => call.url).filter(url => !['/api/settings-sync', '/api/device-settings/devices', '/api/main-engine'].includes(url) && !url.startsWith('/api/system/') && !url.startsWith('/api/service-links') && !/^\/api\/attention(\/updates)?(\?|$)/.test(url) && !url.startsWith('/api/agent-usage') && !['/api/ui-events/settings', '/api/usage-time/settings'].includes(url) && url !== '/api/apps' && !url.startsWith('/api/usage-time/summary') && !home.includes(url)), HOME_PLUGIN_READS); // the header's plan usage, T-Attention's list and its Updates (read once when the page loads, attention-feed.mjs), the first screen's usage switches and the rows of the home's Apps section (settings-home-model.mjs, the counts of "Apps and plugins" included) are not settings reads
  // A computer shows the first group at once: until the tabs are known it is Info (the first group of this device), then Main engine of the Shared tab, which reads only the main engine; a phone shows the list and nothing reads.
  // '/api/restart-continue' is the switch "Continue interrupted sessions after a restart": a part of the New sessions group, the first group a computer shows, so it reads when its group opens.
  const shown = (await wideLayout(page)) ? ['/api/agent-skills', '/api/agent-skills/wanted', '/api/agent-config', '/api/restart-continue', '/api/shared-rules', '/api/remote-servers', '/api/device-tier', '/api/sign-in-handover/peers', '/auth/me', '/api/public-address/settings', '/api/claude-code', '/api/plugin-market/status'] : [];
  assert.deepEqual(early.filter(url => !shown.includes(url)), [], 'no other group reads anything before it opens');
  await settled(page);
}
async function chooseTab(page, value, press) {
  if (!(await page.locator('#h5-settings-tabs').isVisible().catch(() => false))) await openEngines(page); // the tab row is inside the page of a group that has per-device parts
  await press(page.locator(`#h5-settings-tab-${value}`));
  await page.waitForFunction(id => document.getElementById(`h5-settings-tab-${id}`).getAttribute('aria-selected') === 'true', value);
  await settled(page);
}
// Shows a group, or leaves it when it is shown (on a phone: back to the group list, where the device tabs are). Showing it reads the settings sync.
// The old ids (info, connection, main-engine, ...) name places that share a page now: what was toggled last is remembered, so a second toggle of the same id leaves the page.
const lastToggled = new WeakMap();
async function toggleGroup(page, id) {
  if (lastToggled.get(page) === id && (await groupShown(page, id))) { lastToggled.delete(page); await backToList(page); return; }
  lastToggled.set(page, id);
  await openSettingsGroup(page, id);
  await page.waitForFunction(() => window.calls.some(call => call.url === '/api/settings-sync'));
  await settled(page);
}
// The labels of a group in page order: "<scope> <pill text>", or "<scope> - <details>" for a label whose pill is left out in the tab. `plugin:<id>`: the
// labels of that plugin's page of the Plugin market.
// The old group ids still name a place of the test: the card of the upload service of Keys and storage, the group of the new home that holds the rest.
const AREA = { 'alibaba-cloud': '#h5-sec-oss', 'tencent-cloud': '#h5-sec-cos', info: '#h5-set-engines', connection: '#h5-set-engines', apps: '#h5-set-phone-mac-apps', security: '#h5-set-account-security' };
const labelsOf = (page, id) => page.locator(id.startsWith('plugin:') ? `.h5-plugin-page[data-page="${id.slice(7)}"] .h5-scope` : `${AREA[id] || `#h5-set-${id}`} .h5-scope`).evaluateAll(nodes => nodes.map(node => {
  const pill = node.querySelector('.h5-scope-label');
  return pill ? `${node.dataset.scope} ${pill.textContent}` : `${node.dataset.scope} - ${node.querySelector('.h5-scope-detail').textContent}`;
}));

async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const sheet = document.querySelector('#h5-settings-page[data-open]') || document.querySelector('#h5-settings .h5-layer') || document.getElementById('h5-settings');
    const inner = document.documentElement.clientWidth;
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const clipped = el => Boolean(el.parentElement && el.parentElement.closest('.MuiTabs-scroller, #h5-market-kinds')); // a tab or a kind chip scrolled out of its row
    const outside = [...sheet.querySelectorAll('*')].filter(visible).filter(el => !clipped(el)).filter(el => { const r = el.getBoundingClientRect(); return r.right > inner + 0.5 || r.left < -0.5; }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName);
    // A label never sticks out of its part, and wraps rather than being cut.
    const cut = [...sheet.querySelectorAll('.h5-scope-label')].filter(visible).filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent);
    return { outside, cut, scroll: document.documentElement.scrollWidth - innerWidth };
  });
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.deepEqual(result.cut, [], `${label}: no label is cut`);
  assert.ok(result.scroll <= 0, `${label}: no horizontal page scroll`);
}

// Shared: only what is news. This device: nothing (every part there is "This device only").
const UPLOAD = ['shared - Waiting to reach K02']; // an upload card (Alibaba Cloud OSS, Tencent Cloud COS): both follow the one `oss` setting
const VOICE = ['shared - Changed on K01, 5 min ago']; // the voice switch ("This device only") needs voice-input.js: scripts/test-h5-voice-toggle-browser.cjs
const INFO = ['shared Shared across devices']; // "Show in task list"
const APPS = []; // the phone apps: nothing shared (the rules of skipping ads and the VPN subscription are edited in the Android app now)
const ATTENTION = ['telegram Telegram: one device sends']; // T-Attention's page of the Plugin market
const WIDGET = ['device On or off: This device only']; // the Desktop window's page: its switch under "This device" is this engine's own
// The tab of each group, and the groups each tab hides.
const TAB_OF = { 'main-engine': 'shared', 'tencent-cloud': 'shared', 'alibaba-cloud': 'shared', translation: 'shared', plugins: 'shared', info: 'local', apps: 'local', connection: 'local', 'account-security': 'local' };

async function testLinkedPhone(browser) {
  const { context, page, errors, press } = await openPage(browser, { width: 390 });
  await openSheet(page);
  await openEngines(page); // the tab row is drawn inside the pages that have per-device parts (Engines is the first of them)
  assert.deepEqual(await page.locator('#h5-settings-tabs [role="tab"]').evaluateAll(nodes => nodes.map(node => node.dataset.tab)), ['shared', 'local'], 'no device list here: Shared and This device');
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), 'Changes here are copied to every linked device');
  assert.equal(await page.locator('#h5-set-account-security').isVisible(), false, 'Account and security is a group of this device');
  // Alibaba Cloud and Tencent Cloud in Shared: the upload cards (waiting for K02, so their details line stays), the tcli switch of OSS.
  await toggleGroup(page, 'alibaba-cloud', press);
  await page.waitForFunction(() => document.getElementById('h5-oss-agent-enabled'));
  assert.deepEqual(await labelsOf(page, 'alibaba-cloud'), UPLOAD);
  assert.equal(await page.locator('#h5-sec-oss .h5-scoped-heading [data-setting="oss"]').count(), 1, 'the details line sits on the heading line of the card');
  assert.equal(await page.locator('#h5-sec-oss [data-setting="oss"] .h5-scope-detail').textContent(), 'Waiting to reach K02');
  assert.deepEqual(await page.locator('#h5-set-keys-storage .h5-setting-subheading').allTextContents(), ['Tencent Cloud COS', 'Alibaba Cloud OSS', 'Bailian', 'DeepSeek', 'GLM']);
  await assertFits(page, '390 Alibaba Cloud');
  if (SHOTS) { await page.evaluate(() => document.getElementById('h5-set-keys-storage').scrollIntoView({ block: 'start' })); await settled(page); await page.screenshot({ path: path.join(SHOTS, 'settings-scope-alibaba-cloud-390.png') }); }
  await toggleGroup(page, 'alibaba-cloud', press);
  await toggleGroup(page, 'tencent-cloud', press);
  await page.waitForFunction(() => document.getElementById('h5-sec-cos'));
  assert.deepEqual(await labelsOf(page, 'tencent-cloud'), UPLOAD);
  assert.equal(await page.locator('#h5-sec-cos .h5-scoped-heading [data-setting="oss"]').count(), 1, 'the details line sits on the heading line of the card');
  await toggleGroup(page, 'tencent-cloud', press);
  // The device groups of This device: no pill at all.
  await chooseTab(page, 'local', press);
  await toggleGroup(page, 'info', press);
  await page.waitForFunction(() => document.getElementById('h5-workdir') && document.querySelectorAll('#h5-shown-devices .h5-shown-device').length === 1);
  assert.deepEqual(await labelsOf(page, 'info'), INFO); // "Show in task list" is a shared setting drawn in the device tab: its pill says so
  assert.deepEqual(await page.locator('#h5-set-engines .h5-setting-subheading').allTextContents(), ['This device', 'Plugins on this device', 'Show in task list', 'All devices', 'Link a device', 'Working directory', 'Claude Code', 'Chat sessions'], 'headings keep their text');
  assert.deepEqual(await page.locator('#h5-shown-devices .h5-engine-visible-input').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label'))), ['Show Home Mac in task list'], 'only this device\'s own switch');
  assert.equal(await page.locator('#h5-set-translation').isVisible(), false, 'Translation is a group of Shared');
  await toggleGroup(page, 'info', press);
  // Apps: the phone apps (this engine serves them: no other main engine). The skip rules and the VPN subscription left the page (edited in the Android app).
  await toggleGroup(page, 'apps', press);
  await page.waitForFunction(() => document.getElementById('h5-android-app-moved'));
  assert.deepEqual(await labelsOf(page, 'apps'), APPS);
  assert.deepEqual(await page.locator('#h5-set-phone-mac-apps .h5-setting-subheading').allTextContents(), ['iPhone app', 'Android app'], 'headings keep their text'); // the Mac app renders only on a Mac
  assert.equal(await page.locator('#h5-sec-vpn, #h5-sec-skip-rules').count(), 0, 'the cards that moved into the app are gone');
  await toggleGroup(page, 'apps', press);
  await chooseTab(page, 'shared', press);

  // Translation: the translation service and voice input, both shared; translation was last changed on K01.
  await toggleGroup(page, 'translation', press);
  await page.waitForFunction(() => document.getElementById('h5-tr-model').value === 'deepseek-chat');
  assert.deepEqual(await labelsOf(page, 'translation'), VOICE);
  assert.equal(await page.locator('#h5-sec-translate .h5-scope-detail').textContent(), 'Changed on K01, 5 min ago');
  assert.equal(await page.locator('#h5-sec-voice .h5-scope-detail').count(), 0, 'a change made on this device is not news');
  // A shared save: Saved, then "Copied to linked devices" once K01 has it.
  await page.locator('#h5-tr-model').fill('edited-model'); // Save is disabled until the card changes
  await press(page.locator('#h5-tr-save'));
  await page.waitForFunction(() => document.getElementById('h5-tr-feedback').textContent === 'Translation settings saved');
  await page.waitForFunction(() => (document.getElementById('h5-tr-sync') || {}).textContent === 'Copying to linked devices…');
  await page.waitForFunction(() => (document.getElementById('h5-tr-sync') || {}).textContent === 'Copied to linked devices', null, { timeout: 12000 });
  // K02 is offline: the save says it waits for it.
  await page.locator('#h5-vi-model').fill('edited-model');
  await press(page.locator('#h5-vi-save'));
  await page.waitForFunction(() => (document.getElementById('h5-vi-sync') || {}).textContent === 'Will be copied when K02 is online', null, { timeout: 12000 });
  assert.equal(await page.locator('#h5-vi-feedback').textContent(), 'Voice input settings saved');
  assert.equal(await page.locator('#h5-sec-voice .h5-scope-detail').textContent(), 'Waiting to reach K02', 'the label follows the new state');
  await assertFits(page, '390 Translation');
  await toggleGroup(page, 'translation', press);

  // Main engine in Shared: the status line of the settings sync, with "Sync now" and its peers.
  await toggleGroup(page, 'main-engine', press);
  await page.waitForFunction(() => document.getElementById('h5-settings-sync-now'));
  const parts = await page.evaluate(() => [...document.getElementById('h5-set-engines').children].filter(el => !el.hidden && el.tagName !== 'HEADER' && el.getBoundingClientRect().height > 0).map(el => el.id).filter(id => id));
  assert.deepEqual(parts, ['h5-sec-settings-sync'], 'the status line is in Main engine');
  assert.deepEqual(await page.locator('.h5-settings-sync-peer').allInnerTexts(), ['K01 · Online · Synced 2 min ago', 'K02 · Offline · Synced 2 h ago · Error: REMOTE_TIMEOUT']);
  assert.deepEqual(await labelsOf(page, 'main-engine'), []);
  const posts = () => page.evaluate(() => window.calls.filter(call => call.url === '/api/settings-sync/now').length);
  assert.equal(await posts(), 0);
  await press(page.locator('#h5-settings-sync-now'));
  await page.waitForFunction(() => document.getElementById('h5-settings-sync-feedback').textContent === 'Synced');
  assert.equal(await posts(), 1);
  await page.waitForFunction(() => /K01 · Online · Synced just now/.test(document.getElementById('h5-settings-sync-peers').innerText));
  await assertFits(page, '390 Main engine');
  if (SHOTS) { await page.evaluate(() => document.getElementById('h5-set-engines').scrollIntoView({ block: 'start' })); await settled(page); await page.screenshot({ path: path.join(SHOTS, 'settings-scope-main-engine-390.png') }); }
  await toggleGroup(page, 'main-engine', press);
  // Connection in This device: the list (no switches), Link a device, the file access switch, the Environment table and Advanced, no pill.
  await chooseTab(page, 'local', press);
  await toggleGroup(page, 'connection', press);
  await page.waitForFunction(() => document.querySelector('.h5-link-row') && document.getElementById('h5-peer-fs-enabled'));
  const own = await page.evaluate(() => [...document.getElementById('h5-set-engines').children].filter(el => !el.hidden && el.tagName !== 'HEADER' && el.getBoundingClientRect().height > 0).map(el => el.id).filter(id => id));
  assert.deepEqual(own, ['h5-sec-device-info', 'h5-sec-device-plugins', 'h5-sec-task-list-devices', 'h5-sec-engine-name', 'h5-sec-link', 'h5-sec-peer-fs', 'h5-sec-workdir', 'h5-sec-claude-code', 'h5-sec-claude-chat-limit'], 'Environment and Advanced are pages of their own now');
  assert.deepEqual(await labelsOf(page, 'connection'), INFO, 'the one pill of Engines in this tab: Show in task list');
  assert.equal(await page.locator('#h5-engine-list .h5-engine-visible').count(), 0, 'the "Show in task list" switches are in Info');
  await assertFits(page, '390 Connection');
  await toggleGroup(page, 'connection', press);
  await chooseTab(page, 'shared', press);

  // Plugin market in Shared: its two tabs have no pill. T-Attention's page: the guide, the notifiers, their rules and the summary; Telegram's pill says who sends.
  await toggleGroup(page, 'plugins', press);
  await page.locator('#h5-plugins-installed').waitFor();
  assert.deepEqual(await labelsOf(page, 'plugins'), []);
  await assertFits(page, '390 Plugin market');
  if (SHOTS) { await page.evaluate(() => document.getElementById('h5-set-plugins').scrollIntoView({ block: 'start' })); await settled(page); await page.screenshot({ path: path.join(SHOTS, 'settings-scope-plugins-390.png') }); }
  await openPluginPage(page, 'feature:attention');
  await page.waitForFunction(() => document.querySelector('.h5-plugin-notifier[data-name="telegram"]') && document.getElementById('h5-attention-summary-save'));
  assert.deepEqual(await labelsOf(page, 'plugin:feature:attention'), ATTENTION);
  for (const id of ['#h5-attention-widget-enabled', '#h5-attention-token-create', '#h5-plugins-tab-available']) assert.equal(await page.locator(`.h5-plugin-page ${id}`).count(), 0, `${id} is not in T-Attention's page`);
  assert.equal(await page.locator('.h5-plugin-notifier[data-name="telegram"] .h5-scope').getAttribute('data-scope'), 'telegram');
  await assertFits(page, '390 T-Attention page');
  // The page of the rules, opened from T-Attention's, has no pill that repeats it.
  await press(page.locator('#h5-plugins-rules-open'));
  await page.locator('.h5-plugin-page[data-page="rules"] #h5-notify-save').waitFor();
  assert.equal(await page.locator('.h5-plugin-page[data-page="rules"] .h5-plugin-page-body > .h5-scope').count(), 0);
  await press(page.locator('.h5-plugin-page[data-page="rules"] .h5-plugin-page-back'));
  await page.locator('.h5-plugin-page[data-page="rules"]').waitFor({ state: 'detached' });
  await closePluginPage(page);
  // The Desktop window's page: the shared language (no pill: nothing is news) and this device's switch.
  await openPluginPage(page, 'widget');
  await page.waitForFunction(() => document.getElementById('h5-attention-widget-language') && document.getElementById('h5-attention-widget-enabled'));
  assert.deepEqual(await labelsOf(page, 'plugin:widget'), WIDGET);
  await assertFits(page, '390 Desktop window page');
  await closePluginPage(page);
  await toggleGroup(page, 'plugins', press);

  // Account and security in This device: the tokens.
  await chooseTab(page, 'local', press);
  await toggleGroup(page, 'account-security', press);
  await page.waitForFunction(() => document.getElementById('h5-attention-token-create'));
  assert.deepEqual(await labelsOf(page, 'account-security'), []);
  assert.deepEqual(errors, []);
  await context.close();
}

async function testNarrow(browser) {
  const { context, page, errors, press } = await openPage(browser, { width: 320 });
  await openSheet(page);
  await openEngines(page); // the tab row is drawn inside the pages that have per-device parts (Engines is the first of them)
  for (const [id, expected, ready] of [
    ['alibaba-cloud', UPLOAD, () => document.getElementById('h5-oss-agent-enabled')],
    ['translation', VOICE, () => document.getElementById('h5-tr-model').value === 'deepseek-chat'],
    ['main-engine', [], () => document.getElementById('h5-settings-sync-now')],
    ['plugins', [], () => document.getElementById('h5-plugins-installed')],
    ['info', INFO, () => document.querySelectorAll('#h5-shown-devices .h5-shown-device').length === 1],
    ['apps', APPS, () => document.getElementById('h5-android-app-moved')],
    ['account-security', [], () => document.getElementById('h5-access-title').textContent],
  ]) {
    // Only the pages that hold parts of both kinds have the tab row (Engines, Account and security, Connection details).
    if (['main-engine', 'plugins', 'info', 'account-security'].includes(id) && (await page.getAttribute(`#h5-settings-tab-${TAB_OF[id]}`, 'aria-selected', { timeout: 1000 }).catch(() => null)) !== 'true') await chooseTab(page, TAB_OF[id], press);
    await toggleGroup(page, id, press);
    await page.waitForFunction(ready);
    assert.deepEqual(await labelsOf(page, id), expected, `320 ${id}`);
    await assertFits(page, `320 ${id}`);
    await toggleGroup(page, id, press);
  }
  assert.deepEqual(errors, []);
  await context.close();
}

async function testHidden(browser, sync) {
  const { context, page, errors, press } = await openPage(browser, { width: 390, sync });
  await openSheet(page);
  assert.equal(await page.locator('#h5-settings-tabs').count(), 0, `${sync}: no tabs`);
  // No tabs: the groups of this device, then the shared ones; Main engine has nothing without the sync.
  assert.deepEqual(await listedGroups(page), HOME_GROUPS);
  for (const id of ['alibaba-cloud', 'translation', 'info', 'connection', 'plugins', 'account-security']) await toggleGroup(page, id, press);
  await page.waitForFunction(() => document.querySelector('.h5-link-row') && document.getElementById('h5-plugins-installed'));
  assert.equal(await page.locator('.h5-scope').count(), 0, `${sync}: no label`);
  assert.equal(await page.locator('#h5-sec-settings-sync').count(), 0, `${sync}: no status line`);
  assert.equal(await page.locator('#h5-settings-sync').evaluate(node => node.hidden), true);
  // The Connection parts in their order.
  await openSettingsGroup(page, 'connection');
  const parts = await page.evaluate(() => [...document.getElementById('h5-set-engines').children].filter(el => !el.hidden && el.tagName !== 'HEADER' && el.getBoundingClientRect().height > 0).map(el => el.id).filter(id => id));
  assert.deepEqual(parts, ['h5-sec-device-info', 'h5-sec-device-plugins', 'h5-sec-task-list-devices', 'h5-sec-engine-name', 'h5-sec-link', 'h5-sec-peer-fs', 'h5-sec-workdir', 'h5-sec-claude-code', 'h5-sec-claude-chat-limit']);
  // A save says Saved and nothing about copying.
  await openSettingsGroup(page, 'translation');
  await page.locator('#h5-tr-model').fill('edited-again');
  await page.locator('#h5-tr-save').scrollIntoViewIfNeeded();
  await press(page.locator('#h5-tr-save'));
  await page.waitForFunction(() => document.getElementById('h5-tr-feedback').textContent === 'Translation settings saved');
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('#h5-tr-sync').evaluate(node => node.hidden), true);
  assert.deepEqual(errors, []);
  await context.close();
}

async function testDesktop(browser) {
  const { context, page, errors, press } = await openPage(browser, { wide: true });
  await openSheet(page);
  await toggleGroup(page, 'alibaba-cloud', press);
  await page.waitForFunction(() => document.getElementById('h5-oss-agent-enabled'));
  assert.deepEqual(await labelsOf(page, 'alibaba-cloud'), UPLOAD);
  // On a wide sheet the details line is on the same line as its heading.
  const same = await page.evaluate(() => [...document.querySelectorAll('#h5-set-keys-storage .h5-scoped-heading')].filter(row => row.querySelector('.h5-scope')).every(row => {
    const heading = row.querySelector('.h5-setting-subheading').getBoundingClientRect();
    const label = row.querySelector('.h5-scope').getBoundingClientRect();
    return label.left > heading.right - 1 && Math.abs((label.top + label.bottom) / 2 - (heading.top + heading.bottom) / 2) < 6;
  }));
  assert.ok(same, 'labels sit beside their headings');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testChinese(browser) {
  const { context, page, errors, press } = await openPage(browser, { width: 390, zh: true });
  await openSheet(page);
  await openEngines(page);
  assert.deepEqual(await page.locator('#h5-settings-tabs [role="tab"]').allInnerTexts(), ['\u5171\u4eab', '\u672c\u673a']);
  assert.equal(await page.locator('#h5-settings-tab-hint').innerText(), '\u8fd9\u91cc\u7684\u4fee\u6539\u4f1a\u590d\u5236\u5230\u6240\u6709\u5173\u8054\u8bbe\u5907');
  await toggleGroup(page, 'alibaba-cloud', press);
  await page.waitForFunction(() => document.getElementById('h5-oss-agent-enabled'));
  const texts = await page.locator('#h5-sec-oss .h5-scope').allInnerTexts();
  assert.deepEqual(texts.map(text => unmarked(text).replace(/\s+/g, ' ')), ['\u7b49\u5f85\u540c\u6b65\u5230 K02']);
  await assertFits(page, 'zh Alibaba Cloud');
  await toggleGroup(page, 'alibaba-cloud', press);
  await toggleGroup(page, 'main-engine', press);
  await page.waitForFunction(() => document.getElementById('h5-settings-sync-now'));
  const status = await page.locator('#h5-sec-settings-sync').innerText();
  assert.match(status, /\u8bbe\u7f6e\u540c\u6b65/);
  assert.match(status, /\u7acb\u5373\u540c\u6b65/);
  assert.match(status, /K01 · \u5728\u7ebf · \u4e0a\u6b21\u540c\u6b65\uff1a2 \u5206\u949f\u524d/);
  assert.ok(!/Settings sync|Sync now|Online|Offline|Synced/.test(status), status);
  await toggleGroup(page, 'main-engine', press);
  await toggleGroup(page, 'plugins', press);
  await openPluginPage(page, 'feature:attention');
  await page.waitForFunction(() => document.querySelector('.h5-plugin-notifier[data-name="telegram"] .h5-scope'));
  const telegram = await page.locator('.h5-plugin-notifier[data-name="telegram"] .h5-scope-label').innerText();
  assert.equal(telegram, 'Telegram\uff1a\u7531\u4e00\u53f0\u8bbe\u5907\u53d1\u9001');
  const all = (await page.locator('.h5-plugin-page .h5-scope').allInnerTexts()).join('\n');
  assert.ok(!/Shared across|This device only|Setup guide|Window language|On or off/.test(all), all);
  await assertFits(page, 'zh Plugin market');
  await closePluginPage(page);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testLinkedPhone(browser);
    await testNarrow(browser);
    await testHidden(browser, 'alone');
    await testHidden(browser, 'missing');
    await testDesktop(browser);
    await testChinese(browser);
    console.log('h5 settings scope labels browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
