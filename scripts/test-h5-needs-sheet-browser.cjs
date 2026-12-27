// The Needs you sheet (NeedsSheet.jsx, BottomSheet.jsx `stops`), in real Chromium with every route mocked. "The Needs you sheet" in
// docs/design/page-attention-needs.md.
// - 390x844 (touch): there is no bottom bar, so no swipe at the bottom edge opens anything and there is no tip about one; the same rows are reached on the
//   T-Attention page from the drawer's rail. The sheet itself (opened by its action, as the handle's menu does) is at its half stop; a drag up on the header
//   goes to full, down goes back to half and a longer drag down closes it; the Back button closes it. The header (the count of the Attention badge, "N working"
//   that opens T-Attention), the rows (questions, then reviews; Handled, Confirm, Send back, Open session), the buttons send the same requests as the
//   T-Attention page's, a title opens the task in T-Attention, the empty state, New task, reduced motion.
// - 1440x900: a click on the red count of the rail's Attention item opens a 400px side sheet with the same list, the item itself opens the page,
//   Cmd or Ctrl+Shift+Y and Escape toggle it, T-Attention's panel and the side sheet take turns.
// H5_SHOT_DIR=<dir> saves screenshots (the half and the full stop, the empty state, the side sheet).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { closesWithExit } = require('./h5-exit-helper.cjs');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { phoneGo } = require('./h5-phone-nav.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const AT = new Date(Date.now() - 60000).toISOString();

