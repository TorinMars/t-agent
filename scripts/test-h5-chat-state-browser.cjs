// A chat session against the real server of this checkout (temporary data and agent homes, the scripted stand-in in the place of the Agent SDK, fake
// shells), with a second server linked to it, in headless Chromium:
// - the state looks of a chat's tile in the task list and the header, on this engine and on a linked one: open (also before any process), running
//   (also background work after the turn, at once) and needs you (a permission, a question, a result not seen);
// - coming back to a chat draws it at once, at the place it was left or at the newest message; a first visit shows the frame and, late, a quiet
//   placeholder; a slow answer of another session never shows under this one;
// - the header of a chat session is the header of a terminal session, part by part, at 390, 360 and 320px and on a computer, in English and Chinese.
// SCREENSHOTS=<dir> saves pictures of the headers. Claude is never started.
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
const TASK_HERE = 'A long task name that has to be cut on a phone';
const TASK_THERE = 'Task on the other engine';
const SESSION_NAME = 'A long session name for both views';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-chat-state-'));
const servers = [];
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

async function startServer(name) {
  const dir = path.join(temp, name);
  const data = path.join(dir, 'data');
  const home = path.join(dir, 'claude-home');
  const work = path.join(dir, 'work');
  for (const made of [data, home, work, path.join(dir, 'home')]) fs.mkdirSync(made, { recursive: true });
  // None of the variables of the session that runs the test reaches a server; serverEnv() adds the temporary agent homes.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TA_|TAGENT_|T_AGENT_|CLAUDE|ANTHROPIC_)/.test(key)));
  const child = spawn(process.execPath, ['-r', path.join(root, 'scripts', 'claude-chat-real-check-server.js'), path.join(root, 'server.js')], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    detached: true,
    env: serverEnv({
      HOME: path.join(dir, 'home'), CLAUDE_CONFIG_DIR: home, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(dir, 'tasks'), SINGLE_USER_ID: 'local', AUTH_USERS: '',
      UPDATE_CHECK_ENABLED: 'false', SETTINGS_SYNC_ENABLED: 'false', TA_WIDGET_DISABLED: '1', TA_MAC_APP_AUTOBUILD: '0', TA_CLAUDE_HOME_UNTOUCHED: '1',
      TA_CHAT_CHECK: '1', TA_CHAT_CHECK_FAKE: '1',
    }, env),
  });
  const server = { child, data, work, output: '' };
  servers.push(server);
  for (const pipe of [child.stdout, child.stderr]) pipe.on('data', part => { server.output = (server.output + part).slice(-20_000); });
  const port = await until(() => /Server running at http:\/\/localhost:(\d+)/.exec(server.output)?.[1], `server ${name}`, 30_000);
  server.base = `http://127.0.0.1:${port}`;
  return server;
}
async function stopServers() {
  for (const { child } of servers) {
    if (child.exitCode !== null) continue;
    const gone = new Promise(resolve => child.once('exit', resolve));
    child.kill('SIGTERM');
    await Promise.race([gone, sleep(8000)]);
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
  }
}
async function api(server, method, url, body) {
  const response = await fetch(server.base + url, { method, headers: { Origin: server.base, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  assert.ok(response.ok, `${method} ${url} answered ${response.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

// One engine's task with its sessions.
async function world(server, title, sessions) {
  const task = (await api(server, 'POST', '/api/tasks', { title, work_dir: server.work })).id;
  fs.writeFileSync(path.join(server.work, 'bg.sh'), 'sleep 60\n');
  const made = {};
  for (const [key, body] of Object.entries(sessions)) made[key] = (await api(server, 'POST', `/api/tasks/${task}/terminals`, body)).terminal_id;
  const url = id => `/api/tasks/${task}/terminals/${id}/chat`;
  const snapshot = id => api(server, 'GET', url(id));
  const send = (id, text) => api(server, 'POST', `${url(id)}/messages`, { id: crypto.randomUUID(), text });
  const idle = id => until(async () => { const now = await snapshot(id); return now.state === 'idle' && !now.queue.length; }, 'the idle session', 30_000);
  const waits = id => until(async () => (await snapshot(id)).pending.length, 'the request');
  const answer = async (id, body) => { for (const request of (await snapshot(id)).pending) await api(server, 'POST', `${url(id)}/requests/${request.id}`, body); };
  return { server, task, title, ...made, url, snapshot, send, idle, waits, answer };
}

const errors = [];
const usage = () => {
  const windows = [{ id: '5h', label: '5h', usedPercent: 44, resetsAt: Date.now() + 3 * 3600000 }, { id: '7d', label: '7d', usedPercent: 20, resetsAt: Date.now() + 4 * 86400000 }];
  return { engine: { instance_id: 'x', name: 'T01' }, agents: [{ agent: 'claude', state: 'ok', account: 'aaaaaaaaaaaa', read_at: Date.now(), windows }] };
};
async function openPage(browser, server, { width = 1440, height = 900, touch = false, zh = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(SHOTS ? { deviceScaleFactor: 2 } : {}), ...(zh ? { locale: 'zh-CN' } : {}) });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => errors.push(error.message));
  if (zh) await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  await page.route('**/api/agent-usage**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify(usage()) }));
  await page.goto(`${server.base}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  return { context, page, touch };
}
const listRow = (view, id) => view.page.locator(`#h5-tasks .h5-terminal-row[data-session="${id}"]`);
const press = (view, locator) => (view.touch ? locator.tap() : locator.click());
// Opens the list (a phone's sheet closes by itself) until the row of the session is shown.
async function showRow(view, at, id) {
  const { page } = view;
  await until(async () => {
    if (view.touch && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap().catch(() => {});
    if (await listRow(view, id).isVisible()) return true;
    await press(view, page.locator(`#h5-tasks .h5-task-title:text-is("${at.title}")`)).catch(() => {});
    await sleep(300);
    return listRow(view, id).isVisible();
  }, `the row of ${id}`);
  await settled(page);
}
async function open(view, at, id) {
  // On a phone the sheet may close by itself between finding the row and the tap (the page does that when it opens a session at start).
  await until(async () => {
    await showRow(view, at, id);
    return listRow(view, id).locator('.h5-terminal-main')[view.touch ? 'tap' : 'click']({ timeout: 2000 }).then(() => true, () => false);
  }, `a press on ${id}`);
  await view.page.waitForFunction(wanted => window.H5UI.get().shownTarget && window.H5UI.get().shownTarget.terminalId === wanted, id);
  if (view.touch) await view.page.locator('#h5-tasks').waitFor({ state: 'hidden' });
}
const look = (view, selector) => view.page.evaluate(sel => document.querySelector(sel)?.querySelector('.h5-ind')?.getAttribute('data-look') || 'none', selector);
const inList = (view, id) => look(view, `#h5-tasks .h5-terminal-row[data-session="${id}"]`);
const inHeader = view => look(view, '.h5-header-tile');
async function looks(view, id, wanted, what, { header = true, ms = 2500 } = {}) {
  let seen = '';
  await until(async () => {
    seen = `list ${await inList(view, id)}${header ? `, header ${await inHeader(view)}` : ''}`;
    return seen === (header ? `list ${wanted}, header ${wanted}` : `list ${wanted}`);
  }, `${what}: ${wanted}`, ms).catch(error => { throw new Error(`${error.message} (${seen})`); });
}

// ── The looks of a chat's tile, on this engine and on a linked one ──
async function stateLooks(view, at, name) {
  const { chat, other } = at;
  await open(view, at, chat);
  await looks(view, chat, 'open', `${name}: opened, no process yet`, { ms: 10_000 });
  await at.send(chat, 'Write the numbers');
  await looks(view, chat, 'run', `${name}: a turn`);
  await api(at.server, 'POST', `${at.url(chat)}/interrupt`, {});
  await at.idle(chat);
  await looks(view, chat, 'open', `${name}: idle after the turn`);
  await at.send(chat, 'Start a background command: run `sh bg.sh`');
  await at.waits(chat);
  await looks(view, chat, 'need', `${name}: a permission request`);
  await at.answer(chat, { decision: 'allow' });
  await at.idle(chat);
  // The turn is over and the command still runs: shown as running at once, not after the next round of the sub-agent timer (5 s).
  await looks(view, chat, 'run', `${name}: background work after the turn`, { ms: 2000 });
  await open(view, at, other);
  await looks(view, chat, 'run', `${name}: background work, not shown`, { header: false });
  await view.page.locator('#h5-tab-recent').click();
  const tabRow = `#h5-recent-list .h5-recent-row[data-key*="${chat}"]`;
  await view.page.locator(tabRow).waitFor();
  await until(async () => (await look(view, tabRow)) === 'run', `${name}: the Recent tab`, 3000);
  await view.page.locator('#h5-tab-tasks').click();
  await at.send(other, 'AskUserQuestion please');
  await at.waits(other);
  await looks(view, other, 'need', `${name}: a question`);
  await open(view, at, chat);
  await looks(view, other, 'need', `${name}: a question, not shown`, { header: false });
  // The count of waiting sessions: on the menu button of a phone, on the Sessions item of a computer's rail.
  const waitingMark = view.page.locator(view.touch ? '#h5-open-tasks .h5-waiting-badge .MuiBadge-badge:not(.MuiBadge-invisible)' : '#h5-nav-waiting:not(.MuiBadge-invisible)');
  await waitingMark.waitFor({ state: 'visible' });
  assert.equal(await waitingMark.textContent(), '1', `${name}: one session waits`);
  await view.page.waitForFunction(wanted => window.H5UI.get().recent.some(entry => entry.terminalId === wanted), other);
  await view.page.evaluate(() => window.H5UI.actions.openSwitcher());
  const sheetRow = `.h5-switcher-sheet .h5-recent-row[data-key*="${other}"]`;
  await view.page.locator(sheetRow).waitFor();
  assert.equal(await look(view, sheetRow), 'need', `${name}: the Recent sessions sheet`);
  await view.page.keyboard.press('Escape');
  await view.page.locator('.h5-switcher-sheet').waitFor({ state: 'detached' });
  await at.answer(other, { decision: 'allow', answers: { 'Red or blue?': 'Red' } });
  await at.idle(other);
  await looks(view, other, 'need', `${name}: a result not seen`, { header: false });
  await open(view, at, other);
  await looks(view, other, 'open', `${name}: seen`);
}

// ── Coming back to a session ──
const scroll = view => view.page.locator('.h5-chat-scroll').evaluate(node => ({ top: node.scrollTop, gap: node.scrollHeight - node.scrollTop - node.clientHeight }));
const words = view => view.page.locator('.h5-chat-scroll').innerText();
async function switching(view, at, terminal) {
  const { page } = view;
  const { one, two } = at;
  for (const id of [one, two]) {
    for (let round = 0; round < 3; round += 1) { await at.send(id, `Look around, round ${round} of ${id === one ? 'the first' : 'the second'}`); await at.idle(id); }
  }
  await page.reload();
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  await open(view, at, terminal);
  // A first visit on a slow line: the frame at once, the placeholder only after a moment, the draft in the box from the first frame.
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const hold = `**/terminals/${one}/chat/history**`;
  await page.route(hold, async route => { await held; await route.continue(); });
  await showRow(view, at, one);
  await listRow(view, one).locator('.h5-terminal-main').click();
  await page.locator('.h5-chat-root').waitFor();
  assert.ok(await page.locator('#h5-chat-footer .h5-chat-footer-info').isVisible(), 'the footer rows are there');
  assert.ok(await page.locator('#h5-translate-input').isEditable(), 'the box takes typing');
  assert.equal(await page.locator('.h5-chat-empty', { hasText: 'Loading' }).count(), 0);
  await page.locator('.h5-chat-waiting').waitFor({ timeout: 2000 });
  release();
  await page.locator('.h5-chat-scroll', { hasText: 'round 2 of the first' }).waitFor();
  assert.equal(await page.locator('.h5-chat-waiting').count(), 0);
  await page.unroute(hold);
  await page.locator('#h5-translate-input').fill('a draft of the first session');

  // Left above the end: the same place again, in the frame of the click and without a request before it.
  await page.locator('.h5-chat-scroll').hover();
  await page.mouse.wheel(0, -600);
  await until(async () => (await scroll(view)).gap > 200, 'scrolled up');
  await settled(page);
  const left = await scroll(view);
  await open(view, at, two);
  await page.locator('.h5-chat-scroll', { hasText: 'round 2 of the second' }).waitFor();
  await showRow(view, at, one);
  const first = await page.evaluate(id => new Promise(resolve => {
    const main = document.querySelector(`#h5-tasks .h5-terminal-row[data-session="${id}"] .h5-terminal-main`);
    main.click();
    requestAnimationFrame(() => { const node = document.querySelector('.h5-chat-scroll'); resolve({ text: node ? node.textContent : '', top: node ? node.scrollTop : -1, draft: document.getElementById('h5-translate-input').value, waiting: Boolean(document.querySelector('.h5-chat-waiting')) }); });
  }), one);
  assert.ok(first.text.includes('round 2 of the first') && !first.text.includes('of the second'), `drawn at once, and only its own ${JSON.stringify(first)}`);
  assert.ok(Math.abs(first.top - left.top) <= 2, `where it was left: ${first.top} against ${left.top}`);
  assert.equal(first.draft, 'a draft of the first session');
  assert.equal(first.waiting, false);

  // Left at the end, and it changed on the server while away: the new message is there, at the end.
  await page.locator('.h5-chat-latest').click();
  await until(async () => (await scroll(view)).gap < 4, 'at the end');
  await open(view, at, two);
  await at.send(one, 'Said while the session was away');
  await at.idle(one);
  await open(view, at, one);
  await page.locator('.h5-chat-scroll', { hasText: 'Said while the session was away' }).waitFor();
  await until(async () => (await scroll(view)).gap < 4, 'at the newest message');
  assert.equal((await words(view)).split('Said while the session was away').length, 2, 'once');

  // A slow answer of the session left a moment ago never shows under this one.
  let late;
  const slow = new Promise(resolve => { late = resolve; });
  const slowTwo = `**/terminals/${two}/chat/history**`;
  await page.route(slowTwo, async route => { await slow; await route.continue().catch(() => {}); });
  await page.reload();
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList);
  await open(view, at, one);
  await page.locator('.h5-chat-scroll', { hasText: 'round 2 of the first' }).waitFor();
  await open(view, at, two);
  await open(view, at, one);
  late();
  await sleep(1500);
  const shown = await words(view);
  assert.ok(shown.includes('round 2 of the first') && !shown.includes('of the second'), 'A, B, A: only A');
  await page.unroute(slowTwo);

  // The pointer resting on a row asks for the conversation before the click.
  await showRow(view, at, two);
  const asked = page.waitForRequest(request => request.url().endsWith(`/terminals/${two}/chat`), { timeout: 3000 });
  await listRow(view, two).locator('.h5-terminal-main').hover();
  await asked;
  assert.equal(await page.evaluate(() => window.H5UI.get().shownTarget.terminalId), one, 'not opened by that');
}

// ── The header of a chat session is a terminal session's ──
const PARTS = ['.h5-header', '#h5-open-tasks', '#h5-title-switch', '.h5-header-tile', '#h5-task-name', '#h5-task-service', '#h5-session-name', '#h5-view-toggle', '#h5-header-new-session', '#h5-search', '#h5-usage', '#h5-header-more'];
const boxes = view => view.page.evaluate(parts => Object.fromEntries(parts.map(selector => {
  const node = document.querySelector(selector.startsWith('.h5-header') ? selector : `.h5-header ${selector}`);
  const box = node && node.getBoundingClientRect();
  return [selector, box && box.width ? [box.x, box.y, box.width, box.height].map(Math.round).join(' ') : null];
})), PARTS);
async function headers(browser, at, { width, height, touch, zh }) {
  const view = await openPage(browser, at.server, { width, height, touch, zh });
  const { page } = view;
  const name = `${width}${zh ? '-zh' : ''}`;
  const seen = {};
  const pictures = {};
  for (const [kind, id] of [['terminal', at.claude], ['chat', at.one]]) {
    await open(view, at, id);
    await page.locator('.h5-header #h5-usage .h5-usage-bar').first().waitFor();
    await until(async () => (await inHeader(view)) === 'open', `${kind} open`, 10_000);
    // "Open" is shown before the terminal is drawn; a computer's "Wide terminal" comes with its first size, and the names give it 32px.
    if (kind === 'terminal' && !touch) await page.locator('.h5-header #h5-term-width').waitFor();
    // So does a computer's "Terminal | Chat" control: its code is loaded with the first Claude session of the page, and it takes room from the names too.
    if (!touch) await page.locator(`.h5-header #h5-view-toggle[data-view="${kind}"]`).waitFor();
    await settled(page);
    await page.mouse.move(width / 2, height / 2);
    seen[kind] = await boxes(view);
    seen[`${kind} more`] = await (async () => {
      await press(view, page.locator('#h5-header-more'));
      await page.locator('#h5-header-more-menu [role="menuitem"]').first().waitFor();
      const items = await page.locator('#h5-header-more-menu [role^="menuitem"]').evaluateAll(nodes => nodes.map(node => node.id));
      await page.keyboard.press('Escape');
      await page.locator('#h5-header-more-menu').waitFor({ state: 'detached' });
      return items;
    })();
    if (SHOTS) pictures[kind] = (await page.locator('.h5-header').screenshot()).toString('base64');
    if (touch) {
      // With the keyboard up the two collapse alike. The page measures its height again until a second after a focus change (`settleViewport`; the menu just
      // closed), which would take this made-up keyboard down again.
      await sleep(1100);
      await page.evaluate(() => window.H5UI.set({ keyboard: 'draft', softKeyboard: true }));
      await page.locator('.h5-header[data-collapsed]').waitFor();
      await settled(page);
      seen[`${kind} typing`] = await boxes(view);
      if (SHOTS) pictures[`${kind} typing`] = (await page.locator('.h5-header').screenshot()).toString('base64');
      await page.evaluate(() => window.H5UI.set({ keyboard: null, softKeyboard: false }));
      await page.locator('.h5-header[data-collapsed]').waitFor({ state: 'detached' });
    }
  }
  // The plan's usage is known and far from the limit: the model's line draws no figure and no bullet, the button's title says it, and the context's figure
  // is the row's only percentage.
  assert.equal(await page.locator('.h5-chat-limit').count(), 0, `no plan figure in the model's line at ${name}`);
  assert.match(await page.locator('#h5-chat-selector').getAttribute('title'), /\d+%/, `the plan's usage in the title at ${name}`);
  const row = await page.locator('.h5-chat-footer-info').innerText();
  assert.ok((row.match(/%/g) || []).length <= 1 && !row.includes('\u2022'), `one percentage at most at ${name}: ${row}`);
  assert.deepEqual(seen.chat, seen.terminal, `the header at ${name}`);
  assert.deepEqual(seen['chat typing'], seen['terminal typing'], `the header at ${name} with the keyboard up`);
  // More differs only by what a chat cannot have: the width of a terminal.
  const own = ['h5-term-width'];
  assert.deepEqual(seen['chat more'], seen['terminal more'].filter(id => !own.includes(id)), `More at ${name}`);
  if (touch) {
    for (const selector of ['#h5-open-tasks', '#h5-header-new-session', '#h5-search', '#h5-usage', '#h5-header-more']) {
      const box = seen.chat[selector];
      if (!box) continue;
      const [, , w, h] = box.split(' ').map(Number);
      // The buttons at the right stand side by side: 36px wide, Plan usage 40 ("Touch targets" in docs/design/page-bundles-and-tests.md).
      const wide = { '#h5-open-tasks': 44, '#h5-usage': 40 }[selector] || 36;
      assert.ok(w >= wide && h >= 44, `${selector} at ${name}: ${box}`);
    }
    assert.equal(Boolean(seen.chat['#h5-header-new-session']), width >= 360);
    assert.ok(Number(seen.chat['#h5-task-name'].split(' ')[2]) >= 40, `the task's name keeps a few characters at ${name}`);
  } else {
    assert.equal(await page.locator('#h5-chat-panel-button').count(), 1);
    assert.equal(await page.locator('.h5-header #h5-term-width').count(), 0, 'no terminal to widen');
  }
  if (SHOTS) {
    const sheet = await view.context.newPage();
    await sheet.setViewportSize({ width: Math.min(width, 1440), height: 400 });
    await sheet.setContent(`<body style="margin:0;background:#c0c">${Object.values(pictures).map(data => `<img style="display:block;width:100%;margin-bottom:4px" src="data:image/png;base64,${data}">`).join('')}</body>`);
    await sheet.screenshot({ path: path.join(SHOTS, `header-terminal-chat-${name}.png`), fullPage: true });
    await sheet.close();
  }
  await view.context.close();
}

async function main() {
  const here = await startServer('here');
  const there = await startServer('there');
  const Database = require('better-sqlite3');
  const db = new Database(path.join(there.data, 'db.sqlite'));
  const { token } = require('../services/engine-auth').createAccessToken(db, { name: 'here', principalId: 'local' });
  db.close();
  await api(here, 'POST', '/api/remote-servers', { name: 'Far', url: there.base, token });
  const chat = { agent: 'claude', ui: 'chat' };
  const near = await world(here, TASK_HERE, { chat, other: chat, one: { ...chat, title: SESSION_NAME }, two: chat, claude: { agent: 'claude', title: SESSION_NAME }, shell: { title: 'Plain shell' } });
  const far = await world(there, TASK_THERE, { chat, other: chat });
  // The terminal session of the header comparison stays one: opening it would move it to the chat (a session whose view was switched never moves by itself).
  const kept = new Database(path.join(here.data, 'db.sqlite'));
  kept.prepare('UPDATE task_terminals SET view_chosen = 1 WHERE terminal_id = ?').run(near.claude);
  kept.close();
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const computer = await openPage(browser, here);
    await stateLooks(computer, near, 'this engine');
    console.log('looks of a chat tile: ok');
    await stateLooks(computer, far, 'a linked engine');
    console.log('looks of a chat tile on a linked engine: ok');
    await switching(computer, near, near.shell);
    console.log('coming back to a chat: ok');
    await computer.context.close();
    for (const zh of [false, true]) {
      for (const width of [390, 360, 320]) await headers(browser, near, { width, height: 844, touch: true, zh });
      await headers(browser, near, { width: 1440, height: 900, touch: false, zh });
    }
    console.log('the header of a chat is a terminal session\'s: ok');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  for (const server of servers) console.error(server.output.slice(-3000));
  process.exitCode = 1;
}).finally(async () => {
  await stopServers();
  fs.rmSync(temp, { recursive: true, force: true });
});
