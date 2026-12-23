// "Switch backend" in the page ("Switch backend" in docs/design/agent-backends.md), in real Chromium with every route mocked (no real provider, no key: the keys
// below do not exist), at computer size (1440x900, a mouse) and phone size (390x844, touch):
// - Who has it: the session row's menu of the task list has "Switch backend…" for a Claude session (the header's More menu has no session actions any more), none for a plain terminal or a row of an agent the page no longer has (codex, opencode); the session row's
//   menu of the task list has "Switch backend…" for the same sessions; the blue tag of the header is a button "Switch backend" that opens the same dialog.
// - The dialog: the options with their notes (Official's login, "<model> · key saved", "No key yet" with "Add key", the engine's reason for an unavailable
//   one); the current one marked "now"; Switch stays off until another backend is chosen; "Add key" goes to the group of that provider in Settings (DeepSeek or GLM).
// - Idle: POST { backend }. Working (the answer's state): the warning, "Stop and switch", POST { backend, force: true }. A 409 AGENT_BUSY of an idle-looking
//   session turns the dialog into that state. While the request runs: "Restarting on <Label>…" and the buttons are off. A failure is said in the dialog and the
//   tag is unchanged. Success: the dialog closes, the tag follows, the capsule "Now on <Label>", the terminal reconnects; Official clears the tag, also in Recent.
// - Fork ("Fork" in docs/design/agent-backends.md): the entry "Fork to another backend…" of the session row's menu opens the same dialog in fork mode: title "Fork session",
//   starts on the first other usable backend, no warning and no force even while the session works, the button "Fork"; POST …/terminals { agent, backend?, fork_from }; the NEW session opens and the old one is
//   not touched; a refusal is said in the dialog; an engine without `terminal:fork` has the entry off with the reason ("Switch backend: K01 needs an update first").
// - A linked engine goes through the proxy routes; one without `terminal:backend-switch` has the entry off with the reason ("Switch backend: K01 needs an update first"), and a pair it cannot run is off.
// SCREENSHOTS=<dir> saves the dialogs.
const { chromium } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { settled } = require('./browser-test-wait.cjs');

// A temporary data folder, so nothing here can reach the person's own data (the page itself only talks to the mocked routes).
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-backend-switch-browser-'));
process.env.T_AGENT_DATA_DIR = TEMP;

const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.SCREENSHOTS || '';
const SHORT = { timeout: 4000 };
const TOO_OLD = 'Claude Code 2.0.0 is too old for DeepSeek. Update Claude Code to 2.1.0 or newer.';

const LOCAL_TASKS = [{ id: 1, title: 'release-notes', status: 'doing' }];
const baseTerminals = () => [
  { terminal_id: 'default', title: 'Terminal 1' },
  { terminal_id: 'cl1', title: 'Claude 1', agent: 'claude' },
  { terminal_id: 'cx1', title: 'Old agent 1', agent: 'codex' }, // a row of an agent that is gone (an older engine, old data): a plain terminal for the page
  { terminal_id: 'oc1', title: 'Old agent 2', agent: 'opencode' }, // the same for an older engine's OpenCode row
];
// Linked engines: K01 has no switch route; K02 has them and can run Claude on GLM only.
const REMOTES = [
  { id: 7, name: 'K01', capabilities: ['terminal:control'] },
  { id: 8, name: 'K02', capabilities: ['terminal:control', 'terminal:backend-switch', 'terminal:backend:claude:glm', 'terminal:fork'] },
];

// What the engine answers to GET …/backends for `row` (`state`: what the server sees of the session).
function optionsOf(server, row) {
  const model = id => (id === 'deepseek' ? 'deepseek-flash' : 'glm-5.4[1m]');
  // What each choice does with the conversation: Claude resumes on every backend.
  const withSession = option => ({ ...option, session: 'resume' });
  return {
    agent: row.agent, current: row.backend || null, state: server.state, session: 'resume',
    options: [
      { id: null, label: 'Official', available: true },
      server.tooOld
        ? { id: 'deepseek', label: 'DeepSeek', model: model('deepseek'), key_set: true, available: false, reason: 'CLAUDE_TOO_OLD', message: TOO_OLD }
        : { id: 'deepseek', label: 'DeepSeek', model: model('deepseek'), key_set: server.keys.deepseek, available: true },
      { id: 'glm', label: 'GLM', model: model('glm'), key_set: server.keys.glm, region: 'cn', available: true },
    ].map(withSession),
  };
}

