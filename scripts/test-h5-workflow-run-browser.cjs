// "Run browser workflow" of the page ("Run from the page" in docs/design/browser-workflows.md), in real Chromium with every route mocked as the plan's
// section 1.6 says (no real engine, no browser extension, nothing typed into a session): this machine T01 with an agent session, a plain shell and a Claude
// session that is working, a linked engine K01 (capability `browser:workflows`) and K02 (an older engine whose /info lacks it).
// - The session header's More: "Run browser workflow…" (`#h5-header-workflow`) after "Open in VS Code" and before Remember this, 44px; absent for a plain shell.
//   The dialog's chunk is not requested before the first open.
// - From the menu (frame 8): the session is fixed, the first workflow is chosen, its inputs start from their defaults, Enter runs: one POST to the engine of
//   the session with { task_id, terminal_id, vars, updated_at }, the capsule "Sent to claude-1", the dialog closes. A session that is working: the dialog says so
//   and Run is off. A linked engine's session posts through the proxy path and reads only that engine's targets.
// - From a workflow (frames 5, 11; opened as Settings does, through the chunk): the inputs, then the idle sessions of every engine whose browser is connected,
//   the one that used the browser last chosen, a working one shown and disabled, K02 named as older and never asked, a 501 of K01 named the same way; the run
//   of a K01 session goes to the proxy path. An input without a default is required.
// - No session can take it (frame 6) and no browser (frame 7, with Check again); the session that got busy between the list and the tap (frame 13): the
//   error stays in the dialog, the list is read again and another session is chosen. Escape cancels without a request.
// Runs at 1440x900 with a mouse and 390x844 touch. H5_SHOT_DIR=<dir> saves a screenshot of each frame.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { activityStreamMock } = require('./h5-activity-stream-mock.cjs');
const root = path.resolve(__dirname, '..');
const ORIGIN = 'http://h5.test';
const TYPES = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const SHOTS = process.env.H5_SHOT_DIR || '';
const LOCAL_ID = '6c1d1c1e-0000-4000-8000-0000000000c1';
const K01_ID = '6c1d1c1e-0000-4000-8000-0000000000k1';
const WAIT = { timeout: 10000 };
const pageErrors = [];

const SESSIONS = {
  local: { task: 'SELF-TAGENT', session: 'Dev session', taskId: 1, terminalId: 'c1' },
  shell: { task: 'SELF-TAGENT', session: 'Plain shell', taskId: 1, terminalId: 'c2' },
  k01: { task: 'K01 work', session: 'Remote session', taskId: 5, terminalId: 'k1' },
};
const WORKFLOWS = {
  wf_report001: { id: 'wf_report001', name: 'Export the weekly report', description: '', site: 'acme.example', start_url: 'https://acme.example/reports', steps: new Array(7).fill({}), updated_at: 1700000000100,
    vars: [{ name: 'search', label: 'Search', default: 'Q3 revenue', kind: 'text' }, { name: 'period', label: 'Period', default: 'Last week', kind: 'text' }] },
  wf_standup01: { id: 'wf_standup01', name: 'Post the standup note', description: '', site: 'chat.northwind.example', start_url: 'https://chat.northwind.example', steps: new Array(5).fill({}), updated_at: 1700000000050,
    vars: [{ name: 'note', label: 'Note', default: null, kind: 'text' }] },
  wf_invoices1: { id: 'wf_invoices1', name: 'Download last month’s invoices', description: '', site: 'billing.example', start_url: 'https://billing.example', steps: new Array(9).fill({}), updated_at: 1700000000010, vars: [] },
};
const summary = workflow => ({ id: workflow.id, name: workflow.name, site: workflow.site, steps: workflow.steps.length, vars: workflow.vars.map(item => item.name), updated_at: workflow.updated_at, updated_by: 'T01', last_run: null });

