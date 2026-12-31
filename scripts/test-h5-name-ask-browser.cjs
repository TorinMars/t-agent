// "Name this session" after Claude's `/clear` ("Asking for a name after /clear" in docs/design/terminals.md), in real Chromium with every route mocked, at computer
// size (1440x900, a mouse) and phone size (390x844, touch). The mocked engine keeps `naming_requests` in its activity stream and answers the terminal PATCH like the
// real one (a title renames and ends the request, `dismiss_naming` ends it without a name):
// - The shown terminal gets a request: the dialog opens at once (title, one field, Skip first, Name contained), and a name with Chinese and other characters is sent as
//   the terminal's ordinary rename (PATCH { title }); the dialog closes and the header shows the name.
// - Skip (and Escape) send { dismiss_naming: true }; an empty name is a skip; a failed save is said in the dialog and keeps it.
// - A request for another terminal raises an event notice "Name this session"; "Name" (a click on its button, a tap on a phone's banner) opens the same dialog.
// - A request that disappears from the engine (named on another device) closes the dialog and takes the notice back.
// SCREENSHOTS=<dir> saves the dialog.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { closesWithExit } = require('./h5-exit-helper.cjs');
const { settled } = require('./browser-test-wait.cjs');
const fx = require('../test-support/claude-chat-fixtures');

// A temporary data folder, so nothing here can reach the person's own data (the page itself only talks to the mocked routes).
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-name-ask-browser-'));
process.env.T_AGENT_DATA_DIR = TEMP;

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SCREENSHOTS || '';
const SHORT = { timeout: 8000 };
const NAME = '\u65b0\u4f1a\u8bdd café ☕'; // "new session", escaped: the source has no Chinese characters; plus an accent and an emoji to prove those pass through too

const LOCAL_TASKS = [{ id: 1, title: 'release-notes', status: 'doing' }];
const baseTerminals = () => [
  { terminal_id: 'cl1', title: 'Claude 1', agent: 'claude' },
  { terminal_id: 'cl2', title: 'Claude 2', agent: 'claude' },
  { terminal_id: 'ch1', title: 'Chat 1', agent: 'claude', ui: 'chat' },
];

