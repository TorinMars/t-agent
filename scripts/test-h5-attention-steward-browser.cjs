// The steward of T-Attention ("The page" in docs/design/attention-steward.md) in real Chromium against a stand-in server (express on a free port): the
// steward and attention routes are mocked here, its conversation is the `/chat` stub of test-support/claude-chat-fixtures.js (Claude is never started).
// - 1440x900 (pointer): the tile first in the column; not set up (the text, the two choices, Start and its request); the conversation drawn and a message
//   sent; Stop while it runs; Open session and Settings in More; each setting saved with its PATCH; "Auto" in the capture box and its request; "Ask the
//   steward instead", the note in the thread, a task without a session; the daily brief row; the key 0; the steward's own task left out.
// - switched off and unreachable; 390x844 (touch): the tile, the sub-page, back, "Auto" in the add sheet.
// - A pass in Chinese that fails on untranslated new text.
// - Speaking ("Voice conversation" in the doc), with stand-ins for window.VoiceInput and speechSynthesis: hold the tile and the box's microphone; the
//   spoken turn's answer read once in its language, a typed one not; Stop and the setting; the conversation's loop, its ends and its keys; on a
//   computer and, in Chinese, on a phone in touch input mode; without a way to read aloud.
// - Approving for the person: the row "Approve for me", its confirmation, "What always asks me", and the three decisions as lines of a task's thread; on a
//   computer and a phone, in Chinese.
// H5_SHOT_DIR=<dir> saves screenshots.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const express = require('express');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');
const { ALWAYS_ASK } = require('../lib/approval-rules');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.H5_SHOT_DIR || '';
const WAIT = { timeout: 10000 };
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
const pageErrors = [];
const ASSIGNEES = [{ id: 'as_1', name: 'TAGENT', short: 'TAG', session: { instance: 'i1', task: 1, terminal: 't1' }, tags: [], order: 0 }];
const SESSION = { instance: 'i1', task: 50, terminal: 'st1' };
const CHAT = '/api/tasks/50/terminals/st1/chat';

function freshItems() {
  const item = (id, title, status, extra = {}) => ({ id, title, status, priority: 'none', source: 'cli', updated_at: ago(10), created_at: ago(60), context: {}, ...extra });
  const session = { tagent: { task_id: '1', terminal_id: 't1' }, assignee: 'as_1' };
  return [
    item(1, 'Login page keeps spinning', 'working', { context: session, custom_status: '1/2' }),
    item(2, 'Renew the domain', 'todo'),
    item(3, 'Daily brief', 'todo', {
      external_ref: 'steward:brief',
      schedule: { kind: 'repeat', freq: 'daily', time: '09:00' }, schedule_state: 'waiting', next_at: new Date(Date.now() + 86400000).toISOString(),
      then_action: { kind: 'prompt', task_id: 50, terminal_id: 'st1', text: '[T-Attention: write the daily brief.]' },
    }),
    item(4, 'Own listener task of the steward', 'waiting_user', { context: { steward: true, tagent: { task_id: '50', terminal_id: 'st1' } } }),
  ];
}

function createServer({ steward, offline = false, assignees = ASSIGNEES, items = null, sessions = [], cloud = null } = {}) {
  const chat = fx.createChatStub({ history: fx.historyMessages('/work/steward'), info: { ...fx.INFO, cwd: '/work/steward' } });
  const state = {
    steward: steward || { set_up: false, session: null, enabled: true, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, voice: { read: true }, permission_mode: 'default', bypass_blocked: null, state: 'stopped', home: 'i1' },
    calls: [], items: items || freshItems(), events: {}, offline,
  };
  const app = express();
  app.get(['/', '/h5'], (req, res) => res.type('html').sendFile(path.join(root, 'public/h5.html')));
  app.use(express.static(path.join(root, 'public'), { index: false }));
  app.get('/api/system/version', (req, res) => res.json({ app_version: '0.0.0', boot_id: 'b1', instance_id: 'i1' }));
  app.all('/api/system/*', (req, res) => res.json({ status: 'current', is_update_admin: false }));
  app.get('/auth/me', (req, res) => res.json({ effective_work_dir: '/work' }));
  app.get('/api/remote-servers', (req, res) => res.json([]));
  app.get('/api/task-groups', (req, res) => res.json([{ key: 'doing', name: 'Doing', sort_order: 1 }]));
  app.get('/api/tasks', (req, res) => res.json([{ id: 1, title: 'T-Agent', status: 'doing', work_dir: '/work' }, { id: 50, title: 'T-Attention steward', status: 'doing', work_dir: '/work/steward' }]));
  app.get('/api/tasks/1/terminals', (req, res) => res.json([{ terminal_id: 't1', title: 'TAGENT', agent: 'claude' }]));
  app.get('/api/tasks/50/terminals', (req, res) => res.json([{ terminal_id: 'st1', title: 'Steward', agent: 'claude', ui: 'chat' }]));
  // The busy sessions of the list run in the page's activity too.
  app.get('/api/tasks/terminal-activity', (req, res) => res.json(sessions.filter(entry => entry.state === 'busy').reduce((all, entry) => ({ ...all, [entry.task]: { ...all[entry.task], [entry.terminal]: 'running' } }), {})));
  app.get('/api/tasks/terminal-subagents', (req, res) => res.json({}));
  chat.mount(app, CHAT, express);
  const json = express.json();
  const note = req => state.calls.push({ method: req.method, path: req.path, body: req.body });
  const run = { run: { run_id: 'run-1', state: 'sent' } };
  app.get('/api/attention', (req, res) => res.json({ items: state.items, host: 'T01', instance_id: 'i1' }));
  app.post('/api/attention', json, (req, res) => { note(req); res.status(201).json({ id: 9, title: req.body.title, status: 'todo', context: {} }); });
  app.get('/api/attention/assignees', (req, res) => res.json({ assignees, limits: {} }));
  app.get('/api/mindmap-sessions/sessions', (req, res) => res.json({ engines: [{ instance_id: 'i1', name: 'T01', online: true }], sessions }));
  app.get('/api/attention/steward', (req, res) => (state.offline ? res.status(503).json({ error: 'ATTENTION_MAIN_OFFLINE', message: 'The main engine cannot be reached' }) : res.json({ steward: state.steward })));
  app.post('/api/attention/steward/setup', json, (req, res) => {
    note(req);
    state.steward = { ...state.steward, set_up: true, session: SESSION, state: 'idle', tidy: req.body.tidy, brief: req.body.brief, enabled: true, ...(req.body.permission_mode ? { permission_mode: req.body.permission_mode } : {}) };
    res.json({ steward: state.steward });
  });
  app.patch('/api/attention/steward', json, (req, res) => { note(req);
    state.steward = { ...state.steward, ...req.body, ...(req.body.approvals ? { approvals: { ...state.steward.approvals, ...req.body.approvals } } : {}) };
    res.json({ steward: state.steward });
    // As the server does: the mode goes to the session, which tells its pages.
    if (req.body.permission_mode) { chat.info.permission_mode = req.body.permission_mode; chat.push({ type: 'info', info: chat.info }); }
  });
  app.post('/api/attention/steward/auto', json, (req, res) => { note(req); res.status(202).json(run); });
  app.post('/api/attention/steward/messages', json, (req, res) => {
    note(req);
    // The server keeps the question in the task's history.
    // Spoken words for the steward itself arrive in its chat under the server's header, and its turn starts.
    if (req.body.via === 'voice' && !req.body.about) {
      // As a delivery does, it comes when the session takes it: here once the page's chat is connected.
      const id = `spoken-${state.calls.length}`;
      const deliver = () => {
        if (!chat.streams.size) { setTimeout(deliver, 50); return; }
        chat.setState('running');
        chat.push({ type: 'user', id, text: `[T-Attention: the user said this by voice; your answer is read aloud.]\n${req.body.text}`, images: 0, source: 'page' });
      };
      deliver();
      return res.status(202).json(run);
    }
    (state.events[req.body.about] ||= []).unshift({ id: 100 + state.calls.length, at: new Date().toISOString(), type: 'activity', data: { kind: 'note', text: req.body.text, to: 'steward', via: req.body.via } });
    res.status(202).json(state.wait ? { run: { run_id: 'run-w', state: 'waiting' } } : run);
  });
  app.get('/api/attention/assignees/runs/:run', (req, res) => setTimeout(() => res.json({ run_id: req.params.run, state: 'waiting' }), 2000));
  app.post('/api/attention/assignees/commands/undo', json, (req, res) => { note(req); res.json({ ok: true }); });
  // The cloud voice (none unless a test hands one in: an engine without the routes).
  if (cloud) {
    app.get('/api/speech/voice/status', (req, res) => res.json(cloud.status));
    app.post('/api/speech/voice/read', json, (req, res) => {
      note(req);
      setTimeout(() => {
        if (cloud.fail) return res.status(cloud.fail).json({ error: cloud.message, message: cloud.message });
        return res.type('audio/wav').send(Buffer.from('RIFF'));
      }, cloud.delay || 0);
    });
  }
  app.get('/api/attention/plugins', (req, res) => res.json({ listeners: [], notifiers: [] }));
  app.get('/api/attention/settings/guide', (req, res) => res.json({ closed: true }));
  app.get('/api/attention/updates', (req, res) => res.json({ updates: [], unread: 0, total: 0 }));
  app.get('/api/attention/:id', (req, res) => {
    const item = state.items.find(entry => String(entry.id) === req.params.id);
    if (!item) return res.status(404).json({ error: 'NOT_FOUND' });
    return res.json({ item, events: state.events[item.id] || [] });
  });
  app.use((req, res) => res.status(404).json({ error: 'not mocked' }));
  return { app, chat, state };
}

