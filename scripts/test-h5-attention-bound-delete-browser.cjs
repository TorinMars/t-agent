// The question before a session is deleted and before a task is deleted or archived: the scheduled tasks bound to it ("Deleting a session" in
// docs/design/attention-prompt-schedules.md), in real Chromium at 390px (touch) and 1440px (mouse) with a mocked server. Three cases for the session and for the task:
// bound items (the list, "Cancel", "Pause them and delete", "Delete"; the pause goes first and its reason is sent; the Undo notice says the schedules stay paused),
// none (the delete or archive goes on as before, no question), and a check that fails or is late (3 s): "Could not check the scheduled tasks bound to this session."
// with Cancel and Delete. Cancel sends nothing in every case.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const ARCHIVED_AT = '2026-11-09 08:30:00';
// A long title with no spaces in Chinese ("a very long task title ..."), written with escapes: it must wrap inside the row at 320px.
const LONG = '\u4e00\u4e2a\u975e\u5e38\u975e\u5e38\u957f\u7684\u4efb\u52a1\u6807\u9898'.repeat(5);
const bare = (id, title) => ({ id, title, status: 'doing', work_dir: `/w/${id}` }); // a row of a server from before archiving: no `archived_at` key
const task = (id, title) => ({ ...bare(id, title), archived_at: null }); // a row of a current server: the key is always there
const CANNOT_POST = pathname => `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>Cannot POST ${pathname}</pre>\n</body>\n</html>\n`; // Express, for a route it does not have

// What the mocked server holds. `bases` is `/api/tasks` and the remote proxy of each Engine: { tasks, archived }.
function makeServer() {
  const server = {
    pageErrors: [], requests: [], bound: 'none', boundAsked: [], paused: [], controls: [], activity: {}, createRefused: false,
    bases: {
      '/api/tasks': { tasks: [task(1, 'Alpha'), task(2, 'Beta'), task(3, 'Gamma')], archived: [] },
      '/api/remote-servers/7/tasks': { tasks: [bare(70, 'Old engine task')], archived: [] },
      // Without the key on purpose: a remote Engine is decided by its capability alone.
      '/api/remote-servers/8/tasks': { tasks: [bare(80, 'New engine task')], archived: [] }, // its archived row is added when the one list is tested, so the local steps count local rows only
    },
    capabilities: { 7: ['terminal:control'], 8: ['terminal:control', 'tasks:archive'] },
  };
  server.addTask = async (id, title) => { server.bases['/api/tasks'].tasks.push(task(id, title)); };
  server.count = (method, url) => server.requests.filter(entry => entry === `${method} ${url}`).length;
  return server;
}

