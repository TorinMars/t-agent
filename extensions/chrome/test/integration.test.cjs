// The side panel feature end to end: the REAL server bridge (services/browser-bridge.js with services/browser-sessions.js and the tcli relay router)
// and the REAL unpacked extension in headless Chromium, talking over a real WebSocket ("Verification" in docs/design/browser-permissions.md).
// Only the terminals are stubbed (the live agent sessions and the Esc write), and the two "terminal contexts" are two sets of relay headers with
// their own hook tokens, exactly what `tcli` sends. The person's actions are the messages the panel and the pill send to the worker.
//
// Scenario: the person hands the page to session A (the list comes from the real `req sessions.list`); A acts on it and the panel shows the step;
// B is refused (TAB_HANDED_TO_OTHER); the page goes to another site and A is refused (SITE_NOT_ALLOWED) until "allow for this handover"; Stop while
// one command runs and one waits (STOPPED_BY_USER for both, then for a new one), Resume; the pill's own Stop button; Interrupt; Take back.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const express = require('express');
const { chromium } = require('playwright');
const { bridgeServer } = require('../../../test/helpers/fake-browser-ext');
const { createBrowserRelayRouter } = require('../../../routes/browser-ext');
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
const B = { task: 22, terminal: 'term-b', title: 'build-1', task_title: 'Write the report', agent: 'opencode' };
const keyOf = who => `${ENGINE.instance_id}|${who.task}|${who.terminal}`;

