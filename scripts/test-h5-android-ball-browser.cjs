// The page side of the Android app's floating ball ("The page side" in docs/design/android-floating-ball.md; scripts/h5-shell/MouseBall.jsx and
// mouse-ball-model.mjs) in real headless Chromium at 390 x 844 with touch, driven by real CDP touches, with the app played by the test: a
// `window.tagentBall` listener that keeps what the page posts, and the app's calls `window.TAMouse.receive(...)` made as FloatBallHub.kt makes them.
// Checked: the page tells the app 'terminal' when a terminal is shown and 'none' when it goes; the mouse handle stays hidden until the app answers,
// shows with the ball off, hides with the ball on (and tells tagentGesture 'none'); the Mouse form makes the terminal a trackpad (the cursor in the
// middle of the visible cells, a one-finger drag moves it 1:1 when slow and faster when quick, the terminal neither scrolls nor selects nor opens the
// copy view under the finger, a second finger does nothing); the app's button: a click selects nothing and clears an old selection, down + drag +
// up selects in the page and copies at the lift of the trackpad finger (and at once when no finger is down); with SGR drag tracking the button goes to
// the program (press, motions, release, a click as press + release at the cursor's cell); the Wheel form's scroll message scrolls the normal buffer
// by whole lines with the fraction carried and sends wheel reports in the alternate buffer; malformed messages are refused; the Normal form and the
// ball off end the trackpad; a covered terminal reports 'none'; and in a plain browser (no tagentBall) there is no window.TAMouse and the handle is as
// always. The server is mocked (no data folder).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };

async function openPage(browser, { app = true } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(app => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    if (app) {
      // The Android app's listeners (WebView puts them on the window by name); every message is kept.
      window.__gesture = [];
      window.tagentGesture = { postMessage: value => window.__gesture.push(value) };
      window.__ball = [];
      window.tagentBall = { postMessage: value => window.__ball.push(value) };
    }
    window.copied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: text => { window.copied.push(text); return Promise.resolve(); },
      readText: () => Promise.resolve(window.copied.at(-1) || ''),
    } });
  }, app);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) {
      return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    }
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity' || url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1' }]);
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  return { context, page, errors };
}
async function openTerminal(page) {
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
  await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).tap();
  await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
}