async function openPage(browser, server, viewport, touch) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), ...(process.env.H5_SHOT_DIR ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  page.on('pageerror', error => server.pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; window.sockets.push(this); setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } }, 0); }
      send() {}
      close() { this.readyState = 3; }
      serverClose(code, reason = '') { this.readyState = 3; this.onclose?.({ code, reason }); }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    window.taskSockets = id => window.sockets.filter(socket => new URL(socket.url).searchParams.get('taskId') === String(id));
  });
  await page.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;
    const method = request.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    server.requests.push(`${method} ${pathname}${url.search}`);
    if (pathname === '/api/remote-servers') return json([{ id: 7, name: 'Old engine' }, { id: 8, name: 'New engine' }]);
    const info = pathname.match(/^\/api\/remote-servers\/(\d+)\/info$/);
    if (info) return json({ capabilities: server.capabilities[info[1]] });
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (/\/terminal-activity$/.test(pathname)) return json(server.activity);
    if (/\/terminal-subagents$/.test(pathname)) return json({});
    if (pathname === '/api/oss/config') return json({ enabled: false });
    if (/\/attention\/bound$/.test(pathname)) {
      server.boundAsked.push(`${pathname}${url.search}`);
      if (server.bound === 'fail') return json({ error: 'BOOM' }, 500);
      if (server.bound === 'slow') return new Promise(() => {}); // never answers: the page gives up after 3 s
      return json({ items: server.bound === 'items' && pathname === '/api/attention/bound' ? [{ id: 31, title: 'Nightly build check', next_at: '2026-11-21T02:00:00.000Z', schedule_text: 'Every day 02:00', paused: false }, { id: 32, title: 'Weekly notes', next_at: null, schedule_text: 'Every Monday', paused: true }] : [] });
    }
    const pause = pathname.match(/^\/api\/attention\/(\d+)\/pause$/);
    if (pause && method === 'POST') { server.paused.push([Number(pause[1]), request.postDataJSON()]); return json({ id: Number(pause[1]), schedule_state: 'paused' }); }
    if (/\/tasks\/\d+\/terminal\/control$/.test(pathname) && method === 'POST') { server.controls.push(request.postDataJSON()); return json({ success: true }); }
    if (/\/terminal\/ack$/.test(pathname)) return json({ success: true });
    const match = pathname.match(/^(\/api(?:\/remote-servers\/\d+)?\/tasks)(?:\/(\d+)(?:\/(archive|restore|terminals))?)?$/);
    if (!match) return json({ error: 'not mocked' }, 404);
    const store = server.bases[match[1]];
    const id = Number(match[2]);
    const action = match[3];
    if (store.old && !match[2] && method === 'GET') return json(store.tasks); // ignores `?archived=1`
    if (store.old && (action === 'archive' || action === 'restore')) return route.fulfill({ status: 404, contentType: 'text/html', body: CANNOT_POST(pathname) });
    if (!match[2] && method === 'GET') return json(url.searchParams.get('archived') === '1' ? [...store.archived].reverse() : store.tasks);
    if (action === 'terminals' && method === 'POST') return server.createRefused ? json({ error: 'TASK_ARCHIVED' }, 409) : json({ terminal_id: 'new', title: 'New' });
    if (action === 'terminals') return json(store.tasks.some(row => row.id === id) ? [{ terminal_id: 'default', title: 'Terminal 1' }, { terminal_id: 'second', title: 'Terminal 2' }] : []);
    if (action === 'archive') {
      const row = store.tasks.find(entry => entry.id === id);
      store.tasks = store.tasks.filter(entry => entry.id !== id);
      const archived = { ...row, archived_at: ARCHIVED_AT };
      store.archived.push(archived);
      return json(archived);
    }
    if (action === 'restore') {
      const row = store.archived.find(entry => entry.id === id);
      store.archived = store.archived.filter(entry => entry.id !== id);
      const restored = { ...row, archived_at: null };
      store.tasks.push(restored);
      return json(restored);
    }
    if (method === 'DELETE') { store.archived = store.archived.filter(entry => entry.id !== id); store.tasks = store.tasks.filter(entry => entry.id !== id); return json({ success: true }); }
    return json({ error: 'not mocked' }, 404);
  });
  await page.clock.install(); // time runs normally; the windows of the page's reconnect timers run ahead on this clock instead of sleeping
  await page.goto(`${ORIGIN}/h5`);
  return { context, page };
}

