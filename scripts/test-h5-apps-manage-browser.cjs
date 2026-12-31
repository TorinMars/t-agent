// The apps in "Apps and plugins" on the MUI page (Settings: scripts/h5-shell/PluginMarketGroup.jsx, CatalogueList.jsx, catalogue-model.mjs, AllApps.jsx;
// "Apps and plugins" in docs/design/plugin-market.md) in real Chromium, with the API stubbed by Playwright routes (scripts/test-h5-market-browser.cjs covers the
// plugin flows):
// - phone 390x844 (touch): the row "Apps and plugins" of the Settings home with its counts; apps and plugins in one list by name, both tabs and their counts; an
//   app's switch sends PUT /api/apps/<id> { on } with the Undo capsule and its row stays, greyed, until the tab is left; Turn on; Learn's switch takes Learn from the
//   page at once; a refusal is said; an engine that answers 404 is named; a row opens its page; the old ids; the tile "Add or manage" of All apps; the command bar
//   finds a plugin and an app; 48px rows that fit the width.
// - computer 1440x900 (mouse): the same page in the Settings panel; a switch is changed with the mouse.
// - the main engine cannot be reached: the switches are disabled with the line that says why.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const { openGroup, pluginPage, closePluginPage } = require('./settings-test-helper.cjs');
const { settled } = require('./browser-test-wait.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

// The registry entries of the web page (lib/apps-registry.mjs) as the stub of GET /api/apps lists them.
const WEB_APPS = [
  ['sessions', 'Sessions', 'Tasks and terminals', 'core', 'terminalKeyboard'],
  ['attention', 'Attention', 'Tasks that need you', 'core', 'attention'], ['maps', 'Mind maps', 'Outline notes and plans', 'app', 'mindmap'],
  ['protos', 'Prototypes', 'Screens an agent drew for you to review', 'app', 'prototypes'], ['learn', 'Learn', 'Listen, coach, mistakes and progress for English', 'app', 'learn'],
  ['settings', 'Settings', 'Devices, accounts, keys and plugins', 'core', 'setting'], ['mail', 'Mail', 'Read your mailboxes; agents read them with tcli mail', 'app', 'mail'],
  ['news', 'News', 'Read your news feeds', 'app', 'news'],
  ['browser', 'Browser extension', 'Lets agent sessions use your Chrome', 'app', 'globe'], ['usage-time', 'Usage time', 'Where your time goes', 'app', 'clockCircle'],
  ['memories', 'Memories', 'Notes to remember and the weekly digest', 'app', 'designDoc'],
  ['engine-proxy', 'Engine proxy', 'Send this engine\u2019s traffic and its terminals through a proxy', 'app', 'desktop'],
  ['mesh', 'Private network', 'Reach this computer and its home network from your other devices', 'app', 'link'],
  ['clipboard', 'Shared clipboard', 'What you copy on one device is on the others', 'app', 'copy'],
  ['editor', 'Editor', "Edit the files of a session's folder", 'app', 'code'],
];
const PINNABLE = new Set(['maps', 'protos', 'learn', 'mail', 'news']);

async function openPage(browser, { viewport, touch = true, mainLocked = false }) {
  const scale = SHOTS && touch ? { deviceScaleFactor: 3 } : {};
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...scale });
  const page = await context.newPage();
  const errors = [];
  const calls = []; // { method, path, body } of every /api/apps request
  const db = { off: new Set(['engine-proxy', 'mesh', 'clipboard']), pinned: ['learn'], refuse: null, learn: true };
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; this.readyState = 1; } close() { this.readyState = 2; } };
  });
  const view = () => ({
    platform: 'web',
    apps: WEB_APPS.map(([id, title, summary, kind, icon]) => ({
      id, title, summary, icon, kind, platforms: ['web'], default: 'on', on: kind === 'core' || !db.off.has(id), can_disable: kind !== 'core', pinnable: PINNABLE.has(id),
      pinned: db.pinned.includes(id) && !db.off.has(id),
    })),
    pins: { order: db.pinned.filter(id => !db.off.has(id)), bar: db.pinned.filter(id => !db.off.has(id))[0] || null, rail: db.pinned.filter(id => !db.off.has(id)), max_bar: 1, max_rail: null },
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const p = url.pathname;
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/1/terminals') return json([{ terminal_id: 't1', title: 'Terminal 1' }]);
    if (p === '/api/device-settings/devices') return json({ devices: [{ id: 2, name: 'K01', online: true, supported: true }, { id: 3, name: 'Old Mac', online: true, supported: true }] });
    if (p === '/api/learn/enabled' && method === 'GET') return json({ enabled: db.learn });
    // The lock is that of the shared settings: it applies only where the settings sync shares with a linked engine.
    if (p === '/api/settings-sync' && mainLocked) return json({ supported: true, scopes: {}, keys: [], peers: [{ name: 'K01', online: false, supported: true, last_sync_at: null, last_error: null }] });
    if (p === '/api/main-engine' && method === 'GET' && mainLocked) {
      return json({ main: { instance_id: 'i-k01', name: 'K01', self: false, linked: true, online: false, supported: true }, candidates: [] });
    }
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
    if (p === '/api/plugin-market/status') return json({ supported: true, instance_id: 'i-home', name: 'Home Mac', plugins: [{ name: 'claude', kind: 'listener', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }, { name: 'telegram', kind: 'notifier', builtIn: true, installed: true, version: '1.0.0', state: 'builtin' }] });
    if (p === '/api/plugin-market/installed') return json({ configured: true, plugins: {} });
    if (p === '/api/attention/plugins') return json({ listeners: [{ name: 'claude', version: '1.0.0', description: 'Claude Code hooks', local: {} }], notifiers: [{ name: 'telegram', version: '1.0.0', description: 'Telegram message or call', loaded: true, enabled: true, configured: true }] });
    if (p === '/api/attention/market') return json({ plugins: [{ name: 'slack', kind: 'notifier', description: 'Slack channel messages', version: '0.3.0', builtIn: false, installed: false, dev: false }], installed: [], sources: [] });
    if (p.startsWith('/api/apps') || p.startsWith('/api/device-settings/')) {
      calls.push({ method, path: p + url.search, body });
      if (p === '/api/apps' && method === 'GET') return json(view());
      if (p === '/api/device-settings/2/apps' && method === 'GET') return json(view());
      if (p === '/api/device-settings/3/apps' && method === 'GET') return json({ error: 'DEVICE_SETTING_NOT_ALLOWED' }, 404);
      const put = p.match(/^\/api\/apps\/([a-z-]+)$/);
      if (put && method === 'PUT') {
        if (db.refuse) return json({ error: db.refuse.code, message: db.refuse.message }, db.refuse.status);
        const id = put[1];
        const entry = WEB_APPS.find(item => item[0] === id);
        if (!entry) return json({ error: 'APP_UNKNOWN', message: 'There is no app with that id' }, 404);
        if (typeof body.on === 'boolean') {
          if (entry[3] === 'core' && !body.on) return json({ error: 'APP_CORE', message: 'This app is part of T-Agent and cannot be turned off' }, 400);
          if (body.on) db.off.delete(id); else db.off.add(id);
          if (id === 'learn') db.learn = body.on;
        }
        return json({ changed: true, ...view() });
      }
      return json({ error: 'not mocked' }, 404);
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const how = touch ? 'tap' : 'click';
  const row = page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main').first();
  if (!(await row.isVisible())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await row[how]();
  await page.waitForFunction(() => window.sockets.length >= 1 && window.sockets.at(-1).readyState === 1);
  await page.waitForFunction(() => innerWidth >= 900 || !document.body.classList.contains('h5-tasks-open'));
  return { context, page, how, errors, calls, db };
}

// Settings, then "Apps and plugins".
async function openCatalogue(page) {
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await openGroup(page, 'plugins');
  await page.locator('#h5-plugins-installed .h5-catalog-row[data-type="app"]').first().waitFor();
  await settled(page);
}
const rows = (page, list = '#h5-plugins-installed') => page.locator(`${list} .h5-catalog-row`).evaluateAll(nodes => nodes.map(node => node.dataset.id));
const appRow = (page, id, list = '#h5-plugins-installed') => page.locator(`${list} .h5-catalog-row[data-type="app"][data-id="${id}"]`);
const tabText = (page, tab) => page.locator(`#h5-plugins-tab-${tab}`).textContent();
const puts = calls => calls.filter(call => call.method === 'PUT').map(call => [call.path, call.body]);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const overflow = page => page.evaluate(() => [...document.querySelectorAll('#h5-sec-plugin-market *')]
  .filter(node => !node.closest('.MuiTouchRipple-root') && !node.closest('#h5-market-kinds') && !node.closest('.MuiTabs-scroller') && node.getBoundingClientRect().width && node.getBoundingClientRect().right > innerWidth + 0.5)
  .map(node => `${node.tagName}.${node.id || String(node.className).slice(0, 60)}`));

// The home's row "Apps and plugins": the installed number at the right; both counts in its title and accessible name.
async function assertPluginsRow(page) {
  const row = page.locator('#h5-settings-group-plugins[title="11 installed · 5 available"]');
  await row.waitFor();
  assert.equal(await row.locator('.h5-settings-row-count').textContent(), '11');
  assert.equal(await row.getAttribute('aria-label'), 'Apps and plugins, 11 installed, 5 available');
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Phone 390x844, touch ──
    {
      const { context, page, how, errors, calls, db } = await openPage(browser, { viewport: { width: 390, height: 844 } });
      // The Settings home: one row with what is installed and what can be added (8 apps on and 2 plugins; 4 apps and 1 plugin to add).
      await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
      await assertPluginsRow(page);
      assert.equal(await page.locator('#h5-settings-page-manage-apps').count(), 0);
      await page.locator('#h5-settings-group-plugins').scrollIntoViewIfNeeded();
      await shot(page, 'catalogue-home-390');
      await openCatalogue(page);
      assert.equal(await page.locator('#h5-settings-page-title').textContent(), 'Apps and plugins');
      // One list by name, apps and plugins together; the core entries are not there.
      assert.deepEqual(await rows(page), ['browser', 'claude', 'editor', 'learn', 'mail', 'memories', 'maps', 'news', 'protos', 'telegram', 'usage-time']);
      assert.equal(await tabText(page, 'installed'), 'Installed (11)');
      assert.equal(await tabText(page, 'available'), 'Available (5)');
      assert.equal((await appRow(page, 'learn').locator('.h5-plugin-chip').textContent()).trim(), 'Pinned app');
      assert.equal(await appRow(page, 'maps').locator('input.h5-app-switch').isChecked(), true);
      assert.ok((await appRow(page, 'maps').boundingBox()).height >= 48, '48px rows');
      assert.deepEqual(await overflow(page), [], 'nothing is wider than the phone');
      await shot(page, 'catalogue-installed-390');
      // A switch turns the app off at once, with Undo; the row stays in its place, greyed.
      await appRow(page, 'maps').locator('input.h5-app-switch').click();
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed [data-id="maps"]').dataset.installed === 'false');
      assert.deepEqual(puts(calls), [['/api/apps/maps', { on: false }]]);
      assert.deepEqual(await rows(page), ['browser', 'claude', 'editor', 'learn', 'mail', 'memories', 'maps', 'news', 'protos', 'telegram', 'usage-time']);
      assert.equal(await tabText(page, 'installed'), 'Installed (10)');
      await page.getByRole('button', { name: 'Undo', exact: true }).tap();
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed [data-id="maps"]').dataset.installed === 'true');
      // Leaving the tab drops the greyed row; Turn on in Available brings it back.
      await appRow(page, 'protos').locator('input.h5-app-switch').click();
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed [data-id="protos"]').dataset.installed === 'false');
      await page.locator('#h5-plugins-tab-available').tap();
      assert.deepEqual(await rows(page, '#h5-market-list'), ['engine-proxy', 'input', 'mesh', 'protos', 'clipboard', 'slack']);
      await page.locator('#h5-plugins-tab-installed').tap();
      assert.equal(await appRow(page, 'protos').count(), 0);
      await page.locator('#h5-plugins-tab-available').tap();
      await shot(page, 'catalogue-available-390');
      await appRow(page, 'protos', '#h5-market-list').locator('.h5-catalog-on').tap();
      await appRow(page, 'protos', '#h5-market-list').waitFor({ state: 'detached' });
      assert.deepEqual(puts(calls).at(-1), ['/api/apps/protos', { on: true }]);
      await page.locator('#h5-plugins-tab-installed').tap();
      // The Apps chip.
      await page.locator('.h5-market-kind-filter[data-kind="app"]').tap();
      assert.deepEqual(await rows(page), ['browser', 'editor', 'learn', 'mail', 'memories', 'maps', 'news', 'protos', 'usage-time']);
      await page.locator('.h5-market-kind-filter[data-kind="vscode"]').tap();
      await page.locator('#h5-catalog-empty').waitFor();
      // Nothing is searched for: the list does not say that a search found nothing.
      assert.equal((await page.locator('#h5-catalog-empty').innerText()).trim(), 'Nothing of this kind is installed');
      await page.locator('#h5-plugins-tab-available').tap();
      assert.equal((await page.locator('#h5-catalog-empty').innerText()).trim(), 'Nothing of this kind is left to install');
      await shot(page, 'review-catalogue-empty');
      await page.locator('#h5-market-search').fill('zzzz');
      assert.equal((await page.locator('#h5-catalog-empty').innerText()).trim(), 'No apps or plugins match the search');
      await page.locator('#h5-market-search').fill('');
      await page.locator('#h5-plugins-tab-installed').tap();
      await page.locator('.h5-market-kind-filter[data-kind=""]').tap();
      // Learn is the switch "English learning": off takes Learn from the page at once.
      await appRow(page, 'learn').locator('input.h5-app-switch').click();
      await page.waitForFunction(() => window.H5UI.get().learnEnabled === false);
      assert.deepEqual(puts(calls).at(-1), ['/api/apps/learn', { on: false }]);
      await appRow(page, 'learn').locator('input.h5-app-switch').click();
      await page.waitForFunction(() => window.H5UI.get().learnEnabled === true);
      // The server refuses: the page says so and keeps the row as the server has it.
      db.refuse = { code: 'APP_CORE', message: 'This app is part of T-Agent and cannot be turned off', status: 400 };
      await appRow(page, 'mail').locator('input.h5-app-switch').click();
      await page.getByText('This app is part of T-Agent and cannot be turned off').first().waitFor();
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed [data-id="mail"]').dataset.installed === 'true');
      db.refuse = null;
      // An engine that answers 404 is named as one that ignores the list; the one that answers is not.
      const old = (await page.locator('#h5-apps-manage-old').textContent()).trim();
      assert.match(old, /^Old Mac: runs an older version that does not know this list yet, so it ignores this choice\.$/);
      assert.ok(calls.every(call => call.method === 'GET' || call.path.startsWith('/api/apps/')), 'a switch writes only through /api/apps');
      // A row opens its page.
      await appRow(page, 'mail').locator('.h5-catalog-open').tap();
      await pluginPage(page, 'app:mail').waitFor({ state: 'visible' });
      await closePluginPage(page);
      // The old ids of "Manage apps" open the page on the apps.
      for (const id of ['apps-manage', 'manage-apps', 'plugin:apps']) {
        await page.locator('.h5-market-kind-filter[data-kind=""]').tap();
        await page.evaluate(wanted => window.H5UI.actions.openSettings(wanted), id);
        await page.waitForFunction(() => document.querySelector('.h5-market-kind-filter[data-kind="app"]').getAttribute('aria-pressed') === 'true');
        assert.equal(await page.locator('.h5-plugin-page').count(), 0, `${id}: no page over the list`);
      }
      // A link from an app's page into a group of Settings opens it on top: the page closes.
      await page.evaluate(() => window.H5UI.actions.openSettings('app:usage-time'));
      await pluginPage(page, 'app:usage-time').waitFor({ state: 'visible' });
      await page.locator('#h5-usage-recording-open').tap();
      await page.locator('.h5-plugin-page').first().waitFor({ state: 'detached' });
      await page.waitForFunction(() => document.getElementById('h5-settings-page-title').textContent === 'Usage recording');
      await page.waitForTimeout(400);
      await shot(page, 'review-usage-recording-phone');
      await page.evaluate(() => window.H5UI.actions.openSettings('plugins'));
      // The row "All apps" (pin and unpin are done there), then its tile "Add or manage" opens the page on Available.
      await page.locator('#h5-apps-manage-all').scrollIntoViewIfNeeded();
      await page.locator('#h5-apps-manage-all').tap();
      await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
      await page.locator('#h5-all-apps-add .h5-all-apps-count', { hasText: '5' }).waitFor();
      assert.equal((await page.locator('#h5-all-apps-add').innerText()).includes('Add or manage'), true);
      await shot(page, 'catalogue-all-apps-390');
      await page.locator('#h5-all-apps-add').tap();
      await page.waitForFunction(() => !window.H5UI.get().allApps);
      await page.waitForFunction(() => document.getElementById('h5-plugins-tab-available').getAttribute('aria-selected') === 'true');
      // The command bar finds a plugin and opens its page.
      await page.evaluate(() => { window.H5UI.actions.closeSettings({ confirmed: true }); });
      await page.locator('#h5-settings').waitFor({ state: 'detached' });
      await page.evaluate(() => window.H5UI.actions.openCommandBar());
      await page.locator('#h5-command-input').fill('slack');
      await page.locator('.h5-command-row, [role="option"]', { hasText: 'slack' }).first().tap();
      await pluginPage(page, 'slack').waitFor({ state: 'visible' });
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }
    // ── Computer 1440x900, mouse ──
    {
      const { context, page, how, errors, calls } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
      await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
      await assertPluginsRow(page);
      await shot(page, 'catalogue-home-1440');
      await openCatalogue(page);
      assert.ok((await appRow(page, 'maps').boundingBox()).height <= 41, '40px rows with a pointer');
      assert.ok(await appRow(page, 'maps').locator('.h5-catalog-desc').isVisible(), 'a description where there is room');
      assert.deepEqual(await overflow(page), []);
      await shot(page, 'catalogue-installed-1440');
      await appRow(page, 'protos').locator('input.h5-app-switch').click();
      await page.waitForFunction(() => document.querySelector('#h5-plugins-installed [data-id="protos"]').dataset.installed === 'false');
      assert.deepEqual(puts(calls), [['/api/apps/protos', { on: false }]]);
      await page.locator('#h5-plugins-tab-available').click();
      await shot(page, 'catalogue-available-1440');
      await page.evaluate(() => window.H5UI.actions.openSettings('app:usage-time'));
      await pluginPage(page, 'app:usage-time').waitFor({ state: 'visible' });
      await page.locator('#h5-usage-recording-open').click();
      await page.locator('.h5-plugin-page').first().waitFor({ state: 'detached' });
      await page.locator('#h5-set-usage-recording-title').waitFor({ state: 'visible' });
      await page.waitForTimeout(400);
      await shot(page, 'review-usage-recording-computer');
      await page.evaluate(() => window.H5UI.actions.openSettings('plugins'));
      await page.evaluate(() => window.H5UI.actions.openAllApps());
      await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
      await page.locator('#h5-all-apps-add .h5-all-apps-count', { hasText: '6' }).waitFor();
      await shot(page, 'catalogue-all-apps-1440');
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }
    // ── The main engine cannot be reached ──
    {
      const { context, page, errors } = await openPage(browser, { viewport: { width: 390, height: 844 }, mainLocked: true });
      await openCatalogue(page);
      await page.locator('#h5-plugins-locked').waitFor();
      assert.ok(await appRow(page, 'maps').locator('input.h5-app-switch').isDisabled());
      await page.locator('#h5-plugins-tab-available').tap();
      assert.ok(await page.locator('#h5-market-list .h5-catalog-install').isDisabled());
      assert.ok(await page.locator('#h5-market-list .h5-catalog-on').first().isDisabled());
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally {
    await browser.close();
  }
  console.log('Apps and plugins: apps browser checks passed');
})().catch(error => { console.error(error); process.exit(1); });
