// The quick phrases of the chat view ("Quick phrases" in docs/design/claude-chat-composer.md), in real headless Chromium against a stand-in engine with
// the `/chat` routes of test-support/claude-chat-fixtures.js and the real shared page state (services/page-state.js) on an in-memory database. Claude is
// never started.
// - no row without phrases; the header's More menu opens the editor; adding, editing, moving up, deleting with Undo;
// - the chips: this task's first and tinted, their sizes and tap areas, a tap inserts at the caret with a space and sends nothing, the focus, the held
//   menu (Send now, Edit, Delete) and the right click;
// - a phrase added by an agent shows without a reload; the row is away while "/" or a request card is there; the input box does not move;
// - the classic composer and the Chinese page; the editor as a sheet on a phone and as a panel on a computer.
// SCREENSHOTS=<dir> saves the pictures.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const Database = require('better-sqlite3');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-phrases-'));
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const kit = require('./h5-input-row-kit.cjs');
const { createPageState } = require('../services/page-state');
const { createPageStateRouter } = require('../routes/page-state');
const { createActivityStream } = require('../lib/terminal-activity-stream');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/work/fix-login';
const INSTANCE = '11111111-1111-4111-8111-111111111111';

async function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages(CWD), info: { ...fx.INFO, cwd: CWD } });
  const db = new Database(':memory:');
  db.exec('CREATE TABLE system_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP);');
  const service = createPageState({ db, owner: () => 'me', identity: () => ({ instance_id: INSTANCE, name: 'T01' }), followMs: 20 });
  const terminals = [{ terminal_id: 't1', title: 'Claude 1', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD }];
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/work' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'In progress', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'Fix login', status: 'doing', work_dir: CWD }]));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(terminals));
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1', instance_id: INSTANCE }));
  app.get('/api/translate/config', (req, res) => res.json({ enabled: true, hasApiKey: true, review_before_send: false }));
  const activity = createActivityStream({ activity: () => ({}), subagents: () => ({}), heartbeatMs: 60000 });
  app.get('/api/tasks/terminal-activity/stream', (req, res) => activity.serve(req, res, () => [], { attach: req.query.state === '1' ? send => service.follow('me', text => send('page-state', text)) : null }));
  app.use('/api/page-state', express.json(), createPageStateRouter({ service: () => service, requireAuth: (req, res, next) => { req.session = { user: { login: 'me' } }; next(); }, clientOrigin: (req, res, next) => next() }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  const reset = () => {
    Object.assign(chat, { history: fx.historyMessages(CWD), events: [], pending: [], queue: [], todos: [], tasks: [], usage: null, calls: [], state: 'idle', info: { ...fx.INFO, cwd: CWD } });
    db.prepare('DELETE FROM system_state WHERE key = ?').run('page_state_v1:me');
  };
  return { app, chat, service, reset, db };
}
const sends = engine => engine.chat.calls.filter(call => call.method === 'POST' && call.path.endsWith('/messages'));
const phrasesOf = engine => engine.service.read('me').phrases || [];
async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };

async function openPage(browser, base, { width, height, touch = false, zh = false, storage = {} }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: SHOTS ? (touch ? 3 : 2) : 1, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(zh ? { locale: 'zh-CN' } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.addInitScript(saved => {
    if (window !== window.top || sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  }, { ...(zh ? { 'ta-lang': 'zh' } : {}), ...storage });
  await page.goto(`${base}/h5?openTerminal=local:1:t1`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().shownTarget?.terminalId === 't1' && window.H5UI.get().chat, null, WAIT);
  await page.locator('#h5-terminal .h5-chat-root .h5-chat-md').first().waitFor(WAIT);
  await settled(page);
  const press = locator => (touch ? locator.tap() : locator.click());
  return { context, page, errors, touch, press };
}
const box = page => page.locator('#h5-translate-input');
const chips = page => page.locator('.h5-phrase-chip');
const chipTexts = page => chips(page).allTextContents();
const rect = (page, selector) => page.locator(selector).first().evaluate(node => { const b = node.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; });
const focusIsBox = page => page.evaluate(() => document.activeElement?.id === 'h5-translate-input');
const near = (a, b, eps, message) => assert.ok(Math.abs(a - b) <= eps, `${message}: ${a} vs ${b}`);
// A finger held on a chip.
const hold = async (t, locator) => {
  await locator.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 10, clientY: 10, bubbles: true });
  await t.page.locator('#h5-phrase-menu li').first().waitFor(WAIT);
};

