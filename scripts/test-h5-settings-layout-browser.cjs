// Browser test of the layout of the Settings page (scripts/h5-shell/Settings.jsx, Form.jsx, Engines.jsx, settings-target.mjs) in real Chromium, with the
// server mocked. On a computer: the page right of the navigation rail (left = NAV_WIDTH, no backdrop), the group list as a vertical tab list (arrow keys,
// the chosen group's title takes the focus), every group's cards, Escape closing it with the focus back on the opener. On a phone: the group list, then
// one full-screen page per group, left with its back arrow, Escape and the back button. Both: the order of the groups and of the cards, "Advanced" in
// Connection folded with the one-way options inside, the old group ids opening the group and part that took their place, switches for the options that
// take effect at once, the "more" menu of a device row, no horizontal overflow and 44px touch targets at 320 and 390 px, and the Chinese titles.
// H5_SHOT_DIR=<dir> saves screenshots: the phone list, Connection and Advanced at 390px (3x), and Connection at 1440px.
const { chromium } = require('playwright');
const { addShell } = require('./h5-shell-test-script.cjs');
const { openGroup, backToList, groupShown, listedGroups, listedTitles, engineAction, engineActions, openPluginPage, closePluginPage } = require('./settings-test-helper.cjs');
const { settled } = require('./browser-test-wait.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const html = fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

// Here no device is linked, so there are no tabs: this device's groups, then the shared ones (Main engine has nothing to show without the settings sync).
const GROUP_IDS = ['info', 'apps', 'sound-vibration', 'connection', 'account-security', 'tencent-cloud', 'alibaba-cloud', 'deepseek', 'glm', 'translation', 'security', 'claude', 'plugins', 'usage-data'];
// The Installed tab of the Plugin market: the features built into T-Agent, the built-in plugins by title, then the market's.
const INSTALLED = ['feature:browser', 'feature:attention', 'feature:mail', 'feature:learn', 'android', 'claude', 'widget', 'email', 'telegram', 'word-count'];
// Touch targets of at least 44 x 44px in touch input mode (the theme's choice).
async function assertTouch(page, selector, label) {
  const small = await page.locator(selector).evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().height > 0).map(node => node.getBoundingClientRect()).filter(box => box.width < 44 || box.height < 44).map(box => `${Math.round(box.width)}x${Math.round(box.height)}`));
  if (small.length) throw new Error(`${label}: touch targets under 44px: ${small.join(', ')}`);
}
const GROUPS = ['Info', 'Apps', 'Sound and vibration', 'Connection', 'Account and security', 'Tencent Cloud', 'Alibaba Cloud', 'DeepSeek', 'GLM', 'Translation', 'Security', 'Claude', 'Plugin market', 'Usage data'];
const ZH_GROUPS = ['\u4fe1\u606f', '\u5e94\u7528', '\u58f0\u97f3\u548c\u9707\u52a8', '\u8fde\u63a5', '\u8d26\u53f7\u548c\u5b89\u5168', '\u817e\u8baf\u4e91', '\u963f\u91cc\u4e91', 'DeepSeek', 'GLM', '\u7ffb\u8bd1', '\u5b89\u5168', 'Claude', '\u63d2\u4ef6\u5e02\u573a', '\u4f7f\u7528\u6570\u636e'];

