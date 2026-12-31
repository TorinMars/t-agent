// The Claude chat view ("Claude chat" in docs/design/claude-chat-page.md) in real headless Chromium against a stand-in engine (express on a free
// port) with the `/chat` routes of test-support/claude-chat-fixtures.js; Claude is never started.
// - the reading column and the message shapes; folded thinking, tool runs and a sub-agent; the to-do card; a streamed answer, the running line,
//   Stop, a queued message; the input box, its plus menu and commands, the rows under it with their model and mode menus (the box's geometry is
//   scripts/test-h5-chat-row-browser.cjs); with the switch "Input line over the prompt" off (`classic`) the one-line composer and its status line; permission, question and plan cards; Copy, Retry; the empty chat;
//   the side panel and the phone's sheet with their running and finished tasks; the running step's time, the message actions, the suggested next
//   message and "View changes"; "Jump to latest" with its count; reset, a dropped stream, 2,000 entries of which the last 400 are drawn;
//   1440x900 with a mouse, 390x844 and 360 wide with touch (also with the keyboard's room taken), English and Chinese;
// - a chat of an earlier day on a phone (390, 360 and 320 wide, English and Chinese): a message's dated time under "Jump to latest" never takes its tap;
// - links to T-Agent pages (an answer, a bare address in a Chinese sentence, the person's message; this engine's and a linked engine's private-network
//   address; a chat of this engine and of a linked one; a browser and the Mac app) open in place; every other link is as before.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const { backCloses } = require('./h5-back-helper.cjs');
const { held } = require('./h5-press-helper.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const { measure } = require('../test-support/touch-measure');
const { createPrototypeService } = require('../services/prototype');
const { createPrototypeBackend } = require('../services/prototype-home');
const { createPrototypeRouter } = require('../routes/prototype');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-browser-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/home/t/tasks/self';

function createEngine({ instanceId = '', linkedChat = false } = {}) {
  const chat = fx.createChatStub({ history: fx.historyMessages(CWD), info: { ...fx.INFO, cwd: CWD }, pageSize: 2500 });
  const state = { translated: [], translate: 'ok', gitAsked: 0, addressesAsked: 0, terminals: [{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD }], posts: [] };
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  const protos = express.Router();
  app.use('/api/prototypes', protos);
  app.get('/api/system/own-addresses', (req, res) => { state.addressesAsked += 1; res.json({ port: 3000, urls: ['http://10.8.8.10:3000'], linked: [{ instance_id: 'vps-id', urls: ['http://10.8.8.7:3000'] }] }); });
  // Reading help ("Reading help" in docs/design/claude-chat-page.md; its own flow is scripts/test-h5-chat-reading-help-browser.cjs): no words here.
  app.post('/api/learn/reading-help', (req, res) => res.json({ level: 'B1', level_known: false, words: [], skipped: 0 }));
  app.post('/api/translate/zh-lines', express.json({ limit: '1mb' }), (req, res) => {
    state.translated.push(req.body.text);
    if (state.translate === 'fail') return res.status(504).json({ error: 'Translation timed out; please retry' });
    if (state.translate === 'setup') return res.status(409).json({ error: 'Translation service not configured yet' });
    setTimeout(() => res.json({ blocks: [{ kind: 'paragraph', sentences: [{ en: 'Done.', zh: '\u8fd9\u662f\u8bd1\u6587\uff1a\u6392\u5e8f\u5df2\u4fee\u597d\u3002', pair: true }] }], translated: true }), 150);
  });
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([{ id: 7, name: 'VPS', status: 'online', base_url: 'http://10.0.0.7:14002', enabled: true, ...(instanceId ? { instance_id: instanceId } : {}) }]));
  app.get('/api/remote-servers/7/info', (req, res) => res.json({ capabilities: ['tasks:archive', 'terminal:control', 'terminal:notebook', ...(linkedChat ? ['terminal:claude-chat'] : [])] }));
  app.get('/api/remote-servers/7/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/remote-servers/7/tasks', (req, res) => res.json([{ id: 2, title: 'ON-VPS', status: 'doing', work_dir: '/srv/vps' }]));
  app.get('/api/remote-servers/7/tasks/2/terminals', (req, res) => res.json(linkedChat ? state.terminals : []));
  app.post('/api/remote-servers/7/tasks/2/terminal/ack', (req, res) => res.json({ success: true }));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'SELF-TAGENT', status: 'doing', work_dir: CWD }]));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/api/tasks/1/terminals', (req, res) => res.json(state.terminals));
  app.post('/api/tasks/1/terminals', express.json(), (req, res) => {
    state.posts.push(req.body);
    const row = { terminal_id: `t${state.terminals.length + 1}`, title: req.body.title || 'New', agent: req.body.agent || null, ...(req.body.ui ? { ui: req.body.ui } : {}) };
    state.terminals.push(row);
    res.status(201).json(row);
  });
  app.get('/api/tasks/1/files/git/status', (req, res) => { state.gitAsked += 1; res.json({ files: [], branch: 'main', truncated: false }); });
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  chat.mount(app, '/api/tasks/1/terminals/t2/chat', express);
  if (linkedChat) chat.mount(app, '/api/remote-servers/7/tasks/2/terminals/t1/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, state, chat, protos };
}

// `classic`: the switch "Input line over the prompt" is off in this window, so the chat has the composer and the status line.
async function openPage(browser, base, wide, { classic = false, ...extra } = {}, init = null) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 }, ...(SHOTS ? { deviceScaleFactor: 2 } : {}), ...extra }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}), ...extra });
  const page = await context.newPage();
  const errors = [];
  const sockets = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('websocket', socket => sockets.push(socket.url()));
  pages.push(page);
  if (extra.locale === 'zh-CN') await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  if (classic) await context.addInitScript(() => { try { localStorage.setItem('h5-input-block', 'off'); } catch { /* not the page origin */ } });
  if (init) await context.addInitScript(init);
  await page.goto(`${base}/h5`);
  return { context, page, errors, sockets, wide };
}
async function until(check, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const shot = async (page, name) => { if (SHOTS) { await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const pages = []; // for a picture of what was there when a check failed
const calls = (engine, suffix, method = 'POST') => engine.chat.calls.filter(call => call.method === method && call.path.endsWith(suffix));

async function openChat(t, selector = '#h5-terminal .h5-chat-answer') {
  const { page, wide } = t;
  const shown = page.locator(selector).first();
  if (!(await shown.isVisible().catch(() => false))) {
    await page.waitForTimeout(300); // the start may open the session by itself
    if (!(await shown.isVisible())) {
      if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
      const row = page.locator('#h5-tasks .h5-terminal-row[data-session="t1"] .h5-terminal-main');
      const task = page.locator('#h5-tasks .h5-task-title:text-is("SELF-TAGENT")');
      await task.waitFor(WAIT);
      if (!wide) await settled(page);
      // A tap on the task opens its list, or closes a list that is open: only when the row is not there.
      if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
      await row.or(shown).first().waitFor(WAIT);
      if (!(await shown.isVisible())) await (wide ? row.click() : row.tap());
    }
  }
  await shown.waitFor(WAIT);
  await settled(page);
}
const lines = page => page.locator('.h5-chat-scroll .h5-chat-tool');
const send = async (page, text) => { await page.locator('#h5-translate-input').fill(text); await page.locator('#h5-translate-input').press('Enter'); };

async function turn(engine) {
  engine.chat.setState('running');
  engine.chat.push({ type: 'user', id: 'u-live', text: 'Now add a check for the chunk size.', images: 0, source: 'page' });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-live1', [{ type: 'thinking', thinking: 'Find the build script.' }]) });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-live1', [fx.toolUse('toolu_l1', 'Read', { file_path: `${CWD}/scripts/build-shell.js` })]) });
  engine.chat.push({ type: 'sdk', message: fx.userResult('toolu_l1', 'a\nb\nc') });
}

// The rows Claude Code lists: the short ones first, then the older versions.
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
const listed = (id, name, description, resolved = id, efforts = LEVELS) => ({ id, name, description, resolved, efforts });
const [OPUS, FABLE, SONNET, HAIKU] = ['For complex work and everyday tasks', 'For your toughest challenges', 'Most efficient for simpler tasks', 'Fastest for quick answers'];
const LIST = [
  listed('opus', 'Opus 5.6', OPUS, 'claude-opus-5-6'), listed('fable', 'Fable 5.2', FABLE, 'claude-fable-5-2'),
  listed('sonnet', 'Sonnet 5.6', SONNET, 'claude-sonnet-5-6'), listed('haiku', 'Haiku 5.5', HAIKU, 'claude-haiku-5-5'),
  listed('claude-opus-5-5', 'Opus 5.5', OPUS), listed('claude-haiku-4-5-20251001', 'Haiku 4.5', HAIKU, 'claude-haiku-4-5-20251001', []),
  listed('claude-opus-4-6', 'Opus 4.6', OPUS, 'claude-opus-4-6', ['low', 'medium', 'high', 'max']),
];
const setInfo = (engine, change) => { Object.assign(engine.chat.info, change); engine.chat.push({ type: 'info', info: engine.chat.info }); };
const ids = locator => locator.evaluateAll(nodes => nodes.map(node => node.dataset.model));
const focused = page => page.evaluate(() => document.activeElement && (document.activeElement.id || Object.values(document.activeElement.dataset)[0] || ''));

async function selectorMenu(engine, page) {
  const before = engine.chat.info.models;
  const sent = () => calls(engine, '/settings').map(call => call.body);
  const menu = page.locator('#h5-chat-settings');
  const list = page.locator('#h5-chat-model');
  const sub = page.locator('#h5-chat-submenu');
  const chip = page.locator('#h5-chat-selector');
  const open = async () => { await chip.click(); await menu.waitFor(WAIT); await settled(page); };
  const gone = () => menu.waitFor({ state: 'detached', ...WAIT });
  setInfo(engine, { models: LIST });
  await page.locator('.h5-chat-selector', { hasText: 'Sonnet 5.6' }).waitFor(WAIT);
  await page.mouse.move(2, 2);
  assert.match(await chip.textContent(), /^Sonnet 5\.6 Medium/, 'the model and the effort');
  assert.equal(await chip.evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)', 'plain words, no surface');
  await shot(page, 'chat-selector.png');
  await open();
  // One row per family with its description, a check on the current one; then the rows with a list. A turn runs: from the next answer.
  assert.deepEqual(await ids(list.locator('[data-model]')), ['fable', 'opus', 'sonnet', 'haiku']);
  assert.match(await list.locator('[data-model="fable"]').textContent(), /Fable 5\.2.*For your toughest challenges/);
  assert.deepEqual(await ids(list.locator('[data-model][aria-checked="true"]')), ['sonnet']);
  assert.deepEqual(await list.locator('[id^="h5-chat-"]').evaluateAll(nodes => nodes.map(node => node.id)), ['h5-chat-effort', 'h5-chat-more']);
  assert.match(await page.locator('#h5-chat-effort').textContent(), /Effort.*Medium/);
  assert.equal(await page.locator('.h5-chat-next').count(), 1);
  assert.ok(!(await menu.textContent()).includes('Context'), 'the context use is not here');
  await shot(page, 'chat-menu.png');
  // Resting on a row opens its list beside the menu; on another row it goes.
  await page.locator('#h5-chat-more').hover();
  await sub.waitFor(WAIT);
  assert.deepEqual(await ids(sub.locator('[data-model]')), ['claude-opus-5-5', 'claude-haiku-4-5-20251001', 'claude-opus-4-6']);
  await settled(page);
  const [main, beside] = [await menu.boundingBox(), await sub.boundingBox()];
  assert.ok(beside.x + beside.width <= main.x + 2 || beside.x >= main.x + main.width - 2, `beside the menu (${main.x} ${beside.x})`);
  assert.ok(beside.x >= 0 && beside.x + beside.width <= 1440 && beside.y >= 0 && beside.y + beside.height <= 900, 'on the screen');
  await shot(page, 'chat-menu-more.png');
  await list.locator('[data-model="opus"]').hover();
  await sub.waitFor({ state: 'detached', ...WAIT });
  await page.locator('#h5-chat-effort').hover();
  await sub.waitFor(WAIT);
  await page.keyboard.press('Escape'); // closes the list alone
  await sub.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await menu.count(), 1);
  await page.keyboard.press('Escape');
  await gone();
  // With the keys: down to Effort, Right into its list, Left back to the row, Enter in again, Escape back.
  await open();
  await until(async () => (await focused(page)) === 'sonnet', 'the current model has the focus');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'h5-chat-effort');
  await page.keyboard.press('ArrowRight');
  await until(async () => (await focused(page)) === 'medium', 'the current level');
  await shot(page, 'chat-menu-effort.png');
  await page.keyboard.press('ArrowDown');
  assert.equal(await focused(page), 'high');
  await page.keyboard.press('ArrowLeft');
  await sub.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await focused(page), 'h5-chat-effort');
  await page.keyboard.press('Enter');
  await until(async () => (await focused(page)) === 'medium', 'Enter opens it');
  await page.keyboard.press('Escape');
  await sub.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await focused(page), 'h5-chat-effort');
  await page.keyboard.press('Escape');
  await gone();
  assert.deepEqual(sent(), []);
  // A choice applies it and leaves the menu open. A model of More models is then also the last row of the first list.
  const done = async () => { await page.locator('#h5-chat-model-done').click(); await gone(); };
  await open();
  await page.locator('#h5-chat-more').click();
  await sub.locator('[data-model="claude-opus-4-6"]').click();
  await sub.locator('[data-model="claude-opus-4-6"][aria-checked="true"]').waitFor(WAIT);
  assert.equal(await menu.count(), 1);
  await done();
  await sub.waitFor({ state: 'detached', ...WAIT });
  await page.locator('.h5-chat-selector', { hasText: 'Opus 4.6' }).waitFor(WAIT);
  await open();
  assert.deepEqual(await ids(list.locator('[data-model]')), ['fable', 'opus', 'sonnet', 'haiku', 'claude-opus-4-6']);
  assert.deepEqual(await ids(list.locator('[data-model][aria-checked="true"]')), ['claude-opus-4-6']);
  await page.locator('#h5-chat-effort').click();
  assert.deepEqual(await sub.locator('[data-effort]').evaluateAll(nodes => nodes.map(node => node.dataset.effort)), ['low', 'medium', 'high', 'max']);
  await sub.locator('[data-effort="high"]').click();
  await sub.locator('[data-effort="high"][aria-checked="true"]').waitFor(WAIT);
  await done();
  // The mode is a control of its own beside the model, with a short menu.
  await page.locator('#h5-chat-mode').click();
  const modes = page.locator('#h5-chat-mode-menu');
  await modes.waitFor(WAIT);
  assert.match(await modes.textContent(), /Default.*Claude plans and changes nothing/);
  assert.equal(await modes.locator('[data-mode="bypassPermissions"]').count(), 0, 'not offered unless allowed');
  await shot(page, 'chat-mode-menu.png');
  await modes.locator('[data-mode="plan"]').click();
  await modes.waitFor({ state: 'detached', ...WAIT });
  assert.match(await page.locator('#h5-chat-mode').textContent(), /plan mode on$/);
  assert.deepEqual(sent(), [{ model: 'claude-opus-4-6' }, { effort: 'high' }, { permission_mode: 'plan' }]);
  // A model without effort: the row is off and says why.
  setInfo(engine, { model: 'claude-haiku-4-5-20251001' });
  await page.locator('.h5-chat-selector', { hasText: 'Haiku 4.5' }).waitFor(WAIT);
  await open();
  assert.equal(await page.locator('#h5-chat-effort').getAttribute('aria-disabled'), 'true');
  assert.match(await page.locator('#h5-chat-effort').textContent(), /This model has no effort levels/);
  await shot(page, 'chat-menu-no-effort.png');
  await page.keyboard.press('Escape');
  await gone();
  // Favourite combinations: Fable with Max and Sonnet with High until saved, the third empty; a tap applies both and closes the menu.
  const kept = { model: engine.chat.info.model, effort: engine.chat.info.effort };
  setInfo(engine, { models: LIST, model: 'sonnet', effort: 'high', backend: null });
  await open();
  const slot = n => page.locator(`#h5-chat-settings [data-favourite="${n}"]`);
  assert.deepEqual([await slot(1).textContent(), await slot(2).textContent(), await slot(3).textContent()], ['Fable \u00b7 Max', 'Sonnet \u00b7 High', '']);
  assert.deepEqual([await slot(1).getAttribute('aria-pressed'), await slot(2).getAttribute('aria-pressed')], ['false', 'true']);
  assert.equal((await slot(1).boundingBox()).height, 32);
  await shot(page, 'favourites-menu.png');
  const applied = sent().length;
  await slot(1).click();
  await gone();
  await until(() => sent().length > applied, 'a favourite is sent');
  assert.deepEqual(sent().slice(applied), [{ model: 'fable', effort: 'max' }], 'one call with both');
  await open();
  await slot(3).click(); // empty: the editor
  const editor = page.locator('#h5-chat-favourites-dialog');
  await editor.waitFor(WAIT);
  await gone();
  assert.equal(await page.locator('#h5-chat-favourites-save').isDisabled(), true);
  await page.locator('#h5-chat-favourite-model-3').selectOption('haiku');
  await page.locator('#h5-chat-favourite-effort-3').selectOption('low');
  await page.locator('#h5-chat-favourite-model-2').selectOption('');
  await settled(page);
  await shot(page, 'favourites-dialog.png');
  await page.locator('#h5-chat-favourites-save').click();
  await editor.waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(await page.evaluate(() => [1, 2, 3].map(n => window.TAPageState.get(`h5-chat-combo-${n}`) || null)),
    [null, '{"model":"","effort":""}', '{"model":"haiku","effort":"low"}'], 'only the changed slots are written');
  await open();
  assert.deepEqual([await slot(1).textContent(), await slot(2).textContent(), await slot(3).textContent()], ['Fable \u00b7 Max', '', 'Haiku \u00b7 Low']);
  setInfo(engine, { models: LIST.filter(entry => entry.id !== 'fable') });
  await until(() => slot(1).isDisabled(), 'a model not listed is off');
  assert.match(await slot(1).getAttribute('aria-label'), /does not list this model/);
  await page.locator('#h5-chat-favourites-edit').click();
  await editor.waitFor(WAIT);
  assert.equal(await page.locator('#h5-chat-favourite-model-1').inputValue(), 'fable', 'the stored model stays shown');
  await page.locator('#h5-chat-favourites-cancel').click();
  await editor.waitFor({ state: 'detached', ...WAIT });
  setInfo(engine, { models: LIST, ...kept });
  // Another provider with no list: one line, the effort off, no More models.
  setInfo(engine, { models: [], model: 'glm-9', backend: 'glm' });
  await page.locator('.h5-chat-selector', { hasText: 'glm-9' }).waitFor(WAIT);
  await open();
  assert.equal(await list.locator('[data-model]').count(), 0);
  assert.match(await list.textContent(), /This provider chooses its model itself.*This provider chooses the effort itself/);
  assert.equal(await page.locator('#h5-chat-more').count(), 0);
  await shot(page, 'chat-menu-no-models.png');
  await page.keyboard.press('Escape');
  await gone();
  setInfo(engine, { models: before, model: 'claude-opus-5-6', backend: null });
  await page.locator('#h5-chat-selector[aria-label="Model and effort: Opus 5.6 \u00b7 High"]').waitFor(WAIT);
}