function helpers(page, wide, label) {
  const press = locator => (wide ? locator.click() : locator.tap());
  const settled = () => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
  const row = title => page.locator('.h5-task-row', { hasText: title });
  const sheet = async () => {
    if (!wide && !await page.locator('#h5-tasks').isVisible()) await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tasks').waitFor({ state: 'visible' });
    await settled();
  };
  const select = async title => {
    await sheet();
    await press(page.locator('.h5-task-item', { hasText: title }));
    await press(page.locator(`#h5-tasks .h5-terminal-list[aria-label="${title}"] .h5-terminal-main`).first());
    await page.waitForFunction(name => document.getElementById('h5-task-name').textContent === name, title);
    // Open, not only made: the page makes the socket at the tap when the row's sessions are known, and the fake socket opens on the next timer.
    await page.waitForFunction(id => window.taskSockets(id).some(socket => socket.readyState === 1), title === 'Alpha' ? 1 : title === 'Beta' ? 2 : 3, { timeout: 3000 });
    if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' }); // the sheet has finished closing, so `sheet` opens it again
  };
  const menuItems = page.locator('#h5-session-menu-actions [role="menuitem"]'); // the "⋯" of a task opens a menu under it (TermMenu.jsx `SessionPopup`)
  const menu = async title => {
    await sheet();
    await press(row(title).locator('.h5-task-more'));
    await menuItems.first().waitFor();
    await settled();
  };
  const dialog = page.locator('#h5-task-dialog');
  const askArchive = async title => {
    await menu(title);
    await press(menuItems.filter({ hasText: /^Archive$/ }));
    await page.locator('#h5-task-archive-text').waitFor();
    await page.waitForFunction(() => { const ok = document.getElementById('h5-task-dialog-ok'); return ok && !ok.disabled; });
    await settled();
  };
  const closeDialog = async () => { await press(page.locator('#h5-task-dialog-cancel')); await dialog.waitFor({ state: 'detached' }); };
  const confirm = async () => { await press(page.locator('#h5-task-dialog-ok')); await dialog.waitFor({ state: 'detached' }); };
  const gone = title => row(title).waitFor({ state: 'detached', timeout: 3000 }).catch(() => assert.fail(`${label}: ${title} leaves the list`));
  const socketState = id => page.evaluate(task => window.taskSockets(task).map(socket => socket.readyState), id);
  // An event notice (a banner or a card) has a title and may have no text; feedback has a text only.
  const lastNotice = () => page.evaluate(() => { const notice = window.H5UI.get().notice || {}; return notice.title || notice.message || ''; });
  const toast = text => page.waitForFunction(wanted => { const notice = window.H5UI.get().notice || {}; return (notice.title || notice.message) === wanted; }, text, { timeout: 3000 }).catch(() => assert.fail(`${label}: the notice "${text}"`));
  return { press, settled, row, sheet, select, menuItems, menu, dialog, askArchive, closeDialog, confirm, gone, socketState, toast, lastNotice };
}

const confirmBox = page => page.locator('#h5-confirm');
const buttons = page => page.locator('#h5-confirm button').allTextContents();
const press = (wide, locator) => (wide ? locator.click() : locator.tap());