// The fetch of the page: enough for every group to draw its parts. A linked service and one plain remote engine make the device list a real one.
function mockServer() {
  window.calls = [];
  const links = [{ id: 'l1', name: 'Office Mac', state: 'online', role: 'initiator', peer_url: 'http://10.0.0.2:14002', remote_server_id: 2 }];
  const servers = [
    { id: 2, name: 'Office Mac', base_url: 'http://10.0.0.2:14002', status: 'online', remote_version: '2.109.0', can_rename: true, name_source: 'engine' },
    { id: 3, name: 'Old laptop', base_url: 'http://10.0.0.3:14002', status: 'offline', remote_version: '2.80.0', last_error: 'REMOTE_TIMEOUT' },
  ];
  const routes = {
    '/auth/me': { work_dir: null, effective_work_dir: '/home/t/tasks', access_mode: 'remote', authenticator_bound: true, listen_host: '0.0.0.0' },
    '/api/oss/config': { enabled: false, hasAccessKeySecret: false },
    '/api/oss/agent-access': { enabled: true },
    '/api/agent-skills': { skills: ['t-attention', 'tcli'].map(name => ({ name, description: `The ${name} skill.`, claude: { installed: true, current: true, conflict: null, path: `/home/t/.claude/skills/${name}/SKILL.md` } })), user: null },
    '/api/browser-ext': { protocol: 1, connected: true, browsers: [{ browser_id: 'br_aaaaaaaaaaaa', name: 'Chrome on macOS', version: '1.0.0', online: true, active: true, browser: { name: 'Chrome' }, last_seen_at: '2026-11-12T10:00:00.000Z' }], extension_dir: '/home/t/t-agent/extensions/chrome', extension_present: true, server_url: 'http://127.0.0.1:3000' },
    '/api/translate/config': { provider: 'deepseek', providers: { deepseek: { label: 'DeepSeek', hasApiKey: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat' } } },
    '/api/speech/config': { keySource: 'none', region: 'cn', regions: { cn: { label: 'China', endpoint: 'wss://cn.example/ws' } }, language: 'zh', languages: { zh: 'Chinese' }, model: 'asr-1', noiseThreshold: null, hotwords: '', vocabularyId: '', endpoint: '' },
    '/api/remote-servers': servers,
    '/api/service-links': { supported: true, links },
    '/api/system/version': { app_version: '2.109.0', boot_id: 'b1', restart: { supported: true } },
    '/api/system/engine-name': { name: 'Home Mac', default_name: 'home-mac', custom: true },
    '/api/peer-fs/settings': { enabled: false },
    '/api/shared-rules': { configured: true, content: '# Shared\n\nShort sentences.\n', content_revision: '1'.repeat(64), size: 26, max_bytes: 262144, path: '~/.claude/shared/CLAUDE.shared.md', claude_md_path: '~/.claude/CLAUDE.md', import_line: '@~/.claude/shared/CLAUDE.shared.md', import_line_present: true, last: null },
    '/api/remote-tokens': [{ id: 5, name: 'laptop', token_prefix: 'tae_ab', scopes: 'engine' }],
    '/api/attention/tokens': { tokens: [] },
    '/api/attention/settings/summary': { enabled: false, provider: 'deepseek', model: '', providers: [{ id: 'deepseek', label: 'DeepSeek', hasApiKey: true }] },
    // The Plugin market: the built-in plugins of this engine, one plugin of the market installed on every device, and one more in the index.
    '/api/plugin-market/status': { supported: true, instance_id: 'i-home', name: 'Home Mac', plugins: [
      ...['claude', 'email', 'telegram', 'widget', 'android'].map(name => ({ name, kind: name === 'claude' ? 'listener' : 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' })),
      { name: 'word-count', kind: 'listener', builtIn: false, installed: true, version: '0.3.0', origin: 'index', state: 'installed' },
    ] },
    '/api/plugin-market/installed': { plugins: { 'word-count': { installed: true, kind: 'listener', source: { type: 'index' }, version: '0.3.0', commit: '', at: 5, by: 'i-home' } } },
    '/api/attention/market': { plugins: [{ name: 'word-count', kind: 'listener', description: 'Counts the words of each answer.', version: '0.3.0', installed: true, installedVersion: '0.3.0', origin: 'index' }, { name: 'pager', kind: 'notifier', description: 'Pages you on a pager.', version: '1.0.0', installed: false }], sources: [] },
  };
  window.fetch = async (url, options = {}) => {
    const method = options.method || 'GET';
    window.calls.push({ method, url });
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
    const known = routes[String(url).split('?')[0]];
    if (known && method === 'GET') return reply(known);
    return reply({ error: 'NOT_FOUND' }, 404);
  };
}

async function openPage(browser, { width, height = 800, zh = false, scale = 1, touch = true }) {
  const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { hasTouch: true, isMobile: true } : {}), deviceScaleFactor: scale });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://app.test/', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.clock.install(); // time runs normally; the page's own delay below (a timer) runs ahead on this clock instead of a sleep
  await page.goto('http://app.test/');
  if (zh) await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
  await page.addStyleTag({ content: read('public/css/h5.css') });
  await page.evaluate(mockServer);
  for (const file of ['public/js/local-keys.js', 'public/js/i18n.js', 'public/js/i18n-zh-ui.js', 'public/js/i18n-zh-server.js', 'public/js/i18n-zh-extra.js']) await page.addScriptTag({ content: read(file) });
  await addShell(page);
  // The actions h5.js registers (it is not loaded here).
  await page.evaluate(() => {
    let seq = 0;
    window.H5UI.actions.openSettings = group => window.H5UI.set({ settingsOpen: true, settingsTarget: typeof group === 'string' && group ? { id: group, seq: ++seq } : null });
    window.H5UI.actions.closeSettings = () => window.H5UI.set({ settingsOpen: false, settingsTarget: null });
  });
  return { context, page, errors };
}

async function openSheet(page, target = null) {
  await page.evaluate(next => window.H5UI.set({ settingsOpen: true, settingsTarget: next }), target);
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await settled(page);
}
async function closeSheet(page) {
  await page.evaluate(() => window.H5UI.set({ settingsOpen: false }));
  await page.waitForFunction(() => !document.getElementById('h5-settings') && !document.getElementById('h5-settings-page'));
}
// The group shown now (its id without `h5-set-`), or null: on a phone the group list shows none.
const shownGroup = page => page.evaluate(() => {
  const node = [...document.querySelectorAll('.h5-setting-group')].find(el => !el.hidden);
  if (!node) return null;
  const pageNode = document.getElementById('h5-settings-page');
  if (pageNode && pageNode.contains(node) && pageNode.classList.contains('MuiModal-hidden')) return null;
  return node.dataset.group;
});

// Nothing on the page is wider than the screen, and every visible button, row and switch label is at least 44px high (touch).
async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const surfaces = [...document.querySelectorAll('#h5-settings .h5-settings-page, #h5-settings-page:not(.MuiModal-hidden) .MuiDialog-paper')];
    const inner = document.documentElement.clientWidth;
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const all = surfaces.flatMap(surface => [...surface.querySelectorAll('*')]);
    const outside = all.filter(visible).filter(el => !el.closest('.MuiTouchRipple-root')).filter(el => { const r = el.getBoundingClientRect(); return r.right > inner + 0.5 || r.left < -0.5; }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName);
    const small = all.filter(el => el.matches('button, [role="button"], .h5-switch-row')).filter(visible).filter(el => !el.closest('.MuiSwitch-root, .MuiCheckbox-root, .MuiRadio-root'))
      .map(el => ({ id: el.id || el.textContent.trim().slice(0, 40) || String(el.className).slice(0, 40), height: el.getBoundingClientRect().height })).filter(item => item.height < 43.5);
    return { outside, small, scroll: document.documentElement.scrollWidth - innerWidth, input: document.documentElement.dataset.input, surfaces: surfaces.length };
  });
  assert.ok(result.surfaces > 0, `${label}: the page is there`);
  assert.deepEqual(result.outside, [], `${label}: nothing is wider than the screen`);
  assert.ok(result.scroll <= 0, `${label}: no horizontal page scroll`);
  assert.equal(result.input, 'touch', `${label}: the page is in touch mode`);
  assert.deepEqual(result.small, [], `${label}: every button is a 44px touch target`);
}

