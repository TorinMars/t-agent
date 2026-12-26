// The physical keyboard and the mouse drag of the study bubble (scripts/h5-shell/StudyBubble.jsx, study-keys.mjs, study-place.mjs; "The physical keyboard" and "The place of the
// bubble" in docs/design/study-spelling.md) in real headless Chromium with real keyboard and mouse events, at 1280 x 800 with no touch (input mode "pointer"), and a 390 x 844
// touch context. The Learn API is mocked as in test-h5-study-place-browser.cjs; the terminal is the page's real xterm with a fake WebSocket that records what is typed to it.
// Keys: the bubble takes the focus when it opens; letters spell the word (the same as a tap on the tile: the slot fills, the tile is dimmed, a wrong one is a refused tile with
// the double buzz and one try, the third shows the answer); Backspace takes a letter back; Enter is "Next word" (and moves on at once from a word that waits for its timer);
// Escape collapses the bubble and the focus goes back to the terminal; a held key is one try; Ctrl, Meta, Alt, Tab, the arrows, function keys and an input method's
// composition are not taken; after a click on the terminal the letters go to the terminal and the bubble gets none; on a touch screen nothing takes the focus.
// Mouse: a press on the bubble's background and a drag of 4 px moves it (the offset kept, clamped to the free box, saved as two fractions, kept over a reload); a drag that
// starts on a tile does not move it and a click on a tile still presses it; Escape while dragging puts it back; the click that ends a drag presses nothing; a double click on
// the header resets the place; a touch long press works as before. H5_SHOT_DIR=<dir> saves screenshots.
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
const near = (a, b, eps, message) => assert.ok(Math.abs(a - b) <= eps, `${message}: ${a} vs ${b}`);
const inside = (free, b, message) => assert.ok(b.left >= free.left - 0.5 && b.top >= free.top - 0.5 && b.right <= free.right + 0.5 && b.bottom <= free.bottom + 0.5, `${message}: ${JSON.stringify(b)} in ${JSON.stringify(free)}`);

async function openPage(browser, learn, { desktop, mode = 'on', agent = false }) {
  const context = await browser.newContext(desktop
    ? { viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1, reducedMotion: 'no-preference' } // named here: the shake and the raised look are checked, so the runner's default of reduced motion is not wanted
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(mode => {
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
    // The shake is 240 ms long: it is recorded when it starts (an element's animate call with the shake's keyframes), not looked for afterwards.
    window.__shakes = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, ...rest) {
      if (Array.isArray(frames) && frames[1] && frames[1].translate === '-6px 0') window.__shakes.push({ wrong: this.hasAttribute('data-wrong'), slots: this.id === 'h5-study-slots', tile: this.dataset.tile });
      return animate.call(this, frames, ...rest);
    };
    // A computer plays no haptics (key-haptics.mjs `hapticKind` needs touch points): the page is told it has one, only so the bubble's tick and buzz are recorded here.
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, get: () => 1 });
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: steps => { window.__vibrations.push(steps); return true; } });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } });
    if (mode === 'on') localStorage.setItem('h5-study-mode', 'on');
    localStorage.setItem('h5-handle-fan', 'off');
    // This device's voice, a stand-in that records what it reads (the speaker button): each reading lasts 40 ms.
    window.__spoken = [];
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      speak(u) { window.__spoken.push(u.text); setTimeout(() => u.onstart && u.onstart(), 0); setTimeout(() => u.onend && u.onend(), 40); },
      cancel() {}, getVoices: () => [{ lang: 'en-US', name: 'Test', localService: true }], addEventListener() {}, removeEventListener() {}, speaking: false, pending: false,
    } });
    Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: class { constructor(text) { this.text = text; } } });
  }, mode);
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const request = route.request();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks') return json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: '/work/fix-login' }]);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    // The terminal activity feed: `learn.activity` is the state of the shown session ('select' is a question of the agent; null is at rest). Only for a page with an agent session.
    if (url.pathname === '/api/tasks/terminal-activity') {
      const kind = learn.activity;
      if (!kind) return json({ activity: {}, waiting_kind: {} });
      return json({ activity: { 1: { 'h5-default': kind === 'running' ? 'running' : 'done' } }, waiting_kind: kind === 'select' || kind === 'accept' ? { 1: { 'h5-default': kind } } : {} });
    }
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1', ...(agent ? { agent: 'claude' } : {}) }]);
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    if (url.pathname === '/api/learn/settings') return json({ study_with_handle: true, study_autoread: false });
    if (url.pathname === '/api/learn/queue') learn.reads = (learn.reads || 0) + 1;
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

async function session(browser, learn, options) {
  const { context, page, errors } = await openPage(browser, learn, options);
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  if (options.desktop) {
    // A computer opens the terminal from the task list with a click.
    await page.locator('.h5-task-item', { hasText: 'Fix login' }).click();
    await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).click();
  } else {
    await page.locator('.h5-task-item', { hasText: 'Fix login' }).tap();
    await page.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).tap();
    await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  }
  await page.waitForFunction(() => window.sockets.length > 0 && window.sockets.at(-1).readyState === 1 && document.querySelector('.h5-xterm:not([hidden]) .xterm-rows'));
  await page.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block', null, { timeout: 5000 });
  const api = {
    context, page, errors,
    handlePoint: () => page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }),
    bubble: () => page.evaluate(() => { const r = document.getElementById('h5-study-bubble').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }),
    translate: () => page.evaluate(() => document.getElementById('h5-study-bubble').style.translate),
    free: () => page.evaluate(() => {
      const box = document.getElementById('h5-terminal').getBoundingClientRect();
      const bar = document.getElementById('h5-bottom');
      const vv = window.visualViewport;
      const bottom = Math.min(box.bottom, vv.offsetTop + vv.height, bar && !bar.hasAttribute('data-block') ? bar.getBoundingClientRect().top : Infinity);
      return { left: Math.max(box.left, 0) + 8, top: Math.max(box.top, 0) + 8, right: Math.min(box.right, vv.width) - 8, bottom: bottom - 8 };
    }),
    stored: () => page.evaluate(key => localStorage.getItem(key), KEY),
    at: (selector, dx = 0, dy = 0) => page.evaluate(([selector, dx, dy]) => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.left + r.width / 2 + dx, y: r.top + r.height / 2 + dy }; }, [selector, dx, dy]),
    shot: async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `study-keys-${name}.png`) }); } },
    steady: () => page.waitForFunction(() => document.getAnimations().every(animation => !animation.id.startsWith('h5-motion:study')), null, { timeout: 5000 }),
    // Where the keyboard focus is: the bubble (itself or a part), the terminal's input, or something else.
    focus: () => page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return 'none';
      if (a.id === 'h5-study-bubble') return 'bubble';
      if (a.closest('#h5-study-bubble')) return 'inside';
      if (a.closest('.xterm')) return 'terminal';
      return `other:${a.tagName}#${a.id}`;
    }),
    // What the terminal was sent (the fake socket's record).
    typed: () => page.evaluate(() => window.sockets.at(-1).sent.join('')),
    // The word on the screen: its slots, tiles and tries.
    word: () => page.evaluate(() => ({
      slots: [...document.querySelectorAll('#h5-study-slots .h5-study-slot:not([data-fixed])')].map(node => node.textContent).join(''),
      used: document.querySelectorAll('#h5-study-tiles .h5-study-tile[data-tile]:disabled').length,
      tries: document.getElementById('h5-study-wrong') ? document.getElementById('h5-study-wrong').textContent : '',
      state: document.getElementById('h5-study-slots') ? document.getElementById('h5-study-slots').dataset.state : '',
      counter: document.getElementById('h5-study-counter') ? document.getElementById('h5-study-counter').textContent : '',
      next: Boolean(document.getElementById('h5-study-next-word')),
      meaning: document.getElementById('h5-study-meaning') ? document.getElementById('h5-study-meaning').textContent : '',
    })),
  };
  api.openByMouse = async () => {
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').hasAttribute('data-study'), null, { timeout: 5000 });
    const at = await api.handlePoint();
    await page.mouse.click(at.x, at.y);
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
    await api.steady();
  };
  api.openByTouch = async () => {
    await page.waitForFunction(() => document.getElementById('h5-mouse-handle').hasAttribute('data-study'), null, { timeout: 5000 });
    const at = await api.handlePoint();
    const cdp = await context.newCDPSession(page);
    api.cdp = cdp;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
    await api.steady();
  };
  return api;
}

