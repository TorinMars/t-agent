// A phone's navigation: the rail inside the navigation drawer (NavRail.jsx `drawer`, TaskDrawer.jsx, NavMenuButton.jsx, DrawerGestures.jsx), in real Chromium with
// every route mocked. See "Phone drawer" in docs/design/page-navigation.md.
// - 390x844 and 320x568 (touch): no bottom navigation; the 48px rail at the left of the drawer with every destination (44px targets, names, the Attention number) and
//   the list beside it; each destination reached from it; the menu button at the top left of each page; the drawer opened over T-Attention, Settings, the mind maps and
//   an app's page by that button and by the edge swipe; no swipe over a page inside a page; Apps (the drawer closes, the sheet opens); a session from the list; the
//   swipe on the terminal's icon row (not the key row).
// - The three states of the menu button's mark; a bottom safe-area inset; 1440x900: the wide rail as before, no menu buttons.
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const AT = new Date(Date.now() - 60000).toISOString();

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }, { id: 2, title: 'Write docs', status: 'doing' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }], 2: [{ terminal_id: 'd1', title: 'Docs shell' }] };
const ATTENTION = [
  { id: 1, title: 'Allow Bash', status: 'waiting_user', priority: 'none', source: 'claude', updated_at: AT, created_at: AT, context: { tagent: { task_id: '2', terminal_id: 'd1' } } }, // another session: the shown one is running, not waiting
  { id: 2, title: 'Refactor', status: 'working', priority: 'none', source: 'claude', updated_at: AT, created_at: AT },
];
const UPDATE = { status: 'available', local_version: '1.0.0', remote_version: '2.0.0', boot_id: 'b1', install_type: 'git', is_update_admin: true, log: [] };
const pageErrors = [];

async function openPage(browser, { viewport, touch = false, url = '/h5', attention = ATTENTION, activity = { 1: { c1: 'running' } }, insets = null }) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  if (insets) await (await context.newCDPSession(page)).send('Emulation.setSafeAreaInsetsOverride', { insets });
  await page.addInitScript(() => {
    localStorage.setItem('h5-input-block', 'off'); // this script tests the swipes on the rows of the classic bottom bar, not the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md)
    localStorage.setItem('h5-apps-pinned', JSON.stringify({ maps: 1 })); // pinned: the first of the apps on the rail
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
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    if (p === '/api/system/update-status' || p === '/api/system/check-update') return json(UPDATE);
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/terminal-activity') return json(activity);
    if (p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/attention' && method === 'GET') return json({ items: attention, host: 'T01' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}${url}`);
  return { context, page };
}

const rect = (page, selector) => page.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right) }; });
const ui = (page, key) => page.evaluate(name => { const value = window.H5UI.get()[name]; return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value; }, key);
async function openTerminal(page, task, terminal, how = 'click') {
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: terminal });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: task })[how]();
  await row[how]();
  await page.waitForFunction(name => document.getElementById('h5-session-name').textContent === name, terminal);
}

