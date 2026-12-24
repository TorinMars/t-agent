// Recent sessions by a pull up from the bottom, the same in a terminal and in a chat ("Swipe up for Recent sessions" in docs/design/session-switcher.md;
// ComposerGestures.jsx, `RECENT_ZONES` of composer-swipe.mjs), in real headless Chromium against a stand-in engine with two chats (the `/chat` routes of
// test-support/claude-chat-fixtures.js) and two plain terminals whose sockets are stand-ins. Touches are sent through CDP.
// - 390x844 English and 320x667 Chinese (touch): no Recent button in the tools row and none in the chat's plus menu; a slow drag up from the tools row,
//   the key row, the draft box and the chat's composer opens the sheet and the sheet follows the finger; a short drag goes back; the sheet is thrown back
//   down; a sideways or downward move, a move from the terminal above the rows, a finger that rested on a key (the key repeats) and a field with a
//   selection open nothing; a swipe from a key presses no key; the one-time tip shows once for both views, also after a reload.
// - 1440x900 (a pointer): the Recent button is in the row, the plus menu has Recent sessions, no gesture and no tip.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const TIP = { false: 'Swipe up for recent sessions', true: '\u4ECE\u5E95\u90E8\u5411\u4E0A\u6ED1\uFF0C\u6253\u5F00\u6700\u8FD1\u4F1A\u8BDD' };

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages('/home/t/self'), info: { ...fx.INFO, cwd: '/home/t/self' }, pageSize: 500 });
  const chats = [['t1', 'Chat one'], ['t2', 'Chat two']].map(([id, title]) => ({ terminal_id: id, title, agent: 'claude', ui: 'chat', session_id: `sess-${id}`, work_dir: '/home/t/self' }));
  const terminals = [...chats, { terminal_id: 's1', title: 'Shell one' }, { terminal_id: 's2', title: 'Shell two' }];
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: '/home/t/self' }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(terminals));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  for (const { terminal_id: id } of chats) chat.mount(app, `/api/tasks/1/terminals/${id}/chat`, express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

const errors = [];
async function openPage(browser, base, { wide = false, zh = false, viewport = { width: 390, height: 844 } } = {}) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 } }
    : { viewport, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  // The terminals' sockets: open at once, and what the page sends is kept (a key press is a send).
  await page.addInitScript(lang => {
    if (lang) localStorage.setItem('ta-lang', 'zh');
    localStorage.setItem('h5-input-block', 'off'); // the rows of the classic bottom bar; the input row over the prompt: scripts/test-h5-input-row-phone-browser.cjs
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
  }, zh);
  await page.goto(`${base}/h5`);
  const cdp = wide ? null : await context.newCDPSession(page);
  return { context, page, cdp, wide, zh, width: viewport.width, height: viewport.height, name: `${wide ? 1440 : viewport.width}${zh ? '-zh' : ''}` };
}
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const shown = page => page.evaluate(() => window.H5UI.get().shownTarget && window.H5UI.get().shownTarget.terminalId);
const open = page => page.evaluate(() => Boolean(window.H5UI.get().switcher));

// Shows one of the sessions (t1, t2: chats; s1, s2: terminals) from the task list, as a person would (that also notes it as a recent session).
async function show({ page, wide }, id) {
  await page.locator('.h5-header').waitFor(WAIT);
  await page.waitForTimeout(400);
  if ((await shown(page)) !== id) {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    const row = page.locator(`#h5-tasks .h5-terminal-row[data-session="${id}"] .h5-terminal-main`).first();
    const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
    await task.waitFor(WAIT);
    if (!wide) await settled(page);
    if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
    await row.waitFor(WAIT);
    await (wide ? row.click() : row.tap());
  }
  await page.waitForFunction(want => window.H5UI.get().shownTarget?.terminalId === want && !document.body.classList.contains('h5-tasks-open'), id, WAIT);
  if (/^t/.test(id)) await page.locator('.h5-chat-answer').first().waitFor(WAIT);
  else await page.locator('#h5-bottom:not([data-chat]) #h5-actions').waitFor(WAIT);
  await settled(page);
}

