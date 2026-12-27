// The assignees of T-Attention, end to end (docs/design/attention-assignees.md): the real server of this checkout with temporary data and agent homes,
// Claude chat sessions on the scripted stand-in in the place of the Agent SDK (the preload of scripts/claude-chat-real-check.js; Claude is never
// started), and the real page on a computer (1440x900, mouse) and on a phone (390x844, touch). Add an assignee in the dialog, open the box, pick a tag,
// send, the capsule and the new task's row, file a command under another task and make it a new task again, take back a waiting one, remove an assignee
// and undo, hold to speak (the page's own recorder where voice input is not set up; then a stand-in for `window.VoiceInput`, since a headless browser has
// no speech service: the gesture, the listening box, slide away, nothing heard and the send are the page's own). ASSIGNEE_SHOTS=<dir> saves pictures.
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
const SHOTS = process.env.ASSIGNEE_SHOTS || '';
const WAIT = { timeout: 20_000 };
const LIMIT_MS = 240_000;
const BUSY = 'Write the numbers from one to a hundred.';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-assignees-'));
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
const sendByApi = (id, text) => api('POST', `${chatUrl(id)}/messages`, { id: crypto.randomUUID(), text }, 202);
const idle = id => until(async () => { const now = await api('GET', chatUrl(id)); return now.state === 'idle' && !now.queue.length; }, 'the idle session', 40_000);
async function received() {
  const count = messages.length;
  server.send({ type: 'record' });
  const record = await until(() => messages.slice(count).find(message => message.type === 'record'), 'the record');
  return record.queries.flatMap(query => query.received).map(content => (typeof content === 'string' ? content : content.map(block => block.text || '').join('')));
}
const items = async () => (await api('GET', '/api/attention?include_done=1')).items;
const itemTitled = title => until(async () => (await items()).find(item => item.title === title), `the task "${title}"`);
// A finished turn leaves its session's task in review: closed, so an assignee has nothing under Needs you.
const settle = async () => { for (const item of await items()) if (item.status === 'review') await api('PATCH', `/api/attention/${item.id}`, { status: 'done' }); };
const assignees = async () => (await api('GET', '/api/attention/assignees')).assignees;

async function openPage(browser, { phone = false, stub = false, zh = false } = {}) {
  const context = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: SHOTS ? 3 : 1, permissions: ['microphone'] }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: SHOTS ? 2 : 1, permissions: ['microphone'] });
  if (zh) await context.addInitScript(() => { try { localStorage.setItem('ta-lang', 'zh'); } catch { /* not the page origin */ } });
  const page = await context.newPage();
  page.setDefaultTimeout(WAIT.timeout);
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
  await page.goto(`${base}/h5`);
  await page.waitForFunction(() => window.H5UI && window.H5UI.actions.openAttention && window.VoiceInput);
  if (stub) {
    // The speech service's stand-in: what it "heard" is window.__said; a start and a cancel are counted.
    await page.evaluate(() => {
      window.__voice = { starts: 0, cancels: 0, primes: 0 };
      window.__said = '';
      window.VoiceInput.attach = ({ textarea, button }) => {
        let state = 'idle';
        return {
          get state() { return state; }, get enabled() { return true; }, prime() { window.__voice.primes += 1; }, unprime() {},
          start() { state = 'listening'; window.__voice.starts += 1; button.dispatchEvent(new CustomEvent('voice-live')); return Promise.resolve(); },
          finish() { textarea.value = window.__said; state = 'idle'; return Promise.resolve(true); },
          cancel() { window.__voice.cancels += 1; state = 'idle'; },
          stop() { state = 'idle'; },
        };
      };
    });
  }
  await page.evaluate(() => window.H5UI.actions.openAttention());
  await page.locator('#h5-attention-assignees').waitFor();
  await settled(page);
  return { context, page };
}
const shot = async (page, name) => {
  if (!SHOTS) return;
  await settled(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS, name) });
};
const tile = (page, name) => page.locator('.h5-assignee', { has: page.locator(`[translate="no"]:text-is("${name}")`) });
const look = (page, name, value) => page.waitForFunction(([name, value]) => [...document.querySelectorAll('.h5-assignee')].some(el => el.querySelector('[translate="no"]').textContent === name && el.dataset.look === value), [name, value], { timeout: 30_000 });
const capsule = (page, text) => page.locator('.h5-notice-capsule', { hasText: text });
const action = (page, name) => page.locator(`.h5-notice-capsule [data-action="${name}"]`);
const row = (page, title) => page.locator('.h5-attention-row', { hasText: title });

