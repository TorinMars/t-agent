// What a restart interrupted, told to the person (public/js/h5.js "What the restart interrupted", public/js/restart-recover.js reportState and reportSentences,
// scripts/h5-shell/TaskDrawer.jsx; "Telling the person" in docs/design/terminals.md). Chromium at phone size (390x844, touch) with mocked sessions: ONE notice
// per boot id once the server has typed or given up every continue (it waits while `done` is false), the sentences for continued and waiting sessions, only the
// first sentence with the switch off, no notice without an interrupted session and none again after a reload (the boot id is kept in the browser); and the marker
// "Interrupted by a restart" under a session of the task list until the feed no longer carries it. Every wait is for the final state, never a fixed time.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const TASKS = [{ id: 1, title: 'Alpha', status: 'doing' }];
const TERMINALS = { 1: [{ terminal_id: 'c1', title: 'Claude work', agent: 'claude' }, { terminal_id: 'c2', title: 'Claude review', agent: 'claude' }] };
const pageErrors = [];

async function openPage(browser, world, context = null) {
  const own = context || await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await own.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.FakeSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.FakeSocket.OPEN = 1;
    window.FakeSocket.CONNECTING = 0;
    window.WebSocket = window.FakeSocket;
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/system/version') { world.versionHits += 1; return json({ engine_name: 'T01', instance_id: '11111111-1111-4111-8111-111111111111', boot_id: 'B2', ...(world.report ? { restart_report: world.report } : {}) }); }
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks' && method === 'GET') return json(TASKS);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity') return json({ activity: {}, waiting_kind: {}, ...(Object.keys(world.marks).length ? { restart_marks: world.marks } : {}) });
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    const terminals = url.pathname.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  return { context: own, page };
}
const notices = page => page.evaluate(() => (window.H5UI.get().notices || []).map(item => ({ title: item.title, message: item.message })));
async function until(check, label, ms = 20000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${label} (${JSON.stringify(await check())})`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
const REPORT = (extra = {}) => ({ boot_id: 'BOOT-2', at: Date.now(), enabled: true, done: true, interrupted: 3, continued: 2, waiting: 1, ...extra });

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    // One notice once the server is done; until then the page asks again. The same restart is not told again after a reload of the page.
    {
      const world = { report: REPORT({ done: false, continued: 0, waiting: 0 }), marks: {}, versionHits: 0 };
      const { context, page } = await openPage(browser, world);
      await until(() => world.versionHits >= 1, 'the page read the version');
      await page.waitForFunction(() => window.H5UI.get().taskList && (window.H5UI.get().taskList.tasks || []).length === 1);
      assert.deepEqual(await notices(page), [], 'nothing is told while a continue still waits to be typed');
      world.report = REPORT();
      const told = await until(async () => (await notices(page)).find(item => /interrupted/.test(item.message || '')), 'the notice');
      assert.equal(told.title, 'Service restarted');
      assert.equal(told.message, 'The service restarted and interrupted 3 sessions. 2 continued by themselves. 1 is waiting for you.');
      assert.equal((await notices(page)).length, 1, 'exactly one notice');
      const hits = world.versionHits;
      await page.reload();
      await until(() => world.versionHits > hits, 'the reloaded page read the version');
      await page.waitForFunction(() => window.H5UI.get().taskList && (window.H5UI.get().taskList.tasks || []).length === 1);
      await new Promise(resolve => setTimeout(resolve, 2500)); // the check of a new page starts 1.5 s after the read: a notice would be there by now
      assert.deepEqual(await notices(page), [], 'the same restart is told once per device');
      await context.close();
    }

    // The switch off: only what was interrupted. No interrupted session: nothing at all.
    {
      const world = { report: REPORT({ enabled: false, interrupted: 2, continued: 0, waiting: 0 }), marks: {}, versionHits: 0 };
      const { context, page } = await openPage(browser, world);
      const told = await until(async () => (await notices(page)).find(item => /interrupted/.test(item.message || '')), 'the notice with the switch off');
      assert.equal(told.message, 'The service restarted and interrupted 2 sessions.');
      await context.close();
    }
    {
      const world = { report: null, marks: {}, versionHits: 0 };
      const { context, page } = await openPage(browser, world);
      await until(() => world.versionHits >= 1, 'the page read the version');
      await page.waitForFunction(() => window.H5UI.get().taskList && (window.H5UI.get().taskList.tasks || []).length === 1);
      await new Promise(resolve => setTimeout(resolve, 2500));
      assert.deepEqual(await notices(page), [], 'no interrupted session: nothing is shown');
      await context.close();
    }

    // The marker under the session until the feed no longer carries it.
    {
      const world = { report: null, marks: { 1: { c1: 'waiting' } }, versionHits: 0 };
      const { context, page } = await openPage(browser, world);
      await page.locator('#h5-tasks').waitFor({ state: 'visible' });
      await page.evaluate(() => window.H5UI.actions.toggleTask ? window.H5UI.actions.toggleTask('local|1') : null);
      const row = page.locator('#h5-tasks .h5-terminal-row[data-session="c1"]');
      await row.waitFor({ timeout: 15000 });
      await page.locator('#h5-tasks .h5-terminal-row[data-session="c1"][data-interrupted="true"] .h5-terminal-interrupted').waitFor({ timeout: 15000 });
      assert.equal((await row.locator('.h5-terminal-interrupted').innerText()).replace(/^\s*·\s*/, ''), 'Interrupted by a restart');
      assert.equal(await page.locator('#h5-tasks .h5-terminal-row[data-session="c2"][data-interrupted]').count(), 0, 'only the interrupted session carries it');
      await context.close();
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('restart report browser test passed');
})().catch(error => { console.error(error); process.exit(1); });
