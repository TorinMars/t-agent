// Item 2.2: the real T-Agent Browser (apps/browser, Electron, headless) paired with a real T-Agent bridge server (services/browser-bridge.js behind a
// loopback HTTP server). The server writes the pairing file, the app finds it and pairs by itself; then commands go over the wire the way tcli's do:
// open a tab, snapshot with refs, click, type, a picture, the agent-control mark, the refusals, and a typed code through the pairing window.
// "Built: the bridge client (item 2.2)" in docs/design/browser-app-engine-connection.md. The app runs with its own TAGENT_HOME and profile folder:
// nothing of the person's own T-Agent is read or changed.
//   - needs a Mac and `cd apps/browser && npm install`; TA_SKIP_ELECTRON_BROWSER=1 skips it (an expensive test of scripts/test-manifest.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { bridgeServer, memoryDb, waitFor } = require('./helpers/fake-browser-ext');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

const PAGE = `<!doctype html><title>Bridge page</title>
<h1>Hello bridge</h1>
<button id="go" onclick="document.getElementById('out').textContent = 'clicked ' + (++window.n)">Do it</button>
<input id="name" placeholder="Your name" oninput="document.getElementById('echo').textContent = this.value">
<button id="pay" onclick="document.getElementById('out').textContent = 'paid'">Pay now</button>
<p id="out">idle</p><p id="echo"></p>
<div style="height:3000px"></div><script>window.n = 0;</script>`;

const NET_PAGE = `<!doctype html><title>Net page</title>
<button id="load" onclick="fetch('/api/data?token=s3cretvalue', { method: 'POST', headers: { Authorization: 'Bearer abcdefghijk' }, body: JSON.stringify({ password: 'hunter2', q: 'x' }) }).then(r => r.json()).then(d => document.getElementById('out').textContent = d.name)">Load data</button>
<input id="q" placeholder="Search here">
<a id="report" href="/get-report">Quarterly numbers</a>
<p id="out">idle</p>`;

function startPageServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      if (req.url.startsWith('/api/data')) { res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'sid=topsecretcookie; Path=/' }); res.end(JSON.stringify({ name: 'Ada', access_token: 'abc123token' })); return; }
      if (req.url === '/get-report') { res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="report.txt"' }); res.end('numbers'); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(req.url === '/net' ? NET_PAGE : PAGE);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

test('T-Agent Browser pairs with a T-Agent bridge server and is driven over the wire', { timeout: 150000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const express = require('express');
  const { createBrowserPairRouter, createBrowserPageRouter } = require('../routes/browser-ext');
  const { createBrowserRecordings } = require('../services/browser-recordings');
  const { convertRecording } = require('../lib/browser-workflow-convert');
  const pages = await startPageServer();
  const pageBase = `http://127.0.0.1:${pages.address().port}`;
  const dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-bridge-electron-home-'));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-bridge-electron-profile-'));
  const holder = {};
  const web = express();
  web.use('/api/browser-ext/pair', createBrowserPairRouter({ bridge: () => holder.bridge, isLocal: () => true }));
  web.use(express.json());
  web.use('/api/browser-ext', createBrowserPageRouter({ bridge: () => holder.bridge, isLocal: () => true }));
  const recordings = createBrowserRecordings({ dir: path.join(dataHome, 'recordings') });
  const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-bridge-electron-dl-'));
  const server = await bridgeServer({ app: web, db: memoryDb(), bridgeOptions: { recordings, pairingDir: dataHome, engine: () => ({ instance_id: 'eng-test', name: 'T-Test' }), describeSession: () => ({ name: 'Claude', task_title: 'Job', agent: 'claude' }) } });
  holder.bridge = server.bridge;
  fs.writeFileSync(path.join(dataHome, 'app.json'), JSON.stringify({ url: server.base }));
  const context = { task_id: 12, terminal_id: 'term-a' };
  const command = (method, params = {}) => server.bridge.command(method, params, { context });
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON, args: [APP], timeout: 60000,
      env: { ...process.env, TAGENT_HOME: dataHome, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_BRIDGE: '1' },
    });
    await app.evaluate(({ app: electronApp }, dir) => electronApp.setPath('downloads', dir), downloadDir);
    const ui = await app.firstWindow();
    await ui.evaluate(() => window.tagentBrowser.tabs.list());

    await t.test('the pairing file is found and traded, the token is stored with mode 0600, and the app is online as kind app', async () => {
      server.bridge.createAppPairingFile();
      await waitFor(() => server.bridge.status().browsers.some(b => b.online), { timeoutMs: 30000 });
      const row = server.bridge.status().browsers[0];
      assert.equal(row.kind, 'app');
      assert.ok(!fs.existsSync(path.join(dataHome, 'browser-app-pairing.json')));
      const tokenFile = path.join(userData, 'bridge-pairing.json');
      assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
      assert.ok(fs.statSync(path.join(dataHome, 'app.json')).isFile());
    });

    await t.test('open, snapshot with refs, type, click, a picture, evaluate asks and is refused', async () => {
      const opened = await command('tabs.open', { url: `${pageBase}/` });
      const tabId = opened.tab.tab_id;
      assert.equal(opened.tab.title, 'Bridge page');
      const snap = await command('page.snapshot', { tab_id: tabId });
      const named = name => snap.elements.find(element => element.name === name);
      assert.ok(named('Do it') && named('Your name') && named('Pay now'), JSON.stringify(snap.elements));
      assert.match(named('Do it').ref, /^e\d+$/);
      const text = await command('page.snapshot', { tab_id: tabId, mode: 'text' });
      assert.match(text.text, /Hello bridge/);
      await command('input.type', { tab_id: tabId, target: { ref: named('Your name').ref }, text: 'Ada' });
      await command('input.click', { tab_id: tabId, target: { ref: named('Do it').ref } });
      const queried = await command('page.query', { tab_id: tabId, selector: '#out' });
      assert.match(queried.elements[0].text, /clicked 1/);
      assert.equal((await command('page.query', { tab_id: tabId, selector: '#echo' })).elements[0].text, 'Ada');
      await assert.rejects(command('input.click', { tab_id: tabId, target: { ref: named('Pay now').ref } }), error => error.code === 'ACTION_DENIED');
      assert.match((await command('page.query', { tab_id: tabId, selector: '#out' })).elements[0].text, /clicked 1/, 'the payment button was not pressed');
      await assert.rejects(command('page.eval', { tab_id: tabId, expression: '1+1' }), error => error.code === 'ACTION_DENIED');
      await assert.rejects(command('input.click', { tab_id: tabId, target: { ref: 'e999' } }), error => error.code === 'REF_NOT_FOUND');
      await assert.rejects(command('page.console', { tab_id: tabId }), error => error.code === 'NOT_SUPPORTED_BY_APP');
      await command('input.scroll', { tab_id: tabId, dy: 300 });
      await new Promise(resolve => setTimeout(resolve, 300));
      const scrollY = await app.evaluate(({ webContents }, wanted) => webContents.getAllWebContents().find(c => c.getURL() === wanted).executeJavaScript('window.scrollY'), `${pageBase}/`);
      assert.ok(scrollY > 0, `the wheel scrolled the page down (scrollY ${scrollY})`);
      const shot = await command('page.screenshot', { tab_id: tabId });
      assert.equal(shot.format, 'png');
      assert.ok(Buffer.from(shot.data_base64, 'base64').subarray(1, 4).toString() === 'PNG' && shot.width > 100);
      const navigated = await command('tabs.navigate', { tab_id: tabId, url: `${pageBase}/other` });
      assert.equal(navigated.tab.url, `${pageBase}/other`);
      // The person's own tab is not the session's.
      const person = (await ui.evaluate(() => window.tagentBrowser.tabs.list())).tabs[0];
      await assert.rejects(command('page.snapshot', { tab_id: person.id }), error => error.code === 'TAB_NOT_ALLOWED');
      assert.ok((await command('tabs.list')).unmanaged.some(tab => tab.tab_id === person.id));
      assert.deepEqual(await command('tabs.close', { tab_id: tabId }), { closed: true });
    });

    const read = id => fs.readFileSync(path.join(dataHome, 'recordings', `${id}.jsonl`), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const queryText = async (tabId, selector) => (await command('page.query', { tab_id: tabId, selector })).elements[0].text;
    const until = async (check, what) => {
      const end = Date.now() + 10000;
      while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
      throw new Error(`Timed out: ${what}`);
    };

    await t.test('net: the requests of a tab are listed and read, secrets redacted unless raw', async () => {
      const opened = await command('tabs.open', { url: `${pageBase}/net` });
      const tabId = opened.tab.tab_id;
      assert.deepEqual(await command('net.start', { tab_id: tabId }), { capturing: true });
      await command('input.click', { tab_id: tabId, target: { selector: '#load' } });
      await until(async () => (await command('net.list', { tab_id: tabId })).requests.some(r => r.url.includes('/api/data') && r.status === 200 && r.size), 'the request finished');
      await new Promise(resolve => setTimeout(resolve, 300));
      const found = (await command('net.list', { tab_id: tabId, url_includes: '/api/data' })).requests[0];
      assert.equal(found.method, 'POST');
      assert.equal(found.mime, 'application/json');
      const got = await command('net.get', { tab_id: tabId, req_id: found.req_id });
      const text = JSON.stringify(got);
      for (const secret of ['s3cretvalue', 'abcdefghijk', 'hunter2', 'abc123token', 'topsecretcookie']) assert.equal(text.includes(secret), false, `${secret} is redacted`);
      assert.match(got.response.body, /Ada/);
      const raw = await command('net.get', { tab_id: tabId, req_id: found.req_id, raw: true });
      assert.match(raw.response.body, /abc123token/);
      assert.ok((await command('net.stop', { tab_id: tabId })).count >= 1);
      await assert.rejects(command('net.list', { tab_id: tabId }), error => error.code === 'NOT_CAPTURING');
      await command('tabs.close', { tab_id: tabId });
    });

    await t.test('open --record: agent and person actions, requests and DOM changes are recorded and become a workflow', async () => {
      const opened = await command('tabs.open', { url: `${pageBase}/net`, record: {}, window: 'back' });
      const tabId = opened.tab.tab_id;
      assert.equal(opened.recorder.ready, true, JSON.stringify(opened.recorder));
      assert.equal(opened.tab.title, 'Net page');
      await command('input.type', { tab_id: tabId, target: { selector: '#q' }, text: 'hello' });
      await command('input.click', { tab_id: tabId, target: { selector: '#load' } });
      await until(async () => (await queryText(tabId, '#out')) === 'Ada', 'the page loaded its data');
      await new Promise(resolve => setTimeout(resolve, 700));
      // The person's own click in the page, after the agent's window has passed.
      await app.evaluate(({ webContents }, wanted) => webContents.getAllWebContents().find(c => c.getURL() === wanted).executeJavaScript('document.getElementById("out").click()'), `${pageBase}/net`);
      await command('record.mark', { tab_id: tabId, text: 'done searching' });
      const stopped = await command('record.stop', { recording_id: opened.recording_id });
      assert.ok(stopped.items > 5);
      await new Promise(resolve => setTimeout(resolve, 300));
      const items = read(opened.recording_id);
      const kinds = new Set(items.map(item => `${item.kind}:${item.source || ''}`));
      for (const wanted of ['nav:agent', 'recorder:', 'input:agent', 'click:agent', 'request:', 'response:', 'dom:', 'click:user', 'mark:agent']) assert.ok(kinds.has(wanted), `${wanted} in ${[...kinds]}`);
      assert.ok(!items.some(item => item.kind === 'input' && item.source === 'user'), "the agent's typing is not the person's");
      const agentClick = items.find(item => item.kind === 'click' && item.source === 'agent');
      assert.equal(agentClick.target.selector, '#load');
      assert.equal(JSON.stringify(items).includes('abc123token'), false);
      assert.equal(recordings.get(opened.recording_id).stop_reason, 'stopped');
      const workflow = await convertRecording(items, { name: 'net' });
      assert.ok(JSON.stringify(workflow).includes('#load'), JSON.stringify(workflow));
      await command('tabs.close', { tab_id: tabId });
    });

    await t.test('downloads: a download after a click is waited for and listed, the file is where the entry says', async () => {
      const opened = await command('tabs.open', { url: `${pageBase}/net` });
      const tabId = opened.tab.tab_id;
      await command('input.click', { tab_id: tabId, target: { selector: '#report' } });
      const waited = await command('downloads.wait', { tab_id: tabId, timeout_ms: 10000 });
      assert.equal(waited.done, true);
      assert.equal(waited.download.state, 'complete');
      assert.equal(waited.download.filename, 'report.txt');
      assert.equal(waited.download.tab_id, tabId);
      assert.equal(fs.readFileSync(waited.download.path, 'utf8'), 'numbers');
      assert.equal(path.dirname(waited.download.path), downloadDir);
      assert.equal((await command('downloads.list', {})).downloads.length, 1);
      await command('tabs.close', { tab_id: tabId });
    });

    await t.test('the strip marks the tab an agent session works in, and unmarks it after a while', async () => {
      const opened = await command('tabs.open', { url: `${pageBase}/` });
      const marked = async () => (await ui.evaluate(() => window.tagentBrowser.tabs.list())).tabs.find(tab => tab.id === opened.tab.tab_id);
      assert.equal((await marked()).agent, true);
      const end = Date.now() + 15000;
      let tab;
      while (Date.now() < end) { tab = await marked(); if (!tab.agent) break; await new Promise(resolve => setTimeout(resolve, 300)); }
      assert.ok(!tab.agent, 'the mark goes away after the linger time');
      await command('tabs.close', { tab_id: opened.tab.tab_id });
    });

    await t.test('the pairing window: the menu item opens it, Forget unpairs, a typed code pairs again', async () => {
      await app.evaluate(({ Menu }) => Menu.getApplicationMenu().getMenuItemById('pairing').click());
      const page = await (async () => {
        const end = Date.now() + 15000;
        while (Date.now() < end) { const found = app.windows().find(w => w.url().endsWith('pairing.html')); if (found) return found; await new Promise(resolve => setTimeout(resolve, 200)); }
        throw new Error('the pairing window did not open');
      })();
      await page.waitForFunction(() => document.getElementById('text').textContent.startsWith('Connected'), null, { timeout: 15000 });
      assert.deepEqual(await page.evaluate(() => Object.keys(window.tagentPairing).sort()), ['onState', 'pair', 'state', 'unpair']);
      await page.click('#forget');
      await page.waitForFunction(() => document.getElementById('text').textContent === 'Not paired with T-Agent', null, { timeout: 15000 });
      assert.ok(!fs.existsSync(path.join(userData, 'bridge-pairing.json')));
      const { code } = server.bridge.createPairCode();
      await page.fill('#code', code.toLowerCase());
      await page.click('#pair');
      await page.waitForFunction(() => document.getElementById('text').textContent.startsWith('Connected'), null, { timeout: 15000 });
      assert.equal(fs.statSync(path.join(userData, 'bridge-pairing.json')).mode & 0o777, 0o600);
    });
  } finally {
    if (app) await app.close().catch(() => {});
    await server.close();
    await new Promise(resolve => pages.close(resolve));
  }
});