const listen = app => new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve(server)); });
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await settled(page); await page.screenshot({ path: path.join(SHOTS, name) }); } };
const pages = [];
const posted = (engine, suffix) => engine.state.calls.filter(call => call.method === 'POST' && call.path.endsWith(suffix));
const patched = engine => engine.state.calls.filter(call => call.method === 'PATCH').map(call => call.body);
const chatSent = engine => engine.chat.calls.filter(call => call.method === 'POST' && call.path.endsWith('/messages'));
const height = locator => locator.evaluate(node => Math.round(node.getBoundingClientRect().height * 10) / 10);
const until = async (check, message) => {
  const end = Date.now() + 10000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${message}`);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};

async function open(browser, engine, { phone = false, lang = 'en', clock = false } = {}) {
  const server = await listen(engine.app);
  const context = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) }
    : { viewport: { width: 1440, height: 900 }, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const page = await context.newPage();
  pages.push(page);
  if (clock) await page.clock.install();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(value => {
    if (value === 'zh') localStorage.setItem('ta-lang', 'zh');
    localStorage.setItem('h5-attention-guide-open', '0');
    window.__streams = [];
    window.WebSocket = class { constructor() { this.readyState = 0; } send() {} close() {} };
    window.EventSource = class extends EventTarget {
      constructor(address) { super(); window.__streams.push(this); this.url = address; this.readyState = 0; setTimeout(() => { this.readyState = 1; const event = new Event('open'); this.onopen?.(event); this.dispatchEvent(event); }, 50); }
      close() { this.readyState = 2; }
    };
  }, lang);
  await page.addInitScript(activityStreamMock);
  await page.goto(`http://127.0.0.1:${server.address().port}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention && window.H5UI.get().attention.status === 'ready');
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.locator('.h5-desk').waitFor(WAIT);
  await page.locator('#h5-steward').waitFor(WAIT);
  return { page, context, close: async () => { await context.close(); server.closeAllConnections(); await new Promise(done => server.close(done)); } };
}

// The new words of the page: none is left in English in the Chinese page.
const WORDS = ['Steward', 'Start the steward', 'Daily brief', 'Rewrite asks', 'Given to the', 'Ask the steward', 'To the steward', 'Start it again', 'Stop waking', 'Choices', 'Back to the conversation', 'Message the steward', 'not set up', 'It is a Claude session', 'Manage:', 'Report: a', 'Chat: say', 'No wake-ups', 'Auto', 'Hand out', 'Settings', 'idle'];
async function assertChinese(page, where) {
  const text = await page.locator('#h5-attention-sheet').innerText();
  const left = WORDS.filter(word => text.includes(word));
  assert.deepEqual(left, [], `untranslated on ${where}: ${left.join(', ')}`);
}

async function computer(browser, lang) {
  const engine = createServer();
  engine.state.events[1] = [
    { id: 2, item_id: 1, at: ago(5), type: 'activity', data: { kind: 'note', by: 'steward', text: lang === 'zh' ? '\u767b\u5f55\u9875\u5df2\u7ecf\u6539\u4e86\u4e00\u534a\uff0c\u8fd8\u5dee\u6d4b\u8bd5\u3002' : 'The login page is half done; the tests are left.' } },
    { id: 1, item_id: 1, at: ago(40), type: 'activity', data: { kind: 'prompt', text: 'The login page keeps spinning. Find out why.' } },
  ];
  const t = await open(browser, engine, { lang });
  const { page } = t;
  const zh = lang === 'zh';
  // The tile is first, over a divider and the assignees; the steward's own task is not on the desk; the daily brief is planned.
  assert.deepEqual(await page.locator('#h5-attention-assignees > *').evaluateAll(nodes => nodes.slice(0, 3).map(node => node.id || node.className.match(/h5-[a-z-]+/)[0])), ['h5-steward', 'h5-steward-divider', 'h5-assignee']);
  assert.equal(await page.locator('#h5-steward').getAttribute('aria-label'), zh ? '\u603b\u7ba1\uff1a\u672a\u542f\u7528\u3002\u70b9\u51fb\u6253\u5f00\uff0c\u6309\u4f4f\u8bf4\u8bdd' : 'Steward: not set up. Click to open, hold to speak');
  assert.equal(await page.locator('.h5-desk-row', { hasText: 'Own listener task' }).count(), 0);
  assert.match(await page.locator('#h5-desk-to').textContent(), zh ? /\u6211/ : /Mine/, 'no steward yet, no Auto');
  // Not set up.
  await page.locator('#h5-steward').click();
  await page.locator('#h5-steward-setup').waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward-setup-time').inputValue(), '09:00');
  assert.equal(await page.locator('#h5-steward-setup-tidy').isChecked(), true);
  if (zh) await assertChinese(page, 'set up');
  await shot(page, `${lang}-computer-not-set-up.png`);
  await page.locator('#h5-steward-start').click();
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  assert.deepEqual(posted(engine, '/steward/setup')[0].body, { brief: { enabled: true, time: '09:00' }, tidy: true, permission_mode: 'default' });
  assert.equal(await page.locator('#h5-steward').getAttribute('data-state'), 'idle');
  // A message goes out with the chat's own route; while a turn runs there is Stop.
  await page.locator('#h5-steward-input').fill('What is waiting for me?');
  await page.keyboard.press('Enter');
  await until(() => chatSent(engine).length === 1, 'the message is sent');
  assert.equal(chatSent(engine)[0].body.text, 'What is waiting for me?');
  await page.locator('#h5-steward-chat', { hasText: 'What is waiting for me?' }).waitFor(WAIT);
  engine.chat.setState('running');
  await page.locator('#h5-steward-interrupt').click(WAIT);
  await until(() => engine.chat.calls.some(call => call.path.endsWith('/interrupt')), 'Stop');
  engine.chat.setState('idle');
  await page.locator('#h5-steward-interrupt').waitFor({ state: 'detached', timeout: 10000 });
  await settled(page);
  await shot(page, `${lang}-computer-conversation.png`);
  // A request of the session is answered here.
  engine.chat.ask(fx.PERMISSION);
  await page.locator('#h5-steward-chat .h5-chat-request').waitFor(WAIT);
  engine.chat.resolve(fx.PERMISSION.id);
  await page.locator('#h5-steward-chat .h5-chat-request').waitFor({ state: 'detached', timeout: 10000 });
  // Settings, each saved when chosen.
  await page.locator('#h5-steward-more').click();
  assert.deepEqual(await page.locator('#h5-steward-menu [role="menuitem"]').evaluateAll(nodes => nodes.map(node => node.dataset.action)), ['open', 'settings']);
  await page.locator('#h5-steward-menu [data-action="settings"]').click();
  await page.locator('#h5-steward-settings').waitFor(WAIT);
  if (zh) await assertChinese(page, 'settings');
  await shot(page, `${lang}-computer-settings.png`);
  await page.locator('#h5-steward-tidy').click();
  await until(() => patched(engine).length === 1, 'tidy saved');
  await page.locator('#h5-steward-time').fill('08:30');
  await page.keyboard.press('Enter');
  await until(() => patched(engine).length === 2, 'the time saved');
  await page.locator('#h5-steward-brief-on').click();
  await until(() => patched(engine).length === 3, 'the brief switch saved');
  await page.locator('#h5-steward-model').click();
  await page.locator('[role="option"]:not([data-value=""])').first().click();
  await until(() => patched(engine).length === 4, 'the model saved');
  const [tidy, time, brief, model] = patched(engine);
  assert.deepEqual(tidy, { tidy: false });
  assert.deepEqual(time, { brief: { enabled: true, time: '08:30' } });
  assert.deepEqual(brief, { brief: { enabled: false, time: '08:30' } });
  assert.equal(typeof model.model, 'string');
  await page.locator('#h5-steward-back').click();
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  // Auto is the default of a first use; its button hands out.
  assert.match(await page.locator('#h5-desk-to').textContent(), zh ? /\u81ea\u52a8/ : /Auto/);
  assert.match(await page.locator('#h5-desk-capture-send').textContent(), zh ? /./ : /Hand out/);
  assert.equal(await page.locator('#h5-desk-when').isDisabled(), true);
  await page.locator('#h5-desk-capture-input').fill('Give the login page to TAGENT, due Friday');
  await page.keyboard.press('Enter');
  await page.getByText(zh ? '\u5df2\u4ea4\u7ed9\u603b\u7ba1' : 'Given to the steward').waitFor(WAIT);
  assert.deepEqual(posted(engine, '/steward/auto')[0].body, { text: 'Give the login page to TAGENT, due Friday', via: 'text' });
  // A task with a session: the box can be turned into a question to the steward; its note is in the thread.
  await page.locator('.h5-desk-row', { hasText: 'Login page' }).locator('.h5-desk-open').click();
  await page.locator('#h5-desk-pane [data-line="steward"]').waitFor(WAIT);
  await page.locator('#h5-desk-pane .h5-desk-ask-steward').click();
  assert.equal(await page.locator('#h5-desk-pane .h5-desk-steward-chip').count(), 1);
  assert.equal(await page.locator('#h5-desk-say-input').getAttribute('aria-label'), zh ? '\u5411\u603b\u7ba1\u8be2\u95ee\u8fd9\u4e2a\u4efb\u52a1…' : 'Ask the steward about this task…');
  await page.locator('#h5-desk-say-input').fill(zh ? '\u8fd9\u4e2a\u4efb\u52a1\u505a\u5230\u54ea\u4e86\uff1f' : 'How far is this?');
  await page.keyboard.press('Enter');
  await page.locator('#h5-desk-pane [data-line="me"] .h5-desk-to-steward').waitFor(WAIT);
  assert.deepEqual(posted(engine, '/steward/messages')[0].body, { text: zh ? '\u8fd9\u4e2a\u4efb\u52a1\u505a\u5230\u54ea\u4e86\uff1f' : 'How far is this?', via: 'text', about: 1 });
  if (zh) await assertChinese(page, 'task');
  await shot(page, `${lang}-computer-task-note.png`);
  assert.equal(await page.locator('#h5-desk-pane [data-line="me"] .h5-desk-to-steward').count(), 1, 'drawn once');
  // A busy steward: the capsule offers Undo, which takes the run back.
  // The box takes the next line once the page has the answer to the first one.
  await page.waitForTimeout(500);
  engine.state.wait = true;
  await page.locator('#h5-desk-say-input').fill('And the tests?');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: zh ? '\u64a4\u9500' : 'Undo' }).click();
  await until(() => posted(engine, '/commands/undo').length === 1, 'taken back');
  assert.deepEqual(posted(engine, '/commands/undo')[0].body, { run_id: 'run-w' });
  await page.locator('#h5-desk-pane .h5-desk-steward-chip .MuiChip-deleteIcon').click();
  assert.equal(await page.locator('#h5-desk-pane .h5-desk-steward-chip').count(), 0);
  // A task without a session has the box only for the steward, with nothing to turn off.
  await page.locator('.h5-desk-row', { hasText: 'Renew the domain' }).locator('.h5-desk-open').click();
  await page.locator('#h5-desk-pane .h5-desk-steward-chip').waitFor(WAIT);
  assert.equal(await page.locator('#h5-desk-pane .h5-desk-steward-chip .MuiChip-deleteIcon').count(), 0);
  // The daily brief's row opens the settings; the key 0 the conversation.
  await page.locator('.h5-desk-row', { hasText: zh ? '\u6bcf\u65e5\u7b80\u62a5' : 'Daily brief' }).locator('.h5-desk-open').click();
  await page.locator('#h5-steward-settings').waitFor(WAIT);
  await page.locator('.h5-desk-row', { hasText: 'Renew the domain' }).locator('.h5-desk-open').click();
  await page.locator('#h5-desk-pane .h5-desk-task').waitFor(WAIT);
  await page.locator('#h5-desk-pane .h5-desk-head').click();
  await page.keyboard.press('0');
  await page.locator('#h5-steward-pane').waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward').getAttribute('aria-current'), 'true');
  await t.close();
}

