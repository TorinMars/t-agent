// All apps with pin and unpin ("Navigation (layout C)" and "Built in step 5" in docs/design/apps-built-steps-1-5.md; scripts/h5-shell/AllApps.jsx, AppMenu.jsx,
// all-apps-model.mjs, apps-actions.mjs, CommandBar.jsx) in real Chromium, every route mocked (made-up apps, tasks and sessions; no engine, no data folder). The mock keeps
// the rules of services/apps-enabled.js: the pins are one list in the order of their pin time, a full list (three) refuses a pin unless `replace` names the pin to drop.
//   - phone 390x844 (touch, real CDP touches), also with reduced motion: "All apps ›" of the search bar opens the page full screen; the grid holds the apps that are on (no core
//     tile) with the Pinned mark on the pinned one and the hint; touch and hold opens the tile's menu; Pin to rail adds the app after the pins there are, with an Undo capsule;
//     Unpin runs at once with Undo; Add or manage opens the Available tab, where Turn on adds its tile; an app with no page (Browser) opens its settings; Back closes;
//     in the search bar a result row has a menu (long press) and the empty state has Jump back to and the suggestion;
//   - computer 1440x900 (mouse): Ctrl+K, "All apps ›", a dialog; right click and the ⋯ button open the menu (Pin to rail); pinning with three pins replaces the oldest with
//     `replace` and Undo puts the three back; Cmd or Ctrl+P on a selected result opens its menu; Pin and Turn off from a result.
// H5_SHOT_DIR=<dir> saves screenshots (phones at 3x).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }, { id: 2, title: 'Write docs', status: 'doing', work_dir: '/work/docs' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }], 2: [{ terminal_id: 'd1', title: 'Docs shell' }] };
const WEB_APPS = [
  ['maps', 'Mind maps', 'Outline notes and plans', 'mindmap', true], ['protos', 'Prototypes', 'Screens an agent drew for you to review', 'prototypes', true], ['learn', 'Learn', 'Listen, coach, mistakes and progress for English', 'learn', true],
  ['mail', 'Mail', 'Read your mailboxes; agents read them with tcli mail', 'mail', true], ['news', 'News', 'Read your news feeds', 'news', true], ['browser', 'Browser', 'Chrome for agent sessions, and T-Browser on Android', 'globe', false],
  ['usage-time', 'Usage time', 'Where your time goes', 'clockCircle', false], ['memories', 'Memories', 'Notes to remember and the weekly digest', 'designDoc', false],
  ['engine-proxy', 'Engine proxy', 'Send this engine\u2019s traffic and its terminals through a proxy', 'desktop', true],
];

// The summary of the last 30 days that the mock engine answers ("Not opened in 30 days", apps-usage-model.mjs): recording on (or not) since `days` days, the seconds of each surface.
const summary30 = ({ enabled = true, days = 45, surfaces = {} } = {}) => {
  const now = Date.now();
  return {
    range: '30d', since: now - 29 * 86400000, until: now, enabled,
    surfaces: { sessions: 7200, learn: 0, mindmaps: 0, protos: 0, mail: 0, 'usage-time': 0, memories: 0, other: 0, ...surfaces },
    data: { count: 500, first_at: now - days * 86400000, retention_days: 730 },
  };
};

