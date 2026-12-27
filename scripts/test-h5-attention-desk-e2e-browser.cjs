#!/usr/bin/env node
// The Desk of T-Attention against the real server (its own data folder and port, temporary agent homes) and the real page, headless: a stored ask and a
// stored report drawn from what the routes stored, the report's ticks and All pass, a task of one's own noted and done, an answer that the server refuses
// (the session does not exist) and one that reaches a chat session. The only stand-in is the Claude Agent SDK under that chat
// (scripts/claude-chat-real-check-server.js). See docs/design/attention-desk.md. Set SCREENSHOTS=<folder> to save pictures.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const { serverEnv } = require('../test-support/agent-homes');

const root = path.resolve(__dirname, '..');
const SHOTS = process.env.SCREENSHOTS || '';
const WAIT = { timeout: 20_000 };

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-desk-e2e-'));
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
// What the stand-in of Claude was given, asked over the IPC channel of the preload.
async function sentToClaude() {
  const count = messages.length;
  server.send({ type: 'record' });
  const record = await until(() => messages.slice(count).find(message => message.type === 'record'), 'the record');
  return record.queries.flatMap(query => query.received).map(content => (typeof content === 'string' ? content : content.map(block => block.text || '').join('')));
}

const read = async id => (await api('GET', `/api/attention/${id}`)).item;
const ASK = {
  question: 'Which port should the preview use?',
  why: 'Both are free.',
  options: [{ label: 'Port 3000', then: 'Nothing changes' }, { label: 'Port 3100', then: 'The link changes', recommended: true }, { label: 'Ask me later' }],
  unanswered: 'It waits.',
  plan: 'Start the preview, then send the link.',
};
const REPORT = {
  conclusion: 'The button is fixed.',
  did: ['Moved the button'],
  verified: ['The unit tests pass'],
  unverified: ['A real phone'],
  needs: ['Open the page', 'Tap the button'],
  outputs: [{ label: 'notes' }],
};

