// Spelling inside a sentence in the study bubble (scripts/h5-shell/StudyBubble.jsx, study-sentence.mjs, study-session.mjs; "Spelling inside a sentence" in
// docs/design/study-spelling.md) in real headless Chromium: a 390 x 844 touch context and a 1280 x 800 pointer context, the Learn API mocked, the terminal the page's real xterm with
// a fake socket. A word whose card has a usable sentence shows the sentence with the slots as its gap; the word is written nowhere in the bubble before the answer (its text, the
// names and titles of its parts, the live region); the tiles (touch) and the keys (computer) fill the gap, the right word fills in, the answer is sent as `fill`. A word with no
// sentence (none, the word twice) is spelled alone as before, and sent as `spell`. A long sentence is cut around the gap and everything stays inside the bubble and the free box.
// A long word's slots are never broken across lines. The Learn setting `study_sentence` off is today's look. H5_SHOT_DIR=<dir> saves screenshots.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'https://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR;
const ZH = '\u9650\u6d41'; // a Chinese meaning, escaped: the source has no Chinese characters

const card = (id, en, context = '', extra = {}) => ({ id, kind: 'word', en, zh: `v. ${ZH}`, phonetic: `/p${id}/`, context, context_zh: '', due_at: '2026-01-01T00:00:00.000Z', reps: 1, suspended: false, ...extra });
const LONG = `${Array.from({ length: 30 }, (_, i) => `earlier${i}`).join(' ')} before the token will refresh later ${Array.from({ length: 30 }, (_, i) => `after${i}`).join(' ')}.`;
const deck = () => [
  card(1, 'expire', 'The session cookie will expire in an hour.'),
  card(2, 'cache', ''),
  card(3, 'refresh', LONG),
  card(4, 'token', 'The token is not the token you wanted.'),
  card(5, 'queue', 'Queue the job after the request ends.'),
];
const inside = (outer, b, message) => assert.ok(b.left >= outer.left - 0.5 && b.top >= outer.top - 0.5 && b.right <= outer.right + 0.5 && b.bottom <= outer.bottom + 0.5, `${message}: ${JSON.stringify(b)} in ${JSON.stringify(outer)}`);

async function openPage(browser, learn, { desktop }) {
  const context = await browser.newContext(desktop
    ? { viewport: { width: 1280, height: 800 }, deviceScaleFactor: SHOTS ? 2 : 1, reducedMotion: 'no-preference' }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1, reducedMotion: 'no-preference' });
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
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.resolve(), readText: () => Promise.resolve('') } });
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
    if (url.pathname === '/api/tasks/terminal-activity') return json({ activity: {}, waiting_kind: {} });
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    if (url.pathname === '/api/tasks/1/terminals') return json([{ terminal_id: 'h5-default', title: 'Terminal 1' }]);
    if (url.pathname === '/api/oss/config') return json({ enabled: false });
    if (url.pathname === '/api/system/check-update' || url.pathname === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    if (url.pathname === '/api/learn/settings') return json(learn.settings);
    if (url.pathname === '/api/learn/queue') { learn.queues.push(url.search); return json({ cards: learn.deck.filter(item => !learn.answers.some(answer => answer.id === item.id)).slice(0, Number(url.searchParams.get('limit')) || 20) }); }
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
    box: selector => page.evaluate(selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }, selector),
    free: () => page.evaluate(() => {
      const box = document.getElementById('h5-terminal').getBoundingClientRect();
      const bar = document.getElementById('h5-bottom');
      const vv = window.visualViewport;
      const bottom = Math.min(box.bottom, vv.offsetTop + vv.height, bar ? bar.getBoundingClientRect().top : Infinity);
      return { left: Math.max(box.left, 0), top: Math.max(box.top, 0), right: Math.min(box.right, vv.width), bottom };
    }),
    shot: async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `study-sentence-${name}.png`) }); } },
    steady: () => page.waitForFunction(() => document.getAnimations().every(animation => !animation.id.startsWith('h5-motion:study')), null, { timeout: 5000 }),
    // Every text of the bubble that could say the word: what is shown, the names and titles of its parts, the live region. Returns the ones that match `word`.
    leaks: word => page.evaluate(word => {
      const bubble = document.getElementById('h5-study-bubble');
      const re = new RegExp(word, 'i');
      const texts = [bubble.innerText, bubble.textContent, bubble.getAttribute('aria-label') || ''];
      bubble.querySelectorAll('*').forEach(node => { for (const name of ['aria-label', 'title', 'alt', 'placeholder', 'aria-description', 'aria-valuetext', 'value']) { const value = node.getAttribute(name); if (value) texts.push(value); } });
      bubble.querySelectorAll('[aria-live], [role="status"]').forEach(node => texts.push(node.textContent));
      return texts.filter(text => re.test(text));
    }, word),
    // The word on the screen: the sentence (when there is one), the slots, the state.
    word: () => page.evaluate(() => {
      const slots = document.getElementById('h5-study-slots');
      const sentence = document.getElementById('h5-study-sentence');
      return {
        sentence: sentence ? sentence.textContent : null,
        gapLabel: slots ? slots.getAttribute('aria-label') : '',
        inGap: Boolean(slots && slots.closest('.h5-study-gap')),
        letters: slots ? [...slots.querySelectorAll('.h5-study-slot:not([data-fixed])')].map(node => node.textContent).join('') : '',
        state: slots ? slots.dataset.state : '',
        slotCount: slots ? slots.querySelectorAll('.h5-study-slot:not([data-fixed])').length : 0,
        slotTops: slots ? [...slots.querySelectorAll('.h5-study-slot')].map(node => Math.round(node.getBoundingClientRect().top)) : [],
        cut: Boolean(sentence && sentence.hasAttribute('data-cut')),
        tiles: [...document.querySelectorAll('#h5-study-tiles .h5-study-tile[data-tile]')].map(node => node.textContent),
        meaning: document.getElementById('h5-study-meaning') ? document.getElementById('h5-study-meaning').textContent : '',
        phonetic: document.getElementById('h5-study-phonetic') ? document.getElementById('h5-study-phonetic').textContent : '',
      };
    }),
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
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.locator('#h5-study-meaning').waitFor({ state: 'visible', timeout: 5000 });
    await api.steady();
  };
  // Taps the tiles that spell `text` (touch), one after the other: the first unused tile of each letter.
  api.tapWord = async text => {
    for (const ch of text.toLowerCase()) {
      const index = await page.evaluate(ch => { const node = [...document.querySelectorAll('#h5-study-tiles .h5-study-tile[data-tile]')].find(tile => !tile.disabled && tile.textContent === ch); return node ? node.dataset.tile : null; }, ch);
      assert.notEqual(index, null, `a tile for ${ch}`);
      await page.locator(`#h5-study-tiles .h5-study-tile[data-tile="${index}"]`).tap();
    }
  };
  api.next = async () => {
    await page.waitForFunction(() => !document.getElementById('h5-study-slots') || document.getElementById('h5-study-slots').dataset.state === 'done', null, { timeout: 5000 });
    await page.waitForFunction(count => document.getElementById('h5-study-counter')?.textContent.startsWith(`${count} /`), api.round + 1, { timeout: 5000 });
    api.round += 1;
  };
  api.round = 1;
  return api;
}

