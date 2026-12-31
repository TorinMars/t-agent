// English learning mode of the Claude chat view ("English learning mode" in docs/design/claude-chat-page.md) in real headless Chromium: a stand-in
// engine with the `/chat` routes of test-support/claude-chat-fixtures.js and the real Learn routes (reading help, the writing check, the questions
// about a sentence) over an in-memory database with a stand-in model. No model is called. The page is in Chinese, as the prototypes are.
// - off: no check, no Ask, reading help by its button only;
// - the switch in the More menu; the newest reply marked by itself, once; turned off it stays off;
// - a sent message gets its check without the input box moving; Explain; Ask with a quick question and a streamed answer; the count; the thread again;
// - a sentence that is fine; a word of a reply, its popover, Ask; a phone has the sheet, a computer the panel;
// - no model set up; a conversation opened again shows its stored checks and offers "Check my English" elsewhere.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-learn-mode-browser-'));
delete process.env.TAGENT_HOME;
const { chromium } = require('playwright');
const express = require('express');
const Database = require('better-sqlite3');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const { createLearn } = require('../services/learn');
const { createLearnPick } = require('../services/learn-pick');
const { createLearnAsk } = require('../services/learn-ask');
const { createLearnWriting } = require('../services/learn-writing');
const { createLearnRouter } = require('../routes/learn');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/home/t/tasks/self';

const UPLOAD = 'The upload job retries immediately, so it quickly exceeded the rate limit.';
const FIRST = `Sure. The job failed at 02:14 because the storage service rejected several consecutive requests.\n\n${UPLOAD} I can add a longer delay between retries to mitigate this.\n\nDo you want me to make the change?`;
const OLDER = 'Yes. It failed at 02:14 with error 429. The two nights before that were fine.';
const WRONG = 'I want know why the sync job is fail yesterday, can you help me look it?';
const BETTER = 'I want to know why the sync job failed yesterday. Can you help me look into it?';
const FINE = "Can you check the logs again after tonight's run?";
const ALSO = "Could you check the logs again after tonight's run?";
const EARLIER = 'Please look at the sync log from last night.';
const WHY = ['want \u540e\u9762\u63a5 to do', 'yesterday \u7528\u8fc7\u53bb\u5f0f', 'look into\uff1a\u67e5\u4e00\u67e5'];
const CHINESE = '\u5e2e\u6211\u770b\u770b\u4e3a\u4ec0\u4e48\u540c\u6b65\u4efb\u52a1\u6628\u5929\u5931\u8d25\u4e86';
const SAID = 'Can you help me figure out why the sync job failed yesterday?';
const CHINESE_BEFORE = '\u8bf7\u628a\u65e5\u5fd7\u53d1\u7ed9\u6211';
const ANSWER = ['\u6539\u4e86\u4e09\u5904\uff1a\n1. **want to know**\u3002\n', '2. yesterday \u7528\u8fc7\u53bb\u5f0f failed\u3002\n', '3. look into it\u3002'];

function history(chinese) {
  const entry = (n, type, message) => ({ uuid: `00000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`, type, message, parent_tool_use_id: null, timestamp: new Date(Date.now() - 600000 + n * 1000).toISOString() });
  const answer = (n, value) => entry(n, 'assistant', { id: `msg_r${n}`, role: 'assistant', content: [fx.text(value)] });
  return [
    entry(1, 'user', { role: 'user', content: EARLIER }),
    answer(2, OLDER),
    entry(3, 'user', { role: 'user', content: 'Find the cause.' }),
    ...(chinese ? [entry(5, 'user', { role: 'user', content: CHINESE_BEFORE })] : []),
    answer(4, FIRST),
  ];
}

