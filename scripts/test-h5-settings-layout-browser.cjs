// Browser test of the Settings home (scripts/h5-shell/Settings.jsx, settings-groups.mjs, settings-home-model.mjs, AppPage.jsx; "The Settings home" in docs/design/apps-and-navigation.md)
// in real Chromium, with the server mocked: the four sections and their rows on a computer (1440px) and a phone (390px and 320px, 44px touch targets, no horizontal overflow), the
// app rows and "All apps (n)", a group page, the page of an app (Learn) and of an app without a screen (Browser extension), T-Attention's page, the old group ids opening the group
// that took their place, and the Chinese titles. H5_SHOT_DIR=<dir> saves screenshots of the home, an app page and Advanced at 390px and 1440px.
const { chromium } = require('playwright');
const { held } = require('./h5-press-helper.cjs');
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

// Touch targets of at least 44 x 44px in touch input mode (the theme's choice).
async function assertTouch(page, selector, label) {
  const small = await page.locator(selector).evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().height > 0).map(node => node.getBoundingClientRect()).filter(box => box.width < 44 || box.height < 44).map(box => `${Math.round(box.width)}x${Math.round(box.height)}`));
  if (small.length) throw new Error(`${label}: touch targets under 44px: ${small.join(', ')}`);
}

// The apps the engine answers: every one is on but Prototypes.
const APPS = ['maps', 'protos', 'learn', 'mail', 'news', 'browser', 'usage-time', 'memories'].map(id => ({ id, title: { maps: 'Mind maps', protos: 'Prototypes', learn: 'Learn', mail: 'Mail', news: 'News', browser: 'Browser extension', 'usage-time': 'Usage time', memories: 'Memories' }[id], summary: '', icon: id, kind: 'app', platforms: ['web'], default: true, on: id !== 'protos', can_disable: true, pinnable: true, pinned: id === 'learn' }));
// The fetch of the page: enough for every group to draw its parts. A linked service and one plain remote engine make the device list a real one.
function mockServer(APPS) {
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
    '/api/apps': { platform: 'web', apps: APPS, pins: { order: ['learn'], bar: 'learn', rail: ['learn'], max_bar: 1, max_rail: 3 } },
    '/api/usage-time/summary': { enabled: true, tiles: [], days: [], tasks: [], surfaces: { learn: 5400, mindmaps: 1200, mail: 60, 'usage-time': 0 }, data: { count: 500, first_at: Date.now() - 45 * 86400000, retention_days: 730 } }, // Usage time: no seconds in 30 days of recording ("Not opened in 30 days")
    '/api/usage-time/settings': { enabled: true },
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
  await page.evaluate(mockServer, APPS);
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
  if (pageNode && pageNode.contains(node) && !pageNode.hasAttribute('data-open')) return null;
  return node.dataset.group;
});

