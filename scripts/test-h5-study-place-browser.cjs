// The fixed place of the study bubble and the long press that moves it (scripts/h5-shell/StudyBubble.jsx `usePlace`, study-place.mjs; "The place of the bubble" in
// docs/design/study-spelling.md) in real headless Chromium at 390 x 844 with real touches (CDP). The Learn API is mocked as in test-h5-study-browser.cjs.
// Checked: the bubble opens at its default place (centred, against the top of the free box, 8 px margin, no tail) and does not follow the handle (the handle is moved
// and the bubble stays); a long press on the header lifts it (a tick, the raised look) and a drag moves it by exactly the finger's travel, kept inside the free box,
// and the lift saves the place as two fractions (`h5-study-place`); a long press on a tile, the speaker or a button never moves it and a normal tile tap still spells;
// a reload keeps the place; two quick taps on the header reset it and clear the key; a tall bubble (a 15-letter word) stays inside the free box; the keyboard open
// (the viewport shortened) keeps the bubble above it and the place comes back when it closes, the stored text unchanged all the while; a 320 px wide screen; reduced
// motion (no scale, the stronger shadow still shows). H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;
const ZH = '\u9650\u6d41'; // a Chinese meaning, escaped: the source has no Chinese characters
const KEY = 'h5-study-place';

const card = (id, en, phonetic = '/x/') => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic, due_at: '2026-01-01T00:00:00.000Z', reps: 1, suspended: false });

async function openPage(browser, learn, { viewport = { width: 390, height: 844 }, reducedMotion = 'no-preference' } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
      emit(data) { this.onmessage?.({ data }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.__vibrations = [];
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: steps => { window.__vibrations.push(steps); return true; } });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } });
    // Study mode on (a tap on the handle opens the bubble) and the long press on the handle picks the handle up to move it (no fan): the two ways in that need no menu.
    localStorage.setItem('h5-study-mode', 'on');
    localStorage.setItem('h5-handle-fan', 'off');
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const request = route.request();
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
    if (url.pathname === '/api/learn/settings') return json({ study_with_handle: true, study_start_s: 15 });
    if (url.pathname === '/api/learn/queue') return json({ cards: learn.deck.filter(item => !learn.answers.some(answer => answer.id === item.id)).slice(0, Number(url.searchParams.get('limit')) || 20) });
    if (url.pathname === '/api/learn/summary') return json({ due: 0, next_due_at: null, new_left: 0, words: 20, done_today: 0, goal: 20 });
    const answer = /^\/api\/learn\/cards\/(\d+)\/answer$/.exec(url.pathname);
    if (answer && request.method() === 'POST') {
      learn.answers.push({ id: Number(answer[1]), ...JSON.parse(request.postData()) });
      return json({ card: { id: Number(answer[1]), due_at: new Date(Date.now() + 2 * 86400000).toISOString() } });
    }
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
  await page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block', null, { timeout: 5000 });
}