async function offAndGone(browser) {
  const off = createServer({ steward: { set_up: true, session: SESSION, enabled: false, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, state: 'idle' } });
  const first = await open(browser, off);
  await first.page.locator('#h5-desk-to').click();
  assert.equal(await first.page.locator('.h5-desk-to-choice[data-value="auto"]').count(), 0, 'switched off: no Auto');
  await first.page.keyboard.press('Escape');
  await first.page.locator('.h5-desk-row', { hasText: 'Login page' }).locator('.h5-desk-open').click();
  await first.page.locator('#h5-desk-say-input').waitFor(WAIT);
  assert.equal(await first.page.locator('.h5-desk-ask-steward').isDisabled(), true, 'switched off: it says why');
  await first.page.locator('.h5-desk-steward-off', { hasText: 'switched off' }).waitFor(WAIT);
  await first.close();
  // Its session is gone: the pane says so and starts a new one.
  const gone = createServer({ steward: { set_up: true, session: SESSION, enabled: true, tidy: false, brief: { enabled: true, time: '07:00' }, model: null, state: 'missing' } });
  const second = await open(browser, gone);
  await second.page.locator('#h5-steward').click();
  await second.page.locator('#h5-steward-gone', { hasText: 'The steward\u2019s session is gone.' }).waitFor(WAIT);
  await second.page.locator('#h5-steward-again').click();
  await until(() => posted(gone, '/steward/setup').length === 1, 'started again');
  assert.deepEqual(posted(gone, '/steward/setup')[0].body, { brief: { enabled: true, time: '07:00' }, tidy: false });
  await second.close();
  // The engine that holds it cannot be reached.
  const away = createServer({ offline: true });
  const third = await open(browser, away);
  await third.page.locator('#h5-steward').click();
  await third.page.locator('#h5-steward-offline').waitFor(WAIT);
  assert.match(await third.page.locator('#h5-steward-offline').textContent(), /main engine cannot be reached/);
  away.state.offline = false;
  await third.page.locator('#h5-steward-retry').click();
  await third.page.locator('#h5-steward-setup').waitFor(WAIT);
  await third.close();
}

