// The Needs you sheet (NeedsSheet.jsx, BarGestures.jsx, BottomSheet.jsx `stops`), in real Chromium with every route mocked. "The Needs you sheet" in
// docs/design/page-attention.md.
// - 390x844 (touch): a swipe up that starts on the bottom bar opens the sheet at its half stop; a swipe that starts on the terminal (it scrolls as before),
//   on the page above the bar, under a dialog or under Settings opens nothing; a drag up on the header goes to full, down goes back to half and a longer
//   drag down closes it; a quick flick on the bar opens it too; the Back button closes it. The header (the count of the Attention badge, "N working" that
//   opens T-Attention), the rows (questions, then reviews; Handled, Confirm, Send back, Open session), the buttons send the same requests as the
//   T-Attention page's, a title opens the task in T-Attention, the empty state, New task, the bar's hidden button for a keyboard, reduced motion.
//   The one-time tip: shown once, then never again (also after a reload).
// - 1440x900: no bar; a click on the red count of the rail's Attention item opens a 400px side sheet with the same list, the item itself opens the page,
//   Cmd or Ctrl+Shift+Y and Escape toggle it, T-Attention's panel and the side sheet take turns.
// H5_SHOT_DIR=<dir> saves screenshots (the half and the full stop, the tip, the empty state, the side sheet).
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
    const one = p.match(/^\/api\/attention\/(\d+)$/);
    if (one && method === 'PATCH') {
      const body = JSON.parse(route.request().postData() || '{}');
      calls.push({ method, path: p, body });
      const found = db.items.find(entry => entry.id === Number(one[1]));
      if (!found) return json({ error: 'NOT_FOUND' }, 404);
      Object.assign(found, body, { updated_at: new Date().toISOString() });
      return json(found);
    }
    if (one && method === 'GET') return json({ item: db.items.find(entry => entry.id === Number(one[1])), events: [] });
    return json({ error: 'not mocked' }, 404);
  });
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
  await page.waitForFunction(() => document.querySelector('#h5-bnav .h5-bnav-item') && window.H5UI.get().attention.status === 'ready');
  await page.waitForFunction(() => document.querySelector('#h5-attention .MuiBadge-badge')?.textContent);
};
const openSession = async (browser, options) => {
  const made = await openPage(browser, options);
  await pickSession(made.page);
  return made;
};
// Nothing is closing or settling: no open modal is left over from the gesture before (a closing sheet stays in the page until its exit ends) and the bar is in place.
const quiet = page => page.waitForFunction(() => {
  const bar = document.getElementById('h5-bnav');
  return bar && Math.round(bar.getBoundingClientRect().bottom) === window.innerHeight && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden), #h5-switcher, dialog[open]');
});
async function touch(cdp, type, point, timestamp) { await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [], ...(timestamp ? { timestamp } : {}) }); }
// One finger from `from` to `to`; `pause`: a still moment before the let-go (a slow drag has no flick).
async function drag(page, cdp, from, to, { steps = 14, pause = 160, end = true, wait = true } = {}) {
  if (wait && from.y >= 788) await quiet(page);
  await touch(cdp, 'touchStart', from);
  for (let i = 1; i <= steps; i += 1) {
    await touch(cdp, 'touchMove', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
    await page.waitForTimeout(16);
  }
  if (pause) await page.waitForTimeout(pause);
  if (end) await touch(cdp, 'touchEnd');
}
// A quick flick: the events are sent one after the other without waiting for each answer, so they reach the page a few milliseconds apart (a finger's speed;
// the awaited moves of `drag` are tens of milliseconds apart and never fast enough for a flick). Each event carries its own time (`FLICK_STEP_MS` apart, from now), so
// the page measures the speed from those times and not from when the browser happened to hand the events over (a few arrive together, with one time, and then
// the speed would be 0 and a flick would be taken for a slow short drag).
const FLICK_STEP_MS = 8;
async function flick(page, cdp, from, to, steps = 5) {
  await quiet(page);
  const t0 = Date.now() / 1000;
  const at = index => t0 + (index * FLICK_STEP_MS) / 1000;
  await touch(cdp, 'touchStart', from, at(0));
  const moves = [];
  for (let i = 1; i <= steps; i += 1) moves.push(touch(cdp, 'touchMove', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, at(i)));
  await Promise.all(moves);
  await touch(cdp, 'touchEnd', null, at(steps + 1));
}
const BAR = { x: 195, y: 844 - 28 };
const closeSheet = async page => { await page.evaluate(() => window.H5UI.actions.closeNeeds()); await page.waitForFunction(() => !window.H5UI.get().needsOpen); await page.waitForFunction(() => !document.querySelector('#h5-needs-sheet [data-sheet-body]')); };

async function phoneChecks(browser) {
  const { context, page, calls, db } = await openSession(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const cdp = await context.newCDPSession(page);
  const bar = await rectOf(page, '#h5-bnav');
  assert.deepEqual([bar.y, bar.h], [844 - 56, 56], 'the 56px bar at the bottom');
  assert.equal(await page.locator('#h5-attention .MuiBadge-badge').textContent(), '5', 'the badge: one question and four reviews');
  assert.equal(await page.locator('#h5-bnav').evaluate(el => getComputedStyle(el).touchAction), 'none', 'the bar never scrolls');

  // A drag up that does not start on the bar: the terminal scrolls as before; the page above the bar opens nothing.
  await drag(page, cdp, { x: 195, y: 500 }, { x: 195, y: 160 });
  await drag(page, cdp, { x: 195, y: bar.y - 12 }, { x: 195, y: 300 });
  await page.waitForTimeout(250);
  assert.equal(await needsOpen(page), false, 'a swipe on the terminal or above the bar opens nothing');
  assert.equal(await page.locator('#h5-needs-sheet').count(), 0, 'the sheet is not drawn');
  // A swipe down or sideways on the bar is the bar\'s own (a tap target), not the sheet\'s.
  await drag(page, cdp, BAR, { x: 195, y: 840 }, { steps: 4 });
  await drag(page, cdp, BAR, { x: 330, y: BAR.y }, { steps: 6 });
  assert.equal(await needsOpen(page), false, 'down and sideways on the bar open nothing');

  // The two gestures of the phone do not collide: a pull down on the header (the search's) never opens the sheet, a swipe up on the bar (the sheet's) never opens the search.
  await drag(page, cdp, { x: 195, y: 40 }, { x: 195, y: 260 });
  await page.waitForTimeout(300);
  assert.equal(await needsOpen(page), false, 'a pull down on the header does not open the sheet');
  if (await page.evaluate(() => Boolean(window.H5UI.get().commandBar))) await page.evaluate(() => window.H5UI.actions.closeCommandBar());
  await page.waitForFunction(() => !window.H5UI.get().commandBar && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)'));
  // A slow swipe up on the bar opens the sheet at its half stop.
  await drag(page, cdp, BAR, { x: 195, y: 380 });
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  await page.locator(BODY).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().commandBar)), false, 'a swipe up on the bar does not open the search');
  // The end event is not stopped: the bar button under the finger is released, no ripple stays pressed.
  await page.waitForFunction(() => !document.querySelector('#h5-bnav .MuiTouchRipple-child'), null, { timeout: 2000 });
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
  assert.deepEqual(await buttonsOf(page, 1), ['handled', 'open-session']);
  assert.deepEqual(await buttonsOf(page, 2), ['confirm', 'reject']);
  // Text buttons at the right end of the meta line, 44px high for a finger.
  const meta = await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:2"]').evaluate(row => {
    const rect = selector => row.querySelector(selector).getBoundingClientRect();
    const buttons = [...row.querySelectorAll('.h5-needs-action')];
    return { right: rect('.h5-needs-actions').right, row: row.getBoundingClientRect().right, caption: rect('.h5-needs-caption'), actions: rect('.h5-needs-actions'), heights: buttons.map(el => el.getBoundingClientRect().height), text: buttons.every(el => el.classList.contains('MuiButton-text')) };
  });
  assert.ok(meta.text, 'text buttons, as on the page');
  assert.ok(meta.heights.every(height => height >= 43.99), `44px: ${meta.heights}`);
  assert.ok(meta.row - meta.right <= 9 && meta.actions.left >= meta.caption.right - 1, 'at the right end of the meta line');
  assert.equal(await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:2"] [data-action="reject"]').textContent(), 'Send back');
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

  // A short slow swipe up does not open it; a quick flick does, at half.
  await drag(page, cdp, BAR, { x: 195, y: BAR.y - 120 });
  await page.waitForTimeout(500);
  assert.equal(await needsOpen(page), false, 'a short slow swipe: the sheet goes back down');
  await page.waitForFunction(() => !document.querySelector('#h5-needs-sheet [data-sheet-body]'));
  await flick(page, cdp, BAR, { x: 195, y: BAR.y - 90 });
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  await page.locator(BODY).waitFor({ state: 'visible' });
  assert.ok(Math.abs((await still(page)) - half) <= 2 && (await stopOf(page)) === 'half', 'a flick opens it at half');
  // The Back button closes it.
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => !window.H5UI.get().needsOpen);
  await page.waitForFunction(() => !document.querySelector('#h5-needs-sheet [data-sheet-body]'));

  // The bar's hidden button: for a keyboard and a screen reader, a chip while it has the focus.
  const hidden = await rectOf(page, '#h5-bnav-needs');
  assert.ok(hidden.w <= 2 && hidden.h <= 2, 'out of sight until it has the focus');
  assert.equal(await page.locator('#h5-bnav-needs').getAttribute('aria-label'), 'Needs you (5)');
  await page.keyboard.press('Tab');
  await page.locator('#h5-bnav-needs').focus();
  await page.keyboard.press('Tab').catch(() => {});
  await page.locator('#h5-bnav-needs').focus();
  assert.ok((await rectOf(page, '#h5-bnav-needs')).h >= 44, 'a 44px chip above the bar while it has the keyboard focus');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  await page.locator(BODY).waitFor({ state: 'visible' });
  await still(page);
  await closeSheet(page);

  // Actions: the same requests as the T-Attention page sends.
  await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator(BODY).waitFor({ state: 'visible' });
  await still(page);
  await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:2"] [data-action="confirm"]').click();
  await page.waitForFunction(() => document.querySelector('#h5-needs-count').textContent === '4');
  await page.locator('#h5-needs-sheet .h5-needs-row[data-key="local:3"] [data-action="reject"]').click();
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
  assert.ok(await page.locator('.h5-notice', { hasText: 'Add a reason' }).count() >= 1 || (await page.locator('text=Add a reason').count()) >= 1, 'the notice offers a reason and Undo');
  // "Add a reason" of that notice opens the reason dialog here, over the sheet, and adds the note.
  await page.locator('.h5-notice button, .h5-notice [role="button"]', { hasText: 'Add a reason' }).first().click();
  await page.locator('#h5-attention-reject-reason').waitFor({ state: 'visible' });
  await page.locator('#h5-attention-reject-reason').fill('Too long');
  await page.locator('#h5-attention-reject-confirm').click();
  await page.waitForFunction(() => !document.getElementById('h5-attention-reject'));
  assert.deepEqual(patches(calls).at(-1)[0], '/api/attention/3');
  assert.equal(await ui(page, 'attention').then(value => value.open), false, 'the page of T-Attention did not open for it');
  await closeSheet(page);

  // The T-Attention page: the same two buttons send the same requests.
  const before = patches(calls).length;
  await page.locator('#h5-attention').tap();
  await page.locator('#h5-attention-sheet .h5-attention-panel').waitFor({ state: 'visible' });
  await page.waitForTimeout(400);
  await page.locator('#h5-attention-sheet .h5-attention-row[data-id="6"] .h5-attention-action[data-action="confirm"]').tap();
  await page.locator('#h5-attention-sheet .h5-attention-row[data-id="7"] .h5-attention-action[data-action="reject"]').tap();
  await page.waitForFunction(count => window.H5UI.get().attention.needs === 0 || count >= 0, before);
  await page.waitForTimeout(300);
  const fromPage = patches(calls).slice(before);
  assert.deepEqual(fromPage.map(entry => entry[0]), ['/api/attention/6', '/api/attention/7']);
  assert.deepEqual(fromPage[0][1], fromSheet[0][1], 'Confirm: the same body on the page and in the sheet');
  assert.deepEqual(fromPage[1][1], fromSheet[1][1], 'Send back is Reject: the same body on the page and in the sheet');
  await page.locator('#h5-attention-close').tap();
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

  // Under a dialog the swipe opens nothing (the dialog's scrim is over the bar); under Settings, where the bar stays usable, it opens nothing either.
  await drag(page, cdp, BAR, { x: 195, y: 380 }, { wait: false });
  await page.waitForTimeout(300);
  assert.equal(await needsOpen(page), false, 'off under a dialog');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !window.H5UI.get().newTaskOpen);
  await page.locator('#h5-bnav-settings').tap();
  await page.waitForFunction(() => window.H5UI.get().settingsOpen);
  await page.waitForTimeout(500);
  await drag(page, cdp, BAR, { x: 195, y: 380 }, { wait: false });
  await page.waitForTimeout(300);
  assert.equal(await needsOpen(page), false, 'off under Settings, a page that is a modal');
  await page.locator('#h5-bnav-sessions').tap();
  await page.waitForFunction(() => !window.H5UI.get().settingsOpen);
  await page.waitForTimeout(400);
  // Open, the sheet is not started again from the bar (a touch under its scrim is not on the bar).
  await page.evaluate(() => window.H5UI.actions.openNeeds());
  await page.locator(BODY).waitFor({ state: 'visible' });
  await still(page);
  await drag(page, cdp, BAR, { x: 195, y: 200 }, { wait: false });
  assert.equal(await needsOpen(page), true, 'still open');
  assert.equal(await stopOf(page), 'half');
  await closeSheet(page);
  assert.ok(db.items.length > 0);
  await context.close();
}

