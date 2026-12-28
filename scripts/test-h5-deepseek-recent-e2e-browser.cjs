#!/usr/bin/env node
// DeepSeek conversations in every list that shows recent Claude sessions, end to end ("Claude backends" in docs/design/claude-backends.md): the REAL server
// (its own data folder and port) and the REAL page, headless, with a FAKE `claude` first on PATH (no real Claude Code, no model, no DeepSeek: the key is made up).
// The fake does what the real CLI does for the lists: runs the SessionStart hook of `--settings` with its session id, and writes a transcript
// `<claude config>/projects/<encoded cwd>/<session id>.jsonl`, then stays alive.
// A plain Claude session and a DeepSeek session are made through the New session dialog; each list is then read for both:
//  1 the Recent sessions sheet and the Recent tab, right after the create, after a reload, on a second browser (another device);
//  2 the same lists after the shell ended (the terminal closed);
//  3 "Earlier sessions" of the New session dialog (GET .../agent-sessions?agent=claude) with the backend of each session;
//  4 the shared page state of the server.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { serverEnv } = require('../test-support/agent-homes');

const ROOT = path.resolve(__dirname, '..');
const WAIT = { timeout: 20000 };
const LIMIT_MS = 240000;
const KEY = 'sk-fake-deepseek-recent-e2e-0123456789';

async function startServer(temp, env) {
  const data = path.join(temp, 'server-data');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: 'deepseek-recent-e2e-test-secret-'.repeat(2),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'),
      SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', HOME: path.join(temp, 'home'), ZDOTDIR: path.join(temp, 'home'),
      CLAUDE_CONFIG_DIR: path.join(temp, 'home', '.claude'), ...env,
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server startup timed out: ${output}`)), 30000);
    child.once('exit', () => { clearTimeout(timer); reject(new Error(`server exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const found = output.match(/Server running at http:\/\/localhost:(\d+)/);
      if (found) { clearTimeout(timer); resolve(Number(found[1])); }
    });
  });
  return { base: `http://127.0.0.1:${port}`, child, log: () => output };
}

// The fake Claude Code (a Node script): runs the SessionStart hook commands of --settings with { session_id, source, cwd } on stdin, writes the transcript
// of its session where Claude Code does, prints what it started on, and waits.
const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('fs'); const path = require('path'); const os = require('os');
const { spawnSync } = require('child_process');
const args = process.argv.slice(2);
const value = flag => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
const id = value('--session-id') || value('--resume');
const name = value('--name');
let settings = {};
try { settings = JSON.parse(value('--settings') || '{}'); } catch (error) { console.log('FAKE-SETTINGS-BAD ' + error.message); }
const hooks = ((settings.hooks || {}).SessionStart || []).flatMap(group => group.hooks || []);
console.log('FAKE-CLAUDE id=' + id + ' backend=' + (process.env.TA_CLAUDE_BACKEND || 'anthropic') + ' hooks=' + hooks.length + ' settingsEnv=' + (settings.env ? 'yes' : 'no'));
const cwd = process.cwd();
if (id) {
  const base = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const folder = path.join(base, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(folder, { recursive: true });
  const rows = [{ type: 'user', message: { role: 'user', content: 'Prompt of ' + (name || id) }, cwd, sessionId: id }];
  // Claude Code writes the model of each answer into the transcript.
  rows.push({ type: 'assistant', message: { role: 'assistant', model: process.env.TA_CLAUDE_BACKEND ? 'deepseek-flash' : 'claude-sonnet-4-5', content: [{ type: 'text', text: 'ok' }] }, sessionId: id });
  if (name) rows.push({ type: 'custom-title', customTitle: name, sessionId: id });
  fs.writeFileSync(path.join(folder, id + '.jsonl'), rows.map(row => JSON.stringify(row)).join('\\n') + '\\n');
}
for (const hook of hooks) {
  const run = spawnSync('sh', ['-c', hook.command], { input: JSON.stringify({ session_id: id, source: 'startup', cwd }), env: process.env, encoding: 'utf8' });
  console.log('FAKE-HOOK status=' + run.status);
}
console.log('FAKE-CLAUDE-READY');
setTimeout(() => {}, 120000);
`;

async function until(check, message, ms = WAIT.timeout) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await check(); if (last) return last; } catch (error) { last = error.message; }
    if (Date.now() > end) throw new Error(`${message} (last: ${JSON.stringify(last)})`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function openPage(browser, base, url = '/h5', viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport });
  // This script reaches the Recent sessions button (#h5-cycle) of the classic bottom bar row of a Claude terminal, not the input row ("The input row over the prompt" in docs/design/page-terminal-and-bottom-bar.md).
  await context.addInitScript(() => { localStorage.setItem('h5-input-block', 'off'); });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${base}${url}`);
  return { context, page, errors };
}