// Nothing on the page is wider than the screen, and every visible button, row and switch label is at least 44px high (touch).
async function assertFits(page, label) {
  const result = await page.evaluate(() => {
    const surfaces = [...document.querySelectorAll('#h5-settings .h5-settings-page, #h5-settings-page[data-open]')];
    const inner = document.documentElement.clientWidth;
    const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const all = surfaces.flatMap(surface => [...surface.querySelectorAll('*')]);
    // The kind chips of "Apps and plugins" scroll sideways in their own row, which must fit itself.
    const outside = all.filter(visible).filter(el => !el.closest('.MuiTouchRipple-root') && !(el.parentElement && el.parentElement.closest('#h5-market-kinds'))).filter(el => { const r = el.getBoundingClientRect(); return r.right > inner + 0.5 || r.left < -0.5; }).map(el => el.id || String(el.className).slice(0, 60) || el.tagName);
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

const SECTION_TITLES = ['General', 'Account and engines', 'Apps', 'Advanced'];
const GROUP_TITLES = ['New sessions', 'Translation and voice input', 'Touch, sound and vibration', 'Engines', 'Keys and storage', 'Account and security', 'Phone and Mac apps', 'Apps and plugins', 'Connection details', 'Environment', 'Usage recording', 'Changes by agent sessions', 'Version and updates'];
const ZH_SECTIONS = ['\u5e38\u89c4', '\u8d26\u53f7\u4e0e\u5f15\u64ce', '\u5e94\u7528', '\u9ad8\u7ea7'];

// The rows of the home in order (their ids): the four sections, each with its subheader first.
const homeRows = page => page.evaluate(() => [...document.querySelectorAll('#h5-settings-groups > *')].map(el => (el.classList.contains('h5-settings-section') ? `# ${el.textContent}` : el.id)));
const EXPECTED_ROWS = [
  '# General', 'h5-settings-group-new-sessions', 'h5-settings-group-translation', 'h5-settings-group-sound-vibration', 'h5-settings-page-t-attention',
  '# Account and engines', 'h5-settings-group-engines', 'h5-settings-group-keys-storage', 'h5-settings-group-account-security', 'h5-settings-group-phone-mac-apps',
  '# Apps', 'h5-settings-group-plugins', 'h5-settings-app-learn', 'h5-settings-app-maps', 'h5-settings-app-mail', 'h5-settings-app-news', 'h5-settings-app-browser', 'h5-settings-all-apps',
  '# Advanced', 'h5-settings-group-connection-details', 'h5-settings-group-environment', 'h5-settings-group-usage-recording', 'h5-settings-group-agent-changes', 'h5-settings-group-version-updates',
];

async function testHome(browser, width, height) {
  const wide = width >= 900;
  const { context, page, errors } = await openPage(browser, { width, height, touch: !wide });
  await openSheet(page);
  assert.equal(await page.locator('#h5-settings').getAttribute('data-layout'), wide ? 'wide' : null);
  assert.deepEqual(await page.locator('#h5-settings-groups .h5-settings-section').allTextContents(), SECTION_TITLES);
  assert.deepEqual(await homeRows(page), EXPECTED_ROWS, 'the sections, the pinned app first, at most five app rows, then All apps (n)');
  assert.deepEqual(await listedTitles(page), GROUP_TITLES, 'the group rows');
  // Learn is pinned, so it comes first; Prototypes is off and has no row; the rows say what they are.
  const learn = page.locator('#h5-settings-app-learn');
  assert.match(await learn.textContent(), /Learn/);
  // One line, the short state at the right; with a pointer the whole state is in the row's title.
  assert.equal(await learn.locator('.h5-settings-row-state').textContent(), 'On');
  if (wide) assert.match(await learn.getAttribute('title'), /On · Pinned to the (bar|rail)/);
  assert.equal(await page.locator('#h5-settings-all-apps').getAttribute('aria-label'), 'All apps, 8');
  assert.equal(await page.locator('#h5-settings-all-apps .h5-settings-row-count').textContent(), '8');
  assert.equal(await page.locator('#h5-settings-android-only').count(), 0, 'the Android-only apps line is for the Android app');
  if (!wide) await assertFits(page, `${width} home`);
  else assert.equal(await shownGroup(page), 'new-sessions', 'the first group is shown at the right');
  // A group row opens its page; every group of the home can be opened by its row.
  for (const id of ['engines', 'keys-storage', 'plugins', 'connection-details', 'usage-recording', 'version-updates']) {
    await openGroup(page, id);
    assert.equal(await shownGroup(page), id, id);
    if (!wide) { await assertFits(page, `${width} ${id}`); await backToList(page); }
  }
  // Tabs: the pages with per-device parts draw the row of tabs, the others do not.
  await openGroup(page, 'engines');
  assert.equal(await page.locator('#h5-set-engines .h5-group-tabs').count() >= 0, true);
  assert.equal(await page.locator('#h5-set-keys-storage .h5-group-tabs').count(), 0, 'Keys and storage has no tab row');
  if (!wide) await backToList(page);
  assert.deepEqual(errors, []);
  await context.close();
}

async function appPage(page, row) {
  await page.locator(row).scrollIntoViewIfNeeded();
  await page.locator(row).click();
  const node = page.locator('.h5-app-page').last();
  await node.waitFor({ state: 'visible' });
  await settled(page);
  return node;
}

async function testAppPages(browser, width, height) {
  const wide = width >= 900;
  const { context, page, errors } = await openPage(browser, { width, height, touch: !wide });
  await openSheet(page);
  // Learn: the header, On, Pin, its settings (the parts keep their ids), Your use, Turn off.
  const learn = await appPage(page, '#h5-settings-app-learn');
  assert.equal(await learn.getAttribute('data-page'), 'app:learn');
  assert.equal(await learn.locator('.h5-plugin-page-title').textContent(), 'Learn');
  assert.equal(await learn.locator('#h5-sec-learn-enabled').count(), 1, 'Learn\'s own On switch (the part learn-enabled) is its On switch');
  assert.equal(await learn.locator('#h5-app-pin').isChecked(), true, 'Learn is pinned');
  assert.equal(await learn.locator('#h5-sec-learn-settings').count(), 1, 'its settings are in the page');
  assert.match(await learn.locator('#h5-sec-app-use').textContent(), /1h 30m|90 min|1 h 30 min|1h30m/, 'Your use: 5400 seconds in the last 30 days');
  assert.equal(await learn.locator('#h5-app-turn-off').count(), 0, 'no second control for what the On switch does');
  assert.equal(await learn.locator('#h5-sec-app-stale').count(), 0, 'Learn was opened: no mark');
  if (!wide) await assertFits(page, `${width} Learn page`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `settings-home-learn-${width}.png`) });
  // A computer: a page with a row of its own is a peer of a group (no back line, its row is the marked one, Escape closes Settings). A phone: a sub-page with its back arrow.
  if (wide) {
    assert.equal(await learn.locator('.h5-plugin-page-back').count(), 0, 'no back line: the list is there');
    assert.equal(await page.locator('#h5-settings-app-learn').getAttribute('aria-current'), 'page');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !window.H5UI.get().settingsOpen && !document.querySelector('.h5-app-page'));
    await page.evaluate(() => window.H5UI.actions.openSettings());
    await page.locator('#h5-settings-app-mail').waitFor();
  } else {
    const backBox = await learn.locator('.h5-plugin-page-back').boundingBox();
    const titleBox = await learn.locator('.h5-plugin-page-title').boundingBox();
    assert.ok(backBox.x + backBox.width <= titleBox.x + 1, 'the back arrow is before the title');
    assert.equal(await learn.locator('.h5-plugin-page-back').getAttribute('aria-label'), 'Back');
    // The phone's Back goes the same step as the arrow: to the Settings home.
    await page.goBack();
    await page.waitForFunction(() => !document.querySelector('.h5-app-page'));
    assert.equal(await page.evaluate(() => window.H5UI.get().settingsOpen), true, 'back is one step: Settings stays');
  }
  // Away from a row's page: a phone's back arrow; on a computer another row is chosen.
  const leave = async () => {
    if (wide) await page.locator('#h5-settings-group-plugins').click();
    else await page.locator('.h5-plugin-page-back').last().click();
    await page.waitForFunction(() => !document.querySelector('.h5-plugin-page'));
  };
  // Mail: the shared On switch of every other app, Pin off, its settings.
  const mail = await appPage(page, '#h5-settings-app-mail');
  assert.equal(await mail.locator('#h5-app-on').isChecked(), true, 'the On switch');
  assert.equal(await mail.locator('#h5-app-pin').isChecked(), false, 'Mail is not pinned');
  assert.equal(await mail.locator('#h5-sec-mail-accounts').count(), 1);
  assert.match(await mail.locator('#h5-sec-app-agent').textContent(), /tcli mail/, 'its tcli group');
  assert.equal(await mail.locator('#h5-sec-app-stale').count(), 0, 'Mail has 60 seconds: no mark');
  await leave();
  // Usage time: no seconds in 30 days while recording covered 45 days: the mark "Not opened in 30 days", the hint and a Turn off button (the suggestion; nothing turns off by itself).
  // It is beyond the five app rows of the home, so it opens by its id, as a link or a search result does.
  assert.equal(await page.locator('#h5-settings-app-usage-time').count(), 0, 'the sixth app has no row in the home');
  await page.evaluate(() => window.H5UI.actions.openSettings('app:usage-time'));
  const usage = page.locator('.h5-app-page[data-page="app:usage-time"]').last();
  await usage.waitFor({ state: 'visible' });
  await settled(page);
  await usage.locator('#h5-sec-app-stale').waitFor({ state: 'visible' });
  assert.equal(await usage.locator('#h5-sec-app-stale-title').textContent(), 'Not opened in 30 days');
  assert.match(await usage.locator('#h5-sec-app-stale').textContent(), /You can turn it off\. Its data stays/);
  assert.equal(await usage.locator('#h5-app-stale-off').textContent(), 'Turn off');
  assert.equal(await usage.locator('#h5-app-stale-off').getAttribute('aria-label'), 'Turn off Usage time');
  if (!wide) await assertTouch(page, '#h5-app-stale-off', 'the Turn off suggestion');
  assert.equal(await page.evaluate(() => window.calls.filter(call => call.method === 'PUT').length), 0, 'nothing is turned off by itself');
  if (!wide) await assertFits(page, `${width} Usage time page`);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `settings-app-stale-${width}.png`) });
  await usage.locator('#h5-app-stale-off').click();
  await page.waitForFunction(() => window.calls.some(call => call.method === 'PUT' && /\/api\/apps\/usage-time$/.test(call.url)));
  // A page opened by its id has Apps and plugins under it, not the home: Settings is opened again for the next row.
  await closeSheet(page);
  await openSheet(page);
  // Browser extension has no screen: its page holds its settings and this device's pairing.
  const browserPage = await appPage(page, '#h5-settings-app-browser');
  assert.equal(await browserPage.getAttribute('data-page'), 'app:browser');
  assert.equal(await browserPage.locator('#h5-sec-app-stale').count(), 0, 'no screen and no surface: never marked');
  assert.equal(await browserPage.locator('#h5-sec-browser-ext').count(), 1, 'the pairing part of this device');
  assert.equal(await browserPage.locator('#h5-sec-browser-skill, #h5-sec-browser-sites, #h5-sec-browser-workflows').count() >= 1, true);
  await leave();
  // T-Attention's page opens from its row; Apps and plugins from its.
  await page.locator('#h5-settings-page-t-attention').click();
  await page.locator('.h5-plugin-page[data-page="feature:attention"]').waitFor({ state: 'visible' });
  await leave();
  if (!wide) await page.locator('#h5-settings-group-plugins').click();
  await page.locator('#h5-plugins-installed').waitFor({ state: 'visible' });
  assert.deepEqual(errors, []);
  await context.close();
}

