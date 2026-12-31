// What the page shows first, in real Chromium with mocked routes: T-Attention opens over the session of the start (the shared setting "Open at start",
// `h5-open-at-start`; "Which session opens at start" in docs/design/shared-page-state.md), at a computer (1440) and a phone (390) size. Covered: the
// default and "The last session"; the session behind the panel; closing it (it stays closed); a start with a target of its own (every kind of link); a
// reload the page does by itself; a tap before the server answered; the settings row. Naming the key here also turns off the preload's session-view
// start (scripts/test-browser-preload.cjs).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const at = '2026-12-27T08:00:00.000Z';
const ITEMS = [{ id: 3, title: 'Check the build', status: 'waiting_user', notes: '', source: 'user', created_at: at, updated_at: at }];
const TASKS = [{ id: 1, title: 'First', status: 'doing' }, { id: 2, title: 'Second', status: 'doing' }];

async function openPage(browser, wide, { setting = null, query = '', stateDelay = 0 } = {}) {
  const context = await browser.newContext(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const state = { errors: [], puts: [], keys: setting ? { 'h5-open-at-start': setting } : {} };
  page.on('pageerror', error => state.errors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.EventSource = class extends EventTarget { constructor(url) { super(); this.url = url; this.readyState = 0; } close() { this.readyState = 2; } };
    // The session this window showed last: the one the start chooses.
    if (!localStorage.getItem('h5-task:local')) { localStorage.setItem('h5-task:local', '2'); localStorage.setItem('h5-terminal:local:2', 't2'); }
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }).catch(() => {});
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', p)) });
    if (p === '/api/page-state') {
      if (method === 'PUT') { const body = route.request().postDataJSON(); state.puts.push(body); Object.assign(state.keys, body.keys); }
      else if (stateDelay) await new Promise(resolve => setTimeout(resolve, stateDelay));
      return json({ recent: [], keys: state.keys });
    }
    if (p === '/api/remote-servers') return json([]);
    if (p === '/api/tasks' && method === 'GET') return json(TASKS);
    if (p === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (p === '/api/tasks/2/terminals') return json([{ terminal_id: 't1', title: 'Terminal 1' }, { terminal_id: 't2', title: 'Terminal 2' }]);
    if (/\/terminals$/.test(p)) return json([]);
    if (/\/terminal-(activity|subagents)$/.test(p)) return json({});
    if (p === '/api/attention' && method === 'GET') return json({ items: ITEMS, host: 'mac' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5${query}`);
  return { context, page, state, label: `${wide ? 'computer' : 'phone'} ${setting || '(default)'} ${query}` };
}

const isOpen = page => page.evaluate(() => Boolean(window.H5UI.get().attention && window.H5UI.get().attention.open));
const sheet = page => page.locator('#h5-attention-sheet .h5-attention-panel');
const shownSession = page => page.waitForFunction(() => { const s = window.H5UI.get().shownTarget; return s && s.taskId === 2 && s.terminalId === 't2'; }, null, { timeout: 8000 });
// Long enough for a panel to open that should not: the lists are known and the server's state was read.
const settle = async page => { await shownSession(page); await page.waitForTimeout(1000); };

async function byDefault(browser, wide) {
  const { context, page, state, label } = await openPage(browser, wide);
  await sheet(page).waitFor({ state: 'visible', timeout: 8000 });
  await shownSession(page); // the session behind the panel is the chosen one
  if (!wide) assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().tasksOpen)), false, `${label}: the drawer does not lie over it`);
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  await sheet(page).waitFor({ state: 'hidden', timeout: 5000 });
  await page.evaluate(() => window.H5UI.actions.openTasks());
  await page.waitForTimeout(1000);
  assert.equal(await isOpen(page), false, `${label}: closed, it stays closed`);
  await shownSession(page);
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

async function lastSession(browser, wide) {
  const { context, page, state, label } = await openPage(browser, wide, { setting: 'session' });
  await settle(page);
  assert.equal(await isOpen(page), false, `${label}: only the session`);
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

// Every kind of link lib/own-link.js knows. A link to a T-Attention task opens the panel by itself (its own target, with that task selected on the desk).
const LINKS = ['?openTerminal=local:2:t2', '?openTerminal=nonsense', '?map=abc%7Cdef', '?learn=coach', '?proto=pr-abcdefghij', '?mail=1', '?settings=shared-rules', '?settings=service', '?clipboard=1', '?restartList=abc'];
async function linked(browser, wide) {
  for (const query of LINKS) {
    const { context, page, state, label } = await openPage(browser, wide, { query });
    await page.waitForFunction(() => window.H5UI && window.H5UI.get().shownTarget, null, { timeout: 8000 });
    await page.waitForTimeout(1200);
    assert.equal(await isOpen(page), false, `${label}: a start with its own target is left alone`);
    assert.deepEqual(state.errors, [], `${label}: no page errors`);
    await context.close();
  }
  const { context, page, label } = await openPage(browser, wide, { setting: 'session', query: '?openAttention=local:3' });
  await page.locator(wide ? '#h5-desk-pane .h5-desk-task[data-key="local:3"]' : '#h5-desk-page .h5-desk-task[data-key="local:3"]').waitFor({ state: 'visible', timeout: 8000 });
  assert.equal(await isOpen(page), true, `${label}: the link opens its task whatever the setting`);
  await context.close();
}

async function ownReload(browser, wide) {
  const { context, page, state, label } = await openPage(browser, wide);
  await sheet(page).waitFor({ state: 'visible', timeout: 8000 });
  // Reloaded by itself while T-Attention was shown: it is put back.
  await page.evaluate(() => window.TANoteOwnReload());
  await page.reload();
  await sheet(page).waitFor({ state: 'visible', timeout: 8000 });
  // While the session was shown: the session stays.
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  await page.evaluate(() => window.TANoteOwnReload());
  await page.reload();
  await settle(page);
  assert.equal(await isOpen(page), false, `${label}: a reload of the page's own does not move the person to T-Attention`);
  // The person's own reload is a start again.
  await page.reload();
  await sheet(page).waitFor({ state: 'visible', timeout: 8000 });
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

async function tapFirst(browser, wide) {
  const { context, page, label } = await openPage(browser, wide, { stateDelay: 1500 });
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().shownTarget, null, { timeout: 8000 });
  await page.keyboard.press('Shift');
  await page.waitForTimeout(2500);
  assert.equal(await isOpen(page), false, `${label}: nothing opens over what the person is doing`);
  await context.close();
}

async function settingsRow(browser, wide) {
  const { context, page, state, label } = await openPage(browser, wide);
  await sheet(page).waitFor({ state: 'visible', timeout: 8000 });
  await page.evaluate(() => { window.H5UI.actions.closeAttention(); window.H5UI.actions.openSettings('attention-start'); });
  const row = page.locator('#h5-open-at-start');
  await row.waitFor({ state: 'visible', timeout: 8000 });
  assert.equal((await row.innerText()).trim(), 'T-Attention', `${label}: the default is shown`);
  await row.click();
  await page.locator('[role="listbox"] li[data-value="session"]').click();
  await page.waitForFunction(() => document.getElementById('h5-open-at-start').textContent.includes('The last session'));
  await page.waitForTimeout(1500); // sent 800 ms after the change
  assert.equal(state.keys['h5-open-at-start'], 'session', `${label}: the shared state has the choice`);
  await page.reload();
  await settle(page);
  assert.equal(await isOpen(page), false, `${label}: the next start follows it`);
  assert.deepEqual(state.errors, [], `${label}: no page errors`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const wide of [true, false]) {
      await byDefault(browser, wide);
      await lastSession(browser, wide);
      await linked(browser, wide);
      await ownReload(browser, wide);
      await tapFirst(browser, wide);
      await settingsRow(browser, wide);
    }
    console.log('h5 start attention: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
