// Terminal and chat, the two views of one Claude session ("One kind, two views" and "Each device remembers its view" in
// docs/design/claude-chat-page.md): the real server of this checkout with temporary data and agent homes, the scripted stand-in in the place of the
// Agent SDK and fake shells (the preload of scripts/claude-chat-real-check.js), and the real page in headless Chromium, a computer and a phone.
// Claude is never started. SCREENSHOTS=<dir> saves pictures.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const { settled } = require('./browser-test-wait.cjs');
const { serverEnv } = require('../test-support/agent-homes');
const { SWITCH_CONTINUE_TEXT } = require('../services/claude-chat-switch');
const { INPUT_BOX } = require('../test-support/fake-pty');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 20_000 };
// Plan usage as the page has it in real use (the header then shows its button); the test server has none of its own.
const USAGE = () => {
  const now = Date.now();
  const windows = [{ id: '5h', label: '5h', usedPercent: 44, resetsAt: now + 3_600_000 }, { id: '7d', label: '7d', usedPercent: 20, resetsAt: now + 86_400_000 }];
  return { engine: { instance_id: 'local', name: 'T01' }, agents: [{ agent: 'claude', state: 'ok', account: 'aaaaaaaaaaaa', read_at: now - 60_000, windows }] };
};
const TASK_TITLE = 'Two views';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-view-switch-'));
const work = path.join(temp, 'work');
const data = path.join(temp, 'data');
const home = path.join(temp, 'claude-home');
for (const dir of [work, data, home, path.join(temp, 'home')]) fs.mkdirSync(dir);
fs.writeFileSync(path.join(work, 'note.txt'), 'pineapple is the word of this note.\n');
const release = path.join(work, 'release-agents');

let server = null;
let base = '';
let output = '';
let task = null;
const messages = [];
const pages = [];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(50);
  }
}

async function startServer() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TA_|TAGENT_|T_AGENT_|CLAUDE|ANTHROPIC_)/.test(name)));
  server = spawn(process.execPath, ['-r', path.join(root, 'scripts', 'claude-chat-real-check-server.js'), path.join(root, 'server.js')], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    detached: true,
    env: serverEnv({
      HOME: path.join(temp, 'home'), CLAUDE_CONFIG_DIR: home, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      T_AGENT_DATA_DIR: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', AUTH_USERS: '',
      UPDATE_CHECK_ENABLED: 'false', SETTINGS_SYNC_ENABLED: 'false', TA_WIDGET_DISABLED: '1', TA_MAC_APP_AUTOBUILD: '0', TA_CLAUDE_HOME_UNTOUCHED: '1',
      TA_CHAT_CHECK: '1', TA_CHAT_CHECK_FAKE: '1',
    }, env),
  });
  server.on('message', message => messages.push(message));
  for (const pipe of [server.stdout, server.stderr]) pipe.on('data', part => { output = (output + part).slice(-20_000); });
  const port = await until(() => /Server running at http:\/\/localhost:(\d+)/.exec(output)?.[1], 'server start', 30_000);
  base = `http://127.0.0.1:${port}`;
}
async function stopServer() {
  if (!server || server.exitCode !== null) return;
  const gone = new Promise(resolve => server.once('exit', resolve));
  server.kill('SIGTERM');
  await Promise.race([gone, sleep(8000)]);
  try { process.kill(-server.pid, 'SIGKILL'); } catch { /* the group is gone */ }
}