// The two-line capsule: even room above and below, the icon on the first line, the second line one line.
async function twoLines(page) {
  const got = await page.locator('.h5-notice-capsule').evaluate(node => {
    const rect = selector => node.querySelector(selector).getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const first = rect('.h5-notice-message'); const second = rect('.h5-notice-detail'); const icon = rect('svg');
    return { top: first.top - box.top, bottom: box.bottom - second.bottom, icon: (icon.top + icon.bottom) / 2 - (first.top + first.bottom) / 2, second: second.height, sides: box.left >= 0 && box.right <= window.innerWidth };
  });
  assert.ok(got.top >= 8 && Math.abs(got.top - got.bottom) <= 2 && Math.abs(got.icon) <= 2 && got.second < 26 && got.sides, JSON.stringify(got));
}
const inside = (page, selector) => page.locator(selector).evaluate(node => [node, ...node.querySelectorAll('button, p, h2, label, .h5-notice-message')].every(el => { const box = el.getBoundingClientRect(); return !box.width || (box.left >= -0.5 && box.right <= window.innerWidth + 0.5); }));

// The same parts in Chinese (last: the language is kept by the server for every page). The texts are escapes: Chinese lives in the dictionaries.
async function chinese(browser, sessions, { phone }) {
  for (const id of Object.values(sessions)) await idle(id);
  await settle();
  const size = phone ? 'phone' : 'computer';
  const { context, page } = await openPage(browser, { phone, stub: true, zh: true });
  const press = locator => (phone ? locator.tap() : locator.click());
  await tile(page, 'TAG').waitFor();
  await press(page.locator('#h5-assignee-add'));
  await page.locator('#h5-assignee-dialog', { hasText: '\u8d1f\u8d23\u4eba' }).waitFor();
  await press(page.locator('#h5-assignee-save'));
  await shot(page, `zh-${size}-add-dialog.png`);
  assert.ok(await inside(page, '#h5-assignee-dialog'));
  await page.keyboard.press('Escape');
  await page.locator('#h5-assignee-dialog').waitFor({ state: 'detached' });

  const command = `\u628a\u804a\u5929\u7684\u5b57\u53f7\u6539\u5927\u4e00\u70b9 ${size}`;
  await press(tile(page, 'TAG'));
  await page.locator('#h5-assignee-title').waitFor();
  await page.locator('#h5-assignee-text').fill(command);
  await shot(page, `zh-${size}-command-box.png`);
  assert.ok(await inside(page, phone ? '#h5-assignee-sheet' : '#h5-assignee-popover'));
  await press(page.locator('#h5-assignee-send'));
  await capsule(page, '\u65b0\u4efb\u52a1').waitFor();
  await shot(page, `zh-${size}-capsule-new.png`);
  assert.ok(await inside(page, '.h5-notice-capsule'));
  const made = await itemTitled(command);
  await idle(sessions.tagent);
  await page.evaluate(() => window.H5UI.clearNotices());

  await press(tile(page, 'TAG'));
  await press(page.locator('#h5-assignee-to'));
  await press(page.locator(`#h5-assignee-to-menu [data-to="${made.id}"]`));
  await page.locator('#h5-assignee-text').fill('\u884c\u8ddd\u4e5f\u8c03\u4e00\u4e0b');
  await press(page.locator('#h5-assignee-send'));
  await capsule(page, command).waitFor();
  await shot(page, `zh-${size}-capsule-added.png`);
  assert.ok(await inside(page, '.h5-notice-capsule'));
  await idle(sessions.tagent);
  await page.evaluate(() => window.H5UI.clearNotices());

  // The listening box, then the two-line capsule of a spoken command with a long text.
  await page.evaluate(() => { window.__said = '\u68c0\u67e5\u4e00\u4e0b\u53d1\u5e03\u8bf4\u660e\uff0c\u7136\u540e\u628a\u7248\u672c\u53f7\u548c\u66f4\u65b0\u65e5\u5fd7\u90fd\u6838\u5bf9\u4e00\u904d\uff0c\u6700\u540e\u544a\u8bc9\u6211\u7ed3\u679c\uff0c\u522b\u5fd8\u4e86\u624b\u673a\u4e0a\u7684\u663e\u793a'; });
  const box = await tile(page, 'TAG').boundingBox();
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = phone ? await context.newCDPSession(page) : null;
  if (phone) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  else { await page.mouse.move(at.x, at.y); await page.mouse.down(); }
  await page.locator('#h5-assignee-listening', { hasText: 'TAGENT' }).waitFor();
  await shot(page, `zh-${size}-listening.png`);
  assert.ok(await inside(page, '#h5-assignee-listening'));
  if (phone) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  else await page.mouse.up();
  await page.locator('.h5-notice-capsule .h5-notice-detail').waitFor();
  await shot(page, `zh-${size}-capsule-voice.png`);
  await twoLines(page);
  await idle(sessions.tagent);
  await page.evaluate(() => window.H5UI.clearNotices());
  await shot(page, `zh-${size}-column.png`);
  await context.close();
}