// What the mocked API answers; each case sets what it needs. `calls` records the requests the cases look at.
const mock = { calls: [], requests: [], local: null, k01: null, run: null };
const ago = ms => Date.now() - ms;
const target = (task, terminal, extra = {}) => ({ key: `${task}|${terminal}`, task_id: task, terminal_id: terminal, task_title: 'Task', name: terminal, agent: 'claude', state: 'idle', can_take: true, last_browser_at: null, ...extra });
const targets = (sessions, connected = true, name = 'T01') => ({ engine: { instance_id: LOCAL_ID, name }, browser: { connected, name: connected ? 'Chrome' : null }, sessions });
const defaultLocal = () => targets([
  target(1, 'c1', { task_title: 'Weekly report', name: 'claude-1', last_browser_at: ago(2 * 60000) }),
  target(2, 'c3', { task_title: 'Invoice export', name: 'codex-2', agent: 'codex' }),
  target(3, 'c4', { task_title: 'Fix login redirect', name: 'claude-2', state: 'running', can_take: false }),
]);
const defaultK01 = () => targets([target(5, 'k1', { task_title: 'K01 work', name: 'remote-1', agent: 'opencode', last_browser_at: ago(30 * 60000) })], true, 'K01');
const reset = () => { mock.calls = []; mock.local = defaultLocal; mock.k01 = defaultK01; mock.run = () => ({ sent: true, session: { name: 'claude-1', task_title: 'Weekly report' }, prompt: '' }); };

async function openPage(browser, { viewport, touch = false }) {
  const context = await browser.newContext({ viewport, ...(touch ? { isMobile: true, hasTouch: true } : {}), deviceScaleFactor: SHOTS ? 2 : 1 });
  const page = await context.newPage();
  mock.requests = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('request', request => mock.requests.push(request.url()));
  await page.addInitScript(() => {
    localStorage.setItem('h5-columns', JSON.stringify({ on: false }));
    window.sockets = [];
    window.WebSocket = class {
      constructor(url) { this.url = url; this.readyState = 0; this.sent = []; window.sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
      send(data) { this.sent.push(typeof data === 'string' ? data : new TextDecoder().decode(data)); }
      close() { this.readyState = 3; }
    };
    window.WebSocket.OPEN = 1; window.WebSocket.CONNECTING = 0;
  });
  await page.addInitScript(activityStreamMock);
  await context.route(`${ORIGIN}/**`, async route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const method = route.request().method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const reply = answer => (answer && answer.status ? json(answer.body, answer.status) : json(answer));
    if (p === '/h5') return route.fulfill({ contentType: 'text/html', body: fs.readFileSync(path.join(root, 'public/h5.html'), 'utf8') });
    if (/^\/(js|css|vendor)\//.test(p)) {
      const file = path.join(root, 'public', p);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ contentType: TYPES[path.extname(p)] || 'text/plain', body: fs.readFileSync(file) });
    }
    // The routes of section 1.6: the page's own, and the proxy of a linked engine.
    if (p === '/api/browser-workflows' && method === 'GET') return json({ engine: { instance_id: LOCAL_ID, name: 'T01' }, workflows: Object.values(WORKFLOWS).map(summary), limits: { workflows: 50 } });
    if (p === '/api/browser-workflows/targets') { mock.calls.push({ method, path: p }); return reply(mock.local()); }
    if (p === '/api/remote-servers/7/browser-workflows/targets') { mock.calls.push({ method, path: p }); return reply(mock.k01()); }
    if (p === '/api/remote-servers/8/browser-workflows/targets') { mock.calls.push({ method, path: p }); return json({ error: 'BROWSER_WORKFLOWS_UNSUPPORTED', message: 'This device runs an older version without browser workflows; update it first' }, 501); }
    const detail = /^\/api\/browser-workflows\/(wf_[a-z0-9]+)$/.exec(p);
    if (detail && method === 'GET') return WORKFLOWS[detail[1]] ? json({ workflow: WORKFLOWS[detail[1]], texts: [], runs: [], run_prompt: '' }) : json({ error: 'WORKFLOW_NOT_FOUND', message: 'No such workflow' }, 404);
    const run = /^(\/api(?:\/remote-servers\/7)?\/browser-workflows)\/(wf_[a-z0-9]+)\/run$/.exec(p);
    if (run && method === 'POST') {
      const entry = { method, path: p, body: route.request().postDataJSON() };
      mock.calls.push(entry);
      return reply(mock.run(entry));
    }
    if (p === '/api/system/version') return json({ app_version: '2.181.0', boot_id: 'b1', engine_name: 'T01', instance_id: LOCAL_ID });
    if (p === '/api/task-order') return json({ order: [], updated_at: 1 });
    if (p === '/api/task-list/hidden-devices') return json({ hidden: [] });
    if (p === '/api/remote-servers') return json([{ id: 7, name: 'K01', status: 'online', enabled: true, instance_id: K01_ID }, { id: 8, name: 'K02', status: 'online', enabled: true, instance_id: 'inst-k02' }]);
    if (p === '/api/remote-servers/7/info') return json({ capabilities: ['tasks:archive', 'browser:workflows'] });
    if (p === '/api/remote-servers/8/info') return json({ capabilities: ['tasks:archive'] });
    if (p === '/api/tasks' && method === 'GET') return json([{ id: 1, title: SESSIONS.local.task, status: 'doing', work_dir: '/work/self' }]);
    if (p === '/api/remote-servers/7/tasks' && method === 'GET') return json([{ id: 5, title: SESSIONS.k01.task, status: 'doing', work_dir: '/work/k01' }]);
    if (p === '/api/remote-servers/8/tasks' && method === 'GET') return json([]);
    if (/^\/api\/(remote-servers\/\d+\/)?task-groups$/.test(p)) return json([{ key: 'doing', name: 'In progress', sort_order: 1 }]);
    if (/terminal-activity$|terminal-subagents$/.test(p)) return json({});
    if (p === '/api/tasks/1/terminals' && method === 'GET') return json([{ terminal_id: 'c1', title: SESSIONS.local.session, agent: 'claude' }, { terminal_id: 'c2', title: SESSIONS.shell.session }]);
    if (p === '/api/remote-servers/7/tasks/5/terminals' && method === 'GET') return json([{ terminal_id: 'k1', title: SESSIONS.k01.session, agent: 'claude' }]);
    if (p === '/api/remote-servers/8/tasks/6/terminals' && method === 'GET') return json([]);
    if (/\/terminal\/(ack|control)$/.test(p)) return json({ success: true });
    if (/\/agent\/conversations$/.test(p)) return json([]);
    if (p === '/api/system/check-update' || p === '/api/system/update-status') return json({ status: 'up_to_date', local_version: '1.0.0' });
    return json({ error: 'not mocked' }, 404);
  });
  await page.goto(`${ORIGIN}/h5`);
  const press = locator => (touch ? locator.tap() : locator.click());
  return { context, page, press, touch };
}

