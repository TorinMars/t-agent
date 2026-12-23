#!/usr/bin/env node
// A session made on one device must not be removed from Recent by another open device whose lists are older than the session, end to end
// ("A session is gone only by a list read after it was known" in docs/design/shared-page-state.md): the REAL server (its own data folder and port) and the
// REAL page twice, headless: an "observer" at computer size that stays open, and an "actor" at phone size that makes sessions.
// Before the fix the observer judged a new entry by the session list it had read earlier, found the session missing and sent a tombstone, so the entry left
// the Recent list of every device a few seconds after the session was made (seen with a DeepSeek session on a linked engine, 2026-12-02).
//  A the observer shows another task and has the task's list open (a peek): a session made there by the actor stays, and the observer reads the list again;
//  B the observer shows a session of the same task (its own rows are the old list): the same;
//  C a session in a task made after the observer read its task list: the same, and the observer learns the task;
//  D a session that is really gone (deleted without any page) still leaves Recent on every device once a page has read the list again.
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

async function startServer(temp) {
  const data = path.join(temp, 'server-data');
  const home = path.join(temp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: serverEnv({ HOST: '127.0.0.1', PORT: '0', NODE_ENV: 'test', ACCESS_MODE: 'local', SESSION_SECRET: 'recent-stale-list-e2e-test-secret-'.repeat(2),
      T_AGENT_DATA_DIR: data, TAGENT_HOME: data, T_AGENT_DB_PATH: path.join(data, 'db.sqlite'), TASKS_BASE_DIR: path.join(temp, 'tasks'),
      SINGLE_USER_ID: 'local', UPDATE_CHECK_ENABLED: 'false', HOME: home, ZDOTDIR: home,
      CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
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
  return { base: `http://127.0.0.1:${port}`, child };
}

async function until(check, message, ms = WAIT.timeout) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await check(); if (last) return last; } catch (error) { last = error.message; }
    if (Date.now() > end) throw new Error(`${message} (last: ${JSON.stringify(last)})`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
  const res = await fetch(u, { method: m, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, ...(b ? { body: JSON.stringify(b) } : {}) });
  let json = null;
  try { json = await res.json(); } catch { /* no body */ }
  return { status: res.status, body: json };
}, [method, url, body]);

// One device: its page, the tombstones it sent and the session lists it read.
async function device(browser, base, wide) {
  const viewport = wide ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  const context = await browser.newContext(wide ? { viewport } : { viewport, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  const gone = [];
  const reads = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'PUT' && url.pathname === '/api/page-state' && /"gone":true/.test(request.postData() || '')) gone.push(request.postData());
    if (request.method() === 'GET' && (/^\/api\/tasks\/\d+\/terminals$/.test(url.pathname) || url.pathname === '/api/tasks')) reads.push(url.pathname);
  });
  await page.goto(`${base}/h5`);
  const press = locator => (wide ? locator.click() : locator.tap());
  const openSheet = async () => {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tab-tasks').waitFor(WAIT);
  };
  // The keys of the Recent tab (`local|<task>|<terminal>`), the shown session first.
  const recent = async () => {
    await openSheet();
    await press(page.locator('#h5-tab-recent'));
    await page.locator('#h5-recent-list, #h5-recent-empty').first().waitFor(WAIT);
    return page.evaluate(() => [...document.querySelectorAll('#h5-recent-list .h5-recent-row')].map(row => ({ key: row.getAttribute('data-key'), current: row.getAttribute('data-current') === 'true' })));
  };
  return { context, page, errors, gone, reads, wide, press, openSheet, recent };
}