// The chat's text is the terminal's: 13px with a pointer, 12px to touch, computed on the page in an answer of every kind of part and on a step row.
async function textSizes(page, engine, id, text) {
  engine.chat.push({ type: 'sdk', message: fx.assistant(id, [fx.text('## Sizes heading\n\n### Part `with code`\n\nProse with `inline` code.\n\n```js\nconst a = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n')]) });
  const answer = page.locator('.h5-chat-md', { hasText: 'Sizes heading' });
  await answer.locator('pre code .hljs-keyword').waitFor(WAIT);
  const sizes = await answer.evaluate(node => {
    const of = (selector, root = node) => getComputedStyle(selector ? root.querySelector(selector) : root);
    const size = selector => parseFloat(of(selector).fontSize);
    return {
      prose: size(), line: parseFloat(of().lineHeight), h2: size('h2'), h3: size('h3'), headingCode: Math.round(size('h3 code') * 10) / 10,
      inline: size('p code'), block: size('pre'), blockCode: size('pre code'), blockLine: parseFloat(of('pre').lineHeight), table: size('table'),
      step: parseFloat(of('.h5-chat-fold', document).fontSize),
    };
  });
  assert.deepEqual(sizes, {
    prose: text, line: text * 1.5, h2: text + 1, h3: text + 1, headingCode: Math.round((text + 1) * 9) / 10,
    inline: 12, block: text, blockCode: text, blockLine: 20, table: 12, step: 12,
  });
}

// "Send now" on the first queued chip, only while the server says it is possible.
async function sendNowButton(page, engine, name) {
  const posts = () => engine.chat.calls.filter(call => call.method === 'POST' && call.path.endsWith('/now'));
  const before = posts().length;
  const button = page.locator('.h5-chat-send-now');
  engine.chat.push({ type: 'sdk', message: fx.assistant(`m-now-${name}`, [fx.toolUse(`toolu_now_${name}`, 'Bash', { command: 'sleep 30' })]) });
  engine.chat.setQueue([{ id: 'n1', text: 'First now', images: 0, priority: 'next' }, { id: 'n2', text: 'Second now', images: 0, priority: 'next' }]);
  await page.locator('.h5-chat-queued', { hasText: 'Second now' }).waitFor(WAIT);
  assert.equal(await button.count(), 0, 'no button without the field');
  engine.chat.offerSendNow();
  await button.waitFor(WAIT);
  assert.equal(await button.count(), 1);
  assert.equal(await page.locator('.h5-chat-queued').first().locator('.h5-chat-send-now').count(), 1, 'on the first chip');
  assert.equal(await button.textContent(), 'Send now');
  assert.equal(await button.getAttribute('aria-label'), 'Send now: the step that runs goes to the background');
  const box = await button.boundingBox();
  const close = await page.locator('.h5-chat-take-back').first().boundingBox();
  assert.ok(box.x + box.width <= close.x + 1, 'before the take-back button');
  if (name === 'phone') assert.ok(box.height >= 44, `a touch target (${box.height})`);
  else assert.ok(box.height <= 32, `the chip keeps its height (${box.height})`);
  if (SHOTS) await shot(page, `send-now-${name}.png`);
  await button.click();
  await until(() => posts().length === before + 1, 'send now');
  assert.equal(posts().at(-1).path.endsWith('/queue/n1/now'), true);
  engine.chat.offerSendNow(false);
  engine.chat.push({ type: 'sdk', message: fx.userResult(`toolu_now_${name}`, 'moved to the background') });
  engine.chat.handOver('n1');
  engine.chat.handOver('n2');
  await page.locator('.h5-chat-user', { hasText: 'Second now' }).waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-queued').count(), 0);
  assert.equal(posts().length, before + 1);
}

