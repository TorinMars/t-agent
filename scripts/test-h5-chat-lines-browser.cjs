// The whole translation sentence by sentence ("Reading help" in docs/design/claude-chat-page.md) in real headless Chromium: a stand-in engine with
// the `/chat` routes of test-support/claude-chat-fixtures.js, the real Learn routes and the real splitting of services/translate-lines.js over a
// stand-in model. No model is called.
// - one Chinese line a sentence, lists and the code line; pointing at either side lights both, a click does not pin;
// - a word popover keeps its sentence lit and has no button for the sentence's Chinese;
// - the same with reading help off, which turning the help on and off does not change;
// - the line at the edge when the partner is out of view; in touch input mode a tap sets, a second tap or a tap elsewhere clears.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-lines-browser-'));
delete process.env.TAGENT_HOME;
const { chromium } = require('playwright');
const express = require('express');
const Database = require('better-sqlite3');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const { createLearn } = require('../services/learn');
const { createLearnPick } = require('../services/learn-pick');
const { createLearnRouter } = require('../routes/learn');
const { translateLines } = require('../services/translate-lines');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/home/t/tasks/self';

// The reply of the approved prototype (pr-srtwa9ch2o, pr-2jz7b3dsfl), sentence by sentence.
const PAIRS = [
  ['I found why the nightly sync fails intermittently.', '\u6211\u67e5\u5230\u4e86\u591c\u95f4\u540c\u6b65\u4e3a\u4ec0\u4e48\u65f6\u4e0d\u65f6\u5931\u8d25\u3002'],
  ['The upload job retries as soon as a request is rejected, so it quickly exceeded the rate limit of the storage service.', '\u4e0a\u4f20\u4efb\u52a1\u5728\u8bf7\u6c42\u4e00\u88ab\u62d2\u7edd\u65f6\u5c31\u7acb\u523b\u91cd\u8bd5\uff0c\u6240\u4ee5\u5f88\u5feb\u8d85\u8fc7\u4e86\u5b58\u50a8\u670d\u52a1\u7684\u9650\u6d41\u4e0a\u9650\u3002'],
  ['I changed the job so that it waits longer after each failed attempt:', '\u6211\u6539\u4e86\u8fd9\u4e2a\u4efb\u52a1\uff0c\u8ba9\u5b83\u5728\u6bcf\u6b21\u5931\u8d25\u540e\u7b49\u5f97\u66f4\u4e45\uff1a'],
  ['The first retry now waits 2 seconds, and each subsequent one waits twice as long.', '\u73b0\u5728\u7b2c\u4e00\u6b21\u91cd\u8bd5\u7b49 2 \u79d2\uff0c\u4e4b\u540e\u6bcf\u6b21\u7b49\u5f85\u65f6\u95f4\u7ffb\u500d\u3002'],
  ['A small random delay is added to mitigate bursts from several machines.', '\u53e6\u5916\u52a0\u4e86\u4e00\u70b9\u968f\u673a\u5ef6\u8fdf\uff0c\u7528\u6765\u7f13\u548c\u591a\u53f0\u673a\u5668\u540c\u65f6\u53d1\u6765\u7684\u7a81\u53d1\u8bf7\u6c42\u3002'],
  ['All 38 tests pass.', '38 \u4e2a\u6d4b\u8bd5\u5168\u90e8\u901a\u8fc7\u3002'],
  ["It would be premature to say the problem is gone, so I will verify the logs after tonight's run.", '\u73b0\u5728\u8bf4\u95ee\u9898\u5df2\u7ecf\u89e3\u51b3\u8fd8\u4e3a\u65f6\u8fc7\u65e9\uff0c\u6240\u4ee5\u4eca\u665a\u8dd1\u5b8c\u540e\u6211\u4f1a\u67e5\u65e5\u5fd7\u786e\u8ba4\u3002'],
  ['Nothing is committed yet.', '\u76ee\u524d\u8fd8\u6ca1\u6709\u63d0\u4ea4\u4efb\u4f55\u6539\u52a8\u3002'],
];
const EN = PAIRS.map(pair => pair[0]);
const ZH = new Map(PAIRS);
const REPLY = `${EN[0]} ${EN[1]}\n\n${EN[2]}\n\n- ${EN[3]}\n- ${EN[4]}\n\n\`\`\`js\nconst delay = 2000 * 2 ** attempt;\nawait sleep(delay + Math.random() * 500);\n\`\`\`\n\n${EN[5]} ${EN[6]} ${EN[7]}`;
const MARKS = [['intermittently', 0], ['exceeded', 1], ['subsequent', 3], ['mitigate', 4], ['premature', 6], ['verify', 6]];

