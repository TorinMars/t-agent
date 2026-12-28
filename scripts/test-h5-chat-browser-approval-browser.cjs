// A browser question in a Claude chat ("In the session" in docs/design/page-attention.md) in real headless Chromium at 390x844 with touch and 1440x900
// with a mouse, against a stand-in engine (test-support/claude-chat-fixtures.js; no browser extension, the activity stream is pushed):
// - the chat's request card on the input box (title, intent, element, site, time left, the three answers), the session waiting (orange), the running
//   step "waiting for you"; "Allow once" posts the answer and the step row follows the call that asked;
// - answered in the browser or on another device: one line that says where, which goes by itself; left to expire: a line with "Got it";
// - Claude's own request at the same time: both cards, the question above; the page in Chinese.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { unmarked } = require('./browser-test-text.cjs');
const fx = require('../test-support/claude-chat-fixtures');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-ask-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const STREAM = '/api/tasks/terminal-activity/stream';
const answers = [];

const request = (extra = {}) => ({
  id: 'ap_chat_1', engine_id: 'e', kind: 'action', risk: 'send', task_id: '1', terminal_id: 't1', browser: 'app',
  session: { name: 'Chat one', task_title: 'SELF-TAGENT', agent: 'claude' }, intent: 'Open the expense report and submit it', after: 'toolu_b1',
  action: { verb: 'click', name: 'Submit for approval', element: 'button' }, site: 'expense.example.com', to_site: null, cause: null,
  created_at: Date.now(), expires_at: Date.now() + 252000, answers: ['deny', 'allow_once', 'allow_always'], ...extra,
});
const ended = (id, extra = {}) => ({
  id, task_id: 1, terminal_id: 't1', kind: 'action', outcome: 'allowed', scope: 'once', by: 'page', verb: 'click', name: 'Submit for approval', n: null,
  http_method: null, site: 'expense.example.com', after: 'toolu_b1', created_at: Date.now() - 5000, at: Date.now(), ...extra,
});

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages('/home/t/tasks/self'), info: { ...fx.INFO, cwd: '/home/t/tasks/self' }, pageSize: 2500 });
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: '/home/t/tasks/self' }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/terminal-activity', (req, res) => res.json({ activity: {}, waiting_kind: {} }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json([{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: '/home/t/tasks/self' }]));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  app.post('/api/browser-approvals/:id/answer', express.json(), (req, res) => { answers.push([req.params.id, req.body.answer]); res.json({ id: req.params.id, outcome: 'allowed', scope: 'once', by: 'page', won: true }); });
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat };
}

const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const push = (page, requests, ends = []) => page.waitForFunction(([url, list, over]) => window.activityStream && window.activityStream.push(url, { activity: { 1: { t1: 'running' } }, subagents: {}, waiting_kind: {}, browser_requests: list, browser_answers: over }), [STREAM, requests, ends], WAIT);
const activity = page => page.evaluate(() => (((window.H5UI.get().terminalActivity.local || {})[1]) || {}).t1 || null);
let seq = 0;
const say = (chat, message) => {
  seq += 1;
  chat.history.push({ uuid: fx.uuid(7000 + seq), type: message.type, message: message.message, parent_tool_use_id: null, timestamp: new Date().toISOString() });
  chat.push({ type: 'sdk', message });
};