async function openPage(browser, { viewport, touch = true, reduced = false, pins = ['learn'], usage = null }) {
  const context = await browser.newContext({ viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS && touch ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const calls = []; // { method, path, body } of every /api/apps request
  const db = { off: new Set(['usage-time']), pins: [...pins] };
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
    window.EventSource = class extends EventTarget {
      constructor(url) { super(); this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; const event = new Event('open'); this.onopen?.(event); this.dispatchEvent(event); }, 50); }
      close() { this.readyState = 2; }
    };
  });
  await page.addInitScript(activityStreamMock);
  const active = () => db.pins.filter(id => !db.off.has(id));
  const view = () => ({
    platform: 'web',
    apps: WEB_APPS.map(([id, title, summary, icon, pinnable]) => ({ id, title, summary, icon, kind: 'app', platforms: ['web'], default: 'on', on: !db.off.has(id), can_disable: true, pinnable, pinned: active().includes(id) })),
    pins: { order: active(), bar: active()[0] || null, rail: active(), max_bar: 1, max_rail: null },
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const p = url.pathname;
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/system/update-status' || p === '/api/system/check-update') return json({ status: 'current', local_version: '2.0.0', remote_version: '2.0.0', boot_id: 'b1', log: [] });
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json({});
    if (p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/learn/enabled') return json({ enabled: !db.off.has('learn') });
    if (p === '/api/usage-time/summary') return usage ? json(usage) : json({ error: 'not mocked' }, 404);
    if (p === '/api/prototypes') return json({ prototypes: [] });
    if (p.startsWith('/api/apps')) {
      const body = request.postData() ? JSON.parse(request.postData()) : undefined;
      calls.push({ method, path: p, body });
      if (p === '/api/apps' && method === 'GET') return json(view());
      const put = p.match(/^\/api\/apps\/([a-z-]+)$/);
      if (put && method === 'PUT') {
        const id = put[1];
        if (typeof body.on === 'boolean') { if (body.on) db.off.delete(id); else db.off.add(id); return json({ changed: true, ...view() }); }
        if (!body.pinned) { db.pins = db.pins.filter(other => other !== id); return json({ changed: true, ...view() }); }
        if (!db.pins.includes(id)) db.pins.push(id);
        return json({ changed: true, ...view() });
      }
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  return { context, page, calls, db };
}

// Real touches through the DevTools protocol: a touch that is held (a long press) and let go.
function fingers(page, context) {
  let cdp = null;
  const send = async (type, x, y) => {
    cdp = cdp || await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  };
  return {
    async hold(locator, ms = 700) {
      await locator.scrollIntoViewIfNeeded();
      const box = await locator.boundingBox();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await send('touchStart', x, y);
      await page.waitForTimeout(ms);
      await send('touchEnd');
    },
  };
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const puts = calls => calls.filter(call => call.method === 'PUT').map(call => [call.path.replace('/api/apps/', ''), call.body]);
// The bar is up, its field has the focus and it has stopped sliding in (its paper is still for two frames).
const waitBar = async page => {
  await page.locator('#h5-command-input').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-command-input');
  await page.waitForFunction(() => {
    const el = document.querySelector('.h5-command-paper');
    if (!el) return false;
    const top = el.getBoundingClientRect().top;
    const was = window.__barTop;
    window.__barTop = top;
    return was === top && !el.getAnimations().length;
  }, null, { polling: 100, timeout: 5000 });
};
const waitBarClosed = page => page.waitForFunction(() => !window.H5UI.get().commandBar && !document.getElementById('h5-command-input'), null, { timeout: 5000 });
// All apps is up and has stopped moving (its paper is still for two frames).
const waitAll = async page => {
  await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
  await page.waitForFunction(() => {
    const el = document.querySelector('.h5-all-apps-paper');
    if (!el) return false;
    const top = el.getBoundingClientRect().top;
    const was = window.__allTop;
    window.__allTop = top;
    return was === top && !el.getAnimations().length;
  }, null, { polling: 100, timeout: 5000 });
};
const waitAllClosed = page => page.waitForFunction(() => !window.H5UI.get().allApps && !document.getElementById('h5-all-apps'), null, { timeout: 5000 });
const tileIds = page => page.locator('#h5-all-apps-grid .h5-all-apps-tile').evaluateAll(nodes => nodes.map(node => node.dataset.id));
const pinnedIds = page => page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-pinned="true"]').evaluateAll(nodes => nodes.map(node => node.dataset.id));
const menuItems = page => page.locator('#h5-app-menu .h5-app-menu-item').evaluateAll(nodes => nodes.map(node => node.dataset.item));
const menuLabels = page => page.locator('#h5-app-menu .h5-app-menu-item').evaluateAll(nodes => nodes.map(node => node.textContent.trim()));
const capsule = (page, text) => page.locator('.h5-notice', { hasText: text }).first();
const undo = async (page, text) => { const notice = capsule(page, text); await notice.waitFor({ state: 'visible' }); await notice.locator('.h5-notice-action-button[data-action="Undo"]').click(); };
const waitPins = async (page, db, want) => {
  const deadline = Date.now() + 5000;
  while (JSON.stringify(db.pins) !== JSON.stringify(want)) {
    if (Date.now() > deadline) assert.deepEqual(db.pins, want);
    await page.waitForTimeout(50);
  }
};
const waitMenu = async page => {
  await page.locator('#h5-app-menu').waitFor({ state: 'visible' });
  await page.waitForFunction(() => { const menu = document.getElementById('h5-app-menu'); return menu && menu.contains(document.activeElement); }, null, { timeout: 10000 }); // the menu has the focus: its keys work
  await page.waitForTimeout(250);
};
const pickItem = async (page, item) => { await page.locator(`#h5-app-menu .h5-app-menu-item[data-item="${item}"]`).click(); await page.locator('#h5-app-menu').waitFor({ state: 'detached' }); };

// The phone page opens on the task list: choose the session of the first task, so the page shows a terminal.
async function showTerminal(page) {
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude: login fix' });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await row.tap();
  await page.waitForFunction(() => document.getElementById('h5-session-name').textContent === 'Claude: login fix');
  await page.waitForFunction(() => !window.H5UI.get().tasksOpen && !document.getElementById('h5-tasks'));
  await page.waitForFunction(() => window.sockets.some(s => s.url.includes('/terminal/ws') && s.readyState === 1));
  await page.waitForTimeout(300);
}

// ── Phone ──
async function phoneChecks(browser, reduced) {
  const { context, page, calls, db } = await openPage(browser, { viewport: { width: 390, height: 844 }, reduced });
  await showTerminal(page);
  const finger = fingers(page, context);
  const tag = reduced ? '-reduced' : '';
  // The empty state of the bar: the link and the tile open the page, the sessions that wait are offered, and the suggestion is there.
  await page.evaluate(() => window.H5UI.set({
    recent: [{ sourceKey: 'local', taskId: '2', terminalId: 'd1', title: 'Docs shell', agent: 'claude', lastUsed: Date.now() }],
    terminalActivity: { local: { 2: { d1: 'select' } } },
  }));
  await page.locator('#h5-search').tap();
  await waitBar(page);
  await page.locator('#h5-command-list [data-group="jump"] .h5-command-row').waitFor();
  assert.deepEqual(await page.locator('#h5-command-list [data-group="jump"] .h5-command-row').evaluateAll(nodes => nodes.map(node => node.querySelector('.MuiTypography-body1').textContent)), ['Docs shell'], 'Jump back to: the session that waits');
  assert.match(await page.locator('#h5-command-list [data-group="jump"] .h5-command-sub').first().textContent(), /^Needs you/);
  assert.ok(await page.locator('#h5-command-list [data-group="suggestions"] .h5-command-row[data-id]').count(), 'a suggestion');
  assert.ok(await page.locator('.h5-command-tile[data-kind="all-apps"]').isVisible(), 'the All apps tile');
  assert.equal(await page.locator('.h5-command-tile[data-id="learn"][data-pinned="true"] .h5-command-pinned').count(), 1, 'the pinned app has its mark in the bar too');
  await page.waitForTimeout(400);
  await shot(page, `phone-command-empty${tag}`);
  await page.locator('#h5-command-all').tap();
  await waitBarClosed(page);
  await waitAll(page);

  // The sheet: at half height, the apps that are on (no core tile), the Pinned mark, the hint and Add or manage.
  const sheet = await page.locator('#h5-all-apps [data-sheet-body]').boundingBox();
  assert.ok(sheet.width >= 389 && Math.abs(sheet.y - 844 * 0.4) < 4, `a bottom sheet at half height: ${JSON.stringify(sheet)}`);
  assert.equal(await page.locator('#h5-all-apps [data-sheet-body]').getAttribute('data-stop'), 'half');
  assert.equal((await page.locator('#h5-all-apps-title').textContent()).trim(), 'All apps');
  assert.deepEqual(await tileIds(page), ['maps', 'protos', 'learn', 'mail', 'news', 'browser', 'memories', 'engine-proxy', 'editor'], 'the apps that are on, no core entry; Usage time is off');
  assert.ok(await page.locator('#h5-all-apps-add').isVisible(), 'the Add or manage tile');
  assert.deepEqual(await pinnedIds(page), ['learn']);
  assert.equal((await page.locator('#h5-all-apps-hint').textContent()).trim(), 'Pinned apps are first on the rail');
  assert.equal((await page.locator('#h5-all-apps-how').textContent()).trim(), 'Touch and hold an app for its menu');
  assert.equal((await page.locator('#h5-all-apps-add .h5-all-apps-count').textContent()).trim(), '4', 'four apps are off (Usage time, Private network, Shared clipboard and Keyboard)');
  assert.deepEqual(await page.locator('.h5-all-apps-more').count(), 0, 'no ⋯ button in touch mode: touch and hold is the way');
  const small = await page.locator('#h5-all-apps-grid .h5-all-apps-open').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect()).filter(r => r.width < 44 || r.height < 44).length);
  assert.equal(small, 0, 'every tile is a touch target');
  assert.deepEqual(await page.locator('#h5-all-apps-grid svg').evaluateAll(nodes => nodes.filter(node => !node.querySelector('path, circle')).length), 0, 'every tile draws its icon');
  assert.equal(await page.locator('#h5-all-apps-close').getAttribute('aria-label'), 'Close All apps');
  await shot(page, `phone-grid${tag}`);

  // Touch and hold on Mind maps: its menu (no settings of its own), Pin to rail.
  await finger.hold(page.locator('.h5-all-apps-tile[data-id="maps"] .h5-all-apps-open'));
  await waitMenu(page);
  assert.deepEqual(await menuItems(page), ['open', 'pin', 'off']);
  assert.deepEqual(await menuLabels(page), ['Open', 'Pin to rail', 'Turn off']);
  const target = await page.locator('#h5-app-menu .MuiMenuItem-root').evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 44));
  assert.ok(target, 'the menu items are touch targets');
  assert.equal(await page.evaluate(() => window.H5UI.get().app), null, 'a long press did not open the app');
  await shot(page, `phone-menu${tag}`);
  await pickItem(page, 'pin');
  await waitPins(page, db, ['learn', 'maps']);
  assert.deepEqual(puts(calls), [['maps', { pinned: true }]], 'the rail in the drawer has room: Mind maps is added after Learn, nothing is replaced');
  assert.deepEqual((await pinnedIds(page)).sort(), ['learn', 'maps'], 'both carry the mark');
  await capsule(page, 'Pinned Mind maps to the rail').waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  await shot(page, `phone-undo${tag}`);
  await undo(page, 'Pinned Mind maps to the rail');
  await waitPins(page, db, ['learn']);
  await page.waitForFunction(() => document.querySelector('.h5-all-apps-tile[data-id="maps"]').dataset.pinned !== 'true');
  assert.deepEqual(await pinnedIds(page), ['learn'], 'Undo took the new pin back');

  // Unpin runs at once, with Undo.
  calls.length = 0;
  await finger.hold(page.locator('.h5-all-apps-tile[data-id="learn"] .h5-all-apps-open'));
  await waitMenu(page);
  assert.deepEqual(await menuItems(page), ['open', 'unpin', 'settings', 'off']);
  await pickItem(page, 'unpin');
  await waitPins(page, db, []);
  assert.deepEqual(puts(calls), [['learn', { pinned: false }]]);
  assert.deepEqual(await pinnedIds(page), []);
  await undo(page, 'Unpinned Learn');
  await waitPins(page, db, ['learn']);
  await page.waitForFunction(() => document.querySelector('.h5-all-apps-tile[data-id="learn"]').dataset.pinned === 'true');

  // Turn off from the menu: at once, with Undo; the tile goes and Add or manage counts it.
  await finger.hold(page.locator('.h5-all-apps-tile[data-id="mail"] .h5-all-apps-open'));
  await waitMenu(page);
  await pickItem(page, 'off');
  await page.locator('.h5-all-apps-tile[data-id="mail"]').waitFor({ state: 'detached' });
  assert.equal((await page.locator('#h5-all-apps-add .h5-all-apps-count').textContent()).trim(), '5');
  await undo(page, 'Mail turned off');
  await page.locator('.h5-all-apps-tile[data-id="mail"]').waitFor();
  assert.ok(!db.off.has('mail'));

  // Add or manage: the Available tab of "Apps and plugins"; Turn on (the same call as the app's switch), and its tile joins the grid.
  await page.locator('#h5-all-apps-add').tap();
  await waitAllClosed(page);
  await page.locator('#h5-market-list .h5-catalog-row').first().waitFor();
  assert.deepEqual(await page.locator('#h5-market-list .h5-catalog-row[data-type="app"]').evaluateAll(nodes => nodes.map(node => node.dataset.id).sort()), ['clipboard', 'input', 'mesh', 'usage-time']);
  await page.waitForTimeout(400);
  await shot(page, `phone-add-apps${tag}`);
  calls.length = 0;
  await page.locator('#h5-market-list .h5-catalog-row[data-id="usage-time"] .h5-catalog-on').tap();
  await page.waitForFunction(() => !document.querySelector('#h5-market-list .h5-catalog-row[data-id="usage-time"]'));
  assert.deepEqual(puts(calls), [['usage-time', { on: true }]]);
  await page.evaluate(() => window.H5UI.set({ settingsOpen: false }));
  await page.locator('#h5-settings').waitFor({ state: 'detached' });
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
  await page.locator('.h5-all-apps-tile[data-id="usage-time"]').waitFor();

  // An app with no page of its own opens its settings page (the page that is open goes away first).
  await page.locator('.h5-all-apps-tile[data-id="browser"] .h5-all-apps-open').tap();
  await waitAllClosed(page);
  await page.waitForFunction(() => window.H5UI.get().settingsOpen && window.H5UI.get().settingsTarget && window.H5UI.get().settingsTarget.id === 'app:browser');
  await page.evaluate(() => window.H5UI.actions.closeSettings());
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'), null, { timeout: 5000 });

  // Usage time and Memories open their own screen over Sessions (step 9): a tap on the tile, the phone's back button returns, the header's App settings opens the app's page.
  for (const [id, pageId] of [['usage-time', '#h5-usage-time-page'], ['memories', '#h5-memories-page']]) {
    await page.evaluate(() => window.H5UI.actions.openAllApps());
    await waitAll(page);
    await page.locator(`.h5-all-apps-tile[data-id="${id}"] .h5-all-apps-open`).tap();
    await waitAllClosed(page);
    await page.locator(pageId).waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => window.H5UI.get().app.id), id, `${id}: a tap opens its screen, not its settings`);
    assert.equal(await page.evaluate(() => window.H5UI.get().settingsOpen), false);
    await page.waitForTimeout(300);
    await shot(page, `phone-app-${id}${tag}`);
    await page.goBack();
    await page.waitForFunction(() => !window.H5UI.get().app && !document.querySelector('.h5-app-sheet'));
    await page.evaluate(() => window.H5UI.actions.openAllApps());
    await waitAll(page);
    await page.locator(`.h5-all-apps-tile[data-id="${id}"] .h5-all-apps-open`).tap();
    await waitAllClosed(page);
    await page.locator(`#h5-${id}-settings`).tap();
    await page.waitForFunction(want => window.H5UI.get().settingsOpen && window.H5UI.get().settingsTarget && window.H5UI.get().settingsTarget.id === want && !window.H5UI.get().app, `app:${id}`);
    await page.evaluate(() => window.H5UI.actions.closeSettings());
    await page.waitForFunction(() => !window.H5UI.get().settingsOpen && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'), null, { timeout: 5000 });
  }
  // Turning an app off hides it from All apps and the search; the recording of time is a separate switch and is not touched (nothing is sent to the recording's settings).
  const recordingBefore = await page.evaluate(() => window.H5UI.get().usageTimeRecording);
  const recordingCalls = [];
  page.on('request', request => { if (request.url().includes('/api/usage-time/settings') && request.method() !== 'GET') recordingCalls.push(request.method()); });
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await waitAll(page);
  calls.length = 0;
  await finger.hold(page.locator('.h5-all-apps-tile[data-id="usage-time"] .h5-all-apps-open'));
  await waitMenu(page);
  await pickItem(page, 'off');
  await page.locator('.h5-all-apps-tile[data-id="usage-time"]').waitFor({ state: 'detached' });
  assert.deepEqual(puts(calls), [['usage-time', { on: false }]]);
  assert.deepEqual(recordingCalls, [], 'turning the app off leaves the recording switch alone');
  assert.equal(await page.evaluate(() => window.H5UI.get().usageTimeRecording), recordingBefore, 'recording goes on');
  await undo(page, 'Usage time turned off');
  await page.locator('.h5-all-apps-tile[data-id="usage-time"]').waitFor();
  await page.locator('#h5-all-apps-close').tap();
  await waitAllClosed(page);

  // A tap opens the app through its door; the page closes. Learn's menu has "App settings".
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await waitAll(page);
  await page.locator('.h5-all-apps-tile[data-id="protos"] .h5-all-apps-open').tap();
  await waitAllClosed(page);
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'protos');
  await page.evaluate(() => window.H5UI.actions.closePrototypes());
  await page.waitForFunction(() => !window.H5UI.get().app);
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await waitAll(page);
  await finger.hold(page.locator('.h5-all-apps-tile[data-id="learn"] .h5-all-apps-open'));
  await waitMenu(page);
  await pickItem(page, 'settings');
  await waitAllClosed(page);
  await page.waitForFunction(() => window.H5UI.get().settingsOpen && window.H5UI.get().settingsTarget && window.H5UI.get().settingsTarget.id === 'app:learn');
  await page.evaluate(() => window.H5UI.actions.closeSettings());
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'), null, { timeout: 5000 });

  // Back closes the page, so does the back button of the phone.
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await waitAll(page);
  await page.locator('#h5-all-apps-close').tap();
  await waitAllClosed(page);
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await waitAll(page);
  await page.goBack();
  await waitAllClosed(page);

  // In the search bar a result row has its menu: touch and hold, Pin to rail; the bar stays up and the capsule says it.
  await page.locator('#h5-search').tap();
  await waitBar(page);
  await page.keyboard.type('mind');
  const row = page.locator('#h5-command-list .h5-command-row[data-id="maps"]');
  await row.waitFor();
  calls.length = 0;
  await finger.hold(row);
  await waitMenu(page);
  assert.deepEqual(await menuItems(page), ['open', 'pin', 'off']);
  await pickItem(page, 'pin');
  await waitPins(page, db, ['learn', 'maps']);
  await capsule(page, 'Pinned Mind maps to the rail').waitFor({ state: 'visible' });
  assert.ok(await page.locator('#h5-command-input').isVisible(), 'the bar stays open');
  await page.locator('#h5-command-list .h5-command-row[data-id="maps"] .h5-command-pinned').waitFor();
  assert.equal(await page.evaluate(() => window.H5UI.get().app), null, 'the long press did not open the app');
  await undo(page, 'Pinned Mind maps to the rail');
  await waitPins(page, db, ['learn']);
  // "Open" of the menu opens the app through the bar's own door.
  await finger.hold(row);
  await waitMenu(page);
  await pickItem(page, 'open');
  await waitBarClosed(page);
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'maps');
  assert.deepEqual(pageErrors, [], 'no page errors');
  await context.close();
}