async function computer(browser, base, engine) {
  const t = await openPage(browser, base, true);
  const { page } = t;
  await openChat(t);
  const fold = page.locator('.h5-chat-fold').first();
  assert.match(await fold.textContent(), /^\d+ steps.*Read/);
  assert.match(await page.locator('.h5-chat-fold').nth(1).textContent(), /^\d+ steps.*Edit.*Run/);
  // The column in the middle, at most 760px; the person's message a block on the right, the answer plain text on the left.
  const columnBox = await page.locator('.h5-chat-scroll [data-rows]').boundingBox();
  const area = await page.locator('.h5-chat-scroll').boundingBox();
  assert.ok(columnBox.width <= 760 && Math.abs((columnBox.x + columnBox.width / 2) - (area.x + area.width / 2)) < 8, `a centred column (${columnBox.width})`);
  const bubble = await page.locator('.h5-chat-bubble').first().boundingBox();
  const answer = await page.locator('.h5-chat-answer').first().boundingBox();
  assert.ok(Math.abs((bubble.x + bubble.width) - (columnBox.x + columnBox.width - 16)) < 2 && bubble.width <= columnBox.width * 0.86, 'the message is on the right');
  assert.ok(Math.abs(answer.x - (columnBox.x + 16)) < 2, 'the answer starts at the left');
  assert.equal(await page.locator('.h5-chat-bubble').first().evaluate(node => getComputedStyle(node).borderTopLeftRadius), '8px');
  assert.equal(await page.locator('.h5-chat-md').first().evaluate(node => getComputedStyle(node).fontSize), '13px');
  assert.equal(await page.locator('#h5-terminal .h5-xterm').count(), 0, 'no terminal');
  assert.equal(await page.locator('#h5-keys').count(), 0, 'no key row');
  assert.equal(await page.locator('#h5-term-width').count(), 0, 'no Wide terminal');
  assert.equal(t.sockets.filter(url => url.includes('terminalId=t1')).length, 0, 'no terminal socket');
  assert.match(await page.locator('.h5-chat-md table').first().textContent(), /fetch-vendor/);
  assert.equal(await page.locator('.h5-chat-fold').nth(1).getAttribute('data-failed'), 'true');
  await page.locator('.h5-chat-selector', { hasText: 'Sonnet 5.6' }).waitFor(WAIT);
  assert.equal(await page.locator('#h5-chat-selector').getAttribute('aria-label'), 'Model and effort: Sonnet 5.6 \u00b7 Medium');
  assert.equal(await page.locator('.h5-chat-context').getAttribute('data-percent'), '38');
  assert.equal(await page.locator('#h5-chat-folder').textContent(), CWD.split('/').pop());
  await until(() => calls(engine, '/presence').some(call => call.body.visible === true && typeof call.body.client === 'string'), 'presence');

  // A turn: streamed answer, then the final block in its place.
  await turn(engine);
  engine.chat.push({ type: 'delta', message_id: 'm-live2', index: 0, kind: 'text', text: 'I will add the ' });
  engine.chat.push({ type: 'delta', message_id: 'm-live2', index: 0, kind: 'text', text: 'check.' });
  await page.locator('.h5-chat-answer[data-streaming]', { hasText: 'I will add the check.' }).waitFor(WAIT);
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-live2', [fx.text('I will add the **check** to the build.')]) });
  await page.locator('.h5-chat-answer strong', { hasText: 'check' }).waitFor(WAIT);
  await textSizes(page, engine, 'm-sizes', 13);
  assert.equal(await page.locator('.h5-chat-answer', { hasText: 'I will add' }).count(), 1);
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-live3', [fx.toolUse('toolu_l2', 'Bash', { command: 'node scripts/build-page-bundles.js --check' })]) });
  await page.locator('.h5-chat-status', { hasText: 'Working\u2026' }).waitFor(WAIT);
  await page.locator('.h5-chat-fold', { hasText: 'node scripts/build-page-bundles.js' }).or(lines(page).filter({ hasText: 'node scripts/build-page-bundles.js' })).first().waitFor(WAIT);
  const toolBox = await lines(page).last().locator('.h5-chat-tool-line').boundingBox();
  assert.ok(toolBox.height <= 32, `a tool line is one line (${toolBox.height})`);

  // Open the fold and a failed call's detail; long output is cut.
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = 0; });
  await fold.waitFor(WAIT);
  await fold.click();
  await lines(page).filter({ hasText: 'Find files' }).waitFor(WAIT);
  assert.equal(await page.locator('[data-depth="1"]').count(), 5, 'the opened run stands behind its line');
  await fold.click();
  await fold.click();
  await page.locator('.h5-chat-thinking').first().click();
  await page.getByText('Look at the build script first.').waitFor(WAIT);
  await page.locator('.h5-chat-thinking').first().click();
  await fold.click();
  await page.locator('.h5-chat-fold').nth(1).click();
  assert.match(await page.locator('.h5-chat-note-line', { hasText: 'exit 1' }).textContent(), /exit 1/);
  const edit = lines(page).filter({ hasText: 'Edit' });
  await edit.locator('.h5-chat-tool-line').click();
  assert.equal(await edit.locator('[data-sign="+"]').count(), 2);
  const bash = lines(page).filter({ hasText: 'npm run build' });
  await bash.locator('.h5-chat-tool-line').click();
  await bash.locator('.h5-chat-more', { hasText: 'Show 20 more lines' }).click();
  await bash.getByText('chunk 60 written').waitFor(WAIT);
  await bash.locator('.h5-chat-tool-line').click();
  if (await page.locator('.h5-chat-latest').count()) await page.locator('.h5-chat-latest').click();
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.locator('.h5-chat-latest').waitFor({ state: 'detached', ...WAIT });
  await shot(page, 'chat-computer.png');

  // Stop, and a message sent while the turn runs waits and is taken back.
  await page.locator('#h5-translate-input').fill('x');
  assert.equal(await page.locator('#h5-translate-input').getAttribute('placeholder'), 'Enter to queue');
  assert.equal(await page.locator('#h5-translate-send').isVisible(), true, 'Send beside Stop');
  await page.locator('#h5-translate-input').fill('');
  // The two-row box keeps the send mark's place: a dim ring with nothing to send.
  await page.locator('#h5-translate-send[aria-disabled="true"]:not([data-shown])').waitFor(WAIT);
  await page.locator('#h5-chat-stop').click();
  await until(() => calls(engine, '/interrupt').length === 1, 'interrupt');
  await send(page, 'Also update the docs.');
  await page.locator('.h5-chat-queued', { hasText: 'Also update the docs.' }).waitFor(WAIT);
  await page.waitForFunction(() => document.getElementById('h5-translate-input').value === '', null, WAIT);
  assert.equal(calls(engine, '/messages')[0].body.text, 'Also update the docs.');
  assert.match(calls(engine, '/messages')[0].body.id, /^[0-9a-f-]{36}$/);
  await page.locator('.h5-chat-take-back').click();
  await page.locator('.h5-chat-queued').waitFor({ state: 'detached', ...WAIT });
  assert.equal(calls(engine, `/queue/${calls(engine, '/messages')[0].body.id}`, 'DELETE').length, 1);
  assert.equal(await page.getByText('Also update the docs.').count(), 0);
  // "Edit" of a waiting message takes it back and puts it into the box, before a draft.
  await send(page, 'Fix teh docs.');
  await page.locator('.h5-chat-queued', { hasText: 'Fix teh docs.' }).waitFor(WAIT);
  await page.locator('#h5-translate-input').fill('and more');
  await page.locator('.h5-chat-edit-queued').click();
  await page.locator('.h5-chat-queued').waitFor({ state: 'detached', ...WAIT });
  await page.waitForFunction(() => document.getElementById('h5-translate-input').value === 'Fix teh docs.\n\nand more', null, WAIT);
  await page.locator('#h5-translate-input').fill('');
  // With pictures: they are read while the message waits. When they cannot be had it stays queued.
  engine.chat.setQueue([{ id: 'qp', text: 'With a picture.', images: 1, priority: 'next' }]);
  await page.locator('.h5-chat-queued', { hasText: 'With a picture.' }).waitFor(WAIT);
  engine.chat.noPictures = true;
  await page.locator('.h5-chat-edit-queued').click();
  await page.getByText('The pictures of this message cannot be put back. It stays queued.').first().waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-queued').count(), 1);
  engine.chat.noPictures = false;
  await page.locator('.h5-chat-edit-queued').click();
  await page.locator('.h5-chat-image').waitFor(WAIT);
  await page.locator('#h5-chat-images button').click();
  await page.locator('#h5-translate-input').fill('');
  // Too late: Claude has it, the box stays.
  await send(page, 'Already gone.');
  await page.locator('.h5-chat-queued', { hasText: 'Already gone.' }).waitFor(WAIT);
  const gone = engine.chat.queue.splice(0);
  await page.locator('#h5-translate-input').fill('my draft');
  await page.locator('.h5-chat-edit-queued').click();
  await page.getByText('Claude already has this message.').first().waitFor(WAIT);
  assert.equal(await page.locator('#h5-translate-input').inputValue(), 'my draft');
  assert.equal(gone.length, 1);
  engine.chat.setQueue([]);
  await page.locator('#h5-translate-input').fill('');
  // Handed to Claude: the queued row becomes a message.
  await send(page, 'Then run the tests.');
  await page.locator('.h5-chat-queued', { hasText: 'Then run the tests.' }).waitFor(WAIT);
  engine.chat.handOver(engine.chat.queue[0].id);
  await page.locator('.h5-chat-user', { hasText: 'Then run the tests.' }).waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-queued').count(), 0);
  await sendNowButton(page, engine, 'computer');

  // Requests, one after another.
  engine.chat.setState('waiting');
  engine.chat.ask(fx.PERMISSION);
  engine.chat.ask(fx.QUESTION);
  await page.locator('.h5-chat-request[data-kind="permission"]').waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-request-count').textContent(), 'Bash \u00b7 1 of 2');
  assert.equal(await page.locator('#h5-translate-input').getAttribute('placeholder'), 'You can also reply to Claude directly\u2026');
  const card = await page.locator('.h5-chat-request').boundingBox();
  const field = await page.locator('#h5-bottom').boundingBox();
  assert.ok(Math.abs((card.y + card.height) - field.y) < 2, 'the card sits on the bottom');
  await page.locator('.h5-chat-status', { hasText: 'Waiting for your permission' }).waitFor(WAIT);
  await shot(page, 'chat-computer-request.png');
  await page.locator('.h5-chat-always').click();
  await page.locator('.h5-chat-always-project').waitFor(WAIT);
  await page.keyboard.press('Escape');
  await page.locator('.h5-chat-allow').click();
  await page.locator('.h5-chat-request[data-kind="question"]').waitFor(WAIT);
  assert.deepEqual(calls(engine, '/requests/req-1')[0].body, { decision: 'allow', remember: 'no' });
  assert.equal(await page.locator('.h5-chat-submit').isDisabled(), true);
  await page.locator('.h5-chat-option', { hasText: 'pnpm' }).click();
  await page.locator('.h5-chat-option', { hasText: 'Unit tests' }).click();
  await page.locator('.h5-chat-option', { hasText: 'Lint' }).click();
  await shot(page, 'chat-computer-question.png');
  await page.locator('.h5-chat-submit').click();
  await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(calls(engine, '/requests/req-2')[0].body.answers, { 'Which package manager should the script use?': 'pnpm', 'Which checks should run?': ['Unit tests', 'Lint'] });
  engine.chat.ask(fx.PLAN);
  await page.locator('.h5-chat-request[data-kind="plan"] .h5-chat-md li').first().waitFor(WAIT);
  const planBox = await page.locator('.h5-chat-plan').boundingBox();
  assert.ok(planBox.height <= (await page.locator('.h5-chat-root').boundingBox()).height / 2 + 1, 'the plan is at most half the view');
  await shot(page, 'chat-computer-plan.png');
  await page.locator('.h5-chat-approve').click();
  await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(calls(engine, '/requests/req-3')[0].body, { decision: 'allow', remember: 'no', mode_after: 'default' });
  // Resolved on another device.
  engine.chat.ask({ ...fx.PERMISSION, id: 'req-9' });
  await page.locator('.h5-chat-request').waitFor(WAIT);
  engine.chat.resolve('req-9', 'denied');
  await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });

  await selectorMenu(engine, page);

  // "+" opens the file picker at once; a right click on the box has every tool; "/" has the session's commands and the saved ones.
  const chosen = page.waitForEvent('filechooser', WAIT);
  await page.locator('#h5-line-tools').click();
  await chosen;
  assert.equal(await page.locator('#h5-chat-plus-menu:not(.MuiModal-hidden)').count(), 0, 'no menu at the plus');
  await page.locator('#h5-translate-input').click({ button: 'right' });
  for (const id of ['h5-chat-add-image', 'h5-chat-commands', 'h5-chat-add-commands', 'h5-chat-add-docs', 'h5-chat-add-recent', 'h5-attention', 'h5-translate-button']) await page.locator(`#${id}`).waitFor(WAIT);
  assert.match(await page.locator('.h5-chat-context-line').textContent(), /38% used.*76k \/ 200k/);
  assert.equal(await page.locator('#h5-line-mic').isVisible(), true);
  assert.deepEqual(await page.locator('#h5-image, #h5-design, #h5-cycle, #h5-more, #h5-commands').evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().width > 1).map(node => `${node.id} ${node.getBoundingClientRect().width}`)), [], 'the old tool row is gone');
  await page.keyboard.press('Escape');
  await page.locator('#h5-translate-input').click({ button: 'right' });
  await page.locator('#h5-chat-commands').click();
  await page.locator('.h5-chat-command', { hasText: '/review' }).click();
  await page.waitForFunction(() => document.getElementById('h5-translate-input').value.startsWith('/review'), null, WAIT);
  await page.locator('#h5-translate-input').fill('');
  // Typing "/" at the start offers them too: the keys stay in the box.
  await page.locator('#h5-translate-input').pressSequentially('/');
  const offered = page.locator('#h5-chat-slash-suggest .h5-chat-suggest');
  await offered.first().waitFor(WAIT);
  const own = page.locator('#h5-chat-slash-suggest .h5-chat-suggest:not([data-saved])');
  const saved = page.locator('#h5-chat-slash-suggest .h5-chat-suggest[data-saved]');
  assert.equal(await own.count(), 2);
  assert.ok((await saved.count()) > 0, 'the saved commands follow');
  await shot(page, 'chat-slash.png');
  const first = await saved.first().locator('span').first().textContent();
  await saved.first().click();
  await page.waitForFunction(value => document.getElementById('h5-translate-input').value === value, first, WAIT);
  await page.locator('#h5-translate-input').fill('');
  await page.locator('#h5-translate-input').pressSequentially('/');
  await page.locator('#h5-translate-input').pressSequentially('te');
  await until(async () => (await offered.count()) === 1, 'filtered');
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => document.getElementById('h5-translate-input').value === '/test ', null, WAIT);
  assert.equal(await offered.count(), 0);
  await page.locator('#h5-translate-input').fill('');
  await page.locator('#h5-translate-input').pressSequentially('/re');
  await offered.first().waitFor(WAIT);
  await page.keyboard.press('Escape');
  await page.locator('#h5-chat-slash-suggest').waitFor({ state: 'detached', ...WAIT });
  assert.equal(await page.locator('#h5-translate-input').inputValue(), '/re');
  await page.locator('#h5-translate-input').fill('');
  await page.locator('#h5-translate-input').pressSequentially('/re');
  await offered.first().waitFor(WAIT);
  await backCloses(page, '#h5-chat-slash-suggest', '#h5-translate-input');
  assert.equal(await page.locator('#h5-translate-input').inputValue(), '/re');
  await page.locator('#h5-translate-input').fill('a /');
  assert.equal(await offered.count(), 0, 'only at the start');
  await page.locator('#h5-translate-input').fill('');

  // The stream drops and comes back after the last event.
  const opened = engine.chat.opened;
  const last = engine.chat.seq;
  engine.chat.drop();
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-after', [fx.text('Back after the reconnect.')]) });
  await page.getByText('Back after the reconnect.').waitFor(WAIT);
  assert.ok(engine.chat.opened > opened);
  assert.ok(calls(engine, '/events', 'GET').at(-1).after >= last);

  // A short break says nothing; "Reconnecting" is said after 3 s away, and goes when the stream is back.
  const reconnecting = page.locator('.h5-chat-status', { hasText: 'Reconnecting' });
  const lost = Date.now();
  engine.chat.refuse = true;
  engine.chat.drop();
  await page.waitForTimeout(2000);
  assert.equal(await reconnecting.count(), 0, 'nothing of a short break');
  await reconnecting.waitFor(WAIT);
  assert.ok(Date.now() - lost >= 3000, 'after 3 s');
  engine.chat.refuse = false;
  await reconnecting.waitFor({ state: 'detached', ...WAIT });

  // A reset loads everything again.
  engine.chat.setState('idle');
  engine.chat.history = fx.historyMessages(CWD).slice(0, 2);
  engine.chat.events = [];
  engine.chat.reset();
  await page.getByText('Back after the reconnect.').waitFor({ state: 'detached', ...WAIT });
  await page.getByText('How does the page get built?').waitFor(WAIT);

  // 2,000 entries: few rows in the DOM, and both ends can be reached.
  engine.chat.history = Array.from({ length: 2000 }, (_, i) => ({ uuid: fx.uuid(5000 + i), type: i % 2 ? 'assistant' : 'user', parent_tool_use_id: null, timestamp: new Date(fx.at(i)).toISOString(), message: i % 2 ? { id: `big${i}`, role: 'assistant', content: [fx.text(`Answer number ${i}.`)] } : { role: 'user', content: `Question number ${i}.` } }));
  engine.chat.events = [];
  engine.chat.reset();
  await page.getByText('Answer number 1999.').waitFor(WAIT);
  const rows = () => page.locator('.h5-chat-scroll [data-key]').count();
  assert.ok(await rows() <= 400, `the end of the transcript only (${await rows()})`);
  // Read upward: more rows are drawn at the top until the first one.
  await until(async () => {
    await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = 0; });
    return page.getByText('Question number 0.').isVisible();
  }, 'the start of the transcript', 20000);
  await page.locator('.h5-chat-latest').click();
  await page.getByText('Answer number 1999.').waitFor(WAIT);

  // One kind of Claude session: the chat is a view of it (scripts/test-h5-view-switch-browser.cjs), not a choice of its own.
  await page.locator('#h5-tasks .h5-task-row:has(.h5-task-title:text-is("SELF-TAGENT")) .h5-task-add').click();
  await page.locator('#h5-new-session #h5-term-menu-actions button').first().waitFor(WAIT);
  const labels = await page.locator('#h5-new-session #h5-term-menu-actions button .h5-choice-label').allTextContents();
  assert.deepEqual(labels.slice(0, 2), ['Claude', 'Terminal']);
  assert.equal(labels.some(label => /chat/i.test(label)), false, 'no chat choice');
  await page.keyboard.press('Escape');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// Every control on the screen owns a 44px circle around its centre (what takes the tap there, not only its box). The input box's controls and the two rows under it stand
// close and share the room between them: their reach is checked in scripts/test-h5-chat-row-browser.cjs.
const ROW_CONTROL = /^(Type in the input line|Message to Claude|Tools|Voice input|Stop|Permission mode|Plan usage|Model and effort|Translate|Working|Starting|Waiting|Reconnecting|Running|Continue|\d+ (background|subagent))/;
async function fingertips(page, state) {
  await settled(page);
  const inRow = await page.locator('#h5-bottom[data-block="chat"]').count();
  const rows = await page.evaluate(measure, 44);
  assert.deepEqual(rows.filter(row => !row.inline && row.misses.length && !(inRow && ROW_CONTROL.test(row.name))).map(row => `${row.name} ${row.w}x${row.h} ${row.misses.join(' ')}`), [], `${state}: 44px targets`);
  return rows;
}

async function phone(browser, base, engine) {
  engine.chat.history = fx.historyMessages(CWD);
  engine.chat.events = [];
  engine.chat.pending = [];
  engine.chat.state = 'idle';
  const t = await openPage(browser, base, false);
  const { page } = t;
  await openChat(t);
  assert.equal(await page.locator('#h5-keys').count(), 0);
  assert.equal(await page.locator('[data-action="keyboard"], [data-action="draft"]').count(), 0);
  assert.equal(await page.locator('#h5-translate-input').isVisible(), true, 'the box is always there');
  await turn(engine);
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-p', [fx.text('I will add the check to `scripts/build-page-bundles.js` and run it.')]) });
  await page.getByText('run it.').waitFor(WAIT);
  await textSizes(page, engine, 'm-sizes-touch', 12);
  // The turn's two steps are one folded line; opened, its rows are 44px to touch.
  const folded = page.locator('.h5-chat-fold').last();
  assert.match(await folded.textContent(), /2 steps.*Thought.*Read/);
  await folded.tap();
  const tool = await lines(page).last().locator('.h5-chat-tool-line').boundingBox();
  assert.ok(tool.height >= 44, `44px rows in touch mode (${tool.height})`);
  await folded.tap();
  await page.locator('#h5-chat-selector').waitFor(WAIT);
  await page.locator('#h5-translate-input').fill('x');
  await fingertips(page, 'a turn');
  await shot(page, 'chat-phone.png');
  await page.locator('#h5-translate-input').fill('');
  await sendNowButton(page, engine, 'phone');
  const models = engine.chat.info.models;
  setInfo(engine, { models: LIST });
  await page.locator('#h5-chat-selector').tap();
  await page.locator('#h5-chat-settings [data-favourite="1"]').waitFor(WAIT);
  assert.ok((await page.locator('#h5-chat-settings [data-favourite="1"]').boundingBox()).height >= 44);
  await settled(page);
  await shot(page, 'favourites-phone.png');
  await page.locator('#h5-chat-favourites-edit').tap();
  await page.locator('#h5-chat-favourites-dialog').waitFor(WAIT);
  await page.locator('#h5-chat-settings').waitFor({ state: 'detached', ...WAIT });
  await settled(page);
  await shot(page, 'favourites-phone-dialog.png');
  await page.goBack(); // the system's Back closes the dialog
  await page.locator('#h5-chat-favourites-dialog').waitFor({ state: 'detached', ...WAIT });
  setInfo(engine, { models });
  await page.locator('#h5-chat-selector').tap();
  // The sheet shows a row's list in place, under a back arrow; Back returns to the first list; a choice leaves the sheet open, Done closes it.
  await page.locator('#h5-chat-effort').tap();
  await page.locator('#h5-chat-back').waitFor(WAIT);
  assert.equal(await page.locator('#h5-chat-model').count(), 0, 'in place of the first list');
  assert.equal(await page.locator('.MuiDrawer-root').count(), 1, 'no sheet over a sheet');
  for (const box of [await page.locator('#h5-chat-back').boundingBox(), await page.locator('#h5-chat-submenu [data-effort="high"]').boundingBox()]) assert.ok(box.height >= 44);
  await page.locator('#h5-chat-back').tap();
  await page.locator('#h5-chat-model').waitFor(WAIT);
  await page.locator('#h5-chat-effort').tap();
  await page.locator('#h5-chat-submenu [data-effort="high"]').waitFor(WAIT);
  await page.goBack(); // the system's Back: to the first list, the sheet stays
  await page.locator('#h5-chat-model').waitFor(WAIT);
  await page.locator('#h5-chat-effort').tap();
  await page.locator('#h5-chat-submenu [data-effort="high"]').tap();
  await page.locator('#h5-chat-submenu [data-effort="high"][aria-checked="true"]').waitFor(WAIT);
  assert.ok((await page.locator('#h5-chat-model-done').boundingBox()).height >= 44);
  await page.locator('#h5-chat-model-done').tap();
  await page.locator('#h5-chat-settings').waitFor({ state: 'detached', ...WAIT });
  await page.locator('#h5-chat-mode').tap();
  await page.locator('#h5-chat-mode-menu').waitFor(WAIT);
  await settled(page);
  await shot(page, 'chat-phone-mode.png');
  await page.locator('#h5-chat-mode-menu [data-mode="acceptEdits"]').tap();
  await until(() => calls(engine, '/settings').some(call => call.body.permission_mode === 'acceptEdits'), 'mode from the phone');
  await page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached', ...WAIT });
  engine.chat.setState('waiting');
  engine.chat.ask(fx.PERMISSION);
  await page.locator('.h5-chat-request').waitFor(WAIT);
  const composer = await page.locator('#h5-translate-input').boundingBox();
  assert.ok(composer.y + composer.height <= 844, 'the composer stays on screen');
  for (const button of await page.locator('.h5-chat-actions button').all()) assert.ok((await button.boundingBox()).height >= 44);
  await shot(page, 'chat-phone-request.png');
  await page.locator('.h5-chat-allow').tap();
  await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });
  engine.chat.ask(fx.PLAN);
  await page.locator('.h5-chat-request[data-kind="plan"]').waitFor(WAIT);
  assert.ok((await page.locator('#h5-translate-input').boundingBox()).y < 844);
  await shot(page, 'chat-phone-plan.png');
  engine.chat.resolve('req-3');
  await page.locator('#h5-translate-input').fill('Looks good.');
  await page.locator('#h5-translate-input').press('Enter');
  await until(() => calls(engine, '/messages').some(call => call.body.text === 'Looks good.'), 'sent from the phone');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