const settle = page => page.waitForFunction(() => !document.getAnimations().some(animation => animation.playState === 'running' && animation.effect.getComputedTiming().iterations !== Infinity));
const shot = async (page, name) => { if (!SHOTS) return; fs.mkdirSync(SHOTS, { recursive: true }); await settle(page); await page.screenshot({ path: path.join(SHOTS, name) }); };
const until = async (check, label, ms = 10000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) throw new Error(`timed out: ${label}`); await new Promise(resolve => setTimeout(resolve, 50)); } };

async function showSession(t, which) {
  const { page, press, touch } = t;
  const { task, session } = SESSIONS[which];
  if (touch && !(await page.locator('#h5-tasks').isVisible())) await page.locator('#h5-open-tasks').tap();
  await page.locator('#h5-tasks').waitFor({ state: 'visible' });
  const row = page.locator('#h5-tasks .h5-terminal-main', { hasText: session });
  await page.locator('.h5-task-item', { hasText: task }).waitFor(WAIT);
  if (!(await row.count())) await press(page.locator('.h5-task-item', { hasText: task }));
  await press(row);
  await page.waitForFunction(name => document.getElementById('h5-session-name').textContent === name, session, WAIT);
  if (touch && (await page.locator('#h5-tasks').isVisible())) await page.keyboard.press('Escape').catch(() => {});
  await page.locator('#h5-tasks').waitFor({ state: touch ? 'hidden' : 'visible', ...WAIT }).catch(() => {});
  await settle(page);
}
const openMore = async t => { await t.press(t.page.locator('#h5-header-more')); await t.page.locator('#h5-header-more-menu [role="menu"]').waitFor(); await settle(t.page); };
const menuIds = page => page.locator('#h5-header-more-menu [role="menuitem"], #h5-header-more-menu [role="menuitemcheckbox"]').evaluateAll(items => items.map(el => el.id));
const dialogOf = page => page.locator('#h5-workflow-run');
const sessionRows = page => page.locator('#h5-workflow-run .h5-workflow-run-session');
const rowTexts = page => sessionRows(page).evaluateAll(rows => rows.map(row => ({ text: row.innerText.replace(/\s+/g, ' ').trim(), disabled: row.classList.contains('Mui-disabled'), selected: row.dataset.selected === 'true' })));
const noticeText = page => page.evaluate(() => { const node = document.querySelector('.h5-notice'); return node ? node.textContent : null; });