const ROW1 = 'alpha bravo charlie delta echo';
const ROW2 = 'foxtrot golf hotel india juliet';

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const { context, page, errors } = await openPage(browser);
    await openTerminal(page);
    const cdp = await context.newCDPSession(page);
    const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
    const frames = (n = 2) => page.evaluate(n => new Promise(done => { const step = k => (k ? requestAnimationFrame(() => step(k - 1)) : done()); step(n); }), n);
    const emit = async data => { await page.evaluate(data => window.sockets.at(-1).emit(data), data); await frames(); };
    const receive = message => page.evaluate(message => window.TAMouse.receive(message), message);
    const state = () => page.evaluate(() => window.TAMouse.state());
    const handleShown = () => page.evaluate(() => { const h = document.getElementById('h5-mouse-handle'); return Boolean(h) && getComputedStyle(h).display !== 'none'; });
    const ballSays = () => page.evaluate(() => window.__ball.slice());
    const grid = () => page.evaluate(() => {
      const el = document.querySelector('.h5-xterm:not([hidden])');
      const screen = el.querySelector('.xterm-screen').getBoundingClientRect();
      const rows = el.querySelectorAll('.xterm-rows > div').length;
      const cols = window.H5UI.get().terminalWidth.current;
      return { left: screen.left, top: screen.top, cw: screen.width / cols, ch: screen.height / rows, cols, rows };
    });
    const scrollTop = () => page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop);
    const selectedRows = () => page.evaluate(() => document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-selection div').length);
    const overlay = () => page.evaluate(() => {
      const o = document.querySelector('.h5-mouse-ball-overlay');
      return { state: o.dataset.state, display: getComputedStyle(o).display, line: getComputedStyle(o.querySelector('.h5-mouse-ball-line')).opacity, color: getComputedStyle(o).color };
    });

    // ── The page tells the app about the terminal; the handle waits for the app's answer ──
    await page.waitForFunction(() => window.__ball.includes('terminal'), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => typeof window.TAMouse.receive), 'function', 'window.TAMouse exists inside the app');
    assert.equal(await handleShown(), false, 'the handle waits for the app to say whether its ball is on');
    assert.deepEqual(await ballSays(), ['terminal'], 'the page said once that a terminal is shown');
    assert.equal(await receive({ type: 'state', on: false, form: 'normal' }), true);
    await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-mouse-handle')).display !== 'none', null, { timeout: 3000 });
    assert.notEqual((await page.evaluate(() => window.__gesture.at(-1))), 'none', 'the handle reported its place to the app');
    // The ball on: the handle hides and gives its place back to the system's edge swipe.
    await receive({ type: 'state', on: true, form: 'normal' });
    await frames();
    assert.equal(await handleShown(), false, 'the handle is hidden while the floating ball is on');
    assert.equal(await page.evaluate(() => window.__gesture.at(-1)), 'none');
    assert.deepEqual(await state(), { on: true, form: 'normal', pad: false, cursor: null });
    // Malformed messages do nothing.
    for (const bad of [null, 'state', { type: 'eval', code: 'x' }, { type: 'state', on: 1, form: 'mouse' }, { type: 'button', action: 'right' }, { type: 'scroll', dp: 'NaN' }]) {
      assert.equal(await receive(bad), false, `refused: ${JSON.stringify(bad)}`);
    }
    assert.equal((await state()).pad, false);

    // ── Text, then the Mouse form: the terminal is a trackpad ──
    await emit(`\x1b[2J\x1b[H${ROW1}\r\n${ROW2}\r\n`);
    await receive({ type: 'state', on: true, form: 'mouse' });
    await frames();
    let s = await state();
    assert.equal(s.pad, true, 'the Mouse form makes the terminal a trackpad');
    const g = await grid();
    const box = await page.evaluate(() => { const r = document.getElementById('h5-terminal').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
    assert.ok(Math.abs(s.cursor.x - (box.left + Math.min(box.right, g.left + g.cw * g.cols)) / 2) < g.cw + 2, `the cursor starts in the middle (${s.cursor.x})`);
    let o = await overlay();
    assert.equal(o.state, 'pad');
    assert.equal(o.display, 'block', 'the cursor is drawn');
    assert.equal(o.line, '0', 'no dashed line: there is no ball on the page');

    // A slow one-finger drag moves the cursor by the finger's travel; the terminal does not scroll, select or open the copy view.
    const top0 = await scrollTop();
    const finger = { x: 200, y: 600 };
    await touch('touchStart', [{ ...finger, id: 1 }]);
    // Moves the cursor to (x, y) with slow steps (at most 4px each 25 ms, so the gain is 1:1).
    const moveCursorTo = async (x, y) => {
      for (let i = 0; i < 200; i += 1) {
        const c = (await state()).cursor;
        const dx = Math.max(-4, Math.min(4, x - c.x));
        const dy = Math.max(-4, Math.min(4, y - c.y));
        if (Math.abs(x - c.x) < 0.75 && Math.abs(y - c.y) < 0.75) return;
        finger.x += dx;
        finger.y += dy;
        await touch('touchMove', [{ ...finger, id: 1 }]);
        await page.waitForTimeout(25);
      }
      throw new Error('the cursor did not get there');
    };
    const startCursor = (await state()).cursor;
    for (let i = 0; i < 10; i += 1) {
      finger.x += 3;
      await touch('touchMove', [{ ...finger, id: 1 }]);
      await page.waitForTimeout(25);
    }
    s = await state();
    assert.ok(Math.abs(s.cursor.x - startCursor.x - 30) < 1.5, `a slow drag moves the cursor 1:1 (${s.cursor.x - startCursor.x})`);
    assert.ok(Math.abs(s.cursor.y - startCursor.y) < 0.5);
    // A second finger does nothing.
    await touch('touchMove', [{ ...finger, id: 1 }, { x: 100, y: 300, id: 2 }]);
    await touch('touchMove', [{ ...finger, id: 1 }, { x: 60, y: 200, id: 2 }]);
    assert.ok(Math.abs((await state()).cursor.x - s.cursor.x) < 0.5, 'a second finger does not move the cursor');
    await touch('touchMove', [{ ...finger, id: 1 }]);
    // A quick move goes further than the finger.
    const before = (await state()).cursor;
    finger.y -= 40;
    await touch('touchMove', [{ ...finger, id: 1 }]);
    const after = (await state()).cursor;
    assert.ok(before.y - after.y > 40, `a quick move is accelerated (${before.y - after.y})`);
    await touch('touchEnd', []);
    await frames();
    assert.equal(await scrollTop(), top0, 'the terminal did not scroll under the trackpad finger');
    assert.equal(await selectedRows(), 0, 'nothing was selected by the touch');
    assert.equal(await page.evaluate(() => window.H5UI.get().copyText), null, 'no copy view');
    assert.equal(await page.evaluate(() => window.sockets.at(-1).sent.filter(item => item.includes('\x1b[<')).length), 0, 'nothing reached the shell');

    // ── The app's button in page mode: down, drag, up selects and copies at the finger's lift ──
    const at = (col, row) => ({ x: g.left + col * g.cw, y: g.top + (row + 0.5) * g.ch });
    await touch('touchStart', [{ ...finger, id: 1 }]);
    await moveCursorTo(at(0, 0).x + 1, at(0, 0).y);
    await receive({ type: 'button', action: 'down' });
    await frames();
    o = await overlay();
    assert.equal(o.state, 'pressed', 'the button is down');
    assert.equal(await page.evaluate(() => document.getElementById('h5-mouse-ball-status').dataset.status), 'page');
    await moveCursorTo(at(11, 0).x + 1, at(11, 0).y);
    assert.ok(await selectedRows() > 0, 'the drag selects');
    await receive({ type: 'button', action: 'up' });
    await frames();
    assert.deepEqual(await page.evaluate(() => window.copied.slice()), [], 'the copy waits for the trackpad finger to lift');
    await touch('touchEnd', []);
    await page.waitForFunction(() => window.copied.length === 1, null, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.copied.slice()), ['alpha bravo'], 'the selection is copied at the lift');
    assert.equal((await overlay()).state, 'pad', 'back to the cursor alone');
    // A click selects nothing and clears the old highlight; no finger down: a release copies at once.
    await receive({ type: 'button', action: 'click' });
    await frames();
    assert.equal(await selectedRows(), 0, 'a click clears the selection');
    assert.equal(await page.evaluate(() => window.copied.length), 1, 'a click copies nothing');
    await receive({ type: 'button', action: 'down' });
    await touch('touchStart', [{ ...finger, id: 1 }]);
    await moveCursorTo(at(5, 1).x + 1, at(5, 1).y);
    await touch('touchEnd', []);
    await receive({ type: 'button', action: 'up' });
    await page.waitForFunction(() => window.copied.length === 2, null, { timeout: 3000 });
    const second = await page.evaluate(() => window.copied.at(-1));
    assert.ok(second.startsWith(' charlie delta echo') && second.endsWith('foxtr'), `copied from the press point to the cursor: ${JSON.stringify(second)}`);

    // ── Program mode: SGR drag tracking gets the press, the motion and the release at the cursor's cell ──
    await emit('\x1b[?1002h\x1b[?1006h');
    const from = await page.evaluate(() => window.sockets.at(-1).sent.length);
    const reports = () => page.evaluate(from => window.sockets.at(-1).sent.slice(from).flatMap(item => [...item.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)].map(m => [Number(m[1]), Number(m[2]), Number(m[3]), m[4]])), from);
    await touch('touchStart', [{ ...finger, id: 1 }]);
    await moveCursorTo(at(2, 0).x + g.cw / 2, at(2, 0).y);
    await receive({ type: 'button', action: 'click' });
    await page.waitForFunction(from => window.sockets.at(-1).sent.slice(from).some(item => /\x1b\[<0;3;1m/.test(item)), from, { timeout: 3000 });
    let r = await reports();
    assert.deepEqual(r.filter(x => x[0] === 0), [[0, 3, 1, 'M'], [0, 3, 1, 'm']], 'a click is a press and a release at the cursor');
    await receive({ type: 'button', action: 'down' });
    await moveCursorTo(at(6, 1).x + g.cw / 2, at(6, 1).y);
    await receive({ type: 'button', action: 'up' });
    await touch('touchEnd', []);
    await page.waitForFunction(from => window.sockets.at(-1).sent.slice(from).some(item => /\x1b\[<0;7;2m/.test(item)), from, { timeout: 3000 });
    r = await reports();
    assert.ok(r.some(x => x[0] === 32), 'motions with the button held');
    assert.deepEqual(r.at(-1), [0, 7, 2, 'm'], 'the release where the cursor is');
    assert.equal(await selectedRows(), 0, 'no page selection in program mode');
    await emit('\x1b[?1002l\x1b[?1006l');

    // ── The Wheel form: the scroll message scrolls the terminal by whole lines ──
    await receive({ type: 'state', on: true, form: 'wheel' });
    await frames();
    assert.equal((await state()).pad, false, 'the trackpad ends with the Mouse form');
    assert.equal((await overlay()).display, 'none');
    await emit(Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\r\n'));
    await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
    await page.waitForTimeout(150);
    const bottom = await scrollTop();
    const rowPx = g.ch;
    await receive({ type: 'scroll', dp: -rowPx * 2.5 });
    await receive({ type: 'scroll', dp: -rowPx * 2.5 });
    await page.waitForTimeout(150);
    const scrolled = bottom - (await scrollTop());
    assert.ok(Math.abs(scrolled - 5 * rowPx) < rowPx * 0.6, `two half-and-two-lines steps scroll 5 lines (${scrolled / rowPx})`);
    // The alternate buffer: wheel events, which xterm sends as arrows without mouse mode.
    await emit('\x1b[?1049h');
    const sentBefore = await page.evaluate(() => window.sockets.at(-1).sent.length);
    await receive({ type: 'scroll', dp: rowPx * 3 });
    await page.waitForFunction(n => window.sockets.at(-1).sent.slice(n).some(item => /\x1b[[O]B/.test(item)), sentBefore, { timeout: 3000 });
    await emit('\x1b[?1049l');

    // ── The ball off: the handle is back; a covered terminal is 'none' ──
    await receive({ type: 'state', on: true, form: 'mouse' });
    await frames();
    assert.equal((await state()).pad, true);
    await receive({ type: 'state', on: false, form: 'normal' });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-mouse-handle')).display !== 'none', null, { timeout: 3000 });
    assert.equal((await state()).pad, false);
    await page.evaluate(() => window.H5UI.set({ copyText: 'x' }));
    await page.waitForFunction(() => window.__ball.at(-1) === 'none', null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => typeof window.TAMouse), 'undefined', 'no TAMouse while the terminal is covered');
    await page.evaluate(() => window.H5UI.set({ copyText: null }));
    await page.waitForFunction(() => window.__ball.at(-1) === 'terminal' && window.TAMouse, null, { timeout: 5000 });
    assert.deepEqual(errors, []);
    await context.close();

    // ── A plain browser: nothing of this ──
    const plain = await openPage(browser, { app: false });
    await openTerminal(plain.page);
    await plain.page.waitForFunction(() => { const h = document.getElementById('h5-mouse-handle'); return h && getComputedStyle(h).display !== 'none'; }, null, { timeout: 5000 });
    assert.equal(await plain.page.evaluate(() => typeof window.TAMouse), 'undefined', 'no TAMouse in a browser');
    assert.deepEqual(plain.errors, []);
    await plain.context.close();
    console.log('android ball browser test: ok');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