const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
  const res = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, ...(b ? { body: JSON.stringify(b) } : {}) });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: json };
}, [method, url, body]);

// `chip`: the backend chip pressed first ('deepseek'), none for Official.
async function createSession(page, row, label, chip) {
  await page.locator(`${row} .h5-task-add`).click();
  const choices = page.locator('#h5-new-session #h5-term-menu-actions button');
  await choices.first().waitFor(WAIT);
  await page.locator(`#h5-new-backend-${chip || 'official'}`).click();
  await choices.filter({ hasText: label }).first().click();
  await page.locator('#h5-new-session').waitFor({ state: 'detached', ...WAIT });
}

const results = [];
const note = (list, who, ok) => results.push(`${list} | ${who} | ${ok ? 'listed' : 'MISSING'}`);
const rowsOf = selector => page => page.evaluate(sel => [...document.querySelectorAll(sel)].map(row => ({ key: row.getAttribute('data-key'), text: row.textContent, badge: Boolean(row.querySelector('.h5-backend-badge')) })), selector);

async function recentTab(page) {
  await page.locator('#h5-tab-recent').click();
  await page.locator('#h5-recent-list').waitFor(WAIT);
  return rowsOf('#h5-recent-list .h5-recent-row')(page);
}
async function switcherRows(page) {
  await page.locator('#h5-cycle').click();
  await page.locator('#h5-switcher').waitFor(WAIT);
  const rows = await rowsOf('#h5-switcher .h5-recent-row')(page);
  await page.keyboard.press('Escape');
  await page.locator('#h5-switcher').waitFor({ state: 'detached', ...WAIT }).catch(() => {});
  return rows;
}

