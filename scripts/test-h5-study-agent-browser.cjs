// The study bubble works together with the agent (scripts/h5-shell/study-auto.mjs, study-store.mjs `watchStudy`, StudyHandle.jsx, MouseBall.jsx;
// "Opening the bubble: by hand only" and "The agent comes first" in docs/design/study-spelling.md) in real headless Chromium at 390 x 844 with real touches (CDP). The Learn
// API is mocked; the agent's state is the page's own (`terminalActivity` of the store, as the other browser scripts drive it) on a session whose terminal is an agent
// (`agent: 'claude'`).
// Checked: the fan's Study button is the switch of Study mode (the handle turns blue with its ring, the bubble opens now); with Study mode on, the bubble closed and the
// agent working for a long time (the mocked settings still carry the old `study_start_s` of 5 s, which is ignored) the bubble stays closed and no chip shows; a short tap on
// the handle opens it with one tick (and while it is open the tap is the hint); a question collapses it at once into the chip "Agent needs you" with "Round paused at
// N / M", the word keeps its letters and the key row is not covered; time and the agent working again do not bring it back, a tap on the chip does, at the same word; a
// finish gives the chip "Agent finished" that only a tap brings back (a new turn does not); a bubble the person closes stays closed; the ring fills with the day's words
// over the Learn daily goal; the due badge in Scroll mode and no badge for nothing due or the setting off; a shell never collapses or opens anything. H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;
const ZH = '\u9650\u6d41';

const card = (id, en) => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic: '/x/', due_at: '2026-01-01T00:00:00.000Z', reps: 1, suspended: false });
const DECK = () => ['cache', 'token', 'retry', 'queue', 'mutex'].map((word, index) => card(index + 1, word));
const newLearn = (over = {}) => ({ activity: null, reads: { settings: 0, summary: 0 }, on: true, start: 5, deck: DECK(), answers: [], summary: { due: 7, done_today: 4, goal: 10, next_due_at: null, new_left: 0, words: 20 }, ...over });

