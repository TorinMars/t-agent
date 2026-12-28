// "Update all" and the absence of an automatic update, on the page (scripts/h5-shell/Update.jsx, UpdateDialog.jsx) in real Chromium, with the endpoints mocked:
// the Update dialog has no switch; the page never reloads by itself because of the old `auto_update` fields; after "Update all" for this machine, the page
// reloads once, silently, when the process was replaced. The minute poll and the 3 second poll run faster here (the timers are shortened in the page).
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const pageErrors = [];
const TASKS = [{ id: 1, title: 'Alpha', status: 'doing' }, { id: 2, title: 'Beta', status: 'doing' }];

const idleState = (over = {}) => ({ requested: false, supported: true, unsupported_reason: null, state: 'idle', action: null, waiting_for: [], quiet_until: null, last_error: null, ...over });
const statusOf = (over = {}) => ({ status: 'current', local_version: '1.0.0', remote_version: '1.0.0', boot_id: 'boot-a', install_type: 'git', is_update_admin: true, log: [], update_when_idle: idleState(), ...over });
const waitFor = async (check, what, ms = 4000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await new Promise(done => setTimeout(done, 20));
  }
};
const sleep = ms => new Promise(done => setTimeout(done, ms));

// The page, on a mocked server. server.status is what update-status answers; server.down makes it unreachable. navigations counts the loads of the page.
async function openPage(browser, { status = statusOf(), pollMs = 150, servers = [] } = {}) {
  const server = { status, down: false, reads: 0, navigations: 0, posts: [], servers, idleAsked: 0, presses: 0, restartAll: [], request: null };
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(({ pollMs: poll }) => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    const interval = window.setInterval;
    window.setInterval = (run, ms, ...rest) => interval(run, ms === 60000 ? poll : ms, ...rest);
    const timeout = window.setTimeout;
    window.setTimeout = (run, ms, ...rest) => timeout(run, ms === 3000 ? 120 : ms, ...rest);
    let hidden = false;
    Object.defineProperty(document, 'hidden', { get: () => hidden, configurable: true });
    window.setPageHidden = value => { hidden = value; document.dispatchEvent(new Event('visibilitychange')); };
    // The task and the terminal this page shows, as after a tap on them.
    localStorage.setItem('h5-task:local', '2');
    localStorage.setItem('h5-terminal:local:2', 'second');
  }, { pollMs });
  // Every press of the person (a click, a tap, a key), to count the presses of the flow.
  await page.exposeFunction('countPress', () => { server.presses += 1; });
  await page.addInitScript(() => { for (const type of ['click', 'keydown']) document.addEventListener(type, () => window.countPress(), true); });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const json = (body, code = 200) => route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') {
      if (request.isNavigationRequest()) server.navigations += 1;
      return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    }
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/api/system/update-status') {
      server.reads += 1;
      if (server.down) return route.abort('connectionrefused');
      if (server.flip) server.flip();
      return json(server.status);
    }
    if (pathname === '/api/system/check-update') return json(server.status);
    if (pathname === '/api/system/version') return json({ boot_id: server.status.boot_id });
    if (pathname === '/api/system/update-notified') return json({});
    if (pathname === '/api/system/apply-update') { server.status = { ...server.status, status: 'updating', stage: 'installing', message: 'Updating…' }; return json({ accepted: true }, 202); }
    if (pathname === '/api/system/update-when-idle') {
      server.idleAsked += 1;
      server.status = { ...server.status, update_when_idle: idleState({ requested: true, state: 'waiting', action: 'update', waiting_for: [{ code: 'terminal_running', count: 2 }] }) };
      return json({ ...server.status, requested: true });
    }
    // "Update all" makes one request on this machine's server; its answer is what the rows follow.
    if (pathname === '/api/system/restart-all') {
      if (request.method() === 'POST') {
        const body = JSON.parse(request.postData());
        server.restartAll.push(body);
        server.request = { mode: body.mode, phase: 'waiting', failed: null, dependents: [] };
      }
      const one = (id, name, count) => ({ id, name, linked: false, version: '1.0.0', state: 'ready', idle: false, busy: [{ code: 'terminal_running', count }] });
      const mine = server.status.status === 'available' ? one('local', 'This machine', 2) : { ...one('local', 'This machine', 0), state: 'done', idle: null };
      return json({ target: '2.0.0', self: mine, engines: server.servers.map(item => one(item.id, item.name, 1)), multi: false, quiet_minutes: 10, request: server.request, is_update_admin: true });
    }
    if (pathname === '/api/system/auto-update') { server.posts.push(pathname); return json({ error: 'not mocked' }, 404); }
    if (pathname === '/api/service-links') return json({ supported: true, links: [] });
    if (pathname === '/api/remote-servers') return json(server.servers);
    if (/^\/api\/remote-servers\/\d+\/check-update$/.test(pathname)) return json({ status: 'available', local_version: '1.0.0', remote_version: '2.0.0', install_type: 'git' });
    if (/^\/api\/remote-servers\/\d+\/update-when-idle$/.test(pathname)) return json({ status: 'available', local_version: '1.0.0', remote_version: '2.0.0', install_type: 'git', requested: true, update_when_idle: idleState({ requested: true, state: 'waiting', waiting_for: [{ code: 'terminal_running', count: 1 }] }) });
    if (/^\/api\/remote-servers\/\d+\/update-status$/.test(pathname)) return json({ status: 'available', local_version: '1.0.0', remote_version: '2.0.0', install_type: 'git', update_when_idle: idleState({ requested: true, state: 'waiting', waiting_for: [{ code: 'terminal_running', count: 1 }] }) });
    if (pathname === '/api/tasks') return json(TASKS);
    if (pathname === '/api/task-groups') return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json({});
    if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json([{ terminal_id: 'default', title: 'Terminal 1' }, { terminal_id: 'second', title: 'Terminal 2' }]);
    if (pathname === '/api/oss/config') return json({ enabled: false });
    if (/\/terminal\/ack$/.test(pathname)) return json({ success: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-update').waitFor({ state: 'attached' }); // the updater, in the navigation rail (hidden on a phone)
  await waitFor(() => server.reads >= 2, 'the first reads of update-status'); // the baseline is taken
  return { context, page, server };
}
// On a phone the update dialog opens from the header's More menu (Header.jsx `MoreMenu`).
const openDialog = async page => { await page.locator('#h5-header-more').click(); await page.locator('#h5-header-update').click(); await page.locator('#h5-update-dialog [role="dialog"]').waitFor(); };
const closeDialog = async page => { await page.locator('#h5-update-dismiss').click(); await page.locator('#h5-update-dialog').waitFor({ state: 'detached' }).catch(() => {}); await page.waitForFunction(() => !document.querySelector('.MuiModal-root:not(.MuiModal-hidden)')); };
const text = async (page, id) => (await page.locator(id).textContent());
const stayed = async (server, count, what, ms = 900) => { await sleep(ms); assert.equal(server.navigations, count, what); };
const PREVIOUS = { enabled: true, supported: true, state: 'idle', last_auto_version: '2.0.0', last_auto_at: '2026-11-10T03:04:00.000Z', last_auto_action: 'update', last_auto_boot: 'boot-a' };

const SCENARIOS = {
  async 'the dialog has no switch and says nothing about an automatic update, even from a server that still sends the old fields'(browser) {
    const { context, page } = await openPage(browser, { status: statusOf({ auto_update: PREVIOUS }) });
    await openDialog(page);
    await page.locator('#h5-update-versions').waitFor();
    assert.equal(await page.locator('#h5-update-auto, #h5-update-auto-switch, [id^="h5-update-auto-"]').count(), 0);
    assert.doesNotMatch(await text(page, '#h5-update-body'), /automatic/i);
    await context.close();
  },
  async 'a new process never reloads the page by itself, whatever the old fields say'(browser) {
    const { context, server } = await openPage(browser);
    // What an older server wrote after an automatic update: it used to reload the page, now it does not.
    server.status = statusOf({ boot_id: 'boot-b', local_version: '2.0.0', auto_update: { ...PREVIOUS, last_auto_version: '2.0.0', last_auto_boot: 'boot-a' } });
    await stayed(server, 1, 'a new version after an old automatic update');
    server.status = statusOf({ boot_id: 'boot-c', auto_update: { ...PREVIOUS, last_auto_action: 'restart', last_auto_boot: 'boot-b' } });
    await stayed(server, 1, 'a restart after an old automatic restart');
    assert.deepEqual(server.posts, [], 'the page never asks for the removed switch');
    await context.close();
  },
  async '"Update all" for this machine: the rows follow, and the page reloads once, silently, when the process was replaced'(browser) {
    const { context, page, server } = await openPage(browser, { status: statusOf({ status: 'available', remote_version: '2.0.0' }), servers: [{ id: 7, name: 'K01' }] });
    await openDialog(page);
    await page.locator('#h5-update-all').waitFor();
    await page.locator('#h5-update-all').click();
    await waitFor(() => server.restartAll.length === 1, 'asked once');
    await page.waitForFunction(() => /Waiting: 2 terminals running/.test((document.querySelector('[data-engine="local"] .h5-update-linked-state') || {}).textContent || ''));
    await page.waitForFunction(() => /Waiting: 1 terminal running/.test((document.querySelector('[data-engine="7"] .h5-update-linked-state') || {}).textContent || ''));
    await stayed(server, 1, 'nothing reloads while it waits');
    // The service updated itself later and came back as a new process; the Update dialog is still open and that is no reason to wait: the page reloads by
    // itself, so the person never has to close the dialog by hand.
    server.status = statusOf({ boot_id: 'boot-b', local_version: '2.0.0' });
    await waitFor(() => server.navigations === 2, 'the silent reload with the Update dialog still open');
    await stayed(server, 2, 'once only');
    // The presses of the whole flow, from "an update exists" to running the new version: More, Update, Update all.
    assert.equal(server.presses, 3, 'open (More, Update) then one press of the primary action');
    await context.close();
  },
  async 'another dialog or sheet still holds the silent reload back (only the Update dialog is exempt)'(browser) {
    const { context, page, server } = await openPage(browser, { status: statusOf({ status: 'available', remote_version: '2.0.0' }), servers: [{ id: 7, name: 'K01' }] });
    await openDialog(page);
    await page.locator('#h5-update-all').click();
    await waitFor(() => server.restartAll.length === 1, 'asked once');
    await closeDialog(page);
    await page.evaluate(() => { const modal = document.createElement('div'); modal.className = 'MuiModal-root'; modal.id = 'other-modal'; document.body.appendChild(modal); });
    server.status = statusOf({ boot_id: 'boot-b', local_version: '2.0.0' });
    await stayed(server, 1, 'another modal is open', 1200);
    await page.evaluate(() => document.getElementById('other-modal').remove());
    await waitFor(() => server.navigations === 2, 'the silent reload once it is gone');
    await context.close();
  },
  async 'with another engine to update the primary action is "Update all", focused, last; without one it is "Update now"'(browser) {
    const both = await openPage(browser, { status: statusOf({ status: 'available', remote_version: '2.0.0' }), servers: [{ id: 7, name: 'K01' }] });
    await openDialog(both.page);
    await both.page.locator('#h5-update-all').waitFor();
    await both.page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-update-all');
    assert.deepEqual(await both.page.locator('#h5-update-dialog [data-primary="true"]').evaluateAll(list => list.map(node => node.id)), ['h5-update-all']);
    assert.deepEqual(await both.page.locator('#h5-update-dialog .MuiDialogActions-root button').evaluateAll(list => list.map(node => node.id)), ['h5-update-dismiss', 'h5-update-now', 'h5-update-all'], 'the primary action is the last button');
    // The warning that running sessions end is on the dialog, above the action.
    assert.match(await text(both.page, '#h5-update-warning'), /interrupted/);
    await both.context.close();
    const alone = await openPage(browser, { status: statusOf({ status: 'available', remote_version: '2.0.0' }) });
    await openDialog(alone.page);
    await alone.page.locator('#h5-update-now').waitFor();
    await alone.page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-update-now');
    assert.deepEqual(await alone.page.locator('#h5-update-dialog [data-primary="true"]').evaluateAll(list => list.map(node => node.id)), ['h5-update-now']);
    assert.match(await text(alone.page, '#h5-update-warning'), /interrupted/);
    await alone.context.close();
  },
  async 'a restart nobody asked for leaves the page alone, also after "Update all" was pressed for another engine only'(browser) {
    const { context, page, server } = await openPage(browser, { status: statusOf({ status: 'current' }), servers: [{ id: 7, name: 'K01' }] });
    await openDialog(page);
    await page.locator('#h5-update-all').waitFor();
    await page.locator('#h5-update-all').click();
    await page.waitForFunction(() => /Waiting: 1 terminal running/.test((document.querySelector('[data-engine="7"] .h5-update-linked-state') || {}).textContent || ''));
    assert.equal(server.restartAll.length, 1);
    assert.equal(server.restartAll[0].mode, 'idle');
    await closeDialog(page);
    server.status = statusOf({ boot_id: 'boot-b', local_version: '2.0.0' });
    await stayed(server, 1, 'this machine was not asked to update');
    await context.close();
  },
  async 'the manual update flow keeps its own single reload'(browser) {
    const { context, page, server } = await openPage(browser, { status: statusOf({ status: 'available', remote_version: '2.0.0' }) });
    await openDialog(page);
    await page.locator('#h5-update-now').click();
    assert.equal(server.presses, 3, 'More, Update, Update now: nothing to confirm');
    await waitFor(() => server.status.status === 'updating', 'the update starts');
    server.status = statusOf({ status: 'current', stage: 'completed', boot_id: 'boot-b', local_version: '2.0.0' });
    await page.waitForFunction(() => /Update complete, reloading/.test((document.getElementById('h5-update-state') || {}).textContent || ''));
    assert.equal(server.navigations, 1, 'the silent path stands aside');
    await waitFor(() => server.navigations === 2, 'the reload of the manual flow');
    await stayed(server, 2, 'only that one');
    assert.equal(server.presses, 3, 'and no press after it: the page reloaded by itself');
    await context.close();
  },
  async 'a failed read polls fast until the service is back'(browser) {
    const { context, server } = await openPage(browser, { pollMs: 1500 });
    server.down = true;
    const before = server.reads;
    await waitFor(() => server.reads > before, 'a failed read', 2500);
    const failed = server.reads;
    await waitFor(() => server.reads - failed >= 3, 'three more reads while down, faster than the normal 1500 ms poll', 3000);
    server.down = false;
    await waitFor(() => server.reads - failed >= 4, 'it reads again once the service is back', 1500);
    await context.close();
  },
};

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const [name, run] of Object.entries(SCENARIOS)) {
      await run(browser);
      console.log(`  ok: ${name}`);
    }
  } finally {
    await browser.close();
  }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('Update all on the page passed.');
})().catch(error => { console.error(error); process.exit(1); });