const touch = (cdp, type, point, timestamp) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y }] : [], ...(timestamp ? { timestamp } : {}) });
const quiet = page => page.waitForFunction(() => !window.H5UI.get().switcher && !document.querySelector('.MuiModal-root:not(.MuiModal-hidden), #h5-switcher'));
// A slow drag, still for a moment before the let-go (no flick).
async function drag({ page, cdp }, from, to, { steps = 12, end = true } = {}) {
  await touch(cdp, 'touchStart', from);
  for (let i = 1; i <= steps; i += 1) {
    await touch(cdp, 'touchMove', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps });
    await page.waitForTimeout(16);
  }
  await page.waitForTimeout(160);
  if (end) await touch(cdp, 'touchEnd');
}
// A quick flick: each event carries its own time, so the page measures the finger's speed ("Three more with the same lesson" in
// docs/design/page-bundles-and-tests.md).
async function flick({ cdp }, from, to, steps = 5) {
  const t0 = Date.now() / 1000;
  const at = index => t0 + (index * 8) / 1000;
  await touch(cdp, 'touchStart', from, at(0));
  const moves = [];
  for (let i = 1; i <= steps; i += 1) moves.push(touch(cdp, 'touchMove', { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, at(i)));
  await Promise.all(moves);
  await touch(cdp, 'touchEnd', null, at(steps + 1));
}
const centre = async (page, selector) => page.locator(selector).first().evaluate(node => { const r = node.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
const up = (point, by) => ({ x: point.x, y: point.y - by });
const sheetBox = page => page.locator('.h5-switcher-sheet').evaluate(node => { const r = node.getBoundingClientRect(); return { top: r.top, height: r.height, bottom: r.bottom }; });
const closeSheet = async page => { await page.evaluate(() => window.H5UI.actions.closeSwitcher()); await quiet(page); };
// The sheet is at rest, fully up.
async function atRest(page) {
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  await page.waitForFunction(() => {
    const sheet = document.querySelector('.h5-switcher-sheet');
    const area = document.getElementById('h5-switcher');
    return sheet && area && Math.abs(sheet.getBoundingClientRect().bottom - area.getBoundingClientRect().bottom) < 1 && sheet.getBoundingClientRect().height > 100;
  }, null, WAIT);
}
const nothing = async (page, what) => { await page.waitForTimeout(350); assert.equal(await open(page), false, `${what} opens nothing`); };

const sentCount = page => page.evaluate(() => window.sockets.reduce((sum, socket) => sum + socket.sent.filter(text => !/"type":"(resize|ping)"/.test(text)).length, 0));
const tipCount = (page, zh) => page.locator('.h5-notice', { hasText: TIP[zh] }).count();

// The slow drag that opens: the sheet follows the finger on the way, then stands on the bottom edge.
async function opens(t, from, what) {
  const { page } = t;
  await drag(t, from, up(from, 100), { end: false });
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  const first = await sheetBox(page);
  const area = await page.locator('#h5-switcher').evaluate(node => node.getBoundingClientRect().bottom);
  assert.ok(Math.abs((area - first.top) - Math.min(100, first.height)) <= 8, `${what} (${t.name}): 100px up, ${area - first.top}px of the sheet shows`);
  await touch(t.cdp, 'touchMove', up(from, 180));
  await page.waitForTimeout(60);
  const second = await sheetBox(page);
  assert.ok(Math.abs((area - second.top) - Math.min(180, second.height)) <= 8, `${what} (${t.name}): 180px up, ${area - second.top}px shows`);
  await touch(t.cdp, 'touchMove', up(from, 380));
  await page.waitForTimeout(160);
  await touch(t.cdp, 'touchEnd');
  await atRest(page);
  assert.equal(await open(page), true, `${what} (${t.name}): a slow drag past the distance opens it`);
  assert.ok(Math.abs((await sheetBox(page)).bottom - t.height) <= 1, `${what} (${t.name}): it stands on the bottom edge`);
  await page.waitForTimeout(400); // the click swallow of the let-go is over
}

async function phone(browser, base, { zh, viewport, chatFirst }) {
  const t = await openPage(browser, base, { zh, viewport });
  const { page } = t;
  const tip = page.locator('.h5-notice', { hasText: TIP[zh] });
  // The tip waits for two recent sessions, and comes in the view that is shown first: `chatFirst` says which.
  await show(t, chatFirst ? 't2' : 's2');
  await show(t, chatFirst ? 't1' : 's1');
  await tip.waitFor({ state: 'visible', timeout: 12000 });
  await shot(page, `tip-${t.name}.png`);
  const box = await page.locator('.h5-notice', { hasText: TIP[zh] }).evaluate(node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right }; });
  assert.ok(box.left >= 0 && box.right <= t.width, `the tip fits the screen (${t.name})`);
  await page.locator('.h5-notice button').first().tap();
  await page.waitForFunction(() => !document.querySelector('.h5-notice'));
  // Not again in the other view, and not after a reload.
  await show(t, chatFirst ? 's1' : 't1');
  await page.waitForTimeout(4000);
  assert.equal(await tipCount(page, zh), 0, `the tip is shown once for both views (${t.name})`);
  await page.reload();
  await show(t, 's2');
  await show(t, 's1');
  await page.waitForTimeout(4000);
  assert.equal(await tipCount(page, zh), 0, `no tip after a reload (${t.name})`);

  // ── A terminal ──
  assert.equal(await page.locator('#h5-cycle').count(), 0, `no Recent button in touch input mode (${t.name})`);
  const tools = await page.locator('#h5-actions > button, #h5-actions > label').evaluateAll(nodes => nodes.filter(node => node.getClientRects().length).map(node => ({ id: node.id, w: node.getBoundingClientRect().width, h: node.getBoundingClientRect().height })));
  assert.equal(tools.length, 6, `six tools (${t.name}): ${JSON.stringify(tools.map(tool => tool.id))}`);
  assert.ok(tools.every(tool => tool.w >= 43.5 && tool.h >= 43.5), `44px tools (${t.name}): ${JSON.stringify(tools)}`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
  await shot(page, `terminal-${t.name}.png`);

  const docs = await centre(page, '#h5-design');
  const esc = await centre(page, '#h5-keys button[data-key="Escape"]');
  const arrow = await centre(page, '#h5-keys button[data-key="ArrowUp"]');
  // From the tools row: the sheet follows the finger; a tool is not pressed by it.
  await opens(t, docs, 'the tools row');
  assert.equal(await page.locator('.h5-switcher-sheet .h5-recent-main').count() >= 2, true, 'the recent sessions are listed');
  assert.equal(await page.evaluate(() => Boolean(window.H5UI.get().design)), false, 'the swipe from Docs did not open Docs');
  await shot(page, `sheet-terminal-${t.name}.png`);
  // A row switches the session.
  await page.locator('.h5-switcher-sheet .h5-recent-main', { hasText: 'Shell two' }).tap();
  await page.waitForFunction(() => window.H5UI.get().shownTarget?.terminalId === 's2' && !window.H5UI.get().switcher, null, WAIT);
  await show(t, 's1');
  // From the key row: it opens, and no key is pressed.
  const before = await sentCount(page);
  await opens(t, esc, 'the key row');
  assert.equal(await sentCount(page), before, `a swipe from a key presses no key (${t.name})`);
  // The sheet is thrown back down: a drag down on it closes it.
  const top = (await sheetBox(page)).top;
  await drag(t, { x: t.width / 2, y: top + 20 }, { x: t.width / 2, y: t.height - 30 });
  await quiet(page);
  assert.equal(await open(page), false, `the sheet is thrown back down (${t.name})`);
  await page.waitForTimeout(400);
  // A short slow drag goes back; a quick flick opens.
  await drag(t, docs, up(docs, 50));
  await quiet(page);
  assert.equal(await open(page), false);
  await flick(t, docs, up(docs, 90));
  await atRest(page);
  await page.waitForTimeout(400);
  await closeSheet(page);

  // Not ours: sideways on the key row (it scrolls), down, and the terminal above the rows.
  await drag(t, esc, { x: esc.x + 120, y: esc.y - 20 });
  await nothing(page, 'a sideways move on the key row');
  await drag(t, esc, { x: esc.x, y: esc.y + 60 });
  await nothing(page, 'a move down');
  const screen = await centre(page, '#h5-terminal');
  await drag(t, screen, up(screen, 250));
  await nothing(page, 'the terminal above the rows');
  // Sideways on the tools row is the drawer's swipe, not Recent.
  await drag(t, { x: docs.x - 60, y: docs.y }, { x: docs.x + 100, y: docs.y - 10 });
  await page.waitForTimeout(350);
  assert.equal(await open(page), false, 'a sideways move on the tools row opens no Recent sheet');
  if (await page.evaluate(() => window.H5UI.get().tasksOpen)) { await page.evaluate(() => window.H5UI.actions.closeTasks()); await page.waitForFunction(() => !document.getElementById('h5-tasks')); }
  await quiet(page);
  // A finger that rests on an arrow holds the key: it repeats, and a later move up opens nothing.
  const held = await sentCount(page);
  await touch(t.cdp, 'touchStart', arrow);
  await page.waitForTimeout(750);
  assert.ok((await sentCount(page)) - held >= 2, `the held arrow repeats (${t.name}): ${(await sentCount(page)) - held}`);
  for (let i = 1; i <= 8; i += 1) { await touch(t.cdp, 'touchMove', up(arrow, i * 20)); await page.waitForTimeout(16); }
  await touch(t.cdp, 'touchEnd');
  await nothing(page, 'a held key');
  const after = await sentCount(page);
  await page.waitForTimeout(300);
  assert.equal(await sentCount(page), after, 'the repeat ended with the touch');
  // A tap on a key still presses it once.
  await page.locator('#h5-keys button[data-key="Escape"]').tap();
  await page.waitForFunction(count => window.sockets.reduce((sum, socket) => sum + socket.sent.filter(text => !/"type":"(resize|ping)"/.test(text)).length, 0) === count + 1, after, WAIT);

  // The draft box: a selection keeps the finger, plain text at its end lets the swipe through.
  await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.focus(); });
  await page.locator('#h5-translate-input').fill('git status');
  await page.locator('#h5-translate').waitFor({ state: 'visible' });
  await settled(page);
  await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.setSelectionRange(0, input.value.length); });
  const draft = await centre(page, '#h5-translate-input');
  await drag(t, draft, up(draft, 300));
  await nothing(page, 'a field with a selection');
  assert.equal(await page.locator('#h5-translate-input').inputValue(), 'git status');
  await page.evaluate(() => { const input = document.getElementById('h5-translate-input'); input.setSelectionRange(input.value.length, input.value.length); });
  await flick(t, draft, up(draft, 90));
  await atRest(page);
  await page.waitForTimeout(400);
  await closeSheet(page);
  await page.locator('#h5-translate-input').fill('');
  await page.evaluate(() => document.activeElement && document.activeElement.blur());

  // ── A chat: the same gesture, and no Recent entry in its plus menu ──
  await show(t, 't1');
  const composer = await centre(page, '#h5-translate-input');
  await shot(page, `chat-${t.name}.png`);
  await opens(t, composer, "the chat's composer");
  await shot(page, `sheet-chat-${t.name}.png`);
  await closeSheet(page);
  await page.locator('#h5-chat-plus').tap();
  await page.locator('#h5-chat-plus-menu:not(.MuiModal-hidden)').waitFor(WAIT);
  assert.equal(await page.locator('#h5-chat-add-recent').count(), 0, `no Recent sessions in the plus menu in touch input mode (${t.name})`);
  await page.keyboard.press('Escape');
  await quiet(page);
  // The header's title still opens the sheet (the way without a gesture).
  await page.locator('#h5-title-switch').tap();
  await atRest(page);
  await closeSheet(page);
  await t.context.close();
}

