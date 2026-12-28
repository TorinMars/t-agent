// Reading help of a Claude reply ("Reading help" in docs/design/claude-chat-page.md) in real headless Chromium: a stand-in engine with the `/chat`
// routes of test-support/claude-chat-fixtures.js and the real Learn routes over an in-memory database with a stand-in model; the translator's two
// routes are stand-ins. No model is called.
// - on, the marks in every answer row of the turn, nothing moves; a marked word and its popover above it; the sentence; a word that is not marked;
//   Escape and a tap outside; code and links open nothing; the whole translation; off and on again without a request;
// - in touch input mode a tap on a word of an older answer opens no menu, a tap elsewhere does;
// - a failure of marking with Retry, and no translator set up;
// - a long reply: its pieces are marked one by one, a failed piece keeps the others' marks, Retry asks only for it.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-reading-browser-'));
delete process.env.TAGENT_HOME;
const { chromium } = require('playwright');
const express = require('express');
const Database = require('better-sqlite3');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const { createLearn } = require('../services/learn');
const { createLearnPick } = require('../services/learn-pick');
const { createLearnRouter } = require('../routes/learn');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/home/t/tasks/self';

const S = {
  fails: 'I found why the nightly sync fails intermittently.',
  upload: 'The upload job retries as soon as a request is rejected, so it quickly exceeded the rate limit of the storage service.',
  retry: 'The first retry now waits 2 seconds, and each **subsequent** one waits twice as long.',
  delay: 'A small random delay is added to mitigate bursts from several machines.',
  gone: "It would be premature to say the problem is gone, so I will verify the logs after tonight's run.",
};
const FIRST = `${S.fails} ${S.upload}\n\nI changed the job so that it waits longer after each failed attempt:\n\n- ${S.retry}\n- ${S.delay}\n\n\`\`\`js\nconst delay = 2000 * 2 ** attempt;\nawait sleep(delay + Math.random() * 500);\n\`\`\``;
const SECOND = `All 38 tests pass. ${S.gone} Nothing is committed yet. See \`sync.log\` and [the docs](https://example.com/docs).`;
const OLDER = 'Yes. It failed at 02:14 with error 429. The two nights before that were fine.';
const MARKS = [
  ['intermittently', S.fails, '\u65f6\u4e0d\u65f6\u5730'], ['exceeded', S.upload, '\u8d85\u8fc7\u4e86'], ['subsequent', S.retry, '\u968f\u540e\u7684'],
  ['mitigate', S.delay, '\u7f13\u548c'], ['premature', S.gone, '\u8fc7\u65e9\u7684'], ['verify', S.gone, '\u6838\u5b9e'],
];
const ZH = '\u6211\u67e5\u5230\u4e86\u591c\u95f4\u540c\u6b65\u4e3a\u4ec0\u4e48\u65f6\u4e0d\u65f6\u5931\u8d25\u3002';

function history() {
  const entry = (n, type, message) => ({ uuid: `00000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`, type, message, parent_tool_use_id: null, timestamp: new Date(Date.now() - 600000 + n * 1000).toISOString() });
  const answer = (n, value) => entry(n, 'assistant', { id: `msg_r${n}`, role: 'assistant', content: [fx.text(value)] });
  return [
    entry(1, 'user', { role: 'user', content: 'Did the nightly sync fail again?' }),
    answer(2, OLDER),
    entry(3, 'user', { role: 'user', content: 'Find the cause and fix it.' }),
    answer(4, FIRST),
    entry(5, 'assistant', { id: 'msg_r5', role: 'assistant', content: [fx.toolUse('toolu_r1', 'Bash', { command: 'npm test' })] }),
    entry(6, 'user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_r1', content: 'ok' }] }),
    answer(7, SECOND),
  ];
}