async function main() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-deepseek-recent-e2e-'))); // real path: Claude Code names its project folder from the real cwd
  const home = path.join(temp, 'home');
  const bin = path.join(temp, 'bin');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude'), FAKE_CLAUDE, { mode: 0o755 });
  for (const rc of ['.zshrc', '.bashrc']) fs.writeFileSync(path.join(home, rc), `export PATH='${bin}':"$PATH"\n`);
  const folder = path.join(temp, 'work');
  fs.mkdirSync(folder, { recursive: true });
  const server = await startServer(temp, { PATH: `${bin}:${process.env.PATH}` });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const one = await openPage(browser, server.base);
    const { page } = one;
    const saved = await api(page, 'PUT', '/api/claude-backends/settings', { backend: 'deepseek', api_key: KEY });
    assert.equal(saved.status, 200, `the key was saved: ${JSON.stringify(saved)}`);
    const task = await api(page, 'POST', '/api/tasks', { title: 'DS-E2E', work_dir: folder });
    assert.ok(task.status === 200 || task.status === 201, `the task was made: ${JSON.stringify(task)}`);
    const taskId = task.body.id;
    await page.reload();
    const row = '#h5-tasks .h5-task-row:has(.h5-task-title:text-is("DS-E2E"))';
    await page.locator(row).waitFor(WAIT);

    // Create: a plain Claude session, then a DeepSeek one, both through the New session dialog.
    await createSession(page, row, 'Claude');
    await until(async () => (await api(page, 'GET', `/api/tasks/${taskId}/terminals`)).body.filter(item => item.agent === 'claude').length === 1, 'the plain Claude terminal exists');
    await createSession(page, row, 'Claude', 'deepseek');
    const rows = (await api(page, 'GET', `/api/tasks/${taskId}/terminals`)).body;
    const plain = rows.find(item => item.agent === 'claude' && !item.backend);
    const deep = rows.find(item => item.agent === 'claude' && item.backend === 'deepseek');
    assert.ok(plain, `a plain Claude terminal: ${JSON.stringify(rows)}`);
    assert.ok(deep, `a DeepSeek terminal listed with its backend: ${JSON.stringify(rows)}`);
    const keyOf = r => `local|${taskId}|${r.terminal_id}`;
    console.log('terminal rows', JSON.stringify(rows));

    // Both start as chats; the rest is about their terminals, where the fake Claude writes a transcript.
    for (const item of [plain, deep]) {
      const switched = await api(page, 'POST', `/api/tasks/${taskId}/terminals/${item.terminal_id}/chat/switch`, { ui: 'terminal' });
      assert.equal(switched.status, 200, `switched to the terminal: ${JSON.stringify(switched)}`);
    }

    // Wait for both fake Claudes to have written their transcripts (the real CLI does it at start).
    await until(async () => (await api(page, 'GET', `/api/tasks/${taskId}/agent-sessions?agent=claude`)).body.length >= 2, 'both sessions have a transcript');

    // 1. The lists on the page that made them.
    const tab = await until(async () => { const list = await recentTab(page); return list.some(item => item.key === keyOf(deep)) && list; }, 'the DeepSeek session is in the Recent tab right after the create');
    for (const [who, r] of [['plain', plain], ['deepseek', deep]]) note('Recent tab (creating page)', who, tab.some(item => item.key === keyOf(r)));
    assert.ok(tab.find(item => item.key === keyOf(deep)).badge, 'the Recent tab row has the DeepSeek tag');
    const sheet = await switcherRows(page);
    for (const [who, r] of [['plain', plain], ['deepseek', deep]]) note('Recent sessions sheet', who, sheet.some(item => item.key === keyOf(r)));
    assert.ok(sheet.some(item => item.key === keyOf(deep)), 'the sheet lists the DeepSeek session');

    // The shared page state of the server.
    // The page sends its changes a moment after it made them (public/js/page-state.js), so the server is asked until it has them.
    const shared = await until(async () => { const text = JSON.stringify((await api(page, 'GET', '/api/page-state')).body); return text.includes(deep.terminal_id) && text; }, "the server's page state holds the DeepSeek session");
    assert.ok(/"backend":"deepseek"/.test(shared), `and its backend: ${shared.slice(0, 800)}`);

    // After a reload.
    await page.reload();
    await page.locator('#h5-cycle').waitFor(WAIT);
    const tab2 = await until(async () => { const list = await recentTab(page); return list.some(item => item.key === keyOf(deep)) && list; }, 'the DeepSeek session stays in Recent after a reload');
    note('Recent tab (after a reload)', 'deepseek', tab2.some(item => item.key === keyOf(deep)));

    // A second browser (another device) of the same server.
    const two = await openPage(browser, server.base);
    const tab3 = await until(async () => { const list = await recentTab(two.page); return list.some(item => item.key === keyOf(deep)) && list; }, 'the DeepSeek session is in the Recent tab of a second browser');
    note('Recent tab (second browser)', 'deepseek', tab3.some(item => item.key === keyOf(deep)));
    assert.ok(tab3.find(item => item.key === keyOf(deep)).badge, 'the second browser shows the DeepSeek tag');
    const sheet2 = await switcherRows(two.page);
    note('Recent sessions sheet (second browser)', 'deepseek', sheet2.some(item => item.key === keyOf(deep)));
    await two.context.close();

    // 3. Earlier sessions of the New session dialog.
    const earlier = (await api(page, 'GET', `/api/tasks/${taskId}/agent-sessions?agent=claude`)).body;
    const deepSession = earlier.find(item => item.backend === 'deepseek');
    const plainSession = earlier.find(item => !item.backend);
    note('Earlier sessions (API)', 'plain', Boolean(plainSession));
    note('Earlier sessions (API)', 'deepseek', Boolean(deepSession));
    assert.equal(earlier.length, 2, `both transcripts are listed, the DeepSeek one with its backend: ${JSON.stringify(earlier)}`);
    assert.ok(deepSession, 'one session says deepseek');
    assert.ok(deepSession.title.includes(deepSession.id) || deepSession.title, 'it has a title');

    // 2. The shell ended (terminal closed): the lists keep the session; a reload does not lose it either.
    const closed = await api(page, 'POST', `/api/tasks/${taskId}/terminal/control`, { action: 'close', terminal_id: deep.terminal_id });
    assert.equal(closed.status, 200, JSON.stringify(closed));
    await page.reload();
    await page.locator('#h5-cycle').waitFor(WAIT);
    const tab4 = await until(async () => { const list = await recentTab(page); return list.some(item => item.key === keyOf(deep)) && list; }, 'the closed DeepSeek terminal stays in the Recent tab');
    note('Recent tab (shell closed)', 'deepseek', tab4.some(item => item.key === keyOf(deep)));
    assert.ok(tab4.find(item => item.key === keyOf(deep)).badge, 'with its tag');
    const sheet3 = await switcherRows(page);
    note('Recent sessions sheet (shell closed)', 'deepseek', sheet3.some(item => item.key === keyOf(deep)));
    const listed = (await api(page, 'GET', `/api/tasks/${taskId}/terminals`)).body;
    assert.equal(listed.find(item => item.terminal_id === deep.terminal_id).backend, 'deepseek', 'the listing keeps the backend of a closed terminal');
    const reopened = (await api(page, 'GET', `/api/tasks/${taskId}/agent-sessions?agent=claude`)).body;
    assert.ok(reopened.some(item => item.backend === 'deepseek'), 'Earlier sessions still say deepseek with the shell closed');

    // 3b. The dialog itself: the chevron of Claude session lists both, the DeepSeek one tagged, and a tap resumes it on DeepSeek.
    await page.locator('#h5-tab-tasks').click();
    await page.locator(`${row} .h5-task-add`).click();
    const choices = page.locator('#h5-new-session #h5-term-menu-actions button');
    await choices.first().waitFor(WAIT);
    await page.locator('#h5-new-backend-official').click(); // the dialog opens on DeepSeek (the chip used last); the earlier sessions are listed the same either way, the caption of "New" is not
    await choices.filter({ hasText: 'Claude' }).locator('xpath=following-sibling::span').click();
    await choices.filter({ hasText: 'New Claude session' }).waitFor(WAIT);
    const notes = await page.locator('#h5-new-session .h5-choice-note').allTextContents();
    note('Earlier sessions (dialog)', 'plain', notes.some(text => !/DeepSeek/.test(text)));
    note('Earlier sessions (dialog)', 'deepseek', notes.some(text => /^DeepSeek · /.test(text)));
    assert.equal(notes.length, 2, `two earlier sessions in the dialog: ${JSON.stringify(notes)}`);
    assert.ok(notes.some(text => /^DeepSeek · /.test(text)), `one of them is tagged DeepSeek: ${JSON.stringify(notes)}`);
    await choices.nth(notes.findIndex(text => /^DeepSeek · /.test(text)) + 2).click();
    await page.locator('#h5-new-session').waitFor({ state: 'detached', ...WAIT });
    const after = (await api(page, 'GET', `/api/tasks/${taskId}/terminals`)).body.filter(item => item.agent === 'claude');
    assert.equal(after.length, 3, 'the resume made a terminal');
    assert.equal(after.filter(item => item.backend === 'deepseek').length, 2, 'on DeepSeek again');

    // 3c. Every terminal row of the sessions deleted: the transcripts stay and are listed; the DeepSeek one still says so (the model its answers name).
    for (const item of after) {
      const gone = await api(page, 'POST', `/api/tasks/${taskId}/terminal/control`, { action: 'delete', terminal_id: item.terminal_id });
      assert.equal(gone.status, 200, JSON.stringify(gone));
    }
    const orphans = (await api(page, 'GET', `/api/tasks/${taskId}/agent-sessions?agent=claude`)).body;
    note('Earlier sessions (terminal rows deleted)', 'plain', orphans.some(item => !item.backend));
    note('Earlier sessions (terminal rows deleted)', 'deepseek', orphans.some(item => item.backend === 'deepseek'));
    assert.equal(orphans.length, 2, `both transcripts are still listed: ${JSON.stringify(orphans)}`);
    assert.equal(orphans.filter(item => item.backend === 'deepseek').length, 1, 'the DeepSeek one still says deepseek without its terminal row');

    console.log(results.join('\n'));
    assert.deepEqual(one.errors, []);
  } finally {
    await browser.close();
    server.child.kill('SIGTERM');
    await new Promise(resolve => { server.child.once('exit', resolve); setTimeout(resolve, 5000); });
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const timer = setTimeout(() => { console.error('deepseek recent e2e: time limit'); process.exit(1); }, LIMIT_MS);
main().then(() => { clearTimeout(timer); console.log('deepseek recent e2e ok'); process.exit(0); }, error => { console.error(error); process.exit(1); });