// A page with its helpers: the touch, the bubble, the free box (the terminal's visible part above the bottom bar, less the 8 px margin).
async function session(browser, learn, options) {
  const { context, page, errors } = await openPage(browser, learn, options);
  await openTerminal(page);
  const cdp = await context.newCDPSession(page);
  const api = {
    context, page, errors, cdp,
    touch: (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] }),
    handlePoint: () => page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }),
    bubble: () => page.evaluate(() => { const r = document.getElementById('h5-study-bubble').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }),
    free: () => page.evaluate(() => {
      const box = document.getElementById('h5-terminal').getBoundingClientRect();
      const bar = document.getElementById('h5-bottom');
      const vv = window.visualViewport;
      const bottom = Math.min(box.bottom, vv.offsetTop + vv.height, bar && !bar.hasAttribute('data-block') ? bar.getBoundingClientRect().top : Infinity);
      return { left: Math.max(box.left, 0) + 8, top: Math.max(box.top, 0) + 8, right: Math.min(box.right, vv.width) - 8, bottom: bottom - 8 };
    }),
    stored: () => page.evaluate(key => localStorage.getItem(key), KEY),
    shot: async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `study-place-${name}.png`) }); } },
    steady: () => page.waitForFunction(() => document.getAnimations().every(animation => !animation.id.startsWith('h5-motion:study')), null, { timeout: 5000 }),
  };
  // The two ways to open the bubble with Study mode on: a tap on the handle (its Study look shows once the settings are known).
  api.open = async () => {
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').hasAttribute('data-study'), null, { timeout: 5000 });
    const at = await api.handlePoint();
    await api.touch('touchStart', at.x, at.y);
    await api.touch('touchEnd');
    await page.locator('#h5-study-meaning, #h5-study-empty, #h5-study-loading').first().waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
    await api.steady();
  };
  // A finger down at (x, y) for a hold, then moved along `path`, optionally lifted. Returns when the bubble is lifted (or not: `lift` false).
  api.press = async (x, y) => { await api.touch('touchStart', x, y); };
  api.glide = async (from, to, steps = 8) => { for (let i = 1; i <= steps; i += 1) await api.touch('touchMove', from.x + (to.x - from.x) * i / steps, from.y + (to.y - from.y) * i / steps); };
  api.lifted = () => page.waitForFunction(() => document.getElementById('h5-study-bubble')?.hasAttribute('data-lifted'), null, { timeout: 4000 });
  api.settled = () => page.waitForFunction(() => !document.getElementById('h5-study-bubble').hasAttribute('data-lifted'), null, { timeout: 4000 });
  api.at = (selector, dx = 0, dy = 0) => page.evaluate(([selector, dx, dy]) => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.left + r.width / 2 + dx, y: r.top + r.height / 2 + dy }; }, [selector, dx, dy]);
  return api;
}
const near = (a, b, eps, message) => assert.ok(Math.abs(a - b) <= eps, `${message}: ${a} vs ${b}`);
const inside = (free, b, message) => assert.ok(b.left >= free.left - 0.5 && b.top >= free.top - 0.5 && b.right <= free.right + 0.5 && b.bottom <= free.bottom + 0.5, `${message}: ${JSON.stringify(b)} in ${JSON.stringify(free)}`);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const learn = { deck: [card(1, 'cache', '/kæʃ/'), card(2, 'token'), card(3, 'retry'), card(4, 'queue'), card(5, 'mutex')], answers: [] };
    const s = await session(browser, learn);
    const { page, touch } = s;

    // ── The default place: centred, against the top of the free box, no tail, nothing stored ──
    await s.open();
    const free = await s.free();
    let box = await s.bubble();
    near(box.left, (390 - 322) / 2, 0.6, 'horizontally centred');
    near(box.top, free.top, 0.6, 'against the top of the free box (8 px margin)');
    near(box.width, 322, 0.6, 'the bubble keeps its width');
    inside(free, box, 'inside the free box');
    assert.equal(await page.locator('.h5-study-tail').count(), 0, 'no tail: it points at nothing now');
    assert.equal(await s.stored(), null, 'the default place stores nothing');
    assert.equal(await page.locator('#h5-study-bubble').getAttribute('role'), 'dialog');
    assert.equal(await page.locator('#h5-study-slots').locator('xpath=ancestor::*[@role="dialog"]').count(), 1);
    await s.shot('default');
    const startHandle = await s.handlePoint();

    // ── It does not follow the handle: the handle is picked up (a long press, the fan is off here) and put lower; the bubble stays ──
    {
      await touch('touchStart', startHandle.x, startHandle.y);
      await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'move', null, { timeout: 4000 });
      await s.glide(startHandle, { x: 200, y: 600 }, 10);
      await touch('touchEnd');
      await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 4000 });
      const moved = await s.handlePoint();
      assert.ok(Math.abs(moved.x - startHandle.x) > 20 || Math.abs(moved.y - startHandle.y) > 20, `the handle moved: ${JSON.stringify(moved)}`);
      assert.deepEqual(await s.bubble(), box, 'the bubble stayed where it was');
      assert.equal(await s.stored(), null, 'and nothing was stored');
      // Put the handle back at the edge for the next steps.
      await touch('touchStart', moved.x, moved.y);
      await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'move', null, { timeout: 4000 });
      await s.glide(moved, { x: 380, y: 624 }, 10);
      await touch('touchEnd');
      await page.waitForFunction(() => document.getElementById('h5-mouse-handle').dataset.state === 'idle', null, { timeout: 4000 });
      assert.deepEqual(await s.bubble(), box, 'still the same place');
    }

    // ── A long press on a quiet part (the dots of the header) lifts the bubble; the finger carries it by its own travel; the lift saves the place ──
    {
      const grab = await s.at('#h5-study-bubble .h5-study-dots');
      const before = await page.evaluate(() => window.__vibrations.length);
      await s.press(grab.x, grab.y);
      await s.lifted();
      assert.ok((await page.evaluate(() => window.__vibrations.length)) > before, 'one tick when it lifts');
      await s.steady();
      const raised = await page.evaluate(() => { const c = getComputedStyle(document.getElementById('h5-study-bubble')); return { scale: c.scale, shadow: c.boxShadow }; });
      assert.equal(raised.scale, '1.02', 'the raised look: a 1.02 scale');
      assert.match(raised.shadow, /40px/, 'and the stronger shadow of the lifted notice');
      await s.glide(grab, { x: grab.x - 20, y: grab.y + 150 }, 10);
      await page.waitForFunction(([left, top]) => document.getElementById('h5-study-bubble').style.translate === `${left}px ${top}px`, [box.left - 20, box.top + 150], { timeout: 4000 });
      const mid = await s.bubble();
      // The scale grows the box a little around its centre: the layout place (translate) is the exact one.
      const place = await page.evaluate(() => document.getElementById('h5-study-bubble').style.translate);
      assert.equal(place, `${box.left - 20}px ${box.top + 150}px`, 'moved by exactly the finger\'s travel (the touch\'s offset inside the bubble is kept)');
      inside(free, { left: mid.left + 3, top: mid.top + 3, right: mid.right - 3, bottom: mid.bottom - 3 }, 'inside the free box while moving');
      await s.shot('lifted');
      assert.equal(await s.stored(), null, 'nothing is stored before the finger lets go');
      await touch('touchEnd');
      await s.settled();
      await s.steady();
      box = await s.bubble();
      near(box.left, 14, 0.6, 'where the finger let go');
      near(box.top, free.top + 150, 0.6, 'where the finger let go (y)');
      const stored = JSON.parse(await s.stored());
      const rangeX = free.right - free.left - 322;
      const rangeY = free.bottom - free.top - box.height;
      near(stored.x, (14 - free.left) / rangeX, 0.001, 'the fraction x of the range');
      near(stored.y, 150 / rangeY, 0.001, 'the fraction y of the range');
      assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-study-bubble')).scale), 'none', 'the raised look goes when it is let go');
      await s.shot('moved');
    }

    // ── Past the free box: clamped to its edge, whole bubble inside, no snapping in between ──
    {
      const grab = await s.at('#h5-study-bubble .h5-study-dots');
      await s.press(grab.x, grab.y);
      await s.lifted();
      await s.glide(grab, { x: grab.x - 400, y: grab.y + 900 }, 12);
      await touch('touchEnd');
      await s.settled();
      await s.steady();
      box = await s.bubble();
      near(box.left, free.left, 0.6, 'against the left edge of the free box');
      near(box.bottom, free.bottom, 0.6, 'against the bottom of the free box (never over the key row)');
      const stored = JSON.parse(await s.stored());
      assert.deepEqual([stored.x, stored.y], [0, 1], 'the corner is the fractions 0 and 1');
      // Back to a middle place (no snapping to an edge).
      const g2 = await s.at('#h5-study-bubble .h5-study-dots');
      await s.press(g2.x, g2.y);
      await s.lifted();
      await s.glide(g2, { x: g2.x + 30, y: g2.y - 200 }, 8);
      await touch('touchEnd');
      await s.settled();
      await s.steady();
      box = await s.bubble();
      near(box.left, free.left + 30, 0.6, 'a free place in between (x)');
      near(box.bottom, free.bottom - 200, 0.6, 'a free place in between (y)');
    }

    // ── The reload keeps the place ──
    {
      const kept = await s.stored();
      const expect = box;
      await page.reload();
      // A reload opens the session shown last (the shared Recent list), so the terminal and its handle come by themselves.
      await page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block', null, { timeout: 15000 });
      await s.open();
      assert.equal(await s.stored(), kept, 'the stored text is the same');
      const after = await s.bubble();
      near(after.left, expect.left, 0.6, 'the place after a reload (x)');
      near(after.top, expect.top, 0.6, 'the place after a reload (y)');
    }

    // ── Buttons and tiles never start a move; a normal tap there works; a quiet part (the empty padding) still does ──
    {
      const before = await s.bubble();
      const storedBefore = await s.stored();
      const tile = await page.evaluate(() => { const el = document.querySelector('#h5-study-tiles button[data-tile]'); return { id: el.dataset.tile, ch: el.getAttribute('aria-label') }; });
      const at = await s.at(`#h5-study-tiles button[data-tile="${tile.id}"]`);
      await s.press(at.x, at.y);
      await page.waitForTimeout(800); // longer than the 500 ms hold: nothing may lift (a negative cannot be awaited)
      assert.equal(await page.locator('#h5-study-bubble[data-lifted]').count(), 0, 'a long press on a tile does not lift the bubble');
      await s.glide(at, { x: at.x - 60, y: at.y - 60 }, 4);
      await touch('touchEnd');
      assert.deepEqual(await s.bubble(), before, 'and does not move it');
      assert.equal(await s.stored(), storedBefore, 'nor change the place');
      for (const selector of ['#h5-study-hint', '#h5-study-idk']) {
        const p = await s.at(selector);
        await s.press(p.x, p.y);
        await page.waitForTimeout(700);
        assert.equal(await page.locator('#h5-study-bubble[data-lifted]').count(), 0, `a long press on ${selector} does not lift the bubble`);
        await touch('touchEnd');
        // The press is a normal tap on the button (the hint fills a letter, "I don't know" shows the answer, which changes the bubble's height): the place is the stored one.
        assert.equal(await s.stored(), storedBefore, `${selector} did not change the place`);
        near((await s.bubble()).left, before.left, 0.6, `${selector} did not move it sideways`);
        if (selector === '#h5-study-idk') await page.waitForFunction(() => document.getElementById('h5-study-slots').dataset.state === 'revealed', null, { timeout: 3000 });
      }
      // The same bubble with the answer shown: the speaker and the Next word button are buttons too.
      // (The grade chip arrives with the saved answer and moves the speaker: wait for it.)
      await page.waitForFunction(() => document.getElementById('h5-study-next-word') && document.getElementById('h5-study-speak') && /Back in/.test(document.getElementById('h5-study-grade')?.textContent || ''), null, { timeout: 5000 });
      for (const selector of ['#h5-study-speak', '#h5-study-next-word']) {
        const p = await s.at(selector);
        await s.press(p.x, p.y);
        await page.waitForTimeout(700);
        assert.equal(await page.locator('#h5-study-bubble[data-lifted]').count(), 0, `a long press on ${selector} does not lift the bubble`);
        await touch('touchEnd');
      }
      // A word in play: a normal tap on a tile spells the letter.
      // (The press on Next word was a normal tap: the next word is on.)
      await page.waitForFunction(() => document.querySelector('#h5-study-tiles button[data-tile]') && document.getElementById('h5-study-slots').dataset.state === 'playing', null, { timeout: 5000 });
      const letters = await page.evaluate(() => [...document.querySelectorAll('#h5-study-tiles button[data-tile]')].map(el => el.getAttribute('aria-label')));
      const word = ['cache', 'token', 'retry', 'queue', 'mutex'].find(item => [...item].sort().join('') === [...letters].sort().join(''));
      assert.ok(word, `the word is one of the deck: ${letters}`);
      await page.locator(`#h5-study-tiles button[data-tile][aria-label="${word[0]}"]:not(:disabled)`).first().tap();
      await page.waitForFunction(first => document.querySelector('#h5-study-slots .h5-study-slot:not([data-fixed])')?.textContent === first, word[0], { timeout: 3000 });
      assert.equal(await s.stored(), storedBefore, 'and the place is still the stored one');
    }

    // ── Two quick taps on the header put it back to the default place and clear the key ──
    {
      assert.notEqual(await s.stored(), null);
      const head = await s.at('#h5-study-bubble .h5-study-dots', 40, 0);
      await touch('touchStart', head.x, head.y);
      await touch('touchEnd');
      assert.notEqual(await s.stored(), null, 'one tap does not reset');
      await touch('touchStart', head.x, head.y);
      await touch('touchEnd');
      await page.waitForFunction(key => localStorage.getItem(key) === null, KEY, { timeout: 4000 });
      await page.waitForFunction(left => Math.abs(document.getElementById('h5-study-bubble').getBoundingClientRect().left - left) < 1, (390 - 322) / 2, { timeout: 4000 });
      const reset = await s.bubble();
      near(reset.top, free.top, 0.6, 'back at the top');
      near(reset.left, (390 - 322) / 2, 0.6, 'and centred');
      assert.equal(await s.stored(), null, 'the key is cleared');
    }

    // ── Two taps far apart in time are not a reset ──
    {
      const g = await s.at('#h5-study-bubble .h5-study-dots');
      await s.press(g.x, g.y);
      await s.lifted();
      await s.glide(g, { x: g.x, y: g.y + 100 }, 5);
      await touch('touchEnd');
      await s.settled();
      const head = await s.at('#h5-study-bubble .h5-study-dots', 40, 0);
      await touch('touchStart', head.x, head.y);
      await touch('touchEnd');
      await page.waitForTimeout(600); // longer than the 350 ms window
      await touch('touchStart', head.x, head.y);
      await touch('touchEnd');
      await page.waitForTimeout(150);
      assert.notEqual(await s.stored(), null, 'two slow taps do not reset');
    }

    // ── The keyboard open: the free box shrinks, the bubble goes above it, the stored text never changes, and the place returns when it closes ──
    {
      const kept = await s.stored();
      const g = await s.at('#h5-study-bubble .h5-study-dots');
      await s.press(g.x, g.y);
      await s.lifted();
      await s.glide(g, { x: g.x, y: g.y + 900 }, 10);
      await touch('touchEnd');
      await s.settled();
      await s.steady();
      const low = await s.bubble();
      const lowStored = await s.stored();
      assert.notEqual(lowStored, kept);
      await page.setViewportSize({ width: 390, height: 600 });
      await page.waitForFunction(() => document.getElementById('h5-study-bubble').getBoundingClientRect().bottom <= 600 - 8 + 0.5, null, { timeout: 5000 });
      const kb = await s.bubble();
      const kbFree = await s.free();
      inside(kbFree, kb, 'above the keyboard');
      assert.ok(kb.top < low.top, 'it moved up');
      assert.equal(await s.stored(), lowStored, 'the keyboard\'s clamping wrote nothing');
      await s.shot('keyboard');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForFunction(bottom => Math.abs(document.getElementById('h5-study-bubble').getBoundingClientRect().bottom - bottom) < 1, low.bottom, { timeout: 5000 });
      assert.equal(await s.stored(), lowStored, 'still the same text');
      near((await s.bubble()).top, low.top, 0.6, 'the stored place is back');
    }

    // ── A tall bubble (a 15-letter word) stays inside the free box at the bottom and at the top ──
    {
      await page.locator('#h5-study-close').tap();
      await page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });
      learn.deck = [card(41, 'internationally')];
      learn.answers.length = 0;
      // The round in memory still holds the old words: finish it with "I don't know" and Done.
      await s.open();
      for (let i = 0; i < 8; i += 1) {
        const state = await page.evaluate(() => (document.getElementById('h5-study-end') ? 'end' : document.getElementById('h5-study-slots')?.dataset.state || 'none'));
        if (state === 'end') break;
        // A tap on a shell with no input line showed the terminal's keyboard, which floats over the bubble: put it away.
        await page.evaluate(() => window.H5UI.actions.rowKeyboard(null));
        if (state === 'playing') await page.locator('#h5-study-idk').tap();
        else if (state === 'revealed') await page.locator('#h5-study-next-word').tap();
        await page.waitForFunction(() => document.getElementById('h5-study-end') || ['playing', 'revealed'].includes(document.getElementById('h5-study-slots')?.dataset.state), null, { timeout: 6000 }).catch(() => {});
        await page.waitForTimeout(100);
      }
      await page.locator('#h5-study-done').tap();
      await page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });
      await s.open();
      await page.waitForFunction(() => document.querySelectorAll('#h5-study-slots .h5-study-row').length === 2, null, { timeout: 5000 });
      await s.steady();
      let tall = await s.bubble();
      assert.ok(tall.height >= 350, `a tall bubble (${tall.height})`);
      inside(free, tall, 'a tall bubble stays inside the free box at the stored place');
      const g = await s.at('#h5-study-bubble .h5-study-dots');
      await s.press(g.x, g.y);
      await s.lifted();
      await s.glide(g, { x: g.x + 500, y: g.y + 900 }, 10);
      await touch('touchEnd');
      await s.settled();
      await s.steady();
      tall = await s.bubble();
      inside(free, tall, 'at the bottom right corner');
      near(tall.bottom, free.bottom, 0.6, 'the bottom of the bubble is at the margin');
      // Over the handle: the handle is drawn above the bubble, so a finger on it still reaches it.
      const hp = await s.handlePoint();
      assert.ok(hp.x > tall.left && hp.x < tall.right && hp.y > tall.top && hp.y < tall.bottom, `the bubble is over the handle here: ${JSON.stringify(hp)} in ${JSON.stringify(tall)}`);
      assert.equal(await page.evaluate(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest('#h5-mouse-handle')), [hp.x, hp.y]), true, 'the handle is above the bubble');
      await s.shot('fifteen');
      const g3 = await s.at('#h5-study-bubble .h5-study-dots');
      await s.press(g3.x, g3.y);
      await s.lifted();
      await s.glide(g3, { x: g3.x - 500, y: g3.y - 900 }, 10);
      await touch('touchEnd');
      await s.settled();
      await s.steady();
      tall = await s.bubble();
      inside(free, tall, 'at the top left corner');
      near(tall.top, free.top, 0.6, 'the top of the bubble is at the margin');
      // Its controls are still at least 44 px.
      for (const tile of await page.locator('#h5-study-tiles .h5-study-tile').all()) { const r = await tile.boundingBox(); assert.ok(r.width >= 43.5 && r.height >= 43.5, `a tile is at least 44 px (${r.width} x ${r.height})`); }
    }

    assert.deepEqual(s.errors, [], `no page errors: ${s.errors.join(' | ')}`);
    await s.context.close();

    // ── A 320 px wide screen: the bubble is as wide as the free box allows and stays inside while it is moved ──
    {
      const narrow = await session(browser, { deck: [card(1, 'cache'), card(2, 'token')], answers: [] }, { viewport: { width: 320, height: 640 } });
      await narrow.open();
      const f = await narrow.free();
      let b = await narrow.bubble();
      near(b.width, 304, 0.6, 'cut to the screen: 320 less two margins');
      near(b.left, 8, 0.6, 'with the margin on both sides');
      inside(f, b, 'inside at 320 px');
      const g = await narrow.at('#h5-study-bubble .h5-study-dots');
      await narrow.press(g.x, g.y);
      await narrow.lifted();
      await narrow.glide(g, { x: g.x + 200, y: g.y + 200 }, 8);
      await narrow.touch('touchEnd');
      await narrow.settled();
      await narrow.steady();
      b = await narrow.bubble();
      inside(f, b, 'inside at 320 px after a move');
      near(b.left, 8, 0.6, 'no room to move sideways');
      await narrow.shot('narrow');
      assert.deepEqual(narrow.errors, []);
      await narrow.context.close();
    }

    // ── Reduced motion: it still lifts (the stronger shadow), but nothing scales or animates ──
    {
      const calm = await session(browser, { deck: [card(1, 'cache'), card(2, 'token')], answers: [] }, { reducedMotion: 'reduce' });
      await calm.open();
      const g = await calm.at('#h5-study-bubble .h5-study-dots');
      await calm.press(g.x, g.y);
      await calm.lifted();
      const look = await calm.page.evaluate(() => { const el = document.getElementById('h5-study-bubble'); const c = getComputedStyle(el); return { scale: c.scale, shadow: c.boxShadow, lift: el.getAnimations().filter(a => a.id === 'h5-motion:study-lift').length }; });
      assert.equal(look.scale, 'none', 'no scale with reduced motion');
      assert.equal(look.lift, 0, 'no lift animation');
      assert.match(look.shadow, /40px/, 'the stronger shadow still shows');
      await calm.glide(g, { x: g.x - 10, y: g.y + 60 }, 4);
      await calm.touch('touchEnd');
      await calm.settled();
      assert.notEqual(await calm.stored(), null, 'and it still moves and saves');
      await calm.context.close();
    }

    console.log('study place browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