const newLearn = (settings = {}) => ({ deck: deck(), answers: [], queues: [], settings: { study_with_handle: true, study_autoread: false, ...settings } });
const waitAnswers = (page, learn, count) => new Promise((resolve, reject) => { const stop = Date.now() + 5000; const tick = () => (learn.answers.length >= count ? resolve() : Date.now() > stop ? reject(new Error(`answers ${learn.answers.length} of ${count}`)) : setTimeout(tick, 30)); tick(); });

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // ═══════════════ A phone: tiles and taps ═══════════════
    {
      const learn = newLearn();
      const s = await session(browser, learn, { desktop: false });
      const { page } = s;
      await s.openByTouch();
      assert.ok(learn.queues.every(search => search === '?mode=spell&limit=15'), 'the same queue as before');
      // Word 1: a sentence. The sentence is shown with the slots as its gap, the meaning and the phonetic as before.
      let word = await s.word();
      assert.equal(word.sentence, 'The session cookie will  in an hour.', 'the sentence around the gap (the slots are empty)');
      assert.equal(word.inGap, true, 'the slots are the gap, in the sentence');
      assert.equal(word.slotCount, 6);
      assert.equal(word.gapLabel, 'Gap with 6 letters', 'the gap is named by its length, not by the word');
      assert.ok(word.meaning.includes(ZH));
      assert.equal(word.phonetic, '/p1/');
      assert.deepEqual(await s.leaks('expire'), [], 'the word is written nowhere before the answer');
      const bubble = await s.box('#h5-study-bubble');
      const free = await s.free();
      inside(free, bubble, 'the bubble is in the free box');
      assert.ok(bubble.width <= 322.5);
      await s.shot('phone-sentence');
      // A wrong tile: a try is used, nothing is filled, the gap stays hidden.
      const wrong = await page.evaluate(() => { const tile = [...document.querySelectorAll('#h5-study-tiles .h5-study-tile[data-tile]')].find(node => node.textContent !== 'e'); return tile.dataset.tile; });
      await page.locator(`#h5-study-tiles .h5-study-tile[data-tile="${wrong}"]`).tap();
      assert.match(await page.locator('#h5-study-wrong').textContent(), /1 of 3 tries/);
      assert.equal((await s.word()).letters, '');
      assert.deepEqual(await s.leaks('expire'), []);
      await s.tapWord('exp');
      assert.equal((await s.word()).letters, 'exp');
      assert.deepEqual(await s.leaks('expire'), [], 'three letters are not the word');
      await s.tapWord('ire');
      word = await s.word();
      assert.equal(word.state, 'done');
      assert.equal(word.letters, 'expire', 'the right word fills the gap');
      assert.equal(word.sentence, 'The session cookie will expire in an hour.', 'the sentence with the word filled in');
      assert.ok((await s.leaks('expire')).length > 0, 'after the answer the word is shown');
      await s.shot('phone-sentence-done');
      await waitAnswers(page, learn, 1);
      assert.equal(learn.answers[0].mode, 'fill', 'a word asked inside its sentence is answered as Fill the gap');
      assert.equal(learn.answers[0].id, 1);
      assert.equal(learn.answers[0].grade, 'hard', 'one wrong tile: hard, as before');
      assert.equal(learn.answers[0].correct, false);
      assert.equal(learn.answers[0].expected, 'expire');
      // Word 2: no sentence: spelled alone as before, in mode spell.
      await s.next();
      word = await s.word();
      assert.equal(word.sentence, null, 'no sentence for a card without a context');
      assert.equal(word.inGap, false);
      assert.equal(word.gapLabel, 'Word with 5 letters');
      assert.equal(await page.locator('#h5-study-sentence').count(), 0);
      await s.shot('phone-alone');
      await s.tapWord('cache');
      await waitAnswers(page, learn, 2);
      assert.equal(learn.answers[1].mode, 'spell');
      assert.equal(learn.answers[1].grade, 'good');
      // Word 3: a long sentence: cut around the gap, everything inside the bubble, the tiles and the close button reachable.
      await s.next();
      word = await s.word();
      assert.equal(word.cut, true, 'a long sentence is cut');
      assert.ok(word.sentence.length <= 112, `the text is at most about 110 characters: ${word.sentence.length}`);
      assert.ok(word.sentence.startsWith('\u2026') && word.sentence.endsWith('\u2026'), 'with an ellipsis at both ends');
      assert.ok(word.sentence.includes('before the token will'), 'the text next to the gap is kept');
      assert.equal(word.inGap, true, 'the gap is always there');
      assert.deepEqual(await s.leaks('refresh'), []);
      const long = await s.box('#h5-study-bubble');
      inside(free, long, 'the long-sentence bubble is in the free box');
      for (const selector of ['#h5-study-close', '#h5-study-hint', '#h5-study-slots', '#h5-study-idk', '#h5-study-tiles', '#h5-study-tiles .h5-study-tile:last-child', '#h5-study-backspace']) inside(long, await s.box(selector), `${selector} is inside the long-sentence bubble`);
      assert.ok(long.height < 520, `the bubble stays short: ${long.height}`);
      await s.shot('phone-long');
      await s.tapWord('refresh');
      word = await s.word();
      assert.equal(word.state, 'done');
      assert.ok(word.sentence.includes('refresh'));
      await waitAnswers(page, learn, 3);
      assert.equal(learn.answers[2].mode, 'fill');
      assert.equal(learn.answers[2].grade, 'good');
      // Word 4: the word twice in its sentence: not usable, spelled alone.
      await s.next();
      word = await s.word();
      assert.equal(word.sentence, null, 'the word twice: no sentence');
      await page.locator('#h5-study-idk').tap();
      await waitAnswers(page, learn, 4);
      assert.deepEqual([learn.answers[3].mode, learn.answers[3].grade, learn.answers[3].expected, learn.answers[3].answer], ['spell', 'again', 'token', '']);
      await page.locator('#h5-study-next-word').tap();
      // Word 5: a sentence that starts with the word: the capital of the sentence is kept once the word is filled in; "I don't know" shows the answer in the gap.
      word = await s.word();
      assert.equal(word.sentence, ' the job after the request ends.', 'the gap at the start of the sentence');
      await page.locator('#h5-study-idk').tap();
      word = await s.word();
      assert.equal(word.state, 'revealed');
      assert.equal(word.letters, 'Queue', 'the answer fills the gap as the sentence writes it');
      await waitAnswers(page, learn, 5);
      assert.deepEqual([learn.answers[4].mode, learn.answers[4].grade, learn.answers[4].expected, learn.answers[4].answer], ['fill', 'again', 'Queue', '']);
      await s.shot('phone-revealed');
      assert.deepEqual(s.errors, []);
      await s.context.close();
    }

    // ═══════════════ A long word: the slots stay together on one line of the sentence ═══════════════
    {
      const learn = newLearn();
      learn.deck = [card(1, 'infrastructure', 'Our team maintains the infrastructure for every service.'), card(2, 'organization', 'A small organization, "the organization" wins.')];
      const s = await session(browser, learn, { desktop: false });
      const { page } = s;
      await s.openByTouch();
      let word = await s.word();
      assert.equal(word.slotCount, 14);
      assert.equal(new Set(word.slotTops).size, 1, `a 14-letter gap is one row, never broken: ${word.slotTops}`);
      inside(await s.free(), await s.box('#h5-study-bubble'), 'inside the free box');
      const gap = await s.box('.h5-study-gap');
      inside(await s.box('#h5-study-bubble'), gap, 'the gap is inside the bubble');
      await s.shot('phone-14-letters');
      await s.tapWord('infrastructure');
      assert.equal((await s.word()).state, 'done');
      await s.next();
      word = await s.word();
      assert.equal(word.sentence, null, 'the word twice: no sentence');
      await s.context.close();
    }

    // ═══════════════ A computer: the keys fill the gap ═══════════════
    {
      const learn = newLearn();
      const s = await session(browser, learn, { desktop: true });
      const { page } = s;
      await s.openByMouse();
      let word = await s.word();
      assert.equal(word.inGap, true);
      assert.ok(word.sentence.startsWith('The session cookie will') && word.sentence.endsWith('in an hour.'), 'the sentence is shown');
      assert.deepEqual(await s.leaks('expire'), []);
      const typedBefore = await page.evaluate(() => window.sockets.at(-1).sent.join(''));
      await page.keyboard.press('e');
      await page.keyboard.press('x');
      await page.keyboard.press('p');
      assert.equal((await s.word()).letters, 'exp');
      assert.deepEqual(await s.leaks('expire'), []);
      await page.keyboard.press('Backspace');
      assert.equal((await s.word()).letters, 'ex');
      await page.keyboard.press('p');
      for (const key of 'ire') await page.keyboard.press(key);
      word = await s.word();
      assert.equal(word.state, 'done');
      assert.equal(word.sentence, 'The session cookie will expire in an hour.');
      assert.equal(await page.evaluate(() => window.sockets.at(-1).sent.join('')), typedBefore, 'no key went to the terminal');
      await s.shot('desktop-done');
      await waitAnswers(page, learn, 1);
      assert.deepEqual([learn.answers[0].mode, learn.answers[0].grade, learn.answers[0].correct], ['fill', 'good', true]);
      await s.next();
      assert.equal((await s.word()).sentence, null);
      for (const key of 'cache') await page.keyboard.press(key);
      await waitAnswers(page, learn, 2);
      assert.equal(learn.answers[1].mode, 'spell');
      await s.next();
      // The long sentence on a computer: inside the bubble and the free box.
      const longBubble = await s.box('#h5-study-bubble');
      inside(await s.free(), longBubble, 'inside the free box');
      for (const selector of ['#h5-study-close', '#h5-study-tiles', '#h5-study-slots']) inside(longBubble, await s.box(selector), selector);
      await s.shot('desktop-long');
      // The hint: a letter in the gap, the word still not written.
      await page.locator('#h5-study-hint').click();
      word = await s.word();
      assert.equal(word.letters, 'r');
      assert.deepEqual(await s.leaks('refresh'), []);
      assert.equal(await page.evaluate(() => document.getElementById('h5-study-hint').getAttribute('aria-label')), 'Hint');
      assert.deepEqual(s.errors, []);
      await s.context.close();
    }

    // ═══════════════ The setting off: today's look ═══════════════
    {
      const learn = newLearn({ study_sentence: false });
      const s = await session(browser, learn, { desktop: false });
      const { page } = s;
      await s.openByTouch();
      const word = await s.word();
      assert.equal(word.sentence, null, 'the sentence is not shown');
      assert.equal(await page.locator('#h5-study-sentence').count(), 0);
      assert.equal(word.gapLabel, 'Word with 6 letters');
      await s.tapWord('expire');
      await waitAnswers(page, learn, 1);
      assert.equal(learn.answers[0].mode, 'spell', 'the plain spelling mode');
      await s.shot('phone-setting-off');
      assert.deepEqual(s.errors, []);
      await s.context.close();
    }

    // ═══════════════ An older engine: no `context` in its cards ═══════════════
    {
      const learn = newLearn();
      learn.deck = deck().map(item => { const { context, context_zh, ...rest } = item; return rest; });
      const s = await session(browser, learn, { desktop: false });
      await s.openByTouch();
      assert.equal((await s.word()).sentence, null, 'no sentence: spelled alone, nothing blocked');
      await s.tapWord('expire');
      await waitAnswers(s.page, learn, 1);
      assert.equal(learn.answers[0].mode, 'spell');
      assert.deepEqual(s.errors, []);
      await s.context.close();
    }
    console.log('study sentence browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