async function run(browser, wide) {
  const label = wide ? 'PC 1440px' : 'phone 390px';
  const server = makeServer();
  await server.addTask(4, 'Delta');
  await server.addTask(5, 'Echo');
  const { context, page } = await openPage(browser, server, wide ? { width: 1440, height: 900 } : { width: 390, height: 844 }, !wide);
  const h = helpers(page, wide, label);
  const act = locator => press(wide, locator);
  const deleteSession = async (title, name) => {
    await h.sheet();
    const item = page.locator('.h5-task-item', { hasText: title });
    if (await item.getAttribute('aria-expanded') !== 'true') await act(item);
    await page.waitForFunction(name => document.querySelector(`.h5-task-item[aria-expanded="true"]`) && [...document.querySelectorAll('.h5-task-item')].some(el => el.textContent.includes(name) && el.getAttribute('aria-expanded') === 'true'), title);
    const rows = page.locator(`#h5-tasks .h5-terminal-list[aria-label="${title}"] .h5-terminal-row`).filter({ has: page.locator('.h5-terminal-name', { hasText: name }) });
    await rows.first().waitFor();
    await act(rows.first().locator('.h5-terminal-more'));
    await act(page.locator('#h5-session-menu [role="menuitem"]', { hasText: 'Delete session' }));
  };
  await h.select('Alpha');

  // ── The session, with bound items ──
  server.bound = 'items';
  await deleteSession('Beta', 'Terminal 1');
  await confirmBox(page).waitFor();
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Delete this session?', label);
  const text = await page.locator('#h5-confirm-body').innerText();
  assert.match(text, /These scheduled tasks send prompts to this session\./, label);
  assert.match(text, /Nightly build check · \d\d-\d\d \d\d:\d\d/, `${label}: the next time in the device's time`);
  assert.match(text, /Weekly notes · Paused/, label);
  assert.deepEqual(await buttons(page), ['Cancel', 'Pause them and delete', 'Delete'], label);
  assert.equal(await page.locator('#h5-confirm-accept').evaluate(el => el.classList.contains('MuiButton-colorError')), true, `${label}: Delete has the error colour`);
  assert.match(server.boundAsked[0], /^\/api\/attention\/bound\?sessions=/, label);
  assert.equal(decodeURIComponent(server.boundAsked[0].split('sessions=')[1]), '|2|default', `${label}: keyed by engine, task and terminal`);
  if (process.env.H5_SHOT_DIR) await page.screenshot({ path: path.join(process.env.H5_SHOT_DIR, `bound-session-${wide ? 1440 : 390}.png`) });
  await act(page.locator('#h5-confirm-cancel'));
  await confirmBox(page).waitFor({ state: 'hidden' });
  assert.deepEqual([server.paused, server.controls], [[], []], `${label}: Cancel sends nothing`);
  await deleteSession('Beta', 'Terminal 1');
  await confirmBox(page).waitFor();
  await act(page.locator('#h5-confirm-extra'));
  await page.waitForFunction(() => /Undo does not resume them/.test((window.H5UI.get().notice || {}).message || ''));
  assert.deepEqual(server.paused, [[31, { reason: 'Its session was deleted' }]], `${label}: each running schedule is paused first, with the reason; the paused one is left`);
  assert.deepEqual(server.controls, [{ action: 'delete-later', terminal_id: 'default' }], `${label}: then the session is deleted`);

  // ── The session, nothing bound: as before, no question ──
  server.bound = 'none'; server.paused.length = 0; server.controls.length = 0;
  await page.evaluate(() => window.H5UI.clearNotices()); // the notice of the step before must not answer for this one
  await deleteSession('Gamma', 'Terminal 1');
  await page.waitForFunction(() => /Session deleted/.test((window.H5UI.get().notice || {}).message || ''));
  assert.equal(await confirmBox(page).count() === 0 || !(await confirmBox(page).isVisible()), true, `${label}: no question`);
  assert.deepEqual(server.controls, [{ action: 'delete-later', terminal_id: 'default' }], label);
  assert.doesNotMatch((await page.evaluate(() => (window.H5UI.get().notice || {}).message || '')), /scheduled/, label);

  // ── The session, the check fails, and one that is late (3 s) ──
  for (const how of ['fail', 'slow']) {
    server.bound = how; server.controls.length = 0;
    await deleteSession('Beta', 'Terminal 2');
    await confirmBox(page).waitFor({ timeout: 8000 });
    assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Delete this session?', `${label} ${how}`);
    assert.match(await page.locator('#h5-confirm-body').innerText(), /Could not check the scheduled tasks bound to this session\./, `${label} ${how}`);
    assert.deepEqual(await buttons(page), ['Cancel', 'Delete'], `${label} ${how}`);
    await act(page.locator('#h5-confirm-cancel'));
    await confirmBox(page).waitFor({ state: 'hidden' });
    assert.deepEqual(server.controls, [], `${label} ${how}: Cancel sends nothing`);
  }
  server.bound = 'fail';
  await page.evaluate(() => window.H5UI.clearNotices()); // the notice of the earlier delete must not answer for this one
  await deleteSession('Beta', 'Terminal 2');
  await confirmBox(page).waitFor();
  await act(page.locator('#h5-confirm-accept'));
  await page.waitForFunction(() => /Session deleted/.test((window.H5UI.get().notice || {}).message || ''));
  assert.equal(server.controls.length, 1, `${label}: Delete anyway`);

  // ── The task: Archive and Delete, with items, none, and a failed check ──
  server.paused.length = 0;
  const askTask = async (title, item) => {
    await h.menu(title);
    await act(h.menuItems.filter({ hasText: new RegExp(`^${item}$`) }));
    await page.locator('#h5-task-dialog-ok').waitFor();
    await page.waitForFunction(() => { const ok = document.getElementById('h5-task-dialog-ok'); return ok && !ok.disabled; });
    await h.settled();
  };
  server.bound = 'items';
  await askTask('Gamma', 'Archive');
  await act(page.locator('#h5-task-dialog-ok'));
  await confirmBox(page).waitFor();
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Archive this task?', label);
  assert.deepEqual(await buttons(page), ['Cancel', 'Pause them and archive', 'Archive'], label);
  assert.match(await page.locator('#h5-confirm-body').innerText(), /each needs you at its next time/, label);
  assert.match(server.boundAsked.at(-1), /^\/api\/attention\/bound\?tasks=/, label);
  assert.equal(decodeURIComponent(server.boundAsked.at(-1).split('tasks=')[1]), '|3', `${label}: keyed by engine and task`);
  await act(page.locator('#h5-confirm-cancel'));
  await confirmBox(page).waitFor({ state: 'hidden' });
  assert.equal(server.count('POST', '/api/tasks/3/archive'), 0, `${label}: Cancel archives nothing`);
  assert.equal(await page.locator('#h5-task-dialog-ok').isEnabled(), true, `${label}: the dialog is usable again`);
  await act(page.locator('#h5-task-dialog-ok'));
  await confirmBox(page).waitFor();
  await act(page.locator('#h5-confirm-extra'));
  await h.gone('Gamma');
  assert.deepEqual(server.paused, [[31, { reason: 'Its session was deleted' }]], label);
  assert.equal(server.count('POST', '/api/tasks/3/archive'), 1, label);

  server.bound = 'none'; server.paused.length = 0;
  await askTask('Beta', 'Delete');
  await act(page.locator('#h5-task-dialog-ok'));
  await h.gone('Beta');
  assert.equal(server.count('DELETE', '/api/tasks/2'), 1, `${label}: nothing bound: the delete goes on at once`);
  assert.equal(await confirmBox(page).count() === 0 || !(await confirmBox(page).isVisible()), true, label);
  assert.deepEqual(server.paused, [], label);

  server.bound = 'items';
  await askTask('Delta', 'Delete');
  await act(page.locator('#h5-task-dialog-ok'));
  await confirmBox(page).waitFor();
  assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Delete this task?', label);
  assert.deepEqual(await buttons(page), ['Cancel', 'Pause them and delete', 'Delete'], label);
  await act(page.locator('#h5-confirm-accept'));
  await h.gone('Delta');
  assert.equal(server.count('DELETE', '/api/tasks/4'), 1, `${label}: "Delete" deletes without pausing`);
  assert.deepEqual(server.paused, [], label);

  server.bound = 'fail';
  await askTask('Echo', 'Archive');
  await act(page.locator('#h5-task-dialog-ok'));
  await confirmBox(page).waitFor();
  assert.match(await page.locator('#h5-confirm-body').innerText(), /Could not check the scheduled tasks bound to this task\./, label);
  assert.deepEqual(await buttons(page), ['Cancel', 'Archive'], label);
  await act(page.locator('#h5-confirm-cancel'));
  await confirmBox(page).waitFor({ state: 'hidden' });
  assert.equal(server.count('POST', '/api/tasks/5/archive'), 0, label);

  assert.deepEqual(server.pageErrors, [], `${label}: no page errors`);
  await context.close();
}

(async () => {
  const browser = await chromium.launch();
  try {
    await run(browser, false);
    console.log('  phone 390 touch: ok');
    await run(browser, true);
    console.log('  computer 1440 mouse: ok');
    console.log('h5 bound schedules delete browser test passed');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exit(1); });
