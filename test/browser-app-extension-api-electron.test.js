// The chrome.* behaviour an extension gets in the real T-Agent Browser (apps/browser, Electron, headless), with the test extension of
// test/fixtures/browser-extensions/: its offscreen document, adding and removing event listeners, webRequest events and the windows it opens
// with its own page. "Extension support status (item E.1)" in docs/design/browser-app-extensions.md.
//   - needs a Mac with a login session and `cd apps/browser && npm install`; TA_SKIP_ELECTRON_BROWSER=1 skips it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { uiWindow } = require('./helpers/browser-app');

const APP = path.join(__dirname, '..', 'apps', 'browser');
const ELECTRON = path.join(APP, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron');
const FIXTURE = path.join(__dirname, 'fixtures', 'browser-extensions', 'ta-test-extension');

function skipReason() {
  if (process.env.TA_SKIP_ELECTRON_BROWSER === '1') return 'TA_SKIP_ELECTRON_BROWSER=1';
  if (process.platform !== 'darwin') return 'macOS only';
  if (!fs.existsSync(ELECTRON)) return 'Electron is not installed (cd apps/browser && npm install)';
  return '';
}

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://x');
      if (url.pathname === '/redirect') { res.writeHead(302, { location: '/target.html?wr=redirected' }); res.end(); return; }
      if (url.pathname === '/auth') { res.writeHead(401, { 'www-authenticate': 'Basic realm="test"' }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><title>${url.pathname.slice(1)}</title><p>page</p>`);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function until(read, ok, what, ms = 15000) {
  const end = Date.now() + ms;
  let value;
  while (Date.now() < end) {
    value = await read();
    if (ok(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}; last value: ${JSON.stringify(value)}`);
}

test('Extension API in the real app: offscreen document, event listeners, webRequest, windows with the extension\'s own page', { timeout: 240000 }, async t => {
  const reason = skipReason();
  if (reason) { t.skip(reason); return; }
  const { _electron } = require('playwright');
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-ext-api-'));
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'ta-browser-ext-src-'));
  fs.cpSync(FIXTURE, source, { recursive: true });
  fs.writeFileSync(path.join(userData, 'browser-settings.json'), JSON.stringify({ version: 1, extensions: { enabled: true } }));
  let app;
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [APP],
      env: { ...process.env, TAGENT_BROWSER_USER_DATA: userData, TAGENT_BROWSER_HEADLESS: '1', TAGENT_BROWSER_START_URL: `${base}/control.html`, TAGENT_BROWSER_EXTENSION_PICK: source },
      timeout: 60000,
    });
    const ui = await uiWindow(app);
    // What the extension's service worker writes to its console, from before it starts.
    await app.evaluate(({ session }) => {
      globalThis.__taWorkerConsole = [];
      session.fromPartition('persist:tagent-browser').serviceWorkers.on('console-message', (_event, details) => globalThis.__taWorkerConsole.push({ level: details.level, message: details.message, sourceUrl: details.sourceUrl }));
    });
    const list = () => ui.evaluate(() => window.tagentBrowser.tabs.list());
    const run = (match, code) => app.evaluate(async ({ webContents }, [wanted, text]) => {
      const found = webContents.getAllWebContents().find(c => !c.isDestroyed() && c.getURL().includes(wanted));
      return found ? found.executeJavaScript(text, true) : '__no_contents__';
    }, [match, code]);
    let sequence = 0;
    // A command to the service worker, through the content script of the control page.
    const send = async message => {
      sequence += 1;
      return run('/control.html', `new Promise(resolve => {
        const listen = event => { if (event.data && event.data.taReply === ${sequence}) { removeEventListener('message', listen); resolve(event.data.result); } };
        addEventListener('message', listen);
        setTimeout(() => resolve({ error: 'no answer' }), 10000);
        postMessage({ taCmd: ${JSON.stringify(message)}, taId: ${sequence} }, '*');
      })`);
    };
    const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => !w.isDestroyed()).map(w => ({ id: w.id, url: w.webContents.getURL(), bounds: w.getBounds() })));

    await until(list, s => s.tabs.length === 1 && s.tabs[0].title === 'control.html', 'the control page');
    const installed = await ui.evaluate(() => window.tagentBrowser.extensions.loadUnpacked());
    const extensionId = installed.state.extensions[0].id;
    await ui.evaluate(id => window.tagentBrowser.tabs.reload(id), (await list()).tabs[0].id);
    await until(() => run('/control.html', "document.documentElement.getAttribute('data-ta-test-extension')"), v => v === 'content-ran', 'the content script');

    await t.test('chrome.offscreen: the preload loads and the document\'s script runs', async () => {
      const opened = await send({ cmd: 'offscreen-open' });
      assert.deepEqual(opened, { before: false, open: true, answer: { pong: '/offscreen.html' } });
      // Electron's own offscreen document is another kind of web contents ('remote'): this one is the app's view, so the preload works.
      assert.deepEqual(await app.evaluate(({ webContents }) => webContents.getAllWebContents().filter(c => c.getURL().endsWith('/offscreen.html')).map(c => c.getType())), ['window']);
      assert.deepEqual(await send({ cmd: 'offscreen-close' }), { open: false });
    });

    let popupId;
    let popupTabId;
    await t.test('chrome.windows.create with type popup shows the extension\'s page in a window of its own', async () => {
      const browserWindows = (await windows()).length;
      const tabsBefore = (await list()).tabs.length;
      const { win } = await send({ cmd: 'window-create', details: { url: 'popout.html?x=1', type: 'popup', width: 380, height: 500, left: 40, top: 60 } });
      assert.equal(win.type, 'popup');
      assert.deepEqual(win.tabs.map(tab => tab.url), [`chrome-extension://${extensionId}/popout.html?x=1`]);
      popupId = win.id;
      popupTabId = win.tabs[0].id;
      await until(() => run('/popout.html', "document.getElementById('heading').dataset.ready"), v => v === 'yes', 'the popout page to run');
      const all = await windows();
      assert.equal(all.length, browserWindows + 1);
      const shown = all.find(item => item.id === popupId);
      assert.equal(shown.url, `chrome-extension://${extensionId}/popout.html?x=1`, 'the window shows the page itself, with no browser UI');
      assert.deepEqual([shown.bounds.width, shown.bounds.height], [380, 500]);
      assert.equal((await list()).tabs.length, tabsBefore, 'no tab of the browser');
      assert.equal(await run('/popout.html', '[typeof require, typeof process, typeof tagentBrowser].join(",")'), 'undefined,undefined,undefined');
      const prefs = await app.evaluate(({ BrowserWindow }, id) => { const { sandbox, contextIsolation, nodeIntegration } = BrowserWindow.fromId(id).webContents.getLastWebPreferences(); return { sandbox, contextIsolation, nodeIntegration }; }, popupId);
      assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false });
      const got = (await send({ cmd: 'window-get', id: popupId })).win;
      assert.deepEqual([got.type, got.width, got.height, got.tabs.length], ['popup', 380, 500, 1]);
      assert.equal((await send({ cmd: 'window-all' })).windows.filter(item => item.type === 'popup').length, 1);
      assert.equal((await send({ cmd: 'tabs-query' })).tabs.filter(tab => tab.windowId === popupId).length, 1);
      assert.deepEqual(await send({ cmd: 'tab-message', id: popupTabId, ask: 'ping' }), { answer: { pong: '?x=1' } });
      assert.deepEqual(await send({ cmd: 'tab-message', id: popupTabId, ask: 'current' }), { answer: { windowId: popupId, type: 'popup', tabId: popupTabId } });
      const updated = (await send({ cmd: 'window-update', id: popupId, props: { width: 420, focused: true } })).win;
      assert.deepEqual([updated.width, updated.height, updated.type], [420, 500, 'popup']);
      // The page stays in the extension.
      await run('/popout.html', `location.href = ${JSON.stringify(`${base}/away.html`)}; 0`);
      assert.ok((await send({ cmd: 'tabs-update', id: popupTabId, props: { url: `${base}/away.html` } })).error, 'chrome.tabs.update cannot take it away either');
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal((await windows()).find(item => item.id === popupId).url, `chrome-extension://${extensionId}/popout.html?x=1`);
    });

    await t.test('the popup is not saved, and a new tab goes to a browser window even while the popup has the focus', async () => {
      await app.evaluate(({ BrowserWindow }, id) => { BrowserWindow.fromId(id).emit('focus'); }, popupId);
      const { tab } = await send({ cmd: 'tab-create', url: `${base}/created.html` });
      assert.notEqual(tab.windowId, popupId);
      await until(list, s => s.tabs.some(item => item.url === `${base}/created.html`), 'the tab in the browser window');
      await new Promise(resolve => setTimeout(resolve, 900)); // the session file is written a moment after a change
      const saved = fs.readFileSync(path.join(userData, 'session.json'), 'utf8');
      assert.ok(saved.includes('created.html'));
      assert.ok(!saved.includes('popout.html'), 'the session does not know the popup');
    });

    await t.test('a listener that was removed is not called again, in the background and in an extension page', async () => {
      assert.deepEqual(await send({ cmd: 'listen-start' }), { before: [false, false], after: [true, true, true] });
      const nav = await ui.evaluate(url => window.tagentBrowser.tabs.create(url), `${base}/first.html`);
      await until(list, s => s.tabs.some(item => item.id === nav.id && item.title === 'first.html'), 'the navigation tab');
      const go = async name => {
        await ui.evaluate(([id, url]) => window.tagentBrowser.tabs.navigate(id, url), [nav.id, `${base}/${name}.html?nav=${name}`]);
        await until(list, s => s.tabs.some(item => item.id === nav.id && item.title === `${name}.html` && !item.loading), `the navigation ${name}`);
      };
      for (const [name, count] of [['one', 1], ['two', 2], ['three', 3]]) {
        await go(name);
        await until(() => send({ cmd: 'listen-state' }), state => state.twice === count, `the listener to hear navigation ${name}`);
      }
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.deepEqual(await send({ cmd: 'listen-state' }), { navigationOnce: 1, updatedOnce: 1, twice: 3, has: [false, true, false] });
      assert.deepEqual(await send({ cmd: 'tab-message', id: popupTabId, ask: 'page-state' }), { answer: { updatedOnce: 1, has: false } });
      assert.deepEqual(await send({ cmd: 'listen-stop' }), { has: false });
      await go('four');
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal((await send({ cmd: 'listen-state' })).twice, 3);
      assert.deepEqual(await send({ cmd: 'listen-again' }), { has: true });
      await go('five');
      await until(() => send({ cmd: 'listen-state' }), state => state.twice === 4, 'the listener added again');
    });

    await t.test('webRequest events reach the extension, also onHeadersReceived', async () => {
      // The 401 makes the app ask for a name and password, so that fetch is left waiting (and ends with the page).
      await run('/control.html', `fetch('/auth?wr=auth').catch(() => null); Promise.all([
        fetch('/redirect?wr=start'), fetch('http://127.0.0.1:1/?wr=error'),
      ].map(each => each.catch(() => null))).then(() => 0)`);
      const { requests } = await until(() => send({ cmd: 'requests' }), r => ['onHeadersReceived', 'onResponseStarted', 'onCompleted', 'onBeforeRedirect', 'onErrorOccurred', 'onSendHeaders'].every(name => r.requests[name]), 'the webRequest events', 8000);
      assert.ok(requests.onHeadersReceived.includes('start') && requests.onHeadersReceived.includes('redirected'), JSON.stringify(requests));
      assert.ok(requests.onResponseStarted.includes('redirected'));
      assert.ok(requests.onSendHeaders.includes('start'));
      assert.ok(requests.onBeforeRedirect.includes('start'));
      assert.ok(requests.onErrorOccurred.includes('error'));
      t.diagnostic(`webRequest events seen: ${JSON.stringify(requests)}`);
    });

    await t.test('closing: windows.remove and the window\'s own close fire onRemoved once; other addresses are refused', async () => {
      await send({ cmd: 'window-remove', id: popupId });
      await until(windows, all => !all.some(item => item.id === popupId), 'the popup to close');
      await new Promise(resolve => setTimeout(resolve, 300));
      let removed = await send({ cmd: 'window-removed' });
      assert.equal(removed.windows.filter(id => id === popupId).length, 1);
      assert.equal(removed.tabs.filter(id => id === popupTabId).length, 1);
      // The person closes the next one.
      const { win } = await send({ cmd: 'window-create', details: { url: `chrome-extension://${extensionId}/popout.html?x=2`, type: 'panel' } });
      await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).close(), win.id);
      removed = await until(() => send({ cmd: 'window-removed' }), r => r.windows.includes(win.id) && r.tabs.includes(win.tabs[0].id), 'onRemoved after a close by hand');
      assert.equal((await list()).tabs.some(tab => tab.url.includes('popout.html')), false);
      await ui.evaluate(() => window.tagentBrowser.tabs.reopenClosed());
      assert.equal((await list()).tabs.some(tab => tab.url.includes('popout.html')), false, 'a popup is not in recently closed');

      const count = (await windows()).length;
      for (const url of ['file:///etc/hosts', 'javascript:alert(1)', `chrome-extension://${'a'.repeat(32)}/popup.html`]) {
        for (const type of ['popup', 'normal']) assert.equal((await send({ cmd: 'window-create', details: { url, type } })).win, null, `${type} ${url}`);
      }
      assert.equal((await windows()).length, count, 'no window for a refused address');
    });

    await t.test('type normal: a browser window whose first tab is the extension page', async () => {
      const { win } = await send({ cmd: 'window-create', details: { url: '/popout.html?x=3' } });
      assert.equal(win.type, 'normal');
      assert.deepEqual(win.tabs.map(tab => tab.url), [`chrome-extension://${extensionId}/popout.html?x=3`]);
      await until(() => run('?x=3', "document.getElementById('heading').dataset.ready"), v => v === 'yes', 'the page in the browser window');
      assert.ok((await windows()).find(item => item.id === win.id).url.endsWith('ui/dist/index.html'));
      await send({ cmd: 'window-remove', id: win.id });
    });

    await t.test('the background has no error from the app\'s own scripts', async () => {
      const lines = await app.evaluate(() => globalThis.__taWorkerConsole);
      const ours = lines.filter(line => /Unable to load preload script/.test(line.message)
        || (line.level >= 3 && /apps\/browser\/main\/|app\.asar\/main\//.test(`${line.sourceUrl} ${line.message}`)));
      assert.deepEqual(ours, []);
    });
  } finally {
    if (app) await app.close().catch(() => {});
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});