async function computer(browser, sessions) {
  const { context, page } = await openPage(browser);
  // Only the Add button at first; the dialog.
  assert.equal(await page.locator('.h5-assignee').count(), 0);
  assert.equal(await page.locator('#h5-assignee-add').getAttribute('aria-label'), 'Add an assignee');
  await page.locator('#h5-assignee-add').click();
  await page.locator('#h5-assignee-dialog').waitFor();
  await page.locator('#h5-assignee-save').click();
  await page.locator('#h5-assignee-dialog', { hasText: 'Enter a name' }).waitFor();
  await page.locator('#h5-assignee-name').fill('TAGENT');
  assert.equal(await page.locator('#h5-assignee-dialog .Mui-error').count(), 0, 'typing clears the message');
  assert.equal(await page.locator('#h5-assignee-short').inputValue(), 'TAG', 'the short label follows the name');
  await page.locator('#h5-assignee-session-field').click();
  await page.locator('[role="option"]', { hasText: 'TAGENT agent' }).click();
  for (const tag of ['phone', 'release']) {
    await page.locator('#h5-assignee-tag-field').fill(tag);
    await page.locator('#h5-assignee-tag-field').press('Enter');
  }
  await shot(page, 'computer-add-dialog.png');
  await page.locator('#h5-assignee-save').click();
  await page.locator('#h5-assignee-dialog').waitFor({ state: 'detached' });
  await tile(page, 'TAG').waitFor();
  const [saved] = await assignees();
  assert.deepEqual([saved.name, saved.short, saved.tags, saved.session.terminal], ['TAGENT', 'TAG', ['phone', 'release'], sessions.tagent]);
  // Two more, to see three states.
  await api('POST', '/api/attention/assignees', { name: 'VPN', session: { ...saved.session, terminal: sessions.vpn }, tags: [] }, 201);
  await api('POST', '/api/attention/assignees', { name: 'Docs', session: { ...saved.session, terminal: sessions.docs }, tags: [] }, 201);
  await tile(page, 'DOC').waitFor();
  await look(page, 'TAG', 'open');
  assert.match(await tile(page, 'TAG').getAttribute('aria-label'), /^TAGENT: session open\. Click to write, hold to speak$/);
  assert.equal(await tile(page, 'TAG').getAttribute('title'), await tile(page, 'TAG').getAttribute('aria-label'));
  const size = await tile(page, 'TAG').boundingBox();
  assert.deepEqual([Math.round(size.width), Math.round(size.height)], [48, 44]);

  // Click: the popover; a tag; Enter sends; Shift+Enter makes a line.
  await tile(page, 'TAG').click();
  await page.locator('#h5-assignee-popover').waitFor();
  assert.equal(await page.locator('#h5-assignee-title').textContent(), 'Send to TAGENT');
  assert.equal(await page.locator('#h5-assignee-send').isDisabled(), true);
  await page.locator('.h5-assignee-tag', { hasText: 'release' }).click();
  await page.locator('.h5-assignee-tag', { hasText: 'phone' }).click();
  assert.equal(await page.locator('.h5-assignee-tag[aria-pressed="true"]').count(), 1, 'one tag at a time');
  const text = page.locator('#h5-assignee-text');
  await text.fill('Make the chat text larger');
  await text.press('Shift+Enter');
  await text.pressSequentially('on the phone');
  await shot(page, 'computer-command-box.png');
  await page.keyboard.press('Escape');
  await page.locator('#h5-assignee-popover').waitFor({ state: 'detached' });
  await tile(page, 'TAG').click();
  assert.equal(await text.inputValue(), 'Make the chat text larger\non the phone', 'the draft is kept');
  await text.press('Enter');
  await page.locator('#h5-assignee-popover').waitFor({ state: 'detached' });
  await capsule(page, 'Sent to TAGENT \u00b7 new task').waitFor();
  await shot(page, 'computer-capsule-sent.png');
  assert.equal(await action(page, 'Undo').count(), 0, 'no Undo once the session has it');
  const first = await itemTitled('Make the chat text larger');
  assert.equal(first.context.command.tag, 'phone');
  await until(async () => (await items()).find(item => item.id === first.id).context.command.sent_at, 'sent_at');
  assert.ok((await received()).some(entry => entry.includes('tag "phone"') && entry.includes(`#${first.id}`)));
  await row(page, 'Make the chat text larger').locator('.h5-attention-assignee', { hasText: 'TAGENT' }).waitFor();
  await idle(sessions.tagent);
  await settle();
  await look(page, 'TAG', 'open');

  // The digit keys open a box.
  await page.locator('#h5-attention-title').click();
  await page.keyboard.press('2');
  await page.locator('#h5-assignee-title', { hasText: 'Send to VPN' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#h5-assignee-popover').waitFor({ state: 'detached' });

  // A busy session: it waits, the row says so, File under, Make it a new task, Undo.
  await sendByApi(sessions.tagent, BUSY);
  await look(page, 'TAG', 'run');
  await tile(page, 'TAG').click();
  await text.fill('Also the line height');
  await text.press('Enter');
  await capsule(page, 'Waiting for TAGENT to be free \u00b7 new task').waitFor();
  await action(page, 'File under\u2026').waitFor();
  await action(page, 'Undo').waitFor();
  await row(page, 'Also the line height').locator('.h5-attention-not-sent', { hasText: 'Not sent yet' }).waitFor();
  assert.equal(await page.locator('.h5-attention-send-now').count(), 0, 'no Send now while this page waits');
  await shot(page, 'computer-capsule-waiting.png');
  await action(page, 'File under\u2026').click();
  await page.locator(`#h5-assignee-file [data-to="${first.id}"]`).click();
  await capsule(page, 'added to \u201cMake the chat text larger\u201d').waitFor();
  await row(page, 'Make the chat text larger').locator('.h5-attention-joined', { hasText: '+1' }).waitFor();
  await shot(page, 'computer-capsule-filed.png');
  await until(async () => !(await items()).some(item => item.title === 'Also the line height'), 'the joined task is gone');
  await action(page, 'Make it a new task').click();
  await capsule(page, '\u00b7 new task').waitFor();
  await itemTitled('Also the line height');
  await action(page, 'Undo').click();
  await capsule(page, 'taken back').waitFor();
  await until(async () => !(await items()).some(item => item.title === 'Also the line height'), 'the command is taken back');
  await idle(sessions.tagent);
  assert.ok(!(await received()).some(entry => entry.includes('Also the line height')), 'nothing was sent');

  // File under in the box: an instruction on the task.
  await tile(page, 'TAG').click();
  await page.locator('#h5-assignee-to').click();
  await page.locator(`#h5-assignee-to-menu [data-to="${first.id}"]`).click();
  await text.fill('Use 14px');
  await text.press('Enter');
  await capsule(page, 'Sent to TAGENT \u00b7 added to').waitFor();
  assert.equal((await items()).filter(item => item.title === 'Use 14px').length, 0);
  await idle(sessions.tagent);

  // Three states, one of them asking.
  await settle();
  await sendByApi(sessions.vpn, 'Use AskUserQuestion now.');
  await look(page, 'VPN', 'need');
  await sendByApi(sessions.docs, BUSY);
  await look(page, 'DOC', 'run');
  await page.locator('.h5-notice-event').first().waitFor().catch(() => {});
  await page.evaluate(() => window.H5UI.clearNotices());
  await shot(page, 'computer-column.png');
  await api('POST', `${chatUrl(sessions.vpn)}/interrupt`, {});
  await idle(sessions.vpn);
  await idle(sessions.docs);

  // Order and Remove with Undo.
  await tile(page, 'VPN').click();
  await page.locator('#h5-assignee-more').click();
  await page.locator('#h5-assignee-more-menu [data-action="up"]').click();
  await until(async () => (await assignees())[0].name === 'VPN', 'moved up');
  await page.keyboard.press('Escape');
  await page.locator('#h5-assignee-popover').waitFor({ state: 'detached' });
  const before = (await assignees()).map(entry => entry.id);
  await tile(page, 'DOC').click();
  await page.locator('#h5-assignee-more').click();
  await page.locator('#h5-assignee-more-menu [data-action="remove"]').click();
  await tile(page, 'DOC').waitFor({ state: 'detached' });
  await capsule(page, 'Assignee removed: Docs').waitFor();
  await action(page, 'Undo').click();
  await tile(page, 'DOC').waitFor();
  assert.deepEqual((await assignees()).map(entry => entry.id), before, 'the same assignee is back');
  await tile(page, 'DOC').click();
  await page.locator('#h5-assignee-more').click();
  await page.locator('#h5-assignee-more-menu [data-action="remove"]').click();
  await until(async () => (await assignees()).length === 2, 'removed after the Undo time', 20_000);

  // Edit: a taken name is said under its field.
  await tile(page, 'VPN').click();
  await page.locator('#h5-assignee-more').click();
  await page.locator('#h5-assignee-more-menu [data-action="edit"]').click();
  await page.locator('#h5-assignee-name').fill('tagent');
  await page.locator('#h5-assignee-save').click();
  await page.locator('#h5-assignee-dialog .MuiFormHelperText-root.Mui-error').waitFor();
  await page.locator('#h5-assignee-dialog button', { hasText: 'Cancel' }).click();
  await page.locator('#h5-assignee-dialog').waitFor({ state: 'detached' });

  // The page's own recorder, with voice input not set up: a capsule says why, and nothing is sent.
  const count = (await items()).length;
  const box = await tile(page, 'TAG').boundingBox();
  await page.mouse.move(box.x + 24, box.y + 22);
  await page.mouse.down();
  await page.locator('.h5-notice-capsule', { hasText: /not configured|Speech|microphone/i }).waitFor();
  await page.mouse.up();
  assert.equal(await page.locator('#h5-assignee-popover').count(), 0, 'a long press is not a click');
  assert.equal((await items()).length, count);
  await context.close();
}

async function phone(browser, sessions) {
  const { context, page } = await openPage(browser, { phone: true, stub: true });
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const middle = async name => { const box = await tile(page, name).boundingBox(); return [box.x + box.width / 2, box.y + box.height / 2]; };
  await tile(page, 'TAG').waitFor();
  const add = await page.locator('#h5-assignee-add').boundingBox();
  assert.ok(add.width >= 44 && add.height >= 44, JSON.stringify(add));
  assert.equal(Math.round((await page.locator('#h5-attention-assignees').boundingBox()).width), 48);
  assert.equal(Math.round((await page.locator('.h5-assignee-tile').first().boundingBox()).width), 32);

  // Tap: the bottom sheet, a tag, Send.
  await tile(page, 'TAG').tap();
  await page.locator('#h5-assignee-sheet').waitFor();
  await settled(page);
  await page.locator('.h5-assignee-tag', { hasText: 'phone' }).tap();
  await page.locator('#h5-assignee-text').fill('The list bounces twice at the bottom');
  await shot(page, 'phone-command-box.png');
  for (const id of ['#h5-assignee-send', '#h5-assignee-more', '#h5-assignee-to']) {
    const size = await page.locator(id).boundingBox();
    assert.ok(size.height >= 44 && size.width >= 44, `${id} ${JSON.stringify(size)}`);
  }
  await page.locator('#h5-assignee-send').tap();
  await capsule(page, 'Sent to TAGENT \u00b7 new task').waitFor();
  await itemTitled('The list bounces twice at the bottom');
  await shot(page, 'phone-capsule-sent.png');
  await idle(sessions.tagent);

  // Hold to speak: the listening box, slide away cancels, nothing heard, then a command.
  let [x, y] = await middle('TAG');
  await touch('touchStart', x, y);
  await page.locator('#h5-assignee-listening', { hasText: 'Listening to TAGENT' }).waitFor();
  await page.locator('#h5-assignee-listening', { hasText: 'slide away to cancel' }).waitFor();
  await shot(page, 'phone-listening.png');
  await touch('touchMove', x + 160, y + 40);
  await page.locator('#h5-assignee-listening[data-cancel="true"]', { hasText: 'Release to cancel' }).waitFor();
  await touch('touchEnd');
  await page.locator('#h5-assignee-listening').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__voice.cancels), 1);
  assert.equal(await page.locator('#h5-assignee-sheet').count(), 0, 'a slide is not a tap');

  [x, y] = await middle('TAG');
  await touch('touchStart', x, y);
  await page.locator('#h5-assignee-listening').waitFor();
  await touch('touchEnd');
  await capsule(page, 'Nothing heard').waitFor();

  await page.evaluate(() => { window.__said = 'Check the release notes\nand the version'; });
  [x, y] = await middle('TAG');
  await touch('touchStart', x, y);
  await page.locator('#h5-assignee-listening').waitFor();
  await touch('touchEnd');
  await capsule(page, 'Sent to TAGENT \u00b7 new task').waitFor();
  await page.locator('.h5-notice-capsule .h5-notice-detail', { hasText: 'Check the release notes' }).waitFor();
  const spoken = await itemTitled('Check the release notes');
  assert.equal(spoken.context.command.via, 'voice');
  assert.equal(await page.locator('#h5-assignee-sheet').count(), 0, 'a long press is not a tap');
  await shot(page, 'phone-capsule-voice.png');
  await twoLines(page);
  await idle(sessions.tagent);

  // The states on a phone.
  await settle();
  await sendByApi(sessions.vpn, 'Use AskUserQuestion now.');
  await look(page, 'VPN', 'need');
  await sendByApi(sessions.tagent, BUSY);
  await look(page, 'TAG', 'run');
  await page.evaluate(() => window.H5UI.clearNotices());
  // The column takes 48px of a phone: no row draws its session chip over the time.
  const covered = await page.evaluate(() => [...document.querySelectorAll('.h5-attention-row, .h5-ask')].filter(node => {
    const chip = node.querySelector('.h5-attention-session');
    const state = node.querySelector('.h5-attention-session-state');
    if (!chip || !state) return false;
    const a = chip.getBoundingClientRect(); const b = state.getBoundingClientRect();
    return b.right > a.right + 1;
  }).length);
  assert.equal(covered, 0, 'a session chip holds its state square');
  await shot(page, 'phone-column.png');
  await api('POST', `${chatUrl(sessions.vpn)}/interrupt`, {});
  await context.close();
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  let browser = null;
  const limit = setTimeout(() => { console.error('the run took too long'); void stopServer().finally(() => process.exit(1)); }, LIMIT_MS);
  try {
    await startServer();
    task = (await api('POST', '/api/tasks', { title: 'Projects', work_dir: work })).id;
    const make = async title => (await api('POST', `/api/tasks/${task}/terminals`, { agent: 'claude', ui: 'chat', title }, 201)).terminal_id;
    const sessions = { tagent: await make('TAGENT agent'), vpn: await make('VPN agent'), docs: await make('Docs agent') };
    for (const id of Object.values(sessions)) { await sendByApi(id, 'hello'); await idle(id); }
    await until(async () => (await items()).filter(item => item.status === 'review').length === 3, 'the hello turns');
    await settle();
    browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
    await computer(browser, sessions);
    await phone(browser, sessions);
    await chinese(browser, sessions, { phone: false });
    await chinese(browser, sessions, { phone: true });
    assert.deepEqual(errors, []);
    console.log('attention assignees browser checks passed');
  } catch (error) {
    if (SHOTS && browser) for (const context of browser.contexts()) for (const page of context.pages()) await page.screenshot({ path: path.join(SHOTS, 'failed.png') }).catch(() => {});
    console.error(output.split('\n').filter(line => /Error|assignee/i.test(line)).slice(-10).join('\n'));
    throw error;
  } finally {
    clearTimeout(limit);
    await browser?.close();
    await stopServer();
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