// The cards of the shown group (their ids), in order, leaving out what draws nothing.
const cardsOf = (page, id) => page.evaluate(group => [...document.getElementById(`h5-set-${group}`).children].filter(el => el.tagName !== 'HEADER' && !el.classList.contains('h5-group-description') && !el.hidden && el.getBoundingClientRect().height > 0).map(el => el.id || el.dataset.slot || el.className.split(' ')[0]), id);

// The options that take effect at once are switch rows; a checkbox is only in a form saved with a button, or to pick several items.
async function assertSwitches(page, ids, label) {
  for (const id of ids) {
    const kind = await page.evaluate(inputId => { const input = document.getElementById(inputId); return input ? [Boolean(input.closest('.MuiSwitch-root')), Boolean(input.closest('.h5-switch-row'))] : null; }, id);
    assert.deepEqual(kind, [true, true], `${label}: #${id} is a switch in a switch row`);
  }
}
const CHECKBOXES_ALLOWED = ['h5-attention-summary-enabled'];
const checkboxesOf = (page, id) => page.evaluate(group => [...document.querySelectorAll(`#h5-set-${group} .MuiCheckbox-root input`)].map(input => input.id), id);

async function testPhone(browser, width) {
  const { context, page, errors } = await openPage(browser, { width });
  await openSheet(page);
  // The first page: the groups as two-line rows, no group open, Log out at the end.
  assert.deepEqual(await listedTitles(page), GROUPS);
  assert.equal(await shownGroup(page), null, 'the phone starts on the group list');
  assert.equal(await page.locator('#h5-settings-groups .MuiListItemText-secondary').count(), GROUPS.length, 'every row says what its group holds');
  assert.equal(await page.locator('#h5-settings-groups [role="tab"]').count(), 0, 'a list of rows, not tabs, on a phone');
  const box = await page.locator('#h5-settings .MuiDialog-paper').boundingBox();
  assert.deepEqual([box.x, box.y, box.width], [0, 0, width], 'a full-screen page');
  assert.equal(Math.round((await page.locator('#h5-settings .MuiToolbar-root').boundingBox()).height), 56, 'a 56px app bar');
  await assertFits(page, `${width} list`);

  // The cards of each group, in order, each on its own page.
  await openGroup(page, 'info');
  assert.equal(await page.locator('#h5-settings-page-title').textContent(), 'Info', 'the app bar names the group');
  assert.deepEqual(await page.locator('#h5-set-info .h5-setting-subheading').allTextContents(), ['Working directory', 'Public address', 'Claude Code', 'Plugins on this device']);
  await assertFits(page, `${width} Info`);
  await backToList(page);
  await openGroup(page, 'apps');
  assert.equal(await page.locator('#h5-settings-page-title').textContent(), 'Apps');
  // The VPN and skip-rules cards moved into the Android app: the Android part says so in one line.
  await page.locator('#h5-android-app-moved').waitFor();
  assert.deepEqual(await page.locator('#h5-set-apps .h5-setting-subheading').allTextContents(), ['iPhone app', 'Android app']);
  await assertFits(page, `${width} Apps`);
  await backToList(page);
  // Plugin market: Installed (what every device has) and Market, then a plugin's page with its sections.
  await openGroup(page, 'plugins');
  await page.locator('#h5-plugins-installed').waitFor();
  assert.deepEqual(await page.locator('#h5-plugins-installed .h5-catalog-row').evaluateAll(rows => rows.map(row => row.dataset.id)), INSTALLED);
  assert.deepEqual(await page.locator('#h5-sec-plugin-market [role="tab"]').allTextContents(), ['Installed', 'Market']);
  await assertFits(page, `${width} Plugin market`);
  await page.locator('#h5-plugins-tab-market').tap();
  await page.locator('#h5-market-list .h5-catalog-row[data-id="pager"] .h5-catalog-install').waitFor();
  assert.equal(await page.locator('#h5-market-list .h5-catalog-row[data-id="word-count"] .h5-catalog-install').count(), 0, 'an installed plugin opens its page');
  await assertTouch(page, '#h5-market-list .h5-catalog-install, #h5-market-list .h5-catalog-open, #h5-sec-plugin-market [role="tab"]', `${width} Market`);
  await assertFits(page, `${width} Market`);
  await page.locator('#h5-plugins-tab-installed').tap();
  const browserPage = await openPluginPage(page, 'feature:browser');
  await page.waitForFunction(() => document.querySelector('.h5-browser-row'));
  assert.deepEqual(await browserPage.locator('h3').allTextContents(), ['Settings', 'Browser workflows', 'Site library', 'This device · Home Mac', 'Browser extension']);
  await assertFits(page, `${width} Browser extension page`);
  await closePluginPage(page);
  const plugin = await openPluginPage(page, 'word-count');
  await plugin.locator('#h5-sec-plugin-devices .h5-plugin-device').first().waitFor();
  assert.deepEqual(await plugin.locator('.h5-plugin-device').evaluateAll(rows => rows.map(row => [row.dataset.engine, row.dataset.state])), [['local', 'installed']], 'one row per engine that can report: here only this one');
  await assertFits(page, `${width} word-count page`);
  await closePluginPage(page);
  await backToList(page);
  await openGroup(page, 'alibaba-cloud');
  assert.deepEqual(await page.locator('#h5-set-alibaba-cloud .h5-setting-subheading').allTextContents(), ['Alibaba Cloud OSS', 'Bailian']);
  await page.waitForFunction(() => document.getElementById('h5-oss-agent-enabled'));
  await assertSwitches(page, ['h5-oss-agent-enabled'], 'Alibaba Cloud');
  assert.deepEqual((await checkboxesOf(page, 'alibaba-cloud')).filter(id => !CHECKBOXES_ALLOWED.includes(id)), [], 'no checkbox for an option that takes effect at once');
  await assertFits(page, `${width} Alibaba Cloud`);
  await backToList(page);
  await openGroup(page, 'translation');
  assert.deepEqual(await page.locator('#h5-set-translation .h5-setting-subheading').allTextContents(), ['Translation', 'Voice input']);
  await page.waitForFunction(() => document.getElementById('h5-tr-model').value === 'deepseek-chat');
  await assertFits(page, `${width} Translation`);

  // Devices: the list (this machine first), Link a device, the file access switch, the Environment table, then Advanced (folded).
  await openGroup(page, 'connection');
  await page.waitForFunction(() => document.querySelectorAll('#h5-engine-list .h5-engine-row').length === 3 && document.querySelector('.h5-link-row'));
  await page.locator('#h5-peer-fs-enabled').waitFor();
  assert.deepEqual(await page.locator('#h5-engine-list .h5-engine-row').evaluateAll(rows => rows.map(row => row.dataset.engine)), ['local', '2', '3']);
  assert.deepEqual(await cardsOf(page, 'connection'), ['h5-sec-engine-name', 'h5-sec-link', 'h5-sec-peer-fs', 'h5-sec-environment', 'h5-sec-advanced']);
  assert.deepEqual(await page.locator('#h5-set-connection h3.h5-setting-subheading').allTextContents(), ['Link a device', 'Environment', 'Advanced']);
  assert.equal(await page.locator('#h5-peer-fs .h5-switch-label').textContent(), 'Sessions can read files on linked devices');
  await assertSwitches(page, ['h5-peer-fs-enabled'], 'Connection');
  assert.equal(await page.getAttribute('#h5-devices-advanced-toggle', 'aria-expanded'), 'false', 'Advanced is folded by default');
  assert.equal(await page.locator('#h5-engine-connect-open').isVisible(), false);
  assert.equal(await page.locator('#h5-token-create').isVisible(), false);
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.url === '/api/remote-tokens').length), 0, 'the remote access list is not read while Advanced is folded');
  // A device row: its name and status, and one "more" button whose menu holds every other action (a plain remote row keeps Edit connection).
  for (const engine of ['local', '2', '3']) {
    assert.equal(await page.locator(`.h5-engine-row[data-engine="${engine}"] button:not(.MuiSwitch-switchBase):not(#h5-restart)`).count(), 1, `${engine}: one button on the row, "more"`);
  }
  assert.deepEqual(await engineActions(page, '3'), ['h5-engine-check', 'h5-engine-update', 'h5-engine-edit', 'h5-engine-remove']);
  assert.deepEqual(await engineActions(page, '2'), ['h5-engine-rename', 'h5-engine-check', 'h5-engine-update', 'h5-engine-remove'], 'a linked row has no Edit connection');
  assert.deepEqual(await engineActions(page, 'local'), ['h5-engine-rename']);
  await engineAction(page, '3', 'h5-engine-edit');
  await page.locator('#h5-engine-edit [role="dialog"]').waitFor();
  assert.equal(await page.inputValue('#h5-engine-edit-url'), 'http://10.0.0.3');
  await page.locator('#h5-engine-edit-cancel').tap();
  await page.locator('#h5-engine-edit').waitFor({ state: 'detached' });
  await assertFits(page, `${width} Connection`);
  // Advanced unfolds: the one-line explanation, Connect a remote engine, and Let other clients connect to this one.
  await page.locator('#h5-devices-advanced-toggle').scrollIntoViewIfNeeded();
  await page.locator('#h5-devices-advanced-toggle').tap();
  await page.waitForSelector('.h5-token-row');
  await settled(page);
  assert.equal(await page.getAttribute('#h5-devices-advanced-toggle', 'aria-expanded'), 'true');
  assert.deepEqual(await page.locator('#h5-devices-advanced h4.h5-setting-subheading').allTextContents(), ['Connect a remote engine', 'Let other clients connect to this one']);
  assert.match(await page.locator('#h5-devices-advanced-hint').innerText(), /recommended way/);
  assert.equal(await page.locator('#h5-engine-connect-open').isVisible(), true);
  assert.equal(await page.locator('#h5-remote-origin').textContent(), 'http://app.test');
  await assertFits(page, `${width} Advanced`);
  // The connect form still opens from there.
  await page.locator('#h5-engine-connect-open').tap();
  await page.locator('#h5-engine-connect').waitFor();
  await page.locator('#h5-engine-connect-cancel').tap();
  await page.locator('#h5-engine-connect').waitFor({ state: 'detached' });

  // Plugin market: the settings of each plugin are in its page (full screen on a phone): T-Attention's guide, notifiers, rules and AI summary, in that order.
  await openGroup(page, 'plugins');
  await page.locator('#h5-plugins-installed').waitFor();
  assert.deepEqual(await page.locator('#h5-plugins-installed .h5-catalog-row').evaluateAll(rows => rows.map(row => row.dataset.id)), INSTALLED);
  const attention = await openPluginPage(page, 'feature:attention');
  await page.waitForFunction(() => document.getElementById('h5-sec-attention-summary'));
  const order = await attention.locator('.h5-plugin-page-body > [id^="h5-sec-"]').evaluateAll(nodes => nodes.map(node => node.id));
  assert.deepEqual(order, ['h5-sec-plugin-about', 'h5-sec-attention-guide', 'h5-sec-notifier-plugins', 'h5-sec-notify-rules', 'h5-sec-attention-summary']);
  const dialog = await attention.locator('.MuiDialog-paper').boundingBox();
  assert.equal(Math.round(dialog.width), width, `full screen on a phone: ${dialog.width}`);
  await assertFits(page, `${width} T-Attention page`);
  await closePluginPage(page);

  // Sound and vibration: the reminder sound is a switch.
  await openGroup(page, 'sound-vibration');
  assert.deepEqual(await page.locator('#h5-set-sound-vibration h3.h5-setting-subheading').allTextContents(), ['Vibration on key taps', 'Reminders on this device']);
  await assertSwitches(page, ['h5-attention-sound'], 'Sound and vibration');

  await openGroup(page, 'account-security');
  assert.deepEqual(await page.locator('#h5-set-account-security h3.h5-setting-subheading').allTextContents(), ['Access mode', 'Authenticator', 'Passkeys', 'Devices and sign-ins', 'CLI tokens']);
  await page.locator('#h5-access-events-title', { hasText: 'Recent events' }).waitFor();
  await assertFits(page, `${width} Account and security`);

  // Back: the back arrow, Escape and the phone's back button go from a group's page to the list, then close Settings.
  await backToList(page);
  assert.equal(await shownGroup(page), null);
  assert.equal(await page.locator('#h5-settings-groups').isVisible(), true);
  await openGroup(page, 'translation');
  await page.waitForFunction(() => document.getElementById('h5-tr-model').value === 'deepseek-chat'); // the group has read its settings: Escape then goes to a page that is at rest
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.getElementById('h5-settings-page').classList.contains('MuiModal-hidden'));
  assert.equal(await page.locator('#h5-settings').isVisible(), true, 'Escape on a group page goes back to the list');
  await settled(page);
  await openGroup(page, 'account-security');
  await page.waitForTimeout(100); // back.mjs adds the history entry of the new page after the page has drawn it
  await page.goBack();
  await page.waitForFunction(() => document.getElementById('h5-settings-page').classList.contains('MuiModal-hidden'));
  assert.equal(await page.locator('#h5-settings').isVisible(), true, 'the back button goes to the list first');
  assert.equal(await page.evaluate(() => window.H5UI.get().settingsOpen), true);
  await settled(page);
  await page.goBack();
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen);
  assert.equal(new URL(page.url()).pathname, '/', 'the page itself stays');
  assert.deepEqual(errors, []);
  await context.close();
}

