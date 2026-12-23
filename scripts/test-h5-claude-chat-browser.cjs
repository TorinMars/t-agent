// The Claude chat view ("Claude chat" in docs/design/claude-chat-page.md) in real headless Chromium against a stand-in engine (express on a free
// port) with the `/chat` routes of test-support/claude-chat-fixtures.js; Claude is never started.
// - history, a folded run, tool details, a streamed answer replaced by the final one, the status line, Stop, a message queued while a turn runs and
//   taken back, permission, question and plan requests, the header's model menu, reset, a dropped stream, 2,000 entries of which the last 400 are drawn, no terminal
//   parts, the choice greyed on an engine without `terminal:claude-chat`; 1440x900 with a mouse and 390x844 touch, English and Chinese.
// SCREENSHOTS=<dir> saves the pictures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

process.env.T_AGENT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-browser-'));
const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 10000 };
const CWD = '/home/t/tasks/self';

function createEngine() {
  const chat = fx.createChatStub({ history: fx.historyMessages(CWD), info: { ...fx.INFO, cwd: CWD }, pageSize: 2500 });
  const state = { terminals: [{ terminal_id: 't1', title: 'Chat one', agent: 'claude', ui: 'chat', session_id: 'sess-1', work_dir: CWD }], posts: [] };
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/home/t/tasks' }));
  app.get('/api/remote-servers', (req, res) => res.json([{ id: 7, name: 'VPS', status: 'online', base_url: 'http://10.0.0.7:14002', enabled: true }]));
  app.get('/api/remote-servers/7/info', (req, res) => res.json({ capabilities: ['tasks:archive', 'terminal:control', 'terminal:notebook'] }));
  app.get('/api/remote-servers/7/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/remote-servers/7/tasks', (req, res) => res.json([{ id: 2, title: 'ON-VPS', status: 'doing', work_dir: '/srv/vps' }]));
  app.get('/api/remote-servers/7/tasks/2/terminals', (req, res) => res.json([]));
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
  app.post('/api/tasks/1/terminal/ack', (req, res) => res.json({ success: true }));
  chat.mount(app, '/api/tasks/1/terminals/t1/chat', express);
  chat.mount(app, '/api/tasks/1/terminals/t2/chat', express);
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, state, chat };
}

