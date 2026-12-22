// Item 2.5: the permission gate's screens in the real T-Agent Browser (apps/browser, Electron, headless) paired with a real T-Agent bridge server that
// lists `approval`. It checks that a click that is not the agent's does not reach the page of a tab a session has, that a risky click waits for the
// person and runs after "Allow once" in the overlay's dialog (and not after "Deny"), the banner and the panel, and take over and hand back.
// "Built: the permission gate's UI (item 2.5)" in docs/design/browser-app-engine-connection.md. The app runs with its own TAGENT_HOME and profile
// folder: nothing of the person's own T-Agent is read or changed.
//   - needs a Mac and `cd apps/browser && npm install`; TA_SKIP_ELECTRON_BROWSER=1 skips it (an expensive test of scripts/test-manifest.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { bridgeServer, memoryDb, waitFor } = require('./helpers/fake-browser-ext');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

const PAGE = `<!doctype html><title>Gate page</title>
<button id="go" style="position:absolute;left:20px;top:20px;width:120px;height:40px" onclick="document.getElementById('out').textContent = 'clicked ' + (++window.n)">Do it</button>
<input id="name" style="position:absolute;left:20px;top:80px;width:200px;height:30px" placeholder="Your name">
<button id="pay" style="position:absolute;left:20px;top:130px;width:120px;height:40px" onclick="document.getElementById('out').textContent = 'paid'">Pay now</button>
<p id="out" style="position:absolute;left:20px;top:190px">idle</p><script>window.n = 0;</script>`;

