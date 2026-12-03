// Release 2 end to end: the REAL browser extension in headless Chromium, the REAL bridge, the REAL tcli relay, the REAL approvals service and
// the REAL page route, with a fake person answering from the side panel, the page route and the options page ("The acceptance scenario" in
// the Release 2 plan, section F; package Z1). Only the terminals are stubbed (the live agent sessions), and the two "terminal contexts" are two
// sets of relay headers with their own hook tokens, exactly what `tcli` sends.
//
// Scenario: the page is handed to A in mode ask; a plain click runs, a risky click is held and answered by the page; reads and other sessions
// are refused while it waits; deny, always allow (a rule, removed again), a script on the handed page and on a tab of A's own, Stop, a reload,
// mode free, a site question answered by the page, and the extension going away with a question open.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const express = require('express');
const { chromium } = require('playwright');
const { bridgeServer, memoryDb } = require('../../../test/helpers/fake-browser-ext');
const { createBrowserRelayRouter } = require('../../../routes/browser-ext');
const { createBrowserApprovals } = require('../../../services/browser-approvals');
const { createBrowserApprovalsPageRouter } = require('../../../routes/browser-approvals');
const { createBrowserSessions } = require('../../../services/browser-sessions');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, what, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await delay(40);
  }
};
const ENGINE = { instance_id: 'eng', name: 'T01' };
const A = { task: 21, terminal: 'term-a', title: 'claude-1', task_title: 'Fix login redirect', agent: 'claude' };
const B = { task: 22, terminal: 'term-b', title: 'codex-1', task_title: 'Write the report', agent: 'codex' };
const keyOf = who => `${ENGINE.instance_id}|${who.task}|${who.terminal}`;

