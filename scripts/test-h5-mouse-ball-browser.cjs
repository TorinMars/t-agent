// The mouse handle and the mouse ball of the terminal (scripts/h5-shell/MouseBall.jsx, mouse-ball-model.mjs; "Mouse ball" and "The mouse handle"
// in docs/design/page-terminal-mouse-ball.md) in real headless Chromium at 390 x 844 with touch, driven by real CDP touches (Input.dispatchTouchEvent),
// and at 1440 x 900 with Playwright's mouse. The server is mocked (no data folder).
// Checked: no ball and no More-menu switch at start (its chunk is loaded in touch input); the handle at its default place (role img, "Mouse handle,
// drag to scroll"); the first-time hint above it ("Drag to scroll, slide sideways for the mouse"), once per device, gone after 4 s, in the same
// words with the handle placed on the left; the handle's look (the Android ball's Wheel form: a 32px slate
// disc 80% opaque at rest, a light ring, the wheel with 5 ribs, no shadow, no chevrons, a 44 x 56 touch box); a vertical drag on the handle turns its wheel: the
// normal buffer scrolls 3 times the finger's travel like a mouse wheel (finger down = newer lines, finger up = older) and glides with a short ease instead of jumping, the disc stays in place, opaque and lighter
// while touched, never the mouse even when the drag turns sideways, never a long-press move, a detent tick every 20px of scroll, a fast lift flings on
// by itself and a new touch on the handle stops it; a tap on the handle does nothing and sends no click to the terminal; a slide toward
// the edge does nothing; a slide toward the inside stretches the handle (25px: the stretch state, the disc touched), lifted then it glides
// back with no copy and no scroll; past 40px it is the ball; then the shipped scenario from that entrance: the cursor 46px left of and above the
// ball with a dashed line; holding still 600 ms presses (ring, blue cursor) and does not open the long-press copy view; a drag then selects, and the
// lift copies exactly the expected text through the copy path of the double tap (notice "Copied N characters"), then the ball glides back into the
// handle; a touch on the handle during the glide works at once; the edge rule lets the cursor reach the last column with the finger 36px short of the edge; a drag without the dwell copies
// nothing; a cancelled touch copies nothing and leaves no selection; the terminal does not scroll under the ball, but a held button near the top
// edge scrolls it and the selection keeps its start; a refused write shows the copy bar; a paragraph a program wrapped is one line; with mouse
// reporting on (SGR drag tracking) the button goes to the program instead (the press at the dwell, motions while held and the release at the lift as
// 1-based SGR reports, wheel steps near the top edge, no page selection or copy, the program's OSC 52 copy on the release written at once, reporting
// turned off mid-gesture keeps the gesture the program's, off again the page selects and copies); the More menu's switch "Mouse ball sends the mouse
// to programs" (phone and computer, on by default, writing `off` to h5-mouse-ball-program); with modes 1000/1002/1003/1004/1006 the bytes of a real
// mouse (hover moves before the press, ESC[I once when the terminal did not have the focus, the press, drags, the release), no hover in 1002, and
// with the switch off nothing reaches the program; in a full-screen program (the alternate buffer) the handle scrolls with wheel events (arrow keys
// without mouse mode, SGR wheel reports with it) and the ball comes out the same way, sending nothing before the press; the long press that moves
// the handle, the snap to the nearest edge, the place kept after a reload, the mirrored pull from the left edge; a fresh terminal without history
// (the handle, the hint, a vertical drag scrolling nothing, a tap doing nothing, the whole gesture, then scrolling once there is history); a computer
// with a mouse (the terminal box 4px from the right, xterm's own scrollbar not hidden, a left-button vertical drag on the handle scrolling with the
// keyboard left in the terminal, the slide with the button held, the copy at the mouseup, Escape, the long press and the snap); no horizontal
// overflow; the Android app told where the handle is ("The mouse handle in the Android app" in docs/design/android-app.md: `window.tagentGesture`
// gets the touch box widened to the screen's edge, a new place after a move, 'none' when the terminal goes). H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;

async function openPage(browser, { touch = true, viewport = { width: 390, height: 844 }, fade = false } = {}) {
  // The ball's glide back into the handle is checked with the motion on: it names `reducedMotion`, so the runner's preload (reduced motion for every browser script) leaves it alone.
  const context = await browser.newContext({ viewport, reducedMotion: 'no-preference', ...(touch ? { isMobile: true, hasTouch: true } : {}), deviceScaleFactor: SHOTS ? 3 : 1 });
  const page = await context.newPage();
  const errors = [];
  const chunks = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(fadeOn => {
    // The idle fade ("Fade when idle") is off for the checks below, which read the disc's look; its own block turns it on.
    if (!fadeOn) localStorage.setItem('h5-handle-fade', 'off');
    // The long press picks the handle up to move it when "Long press shows all actions" is off (the fan is the default and is tested in scripts/test-h5-fan-browser.cjs): the move checks below run with it off.
    localStorage.setItem('h5-handle-fan', 'off');
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    // The Android app's listener for the handle's place (apps/android: WebView puts it on the window by its name); every message is kept.
    window.__gesture = [];
    window.tagentGesture = { postMessage: value => window.__gesture.push(value) };
    // An older Android app (v2.231 to v2.238) also had the floating ball's bridge listeners: the page no longer uses them, so they get nothing
    // and its handle shows at once ("Older and newer apps" in docs/design/android-floating-ball.md).
    window.__oldBridge = [];
    window.tagentBall = { postMessage: value => window.__oldBridge.push(['tagentBall', value]) };
    window.tagentCopy = { postMessage: value => window.__oldBridge.push(['tagentCopy', value]) };
    // The haptic tick of the key row (the detent ticks of the handle's wheel play through it): every vibration is kept.
    window.__vibrations = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: ms => { window.__vibrations.push(ms); return true; } });
    // The clipboard spy: every write the page makes, in order; `refuse` makes the browser say no (as iOS does without a user activation).
    window.copied = [];
    window.copiedAt = 0; // when the last write happened (see `pastDuplicateWindow` in the test)
    window.refuse = false;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: text => { if (window.refuse) return Promise.reject(new Error('NotAllowedError')); window.copied.push(text); window.copiedAt = Date.now(); return Promise.resolve(); },
      readText: () => Promise.resolve(window.copied.at(-1) || ''),
    } });
    const exec = document.execCommand.bind(document);
    document.execCommand = (command, ...rest) => (command === 'copy' && window.refuse ? false : exec(command, ...rest));
  }, fade);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) {
      if (url.pathname.includes('screen-mouse-ball')) chunks.push(url.pathname);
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
  return { context, page, errors, chunks };
}
async function openTerminal(page, { touch = true } = {}) {
  const press = locator => (touch ? locator.tap() : locator.click());
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  await press(page.locator('.h5-task-item', { hasText: 'Fix login' }));
  await press(page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }));
  await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  await page.evaluate(() => {
    window.notices = [];
    const real = window.notify;
    window.notify = (message, type) => { window.notices.push([message, type]); return real(message, type); };
  });
}