// A computer: the page right of the rail, the group list as tabs, a group's cards, keyboard and focus.
async function testWide(browser) {
  const { context, page, errors } = await openPage(browser, { width: 1440, height: 900, touch: false });
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().wide);
  // Opened from a button, as the rail's Settings button does: the focus goes back to it when the page closes.
  await page.evaluate(() => { const button = document.createElement('button'); button.id = 'opener'; button.textContent = 'Settings'; button.style.cssText = 'position:fixed;left:8px;top:300px;z-index:9999'; button.onclick = () => window.H5UI.actions.openSettings(); document.body.append(button); });
  await page.locator('#opener').click();
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await settled(page);
  const box = await page.locator('#h5-settings').boundingBox();
  assert.deepEqual([box.x, box.y, box.width, box.height], [72, 0, 1440 - 72, 900], 'the page fills the window to the right of the navigation rail (NAV_WIDTH)');
  assert.equal(await page.locator('.MuiBackdrop-root:visible').count(), 0, 'no backdrop');
  assert.equal(await page.evaluate(() => !document.getElementById('h5-settings').contains(document.elementFromPoint(36, 300))), true, 'the strip of the rail is not covered');
  assert.equal(await page.evaluate(() => Boolean(document.getElementById('h5-root').closest('[aria-hidden="true"], [inert]'))), false, 'what is beside it stays reachable');
  assert.equal(Math.round((await page.locator('#h5-settings .h5-settings-list').boundingBox()).width), 280, 'a 280px group list');
  // The group list is a vertical tab list; the first group is shown and its tab has the focus.
  assert.equal(await page.getAttribute('#h5-settings-groups', 'role'), 'tablist');
  assert.equal(await page.getAttribute('#h5-settings-groups', 'aria-orientation'), 'vertical');
  assert.deepEqual(await listedGroups(page), GROUP_IDS);
  assert.equal(await shownGroup(page), 'info', 'a computer always shows a group');
  assert.equal(await page.getAttribute('#h5-settings-group-info', 'aria-selected'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-settings-group-info', 'the focus moves into the page');
  assert.equal(await page.locator('#h5-set-info-title').textContent(), 'Info');
  assert.equal(await page.locator('#h5-set-info .h5-group-description').isVisible(), true, 'a one-line description under the title');
  // Arrow keys move the focus through the list; Enter chooses, and the chosen group's title takes the focus.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-settings-group-sound-vibration');
  assert.equal(await shownGroup(page), 'info', 'moving the focus does not change the group yet');
  await page.keyboard.press('End');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-settings-group-usage-data');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-settings-group-info', 'it wraps around');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-set-plugins-title');
  assert.equal(await shownGroup(page), 'plugins');
  assert.equal(await page.getAttribute('#h5-settings-group-plugins', 'aria-selected'), 'true');
  // A plugin's page is a dialog on a computer, over the Settings page; Escape returns to the Plugin market.
  const plugin = await openPluginPage(page, 'feature:attention');
  const paper = await plugin.locator('.MuiDialog-paper').boundingBox();
  assert.equal(Math.round(paper.width), 600, `a 600px dialog: ${paper.width}`);
  await page.keyboard.press('Escape');
  await page.locator('.h5-plugin-page').waitFor({ state: 'detached' });
  assert.equal(await shownGroup(page), 'plugins', 'back on the Plugin market');
  // Each group shows its cards, at most 720px wide, as elevated cards.
  const expected = {
    info: ['Working directory', 'Public address', 'Claude Code', 'Plugins on this device'],
    apps: ['iPhone app', 'Android app'],
    'sound-vibration': ['Vibration on key taps', 'Reminders on this device'],
    connection: ['Link a device', 'Environment', 'Advanced'],
    'account-security': ['Access mode', 'Authenticator', 'Passkeys', 'Devices and sign-ins', 'CLI tokens'],
    'tencent-cloud': ['Tencent Cloud COS'],
    'alibaba-cloud': ['Alibaba Cloud OSS', 'Bailian'],
    deepseek: ['DeepSeek'],
    glm: ['GLM'],
    translation: ['Translation', 'Voice input'],
    claude: ['Defaults for new sessions', 'Shared rules', 'Agent skills'],
    'usage-data': ['Most used \u00b7 last 30 days', 'Not used in 30 days', 'Data'],
  };
  for (const [id, headings] of Object.entries(expected)) {
    await openGroup(page, id);
    if (id === 'connection') await page.locator('#h5-peer-fs-enabled').waitFor();
    if (id === 'claude') await page.locator('#h5-shared-rules-state').waitFor();
    if (id === 'apps') await page.locator('#h5-android-app-moved').waitFor();
    assert.deepEqual(await page.locator(`#h5-set-${id} h3.h5-setting-subheading`).allTextContents(), headings, `${id}: its cards`);
    const cards = await page.locator(`#h5-set-${id} .h5-setting-card`).evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().height > 0).map(node => ({ width: node.getBoundingClientRect().width, radius: getComputedStyle(node).borderTopLeftRadius, shadow: getComputedStyle(node).boxShadow !== 'none' })));
    assert.ok(cards.length >= headings.length - 1, `${id}: cards`);
    for (const card of cards) {
      assert.ok(card.width <= 720 && card.width > 600, `${id}: a card is at most 720px wide (${card.width})`);
      assert.equal(card.radius, '8px', `${id}: 8px corners`);
      assert.equal(card.shadow, true, `${id}: elevation 1`);
    }
  }
  await assertSwitches(page, [], 'wide');
  if (SHOTS) {
    await openGroup(page, 'connection');
    await page.screenshot({ path: path.join(SHOTS, 'settings-page-connection-1440.png') });
  }
  // Escape closes the page, and the focus goes back to the button that opened it.
  await page.locator('#h5-settings-group-account-security').focus();
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen);
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'opener');
  // The close button is there too.
  await openSheet(page);
  await page.locator('#h5-close-settings').click();
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen);
  assert.deepEqual(errors, []);
  await context.close();
}

