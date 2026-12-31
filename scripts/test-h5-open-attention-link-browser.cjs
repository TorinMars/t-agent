// The details of a T-Attention task from outside, in real Chromium at computer and phone size with mocked routes and a fake EventSource.
// A click on a task row (or a task's bubble) of the desktop window asks POST /api/attention/widget/open-item; the open page gets `open-item` { key } over
// its T-Attention stream (`/api/attention/stream?tab=1`, scripts/h5-shell/attention-feed.mjs). When no page took it the window opens
// `?openAttention=<key>` (public/js/h5.js), the parameter taken out of the address at once (other parameters stay). On the Desk view the task's row is
// selected (a sub-task: the row that holds it) and no dialog opens, also for a task of a connected service whose list comes later; an edit view left
// open closes unless it holds unsaved input. A task that no desk row holds, the other views and the "Edit" of an "Added" notice open the edit view.
// A task that is not there, or a key that is not one, shows the panel without an edit view and no error.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };

const LOCAL_TASKS = [{ id: 1, title: 'Here', status: 'doing' }];
const at = '2026-11-26T08:00:00.000Z';
const item = (id, title, status = 'working') => ({ id, title, status, notes: '', source: 'claude', created_at: at, updated_at: at });
// Task 5 waits for the person, so a computer's desk selects it by itself; 6 is a sub-task of 3; 9 is the steward's own task, which no desk row holds.
const LOCAL_ITEMS = [item(3, 'Local task'), item(5, 'Other local task', 'waiting_user'), { ...item(6, 'Sub task'), parent_id: 3 }, { ...item(9, 'Steward listener'), context: { steward: true } }];
const REMOTE_ITEMS = [item(4, 'Remote task')];