// Opens the dialog for a workflow the way Settings does (lazy-screens.jsx `openWorkflowRun` imports this chunk and calls the same function).
async function openForWorkflow(t, id) {
  const chunk = fs.readdirSync(path.join(root, 'public/js/chunks')).find(name => /^screen-workflow-run-[A-Z0-9]{8}\.js$/.test(name));
  assert.ok(chunk, 'the chunk of the Run dialog is built');
  await t.page.evaluate(([url, workflow]) => import(url).then(module => module.runWorkflowDialog(window.H5UI, { workflow })), [`/js/chunks/${chunk}`, { id, name: WORKFLOWS[id].name }]);
  await dialogOf(t.page).waitFor(WAIT);
  await settle(t.page);
}
async function openFromMenu(t) {
  await openMore(t);
  await t.press(t.page.locator('#h5-header-workflow'));
  await t.page.locator('#h5-header-more-menu').waitFor({ state: 'detached' });
  await dialogOf(t.page).waitFor(WAIT);
  await settle(t.page);
}
async function closeDialog(t) {
  if (await dialogOf(t.page).count()) await t.press(t.page.locator('#h5-workflow-run-cancel'));
  await t.page.locator('#h5-workflow-run-root').waitFor({ state: 'detached', ...WAIT });
}

// The dialog pattern: an h6 title, text buttons at the bottom right with the dismissive one first, a contained Run, a phone keeps 16px at the sides.
async function checkPattern(t, label, buttons) {
  const { page } = t;
  assert.equal(await page.locator('#h5-workflow-run-title').evaluate(el => el.classList.contains('MuiTypography-h6')), true, `${label}: an h6 title`);
  const got = await page.locator('#h5-workflow-run .MuiDialogActions-root button').evaluateAll(list => list.map(b => [b.textContent, b.classList.contains('MuiButton-contained') ? 'contained' : 'text']));
  assert.deepEqual(got, buttons, `${label}: the buttons`);
  const box = await page.locator('#h5-workflow-run .MuiDialog-paper').boundingBox();
  assert.equal(await page.locator('#h5-workflow-run .MuiDialog-paper').evaluate(el => getComputedStyle(el).borderRadius), '8px', `${label}: an 8px radius`);
  if (t.touch) {
    assert.equal(Math.round(box.x), 16, `${label}: a 16px margin`);
    for (const button of await page.locator('#h5-workflow-run .MuiDialogActions-root button').all()) assert.ok((await button.evaluate(el => el.offsetHeight)) >= 44, `${label}: 44px buttons`);
  }
}

async function menuRow(t, label) {
  const { page } = t;
  await showSession(t, 'local');
  await openMore(t);
  const ids = await menuIds(page);
  assert.ok(ids.indexOf('h5-header-workflow') > -1, `${label}: the row is there (${ids})`);
  assert.equal(ids[ids.indexOf('h5-header-workflow') - 1], 'h5-header-vscode', `${label}: right after Open in VS Code`);
  assert.equal(ids[ids.indexOf('h5-header-workflow') + 1], 'h5-header-remember', `${label}: before Remember this`);
  const row = page.locator('#h5-header-workflow');
  assert.equal(await row.textContent(), 'Run browser workflow…');
  assert.equal(await row.getAttribute('role'), 'menuitem');
  assert.ok((await row.evaluate(el => el.offsetHeight)) >= 44, `${label}: a 44px row`);
  assert.equal(await row.locator('svg').count(), 1, `${label}: an icon`);
  await shot(page, `menu-${label}.png`);
  await page.keyboard.press('Escape');
  await page.locator('#h5-header-more-menu').waitFor({ state: 'detached' });
  await showSession(t, 'shell');
  await openMore(t);
  assert.equal(await page.locator('#h5-header-workflow').count(), 0, `${label}: no row in a plain shell`);
  assert.ok((await menuIds(page)).includes('h5-header-remember'), `${label}: the rest of the menu stays`);
  await page.keyboard.press('Escape');
  await page.locator('#h5-header-more-menu').waitFor({ state: 'detached' });
}

