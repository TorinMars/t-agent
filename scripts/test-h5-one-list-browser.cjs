// The page without an Engine switch: the tasks of this machine and of every connected service are in ONE list, in real Chromium at phone and computer size with the routes mocked.
// Two services with the SAME task ids and titles, in one flat list (no section per service: each row has its device tag and `data-source`): each has its own rows; opening a task on each reaches that service's `tasksBase` and socket; expanding one leaves its twin
// closed; the actions of a row hit that row's service, whichever task is shown. Running counts add up, search finds both. An offline service
// adds no rows (or keeps the rows it had, with a muted tag), does not disturb the others and comes back on its own. New task with "Create on". A remembered remote task, and a fallback when it is offline or hidden.
// One service looks as it did. The Archived section across services. "Show in task list": hiding removes rows, counts and feeds, the last switch is disabled, it survives a reload.
// The header names the device of the shown task with the same engine tag as its row in the list (the DeviceTag pill, closed look), on this machine too,
// whenever the list tags its rows; one device without sorting names none (a remote one in plain text). It fits at 320px and keeps the header's height.
// The look of the list ("Task list look"): names as typed in two lines at most, the row buttons on hover or keyboard focus (one "⋯" on a touch screen), the
// status line of each session and the counts on the filter chips.
// H5_SHOT_DIR=<dir> saves screenshots of a list with two services.
const { chromium } = require('playwright');
const { openGroup: openSettingsGroup, engineActions } = require('./settings-test-helper.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const LOCAL_STREAM = '/api/tasks/terminal-activity/stream';
const REMOTE_STREAM = '/api/remote-servers/7/terminal-activity/stream';
const LOCAL_ID = '6c1d1c1e-0000-4000-8000-00000000000a';
const VPS_ID = '9f2b7a33-0000-4000-8000-00000000000b';
const GROUPS = [{ key: 'doing', name: 'In progress', sort_order: 1 }, { key: 'todo', name: 'To do', sort_order: 2 }];

function makeService(prefix, base) {
  return {
    prefix, base, offline: false, nextId: 100,
    tasks: [{ id: 1, title: 'Alpha', status: 'doing', work_dir: `/w${base}/alpha`, archived_at: null }, { id: 2, title: 'Beta', status: 'doing', work_dir: `/w${base}/beta`, archived_at: null }],
    archived: [{ id: 50, title: 'Old one', status: 'done', work_dir: '/w/old', archived_at: '2026-11-10 10:00:00' }],
    terminals: { 1: [{ terminal_id: 'default', title: 'Alpha shell' }], 2: [{ terminal_id: 'b1', title: 'Beta shell' }] },
    activity: {},
  };
}
// `ids`: the devices have instance ids and the server keeps the task order (the list can be sorted, so its rows are tagged even with one device).
function makeWorld({ remote = true, hiddenRoute = true, hidden = [], linked = false, ids = false } = {}) {
  const world = {
    remote, hiddenRoute, hidden, linked, ids, writes: [], reads: [], pageErrors: [],
    local: makeService('/api/tasks', 'local'),
    vps: makeService('/api/remote-servers/7/tasks', 'remote'),
  };
  world.lookup = pathname => {
    if (pathname.startsWith('/api/remote-servers/7/')) return world.vps;
    if (pathname.startsWith('/api/tasks') || pathname === '/api/task-groups') return world.local;
    return null;
  };
  return world;
}
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function serve(world, route) {
  const url = new URL(route.request().url());
  const pathname = url.pathname;
  const method = route.request().method();
  if (method !== 'GET') world.writes.push([method, pathname, route.request().postDataJSON()]);
  else world.reads.push(pathname);
  if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  // The scheduled tasks bound to what is deleted (docs/design/attention-prompt-schedules.md): none here.
  if (/\/attention\/bound$/.test(pathname)) return json(route, { items: [] });
  if (pathname === '/api/remote-servers') return json(route, world.remote ? [{ id: 7, name: 'VPS', status: 'online', base_url: 'http://10.0.0.7:14002', enabled: true, ...(world.ids ? { instance_id: VPS_ID } : {}) }] : []);
  if (world.ids && pathname === '/api/system/version') return json(route, { app_version: '2.103.0', boot_id: 'b1', engine_name: 'MacBook', instance_id: LOCAL_ID });
  if (world.ids && pathname === '/api/task-order') return json(route, { order: [], updated_at: 1 });
  if (pathname === '/api/service-links') return json(route, { supported: true, links: world.linked ? [{ id: 'l1', remote_server_id: 7, peer_url: 'http://peer.test', peer_name: 'VPS', role: 'initiator', online: true, state: 'online', shared: {} }] : [] });
  // The linked device has a tab in Settings (its own "Show in task list" switch is in the Info group of its tab).
  if (pathname === '/api/device-settings/devices') return json(route, { devices: world.remote ? [{ id: 7, name: 'VPS', online: true, supported: true, company_computer: false }] : [] });
  if (pathname === '/api/settings-sync') return json(route, { supported: true, scopes: {}, keys: [], peers: world.remote ? [{ name: 'VPS', online: true, supported: true, last_sync_at: new Date().toISOString(), last_error: null }] : [] });
  if (pathname === '/api/task-list/hidden-devices') {
    if (!world.hiddenRoute) return json(route, { error: 'not found' }, 404);
    if (method === 'PUT') {
      const list = route.request().postDataJSON().hidden;
      if (list.includes('local') && list.includes('remote:7')) return json(route, { error: 'LAST_DEVICE_VISIBLE' }, 400);
      world.hidden = list;
    }
    return json(route, { hidden: world.hidden });
  }
  const service = world.lookup(pathname);
  if (!service) return json(route, { error: 'not mocked' }, 404);
  if (service.offline) return json(route, { error: 'REMOTE_CONNECTION_FAILED' }, 502);
  if (pathname === '/api/task-groups' || pathname === '/api/remote-servers/7/task-groups') return json(route, GROUPS);
  if (pathname === '/api/remote-servers/7/info') return json(route, { capabilities: ['tasks:archive', 'terminal:control'] });
  if (pathname.endsWith('/terminal-activity')) return json(route, service.activity);
  if (pathname.endsWith('/terminal-subagents')) return json(route, {});
  const tail = pathname.slice(service.prefix.length);
  if (!tail && method === 'GET') return json(route, url.searchParams.get('archived') === '1' ? service.archived : service.tasks);
  if (!tail && method === 'POST') {
    const task = { id: service.nextId++, title: route.request().postDataJSON().title, status: 'doing', archived_at: null };
    service.tasks.push(task);
    service.terminals[task.id] = [];
    return json(route, task);
  }
  const hit = tail.match(/^\/(\d+)(?:\/(.+))?$/);
  if (!hit) return json(route, { error: 'not mocked' }, 404);
  const id = Number(hit[1]);
  const rest = hit[2];
  if (!rest && method === 'PUT') { Object.assign(service.tasks.find(item => item.id === id) || {}, route.request().postDataJSON()); return json(route, {}); }
  if (!rest && method === 'DELETE') { service.tasks = service.tasks.filter(item => item.id !== id); service.archived = service.archived.filter(item => item.id !== id); return json(route, { directory_deleted: false }); }
  if (rest === 'archive') { const row = service.tasks.find(item => item.id === id); service.tasks = service.tasks.filter(item => item.id !== id); service.archived.push({ ...row, archived_at: '2026-11-10 11:00:00' }); return json(route, {}); }
  if (rest === 'restore') { const row = service.archived.find(item => item.id === id); service.archived = service.archived.filter(item => item.id !== id); service.tasks.push({ ...row, archived_at: null }); return json(route, {}); }
  if (rest === 'terminal/ack') return json(route, {});
  if (rest === 'terminals' && method === 'GET') return json(route, service.terminals[id] || []);
  if (rest === 'terminals' && method === 'POST') { const row = { terminal_id: `new-${id}`, title: 'New terminal' }; (service.terminals[id] ||= []).push(row); return json(route, row); }
  if (/^terminals\/[^/]+$/.test(rest) && method === 'PATCH') return json(route, { title: route.request().postDataJSON().title });
  if (rest === 'terminal/control') return json(route, {});
  return json(route, { error: 'not mocked' }, 404);
}

// clock: the page runs on Playwright's clock (time still flows), so a test can jump over the page's slow timers with page.clock.fastForward().
async function open(browser, world, wide, { storage = {}, scale = 1, clock = false } = {}) {
  const context = await browser.newContext(wide ? { viewport: { width: 1280, height: 800 }, deviceScaleFactor: scale } : { viewport: { width: 390, height: 844 }, deviceScaleFactor: scale, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', error => world.pageErrors.push(error.message));
  await page.addInitScript(values => {
    for (const [key, value] of Object.entries(values)) { try { if (localStorage.getItem(key) === null) localStorage.setItem(key, value); } catch { /* ignore */ } }
    window.sockets = [];
    window.FakeSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.FakeSocket.OPEN = 1;
    window.FakeSocket.CONNECTING = 0;
    window.WebSocket = window.FakeSocket;
  }, storage);
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(world, route));
  if (clock) await page.clock.install();
  await page.goto(`${ORIGIN}/h5`);
  return { context, page };
}

function tools(page, wide) {
  const press = locator => (wide ? locator.click() : locator.tap());
  const section = key => page.locator(`#h5-task-list .h5-task[data-source="${key}"]`); // the rows of one service (the list has no sections)
  const row = (key, title) => section(key).locator('.h5-task-row').filter({ has: page.locator('.h5-task-title', { hasText: title }) });
  const sheet = async () => {
    // The page's own state decides, not the DOM: a sheet that is closing (a task was just opened) is still visible for a moment.
    if (!wide && !await page.evaluate(() => window.H5UI.get().tasksOpen)) await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tasks').waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  };
  const socketPath = () => page.evaluate(() => { const s = window.sockets.filter(item => item.readyState !== 3).at(-1); return s ? new URL(s.url).pathname : null; });
  // A terminal of each service stays warm, so the newest socket need not be the shown one: an open socket of that service is what can be said here (the header says which is shown).
  const waitSocket = expected => page.waitForFunction(want => window.sockets.some(item => item.readyState === 1 && new URL(item.url).pathname === want), expected);
  const shownName = () => page.locator('#h5-task-name').textContent();
  const service = async () => (await page.locator('#h5-task-service').count() ? page.locator('#h5-task-service').textContent() : null);
  // Opens the first session of a task of a service.
  const openTask = async (key, title) => {
    await sheet();
    const item = row(key, title).locator('.h5-task-item');
    if (await item.getAttribute('aria-expanded') !== 'true') await press(item);
    await press(section(key).locator(`.h5-terminal-list[aria-label="${title}"] .h5-terminal-main`).first());
    await page.waitForFunction(name => document.getElementById('h5-task-name').textContent === name, title);
    if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  };
  const taskMenu = async (key, title) => {
    await sheet();
    await press(row(key, title).locator('.h5-task-more'));
    await page.locator('#h5-session-menu-actions').first().waitFor();
    await page.waitForTimeout(250);
  };
  // The "⋯" of a task opens a menu under the button, like a session row's (TermMenu.jsx `SessionPopup`).
  const menuItem = text => page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: text });
  // New session of a row: its "+" on a computer; on a touch screen the row has no "+", so "New session" in its "⋯" menu.
  const addSession = async (key, title) => {
    if (wide) { await press(row(key, title).locator('.h5-task-add')); return; }
    await taskMenu(key, title);
    await press(menuItem('New session'));
  };
  const notice = wanted => page.waitForFunction(text => (window.H5UI.get().notice || {}).message === text, wanted);
  const openEngines = async () => {
    await page.evaluate(() => window.H5UI.actions.openSettings());
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    await openSettingsGroup(page, 'connection');
  };
  // The Info group of a device's tab ('local' or '7'): its own "Show in task list" switch.
  const openShown = async tab => {
    await page.evaluate(() => window.H5UI.actions.openSettings());
    await page.locator('#h5-settings').waitFor({ state: 'visible' });
    await openSettingsGroup(page, 'info', tab);
    await page.locator('#h5-shown-devices .h5-engine-visible').first().waitFor({ state: 'attached' });
  };
  const closeSettings = async () => { await page.evaluate(() => window.H5UI.actions.closeSettings()); await page.locator('#h5-settings').waitFor({ state: 'hidden' }); };
  return { press, section, row, sheet, socketPath, waitSocket, shownName, service, openTask, taskMenu, menuItem, addSession, notice, openEngines, openShown, closeSettings };
}
const lastWrite = (world, method, pathname) => world.writes.filter(([m, p]) => m === method && p === pathname).at(-1);
const count = (list, item) => list.filter(entry => entry === item).length;
const pushActivity = (page, url, snapshot) => page.waitForFunction(([u, s]) => window.activityStream.push(u, s), [url, snapshot]);

// Two services, the same ids and titles.
async function testTwoServices(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld();
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await t.row('local', 'Alpha').waitFor();
  await t.row('remote:7', 'Alpha').waitFor();
  assert.equal(await page.locator('#h5-engine').count(), 0, `${label}: no Engine selector`);
  assert.equal(await page.locator('.h5-source-header, .h5-source').count(), 0, `${label}: no section per service`);
  assert.deepEqual(await page.locator('#h5-task-list .h5-task .h5-device-tag').allTextContents(), ['This machine', 'This machine', 'VPS', 'VPS'], `${label}: one list, this machine first, each row with its device tag`);
  assert.equal(await page.locator('.h5-device-tag[data-offline]').count(), 0, `${label}: nobody is offline`);

  // Expanding one does not expand its twin.
  const localItem = t.row('local', 'Alpha').locator('.h5-task-item');
  const remoteItem = t.row('remote:7', 'Alpha').locator('.h5-task-item');
  await t.press(localItem);
  await page.waitForFunction(() => document.querySelector('.h5-task[data-source="local"] .h5-task-item').getAttribute('aria-expanded') === 'true');
  assert.equal(await remoteItem.getAttribute('aria-expanded'), 'false', `${label}: the twin stays closed`);
  await t.section('local').locator('.h5-terminal-list[aria-label="Alpha"]').waitFor();
  assert.ok(world.reads.includes('/api/tasks/1/terminals'), `${label}: the local task was read`);
  assert.ok(!world.reads.includes('/api/remote-servers/7/tasks/1/terminals'), `${label}: and not the twin`);
  await t.press(localItem); // closed again

  if (process.env.H5_SHOT_DIR) { await t.sheet(); await page.waitForTimeout(150); await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, `one-list-${wide ? 'wide' : '390'}.png`) }); }

  // Opening a task on each reaches the right socket and tasks base.
  await t.openTask('local', 'Alpha');
  await t.waitSocket('/terminal/ws');
  assert.equal(await t.service(), 'This machine', `${label}: the list tags its rows, so the header tags this machine too`);
  assert.equal(await page.locator('#h5-task-service > .h5-device-tag').count(), 1, `${label}: as a tag`);
  await t.openTask('remote:7', 'Alpha');
  await t.waitSocket('/api/remote-servers/7/terminal/ws');
  assert.equal(await t.service(), 'VPS', `${label}: the header names the service`);
  assert.ok(world.reads.includes('/api/remote-servers/7/tasks/1/terminals'), `${label}: its terminals were read there`);

  // The shown task is on VPS; actions on a row of this machine go to this machine.
  await t.taskMenu('local', 'Beta');
  await t.press(t.menuItem('Move to'));
  await t.press(page.locator('#h5-session-menu-actions [role="menuitemradio"]', { hasText: 'To do' }));
  await page.waitForFunction(() => document.querySelectorAll('#h5-session-menu-actions [role="menuitem"]').length === 0);
  await page.waitForFunction(() => window.H5UI.get().taskList.tasks.length === 4);
  await page.waitForTimeout(100);
  assert.deepEqual(lastWrite(world, 'PUT', '/api/tasks/2'), ['PUT', '/api/tasks/2', { status: 'todo' }], `${label}: move goes to the row's service`);
  assert.equal(lastWrite(world, 'PUT', '/api/remote-servers/7/tasks/2'), undefined, `${label}: and not to the shown one`);

  // Opening a task of this machine, an action on the remote twin goes to the remote one.
  await t.openTask('local', 'Alpha');
  await t.waitSocket('/terminal/ws');
  await t.taskMenu('remote:7', 'Beta');
  assert.match(await page.locator('#h5-session-menu-actions').getAttribute('aria-label'), /Beta · VPS/, `${label}: the menu names the service`);
  await t.press(t.menuItem('Archive'));
  await page.locator('#h5-task-dialog-ok').waitFor();
  await page.waitForFunction(() => !document.getElementById('h5-task-dialog-ok').disabled);
  await t.press(page.locator('#h5-task-dialog-ok'));
  await t.notice('Task archived');
  assert.ok(lastWrite(world, 'POST', '/api/remote-servers/7/tasks/2/archive'), `${label}: archive goes to the row's service`);
  assert.equal(lastWrite(world, 'POST', '/api/tasks/2/archive'), undefined, `${label}: the twin is untouched`);
  await t.row('remote:7', 'Beta').waitFor({ state: 'detached' });
  await t.row('local', 'Beta').waitFor();

  // "+" of a row of the other service adds a terminal there, opened through that service.
  await t.sheet();
  await t.addSession('remote:7', 'Alpha');
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Alpha' && document.getElementById('h5-task-service')?.textContent === 'VPS');
  assert.equal(await page.locator('#h5-new-session-task').textContent(), 'Alpha', `${label}: the New session dialog names the row's task`);
  assert.equal(await page.locator('#h5-new-session-service').textContent(), 'VPS', `${label}: and its service`);
  await t.press(page.locator('#h5-start-command-toggle')); // the note stands under the command line of Terminal
  await page.locator('#h5-start-command-note', { hasText: 'This computer needs an update to run a command at start' }).waitFor();
  await t.press(page.locator('#h5-new-session #h5-term-menu-actions button', { hasText: 'Terminal' }));
  await page.locator('#h5-new-session').waitFor({ state: 'detached' });
  if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); // creating a terminal closes the sheet of a phone
  await t.waitSocket('/api/remote-servers/7/terminal/ws');
  assert.ok(lastWrite(world, 'POST', '/api/remote-servers/7/tasks/1/terminals'), `${label}: "+" made the terminal on the row's service`);

  // The working directory of the other service's row. The dialog shows the service of that row.
  await t.taskMenu('local', 'Alpha');
  await t.press(t.menuItem('Edit working directory'));
  await page.locator('#h5-task-workdir').fill('/w/changed');
  await t.press(page.locator('#h5-task-dialog-ok'));
  await page.locator('#h5-task-dialog').waitFor({ state: 'detached' });
  assert.deepEqual(lastWrite(world, 'PUT', '/api/tasks/1'), ['PUT', '/api/tasks/1', { work_dir: '/w/changed' }], `${label}: working directory on the row's service`);

  // Delete from a row of the other service, shown task elsewhere.
  await t.taskMenu('remote:7', 'Alpha'); // the shown task
  await t.press(t.menuItem('Delete'));
  await page.locator('#h5-task-dialog-service').waitFor();
  assert.equal(await page.locator('#h5-task-dialog-service').textContent(), 'VPS', `${label}: the dialog names the service`);
  await t.press(page.locator('#h5-task-dialog-ok'));
  await page.locator('#h5-task-dialog').waitFor({ state: 'detached' });
  assert.ok(lastWrite(world, 'DELETE', '/api/remote-servers/7/tasks/1'), `${label}: delete went to the row's service`);
  assert.equal(lastWrite(world, 'DELETE', '/api/tasks/1'), undefined, `${label}: not to this machine`);
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Choose a session');
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function testActivity(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld();
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await t.row('remote:7', 'Alpha').waitFor();
  await page.waitForFunction(([a, b]) => window.activityStream.open(a) && window.activityStream.open(b), [LOCAL_STREAM, REMOTE_STREAM]);
  await pushActivity(page, LOCAL_STREAM, { activity: { 1: { default: 'running' } }, subagents: {} });
  await pushActivity(page, REMOTE_STREAM, { activity: { 2: { b1: 'done' } }, subagents: {} });
  await page.waitForFunction(() => Object.keys(window.H5UI.get().terminalActivity).length === 2);

  // Search covers both services.
  const search = page.locator('#h5-task-search-input');
  await search.fill('alpha');
  await t.row('local', 'Alpha').waitFor();
  await t.row('remote:7', 'Alpha').waitFor();
  assert.equal(await t.section('local').locator('.h5-task-row').count(), 1, `${label}: search keeps the matching task`);
  await search.fill('');
  await t.row('local', 'Alpha').waitFor();
  await t.row('remote:7', 'Beta').waitFor();

  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

// "Task list look" (docs/design/page-task-list.md): rows of one line (32px; 44px on a touch screen), a name as it was typed with the full name in `title`; on a computer a row's "+" and
// "⋯" are shown only on hover or keyboard focus, in a place kept for them; on a touch screen one 44px "⋯" whose menu starts with New session; the status
// line and dot of a running, a waiting and an idle session, from the pushed activity; the counts on the Running and Needs you chips.
const LONG_NAME = 'A long task name typed in sentence case that needs more than two lines in the narrow task list of the page';
async function testListLook(browser, wide) {
  const label = `${wide ? 'wide' : 'phone'} look`;
  const world = makeWorld();
  world.local.tasks[1].title = LONG_NAME;
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await t.row('remote:7', 'Beta').waitFor();
  await page.waitForFunction(([a, b]) => window.activityStream.open(a) && window.activityStream.open(b), [LOCAL_STREAM, REMOTE_STREAM]);
  await pushActivity(page, LOCAL_STREAM, { activity: { 1: { default: 'running' } }, subagents: {} });
  await pushActivity(page, REMOTE_STREAM, { activity: { 2: { b1: 'done' } }, subagents: {} });

  // The All / Running / Needs you chips are gone (2026-12-12): nothing is drawn between the search field and the list but the tabs' own row, and the list
  // shows every task of both services, running or not.
  await page.locator('#h5-task-list .h5-task[data-source="remote:7"]').first().waitFor();
  assert.equal(await page.locator('.h5-task-filters, [data-filter], .h5-filter-dot').count(), 0, `${label}: no filter chips`);
  assert.equal(await page.locator('#h5-tasks').getByText(/^(All|Running \d*|Needs you \d*)$/).count(), 0, `${label}: no chip texts`);
  assert.equal(await page.locator('#h5-task-list > .h5-task').count(), await page.evaluate(() => window.H5UI.get().taskList.tasks.length), `${label}: the list shows every task`);
  const searchBox = await page.locator('.h5-task-search').boundingBox();
  const listBox = await page.locator('#h5-task-list').boundingBox();
  assert.equal(Math.round(listBox.y - (searchBox.y + searchBox.height)), 0, `${label}: the list starts right under the search field, no gap where the chips were`);
  assert.ok(await page.locator('#h5-task-list-more').isVisible(), `${label}: List options stay at the end of the search row`);

  // The name as typed, on one line with an ellipsis, the full name in `title`.
  const title = t.row('local', 'A long task').locator('.h5-task-title');
  const look = await title.evaluate(node => { const style = getComputedStyle(node); return { transform: style.textTransform, weight: style.fontWeight, lines: node.getBoundingClientRect().height / parseFloat(style.lineHeight), clipped: node.scrollWidth > node.clientWidth, title: node.title, text: node.textContent }; });
  assert.equal(look.transform, 'none', `${label}: no capitals forced on the name`);
  assert.equal(look.weight, '500', `${label}: medium weight`);
  assert.ok(look.lines <= 1.05, `${label}: the long name takes one line (${look.lines})`);
  assert.ok(look.clipped, `${label}: the rest of the long name is cut`);
  assert.equal(look.title, LONG_NAME, `${label}: the full name is the title`);
  assert.equal(look.text, LONG_NAME, `${label}: the name is the typed text`);

  // The status line and dot of a running and of a waiting session.
  await t.press(t.row('local', 'Alpha').locator('.h5-task-item'));
  await t.press(t.row('remote:7', 'Beta').locator('.h5-task-item'));
  const sessionRow = (key, id) => t.section(key).locator(`.h5-terminal-row[data-session="${id}"]`);
  const state = async (key, id) => sessionRow(key, id).evaluate(node => { const word = node.querySelector('.h5-terminal-state') || node.querySelector('.h5-terminal-sub'); return ({ status: node.dataset.status, line: word?.textContent || '', color: word ? getComputedStyle(word).color : null, look: node.querySelector('.h5-ind').dataset.look }); });
  await sessionRow('local', 'default').waitFor();
  await sessionRow('remote:7', 'b1').waitFor();
  assert.deepEqual(await state('local', 'default'), { status: 'running', line: 'Running', color: 'rgb(129, 199, 132)', look: 'run' }, `${label}: a running session says so in green (the kind is hidden text)`);
  assert.deepEqual(await state('remote:7', 'b1'), { status: 'waiting', line: 'Needs you', color: 'rgb(255, 183, 77)', look: 'need' }, `${label}: a finished, unseen session needs the person, in orange`);
  assert.equal(await t.row('remote:7', 'Beta').locator('.h5-task-state').getAttribute('data-state'), 'waiting', `${label}: the task row has the waiting square`);
  // A question names its kind ("Two waiting kinds" in docs/design/terminals.md), in the same orange, even while a sub-agent runs; both count as Needs you.
  const kindLine = (kind, words) => page.waitForFunction(([want, text]) => {
    const row = document.querySelector('.h5-task[data-source="remote:7"] .h5-terminal-row[data-session="b1"]');
    return row && (row.dataset.waiting || null) === want && (row.querySelector('.h5-terminal-state') || row.querySelector('.h5-terminal-sub'))?.textContent === text;
  }, [kind, words]);
  await pushActivity(page, REMOTE_STREAM, { activity: { 2: { b1: 'done' } }, subagents: { 2: { b1: 1 } }, waiting_kind: { 2: { b1: 'select' } } });
  await kindLine('select', 'Needs you');
  assert.deepEqual(await state('remote:7', 'b1'), { status: 'waiting', line: 'Needs you', color: 'rgb(255, 183, 77)', look: 'need' }, `${label}: a question to answer says Needs you in orange, over a running sub-agent`);
  // The words are never cut: the name gives way, however long it is.
  const fits = await sessionRow('remote:7', 'b1').evaluate(node => {
    const name = node.querySelector('.h5-terminal-name');
    const word = node.querySelector('.h5-terminal-state');
    const before = name.textContent;
    name.textContent = 'A session with a very long name that cannot fit beside anything else at all';
    const answer = { word: word.scrollWidth <= word.clientWidth + 1 && word.getBoundingClientRect().right <= node.getBoundingClientRect().right, name: name.scrollWidth > name.clientWidth };
    name.textContent = before;
    return answer;
  });
  assert.deepEqual(fits, { word: true, name: true }, `${label}: "Needs you" is whole and the long name is cut`);
  await pushActivity(page, REMOTE_STREAM, { activity: { 2: { b1: 'done' } }, subagents: {}, waiting_kind: { 2: { b1: 'accept' } } });
  await kindLine('accept', 'Needs you');
  assert.equal((await state('remote:7', 'b1')).color, 'rgb(255, 183, 77)', `${label}: an approval says Needs you in the same orange`);
  await pushActivity(page, REMOTE_STREAM, { activity: { 2: { b1: 'done' } }, subagents: {} }); // an older Engine: no kinds, plain Needs you
  await kindLine(null, 'Needs you');
  await pushActivity(page, LOCAL_STREAM, { activity: {}, subagents: {} });
  await page.waitForFunction(() => document.querySelector('.h5-task[data-source="local"] .h5-terminal-row[data-session="default"]').dataset.status === 'idle');
  assert.equal((await state('local', 'default')).line, '', `${label}: an idle session shows its name only`);
  assert.equal(await sessionRow('local', 'default').locator('.h5-terminal-sub, .h5-terminal-state').count(), 0, `${label}: no second text`);
  assert.match(await sessionRow('local', 'default').locator('.h5-terminal-main').textContent(), /Terminal, Idle/, `${label}: the kind and the state are still read out`);
  // One height for a task row and a session row.
  const height = async locator => Math.round((await locator.boundingBox()).height);
  const rowHeight = wide ? 32 : 44;
  assert.equal(await height(sessionRow('local', 'default')), rowHeight, `${label}: a session row is ${rowHeight}px`);
  assert.equal(await height(sessionRow('remote:7', 'b1')), rowHeight, `${label}: with a state word too`);
  assert.equal(await height(t.row('local', 'Alpha')), rowHeight, `${label}: a task row is ${rowHeight}px`);
  assert.equal(await height(t.row('local', 'A long task')), rowHeight, `${label}: with a long name too`);
  assert.equal(await t.row('local', 'Alpha').locator('.h5-task-state').count(), 0, `${label}: a task with nothing running has no state square`);

  const add = t.row('local', 'Alpha').locator('.h5-task-add');
  const more = t.row('local', 'Alpha').locator('.h5-task-more');
  const opacity = locator => locator.evaluate(node => getComputedStyle(node.closest('.h5-task-acts') || node).opacity); // a computer fades the two together
  if (wide) {
    // Hidden at rest, shown on hover, in the same place: the name does not move or narrow.
    await page.mouse.move(1000, 700);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.h5-task[data-source="local"] .h5-task-add').closest('.h5-task-acts')).opacity === '0');
    assert.equal(await opacity(more), '0', `${label}: "⋯" is hidden at rest`);
    assert.equal(await page.locator('#h5-task-list .h5-task-more').count(), 4, `${label}: every row still has its "⋯" (reachable by Tab)`);
    const before = await t.row('local', 'Alpha').locator('.h5-task-title').boundingBox();
    await t.row('local', 'Alpha').locator('.h5-task-title').hover();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.h5-task[data-source="local"] .h5-task-add').closest('.h5-task-acts')).opacity === '1');
    assert.equal(await opacity(more), '1', `${label}: "⋯" shows on hover`);
    assert.deepEqual(await t.row('local', 'Alpha').locator('.h5-task-title').boundingBox(), before, `${label}: the buttons do not move the name`);
    assert.equal(await opacity(t.row('remote:7', 'Beta').locator('.h5-task-more')), '0', `${label}: other rows keep theirs hidden`);
    // Keyboard focus inside a row shows them too.
    await page.mouse.move(1000, 700);
    await t.row('remote:7', 'Beta').locator('.h5-task-item').focus();
    await page.keyboard.press('Tab');
    await page.waitForFunction(() => document.activeElement && document.activeElement.matches('.h5-task[data-source="remote:7"] .h5-task-add'));
    await page.waitForFunction(() => getComputedStyle(document.activeElement.closest('.h5-task-head').querySelector('.h5-task-acts')).opacity === '1');
    // Its "⋯" opens a menu under the button, without New session (the row has its "+").
    await t.press(more);
    await page.locator('#h5-session-menu-actions').waitFor();
    assert.equal(await t.menuItem('New session').count(), 0, `${label}: the menu of a computer has no New session`);
    await page.keyboard.press('Escape');
    await page.locator('#h5-session-menu-actions').waitFor({ state: 'detached' });
  } else {
    // One "⋯" of 44px, no "+"; its menu starts with New session.
    assert.equal(await add.isVisible(), false, `${label}: no "+" on a touch screen`);
    assert.equal(await opacity(more), '1', `${label}: "⋯" is always shown`);
    const box = await more.boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, `${label}: "⋯" is a 44px target (${box.width}x${box.height})`);
    await t.taskMenu('local', 'Alpha');
    assert.equal(await page.locator('#h5-session-menu-actions [role="menuitem"]').first().textContent(), 'New session', `${label}: the menu starts with New session`);
    await t.press(t.menuItem('New session'));
    await page.locator('#h5-new-session-task').waitFor();
    assert.equal(await page.locator('#h5-new-session-task').textContent(), 'Alpha', `${label}: for that task`);
    await t.press(page.locator('#h5-term-menu-cancel'));
    await page.locator('#h5-new-session').waitFor({ state: 'detached' });
  }
  if (process.env.H5_SHOT_DIR) { await t.sheet(); await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, `list-look-${wide ? 'wide' : '390'}.png`) }); }
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function testOfflineAndReturn(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld();
  world.vps.offline = true;
  const { context, page } = await open(browser, world, wide, { clock: true });
  const t = tools(page, wide);
  await t.sheet();
  await t.row('local', 'Alpha').waitFor();
  await page.waitForFunction(() => (window.H5UI.get().sources.find(item => item.key === 'remote:7') || {}).offline === true);
  assert.equal(await t.section('remote:7').count(), 0, `${label}: an offline service that never answered adds no rows`);
  assert.doesNotMatch(await page.locator('#h5-task-list').textContent(), /Could not/, `${label}: no error text`);
  assert.equal(await page.evaluate(url => window.activityStream.open(url), REMOTE_STREAM), false, `${label}: no feed while offline`);

  // It comes back by itself (the slow poll runs while the page is visible: every 30 s, jumped over here instead of waited out).
  world.vps.offline = false;
  await page.clock.fastForward(30000);
  await t.row('remote:7', 'Alpha').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('.h5-device-tag[data-offline]').count(), 0, `${label}: the Offline mark is gone`);
  await page.waitForFunction(url => window.activityStream.open(url), REMOTE_STREAM);

  // Going offline in use: a dropped feed reads the list again and marks it. A task of another service stays usable.
  await page.clock.fastForward(5200); // a failed feed reads the list at most every 5 s, and it was just read
  world.vps.offline = true;
  await page.evaluate(url => window.activityStream.drop(url), REMOTE_STREAM);
  await page.locator('.h5-task[data-source="remote:7"] .h5-device-tag[data-offline="true"]').first().waitFor({ timeout: 10000 });
  assert.equal(await t.section('remote:7').count(), 2, `${label}: its rows stay where they were, with a muted tag`);
  assert.match(await page.locator('.h5-task[data-source="remote:7"] .h5-device-tag').first().getAttribute('title'), /VPS · Offline/, `${label}: the tag says Offline`);
  await t.row('local', 'Alpha').waitFor();
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function testNewTask(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld();
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await t.row('remote:7', 'Alpha').waitFor();
  await t.press(page.locator('#h5-add-task'));
  await page.locator('#h5-new-task-on').waitFor();
  assert.deepEqual(await page.locator('#h5-new-task-on option').allTextContents(), ['This machine', 'VPS'], `${label}: the online services`);
  assert.equal(await page.locator('#h5-new-task-on').inputValue(), 'local', `${label}: this machine by default`);
  assert.match(await page.locator('#h5-new-task-dir-help').textContent(), /Leave empty to use the default/, `${label}: the local hint`);
  await page.locator('#h5-new-task-on').selectOption('remote:7');
  assert.match(await page.locator('#h5-new-task-dir-help').textContent(), /Absolute path on the remote engine/, `${label}: the hint follows the choice`);
  await page.fill('#h5-new-task-title', 'Made there');
  await t.press(page.locator('#h5-new-task button[type="submit"]'));
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Made there');
  await page.locator('#h5-new-task-dialog').waitFor({ state: 'detached' }); // the New task dialog closes once the task is made
  assert.deepEqual(lastWrite(world, 'POST', '/api/remote-servers/7/tasks'), ['POST', '/api/remote-servers/7/tasks', { title: 'Made there' }], `${label}: made on the chosen service`);
  assert.equal(lastWrite(world, 'POST', '/api/tasks'), undefined, `${label}: not on this machine`);
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function testOneService(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld({ remote: false });
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await page.locator('.h5-task-item', { hasText: 'Alpha' }).first().waitFor();
  assert.equal(await page.locator('.h5-device-tag').count(), 0, `${label}: no device tags with one service`);
  await t.press(page.locator('#h5-add-task'));
  await page.locator('#h5-new-task-title').waitFor();
  assert.equal(await page.locator('#h5-new-task-on').count(), 0, `${label}: no "Create on" with one service`);
  await t.press(page.locator('#h5-new-task-cancel'));
  await page.locator('#h5-new-task-dialog').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#h5-archived-toggle').count(), 1, `${label}: Archived is there`);
  await t.openEngines();
  await page.locator('#h5-engine-empty').waitFor();
  await openSettingsGroup(page, 'info');
  assert.equal(await page.locator('.h5-engine-visible').count(), 0, `${label}: the setting is absent with one device`);
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function testRemembered(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld();
  const { context, page } = await open(browser, world, wide, { storage: { 'h5-source': 'remote:7', 'h5-task:remote:7': '2', 'h5-task:local': '1' } });
  const t = tools(page, wide);
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Beta');
  await t.waitSocket('/api/remote-servers/7/terminal/ws');
  assert.equal(await t.service(), 'VPS', `${label}: the remembered remote task`);

  // The service went offline: this machine's remembered task, no error, no early socket left open to the offline one.
  world.vps.offline = true;
  await page.reload();
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Alpha');
  await t.waitSocket('/terminal/ws');
  assert.equal(await t.service(), 'This machine', `${label}: on this machine (the offline service is still listed, so the rows and the header are tagged)`);
  await page.waitForFunction(() => window.sockets.every(item => item.readyState === 3 || new URL(item.url).pathname === '/terminal/ws'));
  assert.equal(await page.locator('.h5-list-note').count(), 0, `${label}: no error in the list`);
  // Back online, the remembered service is tried again on the next load.
  world.vps.offline = false;
  await page.reload();
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Beta');
  await t.waitSocket('/api/remote-servers/7/terminal/ws');
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function testArchived(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld();
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await t.row('remote:7', 'Alpha').waitFor();
  await t.press(page.locator('#h5-archived-toggle'));
  await page.waitForFunction(() => document.querySelectorAll('.h5-archived-row').length === 2);
  const rows = page.locator('.h5-archived-row');
  const texts = await rows.allTextContents();
  assert.equal(texts.filter(text => text.includes('Old one')).length, 2, `${label}: the same archived task on each service`);
  assert.equal(await page.locator('.h5-archived-service').count(), 1, `${label}: only the other service is named`);
  assert.match(await page.locator('.h5-archived-service').textContent(), /VPS/);
  await t.press(page.locator('.h5-archived-row[data-ref="remote:7|50"] .h5-archived-restore'));
  await t.row('remote:7', 'Old one').waitFor();
  assert.ok(lastWrite(world, 'POST', '/api/remote-servers/7/tasks/50/restore'), `${label}: Restore on the row's service`);
  assert.equal(lastWrite(world, 'POST', '/api/tasks/50/restore'), undefined, `${label}: not on this machine`);
  await page.locator('.h5-archived-row[data-ref="local|50"]').waitFor();
  await t.press(page.locator('.h5-archived-row[data-ref="local|50"] .h5-archived-delete'));
  await page.locator('#h5-task-delete-text').waitFor();
  await t.press(page.locator('#h5-task-dialog-ok'));
  await page.locator('.h5-archived-row[data-ref="local|50"]').waitFor({ state: 'detached' });
  assert.ok(lastWrite(world, 'DELETE', '/api/tasks/50'), `${label}: Delete on the row's service`);
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function testHidden(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld({ linked: true });
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await t.row('remote:7', 'Alpha').waitFor();
  await page.waitForFunction(([a, b]) => window.activityStream.open(a) && window.activityStream.open(b), [LOCAL_STREAM, REMOTE_STREAM]);
  await pushActivity(page, LOCAL_STREAM, { activity: { 1: { default: 'running' } }, subagents: {} });
  await pushActivity(page, REMOTE_STREAM, { activity: { 2: { b1: 'running' } }, subagents: {} });
  await page.waitForFunction(() => Object.keys(window.H5UI.get().terminalActivity).length === 2);
  await t.openTask('remote:7', 'Alpha');
  await t.waitSocket('/api/remote-servers/7/terminal/ws');
  const opened = await page.evaluate(() => window.sockets.filter(item => item.readyState === 1).length);

  await t.openEngines();
  await page.locator('.h5-engine-row[data-engine="7"] .h5-engine-linked').waitFor();
  assert.equal((await engineActions(page, 7)).includes('h5-engine-edit'), false, `${label}: a linked row cannot be edited`);
  const remoteSwitch = page.locator('.h5-engine-visible[data-device="remote:7"] input');
  const localSwitch = page.locator('.h5-engine-visible[data-device="local"] input');
  // Each tab's Info group has the switch of its own device only: the linked device's in its tab, this machine's in "This device".
  await t.openShown('7');
  await remoteSwitch.waitFor({ state: 'attached' });
  assert.equal(await page.locator('.h5-engine-visible').count(), 1, `${label}: one switch in a tab`);
  assert.equal(await remoteSwitch.isChecked(), true, `${label}: shown by default`);
  assert.equal(await remoteSwitch.isDisabled(), false, `${label}: two devices can be switched`);
  await remoteSwitch.click();
  await page.waitForFunction(() => window.H5UI.get().hiddenDevices.keys.includes('remote:7'));
  assert.deepEqual(world.hidden, ['remote:7'], `${label}: saved on the service`);
  await t.openShown('local');
  await localSwitch.waitFor({ state: 'attached' });
  assert.equal(await localSwitch.isDisabled(), true, `${label}: the last visible device cannot be hidden`);
  await t.closeSettings();

  // Rows, count and feed go; the shown terminal stays until the person opens something else.
  await t.sheet();
  await t.row('local', 'Alpha').waitFor();
  assert.equal(await page.locator('.h5-task[data-source="remote:7"]').count(), 0, `${label}: its rows are gone`);
  assert.equal(await page.locator('.h5-device-tag').count(), 0, `${label}: this machine alone has no tags`);
  await page.waitForFunction(() => Object.keys(window.H5UI.get().terminalActivity).length === 1);
  await page.waitForFunction(url => !window.activityStream.open(url), REMOTE_STREAM);
  assert.equal(await t.service(), 'VPS', `${label}: the task keeps being shown`);
  assert.equal(await page.locator('#h5-task-service .h5-device-tag').count(), 0, `${label}: its device is not in the list: named in plain text, no tag`);
  assert.equal(await page.evaluate(() => window.sockets.filter(item => item.readyState === 1).length), opened, `${label}: its terminal stays connected`);
  // Search, the Archived section.
  await page.locator('#h5-task-search-input').fill('Alpha');
  assert.equal(await page.locator('.h5-task-row').count(), 1, `${label}: search leaves it out`);
  await page.locator('#h5-task-search-input').fill('');
  await t.press(page.locator('#h5-archived-toggle'));
  await page.waitForFunction(() => document.querySelectorAll('.h5-archived-row').length === 1);
  assert.equal(await page.locator('.h5-archived-service').count(), 0, `${label}: its archived rows are left out`);
  assert.ok(!world.reads.includes('/api/remote-servers/7/tasks?archived=1'), `${label}: and its archive is not read`);
  await t.openTask('local', 'Alpha');
  // Opening Alpha closes the phone's task sheet, and once its exit animation ends the page takes the sheet's history entry back off (back.mjs,
  // history.go). Wait for that: a reload sent while that history.go is pending is aborted (net::ERR_ABORTED).
  if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !(history.state && history.state.h5Layer));

  // A reload keeps it, and a hidden device's task is not the remembered selection.
  const opensBefore = await page.evaluate(() => window.activityStream.opens.length);
  world.reads.length = 0;
  world.writes.length = 0;
  // The page opens the first session of the shared Recent list ("Which session opens at start"): here the one of the hidden device, which is skipped; then what this window showed last.
  await page.evaluate(() => {
    localStorage.setItem('h5-task:local', '2');
    const cache = JSON.parse(localStorage.getItem('ta-page-state') || '{}');
    cache.state = { recent: [{ instance: '~remote:7', task: '1', terminal: 'default', title: 'Alpha shell', agent: null, used: Date.now() }], keys: (cache.state && cache.state.keys) || {} };
    cache.pending = { recent: {}, keys: {} };
    cache.imports = { recent: {}, keys: {} };
    cache.local = {};
    localStorage.setItem('ta-page-state', JSON.stringify(cache));
  });
  await page.reload();
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Beta');
  await t.waitSocket('/terminal/ws');
  assert.equal(await t.service(), null, `${label}: fell back to a visible device`);
  assert.equal(await page.locator('.h5-device-tag').count(), 0, `${label}: still hidden after a reload`);
  await page.waitForTimeout(200);
  assert.ok(!(await page.evaluate(() => window.activityStream.opens)).some(url => url.includes('/7/')), `${label}: no feed is opened for it after a reload`);
  assert.equal(count(world.reads, '/api/remote-servers/7/tasks/terminal-activity'), 0, `${label}: and it is not polled`);
  void opensBefore;

  // Shown again: rows, count and feed come back; the switch works from a reload.
  await t.openShown('7');
  await page.locator('.h5-engine-visible[data-device="remote:7"] input').click();
  await page.waitForFunction(() => !window.H5UI.get().hiddenDevices.keys.includes('remote:7'));
  await t.closeSettings();
  await t.sheet();
  await t.row('remote:7', 'Alpha').waitFor();
  assert.deepEqual([...new Set(await page.locator('.h5-device-tag').evaluateAll(nodes => nodes.map(node => node.dataset.source)))], ['local', 'remote:7'], `${label}: both devices tagged again`);
  await page.waitForFunction(url => window.activityStream.open(url), REMOTE_STREAM);
  await pushActivity(page, REMOTE_STREAM, { activity: { 2: { b1: 'running' } }, subagents: {} });
  await pushActivity(page, LOCAL_STREAM, { activity: { 1: { default: 'running' } }, subagents: {} });
  await page.waitForFunction(() => Object.keys(window.H5UI.get().terminalActivity).length === 2);

  // Hiding this machine, the service remains alone: no tags, only its rows.
  await t.openShown('local');
  await page.locator('.h5-engine-visible[data-device="local"] input').click();
  await page.waitForFunction(() => window.H5UI.get().hiddenDevices.keys.includes('local'));
  await t.openShown('7');
  assert.equal(await page.locator('.h5-engine-visible[data-device="remote:7"] input').isDisabled(), true, `${label}: the last visible one, the other way round`);
  await t.closeSettings();
  await t.sheet();
  await t.row('remote:7', 'Alpha').waitFor();
  assert.equal(await page.locator('.h5-task[data-source="local"]').count(), 0, `${label}: this machine can be hidden too`);
  assert.equal(await page.locator('.h5-device-tag').count(), 0, `${label}: one device left: no tags`);
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function testOlderServer(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld({ hiddenRoute: false });
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await t.row('remote:7', 'Alpha').waitFor();
  await t.openEngines();
  await page.locator('.h5-engine-row[data-engine="7"]').waitFor();
  await openSettingsGroup(page, 'info');
  assert.equal(await page.locator('.h5-engine-visible').count(), 0, `${label}: an older server has no switches`);
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

// The header's device tag: the same pill as the row's tag in the list (same colour from the instance id, same size, border, font and short name), in its
// closed look; it fits a 320px phone without wrapping and keeps the header as tall as without it. One device and no sorting: no tag in the header.
const TAG_LOOK = node => { const style = getComputedStyle(node); const box = node.getBoundingClientRect(); return { text: node.textContent, color: node.dataset.color, fg: style.color, bg: style.backgroundColor, border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`, radius: style.borderTopLeftRadius, font: `${style.fontSize} ${style.fontWeight} ${style.lineHeight}`, padding: `${style.paddingLeft} ${style.paddingRight}`, height: box.height, expanded: node.dataset.expanded || null }; };
async function testHeaderTag(browser) {
  const label = 'header tag';
  const { tagColorIndex } = await import('./h5-shell/task-order.mjs');
  const world = makeWorld({ ids: true });
  const { context, page } = await open(browser, world, false, { scale: 3 });
  const t = tools(page, false);
  const header = () => page.evaluate(() => {
    const bar = document.querySelector('.h5-header');
    const button = document.getElementById('h5-open-tasks');
    const name = document.getElementById('h5-task-name');
    const session = document.getElementById('h5-session-name');
    return {
      height: bar.getBoundingClientRect().height, overflow: bar.scrollWidth - bar.clientWidth, buttonOverflow: button.scrollWidth - button.clientWidth,
      nameHeight: name.getBoundingClientRect().height, nameLines: Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)),
      subline: document.querySelector('.h5-task-subline').getBoundingClientRect().height, sessionWidth: session.getBoundingClientRect().width,
      sessionRight: session.getBoundingClientRect().right, buttonRight: button.getBoundingClientRect().right, sublineRight: document.querySelector('.h5-task-subline').getBoundingClientRect().right,
    };
  });
  const plain = await header(); // no task shown yet: no tag
  await t.sheet();
  await t.row('remote:7', 'Beta').waitFor();
  const rowLook = await t.row('remote:7', 'Beta').locator('.h5-device-tag').evaluate(TAG_LOOK); // a closed row of VPS
  const localLook = await t.row('local', 'Beta').locator('.h5-device-tag').evaluate(TAG_LOOK);
  await t.openTask('remote:7', 'Alpha');
  await page.waitForFunction(() => document.querySelector('#h5-task-service > .h5-device-tag'));
  const tag = await page.locator('#h5-task-service > .h5-device-tag').evaluate(TAG_LOOK);
  assert.equal(await t.service(), 'VPS', `${label}: the header tags the device`);
  assert.equal(Number(tag.color), tagColorIndex(VPS_ID), `${label}: in the colour of its instance id`);
  assert.deepEqual(tag, rowLook, `${label}: the same pill as the row's tag in the list`);
  assert.equal(tag.expanded, null, `${label}: in its closed look`);
  assert.equal(tag.height, 20, `${label}: 20px high`);
  assert.equal(await page.locator('#h5-task-service > .h5-device-tag').getAttribute('title'), 'VPS', `${label}: the full name is its title`);
  assert.equal(await page.locator('#h5-session-name').textContent(), 'Alpha shell', `${label}: followed by the session name`);
  const withTag = await header();
  assert.ok(Math.abs(withTag.height - plain.height) < 1, `${label}: the header keeps its height (${withTag.height} / ${plain.height})`);
  assert.ok(withTag.overflow <= 0 && withTag.buttonOverflow <= 0 && withTag.nameLines === 1, `${label}: nothing wraps or overflows at 390 (${JSON.stringify(withTag)})`);
  if (process.env.H5_SHOT_DIR) { fs.mkdirSync(process.env.H5_SHOT_DIR, { recursive: true }); await page.locator('.h5-header').screenshot({ path: path.join(process.env.H5_SHOT_DIR, 'header-tag-390.png') }); }
  // This machine's task: its own tag.
  await t.openTask('local', 'Beta');
  await page.waitForFunction(() => document.querySelector('#h5-task-service > .h5-device-tag')?.dataset.source === 'local');
  const local = await page.locator('#h5-task-service > .h5-device-tag').evaluate(TAG_LOOK);
  assert.equal(local.text, 'MacBook', `${label}: this machine by its engine name`);
  assert.equal(Number(local.color), tagColorIndex(LOCAL_ID), `${label}: in its colour`);
  assert.deepEqual({ ...local, expanded: null }, { ...localLook, expanded: null }, `${label}: the same pill as its row`);
  // 320px: one line each, no overflow, the session name still shown beside the tag.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.waitForTimeout(150);
  const narrow = await header();
  assert.ok(narrow.overflow <= 0 && narrow.buttonOverflow <= 0 && narrow.nameLines === 1, `${label}: nothing wraps or overflows at 320 (${JSON.stringify(narrow)})`);
  assert.ok(narrow.subline <= 21 && narrow.sessionWidth > 20 && narrow.sessionRight <= narrow.sublineRight + 0.5, `${label}: the tag and the session name on one line at 320 (${JSON.stringify(narrow)})`);
  assert.ok(Math.abs(narrow.height - plain.height) < 1, `${label}: the same height at 320`);
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();

  // One device, no sorting (an older server): the list has no tags, nor has the header.
  const alone = makeWorld({ remote: false });
  const one = await open(browser, alone, false);
  const o = tools(one.page, false);
  await o.openTask('local', 'Alpha');
  assert.equal(await one.page.locator('.h5-header .h5-device-tag').count(), 0, `${label}: one device: no tag in the header`);
  assert.equal(await o.service(), null, `${label}: and no device named`);
  assert.deepEqual(alone.pageErrors, [], `${label}: no page errors (one device)`);
  await one.context.close();
}

// List choices ("List choices" in docs/design/shared-page-state.md; the page-state route is not mocked, so the values stay in this browser's cache): the session
// search finds a session under a task that is closed and shows that task with the session; the filter and the opened tasks survive closing the sheet and a reload.
async function testListChoices(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld({ ids: true });
  world.local.terminals[2] = [{ terminal_id: 'b1', title: 'Beta shell' }, { terminal_id: 'b2', title: 'Zeta build' }];
  world.vps.terminals[1] = [{ terminal_id: 'v1', title: 'Remote omega' }];
  let { context, page } = await open(browser, world, wide, { clock: true });
  let t = tools(page, wide);
  await t.sheet();
  const beta = () => t.row('local', 'Beta').locator('.h5-task-item');
  await t.row('local', 'Beta').waitFor();
  assert.equal(await beta().getAttribute('aria-expanded'), 'false', `${label}: Beta is closed`);
  // A search finds a session of a closed task on either service, and shows the task with that session.
  const search = page.locator('#h5-task-search-input');
  await search.fill('zeta');
  await page.locator('#h5-task-list .h5-task[data-source="local"] .h5-terminal-name', { hasText: 'Zeta build' }).waitFor();
  assert.equal(await page.locator('#h5-task-list .h5-list-note', { hasText: 'No matching sessions' }).count(), 0, `${label}: a match inside a closed task is found`);
  assert.equal(await t.row('local', 'Alpha').count(), 0, `${label}: the other tasks are filtered out`);
  await search.fill('omega');
  await page.locator('#h5-task-list .h5-task[data-source="remote:7"] .h5-terminal-name', { hasText: 'Remote omega' }).waitFor();
  await search.fill('nothing like it');
  await page.locator('#h5-task-list .h5-list-note', { hasText: 'No matching sessions' }).waitFor();
  await search.fill('');
  await t.row('local', 'Alpha').waitFor();
  assert.equal(await beta().getAttribute('aria-expanded'), 'false', `${label}: the search did not leave Beta open`);
  assert.equal(await page.locator('.h5-task[data-source="local"] .h5-terminal-name', { hasText: 'Zeta build' }).count(), 0, `${label}: its sessions go with the search`);
  // The search text does not survive closing the sheet.
  await search.fill('x');
  if (!wide) { await page.locator('#h5-close-tasks').tap(); await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); await t.sheet(); }
  if (!wide) assert.equal(await page.locator('#h5-task-search-input').inputValue(), '', `${label}: the search text is not kept`);
  await page.locator('#h5-task-search-input').fill('');
  // An opened task stays open after a reload.
  await t.press(beta());
  await page.waitForFunction(() => document.querySelector('.h5-task[data-source="local"]:nth-of-type(2) .h5-task-item, .h5-task[data-source="local"] .h5-task-item') !== null);
  await page.locator('.h5-terminal-list[aria-label="Beta"] .h5-terminal-name', { hasText: 'Zeta build' }).waitFor();
  await page.clock.runFor(1200); // the page state is sent 800 ms after a change (a timer, run ahead on the page clock); here it stays in this browser's cache
  await page.reload();
  t = tools(page, wide);
  await t.sheet();
  await page.locator('.h5-terminal-list[aria-label="Beta"] .h5-terminal-name', { hasText: 'Zeta build' }).waitFor();
  assert.equal(await beta().getAttribute('aria-expanded'), 'true', `${label}: Beta is still open after a reload`);
  // Closing it is kept too.
  await t.press(beta());
  await page.waitForFunction(() => document.querySelector('.h5-terminal-list[aria-label="Beta"]') === null);
  await page.waitForTimeout(300);
  await page.reload();
  t = tools(page, wide);
  await t.sheet();
  await t.row('local', 'Beta').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await beta().getAttribute('aria-expanded'), 'false', `${label}: closed stays closed after a reload`);
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

// The keyboard of the search ("Quick switcher" in docs/design/page-task-list.md): the first matching session is highlighted, Down / Up move through the matches and
// wrap, Enter opens the highlighted session (also of a task that was closed) and clears the search, Escape clears first; the caption is on the wide layout only.
async function testSearchKeys(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld();
  world.local.terminals[2] = [{ terminal_id: 'b1', title: 'Beta shell' }, { terminal_id: 'b2', title: 'Zeta build' }, { terminal_id: 'b3', title: 'Zeta tests' }];
  world.vps.terminals[1] = [{ terminal_id: 'v1', title: 'Remote zeta' }];
  const { context, page } = await open(browser, world, wide);
  const t = tools(page, wide);
  await t.sheet();
  await t.row('local', 'Beta').waitFor();
  const search = page.locator('#h5-task-search-input');
  const hot = () => page.locator('.h5-terminal-row[data-hot="true"] .h5-terminal-name').allTextContents();
  const typed = async text => { await search.focus(); await search.fill(text); await page.locator('#h5-task-list .h5-terminal-name', { hasText: 'Remote zeta' }).waitFor(); };
  if (wide) {
    // Cmd/Ctrl+K opens the search and command bar, not this field (the field is for the list; click it).
    await page.locator('body').click({ position: { x: 900, y: 400 } });
    await page.keyboard.press('ControlOrMeta+k');
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-command-input');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('h5-command-input'));
  }
  assert.equal(await page.locator('#h5-task-search-keys').count(), 0, `${label}: no caption without text`);
  await typed('zeta');
  assert.deepEqual(await hot(), ['Zeta build'], `${label}: the first match is highlighted, in a task that was closed`);
  assert.equal(await page.locator('#h5-task-search-keys').count(), wide ? 1 : 0, `${label}: the caption is on the wide layout only`);
  if (wide) assert.equal((await page.locator('#h5-task-search-keys').textContent()).trim(), '\u2191 \u2193 to move \u00B7 Enter to open \u00B7 Esc to close');
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await hot(), ['Zeta tests'], `${label}: Down moves to the next match`);
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await hot(), ['Remote zeta'], `${label}: Down goes on into the next task`);
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await hot(), ['Zeta build'], `${label}: Down wraps to the first`);
  await page.keyboard.press('ArrowUp');
  assert.deepEqual(await hot(), ['Remote zeta'], `${label}: Up wraps to the last`);
  await page.keyboard.press('ArrowUp');
  // Enter opens the highlighted session and clears the search.
  await page.keyboard.press('Enter');
  assert.equal(await search.inputValue().catch(() => ''), '', `${label}: the search is cleared`);
  await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Beta');
  if (wide) {
    await page.locator('.h5-terminal-main[aria-current="true"] .h5-terminal-name', { hasText: 'Zeta tests' }).waitFor();
    // Escape: the first press clears the text, the field keeps the focus.
    await search.focus();
    await search.fill('zeta');
    await page.keyboard.press('Escape');
    assert.equal(await search.inputValue(), '', `${label}: Escape clears the text first`);
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.id), 'h5-task-search-input', `${label}: the field keeps the focus`);
    // No result: the existing message, and Enter does nothing.
    await search.fill('no such session');
    await page.locator('#h5-task-list .h5-list-note', { hasText: 'No matching sessions' }).waitFor();
    await page.keyboard.press('Enter');
    assert.equal(await search.inputValue(), 'no such session', `${label}: Enter with no result does nothing`);
  } else {
    // A phone: the field works as before, without a caption; Enter on a hardware keyboard opens the first result.
    await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
    await t.sheet();
    await search.fill('zeta');
    await page.locator('#h5-task-list .h5-terminal-name', { hasText: 'Remote zeta' }).waitFor();
    await search.focus();
    assert.equal(await page.locator('#h5-task-search-keys').count(), 0, `${label}: no caption on a phone`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('h5-task-name').textContent === 'Beta');
  }
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

// "Start with" of the New task dialog ("New task starts with a session" in docs/design/page-task-list.md): the task opens with that session; the choice is remembered
// (the shared key `h5-create-start`); a kind the chosen service cannot run is not offered and falls back to Claude; Nothing starts no session.
async function testStartWith(browser, wide) {
  const label = wide ? 'wide' : 'phone';
  const world = makeWorld();
  const { context, page } = await open(browser, world, wide, { clock: true });
  const t = tools(page, wide);
  const terminalWrites = () => world.writes.filter(([method, pathname]) => method === 'POST' && /\/terminals$/.test(pathname));
  const settle = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  const create = async (title, start, on = 'local') => {
    await settle();
    await t.sheet();
    await t.press(page.locator('#h5-add-task'));
    await page.locator('#h5-new-task-start').waitFor();
    if (on !== 'local') await page.locator('#h5-new-task-on').selectOption(on);
    if (start) await page.locator('#h5-new-task-start').selectOption(start);
    await page.fill('#h5-new-task-title', title);
    await t.press(page.locator('#h5-new-task button[type="submit"]'));
    await page.locator('#h5-new-task-dialog').waitFor({ state: 'detached' });
    await page.waitForFunction(name => document.getElementById('h5-task-name').textContent === name, title);
  };
  await t.sheet();
  await t.press(page.locator('#h5-add-task'));
  await page.locator('#h5-new-task-start').waitFor();
  assert.deepEqual(await page.locator('#h5-new-task-start option').allTextContents(), ['Claude session (chat)', 'Terminal', 'Nothing'], `${label}: the kinds of this machine`);
  assert.equal(await page.locator('#h5-new-task-start').inputValue(), 'claude', `${label}: Claude session by default`);
  assert.equal((await page.locator('#h5-new-task-start-help').textContent()).trim(), 'Remembered for next time');
  // A linked service offers the same kinds.
  await page.locator('#h5-new-task-on').selectOption('remote:7');
  await page.waitForFunction(() => document.querySelectorAll('#h5-new-task-start option').length === 3);
  assert.deepEqual(await page.locator('#h5-new-task-start option').allTextContents(), ['Claude session', 'Terminal', 'Nothing'], `${label}: the kinds of a linked service`);
  await t.press(page.locator('#h5-new-task-cancel'));
  await page.locator('#h5-new-task-dialog').waitFor({ state: 'detached' });
  // The default starts a Claude session at once.
  await create('Task one', null);
  await page.waitForFunction(() => true);
  await pollTerminal(world, terminalWrites, 1);
  assert.deepEqual(terminalWrites().at(-1)[2], { agent: 'claude', ui: 'chat' }, `${label}: the default starts a Claude session`);
  // Terminal: remembered for next time.
  await create('Task two', 'terminal');
  await pollTerminal(world, terminalWrites, 2);
  assert.deepEqual(terminalWrites().at(-1)[2], {}, `${label}: a plain terminal`);
  await t.sheet();
  await t.press(page.locator('#h5-add-task'));
  await page.locator('#h5-new-task-start').waitFor();
  assert.equal(await page.locator('#h5-new-task-start').inputValue(), 'terminal', `${label}: the choice is remembered`);
  await t.press(page.locator('#h5-new-task-cancel'));
  await page.locator('#h5-new-task-dialog').waitFor({ state: 'detached' });
  // Nothing: no session is started.
  await create('Task three', 'none');
  await page.waitForTimeout(400);
  assert.equal(terminalWrites().length, 2, `${label}: Nothing starts no session`);
  // The choice is kept after a reload; a saved kind the page no longer has falls back to Claude.
  await page.clock.runFor(1000); // the page state is sent 800 ms after a change (a timer, run ahead on the page clock); here it stays in this browser's cache
  await page.reload();
  await t.sheet();
  await t.press(page.locator('#h5-add-task'));
  await page.locator('#h5-new-task-start').waitFor();
  assert.equal(await page.locator('#h5-new-task-start').inputValue(), 'none', `${label}: remembered after a reload`);
  await t.press(page.locator('#h5-new-task-cancel'));
  await page.locator('#h5-new-task-dialog').waitFor({ state: 'detached' });
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();

  const oldWorld = makeWorld();
  const old = await open(browser, oldWorld, wide, { storage: { 'h5-create-start': 'opencode' } });
  const u = tools(old.page, wide);
  await u.sheet();
  await u.press(old.page.locator('#h5-add-task'));
  await old.page.locator('#h5-new-task-start').waitFor();
  assert.equal(await old.page.locator('#h5-new-task-start').inputValue(), 'claude', `${label}: a saved kind the page no longer has (opencode) falls back to Claude`);
  assert.deepEqual(oldWorld.pageErrors, [], `${label}: and is no error`);
  await old.context.close();
}
// The four looks of a session ("The state of a session" in docs/design/page-task-list.md) on the task list's tiles, the task row's end square, the header's
// tile and the Recent rows: no border (no process), a green line (a live, quiet one), a travelling arc (running) and a breathing orange border (needs
// the person); no dot anywhere; with reduced motion nothing moves and the four still differ. H5_SHOT_DIR saves them at real size and at 4x.
async function testStateLooks(browser, wide, scale = 1) {
  const label = `${wide ? 'wide' : 'phone'} looks`;
  const world = makeWorld({ remote: false });
  world.local.terminals[1] = [{ terminal_id: 'default', title: 'Old shell' }, { terminal_id: 'c1', title: 'Quiet shell' }, { terminal_id: 'c2', title: 'Build and watch', agent: 'claude' }, { terminal_id: 'c3', title: 'Review changes', agent: 'claude' }];
  const { context, page } = await open(browser, world, wide, { scale });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const t = tools(page, wide);
  await t.sheet();
  await t.press(t.row('local', 'Alpha').locator('.h5-task-item'));
  const snapshot = { activity: { 1: { c2: 'running', c3: 'done' } }, subagents: {}, live: { 1: ['c1', 'c2', 'c3'] } };
  await pushActivity(page, LOCAL_STREAM, snapshot);
  // Each session is opened once (the Recent list is made of them), the running one last.
  for (const id of ['default', 'c1', 'c3', 'c2']) {
    await t.sheet();
    await t.press(t.section('local').locator(`.h5-terminal-row[data-session="${id}"] .h5-terminal-main`));
    await page.waitForFunction(want => window.H5UI.get().shownTarget?.terminalId === want, id);
    await pushActivity(page, LOCAL_STREAM, snapshot);
    if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
  }
  const border = scope => page.evaluate(selector => {
    const node = document.querySelector(selector);
    const ind = node.querySelector('.h5-ind');
    const style = getComputedStyle(ind);
    const arc = getComputedStyle(ind, '::before');
    return { look: ind.dataset.look, line: parseFloat(style.borderTopWidth) ? `${style.borderTopWidth} ${style.borderTopColor}` : null,
      motion: [style.animationName, arc.animationName].filter(name => name !== 'none').join() || null, arc: arc.backgroundImage.startsWith('conic-gradient') };
  }, scope);
  const headerTile = () => border('.h5-header-tile');
  if (process.env.H5_SHOT_DIR) {
    fs.mkdirSync(process.env.H5_SHOT_DIR, { recursive: true });
    await page.locator('.h5-header').screenshot({ path: path.join(process.env.H5_SHOT_DIR, `looks-header-${wide ? 'wide' : '390'}-${scale}x.png`) });
  }
  assert.equal((await headerTile()).motion, 'h5-ind-turn', `${label}: the header tile of a running session has the travelling arc`);
  assert.equal(await page.locator('.h5-header .h5-header-tile .h5-terminal-icon.claude').count(), 1, `${label}: it is the session's kind tile`);
  await t.sheet();
  const LIST = '.h5-terminal-row[data-session="ID"]';
  const RECENT = '.h5-recent-row[data-key="local|1|ID"]';
  const looks = async scope => { const out = []; for (const id of ['default', 'c1', 'c2', 'c3']) out.push(await border(scope.replace('ID', id))); return out; };
  const four = moving => [
    { look: 'off', line: null, motion: null, arc: false },
    { look: 'open', line: '1px rgb(102, 187, 106)', // Chromium computes a 1.5px border as 1px
      motion: null, arc: false },
    { look: 'run', line: null, motion: moving ? 'h5-ind-turn' : null, arc: true },
    { look: 'need', line: '2px rgb(255, 167, 38)', motion: moving ? 'h5-ind-breathe' : null, arc: false },
  ];
  assert.deepEqual(await looks(LIST), four(true), `${label}: the four borders on the task list`);
  assert.equal(await page.locator('.h5-terminal-dot, .h5-task-dot, .h5-header-dot').count(), 0, `${label}: no dot is left`);
  const spoken = id => t.section('local').locator(`.h5-terminal-row[data-session="${id}"] .h5-terminal-main`).textContent();
  assert.match(await spoken('default'), /Terminal, Idle/, `${label}: grey is read out as Idle`);
  assert.match(await spoken('c1'), /Terminal, Session open/, `${label}: green has its own word`);
  const square = await t.row('local', 'Alpha').locator('.h5-task-state').evaluate(node => ({ width: node.getBoundingClientRect().width, look: node.querySelector('.h5-ind').dataset.look, motion: getComputedStyle(node.querySelector('.h5-ind')).animationName }));
  assert.deepEqual(square, { width: 12, look: 'need', motion: 'h5-ind-breathe' }, `${label}: the task row's end square breathes while a session needs the person`);
  // The ring lies around the tile and inside the row.
  const boxes = await page.evaluate(() => {
    const row = document.querySelector('.h5-terminal-row[data-session="c2"]');
    const [a, tile, line] = [row.querySelector('.h5-ind'), row.querySelector('.h5-terminal-icon'), row].map(node => node.getBoundingClientRect());
    return { out: [tile.left - a.left, tile.top - a.top, a.right - tile.right, a.bottom - tile.bottom].map(Math.round), inside: a.top >= line.top && a.bottom <= line.bottom && a.left >= line.left };
  });
  assert.deepEqual(boxes, { out: [2, 2, 2, 2], inside: true }, `${label}: the border is 2px around the tile and not cut`);
  const shot = async name => {
    if (!process.env.H5_SHOT_DIR) return;
    fs.mkdirSync(process.env.H5_SHOT_DIR, { recursive: true });
    await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, `looks-${name}-${wide ? 'wide' : '390'}-${scale}x.png`), ...(wide ? { clip: { x: 0, y: 0, width: 640, height: 320 } } : {}) });
  };
  await page.mouse.move(1000, 700);
  await shot('list-a');
  await page.waitForTimeout(400);
  await shot('list-b');
  await page.locator('#h5-tab-recent').click();
  await page.locator(RECENT.replace('ID', 'c3')).waitFor();
  await page.mouse.move(1000, 700);
  assert.deepEqual(await looks(RECENT), four(true), `${label}: and on the Recent rows`);
  await shot('recent');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual(await looks(RECENT), four(false), `${label}: with reduced motion nothing moves and the four still differ`);
  assert.equal((await headerTile()).motion, null, `${label}: the header's arc stands too`);
  await shot('recent-reduced');
  if (process.env.H5_SHOT_DIR && scale > 1) {
    // The four still borders side by side, enlarged.
    const tiles = [];
    for (const id of ['default', 'c1', 'c2', 'c3']) tiles.push(await page.locator(`${RECENT.replace('ID', id)} .h5-terminal-icon`).evaluate(node => { const box = node.getBoundingClientRect(); return { x: box.left - 6, y: box.top - 6, width: 32, height: 32 }; }));
    const shots = [];
    for (const clip of tiles) shots.push((await page.screenshot({ clip })).toString('base64'));
    const sheet = await browser.newPage({ viewport: { width: 4 * 176 + 16, height: 216 } });
    await sheet.setContent(`<body style="margin:0;background:#121212;color:#fff;font:13px system-ui;display:flex;padding:8px">${shots.map((data, at) => `<figure style="margin:0;width:176px;text-align:center"><img src="data:image/png;base64,${data}" style="width:160px;height:160px"><figcaption>${['Not open', 'Open', 'Running', 'Needs you'][at]}</figcaption></figure>`).join('')}</body>`);
    await sheet.screenshot({ path: path.join(process.env.H5_SHOT_DIR, `looks-reduced-four-${wide ? 'wide' : '390'}.png`) });
    await sheet.close();
  }
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#h5-tab-tasks').click();
  // The process of the quiet session ends: grey. A waiting one that is seen and ends goes grey too; nothing runs: the task row has no dot.
  await pushActivity(page, LOCAL_STREAM, { activity: {}, subagents: {}, live: { 1: ['c2'] } });
  await page.waitForFunction(() => document.querySelector('.h5-terminal-row[data-session="c1"] .h5-ind').dataset.look === 'off');
  assert.deepEqual((await looks(LIST)).map(item => item.look), ['off', 'off', 'open', 'off'], `${label}: green follows the feed's live terminals`);
  assert.equal(await t.row('local', 'Alpha').locator('.h5-task-state').count(), 0, `${label}: nothing runs or waits, no end square`);
  assert.equal((await headerTile()).look, 'open', `${label}: the header tile follows`);
  assert.deepEqual(world.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

async function pollTerminal(world, writes, n) {
  for (let i = 0; i < 100 && writes().length < n; i += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(writes().length >= n, 'the session was started');
}

(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    for (const wide of [true, false]) {
      await testTwoServices(browser, wide);
      await testActivity(browser, wide);
      await testListLook(browser, wide);
      await testNewTask(browser, wide);
      await testOneService(browser, wide);
      await testRemembered(browser, wide);
      await testArchived(browser, wide);
      await testHidden(browser, wide);
      await testOlderServer(browser, wide);
      await testOfflineAndReturn(browser, wide);
      await testListChoices(browser, wide);
      await testSearchKeys(browser, wide);
      await testStartWith(browser, wide);
    }
    await testHeaderTag(browser);
    for (const wide of [true, false]) {
      await testStateLooks(browser, wide);
      if (process.env.H5_SHOT_DIR) await testStateLooks(browser, wide, wide ? 4 : 3);
    }
    console.log('h5 one list: ok');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