async function phone(browser, lang) {
  const engine = createServer({ steward: { set_up: true, session: SESSION, enabled: true, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, state: 'idle' } });
  const t = await open(browser, engine, { phone: true, lang });
  const { page } = t;
  assert.ok(await height(page.locator('#h5-steward')) >= 43.99);
  await page.locator('#h5-steward').tap();
  await page.locator('#h5-desk-page #h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  await settled(page);
  assert.ok(await height(page.locator('#h5-desk-back')) >= 43.99);
  assert.ok(await height(page.locator('#h5-steward-more')) >= 43.99);
  assert.equal(await page.evaluate(() => { const node = document.querySelector('#h5-steward-chat'); return node.scrollWidth <= node.clientWidth; }), true, 'nothing sticks out');
  await page.locator('#h5-steward-input').fill('What is waiting for me?');
  await page.locator('#h5-desk-page .h5-desk-send').tap();
  await until(() => chatSent(engine).length === 1, 'the message is sent');
  await page.locator('#h5-steward-chat', { hasText: 'What is waiting for me?' }).waitFor(WAIT);
  await shot(page, `${lang}-phone-conversation.png`);
  await page.locator('#h5-desk-back').tap();
  await page.locator('#h5-desk-page').waitFor({ state: 'detached', timeout: 10000 });
  await page.locator('#h5-attention-fab').tap();
  await page.locator('#h5-desk-capture[data-sheet]').waitFor(WAIT);
  assert.match(await page.locator('#h5-desk-to').textContent(), lang === 'zh' ? /\u81ea\u52a8/ : /Auto/);
  await page.locator('#h5-desk-capture-input').fill('Remind me to call at five');
  await shot(page, `${lang}-phone-add.png`);
  await page.locator('#h5-desk-capture-send').tap();
  await page.locator('#h5-desk-capture').waitFor({ state: 'hidden', timeout: 10000 });
  assert.deepEqual(posted(engine, '/steward/auto')[0].body, { text: 'Remind me to call at five', via: 'text' });
  await t.close();
  // Not set up on a phone: the text and the button in the sub-page.
  const fresh = createServer();
  const u = await open(browser, fresh, { phone: true, lang });
  await u.page.locator('#h5-steward').tap();
  await u.page.locator('#h5-desk-page #h5-steward-start').waitFor(WAIT);
  assert.ok(await height(u.page.locator('#h5-steward-start')) >= 43.99);
  await shot(u.page, `${lang}-phone-not-set-up.png`);
  await u.close();
}

// ── Speaking ──
// Stand-ins: the page's voice input (every microphone, the hidden ones too) and speechSynthesis, which keeps what it was asked to read.
const fakeVoice = () => {
  window.__voice = { live: null, starts: 0 };
  window.VoiceInput.attach = ({ textarea, button }) => {
    let state = 'idle';
    let handed = false;
    const tell = (type, detail) => !button.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, cancelable: true }));
    const end = () => { state = 'idle'; if (window.__voice.live === api) window.__voice.live = null; tell('voice-state', { state }); };
    const api = {
      enabled: true, textarea, button,
      get state() { return state; },
      prime() {}, unprime() {},
      start() { state = 'listening'; window.__voice.live = api; window.__voice.starts += 1; tell('voice-live', {}); return Promise.resolve(); },
      stop() { end(); },
      async finish() { end(); return true; },
      cancel() { if (state === 'idle') return; textarea.value = ''; end(); },
    };
    button.voiceInput = api;
    button.addEventListener('pointerdown', event => { handed = tell('voice-press', { event }); if (!handed && state === 'idle') api.start(); });
    button.addEventListener('click', event => { if (handed && event.detail !== 0) return; if (state !== 'idle') end(); });
    return api;
  };
};
// What the person says now, into the recording that runs.
const say = (page, text) => page.evaluate(words => { const { live } = window.__voice; live.textarea.value = words; live.textarea.dispatchEvent(new Event('input', { bubbles: true })); }, text);
const listening = page => page.evaluate(() => Boolean(window.__voice.live));
const fakeSpeech = () => {
  window.__spoken = [];
  let current = null;
  window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; this.lang = ''; this.voice = null; } };
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
    speaking: false, pending: false,
    getVoices: () => [{ name: 'Tingting', lang: 'zh-CN', localService: true }, { name: 'Samantha', lang: 'en-US', localService: true }],
    speak(utterance) { if (!utterance.text) return; current = utterance; window.__spoken.push({ text: utterance.text, lang: utterance.lang, voice: utterance.voice && utterance.voice.name, stopped: false }); },
    cancel() { if (!current) return; const was = current; current = null; window.__spoken[window.__spoken.length - 1].stopped = true; if (was.onerror) was.onerror({ error: 'interrupted' }); },
    addEventListener() {}, removeEventListener() {},
  } });
  window.__spokenEnd = () => { const was = current; current = null; if (was && was.onend) was.onend(); };
};
const spoken = page => page.evaluate(() => window.__spoken);
let answers = 0;
function reply(engine, text) {
  answers += 1;
  engine.chat.push({ type: 'sdk', message: { type: 'assistant', uuid: `answer-${answers}`, message: { id: `m-${answers}`, content: [{ type: 'text', text }] } } });
  engine.chat.setState('idle');
}
async function hold(page, locator, { away = false, touch = false } = {}) {
  const box = await locator.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const cdp = touch ? await page.context().newCDPSession(page) : null;
  const send = (type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  if (cdp) await send('touchStart', { x, y });
  else { await page.mouse.move(x, y); await page.mouse.down(); }
  await until(() => listening(page), 'the recording starts');
  const to = { x: x + 250, y: y - 250 };
  if (away) { if (cdp) await send('touchMove', to); else await page.mouse.move(to.x, to.y, { steps: 5 }); }
  return async () => { if (cdp) { await send('touchEnd'); await cdp.detach(); } else await page.mouse.up(); };
}
const ready = () => createServer({ steward: { set_up: true, session: SESSION, enabled: true, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, voice: { read: true }, state: 'idle' } });
const phase = (page, name) => page.locator(`#h5-steward-talk-bar[data-phase="${name}"]`).waitFor(WAIT);
const spokenSent = engine => posted(engine, '/steward/messages').map(call => call.body);
const zhText = { asked: '\u73b0\u5728\u6709\u54ea\u4e9b\u4efb\u52a1\u5728\u7b49\u6211\uff1f', answer: '**\u4e24\u4e2a\u4efb\u52a1**\u5728\u7b49\u4f60\uff1a#12 \u7aef\u53e3\uff0c#15 \u57df\u540d\u3002', read: '\u4e24\u4e2a\u4efb\u52a1\u5728\u7b49\u4f60\uff1a#12 \u7aef\u53e3\uff0c#15 \u57df\u540d\u3002' };

async function speaking(browser, { phone = false, lang = 'en' } = {}) {
  const engine = ready();
  const t = await open(browser, engine, { phone, lang });
  const { page } = t;
  const zh = lang === 'zh';
  const press = locator => (phone ? locator.tap() : locator.click());
  const tag = `${lang}-${phone ? 'phone' : 'computer'}`;
  await page.evaluate(fakeVoice);
  await page.evaluate(fakeSpeech);
  const tile = page.locator('#h5-steward');
  await until(async () => (await tile.getAttribute('data-state')) === 'idle', 'the steward is read');
  assert.equal(await tile.getAttribute('aria-label'), zh ? '\u603b\u7ba1\uff1a\u7a7a\u95f2\u3002\u70b9\u51fb\u6253\u5f00\uff0c\u6309\u4f4f\u8bf4\u8bdd' : 'Steward: idle. Click to open, hold to speak');

  // Held and slid away: nothing is sent.
  const cancel = await hold(page, tile, { away: true, touch: phone });
  await page.locator('#h5-steward-listening[data-cancel="true"]').waitFor(WAIT);
  await say(page, 'not this');
  await cancel();
  await page.locator('#h5-steward-listening').waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(spokenSent(engine), []);
  assert.equal(await page.locator('#h5-steward-pane').count(), 0, 'and nothing is opened');

  // Held and let go: sent by voice, the pane opens, the answer is read once, in Chinese with a Mandarin voice.
  const release = await hold(page, tile, { touch: phone });
  await say(page, zh ? zhText.asked : 'What waits for me?');
  await page.locator('#h5-steward-listening').waitFor(WAIT);
  await shot(page, `${tag}-hold-tile.png`);
  await release();
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  await until(() => spokenSent(engine).length === 1, 'sent');
  assert.deepEqual(spokenSent(engine)[0], { text: zh ? zhText.asked : 'What waits for me?', via: 'voice' });
  await page.locator('#h5-steward-chat', { hasText: zh ? zhText.asked : 'What waits for me?' }).waitFor(WAIT);
  assert.deepEqual(await spoken(page), [], 'not before the turn is over');
  reply(engine, zh ? zhText.answer : 'Two tasks wait for you: [the port](http://x.test) and the domain.');
  await page.locator('#h5-steward-reading').waitFor(WAIT);
  assert.deepEqual(await spoken(page), [{ text: zh ? zhText.read : 'Two tasks wait for you: the port and the domain.', lang: zh ? 'zh-CN' : 'en-US', voice: zh ? 'Tingting' : 'Samantha', stopped: false }]);
  if (phone) assert.ok(await height(page.locator('#h5-steward-read-stop')) >= 43.99);
  await shot(page, `${tag}-reading.png`);
  await press(page.locator('#h5-steward-read-stop'));
  await page.locator('#h5-steward-reading').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal((await spoken(page))[0].stopped, true);

  // A typed message is not read.
  await page.locator('#h5-steward-input').fill('Typed question');
  await press(page.locator('.h5-desk-send'));
  await until(() => chatSent(engine).length === 1, 'typed');
  reply(engine, 'A typed answer.');
  await page.locator('#h5-steward-chat', { hasText: 'A typed answer.' }).waitFor(WAIT);
  await page.waitForTimeout(300);
  assert.equal((await spoken(page)).length, 1);

  // The box's microphone: a tap dictates into the draft, a hold records and sends.
  const mic = page.locator('.h5-steward-conversation .h5-desk-mic');
  if (phone) assert.ok(await height(mic) >= 39.99);
  await press(mic);
  await until(() => listening(page), 'dictating');
  await say(page, 'a draft');
  assert.equal(await page.locator('#h5-steward-input').inputValue(), 'a draft');
  await press(mic);
  await until(async () => !(await listening(page)), 'dictation ended');
  assert.equal(spokenSent(engine).length, 1, 'a tap sends nothing');
  const letGo = await hold(page, mic, { touch: phone });
  await say(page, 'Held at the box');
  await letGo();
  await until(() => spokenSent(engine).length === 2, 'sent from the box');
  assert.deepEqual(spokenSent(engine)[1], { text: 'Held at the box', via: 'voice' });
  assert.equal(await page.locator('#h5-steward-input').inputValue(), 'a draft', 'the draft stays');
  reply(engine, 'Done.');
  await until(async () => (await spoken(page)).length === 2, 'read');
  assert.deepEqual([(await spoken(page))[1].lang, (await spoken(page))[1].text], ['en-US', 'Done.']);
  await page.keyboard.press('Escape');
  await page.locator('#h5-steward-reading').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await page.locator('#h5-steward-pane').count(), 1, 'Escape stopped the reading only');

  // The setting off: a spoken turn is not read.
  await press(page.locator('#h5-steward-more'));
  await page.locator('#h5-steward-menu [data-action="settings"]').click();
  await page.locator('#h5-steward-read').waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward-read').isChecked(), true);
  await page.locator('#h5-steward-read').click();
  await until(() => patched(engine).length === 1, 'saved');
  assert.deepEqual(patched(engine)[0], { voice: { read: false } });
  await shot(page, `${tag}-settings.png`);
  await press(page.locator('#h5-steward-back'));
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  const off = await hold(page, page.locator('.h5-steward-conversation .h5-desk-mic'), { touch: phone });
  await say(page, 'Quietly');
  await off();
  await until(() => spokenSent(engine).length === 3, 'sent');
  reply(engine, 'Not read.');
  await page.locator('#h5-steward-chat', { hasText: 'Not read.' }).waitFor(WAIT);
  await page.waitForTimeout(300);
  assert.equal((await spoken(page)).length, 2);

  // The voice conversation: listening, thinking, speaking, listening; it reads whatever the setting says.
  const button = page.locator('#h5-steward-talk');
  // The capsules of the held sends above are gone before the loop starts.
  const given = page.getByText(zh ? '\u5df2\u4ea4\u7ed9\u603b\u7ba1' : 'Given to the steward');
  await given.first().waitFor({ state: 'detached', timeout: 20000 });
  if (phone) assert.ok(await height(button) >= 43.99);
  await press(button);
  await phase(page, 'listening');
  assert.equal(await page.locator('#h5-steward-input').count(), 0, 'the bar stands in the box\'s place');
  if (phone) assert.ok(await height(page.locator('#h5-steward-talk-end')) >= 43.99);
  await say(page, zh ? zhText.asked : 'And the domain');
  assert.equal(await page.locator('.h5-steward-talk-text').textContent(), zh ? zhText.asked : 'And the domain');
  await shot(page, `${tag}-talk-listening.png`);
  await phase(page, 'thinking');
  await until(() => spokenSent(engine).length === 4, 'sent after the quiet time');
  assert.equal(await page.locator('.h5-steward-talk-text').textContent(), zh ? zhText.asked : 'And the domain', 'while it thinks: the person\'s words');
  assert.equal(await page.getByText(zh ? '\u5df2\u4ea4\u7ed9\u603b\u7ba1' : 'Given to the steward').count(), 0, 'the loop shows no capsule');
  assert.equal(spokenSent(engine)[3].via, 'voice');
  assert.equal(await listening(page), false);
  await shot(page, `${tag}-talk-thinking.png`);
  reply(engine, zh ? zhText.answer : 'It renews on Friday.');
  await phase(page, 'speaking');
  assert.equal(await page.locator('.h5-steward-talk-text').textContent(), zh ? zhText.read : 'It renews on Friday.', 'while it reads: what is read');
  const thread = await page.locator('#h5-steward-chat').innerText();
  assert.ok(!thread.includes('[T-Attention'), 'no header line over the person\'s words');
  assert.ok(await page.locator('#h5-steward-chat .h5-chat-spoken').count() >= 1);
  assert.equal(await listening(page), false, 'nothing is recorded while it is read');
  assert.equal((await spoken(page)).length, 3);
  if (phone) assert.ok(await height(page.locator('#h5-steward-talk-now')) >= 43.99);
  await shot(page, `${tag}-talk-speaking.png`);
  await page.evaluate(() => window.__spokenEnd());
  await phase(page, 'listening');
  // Speak now, and the key, stop the reading and listen at once.
  for (const way of ['button', 'key']) {
    await say(page, `Again by ${way}`);
    await phase(page, 'thinking');
    await until(() => spokenSent(engine).length === (way === 'button' ? 5 : 6), 'sent');
    reply(engine, 'A long answer.');
    await phase(page, 'speaking');
    if (way === 'button') await press(page.locator('#h5-steward-talk-now'));
    else await page.keyboard.press('Space');
    await phase(page, 'listening');
    assert.equal((await spoken(page)).at(-1).stopped, true);
  }
  await press(page.locator('#h5-steward-talk-end'));
  await page.locator('#h5-steward-talk-bar').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await listening(page), false);
  // Escape ends it; a request of the session ends it with a notice and shows the card.
  await press(button);
  await phase(page, 'listening');
  await page.keyboard.press('Escape');
  await page.locator('#h5-steward-talk-bar').waitFor({ state: 'detached', timeout: 10000 });
  await press(button);
  await phase(page, 'listening');
  engine.chat.ask(fx.PERMISSION);
  await page.getByText(zh ? '\u8bed\u97f3\u5bf9\u8bdd\u5df2\u7ed3\u675f\uff1a\u603b\u7ba1\u9700\u8981\u4f60\u7684\u8bb8\u53ef' : 'Voice conversation ended: the steward needs your permission').waitFor(WAIT);
  await page.locator('#h5-steward-chat .h5-chat-request').waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward-talk-bar').count(), 0);
  engine.chat.resolve(fx.PERMISSION.id);
  // Leaving the pane ends it.
  await press(button);
  await phase(page, 'listening');
  if (phone) await page.locator('#h5-desk-back').tap();
  else await page.locator('.h5-desk-row', { hasText: 'Renew the domain' }).locator('.h5-desk-open').click();
  await page.locator('#h5-steward-talk-bar').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await listening(page), false);
  await t.close();
}

