// The smooth scroll of the mouse handle (#h5-mouse-handle, scripts/h5-shell/MouseBall.jsx, "Scrolling" in docs/design/page-terminal-mouse-ball.md) in
// Chromium at phone size with mocked sockets: the finger and the fling move a target, the shown position eases toward it every animation frame, so the
// terminal glides instead of jumping. Checked: finger down shows later (newer) lines and finger up older ones; one pointer move of 60px is spread over
// many frames (no frame takes more than a part of it) and the picture moves smoothly (the position the page paints changes by the shown position's step,
// frame by frame); the rows layers of xterm's screen (rows, selection, decorations) are moved together by the part of a line while it glides, never
// `#h5-terminal` or `.xterm-screen`, and are back at exactly 0 when it settles; the scroll settles with no loop left (`window.__h5HandleGlide()` is null,
// no animation frame is requested) and stops at the end of the buffer (no offset there); a new touch stops it where it is; prefers-reduced-motion has no
// ease (the lines go at once, no offset); in the alternate buffer (a program with mouse reporting) the wheel reports are spread over frames and never more
// than 200 in one; the fling follows the finger's sign; the ribs of the wheel in the disc turn with the scroll (they change from frame to frame while it
// glides and during the fling, turn the way of the finger, are the 5 rest ribs again, with no loop left, once it settles, and never turn with reduced motion). The touches are PointerEvents fired inside the page; the page's frames are sampled after each frame.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];

async function openPage(browser, { reduced = false, deviceScaleFactor = 1 } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor, isMobile: true, hasTouch: true, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.FakeSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.FakeSocket.OPEN = 1;
    window.FakeSocket.CONNECTING = 0;
    window.WebSocket = window.FakeSocket;
    // Every animation frame requested by the page, counted (the loop of the smooth scroll must not be left running).
    window.__rafCount = 0;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => { window.__rafCount += 1; return raf(callback); };
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname.endsWith('/ack') && method === 'POST') return json({ success: true });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks' && method === 'GET') return json([{ id: 1, title: 'Alpha', status: 'doing' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 't1', title: 'Term 1' }]);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('.h5-task-item', { hasText: 'Alpha' }).tap();
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: 'Term 1' });
  await row.waitFor();
  await row.evaluate(el => el.click());
  await page.waitForFunction(() => document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId === 't1');
  await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.sockets.some(socket => socket.readyState === 1 && new URL(socket.url).searchParams.get('terminalId') === 't1'));
  return { context, page };
}

// The terminal's content: `data` as the terminal's history (30 rows of 40 columns), then the mouse handle on screen with its helpers in the page.
async function show(page, data) {
  await page.evaluate(data => {
    const socket = window.sockets.filter(item => new URL(item.url).searchParams.get('terminalId') === 't1').at(-1);
    socket.emit(JSON.stringify({ type: 'history', data, cols: 40, rows: 30 }));
  }, data);
  await page.waitForFunction(() => { const el = document.getElementById('h5-mouse-handle'); return el && el.style.display === 'block'; });
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const el = () => document.getElementById('h5-mouse-handle');
    window.__fire = (type, id, y) => {
      const box = el().getBoundingClientRect();
      el().dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: y }));
    };
    const box = el().getBoundingClientRect();
    window.__y = box.top + box.height / 2;
    window.__sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    window.__view = () => document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport');
    window.__layers = () => [...document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-screen > .xterm-rows, .h5-xterm:not([hidden]) .xterm-screen > .xterm-selection, .h5-xterm:not([hidden]) .xterm-screen > .xterm-decoration-container')];
    // The picture's position in lines as it is painted: the number of the line in the first row, less the part of a row the rows are moved by.
    window.__V = () => {
      const screen = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen');
      const rows = document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div');
      const first = rows[0];
      const rowH = screen.getBoundingClientRect().height / rows.length;
      const match = /line (\d+)/.exec(first.textContent);
      return match ? Number(match[1]) + (screen.getBoundingClientRect().top - first.getBoundingClientRect().top) / rowH : null;
    };
    // The ribs of the wheel in the disc that are drawn, as { y, width, opacity }, top to bottom.
    window.__ribs = () => [...document.querySelectorAll('#h5-mouse-handle .h5-mouse-disc-rib')].filter(line => getComputedStyle(line).display !== 'none')
      .map(line => ({ y: Number(line.getAttribute('y1')), width: Number(line.getAttribute('stroke-width')), opacity: Number(line.getAttribute('stroke-opacity')) })).sort((a, b) => a.y - b.y);
    // A sampler: after every painted frame, the picture's position, the transforms of the rows layers and the smooth scroll's state.
    window.__startSampling = () => {
      window.__samples = [];
      const channel = new MessageChannel();
      let on = true;
      window.__stopSampling = () => { on = false; return window.__samples; };
      channel.port1.onmessage = () => {
        window.__samples.push({
          t: performance.now(), V: window.__V(), ribs: JSON.stringify(window.__ribs()), glide: window.__h5HandleGlide(), scrolling: window.__h5HandleScrolling(),
          layers: window.__layers().map(layer => layer.style.transform), terminal: document.getElementById('h5-terminal').style.transform,
          screen: document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').style.transform,
        });
      };
      const loop = () => { if (!on) return; channel.port2.postMessage(0); requestAnimationFrame(loop); };
      requestAnimationFrame(loop);
    };
  });
}

