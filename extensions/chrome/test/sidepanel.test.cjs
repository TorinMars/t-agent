// The side panel, popup and options page in headless Chromium with a stubbed `chrome` ("Panel states" in docs/design/browser-side-panel.md).
// The page is served by a tiny local HTTP server; an init script replaces `window.chrome` with a fake whose `runtime.connect` returns a port the test
// drives (it feeds one `panel.state` per frame, "The panel" in docs/design/browser-permissions.md) and whose `runtime.sendMessage` records every message and answers from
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
  session(2, { task_title: 'Weekly report', name: 'build-2', agent: 'opencode' }),
  session(3, { task_title: 'Invoice export', name: 'claude-main', engine: 'K01' }),
  session(4, { task_title: 'Docs cleanup', name: 'opencode-1', agent: 'opencode' }),
  session(5, { task_title: 'Release notes', name: 'claude-2', engine: 'K01' }),
];
const EIGHT = [...FIVE, session(6, { task_title: 'Billing sync', name: 'claude-6' }), session(7, { task_title: 'Search index', name: 'build-7', agent: 'opencode' }), session(8, { task_title: 'Mobile layout', name: 'claude-8' })];
const bound = { key: 'eng|1|term-1', name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude', engine: 'T01' };
const tabOf = (over = {}) => ({
  tab_id: 123, title: 'Quarterly report - Acme Cloud', url: 'https://acme.example/reports', favicon: null, site: site('acme.example'), scriptable: true, kind: 'yours', session: null,
  handover: null, state: 'idle', idle_since: null, step_no: 0, queued: 0, current: null, steps: [], stop: null, crossing: null, approval: null, decisions: [], owned: null, ...over,
});
const stateOf = (over = {}) => ({
  v: 1, connection: { status: 'connected', server_name: 'T01', legacy: false, features: ['session.bind', 'ext.req'] }, tab: tabOf(), tabs: [], counts: { tabs: 0, working: 0 },
  sessions: { status: 'ready', list: FIVE, total: FIVE.length, error: null }, prefs: { default_mode: 'ask' }, shortcut: 'Alt+Shift+S', ...over,
});
const WITH_APPROVAL = ['session.bind', 'ext.req', 'approval'];
const approvalState = (over = {}) => stateOf({ connection: { status: 'connected', server_name: 'T01', legacy: false, features: WITH_APPROVAL }, ...over });
const approvalOf = (over = {}) => ({
  id: 'ap_k3f9x2m1q8', kind: 'action', cmd_id: 'c_41', risk: 'send', method: 'input.click',
  action: { verb: 'click', name: 'Send invoice', n: null, http_method: null, why: 'text' },
  target: { tag: 'button', role: 'button', name: 'Send invoice', context: 'In the form “New invoice”', place: 'bottom right', href: null, files: null, dir: null, request: null, script: null, dialog: null },
  site: site('acme.example'), url: 'https://acme.example/invoices/new', created_at: Date.now(), expires_at: Date.now() + 281000,
  can_always: true, answers: ['deny', 'allow_once', 'allow_always'], ring: { ref: 'e31', rect: { x: 880, y: 610, w: 110, h: 34 } }, ...over,
});
const answerTab = approval => tabOf({ kind: 'handed', session: bound, state: 'waiting', approval });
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

  async function open(file, width = 360, height = 830) {
    const page = await browser.newPage({ viewport: { width, height } });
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
  const openOptions = async (config, width = 900, height = 1000) => {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.addInitScript(initScript);
    await page.addInitScript(cfg => {
      window.__reply = m => {
        if (m.type === 'status') return { status: 'connected' };
        if (m.type === 'options.default') { const answer = cfg.answer || cfg; if (answer && typeof answer === 'object') answer.default_mode = m.mode; return { ok: true }; }
        if (m.type === 'options.rules') return cfg.answer || cfg;
        if (cfg.errors && cfg.errors[m.type]) return { error: cfg.errors[m.type] };
        return { ok: true };
      };
    }, config);
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    t.after(() => page.close());
    await page.goto(`${base}/options.html`);
    page.errors = errors;
    return page;
  };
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
    await page.locator('input[type=search]').fill('build');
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

  await t.test('A1 an agent the panel does not know is a plain tile', async () => {
    const page = await panel();
    await feed(page, stateOf({ sessions: { status: 'ready', list: [session(9, { task_title: 'Old agent', name: 'codex-9', agent: 'codex' })], total: 1, error: null } }));
    assert.equal(await page.locator('[role=radio] .agent.other').count(), 1);
    assert.equal(await page.locator('[role=radio] .agent.other').getAttribute('aria-label'), 'Agent');
    assert.equal(await page.locator('[role=radio] .agent.codex').count(), 0);
  });

  await t.test('A1 empty state, loading and error', async () => {
    const page = await panel();
    await feed(page, stateOf({ sessions: { status: 'ready', list: [], total: 0, error: null } }));
    const content = await body(page);
    assert.match(content, /No agent session is running/);
    assert.match(content, /Start Claude Code or OpenCode in a T-Agent task/);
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

  await t.test('A1 with approval: the mode block, the default preselected, arrow keys, the handover mode, kept until the tab changes', async () => {
    const page = await panel();
    await feed(page, approvalState());
    const content = await body(page);
    assert.match(content, /WHEN IT ACTS ON THIS PAGE/);
    assert.match(content, /Ask before risky actions/);
    assert.match(content, /Recommended\. Send, submit, delete, pay, upload and requests that change data wait for you\./);
    assert.match(content, /Act without asking on acme\.example/);
    assert.match(content, /Crossing to another site still asks\./);
    const modes = '[role=radiogroup][aria-label="When it acts on this page"] [role=radio]';
    assert.equal(await page.locator(modes).count(), 2);
    assert.equal(await page.locator(modes + '[aria-checked=true]').count(), 1);
    assert.match(await page.locator(modes + '[aria-checked=true]').innerText(), /Ask before risky actions/, 'the default is preselected');
    await shot(page, 'a1-mode');
    await click(page, 'Hand over this page');
    assert.deepEqual(await calls(page), [{ type: 'panel.handover', tab_id: 123, session_key: 'eng|1|term-1', mode: 'ask' }]);
    // arrow keys move the choice and the handover carries it; the focus follows the choice
    await page.locator(modes + '[aria-checked=true]').focus();
    await page.keyboard.press('ArrowDown');
    assert.match(await page.locator(modes + '[aria-checked=true]').innerText(), /Act without asking on acme\.example/);
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('role')), 'radio', 'the focus follows the choice');
    await click(page, 'Hand over this page');
    assert.equal((await calls(page)).pop().mode, 'free');
    // the panel keeps the choice while the tab stays; a new tab starts from the default again
    await feed(page, approvalState({ prefs: { default_mode: 'ask' }, counts: { tabs: 3, working: 0 } }));
    assert.match(await page.locator(modes + '[aria-checked=true]').innerText(), /Act without asking on acme\.example/);
    await feed(page, approvalState({ tab: tabOf({ tab_id: 456 }), counts: { tabs: 1, working: 0 } }));
    assert.match(await page.locator(modes + '[aria-checked=true]').innerText(), /Ask before risky actions/);
    // a free default preselects the second radio
    const free = await panel();
    await feed(free, approvalState({ prefs: { default_mode: 'free' } }));
    assert.match(await free.locator(modes + '[aria-checked=true]').innerText(), /Act without asking on acme\.example/);
    await click(free, 'Hand over this page');
    assert.equal((await calls(free)).pop().mode, 'free');
    // without the feature there is no block and the handover asks
    const plain = await panel();
    await feed(plain, stateOf({ prefs: { default_mode: 'free' } }));
    assert.equal(await plain.locator(modes).count(), 0);
    await click(plain, 'Hand over this page');
    assert.equal((await calls(plain)).pop().mode, 'ask');
  });

  await t.test('A2 with approval: the mode line, Change opens the radios, a choice sends panel.mode and closes', async () => {
    const page = await panel();
    const modes = '[role=radiogroup][aria-label="When it acts on this page"] [role=radio]';
    const askTab = tabOf({ kind: 'handed', session: bound, handover: { sites: [site('acme.example')], mode: 'ask', since: 1 }, state: 'idle', idle_since: Date.now() - 200000 });
    await feed(page, approvalState({ tab: askTab }));
    let content = await body(page);
    assert.match(content, /Asks before risky actions/);
    assert.match(content, /Change/);
    await shot(page, 'a2-mode');
    await page.getByRole('button', { name: 'Change', exact: true }).click();
    assert.equal(await page.locator(modes).count(), 2);
    assert.match(await page.locator(modes + '[aria-checked=true]').innerText(), /Ask before risky actions/, 'the current mode is selected');
    await shot(page, 'a2-mode-change');
    await page.locator(modes).nth(1).click();
    assert.deepEqual(await calls(page), [{ type: 'panel.mode', tab_id: 123, mode: 'free' }]);
    assert.equal(await page.locator(modes).count(), 0, 'the choices close');
    // choosing the current mode only closes them, with no message
    await page.getByRole('button', { name: 'Change', exact: true }).click();
    await page.locator(modes).nth(0).click();
    assert.deepEqual(await calls(page), []);
    assert.equal(await page.locator(modes).count(), 0);
    // free: the line names the first handover site
    await feed(page, approvalState({ tab: { ...askTab, handover: { sites: [site('northwind.example')], mode: 'free', since: 1 } } }));
    content = await body(page);
    assert.match(content, /Acts without asking on northwind\.example/);
    // without the feature there is no line and no Change
    const plain = await panel();
    await feed(plain, stateOf({ tab: askTab }));
    content = await body(plain);
    assert.doesNotMatch(content, /risky actions/i);
    assert.equal(await plain.getByRole('button', { name: 'Change', exact: true }).count(), 0);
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
    const tab = tabOf({ title: 'Acme Cloud - Status', url: 'https://status.acme.example/', site: site('status.acme.example'), kind: 'owned', session: { ...bound, name: 'build-2', agent: 'opencode', task_title: 'Weekly report' },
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
      row(3, 'Acme Cloud - Status', 'status.acme.example', 'owned', 'working', 'build-2', 'opencode', 'T01'), row(4, 'Docs - Release notes', 'docs.example', 'owned', 'idle', 'opencode-1', 'opencode', 'T01'),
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

  await t.test('B3 click: the amber head, the four rows, the target chip, the countdown, the three answers and Show on the page', async () => {
    const page = await panel();
    await feed(page, approvalState({ tab: answerTab(approvalOf()) }));
    const content = await body(page);
    assert.match(content, /claude-1 wants to click a button that sends something/);
    assert.equal(await page.locator('[role=status]:has-text("wants to click")').count(), 1, 'the amber note is role=status');
    assert.match(content, /Action\s+Click “Send invoice”/);
    assert.match(content, /Site\s+acme\.example/);
    assert.match(content, /Session\s+claude-1 · Fix login redirect/);
    assert.match(content, /Why ask\s+The text says Send\./);
    assert.match(content, /The real target/);
    assert.equal(await page.locator('.targetchip').innerText(), 'Send invoice');
    assert.match(await page.locator('.targetmeta').innerText(), /button\s+In the form “New invoice”, bottom right/);
    assert.match(content, /Refused after 5 minutes without an answer \(\d:\d\d left\)\./);
    assert.deepEqual(await buttons(page), ['Show on the page', 'Deny', 'Allow once', 'Always allow this on acme.example']);
    await shot(page, 'b3-click');
    await click(page, 'Show on the page');
    assert.deepEqual(await calls(page), [{ type: 'panel.reveal', approval_id: 'ap_k3f9x2m1q8' }]);
    await click(page, 'Deny');
    await click(page, 'Allow once');
    await click(page, 'Always allow this on acme.example');
    assert.deepEqual(await calls(page), ['deny', 'allow_once', 'allow_always'].map(answer => ({ type: 'panel.answer', approval_id: 'ap_k3f9x2m1q8', answer })));
    assert.deepEqual(page.errors, []);
    // while one answer is on its way all three buttons are disabled
    const slow = await panel();
    await feed(slow, approvalState({ tab: answerTab(approvalOf()) }));
    await slow.evaluate(() => { window.__reply = m => new Promise(resolve => { if (m.type === 'panel.answer') window.__resume = resolve; else resolve({ ok: true }); }); });
    await click(slow, 'Allow once');
    for (const name of ['Deny', 'Allow once', 'Always allow this on acme.example']) assert.equal(await slow.getByRole('button', { name, exact: true }).isDisabled(), true, name);
    assert.equal(await slow.getByRole('button', { name: 'Show on the page' }).isDisabled(), false, 'Show on the page stays usable');
    await slow.evaluate(() => window.__resume({ ok: true, won: true }));
    assert.deepEqual(await calls(slow), [{ type: 'panel.answer', approval_id: 'ap_k3f9x2m1q8', answer: 'allow_once' }]);
  });

  await t.test('B3 variants: upload, request, script, secret, dialog, download', async () => {
    const page = await panel();
    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_up', risk: 'upload', method: 'input.upload',
      action: { verb: 'upload', name: 'Attach files', n: 2, http_method: null, why: 'files' },
      target: { tag: 'input', role: null, name: 'Attach files', context: 'In the form “New invoice”', place: null, href: null, files: [{ name: 'invoice-8841.pdf', bytes: 219136 }, { name: 'q3-summary.xlsx', bytes: 59392 }], dir: '/Users/dana/Reports', request: null, script: null, dialog: null } })) }));
    let content = await body(page);
    assert.match(content, /claude-1 wants to upload files/);
    assert.match(content, /Upload 2 files to “Attach files”/);
    assert.match(content, /invoice-8841\.pdf\s+214 KB/);
    assert.match(content, /q3-summary\.xlsx\s+58 KB/);
    assert.match(content, /From \/Users\/dana\/Reports\. Target: file input “Attach files”, in the form “New invoice”\./);
    assert.match(content, /Why ask\s+Files leave your computer\./);
    assert.deepEqual((await buttons(page)).slice(-3), ['Deny', 'Allow once', 'Always allow this on acme.example']);
    await shot(page, 'b3-upload');

    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_req', risk: 'request:POST', method: 'page.fetch', ring: null,
      action: { verb: 'request', name: null, n: null, http_method: 'POST', why: 'method' },
      target: { tag: null, role: null, name: null, context: null, place: null, href: null, files: null, dir: null, request: { method: 'POST', url: 'https://acme.example/api/invoices/8841/send', body_bytes: 1229, content_type: 'application/json', with_credentials: true }, script: null, dialog: null } })) }));
    content = await body(page);
    assert.match(content, /claude-1 wants to send a request that changes data/);
    assert.match(content, /Action\s+POST request run inside the page/);
    assert.match(content, /POST https:\/\/acme\.example\/api\/invoices\/8841\/send/);
    assert.match(content, /Body: application\/json, 1 KB, sent with your sign-in/);
    assert.match(content, /Why ask\s+A request that is not GET can change data\./);
    assert.equal(await page.getByRole('button', { name: 'Show on the page' }).count(), 0, 'no ring, no Show on the page');
    assert.match(await page.locator('.body button.primary').innerText(), /Always allow POST on acme\.example/);
    await shot(page, 'b3-request');
    // an empty body sent without the sign-in reads "no body"
    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_req2', risk: 'request:PUT', method: 'page.fetch', ring: null,
      action: { verb: 'request', name: null, n: null, http_method: 'PUT', why: 'method' },
      target: { tag: null, role: null, name: null, context: null, place: null, href: null, files: null, dir: null, request: { method: 'PUT', url: 'https://acme.example/api/invoices/8841', body_bytes: 0, content_type: null, with_credentials: false }, script: null, dialog: null } })) }));
    assert.match(await body(page), /Body: no body, 0 B, sent without your sign-in/);

    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_scr', risk: 'script', method: 'page.eval', ring: null,
      action: { verb: 'script', name: null, n: null, http_method: null, why: 'script' },
      target: { tag: null, role: null, name: null, context: null, place: null, href: null, files: null, dir: null, request: null, script: { text: 'document.querySelector("form").submit()', length: 39 }, dialog: null } })) }));
    content = await body(page);
    assert.match(content, /claude-1 wants to run a script in the page/);
    assert.match(content, /Action\s+Script run inside the page/);
    assert.match(content, /document\.querySelector\("form"\)\.submit\(\)/);
    assert.match(content, /39 characters/);
    assert.match(content, /Why ask\s+A script can do anything on this site with your sign-in\./);
    assert.match(content, /Always allow lets this session run any script on acme\.example without asking, which can do everything else too\./);
    assert.match(await page.locator('.body button.primary').innerText(), /Always allow scripts on acme\.example/);
    await shot(page, 'b3-script');

    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_sec', risk: 'secret', method: 'input.type', can_always: false, answers: ['deny', 'allow_once'], ring: null,
      action: { verb: 'type', name: 'Password', n: null, http_method: null, why: 'secret' },
      target: { tag: 'input', role: null, name: 'Password', context: 'In the form “Sign in”', place: null, href: null, files: null, dir: null, request: null, script: null, dialog: null } })) }));
    content = await body(page);
    assert.match(content, /claude-1 wants to type into a field that holds a password, card or code/);
    assert.match(content, /Action\s+Type into “Password”/);
    assert.match(content, /Why ask\s+It is a password, card or code field\./);
    assert.deepEqual(await buttons(page), ['Deny', 'Allow once'], 'no always for a secret');
    assert.match(await page.locator('.body button.primary').innerText(), /Allow once/, 'Allow once is the filled one');
    await shot(page, 'b3-secret');

    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_dlg', risk: 'dialog', method: 'page.dialog', ring: null,
      action: { verb: 'dialog', name: null, n: null, http_method: null, why: 'dialog' },
      target: { tag: null, role: null, name: null, context: null, place: null, href: null, files: null, dir: null, request: null, script: null, dialog: { type: 'confirm', message: 'Delete this invoice?' } } })) }));
    content = await body(page);
    assert.match(content, /claude-1 wants to accept a page dialog/);
    assert.match(content, /Action\s+Accept a page dialog/);
    assert.match(content, /confirm “Delete this invoice\?”/);
    assert.match(content, /Why ask\s+Accepting can confirm an action of the page\./);

    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_down', risk: 'download', method: 'download', ring: null,
      action: { verb: 'download', name: 'report.pdf', n: null, http_method: null, why: 'download' },
      target: { tag: null, role: null, name: 'report.pdf', context: null, place: null, href: null, files: [{ name: 'report.pdf', bytes: 1258291 }], dir: null, request: null, script: null, dialog: null } })) }));
    content = await body(page);
    assert.match(content, /claude-1 wants to download a file/);
    assert.match(content, /Action\s+Download “report\.pdf”/);
    assert.match(content, /report\.pdf\s+1\.2 MB/);
    assert.match(content, /Why ask\s+It saves a file to your computer\./);
    assert.equal(await page.getByRole('button', { name: 'Show on the page' }).count(), 0);
    assert.match(await page.locator('.body button.primary').innerText(), /Always allow downloads on acme\.example/);
    await shot(page, 'b3-download');
  });

  await t.test('B3: a name, a file name, a URL and a script with <img onerror> are text', async () => {
    const page = await panel();
    await page.evaluate(() => { window.__pwned = 0; });
    const evil = '<img src=x onerror="window.__pwned=1">';
    await feed(page, approvalState({ tab: answerTab(approvalOf({ action: { verb: 'click', name: evil, n: null, http_method: null, why: 'text' },
      target: { tag: 'button', role: 'button', name: evil, context: evil, place: null, href: null, files: null, dir: null, request: null, script: null, dialog: null } })) }));
    await delay(100);
    assert.equal(await page.locator('.body img').count(), 0);
    assert.equal(await page.evaluate(() => window.__pwned), 0);
    assert.ok((await body(page)).includes(evil), 'the name is shown as text');
    const request = { method: 'POST', url: `https://acme.example/${evil}`, body_bytes: 5, content_type: evil, with_credentials: false };
    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_x2', risk: 'request:POST', method: 'page.fetch', ring: null,
      action: { verb: 'request', name: null, n: null, http_method: 'POST', why: 'method' },
      target: { tag: null, role: null, name: null, context: null, place: null, href: null, files: null, dir: null, request, script: null, dialog: null } })) }));
    await delay(100);
    assert.equal(await page.locator('.body img').count(), 0);
    assert.equal(await page.evaluate(() => window.__pwned), 0);
    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_x3', risk: 'script', method: 'page.eval', ring: null,
      action: { verb: 'script', name: null, n: null, http_method: null, why: 'script' },
      target: { tag: null, role: null, name: null, context: null, place: null, href: null, files: null, dir: null, request: null, script: { text: evil, length: evil.length }, dialog: null } })) }));
    await delay(100);
    assert.equal(await page.locator('.body img').count(), 0);
    assert.equal(await page.evaluate(() => window.__pwned), 0);
    assert.ok((await body(page)).includes(evil), 'the script is shown as text');
    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_x4', risk: 'upload', method: 'input.upload',
      action: { verb: 'upload', name: evil, n: 1, http_method: null, why: 'files' },
      target: { tag: 'input', role: null, name: evil, context: evil, place: null, href: null, files: [{ name: evil, bytes: 12 }], dir: evil, request: null, script: null, dialog: null } })) }));
    await delay(100);
    assert.equal(await page.locator('.body img').count(), 0);
    assert.equal(await page.evaluate(() => window.__pwned), 0);
    assert.ok((await body(page)).includes(evil), 'the file name is shown as text');
    // a name longer than 80 characters is cut with an ellipsis
    const long = 'N'.repeat(90);
    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_long', ring: null, action: { verb: 'click', name: long, n: null, http_method: null, why: 'text' },
      target: { tag: 'button', role: 'button', name: long, context: null, place: null, href: null, files: null, dir: null, request: null, script: null, dialog: null } })) }));
    const chipName = await page.locator('.targetchip').innerText();
    assert.equal(chipName.length, 80);
    assert.ok(chipName.endsWith('…'));
  });

  await t.test('B3: the countdown ticks without rebuilding the buttons, and 0:00 is the end', async () => {
    const page = await panel();
    await feed(page, approvalState({ tab: answerTab(approvalOf({ expires_at: Date.now() + 61000 })) }));
    await page.getByRole('button', { name: 'Deny', exact: true }).focus();
    const before = await page.evaluate(() => {
      window.__deny = [...document.querySelectorAll('.body button')].find(b => b.textContent.trim() === 'Deny');
      return document.querySelector('.countdown').innerText;
    });
    await delay(1300);
    const after = await page.evaluate(() => ({
      text: document.querySelector('.countdown').innerText,
      same: window.__deny === [...document.querySelectorAll('.body button')].find(b => b.textContent.trim() === 'Deny'),
      focus: document.activeElement && document.activeElement.textContent.trim()
    }));
    assert.notEqual(after.text, before, 'the countdown changed');
    assert.match(after.text, /Refused after 5 minutes without an answer \([01]:\d\d left\)\./);
    assert.equal(after.same, true, 'the buttons were not rebuilt');
    assert.equal(after.focus, 'Deny', 'the focused button kept the focus');
    await feed(page, approvalState({ tab: answerTab(approvalOf({ id: 'ap_zero', expires_at: Date.now() - 1000 })) }));
    assert.match(await body(page), /Refused after 5 minutes without an answer \(0:00 left\)\./);
    assert.deepEqual(page.errors, []);
  });

  await t.test('B3: a crossing wins over an approval, and an approval on an owned tab is drawn', async () => {
    const page = await panel();
    const crossing = { id: 'ap_c', kind: 'site', session_key: bound.key, from: { site: site('acme.example'), url: 'https://acme.example/checkout' }, to: { site: site('partner.example'), url: 'https://partner.example/pay' },
      cause: 'page', after_step: 'Clicking “Pay now”', navigated: true, answers: ['take_back', 'go_back', 'allow_once', 'allow_handover'] };
    await feed(page, approvalState({ tab: tabOf({ kind: 'handed', session: bound, state: 'paused', crossing, approval: approvalOf() }) }));
    let content = await body(page);
    assert.match(content, /The page went to partner\.example\./);
    assert.doesNotMatch(content, /wants to click a button/);
    await feed(page, approvalState({ tab: tabOf({ kind: 'owned', session: bound, state: 'waiting', approval: approvalOf({ id: 'ap_own' }) }) }));
    content = await body(page);
    assert.match(content, /claude-1 wants to click a button that sends something/);
    assert.match(content, /Allow once/);
  });

  await t.test('No answer and Decisions today: the red note, its two texts, ten minutes, today only and the four chips', async () => {
    const page = await panel();
    const now = Date.now();
    const decisions = [
      { at: now - 60000, text: 'Upload 2 files', result: 'allowed_once', verb: 'upload', name: null },
      { at: now - 120000, text: 'Click “Send invoice”', result: 'no_answer', verb: 'click', name: 'Send invoice' },
      { at: now - 180000, text: 'Go to partner.example', result: 'denied', verb: 'navigate', name: null },
      { at: now - 240000, text: 'Click “Save”', result: 'allowed_always', verb: 'click', name: 'Save' },
      { at: now - 24 * 3600 * 1000, text: 'Click “Yesterday”', result: 'denied', verb: 'click', name: 'Yesterday' },
    ];
    const tab = tabOf({ kind: 'handed', session: bound, state: 'idle', idle_since: now, steps: [], decisions });
    await feed(page, approvalState({ tab }));
    let content = await body(page);
    assert.match(content, /DECISIONS TODAY/);
    assert.deepEqual(await text(page, '.step .chip'), ['Allowed once', 'No answer', 'Denied', 'Always allowed']);
    assert.doesNotMatch(content, /Yesterday/, 'yesterday is left out');
    assert.doesNotMatch(content, /Refused: no answer/, 'the newest decision is not a no answer');
    // the newest decision is a no answer: the red note with the click's own words
    await feed(page, approvalState({ tab: { ...tab, decisions: [{ at: now - 60000, text: 'Click “Send invoice”', result: 'no_answer', verb: 'click', name: 'Send invoice' }, ...decisions] } }));
    content = await body(page);
    assert.match(content, /Refused: no answer in 5 minutes\./);
    assert.match(content, /“Send invoice” was not clicked\. The session was told \(ACTION_TIMEOUT\)\. It can ask again\./);
    await shot(page, 'b3-no-answer');
    // another verb: "It was not done."
    await feed(page, approvalState({ tab: { ...tab, decisions: [{ at: now - 60000, text: 'Upload 2 files', result: 'no_answer', verb: 'upload', name: null }] } }));
    content = await body(page);
    assert.match(content, /It was not done\. The session was told \(ACTION_TIMEOUT\)\. It can ask again\./);
    assert.doesNotMatch(content, /was not clicked/);
    // older than 10 minutes: the note is gone, the decision stays listed
    await feed(page, approvalState({ tab: { ...tab, decisions: [{ at: now - 11 * 60000, text: 'Click “Send invoice”', result: 'no_answer', verb: 'click', name: 'Send invoice' }] } }));
    content = await body(page);
    assert.doesNotMatch(content, /Refused: no answer/);
    assert.match(content, /DECISIONS TODAY/);
    // without the approval feature neither is drawn
    await feed(page, stateOf({ tab: { ...tab, decisions: [{ at: now - 60000, text: 'Click “Send invoice”', result: 'no_answer', verb: 'click', name: 'Send invoice' }] } }));
    content = await body(page);
    assert.doesNotMatch(content, /Refused: no answer/);
    assert.doesNotMatch(content, /DECISIONS TODAY/);
  });

  await t.test('A5: a waiting row reads Waiting for you, with Review', async () => {
    const page = await panel();
    const row = { tab_id: 9, title: 'Invoices - Northwind', site_label: 'northwind.example', favicon: null, kind: 'handed', session: { name: 'claude-main', agent: 'claude', engine: 'K01' }, state: 'waiting' };
    await feed(page, stateOf({ tabs: [row], counts: { tabs: 1, working: 0 } }));
    await page.getByRole('button', { name: 'All T-Agent tabs' }).click();
    assert.match(await page.locator('.listrow .chip').innerText(), /Waiting for you/);
    assert.equal(await page.locator('.listrow').getByRole('button', { name: 'Review', exact: true }).count(), 1);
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

  await t.test('options: the Permissions block with a live rule, a closed session, a free row and every action', async () => {
    const DEC1 = new Date(2026, 11, 1, 12).getTime(), NOV28 = new Date(2026, 10, 28, 12).getTime(), NOV20 = new Date(2026, 10, 20, 12).getTime();
    const data = { ok: true, default_mode: 'free', rules: [
      { id: 'r1', session_key: 'eng|1|term-1', session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' }, site: 'https://acme.example', kinds: ['send', 'submit'], created_at: DEC1, live: true },
      { id: 'r2', session_key: 'eng|4|term-4', session: { name: 'opencode-1', task_title: 'Docs cleanup', agent: 'opencode' }, site: 'https://docs.example', kinds: ['delete'], created_at: NOV20, live: false }],
      free: [{ tab_id: 77, session: { name: 'build-2', task_title: 'Weekly report', agent: 'opencode' }, site: 'northwind.example', since: NOV28 }] };
    const page = await openOptions(data);
    await page.waitForFunction(() => document.querySelector('#permissions table'));
    await page.waitForFunction(() => document.querySelectorAll('#keys kbd').length > 0);
    await calls(page); // the load's status and options.rules
    let content = await page.locator('#permissions').innerText();
    assert.match(content, /^Permissions\s+Default for a new handover/);
    assert.match(content, /Ask before risky actions\s+Recommended\. You can change it for each handover\./);
    assert.match(content, /Act without asking on the site\s+Crossing to another site still asks\./);
    assert.deepEqual(await page.locator('#permissions input[type=radio]').evaluateAll(list => list.map(r => [r.value, r.checked])), [['ask', false], ['free', true]]);
    assert.match(content, /Saved permissions\. Each one belongs to one session and one site\./);
    assert.deepEqual((await text(page, '#permissions th')).slice(0, 4), ['Site', 'Session', 'Allowed without asking', 'Added']);
    const rows = await page.locator('#permissions tbody tr').evaluateAll(list => list.map(r => r.innerText));
    assert.equal(rows.length, 3);
    assert.match(rows[0], /acme\.example/);
    assert.match(rows[0], /claude-1 · Fix login redirect/);
    assert.match(rows[0], /Send, Submit/);
    assert.match(rows[0], /Dec 1/);
    assert.doesNotMatch(rows[0], /Session closed/);
    assert.match(rows[1], /docs\.example/);
    assert.match(rows[1], /opencode-1 · Docs cleanup/);
    assert.match(rows[1], /Delete/);
    assert.match(rows[1], /Session closed/);
    assert.equal(await page.locator('#permissions tbody tr').nth(1).evaluate(tr => tr.classList.contains('gone')), true);
    assert.match(rows[2], /northwind\.example/);
    assert.match(rows[2], /build-2 · Weekly report/);
    assert.match(rows[2], /Everything on this site/);
    assert.match(rows[2], /Nov 28/);
    assert.equal(await page.getByRole('button', { name: 'Remove all' }).isDisabled(), false);
    await shot(page, 'options-permissions');
    // the default is a native radio group; a change sends options.default at once
    await page.locator('#permissions input[value=ask]').check();
    assert.deepEqual(await calls(page), [{ type: 'options.default', mode: 'ask' }, { type: 'options.rules' }]);
    await page.getByRole('button', { name: 'Remove the permission for claude-1 on acme.example' }).click();
    assert.deepEqual(await calls(page), [{ type: 'options.remove', id: 'r1' }, { type: 'options.rules' }]);
    await page.getByRole('button', { name: 'Remove the permission for build-2 on northwind.example' }).click();
    assert.deepEqual(await calls(page), [{ type: 'panel.mode', tab_id: 77, mode: 'ask' }, { type: 'options.rules' }]);
    await page.getByRole('button', { name: 'Remove all' }).click();
    assert.deepEqual(await calls(page), [{ type: 'options.clear' }, { type: 'panel.mode', tab_id: 77, mode: 'ask' }, { type: 'options.rules' }]);
    // keyboard alone: the arrow keys change the default, and Tab reaches the radio group and every button
    const checked = await page.evaluate(() => { const r = document.querySelector('#permissions input[type=radio]:checked'); return r && r.getAttribute('data-fid'); });
    assert.ok(checked, 'a default is selected');
    await page.locator(`#permissions input[data-fid="${checked}"]`).focus();
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await calls(page), [{ type: 'options.default', mode: checked === 'default:ask' ? 'free' : 'ask' }, { type: 'options.rules' }]);
    await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
    const seen = [];
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      const fid = await page.evaluate(() => document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-fid'));
      if (fid) seen.push(fid);
    }
    const checkedNow = await page.evaluate(() => { const r = document.querySelector('#permissions input[type=radio]:checked'); return r && r.getAttribute('data-fid'); });
    for (const fid of [checkedNow, 'remove:r1', 'remove:r2', 'remove-free:77', 'remove-all']) assert.ok(seen.includes(fid), fid);
    assert.deepEqual(page.errors, []);
  });

  await t.test('options: an action error shows above the table, and the table stays', async () => {
    const data = { ok: true, default_mode: 'ask', rules: [{ id: 'r1', session_key: 'k', session: { name: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' }, site: 'https://acme.example', kinds: ['send'], created_at: new Date(2026, 11, 1, 12).getTime(), live: true }], free: [] };
    const page = await openOptions({ answer: data, errors: { 'options.remove': 'RULE_NOT_FOUND: This rule is gone already' } });
    await page.waitForFunction(() => document.querySelector('#permissions table'));
    await calls(page);
    await page.getByRole('button', { name: 'Remove the permission for claude-1 on acme.example' }).click();
    await page.waitForFunction(() => document.querySelector('#permissions [role=alert]'));
    assert.match(await page.locator('#permissions [role=alert]').innerText(), /This rule is gone already/);
    assert.equal(await page.locator('#permissions table').count(), 1, 'the table stays');
  });

  await t.test('options: nothing saved, and a server that does not support permissions', async () => {
    const empty = await openOptions({ ok: true, default_mode: 'ask', rules: [], free: [] });
    await empty.waitForFunction(() => document.querySelector('#permissions h2'));
    assert.match(await empty.locator('#permissions').innerText(), /Nothing is saved yet\./);
    assert.equal(await empty.locator('#permissions table').count(), 0);
    assert.equal(await empty.getByRole('button', { name: 'Remove all' }).isDisabled(), true);
    await shot(empty, 'options-empty');
    const unsupported = await openOptions({ error: 'UNSUPPORTED: The server does not support permissions' });
    await unsupported.waitForFunction(() => document.querySelector('#permissions h2'));
    assert.match(await unsupported.locator('#permissions').innerText(), /Permissions\s+Permissions need a connected T-Agent that supports them\./);
    assert.equal(await unsupported.locator('#permissions input').count(), 0);
    assert.equal(await unsupported.locator('#permissions table').count(), 0);
    await shot(unsupported, 'options-unsupported');
  });

  await t.test('options page: the shortcut line with its keys and "Change in Chrome"', async () => {
    const p = await open('options.html');
    await p.addInitScript(() => {});
    await p.waitForFunction(() => document.querySelectorAll('#keys kbd').length > 0);
    assert.deepEqual(await text(p, '#keys kbd'), ['Alt', 'Shift', 'S']);
    assert.match(await p.locator('#shortcut').innerText(), /Stop shortcut:\s+Alt\s+Shift\s+S\s+Change in Chrome/);
    await p.getByRole('button', { name: 'Change in Chrome' }).click();
    assert.deepEqual((await calls(p)).filter(c => c.call), [{ call: 'tabs.create', arg: { url: 'chrome://extensions/shortcuts' } }]);
    assert.equal(await p.locator('#pair').count(), 1, 'the pairing form is still there');
    await shot(p, 'options');
  });
});