const TASKS = [{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }, { id: 2, title: 'Write docs', status: 'doing' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude: login fix', agent: 'claude' }], 2: [{ terminal_id: 'd1', title: 'Docs shell' }] };
const UPDATE = { status: 'available', local_version: '1.0.0', remote_version: '2.0.0', boot_id: 'b1', install_type: 'git', is_update_admin: true, log: [] };
const item = (id, status, extra = {}) => ({ id, title: `Item ${id}`, status, priority: 'none', source: 'claude', updated_at: AT, created_at: AT, ...extra });
const freshItems = () => [
  item(1, 'waiting_user', { title: 'Allow Bash', attention_reason: 'Run npm test?', context: { tagent: { task_id: '2', terminal_id: 'd1' } } }),
  item(2, 'review', { title: 'Prototype history' }),
  item(3, 'review', { title: 'Android notices fix' }),
  item(4, 'working', { title: 'Refactor' }),
  item(5, 'done', { title: 'Old work' }),
  item(6, 'review', { title: 'Page review' }),
  item(7, 'review', { title: 'Page review two' }),
];
const pageErrors = [];

async function openPage(browser, { viewport, touch = false, items = freshItems(), reducedMotion = false, storage = null, context = null } = {}) {
  const ctx = context || await browser.newContext({ viewport, reducedMotion: reducedMotion ? 'reduce' : 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await ctx.newPage();
  const calls = [];
  const db = { items };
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
    if (p === '/api/tasks/terminal-activity') return json({ 1: { c1: 'running' } });
    if (p === '/api/tasks/terminal-subagents') return json({});
    const terminals = p.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (p === '/api/attention' && method === 'GET') return json({ items: db.items, host: 'T01' });
    if (/^\/api\/attention\/\d+\/run-now$/.test(p) && method === 'POST') {
      calls.push({ method, path: p, body: {} });
      return json({});
    }
    const one = p.match(/^\/api\/attention\/(\d+)$/);
    if (one && method === 'PATCH') {
      const body = JSON.parse(route.request().postData() || '{}');
      calls.push({ method, path: p, body });
      const found = db.items.find(entry => entry.id === Number(one[1]));
      if (!found) return json({ error: 'NOT_FOUND' }, 404);
      Object.assign(found, body, { updated_at: new Date().toISOString() });
      // The engine's access log signs the device out and writes the outcome (services/access-log.js).
      if (body.status === 'cancelled' && body.result === 'Not me') found.result = 'Not me: signed out, 2 sessions ended';
      return json(found);
    }
    if (one && method === 'GET') return json({ item: db.items.find(entry => entry.id === Number(one[1])), events: [] });
    return json({ error: 'not mocked' }, 404);
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${ORIGIN}/h5`);
  return { context: ctx, page, calls, db };
}

const ui = (page, key) => page.evaluate(name => { const value = window.H5UI.get()[name]; return value && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value; }, key);
const needsOpen = page => page.evaluate(() => Boolean(window.H5UI.get().needsOpen));
const rectOf = (page, selector) => page.locator(selector).first().evaluate(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; });
const stopOf = page => page.locator('#h5-needs-sheet [data-sheet-body]').first().getAttribute('data-stop');
const BODY = '#h5-needs-sheet [data-sheet-body]';
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const rowIds = page => page.evaluate(() => [...document.querySelectorAll('#h5-needs-sheet .h5-needs-row')].map(el => Number(el.dataset.key.split(':').at(-1))));
const buttonsOf = (page, id) => page.evaluate(key => [...document.querySelectorAll(`#h5-needs-sheet .h5-needs-row[data-key="local:${key}"] .h5-needs-action`)].map(el => el.dataset.action), id);
const patches = calls => calls.filter(call => call.method === 'PATCH').map(call => [call.path, call.body]);
// The sheet has stopped: its body no longer moves.
const still = async (page, selector = BODY) => {
  let last = null;
  for (let i = 0; i < 40; i += 1) {
    const now = await page.evaluate(sel => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().top * 10) : null; }, selector);
    if (now !== null && now === last) return now / 10;
    last = now;
    await page.waitForTimeout(60);
  }
  throw new Error('the sheet does not stop');
};
const pickSession = async page => {
  await page.locator('.h5-header').waitFor({ state: 'visible' });
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Claude: login fix' });
  if (!(await row.count())) await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await row.tap();
  await page.waitForFunction(() => !document.body.classList.contains('h5-tasks-open'));
  await page.waitForFunction(() => window.sockets.some(s => s.url.includes('/terminal/ws') && s.readyState === 1));
  await page.evaluate(() => window.sockets.filter(s => s.url.includes('/terminal/ws')).at(-1).onmessage?.({ data: JSON.stringify({ type: 'history', data: Array.from({ length: 60 }, (_, i) => `line ${i}`).join('\r\n') + '\r\n$ ', cols: 40, rows: 20 }) }));
  await page.waitForFunction(() => window.H5UI.get().attention.status === 'ready' && window.H5UI.get().attention.needs > 0);
};
const openSession = async (browser, options) => {
  const made = await openPage(browser, options);
  await pickSession(made.page);
  return made;
};
async function touch(cdp, type, point, timestamp) { await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [], ...(timestamp ? { timestamp } : {}) }); }
// One finger from `from` to `to`; `pause`: a still moment before the let-go (a slow drag has no flick).
async function drag(page, cdp, from, to, { steps = 14, pause = 160, end = true } = {}) {
  await touch(cdp, 'touchStart', from);
  for (let i = 1; i <= steps; i += 1) {
    await touch(cdp, 'touchMove', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
    await page.waitForTimeout(16);
  }
  if (pause) await page.waitForTimeout(pause);
  if (end) await touch(cdp, 'touchEnd');
}
const openNeeds = async page => { await page.evaluate(() => window.H5UI.actions.openNeeds()); await page.locator(BODY).waitFor({ state: 'visible' }); };
const closeSheet = async page => { await page.evaluate(() => window.H5UI.actions.closeNeeds()); await page.waitForFunction(() => !window.H5UI.get().needsOpen); await page.waitForFunction(() => !document.querySelector('#h5-needs-sheet [data-sheet-body]')); };

async function phoneChecks(browser) {
  const { context, page, calls, db } = await openSession(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const cdp = await context.newCDPSession(page);
  assert.equal(await page.locator('#h5-bnav').count(), 0, 'no bottom navigation');
  assert.match(await page.locator('#h5-open-tasks').getAttribute('aria-label'), /5 items need you/, 'the menu button says what waits');

  // A swipe up from the bottom edge is the terminal's: it opens nothing, and no hidden button is left of the old gesture.
  await drag(page, cdp, { x: 195, y: 500 }, { x: 195, y: 160 });
  await drag(page, cdp, { x: 195, y: 844 - 28 }, { x: 195, y: 380 });
  await page.waitForTimeout(250);
  assert.equal(await needsOpen(page), false, 'a swipe at the bottom opens nothing');
  assert.equal(await page.locator('#h5-needs-sheet, #h5-bnav-needs').count(), 0, 'the sheet is not drawn');
  assert.equal(await page.locator('.h5-notice', { hasText: 'Swipe up' }).count(), 0, 'no tip about a swipe');
  await openNeeds(page);
  const half = await still(page);
  assert.equal(await stopOf(page), 'half');
  assert.ok(Math.abs(half - 844 * 0.56 * 0 - (844 - 0.56 * 844)) <= 2, `the half stop: the sheet is 56% of the screen (top ${half})`);
  assert.equal(await page.locator('#h5-needs-sheet .h5-needs-panel').getAttribute('aria-labelledby'), 'h5-needs-title');
  assert.equal(await page.locator('#h5-needs-title').textContent(), 'Needs you');
  assert.equal(await page.locator('#h5-needs-count').textContent(), '5', 'the count of the Attention badge');
  assert.equal(await page.locator('#h5-needs-working').textContent(), '1 working');
  const footer = await rectOf(page, '#h5-needs-new-task');
  assert.ok(footer.bottom <= 844 && footer.bottom >= 844 - 24 && footer.h >= 44, `New task sits at the bottom of the screen at the half stop (${JSON.stringify(footer)})`);
  assert.deepEqual(await rowIds(page), [1, 2, 3, 6, 7], 'the question first, then the reviews, in the order of the page\'s Needs you section');
  assert.deepEqual(await buttonsOf(page, 1), ['open-session', 'handled']);
  assert.deepEqual(await buttonsOf(page, 2), ['confirm', 'reject']);
  // One contained button a row, the others text; 44px for a finger; the buttons under the ask.
  const meta = await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:2"]').evaluate(row => {
    const rect = selector => row.querySelector(selector).getBoundingClientRect();
    const buttons = [...row.querySelectorAll('.h5-needs-action')];
    return { text: rect('.h5-needs-detail'), actions: rect('.h5-needs-actions'), heights: buttons.map(el => el.getBoundingClientRect().height), contained: buttons.map(el => el.classList.contains('MuiButton-contained')) };
  });
  assert.deepEqual(meta.contained, [true, false], 'the primary action alone is contained');
  assert.ok(meta.heights.every(height => height >= 43.99), `44px: ${meta.heights}`);
  assert.ok(meta.actions.top >= meta.text.bottom - 1, 'under the text');
  assert.equal(await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:2"] [data-action="reject"]').textContent(), 'Send back\u2026');
  assert.equal(await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:1"] .h5-needs-detail').textContent(), 'Run npm test?');
  const bodyBox = await rectOf(page, '#h5-needs-body');
  assert.ok(bodyBox.bottom <= footer.y + 1, `the list ends above the footer at the half stop (${bodyBox.bottom} <= ${footer.y})`);
  // The last row can be scrolled into view above the footer at the half stop.
  await page.locator('#h5-needs-body').evaluate(el => { el.scrollTop = el.scrollHeight; });
  const lastRow = await rectOf(page, '#h5-needs-sheet .h5-needs-row[data-key="local:2"]');
  assert.ok(lastRow.bottom <= footer.y + 2, `the last row scrolls up above the footer (${lastRow.bottom} <= ${footer.y})`);
  await page.locator('#h5-needs-body').evaluate(el => { el.scrollTop = 0; });
  await shot(page, 'needs-half-390.png');
  assert.equal(await page.evaluate(() => (history.state && history.state.h5Layer) || 0) >= 1, true, 'the Back button has a layer for it');

  // Dragging the header up goes to full: the sheet takes the screen less the top 40px.
  await drag(page, cdp, { x: 195, y: half + 30 }, { x: 195, y: 90 });
  const full = await still(page);
  assert.equal(await stopOf(page), 'full');
  assert.ok(Math.abs(full - 40) <= 2, `the full stop ends 40px under the top (${full})`);
  assert.equal((await rectOf(page, '#h5-needs-new-task')).bottom <= 844, true);
  await shot(page, 'needs-full-390.png');
  // The list has the room of the whole sheet at full: its last row is where it was.
  assert.ok((await rectOf(page, '#h5-needs-body')).bottom <= (await rectOf(page, '#h5-needs-new-task')).y + 1);
  // A short drag down from full goes back to half; a long one closes.
  await drag(page, cdp, { x: 195, y: full + 30 }, { x: 195, y: full + 300 });
  assert.equal(await still(page) > full + 200, true);
  assert.equal(await stopOf(page), 'half');
  await drag(page, cdp, { x: 195, y: half + 30 }, { x: 195, y: half + 330 });
  await page.waitForFunction(() => !window.H5UI.get().needsOpen);
  await page.waitForFunction(() => !document.querySelector('#h5-needs-sheet [data-sheet-body]'));
  assert.equal(await page.evaluate(() => document.querySelectorAll('#h5-needs-sheet').length), 0, 'closed by the drag down');

  await openNeeds(page);
  await still(page);
  // The Back button closes it.
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => !window.H5UI.get().needsOpen);
  await page.waitForFunction(() => !document.querySelector('#h5-needs-sheet [data-sheet-body]'));

  // Actions: the same requests as the T-Attention page sends.
  await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator(BODY).waitFor({ state: 'visible' });
  await still(page);
  await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:2"] [data-action="confirm"]').click();
  await page.waitForFunction(() => document.querySelector('#h5-needs-count').textContent === '4');
  await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:3"] [data-action="reject"]').click();
  await page.locator('#h5-attention-reject-reason').fill('Too long');
  await page.locator('#h5-attention-reject-confirm').click();
  await page.waitForFunction(() => document.querySelector('#h5-needs-count').textContent === '3');
  await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:1"] [data-action="handled"]').click();
  await page.waitForFunction(() => document.querySelector('#h5-needs-count').textContent === '2');
  const fromSheet = patches(calls);
  assert.deepEqual(fromSheet.map(entry => entry[0]), ['/api/attention/2', '/api/attention/3', '/api/attention/1']);
  assert.deepEqual(fromSheet[0][1], { status: 'done' }, 'Confirm');
  assert.equal(fromSheet[1][1].status, 'working', 'Send back');
  assert.deepEqual(fromSheet[2][1], { status: 'working', attention_reason: null, activity: { kind: 'note', text: 'Handled' } }, 'Handled');
  assert.deepEqual(await rowIds(page), [6, 7], 'the rows that were dealt with are gone');
  assert.match(await page.locator('.h5-notice .h5-notice-message').allTextContents().then(list => list.join('|')), /Rejected: Android notices fix/, 'the notice of a Reject, as on the page');
  assert.equal(await ui(page, 'attention').then(value => value.open), false, 'the page of T-Attention did not open for it');
  await closeSheet(page);

  // The T-Attention page: the same two buttons send the same requests.
  const before = patches(calls).length;
  await phoneGo(page, 'attention');
  await page.locator('#h5-attention-sheet .h5-attention-panel').waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
  await page.locator('#h5-attention-sheet .h5-attention-row[data-id="6"] .h5-attention-action[data-action="confirm"]').tap();
  await page.locator('#h5-attention-sheet .h5-attention-row[data-id="7"] .h5-attention-action[data-action="reject"]').tap();
  await page.locator('#h5-attention-reject-reason').fill('Too long');
  await page.locator('#h5-attention-reject-confirm').tap();
  await page.waitForFunction(count => window.H5UI.get().attention.needs === 0 || count >= 0, before);
  await page.waitForTimeout(300);
  const fromPage = patches(calls).slice(before);
  assert.deepEqual(fromPage.map(entry => entry[0]), ['/api/attention/6', '/api/attention/7']);
  assert.deepEqual(fromPage[0][1], fromSheet[0][1], 'Confirm: the same body on the page and in the sheet');
  assert.deepEqual(fromPage[1][1], fromSheet[1][1], 'Send back is Reject: the same body on the page and in the sheet');
  await phoneGo(page, 'sessions');
  await page.waitForFunction(() => !window.H5UI.get().attention.open);
  await page.waitForTimeout(400);

  // The empty state, and the sheet goes on to work when new things arrive.
  await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator(BODY).waitFor({ state: 'visible' });
  await still(page);
  assert.equal(await page.locator('#h5-needs-empty').count(), 1);
  assert.equal(await page.locator('#h5-needs-empty').textContent().then(text => text.includes('Nothing needs you')), true);
  assert.equal(await page.locator('#h5-needs-count').textContent(), '0');
  assert.equal(await page.locator('#h5-needs-working').textContent(), '4 working');
  await shot(page, 'needs-empty-390.png');
  await page.evaluate(() => window.H5UI.actions.attentionShow([...window.H5UI.get().attention.items, { id: 9, key: 'local:9', engine: 'local', title: 'Fresh question', status: 'waiting_user', source: 'claude', updated_at: new Date().toISOString() }]));
  await page.waitForFunction(() => document.querySelector('.h5-needs-row[data-key="local:9"]'));
  assert.equal(await page.locator('#h5-needs-empty').count(), 0, 'a row replaces the empty state');
  // A title opens the task in T-Attention (the sheet goes away; the page shows its edit view); "N working" opens the page.
  await page.locator('.h5-needs-row[data-key="local:9"] .h5-needs-open').click();
  await page.waitForFunction(() => window.H5UI.get().attention.open && !window.H5UI.get().needsOpen);
  await page.locator('#h5-attention-sheet').waitFor({ state: 'visible' });
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  await page.waitForFunction(() => !window.H5UI.get().attention.open);
  await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator('#h5-needs-working').click();
  await page.waitForFunction(() => window.H5UI.get().attention.open && !window.H5UI.get().needsOpen);
  await page.locator('#h5-attention-sheet .h5-attention-panel').waitFor({ state: 'visible' });
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  await page.waitForFunction(() => !window.H5UI.get().attention.open);
  await page.waitForTimeout(400);

  // New task: the sheet goes away and the dialog opens.
  await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator('#h5-needs-new-task').waitFor({ state: 'visible' });
  await still(page);
  await page.locator('#h5-needs-new-task').click();
  await page.waitForFunction(() => window.H5UI.get().newTaskOpen && !window.H5UI.get().needsOpen);

  assert.ok(db.items.length > 0);
  await context.close();
}

async function reducedMotionChecks(browser) {
  const { context, page } = await openSession(browser, { viewport: { width: 390, height: 844 }, touch: true, reducedMotion: true });
  const cdp = await context.newCDPSession(page);
  await openNeeds(page);
  const half = await still(page);
  assert.equal(await stopOf(page), 'half');
  assert.ok(Math.abs(half - 844 * 0.44) <= 2, 'reduced motion: the half stop');
  // The drag follows the finger and the let-go has no spring: no transition is left on the body.
  await drag(page, cdp, { x: 195, y: half + 30 }, { x: 195, y: 90 });
  await page.waitForTimeout(100);
  assert.equal(await stopOf(page), 'full');
  assert.equal(await page.locator(BODY).evaluate(el => el.style.transition), '', 'no transition is left');
  assert.ok(Math.abs((await rectOf(page, BODY)).y - 40) <= 2);
  await drag(page, cdp, { x: 195, y: 100 }, { x: 195, y: 700 });
  await page.waitForFunction(() => !window.H5UI.get().needsOpen);
  await context.close();
}

async function wideChecks(browser) {
  const { context, page, calls } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  await page.locator('#h5-columns-nav').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#h5-nav-attention-count')?.textContent === '5');
  assert.equal(await page.locator('#h5-bnav').count(), 0, 'no bar on the wide layout');
  // A click on the red count opens the side sheet; the page of T-Attention stays closed.
  await page.locator('#h5-nav-attention-count').click();
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  const panel = '#h5-needs-sheet .h5-needs-panel';
  await page.locator(panel).waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  const box = await rectOf(page, panel);
  assert.equal(box.w, 400, 'a 400px side sheet');
  assert.equal(box.right, 1440, 'from the right edge');
  assert.equal(box.h, 900, 'the whole height');
  assert.equal(await ui(page, 'attention').then(value => value.open), false, 'the badge did not open the page');
  assert.equal(await page.locator('#h5-needs-sheet [data-sheet-body]').count(), 0, 'not the phone\'s sheet');
  assert.deepEqual(await rowIds(page), [1, 2, 3, 6, 7]);
  assert.equal(await page.locator('#h5-needs-count').textContent(), '5');
  assert.equal(await page.locator(panel).getAttribute('aria-labelledby'), 'h5-needs-title');
  await shot(page, 'needs-side-1440.png');
  // The buttons work here too, with the same requests.
  await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:2"] [data-action="confirm"]').click();
  await page.waitForFunction(() => document.querySelector('#h5-needs-count').textContent === '4');
  assert.deepEqual(patches(calls), [['/api/attention/2', { status: 'done' }]]);
  // Escape closes it (the focus of the Confirm button that went away is taken back into the sheet within a moment); the shortcut opens and closes it.
  await page.waitForFunction(() => document.activeElement && document.activeElement.closest('#h5-needs-sheet'));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.H5UI.get().needsOpen);
  const apple = await page.evaluate(() => /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || ''));
  const combo = apple ? 'Meta+Shift+Y' : 'Control+Shift+Y';
  await page.keyboard.press(combo);
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  await page.locator(panel).waitFor({ state: 'visible' });
  await page.keyboard.press(combo);
  await page.waitForFunction(() => !window.H5UI.get().needsOpen);
  // The rail's Attention item opens the page (not the sheet).
  await page.waitForTimeout(400);
  await page.locator('#h5-nav-attention').click({ position: { x: 16, y: 32 } });
  await page.waitForFunction(() => window.H5UI.get().attention.open);
  assert.equal(await needsOpen(page), false, 'the rail item opens the page');
  // The two take turns: the shortcut closes the page and opens the sheet; the page opened again closes the sheet.
  await page.keyboard.press(combo);
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  assert.equal(await ui(page, 'attention').then(value => value.open), false, 'the page of T-Attention made way');
  await page.waitForTimeout(400);
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.waitForFunction(() => window.H5UI.get().attention.open);
  await page.waitForFunction(() => !window.H5UI.get().needsOpen);
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  // The search and command bar (Ctrl or Cmd+K) and this sheet do not collide: each shortcut works alone, the search closes the sheet, and the sheet's shortcut leaves the open search alone.
  await page.waitForTimeout(400);
  const search = apple ? 'Meta+K' : 'Control+K';
  await page.keyboard.press(search);
  await page.waitForFunction(() => window.H5UI.get().commandBar);
  await page.keyboard.press(combo);
  await page.waitForTimeout(300);
  assert.equal(await needsOpen(page), false, 'the sheet\'s shortcut does nothing over the search');
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().commandBar)), true, 'the search stays');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.H5UI.get().commandBar);
  await page.waitForTimeout(400);
  await page.keyboard.press(combo);
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  await page.locator(panel).waitFor({ state: 'visible' });
  await page.evaluate(() => window.H5UI.actions.openCommandBar({ how: 'icon' }));
  await page.waitForFunction(() => window.H5UI.get().commandBar && !window.H5UI.get().needsOpen);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.H5UI.get().commandBar);
  await page.waitForTimeout(400);
  // "N working" opens the page.
  await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator('#h5-needs-working').click();
  await page.waitForFunction(() => window.H5UI.get().attention.open && !window.H5UI.get().needsOpen);
  await context.close();
}