async function chinese(browser, base, engine) {
  engine.chat.history = fx.historyMessages(CWD);
  engine.chat.events = [];
  engine.chat.pending = [];
  engine.chat.queue = [];
  engine.chat.state = 'idle';
  const t = await openPage(browser, base, false, { locale: 'zh-CN' });
  const { page } = t;
  await openChat(t);
  await turn(engine);
  engine.chat.ask(fx.QUESTION);
  await page.locator('.h5-chat-submit', { hasText: '\u63d0\u4ea4' }).waitFor(WAIT);
  assert.match(await page.locator('.h5-chat-fold').first().textContent(), /\d+ \u6b65.*\u8bfb\u53d6/);
  engine.chat.setState('waiting');
  await page.locator('.h5-chat-status', { hasText: '\u7b49\u4f60\u56de\u7b54' }).waitFor(WAIT);
  await shot(page, 'chat-phone-zh.png');
  // Time spans are worded in Chinese, also inside what is not translated by the page's observer.
  assert.ok(!/\d(s|m \d+s)(\s|$)/.test(await page.locator('.h5-chat-scroll').innerText()), 'no English time span');
  // At 360 wide the four buttons of a permission and the composer's row fit, in Chinese and nothing cut.
  engine.chat.pending = [];
  engine.chat.resolve(fx.QUESTION.id, 'denied');
  engine.chat.ask(fx.PERMISSION);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.locator('.h5-chat-request[data-kind="permission"] .h5-chat-allow').waitFor(WAIT);
  await settled(page);
  const buttons = await page.locator('.h5-chat-actions button, #h5-bottom button').evaluateAll(nodes => nodes.filter(node => node.getBoundingClientRect().width > 1)
    .map(node => ({ name: node.id || node.textContent, right: node.getBoundingClientRect().right, left: node.getBoundingClientRect().left, cut: Boolean(node.closest('.h5-chat-actions')) && node.scrollWidth > node.clientWidth + 1 })));
  assert.ok(buttons.length >= 9, `buttons ${buttons.length}`);
  assert.deepEqual(buttons.filter(button => button.cut || button.left < 0 || button.right > 360), []);
  await shot(page, 'chat-phone-zh-360.png');
  setInfo(engine, { models: LIST });
  await page.locator('#h5-chat-selector').tap();
  await page.locator('#h5-chat-model [data-model="opus"]', { hasText: '\u9002\u5408\u590d\u6742\u5de5\u4f5c' }).waitFor(WAIT);
  await page.locator('#h5-chat-more', { hasText: '\u66f4\u591a\u6a21\u578b' }).waitFor(WAIT);
  await page.keyboard.press('Escape');
  await page.locator('#h5-chat-settings').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// What folds, the foot of an answer, the panel, the pill and the empty chat.
async function parts(browser, base, engine, wide, width = 390) {
  Object.assign(engine.chat, { history: fx.workMessages(CWD), events: [], pending: [], queue: [], state: 'idle', info: { ...fx.INFO, cwd: CWD },
    todos: [{ id: '1', content: 'Reproduce the failure', status: 'completed' }, { id: '2', content: 'Find the cause', status: 'completed' }, { id: '3', content: 'Fix the sort', status: 'in_progress' }, { id: '4', content: 'Run the tests', status: 'pending' }],
    tasks: [{ id: 'bg1', type: 'local_bash', description: 'npm run watch', status: 'running', background: true, started_at: Date.now() - 60000, ended_at: null, summary: null }],
    usage: { context: null, session: {}, last_turn: { input_tokens: 12000, output_tokens: 400, cost_usd: 0.09, duration_ms: 34000 } } });
  const t = await openPage(browser, base, wide, wide ? { permissions: ['clipboard-read', 'clipboard-write'] } : { viewport: { width, height: 844 } });
  const { page } = t;
  const press = locator => (wide ? locator.click() : locator.tap());
  await openChat(t);
  const card = page.locator('.h5-chat-todos');
  assert.match(await card.textContent(), /To-dos 2\/4/);
  assert.equal(await card.locator('.h5-chat-todo').count(), 1, 'collapsed to the current item');
  await press(card.locator('.h5-chat-todos-head'));
  assert.equal(await card.locator('.h5-chat-todo').count(), 4);
  await press(card.locator('.h5-chat-todos-head'));
  const agent = page.locator('.h5-chat-tool[data-agent]');
  assert.match(await agent.textContent(), /Sub-agent\u00b7 Explore: Find the sorting code \u00b7 2 steps/);
  await press(agent.locator('.h5-chat-tool-line'));
  await page.locator('[data-depth="1"]', { hasText: 'sortSessions' }).waitFor(WAIT);
  await press(agent.locator('.h5-chat-tool-line'));
  assert.equal(await page.locator('.h5-chat-spent').textContent(), 'Took 34s \u00b7 12.4k tokens \u00b7 $0.09');
  assert.equal(await page.locator('.h5-chat-foot').count(), 1, 'only the very last answer keeps a row');
  assert.equal(await page.locator('.h5-chat-foot .h5-chat-copy-answer').isVisible(), true, 'the last answer shows its actions');
  // To touch Copy, "Reading help" and Retry are 32 x 44px each, the Copy icon on the text's edge; with a pointer they are the small icon buttons.
  const foot = await page.locator('.h5-chat-foot').evaluate(node => {
    const box = element => element.getBoundingClientRect();
    const [copy, help, retry] = ['.h5-chat-copy-answer', '.h5-chat-help', '.h5-chat-retry'].map(name => node.querySelector(name));
    const text = box([...document.querySelectorAll('.h5-chat-answer')].pop().firstElementChild);
    return { sizes: [copy, help, retry].map(button => [box(button).width, box(button).height]), order: box(copy).x < box(help).x && box(help).x < box(retry).x, edge: box(copy.querySelector('svg')).x - text.x, height: box(node).height };
  });
  const { edge, ...measured } = foot;
  assert.ok(Math.abs(edge) <= 2, `the Copy icon is on the text's edge: ${edge}`);
  assert.deepEqual(measured, wide ? { sizes: [[26, 26], [26, 26], [26, 26]], order: true, height: 32 } : { sizes: [[32, 44], [32, 44], [32, 44]], order: true, height: 36 });
  if (wide) {
    await page.locator('.h5-chat-answer').last().hover();
    await page.locator('.h5-chat-foot .h5-chat-copy-answer').click();
    await until(async () => (await page.evaluate(() => navigator.clipboard.readText())).includes('Two sessions'), 'copied');
  }
  // The whole translation, offered without reading help: under the last answer, hidden and shown again without a second request; a failure with Retry;
  // no translator set up.
  assert.equal(await page.locator('.h5-chat-foot .h5-chat-translate').count(), 1);
  assert.equal(await page.locator('.h5-chat-foot .h5-chat-help').getAttribute('aria-pressed'), 'false');
  const translate = page.locator('.h5-chat-foot .h5-chat-translate');
  const translation = page.locator('.h5-chat-translation');
  engine.state.translated = [];
  engine.state.translate = 'fail';
  await press(translate);
  await page.locator('.h5-chat-translate-failed').waitFor(WAIT);
  await shot(page, `translate-failed-${wide ? 'computer' : 'phone'}.png`);
  engine.state.translate = 'setup';
  await press(page.locator('.h5-chat-translate-retry'));
  await page.locator('.h5-chat-translate-setup').waitFor(WAIT);
  await shot(page, `translate-setup-${wide ? 'computer' : 'phone'}.png`);
  await press(page.locator('.h5-chat-translate-dismiss'));
  await page.locator('.h5-chat-translate-setup').waitFor({ state: 'detached', ...WAIT });
  engine.state.translate = 'ok';
  engine.state.translated = [];
  await press(translate);
  await page.locator('.h5-chat-translating').waitFor(WAIT);
  await translation.waitFor(WAIT);
  assert.match(await translation.textContent(), /Chinese translation.*\u8fd9\u662f\u8bd1\u6587/s);
  assert.equal(await translate.getAttribute('aria-pressed'), 'true');
  const asked = engine.state.translated.length;
  assert.ok(asked >= 1 && engine.state.translated.every(text => !text.includes('```')), 'code blocks are not sent');
  await settled(page);
  await shot(page, `translate-done-${wide ? 'computer' : 'phone'}.png`);
  await press(translate);
  await translation.waitFor({ state: 'detached', ...WAIT });
  await press(translate);
  await translation.waitFor(WAIT);
  assert.equal(engine.state.translated.length, asked, 'kept, not asked again');
  await press(translate);
  // To touch, the actions of the person's message are a bottom sheet (edit, rewind, fork and copy: scripts/test-h5-chat-history-browser.cjs).
  if (!wide) {
    await page.locator('.h5-chat-bubble').first().tap();
    await backCloses(page, '.h5-chat-pop', '.h5-chat-bubble');
  }
  const before = calls(engine, '/messages').length;
  await press(page.locator('.h5-chat-retry'));
  await until(() => calls(engine, '/messages').length === before + 1, 'retry');
  assert.equal(calls(engine, '/messages').at(-1).body.text, 'One test fails. Find out why.');

  // The panel beside the session area (a computer), or the panel from the right, from the count (a phone).
  const session = await page.locator('#h5-terminal').boundingBox();
  if (wide) await page.locator('#h5-chat-panel-button').click();
  else await page.locator('#h5-chat-tasks').tap();
  const panel = page.locator('#h5-chat-panel');
  await panel.waitFor(WAIT);
  if (wide) {
    await until(async () => (await page.locator('#h5-terminal').boundingBox()).width <= session.width - 300, 'the session area is narrower');
    assert.equal((await panel.boundingBox()).width, 320);
  } else await settled(page);
  if (wide) {
    // The focus goes into the panel; Escape in the box stays the box's; Escape in the panel closes it and gives the focus back to the button that opened it.
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-chat-panel-close', null, WAIT);
    await page.locator('#h5-translate-input').focus();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert.equal(await panel.count(), 1, 'Escape in the box leaves the panel');
    await page.locator('#h5-chat-panel-close').focus();
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'detached', ...WAIT });
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-chat-panel-button', null, WAIT);
    await page.locator('#h5-chat-panel-button').click();
    await panel.waitFor(WAIT);
  }
  await press(panel.getByRole('tab', { name: 'To-dos 2/4' }));
  assert.equal(await panel.locator('.h5-chat-todo').count(), 4);
  await press(panel.getByRole('tab', { name: 'Background tasks 1' }));
  assert.equal(await panel.locator('.h5-chat-panel-head span').first().textContent(), 'Running 1');
  assert.match(await panel.locator('.h5-chat-panel-card[data-state="running"]').textContent(), /shell1m \d+snpm run watch/);
  assert.match(await panel.locator('.h5-chat-panel-finished .h5-chat-panel-card[data-state="done"]').textContent(), /Find the sorting code/);
  if (wide) await page.locator('#h5-chat-panel-close').click();
  else await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached', ...WAIT });

  // "Jump to latest" counts what came while reading up.
  Object.assign(engine.chat, { history: [...fx.historyMessages(CWD), ...fx.workMessages(CWD)], events: [] });
  engine.chat.reset();
  await page.getByText('How does the page get built?').waitFor({ state: 'attached', ...WAIT });
  await settled(page);
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = 0; });
  await page.locator('.h5-chat-latest').waitFor(WAIT);
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-new', [fx.text('A new answer.')]) });
  await page.locator('.h5-chat-latest[data-count="1"]', { hasText: '1 new' }).waitFor(WAIT);
  const pill = await page.locator('.h5-chat-latest').boundingBox();
  const view = await page.locator('.h5-chat-scroll').boundingBox();
  assert.ok(Math.abs((pill.x + pill.width / 2) - (view.x + view.width / 2)) < 2, 'centred');
  await press(page.locator('.h5-chat-latest'));
  await page.locator('.h5-chat-latest').waitFor({ state: 'detached', ...WAIT });
  // An older answer offers Reading help and the whole translation where it offers Copy: over it (a pointer) or in its menu (touch).
  const earlier = page.locator('.h5-chat-answer', { hasText: 'The build passes now' }).or(page.locator('.h5-chat-answer').first()).first();
  if (wide) {
    await earlier.hover(); await earlier.locator('.h5-chat-float .h5-chat-translate').click();
  } else {
    // The menu opens from blank space (a tap on a word translates it): the end of the last line. A tap that stops a scroll is ignored.
    await earlier.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const blank = await earlier.boundingBox();
    await page.touchscreen.tap(blank.x + blank.width - 4, blank.y + blank.height - 4); await page.locator('.h5-chat-pop-translate').tap();
  }
  await earlier.locator('.h5-chat-translation').waitFor(WAIT);
  await shot(page, `translate-older-${wide ? 'computer' : 'phone'}.png`);

  if (!wide) {
    // Nothing is wider than the screen; with the keyboard's room taken the composer stays in view.
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    const bar = await page.locator('#h5-translate').boundingBox();
    assert.ok(bar.x >= 0 && bar.x + bar.width <= width, `the row fits (${bar.width})`);
    for (const id of ['#h5-line-tools', '#h5-chat-tasks', '#h5-chat-selector', '#h5-line-mic', '#h5-bottom .h5-composer']) {
      const box = await page.locator(id).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width + 0.5, `${id} is inside`);
    }
    await page.setViewportSize({ width, height: 480 });
    await page.locator('#h5-translate-input').tap();
    await settled(page);
    const field = await page.locator('#h5-bottom').boundingBox();
    assert.ok(field.y + field.height <= 480.5, 'the bottom is above the keyboard');
    assert.ok((await page.locator('.h5-chat-scroll').boundingBox()).height >= 48, 'the column still scrolls');
  }
  assert.deepEqual(t.errors, []);
  await t.context.close();

  // An empty chat: the greeting, the composer in the middle, the commands used last.
  Object.assign(engine.chat, { history: [], events: [], todos: [], tasks: [], usage: null });
  const e = await openPage(browser, base, wide, wide ? {} : { viewport: { width, height: 844 } });
  await e.context.addInitScript(() => { try { localStorage.setItem('ta-saved-commands-used', JSON.stringify({ claude: { '/compact': Date.now() } })); } catch { /* not the page origin */ } });
  await e.page.reload();
  await openChat(e, '#h5-terminal .h5-chat-hello');
  await e.page.locator('.h5-chat-hello').waitFor(WAIT);
  await settled(e.page);
  const bar = await e.page.locator('#h5-translate').boundingBox();
  assert.ok(bar.y > 200 && bar.y < 650, `the row is in the middle (${bar.y})`);
  assert.equal(await e.page.locator('.h5-chat-latest').count(), 0);
  assert.equal(await e.page.locator('#h5-translate-send[data-shown]').count(), 0, 'nothing to send');
  assert.deepEqual(e.errors, []);
  await e.context.close();
}