function history() {
  const entry = (n, type, message) => ({ uuid: `00000000-0000-4000-8000-${String(700 + n).padStart(12, '0')}`, type, message, parent_tool_use_id: null, timestamp: new Date(Date.now() - 600000 + n * 1000).toISOString() });
  const answer = (n, value) => entry(n, 'assistant', { id: `msg_l${n}`, role: 'assistant', content: [fx.text(value)] });
  return [
    entry(1, 'user', { role: 'user', content: '\u6628\u665a\u7684\u540c\u6b65\u53c8\u5931\u8d25\u4e86\u5417\uff1f' }),
    answer(2, 'Yes. It failed at 02:14 with error `429`. The two nights before that were fine.'),
    entry(3, 'user', { role: 'user', content: '\u67e5\u4e00\u4e0b\u539f\u56e0\uff0c\u80fd\u4fee\u5c31\u4fee\u3002' }),
    answer(4, REPLY),
  ];
}

function createEngine() {
  const chat = fx.createChatStub({ history: history(), info: { ...fx.INFO, cwd: CWD }, pageSize: 100 });
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8'));
  const state = { lines: 0 };
  const learn = createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '' });
  const pick = createLearnPick({
    db, learn, linked: null, isConfigured: () => true, owner: () => 'me', log: { warn() {}, info() {} }, lookupPhonetic: () => '',
    chat: async (owner, system, user) => {
      const data = JSON.parse(user);
      const text = data.text || data.sentences.map(item => item.text).join(' ');
      return JSON.stringify({ words: MARKS.filter(([, at]) => text.includes(EN[at])).map(([word, at]) => ({ word, zh: '\u8bcd', sentence: EN[at], n: data.sentences ? data.sentences.findIndex(item => item.text === EN[at]) + 1 : undefined })) });
    },
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.post('/api/translate/zh-lines', async (req, res) => {
    state.lines += 1;
    res.json(await translateLines(req.body.text, {
      chat: async (system, user) => JSON.stringify({ sentences: JSON.parse(user).sentences.map(({ n, text }) => ({ n, zh: ZH.get(text) || '\u672a\u77e5' })) }),
      block: async () => '\u6574\u6bb5',
    }));
  });
  app.post('/api/translate/word', (req, res) => res.json({ word: req.body.word, base: req.body.word, phonetic: '', pos: 'adj.', meaning: '\u8fc7\u65e9\u7684' }));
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
  app.get('/api/tasks/1/terminals', (req, res) => res.json([{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD }]));
  app.get('/api/tasks/1/files/git/status', (req, res) => res.json({ files: [], branch: 'main', truncated: false }));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, state, db };
}

async function openChat(browser, base, wide, extra = {}) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 }, ...(SHOTS ? { deviceScaleFactor: 2 } : {}), ...extra }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}), ...extra });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  if (extra.locale === 'zh-CN') await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  // Not a fresh start: T-Attention does not open over the session (public/js/restart-recover.js).
  await context.addInitScript(() => { try { sessionStorage.setItem('h5-reload-view', 'session'); } catch { /* not the page origin */ } });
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
const shot = async (t, name) => { if (SHOTS) { await t.page.waitForTimeout(350); await t.page.screenshot({ path: path.join(SHOTS, `${name}-${t.wide ? 'computer' : 'phone'}.png`) }); } };

// The middle of the drawn words `needle` in the answer's own text.
const englishAt = (page, needle) => page.evaluate(needle => {
  for (const box of document.querySelectorAll('.h5-chat-answer-text')) {
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.data.indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      const rect = range.getClientRects()[0];
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, top: rect.y };
    }
  }
  throw new Error(`no ${needle}`);
}, needle);
const lineOf = (page, index) => page.locator('.h5-chat-zl[data-pair]').nth(index);
const litLines = page => page.locator('.h5-chat-zl[data-lit]').evaluateAll(nodes => nodes.map(node => node.textContent.trim()));
const lights = page => page.locator('.h5-chat-pair-light').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
const covers = (boxes, point) => boxes.some(box => point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h);

async function start(browser, base, wide, extra, help = true) {
  const t = await openChat(browser, base, wide, extra);
  const foot = t.page.locator('.h5-chat-foot');
  if (help) {
    await press(t, foot.locator('.h5-chat-help'));
    await t.page.locator('.h5-chat-mark-dotted').first().waitFor(WAIT);
  }
  await press(t, foot.locator('.h5-chat-translate'));
  await t.page.locator('.h5-chat-zl').first().waitFor(WAIT);
  await t.page.waitForTimeout(200);
  return t;
}
// Scrolls the conversation so that `selector` stands `y` pixels under its top.
const place = (page, selector, y) => page.evaluate(([selector, y]) => {
  const scroller = document.querySelector('.h5-chat-scroll');
  scroller.scrollTop += document.querySelector(selector).getBoundingClientRect().top - scroller.getBoundingClientRect().top - y;
}, [selector, y]);