// Silence ends a conversation after 30 s; closing T-Attention ends one.
async function silence(browser) {
  const engine = ready();
  const t = await open(browser, engine, { clock: true });
  const { page } = t;
  await page.evaluate(fakeVoice);
  await page.evaluate(fakeSpeech);
  await page.locator('#h5-steward').click();
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  await page.locator('#h5-steward-talk').click();
  await phase(page, 'listening');
  await page.clock.fastForward(29000);
  await phase(page, 'listening');
  await page.clock.fastForward(1500);
  await page.getByText('Voice conversation ended: nothing was heard').waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward-talk-bar').count(), 0);
  assert.equal(await listening(page), false);
  await page.locator('#h5-steward-talk').click();
  await phase(page, 'listening');
  await page.evaluate(() => window.H5UI.actions.closeAttention());
  await until(async () => !(await listening(page)), 'closing T-Attention ends it');
  // Voice input turned off: the notice with the way to set it up.
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.locator('#h5-steward').click();
  await page.locator('#h5-steward-talk').waitFor(WAIT);
  await page.evaluate(() => window.VoiceInput.setEnabled(false));
  await page.locator('#h5-steward-talk').click();
  await page.getByText('Voice input is turned off').waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward-talk-bar').count(), 0);
  await t.close();
}

// A device with no way to read aloud: the button says so, and so does the setting's row.
async function mute(browser) {
  const engine = ready();
  const t = await open(browser, engine);
  const { page } = t;
  await page.evaluate(() => Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: undefined }));
  await page.locator('#h5-steward').click();
  await page.locator('#h5-steward-talk').waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward-talk').isDisabled(), true);
  assert.equal(await page.locator('#h5-steward-talk').getAttribute('title'), 'This device cannot read aloud');
  await page.locator('#h5-steward-more').click();
  await page.locator('#h5-steward-menu [data-action="settings"]').click();
  await page.getByText('This device cannot read aloud').waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward-read').isDisabled(), true);
  await t.close();
}

// ── Approving for the person ──
async function approving(browser, { phone = false, lang = 'en' } = {}) {
  const zh = lang === 'zh';
  const engine = createServer({ steward: { set_up: true, session: SESSION, enabled: true, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, voice: { read: true }, permission_mode: 'default', bypass_blocked: null, approvals: { level: 'off', always_ask: ALWAYS_ASK }, state: 'idle' } });
  const line = (id, minutes, data) => ({ id, item_id: 1, at: ago(minutes), type: 'activity', data: { kind: 'approval', by: 'steward', tool: 'Bash', command: 'npm run test:quick -- test/login.test.js', ...data } });
  engine.state.events[1] = [
    line(4, 2, { decision: 'timeout' }),
    line(3, 4, { decision: 'leave', reason: zh ? '\u4efb\u52a1\u91cc\u6ca1\u8bf4\u4e3a\u4ec0\u4e48\u8981\u53d1\u8bf7\u6c42\u3002' : 'The task does not say why it sends a request.' }),
    line(2, 6, { decision: 'allow' }),
    { id: 1, item_id: 1, at: ago(40), type: 'activity', data: { kind: 'prompt', text: 'The login page keeps spinning. Find out why.' } },
  ];
  const t = await open(browser, engine, { phone, lang });
  const { page } = t;
  const press = locator => (phone ? locator.tap() : locator.click());
  const tag = `${lang}-${phone ? 'phone' : 'computer'}`;
  // The three decisions in the thread.
  // The task is at work: on a phone it is in its own tab.
  if (phone) await page.locator('.h5-desk-tabs [data-tab="progress"]').tap();
  await press(page.locator('.h5-desk-row', { hasText: 'Login page' }).locator('.h5-desk-open'));
  const lines = page.locator('[data-line="approval"]');
  await lines.nth(2).waitFor(WAIT);
  assert.deepEqual(await lines.evaluateAll(nodes => nodes.map(node => node.dataset.decision)), ['allow', 'leave', 'timeout']);
  const words = await lines.allTextContents();
  assert.ok(words[0].startsWith(zh ? '\u603b\u7ba1\u6279\u51c6\u4e86\uff1a' : 'The steward allowed: Bash npm run'), words[0]);
  assert.ok(words[1].startsWith(zh ? '\u603b\u7ba1\u4ea4\u7ed9\u4f60\uff1a' : 'The steward left it to you: The task'), words[1]);
  assert.equal(words[2], zh ? '\u603b\u7ba1\u6ca1\u6709\u53ca\u65f6\u51b3\u5b9a' : 'The steward did not decide in time');
  await shot(page, `${tag}-approval-lines.png`);
  if (phone) await page.locator('#h5-desk-back').tap();
  // The row, its confirmation and the list.
  await press(page.locator('#h5-steward'));
  await page.locator('#h5-steward-more').waitFor(WAIT);
  await press(page.locator('#h5-steward-more'));
  await press(page.locator('#h5-steward-menu [data-action="settings"]'));
  const row = page.locator('#h5-steward-approve');
  await row.scrollIntoViewIfNeeded();
  assert.match(await row.textContent(), zh ? /\u5173\u95ed/ : /Off/);
  if (phone) assert.ok(await height(page.locator('#h5-steward-always')) >= 43.99);
  await shot(page, `${tag}-approve-row.png`);
  await press(row);
  await press(option(page, 'safe'));
  await page.locator('#h5-confirm', { hasText: zh ? '\u8ba9\u603b\u7ba1\u66ff\u4f60\u5ba1\u6279\uff1f' : 'Let the steward approve for you?' }).waitFor(WAIT);
  await shot(page, `${tag}-approve-confirm.png`);
  await press(page.locator('#h5-confirm-cancel'));
  await page.locator('#h5-confirm').waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(patched(engine), []);
  await press(row);
  await press(option(page, 'most'));
  await press(page.locator('#h5-confirm-accept'));
  await until(() => patched(engine).length === 1, 'the level is saved');
  assert.deepEqual(patched(engine)[0], { approvals: { level: 'most' } });
  await until(async () => (await row.textContent()).includes(zh ? '\u9664\u201c\u6c38\u8fdc\u95ee\u6211\u201d\u4ee5\u5916' : 'All but what always asks me'), 'the row says it');
  await press(page.locator('#h5-steward-always'));
  const list = page.locator('#h5-steward-always-list');
  await list.waitFor(WAIT);
  assert.equal(await list.locator('li').count(), ALWAYS_ASK.length);
  if (zh) for (const [at, sentence] of (await list.locator('li').allTextContents()).entries()) assert.notEqual(sentence, ALWAYS_ASK[at], `untranslated: ${sentence}`);
  await list.scrollIntoViewIfNeeded();
  await shot(page, `${tag}-always-asks.png`);
  // Off needs no confirmation.
  await row.scrollIntoViewIfNeeded();
  await press(row);
  await press(option(page, 'off'));
  await until(() => patched(engine).length === 2, 'off is saved');
  assert.deepEqual(patched(engine)[1], { approvals: { level: 'off' } });
  await t.close();
}

