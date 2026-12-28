#!/usr/bin/env node
// The steward of T-Attention against the real server (its own data folder and port, temporary agent homes) and the real page, headless: set-up makes
// the folder, the task, the chat session and the daily brief; a message of the pane, a text for "Auto" (and its undo while the session is busy) and a
// question about a task reach the session; its note is drawn; with approving on, a permission request of another session is offered to the steward,
// allowed through its wrapper and recorded on that session's task without the person being told; a changed setting and "Stop waking it" are stored. The only stand-in is the Claude Agent
// SDK under the chat (scripts/claude-chat-real-check-server.js). See docs/design/attention-steward.md. Set SCREENSHOTS=<folder> to save pictures.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { serverEnv } = require('../test-support/agent-homes');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 20_000 };

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-steward-e2e-'));
const work = path.join(temp, 'work');
const data = path.join(temp, 'data');
const home = path.join(temp, 'claude-home');
for (const dir of [work, data, home, path.join(temp, 'home')]) fs.mkdirSync(dir);

let server = null;
let base = '';
let output = '';
const messages = [];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(100);
  }
}

async function startServer() {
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
      TA_CHAT_CHECK: '1', TA_CHAT_CHECK_FAKE: '1', TA_CHAT_CHECK_LISTENER: '1',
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
// What the stand-in of Claude was given, asked over the IPC channel of the preload.
async function record() {
  const count = messages.length;
  server.send({ type: 'record' });
  return (await until(() => messages.slice(count).find(message => message.type === 'record'), 'the record')).queries;
}
const textOf = content => (typeof content === 'string' ? content : content.map(block => block.text || '').join(''));
async function sentToClaude() {
  return (await record()).flatMap(query => query.received).map(textOf);
}
const received = async (what, ...words) => until(async () => (await sentToClaude()).find(text => words.every(word => text.includes(word))), what);


const steward = async () => (await api('GET', '/api/attention/steward')).steward;
const items = async () => (await api('GET', '/api/attention')).items;

(async () => {
  let browser = null;
  let page = null;
  try {
    await startServer();
    const folder = (await api('POST', '/api/tasks', { title: 'Steward e2e', work_dir: work })).id;
    const chat = (await api('POST', `/api/tasks/${folder}/terminals`, { agent: 'claude', ui: 'chat' })).terminal_id;
    const login = (await api('POST', '/api/attention', { title: 'Login page keeps spinning', context: { tagent: { task_id: String(folder), terminal_id: chat } } })).id;
    await api('PATCH', `/api/attention/${login}`, { status: 'working' });

    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    page = await context.newPage();
    page.setDefaultTimeout(WAIT.timeout);
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (request.url().includes('/api/attention/steward') && request.method() !== 'GET') requests.push({ method: request.method(), path: new URL(request.url()).pathname, body: request.postDataJSON() }); });
    const ready = async () => {
      await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention && window.H5UI.get().attention.status === 'ready');
      await page.evaluate(() => window.H5UI.actions.openAttention());
      await page.locator('.h5-desk').waitFor();
    };
    await page.goto(`${base}/h5`);
    await ready();
    const shot = async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, name) }); } };
    const capsule = words => page.locator('.h5-notice-capsule', { hasText: words }).first();

    // Not set up: the pane says so; the brief's time is sent in 24-hour form.
    await page.locator('#h5-steward').click();
    await page.locator('#h5-steward-setup').waitFor();
    assert.equal((await steward()).set_up, false);
    await page.locator('#h5-steward-setup-time').fill('21:05');
    await page.locator('#h5-steward-setup-mode').click();
    await page.locator('[role="option"][data-value="acceptEdits"]').click();
    await shot('real-setup.png');
    await page.locator('#h5-steward-start').click();
    await page.locator('#h5-steward-input').waitFor();
    assert.deepEqual(requests.find(one => one.path.endsWith('/setup')).body, { brief: { enabled: true, time: '21:05' }, tidy: true, permission_mode: 'acceptEdits' });
    const state = await steward();
    assert.equal(state.set_up, true);
    assert.deepEqual(state.brief, { enabled: true, time: '21:05' });
    const dir = path.join(data, 'steward');
    assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /You are the steward of T-Attention/);
    assert.ok(JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8')).permissions.allow.length > 3);
    await page.locator('.h5-desk-section[data-section="scheduled"] .h5-desk-row', { hasText: 'Daily brief' }).waitFor();

    // A message of the pane reaches the real session the server made, and its answer is drawn.
    await page.locator('#h5-steward-input').fill('What is waiting for me?');
    await page.keyboard.press('Enter');
    await received('the message reaches the steward', 'What is waiting for me?');
    await page.locator('#h5-steward-chat', { hasText: 'What is waiting for me?' }).waitFor();
    await page.locator('#h5-steward-chat .h5-chat-answer', { hasText: 'hello' }).first().waitFor();
    const session = (await record()).find(query => query.received.some(content => textOf(content).includes('What is waiting for me?')));
    assert.equal(fs.realpathSync(session.cwd), fs.realpathSync(dir), 'the session works in the steward folder');
    assert.equal(session.permissionMode, 'acceptEdits', 'started in the mode chosen at set-up');
    console.log('  set-up, folder, brief and a message: ok');

    // A spoken message reaches the session under its header line.
    await until(async () => (await steward()).state === 'idle', 'the turn ends');
    await api('POST', '/api/attention/steward/messages', { text: 'Say that again', via: 'voice' });
    await received('the spoken words reach the steward with their header', 'the user said this by voice; your answer is read aloud', 'Say that again');
    await until(async () => (await steward()).state === 'idle', 'its turn ends');
    console.log('  a spoken message: ok');

    // Full permission: the idle process ends and the next message starts one with the allowance; back to asking takes it away.
    await api('PATCH', '/api/attention/steward', { permission_mode: 'bypassPermissions' });
    assert.equal((await steward()).permission_mode, 'bypassPermissions');
    await api('POST', '/api/attention/steward/messages', { text: 'With full permission', via: 'text' });
    await received('the message reaches the new process', 'With full permission');
    const full = (await record()).find(query => query.received.some(content => textOf(content).includes('With full permission')));
    assert.deepEqual([full.permissionMode, full.allowBypass], ['bypassPermissions', true]);
    await until(async () => (await steward()).state === 'idle', 'its turn ends');
    await api('PATCH', '/api/attention/steward', { permission_mode: 'default' });
    await api('POST', '/api/attention/steward/messages', { text: 'Ask again from now', via: 'text' });
    await received('the message reaches a process that asks', 'Ask again from now');
    const asks = (await record()).find(query => query.received.some(content => textOf(content).includes('Ask again from now')));
    assert.deepEqual([asks.permissionMode, asks.allowBypass], ['default', false]);
    await until(async () => (await steward()).state === 'idle', 'its turn ends');
    console.log('  the permission mode reaches the session: ok');

    // "Who is working" is drawn from a real assignee of that session and its task in work.
    await api('POST', '/api/attention/assignees', { name: 'LOGIN', session: { instance: (await steward()).session.instance, task: folder, terminal: chat } });
    await api('PATCH', `/api/attention/${login}`, { context: { assignee: (await api('GET', '/api/attention/assignees')).assignees[0].id, tagent: { task_id: String(folder), terminal_id: chat } } });
    await page.locator('#h5-steward').click();
    // Its session has no turn: it stands with the idle ones, behind their line.
    await page.locator('#h5-who .h5-who-rest').click();
    const row = page.locator('#h5-who .h5-who-row', { hasText: 'LOGIN' });
    await row.getByText('Login page keeps spinning').waitFor();
    assert.equal(await row.locator('.h5-who-word').textContent(), 'idle');
    await shot('real-who.png');
    console.log('  who is working, from a real assignee: ok');

    // Its own listener task (the stand-in runs the listener) is not on the desk.
    const listener = await until(async () => (await items()).find(item => item.context && item.context.steward === true), 'the listener task of the steward');
    assert.equal(await page.locator(`.h5-desk-row[data-id="${listener.id}"]`).count(), 0);
    console.log('  its own task is not on the desk: ok');

    // "Auto": the header line and the text reach the session.
    await page.locator('#h5-desk-capture-input').fill('Give the login page to the right one');
    await page.keyboard.press('Enter');
    await received('the text for Auto reaches the steward', 'gave this to "Auto"', 'Give the login page to the right one');
    await capsule('Given to the steward').waitFor();

    // While the session asks the person for a permission, the delivery waits: the capsule offers Undo and the text never arrives.
    await page.locator('#h5-steward').click();
    await page.locator('#h5-steward-input').fill('Please create a file named probe.txt');
    await page.keyboard.press('Enter');
    await page.locator('#h5-steward-chat .h5-chat-request').waitFor();
    await until(async () => (await steward()).state === 'waiting', 'the steward waits for the person');
    await page.locator('#h5-desk-capture-input').fill('Never mind this one');
    const sent = page.waitForResponse(response => response.url().endsWith('/api/attention/steward/auto'));
    await page.keyboard.press('Enter');
    const run = (await (await sent).json()).run;
    console.log(`  Auto while busy answered: ${run.state}`);
    assert.equal(run.state, 'waiting');
    const undone = page.waitForResponse(response => response.url().endsWith('/commands/undo'));
    await page.getByRole('button', { name: 'Undo' }).click();
    const undo = await undone;
    console.log(`  POST /api/attention/assignees/commands/undo {run_id} answered ${undo.status()} ${await undo.text()}`);
    assert.equal(undo.status(), 200);
    await capsule('Not sent: the command was taken back').waitFor();
    // The person declines in the pane; the turn ends.
    await page.locator('#h5-steward').click();
    await page.locator('#h5-steward-chat .h5-chat-request').getByRole('button', { name: /^(Deny|No)/ }).first().click();
    await until(async () => (await steward()).state === 'idle', 'the turn ends');
    await page.waitForTimeout(1500);
    assert.ok(!(await sentToClaude()).some(text => text.includes('Never mind this one')), 'the taken back text never arrives');
    console.log('  Auto and its undo: ok');

    // A question about a task: header and text reach the session; the stored note draws it once, also after a reload.
    const openLogin = async () => {
      await page.locator('.h5-desk-row', { hasText: 'Login page' }).locator('.h5-desk-open').click();
      await page.waitForFunction(() => document.querySelector('#h5-desk-pane .h5-desk-title')?.textContent === 'Login page keeps spinning');
    };
    const mine = () => page.locator('#h5-desk-pane [data-line="me"]', { hasText: 'How far is this?' });
    await openLogin();
    await page.locator('#h5-desk-pane .h5-desk-ask-steward').click();
    await page.locator('#h5-desk-say-input').fill('How far is this?');
    await page.keyboard.press('Enter');
    await received('the question reaches the steward', `the user asks about task #${login}`, 'How far is this?');
    await mine().locator('.h5-desk-to-steward').waitFor();
    await page.waitForTimeout(1500);
    assert.equal(await mine().count(), 1, 'drawn once');
    await page.reload();
    await ready();
    await openLogin();
    await mine().locator('.h5-desk-to-steward').waitFor();
    assert.equal(await mine().count(), 1, 'drawn once after a reload');
    console.log('  a question about a task, after a reload: ok');

    // A note as the steward writes it: its own wrapper in its folder, with the token of its session.
    const own = (await record()).reverse().find(query => query.cwd && fs.realpathSync(query.cwd) === fs.realpathSync(dir) && query.attentionToken);
    assert.ok(own, 'the chat session of the steward has a T-Attention token');
    execFileSync(path.join(dir, 't-attention'), ['note', String(login), 'Half done, the tests are left.'], {
      cwd: dir, timeout: 20_000, stdio: 'pipe',
      env: { PATH: process.env.PATH, HOME: path.join(temp, 'home'), TA_ATTENTION_URL: own.attentionUrl, TA_ATTENTION_TOKEN: own.attentionToken },
    });
    await page.locator('#h5-desk-pane [data-line="steward"]', { hasText: 'Half done, the tests are left.' }).waitFor();
    await shot('real-note.png');
    console.log('  the steward\'s note: ok');

    // Approving for the person: a request of another session is offered to the steward, which allows it through its wrapper.
    await api('PATCH', '/api/attention/steward', { approvals: { level: 'most' } });
    const worker = (await api('POST', `/api/tasks/${folder}/terminals`, { agent: 'claude', ui: 'chat', title: 'Worker' })).terminal_id;
    await api('POST', `/api/tasks/${folder}/terminals/${worker}/chat/messages`, { id: 'approve-1', text: 'Please create a file named approved.txt' });
    const offered = await received('the request is offered to the steward', 'a session asks for permission', 'approved.txt');
    const ref = /^ref: (\w+)$/m.exec(offered)[1];
    const its = await until(async () => (await items()).find(item => item.context?.tagent?.terminal_id === worker && String(item.external_ref || '').startsWith('claude:')), 'the task of the asking session');
    // Past the listener's own report of the prompt.
    await sleep(1500);
    assert.notEqual((await api('GET', `/api/attention/${its.id}`)).item.status, 'waiting_user', 'held while the steward is asked');
    const steps = (await record()).reverse().find(query => query.cwd && fs.realpathSync(query.cwd) === fs.realpathSync(dir) && query.attentionToken);
    execFileSync(path.join(dir, 't-attention'), ['allow', ref], {
      cwd: dir, timeout: 20_000, stdio: 'pipe',
      env: { PATH: process.env.PATH, HOME: path.join(temp, 'home'), TA_ATTENTION_URL: steps.attentionUrl, TA_ATTENTION_TOKEN: steps.attentionToken },
    });
    await until(() => fs.existsSync(path.join(work, 'approved.txt')), 'the session goes on');
    const after = await until(async () => {
      const found = await api('GET', `/api/attention/${its.id}`);
      return found.item.status === 'review' ? found : null;
    }, 'its turn ends');
    assert.ok(!after.events.some(event => event.to_status === 'waiting_user'), 'the person was never asked');
    assert.deepEqual(after.events.filter(event => event.data?.kind === 'approval').map(event => [event.data.decision, event.data.tool]), [['allow', 'Write']]);
    await page.locator(`.h5-desk-row[data-id="${its.id}"] .h5-desk-open`).click();
    await page.locator('#h5-desk-pane [data-line="approval"][data-decision="allow"]', { hasText: 'approved.txt' }).waitFor();
    await shot('real-approval.png');
    await api('PATCH', '/api/attention/steward', { approvals: { level: 'off' } });
    console.log('  approving for the person: ok');

    // A setting, then "Stop waking it": Auto is offered no longer.
    await page.locator('#h5-steward').click();
    await page.locator('#h5-steward-more').click();
    await page.locator('#h5-steward-menu [data-action="settings"]').click();
    await page.locator('#h5-steward-settings').waitFor();
    await page.locator('#h5-steward-tidy').click();
    await until(async () => (await steward()).tidy === false, 'tidy is stored');
    await page.locator('#h5-steward-time').fill('23:40');
    await page.keyboard.press('Enter');
    await until(async () => (await steward()).brief.time === '23:40', 'the time is stored');
    await page.locator('#h5-steward-stop').click();
    await until(async () => (await steward()).enabled === false, 'switched off');
    await page.waitForFunction(() => !document.querySelector('#h5-desk-to').textContent.includes('Auto'));
    await shot('real-off.png');
    await openLogin();
    assert.equal(await page.locator('#h5-desk-pane .h5-desk-ask-steward').isDisabled(), true);
    console.log('  settings and switched off: ok');

    assert.deepEqual(errors, []);
    console.log('h5 attention steward end to end: ok');
  } catch (error) {
    if (SHOTS && page) await page.screenshot({ path: path.join(SHOTS, 'failed.png') }).catch(() => {});
    console.error(output.split('\n').filter(line => /attention|steward|Error/i.test(line)).slice(-10).join('\n'));
    throw error;
  } finally {
    await browser?.close();
    await stopServer();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().catch(error => { console.error(error); process.exit(1); });