async function computer(browser, base, engine, extra = {}) {
  engine.db.prepare('DELETE FROM learn_cards').run();
  const t = await start(browser, base, true, extra);
  const { page } = t;
  assert.equal(await page.locator('.h5-chat-zl[data-pair]').count(), EN.length, 'one line a sentence');
  assert.equal(await page.locator('.h5-chat-lines li').count(), 2);
  assert.equal(await page.locator('.h5-chat-lines .h5-chat-translation-code').count(), 1);
  assert.deepEqual(await litLines(page), []);
  await shot(t, 'try');

  await lineOf(page, 1).locator('p').hover();
  await page.locator('.h5-chat-pair-light').first().waitFor(WAIT);
  assert.deepEqual(await litLines(page), [ZH.get(EN[1])]);
  assert.ok(covers(await lights(page), await englishAt(page, 'upload job')), 'the English sentence is lit');
  assert.ok(!covers(await lights(page), await englishAt(page, 'nightly sync')));
  await shot(t, 'hover-zh');
  await lineOf(page, 1).locator('p').click();
  const off = await page.locator('.h5-chat-scroll').boundingBox();
  await page.mouse.move(off.x + 4, off.y + 4);
  await page.locator('.h5-chat-pair-light').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(await litLines(page), [], 'a click does not pin');

  const delay = await englishAt(page, 'random delay');
  await page.mouse.move(delay.x, delay.y);
  await page.locator('.h5-chat-zl[data-lit]').waitFor(WAIT);
  assert.deepEqual(await litLines(page), [ZH.get(EN[4])]);
  await shot(t, 'hover-en');
  await page.mouse.move(off.x + 4, off.y + 4);

  const word = await englishAt(page, 'premature');
  await page.mouse.click(word.x, word.y);
  await page.locator('.h5-chat-word-meaning').waitFor(WAIT);
  await page.mouse.move(off.x + 4, off.y + 4);
  assert.deepEqual(await litLines(page), [ZH.get(EN[6])], 'the popover keeps its sentence lit');
  assert.equal(await page.locator('.h5-chat-word-sentence').count(), 0, 'its Chinese is on the page already');
  const pop = await page.locator('.h5-chat-word').boundingBox();
  const lit = await lights(page);
  assert.ok(pop.y + pop.height <= Math.min(...lit.map(box => box.y)) + 1 || pop.y >= Math.max(...lit.map(box => box.y + box.h)) - 1, 'clear of the sentence');
  await shot(t, 'word');
  await page.keyboard.press('Escape');
  await page.locator('.h5-chat-word').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(await litLines(page), []);
  assert.deepEqual(t.errors, []);
  await t.context.close();

  // A low window: the partner is above or below what is seen.
  const low = await start(browser, base, true, { viewport: { width: 1440, height: 420 } });
  await place(low.page, '.h5-chat-zl[data-pair]', 40);
  await lineOf(low.page, 0).locator('p').hover();
  await low.page.locator('.h5-chat-pair-edge[data-dir="above"]', { hasText: /English is above|\u82f1\u6587\u5728\u4e0a\u9762/ }).waitFor(WAIT);
  await shot(low, 'edge-above');
  await low.page.mouse.move(5, 5);
  await low.page.locator('.h5-chat-pair-edge').waitFor({ state: 'detached', ...WAIT });
  // The English near the top of what is seen, its Chinese far under it.
  await low.page.evaluate(() => {
    const scroller = document.querySelector('.h5-chat-scroll');
    const reply = [...document.querySelectorAll('.h5-chat-answer-text')].find(node => node.textContent.includes('nightly sync'));
    scroller.scrollTop += reply.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 20;
  });
  const english = await englishAt(low.page, 'nightly sync');
  await low.page.mouse.move(english.x, english.y);
  await low.page.locator('.h5-chat-pair-edge[data-dir="below"]', { hasText: /Chinese is below|\u4e2d\u6587\u5728\u4e0b\u9762/ }).waitFor(WAIT);
  await shot(low, 'edge-below');
  assert.deepEqual(low.errors, []);
  await low.context.close();
}