const lines = n => Array.from({ length: n }, (_, i) => `\x1b[3${1 + (i % 6)}mline ${String(i).padStart(3, '0')}\x1b[0m fox`).join('\r\n') + '\r\n$ ';
const frames = (page, count) => page.evaluate(count => new Promise(done => { let left = count; const tick = () => (--left <= 0 ? done() : requestAnimationFrame(tick)); requestAnimationFrame(tick); }), count);
const REST = [-7.98, -3.99, 0, 3.99, 7.98]; // the five ribs at rest (-8.4 + 4.2 * i, times 0.95)
const atRest = ribs => ribs.length === 5 && ribs.every((rib, i) => Math.abs(rib.y - REST[i]) < 1e-9 && Math.abs(rib.width - 1.1 * 0.95) < 1e-9 && rib.opacity === 1);
const px = transform => (transform ? Number(/translateY\((-?[\d.e-]+)px\)/.exec(transform)[1]) : 0);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ── Normal buffer, with motion ──
    {
      const { context, page } = await openPage(browser, { deviceScaleFactor: SHOTS ? 3 : 1 });
      await show(page, lines(300));
      const V = () => page.evaluate(() => window.__V());
      const settled = what => page.waitForFunction(() => !window.__h5HandleScrolling() && window.__h5HandleGlide() === null, null, { timeout: 6000 }).catch(() => assert.fail(`the scroll settles ${what}`));
      const rowH = await page.evaluate(() => document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect().height / document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div').length);
      const newest = await V();
      assert.ok(newest > 200, `the view starts at the newest lines (${newest})`);

      // A finger up (older lines): one 60px move is 180px of scroll, about 13 lines of this terminal, spread over frames.
      await page.evaluate(() => { window.__fire('pointerdown', 1, window.__y); window.__fire('pointermove', 1, window.__y - 12); }); // the axis decision
      await page.evaluate(() => window.__startSampling());
      await page.evaluate(() => window.__fire('pointermove', 1, window.__y - 72));
      await page.waitForTimeout(700);
      let samples = await page.evaluate(() => window.__stopSampling());
      const moved = samples.filter(sample => sample.V !== null);
      const total = moved[0].V - moved.at(-1).V;
      const expected = 180 / rowH; // 3 times the 60px of finger
      assert.ok(Math.abs(total - expected) <= 1.5, `60px of finger up scrolled about ${expected.toFixed(1)} lines toward older ones (${total.toFixed(2)})`);
      const steps = moved.slice(1).map((sample, i) => moved[i].V - sample.V);
      assert.ok(steps.every(step => step >= -1e-6), `the picture only moves one way, frame by frame (${steps.map(step => step.toFixed(2))})`);
      assert.ok(steps.filter(step => step > 0.01).length >= 8, `it moves over many frames (${steps.filter(step => step > 0.01).length})`);
      assert.ok(Math.max(...steps) < total * 0.45, `no frame takes more than a part of the move (${Math.max(...steps).toFixed(2)} of ${total.toFixed(2)} lines)`);
      // The wheel's ribs turn while it glides: they change from frame to frame, the turn only goes the way of the finger up (older lines: it falls, mod 10), the
      // ribs stay inside the wheel's body and are never more than 5 drawn; at rest the five ribs are back where they were.
      const looks = new Set(samples.map(sample => sample.ribs));
      assert.ok(looks.size >= 6, `the ribs turn over many frames of the glide (${looks.size} different looks)`);
      const turns = samples.map(sample => sample.glide && sample.glide.turn).filter(value => typeof value === 'number');
      const falling = turns.slice(1).filter((turn, i) => ((turns[i] - turn + 10) % 10) > 0.001 && ((turns[i] - turn + 10) % 10) < 5).length;
      const rising = turns.slice(1).filter((turn, i) => ((turn - turns[i] + 10) % 10) > 0.001 && ((turn - turns[i] + 10) % 10) < 5).length;
      assert.ok(falling >= 5 && falling > rising, `a finger up turns the wheel one way (${falling} falling, ${rising} rising)`);
      assert.ok(samples.every(sample => JSON.parse(sample.ribs).every(rib => Math.abs(rib.y) < 10.3 && rib.width > 0 && rib.opacity > 0 && rib.opacity <= 1)), 'every drawn rib is inside the wheel\'s body');
      // The sub-line offset: used while it glides, the three layers move together, and never the terminal box or xterm's screen.
      const shifted = samples.filter(sample => sample.layers.some(transform => transform));
      assert.ok(shifted.length >= 6, `the rows layers are moved by the part of a line while it glides (${shifted.length} frames)`);
      assert.ok(shifted.every(sample => sample.layers.every(transform => transform === sample.layers[0])), 'rows, selection and decorations move together');
      assert.ok(shifted.every(sample => Math.abs(px(sample.layers[0])) <= rowH + 1e-6), `never more than a row (${rowH}px)`);
      assert.ok(samples.every(sample => !sample.terminal && !sample.screen), '#h5-terminal and .xterm-screen are never moved');
      assert.ok(Math.abs(await page.evaluate(() => window.__h5HandleGlide().shown) - await page.evaluate(() => window.__h5HandleGlide().target)) < 1e-9, 'the shown position is on the target');
      // The finger holds still: the loop sleeps (nothing runs while nothing moves) but the position stays.
      const idle = await page.evaluate(async () => { const before = window.__rafCount; await window.__sleep(400); return window.__rafCount - before; });
      assert.ok(idle <= 3, `no frame loop of the scroll while the finger holds still (${idle} frames requested)`);
      assert.equal(await page.evaluate(() => window.__h5HandleGlide().loop), false);
      assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), true, 'a finger on the handle still counts as scrolling');
      assert.ok(atRest(await page.evaluate(() => window.__ribs())), 'the ribs settled to the rest layout while the finger holds still');
      assert.equal(await page.evaluate(() => window.__h5HandleGlide().turn), 0, 'the turn is 0 at rest');
      // The lift: the last fraction of a line eases away and the scroll settles with the rows layers back at exactly 0.
      await page.evaluate(() => window.__fire('pointerup', 1, window.__y - 72));
      await settled('after the lift');
      assert.deepEqual(await page.evaluate(() => window.__layers().map(layer => layer.style.transform + layer.style.willChange)), ['', '', ''], 'the offset is exactly 0 at rest (no transform left)');
      const afterLift = await V();
      assert.ok(Number.isInteger(afterLift), `the picture rests on a whole line (${afterLift})`);
      assert.ok(atRest(await page.evaluate(() => window.__ribs())), 'the ribs are the five rest ribs after the lift');
      assert.ok(newest - afterLift > 5, `older lines are shown (${newest} -> ${afterLift})`);
      // No animation frame is requested at rest.
      const rest = await page.evaluate(async () => { const before = window.__rafCount; await window.__sleep(600); return window.__rafCount - before; });
      assert.ok(rest <= 2, `no requestAnimationFrame loop is left at rest (${rest} frames requested in 600 ms)`);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'handle-smooth-rest.png') });
      assert.ok(await page.evaluate(() => window.__ribs().length === 5), 'five ribs drawn');

      // Finger down: later (newer) lines, the same way back.
      await page.evaluate(() => { window.__fire('pointerdown', 2, window.__y); window.__fire('pointermove', 2, window.__y + 12); });
      await page.evaluate(() => window.__startSampling());
      await page.evaluate(() => window.__fire('pointermove', 2, window.__y + 72));
      await page.waitForTimeout(700);
      samples = (await page.evaluate(() => window.__stopSampling())).filter(sample => sample.V !== null);
      const back = samples.at(-1).V - samples[0].V;
      assert.ok(Math.abs(back - expected) <= 1.5, `60px of finger down scrolled about ${expected.toFixed(1)} lines toward newer ones (${back.toFixed(2)})`);
      assert.ok(samples.slice(1).every((sample, i) => sample.V - samples[i].V >= -1e-6), 'one way');
      const downTurns = samples.map(sample => sample.glide && sample.glide.turn).filter(value => typeof value === 'number');
      const downRising = downTurns.slice(1).filter((turn, i) => ((turn - downTurns[i] + 10) % 10) > 0.001 && ((turn - downTurns[i] + 10) % 10) < 5).length;
      const downFalling = downTurns.slice(1).filter((turn, i) => ((downTurns[i] - turn + 10) % 10) > 0.001 && ((downTurns[i] - turn + 10) % 10) < 5).length;
      assert.ok(downRising >= 5 && downRising > downFalling, `a finger down turns the wheel the other way, the ribs moving down (${downRising} rising, ${downFalling} falling)`);
      await page.evaluate(() => window.__fire('pointerup', 2, window.__y + 72));
      await settled('after the second lift');
      assert.ok(Number.isInteger(await V()), 'on a whole line again');

      // A slow drag: 2px every 30ms moves the view over several frames, a little at a time.
      await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
      await page.waitForTimeout(200);
      await page.evaluate(() => { window.__fire('pointerdown', 3, window.__y); window.__fire('pointermove', 3, window.__y - 12); window.__startSampling(); });
      await page.evaluate(async () => { for (let i = 1; i <= 40; i += 1) { window.__fire('pointermove', 3, window.__y - 12 - i * 2); await window.__sleep(30); } });
      samples = (await page.evaluate(() => window.__stopSampling())).filter(sample => sample.V !== null);
      const slowSteps = samples.slice(1).map((sample, i) => samples[i].V - sample.V);
      assert.ok(slowSteps.filter(step => step > 0.005).length >= 30, `a slow drag moves the view in many frames (${slowSteps.filter(step => step > 0.005).length})`);
      assert.ok(Math.max(...slowSteps) < 1, 'a frame never moves a whole line in a slow drag');
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'handle-smooth-slow-drag.png') });
      await page.evaluate(() => window.__fire('pointerup', 3, window.__y - 92));
      await settled('after a slow drag');
      assert.deepEqual(await page.evaluate(() => window.__layers().map(layer => layer.style.transform)), ['', '', '']);

      // A new touch stops the motion where it is, the offset is 0 at once.
      await page.evaluate(() => { window.__fire('pointerdown', 4, window.__y); window.__fire('pointermove', 4, window.__y - 12); window.__fire('pointermove', 4, window.__y - 112); });
      await page.waitForTimeout(60); // in the middle of the glide
      assert.equal(await page.evaluate(() => window.__h5HandleGlide().loop), true, 'the ease is running');
      assert.ok(await page.evaluate(() => { const g = window.__h5HandleGlide(); return Math.abs(g.target - g.shown) > 1; }), 'with distance left');
      await page.evaluate(() => window.__fire('pointerdown', 5, window.__y)); // a second touch takes over
      assert.equal(await page.evaluate(() => window.__h5HandleGlide()), null, 'the new touch ends the smooth scroll at once');
      assert.deepEqual(await page.evaluate(() => window.__layers().map(layer => layer.style.transform)), ['', '', ''], 'with the offset at 0');
      await frames(page, 3); // xterm draws the lines it was last told
      const stopped = await V();
      await page.waitForTimeout(400);
      assert.equal(await V(), stopped, 'nothing moves after the new touch');
      await page.evaluate(() => window.__fire('pointerup', 5, window.__y));
      await settled('after the new touch is lifted');

      // The fling follows the finger's sign (finger down: newer) and a new touch stops it.
      await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 0; });
      await page.waitForTimeout(200);
      const flickFrom = await V();
      await page.evaluate(async () => { window.__fire('pointerdown', 6, window.__y); for (let y = 25; y <= 150; y += 25) { window.__fire('pointermove', 6, window.__y + y); await window.__sleep(10); } window.__fire('pointerup', 6, window.__y + 150); });
      assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), true, 'a fling runs after the flick');
      await page.waitForFunction(from => window.__V() > from + 25, flickFrom, { timeout: 5000 }).catch(() => assert.fail('the fling toward newer lines goes on after the lift'));
      const flingLooks = await page.evaluate(async () => { const seen = new Set(); for (let i = 0; i < 6; i += 1) { seen.add(JSON.stringify(window.__ribs())); await window.__sleep(30); } return seen.size; });
      assert.ok(flingLooks >= 2, `the ribs keep turning with the fling (${flingLooks} looks)`);
      await page.evaluate(() => window.__fire('pointerdown', 7, window.__y));
      assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), false, 'a new touch stops the fling');
      assert.ok(atRest(await page.evaluate(() => window.__ribs())), 'and the ribs are back at rest at once');
      await frames(page, 3);
      const caught = await V();
      await page.waitForTimeout(300);
      assert.equal(await V(), caught, 'and the picture stays');
      await page.evaluate(() => window.__fire('pointerup', 7, window.__y));
      await settled('after the fling is caught');

      // At the end of the buffer the scroll stops: no offset past the last line, no loop left.
      await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 1e9; });
      await page.waitForTimeout(200);
      await page.evaluate(() => { window.__fire('pointerdown', 8, window.__y); window.__fire('pointermove', 8, window.__y + 12); window.__startSampling(); });
      await page.evaluate(() => window.__fire('pointermove', 8, window.__y + 112));
      await page.waitForTimeout(500);
      samples = await page.evaluate(() => window.__stopSampling());
      assert.ok(samples.every(sample => sample.layers.every(transform => !transform)), 'at the end of the buffer the rows are never moved');
      assert.equal(await V(), newest, 'the newest line stays where it is');
      assert.equal(await page.evaluate(() => window.__h5HandleGlide().loop), false, 'the loop is asleep at the end of the buffer');
      assert.equal(await page.evaluate(() => { const g = window.__h5HandleGlide(); return g.shown === g.target; }), true, 'the target is the end');
      await page.evaluate(() => window.__fire('pointerup', 8, window.__y));
      await settled('at the end of the buffer');
      // And at the oldest line.
      await page.evaluate(() => { document.querySelector('.h5-xterm:not([hidden]) .xterm-viewport').scrollTop = 0; });
      await page.waitForTimeout(200);
      await page.evaluate(() => { window.__fire('pointerdown', 9, window.__y); window.__fire('pointermove', 9, window.__y - 12); window.__startSampling(); });
      await page.evaluate(() => window.__fire('pointermove', 9, window.__y - 112));
      await page.waitForTimeout(500);
      samples = await page.evaluate(() => window.__stopSampling());
      assert.ok(samples.every(sample => sample.layers.every(transform => !transform)), 'at the oldest line the rows are never moved');
      assert.equal(await V(), 0, 'line 0 stays at the top');
      await page.evaluate(() => window.__fire('pointerup', 9, window.__y));
      await settled('at the oldest line');
      await context.close();
    }

    // ── prefers-reduced-motion: no ease, the lines go at once, no offset (the direction is the same) ──
    {
      const { context, page } = await openPage(browser, { reduced: true });
      await show(page, lines(300));
      const V = () => page.evaluate(() => window.__V());
      const newest = await V();
      await page.evaluate(() => { window.__fire('pointerdown', 1, window.__y); window.__fire('pointermove', 1, window.__y - 12); });
      // One move, read in the same task: the lines are there at once.
      const atOnce = await page.evaluate(() => { const before = window.__V(); window.__fire('pointermove', 1, window.__y - 72); return before; });
      await page.waitForFunction(from => window.__V() < from - 5, atOnce, { timeout: 3000 });
      const samples = await page.evaluate(async () => { window.__startSampling(); await window.__sleep(200); return window.__stopSampling(); });
      assert.ok(samples.every(sample => sample.layers.every(transform => !transform)), 'no sub-line offset with reduced motion');
      assert.ok(samples.every(sample => atRest(JSON.parse(sample.ribs))) && atRest(await page.evaluate(() => window.__ribs())), 'the wheel does not turn with reduced motion');
      assert.ok(await page.evaluate(() => { const g = window.__h5HandleGlide(); return g === null || g.shown === g.target; }), 'no ease: the shown position is the target');
      await page.evaluate(() => window.__fire('pointerup', 1, window.__y - 72));
      await page.waitForFunction(() => !window.__h5HandleScrolling(), null, { timeout: 3000 });
      assert.ok(newest - await V() > 5, 'older lines with the finger up');
      await page.evaluate(() => { window.__fire('pointerdown', 2, window.__y); window.__fire('pointermove', 2, window.__y + 12); window.__fire('pointermove', 2, window.__y + 112); });
      await page.waitForFunction(from => window.__V() > from + 5, await V(), { timeout: 3000 }).catch(() => assert.fail('finger down: newer lines'));
      await page.evaluate(() => window.__fire('pointerup', 2, window.__y + 112));
      await context.close();
    }

    // ── Alternate buffer (a program with mouse reporting): the wheel reports are spread over frames ──
    {
      const { context, page } = await openPage(browser);
      await show(page, '\x1b[?1049h\x1b[?1000h\x1b[?1006hfull screen app');
      await page.evaluate(() => {
        window.__codes = () => {
          const socket = window.sockets.filter(item => new URL(item.url).searchParams.get('terminalId') === 't1').at(-1);
          return socket.sent.filter(item => /^\x1b\[<6[45];/.test(item)).map(item => item.slice(3, 5));
        };
      });
      await page.evaluate(() => { window.__fire('pointerdown', 1, window.__y); window.__fire('pointermove', 1, window.__y + 12); });
      const perFrame = await page.evaluate(async () => {
        const counts = [];
        let last = window.__codes().length;
        const channel = new MessageChannel();
        let on = true;
        channel.port1.onmessage = () => { const now = window.__codes().length; counts.push(now - last); last = now; };
        const loop = () => { if (!on) return; channel.port2.postMessage(0); requestAnimationFrame(loop); };
        requestAnimationFrame(loop);
        window.__fire('pointermove', 1, window.__y + 72);
        await window.__sleep(700);
        on = false;
        return counts;
      });
      const sent = perFrame.reduce((sum, count) => sum + count, 0);
      assert.ok(sent >= 10 && sent <= 16, `60px of finger is about 13 wheel steps (${sent})`);
      assert.ok(perFrame.filter(count => count > 0).length >= 4, `the steps come over several frames (${JSON.stringify(perFrame.filter(count => count > 0))})`);
      assert.ok(Math.max(...perFrame) <= Math.ceil(sent * 0.6), `not in one burst (${Math.max(...perFrame)} of ${sent} in one frame)`);
      assert.ok(Math.max(...perFrame) <= 200, 'the cap per frame');
      assert.ok((await page.evaluate(() => window.__codes())).every(code => code === '65'), 'finger down: wheel down (newer)');
      await page.evaluate(() => window.__fire('pointerup', 1, window.__y + 72));
      await page.waitForFunction(() => !window.__h5HandleScrolling() && window.__h5HandleGlide() === null, null, { timeout: 5000 }).catch(() => assert.fail('the alternate-buffer scroll settles'));
      await context.close();
    }

    assert.deepEqual(pageErrors, [], 'no browser runtime errors');
    console.log('Smooth handle scroll: direction, spread over frames, the sub-line offset and its reset, settling with no loop, the ends of the buffer, a new touch, the fling, reduced motion and the alternate buffer passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