async function openPage(browser, wide) {
  const viewport = wide ? { width: 1440, height: 900 } : { width: 390, height: 844 };
  const context = await browser.newContext(wide ? { viewport, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) } : { viewport, isMobile: true, hasTouch: true, ...(SHOTS ? { deviceScaleFactor: 3 } : {}) });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(() => {
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; window.sockets.push(url); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send() {}
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1;
    window.WebSocket.CONNECTING = 0;
  });
  // The fake engines: the rows of the task (the local one and K02's), the answers of the two routes, and what they were sent.
  const server = {
    terminals: baseTerminals(), remote: baseTerminals().map(row => ({ ...row })), keys: { deepseek: true, glm: false }, state: 'idle', tooOld: false,
    posts: [], gets: [], answer: null, hold: null, switched: 0, forks: 0, forkAnswer: null,
  };
  await page.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const { pathname } = url;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (pathname === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(pathname)) return route.fulfill({ contentType: TYPES[path.extname(pathname)] || 'text/plain', body: fs.readFileSync(path.join(root, 'public', pathname)) });
    if (pathname === '/auth/me') return json({ effective_work_dir: '/home/t/tasks' });
    if (pathname === '/api/remote-servers') return json(REMOTES.map(({ id, name }) => ({ id, name })));
    const info = pathname.match(/^\/api\/remote-servers\/(\d+)\/info$/);
    if (info) return json({ capabilities: REMOTES.find(item => item.id === Number(info[1])).capabilities });
    if (/\/task-groups$/.test(pathname)) return json([{ key: 'doing', name: 'Doing', sort_order: 1 }]);
    if (pathname === '/api/tasks' && method === 'GET') return json(LOCAL_TASKS);
    const remoteTasks = pathname.match(/^\/api\/remote-servers\/(\d+)\/tasks$/);
    if (remoteTasks && method === 'GET') return json([{ id: 1, title: `Remote ${remoteTasks[1]}`, status: 'doing' }]);
    if (/^\/api\/tasks\/1\/terminals$/.test(pathname) && method === 'GET') return json(server.terminals);
    const remoteList = pathname.match(/^\/api\/remote-servers\/(\d+)\/tasks\/1\/terminals$/);
    if (remoteList && method === 'GET') return json(server.remote);
    // The two routes of the switch, local and through the proxy.
    const route2 = pathname.match(/^(\/api\/tasks|\/api\/remote-servers\/(\d+)\/tasks)\/1\/terminals\/([^/]+)\/(backends|backend)$/);
    if (route2) {
      const remote = Boolean(route2[2]);
      const rows = remote ? server.remote : server.terminals;
      const row = rows.find(item => item.terminal_id === route2[3]);
      if (!row) return json({ error: 'Not found' }, 404);
      if (route2[4] === 'backends') { server.gets.push(pathname); return json(optionsOf(server, row)); }
      const body = route.request().postDataJSON();
      server.posts.push([pathname, body]);
      if (server.hold) await server.hold;
      if (server.answer) { const answer = server.answer; server.answer = null; return json(answer.body, answer.status); }
      if (server.state !== 'idle' && !body.force) return json({ error: 'AGENT_BUSY', state: server.state, message: 'The agent is working. Switching stops the current turn.' }, 409);
      const next = body.backend === 'official' ? null : body.backend;
      const was = row.backend || null;
      if (next) row.backend = next; else delete row.backend;
      server.switched += 1;
      return json({ terminal_id: row.terminal_id, agent: row.agent, backend: next, changed: next !== was, resumed: true });
    }
    // The create route, for a fork: the new row is listed at once.
    const create = pathname.match(/^(\/api\/tasks|\/api\/remote-servers\/(\d+)\/tasks)\/1\/terminals$/);
    if (create && method === 'POST') {
      const body = route.request().postDataJSON();
      server.posts.push([pathname, body]);
      if (server.forkAnswer) { const answer = server.forkAnswer; server.forkAnswer = null; return json(answer.body, answer.status); }
      const rows = create[2] ? server.remote : server.terminals;
      server.forks += 1;
      const row = { terminal_id: `fk${server.forks}`, title: `Claude ${rows.length + server.forks}`, agent: 'claude', ...(body.backend ? { backend: body.backend } : {}), fork_from: body.fork_from };
      rows.push({ terminal_id: row.terminal_id, title: row.title, agent: 'claude', ...(body.backend ? { backend: body.backend } : {}) });
      return json(row, 201);
    }
    if (/\/terminal\/ack$/.test(pathname)) return json({ success: true });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const press = locator => (wide ? locator.click() : locator.tap());
  // A phone's task sheet is closed by Escape (the computer's sidebar stays).
  const closeSheet = async () => { if (!wide && (await page.locator('#h5-tasks').isVisible())) { await page.keyboard.press('Escape'); await page.locator('#h5-tasks').waitFor({ state: 'hidden', ...SHORT }); await settled(page); } };
  const openSheet = async () => {
    if (!wide && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
    await page.locator('#h5-tasks .h5-task-item', { hasText: 'release-notes' }).waitFor();
    if (!wide) await settled(page);
  };
  // Shows a session of the local task by its row in the task list.
  const show = async title => {
    await openSheet();
    const row = page.locator('#h5-tasks .h5-terminal-row', { hasText: title }).first();
    if (!(await row.waitFor({ timeout: 1500 }).then(() => true, () => false))) await press(page.locator('#h5-tasks .h5-task-item', { hasText: 'release-notes' }));
    await row.waitFor(SHORT);
    await press(row.locator('.h5-terminal-main'));
    await page.waitForFunction(name => (document.getElementById('h5-session-name') || {}).textContent === name, title, SHORT);
    if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
    await settled(page);
  };
  const more = async () => {
    await press(page.locator('#h5-header-more'));
    await page.locator('#h5-header-more-menu').waitFor(SHORT);
    await settled(page);
  };
  const closeMenu = async () => { await page.keyboard.press('Escape'); await page.locator('#h5-header-more-menu').waitFor({ state: 'detached', ...SHORT }); };
  // The session's actions are in the row menu of the task list (the header's More menu has none): the menu of the SHOWN session's row.
  const rowMenu = async () => {
    await openSheet();
    const row = page.locator('#h5-tasks .h5-terminal-row:has(.h5-terminal-main[aria-current="true"])').first();
    await row.waitFor(SHORT);
    await press(row.locator('.h5-terminal-more'));
    await page.locator('#h5-session-menu-actions').waitFor(SHORT);
    await settled(page);
  };
  const rowItem = label => page.locator('#h5-session-menu-actions [role="menuitem"]', { hasText: label }).first();
  // What is behind "More" (a submenu on the computer, in the popup's place on a phone): "Fork to another backend…" and "Restart" among them.
  const rowMore = async () => {
    await press(page.locator('#h5-session-menu [aria-haspopup="menu"]'));
    await page.locator(wide ? '#h5-session-submenu' : '#h5-session-menu [data-track-detail="Back"]').waitFor(SHORT);
    await settled(page);
  };
  // The texts of both levels of the menu that is open.
  const allItems = async () => {
    const texts = () => page.locator('#h5-session-menu-actions [role="menuitem"]').allTextContents();
    const first = await texts();
    if (!first.includes('More')) return { first, second: [] };
    await rowMore();
    return { first, second: wide ? await page.locator('#h5-session-submenu [role="menuitem"]').allTextContents() : (await texts()).filter(text => text !== 'Back') };
  };
  // Closes the menu from either level.
  const closeRowMenu = async () => {
    const second = page.locator('#h5-session-submenu, #h5-session-menu [data-track-detail="Back"]');
    if (await second.count()) { await page.keyboard.press('Escape'); await second.first().waitFor({ state: 'detached' }); }
    await page.keyboard.press('Escape');
    await page.locator('#h5-session-menu-actions').waitFor({ state: 'detached', ...SHORT });
  };
  const openDialog = async (label = 'Switch backend…') => {
    await rowMenu();
    await press(rowItem(label));
    await page.locator('#h5-backend-switch').waitFor(SHORT);
    await page.locator('#h5-backend-switch .h5-backend-option').first().waitFor(SHORT);
    await settled(page);
  };
  const closeDialog = async () => {
    await press(page.locator('#h5-backend-switch-cancel'));
    await page.locator('#h5-backend-switch').waitFor({ state: 'detached', ...SHORT });
  };
  const notes = () => page.evaluate(() => [...document.querySelectorAll('#h5-backend-switch .h5-backend-option')].map(node => [
    node.dataset.backend, node.querySelector('input').disabled, node.querySelector('.h5-backend-note').textContent, Boolean(node.querySelector('.h5-backend-now')),
  ]));
  const tag = () => page.locator('.h5-header .h5-backend-badge');
  return { context, page, server, pageErrors, wide, press, openSheet, closeSheet, show, more, closeMenu, rowMenu, rowItem, rowMore, allItems, closeRowMenu, openDialog, closeDialog, notes, tag };
}