async function openPage(browser, wide, query, view = null) {
  const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const state = { errors: [] };
  page.on('pageerror', error => state.errors.push(error.message));
  if (view) await page.addInitScript(value => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', value); }, view);
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.streams = [];
    window.EventSource = class extends EventTarget {
      constructor(url) { super(); this.url = url; this.readyState = 0; window.streams.push(this); setTimeout(() => { if (this.readyState !== 2) { this.readyState = 1; this.dispatchEvent(new Event('open')); } }, 0); }
      close() { this.readyState = 2; }
    };
    window.push = (event, data) => {
      const stream = window.streams.filter(s => s.readyState === 1 && s.url === '/api/attention/stream?tab=1&copies=1').at(-1);
      if (!stream) return false;
      stream.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(data) }));
      return true;
    };
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/remote-servers') return json([{ id: 7, name: 'Laptop', status: 'online' }]);
    if (p === '/api/remote-servers/7/info') return json({ capabilities: ['terminal:control', 'attention:remote'] });
    if (p === '/api/tasks' && method === 'GET') return json(LOCAL_TASKS);
    if (p === '/api/remote-servers/7/tasks' && method === 'GET') return json([]);
    if (/^\/api(\/remote-servers\/7)?\/task-groups$/.test(p)) return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (/\/tasks\/\d+\/terminals$/.test(p)) return json([]);
    if (/\/terminal-activity$/.test(p)) return json({});
    if (/\/terminal-subagents$/.test(p)) return json({});
    if (p === '/api/attention' && method === 'GET') return json({ items: LOCAL_ITEMS, host: 'mac' });
    // The connected service's list answers later than this machine's: the edit view waits for it.
    if (p === '/api/remote-servers/7/attention' && method === 'GET') { await new Promise(resolve => setTimeout(resolve, 300)); return json({ items: REMOTE_ITEMS, host: 'laptop' }); }
    if (/^\/api(\/remote-servers\/7)?\/attention$/.test(p) && method === 'POST') return json(item(20, 'Added here', 'todo'), 201);
    if (p === '/api/attention/updates') return json({ updates: [], unread: 0, total: 0 });
    if (p === '/api/attention/stream/seen' && method === 'POST') return json({ ok: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5${query}`);
  return { context, page, state, label: `${wide ? 'computer' : 'phone'} ${view || 'desk'} ${query || '(no link)'}` };
}

const sheet = page => page.locator('#h5-attention-sheet .h5-attention-panel');
const editName = page => page.locator('#h5-attention-edit #h5-attention-edit-name');

async function followed(browser, wide, view, { query, title, rest }) {
  const { context, page, state, label } = await openPage(browser, wide, query, view);
  await editName(page).waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await editName(page).inputValue(), title, `${label}: the edit view of that task`);
  assert.equal(await sheet(page).isVisible(), true, `${label}: the T-Attention panel is shown`);
  assert.equal(await page.evaluate(() => location.search), rest, `${label}: the link is taken out of the address`);
  // Closing the edit view leaves the panel; it does not come back by itself.
  await page.locator('#h5-attention-edit-close').click();
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForTimeout(400);
  assert.equal(await page.locator('#h5-attention-edit').count(), 0, `${label}: the edit view stays closed`);
  await page.reload();
  await page.waitForTimeout(800);
  assert.equal(await page.locator('#h5-attention-edit').count(), 0, `${label}: a reload does not open it again`);
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

async function notThere(browser, wide, query) {
  const { context, page, state, label } = await openPage(browser, wide, query);
  await sheet(page).waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(1000);
  assert.equal(await page.locator('#h5-attention-edit').count(), 0, `${label}: no edit view`);
  assert.equal(await page.evaluate(() => location.search), '', `${label}: the link is taken out of the address`);
  assert.equal(await page.evaluate(() => (window.H5UI && window.H5UI.get ? (window.H5UI.get().attention || {}).focus : null) ?? null), null, `${label}: nothing waits to open later`);
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

// A page loaded as usual is told by its stream to show a task's details: in the List view the panel opens with the edit view, without a reload.
async function pushed(browser, wide, view) {
  const { context, page, state, label } = await openPage(browser, wide, '', view);
  const pushedLabel = `${label} pushed`;
  await page.waitForFunction(() => window.streams.some(s => s.readyState === 1 && s.url === '/api/attention/stream?tab=1&copies=1'), null, { timeout: 8000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => { window.notReloaded = true; });
  assert.equal(await page.evaluate(() => window.push('open-item', { key: 'local:5' })), true);
  await editName(page).waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await editName(page).inputValue(), 'Other local task', `${pushedLabel}: the edit view of that task`);
  await page.locator('#h5-attention-edit-close').click();
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', timeout: 5000 });
  await page.evaluate(() => window.push('open-item', { key: 'remote:7:4' }));
  await editName(page).waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await editName(page).inputValue(), 'Remote task', `${pushedLabel}: a task of the connected service`);
  await page.locator('#h5-attention-edit-close').click();
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', timeout: 5000 });
  await page.evaluate(() => window.push('open-item', { key: 'local:99' }));
  await page.waitForTimeout(800);
  assert.equal(await page.locator('#h5-attention-edit').count(), 0, `${pushedLabel}: a task that is not there opens no edit view`);
  assert.equal(await sheet(page).isVisible(), true, `${pushedLabel}: the panel stays shown`);
  assert.equal(await page.evaluate(() => window.notReloaded === true && location.search === ''), true, `${pushedLabel}: no reload, no link in the address`);
  assert.deepEqual(state.errors, [], `${pushedLabel}: no page errors`);
  await context.close();
}

// The task is shown on the desk: on a computer its row is selected and its pane drawn, on a phone its sub-page is open.
async function shownOnDesk(page, wide, key, title, label) {
  await page.locator(wide ? `#h5-desk-pane .h5-desk-task[data-key="${key}"]` : `#h5-desk-page .h5-desk-task[data-key="${key}"]`).waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(500); // the lists and the desk's own choice have settled
  if (wide) assert.equal(await page.locator('.h5-desk-row[data-selected="true"]').getAttribute('data-key'), key, `${label}: the row of the task is selected`);
  else assert.equal(await page.locator('#h5-desk-page-title').textContent(), title, `${label}: the sub-page of the task`);
}

async function deskFollowed(browser, wide, { query, key, title, rest = '' }) {
  const { context, page, state, label } = await openPage(browser, wide, query);
  await shownOnDesk(page, wide, key, title, label);
  assert.equal(await page.locator('#h5-attention-edit').count(), 0, `${label}: no dialog`);
  assert.equal(await page.evaluate(() => location.search), rest, `${label}: the link is taken out of the address`);
  assert.equal(await page.evaluate(() => (window.H5UI.get().attention || {}).focus ?? null), null, `${label}: nothing waits any more`);
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

// The stream's event on the desk, an edit view left open (without and with unsaved input), a task no desk row holds and, on a computer, the "Edit" of an
// "Added" notice.
async function deskPushed(browser, wide) {
  const { context, page, state, label } = await openPage(browser, wide, '');
  await page.waitForFunction(() => window.streams.some(s => s.readyState === 1 && s.url === '/api/attention/stream?tab=1&copies=1'), null, { timeout: 8000 });
  await page.waitForTimeout(500);
  const push = key => page.evaluate(value => window.push('open-item', { key: value }), key);
  const edit = key => page.evaluate(value => window.H5UI.actions.openAttention({ item: value, edit: true }), key);
  await push('local:3');
  await shownOnDesk(page, wide, 'local:3', 'Local task', `${label} pushed`);
  assert.equal(await page.locator('#h5-attention-edit').count(), 0, `${label}: no dialog`);

  await edit('local:5');
  await editName(page).waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await editName(page).inputValue(), 'Other local task', `${label}: \`edit\` opens the edit view on the desk`);
  await push('remote:7:4');
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', timeout: 8000 });
  await shownOnDesk(page, wide, 'remote:7:4', 'Remote task', `${label}: an edit view left open`);

  await edit('local:5');
  await editName(page).fill('Changed, not saved');
  await push('local:3');
  await page.waitForTimeout(800);
  assert.equal(await editName(page).inputValue(), 'Changed, not saved', `${label}: unsaved input is kept`);
  await page.locator('#h5-attention-edit-close').click();
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', timeout: 8000 });
  await shownOnDesk(page, wide, 'local:3', 'Local task', `${label}: selected behind the kept edit view`);

  await push('local:9');
  await editName(page).waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await editName(page).inputValue(), 'Steward listener', `${label}: a task no desk row holds has its edit view`);
  await page.locator('#h5-attention-edit-close').click();
  await page.locator('#h5-attention-edit').waitFor({ state: 'detached', timeout: 8000 });

  if (wide) {
    await page.locator('#h5-desk-capture-input').fill('Added here');
    await page.locator('#h5-desk-capture-input').press('Enter');
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await editName(page).waitFor({ state: 'visible', timeout: 8000 });
    assert.equal(await editName(page).inputValue(), 'Added here', `${label}: "Edit" of the notice opens the edit view`);
  }
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

// The calendar and the updates view keep the edit view, and the person's choice of view stays.
async function otherView(browser, wide, view) {
  const { context, page, state, label } = await openPage(browser, wide, '?openAttention=local:3', view);
  await editName(page).waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await editName(page).inputValue(), 'Local task', `${label}: the edit view`);
  assert.equal(await page.evaluate(() => localStorage.getItem('h5-attention-view')), view, `${label}: the stored view is not changed`);
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const wide of [true, false]) {
      await deskFollowed(browser, wide, { query: '?openAttention=local:3', key: 'local:3', title: 'Local task' });
      await deskFollowed(browser, wide, { query: '?keep=1&openAttention=remote:7:4', key: 'remote:7:4', title: 'Remote task', rest: '?keep=1' });
      await deskFollowed(browser, wide, { query: '?openAttention=local:6', key: 'local:3', title: 'Local task' }); // a sub-task: the row that holds it
      await deskPushed(browser, wide);
      await followed(browser, wide, 'all', { query: '?openAttention=local:3', title: 'Local task', rest: '' });
      await followed(browser, wide, 'all', { query: '?keep=1&openAttention=remote:7:4', title: 'Remote task', rest: '?keep=1' });
      for (const view of ['calendar', 'updates']) await otherView(browser, wide, view);
      for (const query of ['?openAttention=local:99', '?openAttention=nonsense']) await notThere(browser, wide, query);
      await pushed(browser, wide, 'all');
    }
    console.log('h5 open attention link: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