// ── The cloud voice ──
const TENCENT_VOICES = [
  { id: '101027', name: 'Zhimei', gender: 'female', kind: 'premium' }, { id: '101004', name: 'Zhiyun', gender: 'male', kind: 'premium' },
  { id: '501000', name: 'Zhibin', gender: 'male', kind: 'large-model' }, { id: '501004', name: 'Yuehua', gender: 'female', kind: 'large-model' },
];
const cloudStatus = () => {
  const languages = { 'zh-CN': { default: '101027', voices: TENCENT_VOICES }, 'en-US': { default: '101050', voices: [{ id: '101050', name: 'WeJack', gender: 'male' }] } };
  return { ready: true, reason: null, has_key: true, provider: 'tencent', providers: {}, languages };
};
const noKeyStatus = () => ({ ...cloudStatus(), ready: false, reason: 'no_key', has_key: false, provider: null });
// The audio element: what is played (a `data:` source is the silence of the gesture).
const fakeAudio = () => {
  window.__audio = { plays: [], primed: 0, now: null };
  window.Audio = class {
    constructor() { this.src = ''; }
    play() {
      if (this.src.startsWith('data:')) { window.__audio.primed += 1; return Promise.resolve(); }
      const entry = { src: this.src, stopped: false, ended: false };
      window.__audio.plays.push(entry);
      window.__audio.now = { entry, element: this };
      setTimeout(() => { if (!entry.stopped && this.onplaying) this.onplaying(); }, 20);
      return Promise.resolve();
    }
    pause() { const current = window.__audio.now; if (current && current.element === this && !current.entry.ended && this.src === current.entry.src) current.entry.stopped = true; }
  };
  window.__audioEnd = () => { const current = window.__audio.now; current.entry.ended = true; current.element.onended(); };
};
const plays = page => page.evaluate(() => window.__audio.plays);
const reads = engine => posted(engine, '/speech/voice/read').map(call => call.body);
const openSettings = async (page, press) => {
  await press(page.locator('#h5-steward-more'));
  await page.locator('#h5-steward-menu [data-action="settings"]').click();
  await page.locator('#h5-sec-steward-voice, #h5-rows-steward-voice').first().waitFor(WAIT);
};

async function cloudReading(browser, { phone = false, lang = 'en' } = {}) {
  const cloud = { status: cloudStatus() };
  const engine = createServer({ cloud, steward: { set_up: true, session: SESSION, enabled: true, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, voice: { read: true }, state: 'idle' } });
  const t = await open(browser, engine, { phone, lang });
  const { page } = t;
  const zh = lang === 'zh';
  const press = locator => (phone ? locator.tap() : locator.click());
  const tag = `${lang}-${phone ? 'phone' : 'computer'}`;
  await page.evaluate(fakeVoice);
  await page.evaluate(fakeSpeech);
  await page.evaluate(fakeAudio);
  const tile = page.locator('#h5-steward');
  await until(async () => (await tile.getAttribute('data-state')) === 'idle', 'the steward is read');
  await press(tile);
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);

  // The settings: the source, the voices of the status, Listen.
  await openSettings(page, press);
  await page.locator('#h5-steward-voice-zh').waitFor(WAIT);
  const source = page.locator('#h5-sec-steward-voice, #h5-rows-steward-voice').first();
  assert.ok((await source.innerText()).includes(zh ? '\u817e\u8baf\u4e91' : 'Tencent Cloud'), 'who reads is said');
  await shot(page, `${tag}-voice-ready.png`);
  await press(page.locator('#h5-steward-voice-zh'));
  const items = await page.locator('[role="option"]').allInnerTexts();
  assert.equal(items.length, 4);
  assert.ok(items[2].includes('Zhibin') && items[2].includes(zh ? '\u5927\u6a21\u578b' : 'Large model'), items[2]);
  await shot(page, `${tag}-voice-list.png`);
  await page.locator('[role="option"][data-value="501000"]').click();
  const listen = page.locator('#h5-steward-voice-listen');
  if (phone) assert.ok(await height(listen) >= 43.99);
  await press(listen);
  await until(async () => (await plays(page)).length === 1, 'the sample plays');
  assert.deepEqual(reads(engine)[0], { text: zh ? '\u4f60\u597d\uff0c\u4ee5\u540e\u603b\u7ba1\u7684\u56de\u7b54\u5c31\u7528\u8fd9\u4e2a\u58f0\u97f3\u8bfb\u7ed9\u4f60\u542c\u3002' : 'Hello, this is the voice that will read the steward\u2019s answers to you.', lang: 'zh-CN', provider: 'tencent', voice: '501000' });
  await press(listen);
  await until(async () => (await plays(page))[0].stopped, 'stopped');
  await press(page.locator('#h5-steward-back'));
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);

  // A spoken turn is read by the cloud voice with the chosen voice; the device says nothing.
  const spoke = async text => {
    const release = await hold(page, page.locator('.h5-steward-conversation .h5-desk-mic'), { touch: phone });
    await say(page, text);
    const before = spokenSent(engine).length;
    await release();
    await until(() => spokenSent(engine).length === before + 1, 'sent');
  };
  cloud.delay = 500;
  await spoke(zhText.asked);
  reply(engine, zhText.answer);
  await page.locator('#h5-steward-reading', { hasText: zh ? '\u6b63\u5728\u60f3' : 'Now thinking' }).waitFor(WAIT);
  await page.locator('#h5-steward-reading', { hasText: zh ? '\u6b63\u5728\u6717\u8bfb' : 'Reading aloud' }).waitFor(WAIT);
  assert.deepEqual(reads(engine)[1], { text: zhText.read, lang: 'zh-CN', provider: 'tencent', voice: '501000' });
  assert.equal((await plays(page)).length, 2);
  assert.deepEqual(await spoken(page), []);
  await press(page.locator('#h5-steward-read-stop'));
  await until(async () => (await plays(page))[1].stopped, 'stop stops the audio');

  // Stop while it is still on its way: nothing is played.
  await spoke('Again');
  reply(engine, 'Another answer.');
  await page.locator('#h5-steward-reading').waitFor(WAIT);
  await press(page.locator('#h5-steward-read-stop'));
  await page.waitForTimeout(800);
  assert.equal((await plays(page)).length, 2);
  assert.deepEqual(reads(engine)[2], { text: 'Another answer.', lang: 'en-US' });
  assert.deepEqual(await spoken(page), []);

  // The voice conversation: thinking while the audio is fetched, speaking with the sound, listening when it ends.
  await page.getByText(zh ? '\u5df2\u4ea4\u7ed9\u603b\u7ba1' : 'Given to the steward').first().waitFor({ state: 'detached', timeout: 20000 });
  await press(page.locator('#h5-steward-talk'));
  await phase(page, 'listening');
  await say(page, 'One more');
  await phase(page, 'thinking');
  await until(() => spokenSent(engine).length === 3, 'sent');
  reply(engine, 'It renews on Friday.');
  await page.locator('#h5-steward-talk-bar[data-loading="true"]').waitFor(WAIT);
  assert.equal(await page.locator('.h5-steward-talk-state').textContent(), zh ? '\u6b63\u5728\u60f3' : 'Now thinking');
  await page.locator('#h5-steward-talk-bar[data-phase="speaking"]:not([data-loading])').waitFor(WAIT);
  assert.equal(await page.locator('.h5-steward-talk-state').textContent(), zh ? '\u6b63\u5728\u6717\u8bfb' : 'Now speaking');
  await page.evaluate(() => window.__audioEnd());
  await phase(page, 'listening');
  await press(page.locator('#h5-steward-talk-end'));
  cloud.delay = 0;

  // A 409 falls back to the device's voice, says why once, and the cloud is not asked again.
  cloud.fail = 409;
  cloud.message = 'Tencent Cloud refused the key: check the SecretId and SecretKey, and allow the key to use Text To Speech in Tencent Cloud access management';
  const asked = reads(engine).length;
  await spoke('First after the refusal');
  reply(engine, 'Read by the device.');
  await until(async () => (await spoken(page)).length === 1, 'the device reads');
  const notice = page.getByText(zh ? '\u817e\u8baf\u4e91\u62d2\u7edd\u4e86\u5bc6\u94a5' : 'Tencent Cloud refused the key', { exact: false });
  await notice.first().waitFor(WAIT);
  await shot(page, `${tag}-voice-refused-notice.png`);
  await page.keyboard.press('Escape');
  await spoke('Second');
  reply(engine, 'Also read by the device.');
  await until(async () => (await spoken(page)).length === 2, 'the device reads again');
  assert.equal(reads(engine).length, asked + 1, 'not asked again');
  await page.keyboard.press('Escape');
  await openSettings(page, press);
  await page.locator('#h5-sec-steward-voice, #h5-rows-steward-voice').first().getByText(zh ? '\u817e\u8baf\u4e91\u62d2\u7edd' : 'refused the key', { exact: false }).waitFor(WAIT);
  await shot(page, `${tag}-voice-refused.png`);

  // This device's voice: no voice list, no request.
  await press(page.locator('#h5-steward-voice-source'));
  await page.locator('[role="option"][data-value="device"]').click();
  await page.locator('#h5-steward-voice-zh').waitFor({ state: 'detached', timeout: 10000 });
  await shot(page, `${tag}-voice-device.png`);
  await press(page.locator('#h5-steward-back'));
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  cloud.fail = 0;
  await spoke('Third');
  reply(engine, 'Device only.');
  await until(async () => (await spoken(page)).length === 3, 'read by the device');
  assert.equal(reads(engine).length, asked + 1);
  await t.close();
}