// ── Computer ──
async function wideChecks(browser) {
  const { context, page, calls, db } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false, pins: ['maps', 'protos', 'learn'] });
  await page.keyboard.press('ControlOrMeta+k');
  await waitBar(page);
  await page.locator('#h5-command-all').click();
  await waitBarClosed(page);
  await waitAll(page);
  // A panel right of the rail, the whole height, over the page.
  await page.waitForFunction(() => !document.getAnimations().some(a => /^h5-motion:panel/.test(a.id) && a.playState !== 'finished')); // the panel has arrived
  const paper = await page.locator('.h5-all-apps-paper').boundingBox();
  assert.ok(Math.abs(paper.width - 440) < 2 && Math.abs(paper.x - 48) < 1 && paper.y === 0 && paper.height === 900, `a panel beside the rail: ${JSON.stringify(paper)}`);
  // The arrow keys move over the tiles as a grid: the first tile has the focus.
  const focused = () => page.evaluate(() => document.activeElement.closest('[data-id]') && document.activeElement.closest('[data-id]').dataset.id);
  await page.waitForFunction(() => document.activeElement.closest('.h5-all-apps-tile'));
  assert.equal(await focused(), 'maps');
  await page.keyboard.press('ArrowRight');
  assert.equal(await focused(), 'protos');
  await page.keyboard.press('ArrowDown');
  assert.notEqual(await focused(), 'protos');
  await page.keyboard.press('ArrowUp');
  assert.equal(await focused(), 'protos');
  await page.keyboard.press('Home');
  assert.equal(await focused(), 'maps');
  assert.deepEqual(await pinnedIds(page), ['maps', 'protos', 'learn']);
  // The Needs you sheet and All apps take turns: the shortcut of the sheet does nothing while All apps is open, and opening All apps closes the sheet.
  await page.keyboard.press('ControlOrMeta+Shift+y');
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().needsOpen)), false, 'the Needs you shortcut does nothing over All apps');
  await page.evaluate(() => window.H5UI.actions.closeAllApps());
  await waitAllClosed(page);
  await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  await page.evaluate(() => window.H5UI.actions.openAllApps());
  await waitAll(page);
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().needsOpen)), false, 'opening All apps closes the Needs you sheet');
  assert.equal((await page.locator('#h5-all-apps-how').textContent()).trim(), 'Right click an app for its menu');
  await shot(page, 'wide-grid');

  // Right click: the menu says Pin to rail; a fourth pin is added and replaces nothing; Undo takes it back.
  await page.locator('.h5-all-apps-tile[data-id="mail"] .h5-all-apps-open').click({ button: 'right' });
  await waitMenu(page);
  assert.deepEqual(await menuLabels(page), ['Open', 'Pin to rail', 'App settings', 'Turn off']);
  await shot(page, 'wide-menu');
  await pickItem(page, 'pin');
  await waitPins(page, db, ['maps', 'protos', 'learn', 'mail']);
  assert.deepEqual(puts(calls), [['mail', { pinned: true }]]);
  await page.waitForFunction(() => document.querySelector('.h5-all-apps-tile[data-id="mail"]').dataset.pinned === 'true');
  await page.waitForFunction(() => [...document.querySelectorAll('#h5-columns-nav [data-pinned]')].length === 4);
  await capsule(page, 'Pinned Mail to the rail').waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  await shot(page, 'wide-undo');
  await undo(page, 'Pinned Mail to the rail');
  await waitPins(page, db, ['maps', 'protos', 'learn']);
  await page.waitForFunction(() => document.querySelector('.h5-all-apps-tile[data-id="mail"]').dataset.pinned === 'false');
  assert.deepEqual(await pinnedIds(page), ['maps', 'protos', 'learn']);

  // The ⋯ button of a tile (a mouse and the keyboard) opens the same menu; Unpin from it.
  calls.length = 0;
  const tile = page.locator('.h5-all-apps-tile[data-id="protos"]');
  await tile.hover();
  // It sits in the tile's top right corner and does not cover the icon.
  const covering = await page.evaluate(() => [...document.querySelectorAll('.h5-all-apps-tile, .h5-apps-recent-tile')].filter(node => {
    const tileBox = node.getBoundingClientRect();
    const more = node.querySelector('.h5-all-apps-more').getBoundingClientRect();
    const icon = node.querySelector('button span[aria-hidden]').getBoundingClientRect();
    return more.left < icon.right || Math.abs(more.right - tileBox.right) > 1 || Math.abs(more.top - tileBox.top) > 1;
  }).map(node => node.dataset.id));
  assert.deepEqual(covering, [], 'the ⋯ button of each tile is in its corner, beside the icon');
  await tile.locator('.h5-all-apps-more').click();
  await waitMenu(page);
  assert.deepEqual(await menuItems(page), ['open', 'unpin', 'off']);
  await pickItem(page, 'unpin');
  await waitPins(page, db, ['maps', 'learn']);
  assert.deepEqual(puts(calls), [['protos', { pinned: false }]]);
  await undo(page, 'Unpinned Prototypes');
  await waitPins(page, db, ['maps', 'protos', 'learn']);
  // The ⋯ button is reachable by the keyboard (focus shows it) and the menu closes with Escape.
  await tile.locator('.h5-all-apps-more').focus();
  assert.equal(await tile.locator('.h5-all-apps-more').evaluate(el => getComputedStyle(el).opacity), '1', 'the focused ⋯ button is shown');
  await page.keyboard.press('Enter');
  await waitMenu(page);
  await page.keyboard.press('Escape');
  await page.locator('#h5-app-menu').waitFor({ state: 'detached' });
  assert.ok(await page.locator('#h5-all-apps').isVisible(), 'Escape closed the menu, not the page');
  // Escape closes the page.
  await page.keyboard.press('Escape');
  await waitAllClosed(page);

  // The search bar: a result's menu from Cmd or Ctrl+P and the ⋯ button; Pin and Turn off from a result.
  calls.length = 0;
  await page.keyboard.press('ControlOrMeta+k');
  await waitBar(page);
  await page.keyboard.type('mail');
  const row = page.locator('#h5-command-list .h5-command-row[data-id="mail"]');
  await row.waitFor();
  await page.keyboard.press('ControlOrMeta+p');
  await waitMenu(page);
  assert.deepEqual(await menuItems(page), ['open', 'pin', 'settings', 'off']);
  await page.keyboard.press('ArrowDown'); // the arrows move in the menu, not in the results
  assert.ok(await page.locator('#h5-command-input').isVisible());
  await page.keyboard.press('Escape');
  await page.locator('#h5-app-menu').waitFor({ state: 'detached' });
  assert.ok(await page.locator('#h5-command-input').isVisible(), 'Escape closes the menu, not the bar');
  await row.hover();
  await page.locator('.h5-command-more').first().click();
  await waitMenu(page);
  await shot(page, 'wide-command-menu');
  await pickItem(page, 'pin');
  await waitPins(page, db, ['maps', 'protos', 'learn', 'mail']);
  assert.deepEqual(puts(calls), [['mail', { pinned: true }]]);
  await page.locator('#h5-command-list .h5-command-row[data-id="mail"] .h5-command-pinned').waitFor();
  await undo(page, 'Pinned Mail to the rail');
  await waitPins(page, db, ['maps', 'protos', 'learn']);
  // Session and setting rows have no menu: only Open.
  await page.locator('#h5-command-input').fill('docs');
  await page.locator('#h5-command-list [data-group="sessions"], #h5-command-list [data-group="tasks"]').first().waitFor();
  assert.equal(await page.locator('#h5-command-list .h5-command-row:not([data-kind="app"]) .h5-command-more').count(), 0);
  // Turn off from a result: the row moves to "Turned off" with Undo.
  await page.locator('#h5-command-input').fill('browser');
  await page.locator('#h5-command-list .h5-command-row[data-id="browser"]').waitFor();
  await page.keyboard.press('ControlOrMeta+p');
  await waitMenu(page);
  assert.deepEqual(await menuItems(page), ['open', 'off'], 'an app that opens its settings has Open and Turn off');
  await pickItem(page, 'off');
  await page.locator('#h5-command-list [data-group="off"] .h5-command-row[data-id="browser"]').waitFor();
  await undo(page, 'Browser turned off');
  await page.locator('#h5-command-list [data-group="apps"] .h5-command-row[data-id="browser"]').waitFor();
  assert.deepEqual(pageErrors, [], 'no page errors');
  await context.close();
}