const ASK_ITEMS = () => [
  item(11, 'waiting_user', { title: 'Which region should the app run in', context: { tagent: { task_id: '2', terminal_id: 'd1' }, pending: { kind: 'question', text: 'Which region: eu or us? The database stays where it is, only the app moves, and the move takes about ten minutes.' } } }),
  item(12, 'waiting_user', { title: 'Allow a command', context: { tagent: { task_id: '2', terminal_id: 'd1' }, pending: { kind: 'permission', text: 'Allow Bash: run the tests', command: 'npm test -- --watch=false --reporter=spec --test-concurrency=2 --test-name-pattern="attention"' } } }),
  item(13, 'review', { title: 'Release notes', attention_reason: 'Finished. Review the notes.', result: 'NOTES.md holds the draft for 2.0', link_url: 'https://example.test/pr/1', link_label: 'PR #1' }),
  item(14, 'waiting_user', { title: 'New sign-in from Linux', source: 'access-log' }),
  item(15, 'waiting_user', { title: 'Build the app', context: { tagent: { task_id: '2', terminal_id: 'd1' }, pending: { kind: 'error', text: 'The build stopped: no space left on the device.' } } }),
  item(16, 'todo', { title: 'Pay the invoice', source: 'user', schedule_state: 'due', next_at: AT, notes: 'Invoice 42, due today' }),
  item(17, 'waiting_user', { title: 'Nightly check', attention_reason: 'The session was busy at 02:00; the prompt was not sent', schedule_state: 'due', next_at: AT, schedule: { kind: 'repeat', freq: 'daily', time: '02:00' }, then_action: { kind: 'prompt', task_id: '2', terminal_id: 'd1', text: 'Run the checks' } }),
  item(18, 'waiting_user', { title: 'Sessions were interrupted', source: 'restart', attention_reason: 'A restart interrupted 2 sessions.' }),
];
const KINDS = { 11: 'question', 12: 'permission', 13: 'review', 14: 'signin', 15: 'error', 16: 'reminder', 17: 'error', 18: 'restart' };
const ASK_ACTIONS = { 11: ['open-session', 'handled'], 12: ['open-session', 'handled'], 13: ['confirm', 'reject', 'open-link'], 14: ['mark-as-done', 'security'], 15: ['open-session', 'handled'], 16: ['mark-as-done', 'later'], 17: ['send-now', 'mark-as-done'], 18: ['sessions', 'mark-as-done'] };