async function openEditorFromMore(t) {
  await t.press(t.page.locator('#h5-header-more'));
  await t.press(t.page.locator('#h5-more-chat-phrases'));
  await t.page.locator('#h5-phrase-editor').waitFor(WAIT);
}
async function addPhrase(t, text, here) {
  const { page } = t;
  await t.press(page.locator('#h5-phrase-add'));
  await page.locator('.h5-phrase-text textarea').first().fill(text);
  if (here) await page.locator('.h5-phrase-form label', { hasText: /This task|\u4ec5\u6b64\u4efb\u52a1/ }).click();
  await t.press(page.locator('#h5-phrase-save'));
}

async function walk(browser, base, engine, view) {
  const { width, touch = false } = view;
  const name = `${touch ? 'phone' : 'computer'}-${width}${view.zh ? '-zh' : ''}${view.storage ? '-classic' : ''}`;
  engine.reset();
  const t = await openPage(browser, base, view);
  const { page } = t;
  assert.equal(await page.locator('.h5-phrases').count(), 0, `${name}: no row without phrases`);
  const before = await rect(page, '#h5-bottom .h5-composer');
  await shot(page, `${name}-empty`);

  // The editor from the More menu; add one for all sessions and two for this task.
  await openEditorFromMore(t);
  assert.equal(await page.locator('#h5-phrase-editor').evaluate(node => (node.closest('.MuiDrawer-root') ? 'sheet' : 'panel')), view.phone ? 'sheet' : 'panel', name);
  await addPhrase(t, '\u5148\u8bbe\u8ba1\u539f\u578b\u518d\u5f00\u53d1', false);
  await addPhrase(t, 'tagent', true);
  await addPhrase(t, '\u5b89\u5353\u7aef', false);
  await addPhrase(t, 'tinput', true);
  await until(() => phrasesOf(engine).length === 4, `${name}: saved on the server`);
  await shot(page, `${name}-editor`);
  // Move up within its group, edit, delete with Undo.
  const row = text => page.locator('.h5-phrase-row', { hasText: text });
  await t.press(row('tinput').locator('.h5-phrase-up'));
  await until(() => phrasesOf(engine).filter(item => item.task).map(item => item.text).join() === 'tinput,tagent', `${name}: moved up`);
  await t.press(row('tagent').locator('.h5-phrase-change'));
  await page.locator('.h5-phrase-text textarea').first().fill('tbrowse');
  await t.press(page.locator('#h5-phrase-save'));
  await until(() => phrasesOf(engine).some(item => item.text === 'tbrowse'), `${name}: edited`);
  await t.press(row('tbrowse').locator('.h5-phrase-remove'));
  await until(() => phrasesOf(engine).length === 3, `${name}: deleted`);
  await t.press(page.locator('.h5-notice-action-button', { hasText: /Undo|\u64a4\u9500/ }).first());
  await until(() => phrasesOf(engine).length === 4, `${name}: undone`);
  await t.press(page.locator('#h5-phrase-done'));
  await page.locator('#h5-phrase-editor').waitFor({ state: 'detached', ...WAIT });

  // The row: this task's first and tinted, directly over the box, as wide as it, the box where it was.
  assert.deepEqual(await chipTexts(page), ['tinput', 'tbrowse', '\u5148\u8bbe\u8ba1\u539f\u578b\u518d\u5f00\u53d1', '\u5b89\u5353\u7aef'], name);
  assert.deepEqual(await chips(page).evaluateAll(nodes => nodes.map(node => node.dataset.scope)), ['task', 'task', 'all', 'all'], name);
  const tint = await chips(page).evaluateAll(nodes => nodes.map(node => getComputedStyle(node.firstElementChild).borderTopColor));
  assert.notEqual(tint[0], tint[2], `${name}: a tinted border for this task`);
  const run = await rect(page, '.h5-phrases');
  const card = await rect(page, '#h5-bottom .h5-composer');
  assert.ok(run.bottom <= card.top + 4 && run.bottom >= card.top - 12, `${name}: the row over the box ${JSON.stringify({ run, card })}`);
  if (!view.storage) { near(run.left, card.left, 1, `${name}: left`); near(run.right, card.right, 1, `${name}: right`); }
  near(card.bottom, before.bottom, 1, `${name}: the box stays at the bottom`);
  near((await rect(page, '.h5-phrase-pill')).height, touch ? 28 : 26, 0.6, `${name}: the chip`);
  near((await rect(page, '.h5-phrase-chip')).height, touch ? 44 : 26 + 8, 0.6, `${name}: the tap area`);
  await shot(page, `${name}-row`);

  // A tap inserts at the caret and sends nothing; a space only where the text does not end in punctuation.
  if (touch) assert.equal(await focusIsBox(page), false, name);
  await t.press(chips(page).nth(0));
  assert.equal(await box(page).inputValue(), 'tinput', name);
  assert.equal(await focusIsBox(page), !touch, `${name}: a computer focuses the box, a finger leaves the keyboard as it was`);
  await t.press(chips(page).nth(3));
  assert.equal(await box(page).inputValue(), 'tinput \u5b89\u5353\u7aef', name);
  await box(page).fill('\u597d\uff0c');
  await t.press(chips(page).nth(1));
  assert.equal(await box(page).inputValue(), '\u597d\uff0ctbrowse', name);
  await box(page).fill('ab cd');
  await box(page).evaluate(node => { node.focus(); node.setSelectionRange(2, 2); });
  await t.press(chips(page).nth(0));
  assert.equal(await box(page).inputValue(), 'ab tinput cd', `${name}: at the caret`);
  assert.equal(await focusIsBox(page), true, `${name}: the focus stays`);
  assert.equal(sends(engine).length, 0, `${name}: nothing was sent`);
  await shot(page, `${name}-inserted`);
  await box(page).fill('');

  // The menu: Send now and Delete.
  if (touch) await hold(t, chips(page).nth(2)); else await chips(page).nth(2).click({ button: 'right' });
  await shot(page, `${name}-menu`);
  await t.press(page.locator('#h5-phrase-send'));
  await until(() => sends(engine).length === 1, `${name}: sent`);
  assert.equal(sends(engine)[0].body.text, '\u5148\u8bbe\u8ba1\u539f\u578b\u518d\u5f00\u53d1', name);
  if (touch) await hold(t, chips(page).nth(2)); else await chips(page).nth(2).click({ button: 'right' });
  await t.press(page.locator('#h5-phrase-edit'));
  await page.locator('#h5-phrase-editor .h5-phrase-text textarea').first().waitFor(WAIT);
  assert.equal(await page.locator('#h5-phrase-editor .h5-phrase-text textarea').first().inputValue(), '\u5148\u8bbe\u8ba1\u539f\u578b\u518d\u5f00\u53d1', name);
  await t.press(page.locator('#h5-phrase-done'));
  if (touch) await hold(t, chips(page).nth(2)); else await chips(page).nth(2).click({ button: 'right' });
  await t.press(page.locator('#h5-phrase-delete'));
  await until(() => phrasesOf(engine).length === 3, `${name}: deleted from the menu`);
  assert.equal((await chips(page).count()), 3, name);

  // An agent adds one: it shows without a reload.
  engine.service.change('me', { phrases: [{ id: 'p-agent', text: 'from an agent', order: 50 }] });
  await page.locator('.h5-phrase-chip', { hasText: 'from an agent' }).waitFor(WAIT);
  // A long phrase is cut with an ellipsis.
  engine.service.change('me', { phrases: [{ id: 'p-long', text: 'x'.repeat(200), order: 60 }] });
  engine.service.change('me', { phrases: Array.from({ length: 6 }, (_, index) => ({ id: `p-more-${index}`, text: `more phrase number ${index}`, order: 70 + index })) });
  const long = page.locator('.h5-phrase-chip', { hasText: 'xxxx' });
  await long.waitFor(WAIT);
  assert.ok((await long.evaluate(node => node.getBoundingClientRect().width)) <= 221, `${name}: at most 220px`);
  assert.ok(await page.locator('.h5-phrases-run').evaluate(node => node.scrollWidth > node.clientWidth), `${name}: the row scrolls`);

  // "/" hides the row without moving the box; a request card removes it.
  const at = await rect(page, '#h5-bottom .h5-composer');
  await box(page).fill('');
  await box(page).focus();
  await box(page).pressSequentially('/');
  await page.locator('#h5-chat-slash-suggest').waitFor(WAIT);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.h5-phrases')).visibility === 'hidden', null, WAIT);
  near((await rect(page, '#h5-bottom .h5-composer')).bottom, at.bottom, 1, `${name}: the box does not move`);
  await box(page).fill('');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.h5-phrases')).visibility === 'visible', null, WAIT);
  engine.chat.pending = [fx.PERMISSION];
  engine.chat.push({ type: 'request', request: fx.PERMISSION });
  await page.locator('.h5-chat-request, #h5-chat-request').first().waitFor(WAIT);
  await page.locator('.h5-phrases').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(t.errors, [], name);
  await t.context.close();
}

(async () => {
  const engine = await createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://localhost:${server.address().port}`;
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await kit.launch();
  try {
    await walk(browser, base, engine, { width: 390, height: 844, touch: true, phone: true });
    await walk(browser, base, engine, { width: 1440, height: 900 });
    await walk(browser, base, engine, { width: 390, height: 844, touch: true, phone: true, storage: { 'h5-input-block': 'off' } });
    await walk(browser, base, engine, { width: 1440, height: 900, storage: { 'h5-input-block': 'off' } });
    await walk(browser, base, engine, { width: 390, height: 844, touch: true, phone: true, zh: true });
    console.log('chat phrases browser checks passed');
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
    engine.db.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