test('the gate in T-Agent Browser: the cover, an approval round trip over the wire, take over and hand back', { timeout: 150000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const express = require('express');
  const { createBrowserPairRouter } = require('../routes/browser-ext');
  const pages = await new Promise(resolve => {
    const server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE); });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const pageUrl = `http://127.0.0.1:${pages.address().port}/`;
  const dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-gate-electron-home-'));
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-gate-electron-profile-'));
  const holder = {};
  const web = express();
  web.use('/api/browser-ext/pair', createBrowserPairRouter({ bridge: () => holder.bridge, isLocal: () => true }));
  const server = await bridgeServer({ app: web, db: memoryDb(), bridgeOptions: { pairingDir: dataHome, rulesFor: () => [], engine: () => ({ instance_id: 'eng-test', name: 'T-Test' }), describeSession: () => ({ name: 'Claude', task_title: 'Job', agent: 'claude' }) } });
  holder.bridge = server.bridge;
  fs.writeFileSync(path.join(dataHome, 'app.json'), JSON.stringify({ url: server.base }));
  const command = (method, params = {}) => server.bridge.command(method, params, { context: { task_id: 12, terminal_id: 'term-a' } });
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON, args: [APP], timeout: 60000,
      env: { ...process.env, TAGENT_HOME: dataHome, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_BRIDGE: '1' },
    });
    const ui = await uiWindow(app);
    await ui.evaluate(() => window.tagentBrowser.tabs.list());
    server.bridge.createAppPairingFile();
    await waitFor(() => server.bridge.status().browsers.some(b => b.online), { timeoutMs: 30000 });

    const tabId = (await command('tabs.open', { url: pageUrl })).tab.tab_id;
    const inPage = code => app.evaluate(({ webContents }, [url, source]) => webContents.getAllWebContents().find(c => c.getURL() === url).executeJavaScript(source), [pageUrl, code]);
    const out = () => inPage("document.getElementById('out').textContent");
    // A click as the person's: input events sent to the tab's page, not by a command.
    const personClick = () => app.evaluate(async ({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find(c => c.getURL() === url);
      contents.focus();
      for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, x: 60, y: 40, button: 'left', clickCount: 1 });
      await new Promise(resolve => setTimeout(resolve, 300));
    }, pageUrl);
    const overlayPage = async () => {
      const end = Date.now() + 15000;
      while (Date.now() < end) { const found = app.windows().find(w => w.url().endsWith('overlay.html')); if (found) return found; await new Promise(resolve => setTimeout(resolve, 100)); }
      throw new Error('the overlay did not open');
    };

    const snap = await command('page.snapshot', { tab_id: tabId });
    const ref = name => ({ ref: snap.elements.find(element => element.name === name).ref });
    await command('tabs.activate', { tab_id: tabId }); // a session opens its tab behind the person's
    const overlay = await overlayPage();
    await overlay.waitForSelector('#coverTakeOver');
    await ui.waitForSelector('#sessionBanner');
    assert.match(await ui.textContent('#bannerText'), /Claude · Job/);
    // Let the input marks of earlier commands end.
    await new Promise(resolve => setTimeout(resolve, 300));

    await personClick();
    assert.equal(await out(), 'idle', 'the person\'s click did not reach the covered page');
    await command('input.click', { tab_id: tabId, target: ref('Do it') });
    assert.equal(await out(), 'clicked 1', 'the agent\'s click does');
    // The agent's own right click pops up no menu on the person's screen, and the tab's menu offers nothing that acts on the page.
    const soon = async check => { for (let n = 0; n < 50; n += 1) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); } throw new Error('timed out waiting for a menu'); };
    const menus = () => app.evaluate(() => (globalThis.__taMenus || []).map(menu => ({ kind: menu.kind, enabled: menu.items.filter(item => item.label && item.enabled !== false).map(item => item.label) })));
    await command('input.click', { tab_id: tabId, target: ref('Do it'), button: 'right' });
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.deepEqual(await menus(), [], 'no page menu for a tab a session holds');
    await ui.evaluate(id => window.tagentBrowser.menus.tab(id), tabId);
    await soon(async () => (await menus()).length === 1);
    assert.deepEqual((await menus())[0], { kind: 'tab', enabled: ['New Tab to the Right'] });
    await app.evaluate(() => { globalThis.__taMenus = []; });

    // Allow once, answered in the overlay's dialog.
    const paying = command('input.click', { tab_id: tabId, target: ref('Pay now') });
    await overlay.waitForSelector('#gateDialog');
    assert.equal(await overlay.textContent('#gateWhat'), 'Click “Pay now”');
    assert.equal(await out(), 'clicked 1', 'nothing is pressed before the answer');
    await overlay.click('[data-answer="allow_once"]');
    await paying;
    assert.equal(await out(), 'paid');
    // Deny.
    const refused = assert.rejects(command('input.click', { tab_id: tabId, target: ref('Pay now') }), error => error.code === 'ACTION_DENIED');
    await overlay.waitForSelector('#gateDialog');
    await overlay.click('[data-answer="deny"]');
    await refused;

    // The panel.
    await ui.click('#sessionPanelToggle');
    await ui.waitForSelector('#panelSession');
    assert.match(await ui.textContent('#panelSteps'), /Do it/);
    await ui.click('#panelClose');

    // Take over: the person's input reaches the page and the session is paused; Hand back resumes it.
    await overlay.click('#coverTakeOver');
    await ui.waitForSelector('#handBack');
    await assert.rejects(command('page.snapshot', { tab_id: tabId }), error => error.code === 'STOPPED_BY_USER');
    await personClick();
    assert.equal(await out(), 'clicked 2', 'after Take over the person\'s click reaches the page');
    // ... and so does a right click: the menu is there again.
    await app.evaluate(({ webContents }, url) => {
      const contents = webContents.getAllWebContents().find(c => c.getURL() === url);
      for (const type of ['mouseDown', 'mouseUp']) contents.sendInputEvent({ type, x: 300, y: 300, button: 'right', clickCount: 1 });
    }, pageUrl);
    await soon(async () => (await menus()).some(menu => menu.kind === 'page'));
    await ui.click('#handBack');
    await ui.waitForSelector('#takeOver');
    await command('page.snapshot', { tab_id: tabId });
    await new Promise(resolve => setTimeout(resolve, 300));
    await personClick();
    assert.equal(await out(), 'clicked 2', 'covered again');
  } finally {
    if (app) await app.close().catch(() => {});
    await server.close();
    await new Promise(resolve => pages.close(resolve));
  }
});