async function openPage(browser, base, wide, extra = {}) {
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

async function openChat(t) {
  const { page, wide } = t;
  const shown = page.locator('#h5-terminal .h5-chat-answer').first();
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
const send = async (page, text) => { await page.locator('#h5-translate-input').fill(text); await page.locator('#h5-translate-input').press('Alt+Enter'); };

async function turn(engine) {
  engine.chat.setState('running');
  engine.chat.push({ type: 'user', id: 'u-live', text: 'Now add a check for the chunk size.', images: 0, source: 'page' });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-live1', [{ type: 'thinking', thinking: 'Find the build script.' }]) });
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-live1', [fx.toolUse('toolu_l1', 'Read', { file_path: `${CWD}/scripts/build-shell.js` })]) });
  engine.chat.push({ type: 'sdk', message: fx.userResult('toolu_l1', 'a\nb\nc') });
}

async function computer(browser, base, engine) {
  const t = await openPage(browser, base, true);
  const { page } = t;
  await openChat(t);
  const fold = page.locator('.h5-chat-fold').first();
  assert.match(await fold.textContent(), /4 tool calls · Read 2, Grep 1, Glob 1/);
  assert.equal(await page.locator('#h5-terminal .h5-xterm').count(), 0, 'no terminal');
  assert.equal(await page.locator('#h5-keys').count(), 0, 'no key row');
  assert.equal(await page.locator('#h5-term-width').count(), 0, 'no Wide terminal');
  assert.equal(t.sockets.filter(url => url.includes('terminalId=t1')).length, 0, 'no terminal socket');
  assert.match(await page.locator('.h5-chat-md table').first().textContent(), /fetch-vendor/);
  assert.match(await page.locator('.h5-chat-note-line', { hasText: 'exit 1' }).textContent(), /exit 1/);
  assert.equal(await page.locator('#h5-chat-model').textContent(), 'Sonnet 5.6');
  assert.equal(await page.locator('#h5-chat-context').textContent(), '38%');
  await until(() => calls(engine, '/presence').some(call => call.body.visible === true && typeof call.body.client === 'string'), 'presence');

  // A turn: streamed answer, then the final block in its place.
  await turn(engine);
  engine.chat.push({ type: 'delta', message_id: 'm-live2', index: 0, kind: 'text', text: 'I will add the ' });
  engine.chat.push({ type: 'delta', message_id: 'm-live2', index: 0, kind: 'text', text: 'check.' });
  await page.locator('.h5-chat-answer[data-streaming]', { hasText: 'I will add the check.' }).waitFor(WAIT);
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-live2', [fx.text('I will add the **check** to the build.')]) });
  await page.locator('.h5-chat-answer strong', { hasText: 'check' }).waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-answer', { hasText: 'I will add' }).count(), 1);
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-live3', [fx.toolUse('toolu_l2', 'Bash', { command: 'node scripts/build-page-bundles.js --check' })]) });
  await page.locator('.h5-chat-status', { hasText: /Running · 1m 1\ds · Bash/ }).waitFor(WAIT);
  assert.ok((await page.locator('.h5-chat-status').boundingBox()).height <= 22, 'one 20px line');
  const toolBox = await lines(page).last().locator('.h5-chat-tool-line').boundingBox();
  assert.ok(toolBox.height <= 25, `a tool line is 24px (${toolBox.height})`);

  // Open the fold and a failed call's detail; long output is cut.
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = 0; });
  await fold.waitFor(WAIT);
  await fold.click();
  await lines(page).filter({ hasText: 'Glob' }).waitFor(WAIT);
  await fold.click();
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
  // Handed to Claude: the queued row becomes a message.
  await send(page, 'Then run the tests.');
  await page.locator('.h5-chat-queued', { hasText: 'Then run the tests.' }).waitFor(WAIT);
  engine.chat.handOver(engine.chat.queue[0].id);
  await page.locator('.h5-chat-user', { hasText: 'Then run the tests.' }).waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-queued').count(), 0);

  // Requests, one after another.
  engine.chat.setState('waiting');
  engine.chat.ask(fx.PERMISSION);
  engine.chat.ask(fx.QUESTION);
  await page.locator('.h5-chat-request[data-kind="permission"]').waitFor(WAIT);
  assert.equal(await page.locator('.h5-chat-request-count').textContent(), '1 of 2');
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

  // Header menus.
  await page.locator('#h5-chat-model').click();
  await page.locator('[role="menuitem"][data-model="claude-opus-5-6"]').click();
  await until(() => calls(engine, '/settings').length === 1, 'settings');
  await page.waitForFunction(() => document.getElementById('h5-chat-model').textContent === 'Opus 5.6', null, WAIT);
  await page.locator('#h5-chat-mode').click();
  assert.equal(await page.locator('[role="menuitem"][data-mode="bypassPermissions"]').count(), 0, 'not offered unless allowed');
  await page.keyboard.press('Escape');

  // The stream drops and comes back after the last event.
  const opened = engine.chat.opened;
  const last = engine.chat.seq;
  engine.chat.drop();
  engine.chat.push({ type: 'sdk', message: fx.assistant('m-after', [fx.text('Back after the reconnect.')]) });
  await page.getByText('Back after the reconnect.').waitFor(WAIT);
  assert.ok(engine.chat.opened > opened);
  assert.ok(calls(engine, '/events', 'GET').at(-1).after >= last);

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

  // The choices: here chat is offered; on an engine without the capability it is greyed.
  await page.locator('#h5-tasks .h5-task-row:has(.h5-task-title:text-is("SELF-TAGENT")) .h5-task-add').click();
  await page.locator('#h5-new-session #h5-term-menu-actions button').first().waitFor(WAIT);
  const labels = await page.locator('#h5-new-session #h5-term-menu-actions button .h5-choice-label').allTextContents();
  assert.deepEqual(labels.slice(0, 3), ['Claude terminal', 'Claude chat', 'New Terminal']);
  await page.locator('#h5-new-session #h5-term-menu-actions button', { hasText: 'Claude chat' }).click();
  await until(() => engine.state.posts.length === 1, 'create');
  assert.equal(engine.state.posts[0].agent, 'claude');
  assert.equal(engine.state.posts[0].ui, 'chat');
  await page.locator('#h5-new-session').waitFor({ state: 'detached', ...WAIT });
  await page.locator('#h5-tasks .h5-task-row:has(.h5-task-title:text-is("ON-VPS")) .h5-task-add').click();
  const greyed = page.locator('#h5-new-session #h5-term-menu-actions button', { hasText: 'Claude chat' });
  await page.locator('#h5-new-session .h5-choice-note', { hasText: 'VPS needs an update first' }).waitFor(WAIT);
  assert.equal(await greyed.isDisabled(), true);
  await page.keyboard.press('Escape');
  assert.deepEqual(t.errors, []);
  await t.context.close();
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
  const tool = await lines(page).last().locator('.h5-chat-tool-line').boundingBox();
  assert.ok(tool.height >= 44, `44px rows in touch mode (${tool.height})`);
  for (const id of ['#h5-chat-stop', '#h5-chat-settings', '#h5-translate-button']) { // the phone's one chip is named after the model
    const box = await page.locator(id).boundingBox();
    assert.ok(box.height >= 44 && box.width >= 44, `${id} is a 44px target`);
  }
  await shot(page, 'chat-phone.png');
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
  await page.locator('#h5-translate-send').tap();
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
  assert.match(await page.locator('.h5-chat-fold').first().textContent(), /4 \u6b21\u5de5\u5177\u8c03\u7528/);
  await page.locator('.h5-chat-status', { hasText: '\u8fd0\u884c\u4e2d' }).waitFor(WAIT);
  await shot(page, 'chat-phone-zh.png');
  assert.deepEqual(t.errors, []);
  await t.context.close();
}

(async () => {
  const engine = createEngine();
  const server = await new Promise(resolve => { const s = engine.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    await computer(browser, base, engine);
    await phone(browser, base, engine);
    await chinese(browser, base, engine);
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
