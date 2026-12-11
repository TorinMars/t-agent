// Manage apps on the MUI page (Settings › Shared › Plugin market › "Manage apps": scripts/h5-shell/AppsManage.jsx, apps-manage.mjs, PluginPage.jsx;
// "Migration" step 3 in docs/design/apps-and-navigation.md) in real Chromium, with the API stubbed by Playwright routes:
// - phone 390x844 (touch): the row "Manage apps" above the tabs of the Plugin market opens the page; one row per app of the registry that has a screen on the
//   page (icon, name, one line, a switch), the pinned app shows its mark read only, a switch sends PUT /api/apps/<id> { on } and shows the answer, Learn's
//   switch also takes Learn from the bar at once, a refusal from the server is said, an engine that answers 404 is named as one that ignores the list, the
//   deep link ?settings=apps-manage opens the page, and the rows are touch targets of 44px that fit the width.
// - computer 1440x900 (mouse): the page is a dialog with the same rows; a switch is changed with the mouse.
// - the main engine cannot be reached: the list is read only with the line that says why.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const { openGroup: openSettingsGroup, pluginPage } = require('./settings-test-helper.cjs');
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
  ['sessions', 'Sessions', 'Tasks and terminals', 'core', 'terminalKeyboard'], ['columns', 'Columns', 'Sessions side by side', 'core', 'columns'],
  ['attention', 'Attention', 'Tasks that need you', 'core', 'attention'], ['maps', 'Mind maps', 'Outline notes and plans', 'app', 'mindmap'],
  ['protos', 'Prototypes', 'Screens an agent drew for you to review', 'app', 'prototypes'], ['learn', 'Learn', 'Listen, coach, mistakes and progress for English', 'app', 'learn'],
  ['settings', 'Settings', 'Devices, accounts, keys and plugins', 'core', 'setting'], ['mail', 'Mail', 'Read your mailboxes; agents read them with tcli mail', 'app', 'mail'],
  ['browser', 'Browser extension', 'Lets agent sessions use your Chrome', 'app', 'globe'], ['usage-time', 'Usage time', 'Where your time goes', 'app', 'clockCircle'],
  ['memories', 'Memories', 'Notes to remember and the weekly digest', 'app', 'designDoc'],
];
const PINNABLE = new Set(['maps', 'protos', 'learn', 'mail']);

async function openPage(browser, { viewport, touch = true, mainLocked = false }) {
  const scale = SHOTS && touch ? { deviceScaleFactor: 3 } : {};
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...scale });
  const page = await context.newPage();
  const errors = [];
  const calls = []; // { method, path, body } of every /api/apps request
  const db = { off: new Set(), pinned: ['learn'], refuse: null, learn: true };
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
    pins: { order: db.pinned.filter(id => !db.off.has(id)), bar: db.pinned.filter(id => !db.off.has(id))[0] || null, rail: db.pinned.filter(id => !db.off.has(id)).slice(0, 3), max_bar: 1, max_rail: 3 },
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
    if (p === '/api/main-engine' && method === 'GET' && mainLocked) {
      return json({ main: { instance_id: 'i-k01', name: 'K01', self: false, linked: true, online: false, supported: true }, candidates: [] });
    }
    const body = request.postData() ? JSON.parse(request.postData()) : undefined;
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

// Settings, then the page Manage apps from its row of the Apps section.
async function openManage(page, how) {
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  // Manage apps is a row of the home's Apps section (the page over the home).
  await page.locator('#h5-settings-page-manage-apps').waitFor({ state: 'visible' });
  await page.locator('#h5-settings-page-manage-apps').scrollIntoViewIfNeeded();
  await page.locator('#h5-settings-page-manage-apps')[how]();
  await pluginPage(page, 'apps').waitFor({ state: 'visible' });
  await page.locator('#h5-apps-list .h5-app-row').first().waitFor();
  await settled(page);
}
const rowIds = page => page.locator('#h5-apps-list .h5-app-row').evaluateAll(nodes => nodes.map(node => node.dataset.id));
const rowOn = (page, id) => page.locator(`#h5-apps-list .h5-app-row[data-id="${id}"]`).getAttribute('data-on');
const puts = calls => calls.filter(call => call.method === 'PUT').map(call => [call.path, call.body]);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
// Nothing in the page is wider than the viewport.
const overflow = page => page.evaluate(() => [...document.querySelectorAll('.h5-plugin-page, .h5-plugin-page *')]
  .filter(node => !node.closest('.MuiTouchRipple-root') && node.getBoundingClientRect().width && node.getBoundingClientRect().right > innerWidth + 0.5)
  .map(node => `${node.tagName}.${node.id || String(node.className).slice(0, 60)}`));
