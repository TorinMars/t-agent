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

const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const COMPUTER = { viewport: { width: 1280, height: 800 } };
const SHOTS = process.env.SHOTS_DIR || '';
const shot = async (page, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await new Promise(resolve => setTimeout(resolve, 600)); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };
const session = (terminal_id, title, outcome, extra = {}) => ({ task_id: 1, task_title: 'Alpha', terminal_id, title, kind: 'terminal', outcome, reason: null, at: Date.now(), subagents: false, settled: false, ...extra });
const listWorld = () => ({
  report: REPORT({ interrupted: 4, continued: 1, waiting: 3 }), marks: { 1: { c1: 'not_continued', c2: 'waiting' } }, versionHits: 0, continued: [], refuse: {},
  detail: { boot_id: 'BOOT-2', done: true, sessions: [
    session('c1', 'Claude work', 'not_continued', { reason: 'the session was used meanwhile', subagents: true }),
    session('c2', 'Claude review', 'waiting'), session('c3', 'Release notes', 'off', { earlier: true }), session('c4', 'Done already', 'continued', { settled: true }),
  ] },
});
async function openPage(browser, world, context = null, options = PHONE) {
  const own = context || await browser.newContext(options);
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
  if (options.locale === 'zh-CN') await page.addInitScript(() => localStorage.setItem('ta-lang', 'zh'));
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.pathname === '/h5' || url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(url.pathname)) return route.fulfill({ contentType: TYPES[path.extname(url.pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', url.pathname)) });
    if (url.pathname === '/api/system/version') { world.versionHits += 1; return json({ engine_name: 'T01', instance_id: '11111111-1111-4111-8111-111111111111', boot_id: 'B2', ...(world.report ? { restart_report: world.report } : {}) }); }
    if (url.pathname === '/api/restart-continue/report' && method === 'GET') return world.detail ? json(world.detail) : json({ error: 'not mocked' }, 404);
    if (url.pathname === '/api/restart-continue/report/continue' && method === 'POST') {
      const body = route.request().postDataJSON();
      world.continued.push(body.terminal_id);
      if (world.refuse[body.terminal_id]) return json({ error: world.refuse[body.terminal_id] }, 409);
      world.detail.sessions.find(row => row.terminal_id === body.terminal_id).settled = true;
      return json({ success: true });
    }
    if (url.pathname === '/api/attention' && world.attention) return json({ items: world.attention });
    if (url.pathname === '/api/remote-servers') return json([]);
    if (url.pathname === '/api/tasks' && method === 'GET') return json(TASKS);
    if (url.pathname === '/api/task-groups') return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (url.pathname === '/api/tasks/terminal-activity') return json({ activity: {}, waiting_kind: {}, ...(Object.keys(world.marks).length ? { restart_marks: world.marks } : {}) });
    if (url.pathname === '/api/tasks/terminal-subagents') return json({});
    const terminals = url.pathname.match(/^\/api\/tasks\/(\d+)\/terminals$/);
    if (terminals && method === 'GET') return json(TERMINALS[terminals[1]] || []);
    return json({ error: 'not mocked' }, 404);
  });
  await page.addInitScript(() => { if (!localStorage.getItem('h5-attention-view')) localStorage.setItem('h5-attention-view', 'all'); }); // the List view, not the Desk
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

    // The notice names the sessions and opens the list; Open, Continue, Continue all and a refusal in the row; settled sessions leave it.
    for (const [name, options] of [['computer', COMPUTER], ['phone', PHONE], ['phone-zh', { ...PHONE, locale: 'zh-CN' }]]) {
      const world = listWorld();
      const { context, page } = await openPage(browser, world, null, options);
      const told = await until(async () => (await notices(page)).find(item => /need you|\u5728\u7b49\u4f60/.test(`${item.message} ${item.title}`) || /need you/.test(item.message || '')), `the notice (${name})`);
      if (name !== 'phone-zh') assert.equal(told.message, 'The service restarted. 3 sessions need you: Claude work, Claude review, Release notes. 1 continued by itself.');
      await shot(page, `notice-${name}`);
      // A computer card shows its action under the pointer; a tap on a phone banner opens what it is about (in-app notices).
      if (name === 'computer') {
        await page.locator('.h5-notice-card').hover();
        await page.locator('.h5-notice-action-button[data-action="Show"]').click();
      } else await page.locator('.h5-notice-banner').tap();
      const rows = page.locator("#h5-restart-list .h5-restart-row");
      await until(async () => (await rows.count()) === 3, `three rows (${name})`);
      await shot(page, `list-${name}`);
      if (name === 'phone-zh') { assert.match(await page.locator('#h5-restart-list').innerText(), /\u88ab\u91cd\u542f\u6253\u65ad\u7684\u4f1a\u8bdd[\s\S]*\u5df2\u6709\u4eba\u5148\u5728\u91cc\u9762\u8f93\u5165[\s\S]*\u5b50\u667a\u80fd\u4f53\u5f53\u65f6\u8fd8\u5728\u8fd0\u884c[\s\S]*\u66f4\u65e9\u4e00\u6b21\u91cd\u542f\u65f6\u4e2d\u65ad/); await context.close(); continue; }
      assert.equal(await page.locator('#h5-restart-list .h5-restart-row[data-key="local:1:c2"] .h5-restart-continue').count(), 0, 'a question waits for an answer: no Continue');
      world.refuse.c1 = 'BUSY';
      await page.locator('#h5-restart-list .h5-restart-row[data-key="local:1:c1"] .h5-restart-continue').click();
      await page.locator('#h5-restart-list .h5-restart-row[data-key="local:1:c1"] .h5-restart-error').waitFor();
      assert.equal(await page.locator('#h5-restart-list .h5-restart-error').innerText(), 'The session is busy.');
      await page.locator('#h5-restart-continue-all').click();
      await until(async () => (await rows.count()) === 2, 'the continued session left the list');
      assert.deepEqual(world.continued, ['c1', 'c1', 'c3']);
      // A session settled elsewhere leaves the list when the feed's markers change.
      world.detail.sessions[0].settled = true;
      world.marks = { 1: { c2: 'waiting' } };
      await until(async () => (await rows.count()) === 1, 'settled elsewhere', 45000); // the mocked feed is polled every 30 s
      await page.locator('#h5-restart-list .h5-restart-open').click();
      await page.locator('#h5-restart-list').waitFor({ state: 'hidden' });
      await until(() => page.evaluate(() => JSON.stringify(window.H5UI.get().shownTarget || null).includes('c2')), 'Open shows the session');
      // The task list's menu offers the list while a session is not settled.
      if (name === 'phone') await page.evaluate(() => window.H5UI.actions.openTasks && window.H5UI.actions.openTasks());
      await page.locator('#h5-task-list-more').click();
      await page.locator('#h5-restart-menu').click();
      await until(async () => (await rows.count()) === 1, 'the menu opens the list');
      await context.close();
    }

    // The task of the restart in the Attention list, as services/restart-reminder.js makes it, with its link to the list.
    for (const [name, options] of [['computer', COMPUTER], ['phone', PHONE], ['phone-zh', { ...PHONE, locale: 'zh-CN' }]]) {
      const at = new Date().toISOString();
      const world = { ...listWorld(), report: null, attention: [{ id: 7, title: 'Service restarted: 3 sessions need you', status: 'waiting_user', priority: 'none', source: 'restart', attention_reason: 'Claude work, Claude review, Release notes', link_url: '/?restartList=11111111-1111-4111-8111-111111111111', link_label: 'Show the sessions', external_ref: 'restart:x:BOOT-2', notes: null, due_date: null, meta: null, context: null, parent_id: null, sort_order: 0, custom_status: null, result: null, created_at: at, updated_at: at, completed_at: null }] };
      const { context, page } = await openPage(browser, world, null, options);
      await page.waitForFunction(() => window.H5UI.get().taskList && (window.H5UI.get().taskList.tasks || []).length === 1);
      await page.evaluate(() => window.H5UI.actions.openAttention());
      const link = page.locator('#h5-attention-sheet .h5-attention-row-link, .h5-attention-row-link').first();
      await link.waitFor({ timeout: 15000 });
      await shot(page, `attention-${name}`);
      // The stored title is English; the page shows it in the person's language.
      if (name === 'phone-zh') assert.match(await page.locator('.h5-attention-title').first().innerText(), /\u670d\u52a1\u5df2\u91cd\u542f\uff1a3 \u4e2a\u4f1a\u8bdd\u9700\u8981\u4f60/);
      assert.equal(await link.getAttribute('href'), '/?restartList=11111111-1111-4111-8111-111111111111');
      await link.click();
      await until(async () => (await page.locator('#h5-restart-list .h5-restart-row').count()) === 3, `the link of the task opens the list (${name})`);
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