// The quiet rules of the conversation: the steps that go on as one block and then one line, the usage limit on the status line, a long piece of code
// on its own line that scrolls sideways.
const LONG_CODE = 'RetryProducer publish final fail: topic=shop_order_events_delayed_retry_queue';
async function quiet(browser, base, engine, width = 393, classic = false) {
  Object.assign(engine.chat, { history: fx.historyMessages(CWD), events: [], pending: [], queue: [], todos: [], tasks: [], usage: null, state: 'idle', info: { ...fx.INFO, cwd: CWD } });
  const t = await openPage(browser, base, false, { viewport: { width, height: 873 }, classic });
  const { page } = t;
  await openChat(t);
  engine.chat.setState('running');
  engine.chat.push({ type: 'user', id: 'u-q', text: 'Look at the publish log.', images: 0, source: 'page' });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-q1', [{ type: 'thinking', thinking: 'Read it first.' }]) });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-q2', [fx.toolUse('toolu_q1', 'Bash', { command: 'git log --oneline -8' })]) });
  const block = page.locator('.h5-chat-live');
  await block.waitFor(WAIT);
  assert.equal(await block.locator('.h5-chat-live-step').count(), 2);
  assert.equal(await block.locator('.h5-chat-live-step[data-running]').count(), 1);
  assert.ok(Math.abs((await block.locator('.h5-chat-live-step').first().boundingBox()).height - 32) <= 0.5, '32px rows');
  await page.locator('.h5-chat-status', { hasText: 'Working\u2026' }).waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-status', { hasText: 'git log' }).count(), 0, 'the step is said once');
  // A tap on the block opens it: the steps are rows of their own, 44px to touch.
  await block.tap();
  await page.locator('[data-depth="1"]').first().waitFor(WAIT);
  assert.equal(await block.count(), 0);
  assert.ok((await lines(page).last().locator('.h5-chat-tool-line').boundingBox()).height >= 44);
  await page.locator('.h5-chat-fold').last().tap();
  engine.chat.push({ type: 'sdk', message: fx.userResult('toolu_q1', 'a\nb') });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-q3', [fx.text(`It fails: \`${LONG_CODE}\`. The rest is fine.`)]) });
  await page.getByText('The rest is fine').waitFor(WAIT);
  const code = page.locator('.h5-chat-long').last();
  await code.waitFor(WAIT);
  const shape = await code.evaluate(node => ({ scroll: node.scrollWidth, client: node.clientWidth, height: node.getBoundingClientRect().height, page: document.documentElement.scrollWidth, window: window.innerWidth, after: getComputedStyle(node.nextElementSibling).display }));
  assert.ok(shape.scroll > shape.client && shape.height <= 30, `its own line that scrolls (${JSON.stringify(shape)})`);
  assert.ok(shape.page <= shape.window, 'the page does not scroll sideways');
  assert.equal(shape.after, 'none', 'the full stop does not start the next line');
  // Finished: one line for the steps.
  // A computer's status is no button, and is laid out the same: the spinner, the word and the time in one centred row.
  assert.equal(await page.locator('.h5-chat-status').evaluate(node => getComputedStyle(node).display), 'flex');
  engine.chat.setState('idle');
  const fold = page.locator('.h5-chat-fold').last();
  assert.match(await fold.textContent(), /2 steps.*Thought.*Run/);
  assert.ok(Math.abs((await fold.boundingBox()).height - 32) <= 0.5);
  // Near the usage limit: said on the status line, not in the conversation.
  engine.chat.push({ type: 'sdk', message: { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.83 } } });
  await page.locator('.h5-chat-limit', { hasText: 'Limit 83%' }).waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-note', { hasText: 'usage limit' }).count(), 0);
  setInfo(engine, { permission_mode: 'bypassPermissions', allow_bypass: true });
  await page.locator('#h5-chat-mode', { hasText: classic ? 'Skip permissions' : 'bypass permissions on' }).waitFor(WAIT);
  if (classic) {
    await fingertips(page, 'the status line');
    const status = await page.locator('.h5-chat-statusrow').boundingBox();
    assert.ok(Math.abs(status.height - 29) <= 0.5, `one line (${status.height})`);
    assert.ok(await page.locator('.h5-chat-statusrow > div').evaluate(node => node.scrollWidth <= node.clientWidth), 'it fits');
    // The default mode is in the header's More menu; the plus opens the file picker.
    setInfo(engine, { permission_mode: 'default' });
    await page.locator('#h5-chat-mode').waitFor({ state: 'detached', ...WAIT });
    const chosen = page.waitForEvent('filechooser', WAIT);
    await page.locator('#h5-chat-plus').tap();
    await chosen;
    assert.equal(await page.locator('#h5-chat-plus-menu').count(), 0, 'no menu in the classic composer');
    await page.locator('#h5-header-more').tap();
    await page.locator('#h5-more-chat-docs').waitFor(WAIT);
    assert.equal(await page.locator('#h5-more-chat-translate').count(), 1, 'translating typed text has no button here');
    await page.locator('#h5-more-chat-mode').tap();
    await page.locator('#h5-chat-mode-menu [data-mode="plan"]').waitFor(WAIT);
    await page.keyboard.press('Escape');
    await page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached', ...WAIT });
  } else {
    // The footer rows: the default mode is there too, in its words.
    assert.equal(await page.locator('#h5-chat-mode').evaluate(node => getComputedStyle(node).color), 'rgb(244, 67, 54)', 'in the error colour');
    setInfo(engine, { permission_mode: 'default' });
    await page.locator('#h5-chat-mode').tap();
    await page.locator('#h5-chat-mode-menu [data-mode="plan"]').waitFor(WAIT);
    await page.keyboard.press('Escape');
    await page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached', ...WAIT });
  }
  await page.locator('#h5-header-more').tap();
  await page.locator('#h5-refresh').waitFor(WAIT);
  assert.equal(await page.locator('#h5-header-about, #h5-header-usage, #h5-term-width').count(), 0);
  await page.keyboard.press('Escape');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// The classic composer's status line on a narrow phone gives its parts up in a fixed order (the model, the words of the mode, the running time) and never lays one over
// another or wraps.
async function narrowLine(browser, base, engine, { width, zh }) {
  Object.assign(engine.chat, { history: fx.historyMessages(CWD), events: [], pending: [], queue: [], todos: [], tasks: [], usage: null, state: 'idle',
    info: { ...fx.INFO, cwd: CWD, branch: 'main', permission_mode: 'bypassPermissions', allow_bypass: true, models: LIST, model: 'sonnet' } });
  const t = await openPage(browser, base, false, { viewport: { width, height: 780 }, classic: true, ...(zh ? { locale: 'zh-CN' } : {}) });
  const { page } = t;
  await openChat(t);
  const check = async state => {
    await settled(page);
    const found = await page.locator('.h5-chat-statusrow').evaluate(row => {
      const line = row.firstElementChild;
      const seen = node => node.getBoundingClientRect().width > 2 && getComputedStyle(node).position !== 'absolute' && getComputedStyle(node).display !== 'none';
      const [left, ...rest] = [...line.children];
      const boxes = [...left.children, ...rest].filter(seen).map(node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, height: r.height, spill: node.scrollWidth - node.clientWidth, what: node.id || node.className.toString() }; });
      return { height: row.getBoundingClientRect().height, width: window.innerWidth, drop: row.dataset.drop, boxes, limit: Boolean(row.querySelector('.h5-chat-limit')) };
    });
    const what = `${state} at ${width}${zh ? ' zh' : ''}: ${JSON.stringify(found)}`;
    assert.ok(Math.abs(found.height - 29) <= 0.5, `one line, ${what}`);
    found.boxes.forEach((box, i) => {
      assert.ok(box.left >= -0.5 && box.right <= found.width + 0.5 && box.height <= 29, `inside, ${what}`);
      if (i) assert.ok(box.left >= found.boxes[i - 1].right - 0.5, `nothing overlaps, ${what}`);
    });
    assert.ok(['', 'model', 'model mode', 'model mode seconds'].includes(found.drop), `the fixed order, ${what}`);
    // What is given up stays reachable.
    assert.match(await page.locator('#h5-chat-mode').getAttribute('aria-label'), zh ? /\u6743\u9650/ : /Permission mode: Skip permissions/);
    return found;
  };
  const results = { idle: await check('idle') };
  await shot(page, `narrow-${width}${zh ? '-zh' : ''}-idle.png`);
  engine.chat.setState('running');
  engine.chat.push({ type: 'user', id: 'u-n', text: 'go', images: 0, source: 'page' });
  await page.locator('.h5-chat-status[data-state="running"] .h5-chat-since').waitFor({ state: 'attached', ...WAIT });
  results.working = await check('working');
  engine.chat.push({ type: 'sdk', message: { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.78 } } });
  await page.locator('.h5-chat-limit').waitFor(WAIT);
  results.warned = await check('working near the limit');
  assert.ok(results.warned.boxes.some(box => box.what.includes('h5-chat-status')), 'what goes on stays');
  await shot(page, `narrow-${width}${zh ? '-zh' : ''}-limit.png`);
  if (results.warned.drop.includes('model')) {
    await page.locator('#h5-header-more').tap();
    await page.locator('#h5-more-chat-model').tap();
    await page.locator('#h5-chat-model').waitFor(WAIT);
    await page.keyboard.press('Escape');
    await page.locator('#h5-chat-settings').waitFor({ state: 'detached', ...WAIT });
  }
  engine.chat.setState('idle');
  await page.locator('.h5-chat-status').waitFor({ state: 'detached', ...WAIT });
  results.idleWarned = await check('idle near the limit');
  console.log(`# status line ${width}${zh ? ' zh' : ''}: ${Object.entries(results).map(([state, found]) => `${state} [${found.drop || 'all'}]`).join(', ')}`);
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// The classic composer's status line: its parts at each width, the model's version, a long path.
async function classicLine({ engine, page, name, wide, width, zh, composer }) {
  // The line over it: inside the screen, nothing over anything else, no surface of its own.
  const status = page.locator('.h5-chat-statusrow');
  await status.locator('.h5-chat-branch').waitFor(WAIT);
  const rowBox = await status.boundingBox();
  assert.ok(Math.abs(rowBox.height - 29) <= 0.5 && rowBox.y + rowBox.height <= (await composer.boundingBox()).y + 1, `the line (${rowBox.height})`);
  const boxes = await status.locator('#h5-chat-folder, .h5-chat-branch, .h5-chat-context-ring, #h5-chat-selector, #h5-chat-mode').evaluateAll(nodes => nodes.map(node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right }; }));
  assert.equal(boxes.length, wide ? 5 : 3); // a phone says no context ring and not the default mode
  for (let i = 0; i < boxes.length; i += 1) assert.ok(boxes[i].left >= -0.5 && boxes[i].right <= (wide ? 1440 : width) + 0.5 && (!i || boxes[i].left >= boxes[i - 1].right - 0.5), `in a row ${JSON.stringify(boxes)}`);
  if (wide) assert.equal(await status.getAttribute('data-shape'), 'name full name');
  // The model with its version; a narrow row leaves out only the remark, the title has it all.
  const { models, model } = engine.chat.info;
  setInfo(engine, { models: [listed('sonnet[1m]', 'Sonnet (1M context)', SONNET, 'claude-sonnet-5-6')], model: 'sonnet[1m]' });
  const chip = status.locator('#h5-chat-selector');
  await until(async () => (await chip.getAttribute('title')).replace(/\u2063/g, '').startsWith('Sonnet 5.6 (1M context)'), 'the version in the title');
  const narrow = (await status.getAttribute('data-shape')).split(' ')[1] === 'short';
  assert.ok(wide ? !narrow : narrow || width > 360, `the shape at ${width}`);
  assert.equal(await chip.locator('[translate="no"]').textContent(), narrow ? 'Sonnet 5.6' : 'Sonnet 5.6 (1M context)');
  await shot(page, `row-${name}-model.png`);
  setInfo(engine, { models, model });
  await until(async () => !(await chip.getAttribute('title')).includes('1M'), 'the model again');
  assert.equal((await page.locator('.h5-chat-branch').getAttribute('aria-label')).replace(/\u2063/g, ''), `${zh ? 'Git \u5206\u652f' : 'Git branch'} feat/chat-status-row`);
  await shot(page, `row-${name}-idle.png`);
  // A long path: the folder says its own name alone, the title has it all.
  const long = '/private/var/folders/vw/j4v6qzld161abcdefgh0000gn/T/ta-chat-check-AbC123/work';
  setInfo(engine, { cwd: long });
  const folder = status.locator('#h5-chat-folder');
  await until(async () => (await folder.getAttribute('title')).replace(/\u2063/g, '') === long, 'the long path');
  await settled(page);
  const fits = locator => locator.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= node.closest('button').getBoundingClientRect().right + 0.5);
  const tail = folder.locator('.h5-chat-folder-name');
  assert.equal(await tail.textContent(), 'work');
  assert.ok(await fits(tail), 'the name is whole');
  await shot(page, `row-${name}-long-folder.png`);
  setInfo(engine, { cwd: CWD });
  await until(async () => (await folder.getAttribute('title')).replace(/\u2063/g, '') !== long, 'the folder again');
}