(async () => {
  let browser = null;
  let page = null;
  try {
    await startServer();
    const folder = (await api('POST', '/api/tasks', { title: 'Desk e2e', work_dir: work })).id;
    const chat = (await api('POST', `/api/tasks/${folder}/terminals`, { agent: 'claude', ui: 'chat' })).terminal_id;
    const add = async (title, extra) => (await api('POST', '/api/attention', { title, ...extra })).id;
    const gone = await add('Pick the preview port', { context: { tagent: { task_id: '999', terminal_id: 'gone' } } });
    await api('PATCH', `/api/attention/${gone}`, { ask: ASK });
    const reported = await add('Fix the button', {});
    await api('PATCH', `/api/attention/${reported}`, { report: REPORT });

    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    page = await context.newPage();
    page.setDefaultTimeout(WAIT.timeout);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`${base}/h5`);
    await page.waitForFunction(() => window.H5UI && window.H5UI.get().attention && window.H5UI.get().attention.status === 'ready');
    await page.evaluate(() => window.H5UI.actions.openAttention());
    await page.locator('.h5-desk').waitFor();

    const pane = page.locator('#h5-desk-pane');
    const openRow = async title => {
      await page.locator('.h5-desk-row', { hasText: title }).locator('.h5-desk-open').click();
      await page.waitForFunction(value => document.querySelector('#h5-desk-pane .h5-desk-title')?.textContent === value, title);
    };
    const inSection = (section, title) => page.locator(`.h5-desk-section[data-section="${section}"] .h5-desk-row`, { hasText: title });
    const shown = async (...words) => {
      const text = await pane.locator('.h5-desk-block').innerText();
      for (const word of words) assert.ok(text.includes(word), `the block shows "${word}": ${text}`);
    };
    const shot = async name => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.waitForTimeout(400); await page.screenshot({ path: path.join(SHOTS, name) }); } };

    // The stored ask: the question, why, the plan, the three options, what happens without an answer.
    await openRow('Pick the preview port');
    assert.equal(await pane.locator('.h5-desk-option-button').count(), 3);
    await pane.locator('.h5-desk-plan').click();
    await shown(ASK.question, ASK.why, ASK.plan, ASK.unanswered, 'Port 3000', 'Nothing changes', 'Port 3100', 'Ask me later', 'Recommended');
    await shot('e2e-ask.png');

    // An answer the server refuses: its words on the page, the ask still there.
    await pane.locator('.h5-desk-option-button', { hasText: 'Port 3100' }).click();
    const refusal = page.locator('.h5-notice-message, .h5-notice-title', { hasText: 'Session not found' }).first();
    await refusal.waitFor();
    console.log(`  the refusal on the page: ${await refusal.textContent()}`);
    assert.equal((await read(gone)).status, 'waiting_user');
    assert.equal((await read(gone)).context.ask.question, ASK.question);
    assert.equal(await inSection('turn', 'Pick the preview port').count(), 1);
    assert.equal(await pane.locator('.h5-desk-option-button').count(), 3);
    assert.equal(await pane.locator('[data-line="me"]').count(), 0, 'no line was said');

    // An answer that reaches a chat session: the task leaves Your turn and Claude has the words.
    const delivered = await add('Name the release', { context: { tagent: { task_id: String(folder), terminal_id: chat } } });
    await api('PATCH', `/api/attention/${delivered}`, { ask: { question: 'Which name?', options: [{ label: 'Autumn' }] } });
    await inSection('turn', 'Name the release').waitFor();
    await openRow('Name the release');
    await pane.locator('.h5-desk-option-button').click();
    await inSection('progress', 'Name the release').waitFor();
    await until(async () => (await sentToClaude()).some(text => text.includes('Autumn') && text.includes('Which name?')), 'the answer reaches the session');
    assert.equal((await read(delivered)).status, 'working');
    assert.ok(!(await read(delivered)).context.ask);
    await openRow('Name the release');
    await pane.locator('[data-line="me"]', { hasText: 'Autumn' }).waitFor();
    await shot('e2e-delivered.png');

    // The stored report: conclusion, did, verified, not verified, the steps, the output; ticks and All pass through the real routes.
    await openRow('Fix the button');
    await shown(REPORT.conclusion, 'Moved the button', 'The unit tests pass', 'A real phone', 'Open the page', 'Tap the button', 'notes');
    const main = pane.locator('.h5-desk-block .h5-desk-main');
    assert.equal(await main.isDisabled(), true);
    for (let index = 0; index < 2; index += 1) {
      await pane.locator('.h5-desk-tick input').nth(index).check();
      await until(async () => (await read(reported)).context.report.needs[index].done, `step ${index + 1} is stored`);
    }
    await shot('e2e-report.png');
    await main.click();
    await until(async () => (await read(reported)).status === 'done', 'All pass');
    await inSection('turn', 'Fix the button').waitFor({ state: 'detached' });
    await page.locator('.h5-desk-done-toggle').click();
    await inSection('done', 'Fix the button').waitFor();

    // A task of one's own: noted in the capture box, marked done.
    await page.locator('#h5-desk-capture-input').fill('Buy a new cable');
    await page.locator('#h5-desk-capture-send').click();
    await inSection('mine', 'Buy a new cable').waitFor();
    const mineId = Number(await inSection('mine', 'Buy a new cable').getAttribute('data-id'));
    await inSection('mine', 'Buy a new cable').locator('.h5-desk-check').click();
    await inSection('done', 'Buy a new cable').waitFor();
    assert.equal((await read(mineId)).status, 'done');

    assert.deepEqual(errors, []);
    console.log('h5 attention desk end to end: ok');
  } catch (error) {
    if (SHOTS && page) await page.screenshot({ path: path.join(SHOTS, 'failed.png') }).catch(() => {});
    console.error(output.split('\n').filter(line => /attention|Error/i.test(line)).slice(-10).join('\n'));
    throw error;
  } finally {
    await browser?.close();
    await stopServer();
    fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().catch(error => { console.error(error); process.exit(1); });
