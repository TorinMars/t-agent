// Scrolling with the mouse handle (#h5-mouse-handle, scripts/h5-shell/MouseBall.jsx) never gets stuck, in Chromium at phone size with mocked
// sockets. A touch whose pointerup / pointercancel never comes (Android system gestures, a hidden page, a second finger) used to leave the drag of
// the old wheel strip open for good (this test was written for it, v2.88.10): later drags were ignored and the track stayed visible. Each case
// starts a drag on the handle that does not end normally and checks that the handle goes back to rest, that the scrolling stops and that a new
// drag scrolls again. The terminal runs a full-screen program with mouse reporting, so every scroll step is a wheel report on its socket (a finger
// moving down scrolls later (newer) lines like a mouse wheel: wheel down, 65; since 2026-12-10). The handle turns like the Android ball's wheel: it scrolls with the finger's moves only and its place
// never changes; every drag is held for a moment before it is lifted, so the lift is no flick and nothing flings on; the last cases are the fling
// itself: a flick keeps scrolling after the lift and a new touch on the handle stops it.
// The touches are PointerEvents fired inside the page (CDP touches arrive one per frame, and headless Chromium draws slowly
// while the display sleeps); waits use the page's own timers.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const TERMINALS = [1, 2].map(i => ({ terminal_id: `t${i}`, title: `Term ${i}` }));
const pageErrors = [];

async function openPage(browser) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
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
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/tasks/1/terminal/ack' && method === 'POST') return json({ success: true });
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