const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const view = page => page.evaluate(() => { const s = window.H5UI.get(); return s.settingsOpen ? 'settings' : s.attention && s.attention.open ? 'attention' : s.app ? s.app.id : 'sessions'; });
const drawerOpen = page => page.waitForFunction(() => { const paper = document.querySelector('#h5-tasks .MuiDrawer-paper'); return window.H5UI.get().tasksOpen && paper && Math.abs(paper.getBoundingClientRect().left) < 0.5; });
const drawerClosed = page => page.waitForFunction(() => !window.H5UI.get().tasksOpen && !document.getElementById('h5-tasks'));
// A finger: down at `from`, moved in steps to `to`.
async function swipe(page, context, from, to, { hold = false } = {}) {
  const cdp = await context.newCDPSession(page);
  const send = (type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  await send('touchStart', from);
  for (let i = 1; i <= 12; i += 1) { await send('touchMove', { x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 }); await page.waitForTimeout(16); }
  if (hold) return async () => { await send('touchEnd'); };
  await send('touchEnd');
  return null;
}
const centre = async (page, selector) => { const r = await rect(page, selector); return { x: r.x + r.w / 2, y: r.y + r.h / 2 }; };
// Opens the drawer with the shown page's menu button.
async function openDrawer(page, button) {
  await page.locator(`${button}:visible`).first().tap();
  await drawerOpen(page);
}
// The menu button that lies on top: the one of the page that is shown.
const topMenu = page => page.evaluate(() => '#' + [...document.querySelectorAll('.h5-nav-menu')].find(el => { const r = el.getBoundingClientRect(); return r.width && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }).id);
const closeDrawer = async page => { await page.locator('#h5-task-backdrop').tap({ position: { x: page.viewportSize().width - 12, y: 300 } }); await drawerClosed(page); };

async function phone(browser, viewport) {
  const { width, height } = viewport;
  const { context, page } = await openPage(browser, { viewport, touch: true });
  await page.locator('.h5-header').waitFor({ state: 'visible' });
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await openTerminal(page, 'Fix login', 'Claude: login fix', 'tap');
  await drawerClosed(page);
  await page.waitForTimeout(400);

  // No bar: the terminal's icon row is the lowest thing of the page.
  assert.equal(await page.locator('#h5-bnav, .h5-bnav-item').count(), 0, 'no bottom navigation');
  const bottom = await rect(page, '#h5-bottom');
  assert.ok(Math.abs(bottom.y + bottom.h - height) <= 1, `the bottom area ends at the screen's edge (${JSON.stringify(bottom)})`);
  await shot(page, `${width}-terminal`);
  // The menu button carries the number of the items that need the person as a dot while no session waits.
  await page.waitForFunction(() => document.getElementById('h5-open-tasks').dataset.mark === 'dot', null, { timeout: 8000 });
  assert.equal(await page.locator('#h5-open-tasks').getAttribute('aria-label'), 'Tasks, 1 item needs you');

  await openDrawer(page, '#h5-open-tasks');
  const paper = await rect(page, '#h5-tasks .MuiDrawer-paper');
  const rail = await rect(page, '#h5-drawer-rail');
  const panel = await rect(page, '#h5-tasks .h5-task-panel');
  assert.equal(paper.w, Math.min(320, width - 56), 'the drawer keeps 56px of scrim');
  assert.deepEqual([rail.x, rail.w, panel.x, panel.w], [0, 49, 49, paper.w - 49], 'the 48px rail and its divider, the list beside it');
  const items = await page.locator('#h5-drawer-rail .h5-nav-item').evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return { id: node.id, view: node.dataset.view, label: node.getAttribute('aria-label'), title: node.getAttribute('title'), w: box.width, h: box.height, bottom: box.bottom }; }));
  assert.deepEqual(items.slice(0, 3).map(item => item.view), ['sessions', 'attention', 'maps'], 'Sessions, Attention, the pinned app');
  assert.deepEqual(items.slice(-2).map(item => item.view), ['apps', 'settings'], 'Apps and Settings at the end');
  assert.ok(items.every(item => item.w >= 44 && item.h >= 44 && item.label && item.title && item.bottom <= height + 0.5), `44px targets with names, all in sight: ${JSON.stringify(items)}`);
  assert.equal(await page.locator('#h5-nav-settings').count() > 0 && await page.locator('#h5-drawer-rail #h5-update').count(), 0, 'no updater in the drawer');
  assert.ok((await rect(page, '#h5-drawer-rail #h5-nav-settings')).y > height - 70, 'Settings at the bottom of the rail');
  assert.equal(await page.locator('#h5-drawer-rail [aria-current="page"]').getAttribute('data-view'), 'sessions');
  assert.equal(await page.locator('#h5-drawer-rail .h5-nav-item[data-view="attention"] .MuiBadge-badge').textContent(), '1', 'the rail shows the number');
  const add = await rect(page, '#h5-add-task');
  assert.ok(add.h >= 44 && add.right <= paper.right, `New task in the title row (${JSON.stringify(add)})`);
  assert.equal((await rect(page, '#h5-tasks .h5-task-item')).right <= paper.right, true, 'the rows fit the list');
  await shot(page, `${width}-drawer`);

  // Every destination from the rail: the drawer closes, the destination shows with a menu button at the top left, and the drawer opens over it.
  const destinations = [['attention', '#h5-attention-menu'], ['settings', '#h5-settings-menu'], ['maps', '#h5-mindmap-menu']];
  for (const [id, button] of destinations) {
    if (!(await page.evaluate(() => window.H5UI.get().tasksOpen))) await openDrawer(page, await topMenu(page));
    await page.locator(`#h5-drawer-rail .h5-nav-item[data-view="${id}"]`).tap();
    await drawerClosed(page);
    await page.waitForFunction(want => { const s = window.H5UI.get(); return (s.settingsOpen ? 'settings' : s.attention.open ? 'attention' : s.app && s.app.id) === want; }, id);
    await page.locator(button).waitFor({ state: 'visible' });
    await page.waitForTimeout(500);
    const menu = await rect(page, button);
    assert.ok(menu.x <= 8 && menu.w >= 44 && menu.h >= 44, `${id}: the menu button is at the top left (${JSON.stringify(menu)})`);
    await shot(page, `${width}-${id}`);
    await openDrawer(page, button);
    assert.equal(await page.locator('#h5-drawer-rail [aria-current="page"]').getAttribute('data-view'), id);
    await closeDrawer(page);
    assert.equal(await view(page), id, `${id}: the page stays when the drawer closes`);
    // The edge swipe, just inside the system's strip.
    if (id === 'attention') {
      const release = await swipe(page, context, { x: 30, y: height / 2 }, { x: 150, y: height / 2 }, { hold: true });
      await page.waitForFunction(() => { const el = document.querySelector('#h5-tasks .MuiDrawer-paper'); return el && el.getBoundingClientRect().left < -20; });
      await shot(page, `${width}-half-attention`);
      await release();
    }
    await swipe(page, context, { x: 30, y: height / 2 }, { x: 260, y: height / 2 });
    await drawerOpen(page);
    await closeDrawer(page);
    assert.equal(await view(page), id);
  }
  // A page inside a page: only its back arrow leads out, no edge swipe.
  await openDrawer(page, await topMenu(page));
  await page.locator('#h5-drawer-rail .h5-nav-item[data-view="settings"]').tap();
  await page.locator('#h5-settings-group-engines').tap();
  await page.locator('#h5-settings-page[data-open]').waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  await swipe(page, context, { x: 30, y: height / 2 }, { x: 260, y: height / 2 });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.H5UI.get().tasksOpen), false, 'no drawer over a sub-page');
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => !document.getElementById('h5-settings-page').hasAttribute('data-open'));
  await page.waitForTimeout(400);

  // Apps: the drawer closes and the bottom sheet of every app lies over the page; an app from it replaces the page.
  await openDrawer(page, await topMenu(page));
  await page.locator('#h5-drawer-rail #h5-nav-apps').tap();
  await drawerClosed(page);
  await page.locator('#h5-all-apps-grid').waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  await shot(page, `${width}-apps-sheet`);
  await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="memories"] .h5-all-apps-open').scrollIntoViewIfNeeded();
  await page.locator('#h5-all-apps-grid .h5-all-apps-tile[data-id="memories"] .h5-all-apps-open').tap();
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'memories' && !window.H5UI.get().settingsOpen && !window.H5UI.get().allApps);
  await page.locator('#h5-memories-menu').waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  await shot(page, `${width}-app`);
  await swipe(page, context, { x: 30, y: height / 2 }, { x: 260, y: height / 2 });
  await drawerOpen(page);
  // A session of the list goes to Sessions with it.
  await openTerminal(page, 'Write docs', 'Docs shell', 'tap');
  await drawerClosed(page);
  await page.waitForFunction(() => !window.H5UI.get().app);
  assert.equal(await view(page), 'sessions');

  // The icon row starts the swipe too; the key row, which scrolls sideways, does not. With the second session the row of recent sessions came
  // up under them ("Recent row" in docs/design/session-switcher.md): the rows are measured with it in place.
  await page.locator('#h5-recent-row').waitFor({ state: 'visible' });
  const recent = await rect(page, '#h5-recent-row');
  await swipe(page, context, { x: 30, y: recent.y + recent.h / 2 }, { x: width - 10, y: recent.y + recent.h / 2 });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.H5UI.get().tasksOpen), false, 'the row of recent sessions keeps its touches, from the edge too');
  const actions = await rect(page, '#h5-actions');
  const keys = await rect(page, '#h5-keys');
  await swipe(page, context, { x: width / 2, y: keys.y + keys.h / 2 }, { x: width - 10, y: keys.y + keys.h / 2 });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.H5UI.get().tasksOpen), false, 'the key row keeps its own scroll');
  await swipe(page, context, { x: width / 2 - 60, y: actions.y + actions.h / 2 }, { x: width - 10, y: actions.y + actions.h / 2 });
  await drawerOpen(page);
  await closeDrawer(page);
  await swipe(page, context, { x: width / 2, y: actions.y + actions.h / 2 }, { x: width / 2 - 100, y: actions.y + actions.h / 2 });
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.H5UI.get().tasksOpen), false, 'a swipe to the left does nothing');
  // The edge strip works right above the row as before.
  await swipe(page, context, { x: 30, y: actions.y + actions.h / 2 }, { x: width - 10, y: actions.y + actions.h / 2 });
  await drawerOpen(page);
  await closeDrawer(page);
  await context.close();
}