// The input row, or (`classic`) the one-line composer and the status line over it, at each width; the running step's time; the message actions; the working line, the tasks of the
// panel with Stop; the suggested next message; "View changes".
const LONG = 'Now run the tests of the whole project and then tell me which of them take longer than a second to finish, which of them were skipped here, and which of them have failed at least once in the last week.';
const EDITS = () => [
  { uuid: fx.uuid(901), type: 'user', parent_tool_use_id: null, timestamp: new Date(fx.at(1)).toISOString(), message: { role: 'user', content: 'Older question.' } },
  { uuid: fx.uuid(902), type: 'assistant', parent_tool_use_id: null, timestamp: new Date(fx.at(2)).toISOString(), message: { id: 'e2', role: 'assistant', content: [fx.text('Older answer.')] } },
  { uuid: fx.uuid(903), type: 'user', parent_tool_use_id: null, timestamp: new Date(fx.at(3)).toISOString(), message: { role: 'user', content: 'Next question.' } },
  ...fx.historyMessages(CWD).slice(-10),
];
async function row(browser, base, engine, { wide, width = 390, zh = false, classic = false }) {
  const name = (classic ? 'classic-' : '') + (wide ? `computer${zh ? '-zh' : ''}` : `phone-${width}${zh ? '-zh' : ''}`);
  Object.assign(engine.chat, { history: EDITS(), events: [], pending: [], queue: [], todos: [], tasks: [], usage: null, state: 'idle',
    info: { ...fx.INFO, cwd: CWD, branch: 'feat/chat-status-row', permission_mode: 'default' } });
  const t = await openPage(browser, base, wide, { classic, ...(wide ? {} : { viewport: { width, height: 844 } }), ...(zh ? { locale: 'zh-CN' } : {}) });
  const { page } = t;
  const press = locator => (wide ? locator.click() : locator.tap());
  const input = page.locator('#h5-translate-input');
  const placeholder = () => input.getAttribute('placeholder');
  await openChat(t);
  // One line when empty; it grows with the text.
  const composer = page.locator(classic ? '.h5-composer' : '#h5-translate');
  const bottom = page.locator(classic ? '.h5-composer' : '#h5-bottom');
  const hint = await placeholder();
  assert.match(hint, zh ? /^\u7ed9 Claude \u53d1\u6d88\u606f/ : /^Message Claude/);
  const height = async () => (await composer.boundingBox()).height;
  // The input box with the focus is two rows: the field and the controls under it.
  if (!classic) await input.focus();
  const empty = await height();
  assert.ok(Math.abs(empty - (classic ? 44 : wide ? 58 : 76)) <= 1, `one line (${empty})`);
  assert.equal(await page.locator('#h5-chat-slash').count(), 0);
  await input.fill('one\ntwo\nthree');
  await until(async () => (await height()) > empty + (classic ? 40 : 20), 'it grows');
  await shot(page, `row-${name}-draft.png`);
  await input.fill('');
  await until(async () => (await height()) === empty, 'back to one line');
  if (!wide) {
    assert.ok(Math.abs((await page.locator('.h5-header').boundingBox()).height - 56) <= 0.5, 'the header of a terminal session');
    assert.equal(await page.locator('.h5-header .h5-task-subline #h5-session-name').isVisible(), true, 'its status line');
    assert.ok(await page.locator('#h5-header-new-session').isVisible() || width < 360);
    assert.ok((await page.locator('#h5-task-name').boundingBox()).height <= 24, 'the name on one line');
  }
  if (classic) await classicLine({ engine, page, name, wide, width, zh, composer });
  if (!wide) {
    const low = page.locator(classic ? '.h5-composer' : '#h5-chat-footer .h5-chat-footer');
    // There is no bottom navigation: the composer sits at the bottom edge, with the system keyboard down and up.
    assert.equal(await page.evaluate(() => document.activeElement.id), 'h5-translate-input');
    const gap = await page.evaluate(selector => window.innerHeight - document.querySelector(selector).getBoundingClientRect().bottom, classic ? '.h5-composer' : '#h5-chat-footer .h5-chat-footer');
    assert.ok(gap >= 3 && gap <= 13, `the composer at the bottom edge (${gap})`);
    await page.setViewportSize({ width, height: 500 });
    await until(async () => { const r = await low.boundingBox(); const left = 500 - r.y - r.height; return left >= (classic ? 3 : -0.5) && left <= 9; }, `the composer at the bottom over the keyboard (${name})`);
    await shot(page, `row-${name}-keyboard.png`);
    await page.setViewportSize({ width, height: 844 });
    // The page takes the keyboard's room back a moment later: wait until the composer is at the bottom and the conversation has its height again.
    await until(async () => { const r = await low.boundingBox(); const left = 844 - r.y - r.height; return left >= 3 && left <= 13 && await page.locator('.h5-chat-scroll').evaluate(node => node.clientHeight > 600); }, `the composer back at the bottom (${name})`);
    await settled(page);
  }
  // The person's message: a small block with its time at the left and no row of actions under it. With a pointer Copy and Edit show on hover and with
  // the keyboard's focus, to touch a tap on the block opens them. An older answer keeps no room for Copy: it shows on the answer (a pointer) or in the
  // same small bar (a tap).
  const users = page.locator('.h5-chat-user');
  const opacity = locator => locator.evaluate(node => getComputedStyle(node).opacity);
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = 0; });
  await settled(page);
  const bubble = users.first().locator('.h5-chat-bubble');
  const time = users.first().locator('.h5-chat-time');
  assert.match(await time.textContent(), /\d\d:\d\d$/);
  assert.ok((await time.boundingBox()).x < (await bubble.boundingBox()).x, 'the time is left of the block');
  const older = page.locator('.h5-chat-answer').first();
  assert.equal(await older.locator('.h5-chat-foot').count(), 0, 'no reserved row');
  const answerBox = await older.boundingBox();
  // From the end of its words to the next row's: the paddings of the two rows, no empty row of 44px.
  const gap = await older.evaluate(node => node.closest('[data-key]').nextElementSibling.firstElementChild.firstElementChild.getBoundingClientRect().top - node.querySelector('.h5-chat-md').getBoundingClientRect().bottom);
  assert.ok(gap >= 0 && gap <= 20, `the older answer and the next row are close (${gap})`);
  assert.ok(answerBox.height <= 40, `no room under its one line (${answerBox.height})`);
  const at = async () => (await older.boundingBox()).y;
  const before = await at();
  if (wide) {
    const acts = users.first().locator('.h5-chat-acts');
    assert.equal(await opacity(acts), '0');
    await bubble.hover();
    await until(async () => (await opacity(acts)) === '1', 'shown on hover');
    await shot(page, `row-${name}-message.png`);
    await page.mouse.move(2, 2);
    await users.first().locator('.h5-chat-rewind-to').focus();
    await until(async () => (await opacity(acts)) === '1', 'shown with the focus');
    await input.focus();
    const float = older.locator('.h5-chat-float');
    assert.equal(await opacity(float), '0', 'an older answer');
    await older.hover();
    await until(async () => (await opacity(float)) === '1', 'its Copy on hover');
  } else {
    assert.equal(await users.first().locator('.h5-chat-acts').evaluate(node => getComputedStyle(node).display), 'none');
    await bubble.tap();
    const pop = page.locator('.h5-chat-pop');
    await pop.waitFor(WAIT);
    await settled(page);
    for (const button of await pop.locator('button').all()) assert.ok((await button.boundingBox()).height >= 44);
    await shot(page, `row-${name}-message.png`);
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached', ...WAIT });
    // From blank space, the end of the last line: a tap on a word translates it.
    const end = await older.boundingBox();
    const blank = { position: { x: end.width - 4, y: end.height - 4 } };
    await older.tap(blank);
    await pop.waitFor(WAIT);
    assert.equal(await pop.locator('.h5-chat-pop-copy').count(), 1);
    assert.equal(await pop.locator('.h5-chat-pop-rewind').count(), 0);
    await older.tap(blank);
    await pop.waitFor({ state: 'detached', ...WAIT });
  }
  assert.equal(await at(), before, 'nothing moved');
  if (await page.locator('.h5-chat-latest').count()) await press(page.locator('.h5-chat-latest'));
  // "View changes" under the answer of the turn that edited.
  const changes = page.locator('.h5-chat-changes');
  assert.equal(await changes.count(), 1);
  assert.match(await changes.textContent(), zh ? /\u67e5\u770b\u6539\u52a8.*1 \u4e2a\u6587\u4ef6\+2 \u22121/ : /View changes1 file\+2 \u22121/);
  assert.equal(await changes.locator('.h5-chat-changes-head').getAttribute('title'), zh ? '\u53ef\u80fd\u6709\u6539\u52a8\u6ca1\u6709\u5217\u51fa' : 'Some changes may not be listed');
  await shot(page, `row-${name}-changes.png`);
  await press(changes.locator('.h5-chat-changes-head'));
  await changes.locator('.h5-chat-changed').waitFor(WAIT);
  assert.match(await changes.locator('.h5-chat-changed').textContent(), /scripts\/build-page-bundles\.js.*\+2 \u22121/);
  await shot(page, `row-${name}-changes-open.png`);
  // The suggested next message: one line over the box; nothing moves when it comes or goes, and the box keeps its own hint.
  const messages = calls(engine, '/messages').length;
  const nextLine = page.locator('.h5-chat-next');
  const words = nextLine.locator('.h5-chat-next-text');
  const rootSize = () => page.locator('.h5-chat-scroll').evaluate(node => [node.clientHeight, node.scrollHeight, node.scrollTop].join(' '));
  assert.equal(await placeholder(), hint);
  assert.equal(await nextLine.count(), 0);
  // Opening the changes held the view where it was: back to the end.
  if (await page.locator('.h5-chat-latest').count()) await press(page.locator('.h5-chat-latest'));
  await page.locator('.h5-chat-latest').waitFor({ state: 'detached', ...WAIT });
  await settled(page);
  const still = await rootSize();
  setInfo(engine, { suggestion: 'Run\nthe tests' });
  await nextLine.waitFor(WAIT);
  await settled(page);
  assert.equal(await rootSize(), still, 'nothing moved');
  assert.equal(await placeholder(), hint, 'the hint stays');
  const edit = nextLine.locator('.h5-chat-next-edit');
  assert.equal(await words.textContent(), 'Run\nthe tests');
  assert.equal(await words.getAttribute('aria-label'), zh ? '\u53d1\u9001\u5efa\u8bae' : 'Send suggestion');
  assert.equal(await edit.getAttribute('aria-label'), zh ? '\u7f16\u8f91\u5efa\u8bae' : 'Edit suggestion');
  const lineBox = await nextLine.boundingBox();
  assert.equal(Math.round(lineBox.height), wide ? 32 : 40);
  const answer = await page.locator('#h5-terminal .h5-chat-foot').last().boundingBox();
  assert.ok(answer.y + answer.height <= lineBox.y + 1, `over nothing (${answer.y + answer.height} ${lineBox.y})`);
  if (!wide) for (const button of await nextLine.locator('button').all()) assert.ok((await button.boundingBox()).height >= 44, '44px to tap');
  await shot(page, `row-${name}-suggestion.png`);
  // A tap on the box only puts the caret there; Enter in the empty box does nothing and Escape does not close the line.
  await press(input);
  assert.equal(await input.inputValue(), '');
  await input.press('Enter');
  await input.press('Escape');
  await nextLine.waitFor(WAIT);
  // Taken: a tap on the edit button, and on a computer Tab and the Right arrow.
  const taken = async how => {
    await until(async () => (await input.inputValue()) === 'Run\nthe tests', `taken by ${how} (${name})`);
    await nextLine.waitFor({ state: 'detached', ...WAIT });
  };
  await press(edit);
  await taken('a tap');
  assert.equal(await input.evaluate(node => node === document.activeElement && node.selectionStart === node.value.length), true, 'focused, the caret at the end');
  await shot(page, `row-${name}-suggestion-taken.png`);
  await input.fill('');
  await nextLine.waitFor(WAIT);
  if (wide) for (const key of ['Tab', 'ArrowRight']) {
    await input.focus();
    await page.keyboard.press(key);
    await taken(key);
    await input.fill('');
    await nextLine.waitFor(WAIT);
  }
  // A draft, also "!" or "/", hides it.
  for (const draft of ['No', '!', '/']) {
    await input.fill(draft);
    await nextLine.waitFor({ state: 'detached', ...WAIT });
    await input.fill('');
    await nextLine.waitFor(WAIT);
  }
  await input.evaluate(node => node.blur());
  setInfo(engine, { suggestion: LONG });
  await until(async () => (await words.textContent()) === LONG, 'the long one');
  assert.equal(await words.locator('span').first().evaluate(node => node.scrollWidth > node.clientWidth), true, 'cut with an ellipsis');
  assert.equal(Math.round((await nextLine.boundingBox()).height), wide ? 32 : 40, 'still one line');
  // Scrolled up it is away, and back at the end it is there again.
  const size = page.viewportSize();
  await page.setViewportSize({ width: size.width, height: 460 });
  await until(() => page.locator('.h5-chat-scroll').evaluate(node => node.scrollHeight - node.clientHeight > 150), 'a view to scroll');
  await settled(page);
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop -= 120; });
  await nextLine.waitFor({ state: 'detached', ...WAIT });
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = node.scrollHeight; });
  await nextLine.waitFor(WAIT);
  await page.setViewportSize(size);
  assert.equal(calls(engine, '/messages').length, messages, 'never sent by itself');
  // Away during voice input and while a request waits; back when the reason ends.
  const voice = state => page.evaluate(value => document.getElementById('h5-voice').dispatchEvent(new CustomEvent('voice-state', { detail: { state: value }, bubbles: true })), state);
  await voice('listening');
  await nextLine.waitFor({ state: 'detached', ...WAIT });
  await voice('idle');
  await nextLine.waitFor(WAIT);
  engine.chat.ask(fx.PERMISSION);
  await nextLine.waitFor({ state: 'detached', ...WAIT });
  engine.chat.resolve(fx.PERMISSION.id);
  await nextLine.waitFor(WAIT);
  // Close: gone, and the server is told which one.
  await press(nextLine.locator('.h5-chat-next-dismiss'));
  await nextLine.waitFor({ state: 'detached', ...WAIT });
  await until(() => calls(engine, '/suggestion/dismiss').some(call => call.body.text === LONG), 'dismissed');
  // A tap on the words sends the whole text as it is, at once; a second tap sends nothing more.
  setInfo(engine, { suggestion: 'Show me the diff' });
  await nextLine.waitFor(WAIT);
  const spot = await words.boundingBox();
  await press(words);
  await nextLine.waitFor({ state: 'detached', ...WAIT });
  if (wide) await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
  else await page.touchscreen.tap(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await until(() => calls(engine, '/messages').length === messages + 1, 'sent');
  await page.waitForTimeout(300);
  assert.equal(calls(engine, '/messages').length, messages + 1, 'sent once');
  assert.equal(calls(engine, '/messages').at(-1).body.text, 'Show me the diff');
  await nextLine.waitFor({ state: 'detached', ...WAIT });
  assert.equal(await input.inputValue(), '');
  setInfo(engine, { suggestion: null }); // as the server sends one that is dropped
  engine.chat.calls.length = 0;
  // A turn: the running step with its time, and what the box says then; Stop, and Send beside it for a draft.
  engine.chat.setState('running');
  engine.chat.push({ type: 'user', id: 'u-run', text: 'Look at the other branch.', images: 0, source: 'page' });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-r1', [fx.toolUse('toolu_r1', 'Bash', { command: 'git show FETCH_HEAD:README.md' })]) });
  const line = page.locator('.h5-chat-status');
  await line.locator('.h5-chat-since').waitFor(WAIT);
  const first = await line.locator('.h5-chat-since').textContent();
  await until(async () => (await line.locator('.h5-chat-since').textContent()) !== first, 'the time goes on');
  assert.equal(await placeholder(), zh ? (wide ? '\u6309\u56de\u8f66\u52a0\u5165\u961f\u5217' : '\u52a0\u5165\u961f\u5217') : wide ? 'Enter to queue' : 'Add to the queue');
  await shot(page, `row-${name}-running.png`);
  await input.fill('And the docs.');
  await page.locator('#h5-chat-stop').waitFor(WAIT);
  await page.locator('#h5-translate-send').waitFor(WAIT);
  await shot(page, `row-${name}-stop-send.png`);
  await input.fill('');
  // Sub-agents and a background command: one line says it, the panel lists them with Stop.
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-r2', [fx.toolUse('toolu_a1', 'Agent', { description: 'Fix the README', subagent_type: 'general-purpose', prompt: 'Fix it.' })]) });
  const task = (id, use, type, description, extra = {}) => ({ id, tool_use_id: use, type, description, status: 'running', background: true, started_at: Date.now() - 191000, ended_at: null, summary: null, ...extra });
  engine.chat.tasks = [task('a1', 'toolu_a1', 'local_agent', 'Fix the README')];
  engine.chat.push({ type: 'tasks', tasks: engine.chat.tasks });
  // The classic line says it in the status; the footer row counts what runs in the background after the mode.
  const beside = classic ? page.locator('.h5-chat-status', { hasText: zh ? '1 \u4e2a\u5b50\u4ee3\u7406\u5728\u5de5\u4f5c' : '1 subagent working' }) : page.locator('#h5-chat-tasks', { hasText: '1 agent' });
  await beside.waitFor(WAIT);
  await shot(page, `row-${name}-working.png`);
  // Stop ends the turn only: the line goes on saying what runs, and opens the panel.
  engine.chat.setState('idle');
  if (classic) await page.locator('.h5-chat-status[data-state="background"]').waitFor(WAIT); else await page.locator('.h5-chat-status').waitFor({ state: 'detached', ...WAIT });
  await beside.waitFor(WAIT);
  await shot(page, `row-${name}-after-stop.png`);
  engine.chat.setState('running');
  // The sub-agent's row in the answer leads to it in the panel.
  const agentRow = page.locator('.h5-chat-tool[data-agent]').last();
  if (wide) await agentRow.locator('.h5-chat-tool-line').hover();
  await press(agentRow.locator('.h5-chat-to-panel'));
  const panel = page.locator('#h5-chat-panel');
  await panel.locator('.h5-chat-panel-card[data-state="running"] .h5-chat-panel-name[aria-expanded="true"]').waitFor(WAIT);
  await settled(page);
  assert.match(await panel.locator('.h5-chat-panel-card').first().textContent(), /(3m \d+s|3 \u5206 \d+ \u79d2)Fix the README/);
  await shot(page, `row-${name}-panel-one.png`);
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-r3', [fx.toolUse('toolu_a2', 'Agent', { description: 'Check the links', subagent_type: 'Explore', prompt: 'Check.' })]) });
  engine.chat.tasks = [...engine.chat.tasks, task('a2', 'toolu_a2', 'local_agent', 'Check the links'), task('b1', null, 'local_bash', 'npm run watch'),
    task('b0', null, 'local_bash', 'npm run build', { status: 'completed', ended_at: Date.now() - 100000, output_file: '/tmp/out' }),
    task('b9', null, 'local_bash', 'npm run lint', { status: 'failed', ended_at: Date.now() - 180000 })];
  engine.chat.push({ type: 'tasks', tasks: engine.chat.tasks });
  await panel.locator('.h5-chat-panel-head', { hasText: zh ? '\u6b63\u5728\u8fd0\u884c 3' : 'Running 3' }).waitFor(WAIT);
  await press(panel.locator('.h5-chat-panel-name', { hasText: 'npm run build' }));
  await panel.getByText('line two').waitFor(WAIT);
  await settled(page);
  await shot(page, `row-${name}-panel-several.png`);
  if (!wide) for (const button of await panel.locator('.h5-chat-task-stop, .h5-chat-stop-all').all()) assert.ok((await button.boundingBox()).height >= 44, '44px to stop');
  const stops = () => engine.chat.calls.filter(call => call.path.endsWith('/stop')).map(call => call.path.split('/').at(-2));
  const asked = stops().length;
  await press(panel.locator('.h5-chat-stop-all'));
  const dialog = page.locator('.h5-chat-stop-all-dialog');
  await dialog.getByRole('heading').waitFor(WAIT);
  await settled(page);
  assert.equal(await dialog.getByRole('heading').textContent(), zh ? '\u505c\u6b62\u5168\u90e8 3 \u4e2a\u4efb\u52a1\uff1f' : 'Stop all 3 tasks?');
  await shot(page, `row-${name}-stop-all.png`);
  await page.waitForFunction(() => document.activeElement === document.querySelector('.h5-chat-stop-all-dialog button'), null, WAIT); // a destructive question starts on Cancel
  assert.ok((await dialog.locator('button').last().getAttribute('class')).includes('MuiButton-colorError'), 'Stop in the error colour');
  await press(dialog.locator('button').first()); // Cancel stands first
  await dialog.waitFor({ state: 'detached', ...WAIT });
  assert.equal(stops().length, asked);
  await press(panel.locator('.h5-chat-panel-card', { hasText: 'npm run watch' }).locator('.h5-chat-task-stop'));
  await panel.locator('.h5-chat-panel-head', { hasText: zh ? '\u6b63\u5728\u8fd0\u884c 2' : 'Running 2' }).waitFor(WAIT);
  assert.deepEqual(stops().slice(asked), ['b1']);
  await press(panel.locator('.h5-chat-stop-all'));
  await press(dialog.locator('button').last());
  await until(() => stops().length === asked + 3, 'all stopped');
  await dialog.waitFor({ state: 'detached', ...WAIT });
  await panel.locator('.h5-chat-panel-head', { hasText: zh ? '\u6b63\u5728\u8fd0\u884c' : /Running \d/ }).waitFor({ state: 'detached', ...WAIT });
  await settled(page);
  await shot(page, `row-${name}-panel-finished.png`);
  if (wide) await page.locator('#h5-chat-panel-close').click(); else await page.touchscreen.tap(20, 200); // the dimmed page left of the panel
  await panel.waitFor({ state: 'detached', ...WAIT });
  // Skip permissions is in the error colour; a request card sits on the box.
  setInfo(engine, { permission_mode: 'bypassPermissions', allow_bypass: true, models: LIST });
  engine.chat.setState('waiting');
  engine.chat.ask(fx.PERMISSION);
  await page.locator('.h5-chat-request').waitFor(WAIT);
  await settled(page);
  const card = await page.locator('.h5-chat-request').boundingBox();
  assert.ok(Math.abs((card.y + card.height) - (await bottom.boundingBox()).y) < 2, 'the card sits on the bottom');
  await shot(page, `row-${name}-request.png`);
  engine.chat.resolve(fx.PERMISSION.id);
  engine.chat.setState('idle');
  await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });
  await press(page.locator('#h5-chat-mode'));
  await page.locator('#h5-chat-mode-menu').waitFor(WAIT);
  await settled(page);
  await shot(page, `row-${name}-mode-menu.png`);
  await page.keyboard.press('Escape');
  await page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached', ...WAIT });
  await press(page.locator('#h5-chat-selector'));
  await page.locator('#h5-chat-settings').waitFor(WAIT);
  await settled(page);
  await shot(page, `row-${name}-model-menu.png`);
  await page.keyboard.press('Escape');
  await page.locator('#h5-chat-settings').waitFor({ state: 'detached', ...WAIT });
  // A changed file opens in the Editor, which asks git for its changes.
  const git = engine.state.gitAsked;
  if (await page.locator('.h5-chat-latest').count()) await press(page.locator('.h5-chat-latest'));
  await page.locator('.h5-chat-changed').waitFor(WAIT);
  await press(page.locator('.h5-chat-changed'));
  await until(() => engine.state.gitAsked > git, 'the Editor');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// A link to a T-Agent page in the chat opens in place ("Links to this T-Agent's own pages open in place" in docs/design/open-links.md).