// A synthetic keydown on the bubble. Answers whether it went on to the page: a key the bubble takes is stopped there (and cancelled), a key it leaves goes on to the page,
// which may use it (a chord for the terminal) or leave it to the browser.
const fire = (page, init) => page.evaluate(init => {
  let reached = false;
  const seen = () => { reached = true; };
  document.addEventListener('keydown', seen);
  document.getElementById('h5-study-bubble').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  document.removeEventListener('keydown', seen);
  return reached;
}, init);

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ═══════════════ The keyboard, on a computer ═══════════════
    const learn = { deck: [card(1, 'cache', '/kaesh/'), card(2, 'token'), card(3, 'retry'), card(4, 'queue'), card(5, 'mutex')], answers: [] };
    const s = await session(browser, learn, { desktop: true });
    const { page } = s;
    assert.equal(await page.evaluate(() => document.documentElement.dataset.input), 'pointer', 'a computer: the pointer input mode');
    assert.equal(await s.focus(), 'terminal', 'the terminal had the keyboard before the bubble opened');
    await s.openByMouse();
    assert.equal(await s.focus(), 'bubble', 'the bubble takes the focus when it opens');
    assert.equal(await page.evaluate(() => document.getElementById('h5-study-bubble').getAttribute('tabindex')), '-1');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('h5-study-bubble')).outlineStyle), 'none', 'no focus ring is drawn on it');
    assert.equal((await s.word()).meaning.includes(ZH), true);

    // ── Letters spell the word: the slot fills and the tile is dimmed, exactly like a tap ──
    const ticks = () => page.evaluate(() => window.__vibrations.length);
    const sentBefore = await s.typed();
    let before = await ticks();
    await page.keyboard.press('c');
    let word = await s.word();
    assert.equal(word.slots, 'c');
    assert.equal(word.used, 1);
    assert.ok((await ticks()) > before, 'a right letter ticks');
    await page.keyboard.press('Shift+A'); // upper case is the same letter
    await page.keyboard.press('c');
    word = await s.word();
    assert.equal(word.slots, 'cac');
    assert.equal(word.used, 3, 'three tiles used: a repeated letter takes its own tile');
    await s.shot('spelled');
    assert.equal(await s.focus(), 'bubble');
    assert.equal(await s.typed(), sentBefore, 'nothing of it went to the terminal');

    // ── A wrong letter that has a tile: that tile shakes, the double buzz, one try ──
    const buzzes = () => page.evaluate(() => window.__vibrations.filter(steps => Array.isArray(steps) && steps.join() === '20,40,20').length);
    const buzz0 = await buzzes();
    await page.keyboard.press('e'); // the next letter is h
    word = await s.word();
    assert.equal(word.slots, 'cac', 'a wrong letter does not fill');
    assert.match(word.tries, /1 of 3/);
    assert.equal(await page.locator('#h5-study-tiles .h5-study-tile[data-wrong]').count(), 1, 'the refused tile is marked');
    assert.equal(await buzzes(), buzz0 + 1, 'the double buzz');
    const shakes = await page.evaluate(() => window.__shakes);
    assert.equal(shakes.length, 1, `one shake: ${JSON.stringify(shakes)}`);
    assert.equal(shakes[0].wrong, true, 'the refused tile is the one that shakes');
    // A held key is one try: the repeats do nothing.
    await page.keyboard.down('z');
    await page.keyboard.down('z');
    await page.keyboard.down('z');
    await page.keyboard.up('z');
    word = await s.word();
    assert.match(word.tries, /2 of 3/, 'one try for the held key, not three');
    assert.deepEqual((await page.evaluate(() => window.__shakes)).map(item => item.slots), [false, true], 'a letter with no tile shakes the slots');
    assert.equal(word.state, 'playing');
    assert.equal(await buzzes(), buzz0 + 2);
    // Keys that are not the bubble's are left alone: nothing is cancelled and nothing is counted.
    const triesNow = (await s.word()).tries;
    for (const init of [
      { key: 'r', ctrlKey: true }, { key: 'l', metaKey: true }, { key: 'a', altKey: true }, { key: 'Tab', ctrlKey: true }, { key: 'ArrowLeft', metaKey: true }, { key: 'ArrowRight', shiftKey: true }, { key: 'ArrowDown' }, { key: 'F5' }, { key: 'Shift' },
      { key: 'c', isComposing: true }, { key: 'Process', keyCode: 229 }, { key: 'Backspace', ctrlKey: true },
    ]) assert.equal(await fire(page, init), true, `not taken (it goes on to the page): ${JSON.stringify(init)}`);
    word = await s.word();
    assert.equal(word.tries, triesNow, 'none of them counted');
    assert.equal(word.slots, 'cac');
    await page.locator('#h5-study-bubble').focus(); // the page may have used a chord for the terminal and moved the focus there
    assert.equal(await fire(page, { key: 'x' }), false, 'a plain letter is taken: it stops at the bubble');
    word = await s.word();
    assert.equal(word.state, 'revealed', 'the x was the third wrong try');
    // The third wrong try shows the answer; the next word waits for the person.
    assert.equal(word.slots, 'cache');
    assert.equal(word.next, true, 'the Next word button is there');
    await s.shot('revealed');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-study-next-word', 'the focus is on "Next word": the tile that held it is gone and Enter works at once');
    // Letters while the answer is shown do nothing and do not reach the terminal.
    await page.keyboard.press('q');
    assert.equal((await s.word()).state, 'revealed');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '2 / 5');
    assert.equal(learn.answers.length, 1);
    assert.equal(learn.answers[0].grade, 'again');
    assert.equal(learn.answers[0].correct, false);
    assert.equal(await s.focus(), 'bubble', 'a new word: the bubble has the focus');
    // Enter while the word is spelled does nothing.
    await page.keyboard.press('Enter');
    assert.equal((await s.word()).counter, '2 / 5');

    // ── Backspace: the last letter back, no try counted; nothing filled: nothing ──
    await page.keyboard.press('Backspace');
    assert.equal((await s.word()).slots, '', 'nothing filled, nothing to take back');
    await page.keyboard.press('t');
    await page.keyboard.press('o');
    await page.keyboard.press('Backspace');
    word = await s.word();
    assert.equal(word.slots, 't');
    assert.equal(word.tries, '', 'no try counted');
    await page.keyboard.press('o');
    await page.keyboard.press('k');
    await page.keyboard.press('e');
    // A word finished right waits for its 0.8 s timer: Enter moves on at once, and the timer does not skip the next word as well.
    await page.keyboard.press('n');
    assert.equal((await s.word()).state, 'done');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '3 / 5');
    await page.waitForTimeout(1100);
    assert.equal((await s.word()).counter, '3 / 5', 'the cancelled timer did not move on a second time');
    assert.equal(learn.answers.length, 2);
    assert.equal(learn.answers[1].grade, 'good');
    assert.equal(await page.locator('#h5-study-bubble').evaluate(node => node.dataset.phase), 'round');

    // ── The buttons keep their own keys: Enter on the focused hint button presses it, not "Next word" ──
    await page.locator('#h5-study-hint').focus();
    await page.keyboard.press('Enter');
    word = await s.word();
    assert.equal(word.slots, 'r', 'the hint button was pressed by Enter (the first letter of retry)');
    assert.equal(word.counter, '3 / 5');
    assert.equal(await s.focus(), 'inside');
    await page.keyboard.press('e'); // a letter with the focus on a button still goes to the bubble
    assert.equal((await s.word()).slots, 're');
    await page.locator('#h5-study-idk').focus();
    await page.keyboard.press('Space');
    assert.equal((await s.word()).state, 'revealed', 'Space on "I don\'t know" pressed it');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-study-next-word', 'its button went: the focus goes to "Next word"');
    await page.locator('#h5-study-next-word').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '4 / 5');
    assert.equal((await s.word()).counter, '4 / 5', 'Enter on the Next word button moved on once');

    // ── A click on the terminal moves the focus there: the letters go to the terminal and not to the bubble ──
    const before2 = await s.word();
    const typedBefore = await s.typed();
    const spot = await page.evaluate(() => { const r = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height - 60 }; });
    const bubbleBox = await s.bubble();
    assert.ok(spot.y > bubbleBox.bottom || spot.x < bubbleBox.left || spot.x > bubbleBox.right, 'the click is beside the bubble');
    await page.mouse.click(spot.x, spot.y);
    assert.equal(await s.focus(), 'terminal', 'the focus moved to the terminal');
    await page.keyboard.type('hi');
    assert.equal((await s.typed()).slice(typedBefore.length), 'hi', 'the letters went to the terminal');
    assert.deepEqual(await s.word(), before2, 'and the bubble got none: no letter, no try');
    await page.keyboard.press('Escape'); // with the focus in the terminal, Escape is the terminal's: the bubble stays open
    assert.equal(await page.locator('#h5-study-bubble').count(), 1);
    assert.equal((await s.typed()).slice(typedBefore.length), 'hi\u001b', 'Escape went to the terminal');
    assert.equal(await s.focus(), 'terminal');
    // A letter that is not typed to the bubble while the terminal has the focus: its next word does not take the focus back either.
    await page.keyboard.press('Control+r');
    assert.equal((await s.word()).slots, before2.slots);

    // ── Escape collapses the bubble and the focus goes back to the terminal ──
    await page.locator('#h5-study-bubble').focus();
    assert.equal(await s.focus(), 'bubble');
    await page.keyboard.press('Escape');
    await page.locator('#h5-study-bubble').waitFor({ state: 'detached' });
    assert.equal(await s.focus(), 'terminal', 'the focus is back in the terminal\'s input');
    const afterEscape = await s.typed();
    await page.keyboard.type('x');
    assert.equal((await s.typed()).slice(afterEscape.length), 'x', 'typing goes to the terminal again');
    // Closing with the close button gives the focus back too, and the round carries on at the same word.
    await s.openByMouse();
    assert.equal(await s.focus(), 'bubble');
    assert.equal((await s.word()).counter, '4 / 5');
    await page.locator('#h5-study-close').click();
    await page.locator('#h5-study-bubble').waitFor({ state: 'detached' });
    assert.equal(await s.focus(), 'terminal');
    await s.openByMouse();
    assert.equal(await s.focus(), 'bubble');
    assert.deepEqual(s.errors, [], 'no page errors');
    await s.context.close();

    // ═══════════════ The whole flow on the keyboard: Tab, the arrows, the end screen, the open shortcut ═══════════════
    {
      const words = ['go', 'be', 'up', 'is', 'at', 'on', 'to', 'we', 'he', 'me'];
      const flow = { deck: words.map((en, index) => card(index + 1, en, `/${en}/`)), answers: [], reads: 0, activity: null };
      const k = await session(browser, flow, { desktop: true, agent: true });
      const kp = k.page;
      const activeId = () => kp.evaluate(() => document.activeElement && (document.activeElement.id || document.activeElement.tagName));
      const phonetic = () => kp.evaluate(() => document.getElementById('h5-study-phonetic') ? document.getElementById('h5-study-phonetic').textContent : '');
      const counter = async () => (await k.word()).counter;
      const typed0 = await k.typed();
      const stays = async message => { assert.ok(['bubble', 'inside'].includes(await k.focus()), `${message}: the focus is in the bubble (${await k.focus()})`); assert.equal(await k.typed(), typed0, `${message}: nothing went to the terminal`); };
      // Presses what is left of the word on the screen (the hint may have given a letter) with the keyboard.
      const spell = async () => {
        const en = (await phonetic()).replace(/\//g, '');
        const have = (await k.word()).slots.length;
        for (const ch of en.slice(have)) await kp.keyboard.press(ch);
      };
      await k.openByMouse();
      assert.equal(await k.focus(), 'bubble');

      // ── The tiles are not tab stops, and stay clickable ──
      assert.equal(await kp.evaluate(() => [...document.querySelectorAll('#h5-study-tiles button')].every(node => node.tabIndex === -1)), true, 'no tile and no backspace tile is a tab stop on a computer');
      await kp.locator('#h5-study-tiles .h5-study-tile:not([data-back])', { hasText: /^g$/ }).click();
      assert.equal((await k.word()).slots, 'g', 'a click on a tile still presses it');
      assert.equal(await kp.evaluate(() => document.querySelector('#h5-study-slots button.h5-study-slot').tabIndex), -1, 'the slot that takes a letter back is no tab stop either');
      await stays('after a tile click');
      await kp.keyboard.press('o');
      assert.equal((await k.word()).state, 'done');
      await kp.keyboard.press('Enter');
      await kp.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '2 / 5');
      assert.equal(await phonetic(), '/be/');

      // ── Tab and Shift+Tab: the hint, "I don't know", the speaker, the close button, and round again; the focus never leaves ──
      {
        const seen = [];
        for (let i = 0; i < 9; i += 1) { await kp.keyboard.press('Tab'); seen.push(await activeId()); await stays(`Tab ${i + 1}`); }
        assert.deepEqual(seen, ['h5-study-hint', 'h5-study-idk', 'h5-study-speak', 'h5-study-close', 'h5-study-hint', 'h5-study-idk', 'h5-study-speak', 'h5-study-close', 'h5-study-hint'], 'the order, wrapping');
        const back = [];
        for (let i = 0; i < 5; i += 1) { await kp.keyboard.press('Shift+Tab'); back.push(await activeId()); await stays(`Shift+Tab ${i + 1}`); }
        assert.deepEqual(back, ['h5-study-close', 'h5-study-speak', 'h5-study-idk', 'h5-study-hint', 'h5-study-close'], 'backwards, wrapping');
        assert.equal(await kp.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid', 'a focus ring on the close button');
        await k.shot('focus-close');
      }

      // ── Enter and Space press the focused button once: the hint, the speaker ──
      await kp.locator('#h5-study-bubble').focus();
      await kp.keyboard.press('Tab'); // the hint
      assert.equal(await activeId(), 'h5-study-hint');
      await kp.keyboard.press('Enter');
      assert.equal((await k.word()).slots, 'b', 'Enter pressed the hint once');
      assert.equal(await activeId(), 'h5-study-hint', 'the button keeps the focus');
      await k.shot('hint-focused');
      const readOnce = async how => {
        await kp.evaluate(() => { window.__spoken.length = 0; });
        await how();
        await kp.waitForFunction(() => /^Playing/.test(document.getElementById('h5-study-speak').getAttribute('aria-label')), null, { timeout: 5000 });
        await kp.waitForFunction(() => document.getElementById('h5-study-speak').getAttribute('aria-label') === 'Hear it', null, { timeout: 8000 });
        return kp.evaluate(() => window.__spoken.length);
      };
      const clicked = await readOnce(() => kp.locator('#h5-study-speak').click());
      assert.ok(clicked >= 1, 'a click reads the word');
      await kp.locator('#h5-study-speak').focus();
      assert.equal(await readOnce(() => kp.keyboard.press('Enter')), clicked, 'Enter on the speaker reads once, like a click');
      assert.equal(await readOnce(() => kp.keyboard.press('Space')), clicked, 'Space on the speaker reads once, like a click');
      await kp.keyboard.press('e');
      assert.equal((await k.word()).state, 'done');
      await kp.keyboard.press('Enter');
      await kp.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '3 / 5');
      assert.equal(await phonetic(), '/up/');

      // ── "I don't know" with Space: the answer is shown, the focus goes to "Next word", Enter moves on once ──
      await kp.locator('#h5-study-idk').focus();
      await kp.keyboard.press('Space');
      assert.equal((await k.word()).state, 'revealed');
      assert.equal(await activeId(), 'h5-study-next-word');
      await k.shot('next-word-focused');
      await kp.keyboard.press('Tab');
      assert.equal(await activeId(), 'h5-study-speak', 'after "Next word" the order wraps to the first stop that is on (the hint and "I don\'t know" are off for a revealed word)');
      await kp.keyboard.press('Shift+Tab');
      assert.equal(await activeId(), 'h5-study-next-word');
      await kp.keyboard.press('Enter');
      await kp.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '4 / 5');
      await kp.waitForTimeout(150);
      assert.equal(await counter(), '4 / 5', 'Enter pressed "Next word" once, not twice');
      assert.equal(await phonetic(), '/is/');
      assert.equal(await k.focus(), 'bubble', 'a new word: the focus is on the bubble itself');
      assert.equal(flow.answers.length, 3);

      // ── The arrows are the wheel's: left goes back, right goes on (skips); a held key is one step; nothing is sent ──
      await kp.keyboard.press('ArrowLeft');
      assert.equal(await phonetic(), '/up/', 'back to the previous word, shown as it ended');
      assert.equal((await k.word()).state, 'revealed');
      assert.equal(await activeId(), 'h5-study-next-word', 'a revealed word has its "Next word" button focused');
      await kp.keyboard.press('ArrowRight');
      assert.equal(await phonetic(), '/is/', 'on a finished word right is "Next word"');
      await kp.locator('#h5-study-idk').focus();
      await kp.keyboard.press('ArrowRight'); // skip is, with the focus on a button
      assert.equal(await phonetic(), '/at/', '"is" went to the end of the round');
      assert.equal(await counter(), '4 / 5', 'the counter does not change');
      assert.equal(flow.answers.length, 3, 'a skip sends nothing');
      await kp.keyboard.down('ArrowRight');
      await kp.keyboard.down('ArrowRight');
      await kp.keyboard.down('ArrowRight');
      await kp.keyboard.up('ArrowRight');
      assert.equal(await phonetic(), '/is/', 'a held arrow is one skip: "at" went to the end and "is" is back (a second skip would have sent it away)');
      assert.equal(await counter(), '4 / 5');
      await stays('the arrows');
      // Modifiers: Shift+Arrow and Ctrl+Arrow are not the bubble's.
      assert.equal(await fire(kp, { key: 'ArrowRight', shiftKey: true }), true);
      assert.equal(await fire(kp, { key: 'ArrowLeft', ctrlKey: true }), true);
      assert.equal(await phonetic(), '/is/');

      // ── The rest of the round, spelled and moved on with Enter; the last Enter shows the end screen ──
      for (let guard = 0; guard < 8 && !(await kp.locator('#h5-study-end').count()); guard += 1) {
        await spell();
        await kp.keyboard.press('Enter');
        await kp.waitForFunction(() => document.getElementById('h5-study-end') || document.getElementById('h5-study-meaning'));
      }
      await kp.locator('#h5-study-end').waitFor({ state: 'visible', timeout: 5000 });
      for (let wait = 0; wait < 40 && flow.answers.length < 5; wait += 1) await kp.waitForTimeout(50); // the last answer is sent as the end screen shows
      assert.equal(flow.answers.length, 5, `five answers, one for each word: ${JSON.stringify(flow.answers.map(item => [item.id, item.grade, item.answer]))}`);

      // ── The end screen: the focus is on "Another round" at once; Tab and Shift+Tab visit its buttons and wrap ──
      await kp.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-study-another', null, { timeout: 5000 });
      await stays('the end screen');
      assert.equal(await kp.locator('#h5-study-missed button').count(), 0, '"Practise again" is a list, not a row of buttons: no tab stop');
      assert.match(await kp.locator('#h5-study-missed').textContent(), /be/, 'the hinted word is in the list');
      assert.equal(await kp.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'solid', 'a focus ring on the primary action');
      await k.steady();
      await k.shot('end-screen');
      const around = [];
      for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Tab']) { await kp.keyboard.press(key); around.push(await activeId()); await stays(key); }
      assert.deepEqual(around, ['h5-study-close', 'h5-study-done', 'h5-study-another', 'h5-study-done', 'h5-study-close', 'h5-study-done'], 'Done, Another round, the close button, wrapping');
      await kp.keyboard.press('Tab');
      assert.equal(await activeId(), 'h5-study-another');

      // ── Enter on "Another round" starts the next round: one read of the queue, the first word, the focus on the bubble ──
      const reads = flow.reads;
      await kp.keyboard.press('Enter');
      await kp.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '1 / 5', null, { timeout: 5000 });
      await kp.waitForTimeout(200);
      assert.equal(flow.reads, reads + 1, 'the queue was read once');
      assert.equal(await k.focus(), 'bubble');
      assert.equal(await phonetic(), '/on/', 'the next five words');
      await stays('the second round');

      // ── The second round with nothing more due: the focus is on "Done" and Enter closes ──
      for (let guard = 0; guard < 8 && !(await kp.locator('#h5-study-end').count()); guard += 1) {
        await spell();
        await kp.keyboard.press('Enter');
        await kp.waitForFunction(() => document.getElementById('h5-study-end') || document.getElementById('h5-study-meaning'));
      }
      await kp.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-study-done', null, { timeout: 5000 });
      assert.equal(await kp.locator('#h5-study-another').count(), 0, 'no more words due: no "Another round"');
      const two = [];
      for (const key of ['Tab', 'Tab', 'Shift+Tab']) { await kp.keyboard.press(key); two.push(await activeId()); }
      assert.deepEqual(two, ['h5-study-close', 'h5-study-done', 'h5-study-close']);
      await kp.keyboard.press('Tab');
      await k.shot('end-screen-done');
      await kp.keyboard.press('Enter');
      await kp.locator('#h5-study-bubble').waitFor({ state: 'detached' });
      assert.equal(await k.focus(), 'terminal', 'Done gives the focus back to the terminal');
      assert.equal(flow.answers.length, 10);

      // ── The open shortcut (Ctrl+Shift+S): with Study mode on it opens the closed bubble, from the terminal ──
      assert.equal(await kp.locator('#h5-study-bubble').count(), 0);
      await kp.keyboard.press('Control+Shift+S');
      await kp.locator('#h5-study-empty').waitFor({ state: 'visible', timeout: 5000 }); // every word is answered: nothing is due
      assert.equal(await k.focus(), 'bubble', 'opened with the focus in it');
      assert.equal(await k.typed(), typed0, 'the terminal did not get the key');
      assert.equal(await kp.locator('#h5-study-bubble').count(), 1);
      // With the bubble open and the focus in the terminal, the shortcut brings the focus back into the bubble (it does not open a second one or close it).
      const spot = await kp.evaluate(() => { const r = document.querySelector('.h5-xterm:not([hidden]) .xterm-screen').getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height - 60 }; });
      await kp.mouse.click(spot.x, spot.y);
      assert.equal(await k.focus(), 'terminal');
      await kp.keyboard.press('Control+Shift+S');
      assert.equal(await k.focus(), 'bubble');
      assert.equal(await kp.locator('#h5-study-bubble').count(), 1);
      assert.equal(await k.typed(), typed0);
      // A held shortcut does nothing more; plain Ctrl+S and Ctrl+Shift+D are the terminal's and the page's.
      await kp.keyboard.press('Escape');
      await kp.locator('#h5-study-bubble').waitFor({ state: 'detached' });
      await kp.keyboard.press('Control+s');
      assert.equal(await kp.locator('#h5-study-bubble').count(), 0, 'Ctrl+S does not open it');
      await kp.keyboard.press('Control+Shift+D');
      assert.equal(await kp.locator('#h5-study-bubble').count(), 0);
      await kp.keyboard.press('Meta+Shift+S');
      assert.equal(await kp.locator('#h5-study-bubble').count(), 0, 'with Meta it is not ours');
      // On the page's body (no focus) it works too.
      await kp.evaluate(() => document.activeElement.blur());
      await kp.keyboard.press('Control+Shift+S');
      await kp.locator('#h5-study-empty').waitFor({ state: 'visible', timeout: 5000 });
      await kp.keyboard.press('Escape');
      await kp.locator('#h5-study-bubble').waitFor({ state: 'detached' });

      // ── The chip: when the agent asks, the bubble collapses into the chip and the shortcut takes it out again, at the same word ──
      flow.deck = words.map((en, index) => card(index + 11, en, `/${en}/`));
      await kp.waitForFunction(() => document.activeElement && document.activeElement.closest('.xterm'), null, { timeout: 5000 }); // the page gave the terminal its focus back
      await kp.keyboard.press('Control+Shift+S');
      await kp.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
      await kp.keyboard.press('g');
      assert.equal((await k.word()).slots, 'g');
      flow.activity = 'select';
      await kp.evaluate(() => {
        const visibility = value => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); };
        visibility('hidden');
        visibility('visible');
      });
      await kp.waitForFunction(() => !document.getElementById('h5-study-bubble') && document.getElementById('h5-study-chip'), null, { timeout: 5000 });
      assert.equal(await k.focus(), 'terminal', 'collapsed: the focus is back in the terminal');
      await kp.keyboard.press('Control+Shift+S');
      await kp.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await kp.locator('#h5-study-chip').count(), 0, 'the chip goes with it');
      assert.equal(await k.focus(), 'bubble');
      assert.equal((await k.word()).slots, 'g', 'the same word with its letter');
      // The close button with Enter and with Space: it closes once and the focus goes back to the terminal.
      await kp.locator('#h5-study-close').focus();
      await kp.keyboard.press('Enter');
      await kp.locator('#h5-study-bubble').waitFor({ state: 'detached' });
      await kp.waitForFunction(() => document.activeElement && document.activeElement.closest('.xterm'), null, { timeout: 5000 });
      await kp.keyboard.press('Control+Shift+S');
      await kp.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
      await kp.locator('#h5-study-close').focus();
      await kp.keyboard.press('Space');
      await kp.locator('#h5-study-bubble').waitFor({ state: 'detached' });
      assert.equal(await k.typed(), `${typed0}\u0013`, 'only the plain Ctrl+S reached the terminal (it is the terminal\'s: Claude Code stashes the prompt with it); Ctrl+Shift+S, the arrows and the Tab keys did not');
      assert.deepEqual(k.errors, [], 'no page errors');
      await k.context.close();
    }

    // ── Study mode off: the shortcut is not taken ──
    {
      const off = await session(browser, { deck: [card(1, 'cache')], answers: [], reads: 0 }, { desktop: true, mode: 'off' });
      assert.equal(await off.page.evaluate(() => localStorage.getItem('h5-study-mode')), null);
      await off.page.waitForFunction(() => document.getElementById('h5-mouse-handle'));
      await off.page.keyboard.press('Control+Shift+S');
      await off.page.waitForTimeout(300);
      assert.equal(await off.page.locator('#h5-study-bubble').count(), 0, 'Study mode is off: nothing opens');
      assert.equal(await off.focus(), 'terminal', 'and the focus stays in the terminal');
      assert.deepEqual(off.errors, []);
      await off.context.close();
    }

    // ═══════════════ The mouse drag, on a computer ═══════════════
    const learn2 = { deck: [card(1, 'cache', '/kaesh/'), card(2, 'token'), card(3, 'retry'), card(4, 'queue'), card(5, 'mutex')], answers: [] };
    const m = await session(browser, learn2, { desktop: true });
    const mp = m.page;
    await m.openByMouse();
    const free = await m.free();
    let box = await m.bubble();
    near(box.left, (free.left + free.right - 322) / 2, 1.5, 'centred in the free box');
    near(box.top, free.top, 0.6, 'against the top of the free box');
    assert.equal(await m.stored(), null);
    assert.equal(await mp.evaluate(() => getComputedStyle(document.getElementById('h5-study-bubble')).cursor), 'grab', 'the mouse sees the hand');
    assert.equal(await mp.evaluate(() => getComputedStyle(document.querySelector('#h5-study-tiles .h5-study-tile[data-tile]')).cursor), 'pointer', 'a tile keeps its own cursor');

    // ── A press on the header's dots and a drag: it follows by exactly the travel, with no hold ──
    {
      const grab = await m.at('#h5-study-bubble .h5-study-dots');
      const start = await m.translate();
      await mp.mouse.move(grab.x, grab.y);
      await mp.mouse.down();
      await mp.mouse.move(grab.x + 2, grab.y + 1); // under 4 px: nothing yet
      assert.equal(await m.translate(), start, 'a press and a tiny move is no drag');
      assert.equal(await mp.evaluate(() => document.getElementById('h5-study-bubble').hasAttribute('data-lifted')), false);
      await mp.mouse.move(grab.x - 30, grab.y + 40, { steps: 6 });
      assert.equal(await mp.evaluate(() => document.getElementById('h5-study-bubble').hasAttribute('data-lifted')), true, 'lifted');
      assert.equal(await mp.evaluate(() => getComputedStyle(document.getElementById('h5-study-bubble')).cursor), 'grabbing');
      assert.equal(await mp.evaluate(() => document.documentElement.style.userSelect), 'none', 'no text of the page is selected while it moves');
      await mp.mouse.move(grab.x - 150, grab.y + 120, { steps: 8 });
      assert.equal(await m.translate(), `${box.left - 150}px ${box.top + 120}px`, 'by exactly the pointer\'s travel');
      assert.equal(await m.stored(), null, 'nothing is stored before the button is let go');
      assert.equal(await m.focus(), 'bubble', 'a drag does not take the focus away from the bubble');
      await m.shot('dragging');
      await mp.mouse.up();
      assert.equal(await mp.evaluate(() => document.getElementById('h5-study-bubble').hasAttribute('data-lifted')), false);
      assert.equal(await mp.evaluate(() => document.documentElement.style.userSelect), '', 'the selection is back');
      await m.steady();
      const moved = await m.bubble();
      near(moved.left, box.left - 150, 0.6, 'where the mouse let go (x)');
      near(moved.top, box.top + 120, 0.6, 'where the mouse let go (y)');
      const stored = JSON.parse(await m.stored());
      near(stored.x, (moved.left - free.left) / (free.right - free.left - 322), 0.001, 'the fraction x of the range');
      near(stored.y, (moved.top - free.top) / (free.bottom - free.top - moved.height), 0.001, 'the fraction y of the range');
      assert.equal(await m.focus(), 'bubble');
      // The keys still work after a drag.
      await mp.keyboard.press('c');
      assert.equal((await m.word()).slots, 'c');
      await mp.keyboard.press('Backspace');
      assert.equal((await m.word()).slots, '');
      box = moved;
    }
    await m.context.close();

    const d = await session(browser, learn2, { desktop: true });
    const dp = d.page;
    // The place stored by the first page is in that page's own storage: store one here to prove a reload restores it.
    await d.openByMouse();
    const dfree = await d.free();
    let dbox = await d.bubble();
    // A drag from the background (the gap beside the dots, the header strip's empty part) moves it; the place is stored and a reload restores it.
    {
      const strip = await dp.evaluate(() => { const r = document.getElementById('h5-study-bubble').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 12 + 14 }; });
      await dp.mouse.move(strip.x, strip.y);
      await dp.mouse.down();
      await dp.mouse.move(strip.x - 200, strip.y + 100, { steps: 10 });
      await dp.mouse.up();
      await d.steady();
      const moved = await d.bubble();
      near(moved.left, dbox.left - 200, 0.6, 'a drag from the empty header strip');
      near(moved.top, dbox.top + 100, 0.6, 'a drag from the empty header strip (y)');
      const kept = await d.stored();
      assert.ok(kept, 'stored');
      await dp.reload();
      // After a reload the page opens the session it showed last (or the list): get to the terminal either way.
      const shown = () => dp.evaluate(() => document.getElementById('h5-mouse-handle')?.style.display === 'block' && window.sockets.length > 0 && window.sockets.at(-1).readyState === 1);
      await dp.waitForFunction(() => document.getElementById('h5-tasks') || document.getElementById('h5-terminal'));
      if (!(await dp.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block', null, { timeout: 4000 }).then(() => true, () => false))) {
        await dp.locator('.h5-task-item', { hasText: 'Fix login' }).click();
        await dp.locator('#h5-tasks .h5-terminal-list[aria-label="Fix login"] .h5-terminal-main', { hasText: 'Terminal 1' }).click();
      }
      await dp.waitForFunction(() => document.getElementById('h5-mouse-handle')?.style.display === 'block' && window.sockets.length > 0 && window.sockets.at(-1).readyState === 1);
      assert.equal(await shown(), true);
      await d.openByMouse();
      const back = await d.bubble();
      near(back.left, moved.left, 0.6, 'restored after the reload (x)');
      near(back.top, moved.top, 0.6, 'restored after the reload (y)');
      assert.equal(await d.stored(), kept, 'the stored text is unchanged by opening');
      dbox = back;
    }
    // ── A drag that starts on a tile does not move it; a click on a tile still presses it ──
    {
      const kept = await d.stored();
      const before3 = await d.bubble();
      const tile = await d.at('#h5-study-tiles .h5-study-tile[data-tile]');
      await dp.mouse.move(tile.x, tile.y);
      await dp.mouse.down();
      await dp.mouse.move(tile.x - 80, tile.y - 80, { steps: 8 });
      await dp.mouse.up();
      assert.deepEqual(await d.bubble(), before3, 'the bubble did not move');
      assert.equal(await d.stored(), kept);
      assert.equal(await dp.evaluate(() => document.getElementById('h5-study-bubble').hasAttribute('data-lifted')), false);
      // A drag on the speaker, the lightbulb and "I don't know" does not move it either.
      for (const selector of ['#h5-study-hint', '#h5-study-idk', '#h5-study-close']) {
        const at = await d.at(selector);
        await dp.mouse.move(at.x, at.y);
        await dp.mouse.down();
        await dp.mouse.move(at.x - 60, at.y + 60, { steps: 6 });
        assert.deepEqual(await d.bubble(), before3, `a drag from ${selector} does not move it`);
        await dp.mouse.up();
      }
      assert.equal(await dp.locator('#h5-study-bubble').count(), 1, 'the close button was not pressed by a drag that started on it and ended elsewhere');
      assert.equal((await d.word()).state, 'playing', 'nor "I don\'t know"');
      // A plain click on the right tile presses it.
      const letter = await dp.evaluate(() => 'cache');
      const first = await dp.evaluate(letter => [...document.querySelectorAll('#h5-study-tiles .h5-study-tile[data-tile]')].find(node => node.textContent === letter[0]).dataset.tile, letter);
      await dp.locator(`#h5-study-tiles .h5-study-tile[data-tile="${first}"]`).click();
      assert.equal((await d.word()).slots, 'c', 'a click on a tile still spells');
      await dp.keyboard.press('Backspace');
    }
    // ── The click that ends a drag presses nothing under the pointer: it is let go over a tile ──
    {
      // The bubble is dragged down until it is clamped at the bottom; the pointer is let go over the tile rows of the clamped bubble.
      const grab = await d.at('#h5-study-bubble .h5-study-dots');
      const b = await d.bubble();
      await dp.mouse.move(grab.x, grab.y);
      await dp.mouse.down();
      await dp.mouse.move(grab.x, grab.y + 30, { steps: 4 });
      const targetY = dfree.bottom - 40;
      await dp.mouse.move(grab.x, targetY, { steps: 12 });
      const over = await dp.evaluate(([x, y]) => { const node = document.elementFromPoint(x, y); return node ? node.closest('[data-tile], #h5-study-backspace') !== null || node.closest('button') !== null : false; }, [grab.x, targetY]);
      await dp.mouse.up();
      await d.steady();
      const placed = await d.bubble();
      assert.ok(placed.bottom <= dfree.bottom + 0.5, 'clamped at the bottom of the free box');
      assert.ok(placed.top > b.top + 50, 'it moved down');
      assert.equal(over, true, 'the pointer was let go over a button of the bubble');
      assert.deepEqual([(await d.word()).slots, (await d.word()).tries, (await d.word()).state], ['', '', 'playing'], 'the click that ended the drag pressed no tile');
      // The same click when it comes as the page's own click event right after: dropped once; later clicks work.
      await dp.mouse.move(grab.x, targetY);
      await dp.mouse.down();
      await dp.mouse.move(grab.x - 20, targetY - 20, { steps: 4 });
      await dp.mouse.up();
      // The right tile ('c' of cache) is clicked at once: a click that is not dropped would fill it.
      const clickC = () => dp.evaluate(() => {
        [...document.querySelectorAll('#h5-study-tiles .h5-study-tile[data-tile]')].find(node => node.textContent === 'c' && !node.disabled).click();
        return [...document.querySelectorAll('#h5-study-slots .h5-study-slot:not([data-fixed])')].map(node => node.textContent).join('');
      });
      assert.equal(await clickC(), '', 'a click right after a drag is dropped');
      await dp.waitForTimeout(250);
      assert.equal(await clickC(), 'c', 'a later click works');
      await dp.keyboard.press('Backspace');
    }
    // ── Beyond the box: clamped, the whole bubble inside, the stored fractions at 0 and 1 ──
    {
      const grab = await d.at('#h5-study-bubble .h5-study-dots');
      await dp.mouse.move(grab.x, grab.y);
      await dp.mouse.down();
      await dp.mouse.move(grab.x + 4000, grab.y - 4000, { steps: 6 });
      const lifted = await d.bubble(); // the raised look scales it by 2 %: the box grows a little around its centre
      inside(dfree, { left: lifted.left + 4, top: lifted.top + 4, right: lifted.right - 4, bottom: lifted.bottom - 4 }, 'clamped at the top right while dragging');
      await dp.mouse.up();
      await d.steady();
      const topRight = await d.bubble();
      inside(dfree, topRight, 'clamped at the top right');
      near(topRight.right, dfree.right, 0.6, 'against the right edge');
      near(topRight.top, dfree.top, 0.6, 'against the top edge');
      const stored = JSON.parse(await d.stored());
      assert.deepEqual([stored.x, stored.y], [1, 0]);
      const grab2 = await d.at('#h5-study-bubble .h5-study-dots');
      await dp.mouse.move(grab2.x, grab2.y);
      await dp.mouse.down();
      await dp.mouse.move(-5000, 5000, { steps: 6 }); // out of the window: the capture keeps following
      await dp.mouse.up();
      await d.steady();
      const bottomLeft = await d.bubble();
      inside(dfree, bottomLeft, 'clamped at the bottom left');
      near(bottomLeft.left, dfree.left, 0.6, 'against the left edge');
      near(bottomLeft.bottom, dfree.bottom, 0.6, 'against the bottom edge');
    }
    // ── Escape while dragging puts it back where the drag began (nothing stored), and does not collapse the bubble ──
    {
      const kept = await d.stored();
      const where = await d.translate();
      const grab = await d.at('#h5-study-bubble .h5-study-dots');
      await dp.mouse.move(grab.x, grab.y);
      await dp.mouse.down();
      await dp.mouse.move(grab.x + 120, grab.y - 60, { steps: 6 });
      assert.notEqual(await d.translate(), where, 'it is being carried');
      await dp.keyboard.press('Escape');
      assert.equal(await d.translate(), where, 'back where the drag began');
      assert.equal(await dp.evaluate(() => document.getElementById('h5-study-bubble').hasAttribute('data-lifted')), false);
      assert.equal(await dp.locator('#h5-study-bubble').count(), 1, 'Escape was the drag\'s: the bubble is still open');
      await dp.mouse.move(grab.x + 200, grab.y - 100, { steps: 4 }); // the button is still down: nothing follows any more
      assert.equal(await d.translate(), where);
      await dp.mouse.up();
      assert.equal(await d.translate(), where);
      assert.equal(await d.stored(), kept, 'nothing was stored');
      assert.equal(await dp.locator('#h5-study-bubble').count(), 1);
      assert.equal(await d.focus(), 'bubble', 'the focus stayed with the bubble');
    }
    // ── A double click on the header puts it back at its default place and clears the key ──
    {
      assert.ok(await d.stored());
      const grab = await d.at('#h5-study-bubble .h5-study-dots');
      await dp.mouse.dblclick(grab.x, grab.y);
      assert.equal(await d.stored(), null, 'the key is cleared');
      await d.steady();
      const home = await d.bubble();
      near(home.left, (dfree.left + dfree.right - 322) / 2, 1.5, 'back at the default place');
      near(home.top, dfree.top, 0.6, 'back at the top');
    }
    assert.deepEqual(d.errors, [], 'no page errors');
    await d.context.close();

    // ═══════════════ A touch screen: nothing takes the focus, the long press still moves it ═══════════════
    const learn3 = { deck: [card(1, 'cache'), card(2, 'token'), card(3, 'retry'), card(4, 'queue'), card(5, 'mutex')], answers: [] };
    const t = await session(browser, learn3, { desktop: false });
    const tp = t.page;
    assert.equal(await tp.evaluate(() => document.documentElement.dataset.input), 'touch');
    const focusBefore = await t.focus();
    await t.openByTouch();
    assert.equal(await t.focus(), focusBefore, 'the bubble took no focus (it would open the on-screen keyboard)');
    assert.notEqual(await t.focus(), 'bubble');
    assert.equal(await tp.evaluate(() => document.activeElement === document.getElementById('h5-study-bubble')), false);
    await tp.keyboard.press('c'); // a hardware key on a touch screen is not the bubble's
    assert.equal((await t.word()).slots, '');
    assert.equal(await tp.evaluate(() => document.querySelector('#h5-study-tiles .h5-study-tile').hasAttribute('tabindex')), false, 'on a touch screen the tiles keep their own tab order (no tabindex)');
    assert.equal(await tp.evaluate(() => document.getElementById('h5-study-bubble').getAttribute('tabindex')), '-1');
    await tp.keyboard.press('Tab'); // not the bubble's: the page moves the focus as it always did, inside the bubble nothing is trapped
    await tp.keyboard.press('ArrowRight');
    assert.match(await t.focus(), /^(none|other:|terminal|inside)/);
    assert.equal((await t.word()).counter, '1 / 5', 'the arrow skipped nothing on a touch screen');
    const touch = (type, x, y) => t.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const tfree = await t.free();
    const tbox = await t.bubble();
    // A finger drag with no hold moves nothing; the long press lifts it and the finger carries it.
    const grab = await t.at('#h5-study-bubble .h5-study-dots');
    await touch('touchStart', grab.x, grab.y);
    for (let i = 1; i <= 6; i += 1) await touch('touchMove', grab.x - 5 * i, grab.y + 20 * i);
    await touch('touchEnd');
    assert.deepEqual(await t.bubble(), tbox, 'a quick finger drag is no move');
    await touch('touchStart', grab.x, grab.y);
    await tp.waitForFunction(() => document.getElementById('h5-study-bubble')?.hasAttribute('data-lifted'), null, { timeout: 4000 });
    for (let i = 1; i <= 8; i += 1) await touch('touchMove', grab.x - 2 * i, grab.y + 15 * i);
    await touch('touchEnd');
    await tp.waitForFunction(() => !document.getElementById('h5-study-bubble').hasAttribute('data-lifted'));
    const tmoved = await t.bubble();
    near(tmoved.left, tbox.left - 16, 0.6, 'the finger carried it (x)');
    near(tmoved.top, tbox.top + 120, 0.6, 'the finger carried it (y)');
    inside(tfree, tmoved, 'inside the free box');
    assert.ok(await t.stored(), 'saved');
    assert.ok(!['bubble', 'inside'].includes(await t.focus()), 'still no focus taken by the bubble (the page itself sent the hardware key to the terminal)');
    // The open shortcut is a computer's: on a touch screen it opens nothing.
    await tp.locator('#h5-study-close').tap();
    await tp.locator('#h5-study-bubble').waitFor({ state: 'detached' });
    await tp.keyboard.press('Control+Shift+S');
    await tp.waitForTimeout(300);
    assert.equal(await tp.locator('#h5-study-bubble').count(), 0, 'no open shortcut on a touch screen');
    assert.deepEqual(t.errors, [], 'no page errors');
    await t.context.close();
    console.log('study keys and mouse drag browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
