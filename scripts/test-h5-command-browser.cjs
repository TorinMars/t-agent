// The search and command bar ("The search and command bar" and "Built in step 4" in docs/design/apps-built-steps-1-5.md; scripts/h5-shell/CommandBar.jsx,
// command-index.mjs, CommandGestures.jsx) in real Chromium with every route mocked:
//   - phone 390x844 (touch, real CDP touches): the header's search icon (a named 44px target) opens the bar as a full-screen page with the field focused; the empty state
//     is the grid of the apps that are on (the app that is off is missing) and, once an app was opened, Recent apps with it first (kept as the shared key h5-apps-recent);
//     typing finds an app, a session, a task and a setting by their names; the apps that are off come last, marked, and Enter turns one on (PUT /api/apps/<id>) and opens
//     it; arrows wrap, Enter opens, Escape and the back button close; "No results"; a result closes the page that was open (Settings) first; a pull down that starts on the
//     session header shows the hint, says "Release to search" past 80px and opens the bar on let-go, a short pull sends the hint back, and nothing happens from inside the
//     terminal, under a sheet, from another page, or on the wide layout;
//   - computer 1440x900 (mouse): one-line 32px results with a tooltip while cut; the icon opens a 760px dialog centred under the top edge, Ctrl/Cmd+K opens and closes it, a session whose list is open is found and opened,
//     the arrow keys move and Enter opens an app;
//   - reduced motion: the bar and the pull still work, and nothing of ours is left moving.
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
  ['maps', 'Mind maps', 'Outline notes and plans', 'mindmap'], ['protos', 'Prototypes', 'Screens an agent drew for you to review', 'prototypes'], ['learn', 'Learn', 'Listen, coach, mistakes and progress for English', 'learn'],
  ['mail', 'Mail', 'Read your mailboxes; agents read them with tcli mail', 'mail'], ['browser', 'Browser extension', 'Lets agent sessions use your Chrome', 'globe'],
  ['usage-time', 'Usage time', 'Where your time goes', 'clockCircle'], ['memories', 'Memories', 'Notes to remember and the weekly digest', 'designDoc'],
];