async function phone(browser, base, engine, extra = {}) {
  engine.db.prepare('DELETE FROM learn_cards').run();
  const t = await start(browser, base, false, extra);
  const { page } = t;
  assert.equal(await page.locator('.h5-chat-zl[data-pair]').count(), EN.length);
  await shot(t, 'try');
  await place(page, '.h5-chat-lines', 330);
  const tapLine = async index => { await lineOf(page, index).locator('p').tap(); };
  await tapLine(4);
  await page.locator('.h5-chat-pair-light').first().waitFor(WAIT);
  assert.deepEqual(await litLines(page), [ZH.get(EN[4])]);
  assert.ok(covers(await lights(page), await englishAt(page, 'random delay')));
  await shot(t, 'hover-zh');
  await tapLine(4);
  await page.locator('.h5-chat-pair-light').waitFor({ state: 'detached', ...WAIT });
  await tapLine(3);
  await page.locator('.h5-chat-zl[data-lit]').waitFor(WAIT);
  await page.locator('.h5-chat-bubble').last().evaluate(node => node.scrollIntoView({ block: 'center' }));
  await page.locator('.h5-chat-bubble').last().tap();
  await page.locator('.h5-chat-zl[data-lit]').waitFor({ state: 'detached', ...WAIT });
  await page.keyboard.press('Escape');

  // A tap on the English beside the words (a number) sets the pair, the second clears it.
  await place(page, '.h5-chat-lines', 330);
  const number = await englishAt(page, '38');
  await page.touchscreen.tap(number.x, number.y);
  await page.locator('.h5-chat-zl[data-lit]').waitFor(WAIT);
  assert.deepEqual(await litLines(page), [ZH.get(EN[5])]);
  await shot(t, 'hover-en');
  await page.touchscreen.tap(number.x, number.y);
  await page.locator('.h5-chat-zl[data-lit]').waitFor({ state: 'detached', ...WAIT });

  // A marked word opens its popover, and the sentence is lit with it.
  const marked = await englishAt(page, 'premature');
  await page.waitForTimeout(200); // a tap that stops a scroll is ignored
  await page.touchscreen.tap(marked.x, marked.y);
  await page.locator('.h5-chat-word-meaning').waitFor(WAIT);
  assert.deepEqual(await litLines(page), [ZH.get(EN[6])]);
  await shot(t, 'word');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// Reading help off: the pairs work the same, by pointing or tapping; turning the help on and off leaves the translation shown.
async function withoutHelp(browser, base, wide, extra = {}) {
  const t = await start(browser, base, wide, extra, false);
  const { page } = t;
  assert.equal(await page.locator('.h5-chat-zl[data-pair]').count(), EN.length);
  assert.equal(await page.locator('.h5-chat-marks, .h5-chat-help-line').count(), 0);
  await place(page, '.h5-chat-lines', 330);
  const line = lineOf(page, 4).locator('p');
  await (wide ? line.hover() : line.tap());
  await page.locator('.h5-chat-pair-light').first().waitFor(WAIT);
  assert.deepEqual(await litLines(page), [ZH.get(EN[4])]);
  assert.ok(covers(await lights(page), await englishAt(page, 'random delay')), 'the English sentence is lit');
  if (wide) await page.mouse.move(5, 5); else await line.tap();
  await page.locator('.h5-chat-pair-light').waitFor({ state: 'detached', ...WAIT });
  const number = await englishAt(page, '38');
  if (wide) await page.mouse.move(number.x, number.y); else await page.touchscreen.tap(number.x, number.y);
  await page.locator('.h5-chat-zl[data-lit]').waitFor(WAIT);
  assert.deepEqual(await litLines(page), [ZH.get(EN[5])]);
  assert.equal(await page.locator('.h5-chat-word, .h5-chat-pop').count(), 0, 'no word popover without the help');
  const help = page.locator('.h5-chat-foot .h5-chat-help');
  await press(t, help);
  await page.locator('.h5-chat-mark-dotted').first().waitFor(WAIT);
  await press(t, help);
  await page.locator('.h5-chat-mark-dotted').first().waitFor({ state: 'detached', ...WAIT });
  assert.equal(await page.locator('.h5-chat-zl[data-pair]').count(), EN.length, 'the translation stays');
  if (wide) {
    await place(page, '.h5-chat-zl[data-pair]', 40);
    await page.setViewportSize({ width: 1440, height: 420 });
    await place(page, '.h5-chat-zl[data-pair]', 40);
    await lineOf(page, 0).locator('p').hover();
    await page.locator('.h5-chat-pair-edge[data-dir="above"]').waitFor(WAIT);
  }
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const browser = await chromium.launch();
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const extra = SHOTS ? { locale: 'zh-CN' } : {};
    await computer(browser, base, engine, extra);
    await phone(browser, base, engine, extra);
    await withoutHelp(browser, base, true, extra);
    await withoutHelp(browser, base, false, extra);
    console.log('line translation: ok');
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
