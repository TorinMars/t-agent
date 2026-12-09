// The page side of the Android app's floating ball ("The page side" in docs/design/android-floating-ball.md; scripts/h5-shell/MouseBall.jsx and
// mouse-ball-model.mjs) in real headless Chromium at 390 x 844 with touch, with the app played by the test: `window.tagentBall` and
// `window.tagentCopy` listeners that keep what the page posts, and the app's calls `window.TAMouse.receive(...)` made as FloatBallHub.kt makes them.
// Checked: the page tells the app the visible terminal's box ("x,y,width,height") when a terminal is shown and 'none' when it goes; the mouse handle
// stays hidden until the app answers, shows with the ball off, hides with the ball on (and tells tagentGesture 'none'); malformed messages are
// refused; the app's mouse pointer with the button down (down, move, up, cancel at the cursor, which the app draws: the page draws no ball and no
// cursor) selects in the page from the press point to the cursor, kept inside the visible cells, and copies at the lift through the app's clipboard
// (tagentCopy, not the page's own write); a cancel, the terminal going away and a silent app (no message for 3 s) release without a copy; with SGR
// drag tracking the program gets the press, the motions and the release, its OSC 52 copy right after the lift goes to the app's clipboard, and a
// cancel or a covered terminal still sends the release; moves and lifts without a press do nothing; the Wheel form's scroll message scrolls the
// normal buffer by whole lines with the fraction carried and sends wheel reports in the alternate buffer; and in a plain browser (no tagentBall)
// there is no window.TAMouse and the handle is as always. The server is mocked (no data folder).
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
      window.__copy = [];
      window.tagentCopy = { postMessage: value => window.__copy.push(value) };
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

    // ── The page tells the app where the terminal is; the handle waits for the app's answer ──
    const BOX = /^\d+,\d+,\d+,\d+$/;
    await page.waitForFunction(() => window.__ball.some(value => /^\d+,\d+,\d+,\d+$/.test(value)), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => typeof window.TAMouse.receive), 'function', 'window.TAMouse exists inside the app');
    assert.equal(await handleShown(), false, 'the handle waits for the app to say whether its ball is on');
    const said = await ballSays();
    assert.equal(said.length, 1, `the page said once where the terminal is: ${JSON.stringify(said)}`);
    const [bx, by, bw, bh] = said[0].split(',').map(Number);
    const termBox = await page.evaluate(() => { const r = document.getElementById('h5-terminal').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
    assert.ok(Math.abs(bx - termBox.left) <= 1 && Math.abs(by - termBox.top) <= 1 && bw <= Math.ceil(termBox.right - termBox.left) + 1 && bh > 100 && by + bh <= Math.ceil(termBox.bottom) + 1,
      `the box is the visible terminal (${said[0]} in ${JSON.stringify(termBox)})`);
    assert.equal(await receive({ type: 'state', on: false, form: 'normal' }), true);
    await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-mouse-handle')).display !== 'none', null, { timeout: 3000 });
    assert.notEqual((await page.evaluate(() => window.__gesture.at(-1))), 'none', 'the handle reported its place to the app');
    // The ball on: the handle hides and gives its place back to the system's edge swipe.
    await receive({ type: 'state', on: true, form: 'wheel' });
    await frames();
    assert.equal(await handleShown(), false, 'the handle is hidden while the floating ball is on');
    assert.equal(await page.evaluate(() => window.__gesture.at(-1)), 'none');
    assert.deepEqual(await state(), { on: true, form: 'wheel', pressed: false, mode: '', cursor: null });
    assert.ok(BOX.test(await page.evaluate(() => window.__ball.at(-1))), 'the box is still reported while the ball is on');
    // Malformed messages do nothing; the old Mouse form and its button are gone.
    for (const bad of [null, 'state', { type: 'eval', code: 'x' }, { type: 'state', on: 1, form: 'wheel' }, { type: 'state', on: true, form: 'mouse' },
      { type: 'button', action: 'down' }, { type: 'scroll', dp: 'NaN' }, { type: 'mouse', phase: 'down', x: 'a', y: 1 }, { type: 'mouse', phase: 'press', x: 1, y: 1 }]) {
      assert.equal(await receive(bad), false, `refused: ${JSON.stringify(bad)}`);
    }
    assert.equal((await state()).pressed, false);

    // ── Page mode: the pointer with the button down selects, the lift copies through the app ──
    await emit(`\x1b[2J\x1b[H${ROW1}\r\n${ROW2}\r\n`);
    const g = await grid();
    const at = (col, row) => ({ x: g.left + col * g.cw, y: g.top + (row + 0.5) * g.ch });
    const mouse = (phase, point) => receive({ type: 'mouse', phase, x: point.x, y: point.y });
    // A move or a lift without a press does nothing.
    await mouse('move', at(3, 0));
    await mouse('up', at(3, 0));
    assert.equal((await state()).pressed, false);
    await mouse('down', { x: at(0, 0).x + 1, y: at(0, 0).y });
    await frames();
    let s = await state();
    assert.equal(s.pressed, true, 'the button is down');
    assert.equal(s.mode, 'page');
    assert.equal(await page.evaluate(() => document.getElementById('h5-mouse-ball-status').dataset.status), 'page', 'the status pill says who has the button');
    let o = await overlay();
    assert.equal(o.display, 'none', 'the page draws no cursor: the app draws its own');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-mouse-ball')).display), 'none', 'and no ball');
    await mouse('move', { x: at(11, 0).x + 1, y: at(11, 0).y });
    await frames();
    assert.ok(await selectedRows() > 0, 'the move selects');
    await mouse('up', { x: at(11, 0).x + 1, y: at(11, 0).y });
    await page.waitForFunction(() => window.__copy.length === 1, null, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.__copy.slice()), ['alpha bravo'], 'the selection goes to the app\'s clipboard at the lift');
    assert.deepEqual(await page.evaluate(() => window.copied.slice()), [], 'not through the page\'s own write');
    assert.equal((await state()).pressed, false);
    await page.waitForFunction(() => /Copied 11 characters/.test(document.body.innerText), null, { timeout: 3000 });
    // The cursor is kept inside the visible cells: a point below the terminal selects to its last row, the second row here (rows beyond are empty).
    await mouse('down', { x: at(5, 1).x + 1, y: at(5, 1).y });
    await mouse('move', { x: -50, y: at(0, 0).y });
    s = await state();
    assert.ok(s.cursor.x >= g.left - 0.01 && s.cursor.x < g.left + g.cw, `kept inside the cells (${s.cursor.x})`);
    await mouse('move', { x: at(5, 0).x + 1, y: at(5, 0).y });
    await mouse('up', { x: at(5, 0).x + 1, y: at(5, 0).y });
    await page.waitForFunction(() => window.__copy.length === 2, null, { timeout: 3000 });
    const second = await page.evaluate(() => window.__copy.at(-1));
    assert.ok(second.startsWith(' bravo charlie delta echo') && second.endsWith('foxtr'), `copied from the press point to the cursor: ${JSON.stringify(second)}`);
    // A cancel: nothing copied, the selection cleared.
    await mouse('down', { x: at(0, 0).x + 1, y: at(0, 0).y });
    await mouse('move', { x: at(8, 0).x + 1, y: at(8, 0).y });
    await frames();
    assert.ok(await selectedRows() > 0);
    await mouse('cancel', { x: 0, y: 0 });
    await frames();
    assert.equal(await selectedRows(), 0, 'a cancel clears the selection');
    assert.equal(await page.evaluate(() => window.__copy.length), 2, 'a cancel copies nothing');
    assert.equal((await state()).pressed, false);
    // A silent app (no message for 3 s while pressed): the page lets go by itself.
    await mouse('down', { x: at(0, 0).x + 1, y: at(0, 0).y });
    await mouse('move', { x: at(4, 0).x + 1, y: at(4, 0).y });
    await page.waitForFunction(() => !window.TAMouse.state().pressed, null, { timeout: 6000 });
    assert.equal(await page.evaluate(() => window.__copy.length), 2, 'a silent app copies nothing');
    // A heartbeat (the same point again every 500 ms) keeps it.
    await mouse('down', { x: at(0, 0).x + 1, y: at(0, 0).y });
    for (let i = 0; i < 8; i += 1) { await page.waitForTimeout(500); await mouse('move', { x: at(2, 0).x + 1, y: at(2, 0).y }); }
    assert.equal((await state()).pressed, true, 'the heartbeat keeps the button down past 3 s');
    await mouse('cancel', { x: 0, y: 0 });

    // ── Program mode: SGR drag tracking gets the press, the motion and the release at the cursor's cell ──
    await emit('\x1b[?1002h\x1b[?1006h');
    const from = await page.evaluate(() => window.sockets.at(-1).sent.length);
    const reports = () => page.evaluate(from => window.sockets.at(-1).sent.slice(from).flatMap(item => [...item.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)].map(m => [Number(m[1]), Number(m[2]), Number(m[3]), m[4]])), from);
    await mouse('down', { x: at(2, 0).x + g.cw / 2, y: at(2, 0).y });
    await frames();
    assert.equal((await state()).mode, 'program');
    assert.equal(await page.evaluate(() => document.getElementById('h5-mouse-ball-status').dataset.status), 'program');
    await mouse('move', { x: at(6, 1).x + g.cw / 2, y: at(6, 1).y });
    await mouse('up', { x: at(6, 1).x + g.cw / 2, y: at(6, 1).y });
    await page.waitForFunction(from => window.sockets.at(-1).sent.slice(from).some(item => /\x1b\[<0;7;2m/.test(item)), from, { timeout: 3000 });
    let r = await reports();
    assert.deepEqual(r.find(x => x[0] === 0), [0, 3, 1, 'M'], 'the press at the cursor');
    assert.ok(r.some(x => x[0] === 32), 'motions with the button held');
    assert.deepEqual(r.at(-1), [0, 7, 2, 'm'], 'the release where the cursor is');
    assert.equal(await selectedRows(), 0, 'no page selection in program mode');
    // The program's own copy right after the lift goes to the app's clipboard too.
    await emit(`\x1b]52;c;${Buffer.from('from the program').toString('base64')}\x07`);
    await page.waitForFunction(() => window.__copy.at(-1) === 'from the program', null, { timeout: 3000 });
    // A cancel still releases the program's button.
    const before = (await reports()).length;
    await mouse('down', { x: at(1, 0).x + g.cw / 2, y: at(1, 0).y });
    await mouse('cancel', { x: 0, y: 0 });
    await page.waitForFunction(from => window.sockets.at(-1).sent.slice(from).some(item => /\x1b\[<0;2;1m/.test(item)), from, { timeout: 3000 });
    assert.ok((await reports()).length > before);
    // The terminal going away during a press releases it too (the copy view covers it, the chunk lets go).
    await mouse('down', { x: at(4, 0).x + g.cw / 2, y: at(4, 0).y });
    await page.evaluate(() => window.H5UI.set({ copyText: 'x' }));
    await page.waitForFunction(from => window.sockets.at(-1).sent.slice(from).some(item => /\x1b\[<0;5;1m/.test(item)), from, { timeout: 3000 });
    await page.waitForFunction(() => window.__ball.at(-1) === 'none', null, { timeout: 3000 });
    assert.equal(await page.evaluate(() => typeof window.TAMouse), 'undefined', 'no TAMouse while the terminal is covered');
    await page.evaluate(() => window.H5UI.set({ copyText: null }));
    await page.waitForFunction(() => /^\d+,\d+,\d+,\d+$/.test(window.__ball.at(-1)) && window.TAMouse, null, { timeout: 5000 });
    await receive({ type: 'state', on: true, form: 'wheel' });
    await emit('\x1b[?1002l\x1b[?1006l');

    // ── The Wheel form: the scroll message scrolls the terminal by whole lines ──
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

    // ── The ball off: the handle is back, and a press of the app's mouse ends ──
    await mouse('down', { x: at(0, 0).x + 1, y: at(0, 0).y });
    await receive({ type: 'state', on: false, form: 'normal' });
    await page.waitForFunction(() => getComputedStyle(document.getElementById('h5-mouse-handle')).display !== 'none', null, { timeout: 3000 });
    assert.equal((await state()).pressed, false);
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