// ── "Not opened in 30 days" ("Built in step 11" in docs/design/apps-built-steps-6-11.md) ──
async function staleChecks(browser) {
  const marked = page => page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-stale="true"]').evaluateAll(nodes => nodes.map(node => node.dataset.id));
  const openAll = async page => { await page.evaluate(() => window.H5UI.actions.openAllApps()); await waitAll(page); };
  // Recording has covered 45 days: the apps that are on, can be turned off and have no seconds are marked, with Turn off and Undo; nothing turns off by itself.
  const { context, page, calls, db } = await openPage(browser, { viewport: { width: 390, height: 844 }, usage: summary30({ surfaces: { learn: 900 } }) });
  await openAll(page);
  await page.waitForFunction(() => document.querySelector('#h5-all-apps-grid .h5-all-apps-tile[data-stale="true"]'));
  assert.deepEqual((await marked(page)).sort(), ['mail', 'maps', 'memories', 'protos'], 'Learn was opened, Browser has no screen, Usage time is off');
  assert.equal(await page.locator('.h5-all-apps-stale').first().textContent(), 'Not opened in 30 days');
  assert.equal(await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="learn"] .h5-all-apps-stale').count(), 0);
  assert.equal(await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="browser"] .h5-all-apps-stale').count(), 0);
  assert.equal(await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="maps"] .h5-all-apps-open').getAttribute('aria-label'), 'Mind maps, Not opened in 30 days');
  assert.deepEqual(puts(calls), [], 'nothing is turned off by itself');
  const button = page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="maps"] .h5-all-apps-stale-off');
  assert.equal(await button.textContent(), 'Turn off');
  assert.ok((await button.boundingBox()).height >= 44, 'a 44px target on a phone');
  await shot(page, 'phone-stale-all-apps');
  await button.click();
  await capsule(page, 'Mind maps turned off').waitFor({ state: 'visible' });
  assert.deepEqual(puts(calls), [['maps', { on: false }]]);
  assert.equal(db.off.has('maps'), true);
  assert.equal((await tileIds(page)).includes('maps'), false, 'its tile leaves the grid (it is under Available now)');
  await undo(page, 'Mind maps turned off');
  await page.waitForFunction(() => document.querySelector('#h5-all-apps-grid .h5-all-apps-tile[data-id="maps"][data-stale="true"]'));
  assert.equal(db.off.has('maps'), false, 'Undo turned it on again');
  assert.deepEqual(pageErrors, [], 'no page errors');
  await context.close();
  // No mark: recording is off, recording is younger than 30 days, no summary (an older engine), or the answer has no usage data.
  for (const [name, usage] of [['recording off', summary30({ enabled: false })], ['recording for 20 days', summary30({ days: 20 })], ['no answer', null], ['no data', { ...summary30(), data: null }]]) {
    const one = await openPage(browser, { viewport: { width: 390, height: 844 }, usage });
    await openAll(one.page);
    await one.page.waitForTimeout(400);
    assert.deepEqual(await marked(one.page), [], `no mark: ${name}`);
    assert.equal(await one.page.locator('.h5-all-apps-stale-off').count(), 0, `no suggestion: ${name}`);
    await one.context.close();
  }
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await phoneChecks(browser, false);
    await phoneChecks(browser, true);
    await wideChecks(browser);
    await staleChecks(browser);
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('all apps ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