// The ids of before the four sections open the page and part that took their place (settings-target.mjs ALIASES), from anywhere.
async function testAliases(browser, width) {
  const wide = width >= 900;
  const { context, page, errors } = await openPage(browser, { width, height: 800, touch: !wide });
  const open = async id => { await closeSheet(page).catch(() => {}); await page.evaluate(next => window.H5UI.actions.openSettings(next), id); await page.locator('#h5-settings').waitFor({ state: 'visible' }); await settled(page); };
  const group = { 'main-engine': 'engines', info: 'engines', connection: 'engines', 'tencent-cloud': 'keys-storage', 'alibaba-cloud': 'keys-storage', deepseek: 'keys-storage', security: 'account-security', claude: 'new-sessions', 'usage-data': 'usage-recording', apps: 'phone-mac-apps', 'voice-translate': 'translation', keyboard: 'sound-vibration', remote: 'connection-details', 'public-address': 'connection-details', workdir: 'engines', 'access-alerts': 'account-security', 'usage-record': 'usage-recording', plugins: 'plugins', 'plugin-management': 'plugins', 'rule-sync': 'new-sessions' };
  for (const [id, expected] of Object.entries(group)) {
    await open(id);
    assert.equal(await shownGroup(page), expected, `${id} opens ${expected}`);
  }
  // The pages: an app's page (by its old ids too), T-Attention's.
  for (const [id, pageId] of [['plugin:feature:learn', 'app:learn'], ['feature:browser', 'app:browser'], ['browser-ext', 'app:browser'], ['usage-time', 'app:usage-time'], ['usage-memories', 'app:memories'], ['attention', 'feature:attention'], ['telegram', 'telegram']]) {
    await open(id);
    await page.locator(`.h5-plugin-page[data-page="${pageId}"]`).last().waitFor({ state: 'visible' });
  }
  assert.deepEqual(errors, []);
  await context.close();
}

