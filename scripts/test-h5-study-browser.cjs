// The study bubble of the mouse handle (scripts/h5-shell/StudyBubble.jsx, study-session.mjs, study-round-model.mjs, study-layout.mjs, MouseBall.jsx; "Study with the
// handle" in docs/design/study-spelling.md) in real headless Chromium at 390 x 844 with real touches (CDP). The server is mocked: the Learn deck is a list in this
// script (GET /api/learn/queue answers the due cards that are not answered yet, POST /api/learn/cards/:id/answer records the answer).
// Checked: Study in the fan's column opens the bubble at its fixed place (centred at the top, not beside the handle) (and is left out of the fan while the Learn setting is off); the meaning, the phonetic, one slot
// for each letter and the tiles (44 px, no decoys, a backspace tile); a right tile fills the next slot with a tick; a wrong tile is refused at once (it does not fill,
// it shakes, the double buzz) and the third wrong tile shows the answer; the hint, the backspace and "I don't know"; a word whose answer was shown waits for the tap
// (the "Next word" button, "See result" on the last word, 44 px, the wheel down is the same; a right word still moves on by itself); the spin of the handle while the bubble is open
// (down skips, up goes back, the terminal does not scroll) and a tap on the handle as the hint; a full round of five with the answers sent one by one with the right grades and the end screen
// (first-try count, the words to practise again, "Another round"); fewer than five due; nothing due; a long word in two lines; a keyboard open (the bubble follows the free
// area); the fan, the handle and Escape still work; no horizontal overflow. The speaker and the reading aloud ("The speaker and the reading aloud" in the same doc): the
// speaker button from the first moment of a word; the word read 3 times with a pause when it appears and stopped by a tile, the hint, "I don't know" and Next word; a tap on
// the speaker reads 3 times and a tap while it reads stops it; a refused automatic reading shows "Tap to play"; a device with no speechSynthesis (the Android app's WebView)
// reads with the server's Bailian voice (one status request, the shared setting untouched, asked only at the first reading); nothing that can read: the speaker is disabled with
// its reason and one line; the Learn setting study_autoread off; the counter and the disabled "I don't know". The Android app's own text-to-speech (a fake `window.tagentSpeech`, no
// speechSynthesis; "The phone's own voice" in docs/design/learn-english-voice.md): the word read 3 times through the bridge (asked at the first word, never at the page load, the
// server not asked at all), a tile stops it ({type:'stop'}), the speaker reads again; a phone with no English voice uses the server voice when it is ready, else the speaker is
// disabled with the phone's reason. H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const { held } = require('./h5-press-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;
const ZH = '\u9650\u6d41'; // a Chinese meaning, escaped: the source has no Chinese characters