async function openPage(browser, wide) {
  const viewport = wide ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  const context = await browser.newContext(wide ? { viewport, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) } : { viewport, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  // The fake engine: the terminals, the open naming requests ({ terminal id: { session_id, at } }) and what the PATCH route was sent.
  const server = { terminals: baseTerminals(), naming: {}, patches: [], messages: [], failSave: false };
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const { pathname } = url;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/auth/me') return json({ effective_work_dir: '/home/t/tasks' });
    if (pathname === '/api/remote-servers') return json([]);
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks' && method === 'GET') return json(LOCAL_TASKS);
    if (pathname === '/api/tasks/1/terminals' && method === 'GET') return json(server.terminals);
    // The pushed activity: one snapshot per connection (the page reconnects about every second, and reads the newest state each time).
    const naming = () => (Object.keys(server.naming).length ? { naming_requests: { 1: server.naming } } : {});
    if (pathname === '/api/tasks/terminal-activity/stream') {
      const snapshot = { activity: {}, subagents: {}, waiting_kind: {}, ...naming() };
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: `retry: 1000\n\nevent: activity\ndata: ${JSON.stringify(snapshot)}\n\n` });
    }
    if (pathname === '/api/tasks/terminal-activity') return json({ activity: {}, waiting_kind: {}, ...naming() });
    if (/terminal-subagents$/.test(pathname)) return json({});
    // The chat session: an idle conversation with no messages.
    const chat = pathname.match(/^\/api\/tasks\/1\/terminals\/ch1\/chat(\/[a-z]+)?$/);
    if (chat && method === 'GET') {
      if (!chat[1]) return json({ ui: 'chat', session_id: 'cccccccc-1111-4222-8333-444455556660', live: false, state: 'idle', info: fx.INFO, pending: [], queue: [], send_now: false, todos: [], tasks: [], usage: null, first_seq: 1, last_seq: 0 });
      if (chat[1] === '/history') return json({ messages: [], next: null });
      if (chat[1] === '/commands') return json({ commands: [], known: 'session' });
      if (chat[1] === '/events') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'retry: 1000\n\n: open\n\n' });
    }
    if (chat && method === 'POST' && chat[1] === '/messages') {
      const { id, text } = route.request().postDataJSON();
      server.messages.push(text);
      const title = text.replace(/^\/rename /, '');
      server.terminals.find(item => item.terminal_id === 'ch1').title = title;
      return json({ id, queued: false, renamed: title }, 202);
    }
    const patch = pathname.match(/^\/api\/tasks\/1\/terminals\/([^/]+)$/);
    if (patch && method === 'PATCH') {
      const body = route.request().postDataJSON();
      server.patches.push([patch[1], body]);
      if (body.dismiss_naming) { delete server.naming[patch[1]]; return json({ terminal_id: patch[1], dismissed: true }); }
      if (server.failSave) return json({ error: 'TERMINAL_TITLE_TOO_LONG' }, 400);
      const row = server.terminals.find(item => item.terminal_id === patch[1]);
      row.title = body.title;
      delete server.naming[patch[1]];
      return json({ terminal_id: patch[1], title: body.title });
    }
    if (/\/terminal\/ack$/.test(pathname)) return json({ success: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const press = locator => (wide ? locator.click() : locator.tap());
  const openSheet = async () => {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tasks .h5-task-item', { hasText: 'release-notes' }).waitFor();
    if (!wide) await settled(page);
  };
  // Shows a session of the task by its row in the task list.
  const show = async title => {
    await openSheet();
    const row = page.locator('#h5-tasks .h5-terminal-row', { hasText: title }).first();
    if (!(await row.waitFor({ timeout: 1500 }).then(() => true, () => false))) await press(page.locator('#h5-tasks .h5-task-item', { hasText: 'release-notes' }));
    await row.waitFor(SHORT);
    await press(row.locator('.h5-terminal-main'));
    await page.waitForFunction(name => (document.getElementById('h5-session-name') || {}).textContent === name, title, SHORT);
    if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
    await settled(page);
  };
  return { context, page, server, pageErrors, wide, press, show };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };
const dialog = page => page.locator('#h5-name-ask');
const request = (id, at = Date.now()) => ({ session_id: id, at });

async function checks(t) {
  const { page, server, wide, press, show } = t;
  const size = wide ? 'computer' : 'phone';
  await show('Claude 1');
  assert.equal(await dialog(page).count(), 0, `${size}: nothing is asked without a request`);

  // 1. A request for the shown terminal opens the dialog at once; Name is the ordinary rename.
  server.naming.cl1 = request('aaaaaaaa-1111-4222-8333-444455556661');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  assert.equal((await page.locator('#h5-name-ask-title').textContent()).trim(), 'Name this session');
  assert.equal(await page.locator('#h5-name-ask-input').evaluate(node => document.activeElement === node), true, `${size}: the field has the focus`);
  assert.match(await page.locator('#h5-name-ask-task').textContent(), /release-notes/, `${size}: it says which task`);
  const buttons = await page.locator('#h5-name-ask .MuiDialogActions-root button').evaluateAll(nodes => nodes.map(node => [node.textContent, node.className.includes('MuiButton-contained'), node.getBoundingClientRect().height]));
  assert.deepEqual(buttons.map(item => [item[0], item[1]]), [['Skip', false], ['Name', true]], `${size}: Skip first, Name contained`);
  // The one dialog pattern: 28px buttons with a pointer ("The dense theme" in docs/design/page-dialogs.md), 44px in touch input mode.
  assert.equal(await page.evaluate(() => document.documentElement.dataset.input), wide ? 'pointer' : 'touch', `${size}: the input mode`);
  assert.ok(buttons.every(item => (wide ? Math.abs(item[2] - 28) < 0.5 : item[2] >= 44)), `${size}: the button heights (${buttons.map(item => item[2])})`);
  await shot(page, `name-ask-${size}.png`);
  await page.locator('#h5-name-ask-input').fill(NAME);
  await press(page.locator('#h5-name-ask-save'));
  await dialog(page).waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.patches, [['cl1', { title: NAME }]], `${size}: the terminal's ordinary rename, with the text as typed`);
  await page.waitForFunction(name => (document.getElementById('h5-session-name') || {}).textContent === name, NAME, SHORT);
  assert.equal(await dialog(page).count(), 0, `${size}: the answered request does not come back`);

  // A press outside: typed text is kept; with an empty field it closes the dialog as Skip does.
  server.patches.length = 0;
  server.naming.cl1 = request('aaaaaaaa-1111-4222-8333-444455556669');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  await page.locator('#h5-name-ask-input').fill('half a name');
  await page.mouse.click(5, 5);
  await page.waitForTimeout(400);
  assert.equal(await page.locator('#h5-name-ask-input').inputValue(), 'half a name', `${size}: a press outside keeps what was typed`);
  assert.deepEqual(server.patches, [], `${size}: and ends nothing`);
  await page.locator('#h5-name-ask-input').fill('');
  await page.mouse.click(5, 5);
  await dialog(page).waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.patches, [['cl1', { dismiss_naming: true }]], `${size}: a press outside an empty question skips it`);

  // 2. A newer request: Skip sends dismiss_naming; Escape does too; an empty name is a skip.
  server.patches.length = 0;
  server.naming.cl1 = request('aaaaaaaa-1111-4222-8333-444455556662');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  await closesWithExit(page, '#h5-name-ask-skip', '#h5-name-ask');
  assert.deepEqual(server.patches, [['cl1', { dismiss_naming: true }]], `${size}: Skip ends the request without a name`);
  server.patches.length = 0;
  server.naming.cl1 = request('aaaaaaaa-1111-4222-8333-444455556663');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.patches, [['cl1', { dismiss_naming: true }]], `${size}: Escape is a skip`);
  server.patches.length = 0;
  server.naming.cl1 = request('aaaaaaaa-1111-4222-8333-444455556664');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  await page.locator('#h5-name-ask-input').fill('   ');
  await press(page.locator('#h5-name-ask-save'));
  await dialog(page).waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.patches, [['cl1', { dismiss_naming: true }]], `${size}: an empty name is a skip`);

  // 3. A failed save is said in the dialog and the dialog stays.
  server.patches.length = 0;
  server.failSave = true;
  server.naming.cl1 = request('aaaaaaaa-1111-4222-8333-444455556665');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  await page.locator('#h5-name-ask-input').fill('x');
  await press(page.locator('#h5-name-ask-save'));
  await page.locator('#h5-name-ask-error').waitFor(SHORT);
  assert.match(await page.locator('#h5-name-ask-error').textContent(), /Could not name the session/);
  assert.equal(await dialog(page).count(), 1, `${size}: the dialog stays after a failed save`);
  assert.equal(await page.locator('#h5-name-ask-save').isDisabled(), false);
  server.failSave = false;
  // 4. The request ends on the engine (named on another device): the dialog closes by itself.
  delete server.naming.cl1;
  await dialog(page).waitFor({ state: 'detached', ...SHORT });

  // 5. A request for the terminal that is not shown: an event notice; it opens the same dialog.
  server.patches.length = 0;
  server.naming.cl2 = request('bbbbbbbb-1111-4222-8333-444455556661');
  const notice = page.locator('.h5-notice-event', { hasText: 'Name this session' }).first();
  await notice.waitFor(SHORT);
  assert.equal(await dialog(page).count(), 0, `${size}: no dialog over the session that is shown`);
  assert.match(await notice.textContent(), /release-notes/, `${size}: the notice says which task`);
  if (wide) { await notice.hover(); await notice.locator('.h5-notice-action-button[data-action="Name"]').click(); } // the buttons show under the pointer
  else await notice.tap();
  await dialog(page).waitFor(SHORT);
  await settled(page);
  await press(page.locator('#h5-name-ask-skip'));
  await dialog(page).waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.patches, [['cl2', { dismiss_naming: true }]], `${size}: the request of the other terminal ended`);
  assert.equal(await page.locator('.h5-notice-event', { hasText: 'Name this session' }).count(), 0, `${size}: its notice went`);

  // 6. A notice goes when the request ends elsewhere; showing the terminal later opens the dialog once.
  server.naming.cl2 = request('bbbbbbbb-1111-4222-8333-444455556662');
  await page.locator('.h5-notice-event', { hasText: 'Name this session' }).first().waitFor(SHORT);
  delete server.naming.cl2;
  await page.waitForFunction(() => !document.querySelector('.h5-notice-event'), null, SHORT);
  server.naming.cl2 = request('bbbbbbbb-1111-4222-8333-444455556663');
  await page.locator('.h5-notice-event', { hasText: 'Name this session' }).first().waitFor(SHORT);
  await show('Claude 2');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  await press(page.locator('#h5-name-ask-skip'));
  await dialog(page).waitFor({ state: 'detached', ...SHORT });

  // 7. A chat session that is shown asks the same way (its `/clear` rides the same feed).
  await show('Chat 1');
  await page.locator('.h5-chat-root').waitFor(SHORT);
  server.patches.length = 0;
  server.naming.ch1 = request('cccccccc-1111-4222-8333-444455556661');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  assert.equal(await page.locator('#h5-name-ask-input').evaluate(node => document.activeElement === node), true, `${size}: the field has the focus over the chat`);
  await shot(page, `name-ask-chat-${size}.png`);
  await page.locator('#h5-name-ask-input').fill('Chat name');
  await press(page.locator('#h5-name-ask-save'));
  await dialog(page).waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.patches, [['ch1', { title: 'Chat name' }]], `${size}: the chat row is renamed`);
  await page.waitForFunction(() => (document.getElementById('h5-session-name') || {}).textContent === 'Chat name', null, SHORT);

  // 8. `/rename <name>` typed in the chat box: a short capsule, the new name in the header, no pending message. A bare `/rename` opens the dialog, which
  // no request closes and whose Cancel sends nothing.
  const box = page.locator('#h5-translate-input');
  const send = async text => { await box.fill(text); await press(page.locator('#h5-translate-send')); };
  server.patches.length = 0;
  await send('/rename Typed name');
  await page.waitForFunction(() => (document.getElementById('h5-session-name') || {}).textContent === 'Typed name', null, SHORT);
  await page.getByText('Session renamed').waitFor(SHORT);
  assert.deepEqual(server.messages, ['/rename Typed name'], `${size}: the engine renames`);
  assert.equal(await page.locator('.h5-chat-scroll [data-key^="u:"]').count(), 0, `${size}: no message row`);
  assert.equal(await box.inputValue(), '', `${size}: the box is empty`);
  await send('/name');
  await dialog(page).waitFor(SHORT);
  await settled(page);
  await page.waitForTimeout(1500); // a snapshot of the feed without requests arrives
  assert.equal(await dialog(page).count(), 1, `${size}: the feed does not close a dialog the person opened`);
  assert.equal((await page.locator('#h5-name-ask-skip').textContent()).trim(), 'Cancel');
  assert.equal(await page.locator('#h5-name-ask-input').evaluate(node => document.activeElement === node), true, `${size}: the field has the focus`);
  await press(page.locator('#h5-name-ask-skip'));
  await dialog(page).waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.patches, [], `${size}: Cancel sends nothing`);
  assert.equal(server.messages.length, 1, `${size}: a bare command is not sent`);
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) {
      const t = await openPage(browser, wide);
      try {
        await checks(t);
        assert.deepEqual(t.pageErrors, [], `${wide ? 'computer' : 'phone'}: no page error`);
      } catch (error) {
        if (t.pageErrors.length) console.error('page errors:', t.pageErrors);
        console.error('state:', JSON.stringify(await t.page.evaluate(() => ({ ask: window.H5UI.get().nameAsk, notices: (window.H5UI.get().notices || []).map(item => [item.key, item.title]) })).catch(() => null)));
        throw error;
      } finally { await t.context.close(); }
    }
    console.log('Name this session browser checks passed');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