const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name) }); };

// Who has the row and the tag button.
async function whoChecks(t) {
  const { page, wide, show, more, closeMenu, tag } = t;
  const size = wide ? 'computer' : 'phone';
  await show('Claude 1');
  // The header's More menu has no backend rows any more; the row menu of the shown session has them, before the stopping items.
  await more();
  assert.equal(await page.locator('#h5-session-backend, #h5-session-fork').count(), 0, `${size}: the header menu has no backend rows`);
  await closeMenu();
  await t.rowMenu();
  assert.equal(await t.rowItem('Switch backend…').getAttribute('aria-disabled'), null, `${size}: a local Claude session can switch`);
  const both = await t.allItems();
  assert.equal(both.first[both.first.indexOf('Switch backend…') + 1], 'More', `${size}: Switch backend is on the first level, before More`);
  assert.ok(both.second.includes('Fork to another backend…'), `${size}: Fork is behind More`);
  assert.ok(both.second.indexOf('Fork to another backend…') < both.second.indexOf('Restart in the working directory'), `${size}: before the stopping item`);
  await t.closeRowMenu();
  await t.closeSheet();
  assert.equal(await tag().count(), 0, `${size}: Official has no tag`);
  // The session row's menu in the task list.
  await t.openSheet();
  for (const [title, has] of [['Claude 1', true], ['Old agent 2', false], ['Terminal 1', false], ['Old agent 1', false]]) {
    await t.press(page.locator('#h5-tasks .h5-terminal-row', { hasText: title }).first().locator('.h5-terminal-more'));
    await page.locator('#h5-session-menu-actions').waitFor(SHORT);
    const items = await page.locator('#h5-session-menu-actions [role="menuitem"]').allTextContents();
    assert.equal(items.includes('Switch backend…'), has, `${size}: the row menu of ${title} ${has ? 'has' : 'has no'} "Switch backend…" (${items.join(' | ')})`);
    await t.closeRowMenu();
  }
  await t.closeSheet();
}