// Every old group id (and the new ids) opens the group and part that took its place; the parts inside Advanced unfold it.
async function testAliases(browser, wide) {
  const { context, page, errors } = await openPage(browser, wide ? { width: 1440, height: 900, touch: false } : { width: 390 });
  const cases = [
    ['workdir', 'info', 'workdir'], ['oss', 'alibaba-cloud', 'oss'], ['cos', 'tencent-cloud', 'cos'], ['bailian', 'alibaba-cloud', 'bailian'], ['voice', 'translation', 'voice'], ['translate', 'translation', 'translate'],
    ['engines', 'connection', ''], ['service-links', 'connection', 'link'], ['rule-sync', 'claude', 'shared-rules'], ['shared-rules', 'claude', 'shared-rules'], ['peer-fs', 'connection', 'peer-fs'],
    ['remote', 'connection', 'remote'], ['advanced', 'connection', 'advanced'], ['access', 'account-security', 'access'], ['cli-tokens', 'account-security', 'cli-tokens'], ['access-alerts', 'security', 'access-alerts'],
    ['attention', 'plugins', ''], ['devices', 'connection', ''], ['account', 'account-security', ''], ['tasks-files', 'info', ''], ['voice-translate', 'translation', ''],
    ['agent-skills', 'claude', 'agent-skills'], ['attention-skill', 'claude', 'agent-skills'], ['plugin-management', 'plugins', ''],
    // A part of a plugin's page opens that page over the Plugin market, scrolled to the part; `plugin:<id>` opens a page itself.
    ['browser-ext', 'plugins', 'browser-ext', 'feature:browser'], ['notify-rules', 'plugins', 'notify-rules', 'feature:attention'], ['telegram', 'plugins', 'telegram', 'telegram'], ['plugin:word-count', 'plugins', '', 'word-count'],
    ['keyboard', 'sound-vibration', ''], ['key-haptics', 'sound-vibration', 'key-haptics'], ['agent-backends', 'deepseek', ''], ['claude-backends', 'deepseek', ''], ['glm', 'glm', 'glm'], ['agent-config', 'claude', 'agent-config'],
  ];
  const label = wide ? 'wide' : 'phone';
  let seq = 0;
  for (const [id, group, section, pluginPage] of cases) {
    seq += 1;
    await openSheet(page, { id, seq });
    await page.waitForFunction(groupId => { const node = document.getElementById(`h5-set-${groupId}`); return node && !node.hidden; }, group);
    if (!wide) await page.waitForFunction(() => !document.getElementById('h5-settings-page').classList.contains('MuiModal-hidden'));
    await settled(page);
    assert.equal(await shownGroup(page), group, `${label}: ${id} opens ${group}`);
    assert.equal(await groupShown(page, group), true);
    const advanced = await page.getAttribute('#h5-devices-advanced-toggle', 'aria-expanded').catch(() => null);
    if (group === 'connection') assert.equal(advanced, ['remote', 'advanced'].includes(id) ? 'true' : 'false', `${label} ${id}: Advanced`);
    if (pluginPage) await page.locator(`.h5-plugin-page[data-page="${pluginPage}"]`).waitFor();
    if (section) {
      await page.locator(`#h5-sec-${section}`).waitFor();
      await page.clock.runFor(450); // the second look of the reveal (Form.jsx Group: a timer of 400 ms)
      const shown = await page.evaluate(sectionId => {
        const scroller = document.querySelector('.h5-plugin-page .h5-plugin-page-body') || [...document.querySelectorAll('.h5-settings-body')].find(el => el.getBoundingClientRect().height > 0);
        const body = scroller.getBoundingClientRect();
        const box = document.getElementById(`h5-sec-${sectionId}`).getBoundingClientRect();
        return box.top >= body.top - 1 && box.top < body.bottom - 20;
      }, section);
      assert.ok(shown, `${label} ${id}: the part ${section} is scrolled into view`);
    }
    await closeSheet(page);
  }
  // The target is used once: the page opened again without one starts as it does without a target.
  await openSheet(page);
  assert.equal(await shownGroup(page), wide ? 'info' : null);
  await closeSheet(page);
  // An unknown id opens the page as without a target.
  await openSheet(page, { id: 'no-such-group', seq: 99 });
  assert.equal(await shownGroup(page), wide ? 'info' : null);
  assert.deepEqual(errors, []);
  await context.close();
}

