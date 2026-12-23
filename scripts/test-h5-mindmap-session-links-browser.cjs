// Mind map topics bound to agent sessions, end to end (docs/design/mind-map-session-links.md): the real server of this checkout with temporary data and
// agent homes, Claude chat sessions on the scripted stand-in in the place of the Agent SDK (the preload of scripts/claude-chat-real-check.js; Claude is
// never started), and the real page on a computer (1440x900) and on a phone (390x844 and 360 wide, touch, also in Chinese). Bind through the dialog, the
// mark and its states, send one subtopic and all of them, a busy session, a send that fails, undo, unbind, a subtopic with its own session.
// MINDMAP_SHOTS=<dir> saves pictures.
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
const SHOTS = process.env.MINDMAP_SHOTS || '';
const WAIT = { timeout: 20_000 };
const LIMIT_MS = 240_000;

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-map-session-'));
const work = path.join(temp, 'work');
const data = path.join(temp, 'data');
const home = path.join(temp, 'claude-home');
for (const dir of [work, data, home, path.join(temp, 'home')]) fs.mkdirSync(dir);

let server = null;
let base = '';
let output = '';
let task = null;
const messages = [];
const errors = [];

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
const sendByApi = (id, text) => api('POST', `${chatUrl(id)}/messages`, { id: crypto.randomUUID(), text }, 202);
const idle = id => until(async () => { const now = await snapshot(id); return now.state === 'idle' && !now.queue.length; }, 'the idle session', 40_000);
// What the stand-in was given, asked over the IPC channel of the preload.
async function received() {
  const count = messages.length;
  server.send({ type: 'record' });
  const record = await until(() => messages.slice(count).find(message => message.type === 'record'), 'the record');
  return record.queries.flatMap(query => query.received).map(content => (typeof content === 'string' ? content : content.map(block => block.text || '').join('')));
}
const fromMap = async () => (await received()).filter(text => text.startsWith('[From the mind map'));
const origin = bound => `[From the mind map "Release plan", topic "${bound}"]\n`;

const topic = (id, text, extra = {}, children = []) => ({ id, topic: text, children, ...extra });
const doc = () => ({ nodeData: topic('root', 'Release plan', {}, [
  topic('w', 'Ship the release', {}, [
    topic('s1', 'Write the release note', { note: 'Say what changed.' }),
    topic('s2', 'Tag the version'),
    topic('s3', 'Announce it'),
    topic('d', 'Docs', {}, [topic('d1', 'API page')]),
  ]),
  topic('x', 'Unrelated'),
]), arrows: [], summaries: [], direction: 1 });
let map = null;
const stored = async () => {
  const found = {};
  const visit = node => { found[node.id] = node; node.children?.forEach(visit); };
  visit((await api('GET', `/api/mindmaps/${map}`)).data.nodeData);
  return found;
};
const sentIds = async () => Object.values(await stored()).filter(node => node.sent).map(node => node.id).sort();
const sentAre = ids => until(async () => JSON.stringify(await sentIds()) === JSON.stringify([...ids].sort()), `sent marks ${ids}`);