// `second`: a second chat session, to leave the first one and open it again.
function createEngine(entries = history(), { second = false } = {}) {
  const chat = fx.createChatStub({ history: entries, info: { ...fx.INFO, cwd: CWD }, pageSize: 100 });
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8'));
  const state = { mark: 'ok', marked: [], words: [], sentences: [], whole: 0, hold: null };
  const learn = createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '' });
  const pick = createLearnPick({
    db, learn, linked: null, readingCacheMs: 0, isConfigured: () => state.mark !== 'setup', owner: () => 'me', log: { warn() {}, info() {} },
    lookupPhonetic: word => (word === 'intermittently' ? '/\u02cc\u026ant\u0259r\u02c8m\u026at\u0259ntli/' : ''),
    chat: async (owner, system, user) => {
      const { sentences } = JSON.parse(user);
      const text = sentences.map(item => item.text).join(' ');
      state.marked.push(text);
      if (state.mark === 'setup') throw Object.assign(new Error('Translation service not configured yet'), { statusCode: 409 });
      if (state.mark === 'fail') throw Object.assign(new Error('The model is busy; try again'), { statusCode: 502 });
      await new Promise(resolve => setTimeout(resolve, 200));
      if (state.hold && text.includes('Second part')) await state.hold();
      return JSON.stringify({ words: MARKS.flatMap(([word, sentence, zh]) => {
        const found = sentences.find(item => sentence.includes(item.text.replace(/^[^A-Za-z]+/, '')) && item.text.includes(word));
        return found ? [{ n: found.n, word, zh }] : [];
      }) });
    },
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.post('/api/translate/word', (req, res) => {
    state.words.push(req.body);
    setTimeout(() => res.json({ word: req.body.word, base: 'burst', phonetic: '/b\u025c\u02d0rsts/', pos: 'n.', meaning: '\u7a81\u53d1\u7684\u4e00\u6279\u8bf7\u6c42' }), 150);
  });
  app.post('/api/translate/zh-lines', (req, res) => {
    state.whole += 1;
    setTimeout(() => res.json({ blocks: [{ kind: 'paragraph', sentences: [{ en: S.fails, zh: ZH, pair: true }] }], translated: true }), 100);
  });
  app.post('/api/translate/zh', (req, res) => {
    const single = !req.body.text.includes('\n');
    if (single) state.sentences.push(req.body.text); else state.whole += 1;
    setTimeout(() => res.json({ text: single ? ZH : `${ZH}\n\n- ${ZH}`, translated: true }), 100);
  });
  app.use('/api/learn', createLearnRouter({
    service: learn, pick, analysis: null, main: null, sync: null, clientOrigin: (req, res, next) => next(),
    requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); },
  }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: CWD }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  const session = (id, title) => ({ terminal_id: id, title, agent: 'claude', ui: 'chat', session_id: `sess-${id}`, work_dir: CWD });
  app.get('/api/tasks/1/terminals', (req, res) => res.json([session('t1', 'Chat one'), ...(second ? [session('t2', 'Chat two')] : [])]));
  if (second) fx.createChatStub({ history: history(), info: { ...fx.INFO, cwd: CWD }, pageSize: 100 }).mount(app, '/api/tasks/1/terminals/t2/chat', express);
  app.get('/api/tasks/1/files/git/status', (req, res) => res.json({ files: [], branch: 'main', truncated: false }));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, state, db, chat };
}

async function openChat(browser, base, wide, extra = {}) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 }, ...(SHOTS ? { deviceScaleFactor: 2 } : {}), ...extra }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}), ...extra });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (extra.locale === 'zh-CN') await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  await page.goto(`${base}/h5`);
  const shown = page.locator('#h5-terminal .h5-chat-answer').first();
  await page.waitForTimeout(300);
  if (!(await shown.isVisible())) {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main');
    const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
    await task.waitFor(WAIT);
    if (!wide) await settled(page);
    if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
    await row.or(shown).first().waitFor(WAIT);
    if (!(await shown.isVisible())) await (wide ? row.click() : row.tap());
  }
  await shown.waitFor(WAIT);
  await settled(page);
  return { context, page, errors, wide };
}
const press = (t, locator) => (t.wide ? locator.click() : locator.tap());
const shot = async (t, name) => { if (SHOTS) { await settled(t.page); await t.page.screenshot({ path: path.join(SHOTS, `${name}-${t.wide ? 'computer' : 'phone'}.png`) }); } };
const answer = (page, needle) => page.locator('.h5-chat-answer', { hasText: needle });