const ROW1 = 'alpha bravo charlie delta echo';
const ROW2 = 'foxtrot golf hotel india juliet';

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const { context, page, errors, chunks } = await openPage(browser);
    await openTerminal(page);
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
    const frames = (n = 2) => page.evaluate(n => new Promise(done => { const step = k => (k ? requestAnimationFrame(() => step(k - 1)) : done()); step(n); }), n);
    const emit = async data => { await page.evaluate(data => window.sockets.at(-1).emit(data), data); await frames(); };
    const shot = async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `mouse-ball-${name}.png`) }); } };
    // The cells: the box of .xterm-screen divided by the columns and rows.
    const grid = () => page.evaluate(() => {
      const el = document.querySelector('.h5-xterm:not([hidden])');
      const screen = el.querySelector('.xterm-screen').getBoundingClientRect();
      const rows = el.querySelectorAll('.xterm-rows > div').length;
      const cols = window.H5UI.get().terminalWidth.current;
      const box = document.getElementById('h5-terminal').getBoundingClientRect();
      return { left: screen.left, top: screen.top, right: screen.right, cw: screen.width / cols, ch: screen.height / rows, cols, rows, box: { top: box.top, bottom: box.bottom, right: box.right } };
    });
    const ballBox = () => page.evaluate(() => { const r = document.getElementById('h5-mouse-ball').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; });
    const ui = () => page.evaluate(() => {
      const ball = document.getElementById('h5-mouse-ball');
      const overlay = document.querySelector('.h5-mouse-ball-overlay');
      const cursor = overlay.querySelector('.h5-mouse-ball-cursor').getAttribute('transform') || '';
      const [, cx, cy] = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(cursor) || [];
      const line = overlay.querySelector('.h5-mouse-ball-line');
      return {
        state: ball.dataset.state, pressed: String(ball.dataset.state === 'pressed'), overlay: getComputedStyle(overlay).display, color: getComputedStyle(overlay).color,
        ring: getComputedStyle(ball.querySelector('circle')).opacity, cursor: { x: Number(cx), y: Number(cy) },
        line: [line.getAttribute('x1'), line.getAttribute('y1'), line.getAttribute('x2'), line.getAttribute('y2')].map(Number), dash: getComputedStyle(line).strokeDasharray,
        selected: document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-selection div').length,
        copyView: window.H5UI.get().copyText !== null,
      };
    });
    const copied = () => page.evaluate(() => window.copied.slice());
    // The same text from the same terminal within 2 s of the last copy counts as that copy (DUPLICATE_WINDOW_MS in public/js/terminal-clipboard.js, on
    // purpose: pbcopy's shim and the program's own OSC 52 copy are one copy). A check that copies the same text again waits until that window is over;
    // without it the second lift is dropped whenever the test runs fast.
    const pastDuplicateWindow = () => page.waitForFunction(() => Date.now() - window.copiedAt > 2100, null, { timeout: 5000 });
    const notices = () => page.evaluate(() => window.notices.splice(0));
    // A finger glide from `from` to `to` in `steps` moves, `ms` apart (each step more than 6px, so it never counts as still).
    const glide = async (from, to, { steps = 8, ms = 16 } = {}) => {
      for (let i = 1; i <= steps; i++) { await touch('touchMove', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps); if (ms) await page.waitForTimeout(ms); }
    };
    // The finger that puts the cursor at `cursor` (the full 46px offset, away from the edges, grabbed at the ball's centre).
    const fingerFor = cursor => ({ x: cursor.x + 46, y: cursor.y + 46 });
    const at = (g, col, row) => ({ x: g.left + col * g.cw, y: g.top + (row + 0.5) * g.ch }); // the boundary before `col` in the middle of `row`
    // The middle of the handle's drawn bar: where a touch on the handle starts.
    const handlePoint = () => page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    // The ball out of the handle: a touch on its bar, 45px toward the inside (it lets go at 40), then the finger to `to`.
    const enter = async (to, options) => {
      const from = await handlePoint();
      const side = await page.evaluate(() => document.getElementById('h5-mouse-handle').dataset.side);
      const out = { x: from.x + (side === 'left' ? 45 : -45), y: from.y };
      await touch('touchStart', from.x, from.y);
      await glide(from, out, { steps: 5 });
      await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'drag', null, { timeout: 3000 });
      if (to) await glide(out, to, options);
      return out;
    };
    // Back in the handle after the lift: the ball gone, the handle at rest.
    const dockedAgain = () => page.waitForFunction(() => {
      const el = document.getElementById('h5-mouse-handle');
      const ball = document.getElementById('h5-mouse-ball');
      return !el.dataset.mouse && el.dataset.state === 'idle' && ball.dataset.state === 'idle' && getComputedStyle(ball).display === 'none';
    }, null, { timeout: 3000 });

    // Waits until the drawn disc's centre is at `want` ({ x } and/or { y }, within `tolerance`): the page handles a touch move when its main thread gets to it (under load that is
    // after the CDP call returned), so a position is read once the last move of a glide has been applied, never after a fixed time. A timeout is left to the assertion that follows,
    // which then names the position it found.
    const handleAt = (want, tolerance = 0.5) => page.waitForFunction(({ want, tolerance }) => {
      const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect();
      return (want.x === undefined || Math.abs(b.left + b.width / 2 - want.x) < tolerance) && (want.y === undefined || Math.abs(b.top + b.height / 2 - want.y) < tolerance);
    }, { want, tolerance }, { timeout: 5000 }).catch(() => {});
    // The mouse handle: its touch box, its drawn disc (centre, size and look) and its state, with the terminal box.
    const handleBox = () => page.evaluate(() => {
      const el = document.getElementById('h5-mouse-handle');
      const bar = el.querySelector('.h5-mouse-handle-bar');
      const r = el.getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const box = document.getElementById('h5-terminal').getBoundingClientRect();
      const disc = getComputedStyle(bar.querySelector('.h5-mouse-disc'));
      return { display: getComputedStyle(el).display, state: el.dataset.state, side: el.dataset.side, touched: el.hasAttribute('data-touch'), mouse: el.dataset.mouse || '', role: el.getAttribute('role'), label: el.getAttribute('aria-label'),
        chevrons: el.querySelectorAll('.h5-mouse-handle-chevron').length, touchAction: getComputedStyle(el).touchAction, hit: { x: r.left, y: r.top, w: r.width, h: r.height },
        bar: { x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height, fill: disc.fill, fillOpacity: disc.fillOpacity, shadow: getComputedStyle(bar).boxShadow, moveRing: getComputedStyle(bar.querySelector('.h5-mouse-disc-move')).display },
        box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom } };
    });
    // Lifts the finger after a rest, so the lift is no flick and nothing flings on (a flick is tested on its own).
    const lift = async () => { await page.waitForTimeout(250); await touch('touchEnd'); };
    // The handle's scroll is over: no fling and the ease has reached its target (after a lift the terminal still glides to where the finger took it).
    const scrollDone = () => page.waitForFunction(() => !window.__h5HandleScrolling(), null, { timeout: 6000 });
    // The More menu's switch "Mouse ball sends the mouse to programs": opened, flipped to `on` (true) or off, closed; returns what the row showed.
    const programSwitch = async on => {
      await page.locator('#h5-header-more').tap();
      const row = page.locator('#h5-mouse-ball-program');
      await row.waitFor({ state: 'visible' });
      const before = await row.getAttribute('aria-checked');
      if (on !== undefined && (before === 'true') !== on) {
        await row.tap();
        await page.waitForFunction(on => document.getElementById('h5-mouse-ball-program').getAttribute('aria-checked') === String(on), on);
        assert.equal(await page.locator('#h5-header-more-menu').isVisible(), true, 'the menu stays open: the row shows the new state at once');
      }
      const shown = await row.getAttribute('aria-checked');
      if (SHOTS) { await page.waitForTimeout(400); await shot(`switch-${shown}`); }
      await page.keyboard.press('Escape');
      await page.locator('#h5-header-more-menu').waitFor({ state: 'detached' });
      return { before, shown };
    };

    // ── At start: no ball, no switch in the More menu; the chunk is there in touch input ──
    const g0 = await grid();
    const history = Array.from({ length: 300 }, (_, i) => `old ${i + 1}`).join('\r\n');
    // The text starts on row 1 (0-based): the 24px next to the top edge is where a held button scrolls the history.
    await emit(`${history}\r\n\x1b[2J\x1b[H\r\nMOUSE BALL TEST\r\n${ROW1}\r\n${ROW2}\r\n${'W'.repeat(g0.cols - 1)}Z\r\n$ `);
    await page.locator('#h5-mouse-ball').waitFor({ state: 'attached' });
    // No wait for an app's answer (the bridge's 1.5 s wait is gone): the handle shows within a second, with an older app's listeners there too.
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block', null, { timeout: 1000 });
    assert.equal(await page.locator('#h5-mouse-ball').isVisible(), false, 'no ball on the screen');
    assert.equal(await page.evaluate(() => 'TAMouse' in window), false, 'no window.TAMouse for an app to drive');
    assert.equal(chunks.length, 1, 'the chunk is loaded in touch input');
    // ── The mouse handle at its default place, and the first-time hint above it, once per device ──
    let hd = await handleBox();
    assert.equal(hd.display, 'block', 'the mouse handle is drawn with the terminal');
    assert.deepEqual([hd.role, hd.label, hd.side, hd.state], ['img', 'Mouse handle, drag to scroll', 'right', 'idle']);
    assert.deepEqual([hd.bar.w, hd.bar.h], [32, 32], 'a 32px disc');
    // The look of the Android ball's Wheel form (BallLook.kt / BallView.kt, removed in v2.241.0): the slate disc 80% opaque, a 1.25px light ring whose outer edge is
    // 0.75px in from the rim, the wheel (tabs, rim, body: dark outline shapes with light and slate parts), five dark ribs; no grip, no chevrons, no shadow.
    const look = await page.evaluate(() => {
      const svg = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar > svg');
      const css = selector => getComputedStyle(svg.querySelector(selector));
      const ring = svg.querySelector('.h5-mouse-disc-ring');
      const rects = [...svg.querySelectorAll('rect:not(clipPath rect)')].map(rect => ({ cls: rect.getAttribute('class'), w: Number(rect.getAttribute('width')), h: Number(rect.getAttribute('height')), rx: Number(rect.getAttribute('rx')), fill: getComputedStyle(rect).fill }));
      return {
        hidden: svg.getAttribute('aria-hidden'), box: [svg.getBoundingClientRect().width, svg.getBoundingClientRect().height], paths: svg.querySelectorAll('path').length,
        disc: { r: svg.querySelector('.h5-mouse-disc').getAttribute('r'), fill: css('.h5-mouse-disc').fill, opacity: css('.h5-mouse-disc').fillOpacity },
        ring: { r: Number(ring.getAttribute('r')), width: Number(ring.getAttribute('stroke-width')), stroke: css('.h5-mouse-disc-ring').stroke },
        rects, ribs: [...svg.querySelectorAll('.h5-mouse-disc-rib')].filter(line => getComputedStyle(line).display !== 'none').map(line => ({ y: Number(line.getAttribute('y1')), half: Number(line.getAttribute('x2')), width: Number(line.getAttribute('stroke-width')), stroke: getComputedStyle(line).stroke, cap: getComputedStyle(line).strokeLinecap })),
        moveRing: css('.h5-mouse-disc-move').display,
      };
    });
    assert.deepEqual([look.hidden, look.box, look.paths], ['true', [32, 32], 0], 'a decorative 32px drawing');
    assert.deepEqual([look.disc.r, look.disc.fill, look.disc.opacity], ['16', 'rgb(50, 57, 70)', '0.8'], 'the slate disc #323946 at 80% opacity at rest');
    assert.deepEqual([look.ring.r, look.ring.width, look.ring.stroke], [14.625, 1.25, 'rgb(227, 232, 240)'], 'the light ring #E3E8F0, 1.25px, its outer edge 0.75px in from the rim');
    assert.deepEqual(look.rects.map(rect => rect.fill), ['rgb(28, 34, 41)', 'rgb(227, 232, 240)', 'rgb(28, 34, 41)', 'rgb(227, 232, 240)', 'rgb(28, 34, 41)', 'rgb(74, 84, 98)'], 'the wheel: outline, tabs, outline, rims, outline, body');
    assert.ok(Math.abs(look.rects[1].w - 2 * 6.5 * 0.95) < 1e-9 && Math.abs(look.rects[5].h - 2 * 10.85 * 0.95) < 1e-9 && Math.abs(look.rects[4].rx - 2.2 * 0.95) < 1e-9, `the wheel's shapes are the Android ball's, 0.95 times (${JSON.stringify(look.rects)})`);
    assert.equal(look.ribs.length, 5, 'five ribs drawn at rest (the rest sit on the back half of the wheel)');
    assert.ok(look.ribs.every((rib, index) => Math.abs(rib.y - (-8.4 + 4.2 * index) * 0.95) < 1e-9 && rib.stroke === 'rgb(28, 34, 41)' && rib.cap === 'round' && Math.abs(rib.width - 1.1 * 0.95) < 1e-9 && Math.abs(rib.half - 1.85 * 0.95) < 1e-9), `five round-capped dark ribs ${JSON.stringify(look.ribs)}`);
    assert.equal(look.moveRing, 'none', 'no move ring at rest');
    assert.equal(hd.bar.shadow, 'none', 'no elevation shadow');
    assert.equal(hd.bar.fillOpacity, '0.8');
    assert.equal(hd.chevrons, 0, 'no chevrons');
    assert.equal(hd.touched, false, 'not touched at rest');
    assert.equal(await page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top + 4)?.id; }), 'h5-mouse-handle', 'the disc is not click-through: the touch box answers');
    assert.equal(await page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return document.elementFromPoint(b.left + b.width / 2, b.top - 10)?.id; }), 'h5-mouse-handle', 'and so is the box around it');
    assert.ok(hd.hit.w >= 44 && hd.hit.h >= 44 && hd.hit.x <= hd.bar.x - 16 && hd.hit.x + hd.hit.w >= hd.bar.x + 16 && hd.hit.y <= hd.bar.y - 16 && hd.hit.y + hd.hit.h >= hd.bar.y + 16, `a touch box of at least 44 x 44px around the disc (${JSON.stringify(hd)})`);
    assert.ok(Math.abs(hd.bar.x - (hd.box.right - 20)) < 0.5, `by default at the right edge, 4px in (${hd.bar.x}, ${hd.box.right})`);
    assert.ok(Math.abs(hd.bar.y - (hd.box.bottom - 68)) < 0.5, `low, clear of the key row: its centre 68px above the terminal's bottom (${hd.bar.y}, ${hd.box.bottom})`);
    assert.equal(hd.touchAction, 'none');
    const handleHome = hd;
    // The Android app is told where the handle is: its touch box, 8px taller above and below, widened to a screen edge it is within 24px of.
    const gestureOf = box => {
      let x = Math.floor(box.x);
      let to = Math.ceil(box.x + box.w);
      if (box.x < 24) x = 0;
      if (390 - (box.x + box.w) < 24) to = Math.max(390, to);
      const y = Math.max(0, Math.floor(box.y - 8));
      return `${x},${y},${to - x},${Math.ceil(box.y + box.h + 8) - y}`;
    };
    const gesture = () => page.evaluate(() => window.__gesture.slice());
    await page.waitForFunction(() => window.__gesture.at(-1) && window.__gesture.at(-1) !== 'none');
    const gestureHome = await gesture();
    assert.equal(gestureHome.at(-1), gestureOf({ x: hd.hit.x, y: hd.hit.y, w: hd.hit.w, h: hd.hit.h }), 'the handle\'s place at the right edge is reported');
    assert.ok(gestureHome.every((value, index) => index === 0 || value !== gestureHome[index - 1]), `an unchanged place is not sent again (${JSON.stringify(gestureHome)})`);
    assert.ok(gestureHome.at(-1).split(',').every(part => /^\d+$/.test(part)) && Number(gestureHome.at(-1).split(',')[0]) + Number(gestureHome.at(-1).split(',')[2]) >= 390, 'whole pixels, up to the edge of the view (the handle is within 24px of it)');
    const hint = page.locator('#h5-mouse-ball-hint');
    await hint.waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await hint.textContent(), 'Drag to scroll, slide sideways for the mouse');
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-mouse-ball-hinted')), 'shown', 'remembered for this device');
    const hintBox = await hint.boundingBox();
    const hintFits = await page.evaluate(() => { const el = document.getElementById('h5-mouse-ball-hint'); return { scroll: el.scrollWidth, client: el.clientWidth }; });
    assert.ok(hintFits.scroll <= hintFits.client + 1, `the hint's text fits in its pill on one line (${JSON.stringify(hintFits)})`);
    assert.ok(hintBox.x >= 0 && hintBox.x >= 8 - 0.5 && hintBox.x + hintBox.width <= 390 - 8 + 0.5 && hintBox.y + hintBox.height <= hd.bar.y - 16 + 0.5 && hintBox.y >= hd.box.top, `above the handle, inside the screen (${JSON.stringify(hintBox)})`);
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-mouse-ball-hint')).pointerEvents), 'none', 'it takes no touch');
    await shot('hint');
    await hint.waitFor({ state: 'hidden', timeout: 6000 });

    await page.locator('#h5-header-more').tap();
    await page.locator('#h5-header-more-menu').waitFor();
    assert.equal(await page.locator('#h5-mouse-ball-switch').count(), 0, 'no Mouse ball switch in the More menu');
    const programRow = page.locator('#h5-mouse-ball-program');
    await programRow.waitFor({ state: 'visible' });
    assert.equal(await programRow.getAttribute('role'), 'menuitemcheckbox');
    assert.equal(await programRow.getAttribute('aria-checked'), 'true', 'on by default');
    assert.match(await programRow.innerText(), /Mouse ball sends the mouse to programs\s+Off: the page selects\. On: a program with mouse reporting, such as Claude Code in full screen, selects by itself\./);
    const rowBox = await programRow.boundingBox();
    const menuBox = await page.locator('#h5-header-more-menu .MuiPaper-root').boundingBox();
    assert.ok(rowBox.height >= 44 && rowBox.x >= menuBox.x - 0.5 && rowBox.x + rowBox.width <= menuBox.x + menuBox.width + 0.5 && menuBox.x >= 0 && menuBox.x + menuBox.width <= 390, `a 44px row inside the menu, on the screen (${JSON.stringify({ rowBox, menuBox })})`);
    await page.keyboard.press('Escape');
    await page.locator('#h5-header-more-menu').waitFor({ state: 'detached' });

    // ── The terminal keeps its own touch scrolling; the handle scrolls too ──
    const g = await grid();
    assert.equal(await page.locator('#h5-wheel').count(), 0, 'the old wheel strip is gone');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.h5-xterm:not([hidden])')).touchAction), 'pan-y', 'the terminal keeps its own touch handling');
    const scrollTop = () => page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop);
    const toTop = async () => { await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 0; }); await page.waitForTimeout(150); };
    const toBottom = async () => { await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; }); await page.waitForTimeout(150); };
    const states = () => page.evaluate(() => window.ballStates.splice(0));
    await page.evaluate(() => {
      window.ballStates = [];
      new MutationObserver(() => { const s = document.getElementById('h5-mouse-ball')?.dataset.state; if (s && s !== window.ballStates.at(-1)) window.ballStates.push(s); })
        .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'] });
      // The handle's own states, in order (scroll, idle, move, snap).
      window.handleStates = [];
      new MutationObserver(() => { const s = document.getElementById('h5-mouse-handle')?.dataset.state; if (s && s !== window.handleStates.at(-1)) window.handleStates.push(s); })
        .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'] });
      // Clicks that reach the page outside the handle (the terminal, the document).
      window.passed = [];
      document.addEventListener('click', event => window.passed.push(event.target.className || event.target.tagName));
    });
    const handleStates = () => page.evaluate(() => window.handleStates.splice(0));
    const handleClean = () => page.waitForFunction(() => {
      const el = document.getElementById('h5-mouse-handle');
      const ball = document.getElementById('h5-mouse-ball');
      return !el.dataset.mouse && el.dataset.state === 'idle' && ball.dataset.state === 'idle' && getComputedStyle(ball).display === 'none';
    }, null, { timeout: 3000 });
    const atRest = async () => {
      await handleClean();
      const now = await handleBox();
      assert.ok(Math.abs(now.bar.x - handleHome.bar.x) < 0.5 && Math.abs(now.bar.y - handleHome.bar.y) < 0.5 && now.bar.w === 32 && !now.touched, `the handle is at its place, at rest (${JSON.stringify(now.bar)})`);
    };

    // ── A vertical drag on the handle turns its wheel: 3 times the finger's travel, finger down = newer lines; the disc stays, touched; turning sideways stays a scroll ──
    await toBottom();
    const maxTop = await scrollTop();
    assert.ok(maxTop > 3 * 135 + 100, `there is history to scroll (${maxTop}px)`);
    await toTop();
    await handleStates();
    await page.evaluate(() => { window.__vibrations.length = 0; });
    let t0 = await handlePoint();
    const topStart = await scrollTop();
    assert.equal(topStart, 0, 'at the oldest line');
    await touch('touchStart', t0.x, t0.y);
    assert.equal((await handleBox()).touched, true, 'a finger on it: touched before any move');
    await glide(t0, { x: t0.x - 4, y: t0.y + 150 }, { steps: 10 }); // a little sideways on the way: still a scroll; 15px a step, the first one decides the axis
    let hsc = await handleBox();
    assert.deepEqual([hsc.state, hsc.touched, hsc.bar.fill, hsc.bar.fillOpacity], ['scroll', true, 'rgb(58, 66, 80)', '1'], 'scrolling: the disc is opaque #3A4250');
    assert.ok(Math.abs(hsc.bar.x - handleHome.bar.x) < 0.5 && Math.abs(hsc.bar.y - handleHome.bar.y) < 0.5, `the disc stays in place (${JSON.stringify(hsc.bar)})`);
    assert.equal(hsc.chevrons, 0, 'no chevrons');
    await shot('handle-scroll');
    await page.waitForFunction(top => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop > top + 50, topStart, { timeout: 3000 });
    await glide({ x: t0.x - 4, y: t0.y + 150 }, { x: t0.x - 90, y: t0.y + 150 }, { steps: 8 }); // a vertical start that turns sideways
    await page.waitForTimeout(700); // longer than the long press: scrolling never becomes the move
    assert.deepEqual((await states()).filter(name => name !== 'idle'), [], 'the mouse never came out');
    assert.equal((await handleBox()).state, 'scroll', 'still a scroll, never the move');
    const stopped = await scrollTop();
    // The distance: the finger moved 135px after the 15px of the axis decision; 3 times that is 405px of scroll, in whole lines.
    const rowPx = (await grid()).ch;
    assert.ok(Math.abs((stopped - topStart) - 3 * 135) <= rowPx + 1, `scrolled 3 times the finger's travel: ${stopped - topStart}px for 135px of finger (a row is ${rowPx}px)`);
    const ticks = await page.evaluate(() => window.__vibrations.length);
    assert.ok(ticks >= 3 && ticks <= 405 / 20, `detent ticks while it scrolled: ${ticks} for 405px (one per 20px at most, one per 30ms at most)`);
    await touch('touchEnd'); // a rest of 700 ms before: no fling
    await atRest();
    assert.deepEqual(await handleStates(), ['scroll', 'idle'], 'scroll, rest: no spring, no move, no snap');
    await page.waitForTimeout(300);
    assert.equal(await scrollTop(), stopped, 'the scrolling stops on the lift');
    // Finger up: older lines.
    t0 = await handlePoint();
    await touch('touchStart', t0.x, t0.y);
    await glide(t0, { x: t0.x, y: t0.y - 120 }, { steps: 8 });
    await page.waitForFunction(top => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop < top - 20, stopped, { timeout: 3000 });
    await lift();
    await scrollDone();
    await atRest();
    assert.deepEqual((await states()).filter(name => name !== 'idle'), [], 'no mouse from an upward drag');
    // A flick goes on by itself after the lift and a new touch on the handle stops it.
    await toTop();
    t0 = await handlePoint();
    const flickFrom = await scrollTop();
    await touch('touchStart', t0.x, t0.y);
    await glide(t0, { x: t0.x, y: t0.y + 240 }, { steps: 8, ms: 0 }); // as fast as the touches come: a flick down, toward newer lines
    await touch('touchEnd');
    const flickLift = await scrollTop();
    assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), true, 'a fling runs after a fast lift');
    assert.equal((await handleBox()).touched, false, 'the finger is off: not touched');
    await page.waitForFunction(top => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop > top + 100, flickLift, { timeout: 3000 });
    await page.waitForTimeout(250);
    await touch('touchStart', t0.x, t0.y); // a touch on the handle stops it at once
    await frames(2);
    const caught = await scrollTop();
    await page.waitForTimeout(400);
    assert.equal(await scrollTop(), caught, 'a new touch on the handle stops the fling');
    assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), false, 'no fling any more');
    assert.equal((await handleBox()).touched, true, 'and the new touch is on it');
    await touch('touchEnd');
    assert.ok(caught - flickFrom > (flickLift - flickFrom) + 100, `the fling went on past the lift (${flickLift - flickFrom}px at the lift, ${caught - flickFrom}px when caught)`);
    // Without a touch it slows down and stops by itself.
    await toTop();
    await touch('touchStart', t0.x, t0.y);
    await glide(t0, { x: t0.x, y: t0.y + 240 }, { steps: 8, ms: 0 });
    await touch('touchEnd');
    await page.waitForFunction(() => !window.__h5HandleScrolling(), null, { timeout: 8000 });
    const rested = await scrollTop();
    await page.waitForTimeout(300);
    assert.equal(await scrollTop(), rested, 'the fling stopped by itself');
    await atRest();
    await toBottom();
    // A tap on the handle does nothing: no click reaches the terminal, nothing scrolls, nothing comes out.
    await page.waitForTimeout(450);
    await page.evaluate(() => window.passed.splice(0));
    const tapTop = await scrollTop();
    t0 = await handlePoint();
    await touch('touchStart', t0.x, t0.y);
    await touch('touchEnd');
    await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => window.passed.slice()), [], 'no click passes the handle');
    assert.equal(await scrollTop(), tapTop, 'a tap scrolls nothing');
    assert.deepEqual((await states()).filter(name => name !== 'idle'), [], 'a tap is no mouse');
    // A slide to the right pulls the ball out too (the handle is on no side): it stretches to the right, the head never left of the handle.
    const rightFrom = await handlePoint();
    await touch('touchStart', rightFrom.x, rightFrom.y);
    await glide(rightFrom, { x: rightFrom.x + 25, y: rightFrom.y + 2 }, { steps: 5 });
    const rightPull = await page.evaluate(() => ({ state: document.getElementById('h5-mouse-ball').dataset.state, progress: Number(document.getElementById('h5-mouse-ball').dataset.progress) }));
    assert.equal(rightPull.state, 'stretch', 'a slide to the right stretches the handle');
    assert.ok(Math.abs(rightPull.progress - 25 / 40) < 0.03, `progress 25 / 40 to the right (${rightPull.progress})`);
    assert.ok((await ballBox()).x >= rightFrom.x - 0.5, 'the head is not behind the handle');
    await touch('touchEnd');
    await handleClean();
    assert.equal(await scrollTop(), tapTop, 'and no scroll');
    assert.deepEqual(await states(), ['stretch', 'glide', 'idle'], 'lifted then, it glides back and nothing happens');
    await atRest();
    await handleStates();

    // ── A slide to the left: 25px stretches the handle, lifting then glides it back and does nothing ──
    t0 = await handlePoint();
    const scroll0 = await scrollTop();
    await touch('touchStart', t0.x, t0.y);
    await glide(t0, { x: t0.x - 25, y: t0.y }, { steps: 5 });
    let pull = await page.evaluate(() => {
      const ball = document.getElementById('h5-mouse-ball');
      const tail = document.querySelector('.h5-mouse-ball-tail');
      return { state: ball.dataset.state, progress: Number(ball.dataset.progress), tail: getComputedStyle(tail).display, size: ball.getBoundingClientRect().width };
    });
    let hs = await handleBox();
    assert.equal(pull.state, 'stretch', 'stretched, not out yet');
    assert.ok(Math.abs(pull.progress - 25 / 40) < 0.03, `progress 25 / 40 (${pull.progress})`);
    assert.deepEqual([hs.mouse, hs.bar.fill, hs.bar.fillOpacity], ['stretch', 'rgb(58, 66, 80)', '1'], 'the disc is touched while it is pulled');
    assert.notEqual(pull.tail, 'none', 'the tail from the handle');
    assert.ok(pull.size > 32 && pull.size < 52, `the head grows toward the ball (${pull.size})`);
    await shot('pull');
    await touch('touchEnd');
    await handleClean();
    assert.deepEqual(await states(), ['stretch', 'glide', 'idle'], 'it glides back into the handle');
    assert.deepEqual(await copied(), [], 'nothing copied');
    assert.equal(await scrollTop(), scroll0, 'nothing scrolled');
    assert.equal((await ui()).selected, 0, 'nothing selected');

    // ── Past 40px it lets go: the ball ──
    t0 = await handlePoint();
    await touch('touchStart', t0.x, t0.y);
    await glide(t0, { x: t0.x - 45, y: t0.y }, { steps: 5 });
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'drag');
    assert.equal((await handleBox()).mouse, 'ball');
    const out = await ballBox();
    assert.equal(out.w, 52, 'the 52px ball');
    assert.ok(Math.abs(out.x - (t0.x - 45)) < 0.5 && Math.abs(out.y - t0.y) < 0.5, 'under the finger');
    await touch('touchEnd');
    await handleClean();
    assert.equal(await scrollTop(), scroll0, 'the slide did not scroll');
    await states();
    const idle = await ui();
    assert.equal(idle.state, 'idle');
    assert.equal(idle.overlay, 'none', 'no cursor while idle');
    await shot('idle');

    // ── Drag: the cursor shows 46px left of and above the ball; holding still presses; a drag selects; the lift copies ──
    const press1 = at(g, 8, 2);
    const finger1 = fingerFor(press1);
    await enter(finger1);
    const still = Date.now(); // right after the last move: the dwell presses 600 ms later (the checks and the screenshots below take their time)
    let view = await ui();
    assert.equal(view.state, 'drag');
    assert.equal(view.overlay, 'block', 'the cursor is shown');
    const ball1 = await ballBox();
    assert.ok(Math.abs(ball1.x - finger1.x) < 0.5 && Math.abs(ball1.y - finger1.y) < 0.5, 'the ball follows the finger');
    assert.ok(Math.abs(view.cursor.x - (ball1.x - 46)) < 0.5 && Math.abs(view.cursor.y - (ball1.y - 46)) < 0.5, `the cursor is 46px up and left (${JSON.stringify(view.cursor)})`);
    assert.deepEqual(view.line.map(Math.round), [view.cursor.x, view.cursor.y, ball1.x, ball1.y].map(Math.round), 'the dashed line joins them');
    // The cursor is the classic mouse pointer arrow: its tip at the mouse position (the group's origin), a light fill in a dark outline, about 9 x 13.5px.
    const arrow = await page.evaluate(() => {
      const g = document.querySelector('.h5-mouse-ball-cursor');
      const [outline, fill] = g.querySelectorAll('path');
      const box = fill.getBBox();
      return { d: fill.getAttribute('d'), same: outline.getAttribute('d') === fill.getAttribute('d'), outlineWidth: outline.getAttribute('stroke-width'), outlineFill: getComputedStyle(outline).fill, outlineStroke: getComputedStyle(outline).stroke,
        fill: getComputedStyle(fill).fill, box: [box.x, box.y, Math.round(box.width * 10) / 10, box.height], transform: g.getAttribute('transform') };
    });
    assert.deepEqual([arrow.d, arrow.same, arrow.outlineWidth, arrow.outlineFill, arrow.outlineStroke, arrow.fill], ['M0 0V12L3.075 9.225L5.175 13.5L6.975 12.675L4.95 8.475H8.775Z', true, '2.25', 'rgb(0, 0, 0)', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)'], `a light arrow in a dark outline (${JSON.stringify(arrow)})`);
    assert.deepEqual(arrow.box, [0, 0, 8.8, 13.5], 'about 9 x 13.5px (3/4 of the first 12 x 18) with the tip at the origin');
    assert.ok(!arrow.transform.includes('scale'), `not mirrored away from the edges (${arrow.transform})`);
    // The ball is the Android floating ball at 52px: the slate disc 80% opaque, the light ring, nothing in the middle (the wheel is the handle's), no shadow, no border.
    const disc = await page.evaluate(() => {
      const el = document.getElementById('h5-mouse-ball');
      const svg = el.querySelector('.h5-mouse-disc-svg');
      const b = svg.getBoundingClientRect();
      const ringEl = svg.querySelector('.h5-mouse-disc-ring');
      return { size: [Math.round(b.width), Math.round(b.height)], viewBox: svg.getAttribute('viewBox'), fill: getComputedStyle(svg.querySelector('.h5-mouse-disc')).fill, opacity: getComputedStyle(svg.querySelector('.h5-mouse-disc')).fillOpacity,
        ring: [ringEl.getAttribute('r'), ringEl.getAttribute('stroke-width'), getComputedStyle(ringEl).stroke], parts: svg.querySelectorAll('rect, line').length, shadow: getComputedStyle(el).boxShadow, border: getComputedStyle(el).borderTopWidth,
        bg: getComputedStyle(el).backgroundColor, opacityEl: getComputedStyle(el).opacity, dwell: getComputedStyle(el.querySelector('.h5-mouse-ball-ring circle')).stroke };
    });
    assert.deepEqual(disc.size, [52, 52], 'the 52px ball');
    assert.deepEqual([disc.viewBox, disc.fill, disc.opacity, disc.ring, disc.parts], ['-16 -16 32 32', 'rgb(50, 57, 70)', '0.8', ['14.625', '1.25', 'rgb(227, 232, 240)'], 0], 'the 32px ball scaled by 52/32: the slate disc at 80%, the light ring (1.25 and 0.75px times 52/32), an empty middle');
    assert.deepEqual([disc.shadow, disc.border, disc.bg, disc.opacityEl], ['none', '0px', 'rgba(0, 0, 0, 0)', '1'], 'no shadow, no border, no other fill');
    assert.equal(disc.dwell, 'rgb(144, 202, 249)', 'the dwell ring around it is the primary colour, as before');
    await shot('ball-out');
    assert.notEqual(view.dash, 'none');
    assert.equal(view.pressed, 'false');
    await page.waitForTimeout(200);
    view = await ui();
    if (Date.now() - still < 550) assert.equal(view.state, 'drag', 'not pressed before 600 ms');
    assert.ok(Number(view.ring) > 0, 'the ring fills while waiting');
    await shot('ball-dwell');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    assert.ok(Date.now() - still >= 500, `pressed only after 600 ms still (${Date.now() - still})`);
    view = await ui();
    assert.equal(view.state, 'pressed', 'pressed after 600 ms still');
    assert.equal(await page.locator('#h5-mouse-ball-status').innerText(), 'Selecting in the page', 'the pill says where the button went');
    assert.equal(view.pressed, 'true');
    assert.equal(view.ring, '1');
    assert.equal(view.color, 'rgb(144, 202, 249)', 'the cursor is blue while pressed');
    const pressedDisc = await page.evaluate(() => { const d = document.querySelector('#h5-mouse-ball .h5-mouse-disc'); return [getComputedStyle(d).fill, getComputedStyle(d).fillOpacity, getComputedStyle(document.querySelector('#h5-mouse-ball .h5-mouse-disc-ring')).stroke]; });
    assert.deepEqual(pressedDisc, ['rgb(21, 101, 192)', '1', 'rgb(227, 232, 240)'], 'the button is down: the disc is the notice blue, opaque, with the ring');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.h5-mouse-pointer-fill')).fill), 'rgb(144, 202, 249)', 'the pointer\'s fill is blue');
    await shot('ball-pressed');
    assert.equal(view.copyView, false, 'no copy view opened (the terminal has no long press any more)');
    await shot('press');
    const select1 = at(g, 12, 3);
    await glide(finger1, fingerFor(select1));
    view = await ui();
    assert.ok(view.selected > 0, 'xterm draws the selection while dragging');
    await shot('select');
    await touch('touchEnd');
    const glideTo = await page.evaluate(() => /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(document.getElementById('h5-mouse-ball').style.transform).slice(1).map(Number));
    const expected1 = `${ROW1.slice(8)}\n${ROW2.slice(0, 12)}`;
    await page.waitForFunction(() => window.copied.length === 1);
    assert.deepEqual(await copied(), [expected1], 'the lift copies the selection');
    assert.deepEqual(await page.evaluate(() => window.__oldBridge.slice()), [], 'nothing goes to an older app\'s tagentBall or tagentCopy: the copy is the page\'s own');
    const said = await notices();
    assert.deepEqual(said, [], 'the bar copied is the notice of every terminal copy of text with a Latin letter');
    assert.equal(await page.locator('#h5-clipboard-bar').getAttribute('data-kind'), 'copied');
    assert.equal(await page.locator('#h5-clipboard-title').textContent(), `Copied ${expected1.length} characters`);
    await page.locator('#h5-clipboard-cancel').tap();
    await page.locator('#h5-clipboard-bar').waitFor({ state: 'detached' });
    view = await ui();
    assert.ok(view.selected > 0, 'the highlight stays after the copy');
    assert.ok(Math.abs(glideTo[0] + 26 - handleHome.bar.x) < 1 && Math.abs(glideTo[1] + 26 - handleHome.bar.y) < 1 && Math.abs(glideTo[2] - 32 / 52) < 0.01, `it glides back to the handle, as wide as its disc (${glideTo})`);
    await dockedAgain();
    assert.deepEqual((await states()).slice(-3), ['pressed', 'glide', 'idle'], 'the ball glides back into the handle');
    await atRest();
    await shot('copied');

    // ── A touch on the handle during the glide works at once (a scroll, finger up = older) ──
    await toBottom();
    await enter({ x: 200, y: 300 });
    await touch('touchEnd');
    let t1 = await handlePoint();
    await touch('touchStart', t1.x, t1.y);
    const during = await page.evaluate(() => ({ state: document.getElementById('h5-mouse-ball').dataset.state, mouse: document.getElementById('h5-mouse-handle').dataset.mouse || '' }));
    assert.deepEqual(during, { state: 'idle', mouse: '' }, 'the glide is over at once and the handle has the new touch');
    const beforeScroll = await scrollTop();
    await glide(t1, { x: t1.x, y: t1.y - 120 }, { steps: 8 });
    await page.waitForFunction(top => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop < top, beforeScroll, { timeout: 3000 });
    await lift();
    await scrollDone();
    await toBottom();
    await atRest();
    await states();

    // ── The edge rule: the cursor reaches the last column while the finger is still 36px short of the edge ──
    // The rows are those of the screen at the bottom of the history: on a loaded machine the scrolling of the step before can still be settling, so the
    // viewport is brought to the bottom and held there for two reads in a row before the grid is used.
    await toBottom();
    await page.waitForFunction(() => {
      const view = document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport');
      const bottom = view.scrollTop + view.clientHeight >= view.scrollHeight - 1;
      const same = window.__lastTop === view.scrollTop;
      window.__lastTop = view.scrollTop;
      if (!bottom) view.scrollTop = 1e9;
      return bottom && same;
    }, null, { polling: 200, timeout: 10000 });
    const press2 = at(g, 3, 4);
    await enter(fingerFor(press2));
    await page.waitForTimeout(800);
    assert.equal((await ui()).state, 'pressed');
    const edgeFinger = { x: 390 - 36, y: fingerFor(press2).y };
    await glide(fingerFor(press2), edgeFinger, { steps: 12 });
    view = await ui();
    assert.ok(view.cursor.x >= g.left + (g.cols - 0.5) * g.cw, `the cursor is over the last column (${view.cursor.x}, last column from ${g.left + (g.cols - 1) * g.cw})`);
    // The arrow is 9px wide since 2026-12-10, so at the last column it still fits inside the terminal box (whose right edge is 10px past the last
    // column: the scrollbar's strip): not mirrored, and its body is not cut off. The mirroring is unit-tested (test/mouse-ball-model.test.js).
    const boxRight = await page.evaluate(() => document.getElementById('h5-terminal').getBoundingClientRect().right);
    assert.ok(view.cursor.x + 8.775 + 1.125 <= boxRight + 1e-6, `at the last column the whole arrow is inside the terminal box (${view.cursor.x} + 9.9 <= ${boxRight})`);
    assert.doesNotMatch(await page.evaluate(() => document.querySelector('.h5-mouse-ball-cursor').getAttribute('transform')), /scale\(-1/, 'and it is not mirrored while it fits');
    const tipBox = await page.evaluate(() => { const b = document.querySelector('.h5-mouse-pointer-fill').getBoundingClientRect(); return { left: b.left, right: b.right, bottom: b.bottom }; });
    assert.ok(tipBox.right <= 390 + 0.5 && tipBox.left >= 0, `the whole arrow is on the screen (${JSON.stringify(tipBox)})`);
    await shot('edge');
    await touch('touchEnd');
    await page.waitForFunction(() => window.copied.length === 2);
    assert.equal((await copied())[1], `${'W'.repeat(g.cols - 4)}Z`, 'the selection runs to the last column');
    await notices();
    await dockedAgain();

    // ── A drag without the dwell copies nothing ──
    await page.evaluate(() => document.querySelector('.h5-xterm:not([hidden])').dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await enter({ x: 200, y: 200 }, { steps: 10, ms: 50 });
    await glide({ x: 200, y: 200 }, { x: 150, y: 300 }, { steps: 6, ms: 50 });
    await shot('drag');
    await touch('touchEnd');
    await page.waitForTimeout(200);
    assert.equal((await copied()).length, 2, 'a plain drag only moves the cursor: nothing copied');
    await dockedAgain();

    // ── A cancelled touch copies nothing and leaves no selection ──
    await enter(fingerFor(press1));
    await page.waitForTimeout(800);
    assert.equal((await ui()).state, 'pressed');
    await glide(fingerFor(press1), fingerFor(select1));
    assert.ok((await ui()).selected > 0);
    await touch('touchCancel');
    await page.waitForTimeout(200);
    assert.equal((await copied()).length, 2, 'a cancelled touch copies nothing');
    await dockedAgain();
    assert.equal((await ui()).selected, 0, 'and leaves no selection');

    // ── The pointer near the bottom edge is mirrored upward: the whole arrow stays on the screen ──
    const termBottom = await page.evaluate(() => document.getElementById('h5-terminal').getBoundingClientRect().bottom);
    await enter({ x: 200, y: 200 }, { steps: 10 });
    await glide({ x: 200, y: 200 }, { x: 200, y: termBottom - 30 }, { steps: 10 });
    assert.match(await page.evaluate(() => document.querySelector('.h5-mouse-ball-cursor').getAttribute('transform')), /scale\(1 -1\)$/, 'at the last row the pointer is mirrored so its body is not cut off at the bottom');
    const arrowBox = await page.evaluate(() => { const b = document.querySelector('.h5-mouse-pointer-fill').getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; });
    assert.ok(arrowBox.bottom <= termBottom + 0.5 && arrowBox.top >= 0, `the whole arrow is above the bottom of the terminal (${JSON.stringify(arrowBox)} vs ${termBottom})`);
    await shot('edge-bottom');
    await touch('touchCancel');
    await page.waitForTimeout(200);
    await dockedAgain();
    assert.equal((await copied()).length, 2, 'nothing copied');

    // ── The terminal does not scroll under the ball; a held button near the top edge scrolls it, the selection keeps its start ──
    await emit(`\r\n${Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\r\n')}`);
    await toBottom(); // the output since the history above follows only a view at the bottom
    const bottom = await scrollTop();
    assert.ok(bottom > 0, 'there is history above');
    await enter({ x: 250, y: 150 }, { steps: 10 });
    await glide({ x: 250, y: 150 }, { x: 250, y: 600 }, { steps: 10 });
    await touch('touchEnd');
    await page.waitForTimeout(200);
    assert.equal(await scrollTop(), bottom, 'dragging the ball does not scroll the terminal');
    await dockedAgain();
    const g2 = await grid();
    const midRow = Math.floor(g2.rows / 2);
    const lineAt = row => page.evaluate(row => document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div')[row].textContent.trim(), midRow);
    const pressedLine = Number((await lineAt(midRow)).replace(/\D+/g, ''));
    const press3 = at(g2, 0, midRow);
    await enter(fingerFor(press3));
    await page.waitForTimeout(800);
    assert.equal((await ui()).state, 'pressed');
    assert.equal(await scrollTop(), bottom, 'holding still does not scroll');
    const nearTop = { x: press3.x + 46 + 20, y: g2.top + 4 + 46 };
    await glide(fingerFor(press3), nearTop);
    await page.waitForTimeout(700);
    const scrolled = await scrollTop();
    assert.ok(scrolled < bottom - g2.ch * 5, `a held button near the top edge scrolls back (${bottom} -> ${scrolled})`);
    await touch('touchEnd');
    await page.waitForFunction(() => window.copied.length === 3);
    const text3 = (await copied())[2];
    const numbers = text3.split('\n').map(row => Number(row.replace(/\D+/g, '')));
    assert.ok(numbers.length > 8, `several lines are copied (${numbers.length})`);
    assert.equal(numbers.at(-1), pressedLine - 1, `the selection still ends where the button went down (line ${pressedLine}, the boundary before its first column)`);
    assert.ok(numbers[0] < pressedLine - 8, 'and starts at an older line');
    await notices();
    await dockedAgain();

    // ── A write the browser refuses: the copy bar, as for the double tap ──
    await page.evaluate(() => { window.refuse = true; });
    await enter(fingerFor(at(g2, 0, 2)));
    await page.waitForTimeout(800);
    await glide(fingerFor(at(g2, 0, 2)), fingerFor(at(g2, 6, 2)));
    await touch('touchEnd');
    await page.locator('#h5-clipboard-bar').waitFor({ state: 'visible' });
    assert.match(await page.locator('#h5-clipboard-bar').textContent(), /Press Copy to finish copying/);
    await page.evaluate(() => { window.refuse = false; });
    await page.locator('#h5-clipboard-bar button', { hasText: /^Copy$/ }).tap();
    await page.waitForFunction(() => window.copied.length === 4);
    assert.match((await copied())[3], /^line \d/, 'its Copy writes the selection');
    await notices();

    // ── A paragraph that a program wrapped itself (hard line breaks at the width) is copied as one line ──
    const gw = await grid();
    const words = 'She worked hard to accomplish her goal before the deadline and then wrote down every step so that nobody else would have to guess how it was done'.split(' ');
    const wrapped = [];
    let current = '';
    for (const word of words) {
      if (current && current.length + 1 + word.length > gw.cols) { wrapped.push(current); current = word; } else current = current ? `${current} ${word}` : word;
    }
    wrapped.push(current);
    assert.ok(wrapped.length >= 3, `the paragraph wraps over several rows (${wrapped.length})`);
    await emit(`\x1b[2J\x1b[H\r\n\r\n\r\n\r\n${wrapped.join('\r\n')}\r\n$ `); // from row 4: the first rows are the zone where a held button scrolls
    await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; }); // the earlier checks left the view scrolled back
    await page.waitForTimeout(200);
    const firstRow = 4;
    const lastRow = firstRow + wrapped.length - 1;
    await enter(fingerFor(at(gw, 0, firstRow)));
    await page.waitForTimeout(800);
    await glide(fingerFor(at(gw, 0, firstRow)), fingerFor(at(gw, wrapped.at(-1).length, lastRow)));
    await touch('touchEnd');
    await page.waitForFunction(() => window.copied.length === 5);
    assert.equal((await copied())[4], words.join(' '), 'the rows the program cut are one line again, with one space at each break');
    await notices();
    await dockedAgain();

    // ── A program with mouse reporting on (drag tracking, SGR): with the default (the device's choice not 'off') the ball drives the program's own selection ──
    assert.deepEqual(await programSwitch(), { before: 'true', shown: 'true' }, 'the switch is on by default');
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-mouse-ball-program')), null, 'with no key stored');
    await emit(`\x1b[2J\x1b[HMOUSE MODE\r\n${ROW1}\r\n${ROW2}\r\n`);
    await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
    await page.evaluate(() => document.querySelector('.h5-xterm:not([hidden])').dispatchEvent(new MouseEvent('click', { bubbles: true }))); // no old highlight
    await emit('\x1b[?1000h\x1b[?1002h\x1b[?1006h');
    let gm = await grid();
    const mid = (col, row) => ({ x: gm.left + (col + 0.5) * gm.cw, y: gm.top + (row + 0.5) * gm.ch }); // the middle of a cell
    // The SGR mouse reports the page sent since `from`: [button, col, row, 'M' (press, motion) or 'm' (release)], 1-based screen cells.
    const sentCount = () => page.evaluate(() => window.sockets.at(-1).sent.length);
    const reports = from => page.evaluate(from => window.sockets.at(-1).sent.slice(from).flatMap(item => [...item.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g)].map(m => [Number(m[1]), Number(m[2]), Number(m[3]), m[4]])), from);
    const pageScroll = await scrollTop();
    let from = await sentCount();
    const copiesBefore = (await copied()).length;
    await enter(fingerFor(mid(8, 6)));
    assert.deepEqual(await reports(from), [], 'moving the ball without the button sends nothing');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    view = await ui();
    assert.equal(await page.locator('#h5-mouse-ball').getAttribute('data-mode'), 'program', 'the button went to the program');
    assert.equal(await page.locator('#h5-mouse-ball-status').innerText(), 'Mouse sent to the program', 'the pill says so');
    assert.equal(view.color, 'rgb(144, 202, 249)', 'the same pressed look');
    assert.deepEqual(await reports(from), [[0, 9, 7, 'M']], 'the press at the dwell, at the cursor cell; no hover in mode 1002');
    await glide(fingerFor(mid(8, 6)), fingerFor(mid(14, 8)));
    let sent = await reports(from);
    assert.ok(sent.slice(1).length >= 2 && sent.slice(1).every(r => r[0] === 32 && r[3] === 'M'), `motions with the left button held (${JSON.stringify(sent)})`);
    assert.deepEqual(sent.at(-1), [32, 15, 9, 'M'], 'the last motion is at the cursor cell');
    view = await ui();
    assert.equal(view.selected, 0, 'no page selection: the program draws its own');
    await shot('program');
    await touch('touchEnd');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'idle');
    sent = await reports(from);
    assert.deepEqual(sent.at(-1), [0, 15, 9, 'm'], 'the release at the lift');
    assert.equal(sent.filter(r => r[3] === 'm').length, 1, 'one release');
    // The program copies on the release (OSC 52): the lift counted as the gesture, so it is written at once; the bar copied (Translate / Dismiss) is its notice.
    await emit(`\x1b]52;c;${Buffer.from('program copy').toString('base64')}\x07`);
    await page.waitForFunction(n => window.copied.length === n + 1, copiesBefore);
    assert.deepEqual((await copied()).slice(copiesBefore), ['program copy'], 'only the program copied; the ball did not');
    assert.deepEqual(await notices(), []);
    assert.equal(await page.locator('#h5-clipboard-bar').getAttribute('data-kind'), 'copied', 'the bar copied, no request bar');
    assert.equal(await page.locator('#h5-clipboard-title').textContent(), 'Copied 12 characters');
    await page.locator('#h5-clipboard-cancel').tap();
    await page.locator('#h5-clipboard-bar').waitFor({ state: 'detached' });
    assert.equal(await scrollTop(), pageScroll, 'the page did not scroll');
    // Without a recent gesture the same kind of copy waits on the request bar (what the lift's gesture mark avoided above).
    await page.waitForTimeout(1600);
    await emit(`\x1b]52;c;${Buffer.from('later copy').toString('base64')}\x07`);
    await page.locator('#h5-clipboard-bar').waitFor({ state: 'visible' });
    await page.locator('#h5-clipboard-bar button', { hasText: /^Cancel$/ }).tap();
    await page.locator('#h5-clipboard-bar').waitFor({ state: 'detached' });
    await page.waitForTimeout(300); // the terminal takes its height back
    gm = await grid();
    assert.equal((await copied()).length, copiesBefore + 1);
    await dockedAgain();

    // The edge scroll sends wheel steps at the cursor to the program; the page view does not move.
    from = await sentCount();
    await enter(fingerFor(mid(5, 8)));
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    await glide(fingerFor(mid(5, 8)), { x: mid(5, 0).x + 46, y: gm.top + 4 + 46 });
    await page.waitForTimeout(500);
    sent = await reports(from);
    const wheelUps = sent.filter(r => r[0] === 64);
    assert.ok(wheelUps.length >= 3, `wheel-up reports near the top edge (${JSON.stringify(sent)})`);
    const zoneRows = Math.floor(24 / gm.ch) + 1; // the rows of the 24px scroll zone (1-based)
    assert.ok(wheelUps.every(r => r[1] === 6 && r[2] <= zoneRows && r[3] === 'M'), `at the cursor, in the zone (${JSON.stringify(wheelUps)})`);
    assert.equal(wheelUps.at(-1)[2], 1, 'the last ones on the first row');
    assert.equal(await scrollTop(), pageScroll, 'the page view stays: the program scrolls its own');
    assert.equal((await ui()).selected, 0);
    await touch('touchEnd');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'idle');
    assert.equal((await reports(from)).at(-1)[3], 'm', 'released at the lift');
    await dockedAgain();

    // The program turns mouse reporting off in the middle of a gesture: the gesture stays the program's (no page selection, no copy).
    from = await sentCount();
    await enter(fingerFor(mid(8, 1)));
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    assert.deepEqual(await reports(from), [[0, 9, 2, 'M']]);
    await emit('\x1b[?1000l\x1b[?1002l\x1b[?1006l');
    await glide(fingerFor(mid(8, 1)), fingerFor(mid(12, 2)));
    assert.equal(await page.locator('#h5-mouse-ball').getAttribute('data-mode'), 'program', 'the mode of the press is kept');
    assert.equal((await ui()).selected, 0, 'no page selection in the middle of the gesture');
    await touch('touchEnd');
    await page.waitForTimeout(200);
    assert.deepEqual(await reports(from), [[0, 9, 2, 'M']], 'xterm drops what the program no longer asks for');
    assert.equal((await copied()).length, copiesBefore + 1, 'nothing copied');
    await dockedAgain();

    // ── The bytes of a real mouse: with any-event tracking (1003) and focus reports (1004) the ball sends what a mouse would ──
    // Seen with a real mouse in this page: a hover at the cell first, ESC[I when the click focuses the terminal, the press, drags, the release.
    await emit(`\x1b[2J\x1b[H\r\nMOUSE MODE\r\n${ROW1}\r\n${ROW2}\r\n\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1004h\x1b[?1006h`);
    await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; if (document.activeElement) document.activeElement.blur(); });
    await page.waitForTimeout(200);
    gm = await grid();
    // Every mouse report and focus report the page sent since `from`, in order: [button, col, row, M/m] or 'I' / 'O'.
    const events = from => page.evaluate(from => window.sockets.at(-1).sent.slice(from).flatMap(item => [...item.matchAll(/\x1b\[<(\d+);(\d+);(\d+)([Mm])|\x1b\[([IO])/g)]
      .map(m => (m[5] ? m[5] : [Number(m[1]), Number(m[2]), Number(m[3]), m[4]]))), from);
    from = await sentCount();
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.h5-xterm:not([hidden]) textarea')), false, 'the terminal has no focus');
    await enter(fingerFor(mid(8, 6)));
    let seen = await events(from);
    assert.ok(seen.length >= 2 && seen.every(e => Array.isArray(e) && e[0] === 35 && e[3] === 'M'), `hover moves with no button while the ball is out (${JSON.stringify(seen)})`);
    assert.deepEqual(seen.at(-1), [35, 9, 7, 'M'], 'the last hover at the cursor cell');
    assert.equal(new Set(seen.map(e => `${e[1]};${e[2]}`)).size, seen.length, 'one hover per cell');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    seen = await events(from);
    const press = seen.findIndex(e => Array.isArray(e) && e[0] === 0);
    assert.ok(press > 0, `a press (${JSON.stringify(seen)})`);
    assert.deepEqual(seen.slice(press - 1), ['I', [0, 9, 7, 'M']], 'the focus, then the press at the hovered cell');
    assert.equal(seen.filter(e => e === 'I').length, 1, 'one focus report');
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.h5-xterm:not([hidden]) textarea')), true, 'the terminal has the focus');
    await glide(fingerFor(mid(8, 6)), fingerFor(mid(14, 8)));
    await touch('touchEnd');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'idle');
    await page.waitForTimeout(200);
    seen = await events(from);
    const after = seen.slice(press + 1);
    assert.ok(after.length >= 3 && after.slice(0, -1).every(e => Array.isArray(e) && e[0] === 32 && e[3] === 'M'), `drags with the button held (${JSON.stringify(after)})`);
    assert.deepEqual(after.at(-1), [0, 15, 9, 'm'], 'the release at the lift, and nothing after it');
    await dockedAgain();
    // A second press while the terminal has the focus: no focus report again.
    await page.waitForTimeout(1600); // past the gesture window of the lift above
    from = await sentCount();
    await enter(fingerFor(mid(5, 3)));
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    await touch('touchEnd');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'idle');
    seen = await events(from);
    assert.ok(!seen.includes('I') && seen.some(e => e[0] === 0 && e[3] === 'M') && seen.at(-1)[3] === 'm', `the focus was there already (${JSON.stringify(seen)})`);
    await dockedAgain();
    await emit('\x1b[?1003l\x1b[?1004l');

    // Switched off in the More menu: the page selects even while the program has mouse reporting on (the default; Claude Code did not select with
    // the synthetic mouse of the ball), so the text is chosen and copied by the page and nothing reaches the program.
    assert.deepEqual(await programSwitch(false), { before: 'true', shown: 'false' }, 'the switch turns off');
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-mouse-ball-program')), 'off', 'kept for this device');
    await emit(`\x1b[2J\x1b[H\r\nMOUSE MODE\r\n${ROW1}\r\n${ROW2}\r\n\x1b[?1000h\x1b[?1002h\x1b[?1006h`);
    await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
    await page.waitForTimeout(200);
    gm = await grid();
    from = await sentCount();
    await enter(fingerFor(at(gm, 8, 2)));
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    assert.equal(await page.locator('#h5-mouse-ball').getAttribute('data-mode'), 'page', 'reporting on, switch off: the page gets the button');
    assert.equal(await page.locator('#h5-mouse-ball-status').innerText(), 'Selecting in the page');
    await glide(fingerFor(at(gm, 8, 2)), fingerFor(at(gm, 12, 3)));
    assert.ok((await ui()).selected > 0, 'the page draws its selection');
    await touch('touchEnd');
    await page.waitForFunction(n => window.copied.length === n + 2, copiesBefore);
    assert.equal((await reports(from)).length, 0, 'nothing is sent to the program');
    await notices();
    await dockedAgain();
    await emit('\x1b[?1000l\x1b[?1002l\x1b[?1006l');

    // Reporting off: the page selection and copy work again (the request bar above changed the terminal's height for a while: fresh text and cells).
    await emit(`\x1b[2J\x1b[H\r\nMOUSE MODE\r\n${ROW1}\r\n${ROW2}\r\n`);
    await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
    await page.waitForTimeout(200);
    gm = await grid();
    from = await sentCount();
    await enter(fingerFor(at(gm, 8, 2)));
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    assert.equal(await page.locator('#h5-mouse-ball').getAttribute('data-mode'), 'page');
    await glide(fingerFor(at(gm, 8, 2)), fingerFor(at(gm, 12, 3)));
    assert.ok((await ui()).selected > 0, 'the page draws its selection again');
    await pastDuplicateWindow();
    await touch('touchEnd');
    await page.waitForFunction(n => window.copied.length === n + 3, copiesBefore);
    assert.equal((await copied()).at(-1), expected1, 'and the lift copies it');
    assert.deepEqual(await reports(from), [], 'no mouse reports');
    await notices();
    await dockedAgain();

    // ── A full-screen program (the alternate buffer): the handle scrolls the program with wheel events; the ball comes out the same way ──
    await emit(`\x1b[?1049h\x1b[H\x1b[2JSPRING\r\n${ROW1}\r\n${ROW2}\r\n`);
    await page.waitForFunction(() => window.H5UI && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows').textContent.includes('SPRING'));
    const gs = await grid();
    const sentText = from => page.evaluate(from => window.sockets.at(-1).sent.slice(from).filter(item => !item.startsWith('{')).join(''), from);
    // Without mouse mode xterm turns the wheel steps into arrow keys: finger down (later lines), down arrows; finger up (older lines), up arrows.
    let ts = await handlePoint();
    from = await sentCount();
    await touch('touchStart', ts.x, ts.y);
    await glide(ts, { x: ts.x, y: ts.y + 120 }, { steps: 8 });
    await page.waitForFunction(from => window.sockets.at(-1).sent.slice(from).some(item => /\x1b[\[O]B/.test(item)), from, { timeout: 3000 });
    await lift();
    await scrollDone();
    await atRest();
    let arrows = await sentText(from);
    assert.ok(/^(\x1b[\[O]B)+$/.test(arrows), `finger down: only down arrows to the program (${JSON.stringify(arrows)})`);
    assert.ok(arrows.length / 3 >= 20 && arrows.length / 3 <= 24, `one arrow per line: 3 x 105px of finger travel is about 21 lines of this terminal (${arrows.length / 3})`);
    const settled = await sentCount();
    await page.waitForTimeout(300);
    assert.equal(await sentCount(), settled, 'nothing more after the lift');
    from = await sentCount();
    ts = await handlePoint();
    await touch('touchStart', ts.x, ts.y);
    await glide(ts, { x: ts.x, y: ts.y - 120 }, { steps: 8 });
    await page.waitForFunction(from => window.sockets.at(-1).sent.slice(from).some(item => /\x1b[\[O]A/.test(item)), from, { timeout: 3000 });
    await lift();
    await scrollDone();
    await atRest();
    arrows = await sentText(from);
    assert.ok(/^(\x1b[\[O]A)+$/.test(arrows), `finger up: only up arrows (${JSON.stringify(arrows)})`);
    // With mouse reporting on, the same drag reaches the program as SGR wheel reports (64 up, 65 down; finger down is 65), and the page's view does not move.
    await emit('\x1b[?1000h\x1b[?1006h');
    from = await sentCount();
    ts = await handlePoint();
    await touch('touchStart', ts.x, ts.y);
    await glide(ts, { x: ts.x, y: ts.y + 120 }, { steps: 8 });
    await page.waitForFunction(from => window.sockets.at(-1).sent.slice(from).some(item => /\x1b\[<65;/.test(item)), from, { timeout: 3000 });
    await lift();
    await scrollDone();
    await atRest();
    const wheelReports = (await reports(from)).filter(r => r[0] === 64 || r[0] === 65);
    assert.ok(wheelReports.length > 0 && wheelReports.every(r => r[0] === 65 && r[3] === 'M'), `wheel-down reports (${JSON.stringify(wheelReports)})`);
    assert.ok(wheelReports.every(r => Math.abs(r[1] - Math.ceil(gs.cols / 2)) <= 1), `at the middle column of the visible terminal (${JSON.stringify(wheelReports)})`);
    await emit('\x1b[?1000l\x1b[?1006l');
    await states();
    // Stretched and let go: nothing reaches the program (no wheel steps, no arrow keys).
    ts = await handlePoint();
    from = await sentCount();
    await touch('touchStart', ts.x, ts.y);
    await glide(ts, { x: ts.x - 25, y: ts.y + 3 }, { steps: 5 });
    assert.equal(await page.evaluate(() => document.getElementById('h5-mouse-ball').dataset.state), 'stretch');
    await page.waitForTimeout(300);
    await touch('touchEnd');
    await handleClean();
    assert.equal(await sentCount(), from, 'the stretch sends nothing to the program');
    // Out, pressed, selected, copied, back.
    await enter(fingerFor(at(gs, 8, 1)));
    assert.equal(await sentCount(), from, 'nothing sent while the ball is out');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    assert.equal(await page.locator('#h5-mouse-ball').getAttribute('data-mode'), 'page', 'no mouse reporting: the page selects');
    await glide(fingerFor(at(gs, 8, 1)), fingerFor(at(gs, 12, 2)));
    await shot('spring');
    await pastDuplicateWindow();
    await touch('touchEnd');
    await page.waitForFunction(n => window.copied.length === n + 4, copiesBefore);
    assert.equal((await copied()).at(-1), expected1, 'the same copy in the full-screen program');
    await notices();
    await atRest();
    assert.equal(await sentCount(), from, 'nothing was sent to the program');
    await emit('\x1b[?1049l');


    // (The ball-state observer also fires on the handle's own data-state, which can log the ball's 'idle' once: the checks for 'no ball' leave it out.)
    // ── The mouse handle: a long press moves it, the lift snaps it to the nearest edge; on the left edge everything is mirrored ──
    await emit(`\x1b[2J\x1b[H\r\nHANDLE TEST\r\n${ROW1}\r\n${ROW2}\r\n$ `);
    await toBottom();
    await states();
    await page.evaluate(() => window.copied.splice(0));
    const gh = await grid();
    hd = await handleBox();
    assert.deepEqual([hd.side, Math.round(hd.bar.y)], ['right', Math.round(handleHome.bar.y)], 'still at its default place');
    // A long press (500 ms still): the handle is picked up (1.1 times larger, a primary ring) and the pill shows; it follows the finger in 2D.
    const tickedBefore = await page.evaluate(() => window.__h5KeyTicks || 0);
    await touch('touchStart', hd.bar.x, hd.bar.y);
    await page.waitForTimeout(250);
    assert.equal((await handleBox()).state, 'idle', 'not before 500 ms');
    await touch('touchMove', hd.bar.x - 2, hd.bar.y + 2); // within the 6px slop: still a hold
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'move', null, { timeout: 2000 });
    const gestureBeforeMove = (await gesture()).length;
    let hm = await handleBox();
    assert.ok(Math.abs(hm.bar.w - 35.2) < 0.01 && Math.abs(hm.bar.h - 35.2) < 0.01, `1.1 times larger (${hm.bar.w})`);
    assert.deepEqual([hm.bar.fill, hm.bar.fillOpacity, hm.bar.moveRing, hm.bar.shadow], ['rgb(58, 66, 80)', '1', 'inline', 'none'], 'opaque and lighter, with the primary ring on the rim, no shadow');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#h5-mouse-handle .h5-mouse-disc-move')).stroke), 'rgb(144, 202, 249)', 'the ring is the primary colour');
    assert.equal(await page.locator('#h5-mouse-handle-guides').count(), 0, 'no dashed guides: it is placed anywhere');
    const pill = page.locator('#h5-mouse-handle-pill');
    assert.equal(await pill.isVisible(), true);
    assert.equal(await pill.textContent(), 'Let go to place it here');
    await glide({ x: hd.bar.x - 2, y: hd.bar.y + 2 }, { x: 100, y: 300 }, { steps: 10 });
    await handleAt({ x: 100 + 2, y: 300 - 2 }, 1.5);
    hm = await handleBox();
    assert.ok(Math.abs(hm.bar.x - (100 + 2)) < 1.5 && Math.abs(hm.bar.y - (300 - 2)) < 1.5, `it follows the finger (${JSON.stringify(hm.bar)})`);
    assert.equal((await gesture()).length, gestureBeforeMove, 'nothing is sent while the handle is moved');
    assert.deepEqual((await states()).filter(name => name !== 'idle'), [], 'no ball while it is moved');
    const pillBox = await pill.boundingBox();
    assert.ok(pillBox.y > hm.bar.y + hm.bar.h || pillBox.y + pillBox.height < hm.bar.y, `the pill does not cover the disc being carried (${JSON.stringify(pillBox)} vs ${JSON.stringify(hm.bar)})`);
    await shot('handle-move');
    // Kept inside the terminal on every side, the whole disc: not into the key row, not over the header, not past either edge.
    await glide({ x: 100, y: 300 }, { x: 100, y: hd.box.bottom + 60 }, { steps: 6 });
    await handleAt({ y: hd.box.bottom - 20 });
    hm = await handleBox();
    assert.ok(Math.abs(hm.bar.y + 20 - hd.box.bottom) < 0.5, `kept above the bottom of the terminal (${hm.bar.y})`);
    await glide({ x: 100, y: hd.box.bottom + 60 }, { x: 100, y: 10 }, { steps: 8 });
    await handleAt({ y: hd.box.top + 20 });
    hm = await handleBox();
    assert.ok(Math.abs(hm.bar.y - 20 - hd.box.top) < 0.5, `kept below the header (${hm.bar.y}, box ${JSON.stringify(hd.box)})`);
    await glide({ x: 100, y: 10 }, { x: 600, y: 300 }, { steps: 8 });
    await handleAt({ x: hd.box.right - 20 });
    hm = await handleBox();
    assert.ok(Math.abs(hm.bar.x + 20 - hd.box.right) < 0.5, `kept inside the right edge (${hm.bar.x})`);
    await glide({ x: 600, y: 300 }, { x: -200, y: 300 }, { steps: 8 });
    await handleAt({ x: hd.box.left + 20 });
    hm = await handleBox();
    assert.ok(Math.abs(hm.bar.x - 20 - hd.box.left) < 0.5, `kept inside the left edge (${hm.bar.x})`);
    await glide({ x: -200, y: 300 }, { x: 160, y: 300 }, { steps: 6 });
    await handleAt({ x: 160 + 2, y: 300 - 2 }, 1.5);
    await touch('touchEnd');
    // Let go: it stays where the finger left it (no snap to an edge), and the place is kept for this device.
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 }); // the lift is handled when the page's main thread gets to it
    assert.equal((await handleBox()).state, 'idle', 'back to rest at once: no glide to an edge');
    assert.equal(await pill.isVisible(), false, 'the pill goes');
    hd = await handleBox();
    assert.equal(hd.bar.w, 32, 'back to its size');
    assert.ok(Math.abs(hd.bar.x - (160 + 2)) < 1.5 && Math.abs(hd.bar.y - (300 - 2)) < 1.5, `it stays where it was let go (${JSON.stringify(hd.bar)})`);
    assert.equal(hd.side, 'left', 'nearer to the left edge');
    assert.ok(hd.hit.x >= hd.box.left && hd.hit.x + hd.hit.w <= hd.box.right && hd.touched === false, 'the touch box inside the terminal');
    let kept = JSON.parse(await page.evaluate(() => localStorage.getItem('h5-mouse-handle')));
    assert.deepEqual(Object.keys(kept).sort(), ['x', 'y'], 'the place is { x, y }');
    assert.ok(Math.abs(kept.x - (hd.bar.x - hd.box.left) / (hd.box.right - hd.box.left)) < 0.002 && Math.abs(kept.y - (hd.bar.y - hd.box.top) / (hd.box.bottom - hd.box.top)) < 0.002, `kept as fractions of the terminal (${JSON.stringify(kept)})`);
    assert.deepEqual((await states()).filter(name => name !== 'idle'), [], 'no ball from the move');
    assert.deepEqual(await copied(), [], 'nothing copied by the move');
    await shot('handle-free');
    // At rest in the middle of the screen the app is told the box itself: no widening to an edge.
    await page.waitForFunction(count => window.__gesture.length > count, gestureBeforeMove);
    const gestureFree = (await gesture()).at(-1);
    assert.equal(gestureFree, gestureOf({ x: hd.hit.x, y: hd.hit.y, w: hd.hit.w, h: hd.hit.h }), 'the handle\'s place away from the edges is reported as the box');
    assert.equal(gestureFree.split(',')[2], '44', `not widened (${gestureFree})`);
    // The same fractions after a rotation-like resize: the handle follows the area and stays inside.
    // A second long press: let go past the left edge, it stays inside it (the left edge of the terminal, 4px in), and the place is kept there.
    await touch('touchStart', hd.bar.x, hd.bar.y);
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'move', null, { timeout: 2000 });
    await glide({ x: hd.bar.x, y: hd.bar.y }, { x: 0, y: 298 }, { steps: 6 });
    await touch('touchEnd');
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 });
    hd = await handleBox();
    assert.deepEqual([hd.side, hd.bar.w], ['left', 32]);
    assert.ok(Math.abs(hd.bar.x - (hd.box.left + 20)) < 0.5 && Math.abs(hd.bar.y - 298) < 1.5, `at the left edge, 4px in (${JSON.stringify(hd.bar)})`);
    kept = JSON.parse(await page.evaluate(() => localStorage.getItem('h5-mouse-handle')));
    assert.ok(Math.abs(kept.x - 20 / 390) < 0.002, `x kept at the left edge (${JSON.stringify(kept)})`);
    await shot('handle-left');
    // At rest on the left edge the app is told the new place: from x 0.
    await page.waitForFunction(count => window.__gesture.length > count, gestureBeforeMove);
    await page.waitForFunction(count => (window.__gesture.at(-1) || '').startsWith('0,') && window.__gesture.length > count, 0);
    const gestureLeft = (await gesture()).at(-1);
    assert.equal(gestureLeft, gestureOf({ x: hd.hit.x, y: hd.hit.y, w: hd.hit.w, h: hd.hit.h }), 'the handle\'s place at the left edge is reported');
    assert.ok(gestureLeft.startsWith('0,'), `from the left edge of the view (${gestureLeft})`);
    // On the left edge a slide to the left pulls the ball out too (the handle is on no side).
    await touch('touchStart', hd.bar.x + 20, hd.bar.y);
    await glide({ x: hd.bar.x + 20, y: hd.bar.y }, { x: hd.bar.x - 4, y: hd.bar.y + 2 }, { steps: 4 });
    assert.equal(await page.evaluate(() => document.getElementById('h5-mouse-ball').dataset.state), 'stretch', 'a slide to the left stretches the handle');
    await touch('touchEnd');
    await handleClean();
    assert.deepEqual((await states()).filter(name => name !== 'idle'), ['stretch', 'glide'], 'it glides back');
    // A vertical drag on the left handle scrolls as on the right one.
    await emit(`${Array.from({ length: 120 }, (_, i) => `left ${i + 1}`).join('\r\n')}\r\n$ `);
    await toBottom();
    const leftTop = await scrollTop();
    await touch('touchStart', hd.bar.x, hd.bar.y);
    await glide({ x: hd.bar.x, y: hd.bar.y }, { x: hd.bar.x, y: hd.bar.y - 120 }, { steps: 8 }); // finger up: older lines
    assert.equal((await handleBox()).state, 'scroll');
    await page.waitForFunction(top => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop < top - 20, leftTop, { timeout: 3000 });
    await lift();
    await scrollDone();
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 });
    const leftBack = await handleBox();
    assert.ok(leftBack.side === 'left' && Math.abs(leftBack.bar.x - hd.bar.x) < 0.5 && Math.abs(leftBack.bar.y - hd.bar.y) < 0.5, 'back at its place on the left edge');
    assert.deepEqual((await states()).filter(name => name !== 'idle'), [], 'no mouse from the scroll');
    await emit(`\x1b[2J\x1b[H\r\nHANDLE TEST\r\n${ROW1}\r\n${ROW2}\r\n$ `);
    await toBottom();
    await touch('touchStart', hd.bar.x, hd.bar.y);
    await glide({ x: hd.bar.x, y: hd.bar.y }, { x: hd.bar.x + 25, y: hd.bar.y }, { steps: 5 });
    hp = await page.evaluate(() => ({ state: document.getElementById('h5-mouse-ball').dataset.state, progress: Number(document.getElementById('h5-mouse-ball').dataset.progress) }));
    const headX = (await ballBox()).x;
    assert.equal(hp.state, 'stretch');
    assert.ok(Math.abs(hp.progress - 25 / 40) < 0.03, `progress 25 / 40 to the right (${hp.progress})`);
    assert.ok(headX >= hd.bar.x && Math.abs(headX - (hd.bar.x + 25)) < 0.5, `the head under the finger, never left of the handle (${headX})`);
    await glide({ x: hd.bar.x + 25, y: hd.bar.y }, { x: hd.bar.x + 45, y: hd.bar.y }, { steps: 3 });
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'drag', null, { timeout: 3000 });
    // The cursor reaches the first column and, at the right edge, the last one.
    const first = at(gh, 0, 2);
    await glide({ x: hd.bar.x + 45, y: hd.bar.y }, fingerFor(first));
    view = await ui();
    assert.ok(Math.abs(view.cursor.x - first.x) < 0.5, `the cursor on the first column (${view.cursor.x}, ${first.x})`);
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
    await glide(fingerFor(first), fingerFor(at(gh, 5, 2)));
    await touch('touchEnd');
    const glideLeft = await page.evaluate(() => /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(document.getElementById('h5-mouse-ball').style.transform).slice(1).map(Number));
    await page.waitForFunction(() => window.copied.length === 1);
    assert.equal((await copied())[0], ROW1.slice(0, 5), 'from the first column');
    await notices();
    assert.ok(Math.abs(glideLeft[0] + 26 - hd.bar.x) < 1 && Math.abs(glideLeft[1] + 26 - hd.bar.y) < 1, `it glides back to the handle on the left (${glideLeft})`);
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'idle' && !document.getElementById('h5-mouse-handle').dataset.mouse, null, { timeout: 3000 });
    await touch('touchStart', hd.bar.x, hd.bar.y);
    await glide({ x: hd.bar.x, y: hd.bar.y }, { x: hd.bar.x + 45, y: hd.bar.y }, { steps: 5 });
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'drag', null, { timeout: 3000 });
    await glide({ x: hd.bar.x + 45, y: hd.bar.y }, { x: 390 - 36, y: fingerFor(at(gh, 0, 4)).y }, { steps: 14 });
    view = await ui();
    assert.ok(view.cursor.x >= gh.left + (gh.cols - 0.5) * gh.cw, `the cursor reaches the last column from the left handle too (${view.cursor.x})`);
    await touch('touchEnd');
    await page.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'idle', null, { timeout: 3000 });
    assert.equal((await copied()).length, 1, 'no press, no copy');
    await dockedAgain();
    await states();
    const handleKept = hd;

    // ── No horizontal overflow; after a reload the hint does not come again and the handle is where it was left ──
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
    await page.reload(); // the phone opens the terminal it showed
    await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
    await page.evaluate(history => window.sockets.at(-1).emit(`${history}\r\n$ `), history);
    await page.locator('#h5-mouse-ball').waitFor({ state: 'attached' });
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block');
    await page.waitForTimeout(1500); // longer than the hint's check
    assert.equal(await page.locator('#h5-mouse-ball-hint').isVisible(), false, 'the hint is shown once per device');
    hd = await handleBox();
    assert.deepEqual([hd.display, hd.side, Math.round(hd.bar.x), Math.round(hd.bar.y)], ['block', 'left', Math.round(handleKept.bar.x), Math.round(handleKept.bar.y)], 'the handle comes back where it was left on this device');
    await page.waitForFunction(() => window.__gesture.at(-1) && window.__gesture.at(-1) !== 'none');
    assert.equal((await page.evaluate(() => window.__gesture.at(-1))), gestureOf({ x: hd.hit.x, y: hd.hit.y, w: hd.hit.w, h: hd.hit.h }), 'after a reload the app is told the kept place (a stored fraction can differ by a pixel)');
    // With the handle on the left edge the hint is mirrored (shown again only because the stored mark is removed here).
    await page.evaluate(() => localStorage.removeItem('h5-mouse-ball-hinted'));
    await page.reload();
    await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
    const leftHint = page.locator('#h5-mouse-ball-hint');
    await leftHint.waitFor({ state: 'visible', timeout: 3000 });
    assert.equal(await leftHint.textContent(), 'Drag to scroll, slide sideways for the mouse', 'the same text on the left');
    const leftHintBox = await leftHint.boundingBox();
    hd = await handleBox();
    assert.ok(leftHintBox.x >= 8 - 0.5 && leftHintBox.x + leftHintBox.width <= 390 - 8 + 0.5 && leftHintBox.y + leftHintBox.height <= hd.bar.y - 16 + 0.5, `above the left handle, on the screen (${JSON.stringify(leftHintBox)})`);
    await shot('hint-left');
    assert.equal(await page.locator('#h5-mouse-ball-switch').count(), 0);
    // While no terminal is shown (here: the copy view is open) the app is told there is no handle, so its exclusion area goes; it comes back with the terminal.
    const shown = await page.evaluate(() => window.__gesture.at(-1));
    await page.evaluate(() => window.H5UI.set({ copyText: 'copy view' }));
    await page.waitForFunction(() => window.__gesture.at(-1) === 'none', null, { timeout: 3000 });
    await page.evaluate(() => window.H5UI.set({ copyText: null }));
    await page.waitForFunction(value => window.__gesture.at(-1) === value, shown, { timeout: 3000 });
    assert.deepEqual(await page.evaluate(() => window.__oldBridge.slice()), [], 'nothing went to an older app\'s tagentBall or tagentCopy in the whole run');
    assert.deepEqual(errors, [], 'no page errors');
    await context.close();

    // ── Pointer input on a phone-sized window: the chunk is there (the handle is drawn with a mouse too), and the switch in the More menu ──
    const pointer = await openPage(browser, { touch: false });
    await openTerminal(pointer.page, { touch: false });
    await pointer.page.waitForFunction(() => window.H5UI.get().input === 'pointer');
    await pointer.page.locator('#h5-header-more').click();
    await pointer.page.locator('#h5-refresh').waitFor({ state: 'visible' });
    assert.equal(await pointer.page.locator('#h5-term-width').count(), 1, 'the terminal is shown');
    assert.equal(await pointer.page.locator('#h5-mouse-ball-program').getAttribute('aria-checked'), 'true', 'the switch is on the computer too, on by default');
    assert.equal(pointer.chunks.length, 1, 'the chunk is loaded in pointer input too');
    assert.deepEqual(pointer.errors, []);
    await pointer.context.close();

    // ── A normal terminal without history (a fresh shell): the handle is drawn all the same, so the mouse can come out of it ──
    {
      const fresh = await openPage(browser);
      const p = fresh.page;
      await openTerminal(p);
      const fcdp = await fresh.context.newCDPSession(p);
      const ftouch = (type, x, y) => fcdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
      const fframes = (n = 2) => p.evaluate(n => new Promise(done => { const step = k => (k ? requestAnimationFrame(() => step(k - 1)) : done()); step(n); }), n);
      const femit = async data => { await p.evaluate(data => window.sockets.at(-1).emit(data), data); await fframes(); };
      const fglide = async (from, to, { steps = 8, ms = 16 } = {}) => {
        for (let i = 1; i <= steps; i++) { await ftouch('touchMove', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps); if (ms) await p.waitForTimeout(ms); }
      };
      const fhandle = () => p.evaluate(() => {
        const el = document.getElementById('h5-mouse-handle');
        const b = el.querySelector('.h5-mouse-handle-bar').getBoundingClientRect();
        const viewport = document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport');
        return { display: getComputedStyle(el).display, state: el.dataset.state, mouse: el.dataset.mouse || '', x: b.left + b.width / 2, y: b.top + b.height / 2, scrollTop: viewport.scrollTop };
      });
      await p.evaluate(() => {
        window.ballStates = [];
        new MutationObserver(() => { const s = document.getElementById('h5-mouse-ball')?.dataset.state; if (s && s !== window.ballStates.at(-1)) window.ballStates.push(s); })
          .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'] });
        window.passed = [];
        document.addEventListener('click', event => window.passed.push(event.target.className || event.target.tagName));
      });
      const fstates = () => p.evaluate(() => window.ballStates.splice(0));
      await femit(`\x1b[H\x1b[2J\r\nNO HISTORY\r\n${ROW1}\r\n${ROW2}\r\n$ `);
      await p.locator('#h5-mouse-ball').waitFor({ state: 'attached' });
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block');
      let st = await fhandle();
      assert.deepEqual([st.display, st.state], ['block', 'idle'], 'a terminal without history has the handle');
      // The first-time hint shows for it too.
      const fhint = p.locator('#h5-mouse-ball-hint');
      await fhint.waitFor({ state: 'visible', timeout: 3000 });
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, 'mouse-ball-no-history.png') }); }
      await fhint.waitFor({ state: 'hidden', timeout: 6000 });
      // A vertical drag scrolls nothing (there is nothing to scroll) and never starts the mouse.
      await ftouch('touchStart', st.x, st.y);
      await fglide({ x: st.x, y: st.y }, { x: st.x, y: st.y - 150 }, { steps: 10 });
      assert.equal((await fhandle()).state, 'scroll', 'it is a scroll all the same');
      await fglide({ x: st.x, y: st.y - 150 }, { x: st.x, y: st.y + 30 }, { steps: 10 });
      await p.waitForTimeout(250);
      await ftouch('touchEnd');
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 });
      assert.equal((await fhandle()).scrollTop, 0, 'nothing scrolled');
      assert.deepEqual((await fstates()).filter(name => name !== 'idle'), [], 'no mouse from a vertical drag');
      // A tap does nothing and passes no click.
      await p.waitForTimeout(450);
      await p.evaluate(() => window.passed.splice(0));
      await ftouch('touchStart', st.x, st.y);
      await ftouch('touchEnd');
      await p.waitForTimeout(300);
      assert.deepEqual(await p.evaluate(() => window.passed.slice()), [], 'a tap on the handle passes no click');
      assert.deepEqual((await fstates()).filter(name => name !== 'idle'), [], 'a tap is no mouse');
      // A slide to the left: stretch, the ball at 40px, the dwell presses, a drag selects, the lift copies, the ball glides back into the handle.
      const fg = await p.evaluate(() => {
        const el = document.querySelector('.h5-xterm:not([hidden])');
        const screen = el.querySelector('.xterm-screen').getBoundingClientRect();
        const rows = el.querySelectorAll('.xterm-rows > div').length;
        const cols = window.H5UI.get().terminalWidth.current;
        return { left: screen.left, top: screen.top, cw: screen.width / cols, ch: screen.height / rows };
      });
      const fat = (col, row) => ({ x: fg.left + col * fg.cw, y: fg.top + (row + 0.5) * fg.ch });
      const ffinger = c => ({ x: c.x + 46, y: c.y + 46 });
      st = await fhandle();
      const from = { x: st.x, y: st.y };
      await ftouch('touchStart', from.x, from.y);
      await fglide(from, { x: from.x - 25, y: from.y }, { steps: 5 });
      assert.equal(await p.evaluate(() => document.getElementById('h5-mouse-ball').dataset.state), 'stretch', 'the handle stretches');
      await fglide({ x: from.x - 25, y: from.y }, { x: from.x - 45, y: from.y }, { steps: 3 });
      await p.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'drag', null, { timeout: 3000 });
      const press = fat(8, 2);
      await fglide({ x: from.x - 45, y: from.y }, ffinger(press));
      await p.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
      await fglide(ffinger(press), ffinger(fat(12, 3)));
      await ftouch('touchEnd');
      await p.waitForFunction(() => window.copied.length === 1, null, { timeout: 3000 });
      assert.deepEqual(await p.evaluate(() => window.copied), [`${ROW1.slice(8)}\n${ROW2.slice(0, 12)}`], 'the selection is copied');
      await p.waitForFunction(() => {
        const el = document.getElementById('h5-mouse-handle');
        const ball = document.getElementById('h5-mouse-ball');
        return !el.dataset.mouse && ball.dataset.state === 'idle' && getComputedStyle(ball).display === 'none';
      }, null, { timeout: 3000 });
      const seen = await fstates();
      assert.deepEqual(seen.slice(0, 3), ['stretch', 'drag', 'pressed'], `the shipped gesture (${seen})`);
      assert.ok(seen.includes('glide') && seen.at(-1) === 'idle', `it glides back into the handle (${seen})`);
      assert.equal((await fhandle()).scrollTop, 0, 'still nothing scrolled');
      // History appears: now the same drag scrolls back.
      await femit(`${Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\r\n')}\r\n`);
      await p.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
      await p.waitForTimeout(150);
      st = await fhandle();
      assert.ok(st.scrollTop > 0, 'there is history now');
      await ftouch('touchStart', st.x, st.y);
      await fglide({ x: st.x, y: st.y }, { x: st.x, y: st.y - 150 }, { steps: 10 }); // finger up: older lines
      await p.waitForFunction(top => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop < top - 20, st.scrollTop, { timeout: 3000 });
      await p.waitForTimeout(250);
      await ftouch('touchEnd');
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 });
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'no horizontal overflow');
      assert.deepEqual(fresh.errors, [], 'no page errors');
      await fresh.context.close();
    }

    // ── A computer (1440 x 900, a mouse, no touch): the same handle, which scrolls and lets the same mouse ball out with the left button held ──
    {
      const pc = await openPage(browser, { touch: false, viewport: { width: 1440, height: 900 } });
      const p = pc.page;
      await p.locator('#h5-tasks').waitFor({ state: 'visible' });
      await p.locator('.h5-task-item', { hasText: 'Fix login' }).click();
      await p.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).click();
      await p.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
      assert.equal(await p.evaluate(() => document.documentElement.dataset.input), 'pointer');
      const pframes = () => p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      await p.evaluate(data => window.sockets.at(-1).emit(data), `${Array.from({ length: 300 }, (_, i) => `old ${i + 1}`).join('\r\n')}\r\n\x1b[2J\x1b[H\r\nMOUSE BALL TEST\r\n${ROW1}\r\n${ROW2}\r\n$ `);
      await pframes();
      await p.locator('#h5-mouse-ball').waitFor({ state: 'attached' });
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block');
      assert.equal(pc.chunks.length, 1, 'the chunk is loaded with a mouse');
      assert.equal(await p.locator('#h5-wheel').count(), 0, 'no wheel strip');
      const layout = await p.evaluate(() => {
        const host = document.getElementById('h5-terminal').getBoundingClientRect();
        const box = document.querySelector('.h5-xterm:not([hidden])').getBoundingClientRect();
        return { right: host.right - box.right, scrollbar: getComputedStyle(document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport')).scrollbarWidth };
      });
      assert.ok(Math.abs(layout.right - 4) < 0.5, `the terminal box ends 4px from the right again (${layout.right})`);
      assert.notEqual(layout.scrollbar, 'none', 'xterm\'s own scrollbar is not hidden');
      await p.evaluate(() => {
        window.ballStates = [];
        new MutationObserver(() => { const s = document.getElementById('h5-mouse-ball')?.dataset.state; if (s && s !== window.ballStates.at(-1)) window.ballStates.push(s); })
          .observe(document.body, { subtree: true, attributes: true, attributeFilter: ['data-state'] });
      });
      const pstates = () => p.evaluate(() => window.ballStates.splice(0));
      const pscroll = () => p.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop);
      const terminalFocused = () => p.evaluate(() => Boolean(document.activeElement && document.activeElement.closest('.h5-xterm:not([hidden])')));
      // The first-time hint says the same as on a phone.
      const phint = p.locator('#h5-mouse-ball-hint');
      await phint.waitFor({ state: 'visible', timeout: 3000 });
      assert.equal(await phint.textContent(), 'Drag to scroll, slide sideways for the mouse');
      const phandle = () => p.evaluate(() => {
        const el = document.getElementById('h5-mouse-handle');
        const b = el.querySelector('.h5-mouse-handle-bar').getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const box = document.getElementById('h5-terminal').getBoundingClientRect();
        return { display: getComputedStyle(el).display, side: el.dataset.side, state: el.dataset.state, x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height, hitW: r.width, hitH: r.height, right: box.right, left: box.left, bottom: box.bottom };
      });
      const ph = await phandle();
      assert.deepEqual([ph.display, ph.side, ph.w, ph.h], ['block', 'right', 32, 32], 'the same handle on the computer');
      assert.ok(ph.hitW >= 44 && Math.abs(ph.x - (ph.right - 20)) < 0.5 && Math.abs(ph.y - (ph.bottom - 68)) < 0.5, `the same size and place (${JSON.stringify(ph)})`);
      if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await p.screenshot({ path: path.join(SHOTS, 'mouse-ball-pc-hint.png') }); }
      await phint.waitFor({ state: 'hidden', timeout: 6000 });
      // A vertical drag of the handle with the left button scrolls the history and never starts the mouse ball; the keyboard stays in the terminal.
      await p.locator('.h5-xterm:not([hidden]) .xterm-screen').click({ position: { x: 20, y: 20 } });
      const bottom = await pscroll();
      assert.ok(bottom > 0, 'there is history');
      await p.mouse.move(ph.x, ph.y);
      await p.mouse.down();
      await p.mouse.move(ph.x, ph.y - 60, { steps: 12 });
      const scrolling = await phandle();
      assert.equal(scrolling.state, 'scroll', 'the mouse drags it up: a scroll');
      assert.ok(Math.abs(scrolling.x - ph.x) < 0.5 && Math.abs(scrolling.y - ph.y) < 0.5, 'the disc stays in place');
      await p.waitForFunction(top => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop < top - 50, bottom, { timeout: 3000 });
      await p.waitForTimeout(250);
      await p.mouse.up();
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 });
      assert.deepEqual((await pstates()).filter(name => name !== 'idle'), [], 'no mouse ball from a vertical drag');
      assert.equal(await terminalFocused(), true, 'a press on the handle keeps the keyboard in the terminal');
      // Back to the newest output by dragging the handle down with the mouse (finger down: later lines), held until the newest line is shown.
      await p.mouse.move(ph.x, ph.y);
      await p.mouse.down();
      await p.mouse.move(ph.x, ph.y + 80, { steps: 12 });
      await p.waitForFunction(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-rows').textContent.includes('MOUSE BALL TEST'), null, { timeout: 8000 });
      await p.waitForTimeout(250);
      await p.mouse.up();
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 });
      await p.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
      await p.waitForTimeout(150);
      await pstates();
      // A slide to the left with the left button held: the ball; holding still presses; a move selects; the mouseup copies; the ball glides back.
      const pg = await p.evaluate(() => {
        const el = document.querySelector('.h5-xterm:not([hidden])');
        const screen = el.querySelector('.xterm-screen').getBoundingClientRect();
        const rows = el.querySelectorAll('.xterm-rows > div').length;
        const cols = window.H5UI.get().terminalWidth.current;
        return { left: screen.left, top: screen.top, cw: screen.width / cols, ch: screen.height / rows };
      });
      const pat = (col, row) => ({ x: pg.left + col * pg.cw, y: pg.top + (row + 0.5) * pg.ch });
      const out = async () => {
        await p.mouse.move(ph.x, ph.y);
        await p.mouse.down();
        await p.mouse.move(ph.x - 25, ph.y, { steps: 5 });
        assert.equal(await p.evaluate(() => document.getElementById('h5-mouse-ball').dataset.state), 'stretch', 'the handle stretches toward the mouse');
        await p.mouse.move(ph.x - 45, ph.y, { steps: 3 });
        await p.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'drag', null, { timeout: 3000 });
      };
      await out();
      const press = pat(8, 2);
      await p.mouse.move(press.x + 46, press.y + 46, { steps: 8 });
      const view = await p.evaluate(() => /translate\(([-\d.]+) ([-\d.]+)\)/.exec(document.querySelector('.h5-mouse-ball-cursor').getAttribute('transform')).slice(1).map(Number));
      assert.ok(Math.abs(view[0] - press.x) < 0.5 && Math.abs(view[1] - press.y) < 0.5, `the cursor is 46px up and left of the mouse (${view})`);
      await p.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
      const end = pat(12, 3);
      await p.mouse.move(end.x + 46, end.y + 46, { steps: 8 });
      await p.mouse.up();
      await p.waitForFunction(() => window.copied.length === 1, null, { timeout: 3000 });
      assert.deepEqual(await p.evaluate(() => window.copied), [`${ROW1.slice(8)}\n${ROW2.slice(0, 12)}`], 'the selection is copied at the mouseup');
      const docked = () => p.waitForFunction(() => {
        const el = document.getElementById('h5-mouse-handle');
        const ball = document.getElementById('h5-mouse-ball');
        return !el.dataset.mouse && ball.dataset.state === 'idle' && getComputedStyle(ball).display === 'none';
      }, null, { timeout: 3000 });
      await docked();
      const seen = await pstates();
      assert.deepEqual(seen.slice(0, 3), ['stretch', 'drag', 'pressed'], `the shipped gesture with a mouse (${seen})`);
      assert.ok(seen.includes('glide') && seen.at(-1) === 'idle', `it glides back into the handle (${seen})`);
      assert.equal(await terminalFocused(), true, 'the keyboard stays in the terminal');
      // Escape ends it like a cancelled touch: nothing copied, nothing selected, the key not sent to the terminal.
      await p.evaluate(() => window.copied.splice(0));
      const sentBefore = await p.evaluate(() => window.sockets.at(-1).sent.length);
      await out();
      await p.mouse.move(press.x + 46, press.y + 46, { steps: 8 });
      await p.waitForFunction(() => document.getElementById('h5-mouse-ball').dataset.state === 'pressed', null, { timeout: 3000 });
      await p.mouse.move(end.x + 46, end.y + 46, { steps: 8 });
      await p.keyboard.press('Escape');
      await docked();
      await p.mouse.up();
      await pframes();
      assert.deepEqual(await p.evaluate(() => window.copied), [], 'Escape copies nothing');
      assert.equal(await p.evaluate(() => document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-selection div').length), 0, 'and leaves no selection');
      const sent = await p.evaluate(n => window.sockets.at(-1).sent.slice(n), sentBefore);
      assert.ok(!sent.some(item => item.includes('\x1b') && !item.startsWith('{')), `Escape did not reach the terminal (${JSON.stringify(sent)})`);
      const sentNow = await p.evaluate(() => window.sockets.at(-1).sent.length);
      await p.keyboard.press('Escape'); // the control: with the ball back in the handle, Escape is the terminal's again (the keyboard stayed there)
      await p.waitForFunction(n => window.sockets.at(-1).sent.slice(n).includes('\x1b'), sentNow, { timeout: 3000 });
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true, 'no horizontal overflow');
      await pstates();
      // A long press with the left button held picks it up; Escape puts it back; a second one, let go right of the middle, snaps to the right edge higher up.
      await p.mouse.move(ph.x, ph.y);
      await p.mouse.down();
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'move', null, { timeout: 2000 });
      await p.mouse.move(600, 400, { steps: 6 });
      await p.keyboard.press('Escape');
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 });
      await p.mouse.up();
      let pm = await phandle();
      assert.ok(pm.side === 'right' && Math.abs(pm.x - ph.x) < 0.5 && Math.abs(pm.y - ph.y) < 0.5, `Escape puts it back (${JSON.stringify(pm)})`);
      assert.equal(await p.evaluate(() => localStorage.getItem('h5-mouse-handle')), null, 'nothing kept');
      await p.mouse.move(ph.x, ph.y);
      await p.mouse.down();
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'move', null, { timeout: 2000 });
      await p.mouse.move(1000, 300, { steps: 6 });
      await p.mouse.up();
      await p.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 2000 });
      pm = await phandle();
      assert.ok(Math.abs(pm.x - 1000) < 1.5 && Math.abs(pm.y - 300) < 1.5 && pm.w === 32, `it stays where the mouse let go, not at an edge (${JSON.stringify(pm)})`);
      const pkept = JSON.parse(await p.evaluate(() => localStorage.getItem('h5-mouse-handle')));
      assert.ok(Math.abs(pkept.x - (pm.x - pm.left) / (pm.right - pm.left)) < 0.002 && pkept.edge === undefined, `kept as { x, y } (${JSON.stringify(pkept)})`);
      assert.deepEqual((await pstates()).filter(name => name !== 'idle'), [], 'no ball from the moves');
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, 'mouse-ball-pc.png') });
      assert.deepEqual(pc.errors, [], 'no page errors');
      await pc.context.close();
    }

    // ── The idle fade: untouched for 3 seconds the resting disc goes to 35%, a touch brings it back at once, the option off keeps it full ──
    {
      const idle = await openPage(browser, { fade: true });
      const ip = idle.page;
      await openTerminal(ip);
      const icdp = await idle.context.newCDPSession(ip);
      const itouch = (type, x, y) => icdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
      await ip.evaluate(data => window.sockets.at(-1).emit(data), `\x1b[H\x1b[2J\r\nIDLE FADE\r\n${ROW1}\r\n$ `);
      await ip.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block');
      const look = () => ip.evaluate(() => {
        const el = document.getElementById('h5-mouse-handle');
        const b = el.querySelector('.h5-mouse-handle-bar').getBoundingClientRect();
        return { faded: el.hasAttribute('data-idle'), opacity: Number(getComputedStyle(el).opacity), pointer: getComputedStyle(el).pointerEvents, x: b.left + b.width / 2, y: b.top + b.height / 2, ours: document.getAnimations().filter(a => a.id === 'h5-motion:handle-idle').length };
      });
      const settled = value => ip.waitForFunction(value => { const el = document.getElementById('h5-mouse-handle'); return Math.abs(Number(getComputedStyle(el).opacity) - value) < 0.01 && !document.getAnimations().some(a => a.id === 'h5-motion:handle-idle'); }, value, { timeout: 4000 });
      let now = await look();
      assert.equal(now.opacity, 1, 'full opacity when it comes into view');
      await ip.waitForFunction(() => document.getElementById('h5-mouse-handle').hasAttribute('data-idle'), null, { timeout: 8000 }); // 3 seconds untouched
      await settled(0.35);
      now = await look();
      assert.deepEqual([now.faded, now.opacity, now.pointer], [true, 0.35, 'auto'], 'faded to 35%, and it still takes touches (opacity only)');
      // A touch restores it at once (the attribute at the touch, the short fade-in after), and a finger held on it keeps it full beyond the 3 seconds.
      await itouch('touchStart', now.x, now.y);
      assert.equal(await ip.evaluate(() => document.getElementById('h5-mouse-handle').hasAttribute('data-idle')), false, 'a touch restores at once');
      await settled(1);
      await ip.waitForTimeout(3600);
      assert.equal((await look()).faded, false, 'held by a finger: it does not fade');
      await itouch('touchEnd');
      await ip.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle' && !document.getElementById('h5-mouse-handle').dataset.touch, null, { timeout: 4000 });
      await ip.waitForFunction(() => document.getElementById('h5-mouse-handle').hasAttribute('data-idle'), null, { timeout: 8000 }); // the wait began again at the lift
      await settled(0.35);
      // The option off (the More menu switch writes it and announces it): back to full at once, and it never fades.
      await ip.evaluate(() => { localStorage.setItem('h5-handle-fade', 'off'); window.dispatchEvent(new Event('h5-handle-options')); });
      assert.equal((await look()).faded, false, 'switched off: restored at once');
      await settled(1);
      await ip.waitForTimeout(3600);
      assert.equal((await look()).faded, false, 'the option off keeps it full');
      // On again: it fades after the wait. With reduced motion the change is at once, with no animation of ours.
      await ip.emulateMedia({ reducedMotion: 'reduce' });
      await ip.evaluate(() => { localStorage.removeItem('h5-handle-fade'); window.dispatchEvent(new Event('h5-handle-options')); });
      await ip.waitForFunction(() => document.getElementById('h5-mouse-handle').hasAttribute('data-idle'), null, { timeout: 8000 });
      now = await look();
      assert.deepEqual([now.opacity, now.ours], [0.35, 0], 'reduced motion: faded at once, nothing animated');
      assert.deepEqual(idle.errors, [], 'no page errors');
      await idle.context.close();
    }
    console.log('h5 mouse ball browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