async function openPage(browser, { viewport, touch = true, reduced = false }) {
  const context = await browser.newContext({ viewport, reducedMotion: reduced ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS && touch ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const calls = []; // { method, path, body } of every /api/apps request
  const db = { off: new Set(['usage-time']) };
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem('h5-chat-swipe-tip', '1'); // the one-time tip "Swipe up for recent sessions" was seen: its capsule lies over the header, where the pulls start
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
  const view = () => ({
    platform: 'web',
    apps: WEB_APPS.map(([id, title, summary, icon]) => ({ id, title, summary, icon, kind: 'app', platforms: ['web'], default: 'on', on: !db.off.has(id), can_disable: true, pinnable: false, pinned: false })),
    pins: { order: [], bar: null, rail: [], max_bar: 1, max_rail: 3 },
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
    if (p === '/api/tasks/terminal-activity') return json({ 1: { c1: 'running' } });
    if (p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/learn/enabled') return json({ enabled: true });
    if (p === '/api/prototypes') return json({ prototypes: [] });
    if (p.startsWith('/api/apps')) {
      const body = request.postData() ? JSON.parse(request.postData()) : undefined;
      calls.push({ method, path: p, body });
      if (p === '/api/apps' && method === 'GET') return json(view());
      const put = p.match(/^\/api\/apps\/([a-z-]+)$/);
      if (put && method === 'PUT') {
        if (typeof body.on === 'boolean') { if (body.on) db.off.delete(put[1]); else db.off.add(put[1]); }
        return json({ changed: true, ...view() });
      }
    }
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  return { context, page, calls, db };
}

// Real touches through the DevTools protocol.
function fingers(page, context) {
  let cdp = null;
  const send = async (type, x, y) => {
    cdp = cdp || await context.newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  };
  return {
    async drag(from, to, { steps = 10, gap = 16, hold = 0, up = true } = {}) {
      await send('touchStart', from.x, from.y);
      for (let i = 1; i <= steps; i += 1) {
        await send('touchMove', from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
        await page.waitForTimeout(gap);
      }
      if (hold) await page.waitForTimeout(hold);
      if (up) await send('touchEnd');
    },
    up: () => send('touchEnd'),
  };
}

const ui = (page, key) => page.evaluate(name => { const value = window.H5UI.get()[name]; return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value; }, key);
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const barOpen = page => ui(page, 'commandBar').then(Boolean);
const waitOpen = async page => { await page.locator('#h5-command-input').waitFor({ state: 'visible' }); await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-command-input'); };
// The bar has stopped sliding in (its paper is still for two frames) and its list is scrolled to the top: the screenshots and the layout checks come after this.
const settled = async page => {
  await page.waitForFunction(() => {
    const el = document.querySelector('.h5-command-paper');
    if (!el) return false;
    const top = el.getBoundingClientRect().top;
    const was = window.__barTop;
    window.__barTop = top;
    return was === top && (!el.style.transform || el.style.transform === 'none') && !el.getAnimations().length;
  }, null, { polling: 100, timeout: 5000 });
  assert.equal(await page.evaluate(() => { const list = document.getElementById('h5-command-list'); return list ? list.scrollTop : 0; }), 0, 'the list starts at the top');
};
const waitClosed = page => page.waitForFunction(() => !window.H5UI.get().commandBar && !document.getElementById('h5-command-input'), null, { timeout: 5000 });
// The selected row is the one named: waits for the page to move the selection (it follows a key press and the list that the apps answer settles), then asserts.
const expectSelected = async (page, id, message) => {
  await page.waitForFunction(want => { const el = document.querySelector('#h5-command-list [aria-selected="true"]'); return el && (el.dataset.id || el.textContent.trim()) === want; }, id).catch(() => {});
  assert.equal(await selectedId(page), id, message);
};
const rowTitles = (page, group) => page.locator(`#h5-command-list [data-group="${group}"] .h5-command-row, #h5-command-list [data-group="${group}"] .h5-command-tile`).evaluateAll(nodes => nodes.map(node => node.dataset.id || node.querySelector('p, span')?.textContent));
const selectedId = page => page.evaluate(() => { const el = document.querySelector('#h5-command-list [aria-selected="true"]'); return el ? el.dataset.id || el.textContent.trim() : null; });
const groups = page => page.locator('#h5-command-list .h5-command-group').evaluateAll(nodes => nodes.map(node => node.dataset.group));

async function showTerminal(page, how) {
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks')[how]();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude: login fix' });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' })[how]();
  await row[how]();
  await page.waitForFunction(() => document.getElementById('h5-session-name').textContent === 'Claude: login fix');
  await page.waitForFunction(() => window.innerWidth >= 900 || (!window.H5UI.get().tasksOpen && !document.getElementById('h5-tasks')));
  await page.waitForFunction(() => window.sockets.some(s => s.url.includes('/terminal/ws') && s.readyState === 1));
  await page.waitForTimeout(300);
}

// ── Phone ──
async function phoneChecks(browser, reduced) {
  const { context, page, calls, db } = await openPage(browser, { viewport: { width: 390, height: 844 }, reduced });
  await showTerminal(page, 'tap');
  const finger = fingers(page, context);
  const tag = reduced ? ' (reduced motion)' : '';

  // The search icon: named, in the header, a target 44px high and 36px wide (side by side with its neighbours; "UI design" in AGENTS.md).
  const icon = page.locator('#h5-search');
  assert.equal(await icon.getAttribute('aria-label'), 'Search');
  assert.equal(await icon.getAttribute('title'), 'Search');
  const box = await icon.boundingBox();
  assert.ok(box.width >= 36 && box.height >= 44, `the icon is a target at least 36px wide (side by side) and 44px high: ${box.width}x${box.height}`);
  assert.ok(await page.locator('.h5-header #h5-search').count(), 'it is in the header');
  // The names keep a usable width beside the new button.
  const nameWidth = await page.evaluate(() => document.getElementById('h5-title-switch').getBoundingClientRect().width);
  assert.ok(nameWidth >= 170, `the names keep room: ${nameWidth}`);
  await shot(page, `phone-header${reduced ? '-reduced' : ''}`);

  // Open by the icon: a full-screen page, the field focused, the empty state with the apps that are on.
  await icon.tap();
  await waitOpen(page);
  await settled(page);
  const paper = await page.locator('.h5-command-paper').boundingBox();
  assert.ok(paper.width >= 389 && paper.height >= 843 && paper.y === 0, `a full-screen page: ${JSON.stringify(paper)}`);
  const field = await page.locator('#h5-command-input').boundingBox();
  assert.ok(field.y >= 0 && field.y + field.height <= 80, `the field is at the top, in view: ${field.y}`);
  const firstHeading = await page.locator('#h5-command-list [data-group] .MuiTypography-overline').first().boundingBox();
  assert.ok(firstHeading.y >= field.y + field.height, 'the first heading is below the field, not scrolled away');
  assert.equal(await page.locator('#h5-command-input').getAttribute('placeholder'), 'Search apps, sessions, tasks and settings');
  assert.deepEqual(await groups(page), ['all', 'suggestions'], 'no Recent apps before an app was opened; no session waits or runs here, so no Jump back to');
  assert.deepEqual(await rowTitles(page, 'all'), ['maps', 'protos', 'learn', 'mail', 'browser', 'memories', 'editor', 'all-apps'], 'the apps that are on, then the All apps tile; Usage time is off and not listed');
  const tiles = await page.locator('.h5-command-tile').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return r.height >= 44 && r.width >= 44; }));
  assert.ok(tiles.every(Boolean), 'every tile is a touch target');
  // Every tile draws its icon: a path inside the svg (the Mail tile was an empty square when the mail icons were not loaded).
  assert.deepEqual(await page.locator('.h5-command-tile').evaluateAll(nodes => nodes.filter(node => !node.querySelector('svg path, svg circle')).map(node => node.dataset.id)), [], 'no tile without an icon');
  assert.ok(await page.locator('.h5-command-tile[data-id="mail"] svg path').count(), 'the Mail tile has its envelope');
  await shot(page, `phone-empty${reduced ? '-reduced' : ''}`);

  // Escape and the back button close it.
  await page.keyboard.press('Escape');
  await waitClosed(page);
  await icon.tap();
  await waitOpen(page);
  // Touch input keeps the two-line rows.
  await page.locator('#h5-command-input').fill('learn');
  const tall = page.locator('#h5-command-list .h5-command-row[data-id="learn"]');
  await tall.waitFor();
  assert.equal(Math.round((await tall.boundingBox()).height), 60, 'touch: a result stays two lines');
  await page.locator('#h5-command-input').fill('');
  // The page pushes the history entry of the open bar in a timer after the bar appears (back.mjs): go back only once it exists, or back leaves the page.
  await page.waitForFunction(() => window.history.state && window.history.state.h5Layer >= 1);
  await page.goBack();
  await waitClosed(page);
  assert.ok(await page.locator('#h5-session-name').isVisible(), `the session page is shown again${tag}`);

  // An app from the grid opens (Prototypes: a page of its own), and is Recent from then on.
  await icon.tap();
  await waitOpen(page);
  await page.locator('.h5-command-tile[data-id="protos"]').tap();
  await waitClosed(page);
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'protos');
  const recent = await page.evaluate(() => JSON.parse(localStorage.getItem('h5-apps-recent') || '{}'));
  assert.deepEqual(Object.keys(recent), ['protos'], 'the open is noted for the Recent apps');
  assert.ok(recent.protos > Date.now() - 60000);
  await page.evaluate(() => window.H5UI.actions.closePrototypes());
  await page.waitForFunction(() => !window.H5UI.get().app);
  await icon.tap();
  await waitOpen(page);
  assert.deepEqual(await groups(page), ['recent', 'all', 'suggestions']);
  assert.deepEqual(await rowTitles(page, 'recent'), ['protos'], 'Recent apps: the one opened');
  // The keyboard walks Recent then All; the first is selected, Enter opens it (the same app, through its door).
  await expectSelected(page, 'protos');
  await page.keyboard.press('ArrowDown');
  await expectSelected(page, 'maps', 'the second row of the walk is the first of the grid');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expectSelected(page, 'new-session', 'wraps to the last row: the suggestion');
  await page.keyboard.press('Escape');
  await waitClosed(page);

  // The app with no screen (Browser extension) opens its settings page: a tile of the grid does. Usage time and Memories open their own screen (step 9), and Back returns.
  const leaveSettings = async () => {
    await page.evaluate(() => window.H5UI.actions.closeSettings());
    await page.waitForFunction(() => !window.H5UI.get().settingsOpen && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'), null, { timeout: 5000 });
  };
  const leaveApp = async id => {
    await page.locator(`#h5-${id}-page .h5-app-sheet-close`).tap();
    await page.waitForFunction(() => !window.H5UI.get().app && !document.querySelector('.h5-app-sheet'), null, { timeout: 5000 });
  };
  await icon.tap();
  await waitOpen(page);
  await page.locator('.h5-command-tile[data-id="browser"]').tap();
  await waitClosed(page);
  await page.waitForFunction(want => window.H5UI.get().settingsOpen && window.H5UI.get().settingsTarget && window.H5UI.get().settingsTarget.id === want, 'app:browser');
  await page.waitForFunction(() => { const body = document.querySelector('#h5-settings-page .h5-settings-body, #h5-settings .h5-settings-body'); return body && body.textContent.trim().length > 0; }, null, { timeout: 5000 });
  assert.equal(calls.filter(call => call.method === 'PUT').length, 0, 'browser: it is on, so nothing is turned on');
  await leaveSettings();
  await icon.tap();
  await waitOpen(page);
  await page.locator('.h5-command-tile[data-id="memories"]').tap();
  await waitClosed(page);
  await page.locator('#h5-memories-page').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => window.H5UI.get().app.id), 'memories', 'a tile opens the Memories app over Sessions');
  assert.equal(await page.evaluate(() => window.H5UI.get().settingsOpen), false, 'not its settings');
  assert.equal(calls.filter(call => call.method === 'PUT').length, 0, 'memories: it is on, so nothing is turned on');
  await shot(page, `phone-app-memories${reduced ? '-reduced' : ''}`);
  await leaveApp('memories');
  await icon.tap();
  await waitOpen(page);
  await page.keyboard.type('memories');
  await page.keyboard.press('Enter');
  await waitClosed(page);
  await page.locator('#h5-memories-page').waitFor({ state: 'visible' });
  // The header's App settings leaves the app and opens its page of the Settings home.
  await page.locator('#h5-memories-settings').tap();
  await page.waitForFunction(() => window.H5UI.get().settingsOpen && window.H5UI.get().settingsTarget && window.H5UI.get().settingsTarget.id === 'app:memories' && !window.H5UI.get().app);
  await leaveSettings();

  // Typing: an app, a session, a task, a setting.
  await icon.tap();
  await waitOpen(page);
  await page.keyboard.type('mind');
  assert.deepEqual(await groups(page).then(list => list.filter(id => id !== 'settings')), ['apps']);
  assert.deepEqual(await rowTitles(page, 'apps'), ['maps']);
  assert.equal(await page.locator('.h5-command-hit').first().textContent(), 'Mind', 'the matched piece is marked');
  assert.ok(await page.locator('#h5-command-input').inputValue() === 'mind');
  await shot(page, `phone-typing-app${reduced ? '-reduced' : ''}`);
  await page.locator('#h5-command-clear').tap();
  assert.equal(await page.locator('#h5-command-input').inputValue(), '');
  assert.ok(await page.locator('.h5-command-tile').count() > 0, 'cleared: the empty state again');
  await page.keyboard.type('login');
  assert.deepEqual(await groups(page).then(list => list.filter(id => id !== 'settings')), ['sessions', 'tasks']);
  assert.equal((await rowTitles(page, 'sessions')).length, 1);
  assert.equal(await page.locator('[data-group="sessions"] .h5-command-sub').first().textContent(), 'Fix login', 'a session names its task');
  assert.equal(await page.locator('[data-group="tasks"] .h5-command-row').first().textContent().then(text => text.startsWith('Fix login')), true);
  await shot(page, `phone-typing-session${reduced ? '-reduced' : ''}`);
  await page.locator('#h5-command-input').fill('zzzzqq');
  assert.equal(await page.locator('#h5-command-none').textContent(), 'No results');
  await page.locator('#h5-command-input').fill('passkey');
  assert.deepEqual(await groups(page), ['settings']);
  await shot(page, `phone-typing-setting${reduced ? '-reduced' : ''}`);
  await page.keyboard.press('Enter');
  await waitClosed(page);
  await page.waitForFunction(() => window.H5UI.get().settingsOpen && window.H5UI.get().settingsTarget && window.H5UI.get().settingsTarget.id === 'passkeys');

  // The Settings page is left (its header is under it, so the bar was opened from Settings by a result); a task result opens that task's session list on the Sessions page.
  await page.evaluate(() => window.H5UI.actions.closeSettings());
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen && !document.getElementById('h5-settings-page') || !document.querySelector('#h5-settings-page[data-open]'));
  await page.waitForTimeout(500);
  await icon.tap();
  await waitOpen(page);
  await page.keyboard.type('docs');
  await page.waitForFunction(() => document.querySelector('#h5-command-list [data-group="tasks"]'));
  await page.locator('#h5-command-list [data-group="tasks"] .h5-command-row').first().tap();
  await waitClosed(page);
  await page.waitForFunction(() => window.H5UI.get().taskName === 'Write docs');

  // An app that is off comes last, marked, and Enter turns it on and opens it.
  await icon.tap();
  await waitOpen(page);
  await page.keyboard.type('time');
  // The bar reads GET /api/apps each time it opens and shows every app as on until the answer comes, so the off group arrives a moment after the typing.
  await page.locator('#h5-command-list [data-group="off"]').waitFor();
  const ids = await groups(page);
  assert.equal(ids.at(-1), 'off', 'turned off: last');
  const off = page.locator('.h5-command-row[data-off="true"]');
  assert.equal(await off.count(), 1);
  assert.equal(await off.getAttribute('data-id'), 'usage-time');
  assert.ok((await off.textContent()).includes('Off'), 'marked Off');
  assert.ok(await off.locator('.h5-command-off').isVisible());
  await shot(page, `phone-off-app${reduced ? '-reduced' : ''}`);
  await page.keyboard.press('ArrowUp');
  await expectSelected(page, 'usage-time', 'ArrowUp from the first row wraps to the last: the off app');
  await page.keyboard.press('Enter');
  await waitClosed(page);
  await page.locator('#h5-usage-time-page').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => window.H5UI.get().app.id), 'usage-time', 'the app that was off is turned on and its screen opens');
  assert.deepEqual(calls.filter(call => call.method === 'PUT').map(call => [call.path, call.body]), [['/api/apps/usage-time', { on: true }]], 'the app is turned on first, with one request');
  assert.equal(db.off.has('usage-time'), false);
  await leaveApp('usage-time');

  // The pull down.
  const hint = () => page.evaluate(() => { const el = document.getElementById('h5-pull-search'); const r = el.getBoundingClientRect(); return { display: getComputedStyle(el).display, top: Math.round(r.top), bottom: Math.round(r.bottom), opacity: Number(getComputedStyle(el).opacity), text: el.textContent }; });
  await finger.drag({ x: 195, y: 28 }, { x: 195, y: 28 + 50 }, { steps: 6, hold: 220, up: false });
  const half = await hint();
  assert.notEqual(half.display, 'none', `the hint is shown while pulling${tag}`);
  assert.ok(half.text.includes('Pull down to search') && !half.text.includes('Release'), 'it says Pull down to search');
  assert.ok(half.bottom > 0 && half.top < 0, `and is coming down from above the top edge: ${JSON.stringify(half)}`);
  await shot(page, `phone-pull-short${reduced ? '-reduced' : ''}`);
  await finger.up();
  await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-pull-search')).display === 'none', null, { timeout: 2000 });
  assert.equal(await barOpen(page), false, 'a short pull does not open the bar');
  assert.equal(await ui(page, 'tasksOpen'), false);
  await finger.drag({ x: 195, y: 28 }, { x: 195, y: 28 + 120 }, { steps: 12, hold: 60, up: false });
  assert.ok((await hint()).text.includes('Release to search'), 'past 80px it says Release to search');
  await shot(page, `phone-pull-armed${reduced ? '-reduced' : ''}`);
  await finger.up();
  await waitOpen(page);
  assert.equal(await page.evaluate(() => window.H5UI.get().commandBar.how), 'pull');
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-pull-search')).display), 'none', 'the hint is gone');
  await page.keyboard.press('Escape');
  await waitClosed(page);
  // A pull that starts on a header button lets that button go: no ripple stays pressed and no click comes (the end event is not stopped).
  const centre = await page.locator('#h5-search').evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
  await page.evaluate(() => { window.headerClicks = 0; document.querySelector('#h5-search').addEventListener('click', () => { window.headerClicks += 1; }); });
  const ripples = () => page.locator('.h5-header .MuiTouchRipple-child').count();
  // A bar closed just before gives the focus back to the search button, with its focus ripple: MUI lets go of the oldest ripple first, so start without that one.
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.waitForFunction(() => !document.querySelector('.h5-header .MuiTouchRipple-child'), null, { timeout: 2000 });
  await finger.drag(centre, { x: centre.x, y: centre.y + 50 }, { steps: 6, hold: 220, up: false });
  assert.ok(await ripples() > 0, `the touch pressed the button${tag}`);
  await finger.up();
  await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-pull-search')).display === 'none', null, { timeout: 2000 });
  await page.waitForFunction(() => !document.querySelector('.h5-header .MuiTouchRipple-child'), null, { timeout: 2000 });
  assert.equal(await ripples(), 0, `a short pull from a header button leaves no ripple${tag}`);
  assert.equal(await barOpen(page), false);
  await finger.drag(centre, { x: centre.x, y: centre.y + 120 }, { steps: 12, hold: 60, up: false });
  await finger.up();
  await waitOpen(page);
  await page.keyboard.press('Escape');
  await waitClosed(page);
  await page.waitForFunction(() => !document.querySelector('.h5-header .MuiTouchRipple-child'), null, { timeout: 2000 });
  assert.equal(await ripples(), 0, `a pull that opens the bar leaves no ripple${tag}`);
  assert.equal(await page.evaluate(() => window.headerClicks), 0, 'and no click on the button');
  // Never from inside the terminal, nor sideways, nor upward.
  await finger.drag({ x: 195, y: 300 }, { x: 195, y: 440 }, { steps: 12 });
  await page.waitForTimeout(150);
  assert.equal(await barOpen(page), false, 'a pull inside the terminal is the terminal\'s');
  await finger.drag({ x: 195, y: 28 }, { x: 330, y: 40 }, { steps: 10 });
  assert.equal(await barOpen(page), false, 'a sideways move is not a pull');
  await finger.drag({ x: 195, y: 40 }, { x: 195, y: 5 }, { steps: 6 });
  assert.equal(await barOpen(page), false, 'an upward move is not a pull');
  // Off under the drawer and under another page.
  await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await finger.drag({ x: 195, y: 28 }, { x: 195, y: 160 }, { steps: 12 });
  assert.equal(await barOpen(page), false, 'not while the drawer is open');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.H5UI.get().tasksOpen && !document.getElementById('h5-tasks'));
  await page.evaluate(() => window.H5UI.set({ settingsOpen: true }));
  await page.locator('#h5-settings').waitFor({ state: 'visible' });
  await finger.drag({ x: 195, y: 28 }, { x: 195, y: 160 }, { steps: 12 });
  assert.equal(await barOpen(page), false, 'not over another page');
  await page.evaluate(() => window.H5UI.actions.closeSettings());
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen);
  await page.waitForTimeout(400);
  if (reduced) {
    // Nothing of ours is left moving once settled.
    await page.waitForFunction(() => document.getAnimations().filter(animation => animation.playState === 'running' && String(animation.id || '').startsWith('h5-motion')).length === 0, null, { timeout: 1000 });
  }
  await context.close();
}