// No key saved: the row says so; the device reads.
async function cloudNoKey(browser, lang, { phone = false } = {}) {
  const engine = createServer({ cloud: { status: noKeyStatus() }, steward: { set_up: true, session: SESSION, enabled: true, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, voice: { read: true }, state: 'idle' } });
  const t = await open(browser, engine, { lang, phone });
  const { page } = t;
  const press = locator => (phone ? locator.tap() : locator.click());
  await press(page.locator('#h5-steward'));
  await openSettings(page, press);
  await page.getByText(lang === 'zh' ? '\u8fd8\u6ca1\u6709\u4fdd\u5b58\u5bc6\u94a5' : 'No key saved', { exact: false }).waitFor(WAIT);
  assert.equal(await page.locator('#h5-steward-voice-zh').count(), 0);
  await shot(page, `${lang}-${phone ? 'phone' : 'computer'}-voice-no-key.png`);
  await t.close();
}

// ── Permissions and requests ──
const option = (page, mode) => page.locator(`[role="option"][data-value="${mode}"]`);
async function permissions(browser, lang) {
  const zh = lang === 'zh';
  const engine = createServer();
  const t = await open(browser, engine, { lang });
  const { page } = t;
  await page.locator('#h5-steward').click();
  const row = page.locator('#h5-steward-setup-mode');
  await row.waitFor(WAIT);
  // Full permission is asked about once; Cancel keeps the mode.
  await row.click();
  await option(page, 'bypassPermissions').click();
  await page.locator('#h5-confirm').waitFor(WAIT);
  assert.equal(await page.locator('#h5-confirm-title').textContent(), zh ? '\u7ed9\u603b\u7ba1\u5b8c\u5168\u6743\u9650\uff1f' : 'Give the steward full permission?');
  if (zh) assert.ok(!/[A-Z][a-z]{3,} [a-z]{3,}/.test(await page.locator('#h5-confirm-body').innerText()), 'the dialog is Chinese');
  await shot(page, `${lang}-computer-full-permission.png`);
  await page.locator('#h5-confirm-cancel').click();
  await page.locator('#h5-confirm').waitFor({ state: 'detached', timeout: 10000 });
  assert.match(await row.textContent(), zh ? /\u9ed8\u8ba4/ : /Default/);
  await row.click();
  await option(page, 'acceptEdits').click();
  await shot(page, `${lang}-computer-permission-setup.png`);
  await page.locator('#h5-steward-start').click();
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  assert.equal(posted(engine, '/steward/setup')[0].body.permission_mode, 'acceptEdits');
  // The chat's own control under the conversation; the words are the chat's.
  engine.chat.info.permission_mode = 'acceptEdits';
  engine.chat.push({ type: 'info', info: engine.chat.info });
  const control = page.locator('#h5-steward-chat #h5-chat-mode[data-mode="acceptEdits"]');
  await control.waitFor(WAIT);
  await control.click();
  assert.deepEqual(await page.locator('[role="menuitemradio"][data-mode]').evaluateAll(nodes => nodes.map(node => node.dataset.mode)), ['default', 'acceptEdits', 'auto', 'bypassPermissions'], 'no plan mode');
  await page.locator('[role="menuitemradio"][data-mode="bypassPermissions"]').click();
  await page.locator('#h5-confirm-accept').waitFor(WAIT);
  assert.equal(patched(engine).length, 0, 'not before the answer');
  await page.locator('#h5-confirm-accept').click();
  await page.locator('#h5-steward-chat #h5-chat-mode[data-mode="bypassPermissions"]').waitFor(WAIT);
  assert.deepEqual(patched(engine), [{ permission_mode: 'bypassPermissions' }]);
  assert.equal(engine.chat.calls.filter(call => call.path.endsWith('/settings')).length, 0, 'the steward\'s own route, not the chat\'s');
  // The settings row says the same; a mode that asks needs no confirmation.
  await page.locator('#h5-steward-more').click();
  await page.locator('#h5-steward-menu [data-action="settings"]').click();
  const set = page.locator('#h5-steward-mode');
  await set.waitFor(WAIT);
  assert.match(await set.textContent(), zh ? /\u8df3\u8fc7\u6743\u9650\u786e\u8ba4/ : /Skip permissions/);
  await set.click();
  await option(page, 'default').click();
  await until(() => patched(engine).length === 2, 'saved');
  assert.equal(await page.locator('#h5-confirm').count(), 0);
  await shot(page, `${lang}-computer-permission-settings.png`);
  await page.locator('#h5-steward-back').click();
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  // A request is answered in the pane; while it waits the tile and the header say so.
  const card = page.locator('#h5-steward-chat .h5-chat-request');
  const answered = () => engine.chat.calls.filter(call => call.method === 'POST' && call.path.includes('/requests/')).map(call => call.body);
  const ask = async () => { engine.chat.ask(fx.PERMISSION); engine.chat.setState('waiting'); await card.waitFor(WAIT); };
  const gone = async () => { await card.waitFor({ state: 'detached', timeout: 10000 }); engine.chat.setState('idle'); };
  await ask();
  await page.locator('#h5-steward[data-state="needs you"]').waitFor(WAIT);
  await page.locator('#h5-steward-pane', { hasText: zh ? '\u9700\u8981\u4f60' : 'needs you' }).waitFor(WAIT);
  await shot(page, `${lang}-computer-request.png`);
  await card.locator('.h5-chat-allow').click();
  await gone();
  await ask();
  await card.locator('.h5-chat-deny').click();
  await gone();
  await ask();
  await card.locator('.h5-chat-always').click();
  await page.locator('.h5-chat-always-session').click();
  await gone();
  engine.chat.ask(fx.PLAN);
  await card.locator('.h5-chat-approve-edits').click();
  await gone();
  assert.deepEqual(answered().map(body => [body.decision, body.remember, body.mode_after || '']), [['allow', 'no', ''], ['deny', 'no', ''], ['allow', 'session', ''], ['allow', 'no', 'acceptEdits']]);
  await t.close();
  // Where Claude Code does not skip permissions the choice is there, disabled, with the reason.
  const blocked = createServer({ steward: { set_up: true, session: SESSION, enabled: true, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, voice: { read: true }, permission_mode: 'default', bypass_blocked: 'root', state: 'idle' } });
  const u = await open(browser, blocked, { lang });
  await u.page.locator('#h5-steward').click();
  await u.page.locator('#h5-steward-more').click();
  await u.page.locator('#h5-steward-menu [data-action="settings"]').click();
  await u.page.getByText('root', { exact: false }).first().waitFor(WAIT);
  await u.page.locator('#h5-steward-mode').click();
  assert.equal(await option(u.page, 'bypassPermissions').getAttribute('aria-disabled'), 'true');
  await u.close();
}

// ── Who is working ──
const NAMES = ['TAGENT', 'T-BROWSER', 'ANDROID', 'DOCS', 'OPS'];
function whoServer(zh) {
  const assignees = NAMES.map((name, i) => ({ id: `as_${i + 1}`, name, short: name.replace('-', '').slice(0, 3), session: { instance: 'i1', task: 1, terminal: `t${i + 1}` }, tags: [], order: i }));
  const item = (id, title, status, assignee, extra = {}) => ({ id, title, status, priority: 'none', source: 'cli', updated_at: ago(30), created_at: ago(90), context: { assignee }, ...extra });
  const items = [
    item(1, zh ? '\u767b\u5f55\u9875\u4e00\u76f4\u8f6c\u5708' : 'Login page keeps spinning', 'working', 'as_1', { custom_status: zh ? '\u8fd0\u884c\u6d4b\u8bd5' : 'Running tests' }),
    item(12, 'Renew the domain', 'todo', 'as_1'),
    item(11, zh ? '\u4e0b\u8f7d\u5217\u8868' : 'A list of downloads', 'waiting_user', 'as_2', { context: { assignee: 'as_2', ask: { question: zh ? '\u4e0b\u8f7d\u653e\u54ea\u4e2a\u76ee\u5f55\uff1f' : 'Which folder should downloads go to?', at: ago(10), options: [] } } }),
    item(13, zh ? '\u901a\u77e5\u680f\u5bf9\u8bdd' : 'Reply from the notification', 'working', 'as_3'),
  ];
  const session = (terminal, state, minutes) => ({ instance: 'i1', task: 1, terminal, task_title: 'T-Agent', title: terminal, state, asking: false, last_activity: ago(minutes), ui: 'terminal', engine: 'T01' });
  const sessions = [session('t1', 'busy', 12), session('t2', 'idle', 10), session('t3', 'busy', 40), session('t4', 'idle', 90), session('t5', 'stopped', 200), { ...SESSION, task_title: 'T-Attention steward', title: 'Steward', state: 'idle', asking: false, last_activity: ago(1), ui: 'chat' }];
  return createServer({ assignees, items, sessions, steward: { set_up: true, session: SESSION, enabled: true, tidy: true, brief: { enabled: true, time: '09:00' }, model: null, voice: { read: true }, permission_mode: 'default', bypass_blocked: null, state: 'idle' } });
}
// A change of one task, as the change feed sends it.
const change = (page, item) => page.evaluate(next => {
  for (const stream of window.__streams.filter(entry => String(entry.url).includes('/api/attention/stream'))) stream.dispatchEvent(new MessageEvent('change', { data: JSON.stringify({ kind: 'updated', item: next }) }));
}, item);
const ids = (page, scope) => page.locator(`${scope} .h5-who-row`).evaluateAll(nodes => nodes.map(node => node.dataset.assignee));
const cell = (page, id, name, scope = '#h5-who') => page.locator(`${scope} .h5-who-row[data-assignee="${id}"] .h5-who-${name}`).textContent();