async function openPage(browser, { phone = false, zh = false } = {}) {
  const context = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1 }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1 });
  if (zh) await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openMindmaps);
  await openMap(page);
  return { context, page };
}
async function openMap(page) {
  await page.evaluate(() => window.H5UI.actions.openMindmaps());
  const row = page.locator(`.mm-row[data-id="${map}"] .mm-row-open`);
  const canvas = page.locator('.mm-canvas .me-tpc').first();
  // A view that remembers a map draws the list first and opens that map when the service answered.
  await until(async () => {
    if (await canvas.isVisible()) return true;
    if (await row.isVisible()) await row.click({ timeout: 1000 }).catch(() => {});
    return false;
  }, 'the open map');
  await settled(page);
}
const shot = async (page, name) => {
  if (!SHOTS) return;
  await settled(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, name) });
};
const node = (page, id) => page.locator(`.mm-canvas .me-tpc[data-nodeid="me${id}"]`);
const mark = (page, id) => node(page, id).locator('.mm-session');
const markIs = (page, id, word) => page.waitForFunction(([id, word]) => {
  const el = document.querySelector(`.mm-canvas .me-tpc[data-nodeid="me${id}"] .mm-session`);
  return el && el.textContent.replace(/[\u2733\uFE0E]/g, '').trim() === word;
}, [id, word], { timeout: 30_000 });
const menu = async (page, id) => { await node(page, id).click({ button: 'right', position: { x: 8, y: 8 } }); await page.locator('#mm-topic-note').waitFor(); };
const entries = page => page.evaluate(() => [...document.querySelectorAll('.mm-menu-item[id^="mm-session"]')].map(el => el.id.slice(11)));
const closed = page => page.locator('.mm-dialog-wrap').waitFor({ state: 'detached' });
const escape = async page => { await page.keyboard.press('Escape'); await closed(page); };
const notice = (page, text) => page.locator('.h5-notice', { hasText: text });
async function openSend(page, id, entry = 'mm-session-send') {
  await menu(page, id);
  await page.locator(`#${entry}`).click();
  await page.locator('#mm-send-text').waitFor();
}
const stateLine = (page, text) => page.waitForFunction(text => (document.getElementById('mm-send-state')?.textContent || '').includes(text), text, { timeout: 30_000 });
async function bind(page, id, search) {
  await menu(page, id);
  await page.locator('#mm-session-bind').click();
  await page.locator('.mm-session-pick').first().waitFor();
  await page.locator('#mm-session-search').fill(search);
  await until(async () => (await page.locator('.mm-session-pick').count()) === 1, 'one session found');
  await page.locator('#mm-session-search').press('Enter');
  await closed(page);
}