// `reps`: how many times the card was answered (0 or null = no field: a new word, more: a review word, the tag of the bubble)
const card = (id, en, phonetic = '/x/', reps = 1) => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic, due_at: '2026-01-01T00:00:00.000Z', ...(reps === null ? {} : { reps }), suspended: false });
const READY = { bailian: { ready: true, reason: null, has_key: true, workspace: 'llm-browser', voices: [], regions: ['beijing', 'singapore'] } };
const NO_KEY = { bailian: { ready: false, reason: 'no_key', has_key: false, workspace: '', voices: [], regions: ['beijing', 'singapore'] } };
// A WAV header and two samples of silence.
function wav() {
  const data = Buffer.alloc(4);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(36 + data.length, 4); head.write('WAVE', 8, 'latin1');
  head.write('fmt ', 12, 'latin1'); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(24000, 24);
  head.writeUInt32LE(48000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36, 'latin1'); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
// The Android app's bridge (SpeechBridge.kt) as the page sees it: `window.tagentSpeech`. Records what the page posts (with the time), answers a status after config.statusMs
// and reads each speak for config.readMs ms (start at once, end after; a new speak or a stop ends the old one with an error, as the app does).
function nativeBridge(config) {
  let reading = null;
  let timer = 0;
  const door = {
    posted: [], onmessage: null,
    postMessage(text) {
      const message = JSON.parse(text);
      door.posted.push({ ...message, at: performance.now() });
      const say = out => setTimeout(() => { if (door.onmessage) door.onmessage({ data: JSON.stringify(out) }); }, 0);
      const interrupt = () => { clearTimeout(timer); if (reading) say({ type: 'event', id: reading, event: 'error', code: 'interrupted' }); reading = null; };
      if (message.type === 'status') setTimeout(() => say(config.status), config.statusMs || 0);
      if (message.type === 'speak') {
        interrupt();
        reading = message.id;
        say({ type: 'event', id: message.id, event: 'start', code: '' });
        timer = setTimeout(() => { reading = null; say({ type: 'event', id: message.id, event: 'end', code: '' }); }, config.readMs || 60);
      }
      if (message.type === 'stop') interrupt();
    },
  };
  window.tagentSpeech = door;
}
const NATIVE_OK = { type: 'status', available: true, reason: null, voice: 'en-us-x-tpf-local' };
const NATIVE_NO_ENGLISH = { type: 'status', available: false, reason: 'no-english', voice: '' };
const DECK = () => [card(1, 'cache', '/kæʃ/'), card(2, 'token'), card(3, 'retry'), card(4, 'queue'), card(5, 'mutex')];

async function openPage(browser, learn, { viewport = { width: 390, height: 844 }, speech = 'stub', native = null } = {}) {
  const context = await browser.newContext({ viewport, reducedMotion: 'no-preference', isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(mode => {
    // This device's voice ('stub': it records what it reads, `__refuse` makes the first play fail like a browser that wants a tap) or none at all ('none': no speechSynthesis and
    // no SpeechSynthesisUtterance, like the Android app's WebView). The audio element is a recording stand-in that ends 120 ms after it starts.
    window.__spoken = [];
    window.__refuse = false;
    for (const name of ['speechSynthesis', 'SpeechSynthesisUtterance']) Object.defineProperty(window, name, { configurable: true, value: undefined });
    if (mode === 'stub') {
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
        speak(u) {
          window.__spoken.push({ text: u.text, at: performance.now() });
          if (window.__refuse) { setTimeout(() => u.onerror && u.onerror({ error: 'not-allowed' }), 0); return; }
          setTimeout(() => u.onstart && u.onstart(), 0);
          setTimeout(() => u.onend && u.onend(), 60);
        },
        cancel() {}, getVoices: () => [{ lang: 'en-US', name: 'Test', localService: true }], addEventListener() {}, removeEventListener() {}, speaking: false, pending: false,
      } });
      Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: class { constructor(text) { this.text = text; } } });
    }
    window.__played = [];
    window.Audio = class {
      constructor() { this.src = ''; this.paused = true; this.ended = false; this.playbackRate = 1; this.defaultPlaybackRate = 1; this.timer = null; }
      play() {
        window.__played.push({ src: this.src, at: performance.now() });
        this.paused = false; this.ended = false;
        clearTimeout(this.timer);
        const silent = this.src.startsWith('data:');
        setTimeout(() => { if (!this.paused && this.onplaying) this.onplaying(); }, 0);
        this.timer = setTimeout(() => { if (this.paused) return; this.paused = true; this.ended = true; if (this.onended) this.onended(); }, silent ? 5 : 120);
        return Promise.resolve();
      }
      pause() { this.paused = true; clearTimeout(this.timer); }
    };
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
  }, speech);
  if (native) await page.addInitScript(nativeBridge, native);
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
    // The Learn deck.
    if (url.pathname === '/api/learn/settings' && request.method() === 'PUT') {
      const body = JSON.parse(request.postData());
      learn.puts.push(body);
      if (learn.putFail) return json({ error: 'Learning settings are kept on a normal computer, which cannot be reached right now' }, 503);
      if (typeof body.study_with_handle === 'boolean') learn.on = body.study_with_handle;
      return json({ study_with_handle: learn.on });
    }
    if (url.pathname === '/api/learn/settings') { if (learn.hold) await learn.hold; return json(learn.noField ? { collect: true } : { study_with_handle: learn.on, ...(learn.autoread === undefined ? {} : { study_autoread: learn.autoread }) }); }
    // The server's Bailian voice: its status (asked once) and a tiny WAV for any text.
    if (url.pathname === '/api/learn/speech/status') { learn.statusCalls += 1; return json(learn.speechStatus); }
    if (url.pathname === '/api/learn/speech') { learn.speech.push(url.search); return route.fulfill({ status: 200, contentType: 'audio/wav', body: wav() }); }
    if (url.pathname === '/api/learn/queue') { learn.queues.push(url.search); return json({ cards: learn.deck.filter(item => !learn.answers.some(answer => answer.id === item.id)).slice(0, Number(url.searchParams.get('limit')) || 20) }); }
    if (url.pathname === '/api/learn/summary') return json({ due: 0, next_due_at: learn.nextDue, new_left: learn.newLeft, words: 20 });
    if (url.pathname === '/api/learn/new-words' && request.method() === 'POST') { learn.more += 1; learn.deck = learn.extra(); return json({ new_left: 5 }); }
    const answer = /^\/api\/learn\/cards\/(\d+)\/answer$/.exec(url.pathname);
    if (answer && request.method() === 'POST') {
      const body = JSON.parse(request.postData());
      learn.answers.push({ id: Number(answer[1]), ...body });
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
const newLearn = (over = {}) => ({ statusCalls: 0, speech: [], speechStatus: READY, on: true, puts: [], putFail: false, deck: DECK(), answers: [], queues: [], nextDue: null, newLeft: 0, more: 0, extra: () => [], ...over });

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const learn = newLearn();
    const { context, page, errors } = await openPage(browser, learn);
    await openTerminal(page);
    const cdp = await context.newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
    const shot = async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `study-${name}.png`) }); } };
    const handlePoint = () => page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
    const idle = () => page.waitForFunction(() => { const el = document.getElementById('h5-mouse-handle'); return el.dataset.state === 'idle' && !el.dataset.mouse && !document.getElementById('h5-handle-fan'); }, null, { timeout: 4000 });
    const emit = async data => { await page.evaluate(data => window.sockets.at(-1).emit(data), data); await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))); };
    const g0 = await page.evaluate(() => window.H5UI.get().terminalWidth.current);
    await emit(`${Array.from({ length: 200 }, (_, i) => `old ${i + 1}`).join('\r\n')}\r\n\x1b[2J\x1b[H\r\nSTUDY TEST\r\n${'x'.repeat(g0 - 1)}\r\n$ `);
    const near = (a, b, eps, message) => assert.ok(Math.abs(a - b) <= eps, `${message}: ${a} vs ${b}`);

    // Study mode in the fan: slide to the button and lift.
    const openStudy = async () => {
      const from = await handlePoint();
      // Since step 2 the fan's Study button is the switch of Study mode: with Study mode already on, the way back into a closed bubble is a tap on the handle (one of the three
      // hand ways in, "Opening the bubble: by hand only" in docs/design/study-spelling.md), with one tick.
      if (await page.evaluate(() => document.getElementById('h5-mouse-handle').hasAttribute('data-study'))) {
        await page.evaluate(() => window.__vibrations.splice(0));
        await touch('touchStart', from.x, from.y);
        await touch('touchEnd');
        await page.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 5000 });
        assert.equal((await page.evaluate(() => window.__vibrations.splice(0))).includes(8), true, 'the tap on the handle that opens the bubble is one tick');
        await page.waitForFunction(() => document.getAnimations().every(animation => animation.id !== 'h5-motion:study-in'));
        return;
      }
      await touch('touchStart', from.x, from.y);
      await page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
      const b = await page.evaluate(() => { const r = document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      for (let i = 1; i <= 6; i++) await touch('touchMove', from.x + (b.x - from.x) * i / 6, from.y + (b.y - from.y) * i / 6);
      await page.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]')?.hasAttribute('data-hover'));
      await touch('touchEnd');
      await page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
      await idle();
      await page.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 5000 });
      await page.waitForFunction(() => document.getAnimations().every(animation => animation.id !== 'h5-motion:study-in')); // the short grow-in is over: sizes are the real ones
    };
    const bubble = () => page.evaluate(() => { const r = document.getElementById('h5-study-bubble').getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; });
    const word = () => page.evaluate(() => ({
      meaning: document.getElementById('h5-study-meaning')?.textContent || '',
      phonetic: document.getElementById('h5-study-phonetic')?.textContent || '',
      counter: document.getElementById('h5-study-counter')?.textContent || '',
      letters: [...document.querySelectorAll('#h5-study-slots .h5-study-slot:not([data-fixed])')].map(el => el.textContent),
      tiles: [...document.querySelectorAll('#h5-study-tiles button[data-tile]')].map(el => ({ ch: el.getAttribute('aria-label'), id: el.dataset.tile, used: el.disabled, wrong: el.hasAttribute('data-wrong') })),
      state: document.getElementById('h5-study-slots')?.dataset.state || '',
    }));
    // The word on the screen (read from the page: the tiles are in a random order, the word is known from the tiles' letters in the slots when done).
    const tapTile = async ch => { await page.locator(`#h5-study-tiles button[data-tile][aria-label="${ch}"]:not(:disabled)`).first().tap(); };
    const spellWith = async text => { for (const ch of text) await tapTile(ch); };
    const WORDS = { 1: 'cache', 2: 'token', 3: 'retry', 4: 'queue', 5: 'mutex' };
    // The word now on the screen: found from the sorted letters of its tiles (every word of the deck has its own).
    const current = async () => { const w = await word(); const key = w.tiles.map(tile => tile.ch).sort().join(''); return Object.values(WORDS).find(item => [...item].sort().join('') === key); };
    const nextWord = previous => page.waitForFunction(previous => { const text = document.getElementById('h5-study-counter')?.textContent || ''; const tiles = [...document.querySelectorAll('#h5-study-tiles button[data-tile]')].map(el => el.getAttribute('aria-label')).sort().join(''); return text && tiles !== previous && document.getElementById('h5-study-slots')?.dataset.state === 'playing'; }, previous, { timeout: 5000 });
    const sorted = text => [...text].sort().join('');
    const vibrations = () => page.evaluate(() => window.__vibrations.splice(0));
    // Ends the round in progress with "I don't know" for each word, then Done: a closed bubble keeps its round, so a test that wants a fresh round ends this one first.
    const endRound = async () => {
      for (let i = 0; i < 8; i++) {
        const state = await page.evaluate(() => (document.getElementById('h5-study-end') ? 'end' : document.getElementById('h5-study-slots')?.dataset.state || 'none'));
        if (state === 'end') break;
        if (state === 'playing') await page.locator('#h5-study-idk').tap();
        else if (state === 'revealed') await page.locator('#h5-study-next-word').tap(); // a word whose answer is shown waits for this tap
        await page.waitForFunction(() => document.getElementById('h5-study-end') || document.getElementById('h5-study-slots')?.dataset.state === 'playing' || document.getElementById('h5-study-slots')?.dataset.state === 'revealed', null, { timeout: 6000 }).catch(() => {});
        await page.waitForTimeout(100);
      }
      await page.locator('#h5-study-done').tap();
      await page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });
    };

    // A word whose answer was shown waits: the button has the label, is at least 44 px high, and after a pause longer than ADVANCE_MS (800 ms, once) the same word is
    // still there with its answer in the slots (the state is asserted, not a clock).
    const nextButton = page.locator('#h5-study-next-word');
    const assertWaiting = async label => {
      await nextButton.waitFor({ state: 'visible', timeout: 3000 });
      assert.equal((await nextButton.innerText()).trim(), label, `the button says "${label}"`);
      assert.equal(await nextButton.getAttribute('aria-label'), label, 'its aria-label is the same');
      const r = await nextButton.boundingBox();
      assert.ok(r.height >= 43.5 && r.width >= 43.5, `the ${label} button is at least 44 px (${r.width} x ${r.height})`);
      assert.equal(await page.locator('#h5-study-tiles').count(), 0, 'the tiles give their place to the button');
      assert.equal(await page.locator('#h5-study-idk').isDisabled(), true, '"I don\'t know" is off');
      const shown = await word();
      await page.waitForTimeout(1200); // longer than ADVANCE_MS: a right word would have moved on by now
      const later = await word();
      assert.deepEqual([later.state, later.counter, later.letters], ['revealed', shown.counter, shown.letters], 'the same word with its answer, nothing moved on by itself');
      assert.equal(await nextButton.count(), 1, 'the button is still there');
    };

    // ── The setting off: the fan still has the Study button; the first choice saves the setting, switches the mode on, opens the bubble and says so in a capsule ──
    {
      const off = newLearn({ on: false });
      const other = await openPage(browser, off);
      await openTerminal(other.page);
      const c2 = await other.context.newCDPSession(other.page);
      const send = (type, x, y) => c2.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
      const at = () => other.page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
      const fanButtons = () => other.page.evaluate(() => [...document.querySelectorAll('#h5-handle-fan .h5-fan-button')].map(el => el.dataset.fanButton));
      const press = async lift => {
        const from = await at();
        await send('touchStart', from.x, from.y);
        await other.page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
        await other.page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
        const ids = await fanButtons();
        if (!lift) return ids;
        const b = await other.page.evaluate(() => { const r = document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        for (let i = 1; i <= 6; i++) await send('touchMove', from.x + (b.x - from.x) * i / 6, from.y + (b.y - from.y) * i / 6);
        await other.page.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]')?.hasAttribute('data-hover'));
        if (SHOTS && !off.on) { fs.mkdirSync(SHOTS, { recursive: true }); await other.page.screenshot({ path: path.join(SHOTS, 'study-fan-setting-off.png') }); } // the setting is still off here
        await send('touchEnd');
        await other.page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
        return ids;
      };
      // The fan of a page whose setting is off has the button, with the other four of the column; nothing is switched on yet.
      let ids = await press(false);
      assert.equal(ids.includes('study'), true, 'the Learn setting is off: the Study button is in the fan');
      assert.deepEqual(ids.filter(id => ['hide', 'move', 'study', 'settings', 'keyboard'].includes(id)).length, 5, 'the whole column of five');
      assert.equal(await other.page.locator('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getAttribute('data-on'), null, 'it is not marked on');
      await send('touchEnd');
      await other.page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
      assert.deepEqual(off.puts, [], 'opening the fan saves nothing');
      // Failing save (an older or unreachable server): an error capsule, no bubble, no capsule saying it is on, the setting and the mode stay off.
      off.putFail = true;
      await press(true);
      const failed = other.page.locator('.h5-notice-capsule', { hasText: 'Learning settings are kept on a normal computer' });
      await failed.waitFor({ state: 'visible', timeout: 5000 });
      assert.deepEqual(off.puts, [{ study_with_handle: true }], 'the one save was tried');
      assert.equal(await other.page.locator('#h5-study-bubble').count(), 0, 'a failed save opens no bubble');
      assert.equal(await other.page.locator('.h5-notice-capsule', { hasText: 'Study with the handle is on' }).count(), 0, 'and does not say it is on');
      assert.equal(await other.page.evaluate(() => localStorage.getItem('h5-study-mode')), null, 'the mode is not switched on');
      assert.equal(await other.page.evaluate(() => document.getElementById('h5-mouse-handle').hasAttribute('data-study')), false, 'the handle stays in Scroll mode');
      await failed.locator('button[aria-label="Close"], .h5-notice-close').first().click().catch(() => {});
      // A working save: the setting goes on (the shared Learn setting), the mode and the bubble follow at once, and the capsule offers the way to the Learn settings.
      off.putFail = false;
      off.puts.length = 0;
      await press(true);
      await other.page.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 5000 });
      assert.deepEqual(off.puts, [{ study_with_handle: true }], 'the first choice saves study_with_handle: true');
      assert.equal(off.on, true);
      assert.equal(await other.page.evaluate(() => localStorage.getItem('h5-study-mode')), 'on', 'Study mode is on (this device)');
      assert.equal(await other.page.evaluate(() => document.getElementById('h5-mouse-handle').hasAttribute('data-study')), true, 'the handle is in Study mode');
      const capsule = other.page.locator('.h5-notice-capsule', { hasText: 'Study with the handle is on' });
      await capsule.waitFor({ state: 'visible', timeout: 5000 });
      assert.equal(await capsule.locator('[data-action="Learn settings"]').count(), 1, 'the capsule has the action Learn settings');
      assert.equal(await capsule.locator('[data-action="Undo"]').count(), 0, 'and no Undo');
      await other.page.waitForFunction(() => document.getAnimations().every(animation => animation.playState !== 'running' || animation.effect?.getTiming().iterations === Infinity), null, { timeout: 5000 }).catch(() => {});
      await other.page.waitForTimeout(500);
      if (SHOTS) await other.page.screenshot({ path: path.join(SHOTS, 'study-capsule-first-choice.png') });
      // Its action opens the Learn settings at the study card (the door of the page is recorded here; the real Learn page is in test-h5-learn-browser.cjs).
      await other.page.evaluate(() => { window.__learnDoor = []; window.H5UI.actions.openLearn = view => window.__learnDoor.push(view); });
      await capsule.locator('[data-action="Learn settings"]').click();
      assert.deepEqual(await other.page.evaluate(() => window.__learnDoor), ['settings-study']);
      // With the setting on the button behaves as before: the switch of Study mode (no second save, no capsule).
      await other.page.locator('#h5-study-close').tap();
      await other.page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });
      await other.page.locator('.h5-notice-capsule', { hasText: 'Study with the handle is on' }).waitFor({ state: 'detached', timeout: 10000 }).catch(() => {});
      off.puts.length = 0;
      ids = await press(true); // the mode is on: this lift switches it off
      assert.equal(await other.page.evaluate(() => localStorage.getItem('h5-study-mode')), null, 'the second choice switches the mode off');
      assert.deepEqual(off.puts, [], 'nothing is saved again while the setting is on');
      assert.equal(await other.page.locator('.h5-notice-capsule', { hasText: 'Study with the handle is on' }).count(), 0, 'and no capsule');
      await other.context.close();
    }

    // ── The settings not known yet (the first long press after a page load, the answer late): the button is in the fan; choosing it waits for the answer ──
    {
      const press = async (other, c2, { lift, hold = null }) => {
        const send = (type, x, y) => c2.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
        const from = await other.page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
        await send('touchStart', from.x, from.y);
        await other.page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
        await other.page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
        const ids = await other.page.evaluate(() => [...document.querySelectorAll('#h5-handle-fan .h5-fan-button')].map(el => el.dataset.fanButton));
        if (!lift) { await send('touchEnd'); await other.page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 }); return ids; }
        const b = await other.page.evaluate(() => { const r = document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
        for (let i = 1; i <= 6; i++) await send('touchMove', from.x + (b.x - from.x) * i / 6, from.y + (b.y - from.y) * i / 6);
        await other.page.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]')?.hasAttribute('data-hover'));
        await send('touchEnd');
        await other.page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
        return ids;
      };
      const gated = () => { let release; const hold = new Promise(done => { release = done; }); return { hold, release }; };
      // A late answer with the field (the setting off): the fan is open and has the button, the lift comes before the answer, the answer then lets the choice go on.
      {
        const g = gated();
        const late = newLearn({ on: false, hold: g.hold });
        const other = await openPage(browser, late);
        await openTerminal(other.page);
        const c2 = await other.context.newCDPSession(other.page);
        const ids = await press(other, c2, { lift: true });
        assert.equal(ids.includes('study'), true, 'the answer is not there yet: the button is offered');
        await other.page.waitForTimeout(300);
        assert.deepEqual(late.puts, [], 'nothing is saved before the settings answer');
        assert.equal(await other.page.locator('#h5-study-bubble').count(), 0, 'and no bubble yet');
        g.release();
        await other.page.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 5000 });
        assert.deepEqual(late.puts, [{ study_with_handle: true }], 'then the first choice saves the setting');
        await other.page.locator('.h5-notice-capsule', { hasText: 'Study with the handle is on' }).waitFor({ state: 'visible', timeout: 5000 });
        await other.context.close();
      }
      // A server that answers without the field: a choice before the answer ends with the error capsule and nothing opens; after the answer the fan has no button.
      {
        const g = gated();
        const old = newLearn({ on: false, noField: true, hold: g.hold });
        const other = await openPage(browser, old);
        await openTerminal(other.page);
        const c2 = await other.context.newCDPSession(other.page);
        const ids = await press(other, c2, { lift: true });
        assert.equal(ids.includes('study'), true, 'before the answer the button is offered');
        g.release();
        await other.page.locator('.h5-notice-capsule', { hasText: 'Could not turn on Study with the handle.' }).waitFor({ state: 'visible', timeout: 5000 });
        assert.deepEqual(old.puts, [], 'nothing is saved');
        assert.equal(await other.page.locator('#h5-study-bubble').count(), 0, 'no bubble');
        assert.equal(await other.page.evaluate(() => localStorage.getItem('h5-study-mode')), null, 'the mode stays off');
        assert.equal((await press(other, c2, { lift: false })).includes('study'), false, 'after the answer without the field the button is left out');
        await other.context.close();
      }
    }

    // ── Opening: Study mode in the fan; a bubble at its fixed place with a first word ──
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
    assert.deepEqual(learn.queues.length >= 1, true, 'the due words were asked for');
    assert.match(learn.queues[0], /mode=spell/, 'a spell queue');
    let w = await word();
    let first = await current();
    assert.ok(first, 'the word is one of the deck');
    assert.equal(w.counter, '1 / 5');
    assert.equal(w.meaning.includes('\u9650\u6d41'), true, 'the Chinese meaning');
    assert.equal(await page.locator('#h5-study-tag').innerText(), 'Review word', 'an answered card (reps 1) is a review word');
    assert.equal(await page.locator('#h5-study-meaning').evaluate(el => el.textContent.includes('Review word')), true, 'the tag is read with the meaning');
    assert.equal(w.letters.length, first.length, 'one slot for each letter');
    assert.deepEqual(w.tiles.map(tile => tile.ch).sort(), [...first].sort(), 'the word\'s own letters, no decoys');
    assert.equal(await page.locator('#h5-study-dots, .h5-study-dots i').count(), 5, 'five dots');
    assert.equal(await page.locator('#h5-study-backspace').count(), 1, 'the dashed backspace tile');
    const box = await bubble();
    const hp = await handlePoint();
    // The bubble has a fixed place (not beside the handle; scripts/test-h5-study-place-browser.cjs covers the move): centred, against the top of the visible terminal.
    const top = await page.evaluate(() => document.getElementById('h5-terminal').getBoundingClientRect().top);
    near(box.left + box.width / 2, 195, 0.6, 'the bubble is horizontally centred');
    near(box.top, top + 8, 0.6, 'against the top of the free area');
    assert.ok(box.bottom < hp.y - 20, `it is clear of the handle: ${JSON.stringify(box)} handle ${JSON.stringify(hp)}`);
    assert.ok(box.height >= 240 && box.height <= 330, `about 260 px for a short word (${box.height})`);
    for (const tile of await page.locator('#h5-study-tiles .h5-study-tile').all()) { const r = await tile.boundingBox(); assert.ok(r.width >= 43.5 && r.height >= 43.5, `a tile is at least 44 px (${r.width} x ${r.height})`); }
    // A held press tints a tile; released away from it, no letter is taken.
    const tile = await held(page, page.locator('#h5-study-tiles .h5-study-tile[data-tile]').first(), 'study-tile');
    assert.match(tile.down, /linear-gradient/, 'a tile tints while held');
    assert.equal(tile.up, 'none');
    for (const id of ['h5-study-hint', 'h5-study-close']) { const r = await page.locator(`#${id}`).boundingBox(); assert.ok(r.width >= 43.5 && r.height >= 43.5, `${id} is at least 44 px`); }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow');
    await shot('first-word');

    // ── A right tile fills the next slot with one short tick ──
    await vibrations();
    await tapTile(first[0]);
    w = await word();
    assert.deepEqual(w.letters, [first[0], ...Array(first.length - 1).fill('')], 'the first slot is filled');
    assert.equal((await vibrations()).includes(8), true, 'one short tick (8 ms, Light)');
    assert.equal(w.tiles.filter(tile => tile.used).length, 1, 'the used tile is dimmed');
    // A wrong tile: refused at once, it does not fill, it shakes, the double buzz.
    const wrongOne = w.tiles.find(tile => !tile.used && tile.ch !== first[1]);
    await page.locator(`#h5-study-tiles button[data-tile="${wrongOne.id}"]`).tap();
    w = await word();
    assert.deepEqual(w.letters, [first[0], ...Array(first.length - 1).fill('')], 'a wrong tile does not fill');
    assert.equal(w.tiles.find(tile => tile.id === wrongOne.id).wrong, true, 'the wrong tile is marked');
    assert.deepEqual((await vibrations()).filter(item => Array.isArray(item)), [[20, 40, 20]], 'the double buzz');
    assert.match(await page.locator('#h5-study-wrong').innerText(), /1 of 3/);
    await shot('wrong-tile');
    // Backspace: the last letter comes back (no mistake); a tap on the last filled slot does the same.
    await tapTile(first[1]);
    assert.equal((await word()).letters.filter(Boolean).length, 2);
    await page.locator('#h5-study-backspace').tap();
    assert.equal((await word()).letters.filter(Boolean).length, 1, 'the dashed tile takes the last letter back');
    await tapTile(first[1]);
    await page.locator('#h5-study-slots button.h5-study-slot').tap();
    assert.equal((await word()).letters.filter(Boolean).length, 1, 'a tap on the last filled slot takes it back too');
    // The hint: the next letter is in its slot, marked.
    await page.locator('#h5-study-hint').tap();
    w = await word();
    assert.equal(w.letters[1], first[1], 'the hint fills the next letter');
    assert.equal(await page.locator('#h5-study-slots [data-hinted]').count(), 1, 'and marks it');
    assert.equal(await page.locator('#h5-study-slots button.h5-study-slot').count(), 0, 'a hinted letter cannot be taken back');
    await shot('hint');
    // Finish the word: a hint after a wrong tile is hard (not again); the slots turn green and the speaker and the grade show; the next word comes by itself.
    await spellWith(first.slice(2));
    await page.waitForFunction(() => document.getElementById('h5-study-slots').dataset.state === 'done');
    assert.equal(await page.locator('#h5-study-speak').count(), 1, 'the speaker button');
    assert.equal(await page.locator('#h5-study-first').count(), 0, 'not the first try');
    assert.deepEqual((await vibrations()).filter(item => Array.isArray(item)), [[40]], 'the finished word is one longer pulse');
    await shot('done');
    await nextWord(sorted(first));
    assert.equal(await page.evaluate(() => document.getElementById('h5-study-counter').textContent), '2 / 5');
    assert.equal(learn.answers.length, 1, 'the answer was sent as soon as the word was done');
    const firstId = Number(Object.keys(WORDS).find(id => WORDS[id] === first));
    assert.deepEqual([learn.answers[0].id, learn.answers[0].mode, learn.answers[0].grade, learn.answers[0].correct], [firstId, 'spell', 'hard', false], 'a hint after a wrong tile: hard, a mistake');
    assert.equal(learn.answers[0].expected, first);
    assert.equal(learn.answers[0].hinted, true);

    // ── The wheel while the bubble is open: down skips, up goes back; the terminal does not scroll ──
    let second = await current();
    const before = learn.answers.length;
    const scrollBefore = await page.evaluate(() => window.H5UI.get().terminalWidth && document.querySelector('.xterm-viewport')?.scrollTop);
    const spin = async (dy, steps = 8) => {
      const at = await handlePoint();
      await touch('touchStart', at.x, at.y);
      for (let i = 1; i <= steps; i++) await touch('touchMove', at.x, at.y + dy * i / steps);
      await touch('touchEnd');
      await idle();
    };
    await spin(80);
    await page.waitForFunction(prev => document.getElementById('h5-study-counter')?.textContent === '2 / 5' && [...document.querySelectorAll('#h5-study-tiles button[data-tile]')].map(el => el.getAttribute('aria-label')).sort().join('') !== prev, sorted(second), { timeout: 3000 });
    let third = await current();
    assert.notEqual(third, second, 'spun down: the next word');
    assert.equal(learn.answers.length, before, 'a skip sends nothing');
    assert.equal(await page.evaluate(() => document.querySelector('.xterm-viewport')?.scrollTop), scrollBefore, 'the terminal did not scroll');
    assert.equal((await page.evaluate(() => document.querySelectorAll('.h5-study-dots i[data-dot="current"]').length)), 1);
    await spin(-80);
    await page.waitForFunction(() => document.getElementById('h5-study-slots').dataset.state === 'done');
    assert.equal(await current(), first, 'spun up: the word before, as it ended (it is not answered again)');
    assert.equal(await page.locator('#h5-study-hint').isDisabled(), true, 'a finished word takes no hint');
    assert.equal(learn.answers.length, before, 'looking back sends nothing');
    await spin(80);
    await page.waitForFunction(prev => document.getElementById('h5-study-slots').dataset.state === 'playing' && [...document.querySelectorAll('#h5-study-tiles button[data-tile]')].map(el => el.getAttribute('aria-label')).sort().join('') !== prev, sorted(first), { timeout: 3000 });
    assert.equal(await current(), third, 'down again: the word that came after the skipped one');
    // A tap on the handle is the hint.
    {
      const at = await handlePoint();
      await touch('touchStart', at.x, at.y);
      await touch('touchEnd');
      await idle();
      assert.equal((await word()).letters.filter(Boolean).length, 1, 'a tap on the handle is the hint');
    }
    // "I don't know": the answer is shown, again, and the word waits for the tap on "Next word" (it does not move on by itself).
    const idkWord = await current();
    await page.locator('#h5-study-idk').tap();
    await page.waitForFunction(() => document.getElementById('h5-study-slots').dataset.state === 'revealed');
    assert.equal(await page.locator('#h5-study-slots .h5-study-slot[data-miss]').count() > 0, true, 'the answer is shown');
    await shot('revealed');
    await assertWaiting('Next word');
    assert.equal(learn.answers.at(-1).grade, 'again', 'the answer was sent when the word finished, before the tap');
    const sentBefore = learn.answers.length;
    {
      // A tap on the handle (the hint) does nothing on a revealed word.
      const at = await handlePoint();
      await touch('touchStart', at.x, at.y);
      await touch('touchEnd');
      await idle();
      assert.equal((await word()).state, 'revealed', 'the tap on the handle changed nothing');
    }
    await vibrations();
    await nextButton.tap();
    assert.equal((await vibrations()).includes(8), true, 'the tap on the button is one tick');
    await nextWord(sorted(idkWord));
    assert.equal(await page.evaluate(() => document.getElementById('h5-study-counter').textContent), '3 / 5');
    assert.equal(learn.answers.length, sentBefore, 'the tap sends nothing more');
    assert.deepEqual(learn.answers.at(-1).grade, 'again');
    assert.equal(learn.answers.at(-1).answer, '', 'no typed text after "I don\'t know"');
    assert.equal(learn.answers.at(-1).tag, 'unknown');

    // ── Three wrong tiles: the answer is shown (again) ──
    third = await current();
    assert.notEqual(third, second);
    for (let i = 0; i < 3; i++) {
      const w3 = await word();
      const next = third[w3.letters.filter(Boolean).length];
      const bad = w3.tiles.find(tile => !tile.used && tile.ch !== next);
      await page.locator(`#h5-study-tiles button[data-tile="${bad.id}"]`).tap();
    }
    await page.waitForFunction(() => document.getElementById('h5-study-slots').dataset.state === 'revealed');
    await assertWaiting('Next word');
    const sentRevealed = learn.answers.length;
    await spin(80); // the wheel down on a revealed word is "Next word": it moves on and counts no skip
    await nextWord(sorted(third));
    assert.equal(await page.evaluate(() => document.getElementById('h5-study-counter').textContent), '4 / 5');
    assert.equal(learn.answers.length, sentRevealed, 'the wheel sends nothing more');
    assert.equal(learn.answers.at(-1).grade, 'again', 'the third wrong tile: again');
    assert.notEqual(learn.answers.at(-1).answer, learn.answers.at(-1).expected, 'the typed text has the first wrong tile');

    // ── A clean word: first try, good ──
    const fourth = await current();
    await spellWith(fourth);
    await page.waitForFunction(() => document.getElementById('h5-study-slots').dataset.state === 'done');
    assert.equal(await page.locator('#h5-study-first').count(), 1, '"First try" shows');
    assert.equal(await page.locator('#h5-study-next-word').count(), 0, 'a right word has no button');
    await nextWord(sorted(fourth)); // a right word moves on by itself
    assert.equal(await page.evaluate(() => document.getElementById('h5-study-counter').textContent), '5 / 5');
    assert.equal(learn.answers.at(-1).grade, 'good');
    assert.deepEqual(Object.keys(learn.answers.at(-1)).sort(), ['answer', 'correct', 'grade', 'id', 'mode'], 'a right answer sends no mistake detail');
    // The last word is the skipped one: with one word left it stays, a skip once more ends the round with it unanswered.
    const left = await current();
    assert.equal(left, second, 'the skipped word came back at the end of the round');
    await spellWith(left);
    await page.waitForFunction(() => document.getElementById('h5-study-end'), null, { timeout: 6000 });
    assert.equal(learn.answers.length, 5, 'five answers, one for each word, sent one by one');
    assert.deepEqual(learn.answers.map(item => item.id).sort(), [1, 2, 3, 4, 5]);
    const text = await page.locator('#h5-study-end').innerText();
    assert.match(text, /Round done/);
    assert.match(text, /of 5 right on the first try/);
    assert.equal(await page.locator('#h5-study-missed [role="listitem"]').count(), learn.answers.filter(item => item.grade !== 'good').length, 'the words to practise again');
    assert.equal(await page.locator('.h5-study-dots i').count(), 5);
    assert.equal(await page.locator('#h5-study-another').count(), 0, 'nothing left due: Done only');
    assert.deepEqual((await vibrations()).filter(item => Array.isArray(item)).at(-1), [30, 60, 30, 60, 60], 'the finished round pattern');
    await shot('round-end');
    await page.locator('#h5-study-done').tap();
    await page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });

    // ── Closed: the handle scrolls again ──
    {
      const top = await page.evaluate(() => document.querySelector('.xterm-viewport')?.scrollTop);
      const at = await handlePoint();
      await touch('touchStart', at.x, at.y);
      for (let i = 1; i <= 8; i++) await touch('touchMove', at.x, at.y - 15 * i);
      await page.waitForFunction(() => window.__h5HandleScrolling && window.__h5HandleScrolling(), null, { timeout: 3000 });
      await touch('touchEnd');
      await idle();
      void top;
    }

    // ── Another round, the reopened bubble, fewer than five due ──
    learn.answers.length = 0;
    learn.deck = [card(11, 'cache', '/x/', 0), card(12, 'token', '/x/', null)]; // reps 0 and no reps at all: new words
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal((await word()).counter, '1 / 2');
    assert.equal(await page.locator('#h5-study-tag').innerText(), 'New word', 'reps 0: a new word');
    {
      // On the part-of-speech line: one line, not larger than the part of speech, and in neither of the colours of right and wrong.
      const tag = await page.locator('#h5-study-tag').boundingBox();
      const meaning = await page.locator('#h5-study-meaning').boundingBox();
      assert.ok(tag.height <= 24 && tag.y >= meaning.y - 1 && tag.y + tag.height <= meaning.y + meaning.height + 1, `the tag stays on the meaning line (${JSON.stringify(tag)} in ${JSON.stringify(meaning)})`);
      assert.equal(await page.locator('#h5-study-tag').getAttribute('data-kind'), 'new');
      assert.ok(meaning.height <= 32, `the meaning keeps one line (${meaning.height})`);
      await shot('new-word-tag');
    }
    // Closing and opening again at the same word, with the letters kept.
    let wd = await current();
    await tapTile(wd[0]);
    await page.locator('#h5-study-close').tap();
    await page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible' });
    assert.equal((await word()).letters[0], wd[0], 'the bubble opens again at the same word with its letters');
    await page.locator('#h5-study-hint').tap();
    await spellWith(wd.slice(2));
    await nextWord(sorted(wd));
    assert.equal(await page.evaluate(() => document.getElementById('h5-study-counter').textContent), '2 / 2');
    assert.equal(await page.locator('#h5-study-tag').innerText(), 'New word', 'a card without reps is a new word too');
    wd = await current();
    await spellWith(wd);
    await page.waitForFunction(() => document.getElementById('h5-study-end'), null, { timeout: 6000 });
    assert.match(await page.locator('#h5-study-end').innerText(), /Only 2 words were due/);
    assert.deepEqual(learn.answers.map(item => item.grade), ['hard', 'good']);
    assert.equal(learn.answers[0].correct, true, 'a hint and no wrong tile is right with help');
    await page.locator('#h5-study-done').tap();
    await page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });

    // ── "Another round" when words are due again ──
    learn.deck = [card(21, 'cache'), card(22, 'token'), card(23, 'retry'), card(24, 'queue'), card(25, 'mutex'), card(26, 'cache'), card(27, 'token')];
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible' });
    for (let i = 0; i < 5; i++) { const cur = await current(); await spellWith(cur); if (i < 4) await nextWord(sorted(cur)); }
    await page.waitForFunction(() => document.getElementById('h5-study-end'), null, { timeout: 6000 });
    await page.locator('#h5-study-another').waitFor({ state: 'visible', timeout: 5000 });
    assert.match(await page.locator('#h5-study-score').innerText(), /5 of 5 right on the first try/);
    await page.locator('#h5-study-another').tap();
    await page.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '1 / 2', null, { timeout: 5000 });
    {
      const cur = await current();
      await spellWith(cur);
      await nextWord(sorted(cur));
      // The last word with "I don't know": "See result" instead of "Next word"; the end screen comes only after the tap.
      await page.locator('#h5-study-idk').tap();
      await page.waitForFunction(() => document.getElementById('h5-study-slots').dataset.state === 'revealed');
      await assertWaiting('See result');
      await shot('revealed-last');
      assert.equal(await page.locator('#h5-study-end').count(), 0, 'the round does not end by itself');
      await nextButton.tap();
      await page.waitForFunction(() => document.getElementById('h5-study-end'), null, { timeout: 6000 });
      assert.equal(await page.locator('#h5-study-another').count(), 0, 'nothing left due: Done only');
      await page.locator('#h5-study-done').tap();
      await page.locator('#h5-study-bubble').waitFor({ state: 'detached', timeout: 3000 });
    }

    // ── Nothing due ──
    learn.deck = [];
    learn.answers.length = 0;
    learn.nextDue = new Date(Date.now() + 130 * 60000).toISOString();
    learn.newLeft = 0;
    await openStudy();
    await page.locator('#h5-study-empty').waitFor({ state: 'visible', timeout: 5000 });
    let empty = await page.locator('#h5-study-empty').innerText();
    assert.match(empty, /Nothing due right now/);
    assert.match(empty, /Next word in 2 h/);
    await shot('empty');
    assert.equal(await page.locator('#h5-study-more').count(), 1, 'the words can be added when the day\'s allowance lets it');
    learn.extra = () => [card(31, 'cache'), card(32, 'token')];
    await page.locator('#h5-study-more').tap();
    await page.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '1 / 2', null, { timeout: 5000 });
    assert.equal(learn.more, 1);
    await endRound();

    // ── A long word: two balanced lines of slots, the tiles in rows of at most six ──
    learn.deck = [card(41, 'internationally')];
    learn.answers.length = 0;
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible' });
    const lines = await page.evaluate(() => [...document.querySelectorAll('#h5-study-slots .h5-study-row')].map(row => row.children.length));
    assert.deepEqual(lines, [8, 7], 'fifteen characters: two balanced lines');
    const cell = await page.locator('#h5-study-slots .h5-study-slot').first().boundingBox();
    near(cell.width, 24, 0.6, 'full size slots in two lines');
    const rows = await page.evaluate(() => [...document.querySelectorAll('#h5-study-tiles .h5-study-tile-row')].map(row => row.children.length));
    assert.ok(Math.max(...rows) <= 6 && rows.reduce((sum, count) => sum + count, 0) === 16, `the tiles in rows of at most six: ${rows}`);
    await shot('fifteen');
    // Revealed: the two-line answer stays, the button takes the place of the three rows of tiles, directly under the status row, inside the bubble.
    {
      await page.locator('#h5-study-idk').tap();
      await page.waitForFunction(() => document.getElementById('h5-study-slots').dataset.state === 'revealed');
      await assertWaiting('See result');
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-study-slots .h5-study-row')].map(row => row.children.length)), [8, 7], 'the answer in two lines');
      assert.equal(await page.locator('#h5-study-slots .h5-study-slot[data-miss]').count(), 15, 'all fifteen letters shown');
      await page.waitForFunction(() => { const b = document.getElementById('h5-study-bubble').getBoundingClientRect(); const n = document.getElementById('h5-study-next-word').getBoundingClientRect(); return b.bottom - n.bottom < 20; });
      const b = await bubble();
      const r = await nextButton.boundingBox();
      assert.ok(r.x >= b.left && r.x + r.width <= b.right && r.y + r.height <= b.bottom && r.y >= b.top, 'the button is inside the bubble');
      await shot('fifteen-revealed');
    }
    // Fourteen characters stay on one line.
    await endRound();
    learn.deck = [card(42, 'infrastructure')];
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible' });
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#h5-study-slots .h5-study-row')].map(row => row.children.length)), [14], 'fourteen characters: one line');
    near((await page.locator('#h5-study-slots .h5-study-slot').first().boundingBox()).width, 20, 0.6, 'the slots shrink to 20 px');
    // A hyphen is a slot that is already filled.
    await endRound();
    learn.deck = [card(43, 'read-only')];
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#h5-study-slots .h5-study-slot').count(), 9, 'the hyphen is a slot');
    assert.equal(await page.locator('#h5-study-slots .h5-study-slot[data-fixed]').innerText(), '-');
    assert.equal(await page.locator('#h5-study-tiles button[data-tile]').count(), 8, 'but has no tile');
    assert.equal((await word()).letters.length, 8);
    await endRound();

    // ── The keyboard open: the free area shrinks; the bubble at its default place (the top) stays where it is, inside the shortened screen (a bubble moved low goes above the keyboard: scripts/test-h5-study-place-browser.cjs) ──
    learn.deck = [card(51, 'throttle')];
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible' });
    const calm = await bubble();
    await page.setViewportSize({ width: 390, height: 600 });
    await page.waitForFunction(() => window.visualViewport.height === 600 && document.getElementById('h5-bottom').getBoundingClientRect().bottom <= 600, null, { timeout: 5000 });
    const kb = await bubble();
    assert.ok(kb.bottom <= 600 - 8 + 1 && kb.top >= 8, `inside the shortened screen: ${JSON.stringify(kb)}`);
    near(kb.top, calm.top, 0.6, 'at the top, as before');
    await shot('keyboard');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => window.visualViewport.height === 844, null, { timeout: 5000 });
    near((await bubble()).top, calm.top, 0.6, 'and again after the keyboard closes');
    await endRound();

    // ── The long-press fan still works while the bubble is open ──
    learn.deck = [card(61, 'cache')];
    await openStudy();
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible' });
    {
      const at = await handlePoint();
      await touch('touchStart', at.x, at.y);
      await page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
      await touch('touchEnd');
      await page.waitForFunction(() => !document.getElementById('h5-handle-fan'));
      await idle();
    }
    assert.equal(await page.locator('#h5-study-bubble').count(), 1, 'the bubble stays while the fan opens and closes');
    await page.locator('#h5-study-close').tap();


    // ── The speaker and the reading aloud ("The speaker and the reading aloud" in docs/design/study-spelling.md) ──
    const waitFor = async (check, message, timeout = 6000) => {
      const end = Date.now() + timeout;
      for (;;) { if (await check()) return; if (Date.now() > end) throw new Error(`timed out: ${message}`); await new Promise(resolve => setTimeout(resolve, 50)); }
    };
    // A page of its own with the bubble open at the first word (the fan's Study button), and the helpers to look at it.
    const studyPage = async (over = {}, options = {}) => {
      const mine = newLearn(over);
      const opened = await openPage(browser, mine, options);
      await openTerminal(opened.page);
      const c = await opened.context.newCDPSession(opened.page);
      const send = (type, x, y) => c.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
      const tools = {
        ...opened, learn: mine, errors: opened.errors,
        spoken: () => opened.page.evaluate(() => window.__spoken.map(item => ({ text: item.text, at: item.at }))),
        played: () => opened.page.evaluate(() => window.__played.filter(item => item.src.startsWith('blob:'))),
        posted: type => opened.page.evaluate(kind => (window.tagentSpeech ? window.tagentSpeech.posted.filter(item => item.type === kind) : []), type),
        speaker: opened.page.locator('#h5-study-speak'),
        shot: async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await opened.page.screenshot({ path: path.join(SHOTS, `study-${name}.png`) }); } },
        word: () => opened.page.evaluate(() => [...document.querySelectorAll('#h5-study-tiles button[data-tile]')].map(el => el.getAttribute('aria-label')).sort().join('')),
        open: async () => {
          const at = () => opened.page.evaluate(() => { const b = document.querySelector('#h5-mouse-handle .h5-mouse-handle-bar').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
          const from = await at();
          await send('touchStart', from.x, from.y);
          await opened.page.locator('#h5-handle-fan').waitFor({ state: 'attached', timeout: 5000 });
          await opened.page.waitForFunction(() => document.querySelectorAll('#h5-handle-fan .h5-fan-button').length > 0);
          const b = await opened.page.evaluate(() => { const r = document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
          for (let i = 1; i <= 6; i++) await send('touchMove', from.x + (b.x - from.x) * i / 6, from.y + (b.y - from.y) * i / 6);
          await opened.page.waitForFunction(() => document.querySelector('#h5-handle-fan .h5-fan-button[data-fan-button="study"]')?.hasAttribute('data-hover'));
          await send('touchEnd');
          await opened.page.waitForFunction(() => !document.getElementById('h5-handle-fan'), null, { timeout: 4000 });
          await opened.page.locator('#h5-study-bubble').waitFor({ state: 'visible', timeout: 5000 });
          await opened.page.waitForFunction(() => document.getAnimations().every(animation => animation.id !== 'h5-motion:study-in'));
        },
      };
      return tools;
    };
    const WORD_OF = sortedLetters => Object.values(WORDS).find(item => sorted(item) === sortedLetters);
    const sayTexts = list => list.map(item => item.text);

    // 1. This device can read: the speaker is there from the first moment, the word reads 3 times with a pause, and each interaction stops it.
    {
      const t = await studyPage();
      assert.equal(t.learn.statusCalls + t.learn.speech.length, 0, 'nothing of the speech is asked at a page load');
      await t.open();
      await t.speaker.waitFor({ state: 'visible' });
      assert.equal(await t.speaker.isDisabled(), false, 'the speaker works from the first moment, before any letter');
      assert.match(await t.speaker.getAttribute('aria-label'), /^(Hear it|Playing [123] of 3)$/, 'named Hear it, or Playing 1 of 3 while the word reads by itself');
      const r = await t.speaker.boundingBox();
      assert.ok(r.width >= 43.5 && r.height >= 43.5, `the speaker is at least 44 px (${r.width} x ${r.height})`);
      const first = WORD_OF(await t.word());
      await waitFor(async () => (await t.spoken()).length === 3, 'the word is read 3 times when it appears');
      let said = await t.spoken();
      assert.deepEqual(sayTexts(said), [first, first, first], 'the word, 3 times');
      assert.ok(said[1].at - said[0].at >= 1000 && said[2].at - said[1].at >= 1000, `a pause of about a second between the readings (${Math.round(said[1].at - said[0].at)}, ${Math.round(said[2].at - said[1].at)} ms)`);
      await t.page.waitForTimeout(1400);
      assert.equal((await t.spoken()).length, 3, 'no fourth reading');
      assert.equal(t.learn.statusCalls + t.learn.speech.length, 0, 'a device that can read never asks the server');
      await t.shot('speaker-from-start');
      // A tap on the speaker reads 3 times; a tap while it reads stops it.
      await t.speaker.tap();
      await waitFor(async () => (await t.speaker.getAttribute('aria-label')) === 'Playing 1 of 3', 'Playing 1 of 3 while it reads');
      assert.equal(await t.speaker.getAttribute('data-playing'), 'true');
      await t.speaker.tap();
      await waitFor(async () => (await t.speaker.getAttribute('aria-label')) === 'Hear it', 'a tap while it reads stops it');
      const stopped = (await t.spoken()).length;
      await t.page.waitForTimeout(1300);
      assert.equal((await t.spoken()).length, stopped, 'nothing more after the stop');
      // A tile stops the reading at once.
      await t.speaker.tap();
      await waitFor(async () => (await t.spoken()).length === stopped + 1, 'the first reading');
      await t.page.locator('#h5-study-tiles button[data-tile]').first().tap();
      assert.equal(await t.speaker.getAttribute('aria-label'), 'Hear it', 'a tile tap stops the reading at once');
      await t.page.waitForTimeout(1300);
      assert.equal((await t.spoken()).length, stopped + 1, 'no reading after the tile');
      // The hint stops it too.
      await t.speaker.tap();
      await waitFor(async () => (await t.spoken()).length === stopped + 2, 'a reading');
      await t.page.locator('#h5-study-hint').tap();
      await t.page.waitForTimeout(1300);
      assert.equal((await t.spoken()).length, stopped + 2, 'the hint stops the reading');
      // "I don't know": the answer waits for the tap. The counter still says 1 / 5 and its dot has its result; the button looks off (grey, not blue); the speaker works.
      await t.speaker.tap();
      await waitFor(async () => (await t.spoken()).length === stopped + 3, 'a reading');
      await t.page.locator('#h5-study-idk').tap();
      await t.page.locator('#h5-study-next-word').waitFor({ state: 'visible' });
      assert.equal(await t.speaker.getAttribute('aria-label'), 'Hear it', "\"I don't know\" stops the reading");
      assert.equal(await t.page.locator('#h5-study-counter').innerText(), '1 / 5', 'the counter still shows the word on the screen');
      assert.deepEqual(await t.page.evaluate(() => [...document.querySelectorAll('.h5-study-dots i')].map(el => el.dataset.dot)), ['again', 'pending', 'pending', 'pending', 'pending'], 'its dot has its result, the next is not current yet');
      await t.page.waitForTimeout(1200);
      assert.equal(await t.page.locator('#h5-study-counter').innerText(), '1 / 5', 'nothing moves it');
      const grey = await t.page.locator('#h5-study-idk').evaluate(el => { const [r, g, b] = getComputedStyle(el).color.match(/[\d.]+/g).map(Number); return { r, g, b }; });
      assert.ok(Math.abs(grey.r - grey.b) < 30 && Math.abs(grey.g - grey.b) < 30, `the disabled button is grey, not blue (${JSON.stringify(grey)})`);
      await t.shot('revealed-counter');
      const before = (await t.spoken()).length;
      await t.page.locator('#h5-study-next-word').tap();
      await waitFor(async () => (await t.spoken()).length === before + 1, 'the next word reads when it appears');
      assert.equal(await t.page.locator('#h5-study-counter').innerText(), '2 / 5');
      assert.equal((await t.spoken()).at(-1).text, WORD_OF(await t.word()), 'the new word, not the old one');
      assert.deepEqual(await t.page.evaluate(() => [...document.querySelectorAll('.h5-study-dots i')].map(el => el.dataset.dot)), ['again', 'current', 'pending', 'pending', 'pending']);
      // Closing stops the reading; the bubble opened again at the same unfinished word reads it again.
      const open = (await t.spoken()).length;
      await t.page.locator('#h5-study-close').tap();
      await t.page.waitForTimeout(1300);
      assert.equal((await t.spoken()).length, open, 'closing stops the reading');
      assert.deepEqual(t.errors, [], `no page errors: ${t.errors.join(' | ')}`);
      await t.context.close();
    }

    // 1b. The Learn setting study_autoread off: nothing by itself, the speaker still reads.
    {
      const t = await studyPage({ autoread: false });
      await t.open();
      await t.speaker.waitFor({ state: 'visible' });
      await t.page.waitForTimeout(1500);
      assert.equal((await t.spoken()).length, 0, 'nothing is read by itself');
      await t.speaker.tap();
      await waitFor(async () => (await t.spoken()).length === 3, 'the speaker reads 3 times');
      await t.context.close();
    }

    // 2. A browser that refuses the automatic reading: "Tap to play" on the speaker, and the tap reads.
    {
      const t = await studyPage();
      await t.page.evaluate(() => { window.__refuse = true; });
      await t.open();
      await waitFor(async () => (await t.speaker.innerText()).trim() === 'Tap to play', 'Tap to play on the speaker');
      assert.equal((await t.spoken()).length, 1, 'the automatic reading was tried once');
      await t.shot('tap-to-play');
      await t.page.evaluate(() => { window.__refuse = false; });
      await t.speaker.tap();
      await waitFor(async () => (await t.spoken()).length === 4, 'the tap reads 3 times');
      assert.equal(await t.page.locator('#h5-study-speak').innerText(), '', 'the button is the speaker again');
      await t.context.close();
    }

    // 3. No speechSynthesis (the Android app's WebView) and the server's Bailian voice is ready: the server voice reads for this device, the setting is untouched, and the
    //    server is asked once, at the first reading, never at the page load.
    {
      const t = await studyPage({}, { speech: 'none' });
      assert.equal(t.learn.statusCalls, 0, 'a page load asks nothing');
      await t.open();
      await t.speaker.waitFor({ state: 'visible' });
      await waitFor(async () => (await t.played()).length >= 1, 'the server audio plays', 6000);
      await waitFor(async () => (await t.played()).length === 3, 'the word reads 3 times with the server voice');
      const plays = await t.played();
      assert.ok(plays[1].at - plays[0].at >= 1000 && plays[2].at - plays[1].at >= 1000, 'with the pause between the readings');
      assert.equal(plays[0].src, plays[1].src, 'the same audio, fetched once');
      assert.equal(t.learn.statusCalls, 1, 'one status request');
      assert.equal(t.learn.speech.length, 1, 'one audio request');
      const asked = new URLSearchParams(t.learn.speech[0]);
      assert.deepEqual([asked.get('text'), asked.get('engine'), asked.get('voice'), asked.get('region')], [WORD_OF(await t.word()), 'bailian', 'Cindy_v3.1', 'beijing'], 'the default voice and region (the person had saved none)');
      assert.deepEqual(t.learn.puts, [], 'the shared setting voice_engine is not changed');
      assert.equal(await t.speaker.isDisabled(), false);
      await t.shot('speaker-server-voice');
      // A tile stops it: tap the speaker, then a tile after the first reading.
      await t.page.waitForTimeout(1400);
      const count = (await t.played()).length;
      await t.speaker.tap();
      await waitFor(async () => (await t.played()).length === count + 1, 'a reading');
      await t.page.locator('#h5-study-tiles button[data-tile]').first().tap();
      await t.page.waitForTimeout(1400);
      assert.equal((await t.played()).length, count + 1, 'a tile stops the server voice too');
      assert.equal(t.learn.statusCalls, 1, 'still one status request');
      assert.deepEqual(await t.spoken(), [], 'no device voice');
      assert.deepEqual(t.errors, [], `no page errors: ${t.errors.join(' | ')}`);
      await t.context.close();
    }

    // 4. Nothing can read (no device voice, the server has no key): the speaker is disabled with its reason, one line says so the first time, nothing reads by itself.
    {
      const t = await studyPage({ speechStatus: NO_KEY }, { speech: 'none' });
      await t.open();
      await t.speaker.waitFor({ state: 'visible' });
      const reason = 'This device cannot read aloud, and the Bailian key is missing or wrong. Check it in Settings.';
      await waitFor(async () => (await t.speaker.getAttribute('aria-label')) === reason, 'the reason is the name of the speaker');
      assert.equal(await t.speaker.isDisabled(), true, 'the speaker is disabled');
      assert.equal(await t.speaker.getAttribute('title'), reason);
      assert.equal((await t.page.locator('#h5-study-voice-note').innerText()).trim(), reason, 'a line under the speaker says it the first time');
      const note = await t.page.locator('#h5-study-voice-note').boundingBox();
      const bubbleBox = await t.page.locator('#h5-study-bubble').boundingBox();
      assert.ok(note.x >= bubbleBox.x && note.x + note.width <= bubbleBox.x + bubbleBox.width, 'the line is inside the bubble');
      await t.page.waitForTimeout(1200);
      assert.deepEqual([(await t.played()).length, (await t.spoken()).length, t.learn.statusCalls, t.learn.speech.length], [0, 0, 1, 0], 'nothing read, one status request, no audio asked');
      await t.shot('speaker-disabled');
      // The next word: the speaker keeps its reason, the line is not shown again.
      await t.page.locator('#h5-study-idk').tap();
      await t.page.locator('#h5-study-next-word').tap();
      await t.page.waitForFunction(() => document.getElementById('h5-study-counter')?.textContent === '2 / 5');
      assert.equal(await t.page.locator('#h5-study-voice-note').count(), 0, 'the line shows once');
      assert.equal(await t.speaker.isDisabled(), true);
      assert.equal(await t.speaker.getAttribute('aria-label'), reason);
      assert.equal(t.learn.statusCalls, 1, 'one status request');
      assert.deepEqual(t.errors, [], `no page errors: ${t.errors.join(' | ')}`);
      await t.context.close();
    }

    // 5. The Android app's own text-to-speech (a fake bridge, no speechSynthesis): the word reads 3 times through it, the server is never asked, a tile stops it, the speaker reads again.
    {
      const t = await studyPage({}, { speech: 'none', native: { status: NATIVE_OK } });
      assert.deepEqual([(await t.posted('status')).length, (await t.posted('speak')).length], [0, 0], 'nothing of the speech is asked at a page load');
      await t.open();
      await t.speaker.waitFor({ state: 'visible' });
      await waitFor(async () => (await t.posted('speak')).length === 3, 'the word is read 3 times through the bridge');
      const says = await t.posted('speak');
      assert.ok(says[1].at - says[0].at >= 1000 && says[2].at - says[1].at >= 1000, 'with the pause between the readings');
      const word = WORD_OF(await t.word());
      assert.deepEqual(says.map(item => [item.text, item.lang, item.rate]), [[word, 'en-US', 1], [word, 'en-US', 1], [word, 'en-US', 1]]);
      assert.equal((await t.posted('status')).length, 1, 'the phone is asked once, at the first word');
      assert.deepEqual([t.learn.statusCalls, t.learn.speech.length, (await t.played()).length, (await t.spoken()).length], [0, 0, 0, 0], 'the server and the browser are not used');
      assert.equal(await t.speaker.isDisabled(), false);
      await t.page.waitForTimeout(1400);
      assert.equal((await t.posted('speak')).length, 3, 'no fourth reading');
      await t.shot('speaker-native-voice');
      // A tap on the speaker reads; a tile stops it ({type:'stop'}); the speaker reads again.
      await t.speaker.tap();
      await waitFor(async () => (await t.posted('speak')).length === 4, 'the speaker reads');
      await t.page.locator('#h5-study-tiles button[data-tile]').first().tap();
      await waitFor(async () => (await t.posted('stop')).length >= 1, 'a tile sends stop');
      await t.page.waitForTimeout(1400);
      assert.equal((await t.posted('speak')).length, 4, 'no reading after the tile');
      assert.equal(await t.speaker.getAttribute('aria-label'), 'Hear it');
      await t.speaker.tap();
      await waitFor(async () => (await t.posted('speak')).length === 5, 'the speaker reads again');
      assert.equal((await t.posted('status')).length, 1, 'still one status question');
      assert.deepEqual(t.errors, [], `no page errors: ${t.errors.join(' | ')}`);
      await t.context.close();
    }

    // 6. A phone with no English voice and the server's voice ready: the server voice reads (the bridge is asked once, never to speak).
    {
      const t = await studyPage({}, { speech: 'none', native: { status: NATIVE_NO_ENGLISH } });
      await t.open();
      await t.speaker.waitFor({ state: 'visible' });
      await waitFor(async () => (await t.played()).length === 3, 'the word reads 3 times with the server voice', 8000);
      assert.deepEqual([(await t.posted('status')).length, (await t.posted('speak')).length, t.learn.statusCalls], [1, 0, 1]);
      await t.context.close();
    }

    // 7. A phone with no English voice and no server voice: the speaker is disabled with the phone's reason, the line under it says so once.
    {
      const t = await studyPage({ speechStatus: NO_KEY }, { speech: 'none', native: { status: NATIVE_NO_ENGLISH } });
      await t.open();
      await t.speaker.waitFor({ state: 'visible' });
      const reason = 'This phone has no English voice. Install one in Android settings, Text-to-speech.';
      await waitFor(async () => (await t.speaker.getAttribute('aria-label')) === reason, 'the reason is the name of the speaker');
      assert.equal(await t.speaker.isDisabled(), true);
      assert.equal((await t.page.locator('#h5-study-voice-note').innerText()).trim(), reason);
      await t.page.waitForTimeout(1200);
      assert.deepEqual([(await t.posted('speak')).length, (await t.played()).length], [0, 0], 'nothing reads');
      await t.shot('speaker-native-no-english');
      assert.deepEqual(t.errors, [], `no page errors: ${t.errors.join(' | ')}`);
      await t.context.close();
    }

    assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`);
    await context.close();
    console.log('study bubble browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