// The screenshots, in a page of their own: an element screenshot drops Chromium's touch emulation, so it would change the checks that follow.
async function takeShots(browser) {
  const { context, page } = await openPage(browser, { width: 390, scale: 3 });
  await openSheet(page);
  await page.screenshot({ path: path.join(SHOTS, 'settings-list-390.png') });
  await openGroup(page, 'connection');
  await page.waitForFunction(() => document.querySelectorAll('#h5-engine-list .h5-engine-row').length === 3 && document.querySelector('.h5-link-row') && document.querySelector('#h5-peer-fs-enabled'));
  await settled(page);
  await page.screenshot({ path: path.join(SHOTS, 'settings-connection-390.png') });
  await page.locator('#h5-devices-advanced-toggle').scrollIntoViewIfNeeded();
  await page.locator('#h5-devices-advanced-toggle').click();
  await page.waitForSelector('.h5-token-row');
  await settled(page);
  await page.locator('#h5-sec-advanced').screenshot({ path: path.join(SHOTS, 'settings-advanced-390.png') });
  await context.close();
}

async function testChinese(browser) {
  const { context, page, errors } = await openPage(browser, { width: 320, zh: true });
  assert.equal(await page.evaluate(() => I18n.get()), 'zh');
  await openSheet(page);
  assert.deepEqual(await listedTitles(page), ZH_GROUPS);
  await openGroup(page, 'connection');
  await page.locator('#h5-peer-fs-enabled').waitFor();
  assert.equal(await page.locator('#h5-settings-page-title').textContent(), '\u8fde\u63a5');
  assert.deepEqual(await page.locator('#h5-set-connection h3.h5-setting-subheading').allTextContents(), ['\u5173\u8054\u8bbe\u5907', '\u73af\u5883', '\u9ad8\u7ea7']);
  await page.locator('#h5-devices-advanced-toggle').tap();
  await page.waitForSelector('.h5-token-row');
  await settled(page);
  assert.deepEqual(await page.locator('#h5-devices-advanced h4.h5-setting-subheading').allTextContents(), ['\u8fde\u63a5\u8fdc\u7a0b\u5f15\u64ce', '\u8ba9\u5176\u4ed6\u5ba2\u6237\u7aef\u8fde\u63a5\u5230\u8fd9\u53f0']);
  await assertFits(page, 'Chinese 320 Connection');
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testWide(browser);
    await testPhone(browser, 390);
    await testPhone(browser, 320);
    await testAliases(browser, false);
    await testAliases(browser, true);
    await testChinese(browser);
    if (SHOTS) await takeShots(browser);
    console.log('h5 settings layout: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