async function askChecks(browser, { viewport, touch = false, zh = false }) {
  const size = touch ? 390 : 1440;
  const { context, page, calls } = await openPage(browser, { viewport, touch, items: ASK_ITEMS() });
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention.status === 'ready');
  if (zh) {
    await page.evaluate(() => localStorage.setItem('ta-lang', 'zh'));
    await page.reload();
    await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention.status === 'ready');
  }
  const suffix = `${size}${zh ? '-zh' : ''}`;
  const look = selector => page.locator(selector).evaluate(row => ({
    kind: row.querySelector('.h5-ask').dataset.ask,
    actions: [...row.querySelectorAll('.h5-ask-actions [data-action]')].map(node => node.dataset.action),
    contained: row.querySelectorAll('.h5-ask-actions .MuiButton-contained').length,
    heights: [...row.querySelectorAll('.h5-ask-actions [data-action]')].map(node => node.getBoundingClientRect().height),
    overflow: row.scrollWidth > row.clientWidth + 1,
  }));
  const check = async (selector, id) => {
    const found = await look(selector);
    assert.equal(found.kind, KINDS[id], `${selector}: kind`);
    assert.deepEqual(found.actions, ASK_ACTIONS[id], `${selector}: actions`);
    assert.equal(found.contained, 1, `${selector}: one contained button`);
    assert.ok(found.heights.every(height => (touch ? height >= 43.99 : height <= 32)), `${selector}: ${found.heights}`);
    assert.ok(!found.overflow, `${selector}: fits`);
  };
  if (touch) { await openNeeds(page); await still(page); } else await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:12"] .h5-ask-detail').waitFor();
  assert.deepEqual((await rowIds(page)).sort((a, b) => a - b), [11, 12, 13, 14, 15, 16, 17, 18]);
  for (const id of [11, 12, 13, 14, 15, 16, 17, 18]) await check(`#h5-needs-sheet .h5-needs-row[data-key="local:${id}"]`, id);
  const command = page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:12"] .h5-ask-detail');
  assert.equal(await command.getAttribute('data-detail'), 'command');
  assert.match(await command.getAttribute('title'), /test-name-pattern/);
  await shot(page, `needs-sheet-asks-${suffix}.png`);
  if (touch) { await page.evaluate(() => { const body = document.querySelector('#h5-needs-body'); body.scrollTop = body.scrollHeight; }); await shot(page, `needs-sheet-asks-end-${suffix}.png`); }
  if (!zh) {
    // Send back asks for the reason first; "It was me" closes the sign-in ("Not me": notMeChecks).
    await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:14"] [data-action="mark-as-done"]').click();
    await page.waitForFunction(() => !document.querySelector('#h5-needs-sheet .h5-needs-row[data-key="local:14"]'));
    assert.deepEqual(patches(calls).at(-1), ['/api/attention/14', { status: 'done' }]);
  }
  await page.evaluate(() => window.H5UI.actions.closeNeeds());
  await page.waitForFunction(() => !window.H5UI.get().needsOpen && !document.querySelector('#h5-needs-sheet .h5-needs-row'));
  await page.evaluate(() => window.H5UI.actions.openAttention());
  const listRow = id => `#h5-attention-sheet .h5-attention-row[data-id="${id}"]`;
  await page.locator(listRow(11)).waitFor();
  await page.waitForTimeout(500);
  for (const id of zh ? [11, 12, 13, 14, 15, 17, 18] : [11, 12, 13, 15, 17, 18]) await check(listRow(id), id);
  assert.equal(await page.locator(`${listRow(16)} .h5-ask`).count(), 0, 'a due reminder stays in To do as before');
  await shot(page, `needs-group-asks-${suffix}.png`);
  await page.evaluate(() => { const body = document.querySelector('#h5-attention-body'); body.scrollTop = body.scrollHeight; });
  await shot(page, `needs-group-asks-end-${suffix}.png`);
  if (!zh && !touch) {
    await page.locator(`${listRow(13)} [data-action="reject"]`).click();
    await page.locator('#h5-attention-reject').waitFor();
    assert.equal(patches(calls).length, 1, 'nothing is sent before the reason');
    await closesWithExit(page, '#h5-attention-reject-cancel', '#h5-attention-reject');
    await page.locator(`${listRow(11)} [data-action="open-session"]`).click();
    await page.waitForFunction(() => window.sockets.some(socket => socket.url.includes('d1')));
  }
  await context.close();
}