// The dialog, a switch from idle, the tag, the capsule, back to Official.
async function switchChecks(t) {
  const { page, server, wide, press, show, openDialog, closeDialog, notes, tag } = t;
  const size = wide ? 'computer' : 'phone';
  await show('Claude 1');
  await openDialog();
  assert.equal(await page.locator('#h5-backend-switch-title').textContent(), 'Switch backend', `${size}: the dialog is named`);
  assert.equal(await page.locator('#h5-backend-switch-sub').textContent(), 'Claude 1 · in release-notes', `${size}: it names the session and the task`);
  assert.deepEqual(await notes(), [
    ['official', false, 'Anthropic, your Claude login', true],
    ['deepseek', false, 'deepseek-flash[1m] · key saved'.replace('[1m]', ''), false],
    ['glm', true, 'No key yet', false],
  ], `${size}: the options, their notes and the one it is on`);
  assert.equal(await page.locator('#h5-backend-switch .h5-backend-add-key').count(), 1, `${size}: only GLM offers Add key`);
  assert.equal(await page.locator('#h5-backend-switch-go').isDisabled(), true, `${size}: Switch is off while nothing else is chosen`);
  assert.equal(await page.locator('#h5-backend-switch-go').textContent(), 'Switch');
  assert.equal(await page.locator('#h5-backend-switch-working').count(), 0, `${size}: an idle session has no warning`);
  assert.deepEqual(server.gets.slice(-1), ['/api/tasks/1/terminals/cl1/backends'], `${size}: the options come from the terminal's own route`);
  await shot(page, `${size}-1-dialog.png`);
  // "Add key": the group of that provider (GLM) in Settings; nothing was sent.
  await press(page.locator('#h5-backend-switch .h5-backend-add-key'));
  await page.locator('#h5-backend-switch').waitFor({ state: 'detached', ...SHORT });
  assert.equal(await page.evaluate(() => window.H5UI.get().settingsTarget && window.H5UI.get().settingsTarget.id), 'glm', `${size}: Add key opens Settings at the GLM group`);
  assert.equal(server.posts.length, 0, `${size}: nothing was switched`);
  await page.evaluate(() => window.H5UI.set({ settingsOpen: false }));
  await page.locator('#h5-settings').waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
  // Choose DeepSeek and switch.
  await openDialog();
  await press(page.locator('#h5-backend-switch input[data-backend="deepseek"]'));
  assert.equal(await page.locator('#h5-backend-switch-go').isEnabled(), true, `${size}: choosing another backend turns Switch on`);
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals/cl1/backend', { backend: 'deepseek' }], `${size}: an idle session sends { backend } and nothing else`);
  await tag().waitFor(SHORT);
  assert.equal(await tag().textContent(), 'DeepSeek', `${size}: the header shows the tag`);
  assert.equal(await tag().getAttribute('aria-label'), 'Switch backend', `${size}: the tag is a button named Switch backend`);
  assert.match(await page.locator('.h5-notice-capsule').first().textContent(), /Now on DeepSeek/, `${size}: the capsule says it`);
  await shot(page, `${size}-2-after.png`);
  assert.ok((await page.evaluate(() => window.sockets.length)) >= 2, `${size}: the terminal connected again`);
  // The tag opens the dialog: DeepSeek is the current one now.
  await t.closeSheet(); // the phone's task sheet (where the row menu was) would cover the header
  await press(tag());
  await page.locator('#h5-backend-switch .h5-backend-option').first().waitFor(SHORT);
  assert.deepEqual((await notes()).map(row => [row[0], row[3]]), [['official', false], ['deepseek', true], ['glm', false]], `${size}: the tag opens the dialog on the current backend`);
  // Back to Official: the tag goes, and so does the one of the Recent entry (it keeps the explicit 'official').
  await press(page.locator('#h5-backend-switch input[data-backend="official"]'));
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals/cl1/backend', { backend: null }], `${size}: Official is { backend: null }`);
  await page.waitForFunction(() => !document.querySelector('.h5-header .h5-backend-badge'), null, SHORT);
  const recent = await page.evaluate(() => window.H5UI.get().recent.filter(entry => entry.terminalId === 'cl1').map(entry => entry.backend || null));
  assert.deepEqual(recent, ['official'], `${size}: the Recent entry says 'official', which is never drawn`);
  await t.openSheet();
  await press(page.locator('#h5-tab-recent'));
  await page.locator('.h5-recent-row', { hasText: 'Claude 1' }).waitFor(SHORT);
  assert.equal(await page.locator('.h5-recent-row:has-text("Claude 1") .h5-backend-badge').count(), 0, `${size}: the Recent row has no tag`);
  await press(page.locator('#h5-tab-tasks'));
  await t.closeSheet();
}