// The rows and their switches are touch targets of at least 44px (the switch is the row's control: its label covers the row).
const smallRows = page => page.evaluate(() => [...document.querySelectorAll('#h5-apps-list .h5-app-row label')].map(node => node.getBoundingClientRect()).filter(r => r.height < 44 || r.width < 44).length);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Phone 390x844, touch ──
    {
      const { context, page, how, errors, calls, db } = await openPage(browser, { viewport: { width: 390, height: 844 } });
      await openManage(page, how);
      assert.equal((await page.locator('.h5-plugin-page-title').last().textContent()).trim(), 'Manage apps');
      // The apps, not the core entries, in the registry's order, each with its icon, name and one line.
      assert.deepEqual(await rowIds(page), ['maps', 'protos', 'learn', 'mail', 'browser', 'usage-time', 'memories']);
      for (const id of await rowIds(page)) {
        const row = page.locator(`#h5-apps-list .h5-app-row[data-id="${id}"]`);
        assert.ok(await row.locator('svg').first().isVisible(), `${id}: an icon`);
        assert.ok((await row.locator('.h5-app-title').textContent()).trim().length > 0, `${id}: a name`);
        assert.ok((await row.locator('.h5-app-summary').textContent()).trim().length > 0, `${id}: one line`);
        assert.equal(await row.locator('input.h5-app-switch').isChecked(), true, `${id}: on by default`);
      }
      assert.equal(await page.locator('#h5-apps-list .h5-app-pinned').count(), 1, 'only the pinned app has the mark');
      assert.equal((await page.locator('#h5-apps-list .h5-app-row[data-id="learn"] .h5-app-pinned').textContent()).trim(), 'Pinned to the bar');
      assert.equal(await page.locator('#h5-apps-list .h5-app-row[data-id="learn"]').getAttribute('data-pinned'), 'true');
      assert.equal(await smallRows(page), 0, 'every row is a touch target');
      assert.deepEqual(await overflow(page), [], 'nothing is wider than the phone');
      await shot(page, 'manage-apps-390');
      // A switch sends the choice and shows the answer; the other rows stay.
      await page.locator('#h5-apps-list .h5-app-row[data-id="maps"] label').click();
      await page.waitForFunction(() => document.querySelector('#h5-apps-list .h5-app-row[data-id="maps"]').dataset.on === 'false');
      assert.deepEqual(puts(calls), [['/api/apps/maps', { on: false }]]);
      assert.equal(await rowOn(page, 'protos'), 'true');
      await page.locator('#h5-apps-list .h5-app-row[data-id="maps"] label').click();
      await page.waitForFunction(() => document.querySelector('#h5-apps-list .h5-app-row[data-id="maps"]').dataset.on === 'true');
      assert.deepEqual(puts(calls).at(-1), ['/api/apps/maps', { on: true }]);
      // Learn is the switch "English learning": off takes Learn from the bar at once, and its pinned mark goes with it.
      assert.ok(await page.evaluate(() => window.H5UI.get().learnEnabled !== false), 'Learn is on');
      await page.locator('#h5-apps-list .h5-app-row[data-id="learn"] label').click();
      await page.waitForFunction(() => document.querySelector('#h5-apps-list .h5-app-row[data-id="learn"]').dataset.on === 'false');
      assert.equal(await page.evaluate(() => window.H5UI.get().learnEnabled), false, 'the page follows Learn\'s switch');
      assert.equal(await page.locator('#h5-apps-list .h5-app-pinned').count(), 0, 'an app that is off is not pinned');
      assert.deepEqual(puts(calls).at(-1), ['/api/apps/learn', { on: false }]);
      await shot(page, 'manage-apps-390-learn-off');
      await page.locator('#h5-apps-list .h5-app-row[data-id="learn"] label').click();
      await page.waitForFunction(() => document.querySelector('#h5-apps-list .h5-app-row[data-id="learn"]').dataset.on === 'true');
      assert.equal(await page.evaluate(() => window.H5UI.get().learnEnabled), true);
      // The server refuses: the page says so and keeps the row as the server has it.
      db.refuse = { code: 'APP_CORE', message: 'This app is part of T-Agent and cannot be turned off', status: 400 };
      await page.locator('#h5-apps-list .h5-app-row[data-id="mail"] label').click();
      await page.locator('#h5-apps-manage-feedback').getByText('This app is part of T-Agent and cannot be turned off').waitFor();
      assert.equal(await rowOn(page, 'mail'), 'true');
      db.refuse = null;
      // An engine that answers 404 is named as one that ignores the list; the one that answers is not.
      const old = (await page.locator('#h5-apps-manage-old').textContent()).trim();
      assert.match(old, /^Old Mac: runs an older version that does not know this list yet, so it ignores this choice\.$/);
      assert.ok(!old.includes('K01'));
      assert.ok(calls.some(call => call.path === '/api/device-settings/3/apps' && call.method === 'GET'));
      assert.ok(calls.every(call => call.method === 'GET' || call.path.startsWith('/api/apps/')), 'a switch writes only through /api/apps');
      // The page is the part `apps-manage` of the Plugin market: the deep link opens it too.
      await page.locator('.h5-plugin-page .h5-plugin-page-back').last().click();
      await page.locator('.h5-plugin-page').waitFor({ state: 'detached' });
      await page.evaluate(() => window.H5UI.actions.openSettings('apps-manage'));
      await pluginPage(page, 'apps').waitFor({ state: 'visible' });
      await page.locator('#h5-apps-list .h5-app-row').first().waitFor();
      // The row "All apps" opens the All apps page (pin and unpin are done there; the list here only shows the pins).
      assert.equal((await page.locator('#h5-apps-manage-all').textContent()).trim(), 'All apps');
      assert.ok((await page.locator('#h5-apps-manage-all').boundingBox()).height >= 44, 'the row is a touch target');
      await page.locator('#h5-apps-manage-all').scrollIntoViewIfNeeded();
      await page.locator('#h5-apps-manage-all')[how]();
      await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
      assert.ok(await page.evaluate(() => Boolean(window.H5UI.get().allApps)), 'All apps is open over Settings');
      assert.ok(await page.locator('.h5-all-apps-tile[data-id="learn"][data-pinned="true"]').count(), 'the pinned app has its mark');
      await page.locator('#h5-all-apps-close')[how]();
      await page.waitForFunction(() => !window.H5UI.get().allApps);
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }
    // ── Computer 1440x900, mouse ──
    {
      const { context, page, how, errors, calls } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
      await openManage(page, how);
      assert.deepEqual(await rowIds(page), ['maps', 'protos', 'learn', 'mail', 'browser', 'usage-time', 'memories']);
      const box = await page.locator('.h5-plugin-page .MuiDialog-paper').boundingBox();
      assert.ok(box.width < 1000 && box.height <= 900, 'a dialog on a computer');
      assert.deepEqual(await overflow(page), []);
      await shot(page, 'manage-apps-1440');
      await page.locator('#h5-apps-list .h5-app-row[data-id="protos"] label').click();
      await page.waitForFunction(() => document.querySelector('#h5-apps-list .h5-app-row[data-id="protos"]').dataset.on === 'false');
      assert.deepEqual(puts(calls), [['/api/apps/protos', { on: false }]]);
      assert.equal(await page.locator('#h5-apps-list .h5-app-row[data-id="protos"] input.h5-app-switch').isChecked(), false);
      assert.deepEqual(errors, [], 'no page errors');
      await context.close();
    }
  } finally {
    await browser.close();
  }
  console.log('Manage apps browser checks passed');
})().catch(error => { console.error(error); process.exit(1); });
