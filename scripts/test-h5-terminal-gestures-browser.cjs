// The sideways pan and the width of the page's terminal (public/js/terminal-gestures.js, h5.js) in real Chromium, and how it lives with the mouse handle.
// Phone (390 x 844, touch, real CDP touches): the terminal is touch-action: pan-y; a pan picks its axis in the first 10px and keeps it; a vertical pan on the
// body scrolls the normal buffer once (xterm's own touch scrolling, 1:1) and sends the alternate buffer nothing; in Wide mode a sideways pan moves the screen
// from anywhere in the box, its rightmost 42px too (the old wheel strip took them until v2.178), while a vertical drag that starts on the mouse handle scrolls
// and does not pan; in the alternate buffer the handle's pull sends wheel reports at the middle of the visible terminal; the cursor is followed after input;
// the terminal width in the header's More menu ("Terminal width: …") picks Fit / 200 / 500 / 1000 / 2000 (the current one ticked); the PTY gets the columns
// through the resize message; the copy view shows the wrap hint in Fit mode and widens from there (to the default 200); the choice is remembered. The handle's
// own scrolling is in test-h5-mouse-ball-browser.cjs and test-h5-wheel-stuck-browser.cjs.
// Computer (1440 x 900, mouse): Shift+wheel and a sideways wheel move the wide screen, the vertical wheel stays xterm's. The server is mocked (no data folder is used).
// H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const pageErrors = [];

async function openPage(browser, contextOptions, { storage = null } = {}) {
  const context = await browser.newContext(contextOptions);
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(storage => {
    localStorage.setItem('h5-input-block', 'off'); // this script tests the classic bottom bar, not the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md)
    if (storage && !sessionStorage.getItem('seeded')) { for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value); sessionStorage.setItem('seeded', '1'); }
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  }, storage);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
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
  await openTerminal(page);
  return { context, page };
}
async function openTerminal(page) {
  const wide = await page.evaluate(() => innerWidth >= 900);
  if (!wide) {
    await page.locator('#h5-tasks').waitFor({ state: 'visible' });
    await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
    await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).tap();
    await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  } else {
    await page.locator('.h5-task-item', { hasText: 'Fix login' }).click();
    await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).click();
  }
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
}

