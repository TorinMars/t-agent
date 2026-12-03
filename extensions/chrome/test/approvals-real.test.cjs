// A risky action in local headless Chromium, with the unpacked extension ("Holding a command" in docs/design/browser-permissions.md,
// extension 1.2.0): the fixture page of the classifier is handed to a session over a small WebSocket server that lists `approval`; the
// worker holds a Send invoice click until the panel answers, lets it through once, catches a button the page replaced while the person
// decided, asks for a script on the handed page but not on a tab of the session's own, and cancels the question when the page reloads.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { WebSocketServer } = require('ws');
const { chromium } = require('playwright');
const delay = ms => new Promise(r => setTimeout(r, ms));
const GATE_A = {
  key: 'eng|21|term-a',
  task_id: '21',
  terminal_id: 'term-a',
  name: 'claude-1',
  task_title: 'Fix login redirect',
  agent: 'claude',
  engine: 'T01'
};
test('a risky action waits for the person in local headless Chromium', { timeout: 170000 }, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tagent-approvals-'));
  const server = http.createServer(async (req, res) => {
    if (req.url === '/risk' || req.url === '/risk-frame.html') {
      res.setHeader('Content-Type', 'text/html');
      res.end(await fs.readFile(path.join(__dirname, 'pages', req.url === '/risk' ? 'risk.html' : 'risk-frame.html')));
      return;
    }
    res.statusCode = 404;
    res.end('no');
  });
  const wss = new WebSocketServer({ server, path: '/api/browser-ext/ws' });
  let socket, hello, seq = 0;
  const pending = new Map(), events = [];
  wss.on('connection', ws => {
    socket = ws;
    ws.on('message', data => {
      const m = JSON.parse(data);
      if (m.type === 'hello') {
        hello = m;
        ws.send(JSON.stringify({
          type: 'welcome',
          protocol: 1,
          server_name: 'Fixture',
          browser_id: 'fixture',
          features: ['session.bind', 'ext.req', 'approval'],
          engine: { instance_id: 'eng', name: 'T01' },
          // T-Agent's own origins (not the fixture's: that one must classify as a normal site).
          own_origins: ['http://127.0.0.1:1']
        }));
      }
      if (m.type === 'ping') ws.send('{"type":"pong"}');
      if (m.type === 'req') ws.send(JSON.stringify({
        type: 'res',
        id: m.id,
        ok: true,
        result: m.method === 'sessions.list' ? { engine: { instance_id: 'eng', name: 'T01' }, sessions: [GATE_A].map(x => ({ ...x, state: 'running', last_browser_at: null })), total: 1 } : {}
      }));
      if (m.type === 'result') {
        pending.get(m.id)?.(m);
        pending.delete(m.id);
      }
      if (m.type === 'event') events.push(m);
    });
  });
  wss.on('error', () => {});
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
  const base = `http://127.0.0.1:${server.address().port}`;
  const ext = path.resolve(__dirname, '..');
  let context;
  t.after(async () => {
    await context?.close();
    for (const c of wss.clients) c.terminate();
    await new Promise(r => wss.close(r));
    await new Promise(r => server.close(r));
    await fs.rm(dir, { recursive: true, force: true });
  });
  context = await chromium.launchPersistentContext(dir, {
    headless: true,
    channel: 'chromium',
    args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`]
  });
  const worker = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  const setup = await context.newPage();
  await setup.goto(`chrome-extension://${extensionId}/options.html`);
  await setup.evaluate(async url => chrome.storage.local.set({ token: 'tab_local-fixture-only', server_url: url, name: 'Fixture' }), base);
  for (let n = 0; n < 100 && !hello; n++) await delay(50);
  assert.equal(hello?.protocol, 1);
  assert(hello.features.includes('approval'), 'the hello lists approval');
  const waitEvent = async (name, match, ms = 15000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const hit = events.find(m => m.event === name && (!match || match(m.data)));
      if (hit) return hit.data;
      await delay(10);
    }
    throw new Error(`no ${name} in time`);
  };
  const start = (method, params, as = null) => {
    const id = `c_${++seq}`;
    const result = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout: ${method}`));
      }, 20000);
      pending.set(id, m => {
        clearTimeout(timer);
        resolve(m);
      });
      socket.send(JSON.stringify({ type: 'cmd', id, method, params, timeout_ms: 20000, ...(as ? { session: as } : {}) }));
    });
    return { id, result };
  };
  const cmd = async (method, params, as = null) => start(method, params, as).result;
  const answer = (approvalId, value) => setup.evaluate(([approval_id, answer]) => chrome.runtime.sendMessage({ type: 'panel.answer', approval_id, answer }), [approvalId, value]);

  const fixture = await context.newPage();
  await fixture.goto(`${base}/risk`);
  const tabId = await setup.evaluate(async url => (await chrome.tabs.query({ url })).find(t => t.groupId === -1 && t.url.endsWith('/risk')).id, `${base}/*`);
  assert(Number.isInteger(tabId), 'the fixture tab');
  const handed = await setup.evaluate(([id, key]) => chrome.runtime.sendMessage({ type: 'panel.handover', tab_id: id, session_key: key }), [tabId, GATE_A.key]);
  assert.deepEqual(handed, { ok: true });
  // The form must not navigate: count its submit events in the page itself.
  await fixture.evaluate(() => {
    window.__submits = 0;
    document.getElementById('invoice-form').addEventListener('submit', event => {
      event.preventDefault();
      window.__submits += 1;
    });
  });

  await t.test('a Send invoice click is held and allowed once; a second click is held again; a replaced button is TARGET_CHANGED', async () => {
    let click = start('input.click', { tab_id: tabId, target: { selector: '#send-invoice' } }, GATE_A);
    const held = await waitEvent('cmd.held', h => h.id === click.id);
    assert.deepEqual(held.brief, { verb: 'click', name: 'Send invoice', n: null, http_method: null, site: `127.0.0.1:${server.address().port}` });
    const question = await waitEvent('approval.requested', e => e.cmd_id === click.id);
    assert.equal(question.risk, 'send');
    assert.equal(question.action.name, 'Send invoice');
    assert.equal(await fixture.evaluate(() => window.__submits), 0, 'nothing was clicked before the answer');
    assert.deepEqual(await answer(question.id, 'allow_once'), { ok: true, won: true });
    const allowed = await click.result;
    assert.equal(allowed.ok, true, JSON.stringify(allowed));
    assert.equal(await fixture.evaluate(() => window.__submits), 1, 'the click ran once');
    // The second click asks again; the page replaces the button while the person decides: nothing is clicked.
    click = start('input.click', { tab_id: tabId, target: { selector: '#send-invoice' } }, GATE_A);
    await waitEvent('cmd.held', h => h.id === click.id);
    const second = await waitEvent('approval.requested', e => e.cmd_id === click.id);
    await fixture.evaluate(() => {
      const button = document.getElementById('send-invoice');
      const copy = button.cloneNode(true);
      copy.id = 'send-invoice';
      button.replaceWith(copy);
    });
    assert.deepEqual(await answer(second.id, 'allow_once'), { ok: true, won: true });
    const changed = await click.result;
    assert.equal(changed.ok, false);
    assert.equal(changed.error.code, 'TARGET_CHANGED');
    assert.equal(await fixture.evaluate(() => window.__submits), 1, 'the replaced button was not clicked');
  });

  await t.test('a script asks on the handed page, not on a tab the session opened', async () => {
    const script = start('page.eval', { tab_id: tabId, expression: '1 + 1' }, GATE_A);
    await waitEvent('cmd.held', h => h.id === script.id);
    const question = await waitEvent('approval.requested', e => e.cmd_id === script.id);
    assert.equal(question.risk, 'script');
    assert.deepEqual(question.target.script, { text: '1 + 1', length: 5 });
    assert.deepEqual(await answer(question.id, 'allow_once'), { ok: true, won: true });
    const evaluated = await script.result;
    assert.equal(evaluated.ok, true);
    assert.equal(evaluated.result.value, 2);
    // The session's own tab: no question.
    const opened = await cmd('tabs.open', { url: `${base}/risk` }, GATE_A);
    const owned = opened.result.tab.tab_id;
    const own = await cmd('page.eval', { tab_id: owned, expression: '1 + 1' }, GATE_A);
    assert.equal(own.ok, true);
    assert.equal(own.result.value, 2);
    await delay(100);
    assert.equal(events.filter(m => m.event === 'approval.requested' && m.data.cmd_id === own.id).length, 0, 'no question on the session\'s own tab');
  });

  await t.test('a reload while the person decides answers TARGET_CHANGED', async () => {
    const click = start('input.click', { tab_id: tabId, target: { selector: '#send-invoice' } }, GATE_A);
    await waitEvent('cmd.held', h => h.id === click.id);
    await fixture.reload({ waitUntil: 'load' });
    const result = await click.result;
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'TARGET_CHANGED');
    assert.equal(fixture.url(), `${base}/risk`, 'nothing was clicked');
  });
});