// Frame 8: from the session.
async function fromSession(t, label) {
  const { page, press } = t;
  reset();
  await showSession(t, 'local');
  assert.equal(mock.requests.some(url => /screen-workflow-run/.test(url)), false, `${label}: the chunk is not loaded before the first open`);
  await openFromMenu(t);
  assert.equal(mock.requests.some(url => /screen-workflow-run/.test(url)), true, `${label}: the chunk is loaded by the first open`);
  assert.equal(await page.locator('#h5-workflow-run-title').textContent(), 'Run a browser workflow');
  await page.locator('#h5-workflow-run-input-search').waitFor(WAIT);
  assert.equal((await page.locator('#h5-workflow-run-where').innerText()).replace(/\s+/g, ' '), 'In claude-1 · Weekly report T01', `${label}: names the session`);
  assert.equal(await page.locator('#h5-workflow-run-sessions').count(), 0, `${label}: the session is fixed, no list of sessions`);
  const picks = await page.locator('#h5-workflow-run .h5-workflow-run-pick').evaluateAll(rows => rows.map(row => ({ text: row.innerText.replace(/\s+/g, ' ').trim(), selected: row.dataset.selected === 'true' })));
  assert.deepEqual(picks, [
    { text: 'Export the weekly report acme.example · 7 steps', selected: true },
    { text: 'Post the standup note chat.northwind.example · 5 steps', selected: false },
    { text: 'Download last month’s invoices billing.example · 9 steps', selected: false },
  ], `${label}: the workflows, the newest change first and chosen`);
  assert.equal(await page.locator('#h5-workflow-run-input-search').inputValue(), 'Q3 revenue');
  assert.equal(await page.locator('#h5-workflow-run-input-period').inputValue(), 'Last week');
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), false, `${label}: Run is on`);
  assert.deepEqual(mock.calls.map(call => call.path), ['/api/browser-workflows/targets'], `${label}: only this engine's targets are read`);
  await checkPattern(t, label, [['Cancel', 'text'], ['Run', 'contained']]);
  await shot(page, `frame8-from-session-${label}.png`);
  // Another workflow: its inputs; one without a default is required.
  await press(page.locator('#h5-workflow-run .h5-workflow-run-pick', { hasText: 'Post the standup note' }));
  await page.locator('#h5-workflow-run-input-note').waitFor(WAIT);
  assert.equal(await page.locator('#h5-workflow-run-input-search').count(), 0, `${label}: the inputs follow the workflow`);
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), true, `${label}: an input without a default is required`);
  await page.locator('#h5-workflow-run-input-note').fill('Done with the report');
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), false);
  await press(page.locator('#h5-workflow-run .h5-workflow-run-pick', { hasText: 'Download last month' }));
  await page.waitForFunction(() => !document.querySelector('#h5-workflow-run-input-note'), null, WAIT);
  await press(page.locator('#h5-workflow-run .h5-workflow-run-pick', { hasText: 'Export the weekly report' }));
  await page.locator('#h5-workflow-run-input-search').waitFor(WAIT);
  // Enter runs.
  await page.locator('#h5-workflow-run-input-search').fill('Q4 revenue');
  mock.calls = [];
  await page.locator('#h5-workflow-run-input-search').press('Enter');
  await dialogOf(page).waitFor({ state: 'detached', ...WAIT });
  const runs = mock.calls.filter(call => call.method === 'POST');
  assert.equal(runs.length, 1, `${label}: one run request`);
  assert.equal(runs[0].path, '/api/browser-workflows/wf_report001/run');
  assert.deepEqual(runs[0].body, { task_id: 1, terminal_id: 'c1', vars: { search: 'Q4 revenue', period: 'Last week' }, updated_at: 1700000000100 }, `${label}: the body`);
  await page.waitForFunction(() => { const node = document.querySelector('.h5-notice'); return node && node.textContent === 'Sent to claude-1'; }, null, WAIT);
  await shot(page, `frame12-sent-${label}.png`);
  await page.evaluate(() => window.H5UI.clearNotices());

  // The session is working: the dialog says so and Run is off.
  mock.local = () => targets([target(1, 'c1', { task_title: 'Weekly report', name: 'claude-1', state: 'running', can_take: false })]);
  await openFromMenu(t);
  await page.locator('#h5-workflow-run-problem').waitFor(WAIT);
  assert.equal(await page.locator('#h5-workflow-run-problem').innerText().then(text => text.replace(/\s+/g, ' ')), 'claude-1 is busy. A session takes the run only while it is idle. Try again when it is idle.');
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), true, `${label}: Run is off while the session works`);
  await shot(page, `frame8-busy-${label}.png`);
  // Escape cancels without a request.
  mock.calls = [];
  await page.keyboard.press('Escape');
  await page.locator('#h5-workflow-run-root').waitFor({ state: 'detached', ...WAIT });
  assert.deepEqual(mock.calls, [], `${label}: Escape sends nothing`);

  // A session of a linked engine: its own targets, its proxy route.
  reset();
  await showSession(t, 'k01');
  await openFromMenu(t);
  await page.locator('#h5-workflow-run-input-search').waitFor(WAIT);
  assert.deepEqual(mock.calls.map(call => call.path), ['/api/remote-servers/7/browser-workflows/targets'], `${label}: only K01's targets are read, through its proxy`);
  mock.calls = [];
  await press(page.locator('#h5-workflow-run-go'));
  await dialogOf(page).waitFor({ state: 'detached', ...WAIT });
  assert.equal(mock.calls[0].path, '/api/remote-servers/7/browser-workflows/wf_report001/run');
  assert.deepEqual(mock.calls[0].body, { task_id: 5, terminal_id: 'k1', vars: { search: 'Q3 revenue', period: 'Last week' }, updated_at: 1700000000100 });
  await page.evaluate(() => window.H5UI.clearNotices());
  // K01 answers 501: named as older, Run off.
  mock.k01 = () => ({ status: 501, body: { error: 'BROWSER_WORKFLOWS_UNSUPPORTED', message: 'older' } });
  await openFromMenu(t);
  await page.locator('#h5-workflow-run-problem').waitFor(WAIT);
  assert.match(await page.locator('#h5-workflow-run-problem').innerText(), /K01 runs an older version without workflows\./);
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), true);
  await closeDialog(t);
}