// Working: the warning and Stop and switch; a 409 turns an idle-looking dialog into it; busy line; failure; unavailable option.
async function stateChecks(t) {
  const { page, server, wide, press, show, openDialog, closeDialog, notes, tag } = t;
  const size = wide ? 'computer' : 'phone';
  server.keys.glm = true;
  await show('Claude 1');
  // The answer says the agent works.
  server.state = 'running';
  await openDialog();
  assert.match(await page.locator('#h5-backend-switch-working').textContent(), /^Claude is working\. Switching stops the current turn; what it has written to files so far stays\./, `${size}: the warning names the agent`);
  await page.locator('input[data-backend="glm"]').check({ force: true }).catch(async () => press(page.locator('#h5-backend-switch input[data-backend="glm"]')));
  assert.equal(await page.locator('#h5-backend-switch-go').textContent(), 'Stop and switch', `${size}: the button says what it does`);
  assert.equal(await page.locator('#h5-backend-switch-note').textContent(), 'The session restarts and continues this conversation on the new backend. The text of this terminal is cleared; the conversation is not.', `${size}: Claude onto a provider says it continues the conversation`);
  assert.equal(await page.locator('#h5-backend-switch-go').evaluate(node => getComputedStyle(node).color !== getComputedStyle(document.querySelector('#h5-backend-switch-cancel')).color), true, `${size}: it is in the error colour, not the cancel colour`);
  await shot(page, `${size}-3-working.png`);
  // The request holds: the busy line and the off buttons.
  let release;
  server.hold = new Promise(resolve => { release = resolve; });
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch-busy').waitFor(SHORT);
  assert.equal(await page.locator('#h5-backend-switch-busy').textContent(), 'Restarting on GLM…', `${size}: the progress line names the backend`);
  assert.equal(await page.locator('#h5-backend-switch-cancel').isDisabled(), true, `${size}: Cancel is off while it runs`);
  assert.equal(await page.locator('#h5-backend-switch-go').isDisabled(), true, `${size}: so is Switch`);
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals/cl1/backend', { backend: 'glm', force: true }], `${size}: a working session sends force`);
  await shot(page, `${size}-4-busy.png`);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#h5-backend-switch').count(), 1, `${size}: Escape does not close it while it runs`);
  server.hold = null;
  server.answer = { status: 500, body: { error: 'BACKEND_SWITCH_FAILED', message: 'The session could not start on GLM. It is back on Official.' } };
  release();
  await page.locator('#h5-backend-switch-error').waitFor(SHORT);
  assert.equal(await page.locator('#h5-backend-switch-error').textContent(), 'Could not switch: The session could not start on GLM. It is back on Official.', `${size}: a failure is said in the dialog`);
  assert.equal(await page.locator('#h5-backend-switch-busy').count(), 0, `${size}: the progress line is gone`);
  assert.equal(await tag().count(), 0, `${size}: the session keeps its old backend`);
  assert.equal(await page.locator('#h5-backend-switch-cancel').isEnabled(), true, `${size}: the dialog can be closed again`);
  await shot(page, `${size}-5-failed.png`);
  await closeDialog();
  // An idle-looking session that is busy by the time of the request: 409 AGENT_BUSY.
  server.state = 'idle';
  await openDialog();
  assert.equal(await page.locator('#h5-backend-switch-working').count(), 0, `${size}: no warning yet`);
  server.state = 'waiting';
  await press(page.locator('#h5-backend-switch input[data-backend="deepseek"]'));
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch-working').waitFor(SHORT);
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals/cl1/backend', { backend: 'deepseek' }], `${size}: the first try had no force`);
  assert.match(await page.locator('#h5-backend-switch-working').textContent(), /^Claude is waiting for an answer\. Switching ends that question/, `${size}: the 409 names the state`);
  assert.equal(await page.locator('#h5-backend-switch-go').textContent(), 'Stop and switch', `${size}: the dialog turned into the working state`);
  assert.equal(await page.locator('#h5-backend-switch-error').count(), 0, `${size}: no error line for it`);
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.posts.at(-1), ['/api/tasks/1/terminals/cl1/backend', { backend: 'deepseek', force: true }], `${size}: then it is sent with force`);
  await tag().waitFor(SHORT);
  assert.equal(await tag().textContent(), 'DeepSeek');
  // Back on Official the conversation goes on too.
  server.state = 'idle';
  await openDialog();
  await press(page.locator('#h5-backend-switch input[data-backend="official"]'));
  assert.equal(await page.locator('#h5-backend-switch-note').textContent(), 'The session restarts and continues this conversation on the new backend. The text of this terminal is cleared; the conversation is not.', `${size}: back to Official says it continues`);
  await closeDialog();
  // An option the engine says is unavailable keeps its reason and cannot be chosen.
  server.state = 'idle';
  server.tooOld = true;
  delete server.terminals.find(row => row.terminal_id === 'cl1').backend; // the page reads the list again: Official
  await page.reload();
  await show('Claude 1');
  await openDialog();
  const rows = await notes();
  assert.deepEqual(rows[1], ['deepseek', true, TOO_OLD, false], `${size}: the unavailable option shows the engine's reason and is off`);
  assert.equal(await page.locator('#h5-backend-switch .h5-backend-add-key').count(), 0, `${size}: Add key is not offered for it`);
  assert.match(await page.locator('#h5-backend-switch').textContent(), /A backend that cannot run on this engine stays in the list with its reason\./, `${size}: the note explains it`);
  await shot(page, `${size}-6-unavailable.png`);
  await closeDialog();
}