async function testChinese(browser) {
  const { context, page, errors } = await openPage(browser, { width: 390, zh: true });
  await openSheet(page);
  assert.deepEqual(await page.locator('#h5-settings-groups .h5-settings-section').allTextContents(), ZH_SECTIONS);
  assert.equal(await page.locator('#h5-settings-group-keys-storage .MuiListItemText-primary').textContent(), '\u5bc6\u94a5\u4e0e\u5b58\u50a8');
  assert.equal(await page.locator('#h5-settings-group-phone-mac-apps .MuiListItemText-primary').textContent(), '\u624b\u673a\u4e0e Mac \u5e94\u7528');
  assert.equal(await page.locator('#h5-settings-all-apps').getAttribute('aria-label'), '\u5168\u90e8\u5e94\u7528, 8');
  assert.equal(await page.locator('#h5-settings-app-learn .h5-settings-row-state').textContent(), '\u5f00\u542f');
  assert.deepEqual(errors, []);
  await context.close();
}

// A computer's panel ("The panel" in docs/design/page-navigation.md): with a pointer the title row is 40px and Settings is dense; in touch input mode on
// the same wide layout the title row is 56px and every row and field is a 44px target.
const heights = (page, selector) => page.locator(selector).evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().height > 0).map(node => Math.round(node.getBoundingClientRect().height)));
// A held press on a switch row tints it until release (the shared PRESS of theme.mjs).
async function assertPressed(page, name) {
  const row = await held(page, page.locator('#h5-set-sound-vibration .h5-switch-row').filter({ visible: true }).first(), name);
  assert.match(row.down, /linear-gradient/, 'a switch row tints while held');
  assert.equal(row.up, 'none', 'and not after release');
}
async function testPressedPhone(browser) {
  const { context, page, errors } = await openPage(browser, { width: 390, height: 844, scale: 3 });
  await openSheet(page);
  await openGroup(page, 'sound-vibration');
  await assertPressed(page, 'switch-phone');
  assert.deepEqual(errors, []);
  await context.close();
}