// The buttons of an ask that do not change the status at once, the retry of a scheduled task, and "Send back…" without a reason.
async function retryChecks(browser) {
  const sheetRow = id => `#h5-needs-sheet .h5-needs-row[data-key="local:${id}"]`;
  const listRow = id => `#h5-attention-sheet .h5-attention-row[data-id="${id}"]`;
  const retryShot = async (page, selector, name) => { await page.locator(selector).evaluate(node => node.scrollIntoView({ block: 'center' })); await page.waitForTimeout(300); await shot(page, name); };
  const start = async (viewport, touch) => {
    const made = await openPage(browser, { viewport, touch, items: ASK_ITEMS() });
    await made.page.waitForFunction(() => window.H5UI && window.H5UI.get().attention.status === 'ready');
    return made;
  };
  const sheet = async page => {
    await openNeeds(page);
    await still(page);
  };

  // A phone's sheet: "Send now" is the contained button and runs the task; "Later" opens the menu of times; "Show sessions" the restart list.
  let made = await start({ width: 390, height: 844 }, true);
  let { page, calls } = made;
  await sheet(page);
  await retryShot(page, sheetRow(17), 'needs-sheet-retry-390.png');
  const retry = page.locator(`${sheetRow(17)} [data-action="send-now"]`);
  assert.equal(await retry.textContent(), 'Send now');
  assert.ok(await retry.evaluate(node => node.classList.contains('MuiButton-contained')));
  assert.ok(await page.locator(`${sheetRow(17)} [data-action="mark-as-done"]`).evaluate(node => node.classList.contains('MuiButton-text')));
  await retry.tap();
  await page.waitForFunction(() => document.querySelector('.h5-notice')?.textContent.includes('Prompt sent'));
  assert.deepEqual(calls.at(-1), { method: 'POST', path: '/api/attention/17/run-now', body: {} });
  await page.locator(`${sheetRow(16)} [data-action="later"]`).tap();
  await page.locator('.h5-attention-later-choice').first().waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.h5-attention-later-choice').first().waitFor({ state: 'detached' });
  await page.locator(`${sheetRow(18)} [data-action="sessions"]`).tap();
  await page.waitForFunction(() => window.H5UI.get().restartList && window.H5UI.get().restartList.open && !window.H5UI.get().needsOpen);
  await made.context.close();

  // The list: the retry there too; "Send back" with no reason is sent without one and the row leaves Needs you.
  made = await start({ width: 1440, height: 900 }, false);
  ({ page, calls } = made);
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.locator(listRow(17)).waitFor();
  await page.waitForTimeout(500);
  await retryShot(page, listRow(17), 'needs-group-retry-1440.png');
  await page.locator(`${listRow(17)} [data-action="send-now"]`).click();
  await page.waitForFunction(() => document.querySelector('.h5-notice')?.textContent.includes('Prompt sent'));
  assert.equal(calls.at(-1).path, '/api/attention/17/run-now');
  await page.locator(`${listRow(13)} [data-action="reject"]`).click();
  assert.equal(await page.locator('#h5-attention-reject-confirm').isDisabled(), false, 'the reason is optional');
  assert.match(await page.locator('#h5-attention-reject').textContent(), /What should change\? \(optional\)/);
  assert.equal(await page.locator('#h5-attention-reject-reason').evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.querySelector('#h5-attention-sheet .h5-attention-group[data-group="needs_you"] .h5-attention-row[data-id="13"]'));
  assert.deepEqual(patches(calls).at(-1), ['/api/attention/13', { status: 'working', attention_reason: null, activity: { kind: 'note', text: 'Rejected' } }]);
  await made.context.close();
}