// Fork: the row, the dialog in fork mode, the request, the new session, a refusal.
async function forkChecks(t) {
  const { page, server, wide, press, show, more, closeMenu, closeDialog, notes } = t;
  const size = wide ? 'computer' : 'phone';
  server.keys = { deepseek: true, glm: true };
  server.state = 'idle';
  server.tooOld = false;
  // The linked engines have sessions called "Claude 1" too, so the local one is opened by its address, not by its row in the list.
  await page.evaluate(() => window.H5UI.actions.openRow('local|1', { kind: 'terminal', id: 'cl1' }));
  await page.waitForFunction(() => { const ui = window.H5UI.get(); return ui.shownTarget && ui.shownTarget.sourceKey === 'local' && ui.shownTarget.terminalId === 'cl1'; }, null, SHORT);
  await settled(page);
  await t.rowMenu();
  await t.rowMore();
  assert.equal(await t.rowItem('Fork to another backend…').getAttribute('aria-disabled'), null);
  await press(t.rowItem('Fork to another backend…'));
  await page.locator('#h5-backend-switch .h5-backend-option').first().waitFor(SHORT);
  await settled(page);
  assert.equal(await page.locator('#h5-backend-switch-title').textContent(), 'Fork session', `${size}: the dialog is in fork mode`);
  assert.equal(await page.locator('#h5-backend-switch-go').textContent(), 'Fork');
  // The earlier checks left Claude 1 on some backend: the dialog starts on the first OTHER usable one (Official, then DeepSeek).
  const { picked, now } = await page.evaluate(() => ({ picked: window.H5UI.get().backendSwitch.picked, now: window.H5UI.get().backendSwitch.info.current || 'official' }));
  assert.equal(picked, now === 'official' ? 'deepseek' : 'official', `${size}: it starts on the first other usable backend (now ${now})`);
  assert.match(await page.locator('#h5-backend-switch-note').textContent(), /A copy of this conversation opens as a new session/);
  await shot(page, `${size}-8-fork.png`);
  // A working session: no warning, no force, the button is still "Fork".
  await closeDialog();
  server.state = 'running';
  await page.evaluate(() => window.H5UI.actions.openBackendFork());
  await page.locator('#h5-backend-switch .h5-backend-option').first().waitFor(SHORT);
  assert.equal(await page.locator('#h5-backend-switch-working').count(), 0, `${size}: forking does not warn about stopping the turn`);
  assert.equal(await page.locator('#h5-backend-switch-go').textContent(), 'Fork');
  assert.equal(await page.locator('#h5-backend-switch-go').isEnabled(), true);
  // A refusal stays in the dialog and nothing opens.
  server.forkAnswer = { status: 409, body: { error: 'NOTHING_TO_FORK', message: 'No message has been sent in this session yet, so there is nothing to copy. Start a new session instead.' } };
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch-error').waitFor(SHORT);
  assert.match(await page.locator('#h5-backend-switch-error').textContent(), /^Could not fork: No message has been sent/);
  assert.equal(await page.locator('#h5-session-name').textContent(), 'Claude 1', `${size}: the shown session did not change`);
  // The fork: a new session opens; the old one is untouched (no switch request, no reconnect needed).
  const switched = server.switched;
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch').waitFor({ state: 'detached', ...SHORT });
  const post = server.posts.at(-1);
  assert.deepEqual(post, ['/api/tasks/1/terminals', { agent: 'claude', ...(picked === 'official' ? {} : { backend: picked }), fork_from: 'cl1' }], `${size}: the create route with fork_from`);
  await page.waitForFunction(() => /^Claude \d+$/.test((document.getElementById('h5-session-name') || {}).textContent || '') && document.getElementById('h5-session-name').textContent !== 'Claude 1', null, SHORT);
  assert.equal(server.switched, switched, `${size}: the source was not switched`);
  if (picked === 'official') assert.equal(await t.tag().count(), 0, `${size}: the new session on Official has no tag`);
  else assert.equal(await t.tag().textContent(), 'DeepSeek', `${size}: the new session wears the DeepSeek tag`);
  assert.ok(server.terminals.some(row => row.terminal_id === 'cl1'), `${size}: the source is still listed`);
  server.state = 'idle';
  // The session row's menu has it too, for a Claude session only.
  await t.openSheet();
  for (const [title, has] of [['Claude 1', true], ['Terminal 1', false], ['Old agent 2', false]]) {
    await press(page.locator('#h5-tasks .h5-terminal-row', { hasText: title }).first().locator('.h5-terminal-more'));
    await page.locator('#h5-session-menu-actions').waitFor(SHORT);
    const { first, second } = await t.allItems();
    assert.equal([...first, ...second].some(item => item.startsWith('Fork to another backend')), has, `${size}: the row menu of ${title} ${has ? 'has' : 'has no'} the fork row`);
    await t.closeRowMenu();
  }
  await t.closeSheet();
}