async function openPage(browser, learn) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'no-preference', isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 });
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
    // The terminal activity feed (the page polls it when there is no stream): `learn.activity` is the state of the session now: 'running', 'select' / 'accept' (a question:
    // finished and waiting at it), 'done' (finished, not seen yet) or null (at rest).
    if (url.pathname === '/api/tasks/terminal-activity') {
      const kind = learn.activity;
      if (!kind) return json({ activity: {}, waiting_kind: {} });
      return json({ activity: { 1: { 'h5-default': kind === 'running' ? 'running' : 'done' } }, waiting_kind: kind === 'select' || kind === 'accept' ? { 1: { 'h5-default': kind } } : {} });
    }
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1', ...(learn.shell ? {} : { agent: 'claude' }) }]);
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    if (url.pathname === '/api/learn/settings') learn.reads.settings += 1;
    if (url.pathname === '/api/learn/summary') learn.reads.summary += 1;
    if (url.pathname === '/api/learn/settings') return json({ study_with_handle: learn.on, study_start_s: learn.start });
    if (url.pathname === '/api/learn/queue') return json({ cards: learn.deck.filter(item => !learn.answers.some(answer => answer.id === item.id)) });
    if (url.pathname === '/api/learn/summary') return json(learn.summary);
    const answer = /^\/api\/learn\/cards\/(\d+)\/answer$/.exec(url.pathname);
    if (answer && request.method() === 'POST') {
      learn.answers.push({ id: Number(answer[1]), ...JSON.parse(request.postData()) });
      learn.summary = { ...learn.summary, done_today: learn.summary.done_today + 1 };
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
  await page.waitForFunction(() => window.H5UI.get().shownTarget && window.H5UI.get().terminalAgent !== undefined, null, { timeout: 5000 });
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const learn = newLearn();
    const { context, page, errors } = await openPage(browser, learn);
    await openTerminal(page);
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
    const shot = async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `study-agent-${name}.png`) }); } };
    const handlePoint = () => page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    const idle = () => page.waitForFunction(() => { const el = document.getElementById('h5-mouse-handle'); return el.dataset.state === 'idle' && !el.dataset.mouse && !document.getElementById('h5-handle-fan'); }, null, { timeout: 4000 });
    // The agent of the shown session, as the page holds it: the mocked feed answers `learn.activity`, and a hidden and shown page reads it again at once.
    const activity = async kind => {
      learn.activity = kind;
      await page.evaluate(() => {
        const visibility = value => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); };
        visibility('hidden');
        visibility('visible');
      });
      await page.waitForFunction(kind => {
        const state = window.H5UI.get();
        const target = state.shownTarget;
        const now = target && state.terminalActivity && state.terminalActivity[target.sourceKey] && state.terminalActivity[target.sourceKey][target.taskId];
        const value = now && now[target.terminalId];
        return kind ? value === (kind === 'running' ? 'running' : kind === 'done' ? 'done' : kind) : !value;
      }, kind, { timeout: 5000 });
    };
    const tapHandle = async () => { const at = await handlePoint(); await touch('touchStart', at.x, at.y); await touch('touchEnd'); };
    const chip = () => page.evaluate(() => {
      const el = document.getElementById('h5-study-chip');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { text: el.innerText, label: el.getAttribute('aria-label'), reason: el.dataset.reason, left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
    });
    const bubbleUp = () => page.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 15000 });
    const bubbleGone = () => page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });
    const letters = () => page.evaluate(() => [...document.querySelectorAll('#h5-study-slots .h5-study-slot:not([data-fixed])')].map(el => el.textContent).join(''));
    const meaning = () => page.evaluate(() => document.getElementById('h5-study-counter')?.textContent || '');
    const tile = ch => page.locator(`#h5-study-tiles button[data-tile][aria-label="${ch}"]:not(:disabled)`).first();
    // The first letter of the word on the screen, found from the tiles and the deck.
    const firstLetter = async () => {
      const tiles = await page.evaluate(() => [...document.querySelectorAll('#h5-study-tiles button[data-tile]')].map(el => el.getAttribute('aria-label')).sort().join(''));
      const word = DECK().map(item => item.en).find(item => [...item].sort().join('') === tiles);
      return word[0];
    };
    const mode = () => page.evaluate(() => document.getElementById('h5-mouse-handle').hasAttribute('data-study'));

    // ── Before Study mode: Scroll look, the due badge, no ring ──
    // With Study mode off the page asks nothing of the Learn API until a finger touches the handle (step 1's rule); then the badge appears.
    await page.waitForTimeout(500);
    assert.deepEqual(learn.reads, { settings: 0, summary: 0 }, 'nothing is read at the page load');
    await tapHandle();
    await page.waitForFunction(() => document.getElementById('h5-study-badge'), null, { timeout: 5000 });
    assert.equal(learn.reads.settings, 1, 'one read of the settings, at the touch');
    assert.equal((await page.locator('#h5-study-badge').innerText()).trim(), '7', 'the badge says how many words are due');
    assert.equal(await page.locator('#h5-study-ring').count(), 0, 'no ring in Scroll mode');
    assert.equal(await mode(), false);
    const badgeBox = await page.locator('#h5-study-badge').boundingBox();
    const discBox = await page.locator('#h5-mouse-handle .h5-mouse-handle-bar').boundingBox();
    assert.ok(badgeBox.x < discBox.x + discBox.width / 2 && badgeBox.y < discBox.y, 'the badge sits at the disc\'s upper left');
    await shot('scroll-badge');

    // ── The fan's Study button is the switch: on, the handle turns blue with its ring and the bubble opens now ──
    await activity(null);
    {
      const from = await handlePoint();
      await touch('touchStart', from.x, from.y);
      await page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
      assert.equal(await page.locator('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getAttribute('data-on'), null, 'the switch is off');
      const b = await page.evaluate(() => { const r = document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      for (let i = 1; i <= 6; i++) await touch('touchMove', from.x + (b.x - from.x) * i / 6, from.y + (b.y - from.y) * i / 6);
      await page.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]')?.hasAttribute('data-hover'));
      assert.match(await page.locator('#h5-handle-fan .h5-fan-pill').innerText(), /Study mode/);
      await touch('touchEnd');
      await page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
      await idle();
    }
    await bubbleUp();
    assert.equal(await mode(), true, 'the handle is in Study mode');
    await page.waitForFunction(() => document.getElementById('h5-study-ring'), null, { timeout: 3000 });
    assert.equal(await page.locator('#h5-study-ring').getAttribute('data-fraction'), '0.4', 'the ring is 4 of the daily goal of 10');
    assert.equal(await page.locator('#h5-study-badge').count(), 0, 'no badge in Study mode');
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.id !== 'h5-motion:study-in'));
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
    await shot('study-mode-bubble-ring');
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-study-mode')), 'on', 'the choice is kept for this device');

    // The person closes it, and the agent works for a long time: the bubble stays closed (the old start time of 5 s is ignored), and no chip shows.
    await page.locator('#h5-study-close').tap();
    await bubbleGone();
    assert.equal(await chip(), null);
    await activity('running');
    await page.waitForTimeout(8000);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'the agent has worked for 8 s with Study mode on: nothing opens by itself');
    assert.equal(await chip(), null, 'no chip for a bubble the person closed');
    assert.equal(await mode(), true, 'Study mode is still on: the blue disc and the ring');
    assert.equal(await page.locator('#h5-study-ring').count(), 1);
    await shot('study-mode-closed');
    // A short tap on the handle opens it, with one tick.
    await page.evaluate(() => window.__vibrations.splice(0));
    await tapHandle();
    await bubbleUp();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await meaning(), '1 / 5');
    assert.deepEqual(await page.evaluate(() => window.__vibrations.splice(0).filter(item => !Array.isArray(item))), [8], 'one tick (8 ms, Light) from the tap on the handle');
    await shot('tap-open');
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.id !== 'h5-motion:study-in'));
    // While it is open a tap on the handle is the hint, not an opening.
    await tapHandle();
    await page.waitForFunction(() => document.querySelectorAll('#h5-study-slots .h5-study-slot:not([data-fixed])').length > 0);
    assert.equal(await page.locator('#h5-study-bubble').count(), 1);
    await page.locator('#h5-study-close').tap();
    await bubbleGone();
    // The agent asks and works again with the bubble closed: no chip, nothing opens; a tap on the handle still opens it.
    await activity('select');
    await activity('running');
    await page.waitForTimeout(7000);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'a new turn of work does not open it either');
    assert.equal(await chip(), null);
    await tapHandle();
    await bubbleUp();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });

    // ── The agent asks: the bubble is gone at once and the chip says so; the word keeps its letters ──
    await page.waitForFunction(() => document.getAnimations().every(animation => animation.id !== 'h5-motion:study-in'));
    const first = await firstLetter();
    await tile(first).tap();
    const before = await letters();
    assert.equal(before, first);
    await activity('select');
    await page.waitForFunction(() => !document.getElementById('h5-study-bubble') && document.getElementById('h5-study-chip'), null, { timeout: 500 });
    let c = await chip();
    assert.deepEqual([c.reason, c.label], ['asks', 'Agent needs you. Round paused at 1 / 5']);
    assert.match(c.text, /Agent needs you/);
    assert.match(c.text, /Round paused at 1 \/ 5/);
    assert.ok(c.height >= 43.5, `the chip is a touch target (${c.height})`);
    const area = await page.evaluate(() => { const bottom = document.getElementById('h5-bottom').getBoundingClientRect(); const header = document.querySelector('.h5-header').getBoundingClientRect(); return { bottom: bottom.top, header: header.bottom }; });
    assert.ok(c.bottom <= area.bottom && c.top >= area.header, 'the chip covers neither the key row nor the header');
    const hp = await handlePoint();
    assert.ok(c.bottom <= hp.y - 60, 'the chip is above the handle, clear of the question at the foot of the terminal');
    await shot('chip-needs-you');
    // Time does not bring it back while the agent waits for the person.
    await page.waitForTimeout(6500);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'nothing reopens it while the agent asks');
    // A tap on the chip: the same word with its letters.
    await page.locator('#h5-study-chip').tap();
    await bubbleUp();
    assert.equal(await chip(), null);
    assert.equal(await letters(), before, 'the same word with its letters');
    assert.equal(await meaning(), '1 / 5');

    // ── Asks again; the person answers and the agent works again: the chip stays as long as it takes, only a tap brings the bubble back ──
    await activity('running'); // the person answered: the agent works again (the bubble stays up)
    await activity('accept');
    await page.waitForFunction(() => !document.getElementById('h5-study-bubble') && document.getElementById('h5-study-chip'), null, { timeout: 500 });
    await activity('running');
    await page.waitForFunction(() => document.getElementById('h5-study-chip')?.dataset.agent === 'working', null, { timeout: 2000 });
    assert.match((await chip()).text, /Agent working/);
    await page.waitForTimeout(8000);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'the agent has worked again for 8 s: the bubble does not come back by itself');
    assert.match((await chip()).text, /Agent working/, 'the chip stays');
    await page.locator('#h5-study-chip').tap();
    await bubbleUp();
    assert.equal(await chip(), null, 'the chip goes with the bubble');
    assert.equal(await letters(), before, 'at the same word with its letters');

    // ── The agent finishes: the finished chip, and only a tap (not time, not a new turn) brings it back ──
    await activity('done');
    await page.waitForFunction(() => !document.getElementById('h5-study-bubble') && document.getElementById('h5-study-chip')?.dataset.reason === 'finished', null, { timeout: 500 });
    c = await chip();
    assert.match(c.text, /Agent finished/);
    assert.match(c.text, /Round paused at 1 \/ 5/);
    await shot('chip-finished');
    await activity(null);
    await page.waitForTimeout(6500);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'the agent has stopped: it does not reopen by itself');
    assert.equal((await chip()).reason, 'finished');
    // A new turn of work after a finish does not bring it back either.
    await activity('running');
    await page.waitForTimeout(7000);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'a new turn of work does not reopen it');
    assert.equal((await chip()).reason, 'finished', 'the chip stays until a tap');
    await page.locator('#h5-study-chip').tap();
    await bubbleUp();
    assert.equal(await letters(), before);
    // The person closes it: it stays closed (no chip) whatever the agent does.
    await page.locator('#h5-study-close').tap();
    await bubbleGone();
    await activity('select');
    await activity('running');
    await page.waitForTimeout(7000);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'a bubble the person closed stays closed');
    assert.equal(await chip(), null);
    // The tap on the handle opens it again, and the question puts the chip back.
    await tapHandle();
    await bubbleUp();
    assert.equal(await letters(), before, 'the round was kept');
    await activity('select');
    await page.waitForFunction(() => !document.getElementById('h5-study-bubble') && document.getElementById('h5-study-chip'), null, { timeout: 500 });

    // The switch off: the bubble and the chip go, the handle is back in Scroll mode with its badge.
    {
      const from = await handlePoint();
      await touch('touchStart', from.x, from.y);
      await page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
      assert.equal(await page.locator('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getAttribute('data-on'), '', 'the switch shows it is on');
      const b = await page.evaluate(() => { const r = document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      for (let i = 1; i <= 6; i++) await touch('touchMove', from.x + (b.x - from.x) * i / 6, from.y + (b.y - from.y) * i / 6);
      await page.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]')?.hasAttribute('data-hover'));
      assert.match(await page.locator('#h5-handle-fan .h5-fan-pill').innerText(), /On\. Tap to switch it off/);
      await touch('touchEnd');
      await page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
      await idle();
    }
    await page.waitForFunction(() => !document.getElementById('h5-study-chip') && !document.getElementById('h5-study-bubble') && !document.getElementById('h5-mouse-handle').hasAttribute('data-study'), null, { timeout: 2000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('h5-study-mode')), null);
    await page.waitForFunction(() => document.getElementById('h5-study-badge'), null, { timeout: 3000 });
    await activity('running');
    await page.waitForTimeout(6500);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'with the switch off the agent working starts nothing');
    await tapHandle();
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#h5-study-bubble').count(), 0, 'with Study mode off a tap on the handle opens nothing');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow');
    assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
    await context.close();

    // ── The ring after answers, the empty badge, a plain shell, the setting off ──
    {
      const done = newLearn({ summary: { due: 0, done_today: 6, goal: 10, next_due_at: null, new_left: 0, words: 20 } });
      const p = await openPage(browser, done);
      await openTerminal(p.page);
      await p.page.waitForFunction(() => document.getElementById('h5-mouse-handle').style.display === 'block');
      const hp = await p.page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }); await p.page.touchscreen.tap(hp.x, hp.y);
      await p.page.waitForFunction(() => true);
      await p.page.waitForTimeout(800);
      assert.equal(await p.page.locator('#h5-study-badge').count(), 0, 'nothing due: no badge');
      await p.context.close();
    }
    {
      const off = newLearn({ on: false });
      const p = await openPage(browser, off);
      await openTerminal(p.page);
      const hp = await p.page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }); await p.page.touchscreen.tap(hp.x, hp.y);
      await p.page.waitForTimeout(800);
      assert.equal(await p.page.locator('#h5-study-badge, #h5-study-ring').count(), 0, 'the Learn setting is off: no badge, no ring');
      await p.context.close();
    }
    {
      // A plain shell: nothing opens by itself, even with Study mode on and the activity running.
      const shell = newLearn({ shell: true });
      const p = await openPage(browser, shell);
      await p.page.addInitScript(() => localStorage.setItem('h5-study-mode', 'on'));
      await p.page.reload();
      await openTerminal(p.page);
      await p.page.waitForFunction(() => document.getElementById('h5-mouse-handle').hasAttribute('data-study'), null, { timeout: 5000 });
      assert.equal(await p.page.evaluate(() => window.H5UI.get().terminalAgent || ''), '', 'a plain shell');
      shell.activity = 'running'; await p.page.evaluate(() => { const visibility = value => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }; visibility('hidden'); visibility('visible'); });
      await p.page.waitForFunction(() => { const state = window.H5UI.get(); const t = state.shownTarget; return t && state.terminalActivity?.[t.sourceKey]?.[t.taskId]?.[t.terminalId] === 'running'; }, null, { timeout: 5000 });
      await p.page.waitForTimeout(6500);
      assert.equal(await p.page.locator('#h5-study-bubble').count(), 0, 'a shell session opens no study bubble by itself');
      await p.context.close();
    }
    {
      // A reload with Study mode on and an agent working opens nothing by itself; the tap on the handle does.
      const again = newLearn();
      const p = await openPage(browser, again);
      await p.page.addInitScript(() => localStorage.setItem('h5-study-mode', 'on'));
      await p.page.reload();
      await openTerminal(p.page);
      await p.page.waitForFunction(() => document.getElementById('h5-study-ring'), null, { timeout: 5000 });
      assert.equal(again.reads.settings, 1, 'a reload with Study mode on reads the settings once');
      again.activity = 'running'; await p.page.evaluate(() => { const visibility = value => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }; visibility('hidden'); visibility('visible'); });
      await p.page.waitForTimeout(7000);
      assert.equal(await p.page.locator('#h5-study-bubble').count(), 0, 'after a reload the agent working opens nothing');
      const hp = await p.page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; }); await p.page.touchscreen.tap(hp.x, hp.y);
      await p.page.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 15000 });
      await p.context.close();
    }
    console.log('study agent browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