// The box of a word in an answer's own text, brought into view first.
async function wordBox(page, needle, word) {
  return page.evaluate(([needle, word]) => {
    const box = [...document.querySelectorAll('.h5-chat-answer-text')].find(node => node.textContent.includes(needle));
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(word);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      const scroller = document.querySelector('.h5-chat-scroll');
      const rect = range.getBoundingClientRect();
      if (rect.top < scroller.getBoundingClientRect().top + 250 || rect.bottom > scroller.getBoundingClientRect().bottom - 20) scroller.scrollTop += rect.top - scroller.getBoundingClientRect().top - 320;
      const now = range.getBoundingClientRect();
      return { x: now.x, y: now.y, width: now.width, height: now.height };
    }
    throw new Error(`no ${word}`);
  }, [needle, word]);
}
async function tapWord(t, needle, word) {
  const box = await wordBox(t.page, needle, word);
  await t.page.waitForTimeout(100);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (t.wide) await t.page.mouse.click(x, y); else await t.page.touchscreen.tap(x, y);
  return box;
}
const textBoxes = page => page.locator('.h5-chat-answer-text').evaluateAll(nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return [box.width, box.height]; }));

async function flow(browser, base, engine, wide) {
  const t = await openChat(browser, base, wide);
  const { page } = t;
  const state = engine.state;
  engine.db.prepare('DELETE FROM learn_cards').run();
  Object.assign(state, { mark: 'ok', marked: [], words: [], sentences: [], whole: 0 });
  const foot = page.locator('.h5-chat-foot');
  assert.equal(await foot.locator('.h5-chat-translate').count(), 1, 'the whole translation is offered without reading help');
  const before = await textBoxes(page);
  await shot(t, 'off');
  await press(t, foot.locator('.h5-chat-help'));
  await page.locator('.h5-chat-help-line', { hasText: 'Marking words' }).waitFor(WAIT);
  await page.locator('.h5-chat-help-line', { hasText: 'Tap a word you do not know \u00b7 B1 \u00b7 6 marked' }).waitFor(WAIT);
  await page.waitForFunction(() => document.querySelectorAll('.h5-chat-mark-dotted').length >= 6, null, WAIT);
  assert.deepEqual(await textBoxes(page), before, 'nothing moves');
  assert.equal(state.marked.length, 1);
  assert.ok(!state.marked[0].includes('const delay'), 'code blocks are not sent');
  assert.ok((await answer(page, 'nightly sync fails').locator('.h5-chat-mark-dotted').count()) >= 4);
  assert.ok((await answer(page, 'All 38 tests').locator('.h5-chat-mark-dotted').count()) >= 2, 'every answer row of the turn');
  assert.equal(await foot.locator('.h5-chat-help').getAttribute('aria-pressed'), 'true');
  assert.equal(await foot.locator('.h5-chat-translate').count(), 1);
  for (const [name, label] of [['help', 'Reading help'], ['translate', 'Whole translation']]) {
    const button = foot.locator(`.h5-chat-${name}`);
    assert.deepEqual([await button.getAttribute('aria-label'), await button.getAttribute('title'), (await button.textContent()).trim()], [label, label, ''], 'an icon button');
  }
  await shot(t, 'marks');

  const word = await tapWord(t, 'nightly sync fails', 'intermittently');
  const pop = page.locator('.h5-chat-word');
  await pop.waitFor(WAIT);
  await page.locator('.h5-chat-word-kept').waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-word-meaning').textContent(), '\u65f6\u4e0d\u65f6\u5730');
  assert.match(await pop.textContent(), /intermittently.*\/.*ntli\//);
  assert.equal(state.words.length, 0, 'a marked word asks nothing');
  let box = await pop.boundingBox();
  assert.ok(box.y + box.height <= word.y - 6, `above the word: ${box.y + box.height} ${word.y}`);
  assert.ok(box.x >= 7.5 && box.x + box.width <= (wide ? 1440 : 390) - 7.5 && box.width <= 300.5);
  assert.equal(engine.db.prepare("SELECT COUNT(*) FROM learn_cards WHERE source = 'lookup' AND kind = 'word'").pluck().get(), 1);
  await page.locator('.h5-chat-help-saved', { hasText: '1 word saved to Learn' }).waitFor(WAIT);
  await page.locator('.h5-chat-mark-current').first().waitFor(WAIT);
  await shot(t, 'word');
  await press(t, page.locator('.h5-chat-word-sentence'));
  await page.locator('.h5-chat-word-zh', { hasText: ZH }).waitFor(WAIT);
  assert.deepEqual(state.sentences, [S.fails]);
  await page.locator('.h5-chat-mark-sentence').first().waitFor(WAIT);
  box = await pop.boundingBox();
  const lines = await page.locator('.h5-chat-mark-sentence').evaluateAll(nodes => ({ top: Math.min(...nodes.map(node => node.getBoundingClientRect().top)), bottom: Math.max(...nodes.map(node => node.getBoundingClientRect().bottom)) }));
  assert.ok(box.y + box.height <= lines.top + 1 || box.y >= lines.bottom - 1, `clear of the whole sentence ${JSON.stringify([box, lines])}`);
  await shot(t, 'sentence');

  // Outside closes: Escape with a keyboard, a tap elsewhere to touch.
  if (wide) await page.keyboard.press('Escape');
  else await page.locator('.h5-chat-bubble').last().tap();
  await pop.waitFor({ state: 'detached', ...WAIT });
  if (!wide) { await page.keyboard.press('Escape'); await page.locator('.h5-chat-pop').waitFor({ state: 'detached', ...WAIT }); }

  // A word that is not marked.
  await tapWord(t, 'nightly sync fails', 'bursts');
  await page.locator('.h5-chat-word-wait').waitFor(WAIT);
  await page.locator('.h5-chat-word-kept').waitFor(WAIT);
  assert.deepEqual(state.words, [{ word: 'bursts', context: 'A small random delay is added to mitigate bursts from several machines.' }]);
  assert.match(await pop.textContent(), /Base form: burst/);
  await page.locator('.h5-chat-help-saved', { hasText: '2 words saved to Learn' }).waitFor(WAIT);
  await page.waitForFunction(() => document.querySelectorAll('.h5-chat-mark-solid').length === 2, null, WAIT);
  // A tap on another word moves the popover (one that it does not lie over).
  await tapWord(t, 'All 38 tests', 'Nothing');
  await page.locator('.h5-chat-word[aria-label="Nothing"]').waitFor(WAIT);
  assert.equal(await pop.count(), 1);
  if (wide) await page.keyboard.press('Escape'); else await page.locator('#h5-translate').tap({ position: { x: 4, y: 4 } });
  await pop.waitFor({ state: 'detached', ...WAIT });

  // Code and links are not words.
  await tapWord(t, 'All 38 tests', 'sync.log');
  await page.waitForTimeout(250);
  assert.equal(await pop.count(), 0);

  await press(t, foot.locator('.h5-chat-translate'));
  await page.locator('.h5-chat-translation', { hasText: ZH }).waitFor(WAIT);
  assert.equal(await foot.locator('.h5-chat-translate').getAttribute('aria-pressed'), 'true');
  assert.equal(await foot.locator('.h5-chat-translate').getAttribute('aria-label'), 'Whole translation');
  await page.locator('.h5-chat-translation').scrollIntoViewIfNeeded();
  await shot(t, 'whole');
  const wholeAsked = state.whole + state.sentences.length;
  await press(t, foot.locator('.h5-chat-help'));
  await page.locator('.h5-chat-help-line').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await page.locator('.h5-chat-marks, .h5-chat-word').count(), 0);
  assert.equal(await page.locator('.h5-chat-translation').count(), 1, 'the translation stays when the help goes off');
  assert.equal(await foot.locator('.h5-chat-translate').getAttribute('aria-pressed'), 'true');
  await press(t, foot.locator('.h5-chat-help'));
  await page.locator('.h5-chat-help-saved').waitFor(WAIT);
  await page.locator('.h5-chat-mark-dotted').first().waitFor(WAIT);
  assert.equal(state.marked.length, 1, 'kept, not asked again');
  await press(t, foot.locator('.h5-chat-translate'));
  await page.locator('.h5-chat-translation').waitFor({ state: 'detached', ...WAIT });
  await press(t, foot.locator('.h5-chat-translate'));
  await page.locator('.h5-chat-translation').waitFor(WAIT);
  assert.equal(state.whole + state.sentences.length, wholeAsked);
  await press(t, foot.locator('.h5-chat-help'));

  // An older answer.
  const older = answer(page, 'It failed at 02:14');
  if (wide) { await older.hover(); await older.locator('.h5-chat-float .h5-chat-help').click(); }
  else {
    await older.tap({ position: { x: 4, y: 4 } });
    await page.locator('.h5-chat-pop-help').tap();
  }
  await older.locator('.h5-chat-help-line', { hasText: 'No words above your level (B1)' }).waitFor(WAIT);
  await tapWord(t, 'It failed at 02:14', 'nights');
  await page.locator('.h5-chat-word[aria-label="nights"]').waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-pop').count(), 0, 'a tap on a word opens no menu');
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached', ...WAIT });
  if (!wide) {
    await older.locator('.h5-chat-help-line').tap({ position: { x: 340, y: 10 } });
    await page.locator('.h5-chat-pop-help', { hasText: 'Hide reading help' }).waitFor(WAIT);
    await page.locator('.h5-chat-pop-translate').waitFor(WAIT);
    await page.keyboard.press('Escape');
    await page.locator('.h5-chat-pop').waitFor({ state: 'detached', ...WAIT });
  }

  // Open Learn.
  await press(t, foot.locator('.h5-chat-help'));
  await press(t, page.locator('.h5-chat-help-learn').last());
  await page.locator('#h5-learn').waitFor(WAIT);
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

async function failures(browser, base, engine) {
  for (const wide of [false, true]) {
    Object.assign(engine.state, { mark: 'fail', marked: [], words: [] });
    const t = await openChat(browser, base, wide);
    const foot = t.page.locator('.h5-chat-foot');
    await press(t, foot.locator('.h5-chat-help'));
    await t.page.locator('.h5-chat-help-failed', { hasText: 'The model is busy' }).waitFor(WAIT);
    await shot(t, 'failed');
    // The help stays on: a word can still be tapped.
    await tapWord(t, 'nightly sync fails', 'storage');
    await t.page.locator('.h5-chat-word-meaning').waitFor(WAIT);
    await t.page.keyboard.press('Escape');
    engine.state.mark = 'ok';
    await press(t, t.page.locator('.h5-chat-help-retry'));
    await t.page.locator('.h5-chat-mark-dotted').first().waitFor(WAIT);
    await press(t, foot.locator('.h5-chat-help'));
    await t.context.close();
    engine.state.mark = 'setup';
    const u = await openChat(browser, base, wide);
    await press(u, u.page.locator('.h5-chat-foot .h5-chat-help'));
    await u.page.locator('.h5-chat-help-setup', { hasText: 'Translation service not configured yet' }).waitFor(WAIT);
    assert.equal(await u.page.locator('.h5-chat-help-settings').count(), 1);
    await shot(u, 'setup');
    assert.deepEqual(u.errors, []);
    await u.context.close();
  }
}

// A reply of two pieces: the marks of the first are drawn while the second is on its way.
async function pieces(browser) {
  const filler = 'The job runs again every night at the usual time. '.repeat(24).trim();
  const long = history().slice(0, 4);
  long[3] = { ...long[3], message: { ...long[3].message, content: [fx.text(`${S.fails} ${filler}\n\nSecond part. ${S.delay} ${filler}`)] } };
  const engine = createEngine(long);
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    let fail;
    engine.state.hold = () => new Promise((resolve, reject) => { fail = () => reject(Object.assign(new Error('The model is busy; try again'), { statusCode: 502 })); });
    const t = await openChat(browser, `http://127.0.0.1:${server.address().port}`, true);
    await press(t, t.page.locator('.h5-chat-foot .h5-chat-help'));
    const marks = t.page.locator('.h5-chat-mark-dotted');
    await marks.first().waitFor(WAIT);
    assert.equal(await marks.count(), 1, 'the first piece is drawn');
    assert.equal(await t.page.locator('.h5-chat-help-line', { hasText: 'Marking words' }).count(), 1, 'the second is on its way');
    assert.equal(engine.state.marked.length, 2);
    fail();
    await t.page.locator('.h5-chat-help-failed', { hasText: 'The model is busy' }).waitFor(WAIT);
    assert.equal(await marks.count(), 1, 'the marks of the other piece stay');
    engine.state.hold = null;
    await press(t, t.page.locator('.h5-chat-help-retry'));
    await t.page.locator('.h5-chat-help-line', { hasText: '2 marked' }).waitFor(WAIT);
    await t.page.waitForFunction(() => document.querySelectorAll('.h5-chat-mark-dotted').length === 2, null, WAIT);
    assert.equal(engine.state.marked.length, 3, 'only the failed piece is asked again');
    assert.deepEqual(t.errors, []);
    await t.context.close();
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function chinese(browser, base, engine) {
  Object.assign(engine.state, { mark: 'ok' });
  const t = await openChat(browser, base, false, { locale: 'zh-CN' });
  await press(t, t.page.locator('.h5-chat-foot .h5-chat-help'));
  await t.page.locator('.h5-chat-help-line', { hasText: '\u5df2\u6807 6 \u4e2a' }).waitFor(WAIT);
  assert.equal(await t.page.locator('.h5-chat-foot .h5-chat-help').getAttribute('aria-label'), '\u9605\u8bfb\u8f85\u52a9');
  assert.equal(await t.page.locator('.h5-chat-foot .h5-chat-translate').getAttribute('aria-label'), '\u5168\u6587\u7ffb\u8bd1');
  await tapWord(t, 'nightly sync fails', 'intermittently');
  await t.page.locator('.h5-chat-word-kept', { hasText: '\u5df2\u5b58\u5230 Learn' }).waitFor(WAIT);
  assert.equal((await t.page.locator('.h5-chat-word-sentence').textContent()).trim(), '\u672c\u53e5\u4e2d\u6587');
  await press(t, t.page.locator('.h5-chat-word-sentence'));
  await t.page.locator('.h5-chat-word-zh', { hasText: ZH }).waitFor(WAIT);
  await shot(t, 'chinese-sentence');
  await t.context.close();
}

// Background results while a reply is read with help and translation on: the view stays, both stay, results in a row are grouped behind a pill, a
// shown reply keeps its buttons while more arrive, a command that was not sent to the background says nothing, and opening the session again groups
// them again except a reply the person left in the middle of.
async function background(browser, wide) {
  const long = history();
  long[3] = { ...long[3], message: { ...long[3].message, content: [fx.text(`${FIRST}\n\n${Array.from({ length: 14 }, (_, i) => `Paragraph ${i + 1}: the job waits longer after a failed attempt.`).join('\n\n')}`)] } };
  const engine = createEngine(long, { second: true });
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const t = await openChat(browser, `http://127.0.0.1:${server.address().port}`, wide);
  try {
    const { page } = t;
    const foot = page.locator('.h5-chat-foot');
    await press(t, foot.locator('.h5-chat-help'));
    await page.waitForFunction(() => document.querySelectorAll('.h5-chat-mark-dotted').length >= 4, null, WAIT);
    await press(t, foot.locator('.h5-chat-translate'));
    await page.locator('.h5-chat-answer', { hasText: ZH }).first().waitFor(WAIT);
    // The whole translation, not only its first part: a "Translating…" line that goes away later would move the end.
    await page.waitForFunction(() => !document.querySelector('.h5-chat-scroll').textContent.includes('Translating'), null, WAIT);
    await settled(page);
    const read = (needle = 'All 38 tests') => page.evaluate(text => {
      const box = document.querySelector('.h5-chat-scroll');
      const answer = [...document.querySelectorAll('.h5-chat-answer')].find(node => node.textContent.includes(text));
      return { top: Math.round(box.scrollTop), y: Math.round(answer.getBoundingClientRect().top), marks: document.querySelectorAll('.h5-chat-mark-dotted').length, buttons: Boolean(answer.querySelector('.h5-chat-foot')) };
    }, needle);
    const before = await read();
    assert.ok(await page.evaluate(() => { const box = document.querySelector('.h5-chat-scroll'); return box.scrollHeight - box.scrollTop - box.clientHeight < 24; }), 'read at the end');
    const chat = engine.chat;
    let n = 970;
    const arrive = (name, value) => {
      chat.push({ type: 'sdk', message: { type: 'system', subtype: 'task_notification', uuid: fx.uuid(n += 1), task_id: `a${n}`, status: 'completed', summary: `Agent "${name}" finished` } });
      chat.setState('running');
      chat.push({ type: 'sdk', message: { type: 'assistant', uuid: fx.uuid(n += 1), message: { id: `bg${n}`, role: 'assistant', content: [fx.text(value)] } } });
      chat.setState('idle');
    };
    chat.push({ type: 'tasks', tasks: [{ id: 'b1', tool_use_id: 'nested', type: 'local_bash', description: '', status: 'completed', background: false }] });
    chat.push({ type: 'sdk', message: { type: 'system', subtype: 'task_notification', uuid: fx.uuid(969), task_id: 'b1', tool_use_id: 'nested', status: 'completed', summary: 'sleep 595; cat /tmp/tasks/b1.output' } });
    arrive('Find the cause', `The cause is found. ${'It was one character. '.repeat(30)}`);
    const pill = page.locator('.h5-chat-results');
    await page.locator('.h5-chat-results', { hasText: '1 new result' }).waitFor(WAIT);
    await settled(page);
    assert.deepEqual(await read(), before, 'the view, the marks and the button row stay');
    assert.equal(await page.locator('.h5-chat-answer', { hasText: ZH }).count() > 0, true, 'the translation stays');
    assert.doesNotMatch(await page.locator('.h5-chat-scroll').textContent(), /sleep 595/);
    arrive('Run the tests', 'All tests pass now.');
    arrive('Review the change', `The review is done. ${'Nothing else stands out. '.repeat(12)}`);
    await page.locator('.h5-chat-results', { hasText: '3 new results' }).waitFor(WAIT);
    await settled(page);
    assert.deepEqual(await read(), before, 'nothing moves while more arrive');
    const group = page.locator('.h5-chat-bg-group');
    assert.match(await group.textContent(), /2 earlier results.*2 new/);
    assert.equal(await page.locator('.h5-chat-answer', { hasText: 'All tests pass now' }).count(), 0, 'folded before it was seen');
    await shot(t, 'background-closed');
    await press(t, pill);
    await pill.waitFor({ state: 'hidden', ...WAIT });
    const shown = page.locator('.h5-chat-bg', { hasText: 'Review the change' });
    assert.equal(await shown.getAttribute('aria-expanded'), 'true');
    assert.equal((await read('The review is done')).buttons, true, 'the newest reply is in full with its buttons');
    await settled(page);
    await shot(t, 'background-grouped');
    await press(t, group);
    await page.locator('.h5-chat-grouped .h5-chat-bg').nth(1).waitFor(WAIT);
    await press(t, page.locator('.h5-chat-grouped .h5-chat-bg', { hasText: 'Run the tests' }));
    await page.locator('.h5-chat-grouped .h5-chat-answer', { hasText: 'All tests pass now' }).waitFor(WAIT);
    await shot(t, 'background-open');
    await press(t, group);
    await page.locator('.h5-chat-grouped').first().waitFor({ state: 'detached', ...WAIT });
    // One more arrives while the newest reply is read: what was seen stays as it is, buttons and all.
    await settled(page);
    const reading = await read('The review is done');
    arrive('Watch the run', 'The run is green.');
    await page.locator('.h5-chat-results', { hasText: '1 new result' }).waitFor(WAIT);
    await settled(page);
    assert.deepEqual(await read('The review is done'), reading, 'the reply that is read keeps its place, shape and buttons');
    // Opened again, the session groups them again.
    const leave = async id => {
      if (!wide) await page.locator('#h5-open-tasks').tap();
      const row = page.locator(`#h5-tasks .h5-terminal-row[data-session="${id}"] .h5-terminal-main`);
      await row.waitFor(WAIT);
      await settled(page);
      await press(t, row);
      await page.locator('#h5-terminal .h5-chat-answer').first().waitFor(WAIT);
      await settled(page);
    };
    await page.evaluate(() => { const box = document.querySelector('.h5-chat-scroll'); box.scrollTop = box.scrollHeight; });
    await settled(page);
    await leave('t2');
    await leave('t1');
    await group.waitFor(WAIT);
    assert.match(await group.textContent(), /3 earlier results/);
    assert.equal(await page.locator('.h5-chat-bg[aria-expanded="true"]', { hasText: 'Watch the run' }).count(), 1);
    assert.equal(await page.locator('.h5-chat-answer', { hasText: 'The review is done' }).count(), 0, 'folded again');
    await shot(t, 'background-reopened');
    // A reply left in the middle of stays open.
    arrive('Read the log', Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the log is fine.`).join('\n\n'));
    await page.locator('.h5-chat-results').waitFor(WAIT);
    await press(t, pill);
    await page.locator('.h5-chat-answer', { hasText: 'Line 40 of the log' }).waitFor(WAIT);
    await page.evaluate(() => { document.querySelector('.h5-chat-scroll').scrollTop += 300; });
    await settled(page);
    arrive('Last one', 'Done.');
    await settled(page);
    const middle = await read('Line 40 of the log');
    await leave('t2');
    await leave('t1');
    assert.equal(await page.locator('.h5-chat-answer', { hasText: 'Line 40 of the log' }).count(), 1, 'the reply left in the middle stays open');
    assert.equal((await read('Line 40 of the log')).y, middle.y, 'at the same place');
    // One that asks opens by itself, and the view stays again.
    await page.evaluate(() => { document.querySelector('.h5-chat-scroll').scrollTop = 0; });
    await settled(page);
    chat.push({ type: 'sdk', message: { type: 'system', subtype: 'task_notification', uuid: fx.uuid(n += 1), task_id: 'ask', status: 'completed', summary: 'Agent "Merge the branch" finished' } });
    chat.setState('running');
    chat.push({ type: 'sdk', message: { type: 'assistant', uuid: fx.uuid(n += 1), message: { id: 'ask', role: 'assistant', content: [fx.text('One conflict.'), fx.toolUse('tu_ask', 'AskUserQuestion', { questions: [{ question: 'Keep which side?', header: 'Merge', options: [] }] })] } } });
    await page.locator('.h5-chat-results[data-waits]', { hasText: 'Needs your decision' }).waitFor(WAIT);
    assert.equal(await page.evaluate(() => document.querySelector('.h5-chat-scroll').scrollTop), 0);
    assert.equal(await page.locator('.h5-chat-bg', { hasText: 'Merge the branch' }).getAttribute('aria-expanded'), 'true');
    await shot(t, 'background-asks');
    assert.deepEqual(t.errors, []);
  } finally {
    await t.context.close();
    server.closeAllConnections();
    server.close();
  }
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const browser = await chromium.launch();
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const wide of [false, true]) await flow(browser, base, engine, wide);
    await failures(browser, base, engine);
    await pieces(browser);
    await chinese(browser, base, engine);
    for (const wide of [false, true]) await background(browser, wide);
    console.log('reading help: ok');
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