test('side panel, gate and bridge together: handover, refusals, site crossing, Stop, Resume, Interrupt, Take back', { timeout: 150000 }, async t => {
  // ---- The pages the browser shows: two origins of this machine, which are two sites ----
  let slowRelease = null;
  const pages = http.createServer((req, res) => {
    if (req.url === '/slow') { slowRelease = () => { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Slow</title><p>slow</p>'); }; return; }
    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html><title>Page ${req.url}</title><h1>Report</h1><button id="export">Export report</button>`);
  });
  await new Promise(resolve => pages.listen(0, '127.0.0.1', resolve));
  const pagePort = pages.address().port;
  const SITE_A = `http://127.0.0.1:${pagePort}`;
  const SITE_OTHER = `http://other.localhost:${pagePort}`;

  // ---- The real bridge, the real sessions module over stub terminals, and the real relay router ----
  const interrupts = [];
  const terminals = {
    liveAgentSessions: () => [A, B].map(who => ({ task_id: String(who.task), task_title: who.task_title, terminal_id: who.terminal, title: who.title, agent: who.agent, state: 'running', since: 0 })),
    interruptTerminal: (task, terminal) => { interrupts.push([task, terminal]); return true; },
  };
  const holder = {};
  const { memoryDb } = require('../../../test/helpers/fake-browser-ext');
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
  const server = await bridgeServer({
    app,
    db,
    bridgeOptions: { engine: () => ENGINE, ownOrigins: () => [], describeSession: context => sessionsOf.s.describeSession(context) },
  });
  holder.bridge = server.bridge;
  sessionsOf.s = createBrowserSessions({ bridge: server.bridge, terminal: () => terminals });
  sessionsOf.s.register(server.bridge);
  const paired = server.bridge.pair({ code: server.bridge.createPairCode().code, name: 'Chrome in the test', version: '1.1.0', user_agent: 'UA' });

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-integration-'));
  let context;
  t.after(async () => {
    slowRelease?.();
    // A failed run can leave a navigation in flight; the browser must not keep the test process alive.
    await Promise.race([context?.close().catch(() => {}), delay(15000)]);
    await server.close();
    await new Promise(resolve => { pages.closeAllConnections(); pages.close(resolve); });
    await fs.rm(dir, { recursive: true, force: true });
  });

  // ---- The real extension ----
  const extDir = path.resolve(__dirname, '..');
  context = await chromium.launchPersistentContext(dir, { headless: true, channel: 'chromium', args: ['--headless=new', `--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`] });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const panelPage = await context.newPage(); // an extension page: the side panel's place, the sender of the person's messages
  await panelPage.goto(`chrome-extension://${extensionId}/options.html`);
  await panelPage.evaluate(async ([url, token]) => chrome.storage.local.set({ token, server_url: url, name: 'Chrome in the test' }), [server.base, paired.token]);
  await until(() => server.bridge.connected(), 'the extension to connect');
  const welcomeSeen = await until(() => server.bridge.status().browsers[0], 'the browser in the status');
  assert.equal(welcomeSeen.side_panel, true, 'the bridge sees session.bind in the hello');
  for (const f of ['session.bind', 'ext.req', 'tab.state', 'downloads']) assert(welcomeSeen.features.includes(f), `the hello lists ${f}`);

  // A failure is printed at once: the report of a failed run comes only when the process ends, and Chromium can keep it open.
  const step = (name, fn) => t.test(name, async () => { try { await fn(); } catch (error) { console.error(`FAILED: ${name}\n${error.stack}`); throw error; } });

  // What the person does: messages from an extension page, the way the side panel, the popup and the pill send them.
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

  // What the agent does: a tcli relay call of one terminal.
  const call = async (who, method, params = {}, timeoutMs) => {
    const response = await fetch(`${server.base}/api/tcli/browser/cmd`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-t-agent-task': String(who.task), 'x-t-agent-terminal': who.terminal, 'x-t-agent-token': `tok-${who.terminal}` },
      body: JSON.stringify({ method, params, ...(timeoutMs ? { timeout_ms: timeoutMs } : {}) }),
    });
    return { status: response.status, body: await response.json() };
  };

  // The page of the person: a tab outside T-Agent's group.
  const tab = await context.newPage();
  await tab.goto(`${SITE_A}/reports`);
  const tabId = await panelPage.evaluate(async url => (await chrome.tabs.query({ url })).find(x => x.groupId === -1)?.id, `${SITE_A}/*`);
  assert(Number.isInteger(tabId), 'the tab id');

  await step('before a handover nobody can use the page', async () => {
    const r = await call(A, 'page.snapshot', { tab_id: tabId });
    assert.equal(r.body.error, 'TAB_NOT_ALLOWED');
  });

  await step('the session list comes through the real req sessions.list, and the handover binds the page to A and its site', async () => {
    assert.deepEqual(await person({ type: 'panel.sessions', refresh: true }), { ok: true });
    const state = await until(async () => { const s = await lastState(); return s && s.sessions.status === 'ready' && s; }, 'the session list');
    assert.deepEqual(state.sessions.list.map(s => [s.key, s.name, s.task_title, s.agent, s.engine, s.state]).sort(), [
      [keyOf(A), 'claude-1', 'Fix login redirect', 'claude', 'T01', 'running'],
      [keyOf(B), 'build-1', 'Write the report', 'opencode', 'T01', 'running'],
    ].sort());
    assert.equal(state.sessions.total, 2);
    assert.equal(state.connection.legacy, false);
    assert.deepEqual(await person({ type: 'panel.handover', tab_id: tabId, session_key: keyOf(A), mode: 'ask' }), { ok: true });
    const v = await view(tabId);
    assert.deepEqual([v.kind, v.session.name, v.state, v.handover.sites.map(s => s.key)], ['handed', 'claude-1', 'idle', [SITE_A]]);
    assert.equal(server.bridge.knowsSession(paired.browser_id, keyOf(A)), true, 'the bridge got tab.handed with the session key');
  });

  await step('A acts on the page and the panel shows the step; B is refused', async () => {
    const r = await call(A, 'input.click', { tab_id: tabId, target: { selector: '#export' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const v = await view(tabId);
    assert.equal(v.state, 'working');
    assert.equal(v.steps[0].state, 'done');
    assert.equal(v.steps[0].text, 'Clicking “Export report”');
    assert.equal(await tab.evaluate(() => !!document.querySelector('[data-tagent-overlay="pill"]')), true, 'the pill is on the page');
    const refused = await call(B, 'page.snapshot', { tab_id: tabId });
    assert.deepEqual([refused.status, refused.body.error], [403, 'TAB_HANDED_TO_OTHER']);
    assert.match(refused.body.message, /handed to another session \(claude-1\)/);
    // The session list now orders A first, by its last use of this browser.
    await person({ type: 'panel.sessions', refresh: true });
    const state = await until(async () => { const s = await lastState(); return s.sessions.status === 'ready' && s.sessions.list[0].last_browser_at && s; }, 'a list with last_browser_at');
    assert.equal(state.sessions.list[0].key, keyOf(A));
    assert.equal(state.sessions.list[1].last_browser_at, null);
  });

  await step('the page goes to another site: A is refused until the person allows it for this handover', async () => {
    await tab.goto(`${SITE_OTHER}/pay`);
    await until(async () => (await view(tabId)).crossing, 'the site question');
    const v = await view(tabId);
    assert.equal(v.state, 'paused');
    assert.equal(v.crossing.cause, 'page');
    assert.equal(v.crossing.from.site.key, SITE_A);
    const r = await call(A, 'page.snapshot', { tab_id: tabId });
    assert.deepEqual([r.status, r.body.error], [403, 'SITE_NOT_ALLOWED']);
    assert.match(r.body.message, /which this handover does not cover/);
    assert.deepEqual(await person({ type: 'panel.crossing', tab_id: tabId, answer: 'allow_handover' }), { ok: true });
    const ok = await call(A, 'page.snapshot', { tab_id: tabId });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await view(tabId)).handover.sites.length, 2);
    await tab.goto(`${SITE_A}/reports`);
    await until(async () => (await view(tabId)).crossing === null, 'the question to go');
  });

  await step('Stop: the running command and the waiting one end with STOPPED_BY_USER, a new one is refused, Resume lets the next pass', async () => {
    // A navigation to a page that never answers keeps the tab's one slot; the click behind it waits in the queue.
    const running = call(A, 'tabs.navigate', { tab_id: tabId, url: `${SITE_A}/slow`, wait: 'load' }, 60000);
    await until(async () => (await view(tabId)).steps[0]?.state === 'running', 'the navigation to run');
    const waiting = call(A, 'input.click', { tab_id: tabId, target: { selector: '#export' } }, 60000);
    await until(async () => (await view(tabId)).queued === 1, 'the click to wait in the queue');
    const stopped = await person({ type: 'panel.stop', tab_id: tabId });
    assert.deepEqual([stopped.ok, stopped.cancelled, stopped.refused], [true, 1, 1]);
    for (const r of [await running, await waiting]) assert.deepEqual([r.status, r.body.error], [409, 'STOPPED_BY_USER']);
    assert.equal((await panelPage.evaluate(async id => (await chrome.tabs.get(id)).pendingUrl, tabId)) ?? null, null, 'the navigation in flight is over (window.stop does not end one the browser started)');
    const fresh = await call(A, 'page.snapshot', { tab_id: tabId });
    assert.deepEqual([fresh.status, fresh.body.error], [409, 'STOPPED_BY_USER']);
    const v = await view(tabId);
    assert.equal(v.state, 'stopped');
    assert.deepEqual([v.stop.cancelled, v.stop.refused], [1, 1]);
    // The bridge was told, with the session, so it may interrupt the terminal.
    const seen = await until(() => server.bridge.tabStates(paired.browser_id).find(s => s.tab_id === tabId && s.state === 'stopped'), 'tab.state stopped at the bridge');
    assert.equal(seen.session_key, keyOf(A));
    assert.equal(seen.by, 'panel');
    // Interrupt the session's turn too: the worker asks, the bridge checks it knows the session, the stub terminal gets one Esc.
    assert.deepEqual(await person({ type: 'panel.interrupt', tab_id: tabId }), { ok: true, interrupted: true });
    assert.deepEqual(interrupts, [[21, 'term-a']]);
    assert.deepEqual(await person({ type: 'panel.resume', tab_id: tabId }), { ok: true });
    slowRelease?.();
    await tab.goto(`${SITE_A}/reports`);
    const again = await call(A, 'page.snapshot', { tab_id: tabId });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal((await view(tabId)).state, 'working');
  });

  await step('the pill: its button is the same Stop, and a click a page script makes up does nothing', async () => {
    await tab.evaluate(() => { window.__fake = 0; });
    // The pill is a closed shadow root, so find its button by hit testing: only the button takes pointer events.
    const spot = await tab.evaluate(async () => {
      const y = window.innerHeight - 14 - 18;
      for (let x = Math.floor(window.innerWidth / 2) + 200; x > Math.floor(window.innerWidth / 2) - 200; x--) {
        const el = document.elementFromPoint(x, y);
        if (el && el.hasAttribute('data-tagent-overlay')) return { x, y };
      }
      return null;
    });
    assert(spot, 'the pill button is on the page');
    const hostClick = await tab.evaluate(() => { document.querySelector('[data-tagent-overlay]').dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; });
    assert(hostClick);
    await delay(200);
    assert.notEqual((await view(tabId)).state, 'stopped', 'an untrusted click is ignored');
    await tab.mouse.click(spot.x, spot.y);
    await until(async () => (await view(tabId)).state === 'stopped', 'the pill to stop the session');
    assert.equal(server.bridge.tabStates(paired.browser_id).find(s => s.tab_id === tabId).by, 'pill');
    assert.equal((await call(A, 'page.snapshot', { tab_id: tabId })).body.error, 'STOPPED_BY_USER');
    await person({ type: 'panel.resume', tab_id: tabId });
  });

  await step('Take back ends the handover: nobody can use the page again', async () => {
    assert.deepEqual(await person({ type: 'panel.takeback', tab_id: tabId }), { ok: true });
    for (const who of [A, B]) assert.equal((await call(who, 'page.snapshot', { tab_id: tabId })).body.error, 'TAB_NOT_ALLOWED');
    const state = await until(async () => { const s = await lastState(); return s.tabs.length === 0 && s; }, 'the tab to leave the panel list');
    assert.equal(state.counts.tabs, 0);
  });
});