async function api(method, url, body) {
  const response = await fetch(base + url, { method, headers: { Origin: base, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  assert.ok(response.ok, `${method} ${url} answered ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const chatUrl = id => `/api/tasks/${task}/terminals/${id}/chat`;
const rows = () => api('GET', `/api/tasks/${task}/terminals`);
const rowOf = async id => (await rows()).find(item => item.terminal_id === id);
const uiOf = async id => ((await rowOf(id)).ui === 'chat' ? 'chat' : 'terminal');
const uiIs = (id, view) => until(async () => (await uiOf(id)) === view, `the ${view} view on the server`);
const snapshot = id => api('GET', chatUrl(id));
const idle = id => until(async () => { const now = await snapshot(id); return now.state === 'idle' && !now.queue.length; }, 'the idle chat', 30_000);
const sendByApi = (id, text, more = {}) => api('POST', `${chatUrl(id)}/messages`, { id: crypto.randomUUID(), text, ...more });
// The fake shell of a terminal session: what was typed into it; a foreground program or a hook of the Claude in it.
async function shell(id, more = {}) {
  const count = messages.length;
  server.send({ type: 'shell', task, terminal: id, ...more });
  return until(() => messages.slice(count).find(message => message.type === 'shell'), 'the shell');
}
// A chat with one answered message, so it has a conversation.
async function newChat(title) {
  const made = await api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat', title });
  await sendByApi(made.terminal_id, 'Read note.txt in this folder and reply with its first word only.');
  await until(async () => (await api('GET', `${chatUrl(made.terminal_id)}/history`)).messages?.length > 1, 'the answer').catch(() => {});
  await idle(made.terminal_id);
  return made.terminal_id;
}

async function openPage(browser, wide, { zh = false, store = {} } = {}) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 }, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  const errors = [];
  const sockets = []; // the terminal sockets this page opened
  page.on('websocket', socket => sockets.push(socket.url()));
  // xterm 5.5 reads its own size from a 0ms timer it starts in open(): a terminal that is switched away in the same moment throws there, harmlessly.
  page.on('pageerror', error => { if (!/reading 'dimensions'[\s\S]*syncScrollArea/.test(`${error.message}\n${error.stack}`)) errors.push(error.message); });
  await context.addInitScript(values => {
    try { for (const [key, value] of Object.entries(values)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } catch { /* not the page origin */ }
  }, { ...store, ...(zh ? { 'ta-lang': 'zh' } : {}) });
  await page.route('**/api/agent-usage*', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(USAGE()) }));
  await page.goto(`${base}/h5`);
  const view = { context, page, errors, sockets, wide, press: locator => (wide ? locator.click() : locator.tap()) };
  pages.push(page);
  return view;
}
const shot = async (view, name) => {
  if (!SHOTS) return;
  await settled(view.page);
  await view.page.waitForTimeout(400);
  await view.page.screenshot({ path: path.join(SHOTS, name) });
};
const row = (view, id) => view.page.locator(`#h5-tasks .h5-terminal-row[data-session="${id}"]`);
const taskTitle = view => view.page.locator(`#h5-tasks .h5-task-title:text-is("${TASK_TITLE}")`);
// The task list. On a phone it is a sheet that the page closes when it opens a session: open it until the row stays visible.
async function listRow(view, id) {
  const { page } = view;
  // The sheet can close between the look and the tap (the page opens a session by itself): each tap gets a short time, so the loop tries again
  // instead of waiting out its whole time on one hidden button.
  const tap = locator => (view.wide ? locator.click({ timeout: 3000 }) : locator.tap({ timeout: 3000 })).catch(() => {});
  await until(async () => {
    if (!view.wide && !(await taskTitle(view).isVisible())) await tap(page.locator('#h5-open-tasks'));
    await taskTitle(view).waitFor({ timeout: 3000 }).catch(() => {});
    if (!(await row(view, id).isVisible())) await tap(taskTitle(view));
    await row(view, id).waitFor({ timeout: 3000 }).catch(() => {});
    if (!view.wide) { await settled(page); await sleep(400); }
    return row(view, id).isVisible();
  }, 'the session in the task list');
  return row(view, id);
}
async function select(view, id) {
  await view.press((await listRow(view, id)).locator('.h5-terminal-main'));
  if (!view.wide) await view.page.locator('#h5-tasks').waitFor({ state: 'hidden' }).catch(() => {});
}
const chatShown = view => view.page.locator('#h5-terminal .h5-chat-root').waitFor();
const terminalShown = view => view.page.locator('#h5-terminal .h5-xterm:visible').first().waitFor();
const shown = (view, name) => (name === 'chat' ? chatShown(view) : terminalShown(view));
const toggle = view => view.page.locator('#h5-view-toggle');
// The plus menu of a phone's chat, whose first row switches to the terminal.
async function plusShot(view, name) {
  if (!SHOTS) return;
  await view.page.locator('#h5-chat-plus').tap();
  await view.page.locator('#h5-chat-to-terminal').waitFor();
  await shot(view, name);
  await view.page.keyboard.press('Escape');
  await view.page.locator('#h5-chat-to-terminal').waitFor({ state: 'hidden' });
}
// The person uses the header's control: the other of the two views.
async function choose(view, name) {
  if (!view.wide && await view.page.locator('#h5-terminal .h5-chat-root').count()) { // a phone's chat: the first row of the composer's plus menu
    await view.page.locator('#h5-chat-plus').tap();
    await view.page.locator('#h5-chat-to-terminal').tap();
    return;
  }
  if (!view.wide) { // a phone's terminal has no tools row (the input row over the prompt): the first tool of the handle's floating window "Keys and tools"
    const tool = view.page.locator('#h5-float-keys [data-tool="view"]');
    if (!(await tool.isVisible())) await view.page.evaluate(() => window.H5UI.actions.toggleKeysTools());
    await tool.waitFor();
    await tool.tap();
    if (await tool.isVisible()) await view.page.evaluate(() => { if (document.getElementById('h5-float-keys')) window.H5UI.actions.toggleKeysTools(); });
    return;
  }
  await view.page.waitForFunction(() => { const node = document.getElementById('h5-view-toggle'); return node && !node.disabled && !node.classList.contains('Mui-disabled'); });
  await view.press(view.page.locator(`#h5-view-toggle button[value="${name}"]`));
}
const ask = view => view.page.locator('#h5-view-ask');
const bar = view => view.page.locator('#h5-view-bar');
const foreground = view => view.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const stored = (view, key) => view.page.evaluate(name => localStorage.getItem(name), key);

// A long task and session name: the computer's header at its narrower widths, then a phone's chat header at 390 and 360, plan usage shown.
async function narrowHeader(browser) {
  const id = await newChat('Move payment settings to the new frame');
  await api('PUT', `/api/tasks/${task}`, { title: 'Rebuild the whole checkout flow for the mobile and desktop clients' });
  const measure = page => page.evaluate(() => {
    const width = node => (node ? Math.round(node.getBoundingClientRect().width) : 0);
    const name = document.getElementById('h5-session-name');
    const task = document.getElementById('h5-task-name');
    const cut = node => Boolean(node) && node.scrollWidth > node.clientWidth + 1;
    const toggle = document.getElementById('h5-view-toggle');
    return { session: width(name), task: width(task), taskFull: task?.scrollWidth, taskMin: width(document.querySelector('.h5-task-min')), sessionCut: cut(name), taskCut: cut(task),
      taskTitle: task?.title === task?.textContent, sessionTitle: name?.title === name?.textContent, toggle: width(toggle), overflow: (button => button.scrollWidth > button.clientWidth + 1)(document.getElementById('h5-open-tasks')), words: (toggle?.textContent || '').trim(), usage: width(document.getElementById('h5-usage')) };
  });
  const LONG_TASK = 'Rebuild the whole checkout flow for the mobile and desktop clients';
  const shortId = await newChat('Fix');
  // The names share the room at every width, with the task list open and closed, long and short, in both languages and views.
  for (const zh of [false, true]) {
    const view = await openPage(browser, true, { zh });
    const { page } = view;
    for (const [sessionId, sessionKind] of [[id, 'long'], [shortId, 'short']]) {
      for (const taskKind of ['long', 'short']) {
        await api('PUT', `/api/tasks/${task}`, { title: taskKind === 'long' ? LONG_TASK : 'Pay' });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/h5`);
        await page.locator('#h5-sidebar-toggle').waitFor();
        if (await page.locator('#h5-sidebar-toggle').getAttribute('aria-expanded') !== 'true') await page.locator('#h5-sidebar-toggle').click();
        await select(view, sessionId);
        for (const name of ['chat', 'terminal']) {
          await page.setViewportSize({ width: 1440, height: 900 });
          await settled(page);
          if (!(await page.locator(`#h5-view-toggle[data-view="${name}"]`).count())) await choose(view, name);
          await shown(view, name);
          for (const list of ['open', 'closed']) {
            if ((await page.locator('#h5-sidebar-toggle').getAttribute('aria-expanded') === 'true') !== (list === 'open')) await page.locator('#h5-sidebar-toggle').click();
            for (const size of [1440, 1280, 1024, 900]) {
              await page.setViewportSize({ width: size, height: 800 });
              await settled(page);
              await sleep(400);
              const found = await measure(page);
              const what = `${zh ? 'zh' : 'en'} ${taskKind} task, ${sessionKind} session, ${size} list ${list}, ${name}: ${JSON.stringify(found)}`;
              if (!zh && taskKind === 'long' && sessionKind === 'long') console.log(`# header ${what}`);
              assert.ok(found.toggle > 0, what);
              assert.ok(found.task >= Math.min(found.taskFull, found.taskMin) - 1, `the task name keeps its first characters: ${what}`);
              assert.ok(found.session >= (found.sessionCut ? 30 : 1), `the session name is readable: ${what}`);
              if (sessionKind === 'short') assert.equal(found.sessionCut, false, what);
              assert.equal(found.overflow, false, `nothing is clipped: ${what}`);
              assert.ok(found.taskTitle && found.sessionTitle, `both have their text as title: ${what}`);
              if (taskKind === 'short') assert.equal(found.taskCut, false, what);
              if (found.sessionCut || found.taskCut) assert.equal(found.words, '', `icons while a name is cut: ${what}`);
              if (size >= 1280 && taskKind === 'short' && sessionKind === 'short') assert.ok(found.words, `words while there is room: ${what}`);
              if (taskKind === 'long' && sessionKind === 'long' && list === 'open' && (size === 1280 || size === 1024 || size === 900)) await shot(view, `header-computer-${size}-${name}${zh ? '-zh' : ''}.png`);
            }
            await page.setViewportSize({ width: 1440, height: 900 });
          }
          await settled(page);
        }
        await choose(view, 'chat');
        await chatShown(view);
      }
    }
    assert.deepEqual(view.errors, [], 'the header settles at every width (words and icons never alternate)');
    await view.context.close();
  }
  await api('PUT', `/api/tasks/${task}`, { title: LONG_TASK });
  const phone = await openPage(browser, false);
  await select(phone, id);
  await chatShown(phone);
  await phone.page.locator('#h5-usage .h5-usage-bar').first().waitFor(); // a chat's header shows the plan usage like a terminal's
  for (const size of [390, 360]) {
    await phone.page.setViewportSize({ width: size, height: 844 });
    await settled(phone.page);
    await sleep(500);
    const found = await measure(phone.page);
    console.log(`# phone ${size} chat: ${JSON.stringify(found)}`);
    await shot(phone, `header-phone-${size}-chat.png`);
  }
  await phone.context.close();
  await api('PUT', `/api/tasks/${task}`, { title: TASK_TITLE });
}

// One kind of Claude session: the header switches it, on a computer and on a phone, idle, running and waiting.
async function switching(browser) {
  const first = await newChat('First');
  const view = await openPage(browser, true);
  const { page } = view;
  await select(view, first);
  await chatShown(view);
  const titles = async () => (await rows()).map(item => [item.terminal_id, item.title]);
  const before = await titles();

  await test('New session has one Claude kind', async () => {
    await page.locator(`#h5-tasks .h5-task-row:has(.h5-task-title:text-is("${TASK_TITLE}")) .h5-task-add`).click();
    await page.locator('#h5-new-session #h5-term-menu-actions button').first().waitFor();
    const labels = await page.locator('#h5-new-session .h5-choice-label').allTextContents();
    assert.equal(labels[0], 'Claude');
    assert.equal(labels.some(label => /chat/i.test(label)), false, labels.join());
    await shot(view, 'new-session-computer.png');
    await page.keyboard.press('Escape');
    await page.locator('#h5-new-session').waitFor({ state: 'detached' });
  });

  await test('an idle session switches at once, both ways, and stays the same session', async () => {
    assert.equal(await toggle(view).getAttribute('data-view'), 'chat');
    await until(async () => (await toggle(view).textContent()) === 'TerminalChat', 'words while there is room');
    await shot(view, 'control-computer-chat.png');
    await choose(view, 'terminal');
    await uiIs(first, 'terminal');
    await terminalShown(view);
    assert.equal(await ask(view).count(), 0, 'no question for an idle session');
    assert.deepEqual(await titles(), before, 'same rows, names and order');
    await shot(view, 'control-computer-terminal.png');
    assert.equal((await shell(first)).typed.includes(SWITCH_CONTINUE_TEXT), false, 'nothing was cut off, nothing is typed');
    await choose(view, 'chat');
    await uiIs(first, 'chat');
    await chatShown(view);
    await page.locator('.h5-chat-answer', { hasText: 'pineapple' }).first().waitFor();
    assert.deepEqual(await titles(), before);
  });

  // The icon of a session's row in the Recent tab follows the view it was switched to.
  await test('the Recent row\'s icon follows a switch, both ways, and stays after a reload', async () => {
    const tab = name => page.locator(`#h5-tab-${name}`).click();
    const recentIcon = kind => page.locator(`#h5-tasks .h5-recent-row[data-key$="|${first}"] .h5-recent-main .h5-terminal-icon.${kind}`).waitFor();
    const sharedUi = view => until(async () => (await api('GET', '/api/page-state')).recent.find(item => item.terminal === first)?.ui === view, `${view} in the shared Recent list`);
    await tab('recent');
    await recentIcon('claude-chat');
    await choose(view, 'terminal');
    await terminalShown(view);
    await recentIcon('claude');
    await sharedUi('terminal');
    await page.reload();
    await terminalShown(view);
    await tab('recent');
    await recentIcon('claude');
    await choose(view, 'chat');
    await chatShown(view);
    await recentIcon('claude-chat');
    await sharedUi('chat');
    // A switch made elsewhere (the API, as another device or tcli makes it): the page follows and notes it, both ways.
    await api('POST', `${chatUrl(first)}/switch`, { ui: 'terminal' });
    await terminalShown(view);
    await recentIcon('claude');
    await sharedUi('terminal');
    await api('POST', `${chatUrl(first)}/switch`, { ui: 'chat' });
    await chatShown(view);
    await recentIcon('claude-chat');
    await sharedUi('chat');
    await tab('tasks');
  });

  await test('a running turn: asked once; Cancel leaves it; Switch moves it and it is told to go on', async () => {
    fs.rmSync(release, { force: true });
    await sendByApi(first, 'Delegate one search to a sub-agent.');
    await until(async () => (await snapshot(first)).state === 'running', 'the running turn');
    await choose(view, 'terminal');
    await ask(view).waitFor();
    assert.match(await ask(view).textContent(), /Switch to terminal now\?.*Claude is working in this session/);
    await page.locator('#h5-view-ask-cancel').click();
    await ask(view).waitFor({ state: 'detached' });
    assert.equal(await uiOf(first), 'chat');
    await choose(view, 'terminal');
    await page.locator('#h5-view-ask-switch').click();
    await uiIs(first, 'terminal');
    await terminalShown(view);
    await until(async () => (await shell(first)).found, 'the shell');
    await shell(first, { foreground: 'claude', say: INPUT_BOX }); // the server types only into Claude's input box
    await until(async () => (await shell(first)).typed.includes(SWITCH_CONTINUE_TEXT), 'the continue prompt', 30_000);
    await sleep(500);
    assert.equal((await shell(first)).typed.split(SWITCH_CONTINUE_TEXT).length, 2, 'once');
  });

  await test('a waiting request in the terminal: asked, then the chat is told to go on', async () => {
    await shell(first, { event: 'start' });
    await shell(first, { event: 'attention', kind: 'accept' });
    await page.waitForFunction(id => Boolean(document.querySelector(`#h5-tasks .h5-terminal-row[data-session="${id}"] [data-state="waiting"]`)), first).catch(() => {});
    await choose(view, 'chat');
    await ask(view).waitFor();
    assert.match(await ask(view).textContent(), /Claude is waiting for your answer/);
    await shot(view, 'ask-computer-waiting.png');
    await page.locator('#h5-view-ask-switch').click();
    await uiIs(first, 'chat');
    await chatShown(view);
    await page.locator('.h5-chat-user', { hasText: 'The view was switched' }).waitFor();
    await idle(first);
    assert.equal(await page.locator('.h5-chat-user', { hasText: 'The view was switched' }).count(), 1);
  });

  await test('messages that waited to be sent go back into the input box', async () => {
    fs.rmSync(release, { force: true });
    await sendByApi(first, 'Delegate one search to a sub-agent.');
    await until(async () => (await snapshot(first)).state === 'running', 'the running turn');
    await sendByApi(first, 'second thing', { priority: 'later' });
    await sendByApi(first, 'third thing', { priority: 'later' });
    await choose(view, 'terminal');
    await ask(view).waitFor();
    assert.match(await page.locator('#h5-view-ask-queued').textContent(), /^2 messages that wait to be sent/);
    await page.locator('#h5-view-ask-switch').click();
    await uiIs(first, 'terminal');
    await terminalShown(view);
    await until(async () => /second thing[\s\S]*third thing/.test(await page.locator('#h5-translate-input').inputValue()), 'the draft');
  });

  await test('a shell has no control', async () => {
    const plain = (await api('POST', `/api/tasks/${task}/terminals`, { title: 'Plain' })).terminal_id;
    await page.reload();
    await select(view, plain);
    await terminalShown(view);
    await sleep(500);
    assert.equal(await toggle(view).count(), 0);
  });
  assert.deepEqual(view.errors, []);
  await view.context.close();
}

// Two devices with their own wishes on one session: each is applied when the person comes to the session there, and a change made elsewhere is followed.
async function devices(browser) {
  const shared = await newChat('Shared');
  const other = await newChat('Other');
  const computer = await openPage(browser, true);
  const phone = await openPage(browser, false);
  await select(computer, shared);
  await chatShown(computer);
  await select(phone, shared);
  await chatShown(phone);
  const stays = async view => { await sleep(1500); assert.equal(await uiOf(shared), view, 'nothing switches it back'); };

  await test('the computer chooses the terminal; the phone follows it with a bar and does not switch back', async () => {
    await choose(computer, 'terminal');
    await uiIs(shared, 'terminal');
    await terminalShown(phone);
    await bar(phone).waitFor();
    assert.match(await bar(phone).textContent(), /Switched to terminal on another device\./);
    await stays('terminal');
  });

  await test('the phone chooses the chat (one tap), is offered it as this device\'s way; the computer follows', async () => {
    assert.equal(await phone.page.evaluate(() => window.H5UI.get().viewSwitch.view), 'terminal');
    await shot(phone, 'control-phone-390-terminal.png');
    // The computer holds the terminal: the phone's terminal says so, under the bar. The bar's action wins and the notice goes with the terminal view.
    const owned = phone.page.locator('.terminal-owner-prompt');
    await owned.waitFor();
    await bar(phone).waitFor();
    await shot(phone, 'bar-phone-owned.png');
    await phone.page.locator('#h5-view-bar-switch').tap();
    await uiIs(shared, 'chat');
    await chatShown(phone);
    assert.equal(await owned.count(), 0);
    // The plus menu's order: the switch, the upload, the commands, the rest; the context line last.
    const menu = await phone.page.evaluate(() => [...document.querySelectorAll('#h5-chat-plus-menu li[role="menuitem"], #h5-chat-plus-menu label[role="menuitem"], #h5-chat-plus-menu .h5-chat-context-line')].map(node => node.id || node.className.split(' ')[0]));
    assert.deepEqual(menu.slice(0, 3), ['h5-chat-to-terminal', 'h5-chat-add-image', 'h5-chat-commands']);
    assert.equal(menu.at(-1), 'h5-chat-context-line');
    // Every row of the menu has its icon drawn.
    assert.deepEqual(await phone.page.evaluate(() => [...document.querySelectorAll('#h5-chat-plus-menu [role="menuitem"]')].filter(node => !node.querySelector('svg path')?.getAttribute('d')).map(node => node.id)), []);
    await plusShot(phone, 'control-phone-390-chat.png');
    await phone.page.setViewportSize({ width: 360, height: 740 });
    await plusShot(phone, 'control-phone-360-chat.png');
    await phone.page.setViewportSize({ width: 390, height: 844 });
    const offer = phone.page.locator('.h5-notice', { hasText: 'Use chat on this phone?' });
    await offer.waitFor();
    await offer.getByRole('button', { name: 'Always' }).tap();
    assert.equal(await stored(phone, 'h5-claude-view-default'), 'chat');
    await chatShown(computer);
    await bar(computer).waitFor();
    assert.match(await bar(computer).textContent(), /Switched to chat on another device\./);
    await shot(computer, 'bar-computer.png');
    await stays('chat');
  });

  await test('each device applies its own wish when the person comes to the session again', async () => {
    await select(computer, other);
    await chatShown(computer);
    await select(computer, shared);
    await uiIs(shared, 'terminal');
    await terminalShown(phone);
    await bar(phone).waitFor();
    await stays('terminal');
    await foreground(phone);
    await uiIs(shared, 'chat');
    await chatShown(computer);
    await shot(computer, 'bar-computer-chat.png');
    await stays('chat');
    // Again by selecting it, with the terminal held by the computer: the phone switches to chat, and never takes the terminal over.
    await select(computer, other);
    await chatShown(computer);
    await select(computer, shared);
    await uiIs(shared, 'terminal');
    await terminalShown(computer);
    await select(phone, other);
    await chatShown(phone);
    await select(phone, shared);
    await uiIs(shared, 'chat');
    await chatShown(phone);
    assert.equal(await phone.page.locator('.terminal-owner-prompt').count(), 0);
    assert.deepEqual(phone.sockets.filter(url => url.includes('takeover=1')), [], 'the page never presses "Use this terminal here"');
  });

  await test('a busy session is not forced: the bar says where it runs, and it switches when it is idle', async () => {
    fs.rmSync(release, { force: true });
    await select(computer, other);
    await chatShown(computer);
    await sendByApi(shared, 'Delegate one search to a sub-agent.');
    await until(async () => (await snapshot(shared)).state === 'running', 'the running turn');
    await select(computer, shared);
    await bar(computer).waitFor();
    assert.match(await bar(computer).textContent(), /This session runs in the chat view\./);
    assert.equal(await ask(computer).count(), 0, 'no question by itself');
    await stays('chat');
    await computer.page.locator('#h5-view-bar-switch').click();
    await ask(computer).waitFor();
    await computer.page.locator('#h5-view-ask-cancel').click();
    await ask(computer).waitFor({ state: 'detached' });
    assert.equal(await uiOf(shared), 'chat');
    fs.writeFileSync(release, '');
    await uiIs(shared, 'terminal');
    await terminalShown(computer);
  });

  await test('the device\'s default applies to a session it has no record of', async () => {
    const fresh = await newChat('Fresh');
    await api('POST', `${chatUrl(fresh)}/switch`, { ui: 'terminal' });
    await phone.page.reload();
    await select(phone, fresh);
    await uiIs(fresh, 'chat');
    await chatShown(phone);
  });
  assert.deepEqual([computer.errors, phone.errors], [[], []]);
  await computer.context.close();
  await phone.context.close();
}

// The phone in Chinese: the question (running and waiting), the bar, the switching state, New session and the setting.
async function chinese(browser) {
  const id = await newChat('Chinese');
  const view = await openPage(browser, false, { zh: true });
  const { page } = view;
  await select(view, id);
  await chatShown(view);
  await test('the phone in Chinese', async () => {
    fs.rmSync(release, { force: true });
    await sendByApi(id, 'Delegate one search to a sub-agent.');
    await until(async () => (await snapshot(id)).state === 'running', 'the running turn');
    await choose(view, 'terminal');
    await ask(view).waitFor();
    assert.match(await ask(view).textContent(), /\u73b0\u5728\u5207\u6362\u5230\u7ec8\u7aef/);
    await shot(view, 'ask-phone-zh-running.png');
    await page.locator('#h5-view-ask-cancel').tap();
    fs.writeFileSync(release, '');
    await idle(id);
    // Held for a moment, so that the switching state can be seen.
    await page.route('**/chat/switch', async route => { await sleep(2500); await route.continue(); });
    await choose(view, 'terminal');
    await page.locator('#h5-view-switching').waitFor();
    await shot(view, 'switching-phone-zh.png');
    await uiIs(id, 'terminal');
    await terminalShown(view);
    await page.unroute('**/chat/switch');
    await until(async () => (await shell(id)).found, 'the shell');
    await shell(id, { foreground: 'claude', event: 'start' });
    await shell(id, { event: 'attention', kind: 'accept' });
    await sleep(500);
    await choose(view, 'chat');
    await ask(view).waitFor();
    await shot(view, 'ask-phone-zh-waiting.png');
    await page.locator('#h5-view-ask-cancel').tap();
    await ask(view).waitFor({ state: 'detached' });
    await api('POST', `${chatUrl(id)}/switch`, { ui: 'chat', force: true });
    await chatShown(view);
    await bar(view).waitFor();
    // In the chat the bar sits above the reading column: the first message starts below it, and the composer stays in the window.
    const edges = await page.evaluate(() => ({ bar: document.getElementById('h5-view-bar').getBoundingClientRect().bottom, chat: document.querySelector('#h5-terminal .h5-chat').getBoundingClientRect().top, composer: document.getElementById('h5-bottom').getBoundingClientRect().bottom, height: innerHeight }));
    assert.ok(edges.chat >= edges.bar - 0.5 && edges.composer <= edges.height + 0.5, JSON.stringify(edges));
    await shot(view, 'bar-phone-zh.png');
    await idle(id);
    await plusShot(view, 'plus-phone-zh.png');
    await page.setViewportSize({ width: 360, height: 740 });
    await plusShot(view, 'plus-phone-360-zh.png');
    await page.setViewportSize({ width: 390, height: 844 });
    await listRow(view, id);
    await row(view, id).locator('.h5-terminal-more').tap();
    await page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: '\u5207\u6362\u5230\u7ec8\u7aef' }).waitFor();
    await shot(view, 'menu-phone-zh.png');
    await page.keyboard.press('Escape');
  });
  await test('the setting of this device', async () => {
    await page.goto(`${base}/h5`);
    await page.waitForFunction(() => Boolean(window.H5UI?.actions?.openSettings));
    await page.evaluate(() => window.H5UI.actions.openSettings('session-view'));
    const setting = page.locator('#h5-sec-session-view');
    await setting.scrollIntoViewIfNeeded();
    await shot(view, 'setting-phone-zh.png');
  });
  assert.deepEqual(view.errors, []);
  await view.context.close();
}

// Every way a switch can start, on a session whose turn is over while a background command of Claude still runs (the page shows nothing to interrupt,
// the server knows): the question opens, Cancel leaves the session, and only its "Switch" sends `force: true`.
async function everyEntryAsks(browser) {
  // A terminal session at Claude, idle by its hooks, with a background command in its transcript. `busy: false` leaves the command out.
  async function terminalSession(title) {
    const id = await newChat(title);
    const sessionId = (await snapshot(id)).session_id;
    await api('POST', `${chatUrl(id)}/switch`, { ui: 'terminal' });
    await until(async () => (await shell(id)).found, 'the shell');
    await shell(id, { foreground: 'claude', say: INPUT_BOX });
    return { id, sessionId };
  }
  const background = sessionId => {
    const folder = path.join(home, 'projects', fs.realpathSync(work).replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(folder, { recursive: true });
    fs.appendFileSync(path.join(folder, `${sessionId}.jsonl`), `\n${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_result', content: 'started' }] }, toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bshell001' } })}\n`);
  };
  const watch = view => {
    const sent = [];
    view.page.on('request', request => { if (/\/chat\/switch$/.test(request.url())) sent.push(request.postDataJSON()); });
    return sent;
  };
  async function asked(view, id, sent, what) {
    await ask(view).waitFor();
    assert.match(await ask(view).textContent(), /Claude has work running in the background/, what);
    assert.equal(sent.some(body => body.force), false, `${what}: nothing forced yet`);
    await view.press(view.page.locator('#h5-view-ask-cancel'));
    await ask(view).waitFor({ state: 'detached' });
    assert.equal(await uiOf(id), 'terminal', `${what}: Cancel leaves it`);
    sent.length = 0;
  }
  async function rowMenu(view, id) {
    await listRow(view, id);
    await view.press(row(view, id).locator('.h5-terminal-more'));
    await view.press(view.page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: 'Switch to chat' }));
  }

  for (const wide of [true, false]) {
    const device = wide ? 'computer' : 'phone';
    await test(`${device}: the control, the session menu and the bar ask before they end background work`, async () => {
      const { id, sessionId } = await terminalSession(`Entries ${device}`);
      await api('POST', `${chatUrl(id)}/switch`, { ui: 'chat' });
      const view = await openPage(browser, wide);
      const sent = watch(view);
      await select(view, id);
      await chatShown(view);
      // Switched elsewhere: the bar offers the way back.
      await api('POST', `${chatUrl(id)}/switch`, { ui: 'terminal' });
      await terminalShown(view);
      await bar(view).waitFor();
      await until(async () => (await shell(id)).found, 'the shell');
      await shell(id, { foreground: 'claude', say: INPUT_BOX });
      background(sessionId);
      await view.press(view.page.locator('#h5-view-bar-switch'));
      await asked(view, id, sent, `${device}, the bar`);
      await choose(view, 'chat'); // the header's control on a computer, the tool of the floating window on a phone
      await asked(view, id, sent, `${device}, the control`);
      await rowMenu(view, id);
      await asked(view, id, sent, `${device}, the session menu`);
      await choose(view, 'chat');
      await ask(view).waitFor();
      await view.press(view.page.locator('#h5-view-ask-switch'));
      await uiIs(id, 'chat');
      assert.deepEqual(sent, [{ ui: 'chat' }, { ui: 'chat', force: true }]);
      assert.deepEqual(view.errors, []);
      await view.context.close();
    });
  }

  await test('the device\'s own way (the default, "Always") never forces: on selecting and in the foreground the session stays, with the bar', async () => {
    const { id, sessionId } = await terminalSession('Default way');
    background(sessionId);
    const view = await openPage(browser, false, { store: { 'h5-claude-view-default': 'chat' } });
    const sent = watch(view);
    await select(view, id);
    await bar(view).waitFor();
    assert.match(await bar(view).textContent(), /This session runs in the terminal view\./);
    await foreground(view);
    await until(() => sent.length >= 2, 'the second try');
    await sleep(500);
    assert.equal(sent.some(body => body.force), false);
    assert.equal(await ask(view).count(), 0, 'no question by itself');
    assert.equal(await uiOf(id), 'terminal');
    await view.context.close();
  });

  await test('a page without activity data asks, because the server refuses', async () => {
    const { id } = await terminalSession('No activity');
    await shell(id, { event: 'start' });
    for (const wide of [true, false]) {
      const view = await openPage(browser, wide);
      await view.page.route('**/terminal-activity/stream*', route => route.abort());
      await view.page.route('**/terminal-activity?*', route => route.fulfill({ contentType: 'application/json', body: '{"activity":{}}' }));
      await view.page.route('**/terminal-subagents', route => route.fulfill({ contentType: 'application/json', body: '{}' }));
      await view.page.reload();
      const sent = watch(view);
      await select(view, id);
      await terminalShown(view);
      await choose(view, 'chat');
      await ask(view).waitFor();
      assert.match(await ask(view).textContent(), /Switch to chat now\?.*Claude is working in this session/);
      assert.deepEqual(sent, [{ ui: 'chat' }]);
      assert.equal(await view.page.locator('.h5-notice', { hasText: 'could not be switched' }).count(), 0, 'a question, not an error');
      await view.press(view.page.locator('#h5-view-ask-cancel'));
      assert.equal(await uiOf(id), 'terminal');
      await view.context.close();
    }
  });

  await test('the phone\'s chat: "Switch to terminal" of the plus menu asks', async () => {
    const id = await newChat('Plus menu');
    const view = await openPage(browser, false);
    const sent = watch(view);
    await select(view, id);
    await chatShown(view);
    fs.rmSync(release, { force: true });
    await sendByApi(id, 'Delegate one search to a sub-agent.');
    await until(async () => (await snapshot(id)).state === 'running', 'the running turn');
    await choose(view, 'terminal');
    await ask(view).waitFor();
    assert.deepEqual(sent, [{ ui: 'terminal' }]);
    await view.page.locator('#h5-view-ask-cancel').tap();
    assert.equal(await uiOf(id), 'chat');
    fs.writeFileSync(release, '');
    await idle(id);
    await view.context.close();
  });
}

async function test(name, run) {
  try { await run(); console.log(`ok - ${name}`); }
  catch (error) { console.log(`not ok - ${name}`); throw error; }
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let browser = null;
  try {
    await startServer();
    task = (await api('POST', '/api/tasks', { title: TASK_TITLE, work_dir: work })).id;
    browser = await chromium.launch();
    await switching(browser);
    await everyEntryAsks(browser); // before the narrow header and the Chinese phone, which leave the list closed and the language set
    await devices(browser);
    await narrowHeader(browser);
    await chinese(browser);
    console.log('terminal and chat view browser checks passed');
  } catch (error) {
    const last = pages[pages.length - 1];
    if (SHOTS && last) await last.screenshot({ path: path.join(SHOTS, 'failed.png') }).catch(() => {});
    console.error(output.split('\n').filter(line => /claude-chat|Error/.test(line)).slice(-10).join('\n'));
    throw error;
  } finally {
    await browser?.close();
    await stopServer();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().catch(error => { console.error(error); process.exit(1); });