// In-page probes.
const probe = page => page.evaluate(() => {
  const el = document.querySelector('.h5-xterm:not([hidden])');
  const screen = el.querySelector('.xterm-screen');
  const transform = screen.style.transform;
  const ws = window.sockets.at(-1);
  const resizes = ws.sent.map(item => { try { return JSON.parse(item); } catch { return null; } }).filter(item => item && item.type === 'resize');
  const rowsEl = el.querySelectorAll('.xterm-rows > div').length;
  return {
    offset: transform ? -parseFloat(/translateX\((-?[\d.]+)px\)/.exec(transform)[1]) : 0,
    content: screen.offsetWidth, visible: el.clientWidth, wide: el.classList.contains('h5-wide'),
    lineHeight: screen.clientHeight / rowsEl, lastCols: resizes.length ? resizes.at(-1).cols : null, resizes: resizes.length,
    sent: ws.sent.filter(item => !item.startsWith('{')),
  };
});
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const shots = process.env.H5_SHOT_DIR;
  try {
    // ── Phone ──
    {
      const { context, page } = await openPage(browser, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: shots ? 3 : 1 });
      const cdp = await context.newCDPSession(page);
      const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
      // A pan: `steps` moves `ms` apart, then the lift (after `hold` ms of no movement: no momentum).
      const pan = async (x, y, dx, dy, { steps = 8, ms = 16, hold = 150 } = {}) => {
        await touch('touchStart', x, y);
        for (let i = 1; i <= steps; i++) { await touch('touchMove', x + dx * i / steps, y + dy * i / steps); if (ms) await page.waitForTimeout(ms); }
        if (hold) await page.waitForTimeout(hold);
        await touch('touchEnd');
      };
      const emit = data => page.evaluate(data => new Promise(done => { window.sockets.at(-1).emit(data); requestAnimationFrame(() => requestAnimationFrame(done)); }), data);
      assert.equal(await page.locator('#h5-wheel').count(), 0, 'no wheel strip any more');
      await page.waitForFunction(() => { const el = document.getElementById('h5-mouse-handle'); return el && el.style.display === 'block'; });
      const handleAt = async () => { const box = await page.locator('#h5-mouse-handle').boundingBox(); return { x: box.x + box.width / 2, y: box.y + box.height / 2, top: box.y }; };
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.h5-xterm:not([hidden])')).touchAction), 'pan-y', 'the body keeps pan-y: vertical drags stay the browser\'s and xterm\'s');
      // The phone has the terminal width in More (the app bar has no room for the switch).
      const widthMode = () => page.evaluate(() => window.H5UI.get().terminalWidth.mode);
      const pickWidth = async label => {
        await page.locator('#h5-header-more').tap();
        await page.locator('#h5-term-width').tap();
        await page.locator('#h5-term-width-menu [role="menu"]').waitFor();
        const ticked = await page.locator('#h5-term-width-menu [aria-checked="true"]').getAttribute('data-cols');
        await page.locator('#h5-term-width-menu [role="menuitemradio"]', { hasText: label }).tap();
        await page.locator('#h5-term-width-menu').waitFor({ state: 'detached' });
        return ticked;
      };
      assert.equal(await page.locator('.h5-header #h5-term-width').count(), 0, 'no width switch in the phone app bar');
      assert.equal(await widthMode(), 'fit', 'Fit mode at first');
      await page.locator('#h5-header-more').tap();
      assert.equal(await page.locator('#h5-term-width').textContent(), 'Terminal width: Fit to screen');
      await page.keyboard.press('Escape');
      await page.locator('#h5-header-more-menu').waitFor({ state: 'detached' });
      const fit = await probe(page);
      assert.ok(fit.lastCols > 20 && fit.lastCols < 100, `Fit gives the PTY the columns that fit (${fit.lastCols})`);
      assert.equal(fit.wide, false);
      assert.equal(fit.offset, 0);

      // Normal buffer: 300 lines, at the bottom. A pan down on the body (finger down) shows older lines, 1:1 (xterm's own touch scrolling), once; up shows newer.
      await emit(Array.from({ length: 300 }, (_, i) => `line ${i + 1}`).join('\r\n'));
      const rowsOf = () => page.evaluate(() => [...document.querySelectorAll('.h5-xterm:not([hidden]) .xterm-rows > div')].map(row => row.textContent.trim()));
      const topLine = async () => Number(((await rowsOf())[0].match(/^line (\d+)/) || [])[1] || 0);
      const bottom = await topLine();
      const lh = fit.lineHeight;
      await pan(150, 300, 0, 160);
      const older = await topLine();
      const expected = Math.round(160 / lh);
      assert.ok(Math.abs(bottom - older - expected) <= 1, `a pan down of 160px scrolls back about ${expected} lines (${bottom - older}): one scroller, no double scrolling`);
      await pan(150, 460, 0, -80);
      const newer = await topLine();
      assert.ok(Math.abs(newer - older - Math.round(80 / lh)) <= 1, `a pan up of 80px scrolls forward about ${Math.round(80 / lh)} lines (${newer - older})`);
      await page.waitForTimeout(300);
      assert.equal(await topLine(), newer, 'a slow lift has no momentum');
      // Fit mode: a sideways pan moves nothing (the screen fits) and does not scroll vertically either (axis lock).
      const lockedTop = await topLine();
      await pan(200, 300, -120, 30);
      assert.equal(await topLine(), lockedTop, 'a sideways pan does not scroll the history');
      assert.equal((await probe(page)).offset, 0, 'Fit mode has nothing to move sideways');
      // A tap is still a tap: no scroll.
      await page.touchscreen.tap(150, 300);
      assert.equal(await topLine(), lockedTop, 'a tap does not scroll');

      // Copy view (opened from the menu action; a held finger does not open it): Fit under 100 columns shows the wrap hint; "Widen terminal" switches to Wide (200) and the PTY gets 200 columns.
      await touch('touchStart', 150, 300);
      await page.waitForTimeout(650);
      await touch('touchEnd');
      assert.equal(await page.locator('#h5-copy').count(), 0, 'a held finger does not open the copy view');
      await page.evaluate(() => window.H5UI.actions.openCopy());
      await page.locator('#h5-copy').waitFor();
      await page.locator('#h5-copy-wrap-hint').waitFor();
      assert.equal(await page.locator('#h5-copy-wrap-hint span').first().textContent(), `Lines are wrapped at ${fit.lastCols} columns`);
      if (shots) await page.screenshot({ path: path.join(shots, 'gestures-copy-hint.png') });
      await page.locator('#h5-copy-widen').tap();
      await page.waitForFunction(() => { const sent = window.sockets.at(-1).sent.map(item => { try { return JSON.parse(item); } catch { return null; } }).filter(item => item && item.type === 'resize'); return sent.at(-1)?.cols === 200; });
      await page.locator('#h5-copy-wrap-hint').waitFor({ state: 'detached' });
      await page.locator('.h5-notice-message', { hasText: 'The new width applies to new output' }).waitFor();
      await page.locator('#h5-copy-close').tap();
      await page.locator('#h5-copy').waitFor({ state: 'detached' });
      assert.equal(await widthMode(), 'wide');
      assert.equal(await page.evaluate(() => localStorage.getItem('h5-terminal-width')), 'wide', 'the choice is remembered');
      let wide = await probe(page);
      assert.equal(wide.wide, true);
      assert.ok(wide.content > wide.visible * 2, `the screen is wider than the view (${wide.content} > ${wide.visible})`);

      // Wide: a sideways pan (finger left) moves the screen 1:1, clamped at both ends; the history does not move.
      const wideTop = await topLine();
      await pan(300, 300, -150, 0);
      wide = await probe(page);
      assert.ok(Math.abs(wide.offset - 150) <= 1, `a 150px pan moves the screen 150px (${wide.offset})`);
      assert.equal(await topLine(), wideTop, 'a sideways pan leaves the history where it is');
      await pan(340, 300, -335, 0);
      await pan(340, 300, -335, 0);
      await pan(340, 300, -335, 0);
      wide = await probe(page);
      assert.equal(wide.offset, wide.content - wide.visible, 'the offset stops at the right end');
      // The rightmost 42px of the box (above the handle) are the terminal's like the rest: a sideways pan that starts there moves the screen.
      const handle = await handleAt();
      assert.ok(handle.top > 400, `the handle sits low on the right edge, below the pans at y 300 (${handle.top})`);
      await pan(200, 300, 100, 0);
      const backed = (await probe(page)).offset;
      assert.ok(Math.abs(wide.offset - backed - 100) <= 1, `a pan to the right moves the screen back (${wide.offset - backed})`);
      await pan(375, 300, -80, 0);
      const fromEdge = (await probe(page)).offset;
      assert.ok(Math.abs(fromEdge - backed - 80) <= 1, `a sideways pan that starts in the rightmost 42px moves the wide screen (${fromEdge - backed})`);
      assert.equal(await topLine(), wideTop, '... and leaves the history where it is');
      if (shots) await page.screenshot({ path: path.join(shots, 'gestures-wide-right.png') });
      // Diagonal pans lock to their first axis.
      wide = await probe(page);
      const atEnd = wide.offset;
      await pan(200, 300, 60, 25);
      wide = await probe(page);
      assert.ok(Math.abs(atEnd - wide.offset - 60) <= 1, `a pan that leans sideways moves sideways only (${atEnd - wide.offset})`);
      assert.equal(await topLine(), wideTop, '... and not vertically');
      const sideways = wide.offset;
      await pan(200, 300, 25, 120);
      assert.equal((await probe(page)).offset, sideways, 'a pan that leans down does not move sideways');
      assert.ok(await topLine() < wideTop, '... and scrolls the history');
      // A vertical drag that starts on the mouse handle scrolls (the finger moving up: older lines, 3 times its travel) and never pans the wide screen.
      {
        const at = await handleAt();
        const top0 = await topLine();
        await touch('touchStart', at.x, at.y);
        for (let i = 1; i <= 5; i++) { await touch('touchMove', at.x, at.y - i * 16); await page.waitForTimeout(16); }
        await page.waitForFunction(top => { const row = document.querySelector('.h5-xterm:not([hidden]) .xterm-rows > div'); const n = Number((/^line (\d+)/.exec(row.textContent.trim()) || [])[1] || 0); return n && n < top; }, top0, { timeout: 8000 })
          .catch(() => assert.fail('a drag up on the handle scrolls to older lines'));
        await touch('touchEnd');
        await page.waitForFunction(() => !window.__h5HandleScrolling());
        assert.equal((await probe(page)).offset, sideways, 'a vertical drag on the handle does not move the wide screen sideways');
      }
      // Output does not pull the view back while the user has panned the cursor away; input does.
      await emit('\r\n$ ');
      assert.equal((await probe(page)).offset, sideways, 'output does not move a view the user panned away from the cursor');
      await page.locator('#h5-keys [data-key="Escape"]').tap();
      await page.waitForFunction(() => !document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').style.transform);
      assert.equal((await probe(page)).offset, 0, 'input brings the cursor (column 0) back into view');
      // Output that moves the cursor past the right edge is followed (the view follows the cursor until the user pans away).
      await emit('x'.repeat(120));
      wide = await probe(page);
      const cell = wide.content / 200;
      assert.ok(wide.offset > 0 && 122 * cell <= wide.offset + wide.visible + 1, `the cursor at column 122 is kept in view (offset ${wide.offset})`);
      // Wide without history (a cleared screen): a pan moves the screen, also one that starts in the rightmost 42px.
      await emit('\x1b[H\x1b[2J\x1b[3J$ ');
      await page.locator('#h5-keys [data-key="Escape"]').tap();
      await page.waitForFunction(() => !document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').style.transform);
      await pan(300, 300, -120, 0);
      const clearedPan = (await probe(page)).offset;
      assert.ok(Math.abs(clearedPan - 120) <= 1, `without history a pan still moves the wide screen (${clearedPan})`);
      await pan(352, 300, 34, 0);
      assert.ok(Math.abs(clearedPan - (await probe(page)).offset - 34) <= 1, 'a sideways pan that starts in the rightmost 42px moves the wide screen too');

      // More > Terminal width: the list ticks 200; pick 500 columns; then Fit to screen goes back to the columns that fit.
      assert.equal(await pickWidth('500 columns'), '200', 'the current width (200) is ticked');
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('"cols":500')));
      assert.equal(await widthMode(), 'wide');
      assert.equal(await page.evaluate(() => localStorage.getItem('h5-terminal-wide-cols')), '500');
      assert.equal((await probe(page)).lastCols, 500);
      if (shots) { await page.locator('#h5-header-more').tap(); await page.locator('#h5-term-width').tap(); await page.waitForTimeout(400); await page.screenshot({ path: path.join(shots, 'gestures-width-menu.png') }); await page.keyboard.press('Escape'); await page.locator('#h5-term-width-menu').waitFor({ state: 'detached' }); }
      assert.equal(await pickWidth('Fit to screen'), '500');
      await page.waitForFunction(cols => { const sent = window.sockets.at(-1).sent.map(item => { try { return JSON.parse(item); } catch { return null; } }).filter(item => item && item.type === 'resize'); return sent.at(-1)?.cols === cols; }, fit.lastCols);
      assert.equal(await widthMode(), 'fit', 'Fit to screen goes back to Fit');
      assert.equal((await probe(page)).wide, false);
      await pickWidth('500 columns'); // Wide 500 again for the alternate buffer
      await page.waitForFunction(() => window.sockets.at(-1).sent.filter(item => item.includes('"cols":500')).length >= 2);

      // Alternate buffer with mouse tracking (Claude Code, vim with mouse): a vertical pan on the body sends nothing (that is the handle's job); the
      // handle's pull sends wheel reports at the middle of the visible terminal; a sideways pan moves the screen and sends nothing.
      await emit('\x1b[?1049h\x1b[?1000h\x1b[?1006h\x1b[2J\x1b[Hfull screen app');
      const reports = async () => (await probe(page)).sent.filter(item => /^\x1b\[<6[45];/.test(item)).map(item => item.slice(3, 5));
      let before = (await reports()).length;
      await pan(150, 500, 0, -100);
      await pan(150, 300, 0, 100);
      await page.waitForTimeout(100);
      assert.equal((await reports()).length, before, 'a vertical pan on the body sends no wheel reports');
      // The cell in the middle of the visible terminal (1-based, as SGR reports count), and the one under the handle.
      const cells = await page.evaluate(() => {
        const el = document.querySelector('.h5-xterm:not([hidden])');
        const screen = el.querySelector('.xterm-screen').getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const handleBox = document.getElementById('h5-mouse-handle').getBoundingClientRect();
        const cols = 500;
        const cell = screen.width / cols;
        const rowsN = el.querySelectorAll('.xterm-rows > div').length;
        const rowH = screen.height / rowsN;
        return {
          col: Math.floor((box.left + box.width / 2 - screen.left) / cell) + 1, row: Math.floor((box.top + box.height / 2 - screen.top) / rowH) + 1,
          handleCol: Math.floor((handleBox.left + handleBox.width / 2 - screen.left) / cell) + 1,
        };
      });
      const at = await handleAt();
      await touch('touchStart', at.x, at.y);
      for (let i = 1; i <= 5; i++) { await touch('touchMove', at.x, at.y - i * 20); await page.waitForTimeout(16); }
      await page.waitForFunction(count => window.sockets.at(-1).sent.filter(item => /^\x1b\[<6[45];/.test(item)).length >= count, before + 3, { timeout: 8000 });
      await touch('touchEnd');
      const pulledFull = (await probe(page)).sent.filter(item => /^\x1b\[<6[45];/.test(item)).slice(before);
      const pulled = pulledFull.map(item => item.slice(3, 5));
      assert.ok(pulled.length >= 3 && pulled.every(code => code === '64'), `dragging the handle up in Wide mode sends wheel-up reports (${pulled.join(',')})`);
      for (const item of pulledFull) {
        const [, col, row] = /^\x1b\[<6[45];(\d+);(\d+)M$/.exec(item).map(Number);
        assert.ok(Math.abs(col - cells.col) <= 1 && Math.abs(row - cells.row) <= 1, `the wheel report points at the middle of the visible terminal (${col};${row}, expected about ${cells.col};${cells.row})`);
        assert.ok(Math.abs(col - cells.handleCol) > 5, `not at the handle's column (${col} vs ${cells.handleCol})`);
      }
      await page.waitForFunction(() => !window.__h5HandleScrolling());
      before = (await reports()).length;
      const altOffset = (await probe(page)).offset;
      await pan(300, 400, -120, 20);
      assert.equal((await reports()).length, before, 'a sideways pan sends nothing to the program');
      assert.ok(Math.abs((await probe(page)).offset - altOffset - 120) <= 1, 'a sideways pan in the alternate buffer moves the screen');
      before = (await reports()).length;
      await page.touchscreen.tap(150, 400);
      await page.waitForTimeout(100);
      assert.equal((await reports()).length, before, 'a tap sends no wheel report');
      // Without mouse mode (less, a pager): a vertical pan on the body sends no arrows either.
      await emit('\x1b[?1000l\x1b[?1006l');
      const arrows = async () => (await probe(page)).sent.filter(item => /^\x1b[[O][AB]$/.test(item)).map(item => item.at(-1));
      before = (await arrows()).length;
      await pan(150, 500, 0, -100);
      await page.waitForTimeout(100);
      assert.equal((await arrows()).length, before, 'without mouse mode a pan on the body sends no arrows');
      await emit('\x1b[?1049l');

      // Remembered: a new page starts in Wide 500 and sizes the PTY so at once.
      await page.reload(); // the open terminal is remembered too
      await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('"cols":500')));
      assert.equal(await widthMode(), 'wide', 'Wide is remembered after a reload');
      await cdp.detach();
      await context.close();
    }

    // ── Computer: mouse wheel ──
    {
      const { context, page } = await openPage(browser, { viewport: { width: 1440, height: 900 } }, { storage: { 'h5-terminal-width': 'wide', 'h5-terminal-wide-cols': '200' } });
      await page.waitForFunction(() => window.sockets.at(-1).sent.some(item => item.includes('"cols"')));
      await page.evaluate(() => new Promise(done => { window.sockets.at(-1).emit(Array.from({ length: 200 }, (_, i) => `row ${i}`).join('\r\n')); requestAnimationFrame(() => requestAnimationFrame(done)); }));
      const first = await probe(page);
      assert.equal(first.lastCols, 200, 'the remembered Wide 200 sizes the PTY');
      assert.equal(first.wide, true, '200 columns at 13px are wider than the 1440 window less the sidebar');
      const box = await page.locator('.h5-xterm:not([hidden])').boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, -200);
      await page.waitForTimeout(100);
      assert.equal((await probe(page)).offset, 0, 'the vertical wheel does not move sideways');
      await page.keyboard.down('Shift');
      await page.mouse.wheel(0, 100);
      await page.keyboard.up('Shift');
      await page.waitForTimeout(100);
      const shifted = await probe(page);
      assert.ok(shifted.offset > 0, `Shift+wheel moves the wide screen sideways (${shifted.offset})`);
      await page.mouse.wheel(-40, 0);
      await page.waitForTimeout(100);
      assert.ok((await probe(page)).offset < shifted.offset, 'a sideways wheel moves it back');
      assert.equal(await page.locator('#h5-term-width').getAttribute('aria-pressed'), 'true');
      await context.close();
    }
    assert.deepEqual(pageErrors, [], 'no page errors');
    console.log('h5 terminal gestures browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