async function who(browser, lang) {
  const zh = lang === 'zh';
  const engine = whoServer(zh);
  const t = await open(browser, engine, { lang, clock: true });
  const { page } = t;
  await page.locator('#h5-steward').click();
  await page.locator('#h5-who .h5-who-row[data-assignee="as_1"]').waitFor(WAIT);
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  // Those that wait first, then those at work by the longest; the rest in one line.
  assert.deepEqual(await ids(page, '#h5-who'), ['as_2', 'as_3', 'as_1']);
  assert.equal(await page.locator('#h5-who .h5-who-head').textContent(), zh ? '\u8c01\u5728\u5e72\u6d3b \u00b7 2 \u4e2a\u5728\u505a \u00b7 1 \u4e2a\u7b49\u4f60' : 'Who is working \u00b7 2 at work \u00b7 1 waits for you');
  assert.equal(await page.locator('#h5-who .h5-who-rest').textContent(), zh ? '\u53e6\u6709 2 \u4e2a\u7a7a\u95f2\u6216\u5df2\u505c\u6b62' : '2 more idle or stopped');
  assert.match(await cell(page, 'as_2', 'time'), zh ? /^\u7b49\u4e86 10 \u5206\u949f$/ : /^waited 10 min$/);
  assert.equal(await cell(page, 'as_2', 'step'), zh ? '\u4e0b\u8f7d\u653e\u54ea\u4e2a\u76ee\u5f55\uff1f' : 'Which folder should downloads go to?');
  assert.deepEqual([await cell(page, 'as_1', 'name'), await cell(page, 'as_1', 'step'), await cell(page, 'as_1', 'more'), await cell(page, 'as_1', 'time')], ['TAGENT', zh ? '\u8fd0\u884c\u6d4b\u8bd5' : 'Running tests', zh ? '\u53e6 1 \u9879' : '1 more task(s)', zh ? '12 \u5206\u949f' : '12 min']);
  assert.ok((await cell(page, 'as_1', 'task')).startsWith('#1 '));
  assert.equal(await cell(page, 'as_3', 'step'), '');
  assert.equal(await height(page.locator('#h5-who .h5-who-row').first()), 32);
  const [tile, name] = [await page.locator('#h5-who .h5-who-tile').first().boundingBox(), await page.locator('#h5-who .h5-who-name').first().boundingBox()];
  assert.ok(name.x - (tile.x + tile.width) >= 7.5, 'the name stands clear of the tile');
  const [part, chat] = [await page.locator('#h5-who').boundingBox(), await page.locator('#h5-steward-chat').boundingBox()];
  assert.ok(part.y + part.height <= chat.y + 1, 'above the conversation');
  await shot(page, `${lang}-computer-who.png`);
  // The idle and stopped ones open in place: a name and a state, not a button.
  await page.locator('#h5-who .h5-who-rest').click();
  assert.deepEqual(await ids(page, '#h5-who'), ['as_2', 'as_3', 'as_1', 'as_4', 'as_5']);
  assert.deepEqual([await cell(page, 'as_4', 'word'), await cell(page, 'as_5', 'word'), await cell(page, 'as_4', 'task'), await cell(page, 'as_4', 'time')], [zh ? '\u7a7a\u95f2' : 'idle', zh ? '\u5df2\u505c\u6b62' : 'stopped', '', '']);
  assert.equal(await page.locator('#h5-who .h5-who-row[data-assignee="as_4"]').evaluate(node => node.tagName), 'DIV');
  await shot(page, `${lang}-computer-who-all.png`);
  await page.locator('#h5-who .h5-who-rest').click();
  // The minute counts.
  await page.clock.fastForward('01:00');
  await until(async () => (await cell(page, 'as_1', 'time')) === (zh ? '13 \u5206\u949f' : '13 min'), 'a minute later');
  // Folded it is the heading alone, and stays so.
  await page.locator('#h5-who .h5-who-head').click();
  assert.equal(await page.locator('#h5-who .h5-who-row').count(), 0);
  await shot(page, `${lang}-computer-who-folded.png`);
  await page.locator('.h5-desk-row', { hasText: 'Renew the domain' }).locator('.h5-desk-open').click();
  await page.locator('#h5-desk-pane .h5-desk-task').waitFor(WAIT);
  await page.locator('#h5-steward').click();
  await page.locator('#h5-who .h5-who-head[aria-expanded="false"]').click();
  // A row opens its task on the desk.
  await page.locator('#h5-who .h5-who-row[data-assignee="as_1"]').click();
  await page.locator('#h5-desk-pane .h5-desk-task', { hasText: zh ? '\u767b\u5f55\u9875' : 'Login page' }).waitFor(WAIT);
  await page.locator('#h5-steward').click();
  await page.locator('#h5-who .h5-who-row[data-assignee="as_3"]').waitFor(WAIT);
  // The change feed: the task is finished, its assignee is no longer at work on it.
  await change(page, { ...engine.state.items.find(entry => entry.id === 13), status: 'done', updated_at: ago(0) });
  await until(async () => (await cell(page, 'as_3', 'task')) === '', 'the row follows the feed');
  await t.close();
}

async function whoPhone(browser, lang) {
  const zh = lang === 'zh';
  const engine = whoServer(zh);
  const t = await open(browser, engine, { phone: true, lang });
  const { page } = t;
  await page.locator('#h5-steward').tap();
  const line = page.locator('#h5-who-line');
  await line.waitFor(WAIT);
  await page.locator('#h5-steward-chat .h5-chat-answer').first().waitFor(WAIT);
  await settled(page);
  assert.equal(await line.locator('.h5-who-counts').textContent(), zh ? '2 \u4e2a\u5728\u505a \u00b7 1 \u4e2a\u7b49\u4f60' : '2 at work \u00b7 1 waits for you');
  assert.equal(await line.locator('.h5-who-tile').count(), 3);
  assert.ok(await height(line) >= 43.99);
  await shot(page, `${lang}-phone-who-line.png`);
  await line.tap();
  const sheet = page.locator('#h5-who-sheet');
  await sheet.locator('.h5-who-row').first().waitFor(WAIT);
  await settled(page);
  assert.deepEqual(await ids(page, '#h5-who-sheet'), ['as_2', 'as_3', 'as_1']);
  for (const row of await sheet.locator('.h5-who-row').all()) assert.ok(await height(row) >= 43.99);
  assert.ok(await height(sheet.locator('.h5-who-rest')) >= 43.99);
  await shot(page, `${lang}-phone-who-sheet.png`);
  await sheet.locator('.h5-who-rest').tap();
  assert.equal(await sheet.locator('.h5-who-row').count(), 5);
  await sheet.locator('.h5-who-row[data-assignee="as_1"]').tap();
  await sheet.waitFor({ state: 'hidden', timeout: 10000 });
  await page.locator('#h5-desk-page-title', { hasText: zh ? '\u767b\u5f55\u9875' : 'Login page' }).waitFor(WAIT);
  await page.locator('#h5-desk-page .h5-desk-task').waitFor(WAIT);
  await page.locator('#h5-desk-back').tap();
  await line.waitFor(WAIT);
  await page.locator('#h5-desk-back').tap();
  await page.locator('#h5-desk-page').waitFor({ state: 'detached', timeout: 10000 });
  await t.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await computer(browser, 'en');
    await offAndGone(browser);
    await phone(browser, 'en');
    await computer(browser, 'zh');
    if (SHOTS) await phone(browser, 'zh');
    await speaking(browser);
    await speaking(browser, { phone: true, lang: 'zh' });
    if (SHOTS) await speaking(browser, { lang: 'zh' });
    await cloudReading(browser);
    await cloudReading(browser, { phone: true, lang: 'zh' });
    if (SHOTS) await cloudReading(browser, { lang: 'zh' });
    await cloudNoKey(browser, 'en');
    await cloudNoKey(browser, 'zh', { phone: true });
    await silence(browser);
    await mute(browser);
    await approving(browser);
    await approving(browser, { lang: 'zh' });
    await approving(browser, { phone: true, lang: 'zh' });
    await permissions(browser, 'en');
    await permissions(browser, 'zh');
    await who(browser, 'en');
    await who(browser, 'zh');
    await whoPhone(browser, 'en');
    await whoPhone(browser, 'zh');
    assert.deepEqual(pageErrors, []);
    console.log('h5 attention steward: ok');
  } finally { await browser.close(); }
})().catch(async error => {
  console.error(error);
  if (pageErrors.length) console.error(pageErrors);
  if (SHOTS && pages.length) { try { await pages[pages.length - 1].screenshot({ path: path.join(SHOTS, 'failure.png') }); } catch { /* the page is gone */ } }
  process.exit(1);
});
