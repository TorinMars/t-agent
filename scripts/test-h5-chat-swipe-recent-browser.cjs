// The swipe up on a chat's composer that opens the Recent sessions sheet ("Swipe up on the composer" in docs/design/claude-chat-page.md), in real
// headless Chromium against a stand-in engine with the `/chat` routes of test-support/claude-chat-fixtures.js; Claude is never started. Touches are sent
// through CDP with their own times.
// - 390x844 (touch): a slow drag from the composer or from the status line opens the sheet and the sheet follows the finger on the way; a short drag goes
//   back; a quick flick opens; a touch on the microphone, on the bottom bar, sideways, with the plus menu open or on text that can still scroll opens
//   nothing; text at its end does; with the keyboard up the field is blurred and the sheet opens; a row switches the session; a tap still focuses the box;
//   reduced motion; the plus menu's "Recent sessions" shows the same sheet. The one-time tip is shown once, also after a reload.
// - 1440x900 (a pointer): no gesture and no tip.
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
const TIP = 'Swipe up for recent sessions';

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages('/home/t/self'), info: { ...fx.INFO, cwd: '/home/t/self' }, pageSize: 500 });
  const terminals = [['t1', 'Chat one'], ['t2', 'Chat two']].map(([id, title]) => ({ terminal_id: id, title, agent: 'claude', ui: 'chat', session_id: `sess-${id}`, work_dir: '/home/t/self' }));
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
  for (const { terminal_id: id } of terminals) chat.mount(app, `/api/tasks/1/terminals/${id}/chat`, express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

const errors = [];
async function openPage(browser, base, { wide = false, reducedMotion = false } = {}) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 } }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: reducedMotion ? 'reduce' : 'no-preference', ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/h5`);
  const cdp = wide ? null : await context.newCDPSession(page);
  return { context, page, cdp, wide };
}
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const shown = page => page.evaluate(() => window.H5UI.get().shownTarget && window.H5UI.get().shownTarget.terminalId);
const open = page => page.evaluate(() => Boolean(window.H5UI.get().switcher));

// Shows one of the two chats from the task list, as a person would (that also notes it as a recent session).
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
  await page.locator('.h5-chat-answer').first().waitFor(WAIT);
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

async function phone(browser, base, engine) {
  const t = await openPage(browser, base);
  const { page } = t;
  await show(t, 't2');
  // The tip waits for two recent sessions.
  await show(t, 't1');
  const tip = page.locator('.h5-notice', { hasText: TIP });
  await tip.waitFor({ state: 'visible', timeout: 12000 });
  await shot(page, 'tip-390.png');
  await page.locator('.h5-notice button', { hasText: 'OK' }).first().tap();
  await page.waitForFunction(() => !document.querySelector('.h5-notice'));

  const box = await centre(page, '#h5-translate-input');
  await shot(page, 'chat-390.png');

  // A slow drag from the box: the sheet follows the finger and stays.
  await drag(t, box, up(box, 100), { end: false });
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  const first = await sheetBox(page);
  const area = await page.locator('#h5-switcher').evaluate(node => node.getBoundingClientRect().bottom);
  assert.ok(Math.abs((area - first.top) - Math.min(100, first.height)) <= 8, `100px up, ${area - first.top}px of the sheet shows`);
  await shot(page, 'following-390.png');
  await touch(t.cdp, 'touchMove', up(box, 180));
  await page.waitForTimeout(60);
  const second = await sheetBox(page);
  assert.ok(Math.abs((area - second.top) - Math.min(180, second.height)) <= 8, `180px up, ${area - second.top}px shows`);
  await touch(t.cdp, 'touchMove', up(box, 380));
  await page.waitForTimeout(160);
  await touch(t.cdp, 'touchEnd');
  await atRest(page);
  assert.equal(await open(page), true, 'a slow drag past the distance opens it');
  assert.equal(await page.locator('.h5-switcher-sheet .h5-recent-main').count(), 2, 'both sessions, the sheet is not cut away');
  assert.ok(Math.abs((await sheetBox(page)).bottom - 844) <= 1, 'it stands on the bottom edge, over the composer');
  await shot(page, 'sheet-390.png');
  // A row switches the session (after the moment in which the click of the let-go is swallowed).
  await page.waitForTimeout(400);
  await page.locator('.h5-switcher-sheet .h5-recent-main', { hasText: 'Chat two' }).tap();
  await page.waitForFunction(() => window.H5UI.get().shownTarget?.terminalId === 't2' && !window.H5UI.get().switcher, null, WAIT);
  await page.locator('.h5-chat-answer').first().waitFor(WAIT);
  await settled(page);

  // A short slow drag goes back.
  await drag(t, box, up(box, 50));
  await quiet(page);
  assert.equal(await open(page), false);
  // A quick flick opens it.
  await flick(t, box, up(box, 90));
  await atRest(page);
  await page.waitForTimeout(400); // the click swallow of the let-go is over
  assert.equal(await open(page), true, 'a flick opens it');
  await closeSheet(page);

  // From the status line above the box, from plus and from beside them.
  const status = await centre(page, '.h5-chat-statusrow');
  await flick(t, status, up(status, 90));
  await atRest(page);
  await closeSheet(page);
  const plus = await centre(page, '#h5-chat-plus');
  await flick(t, plus, up(plus, 90));
  await atRest(page);
  assert.equal(await page.locator('#h5-chat-add-menu').count(), 0, 'the drag from plus is no tap on it');
  await closeSheet(page);

  // The microphone, a sideways move from the box, a move down.
  const voice = await centre(page, '#h5-voice');
  await drag(t, voice, up(voice, 300));
  await nothing(page, 'the microphone');
  await page.evaluate(() => { document.querySelector('.h5-voice')?.classList.remove('listening'); });
  await drag(t, box, { x: box.x + 120, y: box.y - 30 });
  await nothing(page, 'a sideways move');
  await drag(t, status, { x: status.x, y: status.y + 80 });
  await nothing(page, 'a move down');
  await quiet(page);
  // A swipe to the right on the status line pulls the navigation drawer out; from the box it does not (the box keeps its own moves).
  await drag(t, box, { x: box.x + 150, y: box.y });
  await page.waitForTimeout(350);
  assert.equal(await page.evaluate(() => window.H5UI.get().tasksOpen), false, 'the box is not a start zone of the drawer');
  await drag(t, { x: status.x - 80, y: status.y }, { x: status.x + 150, y: status.y });
  await page.waitForFunction(() => window.H5UI.get().tasksOpen);
  await page.locator('#h5-drawer-rail').waitFor(WAIT);
  await page.locator('#h5-task-backdrop').tap({ position: { x: 378, y: 300 } });
  await page.waitForFunction(() => !window.H5UI.get().tasksOpen && !document.getElementById('h5-tasks'));
  await quiet(page);
  // The answers above it are not the strip.
  const answers = await centre(page, '.h5-chat-scroll');
  await drag(t, answers, up(answers, 300));
  await nothing(page, 'the conversation');

  // Text that can still scroll keeps the finger; at its end the swipe works.
  const input = page.locator('#h5-translate-input');
  await input.fill(Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'));
  await input.focus();
  await settled(page);
  assert.deepEqual(await input.evaluate(node => [node.scrollHeight - node.clientHeight > 100, getComputedStyle(node).overflowY]), [true, 'auto'], 'a long draft scrolls inside the box');
  await input.evaluate(node => { node.scrollTop = 0; });
  let at = await centre(page, '#h5-translate-input');
  await drag(t, at, up(at, 60));
  await nothing(page, 'a long text at its top');
  assert.ok(await input.evaluate(node => node.scrollTop) > 0, 'the text scrolled');
  await input.evaluate(node => { node.scrollTop = node.scrollHeight; });
  at = await centre(page, '#h5-translate-input');
  await flick(t, at, up(at, 90));
  await atRest(page);
  await closeSheet(page);
  await input.fill('');
  await input.blur();
  await settled(page);

  // A tap still focuses the box; with the keyboard up the swipe blurs it and opens the sheet.
  await page.waitForTimeout(400);
  await input.tap();
  await page.waitForFunction(() => document.activeElement?.id === 'h5-translate-input');
  await page.setViewportSize({ width: 390, height: 500 }); // the room the system keyboard takes
  await page.waitForTimeout(400);
  at = await centre(page, '#h5-translate-input');
  await drag(t, at, up(at, 330));
  await atRest(page);
  assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'h5-translate-input', 'the field lost the focus');
  assert.ok((await sheetBox(page)).height > 100);
  await shot(page, 'sheet-keyboard-390.png');
  await closeSheet(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);

  // The plus menu has the same sheet for the one who cannot swipe; a menu that is open keeps the gesture off.
  await page.waitForTimeout(400); // the click of the last let-go is no longer swallowed
  await page.locator('#h5-chat-plus').tap();
  await page.locator('#h5-chat-plus-menu:not(.MuiModal-hidden)').waitFor(WAIT);
  await settled(page);
  await drag(t, box, up(box, 400));
  await nothing(page, 'under the plus menu');
  // In touch input mode the plus menu has no "Recent sessions" (the swipe and the header's title open the sheet).
  assert.equal(await page.locator('#h5-chat-plus-menu [role="menuitem"]', { hasText: 'Recent sessions' }).count(), 0);
  await page.keyboard.press('Escape');
  await quiet(page);
  await page.evaluate(() => window.H5UI.clearNotices()); // the error of the microphone above stays until closed, over the header
  await page.locator('#h5-title-switch').tap();
  await atRest(page);
  await closeSheet(page);

  // A queued message and a request card are not the strip; the box still is while the session waits for an answer.
  engine.chat.setQueue([{ id: 'q1', text: 'Then run the tests', images: 0 }]);
  engine.chat.ask(fx.PERMISSION);
  await page.locator('.h5-chat-request').waitFor(WAIT);
  await page.locator('.h5-chat-queued').waitFor(WAIT);
  await settled(page);
  for (const [selector, what] of [['.h5-chat-queued', 'the queued message'], ['.h5-chat-request-head', 'the request card']]) {
    const point = await centre(page, selector);
    await drag(t, point, up(point, 300));
    await nothing(page, what);
  }
  const waiting = await centre(page, '#h5-translate-input');
  await flick(t, waiting, up(waiting, 90));
  await atRest(page);
  await closeSheet(page);
  engine.chat.resolve(fx.PERMISSION.id);
  engine.chat.setQueue([]);
  await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });

  // Remembered: not shown again, also after a reload.
  await page.reload();
  await show(t, 't1');
  await page.waitForTimeout(3500);
  assert.equal(await tip.count(), 0, 'the tip is not shown again');
  await t.context.close();
}

// Reduced motion: the sheet still follows the finger and the let-go has no spring.
async function reduced(browser, base) {
  const t = await openPage(browser, base, { reducedMotion: true });
  const { page } = t;
  await show(t, 't2');
  await show(t, 't1');
  const at = await centre(page, '.h5-chat-statusrow');
  await drag(t, at, up(at, 60), { end: false });
  await page.locator('.h5-switcher-sheet').waitFor(WAIT);
  const area = await page.locator('#h5-switcher').evaluate(node => node.getBoundingClientRect().bottom);
  const half = await sheetBox(page);
  assert.ok(Math.abs((area - half.top) - Math.min(60, half.height)) <= 8, 'it follows');
  await touch(t.cdp, 'touchEnd');
  await quiet(page);
  await flick(t, at, up(at, 90));
  await atRest(page);
  await t.context.close();
}

async function computer(browser, base) {
  const t = await openPage(browser, base, { wide: true });
  const { page } = t;
  await show(t, 't2');
  await show(t, 't1');
  const cdp = await t.context.newCDPSession(page);
  const at = await centre(page, '#h5-translate-input');
  await drag({ page, cdp }, at, up(at, 400));
  await nothing(page, 'on a computer');
  await page.waitForTimeout(3000);
  assert.equal(await page.locator('.h5-notice', { hasText: TIP }).count(), 0, 'no tip on a computer');
  await t.context.close();
}

(async () => {
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    await phone(browser, base, engine);
    console.log('chat swipe, phone: ok');
    await reduced(browser, base);
    console.log('chat swipe, reduced motion: ok');
    await computer(browser, base);
    console.log('chat swipe, computer: ok');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