// Frames 5 to 7 and 13: from a workflow.
async function fromWorkflow(t, label) {
  const { page, press } = t;
  reset();
  await showSession(t, 'local');
  // The capabilities of the linked engines are read when the page starts: K02's lack the feature.
  await page.waitForFunction(() => { const list = window.H5UI.get().sources; return list.length === 3 && list.every(item => item.key === 'local' || Array.isArray(item.capabilities)); }, null, WAIT);
  await openForWorkflow(t, 'wf_report001');
  await page.locator('#h5-workflow-run .h5-workflow-run-session').first().waitFor(WAIT);
  assert.equal(await page.locator('#h5-workflow-run-title').textContent(), 'Run “Export the weekly report”');
  assert.equal(await page.locator('#h5-workflow-run-on').innerText(), 'On acme.example · 7 steps');
  assert.equal(await page.locator('#h5-workflow-run-input-search').inputValue(), 'Q3 revenue');
  assert.equal(await page.locator('#h5-workflow-run-input-search').evaluate(el => el === document.activeElement), true, `${label}: the first input has the focus`);
  const rows = await rowTexts(page);
  assert.equal(rows.length, 4, `${label}: three sessions of T01 and one of K01`);
  assert.deepEqual(rows.map(row => row.disabled), [false, false, false, true], `${label}: the one that works is shown and cannot be chosen`);
  assert.deepEqual(rows.map(row => row.selected), [true, false, false, false], `${label}: the one that used the browser last is chosen`);
  assert.match(rows[0].text, /Weekly report claude-1 .*Idle · used the browser 2 min ago/);
  assert.match(rows[1].text, /K01 work remote-1 .*Idle · used the browser 30 min ago/, `${label}: K01's session is second, by its browser use`);
  assert.match(rows[1].text, /K01/, `${label}: with its engine tag`);
  assert.match(rows[2].text, /Invoice export codex-2 .*Idle$/);
  assert.match(rows[3].text, /Fix login redirect claude-2 .*Working$/);
  assert.match(await dialogOf(page).innerText(), /K02 runs an older version without workflows\./, `${label}: K02 is named`);
  assert.equal(mock.calls.some(call => /remote-servers\/8/.test(call.path)), false, `${label}: K02 is not asked`);
  assert.match(await dialogOf(page).innerText(), /The session runs the steps in the browser paired with its device\./);
  await checkPattern(t, label, [['Cancel', 'text'], ['Run', 'contained']]);
  await shot(page, `${t.touch ? 'frame11' : 'frame5'}-run-${label}.png`);

  // A disabled row cannot be chosen; choosing another changes the target of the request (this engine, then K01 through the proxy).
  await press(sessionRows(page).nth(3)).catch(() => {});
  assert.deepEqual((await rowTexts(page)).map(row => row.selected), [true, false, false, false], `${label}: a working session is not chosen`);
  await page.locator('#h5-workflow-run-input-period').fill('Last month');
  await press(sessionRows(page).nth(2));
  assert.deepEqual((await rowTexts(page)).map(row => row.selected), [false, false, true, false]);
  mock.calls = [];
  await press(page.locator('#h5-workflow-run-go'));
  await dialogOf(page).waitFor({ state: 'detached', ...WAIT });
  assert.equal(mock.calls[0].path, '/api/browser-workflows/wf_report001/run');
  assert.deepEqual(mock.calls[0].body, { task_id: 2, terminal_id: 'c3', vars: { search: 'Q3 revenue', period: 'Last month' }, updated_at: 1700000000100 }, `${label}: the chosen session and the changed input`);
  await page.waitForFunction(() => { const node = document.querySelector('.h5-notice'); return node && node.textContent === 'Sent to claude-1'; }, null, WAIT);
  await page.evaluate(() => window.H5UI.clearNotices());

  await openForWorkflow(t, 'wf_report001');
  await page.locator('#h5-workflow-run .h5-workflow-run-session').first().waitFor(WAIT);
  await press(sessionRows(page).nth(1));
  mock.calls = [];
  await press(page.locator('#h5-workflow-run-go'));
  await dialogOf(page).waitFor({ state: 'detached', ...WAIT });
  assert.equal(mock.calls[0].path, '/api/remote-servers/7/browser-workflows/wf_report001/run', `${label}: a session of K01 runs through its proxy`);
  assert.equal(mock.calls[0].body.task_id, 5);
  await page.evaluate(() => window.H5UI.clearNotices());

  // K01 answers 501 (an older version that /info did not tell): named, never left out.
  mock.k01 = () => ({ status: 501, body: { error: 'BROWSER_WORKFLOWS_UNSUPPORTED', message: 'older' } });
  await openForWorkflow(t, 'wf_report001');
  await page.locator('#h5-workflow-run .h5-workflow-run-session').first().waitFor(WAIT);
  assert.equal((await rowTexts(page)).length, 3);
  assert.match(await dialogOf(page).innerText(), /K01 or K02 run an older version without workflows\./);
  await closeDialog(t);

  // An input without a default is required.
  reset();
  await openForWorkflow(t, 'wf_standup01');
  await page.locator('#h5-workflow-run .h5-workflow-run-session').first().waitFor(WAIT);
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), true, `${label}: Run is off until the required input is given`);
  await page.locator('#h5-workflow-run-input-note').fill('Hello');
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), false);
  await page.locator('#h5-workflow-run-input-note').fill('');
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), true);
  await closeDialog(t);

  // Frame 6: every session is working.
  mock.local = () => targets([target(3, 'c4', { task_title: 'Fix login redirect', name: 'claude-2', state: 'running', can_take: false })]);
  mock.k01 = () => targets([], true, 'K01');
  await openForWorkflow(t, 'wf_report001');
  await page.locator('#h5-workflow-run-nosession').waitFor(WAIT);
  assert.equal((await page.locator('#h5-workflow-run-nosession').innerText()).replace(/\s+/g, ' '), 'No session can take it now A session takes the run only while it is idle. Wait for claude-2, or start a Claude, Codex or OpenCode session in a task.');
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), true);
  assert.equal(await page.locator('#h5-workflow-run-again').count(), 0, `${label}: no Check again here`);
  await shot(page, `frame6-no-session-${label}.png`);
  await closeDialog(t);

  // Frame 7: no browser; Check again reads again.
  mock.local = () => targets([], false);
  mock.k01 = () => targets([], false, 'K01');
  await openForWorkflow(t, 'wf_report001');
  await page.locator('#h5-workflow-run-nobrowser').waitFor(WAIT);
  assert.equal((await page.locator('#h5-workflow-run-nobrowser').innerText()).replace(/\s+/g, ' '), 'No browser is connected. Open Chrome with the T-Agent extension on T01 or K01, then try again. K02 runs an older version without workflows.');
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), true);
  await checkPattern(t, label, [['Cancel', 'text'], ['Check again', 'text'], ['Run', 'contained']]);
  await shot(page, `frame7-no-browser-${label}.png`);
  reset();
  mock.calls = [];
  await press(page.locator('#h5-workflow-run-again'));
  await page.locator('#h5-workflow-run .h5-workflow-run-session').first().waitFor(WAIT);
  assert.equal(mock.calls.filter(call => call.path === '/api/browser-workflows/targets').length, 1, `${label}: Check again asks once more`);
  assert.equal(await page.locator('#h5-workflow-run-nobrowser').count(), 0);
  assert.equal(await page.locator('#h5-workflow-run-go').isDisabled(), false);

  // Frame 13: the session got busy between the list and the tap.
  let first = true;
  mock.run = () => (first ? ((first = false), { status: 409, body: { error: 'SESSION_BUSY', message: 'The session is working; the run was not sent' } }) : { sent: true, session: { name: 'codex-2' }, prompt: '' });
  mock.local = () => (first
    ? defaultLocal()
    : targets([target(1, 'c1', { task_title: 'Weekly report', name: 'claude-1', state: 'running', can_take: false }), target(2, 'c3', { task_title: 'Invoice export', name: 'codex-2', agent: 'codex' })]));
  mock.k01 = () => targets([], true, 'K01');
  await closeDialog(t);
  await openForWorkflow(t, 'wf_report001');
  await page.locator('#h5-workflow-run .h5-workflow-run-session').first().waitFor(WAIT);
  mock.calls = [];
  await press(page.locator('#h5-workflow-run-go'));
  await page.locator('#h5-workflow-run-error').waitFor(WAIT);
  assert.equal(await page.locator('#h5-workflow-run-error').innerText(), 'claude-1 started working a moment ago, so the run was not sent. Choose another session, or try again when it is idle.');
  assert.equal(await dialogOf(page).count(), 1, `${label}: the dialog stays`);
  await until(async () => (await rowTexts(page)).some(row => row.disabled && /claude-1/.test(row.text)), 'the list is read again');
  const again = await rowTexts(page);
  assert.equal(again.find(row => row.selected).text.includes('codex-2'), true, `${label}: another session is chosen`);
  assert.equal(await page.locator('#h5-workflow-run-error').evaluate(el => getComputedStyle(el).color !== getComputedStyle(document.body).color), true, `${label}: the error colour`);
  await shot(page, `frame13-busy-${label}.png`);
  await press(page.locator('#h5-workflow-run-go'));
  await dialogOf(page).waitFor({ state: 'detached', ...WAIT });
  await page.waitForFunction(() => { const node = document.querySelector('.h5-notice'); return node && node.textContent === 'Sent to codex-2'; }, null, WAIT);
  await shot(page, `frame12-sent-${label}.png`);
  assert.equal(await page.locator('#h5-workflow-run-root').count(), 0, `${label}: the root is gone`);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try {
    for (const [label, options] of [['computer', { viewport: { width: 1440, height: 900 } }], ['phone', { viewport: { width: 390, height: 844 }, touch: true }]]) {
      const t = await openPage(browser, options);
      try {
        await menuRow(t, label);
        await fromSession(t, label);
        await fromWorkflow(t, label);
      } finally { await t.context.close(); }
    }
  } finally { await browser.close(); }
  assert.deepEqual(pageErrors, [], 'no page errors');
  console.log('workflow run browser test: ok');
})().catch(error => { console.error(error); process.exit(1); });
