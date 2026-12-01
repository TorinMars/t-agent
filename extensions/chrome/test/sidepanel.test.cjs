// The side panel, popup and options page in headless Chromium with a stubbed `chrome` ("Panel states" in docs/design/browser-side-panel.md).
// The page is served by a tiny local HTTP server; an init script replaces `window.chrome` with a fake whose `runtime.connect` returns a port the test
// drives (it feeds one `panel.state` per frame, section 3.10 of the plan) and whose `runtime.sendMessage` records every message and answers from
// `window.__reply`. Set TA_PANEL_SHOTS to a folder to get one 360 x 830 screenshot per frame.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SHOTS = process.env.TA_PANEL_SHOTS || '';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const delay = ms => new Promise(r => setTimeout(r, ms));

const site = (label) => ({ key: `https://${label}`, label });
const session = (n, extra = {}) => ({ key: `eng|${n}|term-${n}`, task_id: String(n), terminal_id: `term-${n}`, task_title: `Task ${n}`, name: `claude-${n}`, agent: 'claude', engine: 'T01', state: 'running', last_browser_at: null, ...extra });
const FIVE = [
  session(1, { task_title: 'Fix login redirect', name: 'claude-1', last_browser_at: Date.now() - 120000 }),
  session(2, { task_title: 'Weekly report', name: 'codex-2', agent: 'codex' }),
  session(3, { task_title: 'Invoice export', name: 'claude-main', engine: 'K01' }),
  session(4, { task_title: 'Docs cleanup', name: 'opencode-1', agent: 'opencode' }),
  session(5, { task_title: 'Release notes', name: 'claude-2', engine: 'K01' }),
];
const EIGHT = [...FIVE, session(6, { task_title: 'Billing sync', name: 'claude-6' }), session(7, { task_title: 'Search index', name: 'codex-7', agent: 'codex' }), session(8, { task_title: 'Mobile layout', name: 'claude-8' })];
const bound = { key: 'eng|1|term-1', name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude', engine: 'T01' };
const tabOf = (over = {}) => ({
  tab_id: 123, title: 'Quarterly report - Acme Cloud', url: 'https://acme.example/reports', favicon: null, site: site('acme.example'), scriptable: true, kind: 'yours', session: null,
  handover: null, state: 'idle', idle_since: null, step_no: 0, queued: 0, current: null, steps: [], stop: null, crossing: null, approval: null, decisions: [], owned: null, ...over,
});
const stateOf = (over = {}) => ({
  v: 1, connection: { status: 'connected', server_name: 'T01', legacy: false, features: ['session.bind', 'ext.req'] }, tab: tabOf(), tabs: [], counts: { tabs: 0, working: 0 },
  sessions: { status: 'ready', list: FIVE, total: FIVE.length, error: null }, prefs: { default_mode: 'ask' }, shortcut: 'Alt+Shift+S', ...over,
});
const at = (h, m, s) => new Date(2026, 11, 1, h, m, s).getTime();
const STEPS = [
  { seq: 5, at: at(14, 41, 40), text: 'Clicking “Export report”', key: 'click', state: 'running' },
  { seq: 4, at: at(14, 41, 31), text: 'Waiting for the page', key: 'wait', state: 'done' },
  { seq: 3, at: at(14, 41, 22), text: 'Clicking “Filters”', key: 'click', state: 'done' },
  { seq: 2, at: at(14, 41, 15), text: 'Typing into “Search”', key: 'type', state: 'done' },
  { seq: 1, at: at(14, 41, 8), text: 'Reading the page', key: 'snapshot', state: 'done' },
];

test('side panel, popup and options page', { timeout: 120000 }, async t => {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { t.skip('playwright is not installed'); return; }
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname).slice(1);
    if (!/^[a-z0-9.-]+$/.test(name) || !fs.existsSync(path.join(ROOT, name))) { res.statusCode = 404; res.end('not found'); return; }
    res.setHeader('Content-Type', TYPES[path.extname(name)] || 'application/octet-stream');
    res.end(fs.readFileSync(path.join(ROOT, name)));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  } catch (error) { t.skip(`no Chromium to run (set CHROME_PATH): ${String(error.message).split('\n')[0]}`); return; }
  t.after(() => browser.close());
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

  // The fake `chrome`: a port the test drives, recorded messages, and the few calls the pages make.
  const initScript = () => {
    window.__calls = []; window.__ports = []; window.__reply = null;
    const call = (name, arg) => { window.__calls.push(arg === undefined ? { call: name } : { call: name, arg }); };
    window.chrome = {
      runtime: {
        connect: info => {
          const onMsg = [], onDis = [];
          const port = { name: info.name, posted: [], postMessage: m => port.posted.push(m), onMessage: { addListener: f => onMsg.push(f) }, onDisconnect: { addListener: f => onDis.push(f) },
            emit: m => onMsg.forEach(f => f(m)), drop: () => onDis.forEach(f => f()) };
          window.__ports.push(port);
          return port;
        },
        sendMessage: async m => { window.__calls.push(m); return window.__reply ? window.__reply(m) : { ok: true }; },
        openOptionsPage: () => call('openOptionsPage'),
        getManifest: () => ({ version: '1.1.0' }),
      },
      windows: { getCurrent: async () => ({ id: 7 }) },
      sidePanel: { open: async o => { call('sidePanel.open', o); } },
      tabs: { create: async o => { call('tabs.create', o); } },
      commands: { getAll: async () => [{ name: 'stop-session', shortcut: 'Alt+Shift+S' }] },
      storage: { local: { get: async () => ({}), set: async () => {} } },
    };
  };

  async function open(file) {
    const page = await browser.newPage({ viewport: { width: 360, height: 830 } });
    await page.addInitScript(initScript);
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    t.after(() => page.close());
    await page.goto(`${base}/${file}`);
    await page.bringToFront(); // pages of earlier frames stay open: keys and focus must go to this one
    page.errors = errors;
    return page;
  }
  const panel = async () => {
    const page = await open('sidepanel.html');
    await page.waitForFunction(() => window.__ports.length === 1);
    return page;
  };
  const feed = (page, state) => page.evaluate(s => window.__ports.at(-1).emit({ type: 'panel.state', state: s }), state);
  const calls = page => page.evaluate(() => window.__calls.splice(0));
  const text = (page, sel) => page.locator(sel).allInnerTexts();
  const body = page => page.locator('.body').innerText();
  const buttons = page => page.locator('.body button:visible').evaluateAll(list => list.map(b => b.textContent.trim()));
  const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null);
  const click = (page, name) => page.getByRole('button', { name, exact: true }).click();

  await t.test('hello: the panel connects as tagent-panel with its window id and shows a waiting note before the first state', async () => {
    const page = await panel();
    const port = await page.evaluate(() => ({ name: window.__ports[0].name, posted: window.__ports[0].posted }));
    assert.equal(port.name, 'tagent-panel');
    assert.deepEqual(port.posted, [{ type: 'panel.hello', window_id: 7 }]);
    assert.match(await body(page), /Connecting to the T-Agent extension/);
    assert.deepEqual(page.errors, []);
  });

  await t.test('A1: the session radio group, the first row preselected, no search up to 6 sessions, no mode choice, handover message', async () => {
    const page = await panel();
    await feed(page, stateOf());
    assert.equal(await page.locator('header h1').innerText(), 'T-Agent');
    assert.equal(await page.locator('.search').count(), 0, 'no search up to 6 sessions');
    assert.equal(await page.locator('[role=radiogroup][aria-label=Sessions] [role=radio]').count(), 5);
    assert.equal(await page.locator('[role=radio][aria-checked=true]').count(), 1);
    assert.match(await page.locator('[role=radio][aria-checked=true]').innerText(), /Fix login redirect/);
    const content = await body(page);
    assert.match(content, /Quarterly report - Acme Cloud/);
    assert.match(content, /acme\.example/);
    assert.match(content, /Yours/);
    assert.match(content, /HAND THIS PAGE TO A SESSION/);
    assert.match(content, /Used the browser 2 min ago/);
    assert.doesNotMatch(content, /risky actions/i, 'the mode choice belongs to Release 2');
    assert.deepEqual((await buttons(page)).slice(-1), ['Hand over this page']);
    await shot(page, 'A1-session-list');
    await click(page, 'Hand over this page');
    assert.deepEqual(await calls(page), [{ type: 'panel.handover', tab_id: 123, session_key: 'eng|1|term-1', mode: 'ask' }]);
    // the radio group is a real group: arrow keys move the choice and the handover follows it
    await page.locator('[role=radio][aria-checked=true]').focus();
    await page.keyboard.press('ArrowDown');
    assert.match(await page.locator('[role=radio][aria-checked=true]').innerText(), /Weekly report/);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'radio', 'the focus follows the choice');
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
    assert.match(await page.locator('[role=radio][aria-checked=true]').innerText(), /Release notes/, 'the arrow keys wrap round');
    await page.keyboard.press('Home');
    assert.match(await page.locator('[role=radio][aria-checked=true]').innerText(), /Fix login redirect/);
    await page.keyboard.press('End');
    await page.getByRole('button', { name: 'Hand over this page' }).focus();
    await page.keyboard.press('Enter');
    assert.deepEqual((await calls(page)).pop(), { type: 'panel.handover', tab_id: 123, session_key: 'eng|5|term-5', mode: 'ask' }, 'keyboard alone hands over');
  });

  await t.test('A1 with more than 6 sessions: search field, 4 rows, "N more", the search filters, no match, more than 6 exactly is searchable', async () => {
    const page = await panel();
    await feed(page, stateOf({ sessions: { status: 'ready', list: EIGHT, total: 8, error: null } }));
    assert.equal(await page.locator('input[type=search]').getAttribute('placeholder'), 'Search 8 sessions');
    assert.equal(await page.locator('[role=radio]').count(), 4);
    assert.match(await body(page), /4 more\. Type to search\./);
    await shot(page, 'A1-session-list-search');
    await page.locator('input[type=search]').fill('codex');
    assert.deepEqual(await text(page, '[role=radio] .tabtitle'), ['Weekly report', 'Search index']);
    assert.match(await page.locator('[role=radio][aria-checked=true]').innerText(), /Weekly report/, 'the first match is chosen');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'search', 'typing keeps the focus in the field');
    await page.locator('input[type=search]').fill('zzz');
    assert.match(await body(page), /No session matches/);
    assert.equal(await page.getByRole('button', { name: 'Hand over this page' }).isDisabled(), true);
    await page.locator('input[type=search]').fill('mobile');
    await click(page, 'Hand over this page');
    assert.equal((await calls(page)).pop().session_key, 'eng|8|term-8');
    const seven = await panel();
    await feed(seven, stateOf({ sessions: { status: 'ready', list: EIGHT.slice(0, 7), total: 7, error: null } }));
    assert.equal(await seven.locator('input[type=search]').count(), 1);
    const six = await panel();
    await feed(six, stateOf({ sessions: { status: 'ready', list: EIGHT.slice(0, 6), total: 6, error: null } }));
    assert.equal(await six.locator('input[type=search]').count(), 0);
    assert.equal(await six.locator('[role=radio]').count(), 6);
  });

  await t.test('A1 empty state, loading and error', async () => {
    const page = await panel();
    await feed(page, stateOf({ sessions: { status: 'ready', list: [], total: 0, error: null } }));
    const content = await body(page);
    assert.match(content, /No agent session is running/);
    assert.match(content, /Start Claude Code, Codex or OpenCode in a T-Agent task/);
    assert.match(content, /Connected to T-Agent on T01/);
    assert.deepEqual(await buttons(page), ['Open T-Agent', 'Check again']);
    await shot(page, 'A1-empty');
    await click(page, 'Open T-Agent');
    await click(page, 'Check again');
    assert.deepEqual(await calls(page), [{ type: 'panel.open_tagent' }, { type: 'panel.sessions', refresh: true }]);
    await feed(page, stateOf({ sessions: { status: 'loading', list: [], total: 0, error: null } }));
    assert.match(await page.locator('[role=status]').first().innerText(), /Loading the agent sessions/);
    await feed(page, stateOf({ sessions: { status: 'error', list: [], total: 0, error: 'The server did not answer' } }));
    assert.match(await body(page), /Could not load the agent sessions\.\s*The server did not answer/);
    await click(page, 'Try again');
    assert.deepEqual(await calls(page), [{ type: 'panel.sessions', refresh: true }]);
  });

  await t.test('an idle sessions list asks once for the list', async () => {
    const page = await panel();
    await feed(page, stateOf({ sessions: { status: 'idle', list: [], total: 0, error: null } }));
    await feed(page, stateOf({ sessions: { status: 'idle', list: [], total: 0, error: null }, counts: { tabs: 1, working: 0 } }));
    assert.deepEqual(await calls(page), [{ type: 'panel.sessions', refresh: true }]);
  });

  await t.test('A2: handed and idle shows the session, the site, the note, the last steps, Take back and the shortcut', async () => {
    const page = await panel();
    const tab = tabOf({ kind: 'handed', session: bound, handover: { sites: [site('acme.example')], mode: 'ask', since: 1 }, state: 'idle', idle_since: Date.now() - 200000, steps: STEPS.slice(3).map(s => ({ ...s, state: 'done' })) });
    await feed(page, stateOf({ tab, tabs: [{ ...tab, site_label: 'acme.example', session: bound }], counts: { tabs: 1, working: 0 } }));
    const content = await body(page);
    assert.match(content, /Handed to/);
    assert.match(content, /Fix login redirect/);
    assert.match(content, /claude-1 ·\s+T01/);
    assert.match(content, /Allowed on acme\.example and its subdomains/);
    assert.match(content, /Idle\. The session has not used this page for 3 minutes\./);
    assert.match(content, /RECENT STEPS/);
    assert.match(content, /14:41:15\s+Typing into “Search”\s+Done/);
    assert.doesNotMatch(content, /risky actions/i, 'the mode line belongs to Release 2');
    assert.equal(await page.locator('[role=status]:has-text("Idle.")').count(), 1, 'the state note is role=status');
    assert.deepEqual(await buttons(page), ['Take back this page']);
    assert.deepEqual(await text(page, '.shortcut kbd'), ['Alt', 'Shift', 'S']);
    assert.equal(await page.locator('header .badge').innerText(), '1');
    await shot(page, 'A2-handed-idle');
    await click(page, 'Take back this page');
    assert.deepEqual(await calls(page), [{ type: 'panel.takeback', tab_id: 123 }]);
  });

  await t.test('A3: working shows the current step, the queue, the steps; Stop first, Take back second', async () => {
    const page = await panel();
    const tab = tabOf({ kind: 'handed', session: bound, handover: { sites: [site('acme.example')], mode: 'ask', since: 1 }, state: 'working', step_no: 5, queued: 2, current: STEPS[0], steps: STEPS });
    await feed(page, stateOf({ tab, counts: { tabs: 2, working: 2 } }));
    const content = await body(page);
    assert.match(content, /Working · step 5/);
    assert.match(content, /Clicking “Export report”/);
    assert.match(content, /2 more steps are waiting in the queue\./);
    assert.equal(await page.locator('.step').count(), 5);
    assert.equal(await page.locator('.step .chip').first().innerText(), 'Running');
    assert.deepEqual(await text(page, '.step .chip'), ['Running', 'Done', 'Done', 'Done', 'Done']);
    assert.deepEqual(await buttons(page), ['Stop', 'Take back this page']);
    await shot(page, 'A3-working');
    await click(page, 'Stop');
    assert.deepEqual(await calls(page), [{ type: 'panel.stop', tab_id: 123 }]);
    // with one waiting step and with none, and a working tab without a running command shows its last step without a spinner
    await feed(page, stateOf({ tab: { ...tab, queued: 1 } }));
    assert.match(await body(page), /1 more step is waiting in the queue\./);
    await feed(page, stateOf({ tab: { ...tab, queued: 0, current: null, steps: STEPS.slice(1) } }));
    assert.match(await body(page), /Working · step 5\s+Waiting for the page\s+Nothing is waiting in the queue\./);
    assert.equal(await page.locator('.now svg.spin').count(), 0);
  });

  await t.test('A3 after Stop: the red note, Take back and Resume (dismissive first), the link to interrupt the turn', async () => {
    const page = await panel();
    const steps = [{ ...STEPS[0], state: 'cancelled' }, ...STEPS.slice(1)];
    const tab = tabOf({ kind: 'handed', session: bound, handover: { sites: [site('acme.example')], mode: 'ask', since: 1 }, state: 'stopped', steps, stop: { at: 1, cancelled: 1, refused: 2 } });
    await feed(page, stateOf({ tab, counts: { tabs: 2, working: 0 } }));
    const content = await body(page);
    assert.match(content, /Stopped\. The session was told\./);
    assert.match(content, /The running step was cancelled and 2 waiting steps were refused\. New browser commands from this session are refused until you resume\./);
    assert.match(content, /LAST STEPS/);
    assert.equal((await text(page, '.step .chip'))[0], 'Cancelled');
    assert.deepEqual(await buttons(page), ['Take back', 'Resume', 'Interrupt the session’s turn too']);
    assert.equal(await page.locator('.shortcut').count(), 0);
    await shot(page, 'A3-stopped');
    await click(page, 'Resume');
    await click(page, 'Take back');
    await click(page, 'Interrupt the session’s turn too');
    assert.deepEqual(await calls(page), [{ type: 'panel.resume', tab_id: 123 }, { type: 'panel.takeback', tab_id: 123 }, { type: 'panel.interrupt', tab_id: 123 }]);
    assert.equal(await page.getByRole('button', { name: 'Interrupt sent' }).isDisabled(), true, 'after a sent interrupt the link says so');
    await feed(page, stateOf({ tab: { ...tab, stop: { at: 1, cancelled: 0, refused: 0 } } }));
    assert.match(await body(page), /Nothing was running\./);
  });

  await t.test('A4: a tab the session opened has Stop, Close tab and Show this tab', async () => {
    const page = await panel();
    const tab = tabOf({ title: 'Acme Cloud - Status', url: 'https://status.acme.example/', site: site('status.acme.example'), kind: 'owned', session: { ...bound, name: 'codex-2', agent: 'codex', task_title: 'Weekly report' },
      state: 'working', step_no: 2, current: { seq: 2, at: at(14, 43, 2), text: 'Reading the page', key: 'snapshot', state: 'running' }, steps: [{ seq: 2, at: at(14, 43, 2), text: 'Reading the page', key: 'snapshot', state: 'running' }, { seq: 1, at: at(14, 42, 58), text: 'Opening status.acme.example', key: 'open', state: 'done' }],
      owned: { window: 'agent', keep: false } });
    await feed(page, stateOf({ tab, counts: { tabs: 2, working: 2 } }));
    const content = await body(page);
    assert.match(content, /Opened by session/);
    assert.match(content, /In T-Agent’s own window, behind yours\. Closes by itself when the session’s turn ends\./);
    assert.match(content, /Nothing is waiting in the queue\./);
    assert.deepEqual(await buttons(page), ['Stop', 'Close tab', 'Show this tab']);
    await shot(page, 'A4-owned');
    await click(page, 'Close tab');
    await click(page, 'Show this tab');
    await click(page, 'Stop');
    assert.deepEqual(await calls(page), [{ type: 'panel.close_tab', tab_id: 123 }, { type: 'panel.show_tab', tab_id: 123 }, { type: 'panel.stop', tab_id: 123 }]);
    await feed(page, stateOf({ tab: { ...tab, state: 'stopped', stop: { at: 1, cancelled: 1, refused: 0 } } }));
    assert.deepEqual(await buttons(page), ['Close tab', 'Resume', 'Interrupt the session’s turn too']);
  });

  await t.test('A5: all tabs with sections, row buttons, the row opens the tab view, Stop all', async () => {
    const page = await panel();
    const row = (id, title, label, kind, state, name, agent, engine) => ({ tab_id: id, title, site_label: label, favicon: null, kind, session: { name, agent, engine }, state });
    const tabs = [row(1, 'Quarterly report - Acme Cloud', 'acme.example', 'handed', 'working', 'claude-1', 'claude', 'T01'), row(2, 'Invoices - Northwind', 'northwind.example', 'handed', 'waiting', 'claude-main', 'claude', 'K01'),
      row(3, 'Acme Cloud - Status', 'status.acme.example', 'owned', 'working', 'codex-2', 'codex', 'T01'), row(4, 'Docs - Release notes', 'docs.example', 'owned', 'idle', 'opencode-1', 'opencode', 'T01'),
      row(5, 'Inbox - Mail', 'mail.example', 'handed', 'stopped', 'claude-2', 'claude', 'K01')];
    await feed(page, stateOf({ tabs, counts: { tabs: 5, working: 2 } }));
    await page.getByRole('button', { name: 'All T-Agent tabs' }).click();
    assert.equal(await page.locator('header h1').innerText(), 'All T-Agent tabs');
    assert.equal(await page.getByRole('button', { name: 'Back', exact: true }).count(), 1);
    const content = await body(page);
    for (const h of ['HANDED TO A SESSION (2)', 'OPENED BY SESSIONS (2)', 'STOPPED (1)']) assert.ok(content.includes(h), h);
    assert.deepEqual(await text(page, '.listrow .chip'), ['Working', 'Waiting for you', 'Working', 'Idle', 'Stopped']);
    assert.deepEqual(await page.locator('.body button:not(.open)').evaluateAll(list => list.map(b => b.textContent.trim())), ['Stop', 'Review', 'Take back', 'Resume', 'Stop all (2 working)']);
    assert.equal(await page.locator('.body button.open').count(), 5);
    assert.match(content, /Stop all stops every session in the browser\. Nothing is taken back\./);
    await shot(page, 'A5-all-tabs');
    await page.locator('.listrow').nth(0).getByRole('button', { name: 'Stop', exact: true }).click();
    await page.locator('.listrow').nth(4).getByRole('button', { name: 'Resume' }).click();
    await page.locator('.listrow').nth(4).getByRole('button', { name: 'Take back' }).click();
    await click(page, 'Stop all (2 working)');
    assert.deepEqual(await calls(page), [{ type: 'panel.stop', tab_id: 1 }, { type: 'panel.resume', tab_id: 5 }, { type: 'panel.takeback', tab_id: 5 }, { type: 'panel.stop_all' }]);
    // a row opens the tab's own view through panel.tab
    await page.evaluate(tab => { window.__reply = m => (m.type === 'panel.tab' ? { ok: true, tab } : { ok: true }); }, tabOf({ tab_id: 2, kind: 'handed', session: bound, state: 'working', step_no: 1, current: STEPS[0], steps: [STEPS[0]], handover: { sites: [site('northwind.example')], mode: 'ask', since: 1 } }));
    await page.getByRole('button', { name: 'Open Invoices - Northwind' }).click();
    await page.waitForFunction(() => !document.querySelector('.listrow'));
    assert.deepEqual(await calls(page), [{ type: 'panel.tab', tab_id: 2 }]);
    assert.match(await body(page), /Working · step 1/);
    assert.equal(await page.getByRole('button', { name: 'Back', exact: true }).count(), 1);
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    assert.match(await body(page), /Yours/);
    // no working tab: Stop all is disabled
    await page.getByRole('button', { name: 'All T-Agent tabs' }).click();
    await feed(page, stateOf({ tabs: tabs.slice(3, 4), counts: { tabs: 1, working: 0 } }));
    assert.equal(await page.getByRole('button', { name: 'Stop all (0 working)' }).isDisabled(), true);
  });

  await t.test('B2: the crossing question with Was / Now and the four answers in order', async () => {
    const page = await panel();
    const crossing = { id: 'ap_1', kind: 'site', session_key: bound.key, from: { site: site('acme.example'), url: 'https://acme.example/checkout' }, to: { site: site('partner.example'), url: 'https://partner.example/pay?id=8841' },
      cause: 'page', after_step: 'Clicking “Pay now”', navigated: true, created_at: 1, expires_at: null, answers: ['take_back', 'go_back', 'allow_once', 'allow_handover'] };
    const tab = tabOf({ title: 'Pay invoice - Partner Bank', url: 'https://partner.example/pay?id=8841', site: site('partner.example'), kind: 'handed', session: bound, state: 'paused', crossing });
    await feed(page, stateOf({ tab, counts: { tabs: 2, working: 0 } }));
    const content = await body(page);
    assert.match(content, /Paused/);
    assert.match(content, /The page went to partner\.example\./);
    assert.match(content, /Allow claude-1 here\? It was handed acme\.example only\./);
    assert.match(content, /The page redirected itself after “Pay now”\./);
    assert.match(content, /Was\s+acme\.example\/checkout/);
    assert.match(content, /Now\s+partner\.example\/pay\?id=8841/);
    assert.match(content, /claude-1 is paused\. Every command it sends to this tab is refused with a clear message until you answer\. It cannot see this page\./);
    assert.match(content, /Allow once: this page only, until it navigates again\./);
    assert.deepEqual(await buttons(page), ['Take back this page', 'Go back to acme.example', 'Allow once', 'Allow for this handover']);
    assert.equal(await page.locator('[role=status]:has-text("The page went to")').count(), 1);
    await shot(page, 'B2-crossing');
    for (const name of ['Take back this page', 'Go back to acme.example', 'Allow once', 'Allow for this handover']) await click(page, name);
    assert.deepEqual(await calls(page), ['take_back', 'go_back', 'allow_once', 'allow_handover'].map(answer => ({ type: 'panel.crossing', tab_id: 123, answer })));
    // a navigation the session asked for: the tab is still on the allowed page and "go back" means stay
    await feed(page, stateOf({ tab: { ...tab, crossing: { ...crossing, cause: 'agent', navigated: false } } }));
    const asked = await body(page);
    assert.match(asked, /claude-1 wants to go to partner\.example\./);
    assert.deepEqual((await buttons(page))[1], 'Stay on acme.example');
  });

  await t.test('legacy: not bound to a session, and a legacy server with a page that is yours', async () => {
    const page = await panel();
    const legacy = { status: 'connected', server_name: 'T01', legacy: true, features: [] };
    const tab = tabOf({ kind: 'unbound', state: 'idle' });
    await feed(page, stateOf({ connection: legacy, tab, sessions: { status: 'unsupported', list: [], total: 0, error: null } }));
    const content = await body(page);
    assert.match(content, /Not bound to a session\./);
    assert.match(content, /Any session can use this page/);
    assert.deepEqual(await buttons(page), ['Take back this page']);
    await shot(page, 'B6-legacy-not-bound');
    await click(page, 'Take back this page');
    assert.deepEqual(await calls(page), [{ type: 'panel.takeback', tab_id: 123 }]);
    await feed(page, stateOf({ connection: legacy, tab: tabOf(), sessions: { status: 'unsupported', list: [], total: 0, error: null } }));
    assert.match(await body(page), /T01 is too old for the side panel and session permissions\./);
    assert.equal(await page.locator('[role=radio]').count(), 0, 'no session list on an older server');
    await click(page, 'Hand over this page');
    assert.deepEqual(await calls(page), [{ type: 'handover', tab_id: 123 }]);
  });

  await t.test('not connected, needs pairing, no page, and a page that cannot be controlled', async () => {
    const page = await panel();
    await feed(page, stateOf({ connection: { status: 'needs pairing', server_name: null, legacy: false, features: [] }, tab: null }));
    assert.match(await page.locator('[role=status]').first().innerText(), /not paired with T-Agent/);
    assert.deepEqual(await buttons(page), ['Pair / settings']);
    assert.equal(await page.locator('header .badge').count(), 0);
    await shot(page, 'not-paired');
    await click(page, 'Pair / settings');
    assert.deepEqual(await calls(page), [{ call: 'openOptionsPage' }]);
    await feed(page, stateOf({ connection: { status: 'disconnected', server_name: 'T01', legacy: false, features: [] } }));
    assert.match(await body(page), /Not connected to T-Agent\s+Status: disconnected\. It reconnects by itself\./);
    assert.deepEqual(await buttons(page), ['Pair / settings']);
    await shot(page, 'not-connected');
    await feed(page, stateOf({ tab: null }));
    assert.match(await body(page), /No page is open in this window/);
    await feed(page, stateOf({ tab: tabOf({ url: 'chrome://extensions', title: 'Extensions', site: null, scriptable: false }) }));
    assert.match(await body(page), /T-Agent cannot use this page/);
    assert.equal(await page.locator('[role=radio]').count(), 0);
  });

  await t.test('header: icon-only buttons have an aria-label and the same title; settings and close', async () => {
    const page = await panel();
    await feed(page, stateOf({ counts: { tabs: 3, working: 1 } }));
    const items = await page.locator('header button').evaluateAll(list => list.map(b => [b.getAttribute('aria-label'), b.getAttribute('title')]));
    assert.deepEqual(items, [['All T-Agent tabs', 'All T-Agent tabs'], ['Settings', 'Settings'], ['Close side panel', 'Close side panel']]);
    assert.equal(await page.locator('header .badge').innerText(), '3');
    await page.getByRole('button', { name: 'Settings' }).click();
    assert.deepEqual(await calls(page), [{ call: 'openOptionsPage' }]);
  });

  await t.test('text from a page is text: a title with <img onerror>, a session name and a step are never HTML', async () => {
    const page = await panel();
    await page.evaluate(() => { window.__pwned = 0; });
    const evil = '<img src=x onerror="window.__pwned=1">';
    const tab = tabOf({ title: `Report ${evil}`, kind: 'handed', session: { ...bound, name: evil, task_title: evil }, handover: { sites: [{ key: 'k', label: evil }], mode: 'ask', since: 1 }, state: 'working', step_no: 1,
      current: { seq: 1, at: 1, text: `Clicking “${evil}”`, key: 'click', state: 'running' }, steps: [{ seq: 1, at: 1, text: `Clicking “${evil}”`, key: 'click', state: 'running' }] });
    await feed(page, stateOf({ tab, sessions: { status: 'ready', list: [session(1, { task_title: evil, name: evil })], total: 1, error: null } }));
    await delay(150);
    assert.equal(await page.locator('.body img, header img').count(), 0);
    assert.equal(await page.evaluate(() => window.__pwned), 0);
    assert.ok((await body(page)).includes(evil), 'the title is shown as text');
    const yours = await panel();
    await feed(yours, stateOf({ tab: tabOf({ title: evil }), sessions: { status: 'ready', list: [session(1, { task_title: evil, name: evil })], total: 1, error: null } }));
    await delay(150);
    assert.equal(await yours.locator('img').count(), 0);
    assert.ok((await yours.locator('.body').innerText()).includes(evil));
    await shot(yours, 'xss-title-as-text');
  });

  await t.test('an unchanged state does not rebuild the view; the focus and the scroll position survive a new state', async () => {
    const page = await panel();
    const st = stateOf({ sessions: { status: 'ready', list: EIGHT, total: 8, error: null } });
    await feed(page, st);
    await page.locator('input[type=search]').fill('co');
    await page.locator('input[type=search]').focus();
    await page.evaluate(() => { window.__marker = document.querySelector('.body'); });
    await feed(page, st);
    assert.equal(await page.evaluate(() => window.__marker === document.querySelector('.body')), true, 'the same state draws nothing');
    await feed(page, { ...st, counts: { tabs: 1, working: 0 } });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
    assert.equal(await page.locator('input[type=search]').inputValue(), 'co');
  });

  await t.test('the panel connects again after the worker restarts', async () => {
    const page = await panel();
    await feed(page, stateOf());
    await page.evaluate(() => window.__ports[0].drop());
    await page.waitForFunction(() => window.__ports.length === 2, null, { timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__ports[1].posted), [{ type: 'panel.hello', window_id: 7 }]);
  });

  await t.test('a refused message shows its text in the panel', async () => {
    const page = await panel();
    await feed(page, stateOf());
    await page.evaluate(() => { window.__reply = () => ({ error: 'TAB_NOT_SCRIPTABLE: This page cannot be controlled' }); });
    await click(page, 'Hand over this page');
    assert.match(await page.locator('[role=alert]').innerText(), /This page cannot be controlled/);
  });

  await t.test('keyboard alone: Tab reaches every button of the working frame in reading order', async () => {
    const page = await panel();
    const tab = tabOf({ kind: 'handed', session: bound, handover: { sites: [site('acme.example')], mode: 'ask', since: 1 }, state: 'working', step_no: 5, queued: 2, current: STEPS[0], steps: STEPS });
    await feed(page, stateOf({ tab, counts: { tabs: 2, working: 2 } }));
    const seen = [];
    for (let i = 0; i < 6; i++) { await page.keyboard.press('Tab'); seen.push(await page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.textContent.trim())); }
    assert.deepEqual(seen.slice(0, 5), ['All T-Agent tabs', 'Settings', 'Close side panel', 'Stop', 'Take back this page']);
  });

  await t.test('popup, new server: Open side panel opens the panel and closes; the hand-over is made in the panel; Take back when handed', async () => {
    // The module asks `popup.state` at load, so the answer is installed by an init script before the page runs.
    const make = async (popupState) => {
      const p = await browser.newPage({ viewport: { width: 300, height: 450 } });
      await p.addInitScript(initScript);
      await p.addInitScript(s => { window.__reply = m => (m.type === 'popup.state' ? s : { ok: true }); window.close = () => window.__calls.push({ call: 'window.close' }); }, popupState);
      await p.goto(`${base}/popup.html`);
      await p.waitForFunction(() => document.querySelector('#status').textContent !== '');
      t.after(() => p.close());
      return p;
    };
    const fresh = { tab_id: 5, how: null, status: 'connected', scriptable: true, recording: false, server_name: 'T01', legacy: false, kind: 'yours', side_panel: true };
    const p1 = await make(fresh);
    assert.equal(await p1.locator('#status').innerText(), 'Connected to T-Agent on T01');
    assert.equal(await p1.locator('#legacy').isVisible(), false);
    assert.equal(await p1.locator('#side').isDisabled(), false);
    assert.match(await p1.locator('#hint').innerText(), /Handing over is done in the side panel, where you pick the session\./);
    await shot(p1, 'popup-new-server');
    await p1.locator('#side').click();
    await p1.waitForFunction(() => window.__calls.some(c => c.call === 'window.close'));
    assert.deepEqual(await calls(p1), [{ type: 'popup.state' }, { call: 'sidePanel.open', arg: { windowId: 7 } }, { call: 'window.close' }]);
    await p1.locator('#toggle').click();
    await p1.waitForFunction(() => window.__calls.some(c => c.call === 'window.close'));
    assert.deepEqual((await calls(p1)).map(c => c.call || c.type), ['sidePanel.open', 'window.close'], 'the hand-over is the panel, not a message');
    const p2 = await make({ ...fresh, how: 'handed', kind: 'handed' });
    assert.equal(await p2.locator('#toggle').innerText(), 'Take back');
    await p2.locator('#toggle').click();
    await p2.waitForFunction(() => window.__calls.some(c => c.call === 'window.close'));
    assert.deepEqual((await calls(p2)).filter(c => c.type !== 'popup.state')[0], { type: 'takeback', tab_id: 5 });
  });

  await t.test('popup, older server: the amber note, Open side panel disabled, the hand-over as before', async () => {
    const p = await browser.newPage({ viewport: { width: 300, height: 450 } });
    t.after(() => p.close());
    await p.addInitScript(initScript);
    await p.addInitScript(() => { window.__reply = m => (m.type === 'popup.state' ? { tab_id: 5, how: null, status: 'connected', scriptable: true, recording: false, server_name: 'T01', legacy: true, kind: 'yours', side_panel: true } : { ok: true }); window.close = () => window.__calls.push({ call: 'window.close' }); });
    await p.goto(`${base}/popup.html`);
    await p.waitForFunction(() => document.querySelector('#status').textContent !== '');
    assert.match(await p.locator('#legacy').innerText(), /T01 is too old for the side panel and session permissions\. Handing over works as before: any session can use the tab\. Update T-Agent to bind it to one session\./);
    assert.equal(await p.locator('#side').isDisabled(), true);
    assert.equal(await p.locator('#hint').isVisible(), false);
    await shot(p, 'popup-older-server');
    await p.locator('#toggle').click();
    await p.waitForFunction(() => window.__calls.some(c => c.call === 'window.close'));
    assert.deepEqual((await calls(p)).filter(c => c.type !== 'popup.state')[0], { type: 'handover', tab_id: 5 });
  });

  await t.test('options page: the shortcut line with its keys and "Change in Chrome"', async () => {
    const p = await open('options.html');
    await p.addInitScript(() => {});
    await p.waitForFunction(() => document.querySelectorAll('#keys kbd').length > 0);
    assert.deepEqual(await text(p, '#keys kbd'), ['Alt', 'Shift', 'S']);
    assert.match(await p.locator('#shortcut').innerText(), /Stop from anywhere in the browser:\s+Alt\s+Shift\s+S\s+Change in Chrome/);
    await p.getByRole('button', { name: 'Change in Chrome' }).click();
    assert.deepEqual((await calls(p)).filter(c => c.call), [{ call: 'tabs.create', arg: { url: 'chrome://extensions/shortcuts' } }]);
    assert.equal(await p.locator('#pair').count(), 1, 'the pairing form is still there');
    await shot(p, 'options');
  });
});
