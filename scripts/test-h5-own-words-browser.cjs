// The person's own words stay as written in the Chinese interface ("The person's own words" in docs/design/interface-language.md): the real server of
// this checkout with temporary data and agent homes, and the real page in headless Chromium on a phone (390x844, touch) and a computer (1440x900).
// Tasks, sessions, a saved command, T-Attention items, a mind map, a prototype, a memory, a clipboard entry and a mail are named with words that are
// dictionary keys or match a dictionary's pattern ("Docs", "Release notes", "Check the header", "Delete 3 files"), and each place that draws one is
// read: it shows the name unchanged, no translation of a name is anywhere in the document (text or title / aria-label / placeholder), and the
// interface's own words beside them are still translated. SCREENSHOTS=<dir> saves pictures.
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const { serverEnv } = require('../test-support/agent-homes');
const { createFakeImap, buildMessage } = require('../test-support/fake-imap');
const { unmarked } = require('./browser-test-text.cjs');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 20_000 };
// The names that are looked for as their translation anywhere in the document. Single words that the interface also says ("Docs", "Menu", "Delete",
// "Settings", "Recent") are only checked at the places that draw them.
const LEAKS = ['Release notes', 'Check the header', 'Delete 3 files', 'Check the redesigned header on a real phone'];
const LONG = 'Check the redesigned header on a real phone';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-own-words-'));
const data = path.join(temp, 'data');
const home = path.join(temp, 'claude-home');
const work = path.join(temp, 'work');
for (const dir of [data, home, work, path.join(temp, 'home')]) fs.mkdirSync(dir);

let server = null;
let base = '';
let output = '';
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
  server = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    env: serverEnv({
      HOME: path.join(temp, 'home'), CLAUDE_CONFIG_DIR: home, HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'), SINGLE_USER_ID: 'local', AUTH_USERS: '',
      UPDATE_CHECK_ENABLED: 'false', SETTINGS_SYNC_ENABLED: 'false', TA_WIDGET_DISABLED: '1', TA_MAC_APP_AUTOBUILD: '0', TA_CLAUDE_HOME_UNTOUCHED: '1',
    }, env),
  });
  for (const pipe of [server.stdout, server.stderr]) pipe.on('data', chunk => { output = (output + chunk).slice(-20000); });
  base = `http://127.0.0.1:${await until(() => /Server running at http:\/\/localhost:(\d+)/.exec(output)?.[1], 'the server to start')}`;
}