async function reducedMotionChecks(browser) {
  const { context, page } = await openSession(browser, { viewport: { width: 390, height: 844 }, touch: true, reducedMotion: true });
  const cdp = await context.newCDPSession(page);
  await drag(page, cdp, BAR, { x: 195, y: 380 });
  await page.waitForFunction(() => window.H5UI.get().needsOpen);
  await page.locator(BODY).waitFor({ state: 'visible' });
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

async function tipChecks(browser) {
  // The tip: once the first count is there, a capsule says how to open the sheet; it is remembered, so it does not come again (also after a reload).
  // (Not while a dialog or the task drawer is open: the tip waits for a calm moment, so the test opens a session first, as a person would.)
  const { context, page } = await openSession(browser, { viewport: { width: 390, height: 844 }, touch: true });
  const tip = page.locator('.h5-notice', { hasText: 'Swipe up on the bar for what needs you' });
  await tip.waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await page.locator('.h5-notice').count(), 1, 'one capsule');
  await shot(page, 'needs-tip-390.png');
  assert.equal(await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('ta-page-state') || '{}')).includes('h5-needs-tip')), true, 'remembered in the shared page state');
  await page.locator('.h5-notice button', { hasText: 'OK' }).first().click();
  await page.waitForFunction(() => !document.querySelector('.h5-notice'));
  await page.reload();
  await pickSession(page);
  await page.waitForTimeout(3500);
  assert.equal(await page.locator('.h5-notice', { hasText: 'Swipe up on the bar' }).count(), 0, 'not shown again after a reload');
  // On a computer: no tip.
  const wide = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  await wide.page.waitForFunction(() => window.H5UI.get().attention.status === 'ready' && window.H5UI.get().attention.needs > 0);
  await wide.page.waitForTimeout(3500);
  assert.equal(await wide.page.locator('.h5-notice', { hasText: 'Swipe up on the bar' }).count(), 0, 'no tip on a computer');
  await wide.context.close();
  await context.close();
}

async function wideChecks(browser) {
  const { context, page, calls } = await openPage(browser, { viewport: { width: 1440, height: 900 } });
  await page.locator('#h5-columns-nav').waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('#h5-nav-attention-count')?.textContent === '5');
  assert.equal(await page.locator('#h5-bnav').evaluate(el => getComputedStyle(el).display), 'none', 'no bar on the wide layout');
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

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    await phoneChecks(browser);
    console.log('needs sheet, phone: ok');
    await reducedMotionChecks(browser);
    console.log('needs sheet, reduced motion: ok');
    await tipChecks(browser);
    console.log('needs sheet, tip: ok');
    await wideChecks(browser);
    console.log('needs sheet, wide: ok');
  } finally {
    await browser.close();
  }
  const errors = pageErrors.filter(text => !/ResizeObserver loop/.test(text));
  assert.deepEqual(errors, [], 'no page errors');
  console.log('needs sheet browser test passed');
})().catch(error => { console.error(error); process.exit(1); });
