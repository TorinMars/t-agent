// Claude chat from end to end ("Checked against the real server" in docs/design/claude-chat-page.md): the real server of this checkout with temporary
// data and agent homes, the scripted stand-in in the place of the Agent SDK (the preload of scripts/claude-chat-real-check.js), and the real page in
// headless Chromium, on a computer (1440x900) and on a phone (390x844, touch). Claude is never started. What is asserted is what the server holds (the
// snapshot, the history, T-Attention, the record of what the stand-in was given) as well as what the page draws. SCREENSHOTS=<dir> saves pictures.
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

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 20_000 };
const TASK_TITLE = 'Chat e2e';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-e2e-'));
const work = path.join(temp, 'work');
const data = path.join(temp, 'data');
const home = path.join(temp, 'claude-home');
for (const dir of [work, data, home, path.join(temp, 'home')]) fs.mkdirSync(dir);
fs.writeFileSync(path.join(work, 'note.txt'), 'pineapple is the word of this note.\n');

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
  // The T-Attention listener, installed as "Install on this machine" does.
  const before = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  require('../lib/listener-install').installClaudeHooks({ dataDir: data, home: path.join(temp, 'home') });
  if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = before;
  // None of the variables of the session that runs the test reaches the server; serverEnv() adds the temporary agent homes and pasteboard.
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