const OWN = 'http://10.8.8.10:3000';
const VPS = 'http://10.8.8.7:3000'; // the linked engine's private-network address
const FOREIGN = 'https://elsewhere.example.com/doc';
// The composer with several lines, the four answers of a permission, the reach of the status line's controls and a card with two questions.
const QUESTIONS = { ...fx.QUESTION, input: { questions: [
  { question: 'Which package manager should the script use?', multiSelect: false, options: [{ label: 'npm', description: 'the lock file is here' }, { label: 'pnpm' }, { label: 'yarn' }] },
  { question: 'Which checks should run?', multiSelect: true, options: [{ label: 'Unit tests' }, { label: 'Lint' }] },
] } };
async function reviewed(browser, base, engine, { width, height, zh = false, classic = false }) {
  engine.chat.pending = [];
  engine.chat.setState('idle');
  const wide = width >= 900;
  const t = await openPage(browser, base, wide, { classic, viewport: { width, height }, ...(zh ? { locale: 'zh-CN' } : {}) });
  await openChat(t);
  const { page } = t;
  const input = page.locator('#h5-translate-input');
  const box = async selector => page.locator(selector).boundingBox();
  const composer = () => page.locator('.h5-composer').evaluate(node => {
    const field = node.querySelector('#h5-translate-input');
    const r = field.getBoundingClientRect();
    return { multi: node.hasAttribute('data-multi'), height: node.getBoundingClientRect().height, top: r.top - node.getBoundingClientRect().top, width: r.width, padding: getComputedStyle(field).paddingTop, lines: r.height / 24, scrolled: field.scrollTop / 24, under: node.querySelector('#h5-chat-plus').getBoundingClientRect().top - r.bottom };
  });
  if (classic) {
    await input.click();
    await input.fill('Hello');
    const one = await composer();
    assert.equal(Math.round(one.height), 44, `${width}: one line is 44px`);
    assert.equal(one.multi, false);
    await input.fill('Please also check the delivery fee.\nAnd add a rounding test.');
    const two = await composer();
    assert.equal(two.multi, !wide, `${width}: two lines take the whole width by touch only`);
    assert.ok(Math.abs(two.top - one.top) <= 1, `${width}: the first line stays (${one.top} ${two.top})`);
    if (!wide) {
      assert.ok(two.width >= width - 40, `${width}: the text has the box's width (${two.width})`);
      assert.ok(two.under >= -1, `${width}: the buttons are under the text`);
    }
    await input.fill(Array.from({ length: wide ? 30 : 7 }, (_, i) => `line ${i + 1}`).join('\n'));
    await input.press('End');
    const many = await composer();
    assert.equal(many.padding, '0px', 'the field, not the textarea, holds the space above the text');
    for (const [name, value] of [['lines shown', many.lines], ['lines scrolled away', many.scrolled]]) assert.ok(Math.abs(value - Math.round(value)) < 0.05, `${width}: whole ${name} (${value})`);
    await page.keyboard.type(' typed');
    const after = await composer();
    assert.ok(Math.abs(after.scrolled - many.scrolled) < 0.05 && after.scrolled > 0, `${width}: the caret's line stays in view (${many.scrolled} ${after.scrolled})`);
    await input.fill('');
    assert.equal((await composer()).multi, false);
  }
  if (!wide) {
    // The status line's controls take a finger on 44px, clear of the composer.
    if (classic) for (const selector of ['#h5-chat-folder', '#h5-chat-selector']) {
      const hit = await page.locator(selector).evaluate(node => {
        const b = node.getBoundingClientRect();
        let count = 0;
        for (let y = b.top - 30; y < b.bottom + 30; y += 1) { const found = document.elementFromPoint(b.left + b.width / 2, y); if (found && node.contains(found)) count += 1; }
        return count;
      });
      assert.ok(hit >= 44, `${width}: ${selector} is reached on ${hit}px`);
    }
    engine.chat.ask(fx.PERMISSION);
    engine.chat.setState('waiting');
    await page.locator('.h5-chat-allow').waitFor(WAIT);
    await settled(page);
    const tops = await page.locator('.h5-chat-actions button').evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
    assert.equal(new Set(tops).size, width >= 360 || zh ? 1 : 2, `${width}${zh ? ' zh' : ''}: the rows of the four answers`);
    for (const size of await page.locator('.h5-chat-actions button').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()))) assert.ok(size.width >= 44 && size.height >= 44, `${width}: a finger on an answer (${size.width}x${size.height})`);
    await shot(page, `review-permission-${width}${zh ? '-zh' : ''}.png`);
    engine.chat.resolve(fx.PERMISSION.id);
    await page.locator('.h5-chat-request').waitFor({ state: 'detached', ...WAIT });
  }
  engine.chat.ask(QUESTIONS);
  engine.chat.setState('waiting');
  await page.locator('.h5-chat-submit').waitFor(WAIT);
  await settled(page);
  assert.equal(await page.locator('.h5-chat-question-number').count(), 2);
  const missing = page.locator('.h5-chat-missing');
  assert.equal(await missing.innerText(), zh ? '\u8bf7\u56de\u7b54\u7b2c 1 \u9898' : 'Answer question 1');
  assert.ok((await box('.h5-chat-request')).y > (await box('.h5-chat-scroll')).y, `${width}x${height}: the card is under the header`);
  const list = page.locator('.h5-chat-questions');
  const more = await list.evaluate(node => node.scrollHeight > node.clientHeight + 1);
  assert.equal(await list.evaluate(node => node.hasAttribute('data-more')), more, 'a fade says there is more');
  assert.equal(Math.round((await page.locator('.h5-chat-option:nth-of-type(2)').first().boundingBox()).height), wide ? 32 : 44, `${width}: an option's row`);
  await shot(page, `review-question-${width}x${height}${zh ? '-zh' : ''}.png`);
  const submit = await box('.h5-chat-submit');
  await page.locator('.h5-chat-option', { hasText: 'pnpm' }).click();
  assert.equal(await missing.innerText(), zh ? '\u8bf7\u56de\u7b54\u7b2c 2 \u9898' : 'Answer question 2');
  await page.locator('.h5-chat-option', { hasText: 'Lint' }).click();
  await missing.waitFor({ state: 'hidden', ...WAIT });
  assert.ok(!(await page.locator('.h5-chat-submit').isDisabled()));
  assert.ok(Math.abs((await box('.h5-chat-submit')).y - submit.y) <= 1, 'Submit does not move');
  await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await until(async () => !(await list.evaluate(node => node.hasAttribute('data-more'))), 'no fade at the end');
  engine.chat.resolve(QUESTIONS.id, 'denied');
  engine.chat.setState('idle');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// A held press: a question's option row and a code block's Copy button show the pressed tint until release; a reply's text shows nothing.
