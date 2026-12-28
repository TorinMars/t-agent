// Resizing in step with the PTY, in Chromium at phone size with mocked sockets (public/js/h5.js `sendResize`, `resized`; "Resizing in step with the PTY" in
// docs/design/terminals.md). Against a server that says `resize_sync` in its history the page asks for a new size and keeps the xterm at the PTY's size until the
// `resized` frame comes; a hidden terminal follows `resized` too and sends nothing; against an older server (no `resize_sync`) the xterm is fitted at once.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const TERMINALS = [1, 2].map(i => ({ terminal_id: `t${i}`, title: `Term ${i}` }));
const pageErrors = [];
const acks = [];

async function openPage(browser, { keepSockets = true, clock = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  if (clock) await page.clock.install();
  await page.addInitScript(keep => {
    // keep: the list holds every socket (to look at them); otherwise only their number, so a closed terminal can be collected.
    window.sockets = keep ? [] : { length: 0, push() { this.length += 1; } };
    window.FakeSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.FakeSocket.OPEN = 1;
    window.FakeSocket.CONNECTING = 0;
    window.WebSocket = window.FakeSocket;
  }, keepSockets);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/tasks/1/terminal/ack' && method === 'POST') { acks.push(route.request().postDataJSON().terminal_id); return json({ success: true }); }
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/1/terminals') return json(TERMINALS);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('.h5-task-item', { hasText: 'Alpha' }).tap();
  return { context, page };
}


const shownId = page => page.evaluate(() => document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId);
const rowsOf = (page, id) => page.evaluate(want => document.querySelector(`.h5-xterm[data-terminal-id="${want}"] .xterm-rows`).children.length, id);
const resizesOf = (page, index) => page.evaluate(i => window.sockets[i].sent.map(item => { try { return JSON.parse(item); } catch { return null; } }).filter(item => item && item.type === 'resize'), index);
// A control frame is binary JSON (the protocol of the page), the history too, so the page knows it speaks to a new server.
const control = (page, index, message) => page.evaluate(([i, text]) => window.sockets[i].emit(new TextEncoder().encode(text).buffer), [index, JSON.stringify(message)]);
async function pick(page, name) {
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: name });
  await row.waitFor();
  await row.click();
  await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
}
const socketReady = (page, n) => page.waitForFunction(count => window.sockets.length === count && window.sockets[count - 1].readyState === 1, n);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // A server that speaks resize_sync.
    const { context, page } = await openPage(browser);
    await pick(page, 'Term 1');
    await socketReady(page, 1);
    await control(page, 0, { type: 'history', data: 'one$ ', cols: 40, rows: 20, resize_sync: true });
    await page.waitForFunction(() => window.sockets[0].sent.some(item => item.includes('"resize"')));
    await page.waitForTimeout(200);
    assert.equal(await rowsOf(page, 't1'), 20, 'the xterm stays at the PTY size after the history');
    let asked = (await resizesOf(page, 0)).at(-1);
    assert.ok(asked.rows !== 20 || asked.cols !== 40, `the page asks for its own size: ${JSON.stringify(asked)}`);
    // The output before the frame is for the old size; the frame resizes the xterm.
    await control(page, 0, { type: 'resized', cols: asked.cols, rows: asked.rows });
    await page.waitForFunction(rows => document.querySelector('.h5-xterm[data-terminal-id="t1"] .xterm-rows').children.length === rows, asked.rows);
    const sentBefore = (await resizesOf(page, 0)).length;
    // The window changes: a new size is asked for, the xterm waits for the answer.
    await page.setViewportSize({ width: 390, height: 600 });
    await page.waitForFunction(count => window.sockets[0].sent.filter(item => item.includes('"resize"')).length > count, sentBefore);
    const again = (await resizesOf(page, 0)).at(-1);
    assert.notEqual(again.rows, asked.rows);
    await page.waitForTimeout(200);
    assert.equal(await rowsOf(page, 't1'), asked.rows, 'the xterm has not moved before the frame');
    const count = (await resizesOf(page, 0)).length;
    await page.waitForTimeout(300);
    assert.equal((await resizesOf(page, 0)).length, count, 'the same size is not asked for again');
    await control(page, 0, { type: 'resized', cols: again.cols, rows: again.rows });
    await page.waitForFunction(rows => document.querySelector('.h5-xterm[data-terminal-id="t1"] .xterm-rows').children.length === rows, again.rows);

    // The terminal is hidden: its xterm follows a frame that was in flight, and the page sends nothing for it.
    await pick(page, 'Term 2');
    await socketReady(page, 2);
    await control(page, 1, { type: 'history', data: 'two$ ', cols: 40, rows: 20, resize_sync: true });
    await page.waitForTimeout(200);
    // With the second session the row of recent sessions takes the bottom of the page ("Recent row" in docs/design/session-switcher.md): the box is
    // smaller, and the new terminal is asked for that size only, not for the full box first.
    await page.locator('#h5-recent-row').waitFor({ state: 'visible' });
    const second = await resizesOf(page, 1);
    assert.equal(second.length, 1, `one size for the terminal the row came up with: ${JSON.stringify(second)}`);
    assert.ok(second[0].cols === again.cols && second[0].rows < again.rows, `the box is lower by the row: ${JSON.stringify(second[0])}`);
    const hiddenSent = (await resizesOf(page, 0)).length;
    await control(page, 0, { type: 'resized', cols: 50, rows: 12 });
    await page.waitForFunction(() => document.querySelector('.h5-xterm[data-terminal-id="t1"] .xterm-rows').children.length === 12);
    assert.equal((await resizesOf(page, 0)).length, hiddenSent, 'a hidden terminal sends no resize');
    // Shown again: the page asks for the size of the box, because the PTY has another one.
    await pick(page, 'Term 1');
    await page.waitForFunction(count => window.sockets[0].sent.filter(item => item.includes('"resize"')).length > count, hiddenSent);
    await page.waitForTimeout(300);
    const later = (await resizesOf(page, 0)).slice(hiddenSent);
    assert.deepEqual(later.map(item => [item.cols, item.rows]), [[second[0].cols, second[0].rows]], 'shown again it asks for the size of the box, once');
    await control(page, 0, { type: 'resized', cols: later[0].cols, rows: later[0].rows });
    await page.waitForFunction(rows => document.querySelector('.h5-xterm[data-terminal-id="t1"] .xterm-rows').children.length === rows, later[0].rows);
    const room = await page.evaluate(() => {
      const box = document.querySelector('.h5-xterm[data-terminal-id="t1"]');
      const screen = box.querySelector('.xterm-screen').getBoundingClientRect();
      return { left: box.getBoundingClientRect().bottom - screen.bottom, row: screen.height / box.querySelector('.xterm-rows').children.length, under: document.getElementById('h5-recent-row').getBoundingClientRect().top - screen.bottom };
    });
    assert.ok(room.left >= -0.5 && room.left < 2 * room.row && room.under >= -0.5, `the rows fill the box above the row: ${JSON.stringify(room)}`);
    assert.equal(await shownId(page), 't1');

    await context.close();

    // An older server: no resize_sync, the xterm is fitted at once and nothing waits.
    const old = await openPage(browser);
    await pick(old.page, 'Term 1');
    await socketReady(old.page, 1);
    await control(old.page, 0, { type: 'history', data: 'one$ ', cols: 40, rows: 20 });
    await old.page.waitForFunction(() => document.querySelector('.h5-xterm[data-terminal-id="t1"] .xterm-rows').children.length !== 20);
    const fitted = (await resizesOf(old.page, 0)).at(-1);
    assert.equal(await rowsOf(old.page, 't1'), fitted.rows, 'fitted at once, as before');
    await old.page.setViewportSize({ width: 390, height: 600 });
    await old.page.waitForFunction(rows => document.querySelector('.h5-xterm[data-terminal-id="t1"] .xterm-rows').children.length !== rows, fitted.rows);
    await old.context.close();
    assert.deepEqual(pageErrors, [], 'no page error');
    console.log('ok');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