function createEngine({ chinese = false } = {}) {
  const chat = fx.createChatStub({ history: history(chinese), info: { ...fx.INFO, cwd: CWD }, pageSize: 100 });
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(fs.readFileSync(path.join(root, 'db', 'schema.sql'), 'utf8'));
  const state = { model: true, marked: [], checked: [], asked: [], ask: 'ok' };
  const learn = createLearn({ db, timeZone: 'UTC', lookupPhonetic: () => '' });
  const isConfigured = () => state.model;
  const pick = createLearnPick({
    db, learn, linked: null, readingCacheMs: 0, isConfigured, owner: () => 'me', log: { warn() {}, info() {} }, lookupPhonetic: () => '',
    chat: async (owner, system, user) => {
      const { sentences } = JSON.parse(user);
      state.marked.push(sentences.map(item => item.text).join(' '));
      const words = [['consecutive', 'Sure. The job failed at 02:14 because the storage service rejected several consecutive requests.'], ['exceeded', UPLOAD], ['mitigate', 'I can add a longer delay between retries to mitigate this.']];
      return JSON.stringify({ words: words.flatMap(([word, sentence]) => {
        const found = sentences.find(item => sentence.includes(item.text.replace(/^[^A-Za-z]+/, '')) && item.text.includes(word));
        return found ? [{ n: found.n, word, zh: '\u8d85\u8fc7\u4e86' }] : [];
      }) });
    },
  });
  const writing = createLearnWriting({
    db, isConfigured,
    chat: async (owner, system, user) => {
      const { text } = JSON.parse(user);
      state.checked.push(text);
      await new Promise(resolve => setTimeout(resolve, 300));
      if (system.includes('"english"')) return JSON.stringify({ english: text === CHINESE ? SAID : 'Please send me the log.' });
      if (text !== WRONG) return JSON.stringify({ ok: true, better: '', also: text === FINE ? ALSO : '', changes: [] });
      return JSON.stringify({ ok: false, better: BETTER, also: '', changes: [{ from: 'want know', to: 'want to know', why: WHY[0] }, { from: 'is fail', to: 'failed', why: WHY[1] }, { from: 'look it', to: 'look into it', why: WHY[2] }] });
    },
  });
  const ask = createLearnAsk({
    db, learn, isConfigured,
    converse: async (owner, system, messages, options) => {
      state.asked.push(messages[messages.length - 1].content);
      if (state.ask === 'fail') throw Object.assign(new Error('The model is busy; try again'), { statusCode: 502 });
      for (const piece of ANSWER) { await new Promise(resolve => setTimeout(resolve, 120)); if (options.onDelta) options.onDelta(piece); }
      return ANSWER.join('');
    },
  });
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.post('/api/translate/word', (req, res) => res.json({ word: req.body.word, meaning: '\u8d85\u8fc7\u4e86' }));
  app.use('/api/learn', createLearnRouter({
    service: learn, pick, ask, writing, analysis: null, main: null, sync: null, clientOrigin: (req, res, next) => next(),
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
  if (extra.mode) await context.addInitScript(() => { try { localStorage.setItem('h5-learn-mode', '1'); } catch { /* not the page origin */ } });
  await page.goto(`${base}/h5`);
  const shown = page.locator('#h5-terminal .h5-chat-answer').first();
  await page.waitForTimeout(600);
  // T-Attention may open over the page at start.
  if (await page.locator('#h5-attention-sheet').count()) {
    await page.keyboard.press('Escape');
    await page.locator('#h5-attention-sheet').waitFor({ state: 'detached', ...WAIT });
  }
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
const ZH_LANG = { locale: 'zh-CN' };
const zh = (page, selector) => page.locator(selector).textContent().then(value => value.replace(/\s+/g, ' ').trim());

async function send(t, text) {
  const input = t.page.locator('#h5-translate-input');
  await input.click();
  await input.fill(text);
  await t.page.keyboard.press('Enter');
  await t.page.locator('.h5-chat-bubble', { hasText: text }).last().waitFor(WAIT);
}
const boxPlace = page => page.locator('.h5-composer').evaluate(node => { const box = node.getBoundingClientRect(); return [Math.round(box.x), Math.round(box.bottom), Math.round(box.width)]; });

async function tapWord(t, word) {
  const measure = () => t.page.evaluate(word => {
    for (const box of document.querySelectorAll('.h5-chat-answer-text')) {
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const found = node.data.indexOf(word);
        if (found < 0) continue;
        node.parentElement.scrollIntoView({ block: 'center' });
        const range = document.createRange();
        range.setStart(node, found);
        range.setEnd(node, found + word.length);
        const rect = range.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }
    }
    throw new Error(`no ${word}`);
  }, word);
  // The chat may still move to its newest message after the first scroll: tap where the word stays.
  let at = await measure();
  for (let tries = 0; tries < 20; tries += 1) {
    await t.page.waitForTimeout(150);
    const next = await measure();
    const still = Math.abs(next.x - at.x) < 1 && Math.abs(next.y - at.y) < 1;
    at = next;
    if (still) break;
  }
  await t.page.waitForTimeout(150);
  if (t.wide) await t.page.mouse.click(at.x, at.y); else await t.page.touchscreen.tap(at.x, at.y);
}

async function toggleMode(t, on) {
  await press(t, t.page.locator('#h5-header-more'));
  const row = t.page.locator('#h5-more-learn-mode');
  await row.waitFor(WAIT);
  assert.equal((await row.textContent()).trim(), '\u82f1\u8bed\u5b66\u4e60\u6a21\u5f0f');
  assert.equal(await row.getAttribute('aria-checked'), String(!on));
  await press(t, row);
  await t.page.waitForFunction(value => document.getElementById('h5-more-learn-mode').getAttribute('aria-checked') === value, String(on), WAIT);
  if (on) await shot(t, 'menu');
  await t.page.keyboard.press('Escape');
  await t.page.locator('#h5-more-learn-mode').waitFor({ state: 'hidden', ...WAIT });
}

async function closeTalk(t) {
  if (t.wide) await t.page.locator('#h5-chat-discuss-close').click();
  else await t.page.touchscreen.tap(195, 40); // the dimmed part above the sheet
  await t.page.locator('#h5-chat-discuss').waitFor({ state: 'detached', ...WAIT });
}

async function flow(browser, base, engine, wide) {
  const t = await openChat(browser, base, wide, ZH_LANG);
  const { page } = t;
  const state = engine.state;
  Object.assign(state, { model: true, marked: [], checked: [], asked: [], ask: 'ok' });
  const foot = page.locator('.h5-chat-foot');

  // Off: a message is not checked, nothing is marked by itself, the popover has no "Ask".
  await send(t, FINE);
  await page.waitForTimeout(600);
  assert.equal(state.checked.length, 0);
  assert.equal(state.marked.length, 0);
  assert.equal(await page.locator('.h5-chat-check, .h5-chat-check-mine, .h5-chat-marks').count(), 0);

  // On: the newest finished reply is marked without a press.
  await toggleMode(t, true);
  await page.locator('.h5-chat-mark-dotted').first().waitFor(WAIT);
  assert.equal(state.marked.length, 1);
  assert.ok(state.marked[0].includes('consecutive'), 'the newest turn');
  const help = page.locator('.h5-chat-answer', { hasText: 'consecutive' }).locator('.h5-chat-help').first();
  if (await foot.locator('.h5-chat-help').count()) assert.equal(await foot.locator('.h5-chat-help').getAttribute('aria-pressed'), 'true');
  else assert.ok(help);

  // A sent message gets its check, and the input box stays where it is.
  await page.locator('#h5-translate-input').evaluate(node => node.blur());
  const before = await boxPlace(page);
  await send(t, WRONG);
  await page.locator('#h5-translate-input').evaluate(node => node.blur());
  const check = page.locator('.h5-chat-check');
  await check.first().waitFor(WAIT);
  assert.deepEqual(state.checked, [WRONG]);
  await page.waitForTimeout(400);
  assert.deepEqual(await boxPlace(page), before, 'the input box does not move');
  assert.equal(await zh(page, '.h5-chat-check-better'), BETTER);
  assert.deepEqual(await page.locator('.h5-chat-check-tint').allTextContents(), ['to', 'failed', 'into']);
  assert.match(await zh(page, '.h5-chat-check'), /\u66f4\u5730\u9053\u7684\u8bf4\u6cd5.*3 \u5904\u4fee\u6539/);
  await press(t, check.locator('.h5-chat-check-explain'));
  await page.locator('.h5-chat-check-note').nth(2).waitFor(WAIT);
  assert.match(await zh(page, '.h5-chat-check-note >> nth=0'), /want know \u2192 want to know \u00b7 /);
  await shot(t, 'check-explain');

  // Ask about it: the sheet to touch, the panel with a pointer; a quick question and its streamed answer.
  const askMine = check.locator('.h5-chat-check-ask');
  assert.equal((await askMine.textContent()).trim(), '\u95ee\u4e00\u95ee');
  await press(t, askMine);
  const talk = page.locator('#h5-chat-discuss');
  await talk.waitFor(WAIT);
  assert.equal(await page.locator('aside#h5-chat-discuss').count(), wide ? 1 : 0);
  assert.match(await zh(page, '#h5-chat-discuss'), /\u7531\u82f1\u8bed\u6559\u7ec3\u56de\u7b54\uff0c\u4e0d\u4f1a\u53d1\u7ed9 Claude.*\u4f60\u5199\u7684.*\u66f4\u5730\u9053/);
  const chips = talk.locator('.h5-chat-ask-chip');
  assert.deepEqual((await chips.allTextContents()).map(value => value.trim()), ['\u4e3a\u4ec0\u4e48\u8fd9\u6837\u6539', '\u89e3\u91ca\u8bed\u6cd5', '\u8fd8\u80fd\u600e\u4e48\u8bf4', '\u518d\u7ed9\u4e24\u4e2a\u4f8b\u53e5']);
  await settled(page);
  if (!wide) {
    const sheet = await talk.boundingBox();
    assert.ok(sheet.height > 844 * 0.65 && sheet.height < 844 * 0.75, `about 70%: ${sheet.height}`);
    for (const box of [await chips.first().boundingBox(), await talk.locator('.h5-chat-ask-send').boundingBox()]) assert.ok(box.height >= 41.5 && box.width >= 43.5, JSON.stringify(box));
  } else {
    const side = await talk.boundingBox();
    assert.equal(Math.round(side.width), 320);
  }
  await press(t, chips.first());
  await page.locator('.h5-chat-ask-answer', { hasText: '\u6539\u4e86\u4e09\u5904' }).waitFor(WAIT);
  await page.locator('.h5-chat-ask-answer', { hasText: 'look into it' }).waitFor(WAIT);
  assert.equal(await talk.locator('.h5-chat-ask-answer strong').textContent(), 'want to know');
  assert.equal(await zh(page, '.h5-chat-ask-question'), '\u4e3a\u4ec0\u4e48\u8fd9\u6837\u6539');
  await shot(t, 'ask-mine');
  // A typed question, sent with Enter; a failure has Retry.
  state.ask = 'fail';
  await talk.locator('.h5-chat-ask-input:not([readonly])').fill('And the second one?');
  await talk.locator('.h5-chat-ask-input:not([readonly])').press('Enter');
  await page.locator('.h5-chat-ask-failed', { hasText: 'The model is busy' }).waitFor(WAIT);
  state.ask = 'ok';
  await press(t, page.locator('.h5-chat-ask-retry'));
  await page.waitForFunction(() => document.querySelectorAll('.h5-chat-ask-answer').length === 2, null, WAIT);
  await closeTalk(t);
  await page.locator('.h5-chat-check-ask', { hasText: '\u95ee\u4e00\u95ee (2)' }).waitFor(WAIT);
  await press(t, page.locator('.h5-chat-check-ask'));
  await page.waitForFunction(() => document.querySelectorAll('#h5-chat-discuss .h5-chat-ask-question').length === 2, null, WAIT);
  await closeTalk(t);

  // A sentence that is fine.
  await send(t, `${FINE} Thanks`);
  await page.locator('.h5-chat-check[data-ok]').waitFor(WAIT);
  assert.match(await zh(page, '.h5-chat-check[data-ok]'), /\u8868\u8fbe\u6b63\u786e/);
  // The same words as the message of before the mode: one check, shown under both.
  await send(t, FINE);
  await page.locator('.h5-chat-check[data-ok]', { hasText: ALSO }).first().waitFor(WAIT);
  await page.locator('#h5-translate-input').evaluate(node => node.blur());
  await shot(t, 'check-ok');

  // A word of a reply: its popover, "Ask", the discussion of its sentence.
  await tapWord(t, 'exceeded');
  const pop = page.locator('.h5-chat-word');
  await pop.waitFor(WAIT);
  const askWord = pop.locator('.h5-chat-word-ask');
  assert.equal((await askWord.textContent()).trim(), '\u95ee\u4e00\u95ee');
  await shot(t, 'word');
  await press(t, askWord);
  await talk.waitFor(WAIT);
  await pop.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await talk.locator('.h5-chat-ask-about mark').textContent(), 'exceeded');
  assert.deepEqual((await talk.locator('.h5-chat-ask-chip').allTextContents()).map(value => value.trim()).slice(0, 2), ['\u89e3\u91ca\u8fd9\u4e2a\u8bcd', '\u62c6\u89e3\u53e5\u5b50\u7ed3\u6784']);
  await press(t, talk.locator('.h5-chat-ask-chip').nth(1));
  await page.locator('.h5-chat-ask-answer', { hasText: 'look into it' }).waitFor(WAIT);
  if (wide) await page.locator('.h5-chat-mark-sentence').first().waitFor(WAIT);
  await shot(t, 'ask-reply');
  await closeTalk(t);
  await tapWord(t, 'exceeded');
  await page.locator('.h5-chat-word-ask', { hasText: '\u95ee\u4e00\u95ee (1)' }).waitFor(WAIT);
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached', ...WAIT });

  // A message written in Chinese: how to say it in English, with the question about it; no changes, no "Explain".
  await send(t, CHINESE);
  const said = page.locator('.h5-chat-check[data-kind="translation"]');
  await said.first().waitFor(WAIT);
  assert.equal(await zh(page, '.h5-chat-check[data-kind="translation"] .h5-chat-check-better'), SAID);
  assert.match(await zh(page, '.h5-chat-check[data-kind="translation"]'), /^\u82f1\u6587\u8bf4\u6cd5/);
  assert.equal(await said.locator('.h5-chat-check-explain, .h5-chat-check-tint, .h5-chat-check-note').count(), 0);
  await page.locator('#h5-translate-input').evaluate(node => node.blur());
  await said.first().scrollIntoViewIfNeeded();
  await shot(t, 'chinese');
  await press(t, said.locator('.h5-chat-check-ask'));
  await talk.waitFor(WAIT);
  assert.match(await zh(page, '#h5-chat-discuss .h5-chat-ask-about'), /\u4f60\u5199\u7684.*\u82f1\u6587\u8bf4\u6cd5/);
  assert.equal(await talk.locator('.h5-chat-ask-chip').count(), 3);
  await closeTalk(t);
  // A slash command and a message that is only code get nothing.
  const asked = state.checked.length;
  await send(t, `/compact ${CHINESE}`);
  await send(t, `\`\`\`\n${CHINESE}\n\`\`\``);
  await page.waitForTimeout(500);
  assert.equal(state.checked.length, asked);

  // Claude's suggestion sent from its line is not the person's writing: no check.
  const checks = state.checked.length;
  engine.chat.info.suggestion = 'Show me what was changed in the last commit.';
  engine.chat.push({ type: 'info', info: engine.chat.info });
  // The line is there only at the end of the conversation.
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await press(t, page.locator('.h5-chat-next-text'));
  await page.locator('.h5-chat-bubble', { hasText: 'Show me what was changed' }).waitFor(WAIT);
  await page.waitForTimeout(500);
  assert.equal(state.checked.length, checks, 'a suggestion is not checked');
  engine.chat.info.suggestion = null;
  engine.chat.push({ type: 'info', info: engine.chat.info });

  // Off again: no check of a new message; the marks of the reply stay until its button turns them off.
  await toggleMode(t, false);
  assert.equal(await page.locator('.h5-chat-check').count(), 0);
  const count = state.checked.length;
  await send(t, 'This one must not be checked at all.');
  await page.waitForTimeout(500);
  assert.equal(state.checked.length, count);
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// On: a reply that was turned off stays off; a conversation that is opened again shows its stored checks; no model says so.
async function again(browser, base, engine, wide) {
  const state = engine.state;
  Object.assign(state, { model: true, marked: [], checked: [], asked: [], ask: 'ok' });
  engine.db.prepare("INSERT OR IGNORE INTO learn_checks (owner, uid, text, lang, ok, better, also, changes, at, by, sync_seq) VALUES ('me', ?, ?, 'zh', 1, '', '', '[]', 1, '', 1)")
    .run(require('../services/learn-merge').checkUid(EARLIER), EARLIER);
  const t = await openChat(browser, base, wide, { ...ZH_LANG, mode: true });
  const { page } = t;
  await page.locator('.h5-chat-check[data-ok]').first().waitFor(WAIT);
  assert.equal(state.checked.length, 0, 'found, not checked');
  await page.locator('.h5-chat-mark-dotted').first().waitFor(WAIT);
  const foot = page.locator('.h5-chat-foot .h5-chat-help');
  await press(t, foot);
  await page.locator('.h5-chat-mark-dotted').first().waitFor({ state: 'detached', ...WAIT });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(400);
  assert.equal(await foot.getAttribute('aria-pressed'), 'false', 'stays off');
  // "Check my English" for a message without a check.
  const bubble = page.locator('.h5-chat-user', { hasText: 'Find the cause.' });
  if (wide) { await bubble.hover(); await bubble.locator('.h5-chat-check-mine').click(); }
  else { await bubble.locator('.h5-chat-bubble').tap(); await page.locator('.h5-chat-pop-check').tap(); }
  await page.waitForFunction(() => document.querySelectorAll('.h5-chat-check').length === 2, null, WAIT);
  // A Chinese message without a block: "Say it in English" in the same place.
  const chinese = page.locator('.h5-chat-user', { hasText: CHINESE_BEFORE });
  if (wide) { await chinese.hover(); assert.equal(await chinese.locator('.h5-chat-check-mine').count(), 0); await chinese.locator('.h5-chat-say-english').click(); }
  else { await chinese.locator('.h5-chat-bubble').tap(); await page.locator('.h5-chat-pop-say').tap(); }
  await page.locator('.h5-chat-check[data-kind="translation"]', { hasText: 'Please send me the log.' }).waitFor(WAIT);
  state.model = false;
  await press(t, page.locator('.h5-chat-check-ask').first());
  await page.locator('.h5-chat-ask-setup', { hasText: '\u7ffb\u8bd1\u670d\u52a1' }).waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-ask-settings').count(), 1);
  await closeTalk(t);
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  try {
    for (const wide of [false, true]) {
      for (const run of [flow, again]) {
        const engine = createEngine({ chinese: run === again });
        const server = engine.app.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const base = `http://127.0.0.1:${server.address().port}`;
        try { await run(browser, base, engine, wide); console.log(`ok ${run.name} ${wide ? 'computer' : 'phone'}`); }
        finally { server.closeAllConnections(); server.close(); }
      }
    }
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
