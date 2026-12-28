// "Also update" in the Update dialog (scripts/h5-shell/Update.jsx, LinkedUpdates.jsx) in real Chromium at 390px, with the API mocked: the connected services are
// checked when the dialog opens, without holding up this machine's part; a linked service is ticked by default and a plain remote Engine is not; a service
// that is offline, up to date or managed by Docker is greyed with its reason and no checkbox; "Update now" sends every ticked service's apply-update before
// this machine's and waits for their answers; one refusal stops neither the others nor this machine; each row follows its service to the new version; and
// "Update all" asks every engine with an update (this machine too) to update under its own idle rule and each row follows it; an engine too old for it
// keeps its row with a note. The banner of an engine on an older version (VersionSkew.jsx) is shown at the top of the task list, names the features that
// are out of step, opens the Update dialog and is closed for that version through the shared page state. H5_SHOT_DIR=<dir> saves screenshots
// (390px and 1440px) of the dialog and the banner.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const pageErrors = [];

const localStatus = (over = {}) => ({ status: 'available', local_version: '1.0.0', remote_version: '2.0.0', boot_id: 'boot-a', install_type: 'git', is_update_admin: true, log: [], ...over });
const remote = (over = {}) => ({ status: 'available', local_version: '1.0.0', remote_version: '2.0.0', install_type: 'git', ...over });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const waitFor = async (check, what, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await new Promise(done => setTimeout(done, 20));
  }
};
const sleep = ms => new Promise(done => setTimeout(done, ms));