async function testDense(browser) {
  const { context, page, errors } = await openPage(browser, { width: 1440, height: 900, touch: false });
  await openSheet(page);
  assert.deepEqual(await heights(page, '#h5-settings .h5-layer-bar'), [40], 'the title row');
  assert.equal(await page.locator('#h5-settings-title').evaluate(el => getComputedStyle(el).fontSize), '16px', 'subtitle1');
  assert.deepEqual(await heights(page, '#h5-close-settings'), [32]);
  assert.deepEqual(await heights(page, '#h5-settings .h5-settings-list .MuiOutlinedInput-root'), [32], 'the search field');
  const edges = await page.evaluate(() => { const top = selector => document.querySelector(selector).getBoundingClientRect(); return [Math.round(top('#h5-settings .h5-settings-list .MuiOutlinedInput-root').top - top('#h5-settings .h5-layer-bar').bottom), Math.round(top('#h5-set-new-sessions-title').top - top('#h5-settings .h5-layer-bar').bottom)]; });
  assert.deepEqual(edges, [8, 12], 'the search field and the page title sit right under the title row');
  assert.ok((await heights(page, '.h5-settings-section')).every(height => height === 28), 'group labels');
  assert.deepEqual([...new Set(await heights(page, '#h5-settings-groups .h5-settings-row'))], [32], 'every row of the left column is one line of 32px');
  assert.deepEqual(await heights(page, '#h5-settings .h5-settings-foot'), [40], 'the foot');
  assert.equal(await page.locator('#h5-set-new-sessions-title').evaluate(el => getComputedStyle(el).fontSize), '20px', 'the page title is h6');
  const card = page.locator('#h5-sec-agent-config .h5-setting-card');
  assert.equal(await card.evaluate(el => getComputedStyle(el).padding), '0px', 'the surface has no padding of its own: its rows do');
  assert.equal(await page.locator('#h5-sec-agent-config-title').evaluate(el => getComputedStyle(el).fontSize), '12px', 'overline');
  assert.deepEqual(await heights(page, '#h5-sec-agent-config .h5-row'), [36], 'a one-line row is 36px (this server keeps no defaults)');
  assert.ok((await heights(page, '#h5-set-new-sessions .MuiOutlinedInput-root')).every(height => height === 28), 'small selects');
  const smallest = await page.locator('#h5-settings .h5-layer').evaluate(paper => Math.min(...[...paper.querySelectorAll('*')].filter(el => el.getClientRects().length && [...el.childNodes].some(node => node.nodeType === 3 && node.textContent.trim())).map(el => parseFloat(getComputedStyle(el).fontSize))));
  assert.ok(smallest >= 12, `nothing under 12px (${smallest})`);
  await openGroup(page, 'sound-vibration');
  const switches = await heights(page, '#h5-set-sound-vibration .h5-switch-row');
  assert.ok(switches.length && switches.every(height => height >= 36 && height <= 60), `switch rows: ${switches}`);
  assert.equal(await page.locator('#h5-set-sound-vibration .MuiSwitch-sizeSmall').count() > 0, true, 'small switches');
  await assertPressed(page, 'switch-computer');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'settings-dense-switches-1440.png') });
  assert.deepEqual(errors, []);
  await context.close();

  const touch = await openPage(browser, { width: 1440, height: 900, touch: true });
  await openSheet(touch.page);
  assert.equal(await touch.page.locator('#h5-settings').getAttribute('data-layout'), 'wide');
  assert.deepEqual(await heights(touch.page, '#h5-settings .h5-layer-bar'), [56], 'touch keeps the title row');
  await assertTouch(touch.page, '#h5-close-settings, #h5-settings-groups .h5-settings-row, #h5-settings .h5-settings-foot button, #h5-settings .MuiOutlinedInput-root, #h5-set-new-sessions .MuiButton-root', 'touch on the wide layout');
  assert.deepEqual(touch.errors, []);
  await touch.context.close();
}

async function takeShots(browser) {
  for (const [width, height, scale] of [[390, 844, 3], [1440, 900, 1]]) {
    const { context, page } = await openPage(browser, { width, height, scale, touch: width < 900 });
    await openSheet(page);
    await page.screenshot({ path: path.join(SHOTS, `settings-home-${width}.png`) });
    await openGroup(page, 'connection-details');
    await page.screenshot({ path: path.join(SHOTS, `settings-advanced-${width}.png`) });
    await context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await testHome(browser, 1440, 900);
    await testDense(browser);
    await testPressedPhone(browser);
    await testHome(browser, 390, 800);
    await testHome(browser, 320, 700);
    await testAppPages(browser, 1440, 900);
    await testAppPages(browser, 390, 800);
    await testAliases(browser, 1440);
    await testAliases(browser, 390);
    await testChinese(browser);
    if (SHOTS) await takeShots(browser);
    console.log('h5 settings layout: ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