async function api(method, url, body) {
  const response = await fetch(base + url, { method, headers: { Origin: base, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

async function seed(imapPort) {
  const seeded = {};
  for (const id of ['mail', 'clipboard', 'memories', 'mindmaps', 'prototypes']) await api('PUT', `/api/apps/${id}`, { on: true });
  const one = await api('POST', '/api/tasks', { title: 'Release notes', work_dir: work });
  const two = await api('POST', '/api/tasks', { title: 'Check the header' });
  seeded.task = one.id;
  seeded.other = two.id;
  seeded.session = (await api('POST', `/api/tasks/${one.id}/terminals`, { title: 'Delete' })).terminal_id;
  seeded.second = (await api('POST', `/api/tasks/${one.id}/terminals`, { title: 'Recent' })).terminal_id;
  seeded.chat = (await api('POST', `/api/tasks/${one.id}/terminals`, { title: 'Menu', agent: 'claude', ui: 'chat' })).terminal_id;
  await api('POST', '/api/bookmarks', { title: 'Settings', url: 'echo settings' });
  const day = new Date().toISOString().slice(0, 10);
  seeded.wait = (await api('POST', '/api/attention', { title: 'Check the header', status: 'waiting_user', attention_reason: 'Delete 3 files', due_date: day })).id;
  seeded.review = (await api('POST', '/api/attention', { title: LONG, status: 'review', result: 'Menu', notes: 'Release notes' })).id;
  seeded.working = (await api('POST', '/api/attention', { title: 'Docs', status: 'working', notes: 'Menu' })).id;
  seeded.later = (await api('POST', '/api/attention', { title: 'Release notes', status: 'todo', due_date: day })).id;
  const node = (topic, children = []) => ({ id: crypto.randomUUID().replace(/-/g, '').slice(0, 16), topic, children });
  await api('POST', '/api/mindmaps', { title: 'Menu', data: { nodeData: { id: 'root', topic: 'Docs', children: [node('Delete')] } } });
  const proto = await api('POST', '/api/prototypes', { title: 'Docs', description: 'Menu', device: 'phone' });
  await api('PUT', `/api/prototypes/${proto.id}`, { screens: [{ id: 'home', name: 'Menu', html: '<main>Home</main>' }, { id: 'two', name: 'Release notes', html: '<main>Two</main>' }], css: '', start: 'home', message: 'Delete 3 files' });
  seeded.proto = proto.id;
  await api('POST', '/api/memories', { text: 'Release notes', task: undefined });
  await api('PUT', '/api/mail/enabled', { enabled: true });
  await api('POST', '/api/mail/accounts', { preset: 'custom', address: 'ann@qq.test', password: 'code-ann', host: '127.0.0.1', port: imapPort, security: 'none', label: 'Docs' });
  return seeded;
}

// The translations of the names, as the page's own dictionaries would say them.
const translations = page => page.evaluate(names => names.map(name => [name, window.I18n.t(name)]), LEAKS);

// Every text of the document and every attribute the translation layer reads, without the invisible mark of I18n.keep.
const everything = page => page.evaluate(() => {
  const out = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (!node.parentElement.closest('script,style,iframe')) out.push([node.nodeValue, node.parentElement.outerHTML.slice(0, 200)]);
  for (const element of document.body.querySelectorAll('*')) for (const name of ['title', 'aria-label', 'placeholder', 'alt', 'label']) if (element.hasAttribute(name)) out.push([element.getAttribute(name), element.outerHTML.slice(0, 200)]);
  return out.map(([text, from]) => [text.replace(/\u2063/g, '').trim(), from]).filter(([text]) => text);
});

const clean = text => unmarked(text).trim();

async function noLeaks(page, where) {
  await page.waitForTimeout(250);
  const said = await translations(page);
  const texts = await everything(page);
  for (const [name, translated] of said) {
    assert.notEqual(translated, name, `"${name}" is a sample the dictionaries would translate`);
    const found = texts.find(([text]) => text.includes(translated));
    assert.equal(found && found[0], undefined, `${where}: "${name}" is shown translated by ${found && found[1]}`);
  }
}

// The first visible element of `selector` whose text is `text` (the mark aside), waited for.
async function shows(page, selector, text, where) {
  await page.waitForFunction(([css, wanted]) => [...document.querySelectorAll(css)].some(node => node.textContent.replace(/\u2063/g, '').trim().includes(wanted) && node.getBoundingClientRect().width > 0), [selector, text], WAIT)
    .catch(async () => { throw new Error(`${where}: no visible ${selector} shows "${text}"; found ${JSON.stringify((await page.locator(selector).allTextContents()).map(clean).slice(0, 8))}`); });
}

async function run(browser, seeded, wide) {
  const where = wide ? 'computer' : 'phone';
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 }) });
  await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* a sandboxed frame */ } });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  // The test server keeps the shared clipboard off (it never reads this computer's), so its list is answered here.
  await page.route(`${base}/api/clipboard**`, route => {
    const path_ = new URL(route.request().url()).pathname;
    if (path_ === '/api/clipboard/changes') return;
    const entries = [{ id: 'c1', kind: 'text', text: 'Delete 3 files', truncated: false, mime: 'text/plain', size: 14, created_at: Date.now() - 60000, updated_at: Date.now(), deleted_at: null, source: { kind: 'engine', id: 'inst-docs', name: 'Docs' } }];
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(path_ === '/api/clipboard/devices' ? { devices: [] } : { entries, has_more: false, seq: 1, enabled: true, device: { id: 'x', name: 'Docs', state: 'running', share: true } }) });
  });
  const press = locator => (wide ? locator.click() : locator.tap());
  const settle = async () => { await page.waitForTimeout(500); };
  const look = async name => { await settle(); if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `own-${where}-${name}.png`) }); await noLeaks(page, `${where}, ${name}`); };
  const act = (name, ...args) => page.evaluate(([action, list]) => window.H5UI.actions[action](...list), [name, args]);
  const escape = async () => { await page.keyboard.press('Escape'); await settle(); };

  await page.addInitScript(() => { if (window === window.top && !localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk (a sandboxed frame has no storage)
  await page.goto(`${base}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList && window.H5UI.get().taskList.tasks.length > 1, null, WAIT);
  await settle();

  // The task list and a task's sessions.
  if (!(await page.locator('#h5-tasks').isVisible())) await press(page.locator('#h5-open-tasks'));
  if (await page.locator('#h5-tab-tasks[aria-selected="false"]').count()) await press(page.locator('#h5-tab-tasks'));
  await page.locator('#h5-tasks .h5-task-title').first().waitFor();
  await shows(page, '#h5-tasks .h5-task-title', 'Release notes', `${where} task list`);
  await shows(page, '#h5-tasks .h5-task-title', 'Check the header', `${where} task list`);
  const sessionRow = page.locator(`#h5-tasks .h5-terminal-row[data-session="${seeded.session}"]`);
  if (!(await sessionRow.isVisible())) await press(page.locator('#h5-tasks .h5-task-item', { hasText: 'Release notes' }));
  await shows(page, `#h5-tasks .h5-terminal-row[data-session="${seeded.session}"] .h5-terminal-name`, 'Delete', `${where} session row`);
  await look('tree');

  // The session menu's title (its accessible name).
  await press(sessionRow.locator('.h5-terminal-more'));
  await page.locator('#h5-session-menu-actions, #h5-term-menu-title').first().waitFor();
  const menuTitle = await page.evaluate(() => (document.getElementById('h5-session-menu-actions') ? document.getElementById('h5-session-menu-actions').getAttribute('aria-label') : document.getElementById('h5-term-menu-title').textContent));
  assert.equal(clean(menuTitle), 'Delete', `${where}: the session menu's title`);
  assert.ok((await page.locator('#h5-session-menu-actions, #h5-term-menu-actions').first().textContent()).includes('\u5220\u9664'), `${where}: the menu's own words stay translated`);
  await look('session-menu');
  await escape();

  // A copied selection leaves the page without the marks.
  const copied = await page.evaluate(() => {
    const node = document.body.appendChild(document.createElement('div'));
    node.textContent = window.I18n.keep('Menu');
    const marked = node.textContent;
    window.getSelection().selectAllChildren(node);
    const event = new ClipboardEvent('copy', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true });
    node.dispatchEvent(event);
    window.getSelection().removeAllRanges();
    node.remove();
    return { marked: marked.length, text: event.clipboardData.getData('text/plain') };
  });
  assert.deepEqual(copied, { marked: 'Menu'.length + 2, text: 'Menu' }, `${where}: a copied selection`);

  // Open the session: the header's names, then the Recent list.
  await press(sessionRow.locator('.h5-terminal-main'));
  await page.waitForTimeout(1200);
  await shows(page, '#h5-session-name, #h5-task-name', 'Delete', `${where} header`);
  await look('header');
  if (!(await page.locator('#h5-tasks').isVisible())) await press(page.locator('#h5-open-tasks'));
  const recentTab = page.locator('#h5-tab-recent');
  if (await recentTab.count()) {
    await press(recentTab);
    await shows(page, '#h5-tasks .h5-recent-name', 'Delete', `${where} Recent`);
    await shows(page, '#h5-tasks .h5-recent-task-name', 'Release notes', `${where} Recent`);
    await look('recent');
  }
  if (!wide && (await page.locator('#h5-close-tasks').isVisible())) await press(page.locator('#h5-close-tasks'));
  await settle();

  // The command bar's results.
  await act('openCommandBar');
  const field = page.locator('[role="combobox"], #h5-command input').first();
  await field.waitFor();
  await field.fill('Release');
  await shows(page, '.h5-command-title', 'Release notes', `${where} command bar`);
  await look('command');
  await escape();

  // A notice that quotes names: a task starts to wait for the person.
  await api('PATCH', `/api/attention/${seeded.working}`, { status: 'waiting_user', attention_reason: 'Delete 3 files' });
  await shows(page, '.h5-notice-title', 'Docs', `${where} notice`);
  await shows(page, '.h5-notice-message', 'Delete 3 files', `${where} notice`);
  await look('notice');
  await page.evaluate(() => window.H5UI.dismissNotices(() => true));
  await api('PATCH', `/api/attention/${seeded.working}`, { status: 'working' });

  // T-Attention: the rows, the edit dialog and the search.
  await act('openAttention');
  await page.locator('.h5-attention-title').first().waitFor();
  await shows(page, '.h5-attention-title', 'Check the header', `${where} T-Attention`);
  await shows(page, '.h5-attention-title', LONG, `${where} T-Attention`);
  await shows(page, '.h5-attention-reason', 'Delete 3 files', `${where} T-Attention reason`);
  await look('attention');
  await act('openAttention', { item: `local:${seeded.review}` });
  if (await page.locator('#h5-attention-edit').isVisible().catch(() => false)) {
    await look('attention-edit');
    await escape();
  }
  const searchButton = page.locator('#h5-attention-search');
  if (await searchButton.isVisible()) {
    await press(searchButton);
    await page.locator('#h5-search-field').fill('the');
    await shows(page, '.h5-search-title', LONG, `${where} T-Attention search`);
    await look('attention-search');
    await escape();
  }
  await act('closeAttention');
  await settle();

  // Memories, Clipboard, Mail.
  await act('openMemories');
  await shows(page, '.h5-memory-text', 'Release notes', `${where} Memories`);
  await look('memories');
  await act('closeMemories');
  await act('openClipboard');
  await shows(page, '.h5-clip-text', 'Delete 3 files', `${where} Clipboard`);
  await look('clipboard');
  await act('closeClipboard');
  await act('openMail');
  await shows(page, '.h5-mail-subject', 'Release notes', `${where} Mail`);
  await shows(page, '.h5-mail-sender', 'Docs', `${where} Mail`);
  await look('mail');
  await act('closeMail');

  // Mind maps: the list, the open map's title and a topic.
  await act('openMindmaps');
  await page.locator('.mm-row-title').first().waitFor({ state: 'attached' });
  assert.equal(clean(await page.locator('.mm-row-title').first().textContent()), 'Menu', `${where}: mind map list`);
  // The computer (the second run) opens by itself the map the phone run looked at last and folds the list away, a moment after the list
  // shows: a row that is visible now is not one to click. The phone has no map to open yet and stays on the list.
  if (!wide) {
    await look('maps');
    await press(page.locator('.mm-row', { hasText: 'Menu' }).first());
  }
  await page.locator('.mm-title').waitFor();
  assert.equal(await page.locator('.mm-title').inputValue(), 'Menu', `${where}: the map's title`);
  await shows(page, '.mm-canvas .me-tpc', 'Delete', `${where} mind map topic`);
  await look('map');
  await act('closeMindmaps');

  // Prototypes: the list and the open prototype with its screen names.
  await act('openPrototypes');
  await shows(page, '.MuiListItemText-primary', 'Docs', `${where} prototype list`);
  await look('protos');
  await press(page.locator('.MuiListItemText-primary', { hasText: 'Docs' }).first());
  await page.locator('#h5-proto-title').waitFor();
  await shows(page, '#h5-proto-title', 'Docs', `${where} prototype title`);
  await page.waitForFunction(() => document.body.textContent.replace(/\u2063/g, '').includes('Menu'), null, WAIT);
  await look('proto');
  await act('closePrototypes');

  assert.deepEqual(errors, [], `${where}: page errors`);
  await context.close();
}

// A chat session of the same task. Its conversation is answered here (no Claude runs): a message of the person and of the model, a tool line, the
// to-do list, a waiting message and a question, all worded like the interface.
async function chatView(browser, seeded, wide) {
  const where = `${wide ? 'computer' : 'phone'}, chat`;
  const context = await browser.newContext({ viewport: wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, ...(wide ? {} : { isMobile: true, hasTouch: true }) });
  await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* a sandboxed frame */ } });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const said = (n, role, content) => ({ type: role, uuid: uuid(n), parent_tool_use_id: null, message: { ...(role === 'assistant' ? { id: `m${n}`, type: 'message' } : {}), role, content } });
  const history = [
    said(1, 'user', 'Delete 3 files'),
    said(2, 'assistant', [{ type: 'tool_use', id: 'toolu_1', name: 'mcp__docs__Delete', input: {} }]),
    said(3, 'user', [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }]),
    said(4, 'assistant', [{ type: 'text', text: 'Check the header' }]),
  ];
  const question = { id: 'req-own', kind: 'question', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_q', suggestions: [], input: { questions: [
    { question: 'Check the header', multiSelect: false, options: [{ label: 'Delete', description: 'Release notes' }, { label: 'Settings' }] },
    { question: 'Release notes', multiSelect: false, options: [{ label: 'Recent' }] },
  ] } };
  const snapshot = { ui: 'chat', session_id: 'sess-own', live: true, state: 'waiting', turn_started_at: null, info: { session_id: 'sess-own', model: 'claude-sonnet-5-6', permission_mode: 'default', cwd: work, commands: [], tools: [], mcp_servers: [], models: [] }, pending: [question], queue: [{ id: 'q1', text: 'Menu', images: 0 }], todos: [], tasks: [], usage: null, first_seq: 1, last_seq: 0 };
  await page.route(/\/terminals\/[^/]+\/chat(\/[^?]*)?(\?.*)?$/, route => {
    const last = new URL(route.request().url()).pathname.split('/').pop();
    if (last === 'events') return route.fulfill({ contentType: 'text/event-stream', body: ': open\n\n' });
    if (last === 'history') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ messages: history, next: null }) });
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(last === 'chat' ? snapshot : { ok: true }) });
  });
  const press = locator => (wide ? locator.click() : locator.tap());
  await page.addInitScript(() => { if (window === window.top && !localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk (a sandboxed frame has no storage)
  await page.goto(`${base}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.get().taskList && window.H5UI.get().taskList.tasks.length > 1, null, WAIT);
  await page.waitForTimeout(500);
  const row = page.locator(`#h5-tasks .h5-terminal-row[data-session="${seeded.chat}"]`);
  const shown = page.locator('.h5-chat-question-number').first();
  if (!(await shown.isVisible())) {
    if (!(await page.locator('#h5-tasks').isVisible())) await press(page.locator('#h5-open-tasks'));
    if (await page.locator('#h5-tab-tasks[aria-selected="false"]').count()) await press(page.locator('#h5-tab-tasks'));
    if (!(await row.isVisible())) await press(page.locator('#h5-tasks .h5-task-item', { hasText: 'Release notes' }));
    await press(row.locator('.h5-terminal-main'));
  }
  await shown.waitFor();
  await shows(page, '.h5-chat-bubble', 'Delete 3 files', where);
  await shows(page, '.h5-chat-md', 'Check the header', where);
  await shows(page, '.h5-chat-tool, .h5-chat-fold', 'docs: Delete', where);
  await shows(page, '.h5-chat-queued', 'Menu', where);
  await shows(page, '.h5-chat-option', 'Delete', where);
  await shows(page, '.h5-chat-option', 'Settings', where);
  await shows(page, '.h5-chat-questions', 'Release notes', where);
  assert.equal(clean(await page.locator('.h5-chat-questions [role="radiogroup"]').first().getAttribute('aria-label')), 'Check the header', `${where}: the question's label`);
  // The interface's own words beside them are translated.
  assert.equal(clean(await page.locator('.h5-chat-submit').textContent()), await page.evaluate(() => window.I18n.t('Submit')), `${where}: Submit`);
  assert.ok((await page.locator('.h5-chat-missing').textContent()).includes('\u8bf7\u56de\u7b54'), `${where}: what is missing`);
  await page.waitForTimeout(500);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `own-${wide ? 'computer' : 'phone'}-chat.png`) });
  await noLeaks(page, where);
  assert.deepEqual(errors, [], `${where}: page errors`);
  await context.close();
}

(async () => {
  const imap = createFakeImap({ users: { 'ann@qq.test': { password: 'code-ann', folders: [
    { path: 'INBOX', messages: [{ raw: buildMessage({ from: 'Docs <docs@x.test>', to: 'ann@qq.test', subject: 'Release notes', text: 'Delete 3 files', date: 'Mon, 07 Dec 2026 09:00:00 +0000' }), date: 'Mon, 07 Dec 2026 09:00:00 +0000', flags: [] }] },
    { path: 'Archive', specialUse: '\\Archive', messages: [] },
  ] } } });
  const browser = await chromium.launch();
  try {
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    const { port } = await imap.listen();
    await startServer();
    const seeded = await seed(port);
    await run(browser, seeded, false);
    await run(browser, seeded, true);
    await chatView(browser, seeded, false);
    await chatView(browser, seeded, true);
    console.log('PASS: the person\'s own words stay as written in the Chinese interface');
  } finally {
    await browser.close();
    if (server) { try { process.kill(-server.pid, 'SIGKILL'); } catch { /* gone */ } }
    await imap.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); console.error(output.slice(-3000)); process.exitCode = 1; });