// ── Computer ──
async function wideChecks(browser) {
  const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 }, touch: false });
  await showTerminal(page, 'click');
  // The icon opens a dialog of 760px with a pointer (640px in touch input mode), centred under the top edge; the field is focused.
  await page.locator('#h5-search').click();
  await waitOpen(page);
  await settled(page);
  const paper = await page.locator('.h5-command-paper').boundingBox();
  assert.equal(Math.round(paper.width), 760);
  assert.ok(Math.abs(paper.x + paper.width / 2 - 720) < 2, 'centred');
  assert.ok(paper.y > 40 && paper.y < 200, `under the top edge: ${paper.y}`);
  assert.ok(await page.locator('.h5-command-keys').isVisible(), 'the keys are named');
  await shot(page, 'wide-empty');
  await page.keyboard.press('Escape');
  await waitClosed(page);
  // Ctrl or Cmd+K opens and closes it.
  await page.keyboard.press('ControlOrMeta+k');
  await waitOpen(page);
  await page.keyboard.press('ControlOrMeta+k');
  await waitClosed(page);
  assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id === 'h5-task-search-input'), false, 'the shortcut no longer goes to the task list\'s field');
  // A session of an open list is found by its title and opened; the arrow keys move and wrap.
  await page.evaluate(() => window.H5UI.actions.toggleTask('local|2'));
  await page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Docs shell' }).waitFor({ state: 'visible' });
  await page.keyboard.press('ControlOrMeta+k');
  await waitOpen(page);
  await page.keyboard.type('docs');
  await page.waitForFunction(() => document.querySelector('#h5-command-list [data-group="sessions"]'));
  await shot(page, 'wide-typing');
  // One line per result with a pointer: 32px rows and 28px headings, the whole text as a tooltip only while the row is cut.
  const sizes = () => page.evaluate(() => {
    const height = node => Math.round(node.getBoundingClientRect().height);
    const list = document.getElementById('h5-command-list');
    return { rows: [...new Set([...list.querySelectorAll('.h5-command-row')].map(height))], heads: [...new Set([...list.querySelectorAll('.h5-command-group .MuiTypography-overline')].map(height))] };
  });
  assert.deepEqual(await sizes(), { rows: [32], heads: [28] });
  const first = page.locator('[data-group="sessions"] .h5-command-row').first();
  await first.hover();
  assert.equal(await first.getAttribute('title'), null, 'a row that is not cut has no tooltip');
  await first.evaluate(node => { node.style.width = '100px'; });
  await page.mouse.move(5, 5);
  await first.hover();
  assert.ok((await first.getAttribute('title')).startsWith('Docs shell \u2014 '), 'a cut row has its whole text as a tooltip');
  await first.evaluate(node => { node.style.width = ''; });
  assert.equal(await page.locator('[data-group="sessions"] .h5-command-row').first().textContent().then(text => text.startsWith('Docs shell')), true);
  await page.keyboard.press('Enter');
  await waitClosed(page);
  await page.waitForFunction(() => window.H5UI.get().taskName === 'Write docs' && document.getElementById('h5-session-name').textContent === 'Docs shell');
  // An app: Learn by its name, through the arrow keys and Enter.
  await page.keyboard.press('ControlOrMeta+k');
  await waitOpen(page);
  await page.keyboard.type('l');
  await page.waitForFunction(() => document.getElementById('h5-command-input').value === 'l' && document.querySelector('#h5-command-list [aria-selected="true"]'));
  const before = await selectedId(page);
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(was => { const el = document.querySelector('#h5-command-list [aria-selected="true"]'); return el && (el.dataset.id || el.textContent.trim()) !== was; }, before);
  assert.notEqual(await selectedId(page), before, 'ArrowDown moves');
  await page.keyboard.press('ArrowUp');
  await expectSelected(page, before, 'and ArrowUp moves back');
  await page.locator('#h5-command-input').fill('learn');
  await page.keyboard.press('Enter');
  await waitClosed(page);
  await page.waitForFunction(() => window.H5UI.get().app && window.H5UI.get().app.id === 'learn');
  // Over the Settings page the bar works and a result leaves it.
  await page.evaluate(() => window.H5UI.actions.openSettings());
  await page.waitForFunction(() => window.H5UI.get().settingsOpen);
  await page.waitForTimeout(500);
  await page.keyboard.press('ControlOrMeta+k');
  await waitOpen(page);
  await page.keyboard.type('docs shell');
  await page.locator('#h5-command-list [data-group="sessions"] .h5-command-row').first().click();
  await waitClosed(page);
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen && document.getElementById('h5-session-name').textContent === 'Docs shell');
  // Over an open app the bar works too, and a session closes the app.
  await page.keyboard.press('ControlOrMeta+k');
  await waitOpen(page);
  await page.keyboard.type('login');
  await page.locator('#h5-command-list [data-group="sessions"] .h5-command-row').first().click();
  await waitClosed(page);
  await page.waitForFunction(() => !window.H5UI.get().app && document.getElementById('h5-session-name').textContent === 'Claude: login fix');
  assert.equal(await page.locator('#h5-pull-search').evaluate(el => getComputedStyle(el).display), 'none', 'the pull hint stays hidden');
  // Memories and Usage time open their own screen (a dialog over the page on a computer); Escape and the close button return, and App settings opens the app's page.
  await page.keyboard.press('ControlOrMeta+k');
  await waitOpen(page);
  await page.keyboard.type('memories');
  await page.keyboard.press('Enter');
  await waitClosed(page);
  await page.locator('#h5-memories-page').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#h5-memories-page .h5-app-sheet-close').getAttribute('aria-label'), 'Close');
  assert.equal(await page.evaluate(() => window.H5UI.get().app.id), 'memories');
  await shot(page, 'wide-app-memories');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.H5UI.get().app && !document.querySelector('.h5-app-sheet'));
  await page.keyboard.press('ControlOrMeta+k');
  await waitOpen(page);
  await page.keyboard.type('usage time');
  await page.locator('#h5-command-list [data-group="off"]').waitFor(); // the apps answer: the list is final
  await page.keyboard.press('ArrowUp');
  await expectSelected(page, 'usage-time', 'the app that is off is the last row, after the settings that match');
  await page.keyboard.press('Enter');
  await waitClosed(page);
  await page.locator('#h5-usage-time-page').waitFor({ state: 'visible' });
  await shot(page, 'wide-app-usage-time');
  await page.locator('#h5-usage-time-settings').click();
  await page.waitForFunction(() => window.H5UI.get().settingsOpen && window.H5UI.get().settingsTarget && window.H5UI.get().settingsTarget.id === 'app:usage-time' && !window.H5UI.get().app);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    await phoneChecks(browser, false);
    await phoneChecks(browser, true);
    await wideChecks(browser);
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('command bar ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