// The world: `servers` (rows of /api/remote-servers), `links`, and per id what check-update answers (`checks`: a status, or [code, status] for an error),
// (a third element is merged into the body: the `status` a failed check keeps), what apply-update answers (`applies`) and the update-status a service reports after its apply (`after`). `log` lists every request in order.
function world(over = {}) {
  return {
    local: localStatus(), servers: [], links: [], checks: {}, applies: {}, after: {}, holdCheck: {}, holdApply: {}, applied: new Set(), log: [], navigations: 0,
    idle: {}, restarts: {}, request: null, restartAll: [], old: [], skew: null, skewView: null, pageKeys: {}, ...over,
  };
}
const json = (route, body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

// What this machine's server says about its "Restart all" request: an engine is done once its status reports the new version.
function restartView(w) {
  const engine = (id, name, status, count) => {
    const base = { id, name, linked: w.links.some(link => link.remote_server_id === id), version: status.local_version, restart: true, idle: false, busy: [{ code: 'terminal_running', count }] };
    if (status.status === 'current') return { ...base, state: 'done' };
    if (status.status === 'failed') return { ...base, state: 'failed', reason: status.error };
    if (w.old.includes(id)) return { ...base, state: 'ready', idle: 'old', busy: [] };
    return { ...base, state: w.request && w.request.mode === 'now' && id !== 'local' ? 'restarting' : 'ready' };
  };
  const add = (w.request && w.request.add) || [];
  const skip = (w.request && w.request.skip) || [];
  const rows = w.servers.filter(server => !skip.includes(server.id) && (add.includes(server.id) || w.links.some(link => link.remote_server_id === server.id)));
  const mine = w.local.status === 'available' ? engine('local', 'This machine', w.local, 1) : { id: 'local', name: 'This machine', state: 'done', version: w.local.local_version, idle: null, busy: [] };
  const request_ = w.request && { mode: w.request.mode, phase: 'waiting', failed: null, dependents: [] };
  return { target: '2.0.0', self: mine, engines: rows.map(server => engine(server.id, server.name, w.after[server.id] || w.checks[server.id] || remote(), 2)), multi: false, quiet_minutes: 10, request: request_, is_update_admin: true };
}

async function serve(w, route) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  const method = request.method();
  if (method !== 'GET' || /update-status$/.test(pathname)) w.log.push({ method, pathname, at: Date.now() });
  if (pathname === '/h5') { if (request.isNavigationRequest()) w.navigations += 1; return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') }); }
  if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
  if (pathname === '/api/system/update-status') return json(route, { ...w.local, version_skew: w.skew });
  if (pathname === '/api/system/version-skew') return json(route, w.skewView || { newest: null, engines: [] });
  if (pathname === '/api/system/update-when-idle') { w.local = { ...w.local, update_when_idle: { requested: true, state: 'waiting', waiting_for: [{ code: 'terminal_running', count: 1 }] } }; return json(route, { ...w.local, requested: true }); }
  if (pathname === '/api/system/restart-all') {
    if (method === 'POST') { w.request = JSON.parse(request.postData()); w.restartAll.push(w.request); }
    return json(route, restartView(w));
  }
  if (pathname === '/api/page-state') {
    if (method === 'PUT') { const body = JSON.parse(request.postData() || '{}'); Object.assign(w.pageKeys, body.keys || {}); }
    return json(route, { instance_id: 'self', version: Date.now(), recent: [], keys: w.pageKeys, peers: [] });
  }
  if (pathname === '/api/system/check-update') return w.localFail ? json(route, { error: w.localFail[0], ...(w.localFail[1] ? { status: w.localFail[1] } : {}) }, 502) : json(route, w.local);
  if (pathname === '/api/system/version') return json(route, { app_version: w.local.local_version, boot_id: w.local.boot_id });
  if (pathname === '/api/system/update-notified') return json(route, {});
  if (pathname === '/api/system/apply-update') { w.local = { ...w.local, status: 'updating', stage: 'installing', message: 'Updating…' }; return json(route, { accepted: true }, 202); }
  if (pathname === '/api/remote-servers') return json(route, w.servers);
  if (pathname === '/api/service-links') return json(route, { supported: true, links: w.links });
  const idle = pathname.match(/^\/api\/remote-servers\/(\d+)\/update-when-idle$/);
  if (idle) {
    const id = Number(idle[1]);
    const answer = w.idle[id];
    if (Array.isArray(answer)) return json(route, { error: answer[0] }, answer[1]);
    w.applied.add(id);
    w.after[id] = w.after[id] || remote({ auto_update: { requested: true, state: 'waiting', waiting_for: [{ code: 'terminal_running', count: 2 }] } });
    return json(route, { ...w.after[id], requested: true });
  }
  const restart = pathname.match(/^\/api\/remote-servers\/(\d+)\/restart-update$/);
  if (restart) {
    const id = Number(restart[1]);
    const answer = w.restarts[id];
    if (Array.isArray(answer)) return json(route, { error: answer[0] }, answer[1]);
    w.applied.add(id);
    return json(route, { accepted: true }, 202);
  }
  const engine = pathname.match(/^\/api\/remote-servers\/(\d+)\/(check-update|apply-update|update-status)$/);
  if (engine) {
    const id = Number(engine[1]);
    const action = engine[2];
    if (action === 'check-update') {
      if (w.holdCheck[id]) await w.holdCheck[id].promise;
      const answer = w.checks[id];
      return Array.isArray(answer) ? json(route, { error: answer[0], ...(answer[2] || {}) }, answer[1]) : json(route, answer);
    }
    if (action === 'apply-update') {
      if (w.holdApply[id]) await w.holdApply[id].promise;
      const answer = w.applies[id];
      if (Array.isArray(answer)) return json(route, { error: answer[0] }, answer[1]);
      w.applied.add(id);
      return json(route, { accepted: true }, 202);
    }
    return json(route, w.applied.has(id) ? (w.after[id] || remote({ status: 'updating', stage: 'installing' })) : w.checks[id]);
  }
  if (pathname === '/api/tasks') return json(route, [{ id: 1, title: 'Alpha', status: 'doing' }]);
  if (pathname === '/api/task-groups') return json(route, [{ key: 'doing', name: 'Doing', sort_order: 1 }]);
  if (pathname === '/api/tasks/terminal-activity' || pathname === '/api/tasks/terminal-subagents') return json(route, {});
  if (/^\/api\/tasks\/\d+\/terminals$/.test(pathname)) return json(route, [{ terminal_id: 'default', title: 'Terminal 1' }]);
  if (pathname === '/api/task-list/hidden-devices') return json(route, { hidden: [] });
  if (/\/terminal\/(ack|control)$/.test(pathname)) return json(route, { success: true });
  return json(route, { error: 'not mocked' }, 404);
}

async function open(browser, w) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.WebSocket = class {
      constructor() { this.readyState = 0; setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
    localStorage.setItem('h5-task:local', '1'); // a task is shown, so the task sheet does not open over the header at start
  });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-update').waitFor({ state: 'attached' }); // the updater, in the navigation rail (hidden on a phone)
  return { context, page };
}
// On a phone the update dialog opens from the header's More menu (Header.jsx `MoreMenu`).
const openDialog = async page => { await page.locator('#h5-header-more').tap(); await page.locator('#h5-header-update').tap(); await page.locator('#h5-update-dialog [role="dialog"]').waitFor(); };
const row = (page, id) => page.locator(`.h5-update-linked-row[data-engine="${id}"]`);
const rowState = (page, id) => row(page, id).getAttribute('data-state');
const rowText = (page, id) => row(page, id).locator('.h5-update-linked-state').textContent();
const waitRow = (page, id, state) => page.waitForFunction(([key, want]) => (document.querySelector(`.h5-update-linked-row[data-engine="${key}"]`) || {}).dataset?.state === want, [id, state], { timeout: 8000 });
const checkbox = (page, id) => row(page, id).locator('input.h5-update-linked-check');
const settle = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running'));
const wide = async (browser, w) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => { localStorage.setItem('h5-task:local', '1'); });
  await page.addInitScript(activityStreamMock);
  await page.route(`${ORIGIN}/**`, route => serve(w, route));
  await page.goto(`${ORIGIN}/h5`);
  await page.locator('#h5-update').waitFor({ state: 'attached' });
  return { context, page };
};
// T01 runs v2.141.2 and lacks the Learn sync and the shared page state that K01 (this machine, v2.143.1) has.
const SKEW_VIEW = {
  newest: '2.143.1',
  engines: [
    { id: 'local', self: true, instance_id: 'k01-id', name: 'K01', version: '2.143.1', older: false, missing: [] },
    { id: 'l1', instance_id: 't01-id', name: 'T01', version: '2.141.2', older: true, missing: ['learn:sync', 'page-state:sync'] },
  ],
};