async function main() {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ta-recent-stale-list-e2e-')));
  const server = await startServer(temp);
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const actor = await device(browser, server.base, false);
    const { page } = actor;
    const makeTask = async title => {
      const folder = path.join(temp, `work-${title}`);
      fs.mkdirSync(folder, { recursive: true });
      const made = await api(page, 'POST', '/api/tasks', { title, work_dir: folder });
      assert.ok(made.status === 200 || made.status === 201, `the task ${title} was made: ${JSON.stringify(made)}`);
      return made.body.id;
    };
    const a = await makeTask('STALE-A');
    const b = await makeTask('STALE-B');
    await page.reload();
    const terminalsOf = async taskId => (await api(page, 'GET', `/api/tasks/${taskId}/terminals`)).body;
    // A plain terminal through the New session dialog of the actor (a phone: the row's menu), which then shows it. Answers its id.
    const create = async (title, taskId) => {
      const before = new Set((await terminalsOf(taskId)).map(row => row.terminal_id));
      await actor.openSheet();
      await page.locator('#h5-tab-tasks').tap();
      const row = `#h5-tasks .h5-task-row:has(.h5-task-title:text-is("${title}"))`;
      await page.locator(row).waitFor(WAIT);
      await page.locator(`${row} .h5-task-more`).tap();
      await page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: 'New session' }).tap();
      const choices = page.locator('#h5-new-session #h5-term-menu-actions button');
      await choices.first().waitFor(WAIT);
      await sleep(600); // the dialog has come to rest (a tap while it opens is lost)
      await choices.filter({ hasText: 'Terminal' }).first().tap();
      await page.locator('#h5-new-session').waitFor({ state: 'detached', ...WAIT }).catch(async error => {
        if (process.env.SHOT_DIR) await page.screenshot({ path: path.join(process.env.SHOT_DIR, 'new-session-stuck.png') });
        throw error;
      });
      const made = await until(async () => (await terminalsOf(taskId)).find(item => !before.has(item.terminal_id)), `a new terminal of ${title}`);
      const key = `local|${taskId}|${made.terminal_id}`;
      await until(async () => (await actor.recent()).some(item => item.key === key && item.current), `the actor shows and lists ${key}`);
      return { id: made.terminal_id, key };
    };
    const shared = async () => ((await api(page, 'GET', '/api/page-state')).body.recent || []).map(entry => `${entry.task}|${entry.terminal}`);
    const inShared = (taskId, made) => async () => (await shared()).includes(`${taskId}|${made.id}`);

    const a1 = await create('STALE-A', a);
    const b1 = await create('STALE-B', b);
    await until(inShared(b, b1), 'the server has the first sessions');

    // The observer: opened now, it shows a1 and has the list of STALE-B open (the open lists are shared), read while b1 was its only session.
    const observer = await device(browser, server.base, true);
    const show = async made => {
      await until(async () => (await observer.recent()).some(item => item.key === made.key), `the observer lists ${made.key}`);
      await observer.page.locator(`#h5-recent-list .h5-recent-row[data-key="${made.key}"]`).click();
      await until(async () => (await observer.recent()).some(item => item.key === made.key && item.current), `the observer shows ${made.key}`);
      await observer.page.locator('#h5-tab-tasks').click();
    };
    await show(a1);
    await until(() => observer.reads.includes(`/api/tasks/${b}/terminals`), 'the observer read the open list of STALE-B');
    await sleep(1500); // its lists are at rest: whatever it does next comes from the new entry

    // What must hold after the actor made `made` in `taskId`: no tombstone from the observer, the entry on the server and on both devices.
    const stays = async (taskId, made, label) => {
      await sleep(3000); // the tombstone used to go within a moment of the next drawing of the observer's list
      assert.deepEqual(observer.gone, [], `${label}: the observer sent no tombstone`);
      assert.ok(await inShared(taskId, made)(), `${label}: the server keeps the entry`);
      await until(async () => (await observer.recent()).some(item => item.key === made.key), `${label}: the observer lists it`);
      await observer.page.locator('#h5-tab-tasks').click();
      assert.ok((await actor.recent()).some(item => item.key === made.key && item.current), `${label}: the actor still lists it as the shown session`);
      assert.deepEqual(actor.gone, [], `${label}: the actor sent no tombstone`);
    };

    // A. The observer's list of STALE-B is a peek read before b2 existed.
    observer.reads.length = 0;
    const b2 = await create('STALE-B', b);
    await stays(b, b2, 'A (an open list of another task)');
    await until(() => observer.reads.includes(`/api/tasks/${b}/terminals`), 'A: the observer read the list again instead of judging by the old one');

    // B. The observer shows b1: the rows of its shown task are the old list.
    await show(b1);
    await sleep(1500);
    observer.reads.length = 0;
    const b3 = await create('STALE-B', b);
    await stays(b, b3, 'B (the shown task)');
    // The same list was read a moment ago (case A): the next read waits for the end of that pause (h5.js RECHECK_MS), and the entry stays meanwhile.
    await until(() => observer.reads.includes(`/api/tasks/${b}/terminals`), 'B: the observer read the rows of its shown task again');

    // C. A task the observer has never heard of (made after it read the task list), with a session.
    const c = await makeTask('STALE-C');
    await page.reload();
    observer.reads.length = 0;
    const c1 = await create('STALE-C', c);
    await stays(c, c1, 'C (a task made after the task list was read)');
    await until(() => observer.reads.includes('/api/tasks'), 'C: the observer read its task list again');

    // D. Really gone: b2 is deleted with no page involved. A page that reads the list again says so, and the entry leaves every device.
    const deleted = await api(page, 'POST', `/api/tasks/${b}/terminal/control`, { action: 'delete', terminal_id: b2.id });
    assert.equal(deleted.status, 200, JSON.stringify(deleted));
    await observer.page.reload();
    await until(async () => !(await inShared(b, b2)()), 'D: the deleted session left the shared Recent list', 30000);
    await until(async () => !(await observer.recent()).some(item => item.key === b2.key), 'D: and the observer');
    await until(async () => !(await actor.recent()).some(item => item.key === b2.key), 'D: and the actor');
    for (const [taskId, made] of [[a, a1], [b, b1], [b, b3], [c, c1]]) assert.ok(await inShared(taskId, made)(), `D: ${made.key} stays`);

    assert.deepEqual(actor.errors, []);
    assert.deepEqual(observer.errors, []);
  } finally {
    await browser.close();
    server.child.kill('SIGTERM');
    await new Promise(resolve => { server.child.once('exit', resolve); setTimeout(resolve, 5000); });
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const timer = setTimeout(() => { console.error('recent stale list e2e: time limit'); process.exit(1); }, LIMIT_MS);
main().then(() => { clearTimeout(timer); console.log('recent stale list e2e ok'); process.exit(0); }, error => { console.error(error); process.exit(1); });