async function computer(browser, base) {
  const t = await openPage(browser, base, { wide: true });
  const { page } = t;
  await show(t, 's2');
  await show(t, 's1');
  assert.equal(await page.locator('#h5-cycle').count(), 1, 'the Recent button stays with a pointer');
  assert.ok(await page.locator('#h5-cycle').isVisible());
  const cdp = await t.context.newCDPSession(page);
  const at = await centre(page, '#h5-cycle');
  await drag({ page, cdp }, { x: at.x - 60, y: at.y }, { x: at.x - 60, y: at.y - 400 });
  await nothing(page, 'a touch on a computer');
  await page.locator('#h5-cycle').click();
  await atRest(page);
  await closeSheet(page);
  await show(t, 't1');
  await page.locator('#h5-chat-plus').click();
  await page.locator('#h5-chat-plus-menu:not(.MuiModal-hidden)').waitFor(WAIT);
  assert.equal(await page.locator('#h5-chat-add-recent').count(), 1, 'the plus menu keeps Recent sessions with a pointer');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(3000);
  assert.equal((await tipCount(page, false)) + (await tipCount(page, true)), 0, 'no tip on a computer');
  await t.context.close();
}

(async () => {
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    await phone(browser, base, { zh: false, viewport: { width: 390, height: 844 }, chatFirst: false });
    console.log('recent swipe, 390x844 English (the tip in a terminal): ok');
    await phone(browser, base, { zh: true, viewport: { width: 320, height: 667 }, chatFirst: true });
    console.log('recent swipe, 320x667 Chinese (the tip in a chat): ok');
    await computer(browser, base);
    console.log('recent swipe, computer: ok');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