async function api(method, url, body, expect = null) {
  const response = await fetch(base + url, { method, headers: { Origin: base, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  if (expect !== null) assert.equal(response.status, expect, `${method} ${url} ${text}`);
  else assert.ok(response.ok, `${method} ${url} answered ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
const chatUrl = id => `/api/tasks/${task}/terminals/${id}/chat`;
const snapshot = id => api('GET', chatUrl(id));
const history = async id => (await api('GET', `${chatUrl(id)}/history?limit=500`)).messages;
const userTexts = list => list.filter(item => item.type === 'user').map(item => (typeof item.message.content === 'string' ? item.message.content : item.message.content.filter(block => block.type === 'text').map(block => block.text).join('\n'))).filter(Boolean);
const attentionItem = async id => {
  const { session_id: session } = await snapshot(id);
  const response = await fetch(`${base}/api/attention/by-ref/${encodeURIComponent(`claude:${session}`)}`, { headers: { Origin: base } });
  return response.ok ? (await response.json()).item : null;
};
const itemIs = (id, status) => until(async () => (await attentionItem(id))?.status === status, `T-Attention ${status}`);
// What the stand-in was given, asked over the IPC channel of the preload.
async function record() {
  const count = messages.length;
  server.send({ type: 'record' });
  return (await until(() => messages.slice(count).find(message => message.type === 'record'), 'the record')).queries;
}
const sentToClaude = async () => (await record()).flatMap(query => query.received).map(content => (typeof content === 'string' ? content : content.map(block => block.text || '').join('')));
const answersOf = async tool => (await record()).flatMap(query => query.answers).filter(answer => answer.tool === tool);
const idle = id => until(async () => { const now = await snapshot(id); return now.state === 'idle' && !now.queue.length; }, 'the idle session', 30_000);

// `tcli` as a session runs it: with the hook address and token of that session's process.
function runTcli(args, sender) {
  return new Promise(resolve => {
    const env = serverEnv({ TA_HOOK_URL: sender.hookUrl, TA_HOOK_TOKEN: sender.hookToken });
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'tcli.js'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    for (const pipe of [child.stdout, child.stderr]) pipe.on('data', part => { out += part; });
    const timer = setTimeout(() => child.kill('SIGKILL'), 20_000);
    child.on('close', code => { clearTimeout(timer); resolve({ code, out }); });
  });
}

async function openPage(browser, wide, { zh = false } = {}) {
  const context = await browser.newContext(wide
    ? { viewport: { width: 1440, height: 900 }, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) }
    : { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  const errors = [];
  const requests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => requests.push(request.url()));
  if (zh) await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${base}/h5`);
  const view = { context, page, errors, requests, wide, press: locator => (wide ? locator.click() : locator.tap()) };
  pages.push(page);
  return view;
}
const shot = async (view, name) => {
  if (!SHOTS) return;
  await settled(view.page);
  await view.page.waitForTimeout(300);
  await view.page.screenshot({ path: path.join(SHOTS, name) });
};
const row = (view, id) => view.page.locator(`#h5-tasks .h5-terminal-row[data-session="${id}"]`);
// The task list. On a phone it is a sheet that the page closes when it opens a session, at start too: open it until it stays open.
async function openList(view) {
  const { page } = view;
  await page.locator('#h5-terminal .h5-chat-root').waitFor().catch(() => {});
  const title = page.locator(`#h5-tasks .h5-task-title:text-is("${TASK_TITLE}")`);
  await until(async () => {
    if (!view.wide && !(await title.isVisible())) await page.locator('#h5-open-tasks').tap();
    await title.waitFor({ timeout: 3000 }).catch(() => {});
    if (view.wide) return title.isVisible();
    await settled(page);
    await sleep(500);
    return title.isVisible();
  }, 'the task list');
}
async function showSession(view, id) {
  const { page } = view;
  await openList(view);
  // A tap on the task opens its list, or closes a list that is open.
  if (!(await row(view, id).isVisible())) await view.press(page.locator(`#h5-tasks .h5-task-title:text-is("${TASK_TITLE}")`));
  await view.press(row(view, id).locator('.h5-terminal-main'));
  // The chat shown before has the same elements: wait for this one, or a text typed at once goes into the other chat's draft.
  await page.waitForFunction(wanted => window.H5UI.get().shownTarget && window.H5UI.get().shownTarget.terminalId === wanted, id);
  await page.locator(`#h5-terminal .h5-chat-root`).waitFor();
  await settled(page);
}
// A new chat session, made through the API and opened from the list; the id the server gave it.
async function newChat(view) {
  const made = await api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat' });
  assert.equal(made.ui, 'chat');
  assert.equal(made.agent, 'claude');
  await view.page.reload(); // the list is read again
  await showSession(view, made.terminal_id);
  return made.terminal_id;
}
async function send(view, text) {
  const box = view.page.locator('#h5-translate-input');
  await box.fill(text);
  if (view.wide) await box.press('Enter');
  else { // as typed: the send arrow tapped
    await view.page.locator('#h5-translate-send[data-shown]').tap();
    await view.page.waitForFunction(() => document.getElementById('h5-translate-input').value === '');
  }
}
const sendByApi = (id, text) => api('POST', `${chatUrl(id)}/messages`, { id: crypto.randomUUID(), text }, 202);
const answered = (view, text) => view.page.locator('.h5-chat-answer', { hasText: text }).first().waitFor();
const request = (view, kind) => view.page.locator(`.h5-chat-request[data-kind="${kind}"]`).waitFor();
const requestGone = view => view.page.locator('.h5-chat-request').waitFor({ state: 'detached' });
const badge = (view, selector) => view.page.waitForFunction(sel => {
  const el = document.querySelector(sel);
  return Boolean(el) && !el.classList.contains('MuiBadge-invisible') && el.textContent === '1';
}, selector);

// The "needs you" notice of a request for the given tool ("No notice for the chat that is shown" in docs/design/claude-chat-page.md).
const needsNotice = view => view.page.locator('.h5-notice', { hasText: 'permission to use Write' });
// The phone header while a chat waits is a terminal's: the name cut with an ellipsis over the status line with the tile (its border says the state).
async function assertHeaderFits(page, label) {
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await settled(page);
    const seen = await page.evaluate(() => {
      const header = document.querySelector('.h5-header');
      const name = document.getElementById('h5-task-name').getBoundingClientRect();
      return { height: header.getBoundingClientRect().height, name: name.height, overflow: document.documentElement.scrollWidth > window.innerWidth, line: Boolean(header.querySelector('.h5-task-subline')) };
    });
    assert.ok(Math.abs(seen.height - 56) <= 0.5 && seen.name <= 24 && !seen.overflow && seen.line, `${label} at ${width}: ${JSON.stringify(seen)}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);
}
// The request bar of a phone: at most about 45% of the screen, its buttons inside it.
async function assertBarFits(page, height) {
  const bar = await page.locator('.h5-chat-request').boundingBox();
  const submit = await page.locator('.h5-chat-submit').boundingBox();
  assert.ok(bar.height <= height * 0.45 + 2, `the card is ${bar.height}px of ${height}px`);
  assert.ok(submit.y >= bar.y && submit.y + submit.height <= bar.y + bar.height + 1, 'Submit is inside the bar');
}

// A call of the Agent tool in the shown, idle chat: while it runs its sub-agent's items are indented under it; finished, it is one line with
// the count; opened, the items are there again; two calls at once each have their own items.
async function subagents(view, id, size) {
  const { page } = view;
  const release = path.join(work, 'release-agents');
  const calls = page.locator('.h5-chat-tool', { has: page.locator('.h5-chat-tool-line', { hasText: /^Sub-agent/ }) });
  const read = page.locator('.h5-chat-tool', { has: page.locator('.h5-chat-tool-line', { hasText: /^Read/ }) }).last();
  const note = page.locator('.h5-chat-steps', { hasText: 'steps' }); // "· 1 steps" on the line of the call
  const said = text => page.locator('.h5-chat-answer', { hasText: text });
  const left = async locator => (await locator.boundingBox()).x;

  fs.rmSync(release, { force: true });
  await send(view, 'Delegate one search to a sub-agent.');
  await said('Working on: Find the build script.').waitFor();
  const call = calls.last();
  await page.locator('.h5-chat-tool[data-status="running"]', { hasText: 'Read' }).waitFor();
  assert.equal(await call.getAttribute('data-status'), 'running');
  assert.ok((await left(read.locator('.h5-chat-tool-line'))) > (await left(call.locator('.h5-chat-tool-line'))), 'indented under its call');
  await shot(view, `subagent-${size}-running.png`);
  fs.writeFileSync(release, '');
  await said('The sub-agent is done.').waitFor();
  await idle(id);
  await note.last().waitFor();
  assert.equal(await said('Working on: Find the build script.').count(), 0, 'folded once it has finished');
  await shot(view, `subagent-${size}-finished.png`);
  await view.press(calls.last().locator('.h5-chat-tool-line'));
  await said('Working on: Find the build script.').waitFor();
  await said('Done: Find the build script.').first().waitFor();
  await shot(view, `subagent-${size}-opened.png`);
  assert.equal(await calls.last().locator('.h5-chat-agent-type').textContent(), '\u00B7 Explore');
  assert.equal(await calls.last().locator('.h5-chat-prompt').textContent(), 'Find the build script.');
  assert.ok(!(await calls.last().textContent()).includes('subagent_type'), 'no raw JSON');
  assert.equal(await page.locator('.h5-chat-agent-result').count(), 0, 'the final text once');
  if (SHOTS) {
    fs.mkdirSync(path.join(SHOTS, '..', 'fix2'), { recursive: true });
    await calls.last().evaluate(node => node.scrollIntoView({ block: 'start' }));
    await settled(page);
    await page.screenshot({ path: path.join(SHOTS, '..', 'fix2', `agent-${size}.png`) });
  }
  await page.reload();
  await said('The sub-agent is done.').waitFor();
  await note.last().waitFor();
  await view.press(calls.last().locator('.h5-chat-tool-line'));
  await said('Working on: Find the build script.').waitFor();

  fs.rmSync(release, { force: true });
  await send(view, 'Delegate two searches to sub-agents.');
  await said('Working on: List the test files.').waitFor();
  const running = page.locator('.h5-chat-tool[data-status="running"]', { has: page.locator('.h5-chat-tool-line', { hasText: /^Sub-agent/ }) });
  await until(async () => (await running.count()) === 2, 'two sub-agents at once');
  await until(async () => (await page.locator('.h5-chat-tool[data-status="running"]', { hasText: 'Read' }).count()) === 2, 'each with its own call');
  const second = await running.nth(1).boundingBox();
  const own = await said('Working on: Find the build script.').last().boundingBox();
  assert.ok(own.y < (await said('Working on: List the test files.').boundingBox()).y && second.y > (await running.nth(0).boundingBox()).y, 'each under its own call');
  assert.ok(own.y < second.y, 'the first one\'s items come before the second call');
  await shot(view, `subagent-${size}-two.png`);
  fs.writeFileSync(release, '');
  await said('Both sub-agents are done.').waitFor();
  await idle(id);
  fs.rmSync(release, { force: true });
}

async function unfold(view) {
  const shut = view.page.locator('.h5-chat-fold[aria-expanded="false"]');
  while (await shut.count()) await view.press(shut.first());
}

// Every kind of call opened: its input in words, raw JSON only for the MCP tool.
async function opened(view, id, size) {
  const { page } = view;
  const shots = path.join(SHOTS, '..', 'fix2');
  if (SHOTS) fs.mkdirSync(shots, { recursive: true });
  const picture = async (locator, name) => {
    if (!SHOTS) return;
    await locator.evaluate(node => node.scrollIntoView({ block: 'start' }));
    await settled(page);
    await page.screenshot({ path: path.join(shots, `${name}-${size}.png`) });
  };
  const call = name => page.locator('.h5-chat-tool', { has: page.locator('.h5-chat-tool-line', { hasText: name }) }).last();
  const open = async (name, file) => {
    const row = call(name);
    await view.press(row.locator('.h5-chat-tool-line'));
    await row.and(page.locator('[data-open]')).waitFor();
    await picture(row, file);
    return row;
  };
  const shut = row => view.press(row.locator('.h5-chat-tool-line'));
  const raw = async (row, name) => assert.ok(!(await row.locator('.h5-chat-detail').textContent()).includes('{"') && !/\{\s*"/.test(await row.locator('.h5-chat-detail').textContent()), `${name}: no raw JSON`);

  // Sent from further up in the list: it goes to the end, where the message arrives.
  const jump = page.getByRole('button', { name: 'Jump to latest' });
  // A low window, so that there is something to scroll in a short chat too.
  const full = page.viewportSize();
  await page.setViewportSize({ width: full.width, height: 420 });
  await settled(page);
  await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = 0; });
  await jump.waitFor();
  await send(view, 'Look around the folder.');
  await page.locator('.h5-chat-user', { hasText: 'Look around the folder.' }).waitFor({ timeout: 3000 });
  await jump.waitFor({ state: 'detached', timeout: 3000 });
  await page.setViewportSize(full);
  await answered(view, 'Looked around.');
  await idle(id);
  assert.match(await page.locator('.h5-chat-todos').last().textContent(), /Write the summary/, 'the to-do list is a card');
  await unfold(view);
  for (const [name, file, expected] of [
    [/^Search/, 'grep', /Lines that match · Ignores case · 2 lines around/], [/^Find files/, 'glob', /b\.js/], [/^Fetch/, 'webfetch', /Point 1:/],
    [/^Web search/, 'websearch', /Only from: example\.com/],
  ]) {
    const row = await open(name, file);
    assert.match(await row.locator('.h5-chat-detail').textContent(), expected, file);
    await raw(row, file);
    if (file === 'webfetch') {
      const prompt = row.locator('.h5-chat-prompt');
      const clamped = (await prompt.boundingBox()).height;
      assert.ok(clamped <= 6 * 25 + 2, `the prompt is clamped to 6 lines (${clamped}px)`);
      await view.press(row.locator('.h5-chat-more', { hasText: 'Show all' }));
      await until(async () => (await prompt.boundingBox()).height > clamped, 'the whole prompt');
    }
    await shut(row);
  }
  const mcp = await open(/^docs: search/, 'mcp');
  assert.match(await mcp.locator('.h5-chat-detail').textContent(), /"limit": 3/, 'raw JSON for a tool the page does not know');
  await shut(mcp);
  // A turn that ended in the chat the person is looking at is seen: it does not stay "Needs you".
  await until(async () => (await page.locator(`#h5-tasks .h5-terminal-row[data-session="${id}"][data-status="waiting"]`).count()) === 0
    && (await page.locator('.h5-header-state', { hasText: 'Needs you' }).count()) === 0, 'the finished turn seen', 15_000);
}

async function openedAsked(view, name, size, expected) {
  const { page } = view;
  const row = page.locator('.h5-chat-tool', { has: page.locator('.h5-chat-tool-line', { hasText: name }) }).last();
  await view.press(row.locator('.h5-chat-tool-line'));
  const detail = row.locator('.h5-chat-detail');
  await detail.waitFor();
  assert.match(await detail.textContent(), expected);
  assert.ok(!(await detail.textContent()).includes('{'), 'no raw JSON');
  if (SHOTS) {
    fs.mkdirSync(path.join(SHOTS, '..', 'fix2'), { recursive: true });
    await settled(page);
    await page.screenshot({ path: path.join(SHOTS, '..', 'fix2', `${name}-${size}.png`) });
  }
  await view.press(row.locator('.h5-chat-tool-line'));
}

const SHOTS3 = SHOTS ? path.join(SHOTS, '..', 'fix3') : null;
const shot3 = async (page, name) => { if (SHOTS3) { fs.mkdirSync(SHOTS3, { recursive: true }); await sleep(400); // a menu has faded in
  await page.screenshot({ path: path.join(SHOTS3, `${name}.png`) }); } };
const chosen = async id => { const { info } = await snapshot(id); return [info.model, info.effort]; };
// The menu of model and effort (a popover, or a sheet on a phone); Effort has a list behind its row. The mode has a control and menu of its own.
async function openMenu(view) {
  if (await view.page.locator('#h5-chat-settings').count()) return;
  await view.press(view.page.locator('#h5-chat-selector'));
  await view.page.locator('#h5-chat-settings').waitFor();
}
// Escape closes a row's list first, then the menu.
async function closeMenu(view) {
  const menu = view.page.locator('#h5-chat-settings');
  for (let press = 0; press < 3 && await menu.count(); press += 1) {
    await view.page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached', timeout: 2000 }).catch(() => {});
  }
  await menu.waitFor({ state: 'detached' });
}
async function openChoices(view, row) {
  await openMenu(view);
  await view.press(view.page.locator(`#h5-chat-${row}`));
  await view.page.locator('#h5-chat-submenu').waitFor();
}
// A choice of the model menu leaves it open; Done closes it.
async function pick(view, choice, picture) {
  if (/^\[data-mode=/.test(choice)) {
    await view.press(view.page.locator('#h5-chat-mode'));
    await view.press(view.page.locator(`#h5-chat-mode-menu ${choice}`));
    await view.page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached' });
    return;
  }
  await openMenu(view);
  if (picture) await shot3(view.page, picture);
  const row = /^\[data-(effort)=/.exec(choice);
  if (row) await openChoices(view, row[1]);
  await view.press(view.page.locator(`${row ? '#h5-chat-submenu' : '#h5-chat-model'} ${choice}`));
  await view.press(view.page.locator('#h5-chat-model-done'));
  await view.page.locator('#h5-chat-settings').waitFor({ state: 'detached' });
}
const selector = (view, words) => view.page.locator('.h5-chat-selector', { hasText: words }).waitFor();

async function computer(browser) {
  let view = await openPage(browser, true);
  const { page } = view;
  const first = await newChat(view);

  // ── The new session and its rows ──
  await row(view, first).waitFor();
  assert.match(await row(view, first).textContent(), /Claude · Chat/);
  // ── Model and effort before the first message ──
  await page.locator('#h5-chat-selector').waitFor();
  await shot3(page, 'computer-header');
  await pick(view, '[data-model="opus"]', 'computer-menu-model');
  await pick(view, '[data-effort="high"]', 'computer-menu-effort');
  await until(async () => (await chosen(first)).join() === 'opus,high', 'the choice at the server, before any process');
  assert.equal((await snapshot(first)).live, false);
  await page.reload();
  await selector(view, 'High');
  await send(view, 'Read note.txt in this folder and reply with its first word only.');
  await page.locator('.h5-chat-user', { hasText: 'Read note.txt' }).waitFor();
  await answered(view, 'pineapple');
  const tool = page.locator('.h5-chat-tool', { hasText: 'note.txt' });
  await tool.waitFor();
  await idle(first);
  assert.ok((await sentToClaude()).some(text => text.startsWith('Read note.txt')), 'the stand-in got the message');
  assert.deepEqual(userTexts(await history(first)), ['Read note.txt in this folder and reply with its first word only.']);
  await itemIs(first, 'review');
  await send(view, 'Check three files.');
  await page.locator('.h5-chat-fold').first().waitFor();
  await answered(view, 'Checked.');
  await idle(first);
  await shot(view, 'real-computer-chat.png');

  // ── A reload opens it again as a chat; Recent shows it ──
  await page.reload();
  await page.locator('#h5-terminal .h5-chat-root').waitFor();
  await answered(view, 'pineapple');
  assert.equal(await page.locator('#h5-terminal .h5-xterm').count(), 0, 'no terminal');
  const shared = await api('GET', '/api/page-state');
  assert.equal(shared.recent.find(entry => entry.terminal === first)?.ui, 'chat', 'the shared Recent list keeps the kind');
  await openList(view);
  await page.locator('#h5-tab-recent').click();
  const recent = page.locator('#h5-recent-list .h5-recent-row', { hasText: 'Claude · Chat' }).first();
  await recent.waitFor();
  await shot(view, 'real-computer-recent.png');
  await page.locator('#h5-tab-tasks').click();

  // ── A second chat, so that the first can wait while it is not shown ──
  const second = await newChat(view);
  // Sent only once the other chat is shown (here and below): a request raised while its chat is still shown would rightly have no notice.
  await showSession(view, second);
  await sendByApi(first, 'Please create a file named out.txt now.');
  await until(async () => (await snapshot(first)).state === 'waiting', 'the waiting session');
  await row(view, first).and(page.locator('[data-status="waiting"]')).waitFor();
  await badge(view, '#h5-nav-waiting');
  await itemIs(first, 'waiting_user');
  await needsNotice(view).first().waitFor(); // a request in another chat raises the notice
  await shot(view, 'real-computer-waiting-row.png');
  await page.locator('#h5-nav-attention').click();
  await page.locator('.h5-attention-row[data-status="waiting_user"]').first().waitFor();
  await shot(view, 'real-computer-attention.png');
  await page.locator('#h5-nav-sessions').click();
  await showSession(view, first);
  await request(view, 'permission');
  await page.locator('.h5-chat-status[data-state="waiting"]').waitFor();
  await needsNotice(view).first().waitFor({ state: 'detached', timeout: 2000 }); // the chat is shown now: its notice goes
  await shot(view, 'real-computer-permission.png');
  await page.locator('.h5-chat-allow').click();
  await requestGone(view);
  await answered(view, 'Created.');
  await idle(first);
  assert.ok(fs.existsSync(path.join(work, 'out.txt')), 'the file was written');
  assert.equal((await answersOf('Write')).at(-1).result.behavior, 'allow');
  await itemIs(first, 'review');

  // ── Deny with a message ──
  await send(view, 'Please create a file named out2.txt now.');
  await request(view, 'permission');
  await itemIs(first, 'waiting_user');
  await sleep(800);
  assert.equal(await needsNotice(view).count(), 0, 'no notice for the request of the chat that is shown');
  await page.locator('.h5-chat-deny-message').click();
  await page.locator('.h5-chat-request input, .h5-chat-request textarea').first().fill('Not that file.');
  await page.locator('.h5-chat-deny').click();
  await requestGone(view);
  await answered(view, 'You declined');
  await idle(first);
  assert.ok(!fs.existsSync(path.join(work, 'out2.txt')), 'no file');
  const denied = (await answersOf('Write')).at(-1).result;
  assert.equal(denied.behavior, 'deny');
  assert.match(denied.message, /Not that file\./);

  // ── A request of another chat, answered from another device: its notice goes without a tap ──
  await showSession(view, second);
  await sendByApi(first, 'Please create a file named out3.txt now.');
  await until(async () => (await snapshot(first)).state === 'waiting', 'the waiting session');
  await needsNotice(view).first().waitFor();
  const [waiting] = (await snapshot(first)).pending;
  await api('POST', `${chatUrl(first)}/requests/${waiting.id}`, { decision: 'deny', remember: 'no' });
  await needsNotice(view).first().waitFor({ state: 'detached', timeout: 3000 });
  await idle(first);
  await showSession(view, first);

  // ── A question and a plan ──
  await send(view, 'Use the AskUserQuestion tool.');
  await request(view, 'question');
  await page.locator('.h5-chat-option', { hasText: 'Blue' }).click();
  await shot(view, 'real-computer-question.png');
  await page.locator('.h5-chat-submit').click();
  await requestGone(view);
  await answered(view, 'blue');
  await idle(first);
  await openedAsked(view, 'Question', 'computer', /Red or blue\?\u2192 Blue/);
  assert.deepEqual((await answersOf('AskUserQuestion')).at(-1).result.updatedInput.answers, { 'Red or blue?': 'Blue' });
  await send(view, 'Plan how to add a line to note.txt.');
  await request(view, 'plan');
  await shot(view, 'real-computer-plan.png');
  await page.locator('.h5-chat-approve').click();
  await requestGone(view);
  await answered(view, 'The plan is settled.');
  await idle(first);
  await openedAsked(view, 'Plan', 'computer', /Append one line[\s\S]*approved your plan/);
  const plan = await answersOf('ExitPlanMode');
  assert.equal(plan.length, 1, 'approved at once');
  assert.equal(plan[0].result.behavior, 'allow');
  assert.equal(plan[0].result.updatedInput.plan, '1. Append one line to note.txt.');

  // ── Queued messages and Stop ──
  await send(view, 'Write the numbers from 1 to 2000, one per line.');
  await page.locator('.h5-chat-status[data-state="running"]').waitFor();
  // Changed while a turn runs: the menu says from when it counts.
  await openMenu(view);
  await page.locator('.h5-chat-next', { hasText: 'next answer' }).waitFor();
  await shot3(page, 'computer-menu-effort-running');
  await pick(view, '[data-effort="low"]');
  await until(async () => (await snapshot(first)).info.effort === 'low', 'the effort during a turn');
  // A model without effort says why in the row's second line.
  await pick(view, '[data-model="haiku"]');
  await openMenu(view);
  await page.locator('#h5-chat-effort', { hasText: 'This model has no effort levels' }).waitFor();
  await closeMenu(view);
  await pick(view, '[data-model="opus"]');
  await openMenu(view);
  await page.locator('#h5-chat-effort', { hasText: 'Low' }).waitFor();
  await closeMenu(view);
  // A second device shows the same.
  const other = await openPage(browser, false);
  await showSession(other, first);
  await openMenu(other);
  assert.equal(await other.page.locator('#h5-chat-model [data-model="opus"][aria-checked="true"]').count(), 1);
  await openChoices(other, 'effort');
  await other.page.locator('#h5-chat-submenu [data-effort="low"][aria-checked="true"]').waitFor();
  await other.context.close();
  await send(view, 'Reply with the word queued, take this back.');
  await page.locator('.h5-chat-queued', { hasText: 'take this back' }).waitFor();
  await page.locator('.h5-chat-queued', { hasText: 'take this back' }).locator('.h5-chat-take-back').click();
  await page.locator('.h5-chat-queued').waitFor({ state: 'detached' });
  assert.deepEqual((await snapshot(first)).queue, []);
  await send(view, 'Reply with the word queued, this one stays.');
  await page.locator('.h5-chat-queued', { hasText: 'this one stays' }).waitFor();
  assert.equal((await snapshot(first)).queue.length, 1);
  await shot(view, 'real-computer-queued.png');
  await page.locator('#h5-chat-stop').click();
  await answered(view, 'Stopped.');
  await page.locator('.h5-chat-user', { hasText: 'this one stays' }).waitFor();
  await answered(view, 'queued');
  await idle(first);
  const given = await sentToClaude();
  assert.equal(given.filter(text => text.includes('this one stays')).length, 1);
  assert.ok(!given.some(text => text.includes('take this back')), 'the taken back message never reached Claude');
  assert.ok((await record()).some(query => query.calls.some(([name]) => name === 'interrupt')), 'Stop interrupted the query');

  // ── Closing the page while a turn runs ──
  await send(view, 'Write the numbers from 1 to 2000 once more.');
  await page.locator('.h5-chat-status[data-state="running"]').waitFor();
  await view.context.close();
  await sleep(1000);
  view = await openPage(browser, true);
  await view.page.locator('#h5-terminal .h5-chat-root').waitFor();
  await showSession(view, first);
  await view.page.locator('.h5-chat-status[data-state="running"]').waitFor();
  await view.page.locator('.h5-chat-answer', { hasText: 'done' }).waitFor({ timeout: 40_000 });
  await idle(first);
  const sent = userTexts(await history(first));
  const drawn = view.page.locator('.h5-chat-user');
  await until(async () => (await drawn.filter({ hasText: 'once more' }).count()) === 1, 'the message once');
  assert.equal(await view.page.locator('.h5-chat-answer', { hasText: /\bdone\b/ }).count(), 1, 'the answer once on the page');
  const answers = (await history(first)).filter(item => item.type === 'assistant').flatMap(item => item.message.content).filter(block => block.type === 'text' && block.text === 'done');
  assert.equal(answers.length, 1, 'and once at the server');
  assert.equal(sent.filter(text => text.includes('once more')).length, 1);
  assert.ok((await view.requests).some(url => /\/chat\/events\?after=\d+/.test(url)), 'the stream starts after a sequence number');

  // ── The model menu, the mode menu and a refused mode ──
  await pick(view, '[data-model="opus"]');
  await until(async () => (await snapshot(first)).info.model === 'opus', 'the model at the server');
  await pick(view, '[data-mode="plan"]');
  await until(async () => (await snapshot(first)).info.permission_mode === 'plan', 'the mode at the server');
  const calls = (await record()).flatMap(query => query.calls);
  assert.ok(calls.some(([name, value]) => name === 'setModel' && value === 'opus'));
  assert.ok(calls.some(([name, value]) => name === 'setPermissionMode' && value === 'plan'));
  assert.equal((await snapshot(first)).info.allow_bypass, false);
  await view.page.locator('#h5-chat-mode').click();
  await view.page.locator('#h5-chat-mode-menu').waitFor();
  assert.equal(await view.page.locator('#h5-chat-mode-menu [data-mode="bypassPermissions"]').count(), 0, 'not offered');
  // The server refuses it whatever the page asks: the page shows its message.
  await view.page.route('**/chat/settings', route => route.continue({ postData: JSON.stringify({ permission_mode: 'bypassPermissions' }) }));
  await view.page.locator('#h5-chat-mode-menu [data-mode="default"]').click();
  await view.page.getByText('Skipping all confirmations is only available').waitFor();
  await view.page.unroute('**/chat/settings');
  await view.page.locator('#h5-chat-mode-menu').waitFor({ state: 'detached' });
  assert.equal((await snapshot(first)).info.permission_mode, 'plan', 'nothing changed');

  // ── The other ways a message reaches a chat: another session (tcli session send) and a scheduled prompt ──
  await showSession(view, second);
  await send(view, 'Say hello from the second chat.');
  await answered(view, 'hello');
  await idle(second);
  const sender = (await record()).find(query => query.hookUrl.includes(`terminal=${second}`));
  await showSession(view, first);
  const sentBy = await runTcli(['session', 'send', `${task}:${first}`, 'The API changed, please check.'], sender);
  assert.equal(sentBy.code, 0, sentBy.out);
  await view.page.locator('.h5-chat-user', { hasText: 'The API changed, please check.' }).waitFor();
  await idle(first);
  assert.ok(userTexts(await history(first)).some(text => text.startsWith('[Message via tcli from') && text.includes('The API changed')), 'tcli session send arrived');
  assert.ok((await sentToClaude()).some(text => text.includes('The API changed')));
  const scheduled = await api('POST', '/api/attention', { title: 'Nightly check', schedule: { kind: 'repeat', rule: { freq: 'daily', time: '03:00' } }, then_action: { kind: 'prompt', task_id: task, terminal_id: first, text: 'Scheduled: check the build.' } }, 201);
  await api('POST', `/api/attention/${scheduled.id ?? scheduled.item.id}/run-now`, {});
  await view.page.locator('.h5-chat-user', { hasText: 'Scheduled: check the build.' }).waitFor();
  await idle(first);
  assert.ok((await sentToClaude()).some(text => text.includes('Scheduled: check the build.')), 'the scheduled prompt arrived');
  assert.ok(userTexts(await history(first)).some(text => text.includes('Scheduled: check the build.')));

  // ── Rename and delete ──
  const menu = async id => {
    await openList(view);
    await row(view, id).hover();
    await row(view, id).locator('.h5-terminal-more').click();
  };
  await menu(second);
  await view.page.locator('#h5-session-menu [role="menuitem"]', { hasText: 'Rename' }).click();
  const field = view.page.locator('#h5-term-rename-input');
  await field.fill('Notes chat');
  await field.press('Enter');
  await until(async () => (await api('GET', `/api/tasks/${task}/terminals`)).some(item => item.terminal_id === second && item.title === 'Notes chat'), 'the new name');
  await row(view, second).getByText('Notes chat').waitFor();

  // ── Switched to a terminal and back while it is shown: the page follows, and neither old view reconnects ──
  await showSession(view, second);
  await idle(second);
  const streams = () => view.requests.filter(url => url.includes(`/terminals/${second}/chat/events`)).length;
  await api('POST', `${chatUrl(second)}/switch`, { ui: 'terminal' });
  await view.page.locator(`.h5-xterm[data-terminal-id="${second}"]`).waitFor();
  assert.equal(await view.page.locator('#h5-terminal .h5-chat-root').count(), 0);
  // A switch can make the page read the task's sessions again, at once or a moment later: the rows stay the same elements (an open "⋯" menu closes with
  // a row that goes).
  const kept = await row(view, first).elementHandle();
  const after = streams();
  await sleep(2500);
  assert.equal(streams(), after, 'the chat stream is not opened again');
  await api('POST', `${chatUrl(second)}/switch`, { ui: 'chat' });
  await view.page.locator('#h5-terminal .h5-chat-root').waitFor();
  assert.equal(await view.page.locator(`.h5-xterm[data-terminal-id="${second}"]`).count(), 0);
  await answered(view, 'hello');
  assert.ok(await kept.evaluate(node => node.isConnected), 'the session rows stayed in place');
  await showSession(view, first);
  await menu(second);
  await view.page.locator('#h5-session-menu [role="menuitem"]', { hasText: 'Delete session' }).click();
  await until(async () => !(await api('GET', `/api/tasks/${task}/terminals`)).some(item => item.terminal_id === second), 'the session gone from the server', 40_000);
  const third = await newChat(view);
  await send(view, 'Say hello.');
  await answered(view, 'hello');
  await idle(third);
  await subagents(view, third, 'computer');
  await opened(view, third, 'computer');
  assert.deepEqual(view.errors, []);
  await view.context.close();
  return first;
}

// A session with more than 100 messages: the older ones load when the list is scrolled up.
async function longHistory(browser) {
  const view = await openPage(browser, true);
  const { page } = view;
  const id = await newChat(view);
  const { session_id: session } = await snapshot(id);
  const folder = path.join(home, 'projects', fs.realpathSync(work).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  let parent = null;
  const lines = Array.from({ length: 260 }, (_, i) => {
    const uuid = crypto.randomUUID();
    const line = JSON.stringify({ uuid, parentUuid: parent, type: i % 2 ? 'assistant' : 'user', cwd: work, sessionId: session, timestamp: new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString(), message: i % 2 ? { id: `m${i}`, role: 'assistant', content: [{ type: 'text', text: `Answer number ${i}.` }] } : { role: 'user', content: `Question number ${i}.` } });
    parent = uuid;
    return line;
  });
  fs.writeFileSync(path.join(folder, `${session}.jsonl`), `${lines.join('\n')}\n`);
  await page.reload();
  await page.getByText('Answer number 259.').waitFor();
  const pagesRead = () => view.requests.filter(url => url.includes('/chat/history')).length;
  const before = pagesRead();
  const oldest = page.locator('.h5-chat-scroll').getByText('Question number 0.'); // the header may name the session after it
  assert.equal(await oldest.count(), 0, 'only the newest page at first');
  await until(async () => {
    await page.locator('.h5-chat-scroll').evaluate(node => { node.scrollTop = 0; });
    return oldest.count();
  }, 'the oldest message');
  assert.ok(pagesRead() > before, 'earlier pages were read');
  assert.ok(view.requests.some(url => /\/chat\/history\?.*before=/.test(url)), 'with a cursor');
  assert.deepEqual(view.errors, []);
  await view.context.close();
}

async function phone(browser) {
  const view = await openPage(browser, false);
  const { page } = view;
  const first = await newChat(view);
  // Before the first message: the selector's sheet holds model, effort and mode.
  await page.locator('#h5-chat-selector').waitFor();
  await shot3(page, 'phone-header');
  await pick(view, '[data-model="opus"]', 'phone-menu');
  await pick(view, '[data-effort="medium"]');
  await until(async () => (await chosen(first)).join() === 'opus,medium', 'the choice from the phone');
  await selector(view, 'Opus');
  await send(view, 'Read note.txt in this folder and reply with its first word only.');
  await answered(view, 'pineapple');
  await idle(first);
  await send(view, 'Check three files.');
  await answered(view, 'Checked.');
  await idle(first);
  await shot(view, 'real-phone-chat.png');
  const second = await newChat(view);
  await showSession(view, first);
  await send(view, 'Please create a file named phone.txt now.');
  await showSession(view, second);
  await until(async () => (await snapshot(first)).state === 'waiting', 'the waiting session');
  await badge(view, '#h5-open-tasks .MuiBadge-badge');
  await openList(view);
  if (!(await row(view, first).isVisible())) await page.locator(`#h5-tasks .h5-task-title:text-is("${TASK_TITLE}")`).tap();
  await row(view, first).and(page.locator('[data-status="waiting"]')).waitFor();
  await shot(view, 'real-phone-waiting-list.png');
  await view.press(row(view, first).locator('.h5-terminal-main'));
  await request(view, 'permission');
  for (const button of await page.locator('.h5-chat-actions button').all()) assert.ok((await button.boundingBox()).height >= 44, 'a 44px target');
  assert.equal(await needsNotice(view).count(), 0, 'no notice over the chat that is shown');
  // Nor the one-time tip about what needs the person, although the list of this page had raised it by now.
  await page.locator('.h5-notice', { hasText: 'Swipe up on the bar' }).waitFor({ state: 'detached', timeout: 3000 });
  await sleep(2000);
  assert.equal(await page.locator('.h5-notice', { hasText: 'Swipe up on the bar' }).count(), 0, 'no tip over the chat that waits');
  await assertHeaderFits(page, 'English');
  await shot(view, 'real-phone-permission.png');
  await page.locator('.h5-chat-allow').tap();
  await requestGone(view);
  await answered(view, 'Created.');
  await idle(first);

  await send(view, 'Use the AskUserQuestion tool.');
  await request(view, 'question');
  const tops = await page.locator('.h5-chat-option').evaluateAll(nodes => new Set(nodes.map(node => Math.round(node.getBoundingClientRect().top))).size);
  assert.ok(tops > 1, 'the question, then one row per option');
  await shot(view, 'real-phone-one-question.png');
  await page.locator('.h5-chat-option', { hasText: 'Blue' }).tap();
  await page.locator('.h5-chat-submit').tap();
  await requestGone(view);
  await idle(first);

  await send(view, 'Ask two questions.');
  await request(view, 'question');
  const options = page.locator('.h5-chat-option');
  for (const option of await options.all()) assert.ok((await option.boundingBox()).height >= 44, 'a 44px option');
  await assertBarFits(page, 844);
  await shot(view, 'real-phone-two-questions.png');
  await page.setViewportSize({ width: 360, height: 640 });
  await settled(page);
  await assertBarFits(page, 640);
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);
  await page.locator('.h5-chat-option', { hasText: 'pnpm' }).tap();
  await page.locator('.h5-chat-option', { hasText: 'Lint' }).tap();
  await page.locator('.h5-chat-submit').tap();
  await requestGone(view);
  await idle(first);
  await openedAsked(view, 'Question', 'phone', /Which checks should run\?\u2192 Lint/);
  assert.deepEqual((await answersOf('AskUserQuestion')).at(-1).result.updatedInput.answers, { 'Which package manager should the script use?': 'pnpm', 'Which checks should run?': 'Lint' });

  await send(view, 'Plan how to add a line to note.txt.');
  await request(view, 'plan');
  for (const button of await page.locator('.h5-chat-actions button').all()) assert.ok((await button.boundingBox()).height >= 44, 'a 44px target');
  await shot(view, 'real-phone-plan.png');
  await page.locator('.h5-chat-approve').tap();
  await requestGone(view);
  await idle(first);
  await openedAsked(view, 'Plan', 'phone', /Append one line/);
  await subagents(view, first, 'phone');
  await opened(view, first, 'phone');
  assert.deepEqual(view.errors, []);
  await view.context.close();
  return first;
}

async function chinese(browser, id) {
  const view = await openPage(browser, false, { zh: true });
  await showSession(view, id);
  await answered(view, 'Looked around.'); // the newest message
  await send(view, 'Ask two questions.');
  await view.page.locator('.h5-chat-submit', { hasText: '\u63d0\u4ea4' }).waitFor();
  await view.page.locator('.h5-chat-status[data-state="waiting"]', { hasText: '\u7b49' }).waitFor();
  await assertHeaderFits(view.page, 'Chinese');
  await shot(view, 'real-phone-zh.png');
  await openChoices(view, 'effort');
  await view.page.locator('#h5-chat-submenu [data-effort="high"]', { hasText: '\u9ad8' }).waitFor();
  await shot3(view.page, 'phone-menu-zh');
  await closeMenu(view);
  await view.page.locator('.h5-chat-deny').tap();
  await requestGone(view);
  await idle(id);
  assert.deepEqual(view.errors, []);
  await view.context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let browser = null;
  try {
    await startServer();
    task = (await api('POST', '/api/tasks', { title: TASK_TITLE, work_dir: work })).id;
    browser = await chromium.launch();
    await computer(browser);
    await longHistory(browser);
    const id = await phone(browser);
    await chinese(browser, id);
    console.log('claude chat end-to-end browser checks passed');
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