// "Not me" of a sign-in check, from the sheet and from the list: a question first (Cancel sends nothing), then one item update and the outcome the
// engine wrote; nothing is opened in Settings. A wrong-codes alert and an engine that is too old get a notice and no request.
async function notMeChecks(browser, { viewport, touch }) {
  const size = touch ? 390 : 1440;
  const items = [
    item(14, 'waiting_user', { title: 'New sign-in from Linux', source: 'access-log' }),
    item(19, 'waiting_user', { title: 'New sign-in from Windows', source: 'access-log' }),
    item(20, 'waiting_user', { title: '5 wrong codes from IP 198.51.100.66 in 10 minutes', source: 'access-log' }),
  ];
  const { context, page, calls } = await openPage(browser, { viewport, touch, items });
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention.status === 'ready');
  const press = locator => (touch ? locator.tap() : locator.click());
  const sheetRow = id => `#h5-needs-sheet .h5-needs-row[data-key="local:${id}"]`;
  const listRow = id => `#h5-attention-sheet .h5-attention-row[data-id="${id}"]`;
  const noSettings = async () => assert.equal(await page.locator('#h5-sec-access-devices').count(), 0, 'Settings is not opened');
  const ask = async (row, id, title, shotName) => {
    await press(page.locator(`${row} [data-action="security"]`));
    const dialog = page.locator('#h5-confirm');
    await dialog.locator('#h5-confirm-title').waitFor();
    assert.equal(await dialog.locator('#h5-confirm-title').textContent(), 'Sign this device out?');
    assert.equal(await dialog.locator('#h5-confirm-body').textContent(), `${title}It must sign in again with a code.`);
    assert.equal(await dialog.locator('#h5-confirm-accept').textContent(), 'Sign out');
    assert.ok(await dialog.locator('#h5-confirm-accept').evaluate(node => node.classList.contains('MuiButton-colorError')));
    await page.waitForTimeout(400);
    if (shotName) await shot(page, shotName);
    const before = patches(calls).length;
    await press(dialog.locator('#h5-confirm-cancel'));
    await dialog.waitFor({ state: 'detached' });
    assert.equal(patches(calls).length, before, 'Cancel sends nothing');
    await press(page.locator(`${row} [data-action="security"]`));
    await press(page.locator('#h5-confirm-accept'));
    await page.waitForFunction(() => [...document.querySelectorAll('.h5-notice')].some(node => node.textContent.includes('Not me: signed out, 2 sessions ended')));
    assert.deepEqual(patches(calls).slice(before), [[`/api/attention/${id}`, { status: 'cancelled', result: 'Not me' }]]);
    await noSettings();
  };
  if (touch) { await openNeeds(page); await still(page); } else await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator(sheetRow(14)).waitFor();
  await ask(sheetRow(14), 14, 'New sign-in from Linux', `not-me-dialog-${size}.png`);
  await press(page.locator(`${sheetRow(20)} [data-action="security"]`));
  await page.waitForFunction(() => [...document.querySelectorAll('.h5-notice')].some(node => node.textContent.includes('No device signed in with those codes')));
  assert.equal(await page.locator('#h5-confirm').count(), 0);
  assert.equal(patches(calls).length, 1, 'nothing is sent for wrong codes');
  await page.evaluate(() => window.H5UI.actions.closeNeeds());
  await page.waitForFunction(() => !document.querySelector('#h5-needs-sheet .h5-needs-row'));
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.locator(listRow(19)).waitFor();
  await page.waitForTimeout(500);
  await ask(listRow(19), 19, 'New sign-in from Windows');

  // An item of a linked engine that does not list `access:not-me`.
  await page.route(`${ORIGIN}/api/remote-servers/9/attention*`, route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ items: [item(21, 'waiting_user', { title: 'New sign-in from Mac', source: 'access-log' })], host: 'K01' }) }));
  await page.evaluate(() => window.H5UI.set({ sources: [{ key: 'local', label: 'This machine', name: 'T01', listed: true, capabilities: null }, { key: 'remote:9', label: 'K01', name: 'K01', listed: true, capabilities: ['attention:remote'] }] }));
  const old = '#h5-attention-sheet .h5-attention-row[data-key="remote:9:21"]';
  await page.locator(old).waitFor();
  await press(page.locator(`${old} [data-action="security"]`));
  await page.waitForFunction(() => [...document.querySelectorAll('.h5-notice')].some(node => node.textContent.includes('Update T-Agent on K01 to sign that device out from here')));
  assert.equal(await page.locator('#h5-confirm').count(), 0);
  assert.equal(patches(calls).length, 2);
  await noSettings();
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await phoneChecks(browser);
    console.log('needs sheet, phone: ok');
    await reducedMotionChecks(browser);
    console.log('needs sheet, reduced motion: ok');
    await wideChecks(browser);
    console.log('needs sheet, wide: ok');
    for (const [viewport, touch] of [[{ width: 1440, height: 900 }, false], [{ width: 390, height: 844 }, true]]) {
      for (const zh of [false, true]) await askChecks(browser, { viewport, touch, zh });
    }
    console.log('needs sheet, one ask of each kind: ok');
    await retryChecks(browser);
    console.log('needs sheet, retry and the other buttons: ok');
    await notMeChecks(browser, { viewport: { width: 1440, height: 900 }, touch: false });
    await notMeChecks(browser, { viewport: { width: 390, height: 844 }, touch: true });
    console.log('needs sheet, "Not me": ok');
  } finally {
    await browser.close();
  }
  const errors = pageErrors.filter(text => !/ResizeObserver loop/.test(text));
  assert.deepEqual(errors, [], 'no page errors');
  console.log('needs sheet browser test passed');
})().catch(error => { console.error(error); process.exit(1); });