async function computer(browser, release, docs) {
  const { context, page } = await openPage(browser);
  await menu(page, 'x');
  assert.deepEqual(await entries(page), ['bind'], 'no bound ancestor: only binding');
  await escape(page);

  // Bind through the dialog: search, Enter.
  await menu(page, 'w');
  await page.locator('#mm-session-bind').click();
  await until(async () => (await page.locator('.mm-session-pick').count()) === 2, 'both sessions');
  await shot(page, 'computer-bind.png');
  await escape(page);
  await bind(page, 'w', 'release ag');
  await markIs(page, 'w', '');
  await until(async () => (await stored()).w.session?.terminal === release, 'the stored binding');
  const ref = (await stored()).w.session;
  assert.deepEqual([ref.task, ref.terminal, typeof ref.instance], [task, release, 'string']);
  assert.equal(await mark(page, 'w').getAttribute('aria-label'), 'Session: Release agent, Idle');
  await menu(page, 'w');
  assert.deepEqual(await entries(page), ['info', 'open', 'subtopics', 'send', 'bind', 'unbind']);
  // With a pointer the menu of a bound topic is short: the session's name and state on one line, then one line per entry.
  const dense = await page.evaluate(() => {
    const box = document.querySelector('.mm-popmenu').getBoundingClientRect();
    const name = document.querySelector('#mm-session-info .mm-menu-label').getBoundingClientRect();
    const state = document.querySelector('#mm-session-info .mm-menu-hint').getBoundingClientRect();
    return { height: box.height, top: box.top, bottom: box.bottom, rows: [...document.querySelectorAll('.mm-popmenu .mm-menu-item')].map(n => n.getBoundingClientRect().height),
      oneLine: Math.abs(name.top - state.top) < 2 && state.left >= name.right, title: document.querySelector('#mm-session-info').title };
  });
  assert.ok(dense.height <= 470 && dense.top >= 0 && dense.bottom <= 900, `the menu of a bound topic: ${JSON.stringify(dense)}`);
  assert.ok(dense.rows.every(height => height === 28), `28px rows: ${dense.rows}`);
  assert.ok(dense.oneLine, `the session's name and state are on one line: ${JSON.stringify(dense)}`);
  assert.equal(dense.title, 'Release agent\nIdle');
  await shot(page, 'computer-menu.png');
  await escape(page);
  await mark(page, 'w').click();
  await page.locator('#mm-session-open').waitFor();
  await escape(page);

  // One subtopic: prefill, state line, one message with the origin line, the sent mark, Open.
  await openSend(page, 's1');
  assert.equal(await page.locator('#mm-send-text').inputValue(), 'Write the release note\n\nSay what changed.');
  assert.equal(await page.locator('#mm-send-subtopics').count(), 0);
  await stateLine(page, 'idle');
  await shot(page, 'computer-send.png');
  await page.locator('#mm-send-go').click();
  await closed(page);
  await notice(page, 'Sent to').waitFor();
  await shot(page, 'computer-capsule-sent.png');
  await sentAre(['s1']);
  await node(page, 's1').locator('.mm-sent').waitFor();
  await idle(release);
  assert.deepEqual(await fromMap(), [`${origin('Ship the release')}Write the release note\n\nSay what changed.`]);
  await menu(page, 's1');
  assert.ok((await entries(page)).includes('clear'), 'the mark can be cleared');
  await escape(page);
  await notice(page, 'Sent to').getByRole('button', { name: 'Open', exact: true }).click();
  await page.locator('#h5-terminal .h5-chat-root').waitFor();
  await page.locator('#h5-terminal', { hasText: 'Say what changed.' }).waitFor();
  await openMap(page);

  // "Send subtopics" leaves out the sent one; one undo step takes its marks back.
  await openSend(page, 'w', 'mm-session-subtopics');
  const outline = 'Ship the release\n\n- Tag the version\n- Announce it\n- Docs\n  - API page';
  assert.equal(await page.locator('#mm-send-text').inputValue(), outline);
  await page.locator('#mm-send-go').click();
  await closed(page);
  await sentAre(['s1', 's2', 's3', 'd', 'd1']);
  await shot(page, 'computer-sent-marks.png');
  await idle(release);
  assert.equal((await fromMap()).length, 2);
  assert.equal((await fromMap())[1], origin('Ship the release') + outline);
  await node(page, 'x').click({ position: { x: 8, y: 8 } });
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+z`);
  await sentAre(['s1']);

  // A working session: the message waits, then goes.
  await sendByApi(release, 'Write the numbers from one to a hundred.');
  await markIs(page, 'w', 'Working');
  await shot(page, 'computer-mark-working.png');
  await openSend(page, 's2');
  await stateLine(page, 'working');
  await page.locator('#mm-send-go').click();
  await closed(page);
  await notice(page, 'Waiting for the session to be free').waitFor();
  await shot(page, 'computer-capsule-waiting.png');
  await sentAre(['s1', 's2']);
  assert.equal((await fromMap()).length, 2, 'not sent while it works');
  await until(async () => (await fromMap()).length === 3, 'sent when free', 40_000);
  await notice(page, 'Sent to').first().waitFor();
  await idle(release);

  // It asks the person: nothing is sent.
  await sendByApi(release, 'Use AskUserQuestion now.');
  await markIs(page, 'w', 'Needs you');
  await shot(page, 'computer-mark-needs-you.png');
  await openSend(page, 's3');
  await stateLine(page, 'answer there first');
  assert.equal(await page.locator('#mm-send-go').isDisabled(), true);
  await shot(page, 'computer-send-needs-you.png');
  await escape(page);
  await api('POST', `${chatUrl(release)}/interrupt`, {});
  await idle(release);
  await markIs(page, 'w', '');

  // A subtopic with its own session wins for its subtree; a send that fails takes its marks back and says why.
  await bind(page, 'd', 'docs ag');
  await markIs(page, 'd', '');
  await menu(page, 'd1');
  assert.match(await page.locator('#mm-session-send').textContent(), /Docs agent/);
  await escape(page);
  await sendByApi(docs, 'Write the numbers from one to a hundred.');
  await markIs(page, 'd', 'Working');
  await openSend(page, 'd1');
  await page.locator('#mm-send-go').click();
  await closed(page);
  await sentAre(['s1', 's2', 'd1']);
  await api('POST', `/api/tasks/${task}/terminal/control`, { action: 'delete', terminal_id: docs });
  await notice(page, 'Not sent').waitFor({ timeout: 40_000 });
  await shot(page, 'computer-notice-failed.png');
  await sentAre(['s1', 's2']);
  await markIs(page, 'd', 'Session not found');
  await menu(page, 'd');
  assert.deepEqual(await entries(page), ['info', 'bind', 'unbind']);
  await shot(page, 'computer-menu-missing.png');
  await page.locator('#mm-session-unbind').click();
  await until(async () => !(await stored()).d.session, 'unbound');
  assert.equal(await mark(page, 'd').count(), 0);
  await menu(page, 'd1');
  assert.match(await page.locator('#mm-session-send').textContent(), /Release agent/);
  await escape(page);
  await context.close();
}

// The pictures of the states: a bound topic of each kind beside sent ones.
async function states(browser, release) {
  const current = await api('GET', `/api/mindmaps/${map}`);
  const ref = (await stored()).w.session;
  const value = current.data;
  value.nodeData.children.push(topic('g', 'Old session', { session: { ...ref, terminal: 'gone-session' } }), topic('o', 'On another computer', { session: { ...ref, instance: 'engine-elsewhere' } }));
  await api('PUT', `/api/mindmaps/${map}`, { revision: current.revision, data: value, features: ['task', 'session'] });
  await sendByApi(release, 'hello');
  await idle(release);
}

async function phone(browser, { zh }) {
  const lang = zh ? 'zh' : 'en';
  const { context, page } = await openPage(browser, { phone: true, zh });
  await markIs(page, 'g', zh ? '\u627e\u4e0d\u5230\u4f1a\u8bdd' : 'Session not found');
  await shot(page, `phone-marks-${lang}.png`);
  await mark(page, 'w').tap();
  await page.locator('.mm-sheet #mm-session-open').waitFor();
  await shot(page, `phone-sheet-${lang}.png`);
  await page.locator('#mm-session-send').tap();
  await page.locator('#mm-send-text').waitFor();
  await page.locator('#mm-send-state').filter({ hasText: /\S/ }).waitFor();
  await page.locator('#mm-send-text').tap();
  // With the keyboard up the window is about half as tall: the text field and Send stay on screen, at both widths.
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 470 });
    // The page takes the new height a moment after the window does.
    await page.waitForFunction(() => document.getElementById('mm-send-go').getBoundingClientRect().bottom <= window.innerHeight, null, WAIT);
    await settled(page);
    for (const id of ['mm-send-text', 'mm-send-go']) {
      const box = await page.locator(`#${id}`).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 470, `${lang} ${width}: ${id} on screen ${JSON.stringify(box)}`);
    }
    assert.ok((await page.locator('.mm-dialog').boundingBox()).x >= 15, 'the 16px margin');
    await shot(page, `phone-send-keyboard-${width}-${lang}.png`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  if (!zh) {
    const before = (await fromMap()).length;
    await page.locator('#mm-send-go').tap();
    await closed(page);
    await notice(page, 'Sent to').waitFor();
    await shot(page, 'phone-capsule-sent.png');
    await until(async () => (await fromMap()).length === before + 1, 'sent from the phone');
  }
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let browser = null;
  const limit = setTimeout(() => { console.error('the run took too long'); void stopServer().finally(() => process.exit(1)); }, LIMIT_MS);
  try {
    await startServer();
    task = (await api('POST', '/api/tasks', { title: 'Work items', work_dir: work })).id;
    const make = async title => (await api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat', title }, 201)).terminal_id;
    const release = await make('Release agent');
    const docs = await make('Docs agent');
    for (const id of [release, docs]) { await sendByApi(id, 'hello'); await idle(id); }
    map = (await api('POST', '/api/mindmaps', { title: 'Release plan', data: doc() })).id;
    browser = await chromium.launch();
    await computer(browser, release, docs);
    await states(browser, release);
    await phone(browser, { zh: false });
    await phone(browser, { zh: true }); // last: the chosen language is kept by the server for every page
    assert.deepEqual(errors, []);
    console.log('mind map session link browser checks passed');
  } catch (error) {
    if (SHOTS && browser) for (const context of browser.contexts()) for (const page of context.pages()) await page.screenshot({ path: path.join(SHOTS, 'failed.png') }).catch(() => {});
    console.error(output.split('\n').filter(line => /Error|mind/i.test(line)).slice(-10).join('\n'));
    throw error;
  } finally {
    clearTimeout(limit);
    await browser?.close();
    await stopServer();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