test('release 2 approvals end to end: risky actions wait for the person', { timeout: 240000 }, async t => {
  // ---- The test site: two origins of this machine (two sites), a POST form with a submit button and a plain button outside it ----
  // Every path answers the same small page, so the page after a submit still has the form. Only a POST to /sent counts as a submit.
  let submits = 0;
  const PAGE = `<!doctype html><title>Test site</title>
<h1>Invoices</h1>
<form id="invoice" method="post" action="/sent" aria-label="New invoice">
  <label>Customer <input name="customer" value="Acme"></label>
  <button id="send" type="submit">Send invoice</button>
</form>
<button id="export">Export report</button>`;
  const pages = http.createServer((req, res) => {
    let pathname = '';
    try { pathname = new URL(req.url, 'http://x').pathname; } catch { pathname = ''; }
    if (req.method === 'POST' && pathname === '/sent') submits += 1;
    req.resume();
    res.setHeader('Content-Type', 'text/html');
    res.end(PAGE);
  });
  await new Promise(resolve => pages.listen(0, '127.0.0.1', resolve));
  const pagePort = pages.address().port;
  const SITE_A = `http://127.0.0.1:${pagePort}`;
  const SITE_OTHER = `http://other.localhost:${pagePort}`;
  const SITE_A_KEY = SITE_A;

  // ---- The real approvals service, the real bridge, the real sessions module over stub terminals, the real relay and page routes ----
  const terminals = {
    liveAgentSessions: () => [A, B].map(who => ({
      task_id: String(who.task), task_title: who.task_title, terminal_id: who.terminal, title: who.title, agent: who.agent, state: 'running', since: 0,
    })),
    interruptTerminal: () => true,
  };
  const holder = {};
  const db = memoryDb();
  for (const who of [A, B]) db.prepare("INSERT INTO tasks (id, user_id) VALUES (?, 'owner')").run(who.task);
  const app = express();
  app.use('/api/tcli/browser', createBrowserRelayRouter({
    bridge: () => holder.bridge,
    db,
    isLocal: () => true,
    verifyToken: (task, terminal, token) => token === `tok-${terminal}` && [A, B].some(who => who.task === Number(task) && who.terminal === terminal),
  }));
  const sessionsOf = {};
  let notified = 0;
  const approvals = createBrowserApprovals({
    db,
    describe: context => sessionsOf.s.describeSession(context),
    liveSessions: () => terminals.liveAgentSessions(),
    notify: () => { notified += 1; },
  });
  app.use('/api/browser-approvals', express.json(), createBrowserApprovalsPageRouter({
    approvals: () => approvals,
    taskIds: () => [A.task, B.task],
  }));
  const server = await bridgeServer({
    app,
    db,
    bridgeOptions: {
      engine: () => ENGINE,
      ownOrigins: () => [],
      describeSession: context => sessionsOf.s.describeSession(context),
      rulesFor: key => approvals.rulesFor(key),
    },
  });
  holder.bridge = server.bridge;
  approvals.attach(server.bridge);
  sessionsOf.s = createBrowserSessions({ bridge: server.bridge, terminal: () => terminals });
  sessionsOf.s.register(server.bridge);
  const paired = server.bridge.pair({ code: server.bridge.createPairCode().code, name: 'Chrome in the test', version: '1.2.0', user_agent: 'UA' });

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-integration-approvals-'));
  let context;
  t.after(async () => {
    // A failed run can leave a navigation in flight; the browser must not keep the test process alive.
    await Promise.race([context?.close().catch(() => {}), delay(15000)]);
    await server.close();
    await new Promise(resolve => { pages.closeAllConnections(); pages.close(resolve); });
    await fs.rm(dir, { recursive: true, force: true });
  });

  // ---- The real unpacked extension ----
  const extDir = path.resolve(__dirname, '..');
  context = await chromium.launchPersistentContext(dir, {
    headless: true,
    channel: 'chromium',
    args: ['--headless=new', `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const panelPage = await context.newPage(); // an extension page: the side panel's place, the sender of the person's messages
  await panelPage.goto(`chrome-extension://${extensionId}/options.html`);
  await panelPage.evaluate(async ([url, token]) => chrome.storage.local.set({ token, server_url: url, name: 'Chrome in the test' }), [server.base, paired.token]);
  await until(() => server.bridge.connected(), 'the extension to connect');
  const browser = await until(() => server.bridge.status().browsers[0], 'the browser in the status');
  assert.equal(browser.side_panel, true, 'the bridge sees session.bind in the hello');
  assert.equal(browser.features.includes('approval'), true, 'the extension lists approval in its hello');
  assert.equal(server.bridge.hasFeature(browser.browser_id, 'approval'), true, 'the bridge knows the extension takes questions');

  // A failure is printed at once: the report of a failed run comes only when the process ends, and Chromium can keep it open.
  const step = (name, fn) => t.test(name, async () => { try { await fn(); } catch (error) { console.error(`FAILED: ${name}\n${error.stack}`); throw error; } });

  // What the person does: messages from an extension page, the way the side panel, the popup and the options page send them.
  const person = message => panelPage.evaluate(m => chrome.runtime.sendMessage(m), message);
  // What the panel shows: its port gets the state; `panel.tab` is the same view of one tab.
  await panelPage.evaluate(() => {
    window.__states = [];
    window.__port = chrome.runtime.connect({ name: 'tagent-panel' });
    window.__port.onMessage.addListener(m => window.__states.push(m.state));
    window.__port.postMessage({ type: 'panel.hello', window_id: null });
  });
  const lastState = () => panelPage.evaluate(() => window.__states.at(-1));
  const view = async tabId => (await person({ type: 'panel.tab', tab_id: tabId })).tab;
  // The welcome reached the worker: it lists approval and the worker asked prefs.get (the answer is in the panel state).
  const welcome = await until(async () => {
    const s = await lastState();
    return s && s.connection.features.includes('approval') && s.prefs && s.prefs.default_mode === 'ask' && s;
  }, 'the approval welcome in the worker');
  assert.equal(welcome.connection.legacy, false);

  // What the agent does: a tcli relay call of one terminal. tcli always sends accept_pending (a held command answers 202 at once).
  const call = async (who, method, params = {}, timeoutMs) => {
    const response = await fetch(`${server.base}/api/tcli/browser/cmd`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-t-agent-task': String(who.task), 'x-t-agent-terminal': who.terminal, 'x-t-agent-token': `tok-${who.terminal}` },
      body: JSON.stringify({ method, params, accept_pending: true, ...(timeoutMs ? { timeout_ms: timeoutMs } : {}) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const poll = async (who, waitId, ms = 3000) => {
    const response = await fetch(`${server.base}/api/tcli/browser/cmd/${waitId}?wait_ms=${ms}`, {
      headers: { 'x-t-agent-task': String(who.task), 'x-t-agent-terminal': who.terminal, 'x-t-agent-token': `tok-${who.terminal}` },
    });
    return { status: response.status, body: await response.json() };
  };
  // The phone's way to the same service: the page route of the server (behind the login in the real server; the test mounts it directly).
  const pageRequests = async () => {
    const response = await fetch(`${server.base}/api/browser-approvals`);
    assert.equal(response.status, 200, 'GET /api/browser-approvals');
    return (await response.json()).requests;
  };
  const pageAnswer = async (id, answer) => {
    const response = await fetch(`${server.base}/api/browser-approvals/${encodeURIComponent(id)}/answer`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answer }),
    });
    return { status: response.status, body: await response.json() };
  };
  // The form submits and navigates; let the new document commit before the next command needs its button.
  const settle = async () => {
    await tab.waitForLoadState('load', { timeout: 5000 }).catch(() => {});
    await delay(200);
  };

  // The page of the person: a tab outside T-Agent's group.
  const tab = await context.newPage();
  await tab.goto(`${SITE_A}/reports`);
  const tabId = await panelPage.evaluate(async url => (await chrome.tabs.query({ url })).find(x => x.groupId === -1)?.id, `${SITE_A}/*`);
  assert(Number.isInteger(tabId), 'the tab id');

  // What the page lists as one question: the risk kind the classifier gave (asserted below to be one of the two expected kinds).
  let risk = null;
  let question = null;
  let waitId = null;

  await step('the page is handed to A in mode ask; a read and a plain click run without a question', async () => {
    assert.deepEqual(await person({ type: 'panel.sessions', refresh: true }), { ok: true });
    const state = await until(async () => { const s = await lastState(); return s && s.sessions.status === 'ready' && s; }, 'the session list');
    assert.deepEqual(state.sessions.list.map(s => [s.key, s.name, s.task_title, s.agent, s.engine, s.state]).sort(), [
      [keyOf(A), 'claude-1', 'Fix login redirect', 'claude', 'T01', 'running'],
      [keyOf(B), 'codex-1', 'Write the report', 'codex', 'T01', 'running'],
    ].sort());
    assert.equal(state.sessions.total, 2);
    assert.deepEqual(await person({ type: 'panel.handover', tab_id: tabId, session_key: keyOf(A), mode: 'ask' }), { ok: true });
    const v = await view(tabId);
    assert.deepEqual([v.kind, v.session.name, v.state, v.handover.mode, v.handover.sites.map(s => s.key)], ['handed', 'claude-1', 'idle', 'ask', [SITE_A_KEY]]);
    const read = await call(A, 'page.snapshot', { tab_id: tabId });
    assert.equal(read.status, 200, JSON.stringify(read.body));
    const plain = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#export' } });
    assert.equal(plain.status, 200, JSON.stringify(plain.body));
    assert.equal(plain.body.clicked?.name, 'Export report');
    assert.deepEqual(await pageRequests(), []);
  });

  await step('a Send invoice click is held with a 202 question; the page lists it and the panel is waiting', async () => {
    const click = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(click.status, 202, JSON.stringify(click.body));
    waitId = click.body.pending.wait_id;
    question = click.body.pending.approval;
    assert.match(waitId, /^w_[0-9a-f]{16}$/);
    assert.match(question.id, /^ap_[a-z0-9]{6,20}$/);
    assert.equal(question.verb, 'click');
    assert.equal(question.name, 'Send invoice');
    assert.equal(question.http_method, null);
    assert.equal(question.site, `127.0.0.1:${pagePort}`);
    assert.ok(Number.isFinite(question.expires_at), 'expires_at');
    assert.ok(question.seconds_left >= 290 && question.seconds_left <= 300, `seconds_left ${question.seconds_left}`);
    const list = await pageRequests();
    assert.equal(list.length, 1, 'one request on the page');
    const request = list[0];
    assert.equal(request.kind, 'action');
    assert.ok(request.risk === 'submit' || request.risk === 'send', `classifier risk ${request.risk}`);
    assert.equal(Number(request.task_id), A.task);
    assert.equal(request.terminal_id, A.terminal);
    assert.equal(request.session.name, 'claude-1');
    assert.equal(request.action.verb, 'click');
    assert.equal(request.action.name, 'Send invoice');
    assert.equal(request.site, `127.0.0.1:${pagePort}`);
    assert.deepEqual(request.answers, ['deny', 'allow_once', 'allow_always']);
    assert.equal(request.id, question.id);
    risk = request.risk;
    const v = await until(async () => { const x = await view(tabId); return x && x.state === 'waiting' && x; }, 'the panel to wait');
    assert.equal(v.approval.id, request.id);
    assert.equal(v.approval.risk, risk);
    assert.equal(v.steps[0].state, 'waiting', 'the step waits for the person');
    assert.equal(submits, 0, 'nothing was clicked before the answer');
    assert.ok(notified >= 1, 'the service told the page about the request');
  });

  await step('while the question is open, A is refused with WAITING_FOR_USER and B with TAB_HANDED_TO_OTHER', async () => {
    const a = await call(A, 'page.snapshot', { tab_id: tabId });
    assert.deepEqual([a.status, a.body.error], [409, 'WAITING_FOR_USER']);
    assert.match(a.body.message, /A question to the person is open for this tab/);
    const b = await call(B, 'page.snapshot', { tab_id: tabId });
    assert.deepEqual([b.status, b.body.error], [403, 'TAB_HANDED_TO_OTHER']);
    assert.match(b.body.message, /handed to another session \(claude-1\)/);
  });

  await step('the phone allows once: won, the click runs once, the request is gone, the panel records allowed once', async () => {
    const answered = await pageAnswer(question.id, 'allow_once');
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.equal(answered.body.won, true);
    assert.equal(answered.body.outcome, 'allowed');
    assert.equal(answered.body.scope, 'once');
    assert.equal(answered.body.by, 'page');
    const done = await poll(A, waitId);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.clicked?.name, 'Send invoice');
    await until(() => submits === 1, 'the form submit');
    await settle();
    assert.deepEqual(await pageRequests(), [], 'the request leaves the page');
    const v = await until(async () => { const x = await view(tabId); return x && x.decisions[0]?.result === 'allowed_once' && x; }, 'the decision in the panel');
    assert.equal(v.decisions[0].text, 'Click “Send invoice”');
    assert.equal(v.decisions[0].verb, 'click');
    assert.equal(v.decisions[0].name, 'Send invoice');
    assert.equal(v.approval, null, 'the question is gone from the panel');
  });

  await step('a second answer to the same request answers won: false', async () => {
    const again = await pageAnswer(question.id, 'allow_once');
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.won, false);
    assert.equal(again.body.outcome, 'allowed');
    assert.equal(again.body.scope, 'once');
  });

  await step('denying in the panel answers ACTION_DENIED and clicks nothing', async () => {
    const click = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(click.status, 202, JSON.stringify(click.body));
    const answer = await person({ type: 'panel.answer', approval_id: click.body.pending.approval.id, answer: 'deny' });
    assert.deepEqual(answer, { ok: true, won: true });
    const done = await poll(A, click.body.pending.wait_id);
    assert.deepEqual([done.status, done.body.error], [403, 'ACTION_DENIED']);
    assert.equal(done.body.message, 'The person did not allow clicking “Send invoice”');
    await delay(300);
    assert.equal(submits, 1, 'the denied click was not made');
    assert.deepEqual(await pageRequests(), []);
  });

  await step('Always allow saves a rule; the next click runs at once, without a question', async () => {
    const click = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(click.status, 202, JSON.stringify(click.body));
    const answer = await person({ type: 'panel.answer', approval_id: click.body.pending.approval.id, answer: 'allow_always' });
    assert.deepEqual(answer, { ok: true, won: true });
    const done = await poll(A, click.body.pending.wait_id);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    await until(() => submits === 2, 'the allowed submit');
    await settle();
    const rules = await until(() => { const found = approvals.rulesFor(keyOf(A)); return found.length ? found : null; }, 'the saved rule');
    assert.deepEqual(rules, [{ site: SITE_A_KEY, kinds: [risk] }]);
    const again = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.clicked?.name, 'Send invoice');
    await until(() => submits === 3, 'the click the rule allowed');
    await settle();
    assert.deepEqual(await pageRequests(), [], 'the rule means no question');
  });

  await step('the options page lists the rule as live; Remove brings the question back, and a deny answers it', async () => {
    const options = await person({ type: 'options.rules' });
    assert.equal(options.ok, true);
    assert.equal(options.default_mode, 'ask');
    assert.equal(options.rules.length, 1);
    const rule = options.rules[0];
    assert.equal(rule.site, SITE_A_KEY);
    assert.deepEqual(rule.kinds, [risk]);
    assert.equal(rule.session_key, keyOf(A));
    assert.equal(rule.session.name, 'claude-1');
    assert.equal(rule.live, true);
    assert.deepEqual(await person({ type: 'options.remove', id: rule.id }), { ok: true });
    await until(() => approvals.rulesFor(keyOf(A)).length === 0, 'the rule to go');
    const click = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(click.status, 202, JSON.stringify(click.body));
    const answer = await person({ type: 'panel.answer', approval_id: click.body.pending.approval.id, answer: 'deny' });
    assert.deepEqual(answer, { ok: true, won: true });
    const done = await poll(A, click.body.pending.wait_id);
    assert.deepEqual([done.status, done.body.error], [403, 'ACTION_DENIED']);
    await delay(300);
    assert.equal(submits, 3);
  });

  await step('a script asks on the handed page but not on a tab A opened; a risky click in that tab asks and can be allowed', async () => {
    const script = await call(A, 'page.eval', { tab_id: tabId, expression: '1 + 1' });
    assert.equal(script.status, 202, JSON.stringify(script.body));
    assert.equal(script.body.pending.approval.verb, 'script');
    assert.equal(script.body.pending.approval.name, null);
    const deny = await person({ type: 'panel.answer', approval_id: script.body.pending.approval.id, answer: 'deny' });
    assert.deepEqual(deny, { ok: true, won: true });
    const denied = await poll(A, script.body.pending.wait_id);
    assert.deepEqual([denied.status, denied.body.error], [403, 'ACTION_DENIED']);
    const opened = await call(A, 'tabs.open', { url: `${SITE_A}/owned` });
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    const ownedTab = opened.body.tab.tab_id;
    assert(Number.isInteger(ownedTab), 'the owned tab id');
    const own = await call(A, 'page.eval', { tab_id: ownedTab, expression: '1 + 1' });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.equal(own.body.value, 2, 'a script on the session\'s own tab runs without a question');
    assert.deepEqual(await pageRequests(), [], 'no question was opened for the owned tab\'s script');
    const click = await call(A, 'input.click', { tab_id: ownedTab, target: { selector: '#send' } });
    assert.equal(click.status, 202, JSON.stringify(click.body));
    assert.equal(click.body.pending.approval.name, 'Send invoice');
    const allowed = await pageAnswer(click.body.pending.approval.id, 'allow_once');
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.won, true);
    const done = await poll(A, click.body.pending.wait_id);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    await until(() => submits === 4, 'the submit in the owned tab');
  });

  await step('Stop while the question is open answers STOPPED_BY_USER, leaves no request, and Resume lets A act again', async () => {
    const click = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(click.status, 202, JSON.stringify(click.body));
    const stopped = await person({ type: 'panel.stop', tab_id: tabId });
    assert.equal(stopped.ok, true);
    assert.ok(stopped.cancelled >= 1, `stopped ${JSON.stringify(stopped)}`);
    const done = await poll(A, click.body.pending.wait_id);
    assert.deepEqual([done.status, done.body.error], [409, 'STOPPED_BY_USER']);
    await until(async () => (await pageRequests()).length === 0, 'the question to go');
    assert.deepEqual(await person({ type: 'panel.resume', tab_id: tabId }), { ok: true });
    await delay(200);
    assert.equal(submits, 4, 'the stopped click was not made');
  });

  await step('a reload while the question is open answers TARGET_CHANGED and clicks nothing', async () => {
    // The last allowed click submitted the form, so the document is a POST result; a reload of it would post again. A person's GET to the same
    // site first makes the reload a plain GET (and is the page the next click acts on).
    await tab.goto(`${SITE_A}/reports`);
    const click = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(click.status, 202, JSON.stringify(click.body));
    await tab.reload({ waitUntil: 'load' });
    const done = await poll(A, click.body.pending.wait_id);
    assert.deepEqual([done.status, done.body.error], [409, 'TARGET_CHANGED']);
    assert.equal(done.body.message, 'The page changed while the person was deciding; nothing was done');
    await delay(300);
    assert.equal(submits, 4, 'the click was not made');
    assert.deepEqual(await pageRequests(), []);
  });

  await step('mode free: the click runs at once, the options page shows the tab, and ask brings the question back', async () => {
    assert.deepEqual(await person({ type: 'panel.mode', tab_id: tabId, mode: 'free' }), { ok: true });
    const click = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(click.status, 200, JSON.stringify(click.body));
    await until(() => submits === 5, 'the submit without asking');
    await settle();
    const options = await person({ type: 'options.rules' });
    assert.equal(options.ok, true);
    assert.ok(options.free.some(f => f.tab_id === tabId), `free handovers ${JSON.stringify(options.free)}`);
    assert.deepEqual(await person({ type: 'panel.mode', tab_id: tabId, mode: 'ask' }), { ok: true });
    const v = await view(tabId);
    assert.equal(v.handover.mode, 'ask');
  });

  await step('a site question reaches the page: allow once, and A can read the other site', async () => {
    await tab.goto(`${SITE_OTHER}/pay`);
    const site = await until(async () => (await pageRequests()).find(r => r.kind === 'site') || null, 'the site request');
    assert.equal(Number(site.task_id), A.task);
    assert.deepEqual(site.answers, ['take_back', 'allow_once']);
    assert.equal(site.site, `127.0.0.1:${pagePort}`);
    assert.equal(site.to_site, 'http://other.localhost');
    const answered = await pageAnswer(site.id, 'allow_once');
    assert.equal(answered.status, 200, JSON.stringify(answered.body));
    assert.equal(answered.body.won, true);
    assert.equal(answered.body.outcome, 'allowed');
    assert.equal(answered.body.scope, 'once');
    assert.equal(answered.body.by, 'page');
    const read = await call(A, 'page.snapshot', { tab_id: tabId });
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.equal((await view(tabId)).crossing, null);
  });

  await step('the extension going away with a question open fails the command and leaves no request', async () => {
    const click = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#send' } });
    assert.equal(click.status, 202, JSON.stringify(click.body));
    await context.close().catch(() => {});
    const done = await until(async () => {
      const r = await poll(A, click.body.pending.wait_id, 1000);
      return r.status === 404 || r.status === 503 ? r : null;
    }, 'the held command to fail after the browser closed', 12000);
    // Closing a browser context closes its tabs before the socket: the worker cancels the question as `tab_closed` and the command answers
    // TAB_NOT_FOUND (404). A browser whose socket closes while the tab is still there answers BROWSER_NOT_CONNECTED (503) from the bridge's
    // disconnect. Either way the person's question is gone and the action never ran.
    assert.ok(done.body.error === 'TAB_NOT_FOUND' || done.body.error === 'BROWSER_NOT_CONNECTED', `error ${JSON.stringify(done.body)}`);
    await until(async () => (await pageRequests()).length === 0, 'the request to be dropped');
    await delay(300);
    assert.equal(submits, 5, 'the click never ran');
  });
});