// The mark of the menu button: the number of the waiting sessions, a dot for Attention alone, nothing.
async function marks(browser) {
  const viewport = { width: 390, height: 844 };
  for (const [name, options, mark, label] of [
    ['count', {}, 'count', 'Tasks, 1 session needs you, 1 item needs you'],
    ['dot', {}, 'dot', 'Tasks, 1 item needs you'],
    ['none', { attention: [] }, 'none', 'Tasks'],
  ]) {
    const { context, page } = await openPage(browser, { viewport, touch: true, ...options });
    await page.locator('.h5-header').waitFor({ state: 'visible' });
    if (await page.locator('#h5-tasks').isVisible()) { await openTerminal(page, 'Fix login', 'Claude: login fix', 'tap'); await drawerClosed(page); }
    await page.waitForTimeout(600);
    // The sessions' states come from the live stream.
    if (name === 'count') await page.waitForFunction(() => window.activityStream.push('/api/tasks/terminal-activity/stream', { activity: { 2: { d1: 'done' } }, subagents: {}, waiting_kind: {} }), null, { timeout: 8000 });
    await page.waitForFunction(want => document.getElementById('h5-open-tasks').dataset.mark === want, mark, { timeout: 8000 });
    assert.equal(await page.locator('#h5-open-tasks').getAttribute('aria-label'), label, name);
    assert.equal(await page.locator('#h5-open-tasks').getAttribute('title'), label);
    if (mark !== 'none') assert.equal(await page.locator('#h5-open-tasks .MuiBadge-badge').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(244, 67, 54)', 'the error colour');
    await shot(page, `mark-${name}`);
    await context.close();
  }
}

// The bottom safe-area inset stays with the lowest row: the terminal's icon row, and the drawer's rail and list.
async function safeArea(browser) {
  const viewport = { width: 390, height: 844 };
  const { context, page } = await openPage(browser, { viewport, touch: true, insets: { bottom: 34, bottomMax: 34, top: 47, topMax: 47 } });
  await page.locator('.h5-header').waitFor({ state: 'visible' });
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await openTerminal(page, 'Fix login', 'Claude: login fix', 'tap');
  await drawerClosed(page);
  await page.waitForTimeout(500);
  const actions = await rect(page, '#h5-actions');
  assert.ok(actions.y + actions.h <= 844 - 34 - 8 + 0.5 && actions.y + actions.h >= 844 - 34 - 8 - 2, `the icon row ends 8px above the inset (${JSON.stringify(actions)})`); // no Recent row here: the lowest row keeps the room itself
  await shot(page, 'inset-terminal');
  await openDrawer(page, '#h5-open-tasks');
  const settings = await rect(page, '#h5-drawer-rail #h5-nav-settings');
  assert.ok(settings.y + settings.h <= 844 - 34 + 0.5, `the rail ends above the inset (${JSON.stringify(settings)})`);
  await shot(page, 'inset-drawer');
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await phone(browser, { width: 390, height: 844 });
    await phone(browser, { width: 320, height: 568 });
    await marks(browser);
    await safeArea(browser);
    // ── The wide layout: its rail, no drawer rail, no menu buttons on the pages. ──
    const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
    await page.locator('#h5-columns-nav').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#h5-bnav, #h5-drawer-rail, .h5-nav-menu').count(), 0);
    assert.equal((await rect(page, '#h5-columns-nav')).w, 48);
    await page.locator('#h5-nav-attention').click();
    await page.locator('#h5-attention-sheet .h5-attention-panel').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.h5-nav-menu').count(), 0);
    await context.close();
  } finally {
    await browser.close();
  }
  const errors = pageErrors.filter(text => !/ResizeObserver loop/.test(text));
  assert.deepEqual(errors, [], 'no page errors');
  console.log('phone drawer rail browser test passed');
})().catch(error => { console.error(error); process.exit(1); });