async function pick(page, name) {
  if (!(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  const id = TERMINALS.find(row => row.title === name).terminal_id;
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: name });
  await row.waitFor();
  await row.evaluate(el => el.click());
  await page.waitForFunction(want => document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId === want, id);
  await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  // A full-screen program with mouse mode: every scroll step of the handle becomes a wheel report on this terminal's socket.
  await page.waitForFunction(want => window.sockets.some(socket => socket.readyState === 1 && new URL(socket.url).searchParams.get('terminalId') === want), id);
  await page.evaluate(want => {
    const socket = window.sockets.filter(item => new URL(item.url).searchParams.get('terminalId') === want).at(-1);
    socket.emit(JSON.stringify({ type: 'history', data: '\x1b[?1049h\x1b[?1000h\x1b[?1006hfull screen app', cols: 40, rows: 30 }));
  }, id);
  await page.waitForTimeout(150);
  await page.waitForFunction(() => { const el = document.getElementById('h5-mouse-handle'); return el && el.style.display === 'block'; });
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const failures = [];
  // Each case is checked on its own, so a run on the old code lists every stuck case instead of stopping at the first.
  const check = async (name, fn) => {
    try { await fn(); console.log(`ok   ${name}`); } catch (error) { failures.push(name); console.log(`FAIL ${name}: ${error.message.split('\n')[0]}`); }
  };
  try {
    const { context, page } = await openPage(browser);
    await pick(page, 'Term 1');
    await page.evaluate(() => {
      // fire(type, pointerId, y): one touch pointer event on the handle, on the centre line of its touch box.
      window.__handle = () => document.getElementById('h5-mouse-handle');
      window.__fire = (type, id, y) => {
        const el = window.__handle();
        const box = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: true, bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: y }));
      };
      // A drag of 100 px down in four moves (no pointerdown, no pointerup).
      window.__moves = (id, from) => { for (let y = from + 25; y <= from + 100; y += 25) window.__fire('pointermove', id, y); };
      // A flick: 6 moves of 25px, 10ms apart (about 2500px/s of finger), for the fling.
      window.__flick = async (id, from) => { for (let y = from + 25; y <= from + 150; y += 25) { window.__fire('pointermove', id, y); await window.__sleep(10); } };
      window.__codes = () => {
        const shown = document.querySelector('.h5-xterm:not([hidden])')?.dataset.terminalId;
        const socket = window.sockets.filter(item => new URL(item.url).searchParams.get('terminalId') === shown).at(-1);
        return socket ? socket.sent.filter(item => /^\x1b\[<6[45];/.test(item)).map(item => item.slice(3, 5)) : [];
      };
      window.__wheels = () => window.__codes().length;
      window.__sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
      window.__active = () => (window.__handle().dataset.state === 'scroll' ? 1 : 0);
      window.__rest = window.__handle().style.transform; // the handle's place at rest
      const box = window.__handle().getBoundingClientRect();
      window.__y = box.top + box.height / 2; // where each touch starts: the handle's middle
    });
    let nextId = 1;
    const wheels = () => page.evaluate(() => window.__wheels());
    const active = () => page.evaluate(() => window.__active());
    const hold = ms => page.evaluate(ms => window.__sleep(ms), ms);
    // The handle is no longer scrolling (not highlighted, no frame running) and is back at its place.
    const hidden = async (ms, what) => {
      try {
        await page.waitForFunction(() => window.__active() === 0 && !window.__h5HandleScrolling() && window.__handle().dataset.state === 'idle' && window.__handle().style.transform === window.__rest, null, { timeout: ms });
      } catch { assert.fail(`the handle still scrolls or is not back ${what}`); }
    };
    // A full, normal drag (100 px down, held for a moment): it must scroll toward newer output (wheel-down reports), then the handle must be at rest.
    const goodDrag = async what => {
      const id = nextId++;
      const before = (await page.evaluate(() => window.__codes())).length;
      await page.evaluate(id => { window.__fire('pointerdown', id, window.__y); window.__moves(id, window.__y); }, id);
      // Held until it has scrolled (state, not a fixed delay: a loaded machine runs timers and frames late).
      await page.waitForFunction(before => window.__wheels() > before, before, { timeout: 8000 }).catch(() => {});
      await hold(250); // a rest before the lift: no fling
      await page.evaluate(id => window.__fire('pointerup', id, window.__y + 100), id);
      const codes = (await page.evaluate(() => window.__codes())).slice(before);
      assert.ok(codes.length > 0, `a new drag scrolls ${what}`);
      assert.ok(codes.every(code => code === '65'), `a finger moving down scrolls down (newer) ${what}: ${codes.join(',')}`);
      await hidden(2500, `after a normal drag ${what}`);
      const after = await wheels();
      await hold(300);
      assert.equal(await wheels(), after, `the scrolling stops when it is released ${what}`);
    };
    // A drag that is started and never ends by itself.
    const openDrag = async () => { const id = nextId++; await page.evaluate(id => { window.__fire('pointerdown', id, window.__y); window.__moves(id, window.__y); }, id); return id; };
    // Puts the page in a clean state between cases: whatever the old code left open is closed with its own pointer id.
    const reset = async id => { await page.evaluate(id => window.__fire('pointercancel', id, window.__y), id); await page.waitForFunction(() => window.__active() === 0 && window.__handle().dataset.state === 'idle', null, { timeout: 3000 }).catch(() => {}); };

    await check('baseline: a normal drag scrolls and the handle goes back', () => goodDrag('at the start'));

    let id;
    id = await openDrag();
    await check('lost pointerup: a new touch takes over and scrolls', async () => {
      assert.equal(await active(), 1, 'the handle is highlighted during the open drag');
      await goodDrag('after a touch whose pointerup was lost');
    });
    await reset(id);

    id = await openDrag();
    await check('lost pointerup: the finger goes stale by itself (stale check)', async () => {
      try {
        await page.waitForFunction(() => window.__active() === 0 && !window.__h5HandleScrolling(), null, { timeout: 4500 });
      } catch { assert.fail('the handle still scrolls long after a touch whose pointerup was lost'); }
      const still = await wheels();
      await hold(500);
      assert.equal(await wheels(), still, 'the stale pull no longer scrolls');
      const before = await wheels();
      await page.evaluate(id => window.__moves(id, window.__y), id);
      await page.waitForFunction(before => window.__wheels() > before, before, { timeout: 8000 }).catch(() => assert.fail('the same finger can still scroll'));
      assert.equal(await active(), 1, 'its next move highlights the handle again');
      await hold(250);
      await page.evaluate(id => window.__fire('pointerup', id, window.__y + 100), id);
      await hidden(2500, 'after that finger is lifted');
    });
    await reset(id);

    id = await openDrag();
    await check('page hidden mid-drag: the drag ends and the handle goes back', async () => {
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await hidden(2000, 'after the page was hidden');
      await page.evaluate(() => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      const before = await wheels();
      await page.evaluate(id => window.__moves(id, window.__y), id);
      await hold(400);
      assert.equal(await wheels(), before, 'the ended drag no longer scrolls');
      await goodDrag('after the page was shown again');
    });
    await reset(id);

    id = await openDrag();
    await check('lostpointercapture mid-drag: the drag ends and the handle goes back', async () => {
      await page.evaluate(id => window.__fire('lostpointercapture', id, window.__y), id);
      await hidden(2000, 'after the pointer capture was lost');
      const before = await wheels();
      await page.evaluate(id => window.__moves(id, window.__y), id);
      await hold(400);
      assert.equal(await wheels(), before, 'the ended drag no longer scrolls');
      await goodDrag('after lostpointercapture');
    });
    await reset(id);

    id = await openDrag();
    await check('window blur mid-drag: the drag ends and the handle goes back', async () => {
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      await hidden(2000, 'after the window lost the focus');
      await goodDrag('after blur');
    });
    await reset(id);

    id = await openDrag();
    await check('pagehide mid-drag: the drag ends and the handle goes back', async () => {
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      await hidden(2000, 'after pagehide');
      await goodDrag('after pagehide');
    });
    await reset(id);

    id = await openDrag();
    await check('second finger: it takes over; the first finger no longer scrolls', async () => {
      const second = nextId++;
      const before = await wheels();
      await page.evaluate(second => { window.__fire('pointerdown', second, window.__y); window.__moves(second, window.__y); }, second);
      await page.waitForFunction(before => window.__wheels() > before, before, { timeout: 8000 }).catch(() => assert.fail('the second finger scrolls'));
      await page.evaluate(second => window.__fire('pointermove', second, window.__y + 2), second);
      await page.waitForFunction(() => { const state = window.__h5HandleGlide(); return !state || !state.loop; }, null, { timeout: 3000 }).catch(() => assert.fail('the second finger\'s ease runs out'));
      const afterSecond = await wheels(); // the second finger is back where it began
      await page.evaluate(id => window.__moves(id, window.__y), id);
      await hold(400);
      assert.equal(await wheels(), afterSecond, 'the first finger no longer scrolls');
      await hold(250);
      await page.evaluate(({ id, second }) => { window.__fire('pointerup', second, window.__y); window.__fire('pointerup', id, window.__y + 100); }, { id, second });
      await hidden(2500, 'after both fingers are lifted');
      await goodDrag('after two fingers');
    });
    await reset(id);

    id = await openDrag();
    await check('terminal switched mid-drag: the drag ends, the handle goes back, the new terminal scrolls', async () => {
      await pick(page, 'Term 2');
      // With the second session the row of recent sessions takes the bottom of the page ("Recent row" in docs/design/session-switcher.md): the
      // terminal ends that much higher, and the resting handle, placed from the terminal's bottom, with it.
      await page.locator('#h5-recent-row').waitFor({ state: 'visible' });
      await page.evaluate(() => {
        const height = document.getElementById('h5-recent-row').offsetHeight;
        window.__rest = window.__rest.replace(/, (-?[\d.]+)px\)/, (match, y) => `, ${Number(y) - height}px)`);
        window.__y -= height;
      });
      await hidden(2500, 'after the terminal was switched');
      const before = await wheels();
      await page.evaluate(id => window.__moves(id, window.__y), id);
      await hold(400);
      assert.equal(await wheels(), before, 'the old drag does not scroll the new terminal');
      await goodDrag('on the switched terminal');
    });
    await reset(id);

    await check('a drag leaves the disc in place, scrolls with the finger only and stops on the lift', async () => {
      const rect = () => page.evaluate(() => { const b = window.__handle().querySelector('.h5-mouse-handle-bar').getBoundingClientRect(); return [b.left, b.top]; });
      const home = await rect();
      const before = await wheels();
      const codes = (await page.evaluate(() => window.__codes())).length;
      await page.evaluate(() => { window.__fire('pointerdown', 999, window.__y); window.__fire('pointermove', 999, window.__y + 30); window.__fire('pointermove', 999, window.__y + 60); }); // the first move decides the axis, the next scrolls
      await page.waitForFunction(before => window.__wheels() > before, before, { timeout: 8000 }).catch(() => assert.fail('the handle scrolls while dragged'));
      assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), true, 'it scrolls while dragged');
      assert.deepEqual(await rect(), home, 'the disc does not follow the finger');
      const down = (await page.evaluate(() => window.__codes())).slice(codes);
      assert.ok(down.length && down.every(code => code === '65'), `finger down scrolls newer: ${down.join(',')}`);
      // The finger holds still: the ease runs out (its loop sleeps) and nothing more is sent (no spring that scrolls by time).
      await page.waitForFunction(() => { const state = window.__h5HandleGlide(); return state && !state.loop; }, null, { timeout: 3000 }).catch(() => assert.fail('the loop sleeps once the shown position is on the target'));
      const held = await wheels();
      await hold(300);
      assert.equal(await wheels(), held, 'a finger held still scrolls nothing more');
      // Finger up: older lines (wheel up).
      const mark = (await page.evaluate(() => window.__codes())).length;
      await page.evaluate(() => window.__fire('pointermove', 999, window.__y + 30));
      await page.waitForFunction(mark => window.__codes().length > mark, mark, { timeout: 3000 }).catch(() => assert.fail('a finger moving up scrolls'));
      const up = (await page.evaluate(() => window.__codes())).slice(mark);
      assert.ok(up.length && up.every(code => code === '64'), `finger up scrolls older: ${up.join(',')}`);
      await page.evaluate(() => window.__fire('pointerup', 999, window.__y + 30));
      await page.waitForFunction(() => !window.__h5HandleScrolling(), null, { timeout: 3000 }).catch(() => assert.fail('the scrolling stops on the lift'));
      assert.equal(await page.evaluate(() => window.__handle().dataset.state), 'idle', 'back at rest at once, no spring');
      assert.deepEqual(await rect(), home, 'and in its place');
    });

    await check('a flick goes on after the lift and a new touch on the handle stops it', async () => {
      const before = await wheels();
      await page.evaluate(() => { window.__fire('pointerdown', 1001, window.__y); });
      await page.evaluate(() => window.__flick(1001, window.__y));
      await page.evaluate(() => window.__fire('pointerup', 1001, window.__y + 150));
      assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), true, 'a fling runs after the flick');
      const atLift = await wheels();
      await page.waitForFunction(count => window.__wheels() > count + 20, atLift, { timeout: 5000 }).catch(() => assert.fail('the fling keeps scrolling after the lift'));
      assert.ok((await page.evaluate(() => window.__codes())).slice(before).every(code => code === '65'), 'in the direction of the flick: newer');
      await page.evaluate(() => window.__fire('pointerdown', 1002, window.__y)); // a new touch on the handle
      assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), false, 'the new touch stops the fling');
      const stopped = await wheels();
      await hold(400);
      assert.equal(await wheels(), stopped, 'nothing more after the new touch');
      await page.evaluate(() => window.__fire('pointerup', 1002, window.__y));
      await hidden(2500, 'after the new touch is lifted');
    });

    await check('a flick stops when the page is hidden and when the terminal is switched', async () => {
      const startFling = async id => {
        await page.evaluate(id => window.__fire('pointerdown', id, window.__y), id);
        await page.evaluate(id => window.__flick(id, window.__y), id);
        await page.evaluate(id => window.__fire('pointerup', id, window.__y + 150), id);
        assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), true, 'a fling runs');
      };
      await startFling(1003);
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
      assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), false, 'pagehide stops the fling');
      await startFling(1004);
      await page.evaluate(() => window.dispatchEvent(new Event('blur')));
      assert.equal(await page.evaluate(() => window.__h5HandleScrolling()), false, 'a window blur stops the fling');
      await startFling(1005);
      await pick(page, 'Term 1');
      await page.waitForFunction(() => !window.__h5HandleScrolling(), null, { timeout: 3000 }).catch(() => assert.fail('switching the terminal stops the fling'));
      const settled = await wheels();
      await hold(300);
      assert.equal(await wheels(), settled, 'and nothing more is sent to the new terminal');
    });

    await context.close();
    assert.deepEqual(pageErrors, [], 'no browser runtime errors');
    assert.deepEqual(failures, [], `mouse handle scroll cases failed: ${failures.join('; ')}`);
    console.log('Phone mouse handle scroll: lost pointerup, stale finger, hidden page, lostpointercapture, blur, pagehide, second finger, switched terminal, a drag in place, the fling and its stops passed.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