// Peer is a linked service, VPS a plain remote Engine; both have 2.0.0. Down is offline, Same is up to date, Dock is a Docker install.
const FIVE = () => world({
  servers: [{ id: 7, name: 'Peer', status: 'online' }, { id: 8, name: 'VPS', status: 'online' }, { id: 9, name: 'Down', status: 'offline' }, { id: 10, name: 'Same', status: 'online' }, { id: 11, name: 'Dock', status: 'online' }],
  links: [{ id: 'l1', remote_server_id: 7, name: 'Peer', state: 'online' }],
  checks: { 7: remote(), 8: remote(), 9: ['REMOTE_CONNECTION_FAILED', 502], 10: remote({ status: 'current', remote_version: '1.0.0' }), 11: remote({ install_type: 'docker' }) },
});

const SCENARIOS = {
  async 'linked services are ticked, plain remotes are not, and unavailable ones are greyed with the reason'(browser) {
    const w = FIVE();
    w.holdCheck[7] = deferred();
    const { context, page } = await open(browser, w);
    await openDialog(page);
    // This machine's part does not wait for the services: its button is there while Peer is still being checked.
    await page.locator('#h5-update-now').waitFor();
    await waitRow(page, 7, 'checking');
    assert.equal(await rowText(page, 7), 'Checking…');
    assert.equal(await page.locator('#h5-update-now').textContent(), 'Update now');
    w.holdCheck[7].resolve();
    await waitRow(page, 7, 'ready');
    await waitRow(page, 8, 'ready');
    assert.equal(await checkbox(page, 7).isChecked(), true, 'a linked service is ticked');
    assert.equal(await checkbox(page, 8).isChecked(), false, 'a plain remote Engine is not');
    assert.equal(await rowText(page, 7), '1.0.0 → 2.0.0');
    assert.equal(await row(page, 7).getAttribute('data-linked'), 'true');
    assert.match(await row(page, 7).textContent(), /PeerLinked/);
    for (const [id, reason] of [[9, 'Offline'], [10, '1.0.0'], [11, 'This engine is managed by Docker. Update the image on the host · 1.0.0']]) {
      await waitRow(page, id, 'unavailable');
      assert.equal(await rowText(page, id), reason, `row ${id}`);
      assert.equal(await checkbox(page, id).count(), 0, `row ${id} has no checkbox`);
    }
    assert.equal(await page.locator('#h5-update-linked-title').textContent(), 'Engines');
    // This machine is a row of the list too, without a checkbox, and "Update all" is offered beside "Update now".
    assert.equal(await rowState(page, 'local'), 'ready');
    assert.equal(await checkbox(page, 'local').count(), 0);
    assert.equal(await row(page, 7).locator('.h5-update-linked-pill').textContent(), 'Update available');
    assert.equal(await row(page, 10).locator('.h5-update-linked-pill').textContent(), 'Up to date');
    // The primary action is the last button and has the focus ("Update all" while another engine has an update).
    assert.deepEqual(await page.locator('#h5-update-dialog .MuiDialogActions-root button').allTextContents(), ['Close', 'Update all now', 'Update all']);
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'h5-update-all');
    // Touch targets: the checkbox is at least 44px.
    const box = await row(page, 8).locator('.MuiCheckbox-root').boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, `checkbox target ${box.width}x${box.height}`);
    await context.close();
  },
  async 'with services ticked the button restarts them all together through this machine; the rows follow'(browser) {
    const w = world({
      servers: [{ id: 7, name: 'Peer' }, { id: 8, name: 'VPS' }, { id: 12, name: 'Peer two' }],
      links: [{ id: 'l1', remote_server_id: 7, state: 'online' }, { id: 'l2', remote_server_id: 12, state: 'online' }],
      checks: { 7: remote(), 8: remote(), 12: remote() },
    });
    const { context, page } = await open(browser, w);
    await openDialog(page);
    for (const id of [7, 8, 12]) await waitRow(page, id, 'ready');
    await checkbox(page, 8).tap(); // the plain remote too
    await checkbox(page, 12).tap(); // and one linked service left out
    assert.equal(await page.locator('#h5-update-now').textContent(), 'Update all now');
    await page.locator('#h5-update-now').tap();
    await waitFor(() => w.restartAll.length === 1, 'one request');
    assert.deepEqual(w.restartAll[0], { confirm: true, mode: 'now', add: [8], skip: [12] });
    await waitRow(page, 7, 'updating');
    await waitRow(page, 8, 'updating');
    assert.equal(w.log.some(entry => /apply-update$/.test(entry.pathname)), false, 'the server does the updates, in order');
    w.after[7] = remote({ status: 'current', local_version: '2.0.0', remote_version: '2.0.0' });
    await waitRow(page, 7, 'done');
    assert.equal(await rowText(page, 7), 'Updated to 2.0.0');
    w.after[8] = remote({ status: 'failed', error: 'NPM_INSTALLING_FAILED' });
    await waitRow(page, 8, 'failed');
    assert.equal(await rowText(page, 8), 'Dependency install failed. Check the Node/npm environment');
    await context.close();
  },
  async 'with this machine up to date, Update all asks the other engines to update when idle and follows them'(browser) {
    const w = world({
      local: localStatus({ status: 'current', remote_version: '1.0.0' }),
      servers: [{ id: 7, name: 'Peer' }, { id: 8, name: 'VPS' }, { id: 9, name: 'Old' }],
      links: [{ id: 'l1', remote_server_id: 7, state: 'online' }, { id: 'l2', remote_server_id: 8, state: 'online' }, { id: 'l3', remote_server_id: 9, state: 'online' }],
      checks: { 7: remote(), 8: remote(), 9: remote() },
      old: [9],
    });
    const { context, page } = await open(browser, w);
    await openDialog(page);
    await page.waitForFunction(() => (document.getElementById('h5-update-state') || {}).textContent === 'Already up to date');
    await waitRow(page, 7, 'ready');
    await waitRow(page, 8, 'ready');
    assert.equal(await checkbox(page, 7).count(), 0, 'no checkbox: Update now is for this machine only');
    assert.equal(await page.locator('#h5-update-now').count(), 0);
    assert.deepEqual(await page.locator('#h5-update-dialog .MuiDialogActions-root button').allTextContents(), ['Close', 'Update all']);
    assert.match(await page.locator('#h5-update-all-hint').textContent(), /restarts them together/);
    await page.locator('#h5-update-all').tap();
    await waitRow(page, 7, 'waiting');
    await waitRow(page, 8, 'waiting');
    assert.equal(await rowText(page, 7), 'Waiting: 2 terminals running');
    await waitRow(page, 9, 'failed');
    assert.equal(await rowText(page, 9), 'Too old to tell when it is idle');
    assert.equal(await page.locator('#h5-update-all').count(), 0, 'pressed once per opening');
    assert.equal(w.log.some(entry => /apply-update$/.test(entry.pathname)), false, 'nothing is applied at once');
    assert.deepEqual(w.restartAll, [{ confirm: true, mode: 'idle', add: [], skip: [] }]);
    // Peer finishes: its row follows within one 5 s read.
    w.after[7] = remote({ status: 'current', local_version: '2.0.0', remote_version: '2.0.0' });
    await waitRow(page, 7, 'done');
    assert.equal(await rowText(page, 7), 'Updated to 2.0.0');
    assert.equal(await rowState(page, 8), 'waiting');
    assert.equal(w.navigations, 1, 'no reload');
    await context.close();
  },
  async 'with an update here, Update all asks this machine too, under its idle rule'(browser) {
    const w = world({ servers: [{ id: 7, name: 'Peer' }], links: [{ id: 'l1', remote_server_id: 7, state: 'online' }], checks: { 7: remote() } });
    const { context, page } = await open(browser, w);
    await openDialog(page);
    await waitRow(page, 7, 'ready');
    await page.locator('#h5-update-all').tap();
    await waitRow(page, 'local', 'waiting');
    assert.equal(await rowText(page, 'local'), 'Waiting: 1 terminal running');
    await waitRow(page, 7, 'waiting');
    assert.equal(w.log.some(entry => entry.pathname === '/api/system/apply-update'), false, 'not at once');
    assert.equal(w.restartAll[0].mode, 'idle');
    await context.close();
  },
  async 'a waiting row has Update now: one question, Cancel does nothing, confirmed it starts that engine once and follows it'(browser) {
    const waiting = { requested: true, state: 'waiting', action: 'update', waiting_for: [{ code: 'terminal_running', count: 1 }] };
    const w = world({
      local: localStatus({ status: 'current', remote_version: '1.0.0' }),
      servers: [{ id: 7, name: 'TM1' }, { id: 8, name: 'VPS' }, { id: 9, name: 'Old' }],
      links: [{ id: 'l1', remote_server_id: 7, state: 'online' }],
      checks: { 7: remote({ update_when_idle: waiting }), 8: remote(), 9: remote({ update_when_idle: waiting }) },
      applies: { 9: ['UPDATE_IN_PROGRESS', 409] },
    });
    w.holdApply[7] = deferred();
    const { context, page } = await open(browser, w);
    await openDialog(page);
    await waitRow(page, 7, 'waiting');
    await waitRow(page, 8, 'ready');
    assert.equal(await rowText(page, 7), 'Waiting: 1 terminal running');
    const button = id => row(page, id).locator('.h5-update-linked-now');
    assert.equal(await button(7).textContent(), 'Update now');
    assert.equal(await button(8).textContent(), 'Update now', 'no other way to start it from here: this machine has no update');
    assert.equal(await button('local').count(), 0);
    const size = await button(7).boundingBox();
    assert.ok(size.height >= 44 && size.width >= 44, `button target ${size.width}x${size.height}`);
    await sleep(500); // the spinner of a waiting row never stops
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'row-waiting-390.png') });
    await button(7).tap();
    const question = page.locator('#h5-confirm [role="dialog"]');
    await question.waitFor();
    assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Update TM1 now?');
    assert.deepEqual(await page.locator('#h5-confirm .h5-confirm-line').allTextContents(),
      ['Sessions restart: agent conversations resume, but running commands and terminal history are lost.', '1 terminal is running there now.']);
    assert.deepEqual(await page.locator('#h5-confirm .MuiDialogActions-root button').allTextContents(), ['Cancel', 'Update now']);
    assert.match(await page.locator('#h5-confirm-accept').getAttribute('class'), /Error/);
    await sleep(500); // the spinner of a waiting row never stops
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'confirm-390.png') });
    await page.locator('#h5-confirm-cancel').tap();
    await question.waitFor({ state: 'hidden' });
    assert.equal(w.log.some(entry => /apply-update$/.test(entry.pathname)), false, 'Cancel starts nothing');
    assert.equal(await rowState(page, 7), 'waiting');
    await button(7).tap();
    await page.locator('#h5-confirm-accept').tap();
    await waitRow(page, 7, 'starting');
    assert.equal(await button(7).count(), 0, 'nothing to press twice');
    w.holdApply[7].resolve();
    // The old idle wait is no longer followed: its next read would put "Waiting" back.
    await sleep(5600);
    assert.ok(['accepted', 'updating'].includes(await rowState(page, 7)));
    w.after[7] = remote({ status: 'current', local_version: '2.0.0', remote_version: '2.0.0' });
    await waitRow(page, 7, 'done');
    assert.equal(w.log.filter(entry => entry.pathname === '/api/remote-servers/7/apply-update').length, 1);
    // A refusal shows on the row.
    await button(9).tap();
    await page.locator('#h5-confirm-accept').tap();
    await waitRow(page, 9, 'failed');
    assert.equal(await rowText(page, 9), 'Update did not start: The remote engine is running another update');
    await context.close();
  },
  async 'only a restart is left: Restart now asks, restarts once and follows; an engine that cannot be asked has no button'(browser) {
    const pending = over => remote({ status: 'restart_pending', local_version: '2.0.0', remote_version: '2.0.0', ...over });
    const asked = { requested: true, state: 'waiting', action: 'restart', waiting_for: [{ code: 'terminal_running', count: 3 }] };
    const w = world({
      local: localStatus({ status: 'current', remote_version: '1.0.0' }),
      servers: [{ id: 7, name: 'TM1' }, { id: 8, name: 'VPS' }, { id: 9, name: 'Old' }, { id: 10, name: 'Gone' }],
      checks: { 7: pending({ restart_now: true, update_when_idle: asked }), 8: pending({ restart_now: true }), 9: pending(), 10: pending({ restart_now: true }) },
      restarts: { 10: ['RESTART_UNSUPPORTED', 501] },
    });
    const { context, page } = await open(browser, w);
    await openDialog(page);
    await waitRow(page, 7, 'waiting');
    await waitRow(page, 8, 'restart');
    await waitRow(page, 9, 'unavailable');
    const button = id => row(page, id).locator('.h5-update-linked-now');
    assert.equal(await rowText(page, 7), 'Waiting to restart: 3 terminals running');
    assert.equal(await rowText(page, 8), 'Service restart needed · 2.0.0');
    assert.equal(await button(7).textContent(), 'Restart now');
    assert.equal(await button(8).textContent(), 'Restart now');
    assert.equal(await button(9).count(), 0, 'an older engine has no way to be asked');
    await sleep(500); // the spinner of a waiting row never stops
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'row-restart-390.png') });
    await button(7).tap();
    assert.equal(await page.locator('#h5-confirm-title').textContent(), 'Restart TM1 now?');
    assert.match(await page.locator('#h5-confirm-body').textContent(), /3 terminals are running there now\./);
    await page.locator('#h5-confirm-accept').tap();
    await waitFor(() => w.log.some(entry => entry.pathname === '/api/remote-servers/7/restart-update'), 'the restart');
    assert.equal(w.log.some(entry => /apply-update$/.test(entry.pathname)), false);
    // Still waiting for the restart: the version on disk is the target already, which is not "done".
    w.after[7] = pending({ restart_now: true });
    await sleep(3500);
    assert.equal(await rowState(page, 7), 'updating');
    w.after[7] = remote({ status: 'current', local_version: '2.0.0', remote_version: '2.0.0' });
    await waitRow(page, 7, 'done');
    // The restart could not run: the engine says why.
    await button(8).tap();
    w.after[8] = pending({ error: 'NPM_INSTALLING_FAILED' });
    await page.locator('#h5-confirm-accept').tap();
    await waitRow(page, 8, 'failed');
    assert.equal(await rowText(page, 8), 'The remote engine failed to install dependencies');
    await button(10).tap();
    await page.locator('#h5-confirm-accept').tap();
    await waitRow(page, 10, 'failed');
    assert.equal(await rowText(page, 10), 'Restart did not start: The remote engine is too old to be restarted from here');
    await context.close();
  },
  async 'the banner names the older engine and what is out of step, opens the dialog, and is closed for that version on every device'(browser) {
    const w = world({ local: localStatus({ status: 'current', local_version: '2.143.1', remote_version: '2.143.1' }), skew: 't01-id@2.141.2', skewView: SKEW_VIEW });
    const { context, page } = await open(browser, w);
    await page.locator('#h5-open-tasks').tap();
    const banner = page.locator('.h5-version-skew');
    await banner.waitFor();
    assert.equal(await banner.getAttribute('data-engine'), 't01-id');
    assert.match(await banner.locator('.h5-version-skew-text').textContent(), /^T01 runs an older version \(v2\.141\.2\)\. Learn progress and Recent sessions and layout are not in step with it until it updates\./);
    await banner.locator('.h5-version-skew-update').tap();
    await page.locator('#h5-update-dialog [role="dialog"]').waitFor();
    await page.locator('#h5-update-dismiss').tap();
    await page.locator('#h5-update-dialog [role="dialog"]').waitFor({ state: 'detached' });
    await banner.locator('.h5-version-skew-close').tap();
    await banner.waitFor({ state: 'detached' });
    await waitFor(() => w.pageKeys['version-skew-closed:t01-id'] === '2.141.2', 'the closed flag is in the shared page state');
    await context.close();
    // Another device (a new page) finds it closed; a newer older version shows it again.
    const again = await open(browser, w);
    await again.page.locator('#h5-open-tasks').tap();
    await again.page.locator('#h5-task-list').waitFor();
    await sleep(800);
    assert.equal(await again.page.locator('.h5-version-skew').count(), 0, 'closed everywhere for v2.141.2');
    await again.context.close();
    w.skew = 't01-id@2.142.0';
    w.skewView = { ...SKEW_VIEW, engines: [SKEW_VIEW.engines[0], { ...SKEW_VIEW.engines[1], version: '2.142.0', missing: ['future:sync'] }] };
    const third = await open(browser, w);
    await third.page.locator('#h5-open-tasks').tap();
    await third.page.locator('.h5-version-skew').waitFor();
    assert.match(await third.page.locator('.h5-version-skew-text').textContent(), /Some things shared between engines are not in step/, 'an unknown capability is not named');
    await third.context.close();
    // No skew: no banner, and its chunk is not loaded.
    const calm = world();
    const fourth = await open(browser, calm);
    await fourth.page.locator('#h5-open-tasks').tap();
    await fourth.page.locator('#h5-task-list').waitFor();
    await sleep(500);
    assert.equal(await fourth.page.locator('#h5-version-skew').count(), 0);
    assert.equal(calm.log.some(entry => entry.pathname === '/api/system/version-skew'), false);
    await fourth.context.close();
  },
  async 'no list without other services, and the plain flow is unchanged'(browser) {
    const w = world();
    const { context, page } = await open(browser, w);
    await openDialog(page);
    await page.locator('#h5-update-now').waitFor();
    await sleep(300);
    assert.equal(await page.locator('#h5-update-linked').count(), 0);
    await page.locator('#h5-update-now').tap();
    await waitFor(() => w.log.some(entry => entry.pathname === '/api/system/apply-update'), 'this machine\'s apply');
    await context.close();
  },
  async 'screenshot: the dialog with two services'(browser) {
    if (!SHOTS) return;
    const w = world({
      servers: [{ id: 7, name: 'Studio Mac' }, { id: 8, name: 'VPS' }],
      links: [{ id: 'l1', remote_server_id: 7, state: 'online' }],
      checks: { 7: remote({ local_version: '2.100.3', remote_version: '2.101.0' }), 8: remote({ local_version: '2.99.0', remote_version: '2.101.0' }) },
      local: localStatus({ local_version: '2.101.0', remote_version: '2.102.0' }),
    });
    const { context, page } = await open(browser, w);
    await openDialog(page);
    await waitRow(page, 8, 'ready');
    await settle(page);
    await page.screenshot({ path: path.join(SHOTS, 'update-linked-390.png') });
    await context.close();
  },
  async 'screenshot: the banner and the Update dialog at 390px and 1440px'(browser) {
    if (!SHOTS) return;
    const make = () => world({
      local: localStatus({ status: 'current', local_version: '2.143.1', remote_version: '2.143.1' }),
      servers: [{ id: 7, name: 'T01' }], links: [{ id: 'l1', remote_server_id: 7, state: 'online' }],
      checks: { 7: remote({ local_version: '2.141.2', remote_version: '2.143.1' }) },
      skew: 't01-id@2.141.2', skewView: SKEW_VIEW,
    });
    const phone = await open(browser, make());
    await phone.page.locator('#h5-open-tasks').tap();
    await phone.page.locator('.h5-version-skew').waitFor();
    await settle(phone.page);
    await phone.page.screenshot({ path: path.join(SHOTS, 'skew-banner-390.png') });
    await phone.page.locator('.h5-version-skew-update').tap();
    await waitRow(phone.page, 7, 'ready');
    await settle(phone.page);
    await phone.page.screenshot({ path: path.join(SHOTS, 'skew-dialog-390.png') });
    await phone.page.locator('#h5-update-all').tap();
    await waitRow(phone.page, 7, 'waiting');
    await sleep(400); // the row's spinner keeps turning
    await phone.page.screenshot({ path: path.join(SHOTS, 'skew-dialog-waiting-390.png') });
    await phone.context.close();
    const desk = await wide(browser, make());
    await desk.page.locator('.h5-version-skew').waitFor();
    await sleep(700); // the wide page keeps a progress animation running
    await desk.page.screenshot({ path: path.join(SHOTS, 'skew-banner-1440.png') });
    await desk.page.locator('.h5-version-skew-update').click();
    await waitRow(desk.page, 7, 'ready');
    await sleep(700); // the wide page keeps a progress animation running
    await desk.page.screenshot({ path: path.join(SHOTS, 'skew-dialog-1440.png') });
    await desk.context.close();
  },
  async 'a check that fails ends "Checking…" with the reason, keeps the last good result, and Try again checks that engine alone'(browser) {
    const kept = { status: 'failed', error: 'UPDATE_CHECK_NETWORK', local_version: '1.0.0', remote_version: '2.0.0', last_good_status: 'available', last_checked_at: new Date(Date.now() - 3 * 3600_000).toISOString(), error_details: null };
    const w = world({
      servers: [{ id: 7, name: 'Peer' }, { id: 8, name: 'VPS' }, { id: 9, name: 'Old' }, { id: 10, name: 'Slow' }],
      links: [{ id: 'l1', remote_server_id: 7, state: 'online' }],
      checks: { 7: ['UPDATE_CHECK_NETWORK', 502, { status: kept }], 8: ['UPDATE_CHECK_FAILED', 502], 9: ['GIT_FETCH_FAILED', 502], 10: ['REMOTE_TIMEOUT', 502] },
    });
    const { context, page } = await open(browser, w);
    await openDialog(page);
    for (const id of [7, 8, 9, 10]) await waitRow(page, id, 'check_failed');
    const NET = "Can't reach GitHub from {1}. Check the network or proxy of that computer.";
    assert.equal(await rowText(page, 7), NET.replace('{1}', 'Peer'));
    assert.equal(await rowText(page, 9), NET.replace('{1}', 'Old'), 'an older engine reports the code of the step that failed');
    assert.equal(await rowText(page, 8), 'Could not check for updates on VPS.');
    assert.equal(await rowText(page, 10), 'Could not check for updates on Slow.', 'no answer in time is not "Offline"');
    for (const id of [7, 8, 9, 10]) {
      assert.equal(await row(page, id).locator('.MuiCircularProgress-root').count(), 0, `row ${id} has no spinner left`);
      assert.doesNotMatch(await row(page, id).textContent(), /https?:|fatal|GIT_|UPDATE_CHECK_/, `row ${id} shows no URL, command output or code`);
      assert.equal(await row(page, id).locator('.h5-update-linked-retry').textContent(), 'Try again');
      assert.equal(await checkbox(page, id).count(), 0);
    }
    // The last good result stays: its versions, "Update available" and the time of that check.
    assert.equal(await row(page, 7).locator('.h5-update-linked-pill').textContent(), 'Update available');
    assert.equal(await row(page, 7).locator('.h5-update-linked-last').textContent(), '1.0.0 → 2.0.0 · Last checked 3 h ago');
    assert.equal(await row(page, 8).locator('.h5-update-linked-pill').count(), 0, 'no last good result: no pill');
    // Try again checks that engine alone and its row leaves the failure.
    const checks = id => w.log.filter(entry => entry.pathname === `/api/remote-servers/${id}/check-update`).length;
    const before8 = checks(8);
    w.checks[7] = remote();
    await row(page, 7).locator('.h5-update-linked-retry').tap();
    await waitRow(page, 7, 'ready');
    assert.equal(await rowText(page, 7), '1.0.0 → 2.0.0');
    assert.equal(checks(7), 2);
    assert.equal(checks(8), before8, 'the other engines were not asked again');
    await context.close();
  },
  async 'when this machine cannot reach GitHub the dialog says so, with Try again, and no spinner is left'(browser) {
    const failed = { status: 'failed', error: 'UPDATE_CHECK_NETWORK', local_version: '1.0.0', remote_version: '2.0.0', last_good_status: 'available', last_checked_at: new Date(Date.now() - 2 * 3600_000).toISOString(), last_check_failed_at: new Date().toISOString(), install_type: 'git', is_update_admin: true, error_details: null, log: [] };
    const w = world({ localFail: ['UPDATE_CHECK_NETWORK', failed], servers: [{ id: 7, name: 'Peer' }], checks: { 7: remote() } });
    const { context, page } = await open(browser, w);
    await openDialog(page);
    await page.locator('#h5-update-state[role="alert"]').waitFor();
    assert.equal(await page.locator('#h5-update-state').textContent(), "Can't reach GitHub from This machine. Check the network or proxy of that computer.");
    assert.equal(await page.locator('#h5-update-body .MuiCircularProgress-root').count(), 0, 'the spinner is gone');
    assert.equal(await page.locator('#h5-update-retry').textContent(), 'Try again');
    assert.equal(await page.locator('#h5-update-latest').textContent(), '2.0.0', 'the last good version stays');
    assert.match(await page.locator('#h5-update-status').textContent(), /Check failed · Update available/);
    assert.equal(await page.locator('#h5-update-last-good').textContent(), 'Last checked 2 h ago');
    assert.equal(await page.locator('#h5-update-failed-at').count(), 1);
    await waitRow(page, 'local', 'check_failed');
    assert.equal(await row(page, 'local').locator('.h5-update-linked-retry').count(), 0, "this machine's retry is the dialog's button");
    // Try again asks again; it answers this time.
    w.localFail = null;
    await page.locator('#h5-update-retry').tap();
    await page.locator('#h5-update-now').waitFor();
    assert.equal(await page.locator('#h5-update-dialog [role="alert"]').count(), 0);
    await context.close();
    // A failed check that left no state at all is not "Checking…" for ever either.
    const bare = world({ localFail: ['UPDATE_CHECK_FAILED', null] });
    const second = await open(browser, bare);
    await openDialog(second.page);
    await second.page.locator('#h5-update-state[role="alert"]').waitFor();
    assert.equal(await second.page.locator('#h5-update-state').textContent(), 'Could not check for updates on This machine.');
    assert.equal(await second.page.locator('#h5-update-body .MuiCircularProgress-root').count(), 0);
    await second.context.close();
  },
};

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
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
  console.log('Also update in the Update dialog passed.');
})().catch(error => { console.error(error); process.exit(1); });