async function pressed(browser, base, engine, wide) {
  const linked = { uuid: fx.uuid(970), type: 'assistant', parent_tool_use_id: null, timestamp: new Date(fx.at(50)).toISOString(),
    message: { id: 'msg_link', role: 'assistant', content: [fx.text('The notes are on [the release page](https://elsewhere.example.com/notes) for more.')] } };
  Object.assign(engine.chat, { history: [...fx.historyMessages(CWD), linked], events: [], pending: [], queue: [], todos: [], tasks: [], state: 'idle', info: { ...fx.INFO, cwd: CWD } });
  const t = await openPage(browser, base, wide);
  const { page } = t;
  await openChat(t);
  const name = wide ? 'computer' : 'phone';
  const copy = await held(page, page.locator('.h5-chat-copy').first(), `copy-${name}`);
  assert.match(copy.down, /linear-gradient/, 'Copy tints while held');
  assert.equal(copy.up, 'none', 'and not after release');
  const answer = page.locator('.h5-chat-answer').filter({ has: page.locator('.h5-chat-copy') }).first();
  const text = answer.locator('.h5-chat-answer-text p').first();
  const reply = await held(page, text, '', [answer, answer.locator('.h5-chat-answer-text'), answer.locator('.h5-chat-md').first()]);
  assert.deepEqual([reply.down, ...reply.others], ['none', 'none', 'none', 'none'], "a reply's text never tints");
  const web = await held(page, page.getByRole('link', { name: 'the release page' }), `weblink-${name}`);
  assert.match(web.down, /linear-gradient/, 'a web link of a reply tints while held');
  assert.equal(web.up, 'none');
  engine.chat.ask(QUESTIONS);
  engine.chat.setState('waiting');
  await page.locator('.h5-chat-submit').waitFor(WAIT);
  await settled(page);
  const option = await held(page, page.locator('.h5-chat-option', { hasText: 'pnpm' }), `option-${name}`);
  assert.match(option.down, /linear-gradient/, 'an option row tints while held');
  assert.equal(option.up, 'none');
  engine.chat.resolve(QUESTIONS.id, 'denied');
  engine.chat.setState('idle');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

async function ownLinks(browser, { wide, app = false, linkedSession = false }) {
  const engine = createEngine({ instanceId: 'vps-id', linkedChat: linkedSession });
  if (!app && !linkedSession) engine.state.terminals.push({ terminal_id: 't2', title: 'Chat two', agent: 'claude', ui: 'chat', session_id: 'sess-2', work_dir: CWD });
  const service = createPrototypeService({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-protos-')), log: () => {} });
  engine.protos.use(createPrototypeRouter({ backend: createPrototypeBackend({ service }) }));
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const made = await (await fetch(`${base}/api/prototypes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Corner Coffee', device: 'phone' }) })).json();
  assert.match(made.id, /^pr-[a-z0-9]{10}$/);
  const t = await openPage(browser, base, wide, {}, app ? () => {
    window.appOpened = [];
    window.webkit = { messageHandlers: { tagentOpen: { postMessage: value => window.appOpened.push(value) } } };
  } : null);
  const { page, context } = t;
  const popups = [];
  context.on('page', other => popups.push(other));
  await context.route('https://elsewhere.example.com/**', route => route.fulfill({ contentType: 'text/html', body: 'elsewhere' }));
  if (linkedSession) {
    // The chat of the linked engine: its task's row, whatever the start opened by itself.
    const row = page.locator('#h5-tasks .h5-terminal-list[aria-label="ON-VPS"] .h5-terminal-row[data-session="t1"] .h5-terminal-main');
    const task = page.locator('#h5-tasks .h5-task-title:text-is("ON-VPS")');
    await page.waitForTimeout(300);
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    await task.waitFor(WAIT);
    await settled(page);
    if (!(await row.isVisible())) await (wide ? task.click() : task.tap());
    await row.waitFor(WAIT);
    await (wide ? row.click() : row.tap());
    await until(() => page.evaluate(() => Boolean(window.H5UI.get().chat && window.H5UI.get().chat.key.startsWith('remote:7'))), 'the linked chat');
    await page.locator('#h5-terminal .h5-chat-answer').first().waitFor(WAIT);
    await settled(page);
  } else await openChat(t);
  await until(() => engine.state.addressesAsked > 0, 'the addresses are read');
  await page.waitForTimeout(300);

  const own = `${OWN}/h5?proto=${made.id}`;
  const linked = `${VPS}/h5?proto=${made.id}`;
  const missing = `${VPS}/h5?proto=pr-zzzzzzzzzz`;
  const inChinese = `${OWN}/open?to=%2Fh5%3Fproto%3D${made.id}`;
  engine.chat.push({ type: 'user', id: 'u-links', text: `\u770B${own}\u3002`, images: 0, source: 'page' });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-links', [fx.text(`\u6253\u5F00${own}\u770B\u770B\u3002\n\n\u89C1 ${inChinese}\uFF0C\u7136\u540E\n\n[linked](${linked}) [missing](${missing}) [web](${FOREIGN})`)]) });
  // By the link's whole name: the prototype's id is random, and the bare addresses that show it must not match by chance.
  const answer = page.locator('.h5-chat-answer').filter({ has: page.getByRole('link', { name: 'linked', exact: true }) }).last();
  const named = name => answer.getByRole('link', { name, exact: true });
  await named('web').waitFor(WAIT);
  // The bare addresses in Chinese sentences end where the terminal ends them.
  assert.deepEqual(await answer.locator('a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))), [own, inChinese, linked, missing, FOREIGN]);
  const press = locator => (wide ? locator.click() : locator.tap());
  const opensInPlace = async locator => {
    await press(locator);
    await page.locator('#h5-proto-viewer #h5-proto-back').waitFor(WAIT);
    assert.equal(await page.locator('#h5-confirm-accept').count(), 0, 'no question');
    await page.waitForTimeout(400);
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => !document.querySelector('#h5-protos') && window.H5UI.get().app === null);
    await answer.waitFor(WAIT);
    await settled(page);
    assert.equal(popups.length, 0, 'nothing opens outside');
    assert.equal(page.url(), `${base}/h5`);
  };
  await opensInPlace(answer.locator(`a[href="${own}"]`));
  await opensInPlace(answer.locator(`a[href="${inChinese}"]`));
  await opensInPlace(answer.locator(`a[href="${linked}"]`));
  await opensInPlace(page.locator(`.h5-chat-bubble a[href="${own}"]`).last());
  if (app) assert.deepEqual(await page.evaluate(() => window.appOpened), [], 'not handed to the app');

  // A prototype the linked engine's address names but this page's Prototypes lacks is left to open outside, like any other link.
  await press(named('missing'));
  if (app) await until(async () => (await page.evaluate(() => window.appOpened.length)) === 1, 'handed to the app');
  else {
    await page.locator('#h5-confirm-accept').waitFor(WAIT);
    await page.keyboard.press('Escape');
    await page.locator('#h5-confirm-accept').waitFor({ state: 'detached', ...WAIT });
  }
  assert.equal(await page.locator('#h5-protos').count(), 0);

  // An ordinary web link does what it did; a browser's Cmd or Ctrl click on an own link still opens a new tab.
  await press(named('web'));
  await until(() => popups.length === 1, 'a new tab');
  assert.equal(await page.locator('#h5-protos').count(), 0);
  if (wide && !app) {
    await answer.locator(`a[href="${own}"]`).click({ modifiers: ['ControlOrMeta'] });
    await until(() => popups.length === 2, 'a new tab for a Cmd or Ctrl click');
    assert.equal(await page.locator('#h5-protos').count(), 0);
  }
  await offeredLinks({ t, engine, own, popups, app, wide, linkedSession });
  assert.deepEqual(t.errors, []);
  await context.close();
  server.closeAllConnections();
  server.close();
}

// A link a program of the chat opened, offered on the chat's stream ("Links opened by programs" in docs/design/open-links.md): the same page rules
// as for a terminal, answered with a request of the chat's routes.
async function offeredLinks({ t, engine, own, popups, app, wide, linkedSession }) {
  const { page, context } = t;
  const name = `${wide ? '1440' : '390'}${app ? '-app' : ''}${linkedSession ? '-linked' : ''}`;
  const results = () => calls(engine, '/open-link-result').map(call => [call.body.id, call.body.shown]);
  const offer = async (id, url) => {
    const before = results().length;
    engine.chat.offer(id, url);
    await until(() => results().length > before, `an answer to ${id}`);
    return results().at(-1);
  };
  const quiet = async () => {
    await page.waitForTimeout(400);
    assert.equal(await page.locator('#h5-protos').count(), 0, 'no prototype opens');
    assert.equal(await page.locator('#h5-open-link-bar').count(), 0, 'no bar');
  };
  const outside = popups.length;
  const opened = app ? await page.evaluate(() => window.appOpened.length) : 0;
  if (await page.locator('#h5-protos').count()) throw new Error('a prototype is still open');

  // An own page opens in place, as for a terminal: at once in the Mac app, from the link bar's Open in a browser.
  assert.deepEqual(await offer('o1', own), ['o1', true]);
  if (!app) {
    await page.locator('#h5-open-link-bar').waitFor(WAIT);
    await settled(page);
    await (wide ? page.locator('#h5-open-link-open').click() : page.locator('#h5-open-link-open').tap());
  }
  await page.locator('#h5-proto-viewer #h5-proto-back').waitFor(WAIT);
  await page.waitForTimeout(400);
  await page.evaluate(() => history.back());
  await page.waitForFunction(() => !document.querySelector('#h5-protos') && window.H5UI.get().app === null);
  await settled(page);
  if (linkedSession) assert.ok(calls(engine, '/open-link-result').at(-1).path.startsWith('/api/remote-servers/7/'), 'answered through the linked engine');

  // Another address: the Mac app opens it at once, a browser shows the link bar.
  const foreign = 'https://example.com/pr/42';
  assert.deepEqual(await offer('o2', foreign), ['o2', true]);
  if (app) await until(async () => (await page.evaluate(() => window.appOpened.length)) === opened + 1, 'handed to the app');
  else {
    await page.locator('#h5-open-link-bar').waitFor(WAIT);
    await settled(page);
    assert.equal(await page.locator('#h5-open-link-url').textContent(), foreign);
    assert.match(await page.locator('#h5-open-link-title').textContent(), /^Claude wants to open a link$/);
    // The bar is over the chat, not under it.
    assert.ok(await page.locator('#h5-open-link-open').evaluate(node => { const r = node.getBoundingClientRect(); return node.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), 'the bar is on top');
    await shot(page, `open-link-${name}.png`);
    await (wide ? page.locator('#h5-open-link-dismiss').click() : page.locator('#h5-open-link-dismiss').tap());
    await page.locator('#h5-open-link-bar').waitFor({ state: 'detached', ...WAIT });
  }

  // Another page was first: nothing opens here.
  engine.chat.taken = false;
  assert.deepEqual(await offer('o3', own), ['o3', true]);
  await quiet();
  assert.deepEqual(await offer('o4', foreign), ['o4', true]);
  await quiet();
  engine.chat.taken = true;

  // A page nobody used lately says it does not show the session.
  await page.evaluate(() => { window.__tAgentActivity.at = 0; });
  assert.deepEqual(await offer('o5', own), ['o5', false]);
  await quiet();
  await page.evaluate(() => { window.__tAgentActivity.at = Date.now(); });
  assert.equal(popups.length, outside, 'nothing opened in a new tab');
  if (app) assert.equal(await page.evaluate(() => window.appOpened.length), opened + 1);

  // Its waiting links go away when another session is shown, and the chat that is left has no stream any more.
  if (!app && !linkedSession) {
    assert.deepEqual(await offer('o6', foreign), ['o6', true]);
    await page.locator('#h5-open-link-bar').waitFor(WAIT);
    await page.evaluate(() => window.H5UI.actions.openTerminalLink({ sourceKey: 'local', taskId: 1, terminalId: 't2' }));
    await until(() => page.evaluate(() => Boolean(window.H5UI.get().chat && window.H5UI.get().chat.key.endsWith('|t2'))), 'the other chat');
    await page.locator('#h5-open-link-bar').waitFor({ state: 'detached', ...WAIT });
  }
}

// A chat last written on an earlier day: the person's message shows the date before the time, and that row of actions is wide enough to reach the
// middle of a phone. With the message scrolled to the height of "Jump to latest", the button is over it and gets the tap.
async function dated(browser, base, engine, { width, zh }) {
  const name = `${width}${zh ? '-zh' : ''}`;
  const long = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long answer.`).join('\n\n');
  const entry = (n, type, message) => ({ uuid: fx.uuid(950 + n), type, parent_tool_use_id: null, timestamp: new Date(fx.at(n) - 3 * 86400000).toISOString(), message });
  const answer = n => entry(n, 'assistant', { id: `d${n}`, role: 'assistant', content: [fx.text(long)] });
  Object.assign(engine.chat, { history: [answer(1), entry(2, 'user', { role: 'user', content: 'Older question.' }), answer(3)], events: [], pending: [], queue: [], todos: [], tasks: [],
    usage: null, state: 'idle', info: { ...fx.INFO, cwd: CWD } });
  const t = await openPage(browser, base, false, { viewport: { width, height: 844 }, ...(zh ? { locale: 'zh-CN' } : {}) });
  const { page } = t;
  await openChat(t);
  const user = page.locator('.h5-chat-user');
  const time = user.locator('.h5-chat-time');
  assert.match(await time.textContent(), zh ? /^\d+\u6708\d+\u65e5 \d\d:\d\d$/ : /^\d+ \w+ \d\d:\d\d$/);
  const latest = page.locator('.h5-chat-latest');
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = 0; });
  await latest.waitFor(WAIT);
  await settled(page);
  await user.evaluate(node => {
    const middle = element => { const r = element.getBoundingClientRect(); return r.top + r.height / 2; };
    node.closest('.h5-chat-scroll').scrollTop += middle(node.querySelector('.h5-chat-time')) - middle(document.querySelector('.h5-chat-latest'));
  });
  await settled(page);
  const hit = await latest.evaluate(button => {
    const r = button.getBoundingClientRect();
    const a = document.querySelector('.h5-chat-user .h5-chat-time').getBoundingClientRect();
    const [left, right] = [Math.max(a.left, r.left), Math.min(a.right, r.right)];
    const y = r.top + r.height / 2;
    return { under: right > left && a.top < r.bottom && a.bottom > r.top, at: { x: (left + right) / 2 - r.left, y: y - r.top },
      taken: [4, r.width / 2, (left + right) / 2 - r.left, r.width - 4].every(x => button.contains(document.elementFromPoint(r.left + x, y))) };
  });
  assert.ok(hit.under, `the dated time lies under the button (${name})`);
  await shot(page, `dated-${name}.png`);
  assert.ok(hit.taken, `the button is over the message (${name})`);
  await latest.tap({ position: hit.at });
  await latest.waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

// A background task's end notice in the history, and one that arrives live: a note, never a block of the person's ("History" in claude-chat.md).
async function taskNotice(browser, base, engine, wide) {
  const notice = '<task-notification>\n<task-id>t9</task-id>\n<output-file>/tmp/x/t9.output</output-file>\n<status>completed</status>\n<summary>Agent "Count the files" finished</summary>\n<result>Nine.</result>\n</task-notification>';
  const entry = (n, type, message, extra = {}) => ({ uuid: fx.uuid(980 + n), type, parent_tool_use_id: null, timestamp: new Date(fx.at(n)).toISOString(), message, ...extra });
  const answer = (n, text) => entry(n, 'assistant', { id: `tn${n}`, role: 'assistant', content: [fx.text(text)] });
  Object.assign(engine.chat, { history: [entry(1, 'user', { role: 'user', content: 'Count the files.' }, { origin: 'human' }), answer(2, 'A sub-agent counts them.'),
    entry(3, 'user', { role: 'user', content: notice }, { origin: 'task-notification' }), answer(4, 'There are nine files.')],
    events: [], pending: [], queue: [], todos: [], tasks: [], usage: null, state: 'idle', info: { ...fx.INFO, cwd: CWD } });
  const t = await openPage(browser, base, wide);
  const { page } = t;
  await openChat(t);
  const notes = page.locator('.h5-chat-note');
  await notes.first().waitFor(WAIT);
  // The line without the time that a wide window says at its end. The only result is shown with its reply; a tap shuts it and opens it again.
  const said = async () => (await notes.allTextContents()).map(text => text.replace(/\d\d:\d\d$/, ''));
  const nine = page.locator('.h5-chat-answer', { hasText: 'There are nine files.' });
  await nine.waitFor(WAIT);
  assert.deepEqual(await said(), ['Background task done \u00b7 Count the files']);
  const press = () => (wide ? notes.first().click() : notes.first().tap());
  await press();
  await nine.waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(await said(), ['Background task done \u00b7 Count the files\u00b7 Has a reply']);
  await press();
  await nine.waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-user').count(), 1);
  assert.doesNotMatch(await page.locator('.h5-chat-scroll').innerText(), /<task-notification>|task-id|\.output/);
  if (SHOTS) await shot(page, `task-notice-${wide ? 'computer-1440' : 'phone-390'}.png`);
  engine.chat.push({ type: 'sdk', message: { type: 'system', subtype: 'task_notification', uuid: fx.uuid(999), task_id: 't10', status: 'failed', summary: '' } });
  await until(async () => (await notes.count()) === 2, 'the live note');
  assert.equal((await said()).at(-1), 'Background task failed');
  // A sub-agent's live end carries its report: one line that says which one ended, whole in its title.
  const long = 'Check every size of the pictures in the conversation and the panel, on a phone and on a computer, and report what differs';
  engine.chat.push({ type: 'tasks', tasks: [{ id: 't11', type: 'local_agent', description: long, status: 'completed' }] });
  engine.chat.push({ type: 'sdk', message: { type: 'system', subtype: 'task_notification', uuid: fx.uuid(998), task_id: 't11', status: 'completed', summary: '**Done.** The report of the sub-agent.\nMore of it.' } });
  await until(async () => (await notes.count()) === 3, 'the note of the sub-agent');
  assert.deepEqual([(await said()).at(-1), await notes.last().getAttribute('title')], [`Background task done \u00b7 ${long}`, `Agent "${long}" finished`]);
  assert.ok((await notes.last().boundingBox()).height <= (wide ? 34 : 46), 'one line');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

(async () => {
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    await taskNotice(browser, base, engine, true);
    await taskNotice(browser, base, engine, false);
    engine.chat.history = fx.historyMessages(CWD);
    engine.chat.events = [];
    await computer(browser, base, engine);
    await phone(browser, base, engine);
    await chinese(browser, base, engine);
    await quiet(browser, base, engine);
    await quiet(browser, base, engine, 320, true);
    for (const zh of [false, true]) for (const width of [320, 360, 393]) await narrowLine(browser, base, engine, { width, zh });
    await parts(browser, base, engine, true);
    await parts(browser, base, engine, false, 390);
    await parts(browser, base, engine, false, 360);
    await row(browser, base, engine, { wide: true });
    await row(browser, base, engine, { wide: false, width: 390 });
    await row(browser, base, engine, { wide: false, width: 360 });
    await row(browser, base, engine, { wide: false, width: 320 });
    await row(browser, base, engine, { wide: true, zh: true });
    await row(browser, base, engine, { wide: false, width: 390, zh: true });
    await row(browser, base, engine, { wide: false, width: 360, zh: true });
    // The switch off: the classic composer and its status line.
    await row(browser, base, engine, { wide: true, classic: true });
    await row(browser, base, engine, { wide: false, width: 390, classic: true });
    await row(browser, base, engine, { wide: false, width: 320, zh: true, classic: true });
    for (const zh of [false, true]) for (const width of [390, 360, 320]) await dated(browser, base, engine, { width, zh });
    for (const [width, height, zh, classic] of [[1440, 900], [1280, 720], [390, 844], [360, 780], [390, 844, true], [360, 780, true], [320, 640], [1440, 900, false, true], [390, 844, false, true], [320, 640, false, true]]) await reviewed(browser, base, engine, { width, height, zh, classic });
    await pressed(browser, base, engine, true);
    await pressed(browser, base, engine, false);
    await ownLinks(browser, { wide: true });
    await ownLinks(browser, { wide: false });
    await ownLinks(browser, { wide: true, app: true });
    await ownLinks(browser, { wide: true, linkedSession: true });
    await ownLinks(browser, { wide: false, linkedSession: true });
    console.log('claude chat browser checks passed');
  } catch (error) {
    const last = pages[pages.length - 1];
    if (SHOTS && last) await last.screenshot({ path: path.join(SHOTS, 'failed.png') }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    server.closeAllConnections();
    server.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