async function run(browser, base, chat, wide, lang = 'en') {
  const name = `${wide ? 'computer' : 'phone'}${lang === 'zh' ? '-zh' : ''}`;
  answers.length = 0;
  chat.history = fx.historyMessages('/home/t/tasks/self');
  chat.events.length = 0;
  chat.pending = [];
  const context = await browser.newContext({ ...(wide ? { viewport: { width: 1440, height: 900 } } : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  if (lang === 'zh') await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  await context.addInitScript(activityStreamMock);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/h5`);
  const answerRow = page.locator('#h5-terminal .h5-chat-answer').first();
  await page.waitForTimeout(800);
  await page.keyboard.press('Escape'); // T-Attention may open at start
  await page.waitForTimeout(400);
  if (!(await answerRow.isVisible())) {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")').click();
    const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main');
    await row.or(answerRow).first().waitFor(WAIT);
    if (!(await answerRow.isVisible())) await row.click();
  }
  await answerRow.waitFor(WAIT);
  say(chat, fx.assistant('m-ask', [fx.toolUse('toolu_b1', 'Bash', { command: 'tcli browser click --text Submit', description: 'Open the expense report and submit it' })]));

  // ── The card on the input box ──
  await push(page, [request()]);
  const card = page.locator('.h5-chat-root .h5-ask-card');
  await card.waitFor(WAIT);
  await settled(page);
  assert.equal(await page.locator('#h5-session-request .h5-ask-card').count(), 0, 'a chat draws it itself: not floating over the conversation');
  assert.equal(await page.locator('.h5-browser-request').count(), 0, 'no blue card');
  assert.equal(await activity(page), 'accept', 'the session waits for the person');
  const cardBox = await card.boundingBox();
  const composer = await page.locator('#h5-bottom .h5-composer').boundingBox();
  assert.ok(cardBox.y >= 0 && cardBox.y + cardBox.height <= composer.y + 1, `the card stands on the box: ${JSON.stringify({ cardBox, composer })}`);
  assert.equal(await page.locator('.h5-chat-root .h5-ask-intent').textContent(), 'Open the expense report and submit it');
  if (lang === 'en') {
    assert.equal(await card.locator('.h5-ask-title').textContent(), 'Claude wants to click “Submit for approval” in the browser');
    assert.match(await card.locator('.h5-ask-left').textContent(), /^4:\d\d left to answer$/);
    assert.equal(await card.locator('.h5-ask-element').textContent(), 'ButtonSubmit for approval');
    assert.match(unmarked(await card.locator('.h5-ask-site').textContent()), /^expense\.example\.com · T-Agent Browser/);
    assert.equal(await page.locator('.h5-chat-waiting-you').count(), 1);
  } else {
    assert.deepEqual(await card.locator('.h5-ask-button').allTextContents(), ['\u62d2\u7edd', '\u603b\u662f\u5141\u8bb8\u5728\u6b64\u7f51\u7ad9', '\u5141\u8bb8\u4e00\u6b21']);
  }
  if (!wide) for (const height of await card.locator('.h5-ask-button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().height))) assert.ok(height >= 43.5, '44px to touch');
  await shot(page, `chat-${name}-card.png`);

  // ── Allow once: the answer, then the step row after the call that asked ──
  await (wide ? card.locator('[data-answer="allow_once"]').click() : card.locator('[data-answer="allow_once"]').tap());
  await push(page, [], [ended('ap_chat_1')]);
  chat.push({ type: 'browser_answers', browser_answers: [ended('ap_chat_1')] });
  await card.waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(answers, [['ap_chat_1', 'allow_once']]);
  const step = page.locator('.h5-chat-browser-step');
  await step.waitFor(WAIT);
  assert.equal(await page.locator('.h5-ask-ended').count(), 0, 'an answer given here needs no line');
  if (lang === 'en') assert.equal(unmarked(await step.textContent()), 'Allowed · click “Submit for approval” · expense.example.com');
  await page.waitForFunction(() => !(((window.H5UI.get().terminalActivity.local || {})[1]) || {}).t1 || (((window.H5UI.get().terminalActivity.local || {})[1]) || {}).t1 === 'running', null, WAIT);
  await shot(page, `chat-${name}-answered.png`);

  // ── Answered in the browser, and on another device ──
  for (const [id, by, words, label] of [['ap_chat_2', 'panel', /in the browser/, 'browser'], ['ap_chat_3', 'page', /on another device/, 'device']]) {
    await push(page, [request({ id })]);
    await card.waitFor(WAIT);
    await push(page, [], [ended(id, { by })]);
    const line = page.locator('.h5-ask-ended');
    await line.waitFor(WAIT);
    if (lang === 'en') assert.match(await line.textContent(), words);
    await shot(page, `chat-${name}-elsewhere-${label}.png`);
    await line.waitFor({ state: 'detached', timeout: 6000 });
  }

  // ── Left to expire ──
  await push(page, [request({ id: 'ap_chat_4', expires_at: Date.now() + 30000 })]);
  await card.waitFor(WAIT);
  assert.equal(await card.locator('.h5-ask-left[data-low]').count(), 1, 'the last minute is marked');
  const expired = ended('ap_chat_4', { outcome: 'expired', scope: null, by: 'timer' });
  await push(page, [], [expired]);
  chat.push({ type: 'browser_answers', browser_answers: [ended('ap_chat_1'), expired] });
  await page.locator('.h5-ask-got-it').waitFor(WAIT);
  await page.waitForTimeout(3500);
  assert.equal(await page.locator('.h5-ask-got-it').count(), 1, 'it stays until it is read');
  await shot(page, `chat-${name}-expired.png`);
  await page.locator('.h5-ask-got-it').click();
  await page.locator('.h5-ask-ended').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await page.locator('.h5-chat-browser-step[data-outcome="expired"]').count(), 1);

  // ── With Claude's own request at the same time ──
  chat.ask({ id: 'req1', kind: 'permission', tool_name: 'Bash', input: { command: 'git push' }, suggestions: [] });
  await push(page, [request({ id: 'ap_chat_5' })]);
  await card.waitFor(WAIT);
  const own = page.locator('.h5-chat-request');
  await own.waitFor(WAIT);
  await settled(page);
  const [a, b] = [await card.boundingBox(), await own.boundingBox()];
  assert.ok(a.y + a.height <= b.y + 1, `the browser question stands over Claude's own: ${JSON.stringify({ a, b })}`);
  await shot(page, `chat-${name}-two.png`);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  const { app, chat } = createEngine();
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    await run(browser, base, chat, false);
    await run(browser, base, chat, true);
    await run(browser, base, chat, false, 'zh');
    await run(browser, base, chat, true, 'zh');
    console.log('chat browser approval browser test passed');
  } finally {
    await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