// A linked engine: K02 through the proxy (a pair it cannot run is off); K01 without the capability has the row off.
async function engineChecks(t) {
  const { page, server, wide, press, openSheet, openDialog, closeDialog, notes } = t;
  const size = wide ? 'computer' : 'phone';
  server.keys = { deepseek: true, glm: true };
  const showRemote = async (taskTitle, session) => {
    await openSheet();
    await press(page.locator('#h5-tasks .h5-task-item', { hasText: taskTitle }));
    // The rows of the linked engine's task only: the local task is open too and has a "Claude 1" of its own, and its list reads "Loading…" until the engine answers.
    const row = page.locator(`#h5-tasks .h5-terminal-list[aria-label="${taskTitle}"] .h5-terminal-row`, { hasText: session }).first();
    await row.waitFor(SHORT);
    await press(row.locator('.h5-terminal-main'));
    await page.waitForFunction(([name, key]) => (document.getElementById('h5-session-name') || {}).textContent === name && window.H5UI.get().sourceKey === key, [session, `remote:${taskTitle.replace(/\D+/g, '')}`], SHORT);
    if (!wide) await page.locator('#h5-tasks').waitFor({ state: 'hidden' });
    await settled(page);
  };
  await page.locator('#h5-tasks .h5-task-item, .h5-task-item').first().waitFor({ state: 'attached', ...SHORT }).catch(() => {});
  await openSheet();
  await page.locator('#h5-tasks .h5-task-item', { hasText: 'Remote 8' }).waitFor(SHORT);
  await showRemote('Remote 8', 'Claude 1');
  await openDialog();
  assert.deepEqual(server.gets.slice(-1), ['/api/remote-servers/8/tasks/1/terminals/cl1/backends'], `${size}: the options come through the proxy route`);
  assert.equal(await page.locator('#h5-backend-switch-sub').textContent(), 'Claude 1 · in Remote 8 · on K02', `${size}: the dialog names the engine`);
  const rows = await notes();
  assert.deepEqual(rows.map(row => [row[0], row[1], row[2]]), [
    ['official', false, 'Anthropic, the Claude login of K02'],
    ['deepseek', true, 'K02 needs an update first'],
    ['glm', false, 'glm-5.4[1m] · key saved'],
  ], `${size}: the pair K02 cannot run stays in the list with the reason`);
  await shot(page, `${size}-7-engine.png`);
  await press(page.locator('#h5-backend-switch input[data-backend="glm"]'));
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch').waitFor({ state: 'detached', ...SHORT });
  assert.deepEqual(server.posts.at(-1), ['/api/remote-servers/8/tasks/1/terminals/cl1/backend', { backend: 'glm' }], `${size}: the switch goes through the proxy route`);
  await page.locator('.h5-header .h5-backend-badge').waitFor(SHORT);
  assert.equal(await page.locator('.h5-header .h5-backend-badge').textContent(), 'GLM', `${size}: the tag is GLM`);
  // K02 forks through the proxy's create route (its session is the one shown: it was just switched to GLM).
  await t.rowMenu();
  await t.rowMore();
  await press(t.rowItem('Fork to another backend…'));
  await page.locator('#h5-backend-switch .h5-backend-option').first().waitFor(SHORT);
  await settled(page);
  await press(page.locator('#h5-backend-switch-go'));
  await page.locator('#h5-backend-switch').waitFor({ state: 'detached', ...SHORT });
  assert.equal(server.posts.at(-1)[0], '/api/remote-servers/8/tasks/1/terminals', `${size}: the fork goes through the proxy`);
  assert.equal(server.posts.at(-1)[1].fork_from, 'cl1');
  // K01 lists no terminal:backend-switch: the row is off, with the reason; the session shows no tag button.
  await showRemote('Remote 7', 'Claude 1');
  await page.waitForFunction(() => { const from = window.H5UI.get().sources.find(item => item.label === 'K01'); return from && Array.isArray(from.capabilities); }, null, SHORT); // its /info was read
  await t.rowMenu();
  const item = t.rowItem('Switch backend');
  assert.equal(await item.getAttribute('aria-disabled'), 'true', `${size}: the row is off on K01`);
  assert.equal((await item.textContent()).trim(), 'Switch backend: K01 needs an update first', `${size}: with the reason`);
  await page.keyboard.press('Escape');
  await page.locator('#h5-session-menu-actions').waitFor({ state: 'detached', ...SHORT });
  await t.closeSheet();
  const before = server.posts.length;
  await page.evaluate(() => window.H5UI.actions.openBackendSwitch());
  await page.locator('#h5-backend-switch-error').waitFor(SHORT);
  assert.equal(await page.locator('#h5-backend-switch-error').textContent(), 'This engine needs an update before a session can switch its backend.', `${size}: opened anyway, it says so`);
  assert.equal(await page.locator('#h5-backend-switch-go').isDisabled(), true);
  assert.equal(server.posts.length, before, `${size}: nothing was sent`);
  await closeDialog();
  // The fork row is off on K01 too (no terminal:fork), with the reason; nothing is sent when it is opened anyway.
  await t.rowMenu();
  await t.rowMore();
  const forkItem = t.rowItem('Fork to another backend');
  assert.equal(await forkItem.getAttribute('aria-disabled'), 'true', `${size}: the fork row is off on K01`);
  assert.equal((await forkItem.textContent()).trim(), 'Fork to another backend: K01 needs an update first', `${size}: with the reason`);
  await t.closeRowMenu();
  await t.closeSheet();
  await page.evaluate(() => window.H5UI.actions.openBackendFork());
  await page.locator('#h5-backend-switch-error').waitFor(SHORT);
  assert.equal(await page.locator('#h5-backend-switch-error').textContent(), 'This engine needs an update before a session can be forked.');
  assert.equal(server.posts.length, before, `${size}: nothing was sent`);
  await closeDialog();
}

(async () => {
  const browser = await chromium.launch();
  try {
    for (const wide of [true, false]) {
      const t = await openPage(browser, wide);
      try {
        await whoChecks(t);
        await switchChecks(t);
        await stateChecks(t);
        await engineChecks(t);
        await forkChecks(t);
        assert.deepEqual(t.pageErrors, [], `${wide ? 'computer' : 'phone'}: no page error`);
      } finally { await t.context.close(); }
    }
    console.log('Switch backend browser checks passed');
  } finally {
    await browser.close();
    fs.rmSync(TEMP, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });
